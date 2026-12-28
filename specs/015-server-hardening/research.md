# Research & Architecture Decisions: Server Hardening & Known Gaps (Spec 015)

**Branch**: `015-server-hardening` | **Date**: 2026-12-25 | **Spec**: [spec.md](./spec.md)

All decisions below are grounded in live inspection of the repository (`server/`, `client/src/`, `specs/011-shares-reposts/`, `specs/014-testing/`) and read-only queries/measurements against `post_it_test` on `2026-12-25`. Zero `[NEEDS CLARIFICATION]` markers remain.

---

## R1 — Two-Migration Split & `timestamptz` Conversion (`FR-001`, `FR-004`)

- **Decision**: Split the schema work into two version-managed `db-migrate` migrations under `server/migrations/`:
  1. `20261225000001-convert-timestamps-to-timestamptz` — converts the 9 application `timestamp without time zone` columns across 5 tables (`follows.created_on`, `likes.created_at`, `posts.created_at`, `posts.updated_at`, `refresh_tokens.created_at`, `refresh_tokens.expires_at`, `refresh_tokens.revoked_at`, `users.created_at`, `users.updated_at`) to `TIMESTAMPTZ` using `USING <col> AT TIME ZONE 'UTC'`, grouping multiple columns of the same table into a single `ALTER TABLE` statement so each table is scanned/rewritten once. `migrations.run_on` is explicitly untouched.
  2. `20261225000002-counter-maintenance-triggers` — installs 10 `AFTER INSERT` / `AFTER DELETE` (`FOR EACH ROW`) triggers and functions for `likes`, `bookmarks`, `comments`, `follows`, and `post_tags`, runs a one-time backfill reconciling all 6 counters plus `posts.number_of_shares`, and adds 4 missing non-negative `CHECK` constraints (`chk_posts_number_of_likes`, `chk_posts_number_of_comments`, `chk_users_number_of_followers`, `chk_users_number_of_followings`).
- **Rationale**:
  - `ALTER COLUMN ... TYPE timestamptz` acquires an `ACCESS EXCLUSIVE` lock and rewrites the table on PostgreSQL 15+ whenever the session `TimeZone` is not guaranteed to match or when converting `timestamp` to `timestamptz` with `USING`. Separating DDL rewrite from DML backfill and trigger creation keeps lock scope minimal, makes rollbacks independent and auditable, and allows explicit `SET LOCAL lock_timeout = '5s'; SET LOCAL statement_timeout = '30s';` on Migration 1 and `SET LOCAL statement_timeout = '60s';` on Migration 2 inside the transaction `db-migrate` opens around a migration and its `migrations` row (the SQL files carry no `BEGIN` or `COMMIT` of their own; corrected in Step 8 Phase A on 2026-12-27, where the tool's own `startMigration`/`endMigration` were read and a nested `COMMIT` would have landed before the bookkeeping row).
  - Verified against live `post_it_test` (`information_schema.columns`, `pg_trigger`, `pg_indexes`, `information_schema.views`) on `2026-12-25`:
    - Exactly 10 `timestamp without time zone` columns exist: the 9 application columns above plus `migrations.run_on`.
    - Zero views exist in schema `public`.
    - Among the 5 altered tables, only `posts` carries a trigger (`trg_posts_search_vector`, `BEFORE INSERT OR UPDATE OF description ON public.posts`), which is unaffected by `ALTER COLUMN created_at/updated_at TYPE TIMESTAMPTZ`.
    - All indexes on the 5 altered tables (`follows_pkey`, `idx_follows_followed`, `idx_follows_following`, `uq_follow`, `likes_pkey`, `idx_likes_post_id`, `idx_likes_user_id`, `uq_like`, `posts_pkey`, `idx_posts_search`, `idx_posts_user_id`, `refresh_tokens_pkey`, `idx_refresh_tokens_fingerprint`, `idx_refresh_tokens_is_revoked`, `idx_refresh_tokens_user_id`, `users_pkey`, `users_email_key`, `users_user_name_key`) do not reference the timestamp columns; PostgreSQL automatically preserves `DEFAULT now()`, `NOT NULL` (`refresh_tokens.created_at`, `refresh_tokens.expires_at`), constraints, and indexes across `ALTER COLUMN ... TYPE`.
  - Symmetric `down.sql` restores `TIMESTAMP WITHOUT TIME ZONE USING <col> AT TIME ZONE 'UTC'`, which is lossless for UTC-stored rows and verified via `up -> down -> up` round trip on `post_it_test`.
  - **Deployment note (non-UTC historical databases)**: Local PostgreSQL on this machine defaults to `Asia/Ho_Chi_Minh` (UTC+7). Any database whose historical rows were written while a non-UTC zone `Z` was active will have those stored instants shifted by `Z`'s UTC offset (e.g., `+7h` in UTC terms if written as naive local `Asia/Ho_Chi_Minh` wall-clock time). Operators MUST take a `pg_dump` backup before applying Migration 1 to production or development databases.
- **Alternatives considered**:
  - *Single combined migration*: Rejected because bundling `ACCESS EXCLUSIVE` table rewrites with a multi-table DML backfill and trigger DDL mixes failure modes and prolongs table locks during backfill.
  - *`pg_repack` / shadow-column backfill*: Rejected as over-engineering for this application's current table sizes and unnecessary complexity under transactional `db-migrate` migrations; `SET LOCAL lock_timeout` / `statement_timeout` safely bounds lock exposure.

---

## R2 — Pool UTC Session Pinning (`FR-002`, `FR-003`)

- **Decision**: Pass `options: '-c TimeZone=UTC'` to `new Pool({ ... })` in `server/src/database/pool.ts`.
- **Rationale**:
  - Empirically verified on `2026-12-25` with `pg 8.18.0` against local PostgreSQL 15+ (whose server default `TimeZone` is `Asia/Ho_Chi_Minh`): `SHOW TimeZone` returned `UTC` on the very first query with zero extra client round-trip.
  - Eliminates the race and latency cost of running `SET TimeZone = 'UTC'` inside `pool.on('connect')`, which otherwise adds a query to every cold-pool connection establishment.
  - Works seamlessly with `server/tests/helpers/db.ts:withDatabaseTimeZone`, which issues `SELECT set_config('TimeZone', zone, false)` after connect to override the startup option when tests simulate non-UTC DB sessions (`Asia/Ho_Chi_Minh`, `America/New_York`).
  - Independent of both PostgreSQL server default `TimeZone` and Node.js host OS `process.env.TZ`.
- **Alternatives considered**:
  - *`pool.on('connect', client => client.query("SET TimeZone = 'UTC'"))`*: Rejected because it fires an extra round-trip per connection and risks adding tail latency during cold-pool bursts.
  - *Database-level `ALTER DATABASE ... SET TimeZone = 'UTC'` only*: Rejected because it does not guarantee UTC on deployments or test machines where the server/DB role config is outside app control.

---

## R3 — Counter Triggers, Lock Ordering & Model Deduplication (`FR-005–FR-011`, `FR-019`)

- **Decision**: Install 10 `AFTER INSERT` / `AFTER DELETE` (`FOR EACH ROW`) PL/pgSQL triggers mirroring `server/migrations/sqls/20260622095316-shares-up.sql:46-75`, wrapping counter arithmetic in `COALESCE(col, 0)` with `GREATEST(0, COALESCE(col, 0) - 1)` on every decrement, enforcing `SET NOT NULL` on the 4 formerly nullable counter columns (`posts.number_of_likes`, `posts.number_of_comments`, `users.number_of_followers`, `users.number_of_followings`) after backfill (reverted with `DROP NOT NULL` in `down.sql`), zero modifications to `posts.updated_at` or `users.updated_at`, and deterministic lock ordering on `follows`. Remove every duplicate application-level counter `UPDATE` from the models.
- **Rationale**:
  - **Lock ordering on `follows`**: Mutual follows (`A -> B` and `B -> A`) running concurrently would deadlock if Trigger 1 locks `A` then `B` while Trigger 2 locks `B` then `A`. Inside both `maintain_follow_counts_on_insert()` and `maintain_follow_counts_on_delete()`, compare `user_id_following < user_id_followed` (UUID comparison) and always execute the two `UPDATE users` statements in ascending `user_id` order (`IF NEW.user_id_following < NEW.user_id_followed THEN ... ELSE ... END IF`, and same with `OLD`).
  - **Cascade safety**: When a parent `posts` row is deleted, PostgreSQL deletes child rows (`likes`, `bookmarks`, `comments`, `post_tags`) via `ON DELETE CASCADE`. Their `AFTER DELETE` triggers run `UPDATE posts SET ... WHERE post_id = OLD.post_id`, which safely matches 0 rows with zero error and zero deadlock (the parent row lock is already held by the deleting transaction). `post_tags` deletes still decrement `tags.post_count` on surviving `tags` rows.
  - **Comment reply cascades**: `comments.parent_comment_id` has `ON DELETE CASCADE` (`20250430113309-comments-up.sql:16-18`). Deleting a parent comment with 3 replies fires the `AFTER DELETE FOR EACH ROW` trigger 4 times, decrementing `posts.number_of_comments` by exactly 4.
  - **Multi-tag lock ordering**: `TagModel.syncPostTags` (`server/src/models/tag.ts`) will combine `toRemove` and `toAdd` tag mutations into one sorted list executed in a single deterministic ascending tag-name order so concurrent edits swapping tags (e.g., removing `#a`/adding `#b` vs removing `#b`/adding `#a`) acquire `tags` row locks in the same order without deadlocking.
  - **One-time backfill (`FR-009`)**: Reconciles all 6 columns plus `posts.number_of_shares` without modifying `updated_at` (note: `posts` and `users` have no `BEFORE UPDATE` `updated_at` trigger — only `reports` and `tags` do, verified on `post_it_test`).
  - **Model counter `UPDATE` removals** (single-maintainer invariant):
    - `server/src/models/like.ts:72-81` (`LikeModel.like` — removes `UPDATE posts SET number_of_likes = ..., updated_at = NOW()`)
    - `server/src/models/bookmark.ts:65-72, 89-96` (`BookmarkModel.toggle` — removes both `UPDATE posts SET number_of_bookmarks = ..., updated_at = NOW()`)
    - `server/src/models/comments.ts:23-26, 91-94` (`CommentModel.create` and `CommentModel.delete` — removes `UPDATE posts SET number_of_comments = ...`)
    - `server/src/models/follow.ts:56-63, 101-108` (`FollowModel.follow` and `FollowModel.unFollow` — removes both `UPDATE users SET number_of_followings/followers = ...`)
    - `server/src/models/tag.ts:64-66, 74-76, 87-91` (`TagModel.syncPostTags` removes `UPDATE tags SET post_count = ...`; `TagModel.decrementPostCount` removed — its sole caller in the repo is `PostModel.delete`)
    - `server/src/models/post.ts:239-253` (`PostModel.delete` — removes `SELECT tag_id FROM post_tags` and loop calling `tag_model.decrementPostCount`)
  - **Rollback (`down.sql`)**: Cleanly drops all 10 triggers, 10 trigger functions, and 4 new `CHECK` constraints with zero orphaned routines. Reconciled counter values remain accurate on rollback.
- **Alternatives considered**:
  - *Single `UPDATE users ... WHERE user_id IN (...)` for `follows`*: Rejected because PostgreSQL bitmap/heap scans do not guarantee row-lock acquisition order across concurrent mutual follows; explicit ascending `IF` guarantees deterministic lock order.
  - *Application-level recounting in `UserModel.delete` / `PostModel.delete`*: Rejected in Step 3 (`## Clarifications`, Q1) because raw SQL deletes, future endpoints, and comment-reply cascades would bypass app recounting.

---

## R4 — Single `PoolClient` Propagation & Atomic Token Rotation (`FR-012`, `FR-013`, Article IV)

- **Decision**: Standardize multi-query helper methods on trailing `externalClient?: PoolClient`:
  ```ts
  const connection = externalClient ?? (await pool.connect());
  const ownsConnection = !externalClient;
  ```
  Only the owning caller issues `BEGIN`, `COMMIT`, `ROLLBACK`, and `release()`.
- **Full audit of `server/src/` (`.connect(` + `BEGIN` grep executed `2026-12-25`)**:
  - The 7 methods required by `FR-012`:
    1. `UserModel.update` (`server/src/models/user.ts:121-144`) -> pass `connection` to `assertUserExists` / `getUserById` (and run `FOR UPDATE` credential check on `connection` for `FR-037`).
    2. `UserModel.delete` (`server/src/models/user.ts:147-169`) -> pass `connection` to `assertUserExists` / `getUserById` and `roleModel.assertNotLastActiveSuperAdmin(connection, user_id)` (`FR-020`).
    3. `UserModel.updateOnlineStatus` (`server/src/models/user.ts:199-227`) -> accept optional `externalClient?: PoolClient`; pass `connection` to `assertUserExists` / `getUserById`.
    4. `PostModel.update` (`server/src/models/post.ts:205-228`) -> pass `connection` to `checkPostExist(id, connection)`.
    5. `PostModel.delete` (`server/src/models/post.ts:231-261`) -> pass `connection` to `checkPostExist(id, connection)`.
    6. `AuthModel.login` (`server/src/models/auth.ts:59-101`) -> pass `connection` to `user_model.updateOnlineStatus(user.user_id!, true, connection)`; also track `let inTransaction = false;` so `ROLLBACK` only executes after `BEGIN` has started (eliminates spurious rollback warnings on pre-transaction throws).
    7. `RefreshTokenModel.rotateToken` (`server/src/models/refreshToken.ts:52-84`) -> accept `externalClient?: PoolClient` in `createToken(userId, fingerprintHash, expiresAt, externalClient?)` and pass `connection` from `rotateToken`. Revocation + successor insert now commit or roll back atomically (Article II). Also add `RefreshTokenModel.verifyTokenStatus(userId, fingerprintHash): Promise<'valid' | 'revoked' | 'invalid'>`, and in `server/src/controllers/auth.controller.ts` (`refreshToken` `:222` and `checkAuthStatus` `:264`) call `await refresh_token_model.revokeAllUserTokens(decodeUser.id)` before `handleInvalidToken` whenever status is `'revoked'` (closing the Article II reuse-detection gap).
  - **Bonus catch during Step 5 audit**: `server/src/controllers/reports.controller.ts:46` calls `report_model.getById(id)` (which uses `pool.query`) after rolling back but before `connection.release()` in `finally`. Pass `connection` into `ReportModel.getById(reportId, externalClient?: PoolClient)` or run the lookup strictly after releasing `connection` so no handler ever holds one connection while checking out a second. Passing `externalClient?: PoolClient` is smaller and keeps `report_model.getById` aligned with the rest of `ReportModel`.
  - **Automated invariant (`SC-004`, `SC-005`)**: Add `server/tests/model/singleConnection.test.ts` that overrides pool capacity to `max: 1` (using a dedicated single-connection check or mocking `pool.connect` solely to count active concurrent checkouts without mocking SQL execution — real PostgreSQL executes every query) and verifies all 7 methods, `RoleModel.revokeRole`, `RoleModel.assignRole('banned')`, `reports.controller.ts` (`dismissReport`/`resolveReport` rollback calling `ReportModel.getById`), and `rotateToken` mid-transaction failure injection.
- **Rationale**: Reuses the exact `externalClient?: PoolClient` idiom already established by `RoleModel` (`server/src/models/role.ts:43-336`) and `TagModel.findOrCreate` (`server/src/models/tag.ts:16-36`), with zero new abstractions.
- **Alternatives considered**:
  - *`AsyncLocalStorage` implicit transaction context*: Rejected as hidden magic that obscures connection ownership and conflicts with `post-it`'s explicit SQL/client discipline.

---

## R5 — Cold-Pool Burst Root Cause & `DB_CONNECTION_TIMEOUT_MS` Hardening (`FR-015`, `SC-007`)

- **Empirical measurements (`2026-12-25`, `post_it_test`, `max: 20`, `options: '-c TimeZone=UTC'`)**:
  - **Uncontended cold-pool burst (20 runs × 100 concurrent `SELECT 1`)**: `min=12ms`, `p50=14ms`, `max=38ms`, `0` failures. Raw TCP + PostgreSQL fork latency is NOT the bottleneck.
  - **Contended cold-pool burst (100 concurrent clients serializing on one `pg_advisory_xact_lock`, simulating 100 writes to a single post as in `T036`/`shares.api.test.ts`)**:
    - `30ms` lock hold: total `3171ms`, `0` timeouts.
    - `60ms` lock hold: total `6219ms`, `0` timeouts (80th waiter waits `~4800ms`, sitting right at the `5000ms` `connectionTimeoutMillis` cliff).
  - **`pg-pool` timeout error shape measured directly**:
    ```json
    { "name": "Error", "message": "timeout exceeded when trying to connect", "code": undefined }
    ```
  - **Root cause**: Three compounding factors caused the ~1-in-95 timeout in `014-testing` and turned it into HTTP `500`:
    1. When 100 concurrent requests hit a cold pool (`min=0`, `max=20`) under CPU/Supertest load, `pool.connect()` queues waiters behind 20 slots; redundant `BEGIN`/`COMMIT` round-trips on read-only queries and nested `pool.connect()` checkouts (2–3× multiplier) push tail waiters past `5000ms`.
    2. `pool.on('connect')` in tests ran an extra `set_config` query on every cold connection.
    3. Because `pg-pool` throws `Error('timeout exceeded when trying to connect')` with `code === undefined`, `classifyPgError` returned `pgCode: 'UNKNOWN'`, so `errorMiddleware` emitted HTTP `500` instead of `503` + `Retry-After`.
- **Decision**:
  1. Add `parsePositiveInt(raw: string | undefined, fallback: number): number` in `server/src/configs/config.ts` and apply it to `DB_CONNECTION_TIMEOUT_MS` (default `5000`), `DB_POOL_MAX` (default `20`), `DB_IDLE_TIMEOUT_MS` (default `30000`), `RATE_LIMIT_UPLOAD_WINDOW_MS` (default `60000`), and `RATE_LIMIT_UPLOAD_MAX` (default `10`). Invalid, zero, negative, or non-integer values safely fall back to the default.
  2. Set `options: '-c TimeZone=UTC'` on `pool` (R2) and export `warmPool(): Promise<void>` from `server/src/database/pool.ts` (`const c = await pool.connect(); try { await c.query('SELECT 1'); } finally { c.release(); }`). Invoke from `server/src/index.ts` ONLY (never in `server/src/app.ts`, preserving `suite.test.ts:154` zero-side-effect import) with graceful rejection handling so startup never crashes with `UnhandledPromiseRejection` under Node.js 24:
     ```ts
     void warmPool().catch((err) =>
       console.warn(
         JSON.stringify({
           level: 'warn',
           message: 'Initial pool warm-up failed',
           errorMessage: err instanceof Error ? err.message : String(err),
         }),
       ),
     );
     ```
  3. Remove redundant `BEGIN`/`COMMIT` round-trips from read-only single-statement methods (`PostModel.index`, `PostModel.feed`, `PostModel.userPosts`, `ShareModel.getSharesByPostId`, `BookmarkModel.getUserBookmarks`) so connections release immediately.
  4. In `server/src/utilities/pgError.ts`, match `pg-pool` connection-timeout messages (`'timeout exceeded when trying to connect'` and `'Connection terminated due to connection timeout'`) while walking `.cause`, classifying them as `{ httpStatus: 503, userMessage: 'Service temporarily unavailable', pgCode: 'POOL_TIMEOUT', retryable: true }`.
  5. In `server/src/middlewares/error.ts`, set `res.setHeader('Retry-After', '5')` whenever `classified.httpStatus === 503` (covers `40P01`, `40001`, `57014`, `53300`, `08006`, and `POOL_TIMEOUT`).
  6. Note on `server/src/tests` burst verification (`SC-007`): run 100 consecutive iterations of a 100-concurrent-request cold-pool burst (draining/recreating the pool each run) and assert `0` timeouts and `0` HTTP `500`s.
- **Alternatives considered**:
  - *Blindly raising `DB_CONNECTION_TIMEOUT_MS` to 30s*: Rejected because it hides pool exhaustion instead of reducing hold time and leaves clients hanging for 30s during genuine outages.
  - *Setting `min: 5` on `pool`*: Rejected as default because `min` still drains/reopens on restarts and complicates `useTestDatabase()` `pool.end()` / `withDatabaseTimeZone()` teardown; `warmPool()` in `index.ts` + removing unnecessary `BEGIN`/`COMMIT` + eliminating nested checkouts solves both prod startup and test bursts cleanly.

---

## R6 — `N6` `DATABASE_URL` Migration Guard (`FR-014`, `SC-006`)

- **Decision**:
  - Create shared pure helper `server/src/utilities/migrateGuard.ts` exporting `DATABASE_URL_REFUSAL_MESSAGE`, `hasDatabaseUrlInEnvFile(envFilePath: string): boolean`, and `assertNoDatabaseUrl(env: NodeJS.ProcessEnv, envFilePath?: string): void`.
  - Refuse whenever `Object.hasOwn(env, 'DATABASE_URL') && env.DATABASE_URL !== undefined` (explicitly catching empty string `DATABASE_URL=""`) **or** `server/.env` contains a `DATABASE_URL` key (`Object.hasOwn(dotenv.parse(readFileSync(envFilePath)), 'DATABASE_URL')`).
  - Create CLI wrapper `server/src/scripts/migrate.ts` accepting `up` or `down`, calling `assertNoDatabaseUrl(process.env, '.env')` before spawning `db-migrate/bin/db-migrate`, and exiting `1` with `DATABASE_URL_REFUSAL_MESSAGE` naming `DATABASE_URL` and how to clear it (`unset DATABASE_URL` / remove it from `server/.env`).
  - Update `server/package.json`:
    - `"migrate:up": "tsx src/scripts/migrate.ts up"`
    - `"migrate:down": "tsx src/scripts/migrate.ts down"`
  - Refactor `server/tests/helpers/migrateTestDatabase.ts` to reuse `assertNoDatabaseUrl` from `../../src/utilities/migrateGuard.js` so `migrate:up`, `migrate:down`, and `migrate:test` share one single source of truth.
- **Rationale**: Placing `migrateGuard.ts` and `scripts/migrate.ts` under `server/src/` guarantees automatic coverage by `tsconfig.json`, `tsconfig.test.json`, `eslint`, and `prettier:check` without modifying tool globs. `migrateGuard.ts` has zero `pool.ts` import so it can be unit-tested cleanly in `tests/unit/`.
- **Alternatives considered**:
  - *Shell one-liner in `package.json`*: Rejected because shell snippets cannot reliably parse `server/.env` without loading secrets or printing values, and are fragile across shells.

---

## R7 — Strict Cursors, Microsecond Precision & `O2` Tie-Breakers (`FR-016–FR-018`)

- **Decision**:
  - **Shared strict UTC ISO-8601 validator** (centralized in `server/src/utilities/cursorValidation.ts` or alongside cursor types in `server/src/types/cursor.ts`):
    - Constant `MAX_CURSOR_LENGTH = 512`.
    - Regex `STRICT_UTC_ISO_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3,6}Z$/` (accepts legacy 3-digit ms and new 6-digit µs UTC instants; rejects `"2024"`, 0-fraction `"2026-01-01T12:34:56Z"`, missing `Z`, `+07:00` offsets, or >6 fractional digits).
    - Calendar round-trip check: parse date parts `(Y, M, D, h, m, s)` via `Date.UTC(...)` and verify `getUTCFullYear/Month/Date/Hours/Minutes/Seconds` match exactly (rejects impossible dates like `2026-02-30T00:00:00.000Z`).
    - UUID regex: `/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i`.
    - Conversation key regex: `/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i` plus canonical order check `parts[0].toLowerCase() < parts[1].toLowerCase()`.
  - **`messageCursor.ts` (`FR-016`)**:
    - Signature: `decodeCompositeCursor(rawCursor: string, keyFormat: TMessageCursorKeyFormat = 'uuid'): TCompositeCursor`.
    - Validates `rawCursor.length <= MAX_CURSOR_LENGTH`, strict base64url charset (`/^[A-Za-z0-9_-]+$/`), valid JSON object (non-null, non-array), exact keys `['id', 'ts']` (rejects missing or extra unexpected keys), `isStrictUtcIso(ts)`, and `id` matching `'uuid'` or `'conversation_key'`.
    - Callers in `server/src/models/message.ts`:
      - `getConversations` (`:452`) & `getMessageRequests`: `decodeCompositeCursor(options.cursor, 'conversation_key')`
      - `getConversationHistory` (`:569`) & `listBlockedUsers` (`:1209`): `decodeCompositeCursor(options.cursor, 'uuid')`
  - **`activityCursor.ts` (`FR-017`, `O5`)**:
    - `encodeActivityCursor(activityAt: string | Date, activityId: string): string` — accepts microsecond ISO strings directly (preserving all 6 fractional digits) and falls back to `activityAt.toISOString()` only for `Date` inputs.
    - `decodeActivityCursor(cursor: string): TActivityCursor | null` — rejects `length > MAX_CURSOR_LENGTH`, non-base64 charset, missing or multiple `|` separators (`decoded.split('|').length !== 2`), non-strict-UTC-ISO `at`, and non-UUID `id`.
    - `PostModel.feed` and `PostModel.userPosts`: project `to_char(p.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS activity_cursor_at` (and same for `s.created_at`), bind `decoded.at` string directly to `$N::timestamptz` (NOT `new Date(decoded.at)` — which would truncate microseconds!) and `decoded.id` to `$M::uuid` (NOT `::text` comparison), pass `activity_cursor_at` to `encodeActivityCursor`, and strip `activity_cursor_at` from returned DTO objects.
    - `middlewares/validations/activityCursor.ts`: reuse updated `decodeActivityCursor` directly so `GET /api/posts/feed` and `GET /api/posts/user/:user_id` reject invalid `at`, invalid `id`, oversized strings, or extra pipes with `400` before any query executes.
  - **`O2` Lists (`FR-018`)**:
    - Lists: `ShareModel.getSharesByPostId` (`share_id`), `BookmarkModel.getUserBookmarks` (`bookmark_id`), `PostModel.index` (`post_id`), `LikeModel.getLikesByPostId` (`user_id`, from composite unique `(user_id, post_id)`).
    - Validation: if `cursor` is provided, verify UUID format (`AppError('Invalid pagination cursor', 400)`), query anchor `(to_char(ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), tie_id)` scoped to parent entity (e.g., `WHERE share_id = $1 AND original_post_id = $2`, `WHERE bookmark_id = $1 AND user_id = $2`, `WHERE post_id = $1`, `WHERE post_id = $1 AND user_id = $2`). If no row matches, throw `AppError('Invalid pagination cursor', 400)` instead of silently returning page 1 or an empty list.
    - Row-value tuple filter: `(ts_col, id_col) < ($N::timestamptz, $M::uuid)` on `next`, `>` on `previous`.
    - Sort order: `DESC, DESC` on `next`; `ASC, ASC` on `previous` followed by `rows.reverse()` in model.
    - Page size cap: `posts.controller.ts:index` clamps `options.originalLimit = Math.min(options.originalLimit, 50); options.limit = options.originalLimit + 1` (matching `shares.controller.ts:92` and `bookmarks.controller.ts:73`). In models, cap `Math.min(Math.max(1, limit), 51)` for probe-based callers (`ShareModel`, `BookmarkModel`, `PostModel.index`) and `Math.min(Math.max(1, limit), 50)` for `LikeModel.getLikesByPostId`.
    - **Subtle bug caught in `server/src/utilities/pagination.ts:createPaginationResult`**: When `direction === 'previous'` and a model has ALREADY reversed `rows` back into display order (`DESC`), the `+1` probe row sits at index `0`, NOT at index `originalLimit`. Three untouched callers (`users.controller.ts:getFriends` via `user.ts:283`, `follows.controller.ts:getFollowings` via `follow.ts:226`, `follows.controller.ts:getFollowers` via `follow.ts:284`) do NOT reverse `rows`, so slicing unconditionally would regress them (`FR-034`). Fix by adding an optional trailing parameter `probeAtStart = false`:
      ```ts
      const items = hasMore
        ? probeAtStart
          ? data.slice(data.length - options.originalLimit)
          : data.slice(0, options.originalLimit)
        : data;
      ```
      Pass `options.direction === 'previous'` only from reversing callers (`shares.controller.ts`, `bookmarks.controller.ts`, `posts.controller.ts:index`, `users.controller.ts:getUsers`). Matches `PostModel`'s `buildFeedPage` fix from commit `0647411`.
- **Rationale**: Eliminates both microsecond truncation and tie-skipping/duplication across every list touched by Spec 015, with zero `SELECT COUNT(*)` queries (Article VIII).
- **Alternatives considered**:
  - *Changing `O2` lists from UUID cursors to base64 `(ts, id)` cursors*: Rejected because `FR-018` keeps existing UUID cursor wire shape and avoids breaking existing callers/tests (`shares.api.test.ts:276`).

---

## R8 — Transactional System-Wide `checkNotLastSuperAdmin` (`FR-020`)

- **Decision**: Implement `RoleModel.assertNotLastActiveSuperAdmin(client: PoolClient, targetUserId: string): Promise<void>`:
  1. Acquire a transaction-scoped advisory lock:
     ```sql
     SELECT pg_advisory_xact_lock(hashtext('post_it:super_admin_guard'));
     ```
  2. Count other active `super_admin` holders (excluding `targetUserId` and excluding any user who also holds `'banned'`):
     ```sql
     SELECT COUNT(*)::int AS active_count
     FROM user_roles ur
     JOIN roles r ON r.role_id = ur.role_id
     WHERE r.name = 'super_admin'
       AND ur.user_id <> $1
       AND NOT EXISTS (
         SELECT 1
         FROM user_roles ur_ban
         JOIN roles r_ban ON r_ban.role_id = ur_ban.role_id
         WHERE ur_ban.user_id = ur.user_id AND r_ban.name = 'banned'
       );
     ```
  3. If `active_count === 0`, throw `new AppError('Cannot remove or suspend the last active super_admin', 403)`.
- **Call sites (all inside the model's single transaction `connection` so both HTTP and direct model callers are protected)**:
  1. `RoleModel.revokeRole` (`server/src/models/role.ts`) — after confirming role exists (`404`) and assignment exists (`404`): if `revokedRole.name === 'super_admin'` and target is not already `'banned'`, call `assertNotLastActiveSuperAdmin(connection, userId)`. Delete the broken pre-`BEGIN` `checkNotLastSuperAdmin` helper and its call from `server/src/controllers/roles.controller.ts:290-301, 342-349`.
  2. `DELETE /api/users/delete/:user_id` (`UserModel.delete`) — after confirming user exists (`404`): if target holds `'super_admin'` and does not hold `'banned'`, call `assertNotLastActiveSuperAdmin(connection, user_id)` before `DELETE FROM users`.
  3. `RoleModel.assignRole` (`server/src/models/role.ts`) — in strict status precedence:
     1. Confirm target user exists (`404` `'User not found'`) and role exists (`404` `'Role not found'`).
     2. Check existing assignment (`SELECT 1 FROM user_roles WHERE user_id = $1 AND role_id = $2`) -> `409 User already has this role` (ensuring banning an already-banned `super_admin` returns `409`, not `403`).
     3. If `assignedRole.name === 'banned'` and target holds `'super_admin'`, call `assertNotLastActiveSuperAdmin(connection, userId)`.
     4. Insert assignment and return record (controller emits audit record).
  - Note: Because `roles.controller.ts:revokeRole` previously ran `checkNotLastSuperAdmin` BEFORE `BEGIN` and checked `superAdminCount > 1` on a single user (always `false` due to `PRIMARY KEY (user_id, role_id)`), removing it and enforcing `assertNotLastActiveSuperAdmin` inside `RoleModel` both closes all 3 unguarded paths AND allows self-revocation when another active `super_admin` exists.
- **Rationale**:
  - `SELECT ... FOR UPDATE` on `user_roles` cannot prevent phantom `INSERT`s of the `'banned'` role in `assignRole` under PostgreSQL's default `READ COMMITTED` isolation. `pg_advisory_xact_lock` serializes all 4 operations (self-revoke, other-revoke, delete, assign-banned) deterministically with zero phantom races, zero deadlocks, and automatic release on `COMMIT`/`ROLLBACK`.
- **Alternatives considered**:
  - *`SERIALIZABLE` isolation level*: Rejected because it forces retry loops across unrelated writes and changes error surfaces beyond the 4 RBAC paths.
  - *`SELECT ... FOR UPDATE` on `roles WHERE name = 'super_admin'`*: Viable for revoke/delete only; `pg_advisory_xact_lock` protects `assignRole(banned)` cleanly without taking row locks on the `roles` dictionary row (which could contend with `role_permissions` FKs).

---

## R9 — `500 → 404/403/401` `AppError` Parity & Timing-Equalized Login (`FR-021`, `FR-022`)

- **Decision**: Models throw typed `AppError` directly and pass `AppError` instances through untouched in every `catch` block. Remove every controller `if (error.message.includes(...))` branch.
- **Exact model/controller error fixes**:
  - `PostModel.fetchPostById` (`post.ts:111`): `throw new AppError('Post not found', 404)`; pass `AppError` through in `catch` (`post.ts:115`, `update:225`, `delete:258`).
  - `BookmarkModel.toggle` (`bookmark.ts:45`): `throw new AppError('Post not found', 404)`; pass `AppError` through in `catch` (`bookmark.ts:112`). Remove string check in `bookmarks.controller.ts:52`.
  - `LikeModel.like` (`like.ts:33`): `throw new AppError('Post not found', 404)`; pass `AppError` through in `catch` (`like.ts:87`).
  - `CommentModel.update` (`comments.ts:55`) & `CommentModel.delete` (`comments.ts:80`): query by `comment_id = $1` first — if 0 rows, `throw new AppError('Comment not found', 404)`; if `row.user_id !== user_id`, `throw new AppError('You are not authorized to modify this comment', 403)`; pass `AppError` through in `catch` (`comments.ts:62, 99`). Remove string checks in `comments.controller.ts:56, 84`.
  - `RoleModel` (`role.ts:53, 155, 200, 325`): `getById`, `update`, `delete` throw `AppError('Role not found', 404)`; `revokeRole` throws `AppError('Role assignment not found', 404)`; pass `AppError` through in every `catch`. In `RoleModel.delete`, map `prevent_system_role_deletion` trigger error (`Cannot delete system-defined role`) to `AppError('Cannot delete system-defined role', 403)`. In `RoleModel.create`/`assignRole`, map PG `23505` (via `classifyPgError`) to `AppError(..., 409)` (`'A role with this name already exists'` / `'User already has this role'`). Remove string checks in `roles.controller.ts:88-92, 151, 204-209, 260-264, 334`.
  - `AuthModel.login` (`auth.ts:59-101`):
    - Add lazy-cached `getDummyHash()` to `server/src/utilities/passwords.ts` using `hashPassword('__dummy_timing_equalizer__')` so it uses the exact same `config.salt` (`SALT_ROUNDS`) and `config.pepper` path.
    - Always execute `passwords.checkPassword(password, user ? user.password : passwords.getDummyHash())`.
    - If `!user || !isPasswordValid`, throw `new AppError('Invalid email or password', 401)` — byte-identical status and body for unknown email, wrong password, and suspended account with wrong password.
    - Check `'banned'` role ONLY after credentials are valid; throw `new AppError('Account is suspended', 403)`.
    - Pass `AppError` through in `catch` (`auth.ts:98`). Remove string check in `auth.controller.ts:149`.
  - `server/src/middlewares/validations/userAuth.ts`: remove `isEmailExist('login')` and `checkPassword` from `loginValidation`; keep `checkIsEmail` and `checkPasswordLength` (min 6, NO max length on login per `FR-035`). Keep `isEmailExist('register')` and `checkUserNameExists` on `registerValidation`.
- **Rationale**: Eliminates both fragile message-matching bugs and login account enumeration (status, message, and timing).
- **Alternatives considered**:
  - *Matching PG error messages in controllers*: Rejected because it violates `FR-021` and caused every existing `500` bug when models prefixed messages.

---

## R10 — `O3` Auth Middleware Envelope & Client Verification (`FR-023`)

- **Decision**: Add `success: false` to all 8 error responses in `server/src/middlewares/auth.ts` (`:21, :32, :46, :72, :80, :94, :101, :113`), all 6 error responses in `server/src/middlewares/auth/requirePermission.ts` (`:16, :25, :30, :44, :49, :56`), and `handleInvalidToken` (`:99`, `success: false`) / `sendAuthStatusResponse` (`:119` `success: false`, `:132` `success: true`) in `server/src/utilities/auth-helpers.ts`, keeping `message`, `error`, `authenticated`, and all existing fields byte-identical. Also add a guard in `middlewares/auth.ts` rejecting tokens missing `decodedUser.id` (`403`, `{ success: false, message: 'Authentication Failed', error: 'Invalid or Expired Access token' }`) so `req.user.id` is guaranteed on every protected route (supporting `N7` dead-guard removal).
- **Verified `client/src/` impact (`2026-12-25`)**:
  - `client/src/api/ApiError.ts:18-45`: reads `data.message`, `data.error` (exact match `'CSRF token mismatch!'`), and `data.errors`; never reads `data.success`.
  - `client/src/services/authService.ts:20-24`: reads `error.response.data.error === 'CSRF token mismatch!'`; never reads `success`.
  - `client/src/hooks/useSecureApi.ts`: checks `success` only on resolved `2xx` responses.
  - `client/src/types/TUser.ts`: declares `password: string` (unused by client runtime). Leave `client/` untouched per Spec 015 Out of Scope (no client change needed).
- **Alternatives considered**:
  - *Unifying detail field names (`error` vs `status` vs `errors`)*: Rejected by Step 1 reading of Constitution Article V (`## Clarifications`, `2026-12-21`).

---

## R11 — Area 6: Registration, Password Hash & Credential Change Security (`FR-035–FR-037`)

- **Decision**:
  1. **`FR-035` (`server/src/middlewares/validations/userAuth.ts`)**:
     - Remove `.escape()` from `checkUserNameLength`, `checkFirstNameLength`, and `checkLastNameLength` (keep `.trim()`).
     - `user_name`: `.isLength({ min: 6, max: 30 })` + `.matches(/^[a-zA-Z0-9_-]+$/)`.
     - `first_name`: `.isLength({ min: 3, max: 50 })`.
     - `last_name`: `.isLength({ min: 3, max: 50 })`.
     - `registerValidation` uses `checkRegisterPasswordLength` (`.isLength({ min: 6, max: 64 })`); `loginValidation` uses `checkPasswordLength` (`.isLength({ min: 6 })`, NO max).
  2. **`FR-036` (`server/src/models/user.ts`, `server/src/utilities/build-update-query.ts`, `server/src/types/users.ts`)**:
     - Define column projection constants in `server/src/models/user.ts`:
       - `PUBLIC_USER_COLUMNS` (`user_id, user_name, first_name, last_name, picture, cover, is_admin, bio, city, home_town, marital_status, number_of_followers, number_of_followings, is_online, created_at, updated_at` — omits `password` AND `email`).
       - `SELF_USER_COLUMNS` (same plus `email` — omits `password`).
     - Use `PUBLIC_USER_COLUMNS` in `UserModel.index`, `indexWithPagination`, and `getUserByUsername`.
     - Use `SELF_USER_COLUMNS` in `UserModel.getUserById`, `update` (`RETURNING ${SELF_USER_COLUMNS}`), and `updateOnlineStatus` (`RETURNING ${SELF_USER_COLUMNS}`).
     - Add `TSafeUser = Omit<TUser, 'password'>` and `TPublicUser = Omit<TUser, 'password' | 'email'>` in `server/src/types/users.ts`.
     - Update `server/src/utilities/build-update-query.ts:49` to replace `RETURNING *` with the explicit `SELF_USER_COLUMNS` projection (shared with `server/src/models/user.ts`) and accept `TUpdateUserInput` (keeping `current_password` excluded from `ALLOWED_UPDATE_FIELDS`).
     - Update `sendResponse.success<...>` generics in `server/src/controllers/users.controller.ts:26, 41, 55, 85` from `TUser` / `IPaginatedResult<TUser>` to `TPublicUser` / `IPaginatedResult<TPublicUser>` / `TSafeUser` so `pnpm run typecheck` passes cleanly.
     - Keep `checkUserNameExists` working (checks row presence; never exposes user row).
     - Keep `AuthModel.login` / `AuthModel.register` returning explicit non-hash fields (and strip `password` inside `register` / `login` DTOs as already done in `auth.controller.ts:65-74, 130-137`).
     - Note: Audit/API tests will run a recursive `assertNoPasswordHash(body)` helper across all exercised responses (including nested objects in posts, comments, shares, DMs).
  3. **`FR-037` (`server/src/models/user.ts`, `server/src/controllers/users.controller.ts`, `server/src/middlewares/validations/user.ts`)**:
     - Keep `current_password` OUT of `ALLOWED_UPDATE_FIELDS` in `build-update-query.ts` (so it can never be written to SQL).
     - Inside `UserModel.update`'s single transaction:
       1. Execute `SELECT email, password FROM users WHERE user_id = $1 FOR UPDATE`; throw `AppError('User not found', 404)` if absent.
       2. Compute `const changingPassword = user.password !== undefined; const changingEmail = user.email !== undefined && user.email !== existing.email;`.
       3. If `changingPassword || changingEmail`:
          - If `typeof user.current_password !== 'string' || user.current_password.length === 0`, throw `new AppError('Current password is required to change email or password', 400)`.
          - If `!passwords.checkPassword(user.current_password, existing.password)`, throw `new AppError('Current password is incorrect', 401)`.
       4. Run `buildUpdateQuery(user_id, user)` (which emits `RETURNING ${SELF_USER_COLUMNS}`).
     - Validate `body('current_password').optional().isString()` in `validateUpdateUser` ONLY when present? Better: handle empty-string / non-string deterministically inside `UserModel.update` (or validate only when credential change is triggered) so a non-credential update that ignores `current_password` succeeds unconditionally, while empty string / non-string `current_password` on a credential change reliably returns `400`.
     - Note: `server/src/controllers/users.controller.ts:update` passes `req.body` into `user_model.update(user_id, userData)`. Type parameter becomes `TUpdateUserInput`.
- **Rationale**: Checking inside `UserModel.update` under `FOR UPDATE` prevents TOCTOU races between password verification and update, guarantees `email` unchanged comparison uses the authoritative locked DB row, and covers both model and HTTP layers uniformly.

---

## R12 — Upload Isolation (`O6`), DM Preview Media (`N3`), Dead Guards (`N7`), `ts-node` (`N8`), Coverage Glob Fix

- **Upload Storage Root (`FR-025`)**:
  - `server/src/configs/config.ts`: add `upload_storage_dir: process.env.UPLOAD_STORAGE_DIR || 'public/images'`.
  - Shared helper `resolveUploadStorageRoot()` in `server/src/utilities/uploadValidation.ts`: reads `process.env.UPLOAD_STORAGE_DIR || config.upload_storage_dir` dynamically (not just the import-time `config` snapshot, so `vi.stubEnv` in `upload.api.test.ts` can override it cleanly) and resolves relative paths against `server/` root (`path.resolve(SERVER_ROOT, dir)`) or absolute paths via `path.resolve(dir)`.
  - Containment check before write: `const resolved = path.resolve(uploadPath, fileName); if (!resolved.startsWith(uploadPath + path.sep)) return sendResponse.error(res, 'Invalid upload path', 400);`.
  - Recursive `fs.mkdirSync(uploadPath, { recursive: true })` on write; catch filesystem write errors cleanly and respond `500` `'Internal server error during file processing'` without exposing server paths.
  - `server/src/app.ts`: mount `express.static(resolveUploadStorageRoot(), { setHeaders: (res) => res.setHeader('X-Content-Type-Options', 'nosniff') })` on `/api/images` (`FR-026`).
  - Vitest isolation (matching `DM_STORAGE_DIR`): allocate a second temp directory (`post-it-upload-test-`) in `server/tests/helpers/globalSetup.ts`, assign `process.env.UPLOAD_STORAGE_DIR`, provide `'uploadDir'`, and remove it in teardown; declare `uploadDir: string` on `ProvidedContext` in `server/tests/helpers/types.ts:150-154`; call `inject('uploadDir')` and assign `process.env.UPLOAD_STORAGE_DIR = uploadDir` in `server/tests/helpers/setup.ts:14-24` after `loadTestEnvironment()`.
- **`originalname` Rejection & UUIDv4 + `.gif` Naming (`FR-024`, `FR-026`)**:
  - Add `validateOriginalFilename(originalname: string): boolean` to `server/src/utilities/uploadValidation.ts`: rejects non-strings, empty names, `/`, `\`, `..`, `\0`, and case-insensitive `/%2e%2e|%2f|%5c/i`. Returns `400` in `upload.routes.ts` before any write.
  - Add `'gif'` to `TValidatedImageExt` and `'image/gif': 'gif'` to `MIME_TO_EXT` in `server/src/utilities/uploadValidation.ts`. Update `detectValidatedImageMime` default `allowedMimes` to remain `config.dm_allowed_image_mimes` (3 types: JPEG, PNG, WebP), so DM uploads still reject GIFs while `POST /api/upload` calls `detectValidatedImageMime(req.file.buffer, config.upload_allowed_mimes)` (4 types including GIF) and receives `{ mime, ext }`.
  - Persist under `${randomUUID()}.${detected.ext}` (`node:crypto`), completely ignoring `req.file.originalname` and `getMilliseconds()`.
- **Dedicated `uploadLimiter` (`FR-027`)**:
  - `server/src/configs/config.ts`: `rate_limit_upload_window_ms: parsePositiveInt(process.env.RATE_LIMIT_UPLOAD_WINDOW_MS, 60000)` and `rate_limit_upload_max_requests: parsePositiveInt(process.env.RATE_LIMIT_UPLOAD_MAX, 10)`.
  - `server/src/middlewares/rateLimiter.ts`: export `uploadLimitHandler` (logs `OR-002` JSON with `type: 'UPLOAD_LIMIT'`, `ip`, `userId`, `path`; returns `429` with `code: 'UPLOAD_LIMIT_EXCEEDED'` and `retry_after: res.getHeader('Retry-After')`) and `uploadLimiter` (`prefix: 'rl:upload:'`, keyed by `customReq.user?.id || req.ip || 'anonymous'`, built via `createRateLimiter`).
  - Mount `uploadLimiter` immediately after `authorizeUser` and before `upload.single('file')` in `server/src/routes/apis/upload.routes.ts`.
- **DM Preview Media (`FR-029`, `N3`)**:
  - Preserve Spec 012's two regimes: `attachments` require conversation participation (`404` otherwise); `previews` use unguessable UUIDv4 capability URLs (accessible to any authenticated user). Prove both plus `401`, invalid filename/traversal non-`200`, `404` missing file, and `X-Content-Type-Options: nosniff` in `server/tests/api/message.api.test.ts` (or dedicated media cases).
- **Dead Auth Guards (`FR-031`, `N7`)**:
  - Remove all 45 unreachable guards across 11 controller files: `message` (14), `follows` (7), `posts` (5), `shares` (4), `users` (3), `comments` (3), `bookmarks` (3), `reports` (2), `likes` (2), `search` (1), `auth` (1).
  - Wait — note TypeScript strictness: `ICustomRequest['user']` stays optional because public routes/pre-auth middleware also use `ICustomRequest`. Inside handlers mounted strictly behind `authorizeUser`, extract `const userId = req.user!.id!;` (safe because `authorizeUser` now verifies `decodedUser.id` in R10).
- **Unused `ts-node` (`FR-032`, `N8`)**:
  - Remove `"ts-node"` from `server/package.json` `devDependencies` (refresh `server/pnpm-lock.yaml` via `pnpm remove ts-node` inside `server/`).
  - Remove the `"ts-node": { "esm": true }` block from `server/tsconfig.json:112-114`.
- **Coverage Single-File Glob Fix (`server/tests/helpers/coverageSets.ts`)**:
  - Today `toThresholdGlob` emits `${directory}/{${names.join(',')}}.ts`, which produces `{a}.ts` when a directory has only 1 file. Update to `names.length === 1 ? \`${directory}/${names[0]}.ts\` : \`${directory}/{${names.join(',')}}.ts\``.

---

## R13 — Existing Tests Intentionally Updated by Spec 015

The following existing assertions pin old (pre-015) behavior and will be intentionally updated in the phase that changes that behavior (zero tests skipped, deleted, or weakened):

| Test File | Lines | Pre-015 Assertion | Spec 015 Updated Assertion | Phase |
|---|---|---|---|---|
| `server/tests/model/timestamps.pin.test.ts` | 1–82 | Expects `-7h` shift & swapped order | Asserts identical order & instants across `UTC`, `Asia/Ho_Chi_Minh`, `America/New_York` | A |
| `server/tests/model/staleCounts.pin.test.ts` | 1–120 | Expects stale counts `> 0` after user delete | Asserts all 6 counters equal `0` / exact row counts across cascades & concurrency | A |
| `server/tests/model/bookmark.test.ts` | 164–177 | Expects unknown cursor to return page 1 | Expects `AppError(400, 'Invalid pagination cursor')` | C |
| `server/tests/unit/activityCursor.test.ts` | 46–69 | Expects empty id, extra pipe, non-date decoded | Expects `null` for empty id, extra pipe, non-ISO date, non-UUID id, >512 chars; adds µs round-trip | C |
| `server/tests/unit/uploadValidation.test.ts` | 110 | Expects `detectValidatedImageMime(TINY_GIF, ['image/gif'])` to return `null` | Expects `{ mime: 'image/gif', ext: 'gif' }` (DM default call still rejects GIF!) | D |
| `server/tests/unit/uploadAuth.test.ts` | 32 | Expects `{ message, error }` without `success` | Expects `{ success: false, message, error }` | D |
| `server/tests/unit/authFingerprint.test.ts` | 41, 61 | Expects `{ message, error }` without `success` | Expects `{ success: false, message, error }` | D |
| `server/tests/api/posts.feed.api.test.ts` | 128–137, 190–199 | Expects HTTP `200` for empty-ID activity cursor (`2026-01-01T00:05:00.000Z\|`) | Expects HTTP `400` (`FR-017` rejects missing/non-UUID `id`) | C |
| `server/tests/model/user.test.ts` | 138–150 | Calls `model.update(..., { password: TEST_PASSWORD, first_name: 'Renamed', ... })` without `current_password` | Omits `password` for non-credential rename or passes `current_password: TEST_PASSWORD`; adds `FR-036`/`FR-037` assertions | D |
