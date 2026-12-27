# API & Contracts Requirements Quality Checklist: Server Hardening & Known Gaps

**Purpose**: Validate completeness, clarity, consistency, and measurability of Spec 015 requirements for cursor validation, microsecond precision, composite keyset pagination, feed stability, auth error envelope parity, and Spec 011 contract reconciliation before planning.
**Created**: 2026-12-25
**Reconciled**: 2026-12-25 (Step 4b — 26/26 verified)
**Feature**: [spec.md](../spec.md)
**Constitution Baseline**: v1.7.0 (Articles I, V, VIII)

## Direct Message Cursor Validation (`N1`, `N2`)

- [x] CHK001 Are all 5 Direct Message cursor-taking endpoints explicitly mapped to their required cursor `id` key format (`UUID` for both conversation-history endpoints and blocked-users list; canonical `uuid:uuid` `conversation_key` for conversation list and message-request list)? [Completeness, Spec FR-016]
- [x] CHK002 Is the validation requirement explicit that malformed cursors are rejected with HTTP `400` in the standard envelope *before* any database query executes (preventing PostgreSQL `22P02` `500` errors on history/blocks and silent empty pages on conversations/requests)? [Clarity, Spec FR-016, SC-008]
- [x] CHK003 Is the strict ISO-8601 format for `messageCursor.ts` defined precisely (`YYYY-MM-DDTHH:mm:ss(.sss|.ssssss)Z`, accepting 3–6 fractional digits for backward compatibility and rejecting `"2024"` or non-UTC offsets)? [Clarity, Spec FR-016]
- [x] CHK004 Are backward-compatibility requirements clear that every valid Direct Message cursor issued before Spec 015 continues to be accepted and returns the same page? [Completeness, Spec FR-016, SC-008]
- [x] CHK005 Are edge cases for malformed cursor envelopes (corrupt base64, non-JSON payload, missing `ts` or `id` field, extra unexpected fields, or oversized cursor strings) explicitly required to return `400`? [Edge Case, Spec FR-016]
- [x] CHK006 Is cross-endpoint cursor reuse explicitly defined to return `400` (e.g., sending a `conversation_key` cursor to a message-history endpoint or vice versa)? [Edge Case, Spec FR-016, Edge Cases]

## Feed Activity Cursor & Microsecond Precision (`O5`, `FR-043c`)

- [x] CHK007 Does `FR-017` unambiguously require preserving PostgreSQL microsecond precision (6 fractional digits) in `activityCursor`, avoiding JavaScript `Date.toISOString()` millisecond truncation on both encode and decode paths? [Clarity, Spec FR-017, SC-009]
- [x] CHK008 Are both unified feed (`GET /api/posts/feed`) and profile timeline (`GET /api/posts/user/:user_id`) explicitly covered for forward (`next`) and backward (`previous`) paging across two items written within the same millisecond? [Coverage, Spec FR-017, SC-009]
- [x] CHK009 Does `FR-017` require validating both components of the decoded `activityCursor` (`id` as UUID, `at` with the same strict ISO-8601 rule as `FR-016`) and rejecting invalid cursors with `400`? [Consistency, Spec FR-016, FR-017]
- [x] CHK010 Is backward compatibility for previously issued millisecond-precision feed cursors clearly specified without leaking decoding implementation details? [Completeness, Spec FR-017, SC-008]

## Keyset Pagination & Tie-Breakers (`O2`)

- [x] CHK011 Are all 4 older paginated lists explicitly covered (`GET /api/shares/post/:post_id`, `GET /api/bookmarks`, `GET /api/posts/all`, and `LikeModel.getLikesByPostId`) with composite `(timestamp, id)` ordering and filtering? [Completeness, Spec FR-018, Constitution Article VIII]
- [x] CHK012 Are the exact tie-breaker column names and sort directions unambiguously specified for each of the 4 lists (`share_id`, `bookmark_id`, `user_id` from composite PK `(post_id, user_id)`, and `post_id`; `DESC` on `next`, `ASC` on `previous`)? [Clarity, Spec FR-018]
- [x] CHK013 Is it clearly stated that `LikeModel.getLikesByPostId` has no HTTP route today, so its `400`/invalid-cursor and tie-breaker requirements are verified at the model layer while the other three are verified at the HTTP layer? [Clarity, Spec FR-018]
- [x] CHK014 Is the page-size cap (`50`) consistently required across all 4 lists, including `GET /api/posts/all`: HTTP routes mounting `paginationValidator` reject `limit > 50` with `400`, while `posts.controller.ts:index` and all four `O2` model methods enforce defense-in-depth silent clamping (`Math.min(limit, 50)`)? [Clarity, Spec FR-018, Acceptance Scenario 9]
- [x] CHK015 Is the handling of unknown or malformed cursors consistently specified as `400` across all 4 lists (replacing silent fallback to page one or empty pages)? [Consistency, Spec FR-018, SC-008]
- [x] CHK016 Are Article VIII constraints preserved on all paginated lists touched by Spec 015 (zero `SELECT COUNT(*)` queries alongside cursor pagination)? [Consistency, Constitution Article VIII, Spec Assumptions]

## Feed Stability (`O1`)

- [x] CHK017 Is the rule that liking or bookmarking a post MUST NOT modify `posts.updated_at` cleanly separated from content edits (which continue to update `posts.updated_at`)? [Clarity, Spec FR-019, SC-010]
- [x] CHK018 Is the choice to keep `posts.updated_at` as post `activity_at` consistent across `FR-019`, `GLOSSARY.md`, `specs/011-shares-reposts/contracts/shares-api.md`, and `client/src/components/post/Post.tsx`? [Consistency, Spec FR-019, Clarifications]
- [x] CHK019 Does `FR-019` clarify whether unliking or unbookmarking a post (and any counter trigger update) leaves `posts.updated_at` and feed position unchanged? [Completeness, Spec FR-011, FR-019]

## Unified Error Envelope (`O3`)

- [x] CHK020 Does `FR-023` unambiguously document the Step 1 reading of Constitution Article V: every success response carries `success: true`, every error carries `success: false` and `message`, and producer-specific detail fields (`error`, `status`, `errors`) remain unchanged? [Clarity, Spec FR-023, Clarifications, Constitution Article V]
- [x] CHK021 Are all 8 error responses in `server/src/middlewares/auth.ts`, all 6 error responses in `server/src/middlewares/auth/requirePermission.ts`, and `handleInvalidToken` / `sendAuthStatusResponse` in `server/src/utilities/auth-helpers.ts` explicitly required to add `success: false` (and `success: true` on `200`) while keeping existing fields byte-identical to preserve client retry logic (`client/src/api/ApiError.ts`, `client/src/services/authService.ts`)? [Completeness, Spec FR-023, SC-013]
- [x] CHK022 Is client backwards compatibility backed by documented evidence (no client error path reads `success` from a failed response)? [Assumption, Spec Assumptions]

## Spec 011 Shares Contract Reconciliation (`O4`)

- [x] CHK023 Does `FR-030` enumerate every documented drift between `specs/011-shares-reposts/contracts/shares-api.md` and the implementation (`isShared` at `:83`/`:91`, `is_shared` at `:109` for `PostModel.feed`/`userPosts`, `hasMore`/`nextCursor`/`previousCursor`, `validateShareCreation` on `POST` only at `:13`, `validateShare` on `GET /api/shares/post/:post_id` at `:62`, `share_id` in `:74`)? [Completeness, Spec FR-030, SC-015]
- [x] CHK024 Verified `422` self-share row already exists at `specs/011-shares-reposts/contracts/shares-api.md:29` and matches `server/src/controllers/shares.controller.ts:42` (no drift). [Verified, Spec FR-030]
- [x] CHK025 Is the conflict-resolution direction unambiguous: where the contract and implementation disagree on ordering or cursor behavior, the *implementation* changes to match the contract (`FR-018`), whereas field-name drift updates the *contract* (`FR-030`)? [Consistency, Spec FR-018, FR-030]
- [x] CHK026 Are non-breaking guarantees explicit for all endpoints not named by Spec 015 (same routes, statuses, bodies, and stored data)? [Completeness, Spec FR-034]

## Cross-File Gaps (Resolved in Step 4b)

- `FR-016` / `FR-017`: Defined strict UTC ISO-8601 format (`YYYY-MM-DDTHH:mm:ss(.sss|.ssssss)Z`) and corrupt-envelope edge cases (`CHK003`, `CHK005`).
- `FR-018`: Enumerated exact tie-breakers (`share_id`, `bookmark_id`, `user_id` — corrected from `like ID` — and `post_id`) and silent clamp to `50` (`CHK012`, `CHK014`).
- `FR-030` & `specs/011-shares-reposts/contracts/shares-api.md`: Corrected `FR-030` to scope `validateShareCreation` to `POST` (`:13`) only, added `validateShare` at `:62`, kept `is_shared` at `:109` (Step 7b), updated `contracts/shares-api.md` (`validateShareCreation`, `validateShare`, `share_id`, camelCase pagination & `isShared` at `:83`/`:91`), and confirmed `422` self-share already matches (`CHK023`, `CHK024`).

## Notes

- Reconciled and verified 26/26 items in Step 4b on 2026-12-25.
