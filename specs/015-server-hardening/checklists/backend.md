# Backend Requirements Quality Checklist: Server Hardening & Known Gaps

**Purpose**: Validate completeness, clarity, consistency, and measurability of Spec 015 requirements for database schema migrations, UTC pool pinning, counter integrity, transaction connection discipline, cold-pool resilience, and migration safety guards before planning.
**Created**: 2026-12-25
**Reconciled**: 2026-12-25 (Step 4b — 30/30 verified)
**Feature**: [spec.md](../spec.md)
**Constitution Baseline**: v1.7.0 (Articles IV, VIII; Quality Standards)

## Schema & Migrations (`timestamptz` & UTC Pool)

- [x] CHK001 Are all 9 application columns to convert from `timestamp` to `timestamptz` explicitly enumerated (`follows.created_on`, `likes.created_at`, `posts.created_at`, `posts.updated_at`, `refresh_tokens.created_at`, `refresh_tokens.expires_at`, `refresh_tokens.revoked_at`, `users.created_at`, `users.updated_at`), with `migrations.run_on` explicitly excluded? [Completeness, Spec FR-001]
- [x] CHK002 Is the zero-loss conversion rule (`AT TIME ZONE 'UTC'` semantics) unambiguous for existing rows written in UTC, and are deployment notes required for any database whose historical rows were written outside UTC? [Clarity, Spec FR-001]
- [x] CHK003 Are `down.sql` reversibility requirements explicitly defined, including lossless restoration to `timestamp without time zone` interpreted as UTC and an `up -> down -> up` round-trip check? [Completeness, Spec FR-001, SC-002]
- [x] CHK004 Are migration **idempotency** requirements specified (transactional DDL so an interrupted run across the 9 columns leaves no partial conversion)? [Completeness, Spec FR-001, Constitution Article IV]
- [x] CHK005 Are **lock safety** requirements defined for altering `timestamp` columns on populated tables (`lock_timeout` / `statement_timeout` bounds)? [Completeness, Spec FR-001]
- [x] CHK006 Is preservation of column `DEFAULT` expressions, `NOT NULL` constraints, and indexes referencing the 9 columns explicitly required in both `up` and `down` migrations? [Completeness, Spec FR-001]
- [x] CHK007 Are requirements clear that database views, triggers, and stored functions referencing the 9 converted columns must be preserved across the type change? [Completeness, Spec FR-001]
- [x] CHK008 Is UTC session pinning on every pooled database connection specified independently of both the PostgreSQL server default time zone and the Node.js host OS `TZ` environment variable? [Clarity, Spec FR-002, SC-001]
- [x] CHK009 Are the exact three time zone settings (`UTC`, `Asia/Ho_Chi_Minh`, `America/New_York`) required for both the database session and the server process consistently defined across `FR-003` and `SC-001`? [Consistency, Spec FR-003, SC-001]
- [x] CHK010 Is the API timestamp serialization contract (`ISO-8601` UTC instant unchanged) explicitly preserved across all endpoints returning any of the 9 converted columns? [Completeness, Spec FR-004]

## Counters & Cascade Integrity

- [x] CHK011 Are all 5 application-maintained counter families and all 6 corresponding columns explicitly enumerated (`posts.number_of_likes`, `posts.number_of_bookmarks`, `posts.number_of_comments`, `users.number_of_followers`, `users.number_of_followings`, `tags.post_count`), alongside confirmation that `shares` remains DB-trigger maintained? [Completeness, Spec FR-005]
- [x] CHK012 Are requirements complete across all cascade-delete paths: hard user delete (likes, bookmarks, comments and replies, follows, tags on deleted user's posts), post delete (tags), parent comment delete (replies included), and tag removal from a post? [Coverage, Spec FR-006]
- [x] CHK013 Is the interaction between `ON DELETE CASCADE` on `posts` and `AFTER DELETE` triggers on child tables (`likes`, `bookmarks`, `comments`, `post_tags`) explicitly addressed (child `UPDATE` safely affects zero rows without error or deadlock)? [Edge Case, Spec FR-006, FR-008]
- [x] CHK014 Is the single-maintainer invariant clearly defined so that removing duplicate application-level counter `UPDATE` statements from `LikeModel`, `BookmarkModel`, `CommentModel`, `FollowModel`, `TagModel`, and `PostModel.delete` prevents double-incrementing or double-decrementing? [Consistency, Spec FR-007, FR-008]
- [x] CHK015 Is the `GREATEST(0, ...)` non-negative floor guard explicitly required on every counter decrement trigger, and are no-op mutations (duplicate like, unshare when not shared, unfollow when not following) explicitly required to leave counters unchanged? [Completeness, Spec FR-007, FR-008]
- [x] CHK016 Is deterministic lock ordering explicitly defined for `follows` triggers (preventing mutual-follow deadlocks), and is circular-lock avoidance stated for multi-row cascades on `post_tags` and parent `comments`? [Clarity, Spec FR-008, FR-010]
- [x] CHK017 Does `FR-009` unambiguously specify that the one-time counter backfill migration covers all five newly trigger-maintained counter families and also reconciles `posts.number_of_shares` if drifted? [Completeness, Spec FR-009]
- [x] CHK018 Are rollback (`down.sql`) requirements specified for the counter trigger migration (cleanly dropping newly added triggers and trigger functions without orphaned routines; reconciled counts may remain)? [Completeness, Spec FR-008, FR-009, Constitution Article IV]
- [x] CHK019 Are concurrency outcomes in `FR-010` and `SC-003` measurable, including exact mapping of PostgreSQL retryable errors (`40P01` deadlock, `40001` serialization failure) to HTTP `503` without silent counter drift or hung requests? [Measurability, Spec FR-010, SC-003]
- [x] CHK020 Is the invariant that counter maintenance triggers never modify `posts.updated_at` or `users.updated_at` consistently stated across Story 2 and Story 4? [Consistency, Spec FR-011, FR-019]

## Transactions & Single-Connection Rule (Article IV)

- [x] CHK021 Are all 7 nested-checkout methods across 4 models explicitly enumerated (`UserModel.update`, `UserModel.delete`, `UserModel.updateOnlineStatus`, `PostModel.update`, `PostModel.delete`, `AuthModel.login` offline path, `RefreshTokenModel.rotateToken`) and aligned with Constitution Article IV? [Completeness, Spec FR-012, Constitution Article IV]
- [x] CHK022 Does `FR-012` make the automated check for preventing future nested checkouts objectively defined (automated single-connection pool test with `max: 1`)? [Clarity, Measurability, Spec FR-012, SC-004]
- [x] CHK023 Are the atomicity and failure-injection requirements for `RefreshTokenModel.rotateToken` explicit that revoking the consumed token and inserting its successor occur on one transaction connection, and does reuse detection enforce Article II (revoking all user sessions when a revoked token is presented to `POST /api/auth/refresh-token` or `GET /api/auth/is-authenticated`)? [Completeness, Spec FR-013, SC-005, Constitution Article II]
- [x] CHK024 Is `checkNotLastSuperAdmin` (`FR-020`) explicitly bound to the single-connection transaction rule of `FR-012` across `revokeRole`, `UserModel.delete`, and `POST /api/roles/:userId/assign`? [Consistency, Spec FR-012, FR-020]

## Pool Resilience & Migration Guards (`T080`, `N6`)

- [x] CHK025 Are `N6` guard requirements for `migrate:up` and `migrate:down` explicit about exit code (non-zero), error message contents (naming `DATABASE_URL` and how to clear it), and handling of an empty string `DATABASE_URL=""` vs unset? [Clarity, Edge Case, Spec FR-014, SC-006]
- [x] CHK026 Is the precedence rule between shell-exported `DATABASE_URL` and `server/.env`-loaded `DATABASE_URL` specified so both trigger refusal before any database connection opens? [Completeness, Spec FR-014, SC-006]
- [x] CHK027 Does `FR-015` explicitly require root-cause measurement of the cold-pool timeout to be recorded in `plan.md` before changing pool configuration or `DB_CONNECTION_TIMEOUT_MS`? [Measurability, Spec FR-015]
- [x] CHK028 Are `DB_CONNECTION_TIMEOUT_MS` configurability requirements complete (positive-integer validation with `5000` ms fallback, `503` timeout response includes `Retry-After` header, standard error envelope compliance)? [Clarity, Spec FR-015, SC-007]
- [x] CHK029 Is the 100-consecutive-runs burst criterion (`100` concurrent requests on an empty pool, `0` timeouts, `0` HTTP `500`s) unambiguous about test environment conditions (local Postgres pool size `db_pool_max=20`)? [Measurability, Spec FR-015, SC-007]
- [x] CHK030 Is the decision to omit a dedicated least-privilege PostgreSQL role for `post_it_test` consistently recorded across Assumptions and Out of Scope? [Consistency, Spec Assumptions, Scope Boundaries]

## Cross-File Gaps (Resolved in Step 4b)

- `FR-001` / `FR-008`: Added transactional DDL idempotency, `lock_timeout`/`statement_timeout` bounds, `DEFAULT`/`NOT NULL`/index/view/trigger/function preservation, child `ON DELETE CASCADE` safety, cascade lock-ordering note, and `down.sql` cleanup (`CHK004`–`CHK007`, `CHK013`, `CHK016`, `CHK018`).
- `FR-009`: Clarified that the one-time backfill covers all 5 new trigger families and also reconciles `posts.number_of_shares` if drifted (`CHK017`).
- `FR-010`: Enumerated PostgreSQL SQLSTATE codes `40P01` and `40001` mapped to `503` (`CHK019`).
- `FR-012`: Specified automated single-connection pool test (`max: 1`) including `FR-020` guards (`CHK022`, `CHK024`).
- `FR-014`: Specified non-zero exit code and empty-string `DATABASE_URL=""` refusal matching `migrateTestDatabase.ts:72` (`CHK025`).
- `FR-015`: Specified positive-integer validation with `5000` ms fallback and `Retry-After` header on `503` (`CHK028`).

## Notes

- Reconciled and verified 30/30 items in Step 4b on 2026-12-25.
