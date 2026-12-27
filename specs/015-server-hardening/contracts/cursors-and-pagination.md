# Contract: Cursors, Keyset Pagination & Feed Stability (`FR-016`–`FR-019`, `FR-030`)

**Spec**: [spec.md](../spec.md) | **Constitution**: v1.7.0 (Articles V, VIII)

All cursor-paginated endpoints below execute **zero `SELECT COUNT(*)` queries** (Article VIII) and reject malformed cursors with HTTP `400` in the standard error envelope before any data query executes.

---

## 1. Shared Strict UTC ISO-8601 & Key Rules

| Rule | Exact Specification | Examples Accepted | Examples Rejected (`400`) |
|---|---|---|---|
| Max encoded cursor length | `<= 512` characters | Any valid cursor issued by server | `513+` char string |
| Timestamp format (`ts` / `at`) | `/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3,6}Z$/` + UTC calendar round-trip check | `2026-01-01T12:34:56.789Z`, `2026-01-01T12:34:56.123456Z` | `"2024"`, `"2026-01-01T12:34:56Z"`, `"2026-01-01T12:34:56+07:00"`, `"2026-02-30T00:00:00.000Z"`, `"2026-01-01T12:34:56.1234567Z"` |
| `uuid` key format | `/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i` | `11111111-1111-4111-8111-111111111111` | `not-a-uuid`, `""`, `11111111-...:22222222-...` |
| `conversation_key` format | `<uuid>:<uuid>` where `parts[0].toLowerCase() < parts[1].toLowerCase()` | `00000000-...-0001:00000000-...-0002` | single UUID, reversed pair (`b:a`), self pair (`a:a`), extra colon |

Backward compatibility: 3-digit millisecond UTC timestamps issued before Spec 015 are explicitly accepted; newly emitted cursors use 6-digit microsecond precision from PostgreSQL `to_char(... AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.

---

## 2. Direct Message Composite Cursor (`FR-016`, `N1`, `N2`)

- **Wire format**: `base64url(JSON.stringify({ ts, id }))`
- **Strict charset**: `/^[A-Za-z0-9_-]+$/` (rejects corrupt/non-base64url payloads)
- **Strict JSON shape**: non-null plain object with **exact keys** `['id', 'ts']` (rejects arrays, primitives, missing keys, extra unexpected keys)
- **Error thrown**: `AppError('Invalid pagination cursor', 400)` -> `{ success: false, status: 400, message: 'Invalid pagination cursor' }`

| Endpoint | Model Method | `keyFormat` | Cross-Format Result |
|---|---|---|---|
| `GET /api/messages/conversations` | `MessageModel.getConversations` | `'conversation_key'` | Single UUID -> `400` |
| `GET /api/messages/requests` | `MessageModel.getMessageRequests` | `'conversation_key'` | Single UUID -> `400` |
| `GET /api/messages/:userId` | `MessageModel.getConversationHistory` | `'uuid'` | `uuid:uuid` -> `400` |
| `GET /api/messages/conversations/:conversationKey` | `MessageModel.getConversationHistory` | `'uuid'` | `uuid:uuid` -> `400` |
| `GET /api/messages/blocks` | `MessageModel.listBlockedUsers` | `'uuid'` | `uuid:uuid` -> `400` |

---

## 3. Unified Feed & Profile Timeline Activity Cursor (`FR-017`, `O5`)

- **Endpoints**: `GET /api/posts/feed`, `GET /api/posts/user/:user_id`
- **Wire format**: `base64("${activity_at_utc_iso}|${activity_id_uuid}")`
- **Validation (`middlewares/validations/activityCursor.ts` + `utilities/activityCursor.ts`)**:
  - Rejects `cursor.length > 512`, invalid base64 charset, `decoded.split('|').length !== 2` (rejects missing or extra pipes), `at` failing strict UTC ISO-8601 + calendar check, or `id` failing UUID regex.
  - Validation failure returns HTTP `400` (`validationMiddleware` envelope) before any database query runs.
- **Microsecond preservation**:
  - SQL projects `to_char(p.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS activity_cursor_at` (and `s.created_at` on the share branch).
  - `encodeActivityCursor(activityAt: string | Date, activityId: string)` preserves the 6-digit string directly (falling back to `.toISOString()` only if given a `Date`).
  - SQL binds `decoded.at` string directly to `$N::timestamptz` and `decoded.id` to `$M::uuid` (never `new Date(decoded.at)` and never `::text` comparison).
  - `buildFeedPage` omits `activity_cursor_at` from serialized `IFeedPost` response objects.
  - `activity_at` in the JSON body remains ISO-8601 UTC (`FR-004`).

---

## 4. Older Paginated Lists — Composite Keyset Tie-Breakers (`FR-018`, `O2`)

| List / Endpoint | Model Method | Wire Cursor | Tie-Breaker Column | Scope Check on Anchor Lookup | Sort (`next` / `previous`) | Cap |
|---|---|---|---|---|---|---|
| `GET /api/shares/post/:post_id` | `ShareModel.getSharesByPostId` | `share_id` (UUID) | `s.share_id` | `WHERE share_id = $1 AND original_post_id = $2` | `(s.created_at, s.share_id)` `DESC` / `ASC` + `.reverse()` | `50` (`+1` probe) |
| `GET /api/bookmarks` | `BookmarkModel.getUserBookmarks` | `bookmark_id` (UUID) | `bookmark_id` | `WHERE bookmark_id = $1 AND user_id = $2` | `(created_at, bookmark_id)` `DESC` / `ASC` + `.reverse()` | `50` (`+1` probe) |
| `GET /api/posts/all` | `PostModel.index` | `post_id` (UUID) | `p.post_id` | `WHERE post_id = $1` | `(p.updated_at, p.post_id)` `DESC` / `ASC` + `.reverse()` | `50` (`+1` probe) |
| *(model only, no HTTP route)* | `LikeModel.getLikesByPostId` | `user_id` (UUID) | `l.user_id` | `WHERE post_id = $1 AND user_id = $2` | `(l.created_at, l.user_id)` `DESC` / `ASC` + `.reverse()` | `50` |

- **Invalid/unknown cursor**: non-UUID format OR anchor row missing/out-of-scope throws `AppError('Invalid pagination cursor', 400)`.
- **Microsecond anchor fidelity**: Anchor lookup selects `to_char(<ts_col> AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts, <id_col>` and filters via row-value tuple `(<ts_col>, <id_col>) < ($N::timestamptz, $M::uuid)` (`>` for `previous`).
- **Limit clamping**: Controllers clamp `options.originalLimit = Math.min(options.originalLimit, 50); options.limit = options.originalLimit + 1`. (Note: `paginationValidator` already rejects query `limit > 50` with `400` on HTTP routes that mount it; clamping remains defense-in-depth in controllers and models.)
- **Backward probe slice fix (`server/src/utilities/pagination.ts:createPaginationResult`)**: Add an optional trailing parameter `probeAtStart = false`. When `probeAtStart` is `true` and `hasMore` is `true`, slice the trailing `originalLimit` rows (`data.slice(data.length - options.originalLimit)`) so the probe row at index `0` is dropped instead of the cursor-adjacent row. Only callers whose model reverses `previous` rows pass `options.direction === 'previous'` (`shares.controller.ts`, `bookmarks.controller.ts`, `posts.controller.ts:index`, `users.controller.ts:getUsers`); untouched non-reversing callers (`users.controller.ts:getFriends`, `follows.controller.ts:getFollowings`, `follows.controller.ts:getFollowers`) omit the parameter and remain byte-identical (`FR-034`).

---

## 5. Feed Stability (`FR-019`, `O1`)

- `posts.updated_at` remains post `activity_at` in `PostModel.feed`, `PostModel.userPosts`, and `specs/011-shares-reposts/contracts/shares-api.md:103`.
- Liking, unliking, bookmarking, unbookmarking, commenting, sharing, unsharing, and all counter triggers MUST NOT modify `posts.updated_at` or `users.updated_at`.
- Creating or editing post content continues to update `posts.updated_at`.

---

## 6. Spec 011 Shares Contract Sync (`FR-030`, `O4`)

Target file: `specs/011-shares-reposts/contracts/shares-api.md` (primary edits completed in Step 4b; Phase E verifies 100% parity):
- `POST /api/shares/:post_id`: `validateShareCreation` (line 13); `422` self-share row present (line 29).
- `DELETE /api/shares/:post_id`: `validateShare` (line 42).
- `GET /api/shares/post/:post_id`: includes `validateShare` middleware (`:62`, matching `shares.routes.ts:24`), `share_id` in example response, camelCase `hasMore`/`nextCursor`/`previousCursor`, `ORDER BY shares.created_at DESC, share_id DESC`.
- `GET /api/shares/is-shared/:post_id`: `validateShare`, `{ "data": { "isShared": true } }`.
- Feed projection table: `:109` is synced to snake_case `is_shared`, matching actual `PostModel.feed` / `userPosts` SQL alias (`post.ts:307, 329, 405, 429` and `posts.feed.api.test.ts:103, 125`).
