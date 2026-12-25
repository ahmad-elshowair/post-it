# Security & Testing Requirements Quality Checklist: Server Hardening & Known Gaps

**Purpose**: Validate completeness, clarity, consistency, and measurability of Spec 015 requirements for RBAC `super_admin` preservation, error status parity, login disclosure prevention, upload isolation, DM preview media access, registration/credential/privacy hardening, dead-code hygiene, pin-test conversion, and coverage ratchets before planning.
**Created**: 2026-12-25
**Reconciled**: 2026-12-25 (Step 4b — 30/30 verified)
**Feature**: [spec.md](../spec.md)
**Constitution Baseline**: v1.7.0 (Articles I, II, IV, V, VI, VII, IX; Quality Standards)

## RBAC Last Active `super_admin` Invariant

- [x] CHK001 Are all 4 paths that could remove or deactivate the last active `super_admin` explicitly guarded (self-revocation, revoking another holder, deleting the last active holder's account, assigning `banned` via `POST /api/roles/:userId/assign`)? [Completeness, Spec FR-020, SC-011]
- [x] CHK002 Is the definition of an "active `super_admin` holder" consistently excluding users who also hold `banned` across all 4 guarded paths and `GLOSSARY.md`? [Consistency, Spec FR-020, Key Entities]
- [x] CHK003 Is the concurrency serialization requirement unambiguous (same connection and transaction, proving at least one active holder survives `100` concurrent mutual revocations or bans when exactly two active holders exist)? [Measurability, Spec FR-020, SC-011]
- [x] CHK004 Are edge cases for `POST /api/roles/:userId/assign` specified (banning an already-banned `super_admin` -> `409`, missing target user or role -> `404`, self-ban when sole active holder -> `403`)? [Edge Case, Spec FR-020, FR-021]
- [x] CHK005 Is the `super_admin` self-revocation relaxation consistent with Spec 005 `FR-013` (allowed when another active `super_admin` exists, refused with `403` when sole active holder)? [Consistency, Spec FR-020]

## Error Status Parity (`500 → 404/403`) & Information Disclosure

- [x] CHK006 Are all 6 non-login error-mapping sites explicitly enumerated (`PostModel.fetchPostById`, `BookmarkModel.toggle`, `LikeModel.like`, `CommentModel.update`/`delete`, `RoleModel` get/update/delete/revoke, plus preventing `post.ts` re-wrapping typed errors into plain `Error`)? [Completeness, Spec FR-021, SC-012]
- [x] CHK007 Is the rule forbidding controllers from determining HTTP status by matching caught error message text clearly established, alongside preserving `403` on built-in role deletion? [Clarity, Spec FR-021]
- [x] CHK008 Are requirements explicit that database/SQL internals (table names, column names, constraints, stack traces) are never leaked in `400`/`401`/`403`/`404`/`500`/`503` bodies? [Completeness, Constitution Article IV, Spec FR-021]
- [x] CHK009 Does `FR-022` require moving login credential verification out of `loginValidation` so unknown email and wrong password both reach the same handler path and return byte-identical `401` bodies? [Completeness, Spec FR-022, SC-012]
- [x] CHK010 Is timing-equalization on unknown-email login measurable (requiring the password check to run against a cost-matched dummy hash using the same `SALT_ROUNDS` / `PEPPER` path so response timing does not enumerate accounts)? [Measurability, Clarity, Spec FR-022, SC-012]
- [x] CHK011 Is suspension ordering strictly specified: wrong password on a suspended account MUST return the same `401`, and `403` is returned *only* after valid credentials are proven? [Consistency, Spec FR-022, Edge Cases]
- [x] CHK012 Are registration uniqueness checks explicitly preserved when login validation stops performing email lookups? [Consistency, Spec Clarifications 2026-12-25, FR-022]

## Registration, Password Hash & Credential Change Security (Area 6)

- [x] CHK013 Does `FR-035` unambiguously specify storing `first_name` and `last_name` as sent (trimmed only, no HTML-entity escaping) while enforcing max lengths (`30` for `user_name`, `50` for `first_name`/`last_name`, `64` for `password`) and `[a-zA-Z0-9_-]` alphabet on `user_name`? [Completeness, Spec FR-035, SC-017]
- [x] CHK014 Are existing accounts with legacy names >50 chars, passwords >64 chars, or non-alphabet `user_name` explicitly protected from login lockouts (`FR-035` max length does not block login)? [Edge Case, Spec FR-035, Acceptance Scenario 27]
- [x] CHK015 Is `FR-036` explicit that password hashes are excluded from *every* API response exercised by the suite (including nested user objects in posts, comments, shares, or DMs — not only top-level rows of the 3 named endpoints)? [Completeness, Spec FR-036, SC-018]
- [x] CHK016 Is `email` omission consistently specified across `GET /api/users` and `GET /api/users/:user_name`, while retained on login, registration, and `PUT /api/users/update/:user_id` (self-update)? [Consistency, Spec FR-036, SC-018]
- [x] CHK017 Does `FR-037` cover edge cases for `PUT /api/users/update/:user_id`: empty-string or non-string `current_password` (`400`), sending `email` equal to the caller's existing unchanged email (allowed without `current_password`), and verifying non-credential profile updates succeed without `current_password`? [Edge Case, Spec FR-037, SC-019]

## Upload Isolation & Content Security (`O6`, Articles VI & VII)

- [x] CHK018 Does `FR-024` explicitly require *rejecting* (`400`, nothing written) rather than silently sanitizing any `originalname` containing path characters (`/`, `\`, `..`, NUL byte) or case-insensitive URL-encoded traversal sequences (`%2e%2e`, `%2f`, `%5c`)? [Clarity, Edge Case, Spec FR-024, Constitution Article VII]
- [x] CHK019 Are requirements for `UPLOAD_STORAGE_DIR` complete (absolute or relative to `server/`, containment check before write, default root preserving legacy URLs, recursive mkdir for missing subdirs, `500` without leaking paths if unwritable)? [Completeness, Edge Case, Spec FR-025]
- [x] CHK020 Does `FR-026` require server-generated random unique filenames with extensions derived strictly from magic-byte verified MIME type, mapping `'image/gif': 'gif'` in `MIME_TO_EXT` while keeping DM uploads on their 3-type `dm_allowed_image_mimes` allow-list? [Completeness, Spec FR-026, SC-014]
- [x] CHK021 Does `FR-027` specify all Article VI rate-limiter requirements for `uploadLimiter`: `RATE_LIMIT_UPLOAD_WINDOW_MS` / `RATE_LIMIT_UPLOAD_MAX` env config, default `10` req/min per authenticated user, mounting before the upload handler, `429` with `Retry-After`, and structured JSON logging (`OR-002`)? [Completeness, Spec FR-027, Constitution Article VI]
- [x] CHK022 Are preserved upload guarantees explicitly listed (`401` auth, `400` folder allow-list, `400` magic bytes, `413` 5 MB limit, unchanged `data` response path)? [Completeness, Spec FR-028]
- [x] CHK023 Does `FR-029` (`N3`) explicitly document both access-control regimes (participant-scoped `attachments` returning `404` to non-participants; capability-URL `previews` accessible to any authenticated user with exact filename) plus `401` unauthenticated, non-`200` traversal refusal, and `404` missing file? [Completeness, Spec FR-029, Constitution Article IX]
- [x] CHK024 Are response hardening headers (`X-Content-Type-Options: nosniff`) explicitly required on static `/api/images` (`app.ts:18`), matching DM media (`message.controller.ts:241`)? [Completeness, Spec FR-026, FR-029]

## Hygiene, Pin Tests & Coverage Ratchet (`N7`, `N8`, `FR-033`, `FR-034`)

- [x] CHK025 Are all 45 dead authentication guards across the 11 controller files traceable to `FR-031`, with explicit assurance that every protected route still enforces `401` at the middleware layer before handler execution? [Completeness, Traceability, Spec FR-031, SC-015]
- [x] CHK026 Does `FR-032` (`N8`) cover removing both the `ts-node` devDependency and its `tsconfig.json` block without breaking `tsx`-based scripts, and checking for stale documentation references? [Completeness, Spec FR-032, SC-015]
- [x] CHK027 Are conversion requirements clear for `server/tests/model/timestamps.pin.test.ts` and `server/tests/model/staleCounts.pin.test.ts` (asserting the fixed invariants in-place, zero skipping/weakening/deleting)? [Completeness, Spec FR-003, FR-033, SC-016]
- [x] CHK028 Does `FR-033` explicitly resolve the conflict with `server/tests/helpers/coverageSets.ts:8-9` and `server/TESTING.md:107-111` (Step 8 promotes `activityCursor.ts` and `messageCursor.ts` into `MEASURED_SETS` and removes their exclusion notes)? [Consistency, Cross-File, Spec FR-033]
- [x] CHK029 Is the fault-injection verification requirement in `SC-016` (at least 5 deliberately reintroduced faults caught by the suite and reverted) objectively measurable and bounded so no faulted code is left committed? [Measurability, Spec SC-016]
- [x] CHK030 Are all binding gates from `project-context.md` Section 4 explicitly accounted for in `FR-034` / `SC-016` (`typecheck`, `tsc --noEmit -p tsconfig.json`, `lint`, `prettier:check`, `pnpm test`, `test:coverage`, `migrate:test` round trip)? [Completeness, Spec FR-034, Constitution Quality Standards]

## Cross-File Gaps (Resolved in Step 4b)

- `FR-033`: Scheduled Step 8 promotion of `activityCursor.ts` and `messageCursor.ts` into `MEASURED_SETS` and removal of intentional-exclusion notes in `coverageSets.ts:8-9` and `server/TESTING.md:107-111` (`CHK028`).
- `server/TESTING.md:138`: Deferred stale `POST /api/upload` auth line fix to Step 8 alongside `FR-033`.
- `FR-020` / `FR-022` / `FR-036` / `FR-037`: Added `assignRole` edge cases, cost-matched dummy hash clause, nested user object hash exclusion, and empty/non-string/unchanged-email `current_password` rules (`CHK004`, `CHK010`, `CHK015`, `CHK017`).
- `FR-024` / `FR-025` / `FR-026`: Added URL-encoded traversal rejection, `UPLOAD_STORAGE_DIR` resolution/mkdir/unwritable rules, and `X-Content-Type-Options: nosniff` on `/api/images` (`CHK018`, `CHK019`, `CHK024`).

## Notes

- Reconciled and verified 30/30 items in Step 4b on 2026-12-25.
