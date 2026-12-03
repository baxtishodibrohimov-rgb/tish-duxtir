package main

// Agent oynasi: brauzerda http://127.0.0.1:47321 (faqat shu kompyuterdan ochiladi).

import (
	_ "embed"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode"
)

//go:embed ui.html
var uiHTML []byte

const uiAddr = "127.0.0.1:47321"

type UI struct {
	s   *Store
	app *App
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(v)
}

func fail(w http.ResponseWriter, code int, msg string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": msg})
}

// Boshqa saytlar (brauzerdagi begona sahifa) agentga buyruq bera olmasligi uchun.
func (u *UI) guard(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Host != uiAddr && r.Host != "localhost:47321" {
			fail(w, 403, "forbidden")
			return
		}
		if r.Method != "GET" && r.Header.Get("X-Agent-UI") != "1" {
			fail(w, 403, "forbidden")
			return
		}
		next(w, r)
	}
}

func fold(s string) string {
	s = strings.ToLower(s)
	r := strings.NewReplacer("‘", "'", "’", "'", "ʻ", "'", "`", "'", "ʼ", "'")
	return r.Replace(s)
}

func digits(s string) string {
	var b strings.Builder
	for _, c := range s {
		if unicode.IsDigit(c) {
			b.WriteRune(c)
		}
	}
	return b.String()
}

func (u *UI) state(w http.ResponseWriter, _ *http.Request) {
	a := u.app
	a.mu.Lock()
	net := map[string]any{"online": a.online, "error": a.lastErr, "last_ok": a.lastOK, "unauth": a.unauth, "skew_sec": int(a.skewD.Seconds()), "server_session": a.srvSession}
	a.mu.Unlock()
	spool := u.s.spoolList()
	queued, failed := 0, []SpoolItem{}
	for _, it := range spool {
		if it.Failed {
			failed = append(failed, it)
		} else {
			queued++
		}
	}
	u.s.mu.Lock()
	defer u.s.mu.Unlock()
	act := u.s.activeSession()
	sent := 0
	if u.s.st.SentDay == time.Now().Format("2006-01-02") {
		sent = u.s.st.SentN
	}
	// Bugungi jadval (internetsiz ham) — bemor ismi bilan
	names := map[string]CachePatient{}
	for _, p := range u.s.cache.Patients {
		names[p.ID] = p
	}
	today := time.Now().Format("2006-01-02")
	var visits []map[string]any
	for _, v := range u.s.cache.Visits {
		if v.StartsAt.Local().Format("2006-01-02") != today {
			continue
		}
		p := names[v.PatientID]
		visits = append(visits, map[string]any{"patient_id": v.PatientID, "name": p.FullName, "card": p.CardNumber, "starts_at": v.StartsAt, "ends_at": v.EndsAt, "doctor": v.Doctor, "room": v.Room})
	}
	cfg := u.s.cfg
	cfg.Token = ""
	writeJSON(w, map[string]any{
		"version": Version, "paired": u.s.cfg.Token != "", "config": cfg, "net": net, "queued": queued, "failed": failed,
		"sent_today": sent, "session": act, "log": u.s.st.Log, "visits": visits, "patients_n": len(u.s.cache.Patients), "cache_at": u.s.cache.At,
		"cards_now": cardRoots(), "data_dir": u.s.dir, "autostart_supported": autostartSupported,
	})
}

func (u *UI) patients(w http.ResponseWriter, r *http.Request) {
	q := fold(strings.TrimSpace(r.URL.Query().Get("q")))
	qd := digits(q)
	u.s.mu.Lock()
	defer u.s.mu.Unlock()
	out := []CachePatient{}
	if len([]rune(q)) < 2 {
		writeJSON(w, out)
		return
	}
	for _, p := range u.s.cache.Patients {
		if strings.Contains(fold(p.FullName), q) || (qd != "" && (p.CardNumber == qd || (len(qd) >= 4 && strings.Contains(digits(p.Phone), qd)))) {
			out = append(out, p)
			if len(out) >= 30 {
				break
			}
		}
	}
	writeJSON(w, out)
}

func decode(r *http.Request, v any) bool {
	return json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<20)).Decode(v) == nil
}

func (u *UI) pair(w http.ResponseWriter, r *http.Request) {
	var b struct{ Server, Code, Name string }
	if !decode(r, &b) {
		fail(w, 400, "Noto‘g‘ri so‘rov")
		return
	}
	server := strings.TrimRight(strings.TrimSpace(b.Server), "/")
	if server == "" {
		server = "https://tishduxtir.com"
	}
	if !strings.HasPrefix(server, "http://") && !strings.HasPrefix(server, "https://") {
		server = "https://" + server
	}
	name := strings.TrimSpace(b.Name)
	if name == "" {
		name, _ = os.Hostname()
	}
	res, err := apiPair(server, digits(b.Code), name)
	if err != nil {
		if _, ok := err.(*apiErr); !ok {
			fail(w, 400, "Server bilan aloqa yo‘q: internetni tekshiring")
			return
		}
		fail(w, 400, err.Error())
		return
	}
	u.s.mu.Lock()
	u.s.cfg.Server, u.s.cfg.Token, u.s.cfg.AgentName, u.s.cfg.Org, u.s.cfg.Branch = server, res.Token, res.Agent, res.Org, res.Branch
	if u.s.cfg.CardsSince.IsZero() {
		u.s.cfg.CardsSince = time.Now()
	}
	u.s.saveConfig()
	u.s.mu.Unlock()
	u.app.setNet(nil)
	u.app.refreshNow()
	writeJSON(w, map[string]bool{"ok": true})
}

func (u *UI) unpair(w http.ResponseWriter, _ *http.Request) {
	u.s.mu.Lock()
	u.s.cfg.Token = ""
	u.s.saveConfig()
	u.s.mu.Unlock()
	writeJSON(w, map[string]bool{"ok": true})
}

func (u *UI) addFolder(w http.ResponseWriter, r *http.Request) {
	var b struct{ Path, Kind string }
	if !decode(r, &b) {
		fail(w, 400, "Noto‘g‘ri so‘rov")
		return
	}
	p := filepath.Clean(strings.Trim(strings.TrimSpace(b.Path), `"`))
	if st, err := os.Stat(p); err != nil || !st.IsDir() {
		fail(w, 400, "Bunday papka topilmadi: "+p)
		return
	}
	if b.Kind != "xray" {
		b.Kind = "image"
	}
	u.s.mu.Lock()
	defer u.s.mu.Unlock()
	for _, f := range u.s.cfg.Folders {
		if strings.EqualFold(f.Path, p) {
			fail(w, 400, "Bu papka allaqachon qo‘shilgan")
			return
		}
	}
	u.s.cfg.Folders = append(u.s.cfg.Folders, Folder{Path: p, Kind: b.Kind, AddedAt: time.Now()})
	u.s.saveConfig()
	writeJSON(w, map[string]bool{"ok": true})
}

func (u *UI) delFolder(w http.ResponseWriter, r *http.Request) {
	var b struct{ Path string }
	_ = decode(r, &b)
	u.s.mu.Lock()
	defer u.s.mu.Unlock()
	var keep []Folder
	for _, f := range u.s.cfg.Folders {
		if f.Path != b.Path {
			keep = append(keep, f)
		}
	}
	u.s.cfg.Folders = keep
	u.s.saveConfig()
	writeJSON(w, map[string]bool{"ok": true})
}

func (u *UI) pick(w http.ResponseWriter, _ *http.Request) {
	p, err := pickFolder()
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	writeJSON(w, map[string]string{"path": p})
}

func (u *UI) setOpt(w http.ResponseWriter, r *http.Request) {
	var b struct {
		Cards     *bool
		Autostart *bool
	}
	_ = decode(r, &b)
	u.s.mu.Lock()
	defer u.s.mu.Unlock()
	if b.Cards != nil {
		u.s.cfg.Cards = *b.Cards
		if *b.Cards && u.s.cfg.CardsSince.IsZero() {
			u.s.cfg.CardsSince = time.Now()
		}
	}
	if b.Autostart != nil {
		u.s.cfg.Autostart = *b.Autostart
		if err := setAutostart(*b.Autostart); err != nil {
			fail(w, 400, err.Error())
			return
		}
	}
	u.s.saveConfig()
	writeJSON(w, map[string]bool{"ok": true})
}

func (u *UI) sessionStart(w http.ResponseWriter, r *http.Request) {
	var b struct{ PatientID, Name, Label string }
	if !decode(r, &b) || (b.PatientID == "" && strings.TrimSpace(b.Label) == "") {
		fail(w, 400, "Bemorni tanlang yoki ismini yozing")
		return
	}
	u.s.mu.Lock()
	u.s.startSession(LocalSession{PatientID: b.PatientID, PatientName: b.Name, Label: strings.TrimSpace(b.Label)})
	u.s.saveState()
	u.s.mu.Unlock()
	writeJSON(w, map[string]bool{"ok": true})
}

func (u *UI) sessionStop(w http.ResponseWriter, _ *http.Request) {
	u.s.mu.Lock()
	u.s.stopSession()
	u.s.saveState()
	u.s.mu.Unlock()
	writeJSON(w, map[string]bool{"ok": true})
}

// Rad etilgan faylni qayta yuborish yoki o'chirish.
func (u *UI) failed(w http.ResponseWriter, r *http.Request) {
	var b struct{ ID, Action string }
	_ = decode(r, &b)
	for _, it := range u.s.spoolList() {
		if it.ID != b.ID {
			continue
		}
		if b.Action == "drop" {
			u.s.spoolRemove(it)
		} else {
			it.Failed, it.LastErr = false, ""
			_ = u.s.spoolSave(it)
			u.app.kick()
		}
	}
	writeJSON(w, map[string]bool{"ok": true})
}

func (u *UI) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", u.guard(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write(uiHTML)
	}))
	mux.HandleFunc("GET /api/state", u.guard(u.state))
	mux.HandleFunc("GET /api/patients", u.guard(u.patients))
	mux.HandleFunc("POST /api/pair", u.guard(u.pair))
	mux.HandleFunc("POST /api/unpair", u.guard(u.unpair))
	mux.HandleFunc("POST /api/folders", u.guard(u.addFolder))
	mux.HandleFunc("POST /api/folders/delete", u.guard(u.delFolder))
	mux.HandleFunc("POST /api/pick-folder", u.guard(u.pick))
	mux.HandleFunc("POST /api/options", u.guard(u.setOpt))
	mux.HandleFunc("POST /api/session/start", u.guard(u.sessionStart))
	mux.HandleFunc("POST /api/session/stop", u.guard(u.sessionStop))
	mux.HandleFunc("POST /api/failed", u.guard(u.failed))
	mux.HandleFunc("POST /api/refresh", u.guard(func(w http.ResponseWriter, _ *http.Request) {
		u.app.refreshNow()
		u.app.kick()
		writeJSON(w, map[string]bool{"ok": true})
	}))
	mux.HandleFunc("POST /api/quit", u.guard(func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, map[string]bool{"ok": true})
		go func() { time.Sleep(200 * time.Millisecond); os.Exit(0) }()
	}))
	return mux
}

func serveUI(ln net.Listener, u *UI) {
	srv := &http.Server{Handler: u.handler(), ReadHeaderTimeout: 10 * time.Second}
	_ = srv.Serve(ln)
}
