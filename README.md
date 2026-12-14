# Go-Backend of VERO-AI Webapp
This is a seperate Repo for the Backend written in Go.

## Planned (This is only the Structure I'd (rhantschk-cmyk) recommend)
- API (ask(model, promt), etc)
- Account DB and Rate-Limits (optional; PostgreSQL)
- Logging (Seperate Logs Directory for API calls (no personal data only debug information), Logins (only username, no password))

### IMPORTANT (Privacy)
Passwords are encrypted with Argon2id; Future API Keys or Secrets are encrypted with decryptable Encoders like Base64 and some other stuff as they will be used by the Backend.

## Progress
- [x] Models can be listed. When the Program starts, it prints a banner, initializes Logging (VERO_LOG_FILE) and tests the connection to the model API (VERO_HF_URL)

## Tested and Verified 
Environment Variables work, API contact works:

```
VERO-AI feature/backend-foundation  ? ❯ export VERO_HF_URL="https://magmastudios-vero-3-0-models.hf.space"

VERO-AI feature/backend-foundation  ? ❯ go run .
==============================
0.0.1 VERO-AI Backend
==============================
[2026-12-14 15:56:21] -> Application started
[2026-12-14 15:56:22] -> [HF_Handler] Received Result
Name: VERO-Coder, ID: MagmaStudios/VERO-Coder
Name: VERO-Mini-V3, ID: MagmaStudios/VERO-Mini-V3
Name: VERO-Mini-V4-Expanded, ID: MagmaStudios/VERO-Mini-V4-Expanded
Name: VERO-Flare, ID: MagmaStudios/VERO-Flare
Name: VERO-Voice, ID: MagmaStudios/VERO-Voice
```



