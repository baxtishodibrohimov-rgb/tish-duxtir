package main

// Papkalarni (Handy, Canon) va SD kartalarni kuzatish: yangi rasm topilsa — navbatga (spool) nusxalanadi.

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"image"
	"image/png"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	_ "golang.org/x/image/bmp"
	_ "golang.org/x/image/tiff"
)

var allowedExt = map[string]bool{".jpg": true, ".jpeg": true, ".png": true, ".bmp": true, ".tif": true, ".tiff": true, ".dcm": true}

const minSize = 8 * 1024 // kichik nusxalar (thumbnail) olinmaydi

type obs struct {
	size  int64
	mtime time.Time
}

type Scanner struct {
	s       *Store
	app     *App
	pending map[string]obs // fayl yozilib bo'lishini kutish
}

func newScanner(s *Store, app *App) *Scanner {
	return &Scanner{s: s, app: app, pending: map[string]obs{}}
}

func newID() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return time.Now().Format("20060102150405") + "-" + hex.EncodeToString(b)
}

func skipName(name string) bool {
	n := strings.ToLower(name)
	return strings.HasPrefix(n, ".") || strings.HasPrefix(n, "~") || strings.Contains(n, "thumb") || strings.Contains(n, "preview")
}

// Kuzatilmaydigan ichki papkalar (Windows "Rasmlar" ichidagi skrinshotlar va h.k.).
func skipDir(name string) bool {
	switch strings.ToLower(name) {
	case "screenshots", "снимки экрана", "скриншоты", "camera roll", "saved pictures", "temp", "tmp":
		return true
	}
	return false
}

func hasImageSibling(path string) bool {
	base := strings.TrimSuffix(path, filepath.Ext(path))
	for _, e := range []string{".jpg", ".JPG", ".jpeg", ".png", ".PNG"} {
		if _, err := os.Stat(base + e); err == nil {
			return true
		}
	}
	return false
}

func (sc *Scanner) loop() {
	for {
		sc.scanOnce()
		time.Sleep(3 * time.Second)
	}
}

func (sc *Scanner) scanOnce() {
	sc.s.mu.Lock()
	folders := append([]Folder(nil), sc.s.cfg.Folders...)
	cards, since := sc.s.cfg.Cards, sc.s.cfg.CardsSince
	paired := sc.s.cfg.Token != ""
	sc.s.mu.Unlock()
	if !paired {
		return
	}
	seenNow := map[string]bool{}
	for _, f := range folders {
		sc.scanDir(f.Path, f.Kind, f.AddedAt, "", seenNow)
	}
	if cards {
		for _, root := range cardRoots() {
			sc.scanDir(filepath.Join(root, "DCIM"), "image", since, "card", seenNow)
		}
	}
	for k := range sc.pending {
		if !seenNow[k] {
			delete(sc.pending, k)
		}
	}
	sc.s.mu.Lock()
	if sc.s.dirty {
		sc.s.saveState()
	}
	sc.s.mu.Unlock()
}

func (sc *Scanner) scanDir(root, kind string, since time.Time, source string, seenNow map[string]bool) {
	if _, err := os.Stat(root); err != nil {
		return
	}
	_ = filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			if path != root && (skipName(d.Name()) || skipDir(d.Name())) {
				return filepath.SkipDir
			}
			return nil
		}
		ext := strings.ToLower(filepath.Ext(d.Name()))
		// Foto (Canon) papkalari va SD karta — faqat JPG (skrinshot va boshqa PNG'lar ketib qolmasin).
		if !allowedExt[ext] || skipName(d.Name()) || ((source == "card" || kind == "image") && ext != ".jpg" && ext != ".jpeg") {
			return nil
		}
		// Handy har rentgenni ikki marta saqlaydi (.jpg va .dcm) — yonida JPG/PNG bo'lsa .dcm yuborilmaydi.
		if ext == ".dcm" && hasImageSibling(path) {
			return nil
		}
		info, err := d.Info()
		if err != nil || info.Size() < minSize {
			return nil
		}
		key := path
		if source == "card" { // karta harfi (E:, F:) o'zgarsa ham bir xil
			key = "card|" + d.Name()
		}
		key = fmt.Sprintf("%s|%d|%d", key, info.Size(), info.ModTime().Unix())
		seenNow[key] = true
		sc.s.mu.Lock()
		_, seen := sc.s.st.Seen[key]
		sc.s.mu.Unlock()
		if seen {
			return nil
		}
		// Papka qo'shilishidan oldingi fayllar — yuborilmaydi (eski arxiv).
		if info.ModTime().Before(since) {
			sc.markSeen(key)
			return nil
		}
		// Fayl yozilib bo'lganini kutish: o'lchami va vaqti ikki marta bir xil, kamida 2 soniya oldin o'zgargan.
		o := obs{info.Size(), info.ModTime()}
		prev, ok := sc.pending[key]
		sc.pending[key] = o
		if !ok || prev != o || time.Since(info.ModTime()) < 2*time.Second {
			return nil
		}
		if err := sc.enqueue(path, kind, source, info, since); err != nil {
			sc.s.mu.Lock()
			sc.s.addEvent(Event{Name: d.Name(), Kind: kind, Status: "error", Text: err.Error()})
			sc.s.mu.Unlock()
			return nil
		}
		sc.markSeen(key)
		return nil
	})
}

func (sc *Scanner) markSeen(key string) {
	sc.s.mu.Lock()
	sc.s.st.Seen[key] = time.Now().Unix()
	sc.s.dirty = true
	sc.s.mu.Unlock()
}

// Faylni navbatga nusxalash. BMP/TIFF — PNG ga aylantiriladi (brauzerda ochilishi uchun, sifat yo'qolmaydi).
func (sc *Scanner) enqueue(path, kind, source string, info fs.FileInfo, since time.Time) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return fmt.Errorf("o‘qib bo‘lmadi: %v", err)
	}
	name := filepath.Base(path)
	ext := strings.ToLower(filepath.Ext(name))
	if ext == ".bmp" || ext == ".tif" || ext == ".tiff" {
		img, _, err := image.Decode(bytes.NewReader(data))
		if err != nil {
			return fmt.Errorf("rasm formati o‘qilmadi: %v", err)
		}
		var buf bytes.Buffer
		if err := png.Encode(&buf, img); err != nil {
			return err
		}
		data = buf.Bytes()
		name = strings.TrimSuffix(name, filepath.Ext(name)) + ".png"
		ext = ".png"
	}
	if ext == ".jpeg" {
		ext = ".jpg"
	}
	// Olingan vaqt: fotoapparat — EXIF (kamera soati); rentgen — fayl vaqti (kompyuter soati, server bilan farqi to'g'rilanadi).
	taken := info.ModTime().Add(sc.app.skew())
	if kind == "image" && (ext == ".jpg") {
		if ex, ok := readExif(data); ok && !ex.Taken.IsZero() {
			taken = ex.Taken
		}
	}
	if source == "card" && taken.Before(since) {
		return nil // kartadagi eski rasm
	}
	if len(data) > 25<<20 {
		return fmt.Errorf("fayl 25 MB dan katta — yuborilmaydi")
	}
	it := SpoolItem{ID: newID(), Name: name, Kind: kind, TakenAt: taken, Source: source, Added: time.Now()}
	if kind == "xray" {
		it.Hint = dicomPatientName(strings.TrimSuffix(path, filepath.Ext(path)) + ".dcm")
		if it.Hint == "" && ext == ".dcm" {
			it.Hint = dicomPatientName(path)
		}
	}
	it.File = it.ID + ext
	if err := os.WriteFile(filepath.Join(sc.s.spoolDir(), it.File), data, 0o600); err != nil {
		return fmt.Errorf("navbatga yozib bo‘lmadi: %v", err)
	}
	if err := sc.s.spoolSave(it); err != nil {
		return err
	}
	sc.s.mu.Lock()
	sc.s.addEvent(Event{Name: name, Kind: kind, Status: "queued", Text: "navbatda — yuborilmoqda"})
	sc.s.mu.Unlock()
	sc.app.kick()
	return nil
}
