# Data Model: Server Automated Test Framework & Coverage Backfill

**Feature**: 014-testing | **Date**: 2026-12-12 | **Spec**: [spec.md](./spec.md) | **Research**: [research.md](./research.md)

This feature adds no table and no migration (Article IV; FR-042). The data described here is what the suite itself creates and depends on: the run and its verdict, the rows fixtures write, the reference data the reset keeps, the fake idempotency store, the two cursor shapes, and the configuration records. Paths are relative to `server/` unless they start with `specs/`.

## 1. Entities

Taken from the Key Entities of [spec.md](./spec.md), with the fields this plan gives each one.

| Entity | Fields | Rules | Source |
|---|---|---|---|
| **Test run** | exit code (0 or non-zero), duration, list of offending tests | Exit code 0 only when every collected test executed and passed, at least one test executed, and no test was skipped, todo or focused (FR-002, FR-039) | US1, FR-001, FR-002 |
| **Test layer** | name, the files it collects, whether its files may run in parallel, whether a coverage threshold applies | Three layers plus the suite setup tests, which belong to no coverage group (FR-011) | Key Entities, FR-016 |
| **Test database** | name, host, port, user, password | Name ends in `_test`; built from the committed migrations; reset between tests | FR-006, FR-007, FR-012 |
| **Fixture** | table, generated values, overridden values, explicit timestamps | Satisfies every constraint; unique per instance; any field overridable | FR-017 |
| **Cursor** | encoded string; decoded shape | Round trip lossless; malformed input never crashes a request | FR-034, FR-043c |
| **Pin test** | the behavior it records, the hazard it belongs to | Named for the hazard; records, never approves; restores what it changed | FR-043a, FR-043b |
| **Known gap** | what is wrong, where, the follow-up | Not fixed here; no test depends on it or calls it correct | O1 to O6 |
| **Measured set** | layer, list of files | A file joins when tests for its behavior exist and never leaves to make the check pass | FR-037, FR-038 |
| **Coverage baseline** | layer, the four minimums | Utilities 90, models 80, controllers 70, on statements, functions, branches and lines; only rises | FR-037, FR-038 |

## 2. The test run and its verdict

A run moves through five states. Each later state is entered only if the previous one passed.

| State | What happens | If it fails |
|---|---|---|
| 1. Start | `vitest.config.ts` assigns `NODE_ENV=test` and `TZ=UTC` | Cannot fail |
| 2. Global setup | `.env.test` is loaded and checked (FR-007, FR-010); the temporary media folder is created; the preflight runs (FR-009) | Exit non-zero, the message ends with the command that prepares the database, and no test is loaded (FR-009) |
| 3. Projects, in order | `setup` (group 0), `unit` (1, the catch-all: every `*.test.ts` under `tests/` that the other three do not collect), `model` (2), `api` (3) | A failing test is recorded with its name, file and assertion (FR-005). `useTestDatabase()` refuses a file that runs outside `model` or `api`, before it resets anything |
| 4. Report | Every test is checked: executed, and not skipped, todo or focused | `process.exitCode = 1`, each offending test named (FR-039) |
| 5. Teardown | Each test file has already ended its pool; the global teardown removes the media folder | The process exits on its own (FR-003) |

The verdict is non-zero when any of these holds: a test failed; the run was interrupted; zero tests executed; a test was skipped, marked todo or focused; the global setup threw. A test file that no project collects cannot exist: `unit` collects every `*.test.ts` under `tests/` that the other three projects do not (V19). A threshold failure makes only the coverage command non-zero (`pnpm test` does not collect coverage, FR-004).

## 3. The rows fixtures write

`tests/helpers/fixtures.ts` defines one factory and one inserter per row. The table lists what the factory sets; every other column takes its database default, and any field can be overridden. The type column marks the two time types the feed mixes (FR-043a).

| Factory and inserter | Table | Columns the factory sets | Type notes and constraints |
|---|---|---|---|
| `makeUser`, `createUser`, `createUsers(n)` | `users` | `user_name`, `email`, `password`, `first_name`, `last_name` | `user_name` and `email` are unique and not null; `password` is not null and is one shared bcrypt hash. `created_at` and `updated_at` are `timestamp` |
| `makePost`, `createPost`, `createPosts(n)` | `posts` | `user_id`, `description`, `updated_at` | `description` is at most 500 characters; `updated_at` is `timestamp` and is the feed's ordering key, so it is always explicit. `number_of_likes`, `number_of_comments`, `number_of_shares` and `number_of_bookmarks` start at 0 |
| `makeComment`, `createComment` | `comments` | `post_id`, `user_id`, `content`, `created_at` | `content` is not null; `created_at` is `timestamptz` |
| `makeShare`, `createShare` | `shares` | `user_id`, `original_post_id`, `commentary`, `created_at` | One row per user and post; a user cannot share their own post (`trg_check_self_share`, SQLSTATE `23514`); `created_at` is `timestamptz`. Both counter triggers fire for any writer, a fixture's included (`20260622095316-shares-up.sql:56-59`, `:72-75`) |
| `makeFollow`, `createFollow` | `follows` | `user_id_following`, `user_id_followed`, `created_on` | Unique pair; no self-follow (`chk_no_self_follow`); `created_on` is `timestamp` |
| `makeMessage`, `createMessage` | `messages` | `sender_id`, `recipient_id`, `content`, `created_at` | `conversation_key` is filled with `buildConversationKey(sender, recipient)`; `content` is 1 to 2000 characters; `sender_id` must differ from `recipient_id` (`chk_messages_no_self`); `created_at` is `timestamptz` |
| `makeConversationState`, `createConversationState` | `conversation_user_state` | `user_id`, `conversation_key`, `other_user_id`, `inbox_status`, `unread_count`, `last_visible_message_id`, `last_visible_message_at` | Key is user and conversation; `inbox_status` is `inbox` or `request`; `unread_count` is 0 or more |
| `makeBlock`, `createBlock` | `user_blocks` | `blocker_id`, `blocked_id` | Key is the pair; no self-block (`chk_user_blocks_no_self`) |
| `makeLike`, `createLike`, `makeBookmark`, `createBookmark` | `likes`, `bookmarks` | `user_id`, `post_id`, `created_at` | Unique pair in each. No trigger keeps `number_of_likes` or `number_of_bookmarks`, so a fixture that needs a correct counter creates the row through `like_model.like` or `bookmark_model.toggle` |

Rules every factory follows (FR-017, FR-035):

- **Unique by construction.** A per-process counter and random hex are part of each `user_name` and `email`; the domain is always `example.com`.
- **Explicit time.** `at(minutes)` returns an instant on the base `2026-01-01T00:00:00.000Z`. A time field accepts a `Date` or a string, and a string passes through unmodified, which is how microseconds are written.
- **Feed timestamps.** Two feed items carry instants that are exactly equal or at least one millisecond apart (O5, FR-021).
- **List timestamps.** Who-shared, likes and bookmark lists carry distinct instants (O2).
- **No counter drift.** Only `shares` has counter triggers, and they fire for any writer. The like, bookmark and comment counters are kept by application code, so where a test asserts one of those, the rows behind it are created by the model that maintains it.

## 4. Reference data the reset preserves

`resetDatabase` truncates every base table of the public schema except these four.

| Table | Rows after the committed migrations | Why it is kept |
|---|---|---|
| `roles` | 5: `user`, `moderator`, `admin`, `super_admin`, `banned` | Seeded by `20260428153149-core-rbac-dictionary-up.sql:52-58`; system roles cannot be deleted (`trg_prevent_system_role_deletion`) |
| `permissions` | 11 | Seeded by `20260428153149-core-rbac-dictionary-up.sql:61-72` and `20260430150959-audit-log-up.sql:41-43` |
| `role_permissions` | 28: 2 for `user`, 6 for `moderator`, 9 for `admin`, 11 for `super_admin` | Seeded by `20260428153149-core-rbac-dictionary-up.sql:77-100` and `20260430150959-audit-log-up.sql:45-55` |
| `migrations` | one row per applied migration, named `/20240902133431-init` and so on | db-migrate's own table; the preflight compares it with the committed files (FR-009) |

The counts are an independent source of truth: they are counted from the migration SQL, and a test asserts them after a reset (FR-013). A migration that seeds another row makes that test fail by name.

## 5. The in-process idempotency store

`tests/helpers/fakes/redis.ts` holds a `Map` from key to `{ value, expiresAt }`.

**Key.** `idem:<userId>:<METHOD>:<routePath>:<key>`, as the middleware builds it (`src/middlewares/idempotency.ts:64-65`). `routePath` is the route pattern, not the concrete path: `/api/shares/:post_id`.

**States of one key.**

| From | Event | To |
|---|---|---|
| absent | `SET key PENDING EX 86400 NX` succeeds | claimed (`PENDING`) |
| absent | the same `SET` finds the key held | stays as it is; the middleware reads the value |
| claimed (`PENDING`) | the response was sent with a status below 500 | cached, as a record of `{ statusCode, body, contentType }` |
| cached | a replay arrives | unchanged; the stored response is returned |
| claimed | a second request arrives while the claim is held | unchanged; the request gets `409` |
| any | the store is unavailable | unchanged; the middleware calls `next()` and nothing is cached |

`reset()` empties the map and restores both switches; it runs before every test. The switches are separate because the middleware fails open in two places and checks its flag before its `try`: `setConnected(false)` only drops `isRedisConnected` (the branch at `idempotency.ts:53-62`), and `setAvailable(false)` only makes every command reject (the catch at `:137-146`). One switch doing both could never reach the second place. `holdKey(...)` writes a `PENDING` value, which is how the 409 case is produced without timing.

## 6. The two cursor shapes

| Cursor | Encoded form | Decoded form | On malformed input |
|---|---|---|---|
| Activity cursor (feed, profile timeline) | base64 of `<instant in ISO 8601, milliseconds>|<activity id>` | `{ at: string, id: string }`, or `null` when there is no separator | Never throws. The validator turns `null`, or an `at` that is not a valid date, into `400` (FR-043c); an absent or empty cursor means the first page |
| Composite cursor (Direct Messages) | base64url of JSON `{ "ts": "<instant with microseconds>", "id": "<id>" }` | `{ ts: string, id: string }` | Throws `AppError('Invalid pagination cursor', 400)`: not JSON, not an object, a missing or non-string field, an empty field, or a `ts` that `Date.parse` rejects |

Both move out of the models into `src/utilities/activityCursor.ts` and `src/utilities/messageCursor.ts` without a change of behavior (FR-042).

## 7. Configuration records

**`server/.env.test`** (local, ignored by `.gitignore:6`, never committed). FR-010.

| Variable | Value in the test file | Read at |
|---|---|---|
| `NODE_ENV` | `test` | `src/configs/config.ts:11` |
| `TEST_PG_HOST`, `TEST_PG_PORT`, `TEST_PG_USER`, `TEST_PG_PASSWORD`, `TEST_PG_DATABASE` | the local PostgreSQL connection; the database name ends in `_test` | `config.ts` in test mode, `database.json` `test`, the preflight |
| `PORT`, `BASE_URL`, `CLIENT_URL_DEV`, `CLIENT_URL_PROD` | placeholders | `config.ts:7-10` |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | throwaway random strings | `config.ts:24-25` |
| `SALT_ROUNDS`, `PEPPER` | `4` and a throwaway string | `config.ts:28-29` |
| `ACCESS_TOKEN_EXPIRY`, `REFRESH_TOKEN_EXPIRY` | `15m`, `7d` | `config.ts:32-33` |

The test guide lists these with placeholders only. `DM_STORAGE_DIR` is deliberately absent: the global setup sets it to a per-run temporary folder.

**`server/database.json`.** Two environments that share no variable.

| Environment | Variables |
|---|---|
| `dev` (unchanged) | `PG_PORT`, `PG_HOST`, `PG_USER`, `PG_PASSWORD`, `PG_DATABASE` |
| `test` (new) | `TEST_PG_PORT`, `TEST_PG_HOST`, `TEST_PG_USER`, `TEST_PG_PASSWORD`, `TEST_PG_DATABASE` |

Neither environment defines a `url`. `tests/helpers/migrateTestDatabase.ts` refuses to run while `DATABASE_URL` is set, because db-migrate applies that variable over every environment of this file (`node_modules/db-migrate/lib/config.js:136-141`); it otherwise belongs to no environment.

**Vitest projects** (`server/vitest.config.ts`, whose `test` object is exported from `tests/helpers/runnerConfig.ts`).

| Project | Files | Files in parallel | `sequence.groupOrder` | Coverage |
|---|---|---|---|---|
| `setup` | `tests/setup/suite.test.ts` | one file | 0 | none |
| `unit` | every `tests/**/*.test.ts` that the other three do not collect | yes | 1 | utilities measured set |
| `model` | `tests/model/**/*.test.ts` | no | 2 | models measured set |
| `api` | `tests/api/**/*.test.ts` | no | 3 | controllers measured set |

The three patterns are written once. `model` and `api` use theirs as `include`; `unit` has `include: ['tests/**/*.test.ts']` and `exclude: [...configDefaults.exclude, <the three patterns>]`, so every `*.test.ts` under `tests/` belongs to exactly one project.

**Measured sets** (`tests/helpers/coverageSets.ts`, FR-037).

| Layer | Files | Baseline, each of statements, functions, branches and lines, per file |
|---|---|---|
| utilities | `src/utilities/pagination.ts`, `extractHashtags.ts`, `pgError.ts`, `uploadValidation.ts` | 90 |
| models | `src/models/share.ts`, `like.ts`, `bookmark.ts`, `message.ts` | 80 |
| controllers | `src/controllers/shares.controller.ts`, `message.controller.ts` | 70 |

## 8. Invariants

1. A database connection in a test run is opened only to a database whose name ends in `_test` (FR-006, FR-007, FR-012).
2. After `resetDatabase` succeeds, every base table of the public schema is empty except the four of section 4, which hold their migration-defined rows (FR-012, FR-013).
3. Every connection the application pool opens during a test has `TimeZone` set to `UTC`, and the Node process is in `UTC`, except inside the one pin test of FR-043a (FR-035).
4. A model or API test sees no row written by another test (FR-012, FR-016).
5. The suite opens no connection to Redis and makes no outbound request (FR-015, FR-033).
6. Nothing a test writes lands outside the test database and the per-run temporary folder (FR-014).
7. A run ends with no open pool, listener, server socket, timer or file handle (FR-003).
8. Every test file under `tests/` belongs to exactly one project, and a file that uses the database runs in `model` or `api`; in any other project the run fails before that file resets anything (FR-016).
