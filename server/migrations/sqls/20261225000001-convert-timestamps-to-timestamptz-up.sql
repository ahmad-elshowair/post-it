-- ───── LOCK & STATEMENT BOUNDS ──────────────────────────────
-- No BEGIN or COMMIT here: db-migrate opens one transaction around this file and its own migrations-row
-- insert, so the two commit together. A BEGIN inside would only warn, and its COMMIT would land early.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- ───── CONVERT 9 APPLICATION COLUMNS (migrations.run_on EXCLUDED) ──────────────────────────────
-- Existing values are read as UTC. In a database whose rows were written under another zone Z they shift
-- by Z's offset, so such a database is dumped before this runs.
-- PostgreSQL preserves DEFAULT expressions, NOT NULL constraints, indexes, and unrelated triggers.
-- Multi-column tables are altered in one statement so each table is rewritten once.
ALTER TABLE follows
  ALTER COLUMN created_on TYPE TIMESTAMPTZ USING created_on AT TIME ZONE 'UTC';

ALTER TABLE likes
  ALTER COLUMN created_at TYPE TIMESTAMPTZ USING created_at AT TIME ZONE 'UTC';

ALTER TABLE posts
  ALTER COLUMN created_at TYPE TIMESTAMPTZ USING created_at AT TIME ZONE 'UTC',
  ALTER COLUMN updated_at TYPE TIMESTAMPTZ USING updated_at AT TIME ZONE 'UTC';

ALTER TABLE refresh_tokens
  ALTER COLUMN created_at TYPE TIMESTAMPTZ USING created_at AT TIME ZONE 'UTC',
  ALTER COLUMN expires_at TYPE TIMESTAMPTZ USING expires_at AT TIME ZONE 'UTC',
  ALTER COLUMN revoked_at TYPE TIMESTAMPTZ USING revoked_at AT TIME ZONE 'UTC';

ALTER TABLE users
  ALTER COLUMN created_at TYPE TIMESTAMPTZ USING created_at AT TIME ZONE 'UTC',
  ALTER COLUMN updated_at TYPE TIMESTAMPTZ USING updated_at AT TIME ZONE 'UTC';
