# Contracts: Test Support Modules

**Feature**: 014-testing | **Date**: 2026-12-12 | **Spec**: [spec.md](../spec.md) | **Research**: [research.md](../research.md)

These are the interfaces the suite is built on and the only ones new tests should call. Each lists its signature and what it promises; bodies belong to the implementation. Paths are relative to `server/`.

## 1. Conventions

- Test code imports `describe`, `it`, `expect`, `vi` and the hooks from `vitest` explicitly. No `globals` option is set.
- A shared type used by two or more test modules lives in `tests/helpers/types.ts` with the project's `T` prefix, so production `src/types/` stays free of test code. A type used by one file stays local to it. The shared types today are `TTestDatabaseSettings`, `TPreflightProblem`, `TCoverageLayer` and `TMeasuredSet`.
- No `any`. Unused parameters take a leading underscore.
- Every value a test sends to PostgreSQL is a bound parameter. The only identifiers composed into SQL are names written in the test code, or names read from the catalog and quoted (FR-039).
- The application's models are driven through the singletons in `src/controllers/factory.ts`, the same objects the controllers use.

## 2. Production modules the suite adds or changes

| Module                                                | Export                                                                                                                                           | Promise                                                                                                                                                                                        |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/app.ts` (new)                                    | `export default app: Application`                                                                                                                | The Express application with every middleware and route. Importing it opens no listener, starts no scheduled job and registers no process handler (FR-003, FR-026)                             |
| `src/utilities/testDatabase.ts` (new)                 | `TEST_DATABASE_SUFFIX`, `isTestDatabaseName(name: unknown): name is string`, `assertTestDatabaseName(name: unknown): string`                     | The assertion returns the name when it ends in `_test` and otherwise throws an `Error` naming the rejected database                                                                            |
| `src/configs/config.ts` (changed)                     | unchanged shape: `pg_port`, `pg_host`, `pg_user`, `pg_password`, `pg_database`                                                                   | In test mode these come from `TEST_PG_*`; in every other mode from `PG_*`, as today                                                                                                            |
| `src/database/pool.ts` (changed)                      | `export default pool`, unchanged                                                                                                                 | In test mode the module throws before `new Pool` unless the database name ends in `_test` (FR-007)                                                                                             |
| `src/middlewares/rateLimiter.ts` (changed)            | the six limiters, unchanged names                                                                                                                | In test mode each is a pass-through middleware that calls `next()` and touches neither the request nor the response (FR-029). Elsewhere each is the same `express-rate-limit` handler as today |
| `src/utilities/activityCursor.ts` (new)               | `encodeActivityCursor(activityAt: Date, activityId: string): string`, `decodeActivityCursor(cursor: string): { at: string; id: string } \| null` | Moved verbatim from `src/models/post.ts:18-32`; behavior unchanged (FR-042)                                                                                                                    |
| `src/utilities/messageCursor.ts` (new)                | `TCompositeCursor`, `encodeCompositeCursor(ts: string, id: string): string`, `decodeCompositeCursor(rawCursor: string): TCompositeCursor`        | Moved verbatim from `src/models/message.ts:24-57`; the decoder throws `AppError('Invalid pagination cursor', 400)` on malformed input                                                          |
| `src/middlewares/validations/activityCursor.ts` (new) | `activityCursorValidator: ValidationChain[]`                                                                                                     | Accepts an absent or empty `cursor`. Otherwise adds one `400` error on the path `cursor` when the cursor does not decode or its timestamp is not a valid date (FR-043c)                        |
| `server/database.json` (changed)                      | a `test` environment                                                                                                                             | Reads the five `TEST_PG_*` variables and no other                                                                                                                                              |

## 3. Environment: `tests/helpers/env.ts`

```ts
import type { TTestDatabaseSettings } from "./types.js";

export const TEST_ENV_FILE: string; // '.env.test'
export const TEST_DATABASE_VARIABLES: readonly string[]; // the five TEST_PG_*
export const TEST_APPLICATION_VARIABLES: readonly string[]; // the ten of FR-010
export function loadTestEnvironment(): TTestDatabaseSettings;
```

**Promise.** Idempotent. It loads `.env.test` with `override: true`, then throws an `Error` whose message says what to do when: the file is missing; `NODE_ENV` is not `test`; a required variable is missing (all missing names are listed); or the database name lacks the suffix. It is called before any application module is imported, so a variable can only pass by coming from `.env.test` or the shell.

## 4. Preflight: `tests/helpers/preflight.ts`

```ts
import type { TPreflightProblem, TTestDatabaseSettings } from "./types.js";

export class PreflightError extends Error {}

export function listCommittedMigrations(migrationsDir: string): string[];
export function checkTestDatabase(
  settings: TTestDatabaseSettings,
): Promise<void>;
```

**Promise.** `checkTestDatabase` opens one short-lived connection with its own `pg.Client` built from `settings`, after asserting the `_test` suffix. In order, it checks that the connection opens and that the `migrations` table holds exactly the names `listCommittedMigrations` returns. It closes the connection in every case. On any failure it throws `PreflightError` with a `TPreflightProblem`; it never creates, migrates or repairs anything (FR-009). The exact messages are in [commands-and-exit-codes.md](./commands-and-exit-codes.md).

## 5. Database: `tests/helpers/db.ts`

```ts
export type TResetTarget = Pick<Pool, "query"> & {
  options: { database?: string };
};

export const TEST_DATABASE_TIME_ZONE: "UTC";
export function useTestDatabase(): void;
export function resetDatabase(target?: TResetTarget): Promise<void>;
export function queryOne<T extends QueryResultRow>(
  sql: string,
  params?: unknown[],
): Promise<T | null>;
export function queryRows<T extends QueryResultRow>(
  sql: string,
  params?: unknown[],
): Promise<T[]>;
export function withDatabaseTimeZone<T>(
  zone: string,
  fn: () => Promise<T>,
): Promise<T>;
```

| Function                         | Promise                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `useTestDatabase()`              | Called once at the top of a model or API test file. Its `beforeEach` first refuses a file that runs in any project other than `model` or `api`: it reads `context.task.file.projectName` and throws, naming the file, before it resets anything. It then registers `beforeEach` → `resetDatabase()` and `afterAll` → `pool.end()`, and attaches the listener that sets `TimeZone` to `UTC` on every connection the pool opens. It is the only way a test file acquires a database |
| `resetDatabase(target)`          | Asserts the suffix on `target.options.database`, whatever the environment says, before issuing any query (FR-012). Then truncates every base table of the public schema except `roles`, `permissions`, `role_permissions` and `migrations`, with `RESTART IDENTITY CASCADE`. Refuses an empty table list                                                                                                                                                                          |
| `queryOne`, `queryRows`          | Typed wrappers over `pool.query` for reading state a test asserts on                                                                                                                                                                                                                                                                                                                                                                                                              |
| `withDatabaseTimeZone(zone, fn)` | Only the pin test of FR-043a calls it. Every connection the pool opens while `fn` runs uses `zone`; connections that already exist are held aside; afterwards the zone is `UTC` again and every connection opened with `zone` is destroyed                                                                                                                                                                                                                                        |

## 6. Fixtures and tokens: `tests/helpers/fixtures.ts`

```ts
export const T0: Date; // 2026-01-01T00:00:00.000Z
export function at(minutes: number): Date;

export function makeUser(overrides?: Partial<TUserRow>): TUserRow;
export function createUser(overrides?: Partial<TUserRow>): Promise<TUserRow>;
export function createUsers(
  count: number,
  overrides?: Partial<TUserRow>,
): Promise<TUserRow[]>;

export function makePost(overrides?: Partial<TPostRow>): TPostRow;
export function createPost(overrides?: Partial<TPostRow>): Promise<TPostRow>;
export function createPosts(
  count: number,
  overrides?: Partial<TPostRow>,
): Promise<TPostRow[]>;

export function makeComment(overrides?: Partial<TCommentRow>): TCommentRow;
export function createComment(
  overrides?: Partial<TCommentRow>,
): Promise<TCommentRow>;
export function makeShare(overrides?: Partial<TShareRow>): TShareRow;
export function createShare(overrides?: Partial<TShareRow>): Promise<TShareRow>;
export function makeFollow(overrides?: Partial<TFollowRow>): TFollowRow;
export function createFollow(
  overrides?: Partial<TFollowRow>,
): Promise<TFollowRow>;
export function makeMessage(overrides?: Partial<TMessageRow>): TMessageRow;
export function createMessage(
  overrides?: Partial<TMessageRow>,
): Promise<TMessageRow>;
export function makeConversationState(
  overrides?: Partial<TConversationStateRow>,
): TConversationStateRow;
export function createConversationState(
  overrides?: Partial<TConversationStateRow>,
): Promise<TConversationStateRow>;
export function makeBlock(overrides?: Partial<TBlockRow>): TBlockRow;
export function createBlock(overrides?: Partial<TBlockRow>): Promise<TBlockRow>;
export function makeLike(overrides?: Partial<TLikeRow>): TLikeRow;
export function createLike(overrides?: Partial<TLikeRow>): Promise<TLikeRow>;
export function makeBookmark(overrides?: Partial<TBookmarkRow>): TBookmarkRow;
export function createBookmark(
  overrides?: Partial<TBookmarkRow>,
): Promise<TBookmarkRow>;

export function mintAccessToken(userId: string): string;
```

**Promise.** A `make` function returns a plain row and writes nothing; every field can be overridden. A `create` function inserts and returns the stored row. User names and e-mail addresses never collide, and e-mail addresses end in `example.com`. A time field accepts a `Date` or a string and a string is passed through unmodified. `mintAccessToken` signs with the application's `generateToken` and the test secret, so the real authentication middleware accepts it. The columns of each row are in [data-model.md](../data-model.md), section 3.

`createShare` writes a row without going through `ShareModel`. The counter triggers on `shares` fire for it all the same, because each is `AFTER INSERT` or `AFTER DELETE` on the table for every row. No trigger keeps the like or bookmark counter: a test that asserts one of those creates the row through `like_model` or `bookmark_model`.

## 7. Requests: `tests/helpers/api.ts`

```ts
export type TApiClient = {
  get(path: string): Test;
  post(path: string): Test;
  patch(path: string): Test;
  put(path: string): Test;
  delete(path: string): Test;
};

export function apiClient(app: Application, userId?: string): TApiClient;
```

**Promise.** Without `userId`, requests carry no credentials; a mutating one then gets the authentication middleware's 401. With `userId`, every request carries `Authorization: Bearer <token minted for that user>`, and every mutating one also carries a CSRF cookie `__Secure-csrf_token` and an `x-csrf-token` header with the same value, which is the check the middleware makes outside development (`src/middlewares/auth.ts:61-117`). The cookie name follows the middleware, which keys it on `node_env === 'development'`; under `test` it uses the `__Secure-` name. No route is bypassed and no middleware is stubbed (FR-028). The returned `Test` objects are supertest's, so `.send`, `.attach`, `.set` and `.query` work as usual.

## 8. Concurrency: `tests/helpers/concurrency.ts`

```ts
export function poolConcurrency(): number;
export function mapWithConcurrentLimit<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<R>,
): Promise<R[]>;
```

**Promise.** `mapWithConcurrentLimit` runs at most `limit` tasks at once, in input order, rejects if any task rejects, and returns results in input order. `poolConcurrency()` is the application pool's `max`. A test that creates deliberate concurrency passes `poolConcurrency()` as the limit, so it never exceeds the pool (Edge case of spec.md).

## 9. Fakes: `tests/helpers/fakes/`

```ts
// tests/helpers/fakes/redis.ts
export const redisFake: {
  reset(): void;
  setConnected(connected: boolean): void;
  setAvailable(available: boolean): void;
  holdKey(key: string): void;
  entries(): readonly string[];
  idempotencyKey(args: {
    userId: string;
    method: string;
    routePath: string;
    key: string;
  }): string;
};
export { isRedisConnected }; // a live binding, as in src/database/redis.ts
export default fakeClient;
```

**Promise.** The module has the same two exports as `src/database/redis.ts`, and the setup file registers it as the replacement for that module in every test context. `fakeClient.set(key, value, 'EX', seconds, 'NX')` returns `'OK'` for the first claimant and `null` when the key exists and has not expired; `get` returns the value or `null`; `setex` stores with an expiry; `del` removes a key. Any other command throws, naming itself. Two switches are independent: `setConnected(false)` only makes `isRedisConnected` drop to `false`, and `setAvailable(false)` only makes every command reject. They are separate because the middleware checks the flag before its `try` (`src/middlewares/idempotency.ts:53`, `:67`), so its catch at `:137` is reached only by a rejecting command. `reset()` empties the store and restores both. The setup file calls `reset()` before every test.

The replaced module has three importers: `middlewares/idempotency.ts`, `middlewares/rateLimiter.ts` (off in test mode) and `services/permissionCache.ts`, which issues `get`, `setex`, `del` and `scanStream`. `del` is implemented and `scanStream` throws by name, so the first test that reaches that service finds out. The factory in the setup file returns the fake module's own exports, never a copy of its client, and `suite.test.ts` asserts that importing the module yields the fake client object itself.

```ts
// tests/helpers/fakes/linkPreview.ts
export const linkPreviewFake: {
  findCachedPreview: Mock;
  enqueueUnfurl: Mock;
  evictStalePreviews: Mock;
};
```

**Promise.** `findCachedPreview` resolves `null` and `enqueueUnfurl` resolves without doing anything; both record their calls, which is how a test proves that a message with a URL handed the URL to the background job and made no outbound request (FR-015).

## 10. Runner pieces: `tests/helpers/failClosedReporter.ts`, `tests/helpers/coverageSets.ts` and `tests/helpers/runnerConfig.ts`

```ts
// tests/helpers/failClosedReporter.ts
export function findUnexecutedTests(
  testModules: Iterable<TestModule>,
): string[];
export const failClosedReporter: Reporter;

// tests/helpers/coverageSets.ts
import type { TMeasuredSet } from "./types.js";
export const MEASURED_SETS: readonly TMeasuredSet[];
export const COVERAGE_THRESHOLDS: CoverageThresholds;
export function findMissingMeasuredFiles(root: string): string[];

// tests/helpers/runnerConfig.ts
export const SUITE_TEST_FILE: "tests/setup/suite.test.ts";
export const MODEL_TEST_GLOB: "tests/model/**/*.test.ts";
export const API_TEST_GLOB: "tests/api/**/*.test.ts";
export default testConfig; // the `test` object of vitest.config.ts: four projects, setup files, reporter, coverage
```

**Promise.** `findUnexecutedTests` returns one line per test that was skipped, marked todo or focused, that skipped itself while running, or that never reached `passed` or `failed`, and one line per module that did not finish. `failClosedReporter` prints those lines and sets `process.exitCode = 1` when there are any. `MEASURED_SETS` is the single list of files each threshold applies to (FR-037); `COVERAGE_THRESHOLDS` is derived from it for the runner; `findMissingMeasuredFiles` returns the files of the measured sets that are not on disk (FR-038). `runnerConfig.ts` exports the `test` object of `vitest.config.ts` and the three patterns once. `model` and `api` use theirs as `include`; `unit` has `include: ['tests/**/*.test.ts']` and `exclude: [...configDefaults.exclude, <the three patterns>]`, so every `*.test.ts` under `tests/` belongs to exactly one project.

## 11. Scripts: `tests/helpers/globalSetup.ts`, `tests/helpers/setup.ts` and `tests/helpers/migrateTestDatabase.ts`

| Module                   | Shape                                           | Promise                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------ | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `globalSetup.ts`         | default export, Vitest's global setup signature | Runs once per run in the main process: `loadTestEnvironment()`, `checkTestDatabase()`, create the per-run media folder with `fs.mkdtemp(path.join(os.tmpdir(), 'post-it-test-'))`, set `DM_STORAGE_DIR` to it, `provide('mediaDir', folder)`. Returns the teardown that removes the folder. On a `PreflightError` it prints the problem block and rethrows, so no test is loaded                                                                                                                                |
| `setup.ts`               | side effects only                               | Runs before every test file in a worker: `loadTestEnvironment()`; re-assign `TZ=UTC` and `DM_STORAGE_DIR`; register the two module fakes with `vi.mock`, the Redis factory returning the fake module's own exports and never a copy of its client; import `../database/redis.js` once after the two `vi.mock` calls, which settles every importer on the one instance of the fake that `beforeEach` resets, also across `vi.resetModules()`; `beforeEach` → `redisFake.reset()` and reset the link-preview fake |
| `migrateTestDatabase.ts` | run with `tsx`                                  | `loadTestEnvironment()`, then one refusal before anything starts: `DATABASE_URL` must have no value in the script's environment and no entry in `server/.env`, because db-migrate gives it priority over every environment of `database.json`. Then start `db-migrate up -e test` with an environment built from the loaded variables and without `DATABASE_URL`, then `checkTestDatabase()`. Exit code 0 only when the database is ready                                                                       |
