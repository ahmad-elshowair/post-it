# Implementation Plan: Server Automated Test Framework & Coverage Backfill

**Branch**: `014-testing` | **Date**: 2026-12-12 | **Spec**: [spec.md](./spec.md)
**Input**: Feature specification from `/specs/014-testing/spec.md` (authoritative over the seed notes of the playbook, including `## Clarifications`, `FR-001`–`FR-045` and `SC-001`–`SC-009`), [checklists/testing.md](./checklists/testing.md) (40/40) and [checklists/requirements.md](./checklists/requirements.md) (16/16)

---

## Summary

The server has no automated tests today, so the constitution's binding gate (`pnpm test` from `server/` must exit 0) cannot even be run. This plan builds the suite and backfills coverage in one feature.

**One command, three layers.** `pnpm test` runs `vitest run` with four projects in a fixed order: the suite setup tests (FR-011, first, once, no database), then pure unit tests (no I/O, files in parallel), then model integration tests on the real `post_it_test` database, then API tests through supertest against the Express application object. The two database layers run one file at a time, so nothing uses the shared database concurrently (FR-016).

**A verdict that fails closed.** `allowOnly: false`, `passWithNoTests: false` and a small reporter that sets a non-zero exit code when any test was skipped, marked todo, focused or left unfinished (FR-002, FR-039).

**The development database stays out of reach** through four independent parts: `TEST_PG_*` in test mode, a `_test` suffix rule asserted by the pool, by the reset and by `pnpm run migrate:test`, a preflight that only detects and instructs (FR-009), and a `test` environment in `database.json` that cannot read `PG_*` (FR-006 to FR-012).

**Small seams, one behavior change.** Production code changes are limited to: the application split from the entry file, the test-mode database mapping and guard, limiters off in test mode, two cursor codecs moved verbatim into `src/utilities/`, and one new validator. The only change of behavior is the one the spec decided: a malformed activity cursor on the two feed endpoints answers `400` instead of `200` or `500` (FR-042, FR-043c).

**Coverage in risk order** (FR-045): shares and their counters, the unified feed, `ON CONFLICT` idempotency, database-error mapping, Direct Messages, each in its own phase with its unit, model and API tests together. Baselines are enforced per file: utilities 90, models 80, controllers 70, on lines, statements, functions and branches (FR-037).

Everything rests on facts checked on 2026-12-12 by reading the installed code or by throwaway experiments; they are listed as V1–V18 in [research.md](./research.md). Five dependencies are added, all `devDependencies`: `vitest`, `@vitest/coverage-v8`, `supertest`, `@types/supertest`, `@faker-js/faker`.

---

## Technical Context

**Language/Version**: TypeScript 5.x (strict mode, ESM `NodeNext`), Node.js 24 (reference machine; verified on 24.14.1)
**Primary Dependencies**: none added at runtime. Added as devDependencies: Vitest 5.1.2, `@vitest/coverage-v8` 5.1.2, supertest 7.3.2, `@types/supertest` 7.2.1, `@faker-js/faker` 10.6.0 (caret ranges). Reused: Express 4, `pg` 8, `db-migrate` 0.11.14, `express-validator`, `tsx` (already present)
**Storage**: PostgreSQL 15+ (`post_it_test`, built from the 15 committed migrations; no table and no migration added). Redis is not used by the suite: the idempotency store is an in-process fake. Attachments go to one folder per run under the operating system's temporary directory
**Testing**: This plan is the test framework. `pnpm test` = `vitest run` (the single gate), `pnpm run test:coverage` = `vitest run --coverage`, `pnpm run typecheck` = `tsc --noEmit -p tsconfig.test.json`, `pnpm run migrate:test` prepares the test database. Static gates: `pnpm run lint` and `pnpm run prettier:check`, whose patterns now also cover `tests/**/*.ts` and `vitest.config.ts`. Verification of the plan itself: [quickstart.md](./quickstart.md)
**Target Platform**: Linux and macOS developer machines and CI runners with a local PostgreSQL (no Docker)
**Project Type**: web-service (backend test infrastructure; no client file changes)
**Performance Goals**: a full run in at most 60 seconds and the pure unit layer in at most 5 seconds (FR-036, SC-005); coverage of utilities 90, models 80, controllers 70, per file, on all four measures
**Constraints**: no production dependency; no change of production behavior except FR-043c (FR-042); the development database is never connected to (FR-006); `.env.test` is local and ignored, with no example file (FR-010); no DDL inside the suite; no real Redis and no outbound request (FR-015, FR-033); tests live under `server/tests/`, apart from the production code (changed from co-location in `fb78fd0`); `ioredis-mock` and `dotenv-cli` are not needed (research.md, section 1)
**Scale/Scope**: 5 devDependencies; 5 new production files and 8 changed ones, plus `package.json`, its lock file and `eslint.config.js`; 15 support files under `tests/helpers/`; 36 test files: 1 setup, 11 unit, 19 model, 5 API

---

## Constitution Check

*GATE: Evaluated before Phase 0 research and re-verified after Phase 1 design.*

| Principle | Requirement | Pre-Research Status | Post-Design Status | Design Evidence |
|---|---|---|---|---|
| **I. Full-Stack TypeScript Strictness** | Strict TS, no `any`, shared types | ⚠️ No test code and no type-check script exist | ✅ Pass | `tsconfig.test.json` covers `src/`, `tests/` and `vitest.config.ts` (since `fb78fd0`; until then the tests sat under `tsconfig.json` `include`); `pnpm run typecheck` added; shared test types in `tests/helpers/types.ts` with the `T` prefix; the runner configuration is test code and lives in `tests/helpers/runnerConfig.ts`, inside the same checks; no `any`; the current code passes `tsc --noEmit` (V15) |
| **II. Security & Auth Priority** | Zero-trust auth, parameterized SQL via `pg` | ✅ Pass | ✅ Pass | Tests authenticate through the real middleware and satisfy CSRF; nothing is stubbed (FR-028); every value a test sends is a bound parameter (FR-039); tokens are minted with the application's own `generateToken` |
| **III. Component-Driven UI & State** | Frontend Zustand / react-hook-form | ✅ N/A | ✅ N/A | Backend-only plan; no client file changes |
| **IV. Relational Data Integrity** | Schema only through `db-migrate`; no leaked structure | ✅ Pass | ✅ Pass, one note | The test database is built only by `pnpm run migrate:test`, which calls `db-migrate` through the `test` environment (FR-008) and refuses `DATABASE_URL` (N6). The suite issues no DDL. Every error body asserted carries no constraint, table, column or SQL (FR-025). The note is in Complexity Tracking: the fault check of SC-008 disables a trigger by hand on the throwaway database and reverts it in the same step |
| **V. Predictable RESTful API** | Standardized response envelope | ✅ Pass | ✅ Pass | Every API test asserts the status and the envelope (FR-027), per [contracts/response-envelopes.md](./contracts/response-envelopes.md). The one behavior change answers with the existing validation envelope, so a `500` and a silent page one become the standard `400` |
| **VI. Tiered Rate Limiting** | Limits applied before handlers, 429 with `Retry-After` | ✅ Pass | ✅ Pass outside test mode | Outside test mode each limiter is the same `express-rate-limit` handler as today. Under `NODE_ENV=test` they are pass-through, by decision of `spec.md` (FR-029); the guide states that no deployed environment runs with that value (FR-040). Justified in Complexity Tracking |
| **VII. File Upload Validation** | Magic bytes, 5 MB, path safety | ✅ Pass | ✅ Pass | Unit tests of `validateFolderName`, `validateFileMime`, `detectValidatedImageMime` (FR-034); API tests of 413 and of a spoofed image (FR-031); attachments land only in the per-run folder (FR-014) |
| **VIII. Efficiency & Performance** | Keyset pagination, no `COUNT(*)` on paginated endpoints | ✅ Pass | ✅ Pass | No production query is added. Pagination helpers get unit tests (FR-034); the feed tests prove ten keyset pages with no skip and no duplicate (FR-021). `COUNT(*)` appears only in test assertions |
| **IX. Outbound Request Safety** | SSRF guard, async unfurl | ✅ Pass | ✅ Pass | The suite makes no real outbound request: the link-preview service is replaced by a double, and `isBlockedIp` is tested with literal addresses only (FR-015) |
| **Quality Standards, Testing Requirements** | `pnpm test` exits 0; fail closed; no skipped test | ❌ **Not met today**: `server/package.json` has no `test` script | ✅ Pass by design | The script exists and runs at least one test; zero tests, a skipped, todo or focused test, or a broken setup exit non-zero (FR-002, FR-039). A test file that no project collects cannot exist (V19). Proven by quickstart 4.2, 4.6 and section 12 |
| **Quality Standards, Sectional Comments and Code Comments** | `// ───── LABEL ─────`; a comment says why, never what | ✅ Pass | ✅ Pass | Applies to test files with logical blocks (FR-039), checked by review at each gate; a comment that restates a name, a type or a signature is removed in that review, by the Comment Rules of `AGENTS.md` |
| **Development Workflow** | Speckit first; Conventional Commits in the message style of v1.6.0 | ✅ Pass | ✅ Pass | This plan; one commit per phase, two in Phase A1 and three in Phase F |

**Gate Result**: no constitution violation is introduced. Two exceptions to the letter of a principle are deliberate, come from `spec.md`, and are justified under Complexity Tracking (limiters off under `NODE_ENV=test`; a reverted manual DDL in one verification step). The testing clause itself is what this feature delivers: it is not met before and passes by design after.

---

## Project Structure

### Documentation (this feature)

```text
specs/014-testing/
├── spec.md                              # Authoritative (FR-001..FR-045, SC-001..SC-009, Clarifications)
├── plan.md                              # This file (/speckit.plan output)
├── research.md                          # Phase 0: verified facts V1–V21, decisions, findings N1–N8
├── data-model.md                        # Phase 1: the run and its verdict, fixture rows, reference data, cursors
├── quickstart.md                        # Phase 1: the commands and expected results of every gate
├── contracts/
│   ├── test-support-api.md              # Phase 1: interfaces the suite is built on
│   ├── response-envelopes.md            # Phase 1: what every API test asserts
│   └── commands-and-exit-codes.md       # Phase 1: scripts, exit codes, messages, phase gate
├── checklists/
│   ├── testing.md                       # 40/40
│   └── requirements.md                  # 16/16
└── tasks.md                             # Phase 2 output (/speckit.tasks — NOT created here)
```

### Source Code (`server/`)

```text
server/
├── vitest.config.ts                     # NEW (A1): NODE_ENV and TZ only; re-exports the test object from tests/helpers/runnerConfig.ts
├── tsconfig.test.json                   # NEW (after A2): the type check of src/, tests/ and vitest.config.ts; `pnpm run typecheck`
├── database.json                        # MODIFY (A1): adds the `test` environment (TEST_PG_* only)
├── package.json                         # MODIFY (A1): 5 devDependencies; scripts test, test:coverage, test:watch, typecheck, migrate:test; lint and prettier also cover tests/
├── eslint.config.js                     # MODIFY (A1): its `files` pattern also covers vitest.config.ts and tests/**/*.ts
├── TESTING.md                           # NEW (G): the test guide (FR-040)
├── src/
│   ├── app.ts                           # NEW (A1): the Express application, `export default app` (src/index.ts:1-110 moved, line 20 excepted)
│   ├── index.ts                         # MODIFY (A1): scheduled jobs, listen, graceful shutdown, signals (today :20 and :112-168)
│   ├── configs/config.ts                # MODIFY (A1): pg_* from TEST_PG_* when node_env is 'test'
│   ├── database/pool.ts                 # MODIFY (A1): asserts the _test suffix before `new Pool` in test mode
│   ├── utilities/
│   │   ├── testDatabase.ts              # NEW (A1): TEST_DATABASE_SUFFIX, isTestDatabaseName, assertTestDatabaseName
│   │   ├── activityCursor.ts            # NEW (C): moved verbatim from models/post.ts:18-32
│   │   └── messageCursor.ts             # NEW (F): moved verbatim from models/message.ts:24-57
│   ├── middlewares/
│   │   ├── rateLimiter.ts               # MODIFY (A1): createRateLimiter(buildOptions); pass-through in test mode
│   │   └── validations/activityCursor.ts        # NEW (C): activityCursorValidator; the one behavior change
│   ├── models/
│   │   ├── post.ts                      # MODIFY (C): imports the activity cursor codec
│   │   └── message.ts                   # MODIFY (F): imports the composite cursor codec
│   └── routes/apis/posts.routes.ts      # MODIFY (C): activityCursorValidator on /feed and /user/:user_id
└── tests/                               # NEW: every test and helper, by layer; excluded from coverage; moved here from src/ by fb78fd0
    ├── setup/
    │   └── suite.test.ts                # (A1) the suite setup tests, FR-011 and FR-038
    ├── unit/
    │   ├── pagination.test.ts           # NEW (B)
    │   ├── activityCursor.test.ts       # NEW (C)
    │   ├── pgError.test.ts              # NEW (E)
    │   ├── messageCursor.test.ts        # NEW (F)
    │   ├── ssrfGuard.test.ts            # NEW (F)
    │   ├── uploadValidation.test.ts     # NEW (F)
    │   ├── extractHashtags.test.ts      # NEW (F)
    │   ├── concurrency.test.ts          # NEW (A2, outside the task list): mapWithConcurrentLimit
    │   ├── authFingerprint.test.ts      # NEW (b575402, outside the task list)
    │   ├── rateLimiterHandler.test.ts   # NEW (b575402, outside the task list)
    │   └── uploadAuth.test.ts           # NEW (b575402, outside the task list)
    ├── model/
    │   ├── reset.test.ts                # NEW (A2): the reset and the reference data
    │   ├── user.test.ts                 # NEW (A2): the 404s of the user model
    │   ├── share.test.ts                # NEW (B)
    │   ├── share.counters.test.ts       # NEW (B)
    │   ├── post.feed.test.ts            # NEW (C)
    │   ├── timestamps.pin.test.ts       # NEW (C): FR-043a
    │   ├── like.test.ts                 # NEW (D)
    │   ├── bookmark.test.ts             # NEW (D)
    │   ├── onConflict.test.ts           # NEW (D)
    │   ├── staleCounts.pin.test.ts      # NEW (D): FR-043b
    │   ├── errorPropagation.test.ts     # NEW (E)
    │   └── message.{send,conversations,history,read,delete,requests,blocks,deletedUser}.test.ts   # NEW (F), 8 files
    ├── api/
    │   ├── shares.api.test.ts           # NEW (A2: two smoke tests; B: complete)
    │   ├── idempotency.api.test.ts      # NEW (B)
    │   ├── posts.feed.api.test.ts       # NEW (C)
    │   ├── error.api.test.ts            # NEW (E)
    │   └── message.api.test.ts          # NEW (F)
    ├── tsconfig.json                    # NEW (E): extends tsconfig.test.json for this folder alone
    └── helpers/
        ├── env.ts                       # (A1) loads and checks .env.test
        ├── preflight.ts                 # (A1) FR-009: detect and instruct
        ├── globalSetup.ts               # (A1) env, preflight, per-run media folder, teardown
        ├── setup.ts                     # (A1) per-file: env, TZ, module fakes, fake reset
        ├── failClosedReporter.ts        # (A1) FR-039
        ├── runnerConfig.ts              # (A1) the `test` object: four ordered projects, reporter, coverage
        ├── coverageSets.ts              # (A1) measured sets and thresholds, FR-037/FR-038
        ├── migrateTestDatabase.ts       # (A1) `pnpm run migrate:test`
        ├── db.ts                        # (A2) useTestDatabase, resetDatabase, query helpers, time-zone helper
        ├── fixtures.ts                  # (A2) make*/create* factories, T0, at(), mintAccessToken
        ├── api.ts                       # (A2) apiClient: bearer token and CSRF for a fixture user
        ├── concurrency.ts               # (A2) poolConcurrency, mapWithConcurrentLimit
        ├── types.ts                     # (A1, extended in A2) shared test types (T* prefix)
        └── fakes/
            ├── redis.ts                 # (A1) replaces src/database/redis.ts in every test context
            └── linkPreview.ts           # (A1) replaces the link-preview service instance
```

**Structure Decision**: Tests and their helpers live under `server/tests/`, apart from the production code, in four layer folders (`setup/`, `unit/`, `model/`, `api/`) and `helpers/`. This reverses the first decision: the plan co-located the tests with the code under `server/src/`, as `spec.md` Assumptions settled, and `fb78fd0` (2026-12-14, after Phase A2) moved them out, keeping `tsconfig.json` isolated to `src/` with a `tsconfig.test.json` for the tests. A suite setup test names every test file left under `src/`. Shared support lives in one directory, `tests/helpers/`, named so that no production module imports it. The layers are told apart by directory: `tests/model/` is the model layer, `tests/api/` the API layer, `tests/unit/` the unit layer, and `unit` is also the catch-all that collects every `*.test.ts` under `tests/` that the other three do not, so that no test file is left without a project (FR-016). `vitest.config.ts` sits at the package root and holds only the two environment assignments. The `test` object lives in `tests/helpers/runnerConfig.ts`. `tsconfig.test.json` covers `src/`, `tests/` and `vitest.config.ts`, and the lint and prettier scripts and the `files` pattern of `eslint.config.js` cover `tests/**/*.ts` and the root file. The test guide is `server/TESTING.md`, because no markdown file exists under `server/`; the root README links to it.

---

## Architecture of one run

1. **Start.** `vitest.config.ts` assigns `NODE_ENV=test` and `TZ=UTC`, whatever the shell holds (V1).
2. **Global setup, once, in the main process.** `loadTestEnvironment()` loads and checks `.env.test`. `checkTestDatabase()` opens one short-lived connection of its own and confirms that the database answers and holds exactly the committed migrations. A per-run media folder is created. Any failure prints one block that ends with the command that fixes it, and no test is loaded (V8).
3. **Per test file, in a worker.** `setup.ts` loads `.env.test` again, re-assigns `TZ` and `DM_STORAGE_DIR`, registers the two module fakes with `vi.mock` (V3), and resets the fakes before every test.
4. **Projects in order** (V2): `setup` (group 0), `unit` (1, files in parallel), `model` (2, one file at a time), `api` (3, one file at a time). `unit` is the catch-all: it collects every `*.test.ts` under `tests/` that the other three do not, so a test file that no project collects cannot exist (V19), and `useTestDatabase()` refuses a file that runs outside the two sequential projects (V20).
5. **Inside a database file.** `useTestDatabase()` truncates every application table before each test, keeps `roles`, `permissions`, `role_permissions` and `migrations`, pins the session zone to `UTC` on every new connection, and ends the pool after the last test.
6. **Verdict.** The default reporter prints. `failClosedReporter` walks every test and sets a non-zero exit code for any test that did not plainly run and pass (V5).
7. **Teardown.** The per-run folder is removed; the attachment tests have emptied it after each test. A file that left a handle behind cannot keep the run alive (V18).

Details, state tables and invariants: [data-model.md](./data-model.md). Interfaces: [contracts/test-support-api.md](./contracts/test-support-api.md).

---

## Changes to production code

These are the only production files this spec touches. Every row except the last two is behavior-preserving (FR-042). **To confirm with the tech lead before Phase A1 starts.**

| # | File | Change | Behavior outside test mode |
|---|---|---|---|
| 1 | `src/app.ts` (new), `src/index.ts` | `src/index.ts:1-110` move to `src/app.ts`, which ends with `export default app`. Line 20, `const port`, stays behind: `app.listen` is its only reader. `index.ts` keeps that line, the two scheduled-job calls, `app.listen`, the graceful shutdown and the two signal handlers, in the same order. Both files sit in `src/`, so the `__dirname` static path is unchanged | Unchanged. Checked by hand at Gate A1 (quickstart 4.8) |
| 2 | `src/configs/config.ts` | The five `pg_*` values come from `TEST_PG_*` when `node_env === 'test'` | Unchanged: byte-for-byte the same values |
| 3 | `src/database/pool.ts` | Before `new Pool`, calls `assertTestDatabaseName(config.pg_database)` when `node_env === 'test'`. The pool connects lazily, so the throw precedes any connection | Unchanged |
| 4 | `src/middlewares/rateLimiter.ts` | `createRateLimiter(buildOptions)` returns a pass-through under `node_env === 'test'` and `rateLimit(buildOptions())` otherwise. Taking a function keeps the `RedisStore` from being built in test mode | Unchanged, same six limiters (FR-029) |
| 5 | `src/utilities/testDatabase.ts` (new) | A pure rule, used by 3, by the reset and by `migrate:test` | New module, imported by production only in test mode |
| 6 | `database.json` | Adds the `test` environment with the five `TEST_PG_*` names | The `dev` environment is untouched |
| 7 | `src/utilities/activityCursor.ts` (new), `src/models/post.ts` | `encodeActivityCursor` and `decodeActivityCursor` move verbatim from `models/post.ts:18-32`; the model imports them | Unchanged |
| 8 | `src/utilities/messageCursor.ts` (new), `src/models/message.ts` | `encodeCompositeCursor`, `decodeCompositeCursor` and `TCompositeCursor` move verbatim from `models/message.ts:24-57` | Unchanged |
| 9 | `src/middlewares/validations/activityCursor.ts` (new), `src/routes/apis/posts.routes.ts` | `activityCursorValidator` is added beside `paginationValidator` on `GET /api/posts/feed` and `GET /api/posts/user/:user_id` | **The one behavior change (FR-043c):** a cursor that does not decode, or whose timestamp is not a date, answers `400` in the validation envelope before any query; before, `200` with page one, or `500` |
| 10 | `server/package.json`, `pnpm-lock.yaml`, `eslint.config.js` | Five devDependencies and five scripts. The lint and prettier scripts and the `files` pattern of `eslint.config.js` also cover `vitest.config.ts` | No runtime change |

The two pinned hazards (FR-043a, FR-043b) and the observed behaviors O1–O6 change nothing in production code or schema.

---

## Verification-Gated Execution Phases

Every phase ends with the same gate, run from `server/`:

```bash
pnpm run typecheck && pnpm run lint && pnpm run prettier:check && pnpm test
```

It passes only when all four exit 0 and the checks named for that phase in [quickstart.md](./quickstart.md) give the expected results. A phase is committed before the next one starts (one commit per phase, except two in Phase A1 and three in Phase F, the two largest, at the boundaries `tasks.md` names), so that the fault checks of quickstart section 11 can be undone with `git restore`.

Tests come first where there is something to build: each seam in Phase A1, its runner configuration and the validator in Phase C are written as a failing test before the code that turns it green. Elsewhere the production code exists, and each area's gate includes a fault that turns its tests red, so no test passes without having been able to fail.

### Phase A1: Runner, verdict, environment and safety

- **Scope**:
  - `package.json`: five devDependencies; scripts `test`, `test:coverage`, `test:watch`, `typecheck`, `migrate:test`; the `lint`, `prettier` and `prettier:check` scripts and `eslint.config.js` cover `vitest.config.ts`. `pnpm install` must report no ignored build script for the new packages (`pnpm-workspace.yaml` has `allowBuilds`).
  - `vitest.config.ts` and `tests/helpers/runnerConfig.ts`, `failClosedReporter.ts`, `coverageSets.ts`.
  - `tests/helpers/env.ts`, `preflight.ts`, `globalSetup.ts`, `setup.ts`, `migrateTestDatabase.ts`, `fakes/redis.ts`, `fakes/linkPreview.ts`.
  - Test first: `tests/setup/suite.test.ts`. Then the production rows 1 to 6 of the table above, one at a time, each turned green by its own test: `testDatabase.ts`, the `config.ts` mapping, the `pool.ts` guard, the `database.json` environment, the `app.ts` split, `createRateLimiter`.
  - The local `server/.env.test` (never committed) and the one-time setup of quickstart section 2.
- **Verification Gate A1**:
  - The gate above exits 0, with `suite.test.ts` the only test file.
  - Quickstart 4.3 (every refusal, development count unchanged), 4.4, 4.5, 4.6 (all eight fail-closed cases), 4.8, 12.6 (`migrate:test` refuses each misuse).
  - Fault 5 of quickstart section 11 fails the gate.

### Phase A2: Database helpers, fixtures and the smoke path

- **Scope**:
  - `tests/helpers/types.ts`, `db.ts`, `fixtures.ts`, `api.ts`, `concurrency.ts`.
  - `tests/model/reset.test.ts`: after a reset every application table is empty except the three seeded ones, which hold 5, 11 and 28 rows; a row written before is gone; the session zone is `UTC` and the Node zone is `UTC`.
  - `tests/api/shares.api.test.ts`, two smoke tests: `401` without credentials, `200` with a minted token and CSRF.
  - `pnpm run test:coverage` is run once to record the starting numbers. No threshold passes yet; that is expected.
- **Verification Gate A2**:
  - The gate above exits 0.
  - Quickstart 4.1, 4.2, 4.7 (no file under `server/storage`, no folder left in the temporary directory, no connection left on `post_it_test`), 12.3, 12.4.
  - A full run takes well under 60 seconds with this little to do; if not, the infrastructure is the cause and is fixed here.

### Phase B: Area 1, shares and their counters

- **Scope**:
  - `tests/unit/pagination.test.ts` (FR-034).
  - `tests/model/share.test.ts` (FR-019): repost, quote post, idempotent duplicate, self-share `23514`, missing post `23503`, unshare, idempotent unshare, re-share, `isShared`, the who-shared list with next and previous pages.
  - `tests/model/share.counters.test.ts` (FR-020): 100 concurrent shares by distinct users end at exactly 100; concurrent unshares end at exactly 0 and never below; a deleted sharer's account decrements every post they shared; a deleted original post removes its shares. "Only the triggers maintain the counter" is proven without DDL: a raw `INSERT` into `shares` raises the counter by one, `ShareModel.share` raises it by exactly one, `unshare` lowers it by one.
  - `tests/api/shares.api.test.ts`, completed (FR-030), including 100 users sharing one post through the API at once, which is the concurrency check spec 011 left as T035.
  - `tests/api/idempotency.api.test.ts` (FR-032): replay, invalid key, the `GET` and `DELETE` guard exercised with the real middleware on a small application built inside the test, because no such route mounts it, `409` through a held claim, fail-open through each of the two switches of the fake, and 30 rapid requests with no `429`.
  - Closes T013, T014, T016, T017, T018, T020, T021, T032 and T035 of spec 011.
- **Verification Gate B**:
  - The gate above exits 0.
  - Quickstart section 5, and fault 1 fails the gate and passes again once reverted.

### Phase C: Area 2, the unified feed and the one behavior change

- **Scope**:
  - `src/utilities/activityCursor.ts` moved verbatim (production row 7), with `tests/unit/activityCursor.test.ts` (FR-034).
  - `tests/model/post.feed.test.ts` (FR-021): posts and shares interleaved most-recent-first; item type, sharer attribution, embedded original post; per-viewer state; followed authors only, with a share by an unfollowed user absent; ten pages and more across items that share a timestamp, no skip and no duplicate in either direction; `index()` returns only original posts.
  - `tests/model/timestamps.pin.test.ts` (FR-043a), the only test allowed to change a time zone. It restores `UTC` in `finally`.
  - Test first: `tests/api/posts.feed.api.test.ts` (FR-043c) is written and seen failing, since the malformed cursor still answers `200` or `500`. Then `activityCursorValidator` is added to the two routes and the test turns green.
  - Closes T026, T027, T028 and T033 of spec 011.
- **Verification Gate C**:
  - The gate above exits 0, also under `TZ=Asia/Ho_Chi_Minh` and `TZ=America/New_York` (quickstart 4.4).
  - Quickstart section 6, and faults 2 and 6 fail the gate.

### Phase D: Area 3, `ON CONFLICT` idempotency and counters

- **Scope**:
  - `tests/model/like.test.ts` and `tests/model/bookmark.test.ts` (FR-022): add and remove, idempotency, the counter after every toggle and under concurrent toggles, never negative, list pagination, `isLiked`, `isBookmarked`.
  - `tests/model/onConflict.test.ts` (FR-024): shares, likes, bookmarks, blocks and conversation-state upserts. A duplicate inserts nothing and leaves counters and state unchanged, sequentially and when attempts run concurrently. Concurrency never exceeds `poolConcurrency()`.
  - `tests/model/staleCounts.pin.test.ts` (FR-043b): for each count that application code maintains, a cascade delete leaves it too high. The rows are direct fixtures, so no recounting code runs.
- **Verification Gate D**:
  - The gate above exits 0.
  - Quickstart section 7. The pin test's name says it records a known gap, and no test asserts the stale value as correct.

### Phase E: Area 4, database errors at the HTTP boundary

- **Scope**:
  - `tests/unit/pgError.test.ts` (FR-034): every mapping, the cause-chain walk, metadata extraction.
  - `tests/model/errorPropagation.test.ts` (FR-025): a database error leaves each model with the original error as its `cause`.
  - `tests/api/error.api.test.ts` (FR-025): producer one through the real application (self-share to `422` by the share controller; a self-message raised inside a transaction to `422` by the message model); producer two through the real `errorMiddleware` mounted on a small application built inside the test, for mapped, transient and unmapped codes; no body carries database detail.
- **Verification Gate E**:
  - The gate above exits 0.
  - Quickstart section 8, and faults 3 and 4 fail the gate.

### Phase F: Area 5, Direct Messages

- **Scope**:
  - `src/utilities/messageCursor.ts` moved verbatim (production row 8), with `tests/unit/messageCursor.test.ts`.
  - `tests/unit/ssrfGuard.test.ts`, `uploadValidation.test.ts` (tiny real JPEG, PNG and WebP files held as constants), and `extractHashtags.test.ts`, the one utility that belongs to no risk area, so it is written last.
  - Eight model files (FR-023): send, conversations, history, read, delete, requests, blocks, and visibility after a participant's account is deleted.
  - `tests/api/message.api.test.ts` (FR-031).
  - Closes T027, T035 and T039 of spec 012 and its account-deletion check. T040 is a benchmark and stays manual.
  - `src/models/message.ts` is the largest measured file. Its coverage is read from the first test file on, not at the end.
- **Verification Gate F**:
  - The gate above exits 0.
  - Quickstart section 9, including the run with the network off (FR-015).

### Phase G: Thresholds, guide and the final verification

- **Scope**:
  - Coverage: wherever a measured file is below its baseline, more tests are written. A threshold is never lowered and a file never leaves a measured set (FR-038). If a file still falls short, Phase G stays open and the tech lead decides: more tests, or one number lowered in a reviewed change to `spec.md` and `coverageSets.ts` together. The implementer never lowers a number, and nothing is committed as Phase G while the coverage command is red.
  - `server/TESTING.md` (FR-040): prerequisites, one-time setup with the exact command, how to run the suite and the coverage check, how to write a test in each layer, the catch-all project included, the ratchet rule, the features not yet covered (FR-044) and the files tested without a threshold, the rule that no deployed environment runs with `NODE_ENV=test`, the variables of `.env.test` with placeholders only.
  - `README.md`: the pre-commit checklist (today `README.md:474-480`) and the scripts table (today `:535-537`) name `pnpm test` and `pnpm run test:coverage` and link the guide. `AGENTS.md:33` gets the same meaning.
  - One closing note in the `tasks.md` of specs 011 and 012, naming the tests that replaced each deferred task.
  - Finding N1 (a Direct Message cursor whose `id` is not a UUID reaches `500`) is recorded as a follow-up. It is not fixed here.
- **Verification Gate G**:
  - `pnpm run test:coverage` exits 0.
  - Quickstart sections 10 to 13 in full: the baseline, a shortfall fails the check, the ratchet history, the documentation, the seven faults, ten runs of each case, every file alone, random order, the time budget.

---

## Requirement traceability

| Requirement | Phase | Verified by (quickstart section) |
|---|---|---|
| FR-001 single command | A1 | 4.1, 12.1 |
| FR-002 fail closed | A1 | 4.6, 12.2 |
| FR-003 ends on its own | A1, A2 | 4.2, 4.7 |
| FR-004 coverage command | G | 10.1 |
| FR-005 no retry, named failure | A1 | 4.6 |
| FR-006 `post_it_test` only | A1 | 3, 4.3, 4.4 |
| FR-007 pool guard, no shell trust | A1 | 4.2, 4.3, 4.4 |
| FR-008 `test` migration environment | A1 | 2, 4.2 |
| FR-009 preflight | A1 | 4.3 |
| FR-010 self-sufficient, no `.env` | A1 | 2, 4.5 |
| FR-011 safety proven by tests | A1 | 4.2 |
| FR-012 truncation reset | A2 | 4.2 |
| FR-013 reference data kept | A2 | 4.2 |
| FR-014 other state isolated | A1, A2, F | 4.7, 9 |
| FR-015 no outbound request | A1, F | 9 |
| FR-016 no concurrent database use | A1, A2 | 4.2, 12.4 |
| FR-017 fixture factories | A2 | 4.2 |
| FR-018 real SQL, no driver mocks | A2 to F | Review at each gate: no test mocks `pg` |
| FR-019 ShareModel | B | 5 |
| FR-020 share counter triggers | B | 5, fault 1 |
| FR-021 unified feed | C | 6, fault 2 |
| FR-022 LikeModel, BookmarkModel | D | 7 |
| FR-023 MessageModel | F | 9 |
| FR-024 `ON CONFLICT` | B, D | 5, 7 |
| FR-025 error cause and mapping | E | 8, faults 3 and 4 |
| FR-026 application importable | A1 | 4.2, 4.8 |
| FR-027 status and envelope | A2 to F | `contracts/response-envelopes.md`, review |
| FR-028 real authentication, CSRF | A2 | 4.2 |
| FR-029 limiters off in test mode | A1, B | 4.2, 5 |
| FR-030 Shares API | B | 5 |
| FR-031 Messages API | F | 9 |
| FR-032 idempotency | B | 5 |
| FR-033 in-process idempotency store | A1 | 4.2: the Redis module is the fake object itself; 4.7 |
| FR-034 pure utilities | B, C, E, F | 5, 6, 8, 9 |
| FR-035 no dependence on clock or zone | A1, C | 4.4 |
| FR-036 time budget | A2, G | 12.5 |
| FR-037 coverage baseline | G | 10.1 |
| FR-038 ratchet | A1, G | 4.2, 10.2 |
| FR-039 code standards, none skipped | A1, all | 4.1, 4.6 |
| FR-040 test guide | G | 10.3 |
| FR-041 deferred tasks closed | B, C, F | 5, 6, 9 |
| FR-042 seams only, one behavior change | A1, C, F | Review of the production table above |
| FR-043 three hazards | C, D | 6, 7 |
| FR-044 not-yet-covered list | G | 10.1, 10.3 |
| FR-045 risk order | A1 to G | Phase order |
| SC-001 to SC-009 | All | 13 |

---

## Risks and mitigations

| Risk | Mitigation |
|---|---|
| `src/models/message.ts` (1,363 lines) must reach 80% branches on its own | Measured from the first test file on (Phase F). A shortfall is met with more tests, never with a smaller measured set or a lower threshold (FR-038). If it cannot be reached, Phase G stays open and the tech lead decides: more tests, or a reviewed change that lowers the number in `spec.md` and `coverageSets.ts` together. Nothing is committed as Phase G while the coverage command is red |
| The controller baseline on branches has little slack. 18 of the 84 branches of the two measured controllers are each handler's own `UNAUTHENTICATED` guard, which no request can reach under the real authentication middleware (FR-028) | Measured with `@vitest/coverage-v8` 5.1.2 on 2026-12-12 (research.md, section 14). The ceilings are 14 of 18 branches in `shares.controller.ts` and 52 of 66 in `message.controller.ts`, 77.8% and 78.8% against 70%. Gate G expects nearly every reachable branch to be needed. No test is written for the dead guards; deleting them is a production change outside 014, recorded as finding N7 |
| A limit above the pool makes a concurrency test wait or fail | Every deliberate concurrency passes `poolConcurrency()` as the limit (`mapWithConcurrentLimit`) |
| Time budget: many users, bcrypt and sequential files | One bcrypt hash per process for all fixture users; multi-row inserts; unit files stay parallel; the full run is timed at Gate A2, not at the end |
| The suite's behavior rests on Vitest specifics (V3, V5 to V13, V17 to V21) | Verified on 5.1.2. The implementation installs caret ranges; before a Vitest major upgrade, those facts are re-run |
| A mis-shaped `thresholds` or a threshold for a missing file enforces nothing (N4) | `COVERAGE_THRESHOLDS` is built from one list, `MEASURED_SETS`, and `suite.test.ts` fails when a measured file is missing from disk |
| `timestamp` values move with the Node zone (FR-043a) | `TZ` is assigned in the configuration and again in the setup file; the session zone is set on every connection; the pin test documents what would change |
| The limiters' real path has no automated test, because they are off in test mode | `rateLimiter.ts` is listed as not yet covered (FR-044). The seam is one small factory. A test of the non-test path is a follow-up |
| A test file forgets `useTestDatabase()`, or a database test lands outside the two sequential projects | `suite.test.ts` names a model or API test file that does not call the helper, and a test file outside them that imports the pool. `useTestDatabase()` refuses a file that runs in any other project before it resets anything (V20). The guide names the helper as the only way to get a database |

---

## Choices to confirm

The plan proceeds with the first option of each row. Each is a small change if another is preferred (research.md, section 19).

| # | The plan does | Alternative |
|---|---|---|
| P1 | Enforces thresholds per file | One number per layer (`perFile: false`) |
| P2 | Reports `activityCursor.ts`, `messageCursor.ts`, `testDatabase.ts` and `ssrfGuard.ts` without a threshold, as FR-037 says "exactly" the listed files | Adds the two codecs and the guard to the utilities measured set |
| P3 | `pnpm run migrate:test` prepares the database, and refuses `DATABASE_URL` | The raw `db-migrate up -e test` through `dotenv-cli` |
| P4 | Adds a `typecheck` script | Runs the compiler by hand |
| P5 | Appends one closing note to the `tasks.md` of specs 011 and 012 | Records the closure in this spec only |
| P6 | Records N1 as a follow-up | Adds it to the next spec's hazards |

---

## Complexity Tracking

> Filled because two departures from the letter of a principle are deliberate and must stay visible.

| Exception | Why needed | Simpler alternative rejected because |
|---|---|---|
| Limiters are pass-through under `NODE_ENV=test` (Article VI) | Decided by `spec.md` FR-029: with a live limiter each API request would race a 200 ms cache timeout against a store that is not there, and a burst test could get a spurious `429` | A fake store for the limiters would keep the timeout in every request and add a second fake; a real Redis makes the suite depend on a running service. The guide states that no deployed environment runs with `NODE_ENV=test` |
| One hand-run `ALTER TABLE … DISABLE TRIGGER` in the SC-008 check (Article IV) | `spec.md` SC-008 names a disabled share-counter trigger as the example fault; it is the direct proof that the counter tests watch the trigger | The suite itself issues no DDL, so that a crash cannot leave the schema broken. The fault is applied to the throwaway database and reverted in the same step |
