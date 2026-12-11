# Feature Specification: Server Automated Test Framework & Coverage Backfill

**Feature Branch**: `014-testing`  
**Created**: 2026-12-11  
**Status**: Draft  
**Input**: User description: "Act as a tech lead helps a senior backend engineer. both of you follow PostgreSQL, TypeScript strict mode, and Node.js security best practices. Adhere to the project constitution (Articles I–IX) and AGENTS.md conventions. Establish a server-side automated test framework for the post-it backend and backfill tests for implemented features (specs 003–012), with priority on the highest-risk areas: DB triggers, denormalized counters, the unified-feed UNION + composite cursor, ON CONFLICT idempotency, PG-error → HTTP mapping, and Direct Messages (keyset cursors, NULL-safe soft delete, blocks, message requests, SSRF guard). WHY: The constitution deferred testing; specs 011 (shares) and 012 (direct messages) deferred their test tasks to this spec. Without automated tests, every regression is caught only by manual checks (e.g., Apidog smoke runs), and refactors (e.g., the feed UNION) ship with no safety net. This spec establishes the test infrastructure AND the initial coverage. USER STORIES: 1. As a developer, I want to run the entire server test suite with one command (`pnpm test`) 2. As a developer, I want tests to run fast and deterministic; whether they may depend on a live Redis is one deliberate decision, taken in Step 3 (mock, fail-open path, or a dedicated local DB index) 3. As a developer, I want model tests to verify REAL SQL/triggers/queries — not mocked pg calls 4. As a developer, I want API tests to verify the full request → controller → DB → response cycle 5. As a developer, I want tests fully isolated — no test data ever leaks into the dev database or between tests 6. As a developer, I want pure utility functions (pagination, hashtag extraction, PG-error classifier, cursor encode/decode, SSRF IP blocklist) covered by instant unit tests 7. As a developer, I want a single exit code so CI can gate merges on test results 8. As a reviewer, I want new features to be required to add tests (regression net) ACCEPTANCE CRITERIA: - Test runner: Vitest (native TypeScript + ESM `NodeNext`, Jest-compatible `describe/it/expect`) - API layer: supertest against the exported Express `app` (no `listen`, no manual server start) - Database: a SEPARATE test database (`post_it_test`) migrated via db-migrate (`test` env in `database.json`); tests never touch the dev DB - Test isolation: truncation-based reset between tests (`TRUNCATE ... RESTART IDENTITY CASCADE`) - Fixtures: @faker-js/faker factories for users, posts, comments, shares, follows, messages - Rate-limiter/Redis in tests: rate limiters disabled when `NODE_ENV=test`; the idempotency strategy (ioredis-mock, the middleware's fail-open path, or the real local Redis on a dedicated DB index) is decided in Step 3. `server/src/database/redis.ts` connects at import and `isRedisConnected` is a live binding, so a mock has to replace the module in every import path. The global teardown MUST close the Redis client and the pg pool so the run exits - A `test` script in `server/package.json`; `pnpm test` exits non-zero on failure - Coverage targets: utilities ≥90%, models ≥80%, controllers ≥70% (initial baseline, then ratchet up) - Dev-DB safety: under `NODE_ENV=test` the pool MUST resolve the database name to one ending in `_test`, otherwise throw before connecting. The same guarantee MUST cover migrations: `db-migrate` loads `server/.env` by itself, so the `test` env in `server/database.json` MUST read `TEST_PG_*` and never `PG_*` - Initial coverage scope: utilities (pagination, extractHashtags, pgError, activity cursor, ssrfGuard.isBlockedIp), models (ShareModel, PostModel feed, BookmarkModel, LikeModel, MessageModel), API (shares + messages endpoints incl. 23514→422, 403 block, idempotency replay) - Mocking pg is explicitly REJECTED for model tests — the SQL/triggers are the risk and must run against a real Postgres - Tooling decision: Vitest (runner) + supertest (API layer). Jest rejected (experimental ESM, needs ts-jest/extension remapping on this NodeNext codebase). Playwright is NOT used in this spec — it is a browser E2E tool for the React client and cannot reach models, coverage, or per-test DB resets - Out of scope: client (React) tests and Playwright browser E2E (future client-testing spec), Spec 013 notifications, CI pipeline wiring - Known hazards the tests will hit (Step 3 decides fix or pin): `posts.updated_at` is `timestamp` without time zone while `shares.created_at` is `timestamptz`, so feed-cursor results depend on the DB session time zone; only shares have counter triggers, so the rows that `ON DELETE CASCADE` removes when a user is deleted (likes, comments, bookmarks) leave the counters on other users' posts stale; a malformed activity cursor returns page one and a garbage timestamp returns 500 today"

This spec establishes the server test infrastructure and the first automated coverage for the backend. It is a developer-facing feature: every story below is told from the point of view of the developer or reviewer who relies on the suite. The audience is the engineering team.

## User Scenarios & Testing *(mandatory)*

The tech lead supplied eight user stories. They are kept below in seven prioritized journeys; the first journey merges "run with one command" and "a single exit code" because neither is useful without the other.

### User Story 1 - One Command, One Trustworthy Verdict (Priority: P1)

A developer runs one command from the server package and, without starting a server, a database shell or any other tool, gets the complete server test suite — fast in-process checks, database-backed checks and end-to-end API checks — executed in a single pass. Nothing in the suite is opt-in: a feature's tests are part of the run as soon as they exist. The command's exit code is the verdict: zero means every test passed, anything else means do not merge. The verdict fails closed — a run that could not execute its tests, because one failed, because the run crashed, or because no tests were found, is a failure and never a silent success. *(Requester stories 1 and 7.)*

**Why this priority**: The constitution makes this command the binding merge gate for the server, and the gate is currently unmet because no test command exists. Until one command runs everything and reports one honest result, none of the other stories can be relied on — a suite that has to be assembled by hand is not a gate.

**Independent Test**: From the server package, run `pnpm test` once and observe that unit, model and API tests all execute in that single run, with no server process, manual database step or interactive prompt.

**Acceptance Scenarios**:

1. **Given** a machine with the test database prepared, **When** the developer runs the single test command from the server package, **Then** every server test in the repository (unit, model and API) executes in that one run and the command finishes without a manual server start or interactive input
2. **Given** a new test file is added in the server's test locations, **When** the suite is run, **Then** the new test is picked up automatically, with no registration step
3. **Given** the command is run twice in a row on the same code, **When** the second run completes, **Then** it reports the same tests and the same outcome as the first
4. **Given** all tests pass, **When** the run completes, **Then** the exit code is 0
5. **Given** one failing test out of hundreds, **When** the run completes, **Then** the exit code is non-zero and the failing test's name, location and failed assertion are identifiable in the output
6. **Given** the suite finds no tests to run, **When** the command is run, **Then** it exits non-zero instead of reporting success
7. **Given** the run cannot start properly (for example the test database is unreachable), **When** the command is run, **Then** it exits non-zero and prints a message that names the cause and how to fix it
8. **Given** the last test has finished, whether the run passed or failed, **When** teardown runs, **Then** the process exits on its own — it never hangs on an open database connection, cache connection, server socket or timer

---

### User Story 2 - Full Isolation From the Dev Database and Between Tests (Priority: P1)

A developer runs the suite on their working machine, next to the database that holds their real development data, without fear. Every database-backed test runs against a dedicated test database built from the same migrations as the development one. Two independent guards make an accident impossible: the application refuses to open a connection in test mode unless the database name marks it as a test database, and the migration path for the test database cannot read the development database settings. Inside the suite, each test starts from an empty, known state, so tests never see each other's data, and nothing a test creates survives the run. *(Requester story 5.)*

**Why this priority**: A suite that can truncate a developer's database — or that passes only in one order — destroys trust faster than having no suite. Isolation has to ship together with the first database-backed test, not after it.

**Independent Test**: Point the test configuration at a database name without the test marker and confirm the suite refuses to start and no connection is opened; run the suite and confirm the development database is unchanged; run the tests in different orders and confirm identical results.

**Acceptance Scenarios**:

1. **Given** the suite runs in test mode, **When** the resolved database name does not end in `_test`, **Then** startup fails before any connection is opened, with an error that names the offending database
2. **Given** the suite runs in test mode with a database name ending in `_test`, **When** it starts, **Then** it connects to that database and runs normally
3. **Given** migrations are run for the test database while development database settings are present in the environment, **When** they resolve where to connect, **Then** they use only the dedicated test-database settings, never the development ones
4. **Given** the suite runs to completion, **When** the developer inspects the development database, **Then** its data is unchanged
5. **Given** test A creates users, posts and messages, **When** test B starts afterwards, **Then** test B sees none of test A's rows and identity sequences start from their initial values
6. **Given** the same test, **When** it is run alone, run first, run last and run after a failing test, **Then** it gives the same result every time
7. **Given** the test database does not exist or is missing migrations, **When** the command is run, **Then** no test executes, the exit code is non-zero and the output names the exact command that prepares the database
8. **Given** the application is started normally (not in test mode), **When** it connects, **Then** it uses its configured database exactly as before — the guard changes nothing outside test mode

---

### User Story 3 - Model Tests That Exercise the Real Database (Priority: P1)

A developer changes a query, a trigger, a constraint or a counter update and runs the model tests. They execute the actual SQL against a real PostgreSQL test database with its real triggers and constraints, so the result reflects what the database will really do — not what a mocked driver was told to say. The first tests target the areas where a silent bug is most expensive: the share-count triggers, the denormalized counters, the unified posts-and-shares feed with its composite cursor, `ON CONFLICT` idempotency, database-error propagation and the Direct Messages queries. *(Requester story 3.)*

**Why this priority**: The SQL is the risk. Two recent regressions — an untyped cursor parameter that broke every feed request, and a counter column that no migration had created — read as perfectly fine in application code and failed only against a real database. A mocked driver would have passed both.

**Independent Test**: Make a deliberate change to a database object (for example disable the share-counter increment trigger, or corrupt a cursor comparison) and confirm a model test fails; restore it and confirm the test passes.

**Acceptance Scenarios**:

1. **Given** a post owned by one user, **When** a different user shares it twice, **Then** exactly one share row exists and the post's share count is exactly 1 — the counter is maintained by the database, not by the model
2. **Given** a user's own post, **When** that user attempts to share it through the model, **Then** the database rejects the insert with a check violation (SQLSTATE `23514`), no share row exists and the counter is unchanged
3. **Given** 100 different users, **When** all 100 share the same post concurrently, **Then** the share count is exactly 100 with no lost updates; when they all unshare concurrently, it returns to exactly 0 and never goes negative
4. **Given** a viewer who follows some authors, **When** the unified feed is read page by page with a small page size, **Then** every expected post and share appears exactly once, most-recent-first, with no skipped or duplicated item
5. **Given** a post and a share written under identical timestamps, **When** the feed is paged across the tie in both directions, **Then** the unique tie-breaker keeps the result complete and stable
6. **Given** a user and a post, **When** the like (or bookmark) toggle is invoked many times concurrently, **Then** the post's counter exactly equals the number of stored like rows for that user and post (0 or 1) — no drift, never negative
7. **Given** a Direct Message conversation containing unread, read, soft-deleted and participant-deleted messages, **When** history, inbox and unread counts are read, **Then** each participant sees only their own visible messages, with correct read state and unread counts

---

### User Story 4 - API Tests Through the Full Request Cycle (Priority: P1)

A developer changes a route, a validator, a middleware or a controller and runs the API tests. Each test sends a real HTTP request into the real Express application — through authentication, validation, idempotency and error-handling middleware, into the controller and the real database — and asserts on the status code and the response body that a client would receive. The server is driven in-process: no port is opened and no server is started by hand. *(Requester story 4.)*

**Why this priority**: Several of the highest-risk behaviors exist only at the HTTP boundary — a database check violation mapped to `422`, a blocked message answered with `403`, an idempotent replay returning the original response — and none of them can be verified by model tests alone.

**Independent Test**: Send a share request for the user's own post and observe `422` with the standard error body; send the same message twice under one idempotency key and observe one stored message and two identical `201` responses.

**Acceptance Scenarios**:

1. **Given** an authenticated user and another user's post, **When** the user shares it, **Then** the response is `200` with the created share in the standard success envelope; repeating the request returns `200` with the explicit already-shared indicator, creates no second row and leaves the count unchanged
2. **Given** an authenticated user, **When** they share their own post, **Then** the response is `422` with the standard error envelope and the message that users cannot share their own posts
3. **Given** an authenticated user, **When** they share a post that does not exist, **Then** the response is `404` and no share is created
4. **Given** the share endpoint, **When** commentary longer than 280 characters is sent, **Then** the response is `400` before any data is written; **When** no credentials are sent, **Then** the response is `401`
5. **Given** two users, **When** the first sends a Direct Message, **Then** the response is `201` with the created message; sending it again with the same `Idempotency-Key` returns the identical response while exactly one message remains stored
6. **Given** the message-send endpoint, **When** the content is empty, whitespace-only or 2001 characters long, or the recipient is the sender, **Then** the response is `422` and nothing is stored
7. **Given** a block exists in either direction between two users, **When** either tries to send a Direct Message to the other, **Then** the response is `403` with a generic message that reveals no block-list details, and no message is stored
8. **Given** an authenticated user, **When** they open a conversation they are not part of, or try to delete or mark read a message they are not party to, **Then** the response is `403` and nothing changes
9. **Given** a request that triggers a database error inside a controller, **When** the centralized error handler responds, **Then** the mapped status is returned, the body uses the standard error envelope, and no database detail (constraint, table or column name, SQL text) reaches the client

---

### User Story 5 - Instant Unit Tests for Pure Logic (Priority: P2)

A developer edits a pure helper — cursor pagination options and result building, hashtag extraction, the database-error classifier, the feed and Direct Message cursor codecs, or the SSRF IP blocklist — and gets feedback in milliseconds from unit tests that need no database, no cache and no network. Boundary values and malicious inputs are enumerated once, here: every blocked IP range, every mapped SQLSTATE, the cause-chain walk, malformed cursors and length limits. *(Requester story 6.)*

**Why this priority**: These functions are small but guard security and correctness (constitution Article IX for the blocklist, spec 007 for the error mapping), and they are the cheapest tests to write and run. They rank below the P1 stories because they need none of the infrastructure and add no risk if they land a phase later.

**Independent Test**: Change one mapping in the error classifier or one range in the IP blocklist and observe the matching unit test fail; restore it and observe it pass.

**Acceptance Scenarios**:

1. **Given** a database error wrapped several levels deep in a cause chain, **When** it is classified, **Then** the mapped status and fixed user-facing message are returned for each mapped SQLSTATE (`23505`→409, `23503`→400, `23514`→422, transient codes→503), and an unmapped or non-database error falls back to 500 with the generic message
2. **Given** a pagination request, **When** options are built and a result page is produced, **Then** an absent or unparseable limit yields the default, the internal "limit plus one" probe is applied, and `hasMore` plus the next and previous cursors are correct exactly at the page boundary
3. **Given** post text, **When** hashtags are extracted, **Then** they are lower-cased, de-duplicated case-insensitively, capped at 10 and length-validated, URL fragments are skipped, and empty input yields an empty list
4. **Given** an IPv4 or IPv6 address in any non-public range (loopback, private, link-local and cloud metadata, carrier-grade NAT, unique local, multicast, IPv4-mapped, NAT64, unspecified), **When** it is checked against the blocklist, **Then** it is blocked; a public address is allowed; an unparseable input or one carrying a zone ID is blocked
5. **Given** a feed activity cursor or a Direct Message composite cursor, **When** it is encoded and decoded, **Then** the round trip is lossless, including microsecond precision and items that share a timestamp; malformed input never crashes the request

---

### User Story 6 - Fast and Deterministic (Priority: P2)

The same developer runs the suite many times a day. It finishes quickly enough to run before every commit, and its result depends only on the code under test: not on the clock, not on random fixture values, not on the machine's time zone, not on leftover state from an earlier run, and — apart from one deliberate, documented choice about the cache — not on whether an external service is running. *(Requester story 2.)*

**Why this priority**: A slow or flaky suite gets skipped, and a skipped suite protects nothing. It ranks below the P1 stories because speed and determinism are qualities of a suite that must exist first, and because one input — dependence on a live cache — is an explicit open decision.

**Independent Test**: Run the full suite repeatedly (back-to-back, and with the machine's time zone overridden) and compare duration and results; run it with the cache stopped and confirm the outcome matches the chosen cache strategy.

**Acceptance Scenarios**:

1. **Given** the reference developer machine, **When** the full suite runs, **Then** it completes within the agreed time budget, with the pure unit layer finishing in a small fraction of it
2. **Given** two consecutive full runs on identical code, **When** their results are compared, **Then** they report the same set of tests and the same outcome
3. **Given** environments configured with different time zones, **When** the suite runs, **Then** time-ordered results (feeds, inboxes, cursors) are identical in every environment
4. **Given** rate limiters that are backed by the external cache, **When** the suite runs in test mode, **Then** rate limiting is disabled, so no API test receives a spurious `429` and none waits on the cache
5. **Given** a test that sends a message containing a URL, **When** it runs, **Then** no real outbound request is made and the test does not depend on the link-preview background job finishing
6. **Given** an earlier run that failed midway, **When** the suite is run again, **Then** leftover state (rows, stored files, cache keys) has no effect on the result

---

### User Story 7 - A Regression Net That Tightens (Priority: P2)

A reviewer approves a pull request that changes server code or a migration. The merge gate already ran the whole suite, and the coverage check guarantees the change did not reduce how much of the server is exercised: every layer stays above its baseline (utilities 90%, models 80%, controllers 70%), and once a baseline is met it may only be raised. A short guide tells the author of a new feature exactly where a test goes and what it must cover, so adding tests is routine rather than optional. *(Requester story 8 and the coverage criterion.)*

**Why this priority**: The gate and the ratchet turn "tests exist" into "tests keep existing". It ranks P2 because it depends on all the earlier stories, and because the rule that new work must add tests is already written into the constitution — this story makes that rule measurable.

**Independent Test**: Temporarily exclude a covered test file and run the coverage check: it fails and names the layer that dropped; restore it and it passes. Follow the guide to add one test for a new helper and confirm the single command picks it up.

**Acceptance Scenarios**:

1. **Given** the initial suite, **When** coverage is measured per layer, **Then** utilities are at least 90%, models at least 80% and controllers at least 70%
2. **Given** the coverage baselines are configured, **When** a change causes any layer to fall below its baseline, **Then** the coverage command exits non-zero and names the layer and the shortfall
3. **Given** a baseline that has been met, **When** a later change lowers it, **Then** that is treated as a weakening of the gate and requires an explicit, reviewed justification
4. **Given** a developer adding a server feature, **When** they read the test guide, **Then** it states where tests live, how to use the fixtures and helpers, what each layer must assert, and that the single command must pass before merge
5. **Given** the test tasks that specs 011 and 012 deferred to this spec, **When** this work is complete, **Then** each deferred task is implemented as an automated test or is explicitly recorded as a known gap with a reason

### Edge Cases

- What happens when the test database does not exist, is unreachable or is missing a migration? No test executes; the command exits non-zero and prints the exact command that prepares the database.
- What happens when the dedicated test environment file is missing (for example on a fresh clone)? The run fails with an actionable message; it never silently falls back to the developer's settings, and the `_test` guard still blocks any non-test database name.
- What happens when the developer's `server/.env` is present while the suite runs? The suite ignores it: the test environment is loaded first and the suite passes with `.env` absent.
- What happens when no test files match? The run exits non-zero (fail closed).
- What happens when a test leaves an open handle — an unclosed connection or a timer? The run still ends after teardown; it never hangs and never relies on a forced process exit.
- What happens when tests run in random order or individually? Every test gives the same result, because state is reset between tests and no test depends on another.
- What happens to reference data seeded by migrations (the role and permission dictionary) when tables are truncated? It is preserved or restored, so tests that depend on it are order-independent.
- What happens when a fixture factory creates many users in one test? Names and e-mails are unique per instance, so unique constraints never collide; factory output satisfies every constraint.
- What happens when two feed items share a timestamp? The unique tie-breaker keeps pagination complete in both directions; the test suite covers the tie explicitly.
- What happens when the activity cursor is malformed or carries a garbage timestamp? Today a malformed cursor returns page one (200) and a garbage timestamp returns 500; whether to keep or change this is an open decision (FR-043). The Direct Message endpoints already answer `400` for a malformed cursor.
- What happens when the database session time zone is not UTC, or differs from the time zone of the process running the server? Feed order and cursor results can shift (open decision, FR-043); the test suite itself pins its time zone and explicit timestamps so its own results never shift.
- What happens when a user is deleted and their likes, comments and bookmarks vanish through the cascade? The counters on other users' posts go stale today, because only shares have counter triggers (open decision, FR-043).
- What happens when a user likes or bookmarks a post? Today the toggle also refreshes the post's update time, which is the unified feed's ordering key, so the post moves to the top of the feed. Feed tests are written so they do not depend on this (observed behavior O1).
- What happens when several rows in an older paginated list (who-shared, bookmark list, likes list, global post list) share a timestamp? Those queries filter on the timestamp alone, so a row can be skipped, and an unknown cursor id is silently ignored. List tests use distinct timestamps and the gap is recorded (observed behavior O2).
- What happens when an error is produced by the authentication middleware rather than by the centralized handler? The body shapes differ today (the authentication middleware omits the `success` field). Tests assert the fields each response must contain and never assert the absence of envelope fields (observed behavior O3).
- What happens when a documented contract disagrees with the implemented response? Tests follow the implemented response and the drift is recorded for the contract document (observed behavior O4).
- What happens when the idempotency store is unavailable during an API test? The middleware fails open — the request proceeds exactly once and is not cached — and this is asserted in a dedicated test (spec 007).
- What happens when an `Idempotency-Key` is replayed, is malformed, or is used on a read or delete request? A replay returns the identical response and creates nothing; a malformed key returns `400`; the header is ignored on GET and DELETE; two concurrent requests with one key return `409` for the second.
- What happens when an API test sends a message containing a URL, or attaches an image? No real outbound request is made; attachments are written to an isolated temporary location and removed after the run, never into the developer's media folders; the 5 MB and magic-byte rules are still verified.
- What happens when a test issues 100 concurrent requests? The final state is asserted, never the completion order, and the concurrency stays within the pool's size.
- What happens when coverage sits exactly on a threshold? The threshold is a minimum ("at least"), so exactly meeting it passes.
- What happens when a test is flaky? The runner does not retry it; the failure is surfaced, never masked.
- What happens when the cache is stopped while the suite runs? Rate limiters are disabled regardless, so nothing waits on the cache; the idempotency behavior follows the strategy chosen for FR-033, and the run still ends.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The server MUST provide a single command — `pnpm test`, run from `server/` — that executes the entire server suite (pure unit tests, database-backed model tests and API tests) in one non-interactive, one-shot run, without a manually started server. The runner MUST be Vitest and API tests MUST be driven by supertest against the Express application; these tooling choices are fixed by the tech lead's acceptance criteria (Jest is rejected because it needs ts-jest and extension remapping on this NodeNext codebase, and Playwright because it is a browser tool that cannot reach models, coverage or per-test database resets)
- **FR-002**: `pnpm test` MUST exit with code 0 if and only if every executed test passes. It MUST exit non-zero when any test fails, when the run aborts or crashes, and when zero tests are executed (fail closed, per the constitution's testing clause)
- **FR-003**: A test run MUST end on its own, without hanging and without relying on a forced process exit: the global teardown MUST close the pg pool, the Redis client or whatever replaces it (the client connects at import), and every socket, file handle and timer the suite opened. Importing application code in tests MUST NOT start the HTTP listener, the scheduled jobs or the process-level shutdown handlers
- **FR-004**: The project MUST also provide a coverage command (for example `test:coverage`) that measures coverage per layer and enforces the thresholds of FR-037, exiting non-zero when any layer is below target. A watch-mode command MAY be provided. The default `pnpm test` remains the merge gate named in the constitution and is not required to collect coverage
- **FR-005**: The runner MUST NOT retry failed tests automatically or mask flakiness in any other way; a failure MUST be reported with the test's name, file and the assertion that failed
- **FR-006**: Every database-backed test MUST run against the dedicated test database `post_it_test`. Tests MUST never read or write the development database
- **FR-007**: Under `NODE_ENV=test` the database pool MUST resolve the configured database name and MUST throw unless it ends in `_test`, before any connection is opened. Outside test mode the pool MUST behave exactly as it does today
- **FR-008**: Migrations for the test database MUST run through a `test` environment in `server/database.json` via db-migrate, and that environment MUST read only `TEST_PG_*` variables and never `PG_*` — db-migrate loads `server/.env` by itself, so a `test` environment reading `PG_*` would migrate the development database
- **FR-009**: Before any test executes, the test database MUST have exactly the schema that the committed migrations produce. If it is missing or not fully migrated, the command MUST either bring it to that state using only the path in FR-008, or stop before any test runs, exit non-zero, and print the exact command that prepares it
- **FR-010**: The suite MUST be self-sufficient: its configuration MUST come from a dedicated test environment loaded before the application configuration, and it MUST pass with `server/.env` absent. A committed example of that environment MUST contain placeholders only — never real secrets
- **FR-011**: The safety rules MUST be proven by tests inside the suite: (a) in test mode the guard rejects a database name without the `_test` suffix and accepts one with it; (b) the `test` migration environment references no `PG_*` variable; (c) importing the application opens no listener and starts no scheduled job
- **FR-012**: Database state MUST be reset between tests by truncation (`TRUNCATE … RESTART IDENTITY CASCADE`), so that no rows or identity values leak from one test to the next or from one run to the next
- **FR-013**: The reset MUST preserve, or restore, reference data seeded by migrations (the role and permission dictionary), so that tests which depend on it are order-independent
- **FR-014**: Every other piece of state a test touches — cache keys, files written by upload and attachment tests, temporary directories, background jobs and timers — MUST be isolated from the developer's environment and cleaned between tests and after the run. Tests MUST NOT write into the developer's media storage folders
- **FR-015**: Tests MUST NOT perform real outbound network requests. Link-preview unfurling, DNS resolution and HTTP fetching MUST be replaced by controlled local doubles, and SSRF-guard tests MUST NOT contact real internal or external targets
- **FR-016**: Tests that use the shared test database MUST NOT execute concurrently against it; tests that need no shared external state MAY run in parallel
- **FR-017**: The suite MUST provide fixture factories built on @faker-js/faker for users, posts, comments, shares, follows and messages. Factories MUST produce rows that satisfy every database constraint (unique user names and e-mail addresses, valid references), MUST allow any field to be overridden, and MUST accept explicit timestamps so that cursor and ordering tests do not depend on the clock
- **FR-018**: Model tests MUST execute the real SQL, constraints and triggers against the real test database. Mocking or stubbing the database driver in model tests is explicitly rejected — the SQL is the risk
- **FR-019**: ShareModel tests MUST cover: simple repost; quote post with commentary; blank commentary normalized to none; idempotent duplicate (no second row, counter unchanged); self-share rejected by the database with SQLSTATE `23514`; non-existent post (`23503`); unshare (row removed, counter decremented) and idempotent unshare (no-op, counter unchanged, never negative); re-share after unshare; `isShared` true and false; and the who-shared list (most-recent-first, next and previous pages, empty for an unshared post)
- **FR-020**: Counter and trigger tests MUST prove that the share counter is maintained only by the database triggers: 100 concurrent shares of one post by distinct users end at exactly 100; concurrent unshares return it to exactly 0 and it never goes negative; deleting a sharer's account decrements every post they shared; deleting the original post removes its shares
- **FR-021**: Unified-feed tests MUST cover `PostModel.feed()` and `PostModel.userPosts()`: posts and shares interleaved by activity time, most-recent-first; correct item type, sharer attribution and embedded original post; per-viewer state (`is_liked`, `is_bookmarked`, `is_shared`); only the viewer's own items and those of followed authors (a share by an unfollowed user never appears in the home feed); composite-cursor pagination over at least 10 consecutive pages and across items that share a timestamp, with no skipped or duplicated item in either direction; and `PostModel.index()` (global discovery) returning only original posts
- **FR-022**: LikeModel and BookmarkModel tests MUST cover: add and remove; `ON CONFLICT` idempotency; counter accuracy after every toggle and under concurrent toggles (the counter always equals the number of stored rows and never goes negative); list pagination; `isLiked` and `isBookmarked`; and the behavior of these counters after a cascade delete, as decided for the known hazards (FR-043)
- **FR-023**: MessageModel tests MUST cover: send (self-send `422`; unknown recipient `404`; blocked in either direction `403`; the database self-message check surfacing as `23514` mapped to `422`); exactly one conversation per participant pair regardless of who sent last; inbox ordering by latest activity and per-conversation unread counts (own sent messages never count; pending requests are excluded); oldest-first history with backward keyset pagination, microsecond-precision ties and no skipped or duplicated message; read-on-open only for accepted conversations; idempotent read marking (`readAt` immutable, each message marked once, unread count decremented at most once); per-user soft delete (independent flags, idempotent repeat, deleting an unread message lowers the unread count without marking it read, a conversation leaves the inbox when its last visible message is deleted); NULL-safe visibility after a participant's account is deleted (the survivor still sees the history under the `[deleted user]` placeholder); message requests (a non-mutual send is routed to requests, previewing emits no read receipt, accept promotes and marks read, decline soft-deletes on the recipient's side and keeps request routing); blocks (idempotent block and unblock, self-block `422`, unknown user `404`, history preserved); and a malformed composite cursor rejected with `400`
- **FR-024**: Every code path that relies on `ON CONFLICT` for idempotency — shares, likes, bookmarks, blocks, conversation-state upserts — MUST be verified at the database level: a duplicate attempt inserts nothing and leaves counters and state unchanged, including when attempts run concurrently
- **FR-025**: Database errors MUST be shown to travel from the model layer to the API layer with the original error kept as the cause, so that the classifier's cause-chain walk finds the SQLSTATE and a check violation raised inside a transaction surfaces as the mapped HTTP status
- **FR-026**: The Express application MUST be importable by API tests without `listen` and without a manually started server: the application (middleware and routes) is separated from the entry file that starts the server, the scheduled jobs and graceful shutdown. Production start-up MUST behave exactly as before
- **FR-027**: Every API test MUST assert both the HTTP status code and the response body shape (the standardized envelope) for the outcome under test
- **FR-028**: API tests MUST authenticate through the real authentication middleware — no bypass, no stubbed auth — using access tokens minted for fixture users, and the request helper MUST satisfy the project's CSRF protection on mutating requests so that the same security chain runs as in production
- **FR-029**: Rate limiters MUST be disabled when `NODE_ENV=test`, so that API tests never receive a spurious `429` and never wait on the cache
- **FR-030**: Shares API tests MUST cover `POST /api/shares/:post_id` (200 with the created share; 200 with the explicit already-shared indicator on a duplicate; 422 on self-share through `23514` mapped to 422; 404 on a missing post; 400 on commentary over 280 characters or an invalid id; 401 unauthenticated), `DELETE /api/shares/:post_id` (200, idempotent), `GET /api/shares/post/:post_id` (200, paginated, most-recent-first) and `GET /api/shares/is-shared/:post_id` (200, boolean)
- **FR-031**: Messages API tests MUST cover: send (201; 422 for empty or whitespace-only content, 2001 characters or self-send; 400 for an invalid recipient id; 404 for an unknown recipient; 401 unauthenticated; 403 when blocked in either direction; 413 over 5 MB; 400 for a spoofed image); inbox, requests and history (ordering, pagination, cursors, 400 on a malformed cursor); read endpoints (idempotent; 403 for the sender, a non-party or a pending request); soft delete (idempotent; 403 for a non-party; 404 when missing); request accept and decline (200; 404 when no pending request); blocks (idempotent; 422 self-block; 404 unknown user); and media access (404 for a non-participant)
- **FR-032**: Idempotency MUST be verified end-to-end through the real middleware: a replay with the same `Idempotency-Key` returns the identical status and body and creates no second resource; an invalid key returns 400; the key is ignored on GET and DELETE; a concurrent in-flight duplicate returns 409; and the fail-open path (store unavailable, so the request proceeds exactly once and is not cached) is asserted in a dedicated test
- **FR-033**: The idempotency store used by API tests MUST be exactly one of: (a) an in-process Redis mock that replaces the Redis module in every import path (`server/src/database/redis.ts` connects at import and `isRedisConnected` is a live binding); (b) the middleware's fail-open path, asserted in a dedicated test; or (c) the real local Redis on a dedicated database index, flushed between tests. [NEEDS CLARIFICATION: which idempotency strategy for API tests — the Redis mock, the fail-open path, or the real local Redis on a dedicated DB index?] Whichever is chosen, the suite MUST stay deterministic, MUST NOT be affected by keys left behind by earlier runs, and the global teardown MUST close the client. Option (b) on its own cannot exercise a replay, so choosing it leaves the replay coverage required by FR-032 unverified
- **FR-034**: Pure utilities MUST be covered by instant, I/O-free unit tests: `getCursorPaginationOptions` and `createPaginationResult` (defaults, the limit-plus-one probe, `hasMore` and cursor values at the page boundary); `extractHashtags` (extraction, case-insensitive de-duplication, 2–50 character bounds, cap of 10, URL fragments skipped, empty input); `classifyPgError` (every mapping — `23505` to 409, `23503` to 400, `23514` to 422, `40001` and `40P01` to 503 retryable, `08006`, `57014` and `53300` to 503, anything unknown to 500 — cause-chain walking and metadata extraction); the feed activity cursor and the Direct Message composite cursor (lossless round trip, microsecond precision, malformed input); and `ssrfGuard.isBlockedIp` (every blocked IPv4 and IPv6 range, public addresses allowed, unparseable input and zone IDs blocked)
- **FR-035**: Test outcomes MUST NOT depend on the wall clock, on generated fixture values, on execution order, on leftover state, or on the time zone of the host machine or of the database server. Cursor-sensitive fixtures MUST carry explicit timestamps, and time-ordered behavior MUST be shown to be identical under at least two time-zone settings
- **FR-036**: The suite MUST fit the time budget: a full run in at most 60 seconds and the pure unit layer in at most 5 seconds on the reference developer machine (local PostgreSQL, no Docker)
- **FR-037**: Coverage MUST be measured per layer and MUST meet the initial baseline: utilities at least 90%, models at least 80%, controllers at least 70%, measured on production code with test files excluded
- **FR-038**: Coverage baselines MUST ratchet: once met, a threshold MUST only be raised. Lowering a threshold is a weakening of the gate and requires an explicit, reviewed justification
- **FR-039**: Tests MUST meet the project's code standards — TypeScript strict mode, no `any`, the lint and formatting rules. They MUST pass the existing lint and formatting scripts and MUST type-check under the project's strict TypeScript configuration. No committed test may be skipped, marked todo or focused exclusively in order to make the gate pass
- **FR-040**: A test guide MUST document the prerequisites, the one-time setup (creating and migrating the test database), how to run the suite and the coverage check, how to write a new test (location, naming, fixtures, what each layer must assert) and the ratchet rule; the project's pre-merge checklist MUST name the test command
- **FR-041**: The test tasks deferred by earlier specs MUST be closed by this work: the deferred tasks of spec 011 (T013, T014, T016, T017, T018, T020, T021, T026, T027, T028) and its concurrency check (T035), and the manual gate checks of spec 012 (history pagination and read-on-open, soft delete, blocks and message requests, account-deletion anonymization) become automated tests. Performance benchmarks — latency targets and query-plan checks — stay manual and out of scope
- **FR-042**: Changes to production code in this spec MUST be behavior-preserving and limited to test seams: separating the application from the start-up entry point, the test-mode database guard, disabling rate limiters in test mode, making the cursor codecs testable in isolation (exported or extracted without changing behavior), and wiring the idempotency strategy chosen for FR-033. A change to production behavior is allowed only where the clarification step decides "fix" for a known hazard
- **FR-043**: The suite MUST account for three known hazards it will hit: (a) `posts.updated_at` is `timestamp` without time zone while `shares.created_at` is `timestamptz`, so unified-feed and cursor results depend on the database session time zone, and on the time zone of the Node process in which the driver interprets `timestamp` values; (b) only shares have counter triggers, so the likes, comments and bookmarks removed by `ON DELETE CASCADE` when a user is deleted leave the counters on other users' posts stale; (c) a malformed activity cursor returns page one (200) and a garbage timestamp returns 500 today. [NEEDS CLARIFICATION: for each known hazard — (a) time zones, (b) stale counters after a cascade delete, (c) malformed cursors — should this spec fix the behavior, or pin the current behavior with a clearly named test and record it as a known gap?] Whatever is decided, the suite MUST stay deterministic across time zones (FR-035) and no test may assert behavior in a way that hides a known defect

### Key Entities

- **Test run**: one execution of the single command over the entire suite; it has a verdict (the exit code) and a duration.
- **Test layer**: one of three kinds of test — pure unit (no I/O), model integration (real test database), API (in-process HTTP through the full middleware chain) — each with its own coverage baseline.
- **Test database**: the dedicated database `post_it_test`, built from the committed migrations, used only by tests and reset between tests.
- **Fixture**: a factory-produced record (user, post, comment, share, follow, message) with generated but constraint-valid values, overridable fields and optional explicit timestamps.
- **Cursor**: an opaque keyset marker (the feed activity cursor and the Direct Message composite cursor) whose encode and decode behavior is under test.
- **Pin test**: a clearly named test that records the current behavior of a known hazard, so that any change to that behavior is noticed.
- **Known gap**: a verified defect or inconsistency that this spec records rather than fixes.
- **Coverage baseline**: the per-layer minimum coverage (utilities 90, models 80, controllers 70) that the coverage check enforces and that may only rise.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% of the server's tests run through one command; a developer goes from a clean clone to a completed run with only the documented one-time setup (the test environment file and the test database) and no manual server or tooling start
- **SC-002**: The verdict is trustworthy: in verification, a passing suite exits 0 in 100% of runs, a suite with one failing test, a broken setup or no tests exits non-zero in 100% of runs, and no run hangs (every run ends within the time budget)
- **SC-003**: The development database is never touched: across all verification attempts — including deliberately misconfigured database names and development settings present in the environment — the number of connections opened to it by tests or by test-database migrations is zero, and 100% of misconfigurations are rejected before connecting
- **SC-004**: Tests are fully isolated: every test passes when run alone, in random order and repeatedly (for example 10 consecutive runs with identical results), with zero cross-test and cross-run state leakage
- **SC-005**: The suite is fast: a full run completes in under 60 seconds and the pure unit layer in under 5 seconds on the reference developer machine
- **SC-006**: Coverage meets the baseline — utilities at least 90%, models at least 80%, controllers at least 70% — and a drop below any baseline fails the coverage check in 100% of cases
- **SC-007**: Every priority area — share triggers and counters, denormalized counters, the unified feed with its composite cursor, `ON CONFLICT` idempotency, database-error-to-HTTP mapping, and Direct Messages (keyset cursors, NULL-safe soft delete, blocks, message requests, SSRF guard) — is covered by at least one automated test, and 100% of the test tasks deferred by specs 011 and 012 are closed or recorded as known gaps
- **SC-008**: The net catches real regressions: for a sample of at least five deliberately introduced faults in the high-risk areas (for example disabling the share-counter trigger, breaking a cursor comparison or its tie-breaker, removing the cause-chain walk in error classification, changing a status mapping), the suite fails in 100% of cases and passes again once each fault is reverted
- **SC-009**: The net keeps tightening: after this work the documented pre-merge checklist names the test command, and the coverage configuration enforces the baseline as thresholds that have not been lowered since they were first met

## Assumptions

- **Spec identity.** This is spec 014 (`specs/014-testing/`, branch `014-testing`), as numbered in the tech lead's playbook. Number 013 is reserved for notifications, which is not implemented yet and is out of scope.
- **Constitution gate.** Constitution v1.4.0 already makes server tests binding (`pnpm test` from `server/` must exit 0; a missing script or a run with zero tests is a failure; tests must not be skipped or weakened). This spec is what makes that gate pass; it does not change the gate.
- **Baseline.** Specs 003–012 are merged on `main`, including the feed-cursor fix and the bookmark-counter migration (PR #16). The tests pin that baseline.
- **Fixed tooling.** The tooling named in FR-001 and FR-017 is fixed by the tech lead's acceptance criteria and is not re-litigated here. Test tooling is added as devDependencies only; no new runtime dependency is introduced.
- **Where tests live.** Tests are co-located with the code they verify under `server/src/` (the convention recorded in spec 011), with shared helpers in a dedicated test support directory. Because they live under `src/`, the existing lint and formatting scripts and the TypeScript `include` of the server cover them automatically (there is no type-check script today; type-checking is run with the compiler in no-emit mode). The exact layout is a plan-level choice.
- **One command, run from the server package.** The repository has no root workspace, so `pnpm test` is run from `server/`.
- **Time-zone hazard, default.** If the clarification step leaves hazard (a) as "pin": the test pool pins one session time zone (UTC), fixtures carry explicit timestamps, and any production hardening (pinning the production session time zone or converting the column) is recorded as a follow-up rather than done here.
- **Cache-dependent paths.** Rate limiters are off in test mode (FR-029). The idempotency store follows FR-033. The suite never hangs when the chosen cache is unavailable.
- **CSRF.** CSRF protection stays enabled in the test environment and the request helper satisfies it (FR-028), so mutating requests pass the same checks as in production.
- **Migrations are not applied silently.** Whether the test command prepares the test database itself or only detects and instructs (FR-009) is a plan-level choice; either way nothing reads `PG_*` for the test database.
- **Test environment file.** The test environment file is local and git-ignored (the root `.gitignore` ignores every `.env*` file except `.env.example`). Unless a `.gitignore` exception is added, the required variables are documented in the test guide instead of a committed example file; the clarification step may decide otherwise.
- **Fixture randomness.** Determinism means outcome-determinism: tests must pass for any generated values and must not assert on generated values literally. Seeding the generator is optional.
- **Budgets.** The numbers in FR-036 are initial budgets for the reference developer machine (PostgreSQL 18.7 and Redis local, Docker not required). They may be tightened, not loosened, without a reviewed reason.
- **Behaviors observed while specifying.** Four further behaviors were found while reading the code for this spec; they are listed under "Observed behaviors" below. By default this spec does not fix them: the initial tests are written so that they neither depend on them nor assert them as correct, and each is recorded as a follow-up. The clarification step may pull any of them into the fix-or-pin decision.
- **Contract drift.** Where a documented contract disagrees with the implemented response (spec 011: `is_shared` versus `isShared`; snake-case versus camel-case pagination field names), tests follow the implemented response — what clients receive today — and the drift is recorded so the contract document can be corrected. No client code consumes these endpoints yet.
- **Constitution adherence.** Tests and test seams follow the constitution: TypeScript strict mode with shared types (Article I); parameterized SQL in every test query and the real authentication chain in API tests (Article II); any schema change delivered only as a db-migrate migration, should clarification decide "fix" for a hazard (Article IV); tiered rate limits untouched outside test mode (Article VI); cursor-pagination tests cover timestamp ties and never rely on count queries (Article VIII); SSRF-guard tests exercise the blocklist without touching real targets (Article IX); and the testing clause under Quality Standards is the gate this spec satisfies.

## Scope Boundaries (Out of Scope)

- Client (React) tests and Playwright browser end-to-end tests — a future client-testing spec.
- Spec 013 (notifications) — not implemented; nothing to test yet.
- CI pipeline wiring — the suite is CI-ready (one command, one exit code, no manual steps), but no pipeline is configured here.
- Performance benchmarks — latency targets, `EXPLAIN` plan checks and load runs stay manual.
- Rate-limiter enforcement itself (the `429` behavior) — limiters are disabled in test mode, so their enforcement is not exercised by this suite.
- Per-worker or containerized test databases (for example testcontainers) — a possible future CI hardening.
- Fixes to production behavior, except where the clarification step decides "fix" for a known hazard (FR-043).
- Production time-zone hardening (session time zone pinning or column-type migration), unless clarification pulls it in.

## Known Hazards and Observed Behaviors

### Known hazards (named by the tech lead; decision deferred to `/speckit.clarify` — FR-043)

| # | Hazard | Current behavior | How it was checked |
|---|--------|------------------|--------------------|
| (a) | Mixed timestamp types in the unified feed | `posts.updated_at` is `timestamp` without time zone; `shares.created_at` is `timestamptz`. The feed orders both as one column and compares them with a cursor parameter, so results depend on the database session time zone. The driver also turns a `timestamp` value into a JavaScript date using the Node process's time zone, while `timestamptz` values are absolute. On this machine both are UTC+7 (`Asia/Ho_Chi_Minh` in the database, reported as `Asia/Saigon` by Node); where the two differ, post timestamps can shift relative to shares and cursor pagination can skip posts | Column types read from the migrations; the driver's time-zone-dependent parsing verified by running it under three time-zone settings; the effect on feed order inferred from PostgreSQL's conversion rules, not executed |
| (b) | Stale counters after a cascade delete | Deleting a user removes their likes, comments and bookmarks through `ON DELETE CASCADE`. Only shares have counter triggers, so the like, comment and bookmark counts on other users' posts stay stale | Read from the migrations and models; not executed |
| (c) | Malformed activity cursor | A cursor without the pipe separator decodes to "no cursor", so the feed returns page one with 200. A cursor whose timestamp part is not a date becomes an invalid parameter; the database rejects the statement with a code that is not mapped, so the client gets 500. The Direct Message endpoints already answer 400 for a malformed cursor | Read from the feed model and the error classifier; the driver's serialization of an invalid date verified by running it; the database's rejection inferred, not executed |

### Observed behaviors (found while specifying; default is follow-up, not a fix here)

| # | Behavior | Effect on the tests | How it was checked |
|---|----------|---------------------|--------------------|
| O1 | Liking or bookmarking a post refreshes the post's update time, and that time is the unified feed's ordering key | A liked or bookmarked post moves to the top of the feed. Feed tests set viewer state first and timestamps afterwards, so they do not depend on it | Read from the like, bookmark and post models; not executed |
| O2 | The older paginated lists (who-shared, bookmark list, likes list, global post list) filter on the timestamp alone, without a unique tie-breaker in the filter | Rows that share a timestamp can be skipped, and an unknown cursor id is silently ignored. List tests use distinct timestamps; the gap is recorded | Read from the models; not executed |
| O3 | Error bodies differ by producer: the authentication middleware returns `message` and `error` without `success`, while the other producers return `success` plus `status`, `error` or `errors` | Tests assert the fields each response must contain and never assert the absence of envelope fields, so unifying the envelope later does not break them | Read from the middleware and response helpers; not executed |
| O4 | The spec 011 contract document disagrees with the implemented share responses (`is_shared` versus `isShared`; `next_cursor`/`has_more` versus `nextCursor`/`hasMore`) | Tests follow the implemented response; the drift is recorded so the contract document can be corrected | Read from the contract, the controller and the pagination helper; not executed |

### Facts that shape the design (checked against the code and the local machine; no decision needed)

- The role and permission dictionary is seeded by migrations, so a truncation reset must not wipe it (FR-013). Read from the migrations.
- Sending a message whose text contains a URL enqueues a background link-preview fetch, and image attachments are written to local storage, so API tests must stub the fetch and isolate the storage location (FR-014, FR-015). Read from the message controller.
- When the cache is unavailable, each rate-limited request waits about 200 ms before the limiter fails open, so disabling limiters in test mode is also what keeps API tests fast (FR-029). Read from the rate-limiter code.
- On the reference machine `post_it_test` does not exist yet, PostgreSQL 18.7 uses the session time zone `Asia/Ho_Chi_Minh`, and Redis is running locally. Checked live, read-only.

## Deferred Test Tasks Closed by This Spec

Task identifiers are those recorded in each spec's `tasks.md`.

- **Spec 011 (shares)** — T013 (share model), T014 (share controller), T016 (who-shared model), T017 (is-shared model), T018 (who-shared and is-shared controller), T020 (unshare model), T021 (unshare controller), T026 (feed integration), T027 (profile timeline), T028 (global discovery excludes shares) and the concurrency check T035 (100 parallel shares, exact count).
- **Spec 012 (direct messages)** — the manual gate checks for history pagination and read-on-open (T027), soft delete (T035), blocks and message requests and account-deletion anonymization (T039).
- **Stays manual** — latency targets, `EXPLAIN` plan checks and load runs (spec 011 T034, spec 012 T040).
- **Superseded notes** — three statements in the spec 011 task notes no longer match the implementation and are replaced by the implemented behavior: self-share answers `422` (not 409), unshare returns an action rather than a row count, and the is-shared endpoint returns `isShared`.
