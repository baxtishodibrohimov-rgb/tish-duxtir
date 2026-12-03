package main

// Asosiy jarayon: navbatdagi fayllarni yuborish, server bilan aloqa holati, bemorlar ro'yxatini yangilash.

import (
	"path/filepath"
	"sync"
	"time"
)

type App struct {
	s *Store

	mu         sync.Mutex
	online     bool
	lastErr    string
	lastOK     time.Time
	unauth     bool
	skewD      time.Duration // server vaqti - kompyuter vaqti
	srvSession *serverSession

	kickC chan struct{}
}

func newApp(s *Store) *App { return &App{s: s, kickC: make(chan struct{}, 1)} }

func (a *App) kick() {
	select {
	case a.kickC <- struct{}{}:
	default:
	}
}

func (a *App) skew() time.Duration {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.skewD
}

func (a *App) creds() (string, string) {
	a.s.mu.Lock()
	defer a.s.mu.Unlock()
	return a.s.cfg.Server, a.s.cfg.Token
}

func (a *App) setNet(err error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if err == nil {
		a.online, a.lastErr, a.lastOK, a.unauth = true, "", time.Now(), false
		return
	}
	if isAuthErr(err) {
		a.online, a.unauth, a.lastErr = true, true, err.Error()
		return
	}
	if _, ok := err.(*apiErr); ok {
		a.online, a.lastErr = true, err.Error()
		return
	}
	a.online, a.lastErr = false, "Internet yoki server bilan aloqa yo‘q"
}

// Har 20 soniyada holat, har 10 daqiqada bemorlar ro'yxati.
func (a *App) statusLoop() {
	var lastPatients time.Time
	for {
		server, token := a.creds()
		if token != "" {
			t0 := time.Now()
			st, err := apiStatus(server, token)
			a.setNet(err)
			if err == nil {
				rtt := time.Since(t0)
				a.mu.Lock()
				a.skewD = st.ServerTime.Add(rtt / 2).Sub(time.Now())
				if a.skewD > -time.Minute && a.skewD < time.Minute {
					a.skewD = 0 // bir daqiqagacha farq — e'tiborsiz
				}
				a.srvSession = st.Session
				a.mu.Unlock()
				a.s.mu.Lock()
				// Dasturda keyinroq «Rasm olish» bosilgan bo'lsa — agentdagi (internetsiz boshlangan) sessiya yopiladi.
				if ls := a.s.activeSession(); ls != nil && st.Session != nil && st.Session.StartedAt.After(ls.Start) {
					end := st.Session.StartedAt
					ls.End = &end
					a.s.saveState()
				}
				if a.s.cfg.Org != st.Org || a.s.cfg.Branch != st.Branch || a.s.cfg.AgentName != st.Agent {
					a.s.cfg.Org, a.s.cfg.Branch, a.s.cfg.AgentName = st.Org, st.Branch, st.Agent
					a.s.saveConfig()
				}
				a.s.mu.Unlock()
				if time.Since(lastPatients) > 10*time.Minute {
					if c, err := apiPatients(server, token); err == nil {
						a.s.mu.Lock()
						a.s.cache = c
						a.s.saveCache()
						a.s.mu.Unlock()
						lastPatients = time.Now()
					}
				}
				a.kick()
			}
		}
		select {
		case <-time.After(20 * time.Second):
		case <-a.refreshC():
		}
	}
}

var refreshCh = make(chan struct{}, 1)

func (a *App) refreshC() chan struct{} { return refreshCh }
func (a *App) refreshNow() {
	select {
	case refreshCh <- struct{}{}:
	default:
	}
}

// Navbatni yuborish. Internet bo'lmasa — kutib, qayta urinadi (10 s dan 60 s gacha).
func (a *App) uploadLoop() {
	backoff := 10 * time.Second
	for {
		ok := a.uploadAll()
		wait := 5 * time.Second
		if !ok {
			wait = backoff
			if backoff < 60*time.Second {
				backoff *= 2
			}
		} else {
			backoff = 10 * time.Second
		}
		select {
		case <-time.After(wait):
		case <-a.kickC:
		}
	}
}

// true — hammasi yuborildi yoki navbat bo'sh; false — tarmoq xatosi.
func (a *App) uploadAll() bool {
	server, token := a.creds()
	if token == "" {
		return true
	}
	for _, it := range a.s.spoolList() {
		if it.Failed {
			continue
		}
		a.s.mu.Lock()
		var pid, label string
		if ls := a.s.sessionFor(it.TakenAt); ls != nil {
			pid, label = ls.PatientID, ls.Label
		}
		if label == "" && it.Hint != "" {
			label = "Handy: " + it.Hint
		}
		a.s.mu.Unlock()
		res, err := apiUpload(server, token, it, filepath.Join(a.s.spoolDir(), it.File), pid, label)
		if err != nil {
			a.setNet(err)
			if isRejected(err) {
				it.Failed, it.LastErr, it.Tries = true, err.Error(), it.Tries+1
				_ = a.s.spoolSave(it)
				a.s.mu.Lock()
				a.s.replaceQueued(Event{Name: it.Name, Kind: it.Kind, Status: "error", Text: err.Error()})
				a.s.saveState()
				a.s.mu.Unlock()
				continue
			}
			it.Tries, it.LastErr = it.Tries+1, err.Error()
			_ = a.s.spoolSave(it)
			return false
		}
		a.setNet(nil)
		a.s.spoolRemove(it)
		a.s.mu.Lock()
		if ls := a.s.sessionFor(it.TakenAt); ls != nil {
			t := it.TakenAt
			if ls.LastFile == nil || t.After(*ls.LastFile) {
				ls.LastFile = &t
			}
		}
		ev := Event{Name: it.Name, Kind: it.Kind, Status: res.Status}
		switch res.Status {
		case "patient":
			ev.Text = res.PatientName
		case "inbox":
			ev.Text = "Kelgan rasmlar ro‘yxatiga"
			if label != "" {
				ev.Text += " (" + label + ")"
			}
		case "duplicate":
			ev.Text = "avval yuborilgan"
		}
		a.s.replaceQueued(ev)
		if res.Status != "duplicate" {
			a.s.countSent()
		}
		a.s.saveState()
		a.s.mu.Unlock()
		if res.Status == "patient" {
			a.refreshNow() // tepadagi hisoblagich yangilansin
		}
	}
	return true
}
