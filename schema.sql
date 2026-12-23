CREATE TABLE IF NOT EXISTS vero_users (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    username text UNIQUE NOT NULL CHECK (username ~ '^[a-z0-9][a-z0-9_-]{2,31}$'),
    password_hash text NOT NULL
);

CREATE TABLE IF NOT EXISTS vero_sessions (
    token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
    user_id bigint NOT NULL REFERENCES vero_users(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS vero_sessions_expiry_idx ON vero_sessions (expires_at);
CREATE INDEX IF NOT EXISTS vero_sessions_user_idx ON vero_sessions (user_id);
