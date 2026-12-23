package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestModelMediaNegotiation(t *testing.T) {
	for _, tc := range []struct{ path, input, media string }{
		{"/api/image", `{"prompt":"A leaf","steps":8,"size":512}`, "image/png"},
		{"/api/say", `{"text":"Hi","language":"en"}`, "audio/wav"},
	} {
		t.Run(tc.path, func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if !strings.Contains(r.Header.Get("Accept"), tc.media) {
					w.WriteHeader(406)
					return
				}
				w.Header().Set("Content-Type", tc.media)
				io.WriteString(w, "\x00\x01\x02")
			}))
			defer upstream.Close()
			g, err := newModelGateway(upstream.URL)
			if err != nil {
				t.Fatal(err)
			}
			mux := http.NewServeMux()
			g.routes(mux, func(h http.HandlerFunc) http.HandlerFunc { return h })
			r := httptest.NewRequest("POST", tc.path, strings.NewReader(tc.input))
			r.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			mux.ServeHTTP(w, r)
			if w.Code != 200 || w.Header().Get("Content-Type") != tc.media || w.Body.String() != "\x00\x01\x02" {
				t.Fatalf("expected unchanged media response, got %d %q", w.Code, w.Body.String())
			}
		})
	}
}
