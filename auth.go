package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/alexedwards/argon2id"
	"github.com/jackc/pgx/v5"
)

const sessionSeconds = 86400
const rateWindow = time.Minute

type authAPI struct {
	store                             *postgresStore
	dummyHash                         string
	loginPeer, loginGlobal, modelUser *windowLimiter
	loginSlots                        chan struct{}
	sessionGlobal                     *windowLimiter
	sessionSlots                      chan struct{}
}

func newAuth(store *postgresStore) (*authAPI, error) {
	dummy, err := argon2id.CreateHash("unused", passwordParams)
	if err != nil {
		return nil, err
	}
	return &authAPI{store: store, dummyHash: dummy, loginSlots: make(chan struct{}, 2),
		loginPeer: newWindowLimiter(10, 4096, rateWindow), loginGlobal: newWindowLimiter(60, 1, rateWindow),
		sessionGlobal: newWindowLimiter(600, 1, rateWindow), sessionSlots: make(chan struct{}, 5),
		modelUser: newWindowLimiter(30, 4096, rateWindow)}, nil
}

func (a *authAPI) login(w http.ResponseWriter, r *http.Request) {
	peer, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		peer = "unknown"
	}
	now := time.Now()
	if !a.loginPeer.allow(peer, now) || !a.loginGlobal.allow("login", now) {
		retryLater(w, 429, 60, "rate_limited")
		return
	}
	var creds struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if !readJSON(w, r, 4<<10, &creds) {
		return
	}
	name := normalizeUsername(creds.Username)
	if !userName.MatchString(name) || len(creds.Password) == 0 || len(creds.Password) > 256 {
		apiError(w, 401, "invalid_credentials")
		return
	}
	select {
	case a.loginSlots <- struct{}{}:
		defer func() { <-a.loginSlots }()
	default:
		retryLater(w, 503, 1, "login_busy")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	id, digest, err := a.store.credentials(ctx, name)
	found := err == nil
	if errors.Is(err, pgx.ErrNoRows) {
		digest = a.dummyHash
	} else if err != nil {
		storageUnavailable(w)
		return
	}
	match, err := argon2id.ComparePasswordAndHash(creds.Password, digest)
	if err != nil {
		storageUnavailable(w)
		return
	}
	if !found || !match {
		apiError(w, 401, "invalid_credentials")
		return
	}
	var token [32]byte
	if _, err := rand.Read(token[:]); err != nil {
		apiError(w, 500, "internal_error")
		return
	}
	if err := a.store.startSession(ctx, id, sha256.Sum256(token[:])); err != nil {
		storageUnavailable(w)
		return
	}
	writeJSON(w, 200, struct {
		AccessToken string `json:"access_token"`
		TokenType   string `json:"token_type"`
		ExpiresIn   int    `json:"expires_in"`
	}{base64.RawURLEncoding.EncodeToString(token[:]), "Bearer", sessionSeconds})
}

func bearerHash(r *http.Request) ([sha256.Size]byte, bool) {
	parts := strings.Fields(r.Header.Get("Authorization"))
	if len(parts) != 2 || !strings.EqualFold(parts[0], "Bearer") || len(parts[1]) != base64.RawURLEncoding.EncodedLen(32) {
		return [sha256.Size]byte{}, false
	}
	raw, err := base64.RawURLEncoding.Strict().DecodeString(parts[1])
	if err != nil || len(raw) != 32 {
		return [sha256.Size]byte{}, false
	}
	return sha256.Sum256(raw), true
}

func unauthorized(w http.ResponseWriter) {
	w.Header().Set("WWW-Authenticate", `Bearer realm="vero-api"`)
	apiError(w, 401, "authentication_required")
}

func storageUnavailable(w http.ResponseWriter) {
	apiError(w, 503, "account_service_unavailable")
}

// Bound session checks before using the DB pool, leaving capacity for login.
func (a *authAPI) beginSessionCheck(w http.ResponseWriter) bool {
	if !a.sessionGlobal.allow("session", time.Now()) {
		retryLater(w, 429, 60, "rate_limited")
		return false
	}
	select {
	case a.sessionSlots <- struct{}{}:
		return true
	default:
		retryLater(w, 503, 1, "account_service_busy")
		return false
	}
}

func (a *authAPI) logout(w http.ResponseWriter, r *http.Request) {
	hash, ok := bearerHash(r)
	if !ok {
		unauthorized(w)
		return
	}
	if !a.beginSessionCheck(w) {
		return
	}
	defer func() { <-a.sessionSlots }()
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	ended, err := a.store.endSession(ctx, hash)
	if err != nil {
		storageUnavailable(w)
		return
	}
	if !ended {
		unauthorized(w)
		return
	}
	w.WriteHeader(204)
}

func (a *authAPI) protect(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		hash, ok := bearerHash(r)
		if !ok {
			unauthorized(w)
			return
		}
		if !a.beginSessionCheck(w) {
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
		id, err := a.store.sessionUser(ctx, hash)
		cancel()
		<-a.sessionSlots
		if errors.Is(err, pgx.ErrNoRows) {
			unauthorized(w)
			return
		}
		if err != nil {
			storageUnavailable(w)
			return
		}
		if !a.modelUser.allow(strconv.FormatInt(id, 10), time.Now()) {
			retryLater(w, 429, 60, "rate_limited")
			return
		}
		next(w, r)
	}
}

type windowLimiter struct {
	mu                   sync.Mutex
	endsAt               time.Time
	counts               map[string]int
	maxRequests, maxKeys int
	window               time.Duration
}

func newWindowLimiter(maxRequests, maxKeys int, window time.Duration) *windowLimiter {
	return &windowLimiter{counts: make(map[string]int), maxRequests: maxRequests, maxKeys: maxKeys, window: window}
}

func (l *windowLimiter) allow(key string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if !now.Before(l.endsAt) {
		clear(l.counts)
		l.endsAt = now.Add(l.window)
	}
	count, exists := l.counts[key]
	if count >= l.maxRequests || (!exists && len(l.counts) >= l.maxKeys) {
		return false
	}
	l.counts[key] = count + 1
	return true
}
