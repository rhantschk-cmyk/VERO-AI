package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestLoginLifecycle(t *testing.T) {
	store := testPostgres(t)
	if err := store.createUser(t.Context(), "test-user", "a sufficiently long test password"); err != nil {
		t.Fatal(err)
	}
	a, err := newAuth(store)
	if err != nil {
		t.Fatal(err)
	}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" {
			t.Error("session leaked upstream")
		}
		w.Write([]byte(`{"models":[]}`))
	}))
	defer upstream.Close()
	gateway, err := newModelGateway(upstream.URL)
	if err != nil {
		t.Fatal(err)
	}
	handler := buildHandler(a, gateway)
	request := func(method, path, body, token string) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		if body != "" {
			r.Header.Set("Content-Type", "application/json")
		}
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Header().Get("Cache-Control") != "no-store" {
			t.Error("response may be cached")
		}
		return w
	}
	check := func(w *httptest.ResponseRecorder, status int) {
		t.Helper()
		if w.Code != status {
			t.Fatalf("want %d, got %d: %s", status, w.Code, w.Body)
		}
	}
	check(request("GET", "/api/models", "", ""), 401)
	wrong := request("POST", "/api/login", `{"username":"test-user","password":"wrong password"}`, "")
	unknown := request("POST", "/api/login", `{"username":"nonexistent","password":"wrong password"}`, "")
	check(wrong, 401)
	check(unknown, 401)
	if wrong.Body.String() != unknown.Body.String() {
		t.Fatal("login errors differ")
	}
	login := func() string {
		w := request("POST", "/api/login", `{"username":"TEST-USER","password":"a sufficiently long test password"}`, "")
		check(w, 200)
		var data struct {
			AccessToken string `json:"access_token"`
			TokenType   string `json:"token_type"`
			ExpiresIn   int    `json:"expires_in"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &data); err != nil || data.AccessToken == "" || data.TokenType != "Bearer" || data.ExpiresIn != 86400 {
			t.Fatalf("invalid login response: %v", err)
		}
		return data.AccessToken
	}
	token := login()
	check(request("GET", "/api/models", "", token), 200)
	check(request("POST", "/api/logout", "", token), 204)
	check(request("GET", "/api/models", "", token), 401)
	expired := login()
	if _, err := store.pool.Exec(t.Context(), `UPDATE vero_sessions SET expires_at = now() - interval '1 second'`); err != nil {
		t.Fatal(err)
	}
	check(request("GET", "/api/models", "", expired), 401)
}

func TestRateLimiter(t *testing.T) {
	limiter := newWindowLimiter(2, 2, time.Minute)
	now := time.Unix(1000, 0)
	if !limiter.allow("a", now) || !limiter.allow("a", now) || limiter.allow("a", now) || !limiter.allow("b", now) || limiter.allow("c", now) {
		t.Fatal("window or key cap not enforced")
	}
	if !limiter.allow("c", now.Add(time.Minute)) {
		t.Fatal("window did not reset")
	}
}

func TestSessionBudgetPrecedesDatabase(t *testing.T) {
	a, err := newAuth(nil)
	if err != nil {
		t.Fatal(err)
	}
	for a.sessionGlobal.allow("session", time.Now()) {
	}
	for _, h := range []http.HandlerFunc{a.logout, a.protect(func(http.ResponseWriter, *http.Request) { t.Fatal("model called") })} {
		r := httptest.NewRequest("POST", "/api/logout", nil)
		r.Header.Set("Authorization", "Bearer "+strings.Repeat("A", 43))
		w := httptest.NewRecorder()
		h(w, r)
		if w.Code != 429 {
			t.Fatalf("expected rate limit before database access, got %d", w.Code)
		}
	}
}

func TestLoginRateLimitUsesPeer(t *testing.T) {
	auth, err := newAuth(nil)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i <= 10; i++ {
		r := httptest.NewRequest("POST", "/api/login", nil)
		r.Header.Set("X-Forwarded-For", time.Unix(int64(i), 0).String())
		w := httptest.NewRecorder()
		auth.login(w, r)
		want := 415
		if i == 10 {
			want = 429
		}
		if w.Code != want {
			t.Fatalf("request %d: want %d got %d", i, want, w.Code)
		}
	}
}
