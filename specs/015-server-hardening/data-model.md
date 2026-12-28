# Data Model & Migration Design: Server Hardening & Known Gaps (Spec 015)

**Branch**: `015-server-hardening` | **Date**: 2026-12-25 | **Spec**: [spec.md](./spec.md) | **Research**: [research.md](./research.md)

Follows Constitution v1.7.0 Article IV (Relational Data Integrity): all schema changes go through version-managed `db-migrate` migrations; every transaction runs on one `PoolClient` connection.

---

## 1. Timestamp Conversion Inventory (`FR-001`, `FR-004`)

Verified on live `post_it_test` (`information_schema.columns`, `pg_trigger`, `pg_indexes`, `information_schema.views`) on `2026-12-25`:

| Table | Column | Current Type | Nullable | Default | Target Type | Dependent Objects Verified |
|---|---|---|---|---|---|---|
| `follows` | `created_on` | `timestamp without time zone` | `YES` | `now()` | `timestamp with time zone` | None (no index, no view, no trigger) |
| `likes` | `created_at` | `timestamp without time zone` | `YES` | `now()` | `timestamp with time zone` | None |
| `posts` | `created_at` | `timestamp without time zone` | `YES` | `now()` | `timestamp with time zone` | None (`trg_posts_search_vector` fires on `description` only) |
| `posts` | `updated_at` | `timestamp without time zone` | `YES` | `now()` | `timestamp with time zone` | None |
| `refresh_tokens` | `created_at` | `timestamp without time zone` | `NO` | `now()` | `timestamp with time zone` | None (`NOT NULL` + `DEFAULT now()` preserved) |
| `refresh_tokens` | `expires_at` | `timestamp without time zone` | `NO` | — | `timestamp with time zone` | None (`NOT NULL` preserved) |
| `refresh_tokens` | `revoked_at` | `timestamp without time zone` | `YES` | — | `timestamp with time zone` | None |
| `users` | `created_at` | `timestamp without time zone` | `YES` | `now()` | `timestamp with time zone` | None |
| `users` | `updated_at` | `timestamp without time zone` | `YES` | `now()` | `timestamp with time zone` | None |
| `migrations` | `run_on` | `timestamp without time zone` | `NO` | — | **UNTOUCHED** | `db-migrate` internal bookkeeping table |

- **Views in `public`**: `0` (verified via `information_schema.views`).
- **Non-UTC historical database warning**: Local PostgreSQL defaults to `Asia/Ho_Chi_Minh` (UTC+7). Interpreting existing naive timestamps via `AT TIME ZONE 'UTC'` is lossless for rows written under UTC. For any database whose rows were written under a non-UTC zone `Z`, those rows shift by `Z`'s offset from UTC. Take a `pg_dump` backup before running Migration 1 against `post_it` or production.

---

## 2. Migration 1: `20261225000001-convert-timestamps-to-timestamptz`

Split from Migration 2 so `ACCESS EXCLUSIVE` table rewrites are isolated from DML backfill and trigger creation (`research.md` R1).

### `server/migrations/20261225000001-convert-timestamps-to-timestamptz.js`

Follows the exact house wrapper pattern of `server/migrations/20260622095316-shares.js`:

```javascript
'use strict';

var dbm;
var type;
var seed;
var fs = require('fs');
var path = require('path');
var Promise;

/**
 * We receive the dbmigrate dependency from dbmigrate initially.
 * This enables us to not have to rely on NODE_PATH.
 */
exports.setup = function (options, seedLink) {
  dbm = options.dbmigrate;
  type = dbm.dataType;
  seed = seedLink;
  Promise = options.Promise;
};

exports.up = function (db) {
  var filePath = path.join(
    __dirname,
    'sqls',
    '20261225000001-convert-timestamps-to-timestamptz-up.sql',
  );
  return new Promise(function (resolve, reject) {
    fs.readFile(filePath, { encoding: 'utf-8' }, function (err, data) {
      if (err) return reject(err);
      resolve(data);
    });
  }).then(function (data) {
    return db.runSql(data);
  });
};

exports.down = function (db) {
  var filePath = path.join(
    __dirname,
    'sqls',
    '20261225000001-convert-timestamps-to-timestamptz-down.sql',
  );
  return new Promise(function (resolve, reject) {
    fs.readFile(filePath, { encoding: 'utf-8' }, function (err, data) {
      if (err) return reject(err);
      resolve(data);
    });
  }).then(function (data) {
    return db.runSql(data);
  });
};

exports._meta = {
  version: 1,
};
```

### `server/migrations/sqls/20261225000001-convert-timestamps-to-timestamptz-up.sql`

```sql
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
```

### `server/migrations/sqls/20261225000001-convert-timestamps-to-timestamptz-down.sql`

```sql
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
```

---

## 3. Migration 2: `20261225000002-counter-maintenance-triggers`

Mirrors `server/migrations/sqls/20260622095316-shares-up.sql:46-75`.

### `server/migrations/20261225000002-counter-maintenance-triggers.js`

Identical wrapper structure to Migration 1, pointing to `20261225000002-counter-maintenance-triggers-up.sql` and `20261225000002-counter-maintenance-triggers-down.sql`.

### `server/migrations/sqls/20261225000002-counter-maintenance-triggers-up.sql`

```sql
-- ───── LOCK & STATEMENT BOUNDS ──────────────────────────────
-- No BEGIN or COMMIT here: db-migrate opens one transaction around this file and its own migrations-row
-- insert, so the two commit together. A BEGIN inside would only warn, and its COMMIT would land early.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- ───── LIKES COUNTER TRIGGERS ──────────────────────────────
CREATE OR REPLACE FUNCTION maintain_like_count_on_insert()
RETURNS TRIGGER AS $$
BEGIN
  UPDATE posts
  SET number_of_likes = COALESCE(number_of_likes, 0) + 1
  WHERE post_id = NEW.post_id;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_maintain_like_count_on_insert
AFTER INSERT ON likes
FOR EACH ROW
EXECUTE FUNCTION maintain_like_count_on_insert();

CREATE OR REPLACE FUNCTION maintain_like_count_on_delete()
RETURNS TRIGGER AS $$
BEGIN
  -- Safe under ON DELETE CASCADE on posts: affects 0 rows when parent post is already gone.
  UPDATE posts
  SET number_of_likes = GREATEST(0, COALESCE(number_of_likes, 0) - 1)
  WHERE post_id = OLD.post_id;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_maintain_like_count_on_delete
AFTER DELETE ON likes
FOR EACH ROW
EXECUTE FUNCTION maintain_like_count_on_delete();

-- ───── BOOKMARKS COUNTER TRIGGERS ──────────────────────────────
CREATE OR REPLACE FUNCTION maintain_bookmark_count_on_insert()
RETURNS TRIGGER AS $$
BEGIN
  UPDATE posts
  SET number_of_bookmarks = COALESCE(number_of_bookmarks, 0) + 1
  WHERE post_id = NEW.post_id;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_maintain_bookmark_count_on_insert
AFTER INSERT ON bookmarks
FOR EACH ROW
EXECUTE FUNCTION maintain_bookmark_count_on_insert();

CREATE OR REPLACE FUNCTION maintain_bookmark_count_on_delete()
RETURNS TRIGGER AS $$
BEGIN
  -- Safe under ON DELETE CASCADE on posts: affects 0 rows when parent post is already gone.
  UPDATE posts
  SET number_of_bookmarks = GREATEST(0, COALESCE(number_of_bookmarks, 0) - 1)
  WHERE post_id = OLD.post_id;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_maintain_bookmark_count_on_delete
AFTER DELETE ON bookmarks
FOR EACH ROW
EXECUTE FUNCTION maintain_bookmark_count_on_delete();

-- ───── COMMENTS COUNTER TRIGGERS (INCLUDES REPLIES VIA CASCADE) ──────────────────────────────
CREATE OR REPLACE FUNCTION maintain_comment_count_on_insert()
RETURNS TRIGGER AS $$
BEGIN
  UPDATE posts
  SET number_of_comments = COALESCE(number_of_comments, 0) + 1
  WHERE post_id = NEW.post_id;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_maintain_comment_count_on_insert
AFTER INSERT ON comments
FOR EACH ROW
EXECUTE FUNCTION maintain_comment_count_on_insert();

CREATE OR REPLACE FUNCTION maintain_comment_count_on_delete()
RETURNS TRIGGER AS $$
BEGIN
  -- Fires once per deleted comment and once per cascaded reply.
  UPDATE posts
  SET number_of_comments = GREATEST(0, COALESCE(number_of_comments, 0) - 1)
  WHERE post_id = OLD.post_id;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_maintain_comment_count_on_delete
AFTER DELETE ON comments
FOR EACH ROW
EXECUTE FUNCTION maintain_comment_count_on_delete();

-- ───── FOLLOWS COUNTER TRIGGERS (DETERMINISTIC ASCENDING LOCK ORDER) ──────────────────────────────
CREATE OR REPLACE FUNCTION maintain_follow_counts_on_insert()
RETURNS TRIGGER AS $$
BEGIN
  -- Lock users rows in ascending user_id order to prevent mutual-follow deadlocks.
  IF NEW.user_id_following < NEW.user_id_followed THEN
    UPDATE users
    SET number_of_followings = COALESCE(number_of_followings, 0) + 1
    WHERE user_id = NEW.user_id_following;
    UPDATE users
    SET number_of_followers = COALESCE(number_of_followers, 0) + 1
    WHERE user_id = NEW.user_id_followed;
  ELSE
    UPDATE users
    SET number_of_followers = COALESCE(number_of_followers, 0) + 1
    WHERE user_id = NEW.user_id_followed;
    UPDATE users
    SET number_of_followings = COALESCE(number_of_followings, 0) + 1
    WHERE user_id = NEW.user_id_following;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_maintain_follow_counts_on_insert
AFTER INSERT ON follows
FOR EACH ROW
EXECUTE FUNCTION maintain_follow_counts_on_insert();

CREATE OR REPLACE FUNCTION maintain_follow_counts_on_delete()
RETURNS TRIGGER AS $$
BEGIN
  -- The same ascending order as the insert trigger: two users unfollowing each other at once lock the
  -- same row first, so they wait for each other instead of deadlocking.
  IF OLD.user_id_following < OLD.user_id_followed THEN
    UPDATE users
    SET number_of_followings = GREATEST(0, COALESCE(number_of_followings, 0) - 1)
    WHERE user_id = OLD.user_id_following;
    UPDATE users
    SET number_of_followers = GREATEST(0, COALESCE(number_of_followers, 0) - 1)
    WHERE user_id = OLD.user_id_followed;
  ELSE
    UPDATE users
    SET number_of_followers = GREATEST(0, COALESCE(number_of_followers, 0) - 1)
    WHERE user_id = OLD.user_id_followed;
    UPDATE users
    SET number_of_followings = GREATEST(0, COALESCE(number_of_followings, 0) - 1)
    WHERE user_id = OLD.user_id_following;
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_maintain_follow_counts_on_delete
AFTER DELETE ON follows
FOR EACH ROW
EXECUTE FUNCTION maintain_follow_counts_on_delete();

-- ───── POST_TAGS COUNTER TRIGGERS ──────────────────────────────
CREATE OR REPLACE FUNCTION maintain_tag_post_count_on_insert()
RETURNS TRIGGER AS $$
BEGIN
  UPDATE tags
  SET post_count = COALESCE(post_count, 0) + 1
  WHERE tag_id = NEW.tag_id;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_maintain_tag_post_count_on_insert
AFTER INSERT ON post_tags
FOR EACH ROW
EXECUTE FUNCTION maintain_tag_post_count_on_insert();

CREATE OR REPLACE FUNCTION maintain_tag_post_count_on_delete()
RETURNS TRIGGER AS $$
BEGIN
  UPDATE tags
  SET post_count = GREATEST(0, COALESCE(post_count, 0) - 1)
  WHERE tag_id = OLD.tag_id;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_maintain_tag_post_count_on_delete
AFTER DELETE ON post_tags
FOR EACH ROW
EXECUTE FUNCTION maintain_tag_post_count_on_delete();

-- ───── ONE-TIME BACKFILL ──────────────────────────────
-- Only the rows whose counters drifted are rewritten, and neither posts nor users has an updated_at
-- trigger, so no update time moves.
UPDATE posts p
SET
  number_of_likes = (SELECT COUNT(*)::int FROM likes l WHERE l.post_id = p.post_id),
  number_of_bookmarks = (SELECT COUNT(*)::int FROM bookmarks b WHERE b.post_id = p.post_id),
  number_of_comments = (SELECT COUNT(*)::int FROM comments c WHERE c.post_id = p.post_id),
  number_of_shares = (SELECT COUNT(*)::int FROM shares s WHERE s.original_post_id = p.post_id)
WHERE
  p.number_of_likes IS DISTINCT FROM (SELECT COUNT(*)::int FROM likes l WHERE l.post_id = p.post_id)
  OR p.number_of_bookmarks IS DISTINCT FROM (SELECT COUNT(*)::int FROM bookmarks b WHERE b.post_id = p.post_id)
  OR p.number_of_comments IS DISTINCT FROM (SELECT COUNT(*)::int FROM comments c WHERE c.post_id = p.post_id)
  OR p.number_of_shares IS DISTINCT FROM (SELECT COUNT(*)::int FROM shares s WHERE s.original_post_id = p.post_id);

UPDATE users u
SET
  number_of_followers = (SELECT COUNT(*)::int FROM follows f WHERE f.user_id_followed = u.user_id),
  number_of_followings = (SELECT COUNT(*)::int FROM follows f WHERE f.user_id_following = u.user_id)
WHERE
  u.number_of_followers IS DISTINCT FROM (SELECT COUNT(*)::int FROM follows f WHERE f.user_id_followed = u.user_id)
  OR u.number_of_followings IS DISTINCT FROM (SELECT COUNT(*)::int FROM follows f WHERE f.user_id_following = u.user_id);

UPDATE tags t
SET post_count = (SELECT COUNT(*)::int FROM post_tags pt WHERE pt.tag_id = t.tag_id)
WHERE t.post_count IS DISTINCT FROM (SELECT COUNT(*)::int FROM post_tags pt WHERE pt.tag_id = t.tag_id);

-- ───── ENFORCE NOT NULL ON FORMERLY NULLABLE COUNTERS ──────────────────────────────
ALTER TABLE posts
  ALTER COLUMN number_of_likes SET NOT NULL,
  ALTER COLUMN number_of_comments SET NOT NULL;

ALTER TABLE users
  ALTER COLUMN number_of_followers SET NOT NULL,
  ALTER COLUMN number_of_followings SET NOT NULL;

-- ───── NON-NEGATIVE CHECK CONSTRAINTS ──────────────────────────────
-- Each is added only where its name is free, so a database that already carries one is not stopped.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_posts_number_of_likes') THEN
    ALTER TABLE posts ADD CONSTRAINT chk_posts_number_of_likes CHECK (number_of_likes >= 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_posts_number_of_comments') THEN
    ALTER TABLE posts ADD CONSTRAINT chk_posts_number_of_comments CHECK (number_of_comments >= 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_users_number_of_followers') THEN
    ALTER TABLE users ADD CONSTRAINT chk_users_number_of_followers CHECK (number_of_followers >= 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_users_number_of_followings') THEN
    ALTER TABLE users ADD CONSTRAINT chk_users_number_of_followings CHECK (number_of_followings >= 0);
  END IF;
END $$;
```

### `server/migrations/sqls/20261225000002-counter-maintenance-triggers-down.sql`

```sql
-- ───── LOCK & STATEMENT BOUNDS ──────────────────────────────
-- No BEGIN or COMMIT here: db-migrate opens one transaction around this file and its own migrations-row
-- delete, so the two commit together. A BEGIN inside would only warn, and its COMMIT would land early.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- ───── DROP CHECK CONSTRAINTS & RESTORE NULLABILITY ──────────────────────────────
ALTER TABLE posts DROP CONSTRAINT IF EXISTS chk_posts_number_of_likes;
ALTER TABLE posts DROP CONSTRAINT IF EXISTS chk_posts_number_of_comments;
ALTER TABLE users DROP CONSTRAINT IF EXISTS chk_users_number_of_followers;
ALTER TABLE users DROP CONSTRAINT IF EXISTS chk_users_number_of_followings;

ALTER TABLE posts
  ALTER COLUMN number_of_likes DROP NOT NULL,
  ALTER COLUMN number_of_comments DROP NOT NULL;

ALTER TABLE users
  ALTER COLUMN number_of_followers DROP NOT NULL,
  ALTER COLUMN number_of_followings DROP NOT NULL;

-- ───── DROP TRIGGERS & FUNCTIONS ──────────────────────────────
DROP TRIGGER IF EXISTS trg_maintain_tag_post_count_on_delete ON post_tags;
DROP FUNCTION IF EXISTS maintain_tag_post_count_on_delete();
DROP TRIGGER IF EXISTS trg_maintain_tag_post_count_on_insert ON post_tags;
DROP FUNCTION IF EXISTS maintain_tag_post_count_on_insert();

DROP TRIGGER IF EXISTS trg_maintain_follow_counts_on_delete ON follows;
DROP FUNCTION IF EXISTS maintain_follow_counts_on_delete();
DROP TRIGGER IF EXISTS trg_maintain_follow_counts_on_insert ON follows;
DROP FUNCTION IF EXISTS maintain_follow_counts_on_insert();

DROP TRIGGER IF EXISTS trg_maintain_comment_count_on_delete ON comments;
DROP FUNCTION IF EXISTS maintain_comment_count_on_delete();
DROP TRIGGER IF EXISTS trg_maintain_comment_count_on_insert ON comments;
DROP FUNCTION IF EXISTS maintain_comment_count_on_insert();

DROP TRIGGER IF EXISTS trg_maintain_bookmark_count_on_delete ON bookmarks;
DROP FUNCTION IF EXISTS maintain_bookmark_count_on_delete();
DROP TRIGGER IF EXISTS trg_maintain_bookmark_count_on_insert ON bookmarks;
DROP FUNCTION IF EXISTS maintain_bookmark_count_on_insert();

DROP TRIGGER IF EXISTS trg_maintain_like_count_on_delete ON likes;
DROP FUNCTION IF EXISTS maintain_like_count_on_delete();
DROP TRIGGER IF EXISTS trg_maintain_like_count_on_insert ON likes;
DROP FUNCTION IF EXISTS maintain_like_count_on_insert();
```

> Note on `chk_posts_number_of_bookmarks`, `chk_posts_number_of_shares`, and `chk_tags_post_count`: already exist in migrations `20261211025417`, `20260622095316`, and `20260509111659`, so they are not recreated or dropped by Migration 2.

---

## 4. Counter Maintenance & Model Deduplication Matrix (`FR-005–FR-011`, `FR-019`)

| Counter Column | Source Table | Existing CHECK | Trigger Pair | Model `UPDATE` Removed |
|---|---|---|---|---|
| `posts.number_of_likes` | `likes` | `chk_posts_number_of_likes` (new) | `trg_maintain_like_count_on_{insert,delete}` | `server/src/models/like.ts:72-81` (also drops `updated_at = NOW()`) |
| `posts.number_of_bookmarks` | `bookmarks` | `chk_posts_number_of_bookmarks` (existing) | `trg_maintain_bookmark_count_on_{insert,delete}` | `server/src/models/bookmark.ts:65-72, 89-96` (also drops `updated_at = NOW()`) |
| `posts.number_of_comments` | `comments` | `chk_posts_number_of_comments` (new) | `trg_maintain_comment_count_on_{insert,delete}` | `server/src/models/comments.ts:23-26, 91-94` |
| `posts.number_of_shares` | `shares` | `chk_posts_number_of_shares` (existing) | `trg_maintain_share_count_on_{insert,delete}` (existing, `20260622095316`) | None (already trigger-only; reconciled in backfill) |
| `users.number_of_followers` | `follows` | `chk_users_number_of_followers` (new) | `trg_maintain_follow_counts_on_{insert,delete}` | `server/src/models/follow.ts:60-63, 105-108` |
| `users.number_of_followings` | `follows` | `chk_users_number_of_followings` (new) | `trg_maintain_follow_counts_on_{insert,delete}` | `server/src/models/follow.ts:56-59, 101-104` |
| `tags.post_count` | `post_tags` | `chk_tags_post_count` (existing) | `trg_maintain_tag_post_count_on_{insert,delete}` | `server/src/models/tag.ts:64-66, 74-76, 87-91` (`decrementPostCount` deleted) & `server/src/models/post.ts:239-253` |

**Cascade verification notes**:
- Deleting a `user` cascades to `posts`, `likes`, `bookmarks`, `comments` (+ replies), `follows`, `shares`, `post_tags` (via deleted user's posts), `user_roles`, `refresh_tokens`, `conversation_user_state`, `user_blocks`, and `reports` (`messages.sender_id`/`recipient_id` use `ON DELETE SET NULL`).
- Deleting a `post` cascades to `likes`, `bookmarks`, `comments`, `shares`, `post_tags`. Child triggers targeting the deleted `posts` row affect `0` rows safely; `post_tags` trigger decrements `tags.post_count`.
- Deleting a parent `comment` with `k` replies cascades `k + 1` `AFTER DELETE FOR EACH ROW` invocations, decrementing `posts.number_of_comments` by `k + 1`.
- Zero triggers touch `posts.updated_at` or `users.updated_at`.

---

## 5. Connection, Transaction & Lock Architecture Diagrams (Article IV, `FR-012`, `FR-013`, `FR-020`)

### Single-`PoolClient` Propagation Flow

```mermaid
flowchart TD
  Pool["pg Pool (options: '-c TimeZone=UTC', max: 20)"]
  Pool -->|"1 PoolClient"| UUpdate["UserModel.update"]
  UUpdate -->|"same client"| ULock["SELECT email, password FOR UPDATE"]
  UUpdate -->|"same client"| UBuild["buildUpdateQuery RETURNING SELF_USER_COLUMNS"]

  Pool -->|"1 PoolClient"| UDel["UserModel.delete"]
  UDel -->|"same client"| UExists1["assertUserExists(id, client)"]
  UDel -->|"same client"| SA1["RoleModel.assertNotLastActiveSuperAdmin(client, id)"]
  UDel -->|"same client"| UDeleteSql["DELETE FROM users"]

  Pool -->|"1 PoolClient"| ALogin["AuthModel.login (offline user)"]
  ALogin -->|"same client"| UOnline["UserModel.updateOnlineStatus(id, true, client)"]
  UOnline -->|"same client"| UExists2["assertUserExists(id, client)"]

  Pool -->|"1 PoolClient"| PMod["PostModel.update / PostModel.delete"]
  PMod -->|"same client"| PExists["checkPostExist(id, client)"]
  PMod -->|"same client"| TSync["TagModel.syncPostTags(id, tags, client)"]

  Pool -->|"1 PoolClient"| RRot["RefreshTokenModel.rotateToken"]
  RRot -->|"same client"| RRevoke["UPDATE refresh_tokens SET is_revoked = true"]
  RRot -->|"same client"| RCreate["createToken(..., client)"]

  Pool -->|"1 PoolClient"| RepMod["reports.controller handleModerationAction"]
  RepMod -->|"same client"| RepGet["ReportModel.getById(id, client)"]
```

### `super_admin` Advisory Lock Serialization (`FR-020`)

```mermaid
sequenceDiagram
  participant A as Tx A (revoke/delete/ban SA1)
  participant B as Tx B (revoke/delete/ban SA2)
  participant PG as PostgreSQL (pg_advisory_xact_lock)

  A->>PG: BEGIN
  B->>PG: BEGIN
  A->>PG: SELECT pg_advisory_xact_lock(hashtext('post_it:super_admin_guard'))
  Note over PG: Tx A acquires lock
  B->>PG: SELECT pg_advisory_xact_lock(hashtext('post_it:super_admin_guard'))
  Note over B,PG: Tx B waits until Tx A commits or rolls back
  A->>PG: COUNT active super_admin WHERE user_id <> SA1 AND NOT banned
  PG-->>A: 1 (SA2 is active)
  A->>PG: Execute revoke / delete / assign banned on SA1
  A->>PG: COMMIT (lock released)
  PG-->>B: Lock granted
  B->>PG: COUNT active super_admin WHERE user_id <> SA2 AND NOT banned
  PG-->>B: 0 (SA1 no longer active)
  B->>PG: ROLLBACK -> throw AppError(403)
```

---

## 6. TypeScript Domain Types & Projections

Shared types centralized under `server/src/types/` (Article I, `AGENTS.md` placement rule):

1. **`server/src/types/cursor.ts`** (new):
   ```ts
   export type TMessageCursorKeyFormat = 'uuid' | 'conversation_key';

   export type TCompositeCursor = {
     ts: string;
     id: string;
   };

   export type TActivityCursor = {
     at: string;
     id: string;
   };
   ```
2. **`server/src/types/users.ts`** (updated):
   ```ts
   export type TSafeUser = Omit<TUser, 'password'>;
   export type TPublicUser = Omit<TUser, 'password' | 'email'>;
   export type TUpdateUserInput = Partial<TUser> & { current_password?: string };
   ```
3. **`server/src/interfaces/IPost.ts`** (internal query projection keeps `activity_cursor_at?: string` local to `server/src/models/post.ts` as `type TFeedPostRow = IFeedPost & { activity_cursor_at?: string }`; never exposed in `IFeedPost` API responses).
4. **`server/src/utilities/uploadValidation.ts`** (local type updated):
   ```ts
   type TValidatedImageExt = 'jpg' | 'png' | 'webp' | 'gif';
   ```
