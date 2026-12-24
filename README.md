# VERO AI — frontend v2 (Magma Studios)

A self-contained, zero-dependency frontend for **VERO AI** that plugs into Raphael's Go backend on
`feature/backend-foundation` using same-origin `/api/*` routes.

Everything ships in three files — no CDNs, no external fonts, no build step, works offline and can be
served straight from the same origin as the Go server:

| File | What it is |
| --- | --- |
| `index.html` | App shell, inline SVG sprite/logo/icons, chat / images / voice workspaces, connection panel, dialogs |
| `styles.css` | Obsidian + ember magma design system, v2 components (quick prompts, model picker, connection panel), animations, responsive layout (1440 px → 390 px) |
| `app.js` | Vanilla JS: i18n (ES/EN), auth/session, `/api/*` client, model metadata, safe Markdown, chat history, image & voice studios |
| `screens/` | Local Playwright verification screenshots (kept in the handoff workspace, not part of the repo commit) |

---

## 1. Backend contract (verified against `origin/feature/backend-foundation`)

Checked line by line in `build_server.go`, `request_handler.go`, `auth.go`, `hf_requests.go`,
`accounts.go` and `main.go` on `origin/feature/backend-foundation` (commit `c68e39a`):

- Every JSON POST **must** send `Content-Type: application/json` (`415 expected_application_json`
  otherwise), **must** be valid JSON (≤ 32 KiB for model routes, 4 KiB for login — `413
  request_too_large`), and **must not contain unknown fields** (`json.Decoder.DisallowUnknownFields`
  → `400 invalid_json`). The frontend sends exactly the documented fields on every call.
- All routes except `POST /api/login` require `Authorization: Bearer <token>` and answer `401
  authentication_required` with `WWW-Authenticate: Bearer realm="vero-api"` when missing/invalid.
- The Go server only mounts `/api/*`; it does **not** serve static files and sends **no CORS
  headers**. Its `securityHeaders` middleware adds `Cache-Control: no-store`,
  `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` and
  `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; sandbox` to every response it
  serves — so static files must be served by the reverse proxy, never through the Go handler.

| UI action | Request | Backend validation / limits | Handled responses |
| --- | --- | --- | --- |
| Sign in | `POST /api/login` · `{"username","password"}` | body ≤ 4 KiB, unknown fields rejected; username normalised `^[a-z0-9][a-z0-9_-]{2,31}$` | `200 {"access_token","token_type":"Bearer","expires_in":86400}`; `401 invalid_credentials`; `429 rate_limited` (`Retry-After: 60`); `503 login_busy` (`Retry-After: 1`); `503 account_service_unavailable`; `500 internal_error` |
| Sign out | `POST /api/logout` · no body, bearer header | bearer token must decode to 32 bytes | `204`; `401`; `429`; `503 account_service_busy` |
| Load models | `GET /api/models` · bearer header | session check, 30 model requests/min per account (`429`) | `200 {"models":[{"id","name"}]}`; `502 model_service_unavailable`; `504 model_service_timeout`; `503 model_service_busy` (`Retry-After: 1`). `HEAD` answers `405`. |
| Chat | `POST /api/chat` · `{"message","model","search"}` | `message` ≤ 16,000 bytes and not blank; `model` ≤ 128 chars and `^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)?$`; `search` boolean | `200` upstream JSON (real key: `answer`, plus `sources:[{title,url}]`, `model`, `provider`, `search_error`, `ms`); `400 invalid_model_input`; `502`/`504`; `503 model_service_busy`; `429` |
| Image | `POST /api/image` · `{"prompt","steps","size","seed"}` | `prompt` ≤ 4,000 bytes and not blank; `steps` int16 1–50; `size` int32 1–1024; `seed` int16 (−32768…32767). Upstream returns JSON in practice (`image_b64`, `mime`, `width`, `height`, `steps`, `prompt_used`, `seconds`) but the gateway also passes through binary `image/png|jpeg|webp` | Both JSON and binary handled |
| Voice | `POST /api/say` · `{"text","language"}` | `text` ≤ 4,000 bytes and not blank; `language` ≤ 35 chars and `^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$` | `200` upstream JSON (`audio_b64` WAV, `reply`, `sample_rate`, `seconds`, `ms`) or binary `audio/wav|x-wav|mpeg|ogg`; `400 invalid_model_input`; `502`/`504`; `503`; `429` |

Other details the frontend respects: `Authorization` is stored **only in `sessionStorage`** (cleared
on sign-out or tab close, never logged, never in a URL); media responses over 16 MiB are rejected;
`credentials: 'same-origin'`, `cache: 'no-store'`; client timeouts: 7 s probe, 95 s model calls (the
Go write timeout is 65 s and the upstream client timeout is 45 s). `401` clears the token and opens
the login dialog; `429` honours `Retry-After`; `502`/`504` show clean localized messages without
forwarding upstream bodies.

### Live model catalog (read-only check of `https://lkonshu-vero-3-0-models.hf.space`)

`GET /api/models` on the live Space (version **3.9.3**, checked 2026-12-24) returns:

| Name | ID | Size | Kind | Verified badge in the UI |
| --- | --- | --- | --- | --- |
| VERO-Mini-V5 | `MagmaStudios/VERO-Mini-V5` | 8B | chat | `Chat` |
| VERO-Coder-V2 | `MagmaStudios/VERO-Coder-V2` | 8B | chat | `Code` (Space blurb: 64.63% HumanEval) |
| VERO-Mini-V3 | `MagmaStudios/VERO-Mini-V3` | 1.5B | chat | `Fast` (Space blurb: “fast, direct…”) |
| VERO-Mini-V4-Expanded | `MagmaStudios/VERO-Mini-V4-Expanded` | 3B | chat | `Chat` |
| VERO-Flare | `MagmaStudios/VERO-Flare` | fotorrealismo · LoRA | image | `Image` |
| VERO-Voice | `MagmaStudios/VERO-Voice` | español + inglés · LoRA | voice | `Voice` |

Capabilities advertised by the Space: `chat`, `vision`, `image_generation`, `web_search`, `voice`;
`search.magsites` and `search.tavily` are both `false` at the moment. **The Go gateway re-marshals
`GET /api/models` into `{models:[{id,name}]}` only**, dropping `size`, `kind`, `capabilities` and
`version`. The frontend therefore keeps a small `MODEL_META` table (in `app.js`) keyed by those real
IDs to decorate the catalog with the verified size, kind, badge and localized blurb; IDs it does not
know (e.g. a different catalog behind a test mock) are shown as plain chat models without a badge.
The image and voice models stay out of the chat picker, because the Space's chat handler would
silently fall back to its default chat model if sent `VERO-Flare`/`VERO-Voice`. The connection panel
lists all six models and notes how many chat models the picker uses.

Upstream details taken from the Space's own `app.py` (read-only): `/api/image` maps `steps` to 1–10
(default 6) and `size` to **512 px when < 700, otherwise 768 px** — so the UI offers exactly
`512` and `768` and a 1–10 steps slider; `/api/say` only speaks `es` and `en` (anything else falls
back to Spanish), so the UI offers those two language chips; `/api/chat` answers with `answer` and
`sources`; `/api/image` answers `{ok, mode, image_b64, mime, width, height, steps, prompt_used,
seconds}`; `/api/say` answers `{ok, reply, audio_b64, sample_rate, seconds, ms}`. All of these
shapes are handled (plus the binary and other JSON variants).

---

## 2. Serving it with the Go backend (same origin)

The Go backend (`build_server.go`) only mounts `/api/*`; it does not serve static files and sends no
CORS headers. Put a reverse proxy in front so `/` serves this folder and `/api/*` goes to the Go
server (default `127.0.0.1:8080`, plain HTTP is for loopback only — terminate TLS at the proxy).
Because the Go middleware sets `Content-Security-Policy: default-src 'none'; sandbox` on its own
responses, static files must come from the proxy's `root`, not from the Go process.

**Caddy (simplest):**

```caddyfile
https://vero.example.com {
    root * /path/to/vero-ai-frontend
    file_server
    handle /api/* {
        reverse_proxy 127.0.0.1:8080
    }
}
```

**nginx:**

```nginx
server {
    listen 443 ssl;
    server_name vero.example.com;
    root /path/to/vero-ai-frontend;
    index index.html;

    location /api/ {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        # do not log Authorization headers or request bodies
    }
    location / {
        try_files $uri $uri/ /index.html;
    }
}
```

Then run the backend as its README describes:

```sh
export VERO_DATABASE_URL='postgresql://…'
export VERO_HF_URL='https://lkonshu-vero-3-0-models.hf.space'
go run . migrate
go run . create-user alice          # prompts for a 15+ character password
go run .                            # listens on 127.0.0.1:8080 by default
```

> The proxy must forward the `Authorization` request header untouched and should redact it from its
> own logs. The backend already sets `Cache-Control: no-store` and restrictive headers on `/api/*`.
> Drop-in checklist: copy `index.html`, `styles.css`, `app.js` (and this README) into the proxy's
> static root; nothing else is needed — no build, no env vars, no external requests.

**Static-only preview:** serving this folder with any static server (e.g. `python3 -m http.server`)
works for visual inspection. If `/api/models` doesn't answer with JSON, the UI shows **Not
connected**, explains in the connection panel that a static host has no Go backend (and that a
reverse proxy is required, since the API sends no CORS headers), and offers **Demo preview** —
clearly labelled, locally simulated outputs (never presented as live model output).

---

## 3. Frontend features (v2)

- **Chat empty state** — Magma Studios hero, a strip of the chat models currently in the catalog
  (verified badges + sizes), and **4 quick prompt chips** (Code, Reasoning, Ideas, Summary; ES/EN)
  that fill the composer and send in one click when signed in or in Demo preview (they fill and open
  sign-in when signed out).
- **Model picker v2** — custom popover listbox with model cards: name, size, verified badge
  (`Chat` / `Code` / `Fast`), localized blurb from the Space's own model descriptions and a check
  mark for the selected model. Keyboard: Enter/Space/click opens, ↑/↓ moves, Esc closes, outside
  click closes. A hidden native `<select>` remains the single source of truth for the chosen ID
  (persisted in `localStorage`).
- **Connection panel** (opened from the top pill — `Signed in` / `Signed out` / `Not connected` /
  `Demo preview` — or the sidebar account card):
  - Status matrix with a live dot per row: **Go backend · /api/*** (HTTP status + reachability),
    **Login session** (username + expiry, or no session), **Models loaded** (N in the catalog · M
    chat), **Upstream HF Space** (responding through the Go gateway / 502 unavailable / 504 timeout /
    503 busy / 429 / not reachable), **Last check** (real latency of the last `GET /api/models`, HTTP
    status and time) and **Last API call** (method, path, latency, HTTP status of the last call made
    in this tab — login, chat, image, voice, logout or models).
  - **“Re-test connection” / “Reprobar conexión”** button: re-runs `GET /api/models` (with the
    current token), refreshes every row and the latency in place, and keeps the panel open.
  - Contextual guidance: asleep/busy Space for `502`/`503`/`504` (open the Space once to wake it,
    wait 30–60 s, press Re-test; 45 s upstream timeout), static-host guidance for an HTML/404/network
    answer (run the Go server behind a reverse proxy; no CORS), signed-out hint, demo explanation,
    or a green “Everything looks connected”.
  - Model catalog list (all models from `GET /api/models` with their badges/kinds/sizes) and a note
    that image/voice models are not part of the chat picker. Includes the account actions (Sign in /
    Sign out), sessionStorage privacy note, Demo preview toggle when disconnected, and Close.
  - While signed in, if the probe returns `502`/`503`/`504` the chat composer shows a warning notice
    with Re-test and Connection actions; the session stays valid so recovery needs no re-login.
- **Images** — prompt + **4 preset chips** (Ember canyon, Neon rain, Golden portrait, Desert
  rider; ES/EN), `steps` 1–10 (default 6, VERO-Flare's real range), `size` 512 / 768 (its two real
  outputs; default 768), signed 16-bit seed with dice button, shimmer preview, metadata chips
  including the upstream's own `width × height`, `seconds` and `prompt_used`, download and a
  session-only recent gallery. Handles binary image responses and JSON (`image_b64`, data URL, raw
  base64 or URL).
- **Voice** — text, **language chips** limited to the two languages VERO-Voice really speaks
  (`Español` / `English`, codes `es` and `en`, following the UI language until the user picks one), live elapsed-time progress
  while generating (`Generating speech… 2.4 s`), animated waveform, native `<audio controls>`,
  download, metadata chips from the upstream response (`WAV`, bytes, audio seconds, sample rate,
  server ms, language, round-trip ms, spoken text). Handles binary WAV and JSON (`audio_b64`, data
  URL, raw base64 or URL).
- **Safe Markdown** — HTML escaped before rendering; fenced code blocks with Copy, inline code,
  bold, links (only `http(s)`), headings, lists and quotes. No raw HTML injection.
- **Chat** — local conversation history in `localStorage` (new, switch, delete, clear all),
  **Web search** toggle (`search: true/false`), Enter to send / Shift+Enter newline, UTF-8 byte
  counter, typing pulse, message copy, retry on error, optional source chips.
- **Account** — login dialog (CLI-provisioned accounts, 15+ character passwords, no public
  registration), connection pill, session expiry in the connection panel, **Sign out** (`POST
  /api/logout`).
- **Bilingual ES / EN** toggle persisted in `localStorage`; defaults to the browser language.
- **Design** — obsidian background with ember/magma glow, glass-subtle cards, sliding tab
  indicator, message fade-in, typing pulse, button press feedback, `prefers-reduced-motion`
  support; responsive off-canvas sidebar drawer under 960 px, zero horizontal overflow at 1440 px
  and 390 px (including the model popover and the connection panel).
- **Privacy** — token in `sessionStorage` only (cleared on sign-out or tab close), never logged,
  never in a URL; history stays in `localStorage` on this device; one calm note in the composer
  instead of a blocking consent modal per message.

---

## 4. What changed vs the v1 frontend (and vs `main`)

| `main` (previous frontend) | v1 (`feature/frontend-redesign` initial commit) | This v2 |
| --- | --- | --- |
| `index.html` + `styles.css` + `features.css` + `features.js` + `integrations/supabase.js` | Single `index.html` + `styles.css` + `app.js` | Same three files; `features.js/css`, `integrations/` and `VERO-CONFIGURACION.md` remain untouched/not loaded |
| Loads Google Fonts | Zero external requests | Zero external requests |
| Guest mode with client-side credits and direct Hugging Face calls | Real accounts via Go backend, bearer token in `sessionStorage`, `GET /api/models` | Same + connection panel with real latency, Re-test, and 502/503/504 guidance |
| Chat only, consent modal per message | Chat + Images + Voice | Chat + Images + Voice with v2 empty state, quick prompts, model popover, image presets, voice language chips and live progress |
| English only | ES / EN | ES / EN for every new string |
| Two hardcoded models | Dynamic `<select>` from `/api/models` | Dynamic popover cards using the live catalog IDs with verified badges, sizes and blurbs; image/voice models filtered from chat |
| No image/voice support | Image studio (steps 1–50, sizes 256–1024) and voice language list of 13 codes | Steps 1–10 and sizes 512/768 (as VERO-Flare really renders); voice languages `es`/`en` (as VERO-Voice really speaks) |
| No offline story | **Not connected** + labelled **Demo preview** | Same, with the static-host explanation in the connection panel |

`VERO-CONFIGURACION.md` and `integrations/supabase.js` are left untouched on the branch (the new
`index.html` no longer loads them). `features.js` and `features.css` are removed in this branch
because the new `index.html` only loads `styles.css` and `app.js`.

---

## 5. Verification status

- **Automated, Playwright/Chromium (headless shell 1255) against a local static server with mocked
  same-origin `/api/*` routes, 7 suites — 314 checks passed, 0 failed:**
  1. `test_contract_happy_path` (1440, 165 checks) — signed-out probe, connection panel matrix and
     latency (HTTP 401 on the signed-out probe), Sign in from the panel, invalid → valid login with
     exact body/headers and password never logged, real 6-model catalog → 4 chat models in the
     native select and picker, badges `Chat/Code/Fast`, verified metadata (64.63% HumanEval blurb),
     image/voice filtering note, picker selection + persistence, welcome model strip, **quick prompt
     chip fills and sends in one click** with the exact prompt, real `answer` reply + Markdown/code
     copy/source chips, reply key variants (`answer`/`response`/`text`/`content`/`message` object),
     Shift+Enter newline, UTF-8 byte counter, image preset chip, steps 9 and size 768 exact numeric
     body, binary PNG, real upstream JSON (`image_b64` + `width/height/seconds/prompt_used` chips),
     data-URL and raw base64 JSON, no-image notice, seed/prompt validation, voice language chips
     (`es`/`en`), live progress text while generating, binary WAV + real upstream JSON
     (`audio_b64` + `sample_rate/seconds/ms/reply` chips), raw base64 JSON, no-audio notice, empty
     text notice, ES/EN toggle persisted (incl. quick chip/preset/voice hint translations, ES
     connection panel text and overflow), reload persistence, history new/delete/clear-all, sign
     out from the connection panel (no body, bearer header, 204, sessionStorage cleared).
  2. `test_connection_recheck_and_sleep` (1440, 25 checks) — healthy panel + catalog (6 items,
     image/voice kinds), Re-test connection calls `GET /api/models` again and refreshes latency,
     upstream `502` → “Unavailable · 502 (Space may be asleep)”, sleep guidance, models reset to 0,
     session stays valid, composer warning notice with 502; `503` busy; `504` timeout; recovery with
     Re-test (no re-login) restores 6 models; chat works again; last API call shows `POST /api/chat`
     with latency.
  3. `test_xss_markdown` (1440, 23 checks) — `<img onerror>`, `<script>`, `<svg onload>`,
     `<iframe>`, `javascript:`/`data:` links are escaped or dropped; only `http(s)` hrefs survive;
     inline code/fences keep literal markup as text.
  4. `test_errors` (1440, 17 checks) — `401` on chat clears the token, opens the login modal and
     shows the session-expired bubble + toast; `429` with `Retry-After: 30`; `502` clean message
     without leaking an injected upstream body, retry succeeds; `504`; image `502` and voice `429`
     notices.
  5. `test_disconnected_demo` (1440, 40 checks) — static-host HTML answer → **Not connected**,
     panel shows static-host status and reverse-proxy guidance, Demo preview with the 4 real chat IDs
     and labelled simulated quick-prompt + chat + image + voice outputs with zero `/api/chat`,
     `/api/image`, `/api/say` calls; toggle off from the notice and the panel; Re-test re-probes
     while disconnected.
  6. `test_mobile_390` (390×844, 33 checks) — off-canvas drawer, all tabs, model popover fits and
     closes with Escape, messages, images, voice, connection panel fits and shows models, sign-out
     from the panel, login modal via the panel's Sign in button, zero horizontal overflow.
  7. `test_login_screenshot_1440` (11 checks) — login modal note, password show/hide, empty-submit
     validation.
- **0 JS exceptions (`pageerror`) and 0 application console errors** across all suites. The
  browser's own network log (`Failed to load resource …`) appears only for the expected signed-out
  `401` probes and deliberately injected `429`/`502`/`503`/`504` responses.
- **0 horizontal overflow** at 1440 px and 390 px across all tabs, drawers, popover and modals
  (document scroll width plus per-element bounding-rect scan).
- Screenshots (regenerated by the suite, kept in `screens/`, not committed):
  `chat_empty_1440.png`, `chat_1440.png`, `chat_390.png`, `connection_panel_1440.png`,
  `images_1440.png`, `voice_1440.png`, `login_1440.png` (plus `images_390_extra.png`).
- **Verified live (read-only) against the upstream Space on 2026-12-24:** `GET
  https://lkonshu-vero-3-0-models.hf.space/api/models` (v3.9.3, 6 models), `/api/health`, `/api/diag`,
  and the Space's `app.py` route handlers/response shapes. No inference endpoint was called.
- **Not yet verified — pending a running Go + PostgreSQL server:** end-to-end login against the real
  `/api/login`, real `/api/models` through the gateway, real `/api/chat`, `/api/image`, `/api/say`
  responses through the Go proxy, logout revocation and the 401/429/502/503/504 paths against the
  live service. Every browser interaction in the list above used Playwright `page.route` mocks that
  mirror the verified Go contract and the verified upstream response shapes.

## 6. Browser support

Modern evergreen browsers (Chromium, Firefox, Safari 16+): uses native `<dialog>`, CSS custom
properties, `aspect-ratio`, `Intl.DisplayNames` (optional) and `TextEncoder`.
