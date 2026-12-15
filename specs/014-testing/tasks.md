# Tasks: Server Automated Test Framework & Coverage Backfill

**Input**: Design documents from `/specs/014-testing/`
**Prerequisites**: `plan.md` (required), `spec.md` (required, authoritative, including `## Clarifications`), `quickstart.md` (required: every gate below refers to its sections), `contracts/` (`test-support-api.md`, `response-envelopes.md`, `commands-and-exit-codes.md`), `research.md`, `data-model.md`
**Branch**: `014-testing`, cut from a `main` that contains PR #16 (pull `main` first if it has moved)
**Before T001**: the tech lead confirms the table "Changes to production code" in `plan.md` (ten rows; row 9 is the only change of behavior), and answers the six choices at the end of `plan.md` or lets the first option of each stand (see "Choices this list assumes").

**Tests**: This spec is the test suite, so almost every task creates a test or the support code a test needs. The template's "tests first, then implementation" order applies where there is production code to build: each seam of Phase A1, the runner configuration (T015) and the validator of Phase C is written as a failing test before the code that turns it green (`plan.md`, "Verification-Gated Execution Phases"). Everywhere else the production code exists, and each area's gate includes a fault that turns its tests red, so no test passes without having been able to fail. Tests are mandatory here (constitution, Quality Standards, Testing Requirements), and the list ends with the gate `pnpm test` in `server/`.

**Organization**: Eight phases in the order of `plan.md` — A1, A2, B, C, D, E, F, G. They replace the three phases (A, B, C) of the seed checklist, because FR-045 requires the coverage areas to be delivered in risk order: no area is started before every higher-risk area is complete. A1 is the template's Setup phase, A2 its Foundational phase, B to F are five independently testable increments, and G is the Polish phase. Because the phases follow risk areas and not user stories, every task carries the story of `spec.md` it serves (US1 to US7) and the requirement it verifies. Each phase is one commit and one implementation session, except the two largest: Phase A1 is two (T001 to T016, then T017 to T022) and Phase F is three (T058 to T061, T062 to T070, then T071 to T073); the "Commits" line under a phase gives its cuts.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependency on an incomplete task)
- **[Story]**: The user story of `spec.md` this task serves (US1 to US7); it is the only story traceability in this list, so every task has one
- **"production change N"**: Row N of the table "Changes to production code" in `plan.md`
- **"quickstart x.y"**: That section of `quickstart.md`, which gives the command and the expected result

## Path Conventions

- All paths are relative to `server/` unless they start with `specs/`, `README.md` or `AGENTS.md`.
- All tests and test helpers live under `tests/`, organized by layer (updated from the original co-located `src/` layout after Phase A2):
  - `tests/setup/suite.test.ts` — the suite setup tests (`setup` project, FR-011)
  - `tests/unit/**/*.test.ts` — pure unit tests (`unit` project, catch-all for `tests/**/*.test.ts` excluding setup/model/api)
  - `tests/model/**/*.test.ts` — database model tests (`model` project)
  - `tests/api/**/*.api.test.ts` — HTTP API tests (`api` project)
  - `tests/helpers/` — shared test helpers, config, and `fakes/`
- Every test file under `tests/model/` and `tests/api/` calls `useTestDatabase()` once at the top, no `*.test.ts` file sits under `src/`, and no other test file imports `src/database/pool.ts`. `tests/setup/suite.test.ts` checks these rules on disk (T005).
- Every command runs from `server/`. The repository has no root workspace.

---

## Seed Checklist Overrides & Verification Notes

| Seed checklist (Step 6 prompt) | What this list does | Why |
|---|---|---|
| Phase A, Phase B, Phase C | Eight phases: A1, A2, B, C, D, E, F, G | FR-045 risk order; the phases of `plan.md` |
| `ioredis-mock` and `dotenv-cli` if needed | Neither is installed | FR-033 (a hand-written fake, T008); `pnpm run migrate:test` (T012) |
| Add a root `.gitignore` exception and commit an example env file | Neither | FR-010: no example file; `server/.env.test` is local and already ignored by the root `.gitignore:6` (`.env*`) |
| A global teardown closes the Redis client and the pg pool | The pool ends after each test file (`useTestDatabase()`, T025); the fake holds no connection; the global teardown removes the per-run media folder, which the attachment tests also empty after each test (T071) | V18: the pool belongs to the worker that loaded it |
| `db-migrate up -e test` with `.env.test` loaded | `pnpm run migrate:test` (T012) | FR-008, FR-009 and finding N6 |
| Scripts `test`, `test:watch`, `test:coverage` | Plus `typecheck` and `migrate:test` | FR-039, FR-008 |
| Document the workflow in `server/README` | `server/TESTING.md`, linked from the root `README.md` | FR-040; no markdown file exists under `server/` |
| Thresholds 90 / 80 / 70 | Per file, on four measures, over the ten files of FR-037 | Clarification of 2026-12-12; V11 to V13 |
| Unit tests, model tests and API tests in three separate phases | Each risk area holds its unit, model and API tests together | `plan.md`, "Coverage in risk order" |

## Choices this list assumes

`plan.md` proceeds with the first option of each choice. This list is written for those options; the last column names what changes if the tech lead picks the other one.

| # | Assumed | Changes if the other option is chosen |
|---|---|---|
| P1 | Thresholds are enforced per file | T006: `perFile: false` on the three entries |
| P2 | The two cursor codecs, `testDatabase.ts` and `ssrfGuard.ts` are reported without a threshold | T006: the codecs and the guard join the utilities measured set |
| P3 | `pnpm run migrate:test` prepares the database and refuses `DATABASE_URL` | T001 (a sixth devDependency), T002, T012, T016 |
| P4 | A `typecheck` script exists | T002, and the gate of every phase |
| P5 | One closing note goes into the `tasks.md` of specs 011 and 012 | T079 is dropped |
| P6 | Finding N1 is recorded as a follow-up in `server/TESTING.md` | T080 is dropped |

## The gate of every phase

```bash
pnpm run typecheck && pnpm exec tsc --noEmit -p tsconfig.json && pnpm run lint && pnpm run prettier:check && pnpm test
```

The five commands run from `server/`. A phase passes only when all five exit 0 and the quickstart checks named for it give the expected results (`contracts/commands-and-exit-codes.md`, section 3). Phases A1 to F end in a fault check of `quickstart.md` section 11, which runs **after the last commit of the phase**, because its revert is `git restore <file>`. No command checks the sectional-comment convention of `AGENTS.md` or the code-comment standard of the constitution, so the review before each commit reads every new test file for both (FR-039).

---

## Phase A1: Runner, verdict, environment and safety (Setup)

**Purpose**: `pnpm test` exists, runs one pass, gives a verdict that fails closed, and nothing in the suite can reach the development database. All of it is proven before any test other than the suite setup tests exists.

**Goal**: Stories US1 and US2 hold on their own: one command, one trustworthy exit code, and four independent parts that keep the development database out of reach.

**Independent Test**: The gate exits 0 with `tests/setup/suite.test.ts` as the only test file. Quickstart 4.3 to 4.6, 4.8 and 12.6 give their expected results, and the development database's transaction count (quickstart section 3) is unchanged after every `[snapshot]` scenario.

**Commits (two)**: T001 to T016 are one commit, proposed once `pnpm test` exits 0 with the project's configuration (T016); it adds the runner and its support, and nothing in it changes how the server behaves. T017 to T022 are the second: the four production seams, Gate A1 (T021) and the fault check (T022). Each part is one implementation session.

### Dependencies and scripts

- [X] T001 [US1] Add the five devDependencies to `package.json` with caret ranges — `vitest ^5.1.2`, `@vitest/coverage-v8 ^5.1.2`, `supertest ^7.3.2`, `@types/supertest ^7.2.1`, `@faker-js/faker ^10.6.0` (plan.md, Technical Context) — and run `pnpm install`. Nothing is added under `dependencies`. Check: the install reports no ignored build script for the new packages (`pnpm-workspace.yaml` lists `allowBuilds` for `cpu-features`, `esbuild` and `ssh2` only) and `pnpm-lock.yaml` is updated (FR-001, FR-039)
- [X] T002 [US1] Add five scripts to `package.json` (`contracts/commands-and-exit-codes.md`, section 1): `test` → `vitest run`, `test:coverage` → `vitest run --coverage`, `test:watch` → `vitest`, `typecheck` → `tsc --noEmit -p tsconfig.json`, `migrate:test` → `tsx src/test/migrateTestDatabase.ts`. Also widen three existing patterns so that `vitest.config.ts` is checked: the globs of the `lint`, `prettier` and `prettier:check` scripts (`src/**/*.ts` each) and the `files` pattern of `eslint.config.js` (`eslint.config.js:13`), which today cover `src/` only. Check: `pnpm run typecheck` exits 0. `pnpm run lint` and `pnpm run prettier:check` exit 2 until T015 creates `vitest.config.ts`, for that reason only: both scripts name the file, and ESLint and Prettier refuse a pattern that matches nothing. Until T015, check the code with `pnpm exec eslint "src/**/*.ts"` and `pnpm exec prettier --check "src/**/*.ts"`, and expect 0 from both. Until T015 `pnpm test` runs without the project's configuration, and `pnpm run migrate:test` fails until T012 creates its file (FR-001, FR-004, FR-039)

### Test support the runner needs (T003 to T015)

- [X] T003 [US2] Create `src/test/types.ts` with the types that two or more test modules share, each with the `T` prefix: `TTestDatabaseSettings` (`contracts/test-support-api.md`, section 3), `TPreflightProblem` (section 4), `TCoverageLayer` and `TMeasuredSet` (section 10). Phase A2 adds the row types to this file. It starts in this phase and not in A2 because the modules below import these four, and the type-placement rule of `AGENTS.md`, like section 1 of the contract, puts a type shared by two or more modules in one place instead of exported from a function module (FR-039)
- [X] T004 [US2] Test first: create `src/test/suite.test.ts` with the case of quickstart 4.2, row 1 — `isTestDatabaseName` and `assertTestDatabaseName` reject a name without the suffix (`post_it`, `post_ittest`, an empty string, a value that is not a string) and accept one with it (`post_it_test`, `scratch_test`), and the assertion returns the name — and see it fail because the module does not exist (run `pnpm exec vitest run src/test/suite.test.ts`; no configuration file is needed for a pure case). Then create `src/utilities/testDatabase.ts` (production change 5) exporting `TEST_DATABASE_SUFFIX = '_test'`, `isTestDatabaseName(name: unknown): name is string` and `assertTestDatabaseName(name: unknown): string`, which throws an `Error` that names the rejected database. Run again: green (FR-007, FR-011a)
- [X] T005 [US1] Test first: add to `src/test/suite.test.ts` the case of quickstart 4.2, row 8 — `findUnexecutedTests` returns one line per test that is skipped, marked todo or focused, that skipped itself while running (`result().state` is `skipped`), or that never reached `passed` or `failed`, and one line per module that did not finish, all built from hand-made module objects — and see it fail (same bare run). Then create `src/test/failClosedReporter.ts`: `findUnexecutedTests(testModules)` and `failClosedReporter`, which prints those lines in `onTestRunEnd` and sets `process.exitCode = 1` when there are any. Run again: green. Then add the case of quickstart 4.2, row 11: no file under `src/` ends in `.spec.ts`, because only `*.test.ts` is collected and such a file would never run. Quickstart 4.6 shows it red. Add the case of quickstart 4.2, row 13, which reads every test file under `src/` on disk: each one under `src/models/` and each `*.api.test.ts` contains `useTestDatabase(`, and no other test file imports `database/pool`. A file that breaks either rule is named, so a database test cannot end up in the parallel project without a reset; quickstart 4.6 shows this case red too (FR-001, FR-002, FR-016, FR-039)
- [X] T006 [US7] Test first: add to `src/test/suite.test.ts` the case of quickstart 4.2, row 7 — `findMissingMeasuredFiles` returns nothing for a directory that holds every measured file and names each file that is absent — and see it fail (same bare run). Then create `src/test/coverageSets.ts`: `MEASURED_SETS` with exactly the ten files of FR-037 (utilities 90: `src/utilities/pagination.ts`, `extractHashtags.ts`, `pgError.ts`, `uploadValidation.ts`; models 80: `src/models/share.ts`, `like.ts`, `bookmark.ts`, `message.ts`; controllers 70: `src/controllers/shares.controller.ts`, `message.controller.ts`); `COVERAGE_THRESHOLDS`, one object with a glob key per layer, each entry naming `statements`, `functions`, `branches` and `lines` with `perFile: true` (V11, V12); and `findMissingMeasuredFiles(root)`. The three pure modules this spec adds (`testDatabase.ts`, `activityCursor.ts`, `messageCursor.ts`) and `src/utilities/ssrfGuard.ts`, whose `isBlockedIp` T060 tests, stay out of the sets and are reported without a threshold. Run again: green (FR-004, FR-037, FR-038)
- [X] T007 [US2] Create `src/test/env.ts`: `TEST_ENV_FILE`, `TEST_DATABASE_VARIABLES` (the five `TEST_PG_*`), `TEST_APPLICATION_VARIABLES` (the ten of FR-010) and `loadTestEnvironment()`, which loads `.env.test` with `override: true`, is idempotent, and throws an `Error` whose message ends with the exact line of `contracts/commands-and-exit-codes.md` section 4 when the file is missing, when `NODE_ENV` is not `test`, when a required variable is missing (every missing name is listed), or when the database name lacks `_test` (checked with the rule of `src/utilities/testDatabase.ts`) (FR-007, FR-010)
- [X] T008 [P] [US6] Create `src/test/fakes/redis.ts` with the same two exports as `src/database/redis.ts` (`isRedisConnected` as a live binding, a default client) and with `redisFake` (`reset`, `setConnected`, `setAvailable`, `holdKey`, `entries`, `idempotencyKey`). The client implements `set(key, value, 'EX', seconds, 'NX')` (`'OK'` for the first claimant, `null` while the key is held), `get`, `setex` and `del`, honours `NX` and the expiry, and throws on any other command, naming it. The module replaced has three importers, not two: the idempotency middleware, the limiters (off in test mode) and `src/services/permissionCache.ts`, which issues `get`, `setex`, `del` and `scanStream`. `del` is implemented for the day a test reaches that service; `scanStream` still throws by name. The two switches are independent, because the middleware checks the flag before its `try` (`src/middlewares/idempotency.ts:53`, `:67`): `setConnected(false)` only drops `isRedisConnected`, and `setAvailable(false)` only makes every command reject. It opens no connection (FR-033, FR-015)
- [X] T009 [P] [US6] Create `src/test/fakes/linkPreview.ts` with `linkPreviewFake`: `findCachedPreview` (resolves `null`), `enqueueUnfurl` (resolves without doing anything) and `evictStalePreviews`, each a mock that records its calls. It replaces the service instance only; `extractFirstUrl` and `normalizeUrl` stay real (FR-014, FR-015)
- [X] T010 [US2] Test first: add to `src/test/suite.test.ts` the case of quickstart 4.2, row 3 — the `test` environment of `database.json` has exactly the five keys `TEST_PG_PORT`, `TEST_PG_HOST`, `TEST_PG_USER`, `TEST_PG_PASSWORD`, `TEST_PG_DATABASE` in the file's `{"ENV": …}` form, and no `PG_*` name and no `url` — and see it fail (same bare run). Then add that `test` environment to `database.json` (production change 6) and leave `dev` byte-for-byte as it is. Run again: green (FR-008, FR-011b)
- [X] T011 [US2] Create `src/test/preflight.ts`: `listCommittedMigrations(migrationsDir)` (the names of the `migrations/*.js` files, without the leading slash db-migrate stores) and `checkTestDatabase(settings)`, which asserts the suffix, opens one short-lived `pg.Client` of its own, checks that the connection opens and that the `migrations` table holds exactly the committed migrations, closes the client in every case, and otherwise throws `PreflightError` carrying a `TPreflightProblem` whose `fixCommand` is the exact command of `contracts/commands-and-exit-codes.md` section 4. It never creates, migrates or repairs anything (FR-009)
- [X] T012 [US2] Create `src/test/migrateTestDatabase.ts`, which `pnpm run migrate:test` runs: `loadTestEnvironment()`; then one refusal before anything starts — `DATABASE_URL` must have no value in the script's environment and no entry in `server/.env`, with the three-line message of `contracts/commands-and-exit-codes.md` section 4 (finding N6); then `db-migrate up -e test` as a child process, with an environment built from the loaded variables and without `DATABASE_URL`; then `checkTestDatabase()`. It ends with `post_it_test is ready (N migrations)` and exits 0 only when the database is ready. It never reads `PG_*` (FR-008)
- [X] T013 [US6] Create `src/test/setup.ts`, which runs before every test file in a worker: `loadTestEnvironment()`; re-assign `TZ=UTC` and `DM_STORAGE_DIR` (the per-run folder, read with `inject('mediaDir')`); register the two module fakes with `vi.mock('../database/redis.js', …)` and a partial `vi.mock('../services/linkPreviewService.js', …)`, so every importer receives the fakes (V3), the factory returning the fake module's own exports and never a copy of its client; import `../database/redis.js` once after the two `vi.mock` calls, which settles every importer on the one instance of the fake that `beforeEach` resets, also across `vi.resetModules()`, which `suite.test.ts` asserts (T015); `beforeEach` → `redisFake.reset()` and reset the link-preview fake (FR-014, FR-033, FR-035)
- [X] T014 [US2] Create `src/test/globalSetup.ts`, which runs once per run in the main process: `loadTestEnvironment()`, `checkTestDatabase()`, a per-run media folder from `fs.mkdtemp(path.join(os.tmpdir(), 'post-it-test-'))`, `DM_STORAGE_DIR` set to it, and `provide('mediaDir', folder)`. It returns the teardown that removes the folder. On a `PreflightError` it prints the problem block (`message`, then `fix: <fixCommand>`) and rethrows, so no test is loaded (V8) (FR-003, FR-009, FR-014)
- [X] T015 [US1] Test first: add to `src/test/suite.test.ts` the case of quickstart 4.2, row 10, which reads `context.task.file.projectName` and expects `setup`, and see it fail (same bare run: no project is defined yet). Then create `vitest.config.ts` at the package root and `src/test/runnerConfig.ts`. The root file does two things only: its first two statements assign `process.env.NODE_ENV = 'test'` and `process.env.TZ = 'UTC'` (V1), and it exports the `test` object from `src/test/runnerConfig.ts`, a file inside the `include` of `tsconfig.json` and the lint and prettier globs, so every rule of FR-039 covers the configuration. That object holds four inline projects ordered by `sequence.groupOrder` — `setup` (0, `src/test/suite.test.ts`), `unit` (1, files in parallel), `model` (2, `fileParallelism: false`), `api` (3, `fileParallelism: false`) (V2). The patterns `src/models/**/*.test.ts`, `src/**/*.api.test.ts` and `src/test/suite.test.ts` are written once as constants: `model` and `api` use the first two as their `include`, and `unit` is the catch-all, with `include: ['src/**/*.test.ts']` and `exclude: [...configDefaults.exclude, <the same three strings>]` (`configDefaults` comes from `vitest/config`). Every `*.test.ts` under `src/` therefore belongs to exactly one project, whatever directory it is put in, and a test file that no project collects cannot exist (V19). `setupFiles` and `globalSetup` are set once at the root; `allowOnly: false`, `passWithNoTests: false`, `retry` left at 0; `reporters: ['default', failClosedReporter]`; coverage under `test.coverage` with provider `v8`, `include: ['src/**/*.ts']`, `src/test/**` and `src/**/*.test.ts` excluded, and `thresholds: COVERAGE_THRESHOLDS` (V10, V11). Run again: green, which needs the one-time setup of T016 on the machine first (rule 6 of "Order inside Phase A1"). The root file is outside the `include` of `tsconfig.json`, so `pnpm run typecheck` does not cover it; lint and prettier do (T002). Last, add the case of quickstart 4.2, row 12: importing `src/database/redis.js` yields the fake object itself (`toBe`, V21). It is green at once, because T013 registered the fake, and quickstart 4.6 shows it red (FR-001, FR-002, FR-004, FR-005, FR-016, FR-033, FR-035, FR-039)

### One-time setup and the six production seams (T016 to T020)

- [X] T016 [US1] One-time setup of the machine, none of it committed (quickstart section 2): write `server/.env.test` with the variables listed there (the local PostgreSQL connection with the database `post_it_test`, throwaway secrets, no `DM_STORAGE_DIR`); run `createdb post_it_test`, which creates a new empty database and changes no existing one; run `pnpm run migrate:test`, which applies the 15 committed migrations to `post_it_test` only. Confirm as in section 2, step 4: the file is ignored, the database has 21 tables, and `migrations` holds 15 rows. Then run `pnpm test` for the first time (the green run of T015 was the bare `vitest run`): it exits 0 with `src/test/suite.test.ts` as the only test file and returns to the prompt by itself (FR-006, FR-008, SC-001)
- [X] T017 [US2] Test first: add to `src/test/suite.test.ts` the case of quickstart 4.2, row 9 — under `NODE_ENV=test` the five `pg_*` values of `src/configs/config.ts` equal the five `TEST_PG_*` values even while `PG_*` hold different sentinel values (set with `vi.stubEnv`; re-import the module with `vi.resetModules()`) — and see it fail. Then change `src/configs/config.ts` (production change 2): `pg_port`, `pg_host`, `pg_user`, `pg_password` and `pg_database` read `TEST_PG_*` when `node_env === 'test'` and `PG_*` otherwise, with the same export shape. Run again: green (FR-007)
- [X] T018 [US2] Test first: add to `src/test/suite.test.ts` the case of quickstart 4.2, row 2 — with `TEST_PG_DATABASE` set to a name without the suffix, importing `src/database/pool.ts` rejects with an error that names that database; with a name ending in `_test` it resolves to a pool whose `options.database` is that name (end that pool afterwards) — and see it fail. Then change `src/database/pool.ts` (production change 3): before `new Pool`, when `config.node_env === 'test'`, call `assertTestDatabaseName(config.pg_database)`. Outside test mode the file behaves as today. Run again: green (FR-007, FR-011)
- [X] T019 [US6] Test first: add to `src/test/suite.test.ts` the case of quickstart 4.2, row 6 — in test mode a limiter built by `createRateLimiter` calls `next()` once and touches neither the request nor the response — and see it fail. Then change `src/middlewares/rateLimiter.ts` (production change 4): a factory `createRateLimiter(buildOptions)` that returns a pass-through middleware when `config.node_env === 'test'` and `rateLimit(buildOptions())` otherwise; the six limiters are built with it and keep their exported names and options. This seam is done before the application is first imported in T020, because `express-rate-limit` calls the store's `init` when a limiter is created (`node_modules/express-rate-limit/dist/index.cjs:840`), and taking a function keeps a `RedisStore` from being built over the fake at all. Run again: green (FR-029)
- [X] T020 [US4] Test first: add to `src/test/suite.test.ts` the case of quickstart 4.2, row 4 — importing `src/app.ts` calls no `listen`, starts no scheduled job and registers no `process.on` handler, shown with spies on `listen`, `process.on` and the two scheduler functions, and with the scheduler's task list and the listener counts of `process` read before and after the import — and see it fail because the module does not exist. Then split the entry file (production change 1): lines 1 to 110 of `src/index.ts` move to `src/app.ts`, except line 20, `const port`, whose only reader is `app.listen`; `src/app.ts` ends with `export default app`; `src/index.ts` keeps that line, the two scheduled-job calls, `app.listen`, the graceful shutdown and the two signal handlers, in that order. Nothing moves between the two files and nothing is rewritten. Run again: green. Production start-up is checked by hand at the gate (quickstart 4.8) (FR-003, FR-011c, FR-026)

### Verification

- [X] T021 [US1] Gate A1: take the development database's transaction count (quickstart section 3), run the gate, and confirm that it exits 0 with `src/test/suite.test.ts` as the only test file. Then run quickstart 4.3 (every refusal, including the two on the scratch database), 4.4 (the shell cannot change the verdict), 4.5 (the suite passes without `server/.env`), 4.6 (all eight fail-closed cases, then delete `src/services/zz-temporary.test.ts`) and 12.6 (`pnpm run migrate:test` refuses each misuse); after every `[snapshot]` scenario the count is unchanged. Finish with 4.8 by hand: `pnpm dev` starts, `GET /` answers `Hello World!`, the log shows `Server is running on <BASE_URL>:<PORT>`, and Ctrl+C ends the process (FR-002, FR-005, FR-006 to FR-011, FR-026, FR-029, FR-039)
- [X] T022 [US2] Fault check, after the second Phase A1 commit: apply fault 5 of quickstart section 11 (delete the guard call in `src/database/pool.ts`), run `pnpm test`, and expect non-zero with `src/test/suite.test.ts` in the failure list; revert with `git restore src/database/pool.ts`, run again, and expect 0 (FR-011, SC-008)

**Checkpoint**: `pnpm test` exists, runs one pass, and fails closed. The development database is out of reach of the suite and of `pnpm run migrate:test`, by four independent parts. No coverage area has been started.

---

## Phase A2: Database helpers, fixtures and the smoke path (Foundational)

**Purpose**: The shared support every later test is built on, and the first proof that a test can write to and read from `post_it_test` through the whole chain.

**Goal**: A model test and an API test run against the real database, through the real authentication and CSRF check, with fixtures that satisfy every constraint.

**Independent Test**: The gate exits 0. Quickstart 4.2 (the table holds in full, including the reset refusal), 4.7, 12.3 and 12.4 give their expected results, and a full run takes well under 60 seconds.

**⚠️ CRITICAL**: No task of Phase B to F may start before this phase is complete and committed.

- [X] T023 [P] [US3] Extend `src/test/types.ts` with the row types of `contracts/test-support-api.md` section 6 — `TUserRow`, `TPostRow`, `TCommentRow`, `TShareRow`, `TFollowRow`, `TMessageRow`, `TConversationStateRow`, `TBlockRow`, `TLikeRow`, `TBookmarkRow`, with the columns of `data-model.md` section 3 — and with `TApiClient` (section 7) and `TResetTarget` (section 5), which the API test files and `suite.test.ts` share (FR-017, FR-039)
- [X] T024 [P] [US3] Create `src/test/concurrency.ts`: `poolConcurrency()` (the `max` of the application pool) and `mapWithConcurrentLimit(items, limit, task)`, which runs at most `limit` tasks at once, rejects if any task rejects, and returns the results in input order. Every deliberate concurrency in the suite passes `poolConcurrency()` as the limit (FR-016)
- [X] T025 [US2] Test first: add to `src/test/suite.test.ts` the case of quickstart 4.2, row 5 — `resetDatabase(target)` with a target whose `options.database` lacks `_test` rejects before it issues any query (its `query` is never called) — and see it fail. Then create `src/test/db.ts`: `useTestDatabase()`, which first refuses a file that runs in any project other than `model` or `api`: its `beforeEach` reads `context.task.file.projectName` and throws, naming `context.task.file.filepath`, before it resets anything (V20). A mistyped project pattern therefore fails the run instead of moving a database test into the parallel layer, which quickstart fault 7 shows. The helper then registers `beforeEach` → `resetDatabase()` and `afterAll` → `pool.end()`, and attaches the pool `connect` listener that runs `SELECT set_config($1, $2, false)` with `TimeZone` and `UTC` on every new connection; `resetDatabase(target = pool)`, which asserts the suffix on `target.options.database`, reads the base tables of the public schema from `pg_tables` (kept per process; an empty list is refused), and truncates all of them except `roles`, `permissions`, `role_permissions` and `migrations` with `RESTART IDENTITY CASCADE`; and `queryOne`, `queryRows` and `withDatabaseTimeZone(zone, fn)`. The file issues no DDL. The on-disk rule of quickstart 4.2, row 13 (added in T005) is the other half of the guard: it names a database test that sits outside the two layers this helper allows. Run again: green (FR-007, FR-011d, FR-012, FR-016)
- [X] T026 [US3] Create `src/test/fixtures.ts`, first half: `T0` (`2026-01-01T00:00:00.000Z`) and `at(minutes)`; `makeUser`, `createUser` and `createUsers(n)` (one multi-row `INSERT`); `makePost`, `createPost` and `createPosts(n)`; `mintAccessToken(userId)`, signed with the application's `generateToken`. A `make` function returns a plain row and writes nothing, and every field can be overridden. User names and e-mail addresses are unique per instance (a per-process counter and random hex are part of each), and e-mail addresses end in `example.com`. All users share one bcrypt hash of one fixed password, computed once per process with the application's `hashPassword`. A time field accepts a `Date` or a string, and a string passes through unmodified. Every value is a bound parameter (FR-017, FR-028, FR-035, FR-036)
- [X] T027 [US2] Create `src/models/reset.test.ts`, the first model test, calling `useTestDatabase()` once at the top: after `resetDatabase()` every application table is empty except `roles`, `permissions` and `role_permissions`, which hold 5, 11 and 28 rows (`data-model.md`, section 4); a row written before the reset is gone; `SHOW TimeZone` answers `UTC` and the Node zone is `UTC` (FR-012, FR-013, FR-035)
- [X] T028 [US3] Complete `src/test/fixtures.ts` with `makeComment`/`createComment`, `makeShare`/`createShare`, `makeFollow`/`createFollow`, `makeMessage`/`createMessage` (`conversation_key` from `buildConversationKey`; `content` of 1 to 2000 characters), `makeConversationState`/`createConversationState`, `makeBlock`/`createBlock`, `makeLike`/`createLike` and `makeBookmark`/`createBookmark`, under the rules of T026. `createShare` writes a row without going through `ShareModel`, and the two counter triggers on `shares` fire for it all the same: each is `AFTER INSERT` or `AFTER DELETE` on the table, for every row (`20260622095316-shares-up.sql:56-59`, `:72-75`). No trigger keeps the like or bookmark counter, so a test that asserts one of those creates the row through the model that maintains it (`like_model`, `bookmark_model`) (FR-017)
- [X] T029 [US4] Create `src/test/api.ts`: `apiClient(app, userId?)`, which returns a `TApiClient` whose `get`, `post`, `patch`, `put` and `delete` return supertest `Test` objects. Without `userId` a request carries no credentials. With it, every request carries `Authorization: Bearer <token minted for that user>`, and every mutating one also carries the cookie `__Secure-csrf_token` and an `x-csrf-token` header with the same value, which is the check `src/middlewares/auth.ts` makes outside development. No route is bypassed and no middleware is stubbed (FR-027, FR-028)
- [X] T030 [US4] Create `src/controllers/shares.api.test.ts` with two smoke tests, calling `useTestDatabase()` once at the top: `POST /api/shares/:post_id` without credentials answers `401` with `{ message, error }`; with a minted token and CSRF it answers `200` with `{ success: true, data: { share_id, … } }` (`contracts/response-envelopes.md`, sections 2 and 3). Each asserts the status and the fields the body must contain, never the absence of a field (O3) (FR-003, FR-027, FR-028, FR-030)
- [X] T031 [US7] Run `pnpm run test:coverage` once and record, in the summary of the phase and not in the repository, the starting numbers of the ten files of `MEASURED_SETS` in `src/test/coverageSets.ts`. No threshold passes yet and the command exits non-zero; that is expected here and is closed in Phase G (FR-004, FR-037)
- [X] T032 [US1] Gate A2: run the gate and confirm that it exits 0. Then run checks 4.1, 4.2, 4.7, 12.3 and 12.4 of `specs/014-testing/quickstart.md`: 4.2 holds in full (the reset refusal included); nothing is left behind (no file under `server/storage`, no folder in the temporary directory, no connection on `post_it_test`); every file passes alone; and random order gives the same result. Time the full run: with this little to do it must be well under 60 seconds, and if it is not, the cause is in the infrastructure and is fixed here (FR-003, FR-012 to FR-017, FR-028, FR-036, FR-038)

**Checkpoint**: Foundation ready. Every model and API test file can now get a database, fixtures and an authenticated client. This is the smallest deliverable on its own: the constitution's gate exists, runs and passes.

---

## Phase B: Area 1, shares and their counters

**Goal**: The share model, the triggers that maintain its counter, and the share endpoints are covered at the unit, model and API layers, and the idempotency middleware is verified end to end.

**Independent Test**: The gate exits 0. Quickstart section 5 holds (each file exists and every test in it ran). Fault 1 fails the gate, and the gate passes again once the trigger is enabled.

All five files are new and depend only on Phase A2.

### Tests

- [X] T033 [P] [US5] Create `src/utilities/pagination.test.ts` for `getCursorPaginationOptions` and `createPaginationResult` in `src/utilities/pagination.ts`: an absent or unparseable limit yields the default; the limit-plus-one probe is applied; `hasMore` and the next and previous cursors are correct exactly at the page boundary (fewer items than the limit, exactly the limit, one more than the limit). Then add to `src/test/suite.test.ts` the tripwire of quickstart 4.2, row 14: on disk, `src/models/` holds at least one test file, at least one `*.api.test.ts` exists under `src/`, and at least one other `*.test.ts` exists. It is true for the first time at this task, and false afterwards only when a layer has lost every test file, which nothing else reports (V19) (FR-001, FR-034)
- [X] T034 [P] [US3] Create `src/models/share.test.ts` for `ShareModel` in `src/models/share.ts`, calling `useTestDatabase()` once: simple repost; quote post with commentary; idempotent duplicate (no second row, counter unchanged); self-share rejected by the database with SQLSTATE `23514`; non-existent post (`23503`); unshare (row removed, counter decremented); idempotent unshare (a no-op, the counter unchanged and never negative); re-share after unshare; `isShared` true and false; the who-shared list most-recent-first with next and previous pages, and empty for an unshared post. List fixtures carry distinct timestamps (O2). Blank commentary is normalized by the request validator, so that case belongs to T036 and not here (FR-019, FR-024, FR-035)
- [X] T035 [P] [US3] Create `src/models/share.counters.test.ts`, calling `useTestDatabase()`: 100 concurrent shares of one post by distinct users end at exactly 100; concurrent unshares return it to exactly 0 and it never goes negative; deleting a sharer's account decrements every post they shared; deleting the original post removes its shares. Prove that only the triggers maintain the counter, without any DDL in the suite: a raw `INSERT` into `shares` raises the counter by one, `ShareModel.share` raises it by exactly one, and `unshare` lowers it by one. The concurrent calls run through `mapWithConcurrentLimit(…, poolConcurrency(), …)`, and the final state is asserted, never the completion order (FR-020, FR-024)
- [X] T036 [P] [US4] Complete `src/controllers/shares.api.test.ts` (`contracts/response-envelopes.md`, section 3). `POST /api/shares/:post_id`: 200 with the created share; 200 with `{ action: 'already_shared' }` on a duplicate, with one row and an unchanged count; 422 on a self-share with `{ success: false, status: 422, message: 'Users cannot share their own posts' }`; 404 on a missing post; 400 on commentary over 280 characters, with one error on `path` `commentary` and no share written; 400 on an id that is not a UUID; 200 with the stored `commentary` `null` for blank or spaces-only commentary; 401 without credentials; 403 with credentials but no CSRF header. `DELETE /api/shares/:post_id`: 200 with `{ action: 'unshared' }`, shared or not. `GET /api/shares/post/:post_id`: 200 with `{ success: true, data, pagination }`, newest first. `GET /api/shares/is-shared/:post_id`: 200 with `{ isShared: boolean }`. Also the concurrency check spec 011 left as T035: 100 users share one post through the API at once and `posts.number_of_shares` is exactly 100. The tests follow the implemented response, which differs from the contract of spec 011 (`isShared`, `hasMore`, `nextCursor`) and from two of its deferred tasks (a self-share answers 422, not 409) (O4). The file closes that spec's smoke check T032, the four endpoints with their shapes, asserted as the server gives them (FR-027, FR-028, FR-030, FR-041)
- [X] T037 [P] [US4] Create `src/middlewares/idempotency.api.test.ts`, calling `useTestDatabase()` once at the top and driving the real middleware on `POST /api/shares/:post_id` (`contracts/response-envelopes.md`, section 6): a replay with the same `Idempotency-Key` returns the identical status and body and creates no second row; a key that is not a UUID v4, or is longer than 128 characters, answers 400 with a message that names the rule; a claim already held through `redisFake.holdKey(…)` answers 409; the flag dropped with `redisFake.setConnected(false)` lets the request proceed exactly once and caches nothing; and 30 rapid requests receive no `429`. The fail-open branch that only a failing command reaches is its own case: with the flag up and `redisFake.setAvailable(false)` the claim rejects, the request still proceeds exactly once (one row) and nothing is cached, because `src/middlewares/idempotency.ts:53` returns before the `try` at `:67`, so the first switch can never reach the catch at `:137`. The method guard is exercised where the middleware is mounted, because no `GET` or `DELETE` route mounts it. On a small Express application built inside the test, with the real `idempotency` on a `GET`, a `POST` and a `DELETE` route, each called with a valid key, the handlers of the first and the last route run and leave the store empty, and the `POST` with the same key claims and leaves one entry. One replay runs on `POST /api/messages/:recipientId`: two identical `201` responses and one stored message (US4, scenario 5) (FR-029, FR-032, FR-033)

### Verification

- [X] T038 [US1] Gate B: run the gate and confirm that it exits 0; then run check 5 of `specs/014-testing/quickstart.md`: the five files of this phase exist and every test in them ran (FR-030, FR-039, FR-045)
- [X] T039 [US7] Fault check, after the Phase B commit: apply fault 1 of quickstart section 11 on `post_it_test` only (`ALTER TABLE shares DISABLE TRIGGER trg_maintain_share_count_on_insert`), run `pnpm test`, and expect non-zero with `src/models/share.counters.test.ts` and `src/models/share.test.ts` in the failure list; enable the trigger again in the same step, run again, and expect 0. A fault the suite does not catch is a hole in the tests: write the missing test before going on (FR-020, SC-008)

**Checkpoint**: Area 1 of FR-045 is complete. The eight deferred test tasks of spec 011, its smoke check of the four endpoints (T032) and its concurrency check are closed (the closing notes are written in T079).

---

## Phase C: Area 2, the unified feed and the one behavior change

**Goal**: The unified feed and its composite cursor are covered, the mixed-time-type hazard is recorded by a pin test, and a malformed activity cursor answers `400` on both feed endpoints.

**Independent Test**: The gate exits 0, also with `TZ=Asia/Ho_Chi_Minh` and with `TZ=America/New_York`. Quickstart section 6 holds. Faults 2 and 6 fail the gate.

### Tests and the codec move

- [X] T040 [US5] Move the activity cursor codec without changing it (production change 7): `encodeActivityCursor` and `decodeActivityCursor` move verbatim from `src/models/post.ts` (lines 18 to 32) to the new `src/utilities/activityCursor.ts`, and `src/models/post.ts` imports them. Nothing else in the model changes. Run the gate before and after: green both times (FR-042)
- [X] T041 [P] [US5] Create `tests/unit/activityCursor.test.ts`: the round trip is lossless; a cursor without the separator decodes to `null` and nothing throws; input that is not base64 never crashes the request; the cursor keeps millisecond precision because it encodes a JavaScript date (O5) (FR-034)
- [X] T042 [P] [US3] Create `tests/model/post.feed.test.ts` for `PostModel.feed()`, `PostModel.userPosts()` and `PostModel.index()` in `src/models/post.ts`, calling `useTestDatabase()`: posts and shares interleaved by activity time, most-recent-first; item type, sharer attribution and the embedded original post; per-viewer state (`is_liked`, `is_bookmarked`, `is_shared`), set before the timestamps (O1); only the viewer's own items and those of followed authors, with a share by an unfollowed user absent from the home feed; composite-cursor pagination over at least 10 consecutive pages and across items that share a timestamp, with no skipped or duplicated item in either direction; and `index()` returning only original posts. Fixture timestamps are explicit and either exactly equal or at least one millisecond apart (O5). The file closes the feed smoke check of spec 011 (T033): `type` and `is_shared` on every item, and pagination across mixed items (FR-021, FR-035, FR-041)
- [X] T043 [P] [US6] Create `tests/model/timestamps.pin.test.ts`, calling `useTestDatabase()` once at the top, the only test allowed to change a time zone, and name it so that it says it records a known gap: through `post_model.fetchPostById` and `share_model.getSharesByPostId`, under the Node zone `Asia/Ho_Chi_Minh`, the `timestamp` value shifts by seven hours and the `timestamptz` value does not; through `post_model.feed()`, under the session zone `Asia/Ho_Chi_Minh` (`withDatabaseTimeZone`), a post and a share written for the same instant swap places. Both zones are `UTC` again when the test ends, also when it throws (`finally`). It records what it observes and changes no production code (FR-035, FR-043a)
- [X] T044 [P] [US4] Test first: create `tests/api/posts.feed.api.test.ts` (`contracts/response-envelopes.md`, section 4), calling `useTestDatabase()`, for `GET /api/posts/feed` and `GET /api/posts/user/:user_id`: a cursor without the separator and a cursor whose timestamp is not a date each answer `400` in the validation envelope with one error on `path` `cursor`, and no query runs; no cursor, an empty cursor (`?cursor=`) and a cursor the API issued answer `200` with the expected page, each item of which carries `type` (`post` or `share`) and `is_shared`, the two fields the feed smoke check of spec 011 (T033) asked for. Run `pnpm test tests/api/posts.feed.api.test.ts` and see the two malformed shapes fail: today they answer `200` with page one, and `500` (FR-027, FR-041, FR-043c)

### The one behavior change

- [X] T045 [US4] Turn it green (production change 9): create `src/middlewares/validations/activityCursor.ts` exporting `activityCursorValidator`, which lets an absent or empty `cursor` through and otherwise adds one `400` error on the path `cursor` when the cursor does not decode, judged with the decoder the model uses, or when its timestamp is not a valid date. Add it beside `paginationValidator` to the two routes of `src/routes/apis/posts.routes.ts` (`/user/:user_id` and `/feed`). An absent or empty cursor still means the first page, and every cursor that decodes today keeps working, including one with a valid timestamp and an empty id. The Direct Message routes are not touched. Run again: green (FR-042, FR-043c)

### Verification

- [X] T046 [US4] Gate C: run the gate under the shell's own zone, then with `TZ=Asia/Ho_Chi_Minh` and with `TZ=America/New_York` (quickstart 4.4): all exit 0 with the same test counts. Then run check 6 of `specs/014-testing/quickstart.md`: the four files of this phase exist and every test in them ran (FR-021, FR-035, FR-043)
- [X] T047 [US7] Fault checks, after the Phase C commit: fault 2 (delete the `OR` branch that compares the post id on equal timestamps in `PostModel.feed()`) fails on `tests/model/post.feed.test.ts`; fault 6 (remove `activityCursorValidator` from the `/feed` route) fails on `tests/api/posts.feed.api.test.ts`. Revert each with `git restore`, run again, and expect 0 (FR-021, FR-043c, SC-008)

**Checkpoint**: Area 2 of FR-045 is complete. The only change of production behavior in this spec (FR-043c) is in and proven through the full request chain. The feed smoke check of spec 011 (T033) is closed as well.

---

## Phase D: Area 3, `ON CONFLICT` idempotency and counters

**Goal**: Likes and bookmarks are covered with their counters, every `ON CONFLICT` path is verified at the database level, and the stale counts left by a cascade delete are recorded by a pin test.

**Independent Test**: The gate exits 0. Quickstart section 7 holds. The pin test's name says it records a known gap, and no test asserts the stale value as correct.

All four files are new and depend only on Phase A2.

- [X] T048 [P] [US3] Create `tests/model/like.test.ts` for `LikeModel` in `src/models/like.ts`, calling `useTestDatabase()`: add and remove; `ON CONFLICT` idempotency; the counter after every toggle and under concurrent toggles (it always equals the number of stored rows and never goes negative); list pagination with distinct timestamps (O2); `isLiked` (FR-022, FR-024)
- [X] T049 [P] [US3] Create `tests/model/bookmark.test.ts` for `BookmarkModel` in `src/models/bookmark.ts`, calling `useTestDatabase()` once at the top, with the same cases for bookmarks: add and remove; idempotency; `number_of_bookmarks` after every toggle and under concurrent toggles; list pagination; `isBookmarked` (FR-022, FR-024)
- [X] T050 [P] [US3] Create `tests/model/onConflict.test.ts`, calling `useTestDatabase()`: for the share, like, bookmark, block and conversation-state upserts, a duplicate attempt inserts nothing and leaves the counters and the state unchanged, sequentially and when the attempts run concurrently. The concurrency never exceeds `poolConcurrency()` (FR-016, FR-024)
- [X] T051 [P] [US3] Create `tests/model/staleCounts.pin.test.ts`, calling `useTestDatabase()` once at the top and named so that it says it records a known gap: for each count that application code maintains — likes, comments and bookmarks on other users' posts, follower and following counts on other users, and tag counts — deleting a user leaves the count too high after the cascade. The rows are direct fixtures, so no recounting code runs. It records what it observes: no test asserts the stale value as correct, and no production code changes (FR-022, FR-043b)
- [X] T052 [US3] Gate D: run the gate and confirm that it exits 0; then run check 7 of `specs/014-testing/quickstart.md`: the four files of this phase exist, every test in them ran, and the name of `tests/model/staleCounts.pin.test.ts` says it records a known gap (FR-024, FR-043b, FR-045)

**Checkpoint**: Area 3 of FR-045 is complete.

---

## Phase E: Area 4, database errors at the HTTP boundary

**Goal**: The error classifier is covered unit-wise, a database error is shown to keep its `cause` from the model to the API, and both producers of a mapped status are exercised with no database detail in any body.

**Independent Test**: The gate exits 0. Quickstart section 8 holds. Faults 3 and 4 fail the gate.

All three files are new and depend only on Phase A2.

- [X] T053 [P] [US5] Create `tests/unit/pgError.test.ts` for `classifyPgError` in `src/utilities/pgError.ts`: `23505` → 409, `23503` → 400, `23514` → 422, `40001` and `40P01` → 503 retryable, `08006`, `57014` and `53300` → 503, and anything unknown → 500 with the generic message; a database error wrapped several levels deep in a cause chain is found; an error that is not a database error falls back to 500; metadata is extracted (FR-034)
- [X] T054 [P] [US3] Create `tests/model/errorPropagation.test.ts`, calling `useTestDatabase()`: a database error raised inside each model in scope (`share_model`, `post_model`, `like_model`, `bookmark_model`, `message_model`) leaves the model with the original database error reachable as its `cause`, so the cause-chain walk of the classifier finds the SQLSTATE, also for a check violation raised inside a transaction (FR-018, FR-025)
- [X] T055 [P] [US4] Create `tests/api/error.api.test.ts` (`contracts/response-envelopes.md`, section 7). Producer one, through the real application with `useTestDatabase()`: a self-share reaches `422` by the share controller's own classification, and a self-message raised inside a transaction reaches `422` by the message model's. Producer two, through the real `errorMiddleware` of `src/middlewares/error.ts`, mounted on a small Express application built inside the test whose one route throws an error carrying a database error as its `cause`: `23505` → 409, `23503` → 400, `23514` → 422, `40001`, `40P01`, `08006`, `57014` and `53300` → 503, and an unmapped code such as `22P02` → 500 with `'An unexpected error occurred'`. No asserted body contains the `constraint`, `table`, `schema`, `column`, `detail` or SQL text the cause carried, and none carries a stack (FR-025, FR-027)
- [X] T056 [US4] Gate E: run the gate and confirm that it exits 0; then run check 8 of `specs/014-testing/quickstart.md`: the three files of this phase exist and every test in them ran (FR-025, FR-045)
- [X] T057 [US7] Fault checks, after the Phase E commit: fault 3 (make the cause-chain walk in `src/utilities/pgError.ts` return the error it was given) and fault 4 (map `23503` to `404` instead of `400`) each fail the gate on `tests/unit/pgError.test.ts` and `tests/api/error.api.test.ts`. Fault 4 cannot fail `tests/api/shares.api.test.ts`: the share controller maps `23503` to `404` itself and never reads the classifier (`shares.controller.ts:38-43`). Revert each with `git restore src/utilities/pgError.ts`, run again, and expect 0 (FR-025, SC-008)

**Checkpoint**: Area 4 of FR-045 is complete.

---

## Phase F: Area 5, Direct Messages

**Goal**: `MessageModel` is covered in eight model files, the message endpoints in one API file, and the three remaining utilities and the composite cursor in unit tests.

**Independent Test**: The gate exits 0. Quickstart section 9 holds, including the run with the network off, and the digest of `server/storage` is unchanged.

**Commits (three)**: T058 to T061 (the codec move and the unit tests), T062 to T070 (the model tests) and T071 to T073 (the API test, the last unit test and Gate F) are one commit each. Each part is one implementation session.

### The codec move and the unit tests

- [X] T058 [US5] Move the composite cursor codec without changing it (production change 8): `encodeCompositeCursor`, `decodeCompositeCursor` and `TCompositeCursor` move verbatim from `src/models/message.ts` (lines 24 to 57) to the new `src/utilities/messageCursor.ts`, and `src/models/message.ts` imports them. Run the gate before and after: green both times (FR-042)
- [X] T059 [P] [US5] Create `tests/unit/messageCursor.test.ts`: the round trip is lossless and keeps microsecond precision; malformed input throws `AppError('Invalid pagination cursor', 400)` in each case — not JSON, not an object, a missing or non-string field, an empty field, and a `ts` that `Date.parse` rejects (FR-034)
- [X] T060 [P] [US5] Create `tests/unit/ssrfGuard.test.ts` for `isBlockedIp` in `src/utilities/ssrfGuard.ts`: an address in every blocked range, IPv4 and IPv6 — loopback, private, link-local and cloud metadata, carrier-grade NAT, unique local, multicast, IPv4-mapped, NAT64, and the unspecified address — is blocked, with the ranges taken from `src/utilities/ssrfGuard.ts`; a public address is allowed; an unparseable input and one carrying a zone ID are blocked. Literal addresses only: no name is resolved and no target is contacted (FR-015)
- [X] T061 [P] [US5] Create `tests/unit/uploadValidation.test.ts` for `validateFolderName`, `validateFileMime` and `detectValidatedImageMime` in `src/utilities/uploadValidation.ts`: every folder outside the allow-list is rejected, traversal sequences included (`..`, an absolute path, a null byte); a file is judged by its magic bytes and not by its name or declared type; a genuine JPEG, PNG and WebP pass, held in the test as tiny real files written as constants; a spoofed or unsupported image is rejected (FR-034)

### Model tests (eight files)

Each file calls `useTestDatabase()` once at the top and covers the clause of FR-023 quoted in it. Quoted text is verbatim from `spec.md`.

- [X] T062 [US3] Create `tests/model/message.send.test.ts` for `MessageModel.sendMessage` in `src/models/message.ts`, written first because T063 reads coverage after it: "send (self-send `422`; unknown recipient `404`; blocked in either direction `403`; the database self-message check surfacing as `23514` mapped to `422`)" (FR-023)
- [X] T063 [US7] Coverage checkpoint, because `src/models/message.ts` is the largest measured file: run `pnpm run test:coverage`, read its four numbers now, and repeat after each further message model file (T064 to T070), noting the numbers in the summary of the phase. A shortfall is met in Phase G with more tests, never by lowering a threshold or by taking the file out of `MEASURED_SETS` (FR-037, FR-038)
- [X] T064 [P] [US3] Create `tests/model/message.conversations.test.ts`: "exactly one conversation per participant pair regardless of who sent last; inbox ordering by latest activity and per-conversation unread counts (own sent messages never count; pending requests are excluded)" (FR-023)
- [X] T065 [P] [US3] Create `tests/model/message.history.test.ts`: "oldest-first history with backward keyset pagination, microsecond-precision ties and no skipped or duplicated message" and "a malformed composite cursor rejected with `400`". Two messages share one `created_at` down to the microsecond and sit on both sides of a page boundary, and walking the pages across that boundary returns each of the two exactly once. Message fixtures pass their timestamps as strings, so that the microseconds survive (FR-023, FR-035)
- [X] T066 [P] [US3] Create `tests/model/message.read.test.ts`: "read-on-open only for accepted conversations; idempotent read marking (`readAt` immutable, each message marked once, unread count decremented at most once)" (FR-023)
- [X] T067 [P] [US3] Create `tests/model/message.delete.test.ts`: "per-user soft delete (independent flags, idempotent repeat, deleting an unread message lowers the unread count without marking it read, a conversation leaves the inbox when its last visible message is deleted)" (FR-023)
- [X] T068 [P] [US3] Create `tests/model/message.requests.test.ts`: "message requests (a non-mutual send is routed to requests, previewing emits no read receipt, accept promotes and marks read, decline soft-deletes on the recipient's side and keeps request routing)" (FR-023)
- [X] T069 [P] [US3] Create `tests/model/message.blocks.test.ts`: "blocks (idempotent block and unblock, self-block `422`, unknown user `404`, history preserved)" (FR-023)
- [X] T070 [P] [US3] Create `tests/model/message.deletedUser.test.ts`: "NULL-safe visibility after a participant's account is deleted (the survivor still sees the history under the `[deleted user]` placeholder)". It closes the account-deletion check of spec 012 (FR-023, FR-041)

### API test and the last unit test

- [X] T071 [US4] Create `tests/api/message.api.test.ts` (`contracts/response-envelopes.md`, section 5), calling `useTestDatabase()`: send — 201; 422 for empty or whitespace-only content, 2001 characters or self-send; 400 for an invalid recipient id; 404 for an unknown recipient; 401 without credentials; 403 when blocked in either direction, with a generic message that reveals no block-list details; 413 over 5 MB; 400 for a spoofed image. Inbox, requests and history — ordering, pagination, cursors, and 400 on a malformed cursor. Read endpoints — idempotent, and 403 for the sender, a non-party or a pending request. Soft delete — idempotent, 403 for a non-party, 404 when missing. Request accept and decline — 200, and 404 when no request is pending. Blocks — idempotent, 422 for a self-block, 404 for an unknown user. Media access — 200 for a participant, 404 for a non-participant. A message that contains a URL hands the URL to `linkPreviewFake.enqueueUnfurl` and makes no outbound request, and attachments land in the per-run folder only, which an `afterEach` in this file empties, so that a file written by one test is not there for the next (FR-014 asks for that between tests; the global teardown removes the folder after the run) (FR-014, FR-015, FR-027, FR-028, FR-031)
- [X] T072 [US5] Create `tests/unit/extractHashtags.test.ts` for `extractHashtags` in `src/utilities/extractHashtags.ts`: extraction; lower-cased and de-duplicated case-insensitively; the 2 to 50 character bounds; the cap of 10; URL fragments skipped; empty input yields an empty list. It is written last because it is the one utility that belongs to no risk area (FR-034, FR-045)

### Verification

- [X] T073 [US6] Gate F: run the gate and confirm that it exits 0; then quickstart section 9: the thirteen test files exist and every test in them ran; with the computer's network off, `pnpm test tests/api/message.api.test.ts` exits 0; and the digest of `server/storage` (quickstart 4.7) is unchanged (FR-014, FR-015, FR-023, FR-031)

**Checkpoint**: Area 5 of FR-045 is complete. The manual gate checks of spec 012 are automated (the closing notes are written in T079); its benchmark T040 stays manual.

---

## Phase G: Thresholds, guide and the final verification (Polish & Cross-Cutting Concerns)

**Purpose**: The coverage baseline is enforced, the test guide and the pre-merge checklist exist, and the deferred tasks of specs 011 and 012 are closed on paper.

**Goal**: Story US7 holds: the net keeps tightening. Every measured file meets its baseline, the ratchet has a rule and a command, and a developer knows where a new test goes.

**Independent Test**: `pnpm run test:coverage` exits 0. A shortfall fails the check (quickstart 10.2). Following `server/TESTING.md`, one new test is picked up by the single command.

### Coverage

- [X] T074 [US7] Run `pnpm run test:coverage` and list, for each of the ten measured files, its four numbers against its baseline (90, 80 or 70). Record the list in the summary of the phase. Expected: the starting numbers of T031 have risen, and `src/models/message.ts` is the likely shortfall (plan.md, Risks). The two controllers have little slack: 18 of their 84 branches are unreachable under real authentication, so `shares.controller.ts` needs 13 of 18 and `message.controller.ts` 47 of 66, against ceilings of 14 and 52 (plan.md, Risks) (FR-004, FR-037)
- [X] T075 [US7] Close every shortfall with more tests, added to the test files of that layer (`tests/unit/*.test.ts`, `tests/model/*.test.ts`, `tests/api/*.api.test.ts`), until `pnpm run test:coverage` exits 0. A threshold is never lowered, a file never leaves `MEASURED_SETS`, and a test is never skipped, weakened or deleted to make the check pass. If a measured file still falls short, stop at this task: the phase is not complete, and nothing is committed as Phase G while `pnpm run test:coverage` exits non-zero. Report the file, its four numbers and the branches that stay uncovered, with the reason for each. The decision belongs to the tech lead, who either asks for more tests or lowers one number in a reviewed change that edits `spec.md` (FR-037) and `tests/helpers/coverageSets.ts` together and records the measured ceiling (FR-038)

### Documentation

- [X] T076 [P] [US7] Write `server/TESTING.md`: prerequisites; the one-time setup with the exact command (`createdb post_it_test`, the environment file, `pnpm run migrate:test`); how to run the suite and the coverage check; how to write a test in each layer (location, naming, the rule that the `unit` project collects every `*.test.ts` under `tests/` that the other three projects do not, `useTestDatabase()` as the only way to get a database, the fixtures and helpers, and what each layer must assert); the ratchet rule (FR-038), with the rule that only the tech lead lowers a number, in `spec.md` and `coverageSets.ts` together; that `vitest.config.ts` is linted and formatted but outside the type check, while everything it configures lives in `tests/helpers/runnerConfig.ts`, which `tsconfig.test.json` (`pnpm run typecheck`) covers; the server features that are not yet covered, with the full list of FR-044, and the files that are tested but reported without a threshold (`ssrfGuard.ts`, the two cursor codecs and `testDatabase.ts`); the rule that no deployed environment runs with `NODE_ENV=test` (FR-029); the variables of `.env.test` with placeholders only and never a real secret (FR-010) (FR-010, FR-029, FR-038, FR-040, FR-044)
- [X] T077 [P] [US7] Update `README.md`: the pre-commit checklist (lines 474 to 480) names `pnpm test` and `pnpm run test:coverage` for `server/`; the server scripts table (lines 539 to 547) gains the five scripts; and both link to `server/TESTING.md` (FR-040)
- [X] T078 [P] [US7] Update the Commands list in `AGENTS.md` (line 33) so that Test says it runs from `server/` and what a non-zero exit means: a failing, skipped, todo or focused test, or no test at all (FR-039, FR-040)
- [X] T079 [P] [US7] Append one closing note to `specs/011-shares-reposts/tasks.md` and one to `specs/012-direct-messages/tasks.md`, naming the tests that replaced each deferred task and leaving their checkboxes as they are (choice P5). Spec 011: T013 → T034; T014 and T018 → T036; T016 and T017 → T034 and T036; T020 and T021 → T034 and T036; T026, T027 and T028 → T042; T035 → T035 and T036; T030, the full suite, → every gate from T021 on; T032 → T036, the four endpoints asserted with the shapes the server gives; T033 → T042 and T044, the item `type` and `is_shared` asserted at the model layer and at the API layer. Spec 012: T027 → T065, T066 and T071; T035 → T067 and T071; T039 and the account-deletion check → T068, T069, T070 and T071. T034 and T040 of those specs stay manual. The note says where the implementation differs from what those tasks expected: a self-share answers 422, not 409, the is-shared endpoint returns `isShared` and the pagination fields are `hasMore`, `nextCursor` and `previousCursor`, where `contracts/shares-api.md` of that spec says `has_more`, `next_cursor` and `previous_cursor`; that contract is a follow-up to correct (O4) (FR-041)
- [X] T080 [US7] Record finding N1 (`research.md`, section 17) and the `DB_CONNECTION_TIMEOUT_MS` (5 s) cold-pool observation from Phase B (`T036`) as follow-ups in `server/TESTING.md`, in a short list of the known gaps the suite records (the two pin tests and O1 to O6), and fix nothing: a Direct Message cursor whose `id` is not a UUID passes the decoder and reaches `500` on history and blocks. It depends on T076 (choice P6) (FR-042)

### Final verification

- [X] T081 [US7] Gate G: confirm that `pnpm run test:coverage` exits 0 and that the gate exits 0. Confirm the file counts: 34 test files (1 suite setup, 10 unit including the 3 added in `b575402`, 18 model, 5 API), 15 support files under `tests/helpers/`, 5 new production files and 8 changed ones. Run quickstart 10 to 13 in full: 10.1 (the baseline), 10.2 (a shortfall fails the check; restore `80`; `git log -p -- tests/helpers/coverageSets.ts` shows only raised numbers or added files), 10.3 (the documentation), section 11 (all seven faults), 12.1 and 12.2 (ten runs of each case), 12.3, 12.4, 12.5 (the time budget) and 12.6, with the development database's transaction count unchanged after every `[snapshot]` scenario (FR-036 to FR-038, FR-040, FR-041, SC-001 to SC-009)

**Checkpoint**: The constitution's testing gate is met and keeps tightening. `pnpm test` exits 0, the coverage baseline is enforced per file, the guide exists, and every deferred task is closed or recorded. Spec 011's T030, a full run of the suite, has been closed by every gate since T021.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase A1 (Setup)**: No dependencies. It blocks everything.
- **Phase A2 (Foundational)**: Depends on A1. It blocks every coverage area.
- **Phases B to F**: Run strictly one after the other, B, C, D, E, F. Each depends on the one before it, by decision and not only by code: FR-045 forbids starting an area before every higher-risk area is complete, so a cut always falls on the lowest-risk end. They are **not** run in parallel, whatever the template says about user stories.
- **Phase G (Polish)**: Depends on F.

### Order inside Phase A1

Phase A1 is the only phase whose order is not a list of independent files:

1. T001 and T002 come first.
2. T003 comes before T006, T007 and T011, which import its types.
3. T004 comes before T007 and T011, which use its rule.
4. T005 and T006 come before T015, which imports them.
5. T007 comes before T012, T013 and T014. T008 and T009 come before T013. T010 and T011 come before T012. T012 comes before T016. T013 and T014 come before T015.
6. T015 and T016 come before T017, because every seam after them is seen red and green through the full runner. Inside them, the three commands of the one-time setup of T016 (write `server/.env.test`, `createdb post_it_test`, `pnpm run migrate:test`) come between the red and the green of T015: from T015 on, every run loads `server/.env.test` in the global setup of T014 and checks the test database, so T015 cannot be green while the file or the database is missing. T015 turns green, then the confirmations of T016 end this part.
7. T017 comes before T018, because the pool case reads `TEST_PG_DATABASE` through the mapping. T019 comes before T020 (the reason is in T019). T020 comes before T021.

### Order inside the other phases

- **Phase A2**: T023 and T024 can run together. T025 follows T023 (it uses `TResetTarget`). T026 can run beside T025. T027 follows T025 and T026. T028, T029 and T030 follow in that order (T029 uses `mintAccessToken`, T030 uses the client of T029). T031 and T032 come last.
- **Phase C**: T040 comes first; T041, T042, T043 and T044 follow it and can run together; T045 follows T044.
- **Phase F**: T058 comes first; T059, T060 and T061 follow it and can run together; T062 comes next; T063 follows T062; T064 to T070 can run together; T071, T072 and T073 follow in that order.
- **Phase G**: T076 to T079 can run together; T080 follows T076; T081 comes last.

### Parallel Opportunities

- All tasks marked [P] can run in parallel with the tasks of their own group, by one developer in any order or by several.
- Two tasks that change the same file never carry [P] at the same time (for example T076 and T080 both change `server/TESTING.md`).
- No task of one phase runs in parallel with a task of another phase.

---

## Parallel Example: Phase F, the largest

```bash
# First, alone:
Task T058: "Move the composite cursor codec to src/utilities/messageCursor.ts"

# Then launch together:
Task T059: "tests/unit/messageCursor.test.ts"
Task T060: "tests/unit/ssrfGuard.test.ts"
Task T061: "tests/unit/uploadValidation.test.ts"

# Then, alone, and the checkpoint after it:
Task T062: "tests/model/message.send.test.ts"
Task T063: "coverage checkpoint for src/models/message.ts"

# Then launch together:
Task T064: "tests/model/message.conversations.test.ts"
Task T065: "tests/model/message.history.test.ts"
Task T066: "tests/model/message.read.test.ts"
Task T067: "tests/model/message.delete.test.ts"
Task T068: "tests/model/message.requests.test.ts"
Task T069: "tests/model/message.blocks.test.ts"
Task T070: "tests/model/message.deletedUser.test.ts"

# Then, in order:
Task T071: "tests/api/message.api.test.ts"
Task T072: "tests/unit/extractHashtags.test.ts"
Task T073: "Gate F"
```

---

## Implementation Strategy

### MVP First (Phase A1 and Phase A2)

1. Complete Phase A1 (T001 to T022, in two commits: after T016 and after T021): the single command exists, its verdict fails closed, and the development database is out of reach.
2. Complete Phase A2 (T023 to T032): the first model test and the first API test run against the real database.
3. **STOP and VALIDATE**: the gate exits 0, quickstart 4.1 to 4.8 hold, and the constitution's testing gate is met for the first time. Nothing of the coverage backfill exists yet, and that is the intended state of the smallest deliverable.

### Incremental Delivery

4. Add Phase B → test independently → one risk area covered and committed.
5. Add Phase C → test independently → committed. The one behavior change of the spec ships here.
6. Add Phase D, then E, then F, each tested alone and committed alone (Phase F in three commits: after T061, after T070 and after T073).
7. Finish with Phase G: the baseline is enforced and the guide exists.

Each phase is one implementation session with a fresh context, and one commit, except the two largest: Phase A1 is two sessions and two commits (T001 to T016, then T017 to T022) and Phase F is three (T058 to T061, T062 to T070, then T071 to T073). A phase is committed before the next one starts, so that the fault checks of `quickstart.md` section 11 can be undone with `git restore`.

### Parallel Team Strategy

With several developers, a phase's [P] tasks can be split between them (the "Order inside the other phases" list above says which). The phases themselves stay sequential, and each ends with one gate and one commit (Phase A1 and Phase F have more: see "Incremental Delivery").

---

## Requirement Traceability

Task identifiers are those of this file. "Gate" names the quickstart section that shows the requirement.

| Requirement | Tasks | Gate |
|---|---|---|
| FR-001 single command | T001, T002, T005, T015, T016, T021, T033 | 4.1, 12.1 |
| FR-002 fail closed | T005, T015, T021 | 4.6, 12.2 |
| FR-003 ends on its own | T008, T013, T014, T020, T025, T030, T032 | 4.2, 4.7 |
| FR-004 coverage command | T002, T006, T015, T031, T074, T081 | 10.1 |
| FR-005 no retry, named failure | T005, T015, T021 | 4.6 |
| FR-006 `post_it_test` only | T004, T007, T011, T012, T016, T018, T021 | 3, 4.3, 4.4 |
| FR-007 pool guard, no shell trust | T004, T007, T013, T015, T017, T018, T021, T025 | 4.2, 4.3, 4.4 |
| FR-008 `test` migration environment | T010, T012, T016, T021 | 2, 4.2 |
| FR-009 preflight | T011, T012, T014, T021 | 4.3 |
| FR-010 self-sufficient, no `.env` | T007, T013, T016, T021, T076 | 2, 4.5 |
| FR-011 safety proven by tests | T004, T010, T018, T020, T021, T022, T025 | 4.2 |
| FR-012 truncation reset | T025, T027, T032 | 4.2 |
| FR-013 reference data kept | T025, T027, T032 | 4.2 |
| FR-014 other state isolated | T009, T013, T014, T032, T071, T073 | 4.7, 9 |
| FR-015 no outbound request | T008, T009, T032, T060, T071, T073 | 9 |
| FR-016 no concurrent database use | T005, T015, T024, T025, T032, T035, T050 | 4.2, 12.4 |
| FR-017 fixture factories | T023, T026, T028, T032 | 4.2 |
| FR-018 real SQL, no driver mocks | T027 and every model test file (T034, T035, T042 to T043, T048 to T051, T054, T062, T064 to T070) | Review at each gate |
| FR-019 ShareModel | T034 | 5 |
| FR-020 share counter triggers | T035, T039 | 5, fault 1 |
| FR-021 unified feed | T042, T046, T047 | 6, fault 2 |
| FR-022 LikeModel, BookmarkModel | T048, T049, T051 | 7 |
| FR-023 MessageModel | T062, T064 to T070, T073 | 9 |
| FR-024 `ON CONFLICT` | T034, T035, T048, T049, T050, T052 | 5, 7 |
| FR-025 error cause and mapping | T053, T054, T055, T056, T057 | 8, faults 3 and 4 |
| FR-026 application importable | T020, T021 | 4.2, 4.8 |
| FR-027 status and envelope | T029, T030, T036, T037, T044, T055, T071 | Review |
| FR-028 real authentication, CSRF | T026, T029, T030, T032, T036, T071 | 4.2 |
| FR-029 limiters off in test mode | T019, T021, T037, T076 | 4.2, 5 |
| FR-030 Shares API | T030, T036, T038 | 5 |
| FR-031 Messages API | T071, T073 | 9 |
| FR-032 idempotency | T037 | 5 |
| FR-033 in-process idempotency store | T008, T013, T015, T037 | 4.2, 4.7 |
| FR-034 pure utilities | T033, T041, T053, T059, T060, T061, T072 | 5, 6, 8, 9 |
| FR-035 no dependence on clock or zone | T013, T015, T026, T027, T034, T042, T043, T046, T065 | 4.4 |
| FR-036 time budget | T026, T032, T081 | 12.5 |
| FR-037 coverage baseline | T006, T031, T063, T074, T075, T081 | 10.1 |
| FR-038 ratchet | T006, T032, T063, T075, T076, T081 | 4.2, 10.2 |
| FR-039 code standards, none skipped | T001, T002, T003, T005, T015, T021, T023, T038, T078 and every gate task | 4.1, 4.6 |
| FR-040 test guide | T076, T077, T078, T081 | 10.3 |
| FR-041 deferred tasks closed | T034, T035, T036, T042, T044, T062, T064 to T071, T079, T081 and T030 of spec 011 by every gate | 5, 6, 9 |
| FR-042 seams only, one behavior change | T010, T017, T018, T019, T020, T040, T044, T045, T058, T080 | Review of the production table |
| FR-043 three hazards | T043 (a), T051 (b), T052 (b), T044, T045, T046, T047 (c) | 6, 7 |
| FR-044 not-yet-covered list | T076 | 10.1, 10.3 |
| FR-045 risk order | T038, T052, T056, T072 and the phase order, B to F | Every gate |
| SC-001 | T016, T021, T076, T081 | 13 |
| SC-002 | T021, T081 | 12.1, 12.2 |
| SC-003 | T012, T021, T081 | Section 3 |
| SC-004 | T025, T032, T081 | 12.1, 12.3, 12.4 |
| SC-005 | T015, T032, T081 | 12.5 |
| SC-006 | T006, T074, T075, T081 | 10.1, 10.2 |
| SC-007 | T033 to T037, T042, T048 to T051, T053 to T055, T059 to T072, T079, T081 | 5 to 9 |
| SC-008 | T022, T039, T047, T057, T081 | 11 |
| SC-009 | T006, T075, T076, T077, T081 | 10.2, 10.3 |

## Plan-Phase Mapping (`specs/014-testing/plan.md`)

| `plan.md` phase | Tasks of this file | Gate |
|---|---|---|
| Phase A1 | T001 to T022 | Gate A1 (T021), fault 5 (T022) |
| Phase A2 | T023 to T032 | Gate A2 (T032) |
| Phase B | T033 to T039 | Gate B (T038), fault 1 (T039) |
| Phase C | T040 to T047 | Gate C (T046), faults 2 and 6 (T047) |
| Phase D | T048 to T052 | Gate D (T052) |
| Phase E | T053 to T057 | Gate E (T056), faults 3 and 4 (T057) |
| Phase F | T058 to T073 | Gate F (T073) |
| Phase G | T074 to T081 | Gate G (T081) |

---

## Notes

- [P] tasks = different files, no dependency on an incomplete task.
- [Story] maps a task to the user story of `spec.md` it serves: US1 one command and one verdict, US2 isolation from the development database, US3 model tests on the real database, US4 API tests through the full request cycle, US5 unit tests for pure logic, US6 fast and deterministic, US7 a regression net that tightens.
- Each phase is gated on its own and committed on its own, in the commits of "Incremental Delivery": one per phase, two in Phase A1 and three in Phase F. A commit is proposed when its checks are green, the four commands always and the gate where the part ends in one: mark the tasks of that commit `[X]` in this file, propose one Conventional Commit message in the message style of the constitution that names the task range and 014, in the subject or in the first bullet, and wait for approval before committing. The fault check of a phase runs after its last commit, so its `[X]` lands in the commit of the next phase.
- The three commands that change the machine and not the repository deserve a word before they run: `createdb post_it_test` (a new empty database), the fault of T039 (a trigger disabled and enabled again on `post_it_test`), and the PostgreSQL stop of quickstart 4.3.
- Never, to make the gate pass: skip, mark todo or focus a test; lower a threshold; take a file out of a measured set; delete or weaken a test; mock `pg` in a model test. A shortfall is met with more tests (FR-038). Only the tech lead lowers a number, in a reviewed change to `spec.md` and `coverageSets.ts` together.
- A test file is never left outside the four projects. `unit` collects every `*.test.ts` under `tests/` that the other three do not, and `useTestDatabase()` refuses a file that runs outside `model` or `api`, so a database test is never left without a reset and never runs in parallel.
- The suite never contacts a real Redis, never makes an outbound request, and never opens a connection to a database whose name does not end in `_test`. Every query a test issues uses bound parameters; `COUNT(*)` appears in assertions only (Article VIII).
- The two pinned hazards (FR-043a, FR-043b) are recorded by clearly named tests and never asserted as correct. The observed behaviors O1 to O6 are neither depended on nor called correct; each test that works around one names it.
- The suite issues no DDL. The only hand-run schema change is fault 1, applied to the throwaway database and reverted in the same step.
- Stop at any checkpoint to validate the phase on its own.
- Avoid: vague tasks, two tasks changing one file at the same time, and starting a lower-risk area before the ones above it are committed.
