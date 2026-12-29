# Implementation Plan: Server Hardening & Known Gaps

**Branch**: `015-server-hardening` | **Date**: 2026-12-25 | **Spec**: [spec.md](./spec.md)
**Input**: Feature specification from `/specs/015-server-hardening/spec.md` (37 FRs, 19 SCs, 0 `[NEEDS CLARIFICATION]` markers) and 4 reconciled checklists (`102/102` `[x]`).

**Companion Artifacts**: [research.md](./research.md) · [data-model.md](./data-model.md) · [quickstart.md](./quickstart.md) · [contracts/cursors-and-pagination.md](./contracts/cursors-and-pagination.md) · [contracts/error-and-auth-envelopes.md](./contracts/error-and-auth-envelopes.md) · [contracts/upload-and-media.md](./contracts/upload-and-media.md)

## Summary

Spec 015 hardens the Express + PostgreSQL 15+ server and closes every known gap pinned or observed by Spec 014 (`FR-043a`, `FR-043b`, `O1`–`O6`, `N1`–`N3`, `N6`–`N8`, `T080`) plus the three Area 6 security findings (`FR-035`–`FR-037`). The design uses **two focused `db-migrate` migrations** (isolating `ACCESS EXCLUSIVE` `timestamptz` rewrites from DML backfill and trigger creation), **startup-option UTC pool pinning** (`options: '-c TimeZone=UTC'`), **single-`PoolClient` propagation** across all transactional helpers (fixing 7 nested checkouts + `ReportModel.getById` + atomic `rotateToken`), **a transaction-scoped advisory lock** guarding system-wide last-active `super_admin` preservation across all 4 paths, **strict UTC ISO-8601 + key-format cursor validation** with microsecond preservation and `O2` composite tie-breakers, **typed `AppError` parity & timing-equalized login**, **hard-isolated UUIDv4 uploads** behind a dedicated `uploadLimiter`, **dead-guard & `ts-node` removal**, and **expanded `MEASURED_SETS` coverage ratchets**. Zero client (`client/`) changes are required.

## Technical Context

**Language/Version**: TypeScript 5.9 (strict mode), Node.js 24, ESM (`"type": "module"`, `NodeNext`)
**Primary Dependencies**: Express 4.22, `pg` 8.18, `db-migrate` 0.11 + `db-migrate-pg`, `express-validator` 7.3, `express-rate-limit` 8.3 + `rate-limit-redis`, `ioredis` 5.10, `multer` 1.4.5-lts.1, `file-type` 22, `bcryptjs` 3.0.3, `jsonwebtoken` 9, `helmet` 7.2, `tsx` 4.21
**Storage**: PostgreSQL 15+ (raw parameterized SQL, no ORM; `db-migrate` migrations in `server/migrations/`), Redis (rate limits & RBAC permission cache; in-process fake in test mode), local filesystem via `UPLOAD_STORAGE_DIR` and `DM_STORAGE_DIR`
**Testing**: Vitest 5.1 (`setup` -> `unit` -> `model` -> `api`), `@vitest/coverage-v8` (`COVERAGE_THRESHOLDS` from `server/tests/helpers/coverageSets.ts`), `supertest` 7.3, real PostgreSQL `post_it_test` via `useTestDatabase()` (zero mocked `pg`)
**Target Platform**: Node.js Linux/macOS server (local dev: macOS + local PostgreSQL 15+ defaulting to `Asia/Ho_Chi_Minh`)
**Project Type**: Backend web service hardening (`server/` only; `client/` untouched but for one condition in its response interceptor, 2026-12-28)
**Performance Goals**: Zero connection timeouts across 100 consecutive 100-request cold-pool bursts (`max: 20`); single-query UTC pinning (zero extra round-trip per connection); zero `SELECT COUNT(*)` on cursor-paginated lists
**Constraints**: All DB schema changes via reversible `db-migrate` migrations; `DATABASE_URL` guard refuses `migrate:up`/`migrate:down`/`migrate:test`; zero nested `pool.connect()` inside transactions; zero password hashes in any response; `server/public/` & `server/storage/` untouched by tests
**Scale/Scope**: 2 new migrations, ~28 modified/new server files across `src/`, 45 dead guards removed across 11 controllers, 15+ test files created/updated, 0 client files modified, 37 FRs / 19 SCs

## Constitution Check

*GATE: Evaluated against `.specify/memory/constitution.md` (v1.7.0) before Phase 0 and re-checked post-design.*

| Article / Standard | Requirement | Pre-Design | Post-Design | Design Proof |
|---|---|:---:|:---:|---|
| **I. Full-Stack TypeScript Strictness** | Strict TS, no `any`, shared `T*`/`I*` types | PASS | PASS | Centralized `types/cursor.ts`, `TSafeUser`/`TPublicUser`/`TUpdateUserInput` in `types/users.ts`; both `typecheck` and `tsc --noEmit -p tsconfig.json` gated |
| **II. Security & Authentication Priority** | Atomic token rotation, reuse revocation, no account enumeration, no password hash leakage, `current_password` check, parameterized SQL | PASS | PASS | `RefreshTokenModel.rotateToken` single tx + `verifyTokenStatus`/`revokeAllUserTokens` on reuse (`FR-013`); timing-equalized `401` login (`FR-022`); `PUBLIC_USER_COLUMNS`/`SELF_USER_COLUMNS` (`FR-036`); `FOR UPDATE` `current_password` check (`FR-037`) |
| **III. Component-Driven UI & State Management** | Frontend modularity | PASS | PASS | N/A — `client/` is untouched but for one condition in `client/src/api/axiosInstance.ts`, which leaves the `401` of a refused login (FR-022) to the page instead of reading it as an expired session (2026-12-28); verified `O3`, `O1`, `O4`, `FR-036`, `FR-037` compatibility of the envelopes, and the same interceptor meets the `401` of FR-037 in Phase D |
| **IV. Relational Data Integrity** | `db-migrate` only, transactional safety, **single `PoolClient` per transaction**, no leaked DB structure | PASS | PASS | Two atomic `db-migrate` migrations (`FR-001`, `FR-008`, `FR-009`); `externalClient?: PoolClient` propagation across 7 methods + `ReportModel.getById` (`FR-012`); `pg_advisory_xact_lock` (`FR-020`); `pgError.ts` sanitizes all `503`/`4xx` bodies |
| **V. Predictable RESTful API Design** | REST semantics, unified `success`/`message` envelope | PASS | PASS | `success: false` added to `middlewares/auth.ts` (8), `middlewares/auth/requirePermission.ts` (6), and `utilities/auth-helpers.ts` (`handleInvalidToken`, `sendAuthStatusResponse` `false`/`true`) with byte-identical existing fields (`FR-023`) |
| **VI. Tiered Rate Limiting** | Env-configured tiers mounted before handlers, `429` + `Retry-After` + `OR-002` log | PASS | PASS | Dedicated `uploadLimiter` (`RATE_LIMIT_UPLOAD_WINDOW_MS`/`MAX`, default 10 req/min/user) mounted after `authorizeUser` (`FR-027`) |
| **VII. File Upload Validation & Content Security** | Magic bytes, 5 MB cap, reject unsafe paths (never sanitize) | PASS | PASS | `validateOriginalFilename` rejects `/`, `\`, `..`, `\0`, `%2e%2e`, `%2f`, `%5c` (`FR-024`); UUIDv4 + verified ext including `'image/gif': 'gif'` (`FR-026`); `UPLOAD_STORAGE_DIR` containment + `nosniff` (`FR-025`, `FR-026`) |
| **VIII. Frontend Efficiency & Performance** | Keyset cursor pagination, zero `SELECT COUNT(*)` | PASS | PASS | Strict `messageCursor` (`FR-016`), µs `activityCursor` (`FR-017`), `O2` composite keysets + `limit <= 50` + backward slice fix (`FR-018`) |
| **IX. Outbound Request Safety** | SSRF protections unchanged; preview media validation | PASS | PASS | Spec 012 link preview fetch untouched; `N3` capability-URL rule for `previews` and participant-scoped `404` for `attachments` proven by tests (`FR-029`) |
| **Quality Standards (Testing, Comments)** | Fail-closed `pnpm test`, coverage follows change, `AGENTS.md` Comment Rules | PASS | PASS | Pin tests converted (`FR-003`, `FR-033`); `MEASURED_SETS` expanded; 6 fault-injection checks (`SC-016`); `AGENTS.md` Comment Rules enforced |
| **Development Workflow** | Speckit First, Conventional Commits (imperative ≤50 chars + concise bullets) | PASS | PASS | Plan produced before Step 6/8; atomic phase commits proposed for user approval |

Zero violations. Complexity Tracking is empty.

## Project Structure

### Documentation (this feature)

```text
specs/015-server-hardening/
├── spec.md                                 # Reconciled requirements (37 FRs, 19 SCs, 0 markers)
├── plan.md                                 # This file
├── research.md                             # Phase 0 decisions & empirical measurements (R1–R13)
├── data-model.md                           # Migrations 1–2 verbatim SQL, trigger/lock diagrams, TS types
├── quickstart.md                           # Phase A–E gates, dev DB snapshots, 6 fault checks
├── contracts/
│   ├── cursors-and-pagination.md           # FR-016..FR-019, FR-030 wire contracts
│   ├── error-and-auth-envelopes.md         # FR-015, FR-020..FR-023, FR-035..FR-037 wire contracts
│   └── upload-and-media.md                 # FR-024..FR-029 wire contracts
├── checklists/                             # Reconciled 102/102 [x]
│   ├── requirements.md
│   ├── backend.md
│   ├── api.md
│   └── security.md
└── tasks.md                                # Phase 2 output (/speckit-tasks — NOT created here)
```

### Source Code (repository root)

```text
server/
├── package.json                            # migrate:up/down -> src/scripts/migrate.ts; remove ts-node
├── tsconfig.json                           # remove ts-node block
├── TESTING.md                              # update known gaps, exclusions, upload auth line (G16)
├── migrations/
│   ├── 20261225000001-convert-timestamps-to-timestamptz.js
│   ├── 20261225000002-counter-maintenance-triggers.js
│   └── sqls/
│       ├── 20261225000001-convert-timestamps-to-timestamptz-{up,down}.sql
│       └── 20261225000002-counter-maintenance-triggers-{up,down}.sql
├── src/
│   ├── app.ts                              # express.static(resolveUploadStorageRoot()) + nosniff
│   ├── index.ts                            # warmPool() startup call
│   ├── configs/config.ts                   # parsePositiveInt, upload_storage_dir, uploadLimiter vars
│   ├── database/pool.ts                    # options: '-c TimeZone=UTC', export warmPool()
│   ├── scripts/migrate.ts                  # new: N6 DATABASE_URL-guarded migrate:up/down CLI
│   ├── types/
│   │   ├── cursor.ts                       # new: TMessageCursorKeyFormat, TCompositeCursor, TActivityCursor
│   │   └── users.ts                        # TSafeUser, TPublicUser, TUpdateUserInput
│   ├── utilities/
│   │   ├── activityCursor.ts               # µs string encode + strict UTC ISO & UUID decode
│   │   ├── messageCursor.ts                # strict base64url + exact keys + keyFormat check
│   │   ├── cursorValidation.ts             # new: shared strict UTC ISO, calendar, UUID, conv_key helpers
│   │   ├── migrateGuard.ts                 # new: shared N6 DATABASE_URL refusal guard
│   │   ├── pagination.ts                   # fix backward-reversed leading probe slice
│   │   ├── passwords.ts                    # add cached getDummyHash() for timing equalization
│   │   ├── pgError.ts                      # classify pg-pool timeout errors as POOL_TIMEOUT -> 503
│   │   ├── uploadValidation.ts             # validateOriginalFilename, resolveUploadStorageRoot, gif map
│   │   ├── auth-helpers.ts                 # success: false/true on handleInvalidToken & sendAuthStatusResponse
│   │   └── build-update-query.ts           # RETURNING SELF_USER_COLUMNS, TUpdateUserInput (no current_password)
│   ├── middlewares/
│   │   ├── auth.ts                         # success: false on all 8 responses + require decodedUser.id
│   │   ├── auth/requirePermission.ts       # success: false on its 5 refusals; its own failure goes to the error middleware
│   │   ├── error.ts                        # Retry-After: 5 header on classified 503 responses
│   │   ├── rateLimiter.ts                  # uploadLimitHandler + uploadLimiter
│   │   └── validations/
│   │       ├── activityCursor.ts           # reuse strict decodeActivityCursor
│   │       └── userAuth.ts                 # remove login lookup/check, drop .escape(), add max/alphabet
│   ├── routes/apis/upload.routes.ts        # mount uploadLimiter, reject bad names, UUIDv4, UPLOAD_STORAGE_DIR
│   ├── models/
│   │   ├── auth.ts                         # dummy bcrypt, 401/403 AppError, single client, inTransaction flag
│   │   ├── bookmark.ts                     # remove counter/updated_at UPDATE, AppError 404, O2 tie-break
│   │   ├── comments.ts                     # remove counter UPDATE, AppError 404 vs 403
│   │   ├── follow.ts                       # remove counter UPDATEs
│   │   ├── like.ts                         # remove counter/updated_at UPDATE, AppError 404, O2 tie-break
│   │   ├── message.ts                      # pass 'conversation_key' vs 'uuid' to decodeCompositeCursor
│   │   ├── post.ts                         # checkPostExist(id, conn), remove tag decrement, AppError 404, µs feed, O2 index
│   │   ├── refreshToken.ts                 # createToken(..., externalClient?) + verifyTokenStatus + atomic rotateToken
│   │   ├── report.ts                       # getById(reportId, externalClient?)
│   │   ├── role.ts                         # AppError 404/403/409, assertNotLastActiveSuperAdmin (advisory lock)
│   │   ├── share.ts                        # O2 tie-break + 400 invalid cursor, drop redundant BEGIN/COMMIT
│   │   ├── tag.ts                          # remove counter UPDATEs & decrementPostCount, sort syncPostTags
│   │   └── user.ts                         # single client, PUBLIC/SELF projections, FR-020 delete guard, FR-037 update check
│   └── controllers/                        # remove 45 dead guards across 11 controllers; remove str matching in
│                                           # bookmarks, comments, posts, roles, auth; clamp posts.index limit to 50;
│                                           # pass connection in reports.controller.ts:46
└── tests/
    ├── helpers/
    │   ├── coverageSets.ts                 # expand MEASURED_SETS + add middlewares/routes layers + glob fix
    │   ├── globalSetup.ts                  # isolate temp UPLOAD_STORAGE_DIR
    │   ├── setup.ts                        # inject('uploadDir') -> process.env.UPLOAD_STORAGE_DIR
    │   ├── types.ts                        # ProvidedContext.uploadDir + TCoverageLayer middlewares/routes
    │   └── migrateTestDatabase.ts          # reuse src/utilities/migrateGuard.ts
    ├── unit/                               # migrateGuard, activityCursor, messageCursor, pagination,
    │                                       # uploadValidation, uploadAuth, authFingerprint, rateLimiterHandler
    ├── model/                              # timestamps.pin, staleCounts.pin, singleConnection, refreshToken,
    │                                       # poolResilience, post.feed, share, bookmark, like, user
    └── api/                                # auth.api, roles.api, users.api, upload.api, bookmarks.api,
                                            # posts.feed.api, shares.api, message.api, error.api
```

**Structure Decision**: Existing monorepo layout (`server/` + `client/`). All changes stay inside `server/` (plus `specs/011-shares-reposts/contracts/shares-api.md` verification and `AGENTS.md`). One file under `client/` changes, outside every task, on 2026-12-28: `client/src/api/axiosInstance.ts`, whose interceptor leaves the `401` of a refused login to the login page (spec.md, Session 2026-12-28).

---

## Architecture Summary (Areas 1–5)

1. **Migration Design (Article IV)**: Two separate `db-migrate` migrations (`20261225000001` for `timestamptz` conversion, `20261225000002` for 10 counter triggers + backfill + 4 `CHECK >= 0` constraints) isolate `ACCESS EXCLUSIVE` column-type table rewrites from DML backfill and trigger DDL. Both run inside the transaction `db-migrate` opens around a migration and its `migrations` row (the SQL files carry no `BEGIN` or `COMMIT` of their own), with explicit `SET LOCAL lock_timeout` / `statement_timeout`, preserve all defaults/constraints/indexes/triggers, and provide clean symmetric `down.sql` rollbacks. `follows` triggers lock `users` in ascending `user_id` order to prevent mutual-follow deadlocks; child `ON DELETE CASCADE` triggers safely affect 0 rows when the parent post is already gone. Full SQL in [data-model.md](./data-model.md).
2. **Connection & Transaction Architecture (Article IV)**: `pool.ts` pins `options: '-c TimeZone=UTC'` at connection startup (zero extra round-trip) and exports `warmPool()` invoked from `index.ts` with graceful `.catch()` warning logging. All 7 nested-checkout methods plus `ReportModel.getById` propagate `externalClient?: PoolClient`. `RefreshTokenModel.rotateToken` becomes atomic in one transaction, and `verifyTokenStatus` + `revokeAllUserTokens` enforce reuse-detection revocation in `auth.controller.ts` (Article II). Cold-pool bursts are hardened by removing unnecessary `BEGIN`/`COMMIT` on read-only list queries, validating `DB_CONNECTION_TIMEOUT_MS` as a positive integer, classifying `pg-pool` timeout errors as `POOL_TIMEOUT` -> HTTP `503` with `Retry-After: 5`. `N6` guard (`migrateGuard.ts` + `scripts/migrate.ts`) fails closed on `migrate:up`, `migrate:down`, and `migrate:test`.
3. **Cursors, Keysets & Envelopes (Articles V, VIII)**: Shared strict UTC ISO-8601 + calendar round-trip validator (`YYYY-MM-DDTHH:mm:ss(.sss|.ssssss)Z`, max 512 chars). `messageCursor` checks exact JSON keys and route-specific `keyFormat` (`'uuid'` vs canonical `'conversation_key'`). `activityCursor` preserves 6-digit PostgreSQL microseconds via `to_char` + direct string binding and validates UUID `id`. `O2` lists add composite `(timestamp, id)` tuple predicates, scoped anchor validation (`400` if missing/malformed), `limit <= 50` clamping, and optional `probeAtStart` on `createPaginationResult` for reversing callers. `O1` keeps `posts.updated_at` as creation/edit time only. `O3` adds `success: false` to `middlewares/auth.ts` (8), `middlewares/auth/requirePermission.ts` (6), and `utilities/auth-helpers.ts` (`handleInvalidToken`, `sendAuthStatusResponse` `false`/`true`) without altering existing fields or breaking `client/src/`. Full specs in [contracts/cursors-and-pagination.md](./contracts/cursors-and-pagination.md) and [contracts/error-and-auth-envelopes.md](./contracts/error-and-auth-envelopes.md).
4. **RBAC, Error, Area 6 & Upload Hardening (Articles II, VI, VII, IX)**: `RoleModel.assertNotLastActiveSuperAdmin` acquires `pg_advisory_xact_lock(hashtext('post_it:super_admin_guard'))` inside the caller's transaction to serialize self-revoke, other-revoke, account delete, and `assignRole('banned')`, excluding `banned` holders from active counts (`FR-020`). Typed `AppError`s eliminate every `500 → 404/403` mismatch (`FR-021`), and timing-equalized `AuthModel.login` eliminates account enumeration (`FR-022`). Area 6 removes `.escape()` and adds maxima/`user_name` alphabet (`FR-035`), strips `password` from all responses and `email` from public user lookups (`FR-036`), and enforces `current_password` on email/password changes under `FOR UPDATE` (`FR-037`). `POST /api/upload` adds `uploadLimiter` (10 req/min/user), rejects traversal `originalname`, resolves `UPLOAD_STORAGE_DIR` with containment checks, maps `'image/gif': 'gif'`, generates UUIDv4 filenames, and serves `/api/images` with `nosniff`. Full specs in [contracts/upload-and-media.md](./contracts/upload-and-media.md).
5. **Phased Delivery (`A–E`)**: Five category-aligned phases (each Track `8A`, `≤ 3` heavy domain skills + `caveman-commit`), detailed below.

---

## Phased Delivery Plan (`Phases A–E`)

| Phase | Name | Primary Category | Track | Skills (`≤ 3` heavy + commit) | Scope & FRs | Phase Gate |
| :---: | :--- | :--- | :---: | :--- | :--- | :--- |
| **A** | DB Schema, Triggers & Pool UTC | Database / Schema / Migrations | `8A` | `database-migration`, `supabase-postgres-best-practices`, `tdd`, `caveman-commit` | Migrations 1 & 2, `pool.ts` UTC `options`, model counter `UPDATE` removals (`like`, `bookmark`, `comments`, `follow`, `tag`, `post.delete`), convert `timestamps.pin.test.ts` & `staleCounts.pin.test.ts` (`FR-001`–`FR-011`, `FR-019`) | `migrate:test` `up -> down -> up`; pin tests pass across `UTC`, `Asia/Ho_Chi_Minh`, `America/New_York`; full static/test gate |
| **B** | Single-Client Transactions, Pool Resilience, `N6`, RBAC & Errors | Backend / API / Business Logic | `8A` | `tdd`, `nodejs-backend-patterns`, `error-handling-patterns`, `caveman-commit` | `externalClient` across 7 methods + `ReportModel.getById`, atomic `rotateToken` + `verifyTokenStatus`/`revokeAllUserTokens` on reuse, `inTransaction` tidy, `parsePositiveInt`, `warmPool()` (graceful catch) in `index.ts`, drop redundant read-only `BEGIN`/`COMMIT`, `POOL_TIMEOUT` -> `503` + `Retry-After`, `migrateGuard.ts` + `scripts/migrate.ts`, `RoleModel.assertNotLastActiveSuperAdmin` advisory lock + remove `checkNotLastSuperAdmin`, `500 → 404/403/401` parity & timing-equalized login (`FR-012`–`FR-015`, `FR-020`–`FR-022`) | `N6` refusal checks; `singleConnection.test.ts` (`max: 1`); `rotateToken` fault + reuse tests; 100×100 cold-pool burst; 100 concurrent `super_admin` revoke/ban tests; full static/test gate |
| **C** | Strict Cursors & Keyset Pagination | Backend / API / Business Logic | `8A` | `nodejs-backend-patterns`, `typescript-advanced-types`, `tdd`, `caveman-commit` | `types/cursor.ts`, `cursorValidation.ts`, strict `messageCursor` (`uuid` vs `conversation_key`), µs + UUID `activityCursor`, `O2` composite tie-breakers + `400` invalid cursor + `limit <= 50` clamp, `createPaginationResult` optional `probeAtStart`, `O1` feed stability proof (`FR-016`–`FR-019`) | Malformed cursor `400` tests, sub-ms feed & `O2` tie forward/backward tests, `posts.updated_at` immutability tests; full static/test gate |
| **D** | Upload Isolation, Auth Envelope, Area 6 & Hygiene | Auth & Security + Refactoring / Bugfix | `8A` | `tdd`, `security-audit`, `safe-refactor`, `caveman-commit` | `FR-035` registration rules, `FR-036` password hash/email projections (`build-update-query.ts` + `users.controller.ts` generics), `FR-037` `current_password` check, `O3` `auth.ts` (8) + `requirePermission.ts` (6) + `auth-helpers.ts` `success`, `O6` `UPLOAD_STORAGE_DIR` (`types.ts`/`setup.ts`/`globalSetup.ts`) + `validateOriginalFilename` + UUIDv4 + `.gif` + `uploadLimiter` + `nosniff`, `N3` DM media tests, `N7` 45 dead guards removed (isolated commit inside Phase D), `N8` `ts-node` removed (`FR-023`–`FR-029`, `FR-031`, `FR-032`, `FR-035`–`FR-037`) | `upload.api.test.ts`, `server/public/` & `server/storage/` clean, `rg` 0 dead guards, `rg` 0 `ts-node`, recursive no-password-hash assertion; full static/test gate |
| **E** | Ratchet, Contracts, Docs & Final Verification | Unit & Integration Testing / Lint | `8C` | `tdd`, `verify-and-stop`, `caveman-commit` | `O4` final verification of `specs/011-shares-reposts/contracts/shares-api.md` (`validateShare` `:62`, `is_shared` `:109`), `TCoverageLayer` + `MEASURED_SETS` expansion (incl. `middlewares`/`routes`) + single-file glob fix in `coverageSets.ts`, `server/TESTING.md` update (`G16` `:138` + exclusions removed + measured percentages), 6 fault-injection checks (`SC-016`), full gates & dev DB snapshot (`FR-030`, `FR-033`, `FR-034`) | `pnpm run test:coverage` exit `0`; 6/6 fault checks caught & reverted; dev DB `sessions` unchanged; all 6 binding gates exit `0` |

> Each phase runs in its own fresh chat session per the playbook's `Step 8` rule. Phase D keeps the 45 mechanical dead-guard removals (`FR-031`) as its own atomic commit for clean review (`spec.md` Assumptions).

---

## Updated `MEASURED_SETS` Coverage Ratchet Targets (`FR-033`)

Thresholds **only ever rise**; no file ever leaves `MEASURED_SETS`. Fix `toThresholdGlob` in `server/tests/helpers/coverageSets.ts` for single-file directories (`names.length === 1`), and extend `TCoverageLayer` in `server/tests/helpers/types.ts:19` to `'utilities' | 'models' | 'controllers' | 'middlewares' | 'routes'`.

| Layer | Threshold | Existing Files (Retained) | Newly Promoted Files (Spec 015) |
|---| :---: | :--- | :--- |
| `utilities` | **90%** | `src/utilities/pagination.ts`, `src/utilities/extractHashtags.ts`, `src/utilities/pgError.ts`, `src/utilities/uploadValidation.ts` | `src/utilities/activityCursor.ts`, `src/utilities/messageCursor.ts`, `src/utilities/cursorValidation.ts`, `src/utilities/migrateGuard.ts`, `src/utilities/passwords.ts`, `src/utilities/build-update-query.ts`, `src/utilities/auth-helpers.ts` |
| `models` | **80%** | `src/models/share.ts`, `src/models/like.ts`, `src/models/bookmark.ts`, `src/models/message.ts` | `src/models/user.ts`, `src/models/post.ts`, `src/models/auth.ts`, `src/models/refreshToken.ts`, `src/models/comments.ts`, `src/models/role.ts`, `src/models/follow.ts`, `src/models/tag.ts` |
| `controllers` | **70%** | `src/controllers/shares.controller.ts`, `src/controllers/message.controller.ts` | `src/controllers/roles.controller.ts`, `src/controllers/auth.controller.ts`, `src/controllers/users.controller.ts`, `src/controllers/bookmarks.controller.ts`, `src/controllers/comments.controller.ts`, `src/controllers/posts.controller.ts`, `src/controllers/likes.controller.ts` |
| `middlewares` | **70%** | *(new layer)* | `src/middlewares/auth.ts`, `src/middlewares/auth/requirePermission.ts`, `src/middlewares/error.ts`, `src/middlewares/rateLimiter.ts`, `src/middlewares/validations/activityCursor.ts`, `src/middlewares/validations/userAuth.ts` |
| `routes` | **70%** | *(new layer)* | `src/routes/apis/upload.routes.ts` |

*Phase E (`T046`/`T047`) records the exact final measured coverage percentages for every promoted file in `server/TESTING.md` (no baseline percentages are assumed before Step 8 runs). Per `spec.md` Edge Cases, if any newly added file cannot reach its layer threshold after reasonable tests, report the measured percentage and propose targeted tests or a reviewed tech-lead decision — never silently exclude a file or lower a threshold.*

Remove the intentional-exclusion notes for `activityCursor.ts` and `messageCursor.ts` from both `server/tests/helpers/coverageSets.ts:8-9` and `server/TESTING.md:107-111`, and fix the stale `POST /api/upload` auth line in `server/TESTING.md:138` (`G16`).

---

## Traceability Matrix (`FR-001`–`FR-037`, `SC-001`–`SC-019`)

| Requirement | Success Criteria | Phase | Primary Files | Verification |
|---|---|---|---|---|
| `FR-001` | `SC-002` | A | `migrations/20261225000001-*` | `migrate:test` `up->down->up` + `information_schema` |
| `FR-002` | `SC-001` | A | `src/database/pool.ts` | `SHOW TimeZone` = `UTC` test |
| `FR-003` | `SC-001` | A | `tests/model/timestamps.pin.test.ts` | 3-zone feed/timeline/post invariance |
| `FR-004` | `SC-001` | A | `migrations/20261225000001-*` | ISO-8601 UTC response format assertions |
| `FR-005` | `SC-003` | A | `migrations/20261225000002-*` | Exact counter checks across all 6 cols + shares |
| `FR-006` | `SC-003` | A | `migrations/20261225000002-*` | User/post/comment-reply/tag cascade tests |
| `FR-007` | `SC-003` | A | `migrations/20261225000002-*`, models | `GREATEST(0, ...)` & no-op idempotency tests |
| `FR-008` | `SC-003` | A | Migration 2 + `like`, `bookmark`, `comments`, `follow`, `tag`, `post` | Trigger presence + no double-count tests |
| `FR-009` | `SC-003` | A | Migration 2 backfill | Seeded drifted counters (incl. shares) reconciled |
| `FR-010` | `SC-003` | A, B | Migration 2 (`follows` lock order) + `pgError.ts` | 100 concurrent toggles + concurrent deletes |
| `FR-011` | `SC-010` | A, C | Migration 2 + `like.ts`, `bookmark.ts` | `posts.updated_at` & `users.updated_at` unchanged |
| `FR-012` | `SC-004` | B | `user.ts`, `post.ts`, `auth.ts`, `refreshToken.ts`, `report.ts`, `reports.controller.ts` | `tests/model/singleConnection.test.ts` (`max: 1`) |
| `FR-013` | `SC-005` | B | `src/models/refreshToken.ts`, `src/controllers/auth.controller.ts` | Mid-tx failure injection + reuse revocation test (`refresh-token`, `is-authenticated`) |
| `FR-014` | `SC-006` | B | `utilities/migrateGuard.ts`, `scripts/migrate.ts`, `package.json`, `migrateTestDatabase.ts` | Shell, `""`, and `.env` `DATABASE_URL` refusal tests |
| `FR-015` | `SC-007` | B | `config.ts`, `pool.ts`, `index.ts`, `pgError.ts`, `error.ts` | 100×100 cold-pool burst + forced timeout `503`/`Retry-After` |
| `FR-016` | `SC-008` | C | `types/cursor.ts`, `cursorValidation.ts`, `messageCursor.ts`, `message.ts` | Malformed/cross-format DM cursor `400` tests |
| `FR-017` | `SC-008`, `SC-009` | C | `activityCursor.ts`, `validations/activityCursor.ts`, `post.ts` | Sub-ms feed/timeline & legacy ms cursor tests |
| `FR-018` | `SC-008`, `SC-009` | C | `share.ts`, `bookmark.ts`, `like.ts`, `post.ts`, `posts.controller.ts`, `pagination.ts` | Tie boundary `next`/`previous`, `400` bad cursor, `limit=50` cap |
| `FR-019` | `SC-010` | A, C | `like.ts`, `bookmark.ts` | Toggle leaves `posts.updated_at` & feed order unchanged |
| `FR-020` | `SC-011` | B | `role.ts`, `roles.controller.ts`, `user.ts` | 100 concurrent mutual revokes/bans, delete, `409` already banned |
| `FR-021` | `SC-012` | B | `post.ts`, `bookmark.ts`, `like.ts`, `comments.ts`, `role.ts` + controllers | `404`/`403`/`409` status parity (0 `500`s) |
| `FR-022` | `SC-012` | B | `userAuth.ts`, `passwords.ts`, `auth.ts`, `auth.controller.ts` | Byte-identical `401`, dummy bcrypt spy, banned `403` after auth |
| `FR-023` | `SC-013` | D | `src/middlewares/auth.ts`, `src/middlewares/auth/requirePermission.ts`, `src/utilities/auth-helpers.ts` | All 8 `auth.ts` + 6 `requirePermission.ts` + `auth-helpers.ts` responses include `success` + exact existing fields |
| `FR-024` | `SC-014` | D | `uploadValidation.ts`, `upload.routes.ts` | `/`, `\`, `..`, `\0`, `%2e%2e`, `%2f`, `%5c` -> `400` |
| `FR-025` | `SC-014` | D | `config.ts`, `uploadValidation.ts`, `upload.routes.ts`, `app.ts`, `globalSetup.ts` | Temp `UPLOAD_STORAGE_DIR`, containment, `500` no leak |
| `FR-026` | `SC-014` | D | `uploadValidation.ts`, `upload.routes.ts`, `app.ts` | UUIDv4 + verified ext, `.gif` mapped (DM stays 3-type), `nosniff` |
| `FR-027` | `SC-014` | D | `config.ts`, `rateLimiter.ts`, `upload.routes.ts` | `uploadLimiter` mounted, env config, `429` + `OR-002` log |
| `FR-028` | `SC-014` | D | `upload.routes.ts` | `401`, folder `400`, MIME `400`, 5 MB `413`, `data` path preserved |
| `FR-029` | `SC-014` | D | `message.controller.ts` (proven by tests) | `attachments` participant `404`, `previews` capability URL, `401`, traversal |
| `FR-030` | `SC-015` | E | `specs/011-shares-reposts/contracts/shares-api.md` | Field-by-field parity check |
| `FR-031` | `SC-015` | D | 11 files under `src/controllers/` | `rg` 0 dead guards + unauth `401` route checks |
| `FR-032` | `SC-015` | D | `server/package.json`, `pnpm-lock.yaml`, `tsconfig.json` | `rg` 0 `ts-node` + all gates pass |
| `FR-033` | `SC-016` | E | `tests/helpers/types.ts`, `tests/helpers/coverageSets.ts`, `server/TESTING.md` | `test:coverage` exit `0` (incl. `middlewares`/`routes`), pin tests converted, `G16` fixed |
| `FR-034` | `SC-016` | E | All modified server files | 6 fault checks + all 6 binding gates exit `0` |
| `FR-035` | `SC-017` | D | `src/middlewares/validations/userAuth.ts` | Raw `O'Brien`/`&` stored, max 30/50/64, alphabet, legacy login OK |
| `FR-036` | `SC-018` | D | `src/models/user.ts`, `src/types/users.ts` | Recursive no-password-hash helper + `email` omitted on public routes |
| `FR-037` | `SC-019` | D | `src/models/user.ts`, `src/utilities/build-update-query.ts` | `400` omitted/empty, `401` wrong, `200` valid/unchanged-email/bio |

## Complexity Tracking

N/A — zero Constitution violations across Articles I–IX, Quality Standards, and Development Workflow.
