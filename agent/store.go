package main

// Saqlanadigan ma'lumotlar: sozlamalar, ko'rilgan fayllar, navbat (spool), bemorlar ro'yxati (internetsiz ishlash uchun).
// Hammasi %APPDATA%\TishDuxtir papkasida.

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

type Folder struct {
	Path    string    `json:"path"`
	Kind    string    `json:"kind"` // xray | image
	AddedAt time.Time `json:"added_at"`
}

type Config struct {
	Server     string    `json:"server"`
	Token      string    `json:"token"`
	AgentName  string    `json:"agent_name"`
	Org        string    `json:"org"`
	Branch     string    `json:"branch"`
	Folders    []Folder  `json:"folders"`
	Cards      bool      `json:"cards"`       // SD kartadan avtomatik olish
	CardsSince time.Time `json:"cards_since"` // shundan oldin olingan rasmlar olinmaydi
	Autostart  bool      `json:"autostart"`
}

// Agentning o'zida boshlangan "Rasm olish" (internetsiz ham ishlaydi).
type LocalSession struct {
	PatientID   string     `json:"patient_id"`
	PatientName string     `json:"patient_name"`
	Label       string     `json:"label"`
	Start       time.Time  `json:"start"`
	End         *time.Time `json:"end"`
	LastFile    *time.Time `json:"last_file"`
}

type Event struct {
	At     time.Time `json:"at"`
	Name   string    `json:"name"`
	Kind   string    `json:"kind"`
	Status string    `json:"status"` // queued | patient | inbox | duplicate | error | info
	Text   string    `json:"text"`
}

type State struct {
	Seen     map[string]int64 `json:"seen"`
	Sessions []LocalSession   `json:"sessions"`
	Log      []Event          `json:"log"`
	SentDay  string           `json:"sent_day"`
	SentN    int              `json:"sent_n"`
}

type SpoolItem struct {
	ID      string    `json:"id"`
	File    string    `json:"file"` // spool papkasidagi fayl nomi
	Name    string    `json:"name"` // asl nomi
	Kind    string    `json:"kind"`
	TakenAt time.Time `json:"taken_at"`
	Source  string    `json:"source"`
	Added   time.Time `json:"added"`
	Tries   int       `json:"tries"`
	LastErr string    `json:"last_err"`
	Failed  bool      `json:"failed"`
	Hint    string    `json:"hint"` // rentgen dasturidagi bemor ismi (Handy .dcm ichidan) — "Kelgan rasmlar"da ko'rsatiladi
}

type CachePatient struct {
	ID         string `json:"id"`
	FullName   string `json:"full_name"`
	CardNumber string `json:"card_number"`
	Phone      string `json:"phone"`
}
type CacheVisit struct {
	PatientID string    `json:"patient_id"`
	StartsAt  time.Time `json:"starts_at"`
	EndsAt    time.Time `json:"ends_at"`
	Doctor    string    `json:"doctor"`
	Room      string    `json:"room"`
}
type Cache struct {
	Patients []CachePatient `json:"patients"`
	Visits   []CacheVisit   `json:"visits"`
	At       time.Time      `json:"at"`
}

type Store struct {
	mu    sync.Mutex
	dir   string
	cfg   Config
	st    State
	cache Cache
	dirty bool
}

func dataDir() string {
	d, err := os.UserConfigDir()
	if err != nil || d == "" {
		d = "."
	}
	return filepath.Join(d, "TishDuxtir")
}

func (s *Store) spoolDir() string { return filepath.Join(s.dir, "spool") }

func loadJSON(path string, v any) {
	b, err := os.ReadFile(path)
	if err == nil {
		_ = json.Unmarshal(b, v)
	}
}

// Atomik yozish: avval vaqtinchalik faylga, keyin almashtirish (svet o'chsa ham fayl buzilmaydi).
func saveJSON(path string, v any) error {
	b, err := json.MarshalIndent(v, "", " ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func openStore(dir string) *Store {
	s := &Store{dir: dir}
	_ = os.MkdirAll(s.spoolDir(), 0o700)
	s.cfg = Config{Server: "https://tishduxtir.com", Autostart: true}
	loadJSON(filepath.Join(dir, "config.json"), &s.cfg)
	loadJSON(filepath.Join(dir, "state.json"), &s.st)
	loadJSON(filepath.Join(dir, "cache.json"), &s.cache)
	if s.st.Seen == nil {
		s.st.Seen = map[string]int64{}
	}
	return s
}

func (s *Store) saveConfig() {
	_ = saveJSON(filepath.Join(s.dir, "config.json"), s.cfg)
}

// Holatni saqlash (lock ostida chaqiriladi).
func (s *Store) saveState() {
	_ = saveJSON(filepath.Join(s.dir, "state.json"), s.st)
	s.dirty = false
}

func (s *Store) saveCache() {
	_ = saveJSON(filepath.Join(s.dir, "cache.json"), s.cache)
}

func (s *Store) addEvent(e Event) {
	if e.At.IsZero() {
		e.At = time.Now()
	}
	s.st.Log = append([]Event{e}, s.st.Log...)
	if len(s.st.Log) > 150 {
		s.st.Log = s.st.Log[:150]
	}
	s.dirty = true
}

// Navbatdagi faylning jurnaldagi qatorini natija bilan almashtirish (bir fayl — bitta qator).
func (s *Store) replaceQueued(e Event) {
	for i := range s.st.Log {
		if s.st.Log[i].Status == "queued" && s.st.Log[i].Name == e.Name && s.st.Log[i].Kind == e.Kind {
			e.At = time.Now()
			s.st.Log = append(s.st.Log[:i], s.st.Log[i+1:]...)
			break
		}
	}
	s.addEvent(e)
}

func (s *Store) countSent() {
	d := time.Now().Format("2006-01-02")
	if s.st.SentDay != d {
		s.st.SentDay, s.st.SentN = d, 0
	}
	s.st.SentN++
}

// ---- Navbat (spool) ----

func (s *Store) spoolList() []SpoolItem {
	ents, _ := os.ReadDir(s.spoolDir())
	var out []SpoolItem
	for _, e := range ents {
		if !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		var it SpoolItem
		loadJSON(filepath.Join(s.spoolDir(), e.Name()), &it)
		if it.ID != "" {
			out = append(out, it)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].TakenAt.Before(out[j].TakenAt) })
	return out
}

func (s *Store) spoolSave(it SpoolItem) error {
	return saveJSON(filepath.Join(s.spoolDir(), it.ID+".json"), it)
}

func (s *Store) spoolRemove(it SpoolItem) {
	_ = os.Remove(filepath.Join(s.spoolDir(), it.File))
	_ = os.Remove(filepath.Join(s.spoolDir(), it.ID+".json"))
}

// ---- Mahalliy sessiyalar ----

const sessionIdle = time.Hour

func (ls *LocalSession) until() time.Time {
	if ls.End != nil {
		return *ls.End
	}
	last := ls.Start
	if ls.LastFile != nil && ls.LastFile.After(last) {
		last = *ls.LastFile
	}
	return last.Add(sessionIdle)
}

// Rasm olingan vaqtga mos mahalliy sessiya (lock ostida).
func (s *Store) sessionFor(t time.Time) *LocalSession {
	var best *LocalSession
	for i := range s.st.Sessions {
		ls := &s.st.Sessions[i]
		if t.Before(ls.Start.Add(-2*time.Minute)) || t.After(ls.until()) {
			continue
		}
		if best == nil || ls.Start.After(best.Start) {
			best = ls
		}
	}
	return best
}

// Joriy (ochiq) mahalliy sessiya.
func (s *Store) activeSession() *LocalSession {
	now := time.Now()
	for i := len(s.st.Sessions) - 1; i >= 0; i-- {
		ls := &s.st.Sessions[i]
		if ls.End == nil {
			if now.After(ls.until()) {
				e := ls.until()
				ls.End = &e
				s.dirty = true
				continue
			}
			return ls
		}
	}
	return nil
}

func (s *Store) startSession(ls LocalSession) {
	now := time.Now()
	for i := range s.st.Sessions {
		if s.st.Sessions[i].End == nil {
			s.st.Sessions[i].End = &now
		}
	}
	ls.Start = now
	s.st.Sessions = append(s.st.Sessions, ls)
	// 30 kundan eski sessiyalar kerak emas
	cut := now.AddDate(0, 0, -30)
	var keep []LocalSession
	for _, x := range s.st.Sessions {
		if x.Start.After(cut) {
			keep = append(keep, x)
		}
	}
	s.st.Sessions = keep
	s.dirty = true
}

func (s *Store) stopSession() {
	now := time.Now()
	for i := range s.st.Sessions {
		if s.st.Sessions[i].End == nil {
			s.st.Sessions[i].End = &now
		}
	}
	s.dirty = true
}
