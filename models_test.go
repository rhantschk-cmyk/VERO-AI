package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestModelGateway(t *testing.T) {
	for _, tc := range []struct {
		method, path, input, output string
		status                      int
	}{
		{"GET", "/api/models", "", `{"models":[{"name":"Test","id":"team/model"}]}`, 200},
		{"POST", "/api/chat", `{"message":"Hi","model":"team/model","search":false}`, `{"reply":"OK"}`, 200},
		{"POST", "/api/image", `{"prompt":"A leaf","steps":8,"size":512,"seed":0}`, `{"image":"example"}`, 200},
		{"POST", "/api/say", `{"text":"Hi","language":"en"}`, `{"audio":"example"}`, 200},
		{"POST", "/api/chat", `{"message":" ","model":"team/model"}`, "", 400},
		{"POST", "/api/chat", `{"message":"Hi","model":"team/model","extra":1}`, "", 400},
		{"POST", "/api/chat", `{"message":"Hi","model":"team/model"} {}`, "", 400},
		{"POST", "/api/chat", strings.Repeat(" ", 40<<10), "", 413},
	} {
		t.Run(tc.path+"/"+http.StatusText(tc.status)+"/"+tc.input[:min(32, len(tc.input))], func(t *testing.T) {
			calls := make(chan struct{}, 1)
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls <- struct{}{}
				if r.Method != tc.method || r.URL.Path != tc.path || r.Header.Get("Authorization") != "" {
					t.Errorf("unexpected upstream request: %s %s", r.Method, r.URL)
				}
				body, err := io.ReadAll(r.Body)
				if err != nil || string(body) != tc.input {
					t.Errorf("upstream request body: %q, %v", body, err)
				}
				w.Header().Set("Content-Type", "application/json")
				io.WriteString(w, tc.output)
			}))
			defer upstream.Close()
			g, err := newModelGateway(upstream.URL)
			if err != nil {
				t.Fatal(err)
			}
			mux := http.NewServeMux()
			g.routes(mux, func(h http.HandlerFunc) http.HandlerFunc { return h })
			r := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.input))
			r.Header.Set("Content-Type", "application/json")
			r.Header.Set("Authorization", "Bearer local-session")
			w := httptest.NewRecorder()
			mux.ServeHTTP(w, r)
			if w.Code != tc.status {
				t.Fatalf("got %d, want %d: %s", w.Code, tc.status, w.Body)
			}
			if tc.status == 200 && (!json.Valid(w.Body.Bytes()) || strings.TrimSpace(w.Body.String()) != tc.output) {
				t.Fatalf("unexpected result %q", w.Body.String())
			}
			if (len(calls) == 1) != (tc.status == 200) {
				t.Fatal("unexpected upstream call count")
			}
		})
	}
}

func TestUpstreamFailureIsSanitized(t *testing.T) {
	for _, tc := range []struct {
		code int
		body string
	}{
		{503, "provider internal diagnostic"}, {302, "redirect"}, {200, "<html>not JSON</html>"}, {200, `{"unexpected":[]}`},
	} {
		upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/api/models" {
				t.Error("followed redirect")
			}
			w.Header().Set("Location", "/unexpected")
			w.WriteHeader(tc.code)
			io.WriteString(w, tc.body)
		}))
		g, err := newModelGateway(upstream.URL)
		if err != nil {
			upstream.Close()
			t.Fatal(err)
		}
		w := httptest.NewRecorder()
		g.models(w, httptest.NewRequest("GET", "/api/models", nil))
		upstream.Close()
		if w.Code != 502 || !strings.Contains(w.Body.String(), "model_service_unavailable") || strings.Contains(w.Body.String(), tc.body) {
			t.Fatalf("unexpected response %d %q", w.Code, w.Body.String())
		}
	}
}
