-- ───── LOCK & STATEMENT BOUNDS ──────────────────────────────
-- No BEGIN or COMMIT here: db-migrate opens one transaction around this file and its own migrations-row
-- delete, so the two commit together. A BEGIN inside would only warn, and its COMMIT would land early.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- ───── RESTORE NAIVE TIMESTAMP (INTERPRETED AS UTC) ──────────────────────────────
-- Lossless for rows written under UTC; see the up migration for the others.
ALTER TABLE follows
  ALTER COLUMN created_on TYPE TIMESTAMP WITHOUT TIME ZONE USING created_on AT TIME ZONE 'UTC';

ALTER TABLE likes
  ALTER COLUMN created_at TYPE TIMESTAMP WITHOUT TIME ZONE USING created_at AT TIME ZONE 'UTC';

ALTER TABLE posts
  ALTER COLUMN created_at TYPE TIMESTAMP WITHOUT TIME ZONE USING created_at AT TIME ZONE 'UTC',
  ALTER COLUMN updated_at TYPE TIMESTAMP WITHOUT TIME ZONE USING updated_at AT TIME ZONE 'UTC';

ALTER TABLE refresh_tokens
  ALTER COLUMN created_at TYPE TIMESTAMP WITHOUT TIME ZONE USING created_at AT TIME ZONE 'UTC',
  ALTER COLUMN expires_at TYPE TIMESTAMP WITHOUT TIME ZONE USING expires_at AT TIME ZONE 'UTC',
  ALTER COLUMN revoked_at TYPE TIMESTAMP WITHOUT TIME ZONE USING revoked_at AT TIME ZONE 'UTC';

ALTER TABLE users
  ALTER COLUMN created_at TYPE TIMESTAMP WITHOUT TIME ZONE USING created_at AT TIME ZONE 'UTC',
  ALTER COLUMN updated_at TYPE TIMESTAMP WITHOUT TIME ZONE USING updated_at AT TIME ZONE 'UTC';
