# Tasks: Direct Messages

**Input**: Design documents from `/specs/012-direct-messages/`
**Prerequisites**: `plan.md` (required), `spec.md` (required, authoritative over initial seed notes), `data-model.md`, `contracts/messages-api.md`, `research.md`, `quickstart.md`
**Branch**: `012-direct-messages`

## Seed Checklist Overrides & Verification Notes

- **Authoritative Spec Scope (`FR-007`, `FR-019`)**: `GET /api/messages/unread-count` and `getUnreadCount` from the initial seed checklist are **excluded** because a global unread-total endpoint is explicitly out of scope for V1 (`FR-007`); only per-conversation `unreadCount` values in inbox responses are supported.
- **Expanded Scope (`FR-021`–`FR-035`)**: Expanded from the initial single-table seed sketch to 2 reversible `db-migrate` migrations (4 tables: `link_previews`, `messages` with nullable `ON DELETE SET NULL` FKs, `conversation_user_state`, `user_blocks`), 13 REST endpoints per `contracts/messages-api.md`, `IMediaStorage` local media storage, and SSRF-safe async link previews (Article IX).
- **Verification Gates (`pnpm test` absent)**: `server/package.json` defines no automated `test` script (deferred per Constitution Quality Standards). Each phase therefore gates on `cd server && npx tsc --noEmit && pnpm run lint && pnpm run prettier:check`, `db-migrate` up/down/up cycles, `psql` constraint & `EXPLAIN (ANALYZE, BUFFERS)` checks, and deterministic `curl` smoke checks from `quickstart.md`.

---

## Phase 1: Setup (Shared Infrastructure & Configuration)

**Purpose**: Add environment configuration defaults and ignore local DM media storage artifacts before creating migrations or services.

- [X] T001 Add DM storage (`DM_STORAGE_DIR`) and link-preview config keys (`LINK_PREVIEW_*`) with safe defaults in `server/src/configs/config.ts`
- [X] T002 [P] Ignore generated local DM media directory `server/storage/` in `.gitignore`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Database schema, shared TypeScript contracts, magic-byte upload validation parameterization, pluggable media storage, SSRF-safe link-preview engine, and request validators required before any user story phase.

**⚠️ CRITICAL**: No user story work can begin until this phase passes Gate T013.

- [X] T003 Create first `db-migrate` migration (`<ts1>-direct-messages-core.js`, `up.sql`, `down.sql`) for `link_previews` (surrogate PK, `UNIQUE(url)`, `idx_link_previews_last_accessed`) and `messages` (nullable `ON DELETE SET NULL` participant FKs, immutable `conversation_key`, `chk_messages_no_self`, `chk_messages_content_length`, `chk_messages_read_consistency`, `idx_messages_conv_created`, partial `idx_messages_unread_partial`, and partial FK indexes) in `server/migrations/` and `server/migrations/sqls/`
- [X] T004 Create second `db-migrate` migration (`<ts2>-direct-messages-state-blocks.js`, `up.sql`, `down.sql`) for `conversation_user_state` (`chk_cus_inbox_status`, `chk_cus_unread_nonnegative`, `chk_cus_not_self`, `idx_cus_inbox_feed`, `idx_cus_other_user_id`) and `user_blocks` (`chk_user_blocks_no_self`, `idx_user_blocks_blocked_id`) in `server/migrations/` and `server/migrations/sqls/` (depends on T003)
- [X] T005 Verify Phase 2A schema gate: run `cd server && pnpm run migrate:up && pnpm run migrate:down -c 2 && pnpm run migrate:up` and confirm via `psql` that `chk_messages_no_self` and `chk_messages_content_length` reject self-DMs and blank/`>2000`-char payloads with SQLSTATE `23514`
- [X] T006 [P] Define strict TypeScript DM contracts (`TLinkPreview`, `TMessage`, `TOtherParticipant`, `TConversation`, `TBlockEntry`) and canonical `buildConversationKey` helper in `server/src/types/message.ts`
- [X] T007 [P] Parameterize `validateFileMime(buffer, allowedMimes?)` to support DM-specific MIME allow-list `['image/jpeg', 'image/png', 'image/webp']` while preserving existing defaults in `server/src/utilities/uploadValidation.ts`
- [X] T008 [P] Implement `IMediaStorage` interface and `LocalDiskMediaStorage` (UUID filenames, strict namespace/filename regex, non-enumerable `storage/dm-media` layout) in `server/src/services/mediaStorage.ts`
- [X] T009 [P] Implement Article IX SSRF guard (`http`/`https` ports 80/443 only, `dns.lookup({ all: true })` private/link-local/CGNAT/loopback/IPv6 CIDR filter, IP-pinned HTTP(S) agent, manual ≤3 redirect re-validator, 3s connect / 5s read timeouts, 1 MB HTML / 5 MB image caps) in `server/src/utilities/ssrfGuard.ts`
- [X] T010 Implement `linkPreviewService` (URL normalization stripping `utm_*`/default ports/fragments, HTML OG/Twitter/meta extractor, 7-day stale-while-revalidate DB lookup/upsert, bounded in-memory async queue wired to `shutdownController`, validated thumbnail persistence via `IMediaStorage`, and LRU eviction) in `server/src/services/linkPreviewService.ts` (depends on T006, T007, T008, T009)
- [X] T011 Register hourly `link_previews` LRU eviction cron job in `server/src/utilities/scheduledTasks.ts` and start it during bootstrap in `server/src/index.ts` (depends on T010)
- [X] T012 [P] Implement `express-validator` chains (`validateSendMessage` with `trim()`, `1`–`2000` char bound, and `recipientId` UUID check; `validateConversationKey`; `validateMediaParams`) in `server/src/middlewares/validations/messages.ts`
- [X] T013 Verify Phase 2 static & security gate: run `cd server && npx tsc --noEmit && pnpm run lint && pnpm run prettier:check` and run targeted Node/tsx verification checks confirming `ssrfGuard` rejects `127.0.0.1`, `10.0.0.1`, `169.254.169.254`, `[::1]`, `[::ffff:127.0.0.1]`, non-80/443 ports, and redirects to private IPs while `LocalDiskMediaStorage` + `validateFileMime` reject spoofed image magic bytes

**Checkpoint**: Schema migrations, DM contracts, media storage, SSRF protection, link-preview worker, and input validators ready — user story phases can proceed.

---

## Phase 3: User Story 1 - Send a Private Message (Priority: P1) 🎯 MVP

**Goal**: Enable an authenticated user to send a private 1-to-1 message with trimmed text (`1`–`2000` chars), an optional validated image attachment (`≤ 5 MB`), and an asynchronous SSRF-safe link preview for URLs in text, protected by bidirectional block checks, `contentCreationLimiter`, and `Idempotency-Key`.

**Independent Test**: Send a text, text+image, and text+URL message from Alice to Bob; verify `201 Created`, DB persistence, `Idempotency-Key` replay deduplication, `422` on self/empty/`2001`-char input, `404` on unknown recipient, `400`/`413` on spoofed/oversized images, and authenticated attachment retrieval via `/api/messages/media/:namespace/:filename`.

- [X] T014 [US1] Implement `MessageModel` class skeleton (`pool`, `withRetry`, `classifyPgError`, explicit `BEGIN`/`COMMIT`/`ROLLBACK` + `finally` client release), `sendMessage` (`AppError(..., 422)` pre-insert self-send guard + `23514` fallback mapped cleanly without leaking constraint names, recipient existence check, bidirectional `user_blocks` check returning generic 403, `follows` + `conversation_user_state` deterministic-lock upsert for `'inbox'`/`'request'` setting `updated_at = CURRENT_TIMESTAMP`, cached `link_preview_id` lookup, `messages` insert), and `canAccessAttachment` in `server/src/models/message.ts`
- [X] T015 [US1] Instantiate and export `message_model` singleton in `server/src/controllers/factory.ts` (depends on T014)
- [X] T016 [US1] Implement `sendMessage` (JSON + optional multipart image upload with `validateFileMime` + `IMediaStorage` cleanup on DB error + non-blocking `linkPreviewService.enqueueUnfurl`) and `getMessageMedia` (participant-checked attachment streaming + authenticated preview serving with `nosniff` and `private, max-age=86400, immutable` headers) in `server/src/controllers/messageController.ts` (depends on T010, T015)
- [X] T017 [US1] Create `server/src/routes/apis/messageRoutes.ts` with `authorize_user`, conditional multipart `multer.memoryStorage()` (`5 MB` limit) + `POST /:recipientId` (`contentCreationLimiter`, `idempotency`, `validateSendMessage`, `validationMiddleware`), and `GET /media/:namespace/:filename` (`validateMediaParams`, `validationMiddleware`) (depends on T012, T016)
- [X] T018 [US1] Import and mount `messages` router under `/messages` in `server/src/routes/index.ts` (depends on T017)
- [X] T019 [US1] Verify US1 gate: run `cd server && npx tsc --noEmit && pnpm run lint && pnpm run prettier:check` and execute `curl` smoke checks from `specs/012-direct-messages/quickstart.md` confirming text send, `Idempotency-Key` replay, `401`/`400`/`404`/`413`/`422`/`429` error paths, image attachment storage & authorized `GET /api/messages/media/...` retrieval, and SSRF URL handling (`169.254.169.254` skipped, `https://example.com` non-blocking)

**Checkpoint**: US1 MVP complete — messages can be sent, validated, rate-limited, deduplicated, attached with images, and safely previewed.

---

## Phase 4: User Story 2 - View Conversation List with Unread Counts (Priority: P1)

**Goal**: Serve each authenticated user's main inbox ordered by `(last_visible_message_at DESC, conversation_key DESC)` via `conversation_user_state` in O(page size) with zero `COUNT(*)`, showing one entry per conversation with `otherParticipant`, latest visible snippet, timestamp, and per-conversation `unreadCount` (excluding pending requests).

**Independent Test**: Exchange messages with 3+ users, verify `GET /api/messages/conversations` returns one entry per conversation ordered most-recent-first with accurate `unreadCount` and paginated cursor traversal without skips/duplicates or `COUNT(*)`.

- [X] T020 [US2] Implement `getConversations` (parameterized keyset pagination on `conversation_user_state` filtered by `inbox_status = 'inbox'` and `last_visible_message_id IS NOT NULL`, joining `messages` and `users` for `otherParticipant`, with `limit + 1` cursor tokens) in `server/src/models/message.ts` (depends on T014)
- [X] T021 [US2] Implement `getConversations` controller handler returning `sendResponse.success` with `IPaginatedResult<TConversation>` (`{ data, pagination }`) in `server/src/controllers/messageController.ts` (depends on T020)
- [X] T022 [US2] Register `GET /conversations` (`paginationValidator`, `validationMiddleware`) before parameterized routes in `server/src/routes/apis/messageRoutes.ts` (depends on T021)
- [X] T023 [US2] Verify US2 gate: run `cd server && npx tsc --noEmit && pnpm run lint && pnpm run prettier:check` and verify `GET /api/messages/conversations` via `curl` for empty inbox, multi-user ordering, accurate `unreadCount` (sender messages never counted), and cursor pagination across pages

**Checkpoint**: US1 + US2 independently verifiable — users can send DMs and browse their main inbox.

---

## Phase 5: User Story 3 - View Message History with a Specific User (Priority: P1)

**Goal**: Deliver private 1-to-1 thread history ordered oldest-first (`created_at ASC, message_id ASC`) with composite keyset pagination loading older messages backwards, read-on-open marking for `'inbox'` threads only (never `'request'`), and support for both peer `:userId` and `:conversationKey` (preserving access when a peer is deleted).

**Independent Test**: Exchange 10+ messages, open `GET /api/messages/:userId` and `GET /api/messages/conversations/:conversationKey`, verify oldest-first ordering, backwards cursor pagination with zero skips/duplicates across pages, `"[deleted user]"` / `null` peer handling, and automatic read-marking on initial load only when `inbox_status = 'inbox'`.

- [X] T024 [US3] Implement `getConversationHistory` in `server/src/models/message.ts` (authorize viewer party on `conversation_key`, execute read-on-open inside `BEGIN`/`COMMIT` `withRetry` when `inbox_status = 'inbox'` and initial forward load without older cursor, skip read-marking when `inbox_status = 'request'`, fetch `limit + 1` newest-matching slice before reversing to oldest-first, join `link_previews` on `link_preview_id`, exclude viewer's soft-deleted rows) (depends on T020)
- [X] T025 [US3] Implement `getConversationByUser` (`GET /:userId`) and `getConversationByKey` (`GET /conversations/:conversationKey`, enforcing `conversation_key` participation `403`) handlers in `server/src/controllers/messageController.ts` (depends on T024)
- [X] T026 [US3] Register `GET /conversations/:conversationKey` (`validateConversationKey`, `paginationValidator`, `validationMiddleware`) before `GET /:userId` (`validateUUID('userId', 'User ID')`, `paginationValidator`, `validationMiddleware`) in `server/src/routes/apis/messageRoutes.ts` (depends on T025)
- [X] T027 [US3] Verify US3 gate: run `cd server && npx tsc --noEmit && pnpm run lint && pnpm run prettier:check` and test oldest-first rendering, backwards keyset cursor pagination with identical-timestamp tie-breaking, read-on-open for `'inbox'`, non-participant `403` on `/conversations/:conversationKey`, and async `linkPreview` attachment on refetch

**Checkpoint**: Core P1 loop complete (US1 Send + US2 Inbox + US3 History).

---

## Phase 6: User Story 4 - Read Receipts (Priority: P2)

**Goal**: Support explicit idempotent read-marking (`PATCH /api/messages/read/:userId` and `PATCH /api/messages/:messageId/read`) that sets `is_read = TRUE` and `read_at` at most once for incoming non-deleted `'inbox'` messages, keeps `conversation_user_state.unread_count` synchronized under concurrency, and never marks sender messages or pending `'request'` threads as read.

**Independent Test**: Have Alice send 2 messages to Bob (`inbox_status = 'inbox'`), mark one via `PATCH /api/messages/:messageId/read` and the rest via `PATCH /api/messages/read/:userId`, verify `unreadCount` decrements accurately, `readAt` never changes on repeat calls, and sender receives `403` when attempting to mark their own sent message read.

- [X] T028 [US4] Implement `markConversationAsRead` and `markMessageAsRead` inside `BEGIN`/`COMMIT` `withRetry` transactions in `server/src/models/message.ts` (lock `conversation_user_state` row `FOR UPDATE`, enforce `inbox_status = 'inbox'` returning `403` on pending `'request'` and `recipient_id = viewer_id` and `deleted_by_recipient = FALSE`, set `read_at = COALESCE(read_at, CURRENT_TIMESTAMP)` and explicit `updated_at = CURRENT_TIMESTAMP`, update `unread_count` and `last_read_message_id`/`last_read_at`/`updated_at`) (depends on T024)
- [X] T029 [US4] Implement `markConversationAsRead` and `markMessageAsRead` controller handlers in `server/src/controllers/messageController.ts` (depends on T028)
- [X] T030 [US4] Register `PATCH /read/:userId` before `PATCH /:messageId/read` with `validateUUID` and `validationMiddleware` in `server/src/routes/apis/messageRoutes.ts` (depends on T029)
- [X] T031 [US4] Verify US4 gate: run `cd server && npx tsc --noEmit && pnpm run lint && pnpm run prettier:check` and verify single-message and full-conversation read receipts, idempotent `readAt`, `403` when sender attempts `PATCH /:messageId/read`, and zero unread drift

**Checkpoint**: US4 complete — explicit and implicit read receipts are consistent and idempotent.

---

## Phase 7: User Story 5 - Delete a Message (Soft Delete) (Priority: P2)

**Goal**: Allow either sender or recipient to hide a message from their own view via `DELETE /api/messages/:messageId` without affecting the other party or read state, keeping operations idempotent and hiding conversations from a user's inbox once all messages are soft-deleted on their side.

**Independent Test**: Delete a message as sender and verify it vanishes from sender's history/preview while remaining intact for recipient; delete an unread incoming message as recipient and verify `unread_count` decrements without setting `is_read`; repeat delete and verify `200 OK` idempotent no-op; delete non-party message and verify `403`.

- [X] T032 [US5] Implement `softDeleteMessage` inside `BEGIN`/`COMMIT` `withRetry` in `server/src/models/message.ts` (select non-locking first to return `404` if missing / `403` if non-party, then lock `conversation_user_state` `FOR UPDATE` before locking `messages` `FOR UPDATE` to prevent deadlocks, short-circuit idempotently if viewer flag already `TRUE`, set `deleted_by_sender` or `deleted_by_recipient` + `updated_at = CURRENT_TIMESTAMP` without touching `is_read`/`read_at`, recompute viewer's `unread_count`, `last_visible_message_id`, `last_visible_message_at`, and `updated_at`) (depends on T028)
- [X] T033 [US5] Implement `deleteMessage` controller handler in `server/src/controllers/messageController.ts` (depends on T032)
- [X] T034 [US5] Register `DELETE /:messageId` (`validateUUID('messageId', 'Message ID')`, `validationMiddleware`) in `server/src/routes/apis/messageRoutes.ts` (depends on T033)
- [X] T035 [US5] Verify US5 gate: run `cd server && npx tsc --noEmit && pnpm run lint && pnpm run prettier:check` and test per-user soft delete isolation, idempotent repeat `DELETE`, `403` for third party, unread-count decrement on unread deletion, and inbox removal when last visible message is deleted

**Checkpoint**: All 5 user stories (US1–US5) implemented and independently verified.

---

## Phase 8: Blocks, Message Requests & Account-Deletion Anonymization (`FR-029`, `FR-034`)

**Purpose**: Complete non-story safety & lifecycle requirements from `spec.md` Clarifications and `FR-029`/`FR-034` — message requests listing & accept/decline workflow, bidirectional user block management endpoints, and verification of `"[deleted user]"` account-deletion anonymization.

- [X] T036 Implement `getMessageRequests`, `acceptMessageRequest`, `declineMessageRequest`, `listBlockedUsers`, `blockUser`, and `unblockUser` inside explicit `BEGIN`/`COMMIT` `withRetry` transactions in `server/src/models/message.ts` (setting `updated_at = CURRENT_TIMESTAMP` on all `messages`/`conversation_user_state` updates) (depends on T032)
- [X] T037 Implement request (`getRequests`, `acceptRequest`, `declineRequest`) and block (`getBlocks`, `blockUser`, `unblockUser`) controller handlers in `server/src/controllers/messageController.ts` (depends on T036)
- [X] T038 Register `GET /requests`, `POST /requests/:userId/accept`, `POST /requests/:userId/decline`, `GET /blocks`, `POST /blocks/:userId`, and `DELETE /blocks/:userId` **before** `/:userId`/`/:messageId` routes in `server/src/routes/apis/messageRoutes.ts` (depends on T037)
- [X] T039 Verify Phase 8 gate: run `cd server && npx tsc --noEmit && pnpm run lint && pnpm run prettier:check` and execute `quickstart.md` scenarios 3, 4, and 7 confirming bidirectional `403` block + unblock + preserved history, non-mutual routing to `/requests` with no read-receipt on preview and promotion on `/accept`, soft-delete on `/decline`, and `"[deleted user]"` preservation across multiple deleted-user threads after deleting a test user row

**Checkpoint**: All 13 REST endpoints and all `FR-001`–`FR-035` requirements complete.

---

## Phase 9: Polish, Scale Benchmarks & Final Quality Gate (`SC-001`–`SC-011`)

**Purpose**: Verify query plan performance targets at scale (`SC-008`), enforce strict `AGENTS.md` / Constitution compliance across all touched files, and run final static + API checks.

- [X] T040 Seed synthetic scale dataset (1,000+ conversations, 10,000+ messages) in local test database and run `EXPLAIN (ANALYZE, BUFFERS)` queries from `specs/012-direct-messages/quickstart.md` confirming `idx_cus_inbox_feed` and `idx_messages_conv_created` index scans, zero `COUNT(*)`, inbox latency `< 200 ms`, and history latency `< 150 ms`
- [X] T041 [P] Audit all new and modified files under `server/src/` (`types/message.ts`, `models/message.ts`, `services/mediaStorage.ts`, `services/linkPreviewService.ts`, `utilities/ssrfGuard.ts`, `utilities/uploadValidation.ts`, `utilities/scheduledTasks.ts`, `middlewares/validations/messages.ts`, `controllers/messageController.ts`, `controllers/factory.ts`, `routes/apis/messageRoutes.ts`, `routes/index.ts`, `configs/config.ts`, `index.ts`) for `AGENTS.md` JSDoc rules (`@route`, imperative summary, `@returns`), `preserve-caught-error` (`{ cause: error }`), strict TypeScript (no `any`, no `?.!`), and Constitution sectional comments
- [X] T042 Run final static quality gate (`cd server && npx tsc --noEmit && pnpm run lint && pnpm run prettier:check`) and re-verify key smoke flows across all 13 endpoints

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 (Setup)**: No dependencies — starts immediately.
- **Phase 2 (Foundational)**: Depends on Phase 1 (`config.ts`) — **BLOCKS all user story phases (Phases 3–8)**.
- **Phase 3 (US1 — Send MVP)**: Depends on Phase 2 completion.
- **Phase 4 (US2 — Conversation List)**: Depends on US1 (`MessageModel` + `messageRoutes.ts` + `messageController.ts` baseline) so inbox queries have real message rows and `conversation_user_state` entries.
- **Phase 5 (US3 — Message History)**: Depends on US2 (shared controller/router layout and inbox state consistency).
- **Phase 6 (US4 — Read Receipts)**: Depends on US3 (`getConversationHistory` read-on-open state contract).
- **Phase 7 (US5 — Soft Delete)**: Depends on US4 (`unread_count` + `is_read` invariants finalized).
- **Phase 8 (Blocks, Message Requests & Account Deletion)**: Depends on US5 (`declineMessageRequest` soft-delete semantics & `conversation_user_state` projections).
- **Phase 9 (Polish & Scale Gate)**: Depends on Phases 1–8 completion.

### Parallel Opportunities

- **Within Phase 1**: `T001` and `T002` run in parallel.
- **Within Phase 2**: After `T005` schema gate (or alongside SQL authoring), `T006` (`types/message.ts`), `T007` (`uploadValidation.ts`), `T008` (`mediaStorage.ts`), `T009` (`ssrfGuard.ts`), and `T012` (`validations/messages.ts`) touch separate files and can be implemented in parallel before `T010` (`linkPreviewService.ts`).
- **Within Phase 9**: `T040` (DB benchmark) and `T041` (static/JSDoc audit) can run in parallel before `T042`.

---

## Parallel Example: Phase 2 Foundational Infrastructure

```text
# After T001-T005 (config + migrations), run these 5 independent file tasks in parallel:
Task T006: Create TypeScript DM types & buildConversationKey in server/src/types/message.ts
Task T007: Parameterize validateFileMime(buffer, allowedMimes?) in server/src/utilities/uploadValidation.ts
Task T008: Implement IMediaStorage & LocalDiskMediaStorage in server/src/services/mediaStorage.ts
Task T009: Implement Article IX SSRF guard in server/src/utilities/ssrfGuard.ts
Task T012: Implement express-validator rules in server/src/middlewares/validations/messages.ts

# Then integrate sequentially:
Task T010: Implement linkPreviewService.ts (uses T006, T007, T008, T009)
Task T011: Wire hourly LRU eviction cron in scheduledTasks.ts & index.ts (uses T010)
```

---

## Implementation Strategy

### MVP First (Phases 1–3: Setup + Foundational + US1)

1. Complete Phase 1 (`T001`–`T002`) and Phase 2 (`T003`–`T013`).
2. Complete Phase 3 (`T014`–`T019` — US1 Send + Image + Async SSRF-Safe Link Preview).
3. **STOP and VALIDATE** at Gate `T019`: verified DB constraints, SSRF blocks, image magic bytes, rate limit, and idempotent send MVP.

### Incremental Delivery

4. Add US2 (`T020`–`T023`) → Inbox with O(page) unread counts.
5. Add US3 (`T024`–`T027`) → Oldest-first history, cursor pagination, read-on-open.
6. Add US4 (`T028`–`T031`) → Explicit read receipts (`PATCH`).
7. Add US5 (`T032`–`T035`) → Per-user soft delete & empty-thread hiding.
8. Add Phase 8 (`T036`–`T039`) → Blocks, message requests, and `"[deleted user]"` verification.
9. Finish Phase 9 (`T040`–`T042`) → Scale `EXPLAIN ANALYZE` verification (`SC-008`) & final quality gate.

---

## Plan-Phase Mapping (`specs/012-direct-messages/plan.md`)

| `plan.md` Phase | Mapped `tasks.md` Tasks |
|---|---|
| **Phase A** (Schema & Config) | `T001`–`T005` |
| **Phase B** (Storage & SSRF-Safe Link Previews) | `T006`–`T013` |
| **Phase C** (Core DM Model, Controller & Routes) | `T014`–`T035` |
| **Phase D** (Blocks, Requests & Account Deletion) | `T036`–`T039` |
| **Phase E** (Scale Benchmarks & Final Quality Gate) | `T040`–`T042` |


---

## Closing Note — Automated by Spec `014-testing` (FR-041)

The manual verification checks from this spec were automated in `specs/014-testing/tasks.md` (existing checkboxes above are left unchanged):

- `T027` → `T065` (`server/tests/model/message.history.test.ts`), `T066` (`server/tests/model/message.read.test.ts`), and `T071` (`server/tests/api/message.api.test.ts`)
- `T035` → `T067` (`server/tests/model/message.delete.test.ts`) and `T071` (`server/tests/api/message.api.test.ts`)
- `T039` and the account-deletion check → `T068` (`server/tests/model/message.requests.test.ts`), `T069` (`server/tests/model/message.blocks.test.ts`), `T070` (`server/tests/model/message.deletedUser.test.ts`), and `T071` (`server/tests/api/message.api.test.ts`)
- `T040` (scale `EXPLAIN ANALYZE` benchmark) remains manual.
