# Go-Backend of VERO-AI Webapp
This is a seperate Repo for the Backend written in Go.

## Planned (This is only the Structure I'd (rhantschk-cmyk) recommend)
- API (ask(model, promt), etc)
- Account DB and Rate-Limits (optional; PostgreSQL)
- Logging (Seperate Logs Directory for API calls (no personal data only debug information), Logins (only username, no password))

### IMPORTANT (Privacy)
Passwords are encrypted with Argon2id; Future API Keys or Secrets are encrypted with decryptable Encoders like Base64 and some other stuff as they will be used by the Backend.
