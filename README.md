# VERO-AI backend

Go API for PostgreSQL-backed login and the team's Hugging Face model service. No public registration, and prompts are not stored in PostgreSQL or logged by this backend. Model inputs are sent to the configured model service.

## Run locally

Requires Go (see `go.mod`) and a PostgreSQL database dedicated to VERO. Keep the database URL in your environment or secret manager, not in Git.

```sh
export VERO_DATABASE_URL='postgresql://vero@127.0.0.1:5432/vero?sslmode=disable'
export VERO_HF_URL='https://lkonshu-vero-3-0-models.hf.space'
go run . migrate
go run . create-user alice
go run .
```

The URL above is for a local development database; adapt authentication to your local setup. `create-user` prompts for a password without echoing it (at least 15 characters, at most 256 bytes). For production, use `sslmode=verify-full` for remote PostgreSQL, a separate migration/provisioning role, and a runtime role with `SELECT` on `vero_users` and `SELECT`, `INSERT`, `DELETE` on `vero_sessions`. Use a trusted schema, and run migrations with the same search path as the runtime role.

`VERO_ADDR` defaults to `127.0.0.1:8080`. Put the service behind an HTTPS reverse proxy before exposing it; do not expose its plain HTTP listener. For a web client, serve the frontend and `/api` on the same origin. There are no permissive CORS headers. `VERO_LOG_FILE` is optional; the application does not log credentials, request bodies, or bearer tokens. Redact those at the reverse proxy too.

## API

Send `Content-Type: application/json` for POSTs with JSON bodies. Login returns `{"access_token":"…","token_type":"Bearer","expires_in":86400}`. Send `Authorization: Bearer <access_token>` on the other routes. Tokens expire after 24 hours; logout revokes the token used on that request. Store tokens as credentials, not in a URL or logs.

| Method | Path | JSON request | Success |
| --- | --- | --- | --- |
| POST | `/api/login` | `{"username":"alice","password":"…"}` | `200` with bearer token |
| POST | `/api/logout` | No body | `204` |
| GET | `/api/models` | No body | `200` with `{"models":[{"id":"team/model","name":"Model"}]}` |
| POST | `/api/chat` | `{"message":"Hi","model":"team/model","search":false}` | `200` with upstream JSON |
| POST | `/api/image` | `{"prompt":"A leaf","steps":8,"size":512,"seed":0}` | `200` with upstream JSON or PNG/JPEG/WebP |
| POST | `/api/say` | `{"text":"Hi","language":"en"}` | `200` with upstream JSON or WAV/MP3/Ogg |

Use IDs from the catalog for chat. The inference endpoints use the existing upstream request fields. They do not define a normalized response schema. Upstream failures return `502` or `504` without forwarding provider error bodies or headers. The gateway does not support streaming or follow redirects. Model responses are limited to 16 MiB and model JSON requests to 32 KiB. Image generation accepts `steps` 1–50, `size` 1–1024, and an optional signed 16-bit `seed` (default 0); `size` is sent unchanged to the provider.

Passwords use Argon2id and session tokens are stored only as SHA-256 digests. Rate limits are per process: 10 login requests per minute per immediate peer and 60 overall, plus 30 model requests per minute per account. At most two credential checks, five session database operations, and four upstream calls can run concurrently. Session database operations share a separate budget of 600 requests per minute. Forwarded IP headers are deliberately ignored; behind one reverse proxy, the peer limit is shared. Configure client-level and aggregate limits at the reverse proxy for public or multi-instance deployments.

## Tests

```sh
go test ./...
go vet ./...
# Include the login lifecycle using a disposable PostgreSQL database.
VERO_TEST_DATABASE_URL='postgresql://…' go test -race -count=1 ./...
```

The PostgreSQL test creates and removes its own schema. Automated model tests use a local HTTP upstream. The model catalog and one chat request to VERO-Mini-V3 were also verified through the backend against the test Space above. Image and voice were tested locally only.
