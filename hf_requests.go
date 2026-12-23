package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

const maxModelResponse = 16 << 20

var modelID = regexp.MustCompile(`^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)?$`)
var languageID = regexp.MustCompile(`^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$`)

type modelGateway struct {
	base   *url.URL
	client *http.Client
	slots  chan struct{}
}

func newModelGateway(raw string) (*modelGateway, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || (u.Path != "" && u.Path != "/") || u.RawPath != "" {
		return nil, errors.New("VERO_HF_URL must be an origin without credentials, path or query")
	}
	ip := net.ParseIP(u.Hostname())
	if u.Scheme != "https" && !(u.Scheme == "http" && ip.IsLoopback()) {
		return nil, errors.New("VERO_HF_URL requires HTTPS (HTTP only for a loopback IP)")
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.MaxResponseHeaderBytes = 64 << 10
	return &modelGateway{base: u, slots: make(chan struct{}, 4), client: &http.Client{
		Timeout: 45 * time.Second, Transport: transport,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}, nil
}

type Model struct {
	Name string `json:"name"`
	ID   string `json:"id"`
}
type ModelsResponse struct {
	Models []Model `json:"models"`
}
type TextParams struct {
	Message string `json:"message"`
	Model   string `json:"model"`
	Search  bool   `json:"search"`
}
type ImageParams struct {
	Prompt string `json:"prompt"`
	Steps  int16  `json:"steps"`
	Size   int32  `json:"size"`
	Seed   int16  `json:"seed"`
}
type VoiceParams struct {
	Text     string `json:"text"`
	Language string `json:"language"`
}

func (g *modelGateway) routes(mux *http.ServeMux, protect func(http.HandlerFunc) http.HandlerFunc) {
	mux.HandleFunc("GET /api/models", protect(g.models))
	mux.HandleFunc("POST /api/chat", protect(modelPost(g, "/api/chat", func(p TextParams) bool {
		return validText(p.Message, 16000) && len(p.Model) <= 128 && modelID.MatchString(p.Model)
	})))
	mux.HandleFunc("POST /api/image", protect(modelPost(g, "/api/image", func(p ImageParams) bool {
		return validText(p.Prompt, 4000) && p.Steps >= 1 && p.Steps <= 50 && p.Size >= 1 && p.Size <= 1024
	})))
	mux.HandleFunc("POST /api/say", protect(modelPost(g, "/api/say", func(p VoiceParams) bool {
		return validText(p.Text, 4000) && len(p.Language) <= 35 && languageID.MatchString(p.Language)
	})))
}

func validText(s string, maxLen int) bool { return len(s) <= maxLen && strings.TrimSpace(s) != "" }

func modelPost[T any](g *modelGateway, path string, valid func(T) bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var p T
		if !readJSON(w, r, 32<<10, &p) {
			return
		}
		if !valid(p) {
			apiError(w, 400, "invalid_model_input")
			return
		}
		encoded, err := json.Marshal(p)
		if err != nil {
			apiError(w, 500, "internal_error")
			return
		}
		g.forward(w, r, path, encoded)
	}
}

func (g *modelGateway) models(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodHead {
		w.Header().Set("Allow", "GET")
		apiError(w, 405, "method_not_allowed")
		return
	}
	g.forward(w, r, "/api/models", nil)
}

func (g *modelGateway) forward(w http.ResponseWriter, r *http.Request, path string, body []byte) {
	select {
	case g.slots <- struct{}{}:
		defer func() { <-g.slots }()
	default:
		retryLater(w, 503, 1, "model_service_busy")
		return
	}
	u := *g.base
	u.Path = path
	req, err := http.NewRequestWithContext(r.Context(), r.Method, u.String(), bytes.NewReader(body))
	if err != nil {
		upstreamError(w, err)
		return
	}
	req.Header.Set("Accept", "application/json")
	if media := modelMedia[path]; len(media) > 0 {
		req.Header.Set("Accept", "application/json, "+strings.Join(media, ", "))
	}
	if len(body) > 0 {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := g.client.Do(req)
	if err != nil {
		upstreamError(w, err)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		upstreamError(w, nil)
		return
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxModelResponse+1))
	if err != nil || len(data) > maxModelResponse {
		upstreamError(w, err)
		return
	}
	if path == "/api/models" {
		var catalog ModelsResponse
		if json.Unmarshal(data, &catalog) != nil || catalog.Models == nil {
			upstreamError(w, nil)
			return
		}
		for _, m := range catalog.Models {
			if m.Name == "" || m.ID == "" {
				upstreamError(w, nil)
				return
			}
		}
		writeJSON(w, 200, catalog)
		return
	}
	if json.Valid(data) {
		w.Header().Set("Content-Type", "application/json")
	} else {
		media, _, _ := mime.ParseMediaType(resp.Header.Get("Content-Type"))
		if len(data) == 0 || !allowedModelMedia(path, media) {
			upstreamError(w, nil)
			return
		}
		w.Header().Set("Content-Type", media)
		w.Header().Set("Content-Disposition", "attachment")
	}
	_, _ = w.Write(data)
}

var modelMedia = map[string][]string{
	"/api/image": {"image/png", "image/jpeg", "image/webp"},
	"/api/say":   {"audio/wav", "audio/x-wav", "audio/mpeg", "audio/ogg"},
}

func allowedModelMedia(path, media string) bool {
	for _, allowed := range modelMedia[path] {
		if allowed == media {
			return true
		}
	}
	return false
}

func upstreamError(w http.ResponseWriter, err error) {
	var timeout net.Error
	if errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &timeout) && timeout.Timeout()) {
		apiError(w, 504, "model_service_timeout")
		return
	}
	apiError(w, 502, "model_service_unavailable")
}
