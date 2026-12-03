-- Tokens get a public id (so one can be named, listed and revoked without its secret), a display
-- prefix and an optional expiry. Existing rows are backfilled.
ALTER TABLE tokens ADD COLUMN id TEXT;
ALTER TABLE tokens ADD COLUMN prefix TEXT;
ALTER TABLE tokens ADD COLUMN expires_at TEXT;
UPDATE tokens SET id = 'tok_' || lower(hex(randomblob(6))) WHERE id IS NULL;
CREATE UNIQUE INDEX tokens_id ON tokens(id);
