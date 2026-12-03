package main

// Server bilan aloqa: ulash, holat, bemorlar ro'yxati, fayl yuborish.

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"os"
	"path/filepath"
	"strings"
	"time"
)

var httpc = &http.Client{Timeout: 120 * time.Second}

// Server javob bergan xato (4xx/5xx); tarmoq xatosidan farqlash uchun.
type apiErr struct {
	Status int
	Msg    string
}

func (e *apiErr) Error() string { return e.Msg }

func doReq(method, url, token string, body io.Reader, ctype string, out any) error {
	req, err := http.NewRequest(method, url, body)
	if err != nil {
		return err
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if ctype != "" {
		req.Header.Set("Content-Type", ctype)
	}
	req.Header.Set("X-Agent-Version", Version)
	req.Header.Set("User-Agent", "TishDuxtirAgent/"+Version)
	res, err := httpc.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(res.Body, 50<<20))
	if res.StatusCode >= 300 {
		var e struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(b, &e)
		if e.Error == "" {
			e.Error = fmt.Sprintf("Server xatosi (%d)", res.StatusCode)
		}
		return &apiErr{res.StatusCode, e.Error}
	}
	if out != nil {
		return json.Unmarshal(b, out)
	}
	return nil
}

func isAuthErr(err error) bool {
	var ae *apiErr
	return errors.As(err, &ae) && ae.Status == 401
}

// Server rad etgan fayl (qayta yuborish foyda bermaydi).
func isRejected(err error) bool {
	var ae *apiErr
	return errors.As(err, &ae) && ae.Status >= 400 && ae.Status < 500 && ae.Status != 401 && ae.Status != 429 && ae.Status != 408
}

type pairResp struct {
	Token  string `json:"token"`
	Agent  string `json:"agent"`
	Org    string `json:"org"`
	Branch string `json:"branch"`
}

func apiPair(server, code, name string) (pairResp, error) {
	var r pairResp
	b, _ := json.Marshal(map[string]string{"code": code, "name": name, "version": Version})
	err := doReq("POST", server+"/api/agent/pair", "", bytes.NewReader(b), "application/json", &r)
	return r, err
}

type serverSession struct {
	PatientID   string    `json:"patient_id"`
	PatientName string    `json:"patient_name"`
	CardNumber  string    `json:"card_number"`
	StartedAt   time.Time `json:"started_at"`
	Xray        int       `json:"xray"`
	Photo       int       `json:"photo"`
}
type statusResp struct {
	Agent      string         `json:"agent"`
	Org        string         `json:"org"`
	Branch     string         `json:"branch"`
	ServerTime time.Time      `json:"server_time"`
	Session    *serverSession `json:"session"`
}

func apiStatus(server, token string) (statusResp, error) {
	var r statusResp
	err := doReq("GET", server+"/api/agent/status", token, nil, "", &r)
	return r, err
}

func apiPatients(server, token string) (Cache, error) {
	var r Cache
	err := doReq("GET", server+"/api/agent/patients", token, nil, "", &r)
	r.At = time.Now()
	return r, err
}

type uploadResp struct {
	Status      string `json:"status"` // patient | inbox | duplicate
	PatientName string `json:"patient_name"`
}

func apiUpload(server, token string, it SpoolItem, path, patientID, label string) (uploadResp, error) {
	var r uploadResp
	data, err := os.ReadFile(path)
	if err != nil {
		return r, &apiErr{400, "Navbatdagi fayl topilmadi"}
	}
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	_ = w.WriteField("kind", it.Kind)
	_ = w.WriteField("taken_at", it.TakenAt.UTC().Format(time.RFC3339))
	_ = w.WriteField("name", it.Name)
	if patientID != "" {
		_ = w.WriteField("patient_id", patientID)
	}
	if label != "" {
		_ = w.WriteField("label", label)
	}
	h := textproto.MIMEHeader{}
	h.Set("Content-Disposition", fmt.Sprintf(`form-data; name="file"; filename="%s"`, strings.ReplaceAll(filepath.Base(it.Name), `"`, "")))
	h.Set("Content-Type", mimeOf(it.Name))
	fw, _ := w.CreatePart(h)
	_, _ = fw.Write(data)
	_ = w.Close()
	err = doReq("POST", server+"/api/agent/upload", token, &buf, w.FormDataContentType(), &r)
	return r, err
}

func mimeOf(name string) string {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".png":
		return "image/png"
	case ".dcm":
		return "application/dicom"
	default:
		return "image/jpeg"
	}
}
