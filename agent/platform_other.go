//go:build !windows

package main

// Windows bo'lmagan tizimlar — faqat sinov uchun (agent Windows uchun mo'ljallangan).

import (
	"errors"
	"os"
	"os/exec"
	"strings"
)

const autostartSupported = false

func openBrowser(url string) { _ = exec.Command("xdg-open", url).Start() }

func installSelf(bool) bool { return false }

func isDownloadedCopy() bool { return false }

func setAutostart(bool) error { return nil }

func pickFolder() (string, error) { return "", errors.New("Papka yo‘lini qo‘lda yozing") }

// Sinov: AGENT_CARDS=/mnt/sd1:/mnt/sd2 — "kartalar" ildizlari.
func cardRoots() []string {
	var out []string
	for _, p := range strings.Split(os.Getenv("AGENT_CARDS"), ":") {
		if p == "" {
			continue
		}
		if st, err := os.Stat(p + "/DCIM"); err == nil && st.IsDir() {
			out = append(out, p)
		}
	}
	return out
}

func runTray(*App) { select {} }
