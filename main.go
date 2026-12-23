package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/term"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(ctx context.Context, args []string) error {
	mode := "serve"
	switch {
	case len(args) == 0:
	case len(args) == 1 && args[0] == "migrate":
		mode = "migrate"
	case len(args) == 2 && args[0] == "create-user":
		mode = "create-user"
	default:
		return errors.New("usage: vero [migrate | create-user USERNAME]")
	}
	var gateway *modelGateway
	if mode == "serve" {
		var err error
		gateway, err = newModelGateway(os.Getenv("VERO_HF_URL"))
		if err != nil {
			return err
		}
	}
	dbURL := os.Getenv("VERO_DATABASE_URL")
	if dbURL == "" {
		return errors.New("VERO_DATABASE_URL is required")
	}
	config, err := pgxpool.ParseConfig(dbURL)
	if err != nil {
		return errors.New("invalid VERO_DATABASE_URL")
	}
	config.MaxConns = 8
	config.MinConns = 0
	config.ConnConfig.ConnectTimeout = 5 * time.Second
	startup, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	pool, err := pgxpool.NewWithConfig(startup, config)
	if err != nil {
		return errors.New("could not initialize PostgreSQL pool")
	}
	defer pool.Close()
	if err := pool.Ping(startup); err != nil {
		return errors.New("could not connect to PostgreSQL; check VERO_DATABASE_URL and TLS settings")
	}
	store := &postgresStore{pool: pool}
	switch mode {
	case "migrate":
		if err := store.migrate(startup); err != nil {
			return errors.New("could not apply schema; check PostgreSQL role and schema permissions")
		}
		fmt.Println("Schema ready.")
		return nil
	case "create-user":
		cancel()
		password, err := promptPassword(ctx)
		if err != nil {
			return err
		}
		dbCtx, stop := context.WithTimeout(ctx, 10*time.Second)
		defer stop()
		if err := store.createUser(dbCtx, args[1], password); err != nil {
			return err
		}
		fmt.Println("User created.")
		return nil
	}
	_, err = pool.Exec(startup, `SELECT u.password_hash,s.token_hash FROM vero_users u JOIN vero_sessions s ON s.user_id=u.id LIMIT 0`)
	if err != nil {
		return errors.New("account tables unavailable; run migrate and check PostgreSQL permissions")
	}
	cancel()
	if err := logInit(os.Getenv("VERO_LOG_FILE")); err != nil {
		return errors.New("could not open VERO_LOG_FILE")
	}
	defer logClose()
	auth, err := newAuth(store)
	if err != nil {
		return errors.New("could not initialize authentication")
	}
	addr := os.Getenv("VERO_ADDR")
	if addr == "" {
		addr = "127.0.0.1:8080"
	}
	return serve(ctx, addr, buildHandler(auth, gateway))
}

func promptPassword(ctx context.Context) (string, error) {
	fd := int(os.Stdin.Fd())
	if !term.IsTerminal(fd) {
		return "", errors.New("create-user requires an interactive terminal")
	}
	state, err := term.MakeRaw(fd)
	if err != nil {
		return "", errors.New("could not configure password prompt")
	}
	// Only this goroutine owns terminal state. A signal can cancel the CLI
	// even while the reader is blocked, and raw-mode Ctrl+C is handled by term.
	defer func() { _ = term.Restore(fd, state) }()
	type result struct {
		password string
		err      error
	}
	done := make(chan result, 1)
	go func() {
		tty := term.NewTerminal(struct {
			io.Reader
			io.Writer
		}{os.Stdin, os.Stderr}, "")
		password, err := tty.ReadPassword("Password: ")
		if err != nil && !errors.Is(err, term.ErrPasteIndicator) {
			done <- result{err: errors.New("password prompt cancelled or unreadable")}
			return
		}
		confirmation, err := tty.ReadPassword("Confirm password: ")
		if err != nil && !errors.Is(err, term.ErrPasteIndicator) {
			done <- result{err: errors.New("password prompt cancelled or unreadable")}
			return
		}
		if password != confirmation {
			done <- result{err: errors.New("passwords did not match")}
			return
		}
		done <- result{password: password}
	}()
	select {
	case <-ctx.Done():
		return "", errors.New("password prompt cancelled")
	case res := <-done:
		return res.password, res.err
	}
}
