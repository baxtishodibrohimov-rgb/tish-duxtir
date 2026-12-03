package main

// DICOM (.dcm) fayldan bemor ismini (0010,0010 PatientName) o'qish — faqat yordamchi ma'lumot:
// "Rasm olish" bosilmagan rentgen "Kelgan rasmlar"ga tushganda Handy'dagi ism ko'rsatiladi.

import (
	"bytes"
	"encoding/binary"
	"io"
	"os"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/encoding/charmap"
)

func dicomPatientName(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	b, _ := io.ReadAll(io.LimitReader(f, 256<<10)) // bemor ma'lumoti fayl boshida, rasm ma'lumotidan oldin
	return parseDicomName(b)
}

func parseDicomName(b []byte) string {
	if len(b) < 132 || string(b[128:132]) != "DICM" {
		return ""
	}
	tag := []byte{0x10, 0x00, 0x10, 0x00} // (0010,0010) little endian
	for from := 132; ; {
		i := bytes.Index(b[from:], tag)
		if i < 0 {
			return ""
		}
		p := from + i + 4
		from = p
		var raw []byte
		if p+4 <= len(b) && string(b[p:p+2]) == "PN" { // aniq VR: "PN" + 2 bayt uzunlik
			n := int(binary.LittleEndian.Uint16(b[p+2:]))
			if p+4+n > len(b) || n > 256 {
				continue
			}
			raw = b[p+4 : p+4+n]
		} else if p+4 <= len(b) { // yashirin VR: 4 bayt uzunlik
			n := int(binary.LittleEndian.Uint32(b[p:]))
			if n <= 0 || n > 256 || p+4+n > len(b) {
				continue
			}
			raw = b[p+4 : p+4+n]
		} else {
			return ""
		}
		return cleanName(raw)
	}
}

func cleanName(raw []byte) string {
	raw = bytes.TrimRight(raw, "\x00 ")
	if len(raw) == 0 {
		return ""
	}
	s := string(raw)
	if !utf8.Valid(raw) { // eski dasturlar kirill harflarini Windows-1251 da yozadi
		if d, err := charmap.Windows1251.NewDecoder().Bytes(raw); err == nil {
			s = string(d)
		}
	}
	s = strings.Join(strings.Fields(strings.NewReplacer("^", " ", "=", " ").Replace(s)), " ")
	switch strings.ToLower(s) {
	case "", "anonymous", "anon", "unknown", "noname":
		return ""
	}
	if len([]rune(s)) > 80 {
		s = string([]rune(s)[:80])
	}
	return s
}
