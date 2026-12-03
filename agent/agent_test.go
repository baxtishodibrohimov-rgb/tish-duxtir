package main

import (
	"encoding/binary"
	"os"
	"path/filepath"
	"testing"
)

func dcm(name []byte, explicit bool) []byte {
	b := make([]byte, 128)
	b = append(b, "DICM"...)
	b = append(b, 0x08, 0x00, 0x20, 0x00, 'D', 'A', 8, 0) // (0008,0020) StudyDate
	b = append(b, "20261203"...)
	b = append(b, 0x10, 0x00, 0x10, 0x00)
	if explicit {
		b = append(b, 'P', 'N')
		b = binary.LittleEndian.AppendUint16(b, uint16(len(name)))
	} else {
		b = binary.LittleEndian.AppendUint32(b, uint32(len(name)))
	}
	return append(b, name...)
}

func TestDicomName(t *testing.T) {
	if got := parseDicomName(dcm([]byte("Aliyev^Vali "), true)); got != "Aliyev Vali" {
		t.Fatalf("explicit: %q", got)
	}
	if got := parseDicomName(dcm([]byte("Karimova^Dilnoza"), false)); got != "Karimova Dilnoza" {
		t.Fatalf("implicit: %q", got)
	}
	// Windows-1251: "Иванов"
	if got := parseDicomName(dcm([]byte{0xC8, 0xE2, 0xE0, 0xED, 0xEE, 0xE2}, true)); got != "Иванов" {
		t.Fatalf("cp1251: %q", got)
	}
	if got := parseDicomName(dcm([]byte("Anonymous"), true)); got != "" {
		t.Fatalf("anon: %q", got)
	}
	if got := parseDicomName([]byte("not dicom")); got != "" {
		t.Fatalf("bad: %q", got)
	}
}

func TestSiblingAndDirs(t *testing.T) {
	d := t.TempDir()
	_ = os.WriteFile(filepath.Join(d, "30-31-168.jpg"), []byte("x"), 0o600)
	_ = os.WriteFile(filepath.Join(d, "30-31-168.dcm"), []byte("x"), 0o600)
	_ = os.WriteFile(filepath.Join(d, "solo.dcm"), []byte("x"), 0o600)
	if !hasImageSibling(filepath.Join(d, "30-31-168.dcm")) {
		t.Fatal("juftlik topilmadi")
	}
	if hasImageSibling(filepath.Join(d, "solo.dcm")) {
		t.Fatal("yolg'iz dcm")
	}
	if !skipDir("Screenshots") || !skipDir("Снимки экрана") || skipDir("2026_12_03") {
		t.Fatal("skipDir")
	}
}
