# Research & Architectural Decisions: Server Automated Test Framework & Coverage Backfill

> **Reading note (2026-12-15).** `fb78fd0` (2026-12-14, after Phase A2) moved every test and helper from under `src/` to `server/tests/` (`setup/`, `unit/`, `model/`, `api/` and `helpers/`), added `tsconfig.test.json` and widened the lint and prettier globs. The decisions below are written with the paths of that layout. The verified facts V1 to V21 are the record of what was measured on 2026-12-11 and 2026-12-12 and keep the paths, globs and specifiers of that day.

**Feature**: 014-testing | **Date**: 2026-12-12 | **Spec**: [spec.md](./spec.md) (authoritative, including `## Clarifications`)
**Input**: `spec.md` (FR-001 to FR-045, SC-001 to SC-009), [checklists/testing.md](./checklists/testing.md) (40/40), [checklists/requirements.md](./checklists/requirements.md) (16/16)
**Status**: complete. `spec.md` leaves no open clarification; every unknown below was resolved by reading the code or by running a throwaway experiment.

Paths are relative to `server/` unless they start with `specs/` or `.gitignore`.

## 1. Seed-note overrides vs. authoritative `spec.md`

The Step 5 prompt says to follow `spec.md` where its seed notes disagree with it. These are the disagreements and what the plan does about each.

| Seed note (Step 5 prompt or playbook) | What `spec.md` says | What this plan does |
|---|---|---|
| `ioredis-mock` only if Step 3 picks the mock | Step 3 chose an in-process fake that replaces `src/database/redis.ts` (FR-033) | No `ioredis-mock`. A small hand-written fake in `tests/helpers/fakes/redis.ts` (section 8) |
| Commit `.env.test.example` after adding a `.gitignore` exception | No example file is committed; the variables are listed in the test guide (FR-010, clarification of 2026-12-12) | No example file and no `.gitignore` change. `server/.env.test` is already ignored by `.gitignore:6` (`.env*`) |
| Thresholds utilities 90, models 80, controllers 70 | They apply to exactly the files FR-037 names, on lines, statements, functions and branches | Per-file thresholds over the measured sets, each of the four measures named (section 14) |
| `dotenv-cli` only if `.env.test` feeds `db-migrate` | The `database.json` `test` environment reads `TEST_PG_*` only (FR-008); the test command never migrates (FR-009) | No `dotenv-cli`. `pnpm run migrate:test` loads the file itself and refuses a database name without `_test` (section 16) |
| A global teardown closes the Redis client and the pg pool | A run ends on its own, with nothing left open (FR-003) | The pg pool is closed after each test file; the fake holds no handle; the global teardown removes the temporary media folder (section 10) |
| Export or extract the two cursor codecs | Exported or extracted without changing behavior (FR-042) | Extracted verbatim into `src/utilities/`, so their unit tests import no database code (section 12) |
| Phases A (infrastructure), B (unit and model), C (API) | Deliver in risk order; no area is started before every higher-risk area is complete (FR-045) | One phase per risk area, and each phase holds that area's unit, model and API tests together (see [plan.md](./plan.md)) |
| Document the workflow in `server/README` (playbook task T022) | A test guide (FR-040) | `server/TESTING.md`, because no markdown file exists under `server/`; the root README links to it |

## 2. Verified facts the design rests on

Each fact was checked on 2026-12-12, either by reading the installed code or by running a throwaway project outside the repository on Vitest 5.1.2 (deleted afterwards). Nothing below is taken from memory of an older Vitest.

| # | Fact | How it was checked |
|---|---|---|
| V1 | Assigning `process.env.NODE_ENV = 'test'` and `process.env.TZ = 'UTC'` at the top of `vitest.config.ts` reaches the global setup and every worker, even from a shell that had `NODE_ENV=production` and `TZ=Asia/Ho_Chi_Minh` | Probe |
| V2 | `sequence.groupOrder` orders projects: a project with `0` finished before one with `1`. With `fileParallelism: false` inside a project, its files never overlapped. Files of a project without it ran in parallel | Probe |
| V3 | One `vi.mock('<path>.js', factory)` in the setup file applies to every importer, and a `.js` specifier resolves to the `.ts` file | Probe |
| V4 | Assigning `process.env.TZ` inside a test takes effect at once on this machine (Node 24.14.1, macOS): offset 0, then −480 after setting `Asia/Ho_Chi_Minh`, then 0 after restoring | Probe |
| V5 | The default reporter passes a run that contains skipped and todo tests (exit 0). A reporter's `onTestRunEnd` that sets `process.exitCode = 1` makes the same run exit 1. `TestCase.options.mode` is `run`, `skip`, `todo` or `only`, and `TestCase.result().state` is `skipped` for a test that calls `ctx.skip()` while running | Probe, and the shipped type definitions |
| V6 | With `allowOnly: false` a focused test fails with `[Vitest] Unexpected .only modifier…` and is named. If focusing is allowed instead, the other tests of that file are reported as `mode=skip`, which the reporter of V5 catches | Probe |
| V7 | A filter that matches no test file prints `No test files found, exiting with code 1` | Probe |
| V8 | A `globalSetup` that throws makes the run exit 1 with `no tests`, and no test file is loaded. A teardown function returned by `globalSetup` still runs when a test fails, and `provide` / `inject` carries a value from it to the tests | Probe |
| V9 | Vitest 5 does not load `.env` into tests. `dotenv.config({ path: '.env.test', override: true })` in the setup file wins over a value already in the shell | Probe |
| V10 | Coverage settings must sit under `test.coverage`. With `include: ['src/**/*.ts']`, a file no test loads is listed at 0%, including a module that a mock replaced | Probe; the first three coverage runs had the block in the wrong place and were discarded |
| V11 | `coverage.thresholds` is one object whose keys are file globs. Written as an array of groups it is accepted and enforces nothing | Probe (array shape: exit 0 with a file at 25% branches) |
| V12 | A glob entry with the four measures and `perFile: true` fails the run per file and prints `Coverage for branches (25%) does not meet "src/calc.ts" threshold (90%) for src/calc.ts` | Probe |
| V13 | A glob entry whose file does not exist on disk fails nothing. `src/{calc,app,missing}.ts` reported `calc.ts` only | Probe |
| V14 | With `pg` 8.18.0 and `pg-types` 2.2.0, a value read from a `timestamp` column becomes a JavaScript date in the Node process zone; a value read from a `timestamptz` column is the same instant in every zone. The session zone changes neither read | One `SELECT` of two literal values against the `postgres` maintenance database, under three Node zones and two session zones (table in section 7) |
| V15 | `pnpm exec tsc --noEmit -p tsconfig.json` exits 0 on the current server code | Run in `server/` |
| V16 | Latest versions on npm: `vitest` 5.1.2, `@vitest/coverage-v8` 5.1.2, `supertest` 7.3.2, `@types/supertest` 7.2.1, `@faker-js/faker` 10.6.0 | `npm view` |
| V17 | `--sequence.shuffle` permutes the files inside a project and the tests inside a file, and leaves the project order and the sequential projects untouched. The run prints `Running tests with seed "<n>"`, and `--sequence.seed=<n>` fixes it. Files with the same number of tests get the same permutation in one run, so an order check needs several seeds. A path argument runs one file, `--project <name>` runs one project | A second throwaway project with the four projects of section 3, eight files, timestamps from `Date.now()`; deleted afterwards |
| V18 | A test file that leaves a `setInterval` and an open TCP socket behind does not keep the run alive: Vitest ended the run by itself in about a second, and the project after it still ran. The pool is an object of the worker that loaded it, so a teardown in the main process cannot reach it; closing it is the job of the file that used it | A third throwaway project, two projects, one leaking file; deleted afterwards |
| V19 | With four projects, a project whose `include` matches no file exits 0, and a test file that no project includes is never run, even when it fails; the default output names neither. Only a run with no test file at all exits 1. A layer left with no test file at all also exits 0. With `unit` as the catch-all (`include: ['src/**/*.test.ts']`, `exclude` the other three projects' patterns plus `configDefaults.exclude`, each pattern written once), a failing test file dropped into any directory under `src/` ends the run at exit 1 and is named. A `*.spec.ts` file is collected by nothing. The runner's own list of collected files cannot be read back: `vitest.globTestSpecifications()` throws during the global setup, and a test context has no `project` | Two throwaway projects with the four projects of section 3; deleted afterwards |
| V20 | The context a `beforeEach` hook receives carries `task.file.projectName` and `task.file.filepath`. A helper that throws in `beforeEach` when the project is neither `model` nor `api` made a mistyped model pattern, and a mistyped api pattern, end the run at exit 1 with `src/models/reset.test.ts uses the database but runs in project "unit"` | The same projects |
| V21 | With `vi.mock('../database/redis.js', factory)` in the setup file, `await import('../database/redis.js')` in a test yields the fake object itself when the factory returns the fake module's own exports (`toBe` holds, also through a production importer). It yields a different object when the factory returns a copy of the client, and the real module when nothing is registered | A throwaway project with a setup file, a unit test and a suite test; deleted afterwards |

The versions of V16 are what was current when this was written. The implementation installs with care ranges and re-checks V5 to V13 and V19 to V21 if Vitest's major version differs.

## 3. Runner layout: four projects

**Decision.** One Vitest configuration with four inline projects, run in this order.

| Project | Runs | Files | Parallelism | `sequence.groupOrder` |
|---|---|---|---|---|
| `setup` | the suite setup tests of FR-011, the guards of FR-001, FR-016, FR-033 and FR-038 | `tests/setup/suite.test.ts` | one file | 0 |
| `unit` | pure unit tests, no I/O; the catch-all project | every `tests/**/*.test.ts` that the other three do not collect: not under `tests/model/`, not under `tests/api/`, not the suite file | files in parallel | 1 |
| `model` | model integration tests on `post_it_test` | `tests/model/**/*.test.ts` | one file at a time | 2 |
| `api` | API tests through the Express application | `tests/api/**/*.test.ts` | one file at a time | 3 |

`tests/helpers/setup.ts` and `tests/helpers/globalSetup.ts` are set once at the root, so every project gets them.

**Why `unit` is the catch-all.** The first version of this layout gave `unit` one directory, `src/utilities/`, and that left a hole: a project that matches nothing, or a test file that no project includes, leaves the run green (V19). Four patterns that each name one directory cannot promise that every test file has a home, and the runner's own list of collected files cannot be read back from a test or from the global setup. So the three patterns are written once: `model` and `api` use theirs as `include`, and `unit` takes every `*.test.ts` under `tests/` except those three strings and Vitest's default exclusions. By construction a test file under `tests/` then belongs to exactly one project. Four suite rules close what is left: `suite.test.ts` asserts that it runs in `setup` and that no `*.spec.ts` exists; `useTestDatabase()` refuses a file that runs outside `model` or `api` (V20), so a mistyped pattern fails the run instead of moving database tests into the parallel project; a suite case reads every test file on disk and names one that uses the database outside those two layers; and, from Gate B on, a suite case asks that each layer still holds at least one test file.

**Rationale.** FR-011 asks the suite setup tests to run once per run before any other test; V2 shows `groupOrder` delivers exactly that. FR-016 forbids concurrent use of the shared database: the two projects that touch it are each sequential and sit in different groups, so a model file and an API file can never overlap. Unit files keep the default parallelism, which is what keeps that layer inside the five-second budget of FR-036.

**Alternatives considered.**

- *One project, `fileParallelism: false` everywhere.* Simplest, but it serialises the unit layer and gives no ordering guarantee for the setup tests.
- *Separate configuration files per layer.* Three commands to keep in step, against the single pass of FR-001.
- *Test files under `server/tests/`.* Rejected when this was written: the spec's Assumptions settled co-location under `src/`, so the existing lint, prettier and `include` of the server covered the tests with no script change. Adopted later: `fb78fd0` (2026-12-14, after Phase A2) moved every test and helper to `server/tests/` and added `tsconfig.test.json`, with the lint and prettier globs widened (Clarifications of `spec.md`, session 2026-12-15).
- *A suite test that lists the files on disk and matches each against the four patterns.* The first idea for closing the hole. It needs a second glob matcher that copies the runner's semantics, and it compares what is on disk with what the patterns say, not with what the runner collected.

## 4. A verdict that fails closed

**Decision.** Three settings carry FR-002, FR-005 and FR-039 between them.

1. `allowOnly: false`. A focused test fails the run and is named (V6). The option defaults to on outside CI, so it is set explicitly.
2. `passWithNoTests: false`. No matching file exits 1 (V7).
3. A custom reporter, `tests/helpers/failClosedReporter.ts`, added beside the default one. In `onTestRunEnd` it walks every test module and every test and sets `process.exitCode = 1` when it finds a test whose `options.mode` is not `run`, or whose `result().state` is neither `passed` nor `failed`, or a module whose `state()` is neither `passed` nor `failed`. It prints each offender's file and full name (V5).

`retry` stays at its default of 0, as FR-005 requires. The reporter's walk is a pure function over the reported modules, so `suite.test.ts` proves it with hand-built module objects and the dirty runs of the quickstart prove the wiring.

**Rationale.** V5 shows the default runner treats a skipped test as a pass. The spec requires the opposite, and nothing built into 5.1.2 does it: the option name one would expect (`failOnSkippedTests`) is not in the shipped types.

**Alternatives considered.**

- *JSON reporter plus a script that reads its output.* A second process and a temporary file, and `&&` chaining hides the check behind the runner's own exit code.
- *An ESLint plugin with `no-skipped-tests` and `no-focused-tests` rules.* A new devDependency, and lint is not the gate the constitution names.
- *Rely on `allowOnly: false` alone.* It covers focusing but not skipping.

## 5. Test mode and the test environment

**Decision.** The single command is `vitest run`. The first two statements of `vitest.config.ts` assign `NODE_ENV=test` and `TZ=UTC` (V1). `tests/helpers/env.ts` is the one place that loads `.env.test`:

1. `dotenv.config({ path: '.env.test', override: true })`. A missing file throws a message that names the file and points to `server/TESTING.md`.
2. It throws unless the resolved `NODE_ENV` is exactly `test`.
3. It throws listing every missing variable, out of the five `TEST_PG_*` and the ten the application reads without a default (`config.ts:7-10`, `:24-25`, `:28-29`, `:32-33`).
4. It throws unless the database name ends in `_test`, through the same rule the pool uses (section 6).

It runs in the global setup and again in every worker's setup file, before any application module is imported. Because the application's own `dotenv.config()` (`config.ts:3`) never overrides a variable that exists, nothing in `server/.env` can replace a test value. The required-variable check runs before that call, so a variable can only pass it by coming from `.env.test` or the shell, never from `server/.env`.

**Database settings in test mode.** `config.ts` reads the database block from `TEST_PG_*` when `NODE_ENV` is `test`, and from `PG_*` otherwise. Outside test mode the values are byte-for-byte what they are today.

**Rationale.** FR-007 gives the reason: `server/.env` defines `NODE_ENV`, so a suite that trusted the shell would run in `development` with the guard switched off. Mapping `TEST_PG_*` in test mode closes a second hole: with only a name check on `PG_*`, a `PG_*` value missing from `.env.test` would silently fall back to the developer's host, user or password.

**Alternatives considered.**

- *`NODE_ENV=test vitest run` in the script.* POSIX shell syntax, and it would not cover `vitest` invoked directly.
- *Rewrite `PG_*` in the setup file from `TEST_PG_*`.* No production change, but a missing test variable would fall back to the developer's value, which is the hole above.
- *Node's `--env-file` through `execArgv`.* It does not reach the main process, and it would not check that the file defines what the suite needs.

## 6. Keeping the development database out of reach

**Decision.** Four independent parts.

1. **The rule.** A new pure module, `src/utilities/testDatabase.ts`: `isTestDatabaseName(name)` and `assertTestDatabaseName(name)`, which throws an error naming the rejected database.
2. **The pool.** `src/database/pool.ts` calls the assertion before `new Pool` when `config.node_env === 'test'` (`pool.ts:6-15`). The pool connects lazily, so a throw there happens before any connection exists.
3. **The preflight** (FR-009), in `tests/helpers/preflight.ts`, called from the global setup. With its own short-lived `pg.Client` built from `TEST_PG_*`, it checks that the database opens and then that the `migrations` table holds exactly the committed migrations. It closes the client in every case and reports one message whose last line is the command that fixes the situation.
4. **The reset** (FR-012), in `tests/helpers/db.ts`. `resetDatabase(target = pool)` asserts the suffix on `target.options.database`, the name the connection will really use, whatever the environment says. It then truncates every base table of the public schema except the three seeded ones and `migrations`.

The list of tables comes from `pg_tables` at run time and is kept per process. `roles`, `permissions` and `role_permissions` are excluded because migrations seed them (`20260428153149-core-rbac-dictionary-up.sql:52-100`, `20260430150959-audit-log-up.sql:41-55`); `migrations` is db-migrate's own table. An empty list is refused.

**Rationale.** A list read from the catalog cannot go stale when a migration adds a table. Truncation is also the only reset that works here: `audit_log` rejects `DELETE` and `UPDATE` through `trg_audit_log_immutable` (`20260430150959-audit-log-up.sql:26-28`) and `TRUNCATE` bypasses a row trigger. No application table has an identity column, so `RESTART IDENTITY` costs nothing and still covers one if a migration adds it.

Three details of db-migrate 0.11.14 shape the preflight. It stores each migration name with a leading slash (`/20261211025417-add-bookmark-counter`, `lib/migrator.js:79-82`), so names are compared without it. Its bookkeeping table is `migrations` by default. And an environment variable missing from `database.json` is not an error: the key becomes `undefined` with only a verbose log line (`lib/config.js:99-106`), and the driver fails later with a message that says nothing about the cause. That is why `env.ts` checks the five variables first.

**Alternatives considered.**

- *A fixed list of tables in the helper.* It rots on the next migration, and it would need a test comparing it with the database anyway.
- *Per-test transactions with rollback.* Rejected in Step 3: the models manage their own `BEGIN` and `COMMIT`.
- *`CASCADE` over a list that includes everything.* `CASCADE` follows foreign keys outward and would empty a seeded table as soon as one referenced an ordinary table. The seeded tables are left out of the statement instead.

## 7. Time zones

**Decision.** Both zones are fixed by the suite, and one pin test may change them.

- **Node process.** `process.env.TZ = 'UTC'` in `vitest.config.ts` (V1), assigned again in the setup file so that a test file which failed to restore the zone cannot affect the next one.
- **Database session.** `tests/helpers/db.ts` attaches a `connect` listener to the application pool. Each new connection first runs `SELECT set_config($1, $2, false)` with `TimeZone` and `UTC`. node-pg queues queries on a client, and the listener runs before the pool hands the client over, so the setting always precedes the first query of the test.
- **Fixtures.** Cursor-sensitive fixtures carry explicit timestamps; Direct Message fixtures pass them as strings so that microseconds survive.

What the two zones actually do, measured (V14):

| Node zone | Session zone | `timestamp` read as | `timestamptz` read as |
|---|---|---|---|
| UTC | UTC | 12:00Z | 12:00Z |
| UTC | Asia/Ho_Chi_Minh | 12:00Z | 12:00Z |
| Asia/Ho_Chi_Minh | UTC | 05:00Z | 12:00Z |
| Asia/Ho_Chi_Minh | Asia/Ho_Chi_Minh | 05:00Z | 12:00Z |
| America/New_York | UTC | 16:00Z | 12:00Z |

So a value read from a `timestamp` column moves with the Node zone and not with the session zone. The session zone matters where the feed treats the two types as one column: `PostModel.feed()` and `PostModel.userPosts()` order `p.updated_at` with `s.created_at` and compare both with a `timestamptz` parameter (`models/post.ts:338-343`, `:444-449`).

**The pin test** (FR-043a, model layer) records two observations and restores UTC in `finally`. Through `post_model.fetchPostById` and `share_model.getSharesByPostId`, under the Node zone changed to `Asia/Ho_Chi_Minh`: the `timestamp` value shifts by seven hours and the `timestamptz` value does not. Through `post_model.feed()`, under the session zone changed to `Asia/Ho_Chi_Minh`: a post and a share written for the same instant swap places in the feed. The helper `withDatabaseTimeZone(zone, fn)` makes the second one possible without touching production code: it holds every idle client of the pool, sets the zone that the `connect` listener applies, runs `fn`, then restores `UTC` and destroys every client that was opened meanwhile.

**Rationale.** FR-035 and FR-043a require both zones fixed and the hazard recorded rather than hidden. A listener on the pool is test code only; the alternative of a connection `options` string would be a production change and would leave the pin test unable to change the zone.

## 8. The cache: a fake for idempotency, no limiter

**Decision.**

- **Idempotency store.** `tests/helpers/fakes/redis.ts` is a module with the same two exports as `src/database/redis.ts` (`redis.ts:39`, `:41`). The setup file registers `vi.mock('../../src/database/redis.js', …)` once, so every importer gets the fake (V3). The module has three importers: the idempotency middleware, the limiters (off in test mode) and `services/permissionCache.ts`, which issues `get`, `setex`, `del` and `scanStream`. The fake implements `set(key, value, 'EX', seconds, 'NX')`, `get` and `setex`, which are the only three commands the middleware issues (`middlewares/idempotency.ts:68`, `:71`, `:118`), and `del`; it honours `NX` and the expiry, and keeps `isRedisConnected` a live `let` binding as the real module does (`redis.ts:17`). Any other command throws, so an unexpected caller fails by name. Controls: `reset()` (empties the store, restores both switches), `setConnected(false)` (only the flag drops: the fail-open branch of the middleware at `:53-62`), `setAvailable(false)` (only the commands reject: the fail-open branch at `:137-146`), `holdKey(…)` (a claim already held, for the 409 case) and `entries()`. The two switches are separate because the middleware checks the flag at `:53` before its `try` at `:67`: a switch that dropped the flag and rejected commands at once could never reach the catch. One case in `suite.test.ts` imports the module and asserts that it receives the fake object itself, so a registration that is removed, or that hands out a copy, fails the run (V21).
- **Rate limiters.** `src/middlewares/rateLimiter.ts` builds six limiters at import (`:62`, `:81`, `:101`, `:123`, `:150`, `:189`). A small factory, `createRateLimiter(buildOptions)`, returns a pass-through middleware when `config.node_env === 'test'` and `rateLimit(buildOptions())` otherwise. Taking a function keeps the `RedisStore` from being constructed at all in test mode.

**Rationale.** FR-033 wants one fake per isolated test context and no real Redis. The fake is reset before every test by the setup file. FR-029 wants no 429 and no wait: each limiter call would otherwise race a 200 ms timeout against a store that is not there (`rateLimiter.ts:16-29`).

**Alternatives considered.**

- *`ioredis-mock`.* It would still need a module-level replacement on every import path, and it brings a Redis emulation far larger than the three commands used.
- *The real local Redis on a spare database index.* Rejected in Step 3: the suite would depend on a running service.
- *`vi.mock('ioredis')`.* It leaves the connection logic of `redis.ts` running against a half-real client.

## 9. Separating the application from the entry point

**Decision.** `src/index.ts:1-110` becomes `src/app.ts`, ending with `export default app`. Line 20, `const port`, stays in `src/index.ts`: `app.listen` (`:116-118`) is its only reader, so moved it would be a dead variable, and read from `app.ts` it would need a rewritten line. `src/index.ts` keeps that line, `scheduledTokenCleanup()` and `scheduledLinkPreviewEviction()` (`:113-114`), `app.listen` (`:116-118`) and the graceful shutdown with its two signal handlers (`:120-168`), in that order. Nothing moves between the two files and nothing is rewritten.

**Rationale.** FR-026 and FR-003: importing the application in a test must open no listener, start no job and register no process handler. The scheduled tasks create cron entries at call time (`utilities/scheduledTasks.ts:9-44`), so keeping the calls in the entry file is what keeps them out of tests. The static-image path uses `__dirname` (`index.ts:16-22`); both files sit in `src/`, so the path is unchanged.

## 10. No outbound request, no file in the developer's folders

**Decision.**

- **Link previews.** The setup file registers a partial mock of `src/services/linkPreviewService.ts`: `extractFirstUrl` and `normalizeUrl` stay real, because both are synchronous parsers that touch no network (`:33`, `:50`), and the service instance is replaced by a double whose `findCachedPreview` returns `null` and whose `enqueueUnfurl` records its calls. The controller calls exactly those two on the instance (`controllers/message.controller.ts:67`, `:91`, `:93`); the real `enqueueUnfurl` schedules an outbound fetch with `setImmediate` (`linkPreviewService.ts:308-310`).
- **Attachments.** The global setup creates one folder per run with `fs.mkdtemp` under the operating system's temporary directory, sets `process.env.DM_STORAGE_DIR` to it and provides it to tests with `provide`. The application reads that variable once, at import (`configs/config.ts:80`), and resolves it against the working directory (`services/mediaStorage.ts:34`), so a worker started afterwards finds the temporary folder. The setup file assigns it again after loading `.env.test`, so a stray entry in that file cannot send files elsewhere. The global teardown removes the folder. The attachment tests also empty it after each test.

**Rationale.** FR-014 and FR-015. The storage root is already configurable, so no production change is needed, and the default root is `server/storage/dm-media`, the developer's own folder.

## 11. Fixtures

**Decision.** `tests/helpers/fixtures.ts` offers two things per entity: a factory that returns a row and an inserter that writes it.

- `makeUser`, `makePost`, `makeComment`, `makeShare`, `makeFollow`, `makeMessage` (and `makeLike`, `makeBookmark`, `makeBlock`, `makeConversationState` for the rows the reset and pin tests need) return plain objects. Every field can be overridden.
- `createUser`, `createPost`, … write one row; `createUsers(n)`, `createPosts(n)` write many with one multi-row `INSERT`.
- Names and e-mail addresses are unique per instance by construction: a per-process counter and random hex are part of each value, and e-mail addresses always end in `example.com`.
- Timestamps are explicit. `at(minutes)` returns an instant on a fixed base date. A factory accepts `created_at` and `updated_at` as a `Date` or as a string and passes a string through unmodified, which is how a Direct Message fixture keeps microseconds.
- Every user row shares one bcrypt hash of one fixed password, computed once per process with the application's own `hashPassword` (`utilities/passwords.ts:8-10`). Hashing a hundred users one by one would cost seconds.
- Access tokens are minted with the application's own `generateToken` (`utilities/tokens.ts:44-55`), the call the login controller makes (`controllers/auth.controller.ts:39`).

All values are bound parameters. The only identifiers a test composes into SQL are column and table names written in the test code itself, or read from the catalog and quoted.

**Rationale.** FR-017. The spec's Assumptions settle determinism as outcome-determinism, so the generator is not seeded.

**Alternatives considered.** *A factory library such as `fishery`.* A new dependency for what six small functions do.

## 12. The cursor codecs and the one behavior change

**Decision.**

- `encodeActivityCursor` and `decodeActivityCursor` move verbatim from `models/post.ts:18-32` to `src/utilities/activityCursor.ts`; `encodeCompositeCursor`, `decodeCompositeCursor` and `TCompositeCursor` move verbatim from `models/message.ts:24-57` to `src/utilities/messageCursor.ts`. The models import them.
- A new chain, `activityCursorValidator`, uses the same decoder. It lets an absent or empty `cursor` through, and answers 400 otherwise when the cursor does not decode or its timestamp is not a valid date. It is added to exactly two routes, `GET /api/posts/feed` and `GET /api/posts/user/:user_id` (`routes/apis/posts.routes.ts:82-97`), beside the `paginationValidator` they already share.
- The Direct Message endpoints are not touched.

**Rationale.** Extracting rather than exporting keeps the unit layer free of database code: a unit test of a codec that lives in a model would import the pool and the configuration. The 400 answers through the existing validation middleware (`middlewares/validation.ts:7-11`), so it has the standard validation envelope and changes no schema (Article IV). A cursor with a valid timestamp and an empty id decodes today and keeps working, as FR-043c requires.

## 13. Database errors at the HTTP boundary

**Decision.** FR-025 names two producers of a mapped status, and the plan exercises both.

- *The controller or model that classifies first.* Through the real application: a self-share reaches 422 by the share controller's own classification (`controllers/shares.controller.ts:37-40`), and a self-message raised inside a transaction reaches 422 by the message model's (`models/message.ts:431-433`).
- *The error handler's own classification.* No route in scope lets a mapped code reach the handler unclassified: the share controller intercepts `23514` and `23503` and passes only unmapped codes on, and the message model maps the same two before rethrowing. So this producer is exercised with a request through the real `errorMiddleware` mounted on a small Express application built inside the test, whose one route throws an error carrying a database error as its `cause`. Mapped, transient and unmapped codes each get a case, and every body is checked for database detail.

**Rationale.** The alternative of provoking a real constraint failure on a live route would need a committed `ALTER TABLE` in the test database; a crash before the restore would leave the schema broken for the next run. The middleware is the code under test, and it runs unchanged.

## 14. Coverage

**Decision.**

- `coverage.include` is `src/**/*.ts`; `src/**/*.test.ts` are excluded, and the tests sit outside `include` under `tests/`. Files no test loads are listed at 0% (V10), which is how FR-004 keeps the uncovered code visible.
- `tests/helpers/coverageSets.ts` holds the measured sets once: the four utilities, the four models and the two controllers of FR-037. The configuration builds `thresholds` from it, as one object with a glob key per layer, each entry naming `statements`, `functions`, `branches` and `lines` and setting `perFile: true` (V11, V12).
- `suite.test.ts` fails when any file of a measured set is missing from disk, because a glob whose file is gone enforces nothing (V13).

**Rationale.** US7 scenario 1 and SC-006 say "on every file in the layer's measured set", and per-file is the reading that satisfies them and FR-037 together. Naming the four measures is required by V10's first attempt: the plan does not rely on the numeric shorthand.

**Alternatives considered.**

- *One number per layer over the whole set.* `perFile: false` would let `share.ts` at 95% hide a shortfall in `message.ts`.
- *Thresholds over whole directories.* Rejected in reconciliation: by line count the specified files are 24% of controllers, 51% of models and 48% of utilities.

**Known risks.** `message.ts` is 1,363 lines and must reach 80% branches on its own. The plan measures it as soon as its first test file exists, and FR-038 fixes the response to a shortfall: more tests, never a smaller measured set. If a file still falls short, Phase G stays open and the tech lead decides.

The two controllers have little slack. Measured with `@vitest/coverage-v8` 5.1.2 before any test exists: `shares.controller.ts` has 52 lines, 18 branches and 4 functions; `message.controller.ts` has 162 lines, 66 branches and 17 functions. Every handler opens with `if (!userId) return sendResponse.error(res, 'UNAUTHENTICATED!', 401)`: 4 in the first file and 14 in the second. The real authentication middleware always sets `req.user`, so no API test can reach those 18 branches. The ceilings under the real middleware are 14 of 18 (77.8%) and 52 of 66 (78.8%), against a baseline of 70%, which leaves one reachable branch uncovered in the first file and five in the second. No test is written for the dead guards; they are recorded as finding N7.

## 15. Test code under the project's standards

**Decision.** Test files import `describe`, `it`, `expect`, `vi` and the hooks from `vitest` explicitly, so no `globals` option is needed. When this was written the tests were co-located under `src/`, inside `include: ["./src"]` and the lint and prettier globs; since `fb78fd0` they live under `tests/`, and `tsconfig.test.json` (which extends `tsconfig.json` with `noEmit` and `rootDir` `.`) covers `src/`, `tests/` and `vitest.config.ts`. A `typecheck` script, `tsc --noEmit -p tsconfig.test.json`, runs it so FR-039 has a command; V15 shows the current code passes it. The `test` object lives in `tests/helpers/runnerConfig.ts`, inside that `include` and both globs, and `server/vitest.config.ts` holds only the two environment assignments and is covered by the same three.

## 16. Preparing the test database

**Decision.** `pnpm run migrate:test` runs `tests/helpers/migrateTestDatabase.ts` with `tsx`, which is already a devDependency. The script loads `.env.test`, runs the same checks as `env.ts`, starts `db-migrate up -e test` as a child process with that environment, then runs the preflight and reports whether the database is ready. `database.json` gains the `test` environment with the five `TEST_PG_*` names, in the `{"ENV": "…"}` form the file already uses. The script refuses first when `DATABASE_URL` has a value, in its own environment or as an entry of `server/.env`, and the environment it hands to db-migrate never carries it.

**Rationale.** FR-008's reason for `TEST_PG_*` holds only if nothing can point the command at `PG_*`, and SC-003 counts connections opened by test-database migrations too. A third way around `database.json` is `DATABASE_URL`: db-migrate parses it over every environment of the file, `test` included (`lib/config.js:136-141`), and it loads `server/.env` into its own process, where its dotenv leaves a variable the shell already set alone (`dotenv@5.0.1`, `lib/main.js:66-67`). So a `DATABASE_URL` in the shell, or one added to `server/.env` later, would send `migrate:test` to another database whatever `-e` says. Neither defines it today (key names checked on 2026-12-12). The script refuses rather than trust that it stays that way. A raw `db-migrate up -e test` cannot refuse a database name, and with a variable missing it fails with the driver's message rather than the cause (section 6). db-migrate loads `server/.env` with its own copy of dotenv 5 and offers no way to name another file (`api.js:47-49`), which is why something has to load `.env.test` for it.

**Alternatives considered.**

- *`pnpm exec dotenv -e .env.test -- db-migrate up -e test`.* Needs `dotenv-cli` and has the two gaps above.
- *`node --env-file=.env.test node_modules/db-migrate/bin/db-migrate`.* No dependency, but it hard-codes the layout of `node_modules` and has the same gaps.

## 17. Found while planning and not in the spec

These were read or measured on 2026-12-12. None changes the plan's scope: FR-042 allows one behavior change, and it is FR-043c. They are recorded so the next spec can pick them up, and no test may depend on them or assert them as correct.

| # | Finding | Where |
|---|---|---|
| N1 | A Direct Message cursor whose `id` is not a UUID passes the decoder, which never checks the format. On history and blocks PostgreSQL then rejects the cast (`22P02`) and the client gets 500; on conversations the page is simply empty | `models/message.ts:33-57`, `:660-661`, `:1259-1260` |
| N2 | `normalizeUrl` accepts any timestamp string `Date.parse` understands, such as `"2024"`, not only the format the model writes | `models/message.ts:47` |
| N3 | `GET /api/messages/media/previews/:filename` skips the participant check that the `attachments` namespace gets; only the filename pattern protects it | `controllers/message.controller.ts:222-231` |
| N4 | Vitest accepts a mis-shaped `thresholds` and a threshold for a missing file, and enforces neither | Section 2, V11 and V13 |
| N5 | The `number_Of_comments` column of `posts` was created with a capital letter; PostgreSQL folds it to lower case, so it is `number_of_comments` in every query | `20240902133431-init-up.sql:36` |
| N6 | db-migrate gives `process.env.DATABASE_URL` priority over `database.json` for every environment, and it loads `server/.env` into its own process. A `DATABASE_URL` added to the shell or to that file would redirect `db-migrate up -e test` to another database. Closed for the test database by `pnpm run migrate:test`, which refuses while the variable is set; the `dev` command `db-migrate up` has the same exposure | `db-migrate/lib/config.js:41-50`, `:136-141`; `api.js:47-49` |
| N7 | Every handler of `shares.controller.ts` and `message.controller.ts` opens with its own `UNAUTHENTICATED` guard, 18 branches in all. The real authentication middleware always sets `req.user`, so no request can reach them. They cap the branch coverage of the two files at 77.8% and 78.8% | `controllers/shares.controller.ts`, `controllers/message.controller.ts` |
| N8 | `ts-node` is a devDependency that nothing uses: no script names it, and its only reference is the `ts-node` block of the TypeScript configuration. The suite runs its one script with `tsx`, which is also installed. Removing it is a chore outside 014, because the production table has ten rows | `package.json:60`, `tsconfig.json:112-114` |

N1 is the one to decide on: it is the same family as the hazard FR-043c fixed for the feed, on endpoints the spec says are not changed.

## 18. Reused repository infrastructure

Nothing in this list is rewritten or wrapped.

| Existing code | Used by the suite for | Where |
|---|---|---|
| `sendResponse`, `classifyPgError`, `AppError` | the envelopes and the mapping the API tests assert | `utilities/response.ts:3-33`, `utilities/pgError.ts:61-81`, `utilities/appError.ts:3-20` |
| `generateToken`, `hashPassword` | minting access tokens and one password hash for fixtures | `utilities/tokens.ts:44-55`, `utilities/passwords.ts:8-10` |
| `share_model`, `post_model`, `like_model`, `bookmark_model`, `message_model` | the singletons the controllers use, so model tests and API tests drive the same objects | `controllers/factory.ts:16-29` |
| `pool` | every query a test issues and the session-zone listener | `database/pool.ts:27` |
| `getCursorPaginationOptions`, `createPaginationResult` | unit scope and the who-shared tests | `utilities/pagination.ts:4-33` |
| `validateFolderName`, `validateFileMime`, `detectValidatedImageMime`, `isBlockedIp` | unit scope; all four are already exported | `utilities/uploadValidation.ts:19-77`, `utilities/ssrfGuard.ts:103` |
| `buildConversationKey`, `DELETED_USER_DISPLAY_NAME`, `MEDIA_FILENAME_REGEX` | Direct Message fixtures and assertions | `types/message.ts:9`, `:85-89`, `services/mediaStorage.ts:12-13` |

## 19. Plan-level choices to confirm

The plan proceeds with the first option of each row. Each is a small change if another is preferred, and none reopens a decision recorded in `spec.md`.

| # | Choice | Alternative |
|---|---|---|
| P1 | Thresholds are enforced per file | One number per layer: `perFile: false` on the three entries |
| P2 | The three new pure modules (`activityCursor.ts`, `messageCursor.ts`, `testDatabase.ts`) and `ssrfGuard.ts` are reported without a threshold, because FR-037 says "exactly" the listed files | Add the codecs and the guard to the utilities measured set, since FR-038 says a file joins when tests for it exist |
| P3 | `pnpm run migrate:test` prepares the database | The raw `dotenv -e .env.test -- db-migrate up -e test`, with `dotenv-cli` |
| P4 | A `typecheck` script is added | Keep running the compiler by hand |
| P5 | One closing note is appended to the `tasks.md` of specs 011 and 012, naming the tests that replaced each deferred or manual task | Record the closure in this spec only |
| P6 | N1 is recorded as a follow-up and left as it is | Add it to the next spec's hazards |
