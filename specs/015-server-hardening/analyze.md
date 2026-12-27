# Step 7 Analyze Report — 015 (Server Hardening & Known Gaps)

**Date**: 2026-12-27
**Spec Dir**: `specs/015-server-hardening/`
**Constitution Baseline**: `v1.7.0` (Articles I–IX) · **Branch**: `015-server-hardening`

## Severity Summary

| CRITICAL | HIGH | MEDIUM | LOW | Total |
| :---: | :---: | :---: | :---: | :---: |
| 2 | 7 | 8 | 3 | 20 |

---

## CRITICAL Findings

### F-01
- **ID**: `F-01`
- **Severity**: `CRITICAL`
- **Where**: `specs/015-server-hardening/spec.md:L104, L199, L317 (Story 3 Scenario 3, FR-013, Scope Boundaries)`, `specs/015-server-hardening/tasks.md:L48 (T015)`, `specs/015-server-hardening/checklists/backend.md:L39 (CHK023)` vs live `server/src/controllers/auth.controller.ts:L218-L225, L260-L268` and `server/src/utilities/auth-helpers.ts:L96-L102`
- **Finding / Gap Description**: `FR-013`, Story 3 Scenario 3, and `Scope Boundaries` state that refresh-token reuse detection revokes all sessions of the user *"as today"* and remains unchanged, and `T015` adds a test asserting reuse-detection session revocation. Live code inspection (`revokeAllUserTokens` callers) proves `revokeAllUserTokens` is called ONLY in `auth.controller.ts:L121` (`login`) and `auth.controller.ts:L179` (`logout`). When `refreshToken` (`:L222`) or `checkAuthStatus` (`:L264`) detects a revoked token (`verifyToken` returns `false`), `handleInvalidToken` (`auth-helpers.ts:L96-L102`) only clears cookies and returns `403` without revoking all user sessions — violating Constitution v1.7.0 Article II (*"If reuse of a revoked refresh token is detected, the system MUST immediately revoke ALL sessions for the affected user"*) and causing `T015` to fail against live code.
- **Project-Specific Recommendation**: In Step 7b (with user approval), update `FR-013`, `Scope Boundaries`, `plan.md`, `research.md` R4, and `tasks.md` (`T020` + `T015`/`T017`) so that when a presented refresh token is already revoked for `decodeUser.id`, `auth.controller.ts` (`refreshToken` and `checkAuthStatus`) calls `await refresh_token_model.revokeAllUserTokens(decodeUser.id)` before `handleInvalidToken` (distinguishing revoked vs expired via `RefreshTokenModel` or revoking all sessions on invalid presented token for a known user), closing the Article II gap and making `T015` pass.
- **Best Skills to Use**: `security-audit`, `nodejs-backend-patterns`

### F-02
- **ID**: `F-02`
- **Severity**: `CRITICAL`
- **Where**: `specs/015-server-hardening/spec.md:L212, L266 (FR-023, SC-013)`, `specs/015-server-hardening/plan.md:L43, L134`, `specs/015-server-hardening/contracts/error-and-auth-envelopes.md:L1-L26`, `specs/015-server-hardening/tasks.md:L99 (T038)` vs live `server/src/middlewares/auth/requirePermission.ts:L16, L25, L30, L44, L49, L56` and `server/src/utilities/auth-helpers.ts:L99-L102, L119-L122, L132-L141`
- **Finding / Gap Description**: `FR-023` claims `server/src/middlewares/auth.ts` is *"the one producer that sends no `success` today"*, and `SC-013` requires *"100% of error responses in the API suite carry `success: false` and `message`"* (Constitution Article V). Live code has two additional auth-layer producers omitting `success`: `server/src/middlewares/auth/requirePermission.ts` emits 6 `{ message, error }` responses (`401`/`403`/`500`) without `success: false` (directly hit by `roles.api.test.ts` in Phase B `T017`), and `server/src/utilities/auth-helpers.ts` (`handleInvalidToken` and `sendAuthStatusResponse`, hit by `/api/auth/refresh-token` and `/api/auth/is-authenticated`) omits `success: false` on `401`/`403` and `success: true` on `200`. Leaving them untouched violates Article V and breaks `SC-013`.
- **Project-Specific Recommendation**: Expand `FR-023`, `contracts/error-and-auth-envelopes.md`, `plan.md`, `research.md` R10, and `tasks.md` (`T034`/`T038`) to add `success: false` to all 6 responses in `server/src/middlewares/auth/requirePermission.ts` (preserving `message`/`error` byte-identically) and `success: false` / `success: true` to `handleInvalidToken` and `sendAuthStatusResponse` in `server/src/utilities/auth-helpers.ts` (preserving `message`, `authenticated`, and all existing fields byte-identically; verified safe against `client/src/api/ApiError.ts` and `client/src/services/authService.ts`).
- **Best Skills to Use**: `security-audit`, `error-handling-patterns`

---

## HIGH Findings

### F-03
- **ID**: `F-03`
- **Severity**: `HIGH`
- **Where**: `specs/015-server-hardening/plan.md:L133`, `specs/015-server-hardening/research.md:L261, L267 (R11)`, `specs/015-server-hardening/tasks.md:L101 (T040)` vs live `server/src/utilities/build-update-query.ts:L49`, `server/src/models/user.ts:L128`, `server/src/controllers/users.controller.ts:L26, L41, L55, L85`
- **Finding / Gap Description**: `UserModel.update` calls `buildUpdateQuery(user_id, user)`, which hardcodes `RETURNING *` at `server/src/utilities/build-update-query.ts:L49`. `plan.md:L133`, `research.md` R11, and `tasks.md` `T040` only instruct ensuring `current_password` is excluded from `ALLOWED_UPDATE_FIELDS` (it already is) while telling the builder to apply `RETURNING ${SELF_USER_COLUMNS}` in `user.ts`. Following `T040` literally leaves `PUT /api/users/update/:user_id` returning the `password` hash in violation of `FR-036` and Article II. Additionally, `T040` omits updating `sendResponse.success<TUser>` / `IPaginatedResult<TUser>` generics in `server/src/controllers/users.controller.ts:L26, L41, L55, L85` to `TPublicUser` / `TSafeUser`, which will break `pnpm run typecheck`.
- **Project-Specific Recommendation**: Update `plan.md`, `research.md` R11, and `T040` to modify `server/src/utilities/build-update-query.ts:L49` to replace `RETURNING *` with the explicit `SELF_USER_COLUMNS` projection (or a `returningColumns` parameter defaulting to `SELF_USER_COLUMNS`, and accept `TUpdateUserInput`) AND update `server/src/controllers/users.controller.ts` response type generics to `TPublicUser` / `TSafeUser`.
- **Best Skills to Use**: `security-audit`, `nodejs-backend-patterns`

### F-04
- **ID**: `F-04`
- **Severity**: `HIGH`
- **Where**: `specs/015-server-hardening/research.md:L183-L194 (R8)`, `specs/015-server-hardening/tasks.md:L61 (T021)`, `specs/015-server-hardening/quickstart.md:L159 (§6 Fault #4)` vs live `server/src/controllers/roles.controller.ts:L290-L301, L342-L349` and `server/src/models/role.ts:L280-L335`
- **Finding / Gap Description**: Three artifacts contradict each other on where `FR-020`'s `assertNotLastActiveSuperAdmin` guard lives: `research.md` R8 and `quickstart.md` §6 Fault #4 place it in `server/src/controllers/roles.controller.ts` (`revokeRole` / `assignRole`), whereas `tasks.md` `T021` places it in `server/src/models/role.ts` (`revokeRole` / `assignRole`) and never mentions removing the broken pre-`BEGIN` `checkNotLastSuperAdmin` guard from `roles.controller.ts:L290-L301, L342-L349`. Leaving `checkNotLastSuperAdmin` in `roles.controller.ts` keeps self-revocation permanently blocked with `403` even with ≥ 2 active super admins (violating Story 5 Scenario 1 and `SC-011`); putting the guard only in `roles.controller.ts` leaves direct `RoleModel` callers unguarded.
- **Project-Specific Recommendation**: Standardize on placing `assertNotLastActiveSuperAdmin` (and `404`/`409` checks) inside `RoleModel.revokeRole` and `RoleModel.assignRole` on the transaction `connection` so both HTTP and model callers are protected; explicitly add removal of `checkNotLastSuperAdmin` and its pre-`BEGIN` call from `server/src/controllers/roles.controller.ts` to `T021`; and update `research.md` R8 and `quickstart.md` §6 Fault #4 to reference `server/src/models/role.ts:revokeRole`.
- **Best Skills to Use**: `security-audit`, `nodejs-backend-patterns`

### F-05
- **ID**: `F-05`
- **Severity**: `HIGH`
- **Where**: `specs/015-server-hardening/plan.md:L151`, `specs/015-server-hardening/research.md:L278-L282 (R12)`, `specs/015-server-hardening/tasks.md:L102 (T041)` vs live `server/tests/helpers/globalSetup.ts:L37-L42`, `server/tests/helpers/setup.ts:L14-L24`, `server/tests/helpers/types.ts:L149-L154`
- **Finding / Gap Description**: `T041` and `research.md` R12 update only `server/tests/helpers/globalSetup.ts` to provide `'uploadDir'` and set `UPLOAD_STORAGE_DIR`, omitting three pieces required by this repo's Vitest architecture: (1) `server/tests/helpers/types.ts:L150-L154` must declare `uploadDir: string` on `ProvidedContext` or `project.provide('uploadDir', uploadDir)` fails `pnpm run typecheck`; (2) `server/tests/helpers/setup.ts:L14-L24` must call `inject('uploadDir')` and assign `process.env.UPLOAD_STORAGE_DIR = uploadDir` in every worker after `loadTestEnvironment()` (matching `DM_STORAGE_DIR`); and (3) `resolveUploadStorageRoot()` in `uploadValidation.ts` must read `process.env.UPLOAD_STORAGE_DIR || config.upload_storage_dir` dynamically (not only the import-time `config` snapshot) so `upload.api.test.ts` (`T035`) can test an unwritable root via `vi.stubEnv` cleanly.
- **Project-Specific Recommendation**: Update `plan.md`, `research.md` R12, and `T041` to include `server/tests/helpers/types.ts` (`uploadDir: string`), `server/tests/helpers/setup.ts` (`inject('uploadDir')` -> `process.env.UPLOAD_STORAGE_DIR`), and dynamic `process.env.UPLOAD_STORAGE_DIR || config.upload_storage_dir` resolution inside `resolveUploadStorageRoot()`.
- **Best Skills to Use**: `nodejs-backend-patterns`, `tdd`

### F-06
- **ID**: `F-06`
- **Severity**: `HIGH`
- **Where**: `specs/015-server-hardening/tasks.md:L96 (T035)` vs `specs/015-server-hardening/spec.md:L315 (Scope Boundaries)` and live `server/src/middlewares/rateLimiter.ts:L59-L64`
- **Finding / Gap Description**: `T035` specifies testing `uploadLimiter 429` inside `server/tests/api/upload.api.test.ts`. Under `NODE_ENV=test`, `createRateLimiter` (`rateLimiter.ts:L59-L64`) returns a pass-through no-op middleware (enforced by `tests/setup/suite.test.ts:L135-L152` and explicitly excluded from HTTP load testing by `spec.md` Scope Boundaries: *"The limiters are disabled in test mode (spec 014, FR-029), so the upload tier is proven by being mounted before the handler and by its configuration, not by a load run"*). An HTTP `429` assertion in `upload.api.test.ts` cannot pass without violating test-mode isolation.
- **Project-Specific Recommendation**: Remove `uploadLimiter 429` from `T035` (`upload.api.test.ts`) and verify `FR-027` in `T034`: test `uploadLimitHandler` (`429`, `code: 'UPLOAD_LIMIT_EXCEEDED'`, `retry_after`, `OR-002` JSON log) in `tests/unit/rateLimiterHandler.test.ts`, test `RATE_LIMIT_UPLOAD_WINDOW_MS`/`MAX` env parsing & fallback, and assert `uploadLimiter` is mounted on `uploadRouter` between `authorizeUser` and the upload handler in `tests/unit/uploadAuth.test.ts`.
- **Best Skills to Use**: `tdd`, `security-audit`

### F-07
- **ID**: `F-07`
- **Severity**: `HIGH`
- **Where**: `specs/015-server-hardening/research.md:L157-L160 (R7)`, `specs/015-server-hardening/contracts/cursors-and-pagination.md:L68`, `specs/015-server-hardening/tasks.md:L83 (T031)` vs live `server/src/utilities/pagination.ts:L14-L33`, `server/src/models/user.ts:L283`, `server/src/models/follow.ts:L226, L284`
- **Finding / Gap Description**: `T031` unconditionally changes `createPaginationResult` to slice `data.slice(data.length - options.originalLimit)` whenever `options.direction === 'previous'`, assuming every caller reverses `rows` before passing `data`. Live code inspection reveals three untouched callers (`users.controller.ts:getFriends` via `user.ts:L283`, `follows.controller.ts:getFollowings` via `follow.ts:L226`, and `follows.controller.ts:getFollowers` via `follow.ts:L284`) do NOT reverse `rows` on `previous`. Applying a trailing slice unconditionally will silently drop the cursor-adjacent row instead of the probe row on those three untouched endpoints, violating `FR-034`.
- **Project-Specific Recommendation**: Update `research.md` R7, `contracts/cursors-and-pagination.md:L68`, and `T031` to add an optional parameter to `createPaginationResult` (e.g., `probeAtStart = false`, passed as `true` only by callers whose model reverses `previous` rows: `shares.controller.ts`, `bookmarks.controller.ts`, `posts.controller.ts:index`, and `users.controller.ts:getUsers`), leaving untouched callers' behavior byte-identical (`FR-034`), and cover both branches in `tests/unit/pagination.test.ts` (`T025`).
- **Best Skills to Use**: `nodejs-backend-patterns`, `tdd`

### F-08
- **ID**: `F-08`
- **Severity**: `HIGH`
- **Where**: `specs/015-server-hardening/research.md:L313-L326 (R13)`, `specs/015-server-hardening/tasks.md:L79, L98 (T027, T037)` vs live `server/tests/api/posts.feed.api.test.ts:L128-L137, L190-L199` and `server/tests/model/user.test.ts:L138-L150`
- **Finding / Gap Description**: Two existing passing tests assert pre-015 behaviors that Spec 015 intentionally changes, yet both are missing from `research.md` R13 (and `user.test.ts` is missing from Phase D tasks): (1) `server/tests/api/posts.feed.api.test.ts:L128-L137, L190-L199` asserts HTTP `200` for an empty-ID activity cursor (`2026-01-01T00:05:00.000Z|`), which `FR-017` now rejects with `400`; (2) `server/tests/model/user.test.ts:L138-L150` calls `model.update(user.user_id, { ..., password: TEST_PASSWORD, first_name: 'Renamed', ... })` without `current_password`, which `FR-037` now rejects with `400`.
- **Project-Specific Recommendation**: Add both files to `research.md` R13; update `T027` to convert the two `validTimestampEmptyId` cases in `server/tests/api/posts.feed.api.test.ts` from `200` to `400`; and update `T037` to update `server/tests/model/user.test.ts:L138-L150` (either omitting `password` for the non-credential rename test or passing `current_password: TEST_PASSWORD`, plus adding `FR-036`/`FR-037` model-level assertions).
- **Best Skills to Use**: `tdd`, `verify-and-stop`

### F-09
- **ID**: `F-09`
- **Severity**: `HIGH`
- **Where**: `specs/015-server-hardening/quickstart.md:L49, L122, L131`, `specs/015-server-hardening/tasks.md:L36, L103, L105 (T011, T042, T044)` vs live `server/database.json:L10-L17`, `server/tests/helpers/migrateTestDatabase.ts:L70`, `.gitignore:L22`, `server/src/controllers/{users,auth}.controller.ts`
- **Finding / Gap Description**: Three phase-gate verification commands fail or give false passes: (1) `quickstart.md:L49` invokes `env -u DATABASE_URL node node_modules/db-migrate/bin/db-migrate down -e test -c 2` directly without loading `server/.env.test`, leaving `TEST_PG_*` variables in `server/database.json:L10-L17` undefined; (2) `quickstart.md:L122`'s `rg` regex (`UNAUTHENTICATED|Authentication required|User [Aa]uthentication [Rr]equired|AUTHENTICATION REQUIRED|UNAUTHORIZED!`) misses 2 of the 45 dead guards (`users.controller.ts:L128` `'User ID is required'` and `auth.controller.ts:L169` `'Unauthorized: User ID is Missing!'`); (3) `quickstart.md:L131` (and `T044`) runs `git status --short public/ storage/`, but `server/storage/` is git-ignored (`.gitignore:L22`), so files leaked into `server/storage/` will never appear in `git status`.
- **Project-Specific Recommendation**: Fix all three commands in `quickstart.md` (and `T011`/`T044`): (1) load `.env.test` for the test rollback (`env -u DATABASE_URL node --env-file=.env.test node_modules/db-migrate/bin/db-migrate down -e test -c 2` or add a `down` subcommand to `migrateTestDatabase.ts`); (2) extend the dead-guard `rg` pattern to include `User ID is required|User ID is Missing`; (3) verify storage cleanliness with `git status --short public/ && (test ! -d storage || test -z "$(find storage -type f)")` (or `git status --short --ignored public/ storage/`).
- **Best Skills to Use**: `database-migration`, `verify-and-stop`

---

## MEDIUM Findings

### F-10
- **ID**: `F-10`
- **Severity**: `MEDIUM`
- **Where**: `playbook/spec-kit-database-upgrade/spec-015-server-hardening.md:L586, L592, L594-L595, L599, L655, L736, L763-L777`, `specs/015-server-hardening/tasks.md:L45, L94, L111`, `specs/015-server-hardening/plan.md:L164, L166-L167` vs `playbook/spec-kit-database-upgrade/spec-015-server-hardening.md:L569-L582` and `playbook/spec-kit-database-upgrade/project-context.md:L69-L95`
- **Finding / Gap Description**: Step 8 parity check (Audit Check 7) found four mismatches against the Task Category routing table and active Layer 2 packs: (1) `test-guard` (Phases B, D, E) and `docs-guard` (Phase E) are neither in the Step 8 Task Category routing table nor ticked in `project-context.md` Section 6 active Layer 2 packs (listed only as uncataloged local skills at `project-context.md:L94`); (2) Phase B (`Backend / API / Business Logic`, 5 `[TDD]` tasks `T013–T017`) uses `surgical-patch` (from `Refactoring / Bugfix`) and `test-guard` instead of `tdd`, `nodejs-backend-patterns`, `error-handling-patterns`; (3) Phase D (`Auth & Security`, 4 `[TDD]` tasks `T034–T037` + refactor tasks `T042–T043`) omits `tdd`, mixes `safe-refactor` without per-task-range category→skill lines required by the Mixed-Category Split Rule, and includes `test-guard`; (4) Phase E (`Unit & Integration Testing / Lint`) assigns builder track `8A` (`GLM-5.4`) instead of `8C` (`GLM-5.3`) mandated by the routing table without an explicit override rationale, and `:L586`/`:L599` retain stale *"starter rows / starter blocks... Step 6 replaces them"* comments.
- **Project-Specific Recommendation**: In Step 7b (confirming Phase E track `8A` vs `8C` with Ahmad), sync `tasks.md`, `plan.md`, and Step 8 (`Phase Index` + `Per-Phase Prompts`) one-for-one: Phase B -> `tdd`, `nodejs-backend-patterns`, `error-handling-patterns`, `caveman-commit`; Phase D -> per-task-range lines (`T034–T041, T044`, Auth & Security: `tdd`, `security-audit`; `T042–T043`, Refactoring / Bugfix: `safe-refactor`; plus `caveman-commit`); Phase E -> `tdd`, `verify-and-stop`, `caveman-commit` (switching to Track `8C` or recording an explicit `8A` override for `coverageSets.ts` edits + 6 fault checks); and remove the stale starter-row comments at `:L586` and `:L599`.
- **Best Skills to Use**: `None (clarity or policy only)`

### F-11
- **ID**: `F-11`
- **Severity**: `MEDIUM`
- **Where**: `specs/015-server-hardening/contracts/cursors-and-pagination.md:L14`, `specs/015-server-hardening/research.md:L146 (R7)` vs `specs/015-server-hardening/spec.md:L203 (FR-016)`
- **Finding / Gap Description**: `contracts/cursors-and-pagination.md:L14` and `research.md:L146` define `STRICT_UTC_ISO_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3,6})?Z$/`, where the `?` makes fractional seconds optional and therefore accepts `"2026-01-01T12:34:56Z"`. However, the same row of `contracts/cursors-and-pagination.md:L14` lists `"2026-01-01T12:34:56Z"` under `Examples Rejected (400)`, and `FR-016` specifies 3 to 6 fractional digits.
- **Project-Specific Recommendation**: Remove the optional `?` so `STRICT_UTC_ISO_REGEX` is `/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3,6}Z$/` in both `contracts/cursors-and-pagination.md:L14` and `research.md:L146` (preserving backward compatibility with 3-digit `toISOString()` cursors and 6-digit PostgreSQL `US` cursors while rejecting 0-fraction timestamps as documented).
- **Best Skills to Use**: `domain-modeling`, `tdd`

### F-12
- **ID**: `F-12`
- **Severity**: `MEDIUM`
- **Where**: `specs/015-server-hardening/research.md:L122 (R5 item 3)`, `specs/015-server-hardening/plan.md:L164 (Phase B)` vs `specs/015-server-hardening/tasks.md:L55-L65 (Phase B), L84 (T032)`
- **Finding / Gap Description**: `research.md` R5 and `plan.md` Phase B include dropping redundant read-only `BEGIN`/`COMMIT` transactions across five methods (`PostModel.index`, `PostModel.feed`, `PostModel.userPosts`, `ShareModel.getSharesByPostId`, `BookmarkModel.getUserBookmarks`) as part of the `FR-015` cold-pool burst hardening. However, `tasks.md` Phase B omits this work completely, and Phase C `T032` mentions dropping `BEGIN`/`COMMIT` only for `share.ts`, leaving the other four methods uncovered.
- **Project-Specific Recommendation**: Add explicit task steps in Phase B (`T019` or `T020`, before `T016`'s 100×100 cold-pool burst test) to remove redundant `BEGIN`/`COMMIT` wrappers from `PostModel.index`, `PostModel.feed`, `PostModel.userPosts`, `ShareModel.getSharesByPostId`, and `BookmarkModel.getUserBookmarks`, and remove the duplicate note from `T032`.
- **Best Skills to Use**: `nodejs-backend-patterns`, `supabase-postgres-best-practices`

### F-13
- **ID**: `F-13`
- **Severity**: `MEDIUM`
- **Where**: `specs/015-server-hardening/tasks.md:L47 (T014)` vs `specs/015-server-hardening/spec.md:L198, L257 (FR-012, SC-004)`, `specs/015-server-hardening/research.md:L102 (R4)`, `specs/015-server-hardening/checklists/backend.md:L40 (CHK024)`
- **Finding / Gap Description**: `FR-012`, `SC-004`, `CHK024`, and `research.md` R4 require `singleConnection.test.ts` (`max: 1` pool check) to cover every transactional path including `FR-020`'s `revokeRole` and `assignRole('banned')`, plus the Step 5 catch `reports.controller.ts` (`handleModerationAction` calling `ReportModel.getById` on rollback). `T014` lists only the 7 original model methods and omits `revokeRole`, `assignRole('banned')`, and `reports.controller.ts`.
- **Project-Specific Recommendation**: Expand `T014` in `tasks.md` to explicitly exercise `RoleModel.revokeRole`, `RoleModel.assignRole` (`'banned'`), and `reports.controller.ts` (`dismissReport`/`resolveReport` on a non-pending or missing report) inside `server/tests/model/singleConnection.test.ts`.
- **Best Skills to Use**: `tdd`, `nodejs-backend-patterns`

### F-14
- **ID**: `F-14`
- **Severity**: `MEDIUM`
- **Where**: `specs/015-server-hardening/spec.md:L122, L205 (Story 4 Scenario 9, FR-018)`, `specs/015-server-hardening/checklists/api.md:L34 (CHK014)` vs `specs/015-server-hardening/contracts/cursors-and-pagination.md:L67` and live `server/src/middlewares/validations/pagination.ts:L4-L8`, `server/src/routes/apis/{posts,shares,bookmarks}.routes.ts`
- **Finding / Gap Description**: `spec.md` Story 4 Scenario 9 and `FR-018` state that sending `limit > 50` on `GET /api/posts/all` (and the other `O2` lists) silently clamps to `50` and returns a page of at most 50 rows. In live code, all three HTTP endpoints (`GET /api/posts/all`, `GET /api/shares/post/:post_id`, `GET /api/bookmarks`) already mount `paginationValidator`, which rejects `limit > 50` with HTTP `400` before controllers execute (noted only as a parenthetical in `contracts/cursors-and-pagination.md:L67`). Writing an API test for Scenario 9 against `GET /api/posts/all?limit=100` will receive `400`, not `200`.
- **Project-Specific Recommendation**: Clarify in `spec.md` (Story 4 Scenario 9, `FR-018`), `checklists/api.md` (`CHK014`), and `tasks.md` (`T026`/`T027`) that HTTP routes mounting `paginationValidator` reject `limit > 50` with `400`, while `posts.controller.ts:index` and all four `O2` model methods (`ShareModel`, `BookmarkModel`, `PostModel.index`, `LikeModel.getLikesByPostId`) enforce defense-in-depth silent clamping (`Math.min(limit, 50)` / `51` probe) verified at the model layer.
- **Best Skills to Use**: `domain-modeling`, `tdd`

### F-15
- **ID**: `F-15`
- **Severity**: `MEDIUM`
- **Where**: `specs/015-server-hardening/spec.md:L219 (FR-030)`, `specs/011-shares-reposts/contracts/shares-api.md:L62, L109` vs `specs/015-server-hardening/contracts/cursors-and-pagination.md:L83, L85` and live `server/src/models/post.ts:L307, L329, L405, L429`, `server/src/routes/apis/shares.routes.ts:L24`, `server/tests/api/posts.feed.api.test.ts:L103, L125`
- **Finding / Gap Description**: `FR-030` instructs changing `is_shared` to `isShared` at `:L83`, `:L91`, AND `:L109` of `specs/011-shares-reposts/contracts/shares-api.md` (applied in Step 4b). While `:L83`/`:L91` (`GET /api/shares/is-shared/:post_id`) return `isShared`, `:L109` documents `PostModel.feed()` / `userPosts()`, which actually emit snake_case `is_shared` (`post.ts:L307, L329, L405, L429`, asserted by `posts.feed.api.test.ts:L103, L125`). Thus `FR-030` introduced a contract drift at `:L109` and contradicts `contracts/cursors-and-pagination.md:L85` and `FR-034`. Additionally, `shares-api.md:L62` omits `validateShare` on `GET /api/shares/post/:post_id` (`shares.routes.ts:L24`).
- **Project-Specific Recommendation**: Remove `:109` from `FR-030` in `spec.md` (keep `:83` and `:91`), add `validateShare` at `shares-api.md:L62` to `FR-030` / `T045`, and revert `specs/011-shares-reposts/contracts/shares-api.md:L109` back to `is_shared` so the contract matches the live server 100%.
- **Best Skills to Use**: `domain-modeling`, `verify-and-stop`

### F-16
- **ID**: `F-16`
- **Severity**: `MEDIUM`
- **Where**: `specs/015-server-hardening/contracts/error-and-auth-envelopes.md:L49, L52`, `specs/015-server-hardening/tasks.md:L61-L62 (T021, T022)` vs live `server/src/routes/apis/roles.routes.ts:L1-L57` and `server/src/models/role.ts:L280-L304`
- **Finding / Gap Description**: `contracts/error-and-auth-envelopes.md:L49` cites `GET/PUT/DELETE /api/roles/:id`, but `server/src/routes/apis/roles.routes.ts` defines NO `GET /api/roles/:id` endpoint (only `PUT /api/roles/:id` and `DELETE /api/roles/:id`). Furthermore, `contracts/error-and-auth-envelopes.md:L52` requires `POST /api/roles/:userId/assign` (`RoleModel.assignRole`) to return `404` (`'User not found'` / `'Role not found'`), whereas live `role.ts:L280-L304` hits FK `23503` (`400`) and neither `T021` nor `T022` instructs adding explicit user/role existence checks in `RoleModel.assignRole`.
- **Project-Specific Recommendation**: Correct `contracts/error-and-auth-envelopes.md:L49` to `PUT/DELETE /api/roles/:id` (noting `RoleModel.getById` is called by both and tested at the model layer), and explicitly add missing-user (`404`) and missing-role (`404`) checks to `T021`/`T022` inside `RoleModel.assignRole`.
- **Best Skills to Use**: `error-handling-patterns`, `nodejs-backend-patterns`

### F-17
- **ID**: `F-17`
- **Severity**: `MEDIUM`
- **Where**: `specs/015-server-hardening/plan.md:L174-L185`, `specs/015-server-hardening/tasks.md:L117 (T046)` vs `specs/015-server-hardening/spec.md:L222 (FR-033)` and live `server/tests/helpers/types.ts:L19`, `server/tests/helpers/coverageSets.ts`
- **Finding / Gap Description**: `FR-033` mandates that every server file whose behavior Spec 015 changes joins its layer's measured set and that `plan.md` names those files and their measured coverage. `plan.md:L174-L185` omits `src/utilities/build-update-query.ts` (modified in `T040`), leaves `src/routes/apis/upload.routes.ts` undecided in a footnote (`routes` set vs `utilities`), does not state the disposition of modified `src/middlewares/*` files (`auth.ts`, `error.ts`, `rateLimiter.ts`, `validations/activityCursor.ts`, `validations/userAuth.ts`), omits updating `TCoverageLayer` in `server/tests/helpers/types.ts:L19` if a `'routes'` or `'middlewares'` layer is added, and records no baseline measured coverage percentages.
- **Project-Specific Recommendation**: Finalize the exact `MEASURED_SETS` promotion list in `plan.md` and `T046`: add `src/utilities/build-update-query.ts` to `utilities`; explicitly decide whether `upload.routes.ts` and modified `middlewares/` join a new `'routes'`/`'middlewares'` layer (updating `TCoverageLayer` in `server/tests/helpers/types.ts:L19` in `T046`) or document a reviewed tech-lead disposition in `plan.md`; and require Phase E `T046`/`T047` to record the final measured percentages.
- **Best Skills to Use**: `tdd`, `verify-and-stop`

---

## LOW Findings

### F-18
- **ID**: `F-18`
- **Severity**: `LOW`
- **Where**: `specs/015-server-hardening/data-model.md:L187-L324`, `specs/015-server-hardening/tasks.md:L35 (T010)`, `specs/015-server-hardening/research.md:L79 (R3)` vs live `server/migrations/sqls/20240902133431-init-up.sql:L20-L21, L34-L35` and `server/src/models/tag.ts:L58-L80`
- **Finding / Gap Description**: (1) In `20240902133431-init-up.sql:L20-L21, L34-L35`, `posts.number_of_likes`, `posts.number_of_comments`, `users.number_of_followers`, and `users.number_of_followings` are nullable (`INTEGER DEFAULT 0`, no `NOT NULL`). Migration 2 triggers compute `col + 1` and `GREATEST(0, col - 1)` without `COALESCE(col, 0)`, and PostgreSQL `CHECK (col >= 0)` permits `NULL`. (2) `T010` says only *"sort `syncPostTags` inserts"*, omitting sorting `toRemove` deletes — and sorting deletes and inserts separately can still deadlock if Tx 1 removes `#a`/adds `#b` while Tx 2 removes `#b`/adds `#a`.
- **Project-Specific Recommendation**: Wrap counter arithmetic in `COALESCE(col, 0)` in Migration 2 trigger functions (and optionally `SET NOT NULL` on the 4 columns after backfill, reverted in `down.sql`), and update `T010` + `research.md` R3 to sort all `syncPostTags` tag mutations (`toRemove` + `toAdd`) together in deterministic ascending tag-name order.
- **Best Skills to Use**: `database-migration`, `supabase-postgres-best-practices`

### F-19
- **ID**: `F-19`
- **Severity**: `LOW`
- **Where**: `specs/015-server-hardening/research.md:L121 (R5 item 2)`, `specs/015-server-hardening/tasks.md:L59 (T019)` vs live `server/src/index.ts:L10-L18`
- **Finding / Gap Description**: `research.md` R5 and `T019` instruct calling `warmPool()` on startup in `server/src/index.ts` without specifying error handling. Under Node.js 24, an unawaited `warmPool()` rejection (e.g., if Postgres boots slightly after Express) terminates the server with `UnhandledPromiseRejection`.
- **Project-Specific Recommendation**: Specify in `research.md` R5 and `T019` that `server/src/index.ts` invokes `void warmPool().catch((err) => console.warn(JSON.stringify({ level: 'warn', message: 'Initial pool warm-up failed', errorMessage: err instanceof Error ? err.message : String(err) })))` so startup degrades gracefully if DB boot lags slightly.
- **Best Skills to Use**: `nodejs-backend-patterns`, `error-handling-patterns`

### F-20
- **ID**: `F-20`
- **Severity**: `LOW`
- **Where**: `specs/015-server-hardening/tasks.md:L27, L63 (T002, T023)` vs live `server/src/middlewares/validations/userAuth.ts:L44-L66, L85-L110`, `server/tests/helpers/fixtures.ts:L272-L295`, `server/tests/model/staleCounts.pin.test.ts:L25-L56`
- **Finding / Gap Description**: Three hygiene/test pitfalls were missed in `tasks.md`: (1) removing `checkPassword` and `isEmailExist('login')` from `loginValidation` in `T023` leaves `checkPassword` (`userAuth.ts:L44-L66`) unused (triggering ESLint `@typescript-eslint/no-unused-vars`) and the `'login'` branch of `isEmailExist` (`:L97-L99`) dead code; (2) after Migration 2 installs triggers (`T004`), the JSDoc comments on `createLike` (`fixtures.ts:L272-L275`) and `createBookmark` (`fixtures.ts:L290-L293`) stating *"No trigger keeps `posts.number_of_likes` / `number_of_bookmarks`"* become false (`AGENTS.md` Comment Rules); (3) in `staleCounts.pin.test.ts:L50-L56`, inserting a tag with `post_count = 1` followed by `INSERT INTO post_tags` will yield `post_count = 2` once the trigger fires, so `T002` must seed `post_count = 0` and drop the manual `UPDATE posts`/`UPDATE users` counter overrides.
- **Project-Specific Recommendation**: Update `T023` to delete the unused `checkPassword` validator and `'login'` branch of `isEmailExist` in `server/src/middlewares/validations/userAuth.ts`; update `T002` to refresh the stale JSDoc comments in `server/tests/helpers/fixtures.ts:L272-L295` and seed `tags.post_count = 0` (without manual counter `UPDATE` overrides) in `server/tests/model/staleCounts.pin.test.ts`.
- **Best Skills to Use**: `safe-refactor`, `tdd`
