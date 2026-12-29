# Quickstart & Verification Guide: Server Hardening & Known Gaps (Spec 015)

**Branch**: `015-server-hardening` | **Date**: 2026-12-25 | **Spec**: [spec.md](./spec.md) | **Plan**: [plan.md](./plan.md)

All server commands run from `server/` unless noted. Never print `server/.env`, `server/.env.test`, or secret values.

---

## 1. Development Database (`post_it`) Untouched Snapshot Bracket

Take a snapshot from `postgres` (not `post_it`) before and after migration or test runs to prove the dev database is never touched:

```bash
psql -d postgres -Atc "SELECT xact_commit + xact_rollback, sessions FROM pg_stat_database WHERE datname = 'post_it'"
```

Note: PostgreSQL autovacuum adds `+2` commits once per minute with `sessions` unchanged. Take both readings within the same minute and verify `sessions` is unchanged.

> **Production / Dev DB Deployment Warning (`FR-001`)**: Local PostgreSQL defaults to `Asia/Ho_Chi_Minh` (UTC+7). Before ever applying Migration 1 (`20261225000001-convert-timestamps-to-timestamptz`) to `post_it` or production, take a backup first (`pg_dump -Fc post_it > backup-pre-015.dump`).

---

## 2. Phase A Gate — Migrations (`up -> down -> up`), UTC Pool & Counters

```bash
cd server

# 1. Apply both new migrations to post_it_test (DATABASE_URL must be unset)
env -u DATABASE_URL pnpm run migrate:test

# 2. Verify only migrations.run_on remains timestamp without time zone
psql -d post_it_test -Atc "
  SELECT table_name || '.' || column_name
  FROM information_schema.columns
  WHERE table_schema = 'public' AND data_type = 'timestamp without time zone'
  ORDER BY 1;
"
# Expected output: migrations.run_on (1 row only)

# 3. Verify 12 counter triggers exist (2 existing share + 10 new)
psql -d post_it_test -Atc "
  SELECT count(*) FROM pg_trigger
  WHERE NOT tgisinternal AND tgname LIKE 'trg_maintain_%';
"
# Expected output: 12

# 4. Verify up -> down -> up round trip cleanly removes and restores triggers/constraints/types
env -u DATABASE_URL node --env-file=.env.test node_modules/db-migrate/bin/db-migrate down -e test -c 2
psql -d post_it_test -Atc "
  SELECT count(*) FROM pg_trigger
  WHERE NOT tgisinternal AND tgname LIKE 'trg_maintain_%';
"
# Expected output: 2 (shares only)
env -u DATABASE_URL pnpm run migrate:test

# 5. Run phase verification gates + pin-test conversions across 3 time zones
pnpm exec vitest run tests/model/timestamps.pin.test.ts tests/model/staleCounts.pin.test.ts
pnpm run typecheck && pnpm exec tsc --noEmit -p tsconfig.json && pnpm run lint && pnpm run prettier:check && pnpm test
```

---

## 3. Phase B Gate — Single Connection, Cold Pool, `N6` Guard & RBAC/Errors

```bash
cd server

# 1. N6 DATABASE_URL refusal guard checks (all 3 must exit 1 before opening any DB connection)
DATABASE_URL=postgres://invalid:invalid@127.0.0.1:1/none pnpm run migrate:up; echo "exit=$?"
DATABASE_URL="" pnpm run migrate:down; echo "exit=$?"
# Also verified via unit test covering server/.env containing DATABASE_URL

# 2. Targeted Phase B tests (single-connection max:1, rotateToken atomicity, cold-pool 100x100 burst,
#    super_admin concurrent revoke/ban/delete, 500->404/403/401 error parity, timing-equalized login)
pnpm exec vitest run \
  tests/model/singleConnection.test.ts \
  tests/model/refreshToken.test.ts \
  tests/model/poolResilience.test.ts \
  tests/api/roles.api.test.ts \
  tests/api/auth.api.test.ts \
  tests/api/error.api.test.ts \
  tests/unit/migrateGuard.test.ts

# 3. Full Phase B gate
pnpm run typecheck && pnpm exec tsc --noEmit -p tsconfig.json && pnpm run lint && pnpm run prettier:check && pnpm test
```

---

## 4. Phase C Gate — Strict Cursors, Microsecond Precision & `O2` Tie-Breakers

```bash
cd server

pnpm exec vitest run \
  tests/unit/activityCursor.test.ts \
  tests/unit/messageCursor.test.ts \
  tests/unit/pagination.test.ts \
  tests/model/post.feed.test.ts \
  tests/model/share.test.ts \
  tests/model/bookmark.test.ts \
  tests/model/like.test.ts \
  tests/api/posts.feed.api.test.ts \
  tests/api/shares.api.test.ts \
  tests/api/bookmarks.api.test.ts \
  tests/api/message.api.test.ts

pnpm run typecheck && pnpm exec tsc --noEmit -p tsconfig.json && pnpm run lint && pnpm run prettier:check && pnpm test
```

---

## 5. Phase D Gate — Upload Isolation, Auth Envelope, Area 6 & Hygiene

```bash
cd server

# 1. Run Phase D suites (upload isolation, DM preview media N3, O3 auth envelope, Area 6 FR-035..037)
pnpm exec vitest run \
  tests/unit/uploadValidation.test.ts \
  tests/unit/uploadAuth.test.ts \
  tests/unit/authFingerprint.test.ts \
  tests/unit/rateLimiterHandler.test.ts \
  tests/api/upload.api.test.ts \
  tests/api/message.api.test.ts \
  tests/api/users.api.test.ts \
  tests/api/auth.api.test.ts

# 2. Verify zero dead UNAUTHENTICATED guards across all controllers (FR-031 / N7)
rg -n "UNAUTHENTICATED|Authentication required|User [Aa]uthentication [Rr]equired|AUTHENTICATION REQUIRED|UNAUTHORIZED!|User ID is required|User ID is Missing" src/controllers/
# Expected: 0 matches

# 3. Verify zero ts-node references remain (FR-032 / N8)
rg -n "ts-node" package.json tsconfig.json pnpm-lock.yaml
# Expected: 0 matches

# 4. Verify server/public/images and server/storage were NOT polluted by tests
git status --short public/ && (test ! -d storage || test -z "$(find storage -type f)")
# Expected: empty output and exit 0

# 5. Full Phase D gate
pnpm run typecheck && pnpm exec tsc --noEmit -p tsconfig.json && pnpm run lint && pnpm run prettier:check && pnpm test
```

---

## 6. Phase E Gate — Coverage Ratchet, 6 Fault Checks (`SC-016`) & Final Verification

### Fault-Injection Regression Checks

For each fault below: apply temporarily -> run the targeted test -> confirm **FAIL** (exit non-zero) -> `git restore <file>` -> confirm **PASS**:

| # | Fault Injected | File | Targeted Command | Expected on Fault |
|---|---|---|---|---|
| 1 | Reintroduce nested `pool.connect()` inside `UserModel.assertUserExists` | `server/src/models/user.ts` | `pnpm exec vitest run tests/model/singleConnection.test.ts` | **FAIL** |
| 2 | Reintroduce manual `UPDATE posts SET number_of_likes = number_of_likes + ...` in `LikeModel.like` | `server/src/models/like.ts` | `pnpm exec vitest run tests/model/like.test.ts tests/model/staleCounts.pin.test.ts` | **FAIL** (double-count) |
| 3 | Reintroduce `updated_at = NOW()` inside `LikeModel.like` | `server/src/models/like.ts` | `pnpm exec vitest run tests/model/post.feed.test.ts` | **FAIL** (`updated_at` moved) |
| 4 | Skip `assertNotLastActiveSuperAdmin` in `RoleModel.revokeRole` | `server/src/models/role.ts` | `pnpm exec vitest run tests/api/roles.api.test.ts` | **FAIL** (0 active `super_admin`) |
| 5 | Restore `req.file.originalname` in filename construction | `server/src/routes/apis/upload.routes.ts` | `pnpm exec vitest run tests/api/upload.api.test.ts` | **FAIL** (non-UUID / traversal) |
| 6 | Restore `SELECT *` (exposing `password`) in `UserModel.getUserByUsername` | `server/src/models/user.ts` | `pnpm exec vitest run tests/api/users.api.test.ts` | **FAIL** (hash leaked) |

### Final Full Binding Gate (`server/`)

```bash
cd server
pnpm run typecheck && pnpm exec tsc --noEmit -p tsconfig.json && pnpm run lint && pnpm run prettier:check && pnpm test && pnpm run test:coverage
```

Confirm:
- All 6 commands exit `0`.
- `MEASURED_SETS` includes all promoted files with zero lowered thresholds and zero removed files (`FR-033`).
- `specs/011-shares-reposts/contracts/shares-api.md` matches the server implementation field for field (`FR-030`).
- `server/TESTING.md` no longer lists fixed items or stale `POST /api/upload` auth text (`FR-033`, `G16`).
- Dev DB (`post_it`) snapshot `sessions` count is identical before and after the final run.
