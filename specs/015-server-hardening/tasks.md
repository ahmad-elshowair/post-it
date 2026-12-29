# Tasks: Server Hardening & Known Gaps (Spec 015)

**Input**: Design documents from `/specs/015-server-hardening/` (`spec.md`, `plan.md`, `research.md`, `data-model.md`, `quickstart.md`, `contracts/`).
**Branch**: `015-server-hardening` | **Constitution**: `v1.7.0` (Articles I–IX) | **Date**: `2026-12-27`
**Write Scope**: `server/` (plus `specs/011-shares-reposts/contracts/shares-api.md` verification in Phase E). Zero `client/` changes inside the tasks. One sits outside them, committed after Phase B on 2026-12-28: `client/src/api/axiosInstance.ts` leaves the `401` of a refused login to the page (spec.md, Session 2026-12-28). Phase D: when `FR-037` answers a wrong `current_password` with `401`, that route needs the same exception.

## Format & Conventions

- Every task line follows: `- [ ] [TaskID] [P?] [Story?] [Category] Description with exact file path`
- `[P]` = parallelizable (different files, no dependency on incomplete tasks in the same slice).
- `[US1]`–`[US5]` = user stories from `spec.md`.
- `[TDD]` = test-first red→green task placed **before** the production fix it verifies.
- **Test placement rules** (`server/TESTING.md`, enforced by `server/tests/setup/suite.test.ts`):
  - Zero `*.test.ts` files inside `server/src/`.
  - All `model` and `api` tests use `useTestDatabase()` against `post_it_test` only (never mock `pg`, never touch `post_it`).
  - All `unit` tests never import `server/src/database/pool.ts`.
  - Clean up `DM_STORAGE_DIR` and `UPLOAD_STORAGE_DIR` temp directories in `afterEach`; never pollute `server/public/` or `server/storage/`.

---

## Phase A: DB Schema, Triggers & Pool UTC *(Category: Database / Schema / Migrations — Track 8A)*

**Goal**: Convert all 9 naive `timestamp` application columns to `timestamptz`, pin `pool.ts` to UTC, install 10 counter-maintenance triggers + backfill + 4 `CHECK >= 0` constraints, remove duplicate model counter `UPDATE`s (and `updated_at = NOW()` on likes/bookmarks), and convert the two Spec 014 pin tests into passing invariants.
**Stories**: `[US1]` (`FR-001`–`FR-004`), `[US2]` (`FR-005`–`FR-011`), `[US4]` (`FR-019` trigger/toggle side).
**Skills**: `database-migration`, `supabase-postgres-best-practices`, `tdd`, `caveman-commit`.
**Independent Test**: `migrate:test` `up -> down -> up` leaves only `migrations.run_on` naive and 12 `trg_maintain_%` triggers; `timestamps.pin.test.ts` passes across `UTC`, `Asia/Ho_Chi_Minh`, `America/New_York`; `staleCounts.pin.test.ts` passes for user/post/comment-reply/tag cascades and 100 concurrent toggles.

- [X] T001 [P] [US1] [Database / Schema / Migrations] [TDD] Update `server/tests/model/timestamps.pin.test.ts` to assert UTC `SHOW TimeZone`, ISO-8601 UTC output, and identical feed/timeline/post order across `UTC`, `Asia/Ho_Chi_Minh`, and `America/New_York` (`useTestDatabase()`; expected red before Migration 1 & `pool.ts` change)
- [X] T002 [P] [US2] [Database / Schema / Migrations] [TDD] Update `server/tests/model/staleCounts.pin.test.ts` to assert exact counters after user/post/comment-with-3-replies/tag cascades, idempotent double-like/unlike, 100 concurrent like/unlike toggles, `GREATEST(0, ...)` floor guard, and unchanged `posts.updated_at`/`users.updated_at` (seed `tags.post_count = 0` and drop manual `UPDATE posts`/`UPDATE users` counter overrides at `:25-56` so triggers own counts); also refresh stale JSDoc comments on `createLike` and `createBookmark` in `server/tests/helpers/fixtures.ts:272-295` (`useTestDatabase()`; expected red before Migration 2 & model cleanup)
- [X] T003 [US1] [Database / Schema / Migrations] Create `server/migrations/20261225000001-convert-timestamps-to-timestamptz.js` and `server/migrations/sqls/20261225000001-convert-timestamps-to-timestamptz-{up,down}.sql` converting the 9 naive application columns (`follows.created_on`, `likes.created_at`, `posts.{created_at,updated_at}`, `refresh_tokens.{created_at,expires_at,revoked_at}`, `users.{created_at,updated_at}`) to `TIMESTAMPTZ` using `AT TIME ZONE 'UTC'` with `lock_timeout = '5s'`, `statement_timeout = '30s'`, leaving `migrations.run_on` untouched (`FR-001`, `FR-004`)
- [X] T004 [US2] [Database / Schema / Migrations] Create `server/migrations/20261225000002-counter-maintenance-triggers.js` and `server/migrations/sqls/20261225000002-counter-maintenance-triggers-{up,down}.sql` installing 10 `AFTER INSERT`/`AFTER DELETE` triggers (`likes`, `bookmarks`, `comments`, ascending-`user_id` `follows`, `post_tags`) using `COALESCE(col, 0)` and `GREATEST(0, COALESCE(col, 0) - 1)`, one-time backfill for all 6 counters + `shares` without touching `updated_at`, `SET NOT NULL` on the 4 formerly nullable counter columns (`posts.number_of_likes`, `posts.number_of_comments`, `users.number_of_followers`, `users.number_of_followings`; reverted with `DROP NOT NULL` in `down.sql`), and 4 new `CHECK >= 0` constraints (`FR-005`–`FR-011`)
- [X] T005 [US1] [Database / Schema / Migrations] Pin `options: '-c TimeZone=UTC'` on `pool` in `server/src/database/pool.ts` (`FR-002`)
- [X] T006 [P] [US2] [Database / Schema / Migrations] Remove manual counter `UPDATE` and `updated_at = NOW()` from `server/src/models/like.ts` (`FR-008`, `FR-011`, `FR-019`)
- [X] T007 [P] [US2] [Database / Schema / Migrations] Remove manual counter `UPDATE`s and `updated_at = NOW()` from `server/src/models/bookmark.ts` (`FR-008`, `FR-011`, `FR-019`)
- [X] T008 [P] [US2] [Database / Schema / Migrations] Remove manual counter `UPDATE`s from `server/src/models/comments.ts` (`FR-008`)
- [X] T009 [P] [US2] [Database / Schema / Migrations] Remove manual counter `UPDATE`s from `server/src/models/follow.ts` (`FR-008`)
- [X] T010 [P] [US2] [Database / Schema / Migrations] Remove manual counter `UPDATE`s and `decrementPostCount` from `server/src/models/tag.ts` and sort combined `toRemove` + `toAdd` tag mutations in a single deterministic ascending tag-name order in `TagModel.syncPostTags` to avoid lock cycles; remove tag decrement call from `server/src/models/post.ts` (`FR-008`, `FR-010`)
- [X] T011 [US2] [Database / Schema / Migrations] Verify `up -> down -> up` migration round trip (using `env -u DATABASE_URL node --env-file=.env.test node_modules/db-migrate/bin/db-migrate down -e test -c 2` for the rollback step), `information_schema` (only `migrations.run_on` naive; 4 counter columns `NOT NULL`), 12 `trg_maintain_%` triggers, and seeded drifted-counter backfill on `post_it_test` (`FR-001`, `FR-005`, `FR-009`)
- [X] T012 [US1] [Database / Schema / Migrations] Take dev DB (`post_it`) before/after snapshot and run Phase A gate: `env -u DATABASE_URL pnpm run migrate:test && pnpm exec vitest run tests/model/timestamps.pin.test.ts tests/model/staleCounts.pin.test.ts && pnpm run typecheck && pnpm exec tsc --noEmit -p tsconfig.json && pnpm run lint && pnpm run prettier:check && pnpm test`

---

## Phase B: Single-Client Transactions, Pool Resilience, `N6`, RBAC & Errors *(Category: Backend / API / Business Logic — Track 8A)*

**Goal**: Propagate `externalClient?: PoolClient` across all 7 nested-checkout methods + `ReportModel.getById`, make `RefreshTokenModel.rotateToken` atomic, harden cold-pool bursts (`warmPool()`, `POOL_TIMEOUT` -> `503` + `Retry-After: 5`), add shared `N6` `DATABASE_URL` guard, serialize last-active `super_admin` preservation with `pg_advisory_xact_lock`, and eliminate `500 → 404/403/401` parity mismatches and login enumeration.
**Stories**: `[US3]` (`FR-012`–`FR-015`), `[US5]` (`FR-020`–`FR-022`).
**Skills**: `tdd`, `nodejs-backend-patterns`, `error-handling-patterns`, `caveman-commit`.
**Independent Test**: `singleConnection.test.ts` passes on a `max: 1` pool; `rotateToken` fault test rolls back cleanly; reuse of a revoked token revokes all user sessions; `migrateGuard` refuses shell/`""`/`.env` `DATABASE_URL`; 100×100 cold-pool burst serves 100% of requests; 100 concurrent `super_admin` revoke/ban/delete races leave ≥ 1 active holder; login returns byte-identical `401` with dummy bcrypt run.

- [X] T013 [P] [US3] [Backend / API / Business Logic] [TDD] Create `server/tests/unit/migrateGuard.test.ts` testing `DATABASE_URL` refusal for set shell value, empty string `""`, and `.env` presence (no `pool.ts` import; sentinel comparisons only) (`FR-014`)
- [X] T014 [P] [US3] [Backend / API / Business Logic] [TDD] Create `server/tests/model/singleConnection.test.ts` running `UserModel.update`, `UserModel.delete`, `UserModel.updateOnlineStatus`, `PostModel.update`, `PostModel.delete`, offline `AuthModel.login`, `RefreshTokenModel.rotateToken`, `RoleModel.revokeRole`, `RoleModel.assignRole` (`'banned'`), and `reports.controller.ts` (`dismissReport`/`resolveReport` rollback calling `ReportModel.getById`) against a `max: 1` pool (`useTestDatabase()`) (`FR-012`)
- [X] T015 [P] [US3] [Backend / API / Business Logic] [TDD] Add/update `server/tests/model/refreshToken.test.ts` for mid-transaction failure injection (neither revocation nor successor persists) and `verifyTokenStatus` / reuse-detection session revocation across all user tokens (`useTestDatabase()`) (`FR-013`)
- [X] T016 [P] [US3] [Backend / API / Business Logic] [TDD] Create `server/tests/model/poolResilience.test.ts` covering 100 consecutive 100-request cold-pool bursts (`max: 20`) and forced `POOL_TIMEOUT` -> `503` + `Retry-After: 5` (`useTestDatabase()`) (`FR-015`)
- [X] T017 [P] [US5] [Backend / API / Business Logic] [TDD] Update/create `server/tests/api/roles.api.test.ts`, `server/tests/api/auth.api.test.ts`, and `server/tests/api/error.api.test.ts` covering `FR-013` (revoked-token reuse on `POST /api/auth/refresh-token` and `GET /api/auth/is-authenticated` revokes all active user sessions), `FR-020` (self/other revoke, delete, `assignRole('banned')`, `409` already banned, 100 concurrent mutual revokes/bans), `FR-021` (`404`/`403`/`409` parity, 0 `500`s), and `FR-022` (byte-identical `401`, dummy bcrypt spy, banned `403` after valid password) (`useTestDatabase()`)
- [X] T018 [US3] [Backend / API / Business Logic] Create `server/src/utilities/migrateGuard.ts` and `server/src/scripts/migrate.ts`, update `server/package.json` (`migrate:up`/`migrate:down` -> `scripts/migrate.ts`), and refactor `server/tests/helpers/migrateTestDatabase.ts` to reuse `migrateGuard.ts` (`FR-014`)
- [X] T019 [P] [US3] [Backend / API / Business Logic] Update `server/src/configs/config.ts` (`parsePositiveInt` for `DB_CONNECTION_TIMEOUT_MS`), `server/src/database/pool.ts` (export `warmPool()`), `server/src/index.ts` (invoke `void warmPool().catch((err) => console.warn(JSON.stringify({ level: 'warn', message: 'Initial pool warm-up failed', errorMessage: err instanceof Error ? err.message : String(err) })))`), drop redundant read-only `BEGIN`/`COMMIT` wrappers from `PostModel.index`, `PostModel.feed`, `PostModel.userPosts`, `ShareModel.getSharesByPostId`, and `BookmarkModel.getUserBookmarks`, update `server/src/utilities/pgError.ts` (classify `POOL_TIMEOUT` -> `503`), and update `server/src/middlewares/error.ts` (set `Retry-After: 5` on retryable `503`s) (`FR-015`)
- [X] T020 [US3] [Backend / API / Business Logic] Propagate `externalClient?: PoolClient` in `server/src/models/user.ts` (`assertUserExists`, `updateOnlineStatus`, `update`, `delete`), `server/src/models/post.ts` (`checkPostExist`, `update`, `delete`), `server/src/models/auth.ts` (`login` single client + `inTransaction` flag), `server/src/models/refreshToken.ts` (`createToken(..., externalClient?)`, atomic single-tx `rotateToken`, and `verifyTokenStatus(userId, fingerprintHash): Promise<'valid' | 'revoked' | 'invalid'>`), `server/src/controllers/auth.controller.ts` (call `await refresh_token_model.revokeAllUserTokens(decodeUser.id)` before `handleInvalidToken` on `'revoked'` in `refreshToken` and `checkAuthStatus`), `server/src/models/report.ts` (`getById`), and `server/src/controllers/reports.controller.ts` (pass connection) (`FR-012`, `FR-013`)
- [X] T021 [US5] [Backend / API / Business Logic] Implement `RoleModel.assertNotLastActiveSuperAdmin(client, userId)` using `pg_advisory_xact_lock(hashtext('post_it:super_admin_guard'))` excluding `banned` holders, add explicit missing-user (`404` `'User not found'`) and missing-role (`404` `'Role not found'`) checks in `RoleModel.assignRole` and `RoleModel.revokeRole`, invoke `assertNotLastActiveSuperAdmin` inside `server/src/models/role.ts` (`revokeRole`, `assignRole` when assigning `'banned'` after `409` duplicate check) and `server/src/models/user.ts` (`delete`), and delete the broken pre-`BEGIN` `checkNotLastSuperAdmin` helper and its call from `server/src/controllers/roles.controller.ts:290-301, 342-349` (`FR-020`, `FR-021`)
- [X] T022 [P] [US5] [Backend / API / Business Logic] Replace plain errors with typed `AppError` (`404`/`403`/`409`) in `server/src/models/post.ts`, `server/src/models/bookmark.ts`, `server/src/models/like.ts`, `server/src/models/comments.ts`, and `server/src/models/role.ts` (ensuring `RoleModel.assignRole` throws `404` for missing user/role instead of FK `23503`), and remove string-matching error handling in `bookmarks`, `comments`, `posts`, and `roles` controllers (`FR-021`)
- [X] T023 [US5] [Backend / API / Business Logic] Add cached `getDummyHash()` in `server/src/utilities/passwords.ts`, remove login existence/password checks and delete the unused `checkPassword` validator (`:44-66`) plus the dead `'login'` branch of `isEmailExist` (`:85-110`) in `server/src/middlewares/validations/userAuth.ts`, and return timing-equalized `401` (`'Invalid email or password'`) and banned `403` (`'Account is suspended'`) in `server/src/models/auth.ts` and `server/src/controllers/auth.controller.ts` (`FR-022`)
- [X] T024 [US3] [Backend / API / Business Logic] Run Phase B gate from `server/`: `DATABASE_URL` refusal checks + targeted Phase B vitest run + `pnpm run typecheck && pnpm exec tsc --noEmit -p tsconfig.json && pnpm run lint && pnpm run prettier:check && pnpm test`

---

## Phase C: Strict Cursors & Keyset Pagination *(Category: Backend / API / Business Logic — Track 8A)*

**Goal**: Enforce strict UTC ISO-8601 and route-specific key-format cursor validation (`uuid` vs `conversation_key`), preserve 6-digit PostgreSQL microseconds in `activityCursor`, add `O2` composite `(timestamp, id)` tie-breakers + `limit <= 50` clamping + `400` anchor validation, fix `createPaginationResult`'s backward-probe slice bug, and prove `O1` feed stability.
**Stories**: `[US4]` (`FR-016`–`FR-019`).
**Skills**: `nodejs-backend-patterns`, `typescript-advanced-types`, `tdd`, `caveman-commit`.
**Independent Test**: Malformed and cross-format DM/feed/`O2` cursors return `400` with no data query; sub-ms feed ties and same-ts `O2` ties page forward and back with zero skips or repeats; liking/bookmarking leaves `posts.updated_at` and feed order unchanged.

- [X] T025 [P] [US4] [Backend / API / Business Logic] [TDD] Create/update `server/tests/unit/messageCursor.test.ts`, `server/tests/unit/activityCursor.test.ts`, and `server/tests/unit/pagination.test.ts` covering >512 char rejection, strict UTC ISO + calendar round-trip, legacy 3-digit ms acceptance, `uuid` vs `conversation_key` cross-format rejection, exact JSON keys, µs preservation, and both `probeAtStart = false` (default) and `probeAtStart = true` branches (`no pool.ts` import) (`FR-016`–`FR-018`)
- [X] T026 [P] [US4] [Backend / API / Business Logic] [TDD] Update `server/tests/model/post.feed.test.ts`, `server/tests/model/share.test.ts`, `server/tests/model/bookmark.test.ts`, and `server/tests/model/like.test.ts` for sub-ms ties, composite `(ts, id)` forward/backward paging, `400` unknown/out-of-scope cursor, model-layer `limit=50` defense-in-depth clamp, and `O1` `posts.updated_at` immutability on like/bookmark (`useTestDatabase()`) (`FR-017`–`FR-019`)
- [X] T027 [P] [US4] [Backend / API / Business Logic] [TDD] Update `server/tests/api/posts.feed.api.test.ts` (converting the two `validTimestampEmptyId` cases at `:128-137, :190-199` from `200` to `400` per `FR-017`), `server/tests/api/shares.api.test.ts`, `server/tests/api/bookmarks.api.test.ts`, and `server/tests/api/message.api.test.ts` for `400` invalid cursor envelopes, `400` from `paginationValidator` when HTTP `limit > 50` (`FR-018`), and clean tie pagination (`useTestDatabase()`, `DM_STORAGE_DIR` cleanup in `afterEach`) (`FR-016`–`FR-018`)
- [X] T028 [US4] [Backend / API / Business Logic] Create `server/src/types/cursor.ts` (`TMessageCursorKeyFormat`, `TCompositeCursor`, `TActivityCursor`) and `server/src/utilities/cursorValidation.ts` (shared strict UTC ISO, calendar round-trip, UUID, and `conversation_key` helpers) (`FR-016`, `FR-017`)
- [X] T029 [P] [US4] [Backend / API / Business Logic] Harden `server/src/utilities/messageCursor.ts` (strict base64url, exact JSON keys, `keyFormat` parameter) and pass `'conversation_key'` vs `'uuid'` from `server/src/models/message.ts` (`FR-016`)
- [X] T030 [P] [US4] [Backend / API / Business Logic] Update `server/src/utilities/activityCursor.ts` and `server/src/middlewares/validations/activityCursor.ts` to accept/preserve 6-digit µs UTC strings, validate UUID `id`, and update `server/src/models/post.ts` (`feed`, `userPosts`) to project `to_char(..., 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS activity_cursor_at`, bind `$N::timestamptz`, and strip `activity_cursor_at` from responses (`FR-017`)
- [X] T031 [P] [US4] [Backend / API / Business Logic] Add optional `probeAtStart = false` parameter to `createPaginationResult` in `server/src/utilities/pagination.ts` (slicing `data.slice(data.length - options.originalLimit)` when `probeAtStart` and `hasMore` are `true`, keeping untouched non-reversing callers `users.controller.ts:getFriends`, `follows.controller.ts:getFollowings`, and `follows.controller.ts:getFollowers` byte-identical) (`FR-018`, `FR-034`)
- [X] T032 [US4] [Backend / API / Business Logic] Add composite `(ts, id)` tie-breakers, scoped anchor lookups (`400` on missing/malformed cursor), and `limit <= 50` defense-in-depth clamping in `server/src/models/share.ts`, `server/src/models/bookmark.ts`, `server/src/models/like.ts`, `server/src/models/post.ts` (`index`), and `server/src/controllers/posts.controller.ts`, and pass `options.direction === 'previous'` as `probeAtStart` from reversing callers (`shares.controller.ts`, `bookmarks.controller.ts`, `posts.controller.ts:index`, `users.controller.ts:getUsers`) (`FR-018`)
- [X] T033 [US4] [Backend / API / Business Logic] Run Phase C gate from `server/`: targeted Phase C vitest run + `pnpm run typecheck && pnpm exec tsc --noEmit -p tsconfig.json && pnpm run lint && pnpm run prettier:check && pnpm test`

---

## Phase D: Upload Isolation, Auth Envelope, Area 6 & Hygiene *(Category: Auth & Security + Refactoring / Bugfix — Track 8A)*

**Goal**: Implement Area 6 (`FR-035` registration rules, `FR-036` password hash & public email removal, `FR-037` `current_password` requirement), add `success: false` to `middlewares/auth.ts` (8) and `middlewares/auth/requirePermission.ts` (6) and `success: false`/`true` to `utilities/auth-helpers.ts` (`O3`), hard-isolate `POST /api/upload` with `UPLOAD_STORAGE_DIR`, `validateOriginalFilename`, UUIDv4 + `'image/gif': 'gif'`, `uploadLimiter` (10 req/min/user), and `nosniff` (`O6`), prove `N3` DM media access rules, remove 45 dead guards (`N7` — **own atomic commit inside Phase D**), and remove `ts-node` (`N8`).
**Stories**: `[US5]` (`FR-023`–`FR-029`, `FR-031`, `FR-032`, `FR-035`–`FR-037`).
**Skills**:
- `T034–T041, T044` (Auth & Security): `tdd`, `security-audit`
- `T042–T043` (Refactoring / Bugfix): `safe-refactor`
- Commit hygiene: `caveman-commit`
**Independent Test**: `upload.api.test.ts` leaves `server/public/` and `server/storage/` untouched; recursive no-password-hash assertion passes across user/auth endpoints; `rg` finds 0 dead guards and 0 `ts-node` references; `auth.ts`, `requirePermission.ts`, and `auth-helpers.ts` return `success: false` (and `success: true` on `200`) with byte-identical existing fields.

- [X] T034 [P] [US5] [Auth & Security] [TDD] Update/create `server/tests/unit/uploadValidation.test.ts`, `server/tests/unit/uploadAuth.test.ts`, `server/tests/unit/authFingerprint.test.ts`, and `server/tests/unit/rateLimiterHandler.test.ts` covering `validateOriginalFilename`, `'image/gif': 'gif'`, `success: false` on all 8 `auth.ts` + 6 `requirePermission.ts` responses + `success: false`/`true` on `auth-helpers.ts` + missing `decodedUser.id`, `uploadLimitHandler` `429` (`code: 'UPLOAD_LIMIT_EXCEEDED'`, `retry_after`, `OR-002` log), `RATE_LIMIT_UPLOAD_WINDOW_MS`/`MAX` env parsing & fallback, and `uploadLimiter` mount order (`authorizeUser` -> `uploadLimiter` -> `upload.single`) (`FR-023`, `FR-024`, `FR-026`, `FR-027`)
- [X] T035 [P] [US5] [Auth & Security] [TDD] Create `server/tests/api/upload.api.test.ts` covering `401`, traversal `400`, invalid folder/MIME `400`, 5 MB `413`, UUIDv4 non-collision, `.gif` magic bytes, `nosniff`, unwritable root `500` without path leak, and temp `UPLOAD_STORAGE_DIR` cleanup in `afterEach` (`useTestDatabase()`; `uploadLimiter` `429` is disabled under `NODE_ENV=test` and covered at unit seam in `T034`) (`FR-024`–`FR-028`)
- [X] T036 [P] [US5] [Auth & Security] [TDD] Extend `server/tests/api/message.api.test.ts` proving `N3` access rules (`attachments` non-participant `404`, `previews` capability URL `200`, `401` unauth, traversal non-`200`, DM GIF upload still `400`; `DM_STORAGE_DIR` cleanup in `afterEach`) (`FR-026`, `FR-029`)
- [X] T037 [P] [US5] [Auth & Security] [TDD] Update `server/tests/api/users.api.test.ts`, `server/tests/api/auth.api.test.ts`, and `server/tests/model/user.test.ts` (`:138-150`: omit `password` for non-credential rename or pass `current_password: TEST_PASSWORD`, plus `FR-036`/`FR-037` model assertions) covering `FR-035` (`O'Brien`/`&` unescaped, `user_name` alphabet, max 30/50/64, legacy login OK), `FR-036` (recursive no-password-hash helper, `email` omitted on public routes), and `FR-037` (`current_password` `400`/`401`/`200` matrix) (`useTestDatabase()`)
- [X] T038 [US5] [Auth & Security] Add `success: false` to all 8 responses and reject missing `decodedUser.id` with `403` in `server/src/middlewares/auth.ts`, add `success: false` to all 6 responses in `server/src/middlewares/auth/requirePermission.ts`, and add `success: false` / `success: true` to `handleInvalidToken` and `sendAuthStatusResponse` in `server/src/utilities/auth-helpers.ts` (`FR-023`, `FR-031`)
- [X] T039 [P] [US5] [Auth & Security] Remove `.escape()` and add `user_name` alphabet + max lengths (`30`/`50`/`64`) on registration in `server/src/middlewares/validations/userAuth.ts` (`FR-035`)
- [X] T040 [P] [US5] [Auth & Security] Define `TSafeUser`, `TPublicUser`, `TUpdateUserInput` in `server/src/types/users.ts`; add `PUBLIC_USER_COLUMNS`/`SELF_USER_COLUMNS` projections and `FOR UPDATE` `current_password` verification in `server/src/models/user.ts`; update `server/src/utilities/build-update-query.ts:49` to replace `RETURNING *` with explicit `SELF_USER_COLUMNS` projection (and accept `TUpdateUserInput`, keeping `current_password` excluded from `ALLOWED_UPDATE_FIELDS`); and update `sendResponse.success<...>` generics in `server/src/controllers/users.controller.ts:26, 41, 55, 85` to `TPublicUser` / `IPaginatedResult<TPublicUser>` / `TSafeUser` (`FR-036`, `FR-037`)
- [X] T041 [US5] [Auth & Security] Add `upload_storage_dir`, `RATE_LIMIT_UPLOAD_WINDOW_MS`, and `RATE_LIMIT_UPLOAD_MAX` in `server/src/configs/config.ts`; add `uploadLimitHandler` + `uploadLimiter` in `server/src/middlewares/rateLimiter.ts`; add `validateOriginalFilename`, dynamic `resolveUploadStorageRoot()` (`process.env.UPLOAD_STORAGE_DIR || config.upload_storage_dir`), and `'image/gif': 'gif'` in `server/src/utilities/uploadValidation.ts`; update `server/src/routes/apis/upload.routes.ts`, `server/src/app.ts` (`nosniff` + `resolveUploadStorageRoot()`), `server/tests/helpers/types.ts:150-154` (`uploadDir: string` on `ProvidedContext`), `server/tests/helpers/globalSetup.ts` (temp `UPLOAD_STORAGE_DIR`), and `server/tests/helpers/setup.ts:14-24` (`inject('uploadDir')` -> `process.env.UPLOAD_STORAGE_DIR`) (`FR-024`–`FR-028`)
- [X] T042 [US5] [Refactoring / Bugfix] Remove all 45 dead `UNAUTHENTICATED` guards across the 11 files in `server/src/controllers/` and verify `rg -n "UNAUTHENTICATED|Authentication required|User [Aa]uthentication [Rr]equired|AUTHENTICATION REQUIRED|UNAUTHORIZED!|User ID is required|User ID is Missing" src/controllers/` returns 0 matches (**propose as its own atomic commit inside Phase D**) (`FR-031`)
- [X] T043 [P] [US5] [Refactoring / Bugfix] Remove unused `ts-node` dependency from `server/package.json` / `pnpm-lock.yaml` and its config block from `server/tsconfig.json`; verify `rg` returns 0 matches (`FR-032`)
- [X] T044 [US5] [Auth & Security] Run Phase D gate from `server/`: targeted Phase D vitest run + extended `rg` zero dead guards + `rg` zero `ts-node` + `git status --short public/ && (test ! -d storage || test -z "$(find storage -type f)")` + `pnpm run typecheck && pnpm exec tsc --noEmit -p tsconfig.json && pnpm run lint && pnpm run prettier:check && pnpm test`

---

## Phase E: Ratchet, Contracts, Docs & Final Verification *(Category: Unit & Integration Testing / Lint — Track 8C)*

**Goal**: Verify 100% parity of `specs/011-shares-reposts/contracts/shares-api.md` (`O4`), extend `TCoverageLayer` and expand `MEASURED_SETS` (incl. `middlewares`/`routes`) and fix `toThresholdGlob` for single-file directories in `coverageSets.ts`, update `server/TESTING.md` (`G16` line `:138` + remove fixed items/exclusions + record measured percentages), run all 6 fault-injection checks (`SC-016`), and verify all 6 binding gates + dev DB snapshot.
**Stories**: `[US5]` (`FR-030`, `FR-033`, `FR-034`).
**Skills**: `tdd`, `verify-and-stop`, `caveman-commit`.
**Independent Test**: `pnpm run test:coverage` exits `0` with all promoted files in `MEASURED_SETS`; all 6 fault-injection checks fail when injected and pass when reverted; dev DB `sessions` unchanged.

- [X] T045 [P] [US5] [Unit & Integration Testing / Lint] Verify `specs/011-shares-reposts/contracts/shares-api.md` field by field against live `shares` routes/models and `PostModel.feed`/`userPosts` projections (including `validateShare` at `:62`, `isShared` at `:83`/`:91`, and `is_shared` at `:109`) (`FR-030`)
- [X] T046 [P] [US5] [Unit & Integration Testing / Lint] Extend `TCoverageLayer` in `server/tests/helpers/types.ts:19` to `'utilities' | 'models' | 'controllers' | 'middlewares' | 'routes'`; expand `MEASURED_SETS` with all Spec 015 promoted files (adding `build-update-query.ts` & `auth-helpers.ts` in `utilities`, the 6 modified middleware files in `middlewares` at 70%, and `upload.routes.ts` in `routes` at 70%), fix `toThresholdGlob` for `names.length === 1`, remove `activityCursor.ts`/`messageCursor.ts` exclusion notes in `server/tests/helpers/coverageSets.ts`, and record final measured coverage percentages (`FR-033`)
- [X] T047 [P] [US5] [Unit & Integration Testing / Lint] Update `server/TESTING.md` to remove fixed Known Gaps/exclusion notes, record final measured coverage percentages for all Spec 015 promoted files, and fix stale `POST /api/upload` auth line (`:138`, `G16`) (`FR-033`)
- [X] T048 [US5] [Unit & Integration Testing / Lint] Execute all 6 fault-injection regression checks from `specs/015-server-hardening/quickstart.md` §6 (apply -> confirm FAIL -> `git restore` -> confirm PASS) (`FR-034`, `SC-016`)
- [X] T049 [US5] [Unit & Integration Testing / Lint] Take final dev DB (`post_it`) snapshot and run all 6 binding gates from `server/`: `pnpm run typecheck && pnpm exec tsc --noEmit -p tsconfig.json && pnpm run lint && pnpm run prettier:check && pnpm test && pnpm run test:coverage` (`FR-033`, `FR-034`)

---

## Dependencies & Execution Order

```text
Phase A (T001–T012) ──► Phase B (T013–T024) ──► Phase C (T025–T033) ──► Phase D (T034–T044) ──► Phase E (T045–T049)
```

- Within each phase: `[TDD]` tasks run **first** (confirm red), production tasks follow (minimal diff to green), and the phase gate closes the phase.
- **Parallel opportunities**: `[P]` tasks in each phase touch disjoint files and can be executed in parallel.
- **Atomic commit inside Phase D**: `T042` (45 dead-guard removals) is reviewed and committed separately from the security/upload changes.

---

## Traceability Matrix (`FR-001`–`FR-037`, `SC-001`–`SC-019` → Tasks)

| FR | SC | Phase | Tasks |
|---|---|---|---|
| `FR-001`, `FR-004` | `SC-001`, `SC-002` | A | `T001`, `T003`, `T011`, `T012` |
| `FR-002`, `FR-003` | `SC-001` | A | `T001`, `T005`, `T012` |
| `FR-005`–`FR-011` | `SC-003`, `SC-010` | A | `T002`, `T004`, `T006`–`T012` |
| `FR-012`, `FR-013` | `SC-004`, `SC-005` | B | `T014`, `T015`, `T020`, `T024` |
| `FR-014` | `SC-006` | B | `T013`, `T018`, `T024` |
| `FR-015` | `SC-007` | B | `T016`, `T019`, `T024` |
| `FR-016` | `SC-008` | C | `T025`, `T027`–`T029`, `T033` |
| `FR-017` | `SC-008`, `SC-009` | C | `T025`–`T028`, `T030`, `T033` |
| `FR-018` | `SC-008`, `SC-009` | C | `T025`–`T027`, `T031`–`T033` |
| `FR-019` | `SC-010` | A, C | `T006`, `T007`, `T026`, `T033` |
| `FR-020` | `SC-011` | B | `T017`, `T021`, `T024` |
| `FR-021` | `SC-012` | B | `T017`, `T022`, `T024` |
| `FR-022` | `SC-012` | B | `T017`, `T023`, `T024` |
| `FR-023` | `SC-013` | D | `T034`, `T038`, `T044` |
| `FR-024`–`FR-028` | `SC-014` | D | `T034`, `T035`, `T041`, `T044` |
| `FR-029` | `SC-014` | D | `T036`, `T044` |
| `FR-030` | `SC-015` | E | `T045`, `T049` |
| `FR-031` | `SC-015` | D | `T038`, `T042`, `T044` |
| `FR-032` | `SC-015` | D | `T043`, `T044` |
| `FR-033` | `SC-016` | E | `T046`, `T047`, `T049` |
| `FR-034` | `SC-016` | E | `T048`, `T049` |
| `FR-035` | `SC-017` | D | `T037`, `T039`, `T044` |
| `FR-036` | `SC-018` | D | `T037`, `T040`, `T044` |
| `FR-037` | `SC-019` | D | `T037`, `T040`, `T044` |
