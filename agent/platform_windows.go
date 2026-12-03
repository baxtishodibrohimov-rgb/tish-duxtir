//go:build windows

package main

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"fyne.io/systray"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const autostartSupported = true
const runKey = `Software\Microsoft\Windows\CurrentVersion\Run`
const runName = "TishDuxtirAgent"

func hidden(c *exec.Cmd) *exec.Cmd {
	c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000} // CREATE_NO_WINDOW
	return c
}

func openBrowser(url string) {
	_ = hidden(exec.Command("rundll32", "url.dll,FileProtocolHandler", url)).Start()
}

func installedPath() string {
	d := os.Getenv("LOCALAPPDATA")
	if d == "" {
		d = dataDir()
	}
	return filepath.Join(d, "TishDuxtir", "TishDuxtirAgent.exe")
}

func selfPath() string {
	p, _ := os.Executable()
	if r, err := filepath.EvalSymlinks(p); err == nil {
		p = r
	}
	return p
}

func isDownloadedCopy() bool { return !strings.EqualFold(selfPath(), installedPath()) }

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	tmp := dst + ".new"
	out, err := os.Create(tmp)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	out.Close()
	_ = os.Remove(dst)
	return os.Rename(tmp, dst)
}

// Yuklab olingan nusxa ishga tushirilsa: doimiy joyga (%LOCALAPPDATA%\TishDuxtir) ko'chiradi, ish stolida yorliq yaratadi
// va o'sha nusxani ishga tushiradi. Yangilashda ham shu ishlaydi (eski nusxa avval to'xtatiladi).
func installSelf(background bool) bool {
	if !isDownloadedCopy() {
		return false
	}
	dst := installedPath()
	_ = os.MkdirAll(filepath.Dir(dst), 0o755)
	var err error
	for i := 0; i < 10; i++ { // eski nusxa endigina to'xtagan bo'lsa — fayl bir zum band bo'lishi mumkin
		if err = copyFile(selfPath(), dst); err == nil {
			break
		}
		time.Sleep(500 * time.Millisecond)
	}
	if err != nil {
		return false // o'rnatib bo'lmadi — shu joyidan ishlayveradi
	}
	desktopShortcut(dst)
	args := []string{}
	if background {
		args = append(args, "--background")
	}
	return exec.Command(dst, args...).Start() == nil
}

func desktopShortcut(target string) {
	ps := fmt.Sprintf(`$s=(New-Object -ComObject WScript.Shell).CreateShortcut([Environment]::GetFolderPath('Desktop')+'\Tish Duxtir agenti.lnk');$s.TargetPath='%s';$s.Save()`,
		strings.ReplaceAll(target, "'", "''"))
	_ = hidden(exec.Command("powershell", "-NoProfile", "-NonInteractive", "-Command", ps)).Run()
}

func setAutostart(on bool) error {
	k, _, err := registry.CreateKey(registry.CURRENT_USER, runKey, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer k.Close()
	if !on {
		_ = k.DeleteValue(runName)
		return nil
	}
	exe := selfPath()
	if _, err := os.Stat(installedPath()); err == nil {
		exe = installedPath()
	}
	return k.SetStringValue(runName, `"`+exe+`" --background`)
}

func pickFolder() (string, error) {
	ps := `Add-Type -AssemblyName System.Windows.Forms; $o=New-Object System.Windows.Forms.Form -Property @{TopMost=$true}; ` +
		`$d=New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description='Rasmlar saqlanadigan papkani tanlang'; ` +
		`if($d.ShowDialog($o) -eq 'OK'){[Console]::OutputEncoding=[Text.Encoding]::UTF8; Write-Output $d.SelectedPath}`
	out, err := hidden(exec.Command("powershell", "-NoProfile", "-STA", "-Command", ps)).Output()
	if err != nil {
		return "", errors.New("Papka tanlash oynasini ochib bo‘lmadi — yo‘lni qo‘lda yozing")
	}
	p := strings.TrimSpace(string(out))
	if p == "" {
		return "", errors.New("Papka tanlanmadi")
	}
	return p, nil
}

// SD karta (olinadigan disk) ildizlari: ichida DCIM papkasi borlari.
func cardRoots() []string {
	var out []string
	mask, err := windows.GetLogicalDrives()
	if err != nil {
		return nil
	}
	for i := 3; i < 26; i++ { // D: dan
		if mask&(1<<uint(i)) == 0 {
			continue
		}
		root := string(rune('A'+i)) + `:\`
		p, _ := windows.UTF16PtrFromString(root)
		if windows.GetDriveType(p) != windows.DRIVE_REMOVABLE {
			continue
		}
		if st, err := os.Stat(root + "DCIM"); err == nil && st.IsDir() {
			out = append(out, root)
		}
	}
	return out
}

// ---- Pastki burchakdagi belgi (tray) ----

func trayIcon(c color.RGBA) []byte {
	const n = 32
	img := image.NewRGBA(image.Rect(0, 0, n, n))
	for y := 0; y < n; y++ {
		for x := 0; x < n; x++ {
			dx, dy := float64(x)-15.5, float64(y)-15.5
			if math.Hypot(dx, dy) <= 15 {
				img.Set(x, y, c)
			}
		}
	}
	// oq "tish": yuqorida keng, pastda ikki ildiz
	white := color.RGBA{255, 255, 255, 255}
	for y := 8; y < 25; y++ {
		for x := 9; x < 23; x++ {
			in := y < 17 && math.Hypot(float64(x)-15.5, float64(y)-12) <= 7.5
			root := y >= 15 && ((x >= 10 && x <= 14) || (x >= 17 && x <= 21)) && y <= 24-(abs(x-15)/4)
			if in || root {
				img.Set(x, y, white)
			}
		}
	}
	var pb bytes.Buffer
	_ = png.Encode(&pb, img)
	// ICO konteyner (ichida PNG)
	var b bytes.Buffer
	_ = binary.Write(&b, binary.LittleEndian, []uint16{0, 1, 1})
	b.Write([]byte{n, n, 0, 0})
	_ = binary.Write(&b, binary.LittleEndian, []uint16{1, 32})
	_ = binary.Write(&b, binary.LittleEndian, []uint32{uint32(pb.Len()), 22})
	b.Write(pb.Bytes())
	return b.Bytes()
}

func abs(x int) int {
	if x < 0 {
		return -x
	}
	return x
}

func runTray(app *App) {
	okIcon := trayIcon(color.RGBA{0, 161, 219, 255})
	offIcon := trayIcon(color.RGBA{180, 83, 9, 255})
	systray.Run(func() {
		systray.SetIcon(okIcon)
		systray.SetTooltip("Tish Duxtir agenti")
		mOpen := systray.AddMenuItem("Oynani ochish", "")
		systray.AddSeparator()
		mQuit := systray.AddMenuItem("To‘xtatish", "Agentni to‘xtatish (rasmlar yuborilmay qoladi)")
		systray.SetOnTapped(func() { openBrowser("http://" + uiAddr + "/") })
		go func() {
			for {
				select {
				case <-mOpen.ClickedCh:
					openBrowser("http://" + uiAddr + "/")
				case <-mQuit.ClickedCh:
					systray.Quit()
					return
				}
			}
		}()
		go func() {
			last := ""
			for {
				q := 0
				for _, it := range app.s.spoolList() {
					if !it.Failed {
						q++
					}
				}
				app.mu.Lock()
				on, unauth := app.online, app.unauth
				app.mu.Unlock()
				tip := "Tish Duxtir agenti — aloqa bor"
				if !on {
					tip = "Tish Duxtir agenti — internet yo‘q"
				} else if unauth {
					tip = "Tish Duxtir agenti — qayta ulash kerak"
				}
				if q > 0 {
					tip += fmt.Sprintf(" · navbatda %d ta", q)
				}
				if tip != last {
					systray.SetTooltip(tip)
					if on && !unauth {
						systray.SetIcon(okIcon)
					} else {
						systray.SetIcon(offIcon)
					}
					last = tip
				}
				time.Sleep(3 * time.Second)
			}
		}()
	}, func() { os.Exit(0) })
}
