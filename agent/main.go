// Tish Duxtir agenti — rentgen (Handy datchik) va fotoapparat (Canon) rasmlarini
// avtomatik Tish Duxtir dasturidagi bemor kartasiga yuboradi.
//
//   - Kuzatiladigan papkalar: Handy dasturi rasm saqlaydigan papka (Rentgen) va Canon Image Transfer Utility
//     rasm tushiradigan papka (Foto). SD karta qo'yilsa — undagi yangi rasmlar ham olinadi.
//   - Internet bo'lmasa — rasmlar navbatda saqlanadi va keyin yuboriladi.
//   - Oyna: http://127.0.0.1:47321 (faqat shu kompyuterdan).
package main

import (
	"flag"
	"fmt"
	"net"
	"net/http"
	"os"
	"time"
)

var Version = "1.1.0"

func main() {
	background := flag.Bool("background", false, "oynani ochmasdan ishga tushish (Windows yonganda)")
	dir := flag.String("data", "", "ma'lumotlar papkasi (sinov uchun)")
	flag.Parse()

	// Bitta nusxa: port band bo'lsa — agent allaqachon ishlayapti, faqat oynani ochamiz.
	ln, err := net.Listen("tcp", uiAddr)
	if err != nil && isDownloadedCopy() {
		// Yangi versiya yuklab olingan: eskisini to'xtatib, o'rniga o'rnatamiz.
		requestQuit()
		for i := 0; i < 20 && err != nil; i++ {
			time.Sleep(300 * time.Millisecond)
			ln, err = net.Listen("tcp", uiAddr)
		}
	}
	if err != nil {
		if !*background {
			openBrowser("http://" + uiAddr + "/")
		}
		return
	}
	if installSelf(*background) { // Windows: o'zini doimiy joyga ko'chirib, o'sha nusxani ishga tushiradi
		ln.Close()
		return
	}

	d := *dir
	if d == "" {
		d = dataDir()
	}
	s := openStore(d)
	if s.cfg.Autostart {
		if err := setAutostart(true); err != nil {
			fmt.Fprintln(os.Stderr, "autostart:", err)
		}
	}
	app := newApp(s)
	go serveUI(ln, &UI{s: s, app: app})
	go newScanner(s, app).loop()
	go app.statusLoop()
	go app.uploadLoop()

	if !*background {
		go func() { time.Sleep(300 * time.Millisecond); openBrowser("http://" + uiAddr + "/") }()
	}
	runTray(app) // Windows: pastki burchakdagi belgi; boshqa tizimlarda — shunchaki kutadi
}

func requestQuit() {
	req, _ := http.NewRequest("POST", "http://"+uiAddr+"/api/quit", nil)
	req.Header.Set("X-Agent-UI", "1")
	if res, err := (&http.Client{Timeout: 3 * time.Second}).Do(req); err == nil {
		res.Body.Close()
	}
}
