package main

// JPEG ichidan rasm olingan vaqtni (EXIF DateTimeOriginal) o'qish. Fotoapparat soati bo'yicha yoziladi.

import (
	"encoding/binary"
	"strings"
	"time"
)

type exifInfo struct {
	Taken time.Time
	Make  string
}

func readExif(b []byte) (exifInfo, bool) {
	var out exifInfo
	if len(b) < 4 || b[0] != 0xFF || b[1] != 0xD8 {
		return out, false
	}
	i := 2
	for i+4 <= len(b) {
		if b[i] != 0xFF {
			return out, false
		}
		marker := b[i+1]
		if marker == 0xDA || marker == 0xD9 { // rasm ma'lumoti boshlandi — EXIF yo'q
			return out, false
		}
		size := int(binary.BigEndian.Uint16(b[i+2:]))
		if size < 2 || i+2+size > len(b) {
			return out, false
		}
		seg := b[i+4 : i+2+size]
		if marker == 0xE1 && len(seg) > 14 && string(seg[:6]) == "Exif\x00\x00" {
			return parseTiff(seg[6:])
		}
		i += 2 + size
	}
	return out, false
}

func parseTiff(t []byte) (exifInfo, bool) {
	var out exifInfo
	if len(t) < 8 {
		return out, false
	}
	var bo binary.ByteOrder
	switch string(t[:2]) {
	case "II":
		bo = binary.LittleEndian
	case "MM":
		bo = binary.BigEndian
	default:
		return out, false
	}
	str := func(count uint32, val []byte) string {
		var raw []byte
		if count <= 4 {
			raw = val[:count]
		} else {
			off := bo.Uint32(val)
			if int(off)+int(count) > len(t) {
				return ""
			}
			raw = t[off : off+count]
		}
		return strings.TrimRight(string(raw), "\x00 ")
	}
	type entry struct {
		tag, typ uint16
		count    uint32
		val      []byte
	}
	readIFD := func(off uint32) []entry {
		if int(off)+2 > len(t) {
			return nil
		}
		n := int(bo.Uint16(t[off:]))
		var es []entry
		for k := 0; k < n; k++ {
			p := int(off) + 2 + k*12
			if p+12 > len(t) {
				break
			}
			es = append(es, entry{bo.Uint16(t[p:]), bo.Uint16(t[p+2:]), bo.Uint32(t[p+4:]), t[p+8 : p+12]})
		}
		return es
	}
	var exifOff uint32
	var dt0 string
	for _, e := range readIFD(bo.Uint32(t[4:])) {
		switch e.tag {
		case 0x010F:
			out.Make = str(e.count, e.val)
		case 0x0132:
			dt0 = str(e.count, e.val)
		case 0x8769:
			exifOff = bo.Uint32(e.val)
		}
	}
	var dt, offs string
	if exifOff > 0 {
		for _, e := range readIFD(exifOff) {
			switch e.tag {
			case 0x9003:
				dt = str(e.count, e.val)
			case 0x9011:
				offs = str(e.count, e.val)
			}
		}
	}
	if dt == "" {
		dt = dt0
	}
	if dt == "" {
		return out, out.Make != ""
	}
	var tm time.Time
	var err error
	if offs != "" {
		tm, err = time.Parse("2006:01:02 15:04:05-07:00", dt+offs)
	}
	if offs == "" || err != nil {
		tm, err = time.ParseInLocation("2006:01:02 15:04:05", dt, time.Local)
	}
	if err == nil && tm.Year() > 2000 {
		out.Taken = tm
	}
	return out, true
}
