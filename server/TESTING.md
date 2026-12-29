# Server Testing Guide

Guide to running, writing, and maintaining automated tests for `post-it/server`.

## Prerequisites

- **Node.js 24** and **pnpm**
- **PostgreSQL 15+** running locally (`createdb` and `psql` CLI tools available)
- No running Express server and no running Redis server are required (`rateLimiter` is disabled in `NODE_ENV=test` and Redis + link-preview unfurling use in-process fakes).

## One-Time Test Database Setup

1. Create the dedicated test database (its name **must** end in `_test`):

```bash
createdb post_it_test
```

2. Create `server/.env.test` (git-ignored; **never commit real secrets**). Define these required variables using placeholders or local-only values:

```env
# PostgreSQL test database (must end in _test)
TEST_PG_HOST=localhost
TEST_PG_PORT=5432
TEST_PG_USER=postgres
TEST_PG_PASSWORD=postgres_test_placeholder
TEST_PG_DATABASE=post_it_test

# Application settings required by server config in test mode (placeholders only)
PORT=5000
BASE_URL=http://localhost:5000
CLIENT_URL_DEV=http://localhost:3000
CLIENT_URL_PROD=http://localhost:3000
JWT_ACCESS_SECRET=test-access-secret-placeholder-minimum-32-chars
JWT_REFRESH_SECRET=test-refresh-secret-placeholder-minimum-32-chars
SALT_ROUNDS=4
PEPPER=test-pepper-placeholder
ACCESS_TOKEN_EXPIRY=15m
REFRESH_TOKEN_EXPIRY=7d
```

3. Apply migrations to `post_it_test`:

```bash
cd server
pnpm run migrate:test
```

`migrate:test` reads `TEST_PG_*` from `.env.test` only, refuses to run if `DATABASE_URL` is set in the environment or `server/.env`, runs `db-migrate up -e test`, and verifies schema readiness.

> **Production Safety Rule (FR-029):** No deployed environment (staging or production) may ever run with `NODE_ENV=test`. Test mode disables rate limiters and causes the PostgreSQL pool to refuse any database whose name does not end in `_test`.

## Running Tests & Coverage

Run all test commands from `server/`:

| Command | Purpose |
|---|---|
| `pnpm test` | Run the entire suite (`setup` -> `unit` -> `model` -> `api`). Forces `NODE_ENV=test` and `TZ=UTC`. Exits non-zero on any failure, skipped test, todo test, `.only` test, or zero collected tests. |
| `pnpm run test:coverage` | Run the suite with V8 coverage and enforce per-file layer baselines on `MEASURED_SETS`. |
| `pnpm run test:watch` | Interactive Vitest watch mode while developing locally. |
| `pnpm run typecheck` | Type-check `src/` and `tests/` together using `tsconfig.test.json`. |
| `pnpm exec tsc --noEmit -p tsconfig.json` | Type-check production `src/` alone (keeps `tests/` isolated). |
| `pnpm run lint` | Lint `src/**/*.ts`, `tests/**/*.ts`, and `vitest.config.ts`. |
| `pnpm run prettier:check` | Check formatting across `src/**/*.ts`, `tests/**/*.ts`, and `vitest.config.ts`. |

> **Configuration Type-Checking Note:** `vitest.config.ts` is checked by `pnpm run lint` and `pnpm run prettier:check` but sits outside `tsconfig.test.json`. All Vitest configuration logic lives in `tests/helpers/runnerConfig.ts`, which `pnpm run typecheck` (`tsconfig.test.json`) type-checks.

## Writing Tests by Layer

All tests live under `server/tests/` and end in `.test.ts` (`*.spec.ts` files and tests placed under `server/src/` fail `tests/setup/suite.test.ts`).

| Project | Directory | Database | What to Assert |
|---|---|---|---|
| `setup` | `tests/setup/*.test.ts` | Forbidden | Runner/suite safety invariants (database guard, fake module identity, no `*.test.ts` in `src/`). |
| `unit` (catch-all) | `tests/unit/*.test.ts` (and any `tests/**/*.test.ts` not matched by `setup`/`model`/`api`) | Forbidden (`src/database/pool.ts` import fails `suite.test.ts` and `useTestDatabase()` throws) | Pure return values, edge cases, validation bounds, and thrown error classes without I/O. |
| `model` | `tests/model/*.test.ts` | Required (`useTestDatabase()`) | Real PostgreSQL constraints, triggers, counters, `ON CONFLICT` idempotency, cursor pagination, SQLSTATE cause propagation. |
| `api` | `tests/api/*.api.test.ts` | Required (`useTestDatabase()`) | Full Express middleware chain (`apiClient`), HTTP status codes, standardized response envelopes (required fields + types), auth/CSRF checks, side effects, no leaked SQL/DB internals. |

### Shared Rules & Helpers

- **Catch-all project rule:** `unit` collects every `*.test.ts` under `tests/` that `setup`, `model`, and `api` do not. Never import `src/database/pool.ts` inside `unit` tests.
- **Database lifecycle (`useTestDatabase()`):** Calling `useTestDatabase()` once at the top of a `model` or `api` file is the **only** sanctioned way to use the test database. It resets application tables via `TRUNCATE ... CASCADE` in `beforeEach` (preserving seeded RBAC `roles`/`permissions` tables), pins `TZ=UTC`, and closes `pool` in `afterAll`.
- **Fixtures (`tests/helpers/fixtures.ts`):** Factory builders (`createUser`, `createUsers`, `createPost`, `createShare`, `createFollow`, `createLike`, `createBookmark`, `createMessage`, `createConversationState`, `createBlock`, `at`, `mintAccessToken`) produce constraint-valid rows and explicit UTC timestamps.
- **API client (`tests/helpers/api.ts`):** `apiClient(app)` sends unauthenticated requests; `apiClient(app, userId)` attaches a minted Bearer token, matching `x-fingerprint`, and CSRF cookie/header for mutating methods.
- **Fakes (`tests/helpers/fakes/`):** `redisFake` backs `idempotency` and Redis checks; `linkPreviewFake` intercepts URL unfurling without outbound network calls. Reset automatically per test in `tests/helpers/setup.ts`.
- **Media storage isolation:** Global setup creates a per-run temporary `DM_STORAGE_DIR` (removed in teardown); API tests writing DM attachments must clean `process.env.DM_STORAGE_DIR` in `afterEach` and never touch `server/storage/`.
- **Concurrency (`tests/helpers/concurrency.ts`):** Use `mapWithConcurrentLimit` / `poolConcurrency()` for parallel database contention checks.

## Coverage Ratchet Rule (FR-038)

Measured baselines live in `server/tests/helpers/coverageSets.ts`:

- **Utilities (90% statements/branches/functions/lines):** `src/utilities/pagination.ts`, `extractHashtags.ts`, `pgError.ts`, `uploadValidation.ts`, `messageCursor.ts`, `cursorValidation.ts`, `migrateGuard.ts`, `passwords.ts`
- **Models (80% statements/branches/functions/lines):** `src/models/share.ts`, `like.ts`, `bookmark.ts`, `message.ts`
- **Controllers (70% statements/branches/functions/lines):** `src/controllers/shares.controller.ts`, `message.controller.ts`, `auth.controller.ts`
- **Middlewares (70% statements/branches/functions/lines):** `src/middlewares/auth.ts`, `auth/requirePermission.ts`, `validations/activityCursor.ts`, `validations/userAuth.ts`
- **Routes (70% statements/branches/functions/lines):** `src/routes/apis/upload.routes.ts`

### Promoted Files on Per-Metric Measured Floors (Spec 015)

Per tech-lead review on 2026-12-29, the 19 newly promoted files below sit below their layer baseline and stay in `MEASURED_SETS` with per-metric floors (rounded down from measured percentages) so no file is excluded and every metric ratchets upward:

| File | Stmts | Branch | Funcs | Lines | Floor (S/B/F/L) |
|---|---:|---:|---:|---:|---|
| `src/utilities/activityCursor.ts` | 100% | 86.66% | 100% | 100% | 100 / 86 / 100 / 100 |
| `src/utilities/build-update-query.ts` | 94.73% | 83.33% | 100% | 94.73% | 94 / 83 / 100 / 94 |
| `src/utilities/auth-helpers.ts` | 88.67% | 66.66% | 87.5% | 88.67% | 88 / 66 / 87 / 88 |
| `src/models/auth.ts` | 83.72% | 77.77% | 100% | 85.71% | 83 / 77 / 100 / 85 |
| `src/models/post.ts` | 83.11% | 72.83% | 100% | 83.11% | 83 / 72 / 100 / 83 |
| `src/models/refreshToken.ts` | 72.85% | 87.5% | 85.71% | 71.87% | 72 / 87 / 85 / 71 |
| `src/models/user.ts` | 63.19% | 63.49% | 72.72% | 61.87% | 63 / 63 / 72 / 61 |
| `src/models/comments.ts` | 57.14% | 75% | 60% | 57.14% | 57 / 75 / 60 / 57 |
| `src/models/role.ts` | 45.32% | 45.52% | 54.54% | 47.75% | 45 / 45 / 54 / 47 |
| `src/models/tag.ts` | 32.09% | 33.33% | 63.63% | 29.87% | 32 / 33 / 63 / 29 |
| `src/models/follow.ts` | 22.22% | 25% | 28.57% | 22.22% | 22 / 25 / 28 / 22 |
| `src/controllers/posts.controller.ts` | 70.14% | 0% | 85.71% | 70.14% | 70 / 0 / 85 / 70 |
| `src/controllers/roles.controller.ts` | 77.87% | 57.14% | 62.5% | 77.87% | 77 / 57 / 62 / 77 |
| `src/controllers/bookmarks.controller.ts` | 65.51% | 0% | 66.66% | 65.51% | 65 / 0 / 66 / 65 |
| `src/controllers/users.controller.ts` | 60% | 75% | 57.14% | 60% | 60 / 75 / 57 / 60 |
| `src/controllers/likes.controller.ts` | 50% | 100% | 50% | 50% | 50 / 100 / 50 / 50 |
| `src/controllers/comments.controller.ts` | 42.5% | 0% | 28.57% | 44.73% | 42 / 0 / 28 / 44 |
| `src/middlewares/error.ts` | 94.11% | 53.84% | 100% | 94.11% | 94 / 53 / 100 / 94 |
| `src/middlewares/rateLimiter.ts` | 40% | 20.83% | 21.05% | 51.28% | 40 / 20 / 21 / 51 |

Ratchet rules:
1. Coverage thresholds **only ever rise** once met.
2. A file **never leaves** `MEASURED_SETS` to make `pnpm run test:coverage` pass.
3. A file joins `MEASURED_SETS` when tests for its behavior are added.
4. **Only the tech lead** may lower a threshold number, and only in a reviewed change that records the measured ceiling.

### Files Tested Without Thresholds

These files have automated tests and appear in coverage output, intentionally excluded from `MEASURED_SETS`:

- `src/utilities/ssrfGuard.ts` (unit tests cover IP blocklist; live DNS/fetch paths stay behind test doubles)
- `src/utilities/testDatabase.ts`

## Server Features Not Yet Covered (FR-044)

The following implemented server features still lack dedicated full-layer suites (other files appear in the coverage report with their measured percentages and no threshold):

- **Safety & governance:** reports and moderation HTTP endpoints, audit log
- **Discovery & tags:** full-text search, tags and trending HTTP endpoints
- **Supporting services:** permission cache, live link-preview HTTP/DNS fetching beyond the IP blocklist, rate limiting under load (`NODE_ENV=test` disables limiters; `uploadLimitHandler` is unit-tested)

Under the constitution, any pull request changing one of these features adds or updates tests for the changed behavior and promotes the file into `MEASURED_SETS`.

## Resolved Gaps & Notes (Spec 015)

The items previously recorded by spec `014-testing` as open gaps were resolved and verified by spec `015-server-hardening`:

- **Mixed timestamp types (`FR-043a`):** All nine application columns converted to `TIMESTAMPTZ` and `pool.ts` pinned to `options: '-c TimeZone=UTC'` (`tests/model/timestamps.pin.test.ts`).
- **Stale counts after cascade delete (`FR-043b`):** Ten `AFTER INSERT`/`AFTER DELETE` counter triggers installed with backfill, `SET NOT NULL`, and `CHECK >= 0` (`tests/model/staleCounts.pin.test.ts`).
- **`O1`:** Liking or bookmarking a post no longer updates `posts.updated_at` or feed ordering.
- **`O2`:** Paginated lists (who-shared, bookmarks, likes, global posts) use composite `(timestamp, id)` tie-breakers, `limit <= 50`, and `400` anchor validation.
- **`O3`:** `auth.ts`, `requirePermission.ts`, and `auth-helpers.ts` include `success` on every response.
- **`O4`:** `specs/011-shares-reposts/contracts/shares-api.md` updated to match live `is_shared` and `server/src/app.ts:100`.
- **`O5`:** `activityCursor` preserves 6-digit PostgreSQL microseconds.
- **`O6`:** `POST /api/upload` requires `authorizeUser` and `uploadLimiter`, rejects traversal `originalname`, isolates `UPLOAD_STORAGE_DIR`, writes UUIDv4 filenames with verified extensions (`.gif` included), and serves `/api/images` with `X-Content-Type-Options: nosniff` (`tests/api/upload.api.test.ts`).
- **`N1`:** `messageCursor` rejects non-UUID and cross-format cursors with HTTP `400`.
- **Cold-pool observation (`T036`):** `warmPool()` warms a connection at startup, redundant read-only transactions were removed, and `POOL_TIMEOUT` returns `503` with `Retry-After: 5`.
