package main

import (
	"context"
	"crypto/sha256"
	_ "embed"
	"errors"
	"regexp"
	"strings"

	"github.com/alexedwards/argon2id"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed schema.sql
var schema string

var userName = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{2,31}$`)
var errUserExists = errors.New("username already exists")
var passwordParams = &argon2id.Params{Memory: 64 * 1024, Iterations: 3, Parallelism: 2, SaltLength: 16, KeyLength: 32}

type postgresStore struct{ pool *pgxpool.Pool }

func normalizeUsername(s string) string { return strings.ToLower(strings.TrimSpace(s)) }

func (s postgresStore) migrate(ctx context.Context) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, schema)
		return err
	})
}

func (s postgresStore) createUser(ctx context.Context, username, password string) error {
	username = normalizeUsername(username)
	if !userName.MatchString(username) {
		return errors.New("username must be 3–32 characters: a-z, 0-9, _ or -, starting with a letter or digit")
	}
	if len([]rune(password)) < 15 || len(password) > 256 || strings.TrimSpace(password) == "" {
		return errors.New("password must contain at least 15 characters and at most 256 bytes")
	}
	digest, err := argon2id.CreateHash(password, passwordParams)
	if err != nil {
		return errors.New("could not hash password")
	}
	_, err = s.pool.Exec(ctx, `INSERT INTO vero_users (username,password_hash) VALUES ($1,$2)`, username, digest)
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		return errUserExists
	}
	if err != nil {
		return errors.New("could not create user; check database and schema")
	}
	return nil
}

func (s postgresStore) credentials(ctx context.Context, name string) (id int64, digest string, err error) {
	err = s.pool.QueryRow(ctx, `SELECT id,password_hash FROM vero_users WHERE username=$1`, name).Scan(&id, &digest)
	return
}

func (s postgresStore) startSession(ctx context.Context, id int64, hash [sha256.Size]byte) error {
	_, err := s.pool.Exec(ctx, `WITH expired AS (
  SELECT token_hash FROM vero_sessions WHERE expires_at <= now()
  ORDER BY expires_at, token_hash LIMIT 100
 ), pruned AS (
  DELETE FROM vero_sessions WHERE token_hash IN (SELECT token_hash FROM expired)
 ) INSERT INTO vero_sessions (token_hash,user_id,expires_at) VALUES ($1,$2,now()+($3 * interval '1 second'))`, hash[:], id, sessionSeconds)
	return err
}

func (s postgresStore) sessionUser(ctx context.Context, hash [sha256.Size]byte) (int64, error) {
	var id int64
	err := s.pool.QueryRow(ctx, `SELECT user_id FROM vero_sessions WHERE token_hash=$1 AND expires_at>now()`, hash[:]).Scan(&id)
	return id, err
}

func (s postgresStore) endSession(ctx context.Context, hash [sha256.Size]byte) (bool, error) {
	tag, err := s.pool.Exec(ctx, `DELETE FROM vero_sessions WHERE token_hash=$1 AND expires_at>now()`, hash[:])
	return tag.RowsAffected() == 1, err
}
