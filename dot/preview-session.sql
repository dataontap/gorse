CREATE TABLE IF NOT EXISTS session(sid varchar PRIMARY KEY, sess json NOT NULL, expire timestamp(6) NOT NULL);
CREATE INDEX IF NOT EXISTS session_expiry ON session(expire);
