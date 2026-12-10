# Research & Architectural Decisions: Direct Messages

**Feature**: `012-direct-messages`  
**Date**: 2026-12-10  
**Authoritative Spec**: [spec.md](./spec.md) · **Checklist**: [checklists/backend.md](./checklists/backend.md)

---

## 1. Seed-Note Overrides vs. Authoritative `spec.md`

- **Decision**: Treat [spec.md](./spec.md) (`## Clarifications` and `FR-001`–`FR-035`) and [checklists/backend.md](./checklists/backend.md) as the single source of truth wherever the initial seed notes conflict. Specifically:
  1. **Account deletion (`FR-029`, `FR-003`)**: `messages.sender_id` and `messages.recipient_id` are nullable `UUID` columns with `ON DELETE SET NULL` (replacing `ON DELETE CASCADE`), preserving conversation history with a `"[deleted user]"` placeholder for surviving participants.
  2. **Content validation (`FR-002`)**: Trim leading/trailing whitespace before validation and storage; enforce `CHECK (char_length(btrim(content)) >= 1 AND char_length(content) <= 2000)` at the data layer.
  3. **Global unread endpoint (`FR-007`)**: `GET /api/messages/unread-count` is **excluded** from V1 (explicitly out of scope; only per-conversation unread counts in inbox entries are provided).
  4. **Expanded V1 payload & safety scope**: Support optional single image attachment (`FR-021`/`FR-022`), async SSRF-safe link previews (`FR-023`–`FR-027`, `FR-030`, Article IX), pluggable media storage (`FR-033`), `Idempotency-Key` on send (`FR-032`), bidirectional user blocking + non-mutual message-requests inbox (`FR-034`), and denormalized per-(user, conversation) read state (`FR-031`).
- **Rationale**: The spec clarifications and 40/40 backend checklist resolved security, privacy, data-integrity, and scale gaps identified during pre-plan review. Keeping the initial seed notes where they conflicted would violate `FR-003`, `FR-007`, `FR-029`, and `FR-034`.
- **Alternatives considered**: Implementing the stripped-down seed schema first and retrofitting `ON DELETE SET NULL`, `link_previews`, and `conversation_user_state` later. Rejected because retrofitting nullable FKs, stable conversation keys, and denormalized inbox state after data exists is error-prone and violates `FR-005`/`FR-029`/`SC-008`.

---

## 2. Stable `conversation_key` (`VARCHAR(73)`) on `messages`

- **Decision**: Store an immutable `conversation_key VARCHAR(73) NOT NULL` on every `messages` row, computed at insert time from the canonicalized unordered participant pair:
  `LEAST(sender_id, recipient_id)::text || ':' || GREATEST(sender_id, recipient_id)::text` (two 36-char UUIDs + `':'` = 73 chars).
- **Rationale**:
  - Satisfies `FR-005`: guarantees exactly one conversation per unordered participant pair regardless of who sent the latest message.
  - Satisfies `FR-029`: when one participant deletes their account (`ON DELETE SET NULL`), `sender_id` or `recipient_id` becomes `NULL`, while `conversation_key` stays intact. Distinct deleted-user threads for a surviving user never collapse into a single `NULL` bucket, and read-state tracking (`conversation_user_state`) continues to match the thread cleanly.
  - Enables a single composite B-tree index `(conversation_key, created_at DESC, message_id DESC)` for history pagination instead of an `OR` condition across `(sender_id, recipient_id)` and `(recipient_id, sender_id)` that degrades to bitmap/index merges.
- **Alternatives considered**:
  - Computing `LEAST(sender_id, recipient_id), GREATEST(sender_id, recipient_id)` dynamically in queries. Rejected because once one column becomes `NULL` on account deletion, `LEAST`/`GREATEST` collapses to `NULL` (in SQL, `LEAST(uuid, NULL)` is `NULL` or, with `COALESCE`, indistinguishable across multiple deleted accounts).
  - Creating a separate `conversations` parent table. Rejected per `spec.md` (`Key Entities` / `Assumptions`: conversations are derived from unordered pairs; no separate `conversations` table in V1), while `conversation_user_state` fulfills `FR-031` per-user inbox state without introducing a conversation lifecycle entity.

---

## 3. Denormalized `conversation_user_state` Table (`FR-031`, `FR-034`, `SC-008`)

- **Decision**: Introduce `conversation_user_state` keyed by `PRIMARY KEY (user_id, conversation_key)` storing `other_user_id`, `inbox_status` (`'inbox' | 'request'`), `last_read_message_id`, `last_read_at`, `unread_count`, `last_visible_message_id`, and `last_visible_message_at`. Update both participants' rows inside the same explicit `BEGIN`/`COMMIT` transaction on send, mark-read, soft-delete, and request accept/decline, wrapped in `withRetry` for deadlock/serialization resilience.
- **Rationale**:
  - Satisfies `FR-031` and `SC-008` (p95 < 200 ms for 1,000+ conversations, zero `COUNT(*)` queries): listing either the main inbox (`inbox_status = 'inbox'`) or the requests inbox (`inbox_status = 'request'`) becomes a single index-only/index scan over `idx_cus_inbox_feed (user_id, inbox_status, last_visible_message_at DESC, conversation_key DESC) WHERE last_visible_message_id IS NOT NULL` joined to `messages` (by PK `last_visible_message_id`) and `users` (by PK `other_user_id`), reading O(page_size) rows instead of aggregating `messages`.
  - Unifies main-inbox vs. requests-inbox routing (`FR-034`): when Alice sends a DM to Bob and Bob does not follow Alice (`follows.user_id_following = Bob AND follows.user_id_followed = Alice` does not exist) and no prior accepted `'inbox'` row exists for `(Bob, conversation_key)`, Bob's row is inserted with `inbox_status = 'request'` while Alice's row is `'inbox'`. Subsequent DMs to Bob preserve Bob's existing `inbox_status` unless Bob accepts (`'request'` → `'inbox'`) or declines.
  - Naturally enforces `FR-014` (conversations with all messages soft-deleted disappear from the user's inbox): when the deleted message matches `last_visible_message_id`, the transaction selects the latest remaining non-deleted message for `(user_id, conversation_key)` (`LIMIT 1`) and updates `last_visible_message_id` / `last_visible_message_at` (or `NULL` if none remain, excluding the row from the partial index).
- **Alternatives considered**:
  - Computing latest message + unread count on read via `DISTINCT ON` + `COUNT(*) FILTER (WHERE ...)` over `messages`. Rejected because it violates `FR-031`, scans/aggregates large message tables as history grows, and violates Constitution Article VIII's spirit against counting queries on feeds.

---

## 4. Composite Keyset Cursor Pagination (`FR-009`, Article VIII)

- **Decision**: Use base64url-encoded JSON cursors `{ ts: string; id: string }` for both endpoints:
  - **Inbox & Requests (`GET /api/messages/conversations`, `GET /api/messages/requests`)**: ordered `(last_visible_message_at DESC, conversation_key DESC)`, keyset predicate `(cus.last_visible_message_at, cus.conversation_key) < ($ts, $key)`.
  - **Message History (`GET /api/messages/:userId`, `GET /api/messages/conversations/:conversationKey`)**: queried newest-first via `(created_at DESC, message_id DESC)` with keyset predicate `(m.created_at, m.message_id) < ($ts, $id)` (or `>` for `direction=previous`), then reversed in memory before returning oldest-first (`FR-008`, `SC-003`).
  - Fetch `limit + 1` rows (default `20`, max `50`) to compute `hasMore` and emit `nextCursor` / `previousCursor` via the project's `IPaginatedResult<T>` contract without executing `SELECT COUNT(*)`.
- **Rationale**: Existing `server/src/models/share.ts` looks up the cursor row by ID and filters only on `created_at < $ts`, which can skip or duplicate rows sharing identical millisecond timestamps (`FR-009` explicitly forbids this). A composite tuple comparison `(ts, id) < ($ts, $id)` uses PostgreSQL's multi-column B-tree index directly and guarantees deterministic, zero-skip, zero-duplicate pagination across 10+ consecutive pages (`SC-003`), with zero extra cursor-lookup roundtrip.
- **Alternatives considered**: Timestamp-only cursor (violates `FR-009` tie-breaker requirement) or `OFFSET` pagination (violates Constitution Article VIII and degrades at page depth).

---

## 5. Migration Split (`db-migrate`, Article IV)

- **Decision**: Split the 4 new tables across 2 sequential, reversible `db-migrate` migrations (using `server/migrations/<ts>-<name>.js` + `sqls/<ts>-<name>-{up,down}.sql`, matching all existing migrations):
  1. `direct-messages-core`: `link_previews` and `messages` (2 tables).
  2. `direct-messages-state-blocks`: `conversation_user_state` and `user_blocks` (2 tables).
- **Rationale**: Keeps each migration concise (≤ 2 tables per migration, matching the `≤ 3 tables per migration` convention used in `specs/011-shares-reposts/plan.md`), preserves clean dependency order (`link_previews` → `messages` → `conversation_user_state`, `users` → `user_blocks`), and makes `migrate:down` deterministic and safe. All DDL uses `CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS` in `up.sql` and `DROP ... IF EXISTS` in reverse dependency order in `down.sql`.
- **Alternatives considered**: Combining all 4 tables into one large migration (harder to review/roll back cleanly) or 4 separate migrations (unnecessary fragmentation for tightly coupled tables).

---

## 6. Pluggable Media Storage & Upload Controls (`FR-022`, `FR-025`, `FR-033`, Article VII)

- **Decision**: Introduce `IMediaStorage` in `server/src/services/mediaStorage.ts` with a V1 `LocalDiskMediaStorage` implementation:
  - Writes validated buffers to `<DM_STORAGE_DIR>/<namespace>/<uuidv4>.<ext>` (default `server/storage/dm-media`, outside `public/` so `express.static` cannot expose or enumerate files).
  - Restricts `namespace` to `'attachments' | 'previews'` and `ext` to `'jpg' | 'png' | 'webp'` derived strictly from magic-byte detection (`file-type`), never from client-supplied filenames or `Content-Type` headers.
  - Exposes authenticated retrieval via `GET /api/messages/media/:namespace/:filename` (with strict regex validation rejecting `..`, `/`, or unknown patterns), returning `Cache-Control: private, max-age=86400, immutable` and `X-Content-Type-Options: nosniff`.
  - Authorizes `attachments` access by verifying the authenticated user is a non-deleted-side participant on a message referencing that `image_url` (or allow authenticated users for `previews` thumbnails).
  - Parameterize `validateFileMime(buffer, allowedMimes?)` in `server/src/utilities/uploadValidation.ts` so existing upload routes keep their configured list while DM attachments and link-preview thumbnails enforce `['image/jpeg', 'image/png', 'image/webp']` (`FR-022`, excluding `image/gif`).
- **Rationale**: Directly satisfies `FR-033` (pluggable abstraction swappable to S3, unguessable UUID filenames, cache headers, non-enumerable path) and Constitution Article VII (magic bytes, 5 MB cap via `multer.memoryStorage()`, strict path rejection).
- **Alternatives considered**: Storing DM images in `server/public/images/messages` via existing `upload.routes.ts`. Rejected because `upload.routes.ts` mounts under `/api/images` via `express.static` with predictable timestamped original filenames (`${date}-${originalname}`), permits `image/gif`, and cannot enforce participant access checks or non-enumerability (`FR-033`).

---

## 7. SSRF-Safe Async Link-Preview Unfurling (`FR-023`–`FR-027`, `FR-030`, Article IX)

- **Decision**: Implement `server/src/utilities/ssrfGuard.ts` and `server/src/services/linkPreviewService.ts`:
  - **URL Extraction & Normalization (`FR-023`, `FR-030`)**: Extract the first `http://` or `https://` URL from trimmed message `content`. Normalize via `URL`: lowercase scheme/hostname, strip default ports (`:80` for `http`, `:443` for `https`), strip hash fragment, remove tracking query params (`utm_*`, `fbclid`, `gclid`, `mc_cid`, `mc_eid`), and sort remaining query params deterministically. Reject non-`http`/`https` schemes, embedded credentials (`user:pass@`), or non-standard ports (`port !== '' && port !== '80' && port !== '443'`).
  - **SSRF Guard (`FR-024`, Article IX)**:
    - Resolve hostname via `dns.lookup(hostname, { all: true, verbatim: true })` (if literal IP, validate directly without DNS).
    - Reject if any resolved address falls inside blocked CIDR/special-use ranges: IPv4 `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10` (CGNAT), `127.0.0.0/8`, `169.254.0.0/16` (link-local + cloud metadata `169.254.169.254`), `172.16.0.0/12`, `192.0.0.0/24`, `192.0.2.0/24`, `192.168.0.0/16`, `198.18.0.0/15`, `198.51.100.0/24`, `203.0.113.0/24`, `224.0.0.0/4` (multicast), `240.0.0.0/4`; IPv6 `::/128`, `::1/128`, `::ffff:0:0/96` (extract embedded IPv4 and run IPv4 blocklist), `fc00::/7` (ULA), `fe80::/10` (link-local), `ff00::/8` (multicast).
    - Pin the validated IP via a custom `http.Agent` / `https.Agent` `lookup` callback (preserving TLS SNI `servername` for HTTPS) to prevent DNS rebinding (TOCTOU) between validation and socket connect.
    - Disable automatic redirects; follow `301`/`302`/`303`/`307`/`308` manually up to `LINK_PREVIEW_MAX_REDIRECTS` (default `3`), re-running full URL + port + DNS + IP validation on every `Location` target.
    - Enforce `LINK_PREVIEW_CONNECT_TIMEOUT_MS` (default `3000`), `LINK_PREVIEW_READ_TIMEOUT_MS` (default `5000`), `LINK_PREVIEW_MAX_HTML_BYTES` (default `1048576` = 1 MB), and `Content-Type` allow-list (`text/html`, `application/xhtml+xml`) for HTML fetch; for OG/Twitter thumbnail URLs, re-run the same SSRF guard, enforce `5 MB` cap, validate magic bytes (`image/jpeg`, `image/png`, `image/webp`), and persist via `IMediaStorage` (`previews` namespace).
  - **Cache & Stale-While-Revalidate (`FR-026`)**:
    - On `POST /api/messages/:recipientId`: extract & normalize URL; look up `link_previews` by `url` inside the send flow.
      - **Fresh cache hit (`fetched_at >= NOW() - INTERVAL '7 days'`)**: attach `link_preview_id` immediately in the insert and bump `last_accessed_at` asynchronously; `POST` returns the populated `linkPreview` immediately (`FR-001`).
      - **Stale cache hit (`fetched_at < NOW() - INTERVAL '7 days'`)**: attach the stale `link_preview_id` immediately (`FR-026` stale-while-revalidate) and enqueue an async background refresh (`setImmediate` / bounded queue with in-flight deduplication map keyed by normalized `url`).
      - **Cache miss**: insert message with `link_preview_id = NULL` (`FR-001`) and enqueue async unfurl; on success, upsert `link_previews` (`ON CONFLICT (url) DO UPDATE`) and `UPDATE messages SET link_preview_id = $1 WHERE message_id = $2`. On any SSRF block, timeout, or fetch error, log structured warning and leave `link_preview_id = NULL` (`FR-027`, `SC-011`).
    - Bound async background jobs using a small in-process concurrency limiter (max 5 concurrent unfurls) listening to `shutdownController.signal` so server shutdown aborts cleanly.
    - Schedule hourly LRU cache eviction in `server/src/utilities/scheduledTasks.ts`: delete oldest rows by `last_accessed_at ASC` whenever total rows exceed `LINK_PREVIEW_CACHE_MAX_ROWS` (default `10000`), keeping table growth bounded (`FR-026`). `messages.link_preview_id` uses `ON DELETE SET NULL` so eviction never breaks message rows.
- **Alternatives considered**:
  - Using third-party scraping libraries (e.g., `open-graph-scraper`) without custom IP-pinning agents. Rejected because standard HTTP clients follow redirects blindly and remain vulnerable to DNS rebinding and cloud-metadata SSRF (`FR-024`, Article IX).
  - Running a separate worker queue (BullMQ) for V1. Rejected as over-engineering for V1; an in-process bounded async queue + `link_previews` DB cache + `shutdownController` abort handling meets `FR-023`/`FR-026`/`FR-027` with zero new infrastructure dependencies.

---

## 8. Reused Repository Infrastructure

| Concern | Reused Module | Usage in Spec 012 |
|---|---|---|
| Authentication & CSRF | `server/src/middlewares/auth.ts` (`authorize_user`) | All `/api/messages/*` routes (`FR-035`) |
| Rate limiting | `server/src/middlewares/rateLimiter.ts` (`contentCreationLimiter`) | `POST /api/messages/:recipientId` (`FR-015`, Article VI) |
| Idempotency | `server/src/middlewares/idempotency.ts` (`idempotency`) | `POST /api/messages/:recipientId` (`FR-032`) |
| Validation | `server/src/middlewares/validation.ts`, `validations/common.ts` (`validateUUID`), `validations/pagination.ts` (`paginationValidator`) | Param/query/body validation across all DM routes |
| Upload validation | `server/src/utilities/uploadValidation.ts` (`validateFileMime`) | Magic-byte checks for DM images & preview thumbnails (`FR-022`, `FR-025`) |
| DB pool & retries | `server/src/database/pool.ts`, `server/src/utilities/withRetry.ts`, `server/src/utilities/pgError.ts` | Explicit transactions + retry on `40001`/`40P01` + SQLSTATE `23514`/`23503` mapping |
| Response envelope | `server/src/utilities/response.ts` (`sendResponse`), `server/src/utilities/appError.ts` | Unified success/error/paginated JSON envelopes (`FR-017`) |
| Background scheduling & shutdown | `server/src/utilities/scheduledTasks.ts`, `server/src/utilities/shutdown.ts` | Hourly `link_previews` LRU eviction & graceful abort of in-flight unfurls |
| Model registry | `server/src/controllers/factory.ts` | Export singleton `message_model` alongside peer models |
