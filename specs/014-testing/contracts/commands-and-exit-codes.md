# Contracts: Commands, Exit Codes and Messages

**Feature**: 014-testing | **Date**: 2026-12-12 | **Spec**: [spec.md](../spec.md)

All commands run from `server/`, because the repository has no root workspace. The test guide is `server/TESTING.md`.

## 1. Commands added to `server/package.json`

| Command | Runs | Purpose |
|---|---|---|
| `pnpm test` | `vitest run` | The single command. One pass over unit, model and API tests, in that order after the suite setup tests. The merge gate of the constitution |
| `pnpm run test:coverage` | `vitest run --coverage` | The same run, plus the coverage report and the thresholds |
| `pnpm run test:watch` | `vitest` | Watch mode, for writing one test |
| `pnpm run typecheck` | `tsc --noEmit -p tsconfig.test.json` | Type-checks `src/`, `tests/` and `vitest.config.ts` under the strict configuration; `tsconfig.test.json` extends `tsconfig.json` |
| `pnpm run migrate:test` | `tsx tests/helpers/migrateTestDatabase.ts` | Prepares `post_it_test`. The only command that migrates the test database |

`pnpm test <filter>` and `pnpm run test:watch` are for development. A filtered run is not the gate. No `--` before the arguments: pnpm 12 passes it to the script, and Vitest then drops everything after it and runs every test. The `lint`, `prettier` and `prettier:check` scripts are unchanged except that their patterns, and the `files` pattern of `eslint.config.js`, also cover `tests/**/*.ts` and `vitest.config.ts`.

## 2. Exit codes

| Situation | `pnpm test` | `pnpm run test:coverage` | `pnpm run typecheck` | `pnpm run migrate:test` |
|---|---|---|---|---|
| Every test executed and passed, at least one test ran | 0 | 0 when every measured file meets its baseline on all four measures | 0 | 0 when the database is migrated and ready |
| A test failed | non-zero; the output names the test, its file and the assertion | same | | |
| Zero tests ran, or no file matched | non-zero | non-zero | | |
| A test is skipped, marked todo or focused, or a file did not finish | non-zero; the output lists each one | non-zero | | |
| The run could not start (section 4) | non-zero; the message names the cause and the fix | non-zero | | non-zero |
| A measured file is below its baseline | not applicable: `pnpm test` collects no coverage | non-zero; one line per missed measure | | |
| A measured file is missing from disk | non-zero: the suite setup tests fail and name the file | non-zero | | |
| A test file breaks a layout rule: a `.spec.ts` suffix, a database test outside the two sequential projects, or a layer with no test file left | non-zero: the suite setup tests name the file or the layer | non-zero | | |
| The compiler reports an error | | | non-zero | |
| `db-migrate` failed, or the preflight failed afterwards | | | | non-zero |

A threshold line reads, for example: `Coverage for branches (72.1%) does not meet "src/models/{share,like,bookmark,message}.ts" threshold (80%) for src/models/message.ts`. It names the measured set, the measure, the value, the baseline and the file (FR-004).

## 3. Phase gate

Every phase of [plan.md](../plan.md) ends with the same four commands, run from `server/`:

```bash
pnpm run typecheck && pnpm run lint && pnpm run prettier:check && pnpm test
```

The phase passes only when all four exit 0, and when the checks listed for that phase in [quickstart.md](../quickstart.md) give the expected results.

## 4. Messages when a run cannot start

The global setup prints one block and the run exits non-zero before any test is loaded. `fix` is the exact command.

| Cause | Message ends with |
|---|---|
| `server/.env.test` is missing | `Create it with the variables listed in server/TESTING.md. It is not committed.` |
| `NODE_ENV` is not `test` | `Run the suite with "pnpm test"; it sets NODE_ENV=test itself.` |
| A required variable is missing | `Add the missing variables to server/.env.test: <names>. The list is in server/TESTING.md.` |
| The database name does not end in `_test` | `Set TEST_PG_DATABASE in server/.env.test to a database whose name ends in "_test".` |
| The database does not exist | `fix: createdb post_it_test && pnpm run migrate:test` |
| PostgreSQL cannot be reached | `Start PostgreSQL, then run: pnpm run migrate:test` |
| The `migrations` table does not exist, or migrations are missing | `fix: pnpm run migrate:test` |
| The database holds migrations this checkout does not have | `Rebuild it: dropdb post_it_test && createdb post_it_test && pnpm run migrate:test` |

`pnpm run migrate:test` refuses before it starts db-migrate, with the same wording, when `.env.test` is missing, a `TEST_PG_*` variable is missing, or the database name does not end in `_test`. It never reads `PG_*`. It also refuses, in the same place, when `DATABASE_URL` is set:

```text
DATABASE_URL is set (in the shell, or in server/.env).
db-migrate gives it priority over database.json and would migrate that database instead of the one database.json names.
Unset it and run the command again.
```

The reason is in research.md, finding N6: db-migrate applies that variable to every environment of `database.json`, `-e test` included.

## 5. One-time setup the guide documents

```bash
createdb post_it_test
# create server/.env.test with the variables of server/TESTING.md
cd server && pnpm run migrate:test
```

`createdb` uses the local PostgreSQL defaults. The second step is a file the developer writes; the repository commits no example of it (FR-010). `pnpm run migrate:test` is the only command that touches the schema of the test database, and it goes through the `test` environment of `database.json`, which reads `TEST_PG_*` only (FR-008). It ends with `post_it_test is ready (N migrations)`, and running it again ends the same way, because db-migrate then has nothing to apply.

## 6. What the suite needs and does not need

| Needs | Does not need |
|---|---|
| PostgreSQL with the database `post_it_test` migrated from the committed migrations | A running Redis: limiters are off and the idempotency store is an in-process fake (FR-029, FR-033) |
| `server/.env.test` | `server/.env`: the suite passes with it absent (FR-010) |
| Node 24 (the reference machine's version; the budgets of FR-036 are stated for it) | Docker |
| | A started server: supertest drives the application object (FR-026) |
