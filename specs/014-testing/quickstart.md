# Quickstart & Verification Guide: Server Automated Test Framework & Coverage Backfill

**Feature**: `014-testing` | **Date**: 2026-12-12 | **Spec**: [spec.md](./spec.md) | **Plan**: [plan.md](./plan.md)

This is what the implementer runs at the end of each phase of [plan.md](./plan.md), and what a reviewer repeats on the finished branch. Every scenario gives a command and the result to expect. None of it is code for the suite: the only source edits are the temporary ones in sections 4.6, 10.2 and 11, and each says how to undo it.

All commands run from `server/` unless a line says otherwise. Nothing here may touch the development database; section 3 is how that is shown.

## 1. Prerequisites

| Needed | Checked with | Not needed |
|---|---|---|
| Node 24 and pnpm | `node -v`, `pnpm -v` | Docker |
| PostgreSQL 15 or later, with `createdb` and `psql` | `psql --version` | A running Redis |
| A role that can create databases | | A started server |
| `server/.env` is optional for the suite (4.5) | | |

Stop `pnpm dev` while verifying. It uses the development database, and section 3 counts that database's transactions.

## 2. One-time setup (SC-001)

```bash
# 1. The test database
createdb post_it_test

# 2. Write server/.env.test with these variables and placeholders of your own
#    (the list is also in server/TESTING.md)
```

```env
NODE_ENV=test
TEST_PG_HOST=localhost
TEST_PG_PORT=5432
TEST_PG_USER=<your local role>
TEST_PG_PASSWORD=<your local password>
TEST_PG_DATABASE=post_it_test
PORT=4000
BASE_URL=http://localhost:
CLIENT_URL_DEV=http://localhost:5173
CLIENT_URL_PROD=http://localhost:4173
JWT_ACCESS_SECRET=<throwaway string>
JWT_REFRESH_SECRET=<throwaway string>
SALT_ROUNDS=4
PEPPER=<throwaway string>
ACCESS_TOKEN_EXPIRY=15m
REFRESH_TOKEN_EXPIRY=7d
```

Do not add `DM_STORAGE_DIR`: the run creates its own media folder (4.7).

```bash
# 3. Prepare the schema of the test database
pnpm run migrate:test

# 4. Confirm the file is ignored and the schema is complete
git check-ignore -v .env.test
psql -d post_it_test -Atc "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'"
psql -d post_it_test -Atc "SELECT count(*) FROM migrations"
ls migrations | grep -c -E '^[0-9]{14}-.*\.js$'
```

Expected:

- Step 3 ends with `post_it_test is ready (N migrations)`. Running it again ends with the same line.
- `git check-ignore -v .env.test` prints `.gitignore:6:.env*` followed by the file name, and `git status --short` never lists the file.
- The table count is 21 today: the 20 application tables and `migrations`.
- The `migrations` count equals the number of migration files, 15 today. The names in that table start with a slash, `/20240902133431-init`; that is how db-migrate writes them.

If step 3 refuses, it says why before it starts anything: a missing `.env.test`, a missing `TEST_PG_*` variable, a database name without `_test`, or a `DATABASE_URL` in the environment (12.6).

## 3. Showing that the development database was never touched (SC-003)

The count below is the number of transactions the development database has committed or rolled back since its statistics were last reset. It is read from the `postgres` database, so taking it does not add a transaction itself.

```bash
# <dev-db> is the value of PG_DATABASE in server/.env
psql -d postgres -Atc "SELECT xact_commit + xact_rollback, sessions FROM pg_stat_database WHERE datname = '<dev-db>'"
```

Take it before and after every scenario marked **[snapshot]** in this guide. The two numbers must be equal. Every path in this design that could reach the development database would run at least one statement there, and each statement is a transaction, so an unchanged count means none did. A connection that opened and ran nothing would not show in it; no such path exists.

The count rises by two a minute by itself: autovacuum sends a worker to every database once per minute, and it commits twice without writing a row. Take the two readings within a minute of each other. `sessions` is the number of connections the database has had; the worker is not a connection, so it must be equal as well, and any other change in either number is a failure.

For SC-003 the count must also be unchanged after every misconfiguration in 4.3 and 12.6.

## 4. Gate A: infrastructure, safety and the smoke path

Phase A1 of the plan is proven by 4.3 to 4.6, 4.8 and 12.6: nothing may touch a database until every safety rule holds. Phase A2 is proven by 4.1, 4.2, 4.7, 12.3 and 12.4.

### 4.1 The gate

```bash
pnpm run typecheck && pnpm exec tsc --noEmit -p tsconfig.json && pnpm run lint && pnpm run prettier:check && pnpm test
```

All five exit 0. The run ends with a `Test Files` line and a `Tests` line that count passes only: no `skipped`, no `todo`, and the process returns to the prompt by itself.

### 4.2 What the smoke path proves

`tests/setup/suite.test.ts` runs first, once, and needs no database:

| Test in `suite.test.ts` | Proves |
|---|---|
| the guard rejects a name without `_test` and accepts one with it | FR-011(a) |
| the pool module refuses such a name before it creates a pool | FR-007 |
| the `test` environment of `database.json` references `TEST_PG_*` only, five variables, no `url` | FR-011(b), FR-008 |
| importing `src/app.ts` opens no listener, starts no scheduled job, registers no process handler | FR-011(c), FR-003 |
| the reset refuses to truncate a database whose name lacks `_test` | FR-011(d) |
| the limiter is a pass-through in test mode | FR-029 |
| every file of the measured sets exists on disk | FR-038 |
| the reporter finds a skipped, a todo, a focused and an unfinished test in hand-built modules | FR-039 |
| the five `pg_*` values of `config.ts` equal the five `TEST_PG_*` values under `NODE_ENV=test` | FR-007 |
| the suite file runs in the `setup` project, before every other file | FR-011 |
| no file under `src/` or `tests/` ends in `.spec.ts`, and no test file is left under `src/` | FR-001, FR-002 |
| the module `src/database/redis.ts` resolves to the fake object itself | FR-033 |
| every model and API test file calls `useTestDatabase()`, and no other test file imports the pool | FR-016 |
| each layer holds at least one test file on disk (true from Gate B on) | FR-001 |

The last five rows are guards on the layout itself. A test file that no project collects would never run, and nothing in the output would say so, so `unit` collects every `*.test.ts` under `tests/` that the other three projects do not. These cases prove what the catch-all alone cannot: the project order, the file suffix, the fake, the database helper, and that no layer has lost all of its files.

`tests/model/reset.test.ts` then proves the reset on the real database: after it, every application table other than `roles`, `permissions` and `role_permissions` is empty, those three hold 5, 11 and 28 rows, and a row written before the reset is gone (FR-012, FR-013).

`tests/api/shares.api.test.ts` holds two smoke tests at this gate: a share request without credentials gets `401` with `{ message, error }`, and one with a minted token gets `200` with `{ success: true, data: { share_id, … } }`. That is the whole path: application, real authentication, CSRF helper, fixtures, database.

### 4.3 The run refuses before any test **[snapshot]**

Never use the development database's own name in this table. Every row below tests a guard, and a wrong guard would then reach the real database. `post_it_decoy` is a name that does not exist: the refusal depends only on the missing `_test` suffix, and if every guard failed, the run could only fail to connect.

Make one change at a time to `.env.test`, run `pnpm test`, then restore the file. Keep a copy first: `cp .env.test .env.test.bak`, and restore with `mv .env.test.bak .env.test`.

| Change | Expected |
|---|---|
| `TEST_PG_DATABASE=post_it_decoy` | Non-zero. Ends with `Set TEST_PG_DATABASE in server/.env.test to a database whose name ends in "_test".` |
| `TEST_PG_DATABASE=post_it_absent_test` | Non-zero. Ends with `fix: createdb post_it_test && pnpm run migrate:test` |
| Delete the `JWT_ACCESS_SECRET` line | Non-zero. Ends with `Add the missing variables to server/.env.test: JWT_ACCESS_SECRET. The list is in server/TESTING.md.` |
| `mv .env.test .env.test.aside` | Non-zero. Ends with `Create it with the variables listed in server/TESTING.md. It is not committed.` Restore with `mv .env.test.aside .env.test` |
| Stop PostgreSQL, run, start it again | Non-zero. Ends with `Start PostgreSQL, then run: pnpm run migrate:test` |

In every case the output shows that no test ran (`no tests`), and the development count of section 3 is unchanged.

The two remaining messages are produced on a scratch database, never by editing the bookkeeping of `post_it_test` (deleting rows there would make db-migrate apply a migration whose tables already exist):

```bash
createdb post_it_scratch_test
cp .env.test .env.test.bak
sed -i '' 's/^TEST_PG_DATABASE=.*/TEST_PG_DATABASE=post_it_scratch_test/' .env.test

pnpm test      # non-zero: ends with "fix: pnpm run migrate:test", because nothing is migrated yet
pnpm run migrate:test
pnpm test      # passes against the scratch database
psql -d post_it_scratch_test -c "INSERT INTO migrations (name, run_on) VALUES ('/29990101000000-not-a-real-migration', now())"
pnpm test      # non-zero: ends with "Rebuild it: dropdb post_it_test && createdb post_it_test && pnpm run migrate:test"

mv .env.test.bak .env.test
dropdb post_it_scratch_test
```

The last message is fixed text, so it names `post_it_test` even while the run looks at the scratch database.

### 4.4 The shell cannot change the verdict

```bash
NODE_ENV=development pnpm test
NODE_ENV=production TZ=Asia/Ho_Chi_Minh pnpm test
TZ=America/New_York pnpm test
PG_DATABASE=post_it_decoy PG_HOST=127.0.0.1 pnpm test
```

Each exits 0 with the same test counts as 4.1 **[snapshot for the last line]**. The command sets `NODE_ENV=test` itself (FR-007), reads `TEST_PG_*` only, and the three `TZ` values are the two time-zone settings FR-035 asks for and one more.

The database server's own zone is forced on every connection. To see that it cannot reach a test, change the default zone of the test database alone, run, and reset it. Set the one of `Asia/Ho_Chi_Minh` and `America/New_York` that the first line did not print, because a zone equal to the default changes nothing and the run would prove nothing:

```bash
psql -d post_it_test -Atc "SHOW timezone"      # the zone the test database has today
psql -d post_it_test -c "ALTER DATABASE post_it_test SET timezone TO '<the other zone>'"
psql -d post_it_test -Atc "SHOW timezone"      # <the other zone>
pnpm test                                       # exit 0, same counts
psql -d post_it_test -c "ALTER DATABASE post_it_test RESET timezone"
```

### 4.5 The suite passes without `server/.env` (FR-010)

```bash
mv .env .env.aside; pnpm test; code=$?; mv .env.aside .env; echo "exit=$code"
```

`exit=0`. The development server cannot start while the file is moved, which is why the line puts it back by itself.

### 4.6 Fail closed (FR-002, FR-039)

Create `tests/zz-temporary.test.ts` with one variant at a time. No project names the root of `tests/`: the file is collected by `unit`, the catch-all project, which the first row proves. A file under `src/` would fail for another reason: the suite setup tests name every test file left there.

```ts
import { describe, it, expect } from 'vitest';

describe('temporary', () => {
  it.skip('is skipped', () => {});
  it.todo('is todo');
});
```

| Variant | Expected from `pnpm test` |
|---|---|
| The file above | Non-zero. Three lines name the file: the module, which did not finish (`state: skipped`), and each test |
| `it.only('is focused', () => {})` | Non-zero. `[Vitest] Unexpected .only modifier. Remove it or pass --allowOnly argument to bypass this error` |
| `it('fails on purpose', () => { expect(1).toBe(2); })` | Non-zero. The output names the file, the test and the assertion, `expected 1 to be 2` |
| A test that calls `ctx.skip()` while running | Non-zero. The test is named |
| No temporary file, `pnpm test zz-nothing-here` | `No test files found, exiting with code 1` |
| The file renamed `zz-temporary.spec.ts` | Non-zero. A suite setup test names the file: only `*.test.ts` is collected |
| The file emptied down to `import pool from '../src/database/pool.js';` and one passing test | Non-zero. A suite setup test names the file: only a model or API test may import the pool |
| In `tests/helpers/setup.ts`, the `vi.mock` factory of the Redis module returns a copy of the fake client (`{ ...fakeClient }`) | Non-zero. The suite setup test that compares the Redis module with the fake object fails. Put the factory back |

Then delete the file: `rm tests/zz-temporary.test.ts`. `git status --short` shows nothing for it.

### 4.7 Nothing is left behind (FR-003, FR-014)

```bash
find storage -type f -exec shasum {} + | shasum     # before and after a run: same digest
ls -d "${TMPDIR:-/tmp}"/post-it-test-* 2>/dev/null | wc -l   # 0 after a run
psql -d postgres -Atc "SELECT count(*) FROM pg_stat_activity WHERE datname = 'post_it_test'"   # 0 after a run
```

### 4.8 Production start-up is unchanged (FR-026)

```bash
pnpm dev
curl -s "http://localhost:<PORT>/"      # Hello World!
```

The log shows `Server is running on <BASE_URL><PORT>`; the colon before the port is part of `BASE_URL`. Ctrl+C ends the process. This needs `server/.env`; lines about Redis are expected when it is not running.

## 5. Gate B: shares (Area 1 of FR-045)

1. The gate of 4.1 exits 0.
2. These files exist and every test in them ran:

| File | Proves |
|---|---|
| `tests/unit/pagination.test.ts` | FR-034: defaults, the limit-plus-one probe, `hasMore`, cursors at the page boundary |
| `tests/model/share.test.ts` | FR-019: repost, quote, duplicate, self-share `23514`, missing post `23503`, unshare, idempotent unshare, re-share, `isShared`, who-shared pages |
| `tests/model/share.counters.test.ts` | FR-020: 100 concurrent shares end at exactly 100; concurrent unshares end at exactly 0; never negative; a deleted sharer's posts and a deleted original |
| `tests/api/shares.api.test.ts` | FR-030, and the 100-request concurrency check of spec 011's T035 |
| `tests/api/idempotency.api.test.ts` | FR-032: replay, invalid key, the `GET` and `DELETE` guard on a small application, `409`, fail-open through each of the two switches; and 30 rapid requests with no `429` |

3. Fault 1 of section 11 fails this gate, and the gate passes again once the fault is reverted.

The tasks spec 011 left open are closed here: T013, T014, T016, T017, T018, T020, T021, T032 and T035. T032 was a curl check of the four endpoints against `specs/011-shares-reposts/contracts/shares-api.md`, and three of its shapes differ from what the server gives: the is-shared endpoint returns `isShared`, not `is_shared`, and the pagination fields are `hasMore`, `nextCursor` and `previousCursor`, not `has_more`, `next_cursor` and `previous_cursor`. Two of the other tasks describe a response the server does not give either: T014 expects `409` on a self-share and T018 expects `{ is_shared }`. The implementation answers `422` and `{ isShared }`, the tests follow the implementation (spec.md, O4), and that contract is a follow-up to correct.

## 6. Gate C: the unified feed (Area 2 of FR-045)

1. The gate of 4.1 exits 0.
2. These files exist and every test in them ran:

| File | Proves |
|---|---|
| `tests/unit/activityCursor.test.ts` | FR-034: lossless round trip, malformed input, millisecond precision |
| `tests/model/post.feed.test.ts` | FR-021: interleaving, item type, sharer attribution, per-viewer state, followed authors only, ten pages and more, items that share a timestamp, `index()` excludes shares |
| `tests/model/timestamps.pin.test.ts` | FR-043a: records the two observations and restores UTC |
| `tests/api/posts.feed.api.test.ts` | FR-043c: both malformed shapes answer `400`; absent, empty and valid cursors answer `200` |

3. Faults 2 and 6 of section 11 fail this gate.
4. `pnpm test` passes under the three `TZ` values of 4.4 (FR-035).

The tasks spec 011 left open are closed here: T026, T027, T028 and T033. T033 was a smoke check of the feed: `type` and `is_shared` on every item, and pagination across mixed items. `post.feed.test.ts` asserts them at the model layer and `posts.feed.api.test.ts` at the API layer.

## 7. Gate D: `ON CONFLICT` idempotency and counters (Area 3 of FR-045)

1. The gate of 4.1 exits 0.
2. These files exist and every test in them ran:

| File | Proves |
|---|---|
| `tests/model/like.test.ts`, `tests/model/bookmark.test.ts` | FR-022: add and remove, idempotency, counters after every toggle and under concurrent toggles, list pagination, `isLiked`, `isBookmarked` |
| `tests/model/onConflict.test.ts` | FR-024: shares, likes, bookmarks, blocks and conversation-state upserts, sequentially and concurrently |
| `tests/model/staleCounts.pin.test.ts` | FR-043b: records each stale count after a cascade delete |

3. The pin test's name says it records a known gap. It changes no production code.

## 8. Gate E: database errors at the HTTP boundary (Area 4 of FR-045)

1. The gate of 4.1 exits 0.
2. These files exist and every test in them ran:

| File | Proves |
|---|---|
| `tests/unit/pgError.test.ts` | FR-034: every mapping, the cause-chain walk, metadata extraction |
| `tests/model/errorPropagation.test.ts` | FR-025: a database error leaves the model with the original error as its `cause` |
| `tests/api/error.api.test.ts` | FR-025: both producers, mapped, transient and unmapped codes, no database detail in any body |

3. Faults 3 and 4 of section 11 fail this gate.

## 9. Gate F: Direct Messages (Area 5 of FR-045)

1. The gate of 4.1 exits 0.
2. These files exist and every test in them ran:

| File | Proves |
|---|---|
| `tests/unit/messageCursor.test.ts` | FR-034: round trip, malformed input, microsecond precision |
| `tests/unit/ssrfGuard.test.ts` | FR-034: every blocked range, public addresses, unparseable input, zone IDs |
| `tests/unit/uploadValidation.test.ts` | FR-034: folders, traversal, magic bytes, spoofed images |
| `tests/unit/extractHashtags.test.ts` | FR-034: the one utility that belongs to no risk area |
| `tests/model/message.send.test.ts`, `message.conversations.test.ts`, `message.history.test.ts`, `message.read.test.ts`, `message.delete.test.ts`, `message.requests.test.ts`, `message.blocks.test.ts`, `message.deletedUser.test.ts` | FR-023 |
| `tests/api/message.api.test.ts` | FR-031 |

3. No outbound request (FR-015): turn the computer's network off, run `pnpm test tests/api/message.api.test.ts`, then turn it back on. Exit 0.
4. The digest of `server/storage` in 4.7 is unchanged (FR-014).

The manual gate checks spec 012 left are closed here: T027, T035 and T039, and the account-deletion check. T040 is a benchmark and stays manual.

## 10. Gate G: thresholds and documentation

### 10.1 The baseline (FR-004, FR-037, SC-006)

```bash
pnpm run test:coverage
```

Exit 0. In the report, each of these files is at or above its number on all four of lines, statements, functions and branches:

| Baseline | Files |
|---|---|
| 90 | `src/utilities/pagination.ts`, `extractHashtags.ts`, `pgError.ts`, `uploadValidation.ts` |
| 80 | `src/models/share.ts`, `like.ts`, `bookmark.ts`, `message.ts` |
| 70 | `src/controllers/shares.controller.ts`, `message.controller.ts` |

Every other file under `src/` is also in the report, at whatever it measures, with no threshold (FR-044).

### 10.2 A shortfall fails the check (SC-006) and the ratchet holds (FR-038, SC-009)

Change the models baseline in `tests/helpers/coverageSets.ts` from `80` to `100` and run `pnpm run test:coverage`. Non-zero, with one line per file and measure that falls short, for example:

```text
Coverage for branches (72.1%) does not meet "src/models/{share,like,bookmark,message}.ts" threshold (100%) for src/models/message.ts
```

Restore `80`. Then confirm that the committed history of that file only ever raised a number or added a file:

```bash
git log -p -- tests/helpers/coverageSets.ts
```

### 10.3 Documentation (FR-040, SC-009)

| Where | Must contain |
|---|---|
| `server/TESTING.md` | Prerequisites; the one-time setup with the exact command; how to run the suite and the coverage check; how to write a test in each layer, the catch-all project included; the ratchet rule, and that only the tech lead lowers a number; the features not yet covered (FR-044) and the files tested without a threshold; the rule that no deployed environment runs with `NODE_ENV=test`; the variables of `.env.test`, placeholders only |
| `README.md`, pre-commit checklist | `pnpm test` and `pnpm run test:coverage` |
| `AGENTS.md`, Commands | `pnpm test`, with the same meaning |
| `specs/011-shares-reposts/tasks.md`, `specs/012-direct-messages/tasks.md` | One closing note that names the tests which replaced each deferred task |

## 11. Faults: the suite catches real regressions (SC-008)

Run this after the phase is committed, so that `git restore <file>` undoes a fault and nothing else. For each fault: apply it, run `pnpm test`, expect non-zero with the named files in the failure list, revert it, run again, expect 0.

| # | Fault | Apply | Fails | Revert |
|---|---|---|---|---|
| 1 | The share counter is no longer raised | `psql -d post_it_test -c "ALTER TABLE shares DISABLE TRIGGER trg_maintain_share_count_on_insert"` | `tests/model/share.counters.test.ts`, `tests/model/share.test.ts` | `… ENABLE TRIGGER trg_maintain_share_count_on_insert` |
| 2 | The feed loses its tie-breaker | In `PostModel.feed()` in `src/models/post.ts`, delete the `OR` branch that compares the post id when two timestamps are equal | `tests/model/post.feed.test.ts`, on the cases that share a timestamp | `git restore src/models/post.ts` |
| 3 | Classification stops walking the cause chain | In `src/utilities/pgError.ts`, make the function that walks `cause` return the error it was given | `tests/unit/pgError.test.ts`, `tests/api/error.api.test.ts` | `git restore src/utilities/pgError.ts` |
| 4 | A status mapping changes | In the same file, map `23503` to `404` instead of `400` | `tests/unit/pgError.test.ts`, `tests/api/error.api.test.ts` | `git restore src/utilities/pgError.ts` |
| 5 | The pool stops checking the name | In `src/database/pool.ts`, delete the line that calls the guard | `tests/setup/suite.test.ts` | `git restore src/database/pool.ts` |
| 6 | The feed stops validating the cursor | In `src/routes/apis/posts.routes.ts`, remove `activityCursorValidator` from the `/feed` route | `tests/api/posts.feed.api.test.ts` | `git restore src/routes/apis/posts.routes.ts` |
| 7 | A project pattern stops matching its files | In `tests/helpers/runnerConfig.ts`, change the model pattern from `tests/model/**` to `tests/models/**` | Every model test file, `tests/model/reset.test.ts` first: `uses the database but runs in project "unit"`. The files were collected by the catch-all project instead, and `useTestDatabase()` refused each one | `git restore tests/helpers/runnerConfig.ts` |

A fault that the suite does not catch is a hole in the tests. Write the missing test before going on.

## 12. Repeated runs (SC-002, SC-003, SC-004, SC-005)

### 12.1 A passing suite passes ten times

```bash
for i in {1..10}; do pnpm test > "/tmp/post-it-run-$i.log" 2>&1; code=$?; grep -E "^\s+Tests " "/tmp/post-it-run-$i.log"; echo "run $i exit=$code"; done
```

Ten lines `exit=0`, and the `Tests` line is identical in all ten.

### 12.2 Each broken case fails ten times

With each temporary variant of 4.6 in place, and with `.env.test` renamed away for the broken-setup case:

```bash
for i in {1..10}; do pnpm test > /dev/null 2>&1; echo $?; done | sort | uniq -c
```

One line only, and it is `10 <non-zero>`. The cases are: one failing test, one skipped test, a broken setup, and no tests (`pnpm test zz-nothing-here`).

### 12.3 Every file passes alone

```bash
for f in $(git ls-files -co --exclude-standard -- ':(glob)tests/**/*.test.ts'); do pnpm test "$f" > /dev/null 2>&1 || echo "FAILED alone: $f"; done; echo "done"
```

Only `done` is printed.

### 12.4 Random order

```bash
pnpm test --sequence.shuffle --sequence.seed=1
pnpm test --sequence.shuffle --sequence.seed=2
pnpm test --sequence.shuffle --sequence.seed=3
pnpm test --sequence.shuffle
```

Each exits 0 with the counts of 12.1. The output shows `Running tests with seed "<n>"`. Shuffling changes the order of files inside a project and of tests inside a file; the projects keep their order, so no model file and no API file ever overlap.

### 12.5 Time budget (SC-005, FR-036)

```bash
time pnpm test
time pnpm test --project unit
```

The first is at most 60 seconds end to end, the second at most 5 seconds, on the reference machine: Node 24, local PostgreSQL, no Docker.

### 12.6 `pnpm run migrate:test` refuses **[snapshot]**

| Situation | Expected |
|---|---|
| `DATABASE_URL=postgres://127.0.0.1/post_it_decoy pnpm run migrate:test` | Non-zero before anything starts: `DATABASE_URL is set … Unset it and run the command again.` |
| `TEST_PG_DATABASE=post_it_decoy` in `.env.test` | Non-zero, same wording as 4.3 |
| `mv .env.test .env.test.aside`, run, restore | Non-zero: the file is missing |

The development count of section 3 is unchanged after each.

## 13. What counts as done

| Criterion | Shown by |
|---|---|
| SC-001 | Section 2 and 4.1 on a clean clone, with no server and no Redis started |
| SC-002 | 12.1 and 12.2 |
| SC-003 | Section 3 after every **[snapshot]** scenario |
| SC-004 | 12.1, 12.3, 12.4 |
| SC-005 | 12.5 |
| SC-006 | 10.1 and 10.2 |
| SC-007 | Sections 5 to 9, item 2 |
| SC-008 | Section 11 |
| SC-009 | 10.2 and 10.3 |
