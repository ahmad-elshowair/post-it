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

- **Utilities (90% statements/branches/functions/lines):** `src/utilities/pagination.ts`, `extractHashtags.ts`, `pgError.ts`, `uploadValidation.ts`
- **Models (80% statements/branches/functions/lines):** `src/models/share.ts`, `like.ts`, `bookmark.ts`, `message.ts`
- **Controllers (70% statements/branches/functions/lines):** `src/controllers/shares.controller.ts`, `message.controller.ts`

Ratchet rules:
1. Coverage thresholds **only ever rise** once met.
2. A file **never leaves** `MEASURED_SETS` to make `pnpm run test:coverage` pass.
3. A file joins `MEASURED_SETS` when tests for its behavior are added.
4. **Only the tech lead** may lower a threshold number, and only in a reviewed change that edits `specs/014-testing/spec.md` (`FR-037`) and `server/tests/helpers/coverageSets.ts` together while recording the measured ceiling.

### Files Tested Without Thresholds

These files have automated tests and appear in coverage output, intentionally excluded from `MEASURED_SETS` per `specs/014-testing/plan.md`:

- `src/utilities/ssrfGuard.ts` (unit tests cover IP blocklist; live DNS/fetch paths stay behind test doubles)
- `src/utilities/activityCursor.ts`
- `src/utilities/messageCursor.ts`
- `src/utilities/testDatabase.ts`

## Server Features Not Yet Covered (FR-044)

The following implemented server features have no automated test suite yet (other files appear in the coverage report with their measured percentages and no threshold):

- **Authentication:** registration, login, token refresh and rotation, logout
- **User profiles:** profile update, account deletion endpoints, avatar and cover pictures
- **Social graph & engagement HTTP/model layers:** follows and follower lists, comments
- **Safety & governance:** reports and moderation, roles, permissions, and the audit log
- **Discovery & tags:** full-text search, tags and trending
- **Posts & upload endpoints:** post creation, update, deletion, single-post fetch; like and bookmark HTTP endpoints (models are tested; HTTP layer is not); general upload endpoint (`POST /api/upload`)
- **Supporting middleware & services:** authentication internals, rate limiting (`NODE_ENV=test` disables limiters), permission cache, token helpers, live link-preview HTTP/DNS fetching beyond the IP blocklist

Under the constitution, any pull request changing one of these features adds or updates tests for the changed behavior and promotes the file into `MEASURED_SETS`.

## Known Gaps & Follow-Ups Recorded by This Suite (FR-042, FR-043)

These verified behaviors are recorded rather than fixed by spec `014-testing`:

- **Pin Test — Mixed timestamp types (`FR-043a`, `tests/model/timestamps.pin.test.ts`):** `posts.updated_at` is `timestamp` without time zone while `shares.created_at` is `timestamptz`. Converting the nine `timestamp` columns to `timestamptz` is deferred to a follow-up spec.
- **Pin Test — Stale counts after user cascade delete (`FR-043b`, `tests/model/staleCounts.pin.test.ts`):** Hard-deleting a user cascades via `ON DELETE CASCADE`; only `shares` maintains counts via triggers, leaving likes, comments, bookmarks, follower/following counts, and tag counts stale on surviving records.
- **Observed behavior `O1`:** Liking or bookmarking a post refreshes `posts.updated_at`, changing unified feed ordering.
- **Observed behavior `O2`:** Older paginated lists (who-shared, bookmark list, likes list, global post list) filter on timestamp without a unique tie-breaker.
- **Observed behavior `O3`:** Error bodies differ by producer (`auth.ts` returns `{ message, error }` without `success`, whereas other producers include `success`).
- **Observed behavior `O4`:** Spec `011` `contracts/shares-api.md` contract drift (`is_shared` vs implemented `isShared`; snake-case vs camel-case pagination fields `hasMore`, `nextCursor`, `previousCursor`).
- **Observed behavior `O5`:** Feed `activityCursor` retains millisecond precision (`toISOString()`), unlike the microsecond Direct Message cursor.
- **Observed behavior `O6`:** `POST /api/upload` currently lacks authentication middleware (`upload.routes.ts`).
- **Finding `N1` (`specs/014-testing/research.md` §17):** A Direct Message cursor whose `id` segment is not a UUID passes the cursor decoder and fails in PostgreSQL (`22P02`) with HTTP `500` on history and blocks (`src/models/message.ts`).
- **Cold-pool observation (`T036`):** On cold pool initialization under heavy concurrent test bursts, the default `DB_CONNECTION_TIMEOUT_MS` (`5000` ms) leaves tight headroom (`src/database/pool.ts`).
