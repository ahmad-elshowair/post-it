# Implementation Plan: Direct Messages

**Branch**: `012-direct-messages` | **Date**: 2026-12-10 | **Spec**: [spec.md](./spec.md)  
**Input**: Feature specification from `/specs/012-direct-messages/spec.md` (authoritative over initial seed notes, including `## Clarifications` and `FR-001`–`FR-035`) and [checklists/backend.md](./checklists/backend.md) (40/40 passed).

---

## Summary

Implement private one-to-one direct messaging for the `post-it` Express/PostgreSQL backend (`server/`). Messages carry required trimmed text (`1`–`2000` chars), an optional single validated image attachment (`image/jpeg`, `image/png`, `image/webp` ≤ 5 MB) stored via a pluggable `IMediaStorage` abstraction (`LocalDiskMediaStorage` in V1), and at most one asynchronous SSRF-safe link preview cached in `link_previews` (7-day stale-while-revalidate + hourly LRU eviction). Conversations are grouped by an immutable canonical `conversation_key` (`LEAST:GREATEST`) with nullable `ON DELETE SET NULL` user FKs on `messages` so deleted accounts anonymize cleanly to `"[deleted user]"` without collapsing threads. Inbox listing, per-conversation unread counts, and message-request routing (`inbox` vs `request`) are served in O(page size) with zero `COUNT(*)` via a denormalized `conversation_user_state` table and composite keyset cursors, alongside bidirectional `user_blocks` enforcement (`403 Forbidden`). All mutating and read-marking operations execute inside explicit `BEGIN`/`COMMIT` transactions wrapped with `withRetry`, reusing existing auth, `contentCreationLimiter`, `idempotency`, `sendResponse`, `classifyPgError`, and `scheduledTasks` infrastructure.

---

## Technical Context

**Language/Version**: TypeScript 5.x (strict mode, ESM `NodeNext`), Node.js 20+  
**Primary Dependencies**: Express 4, `pg` 8 (raw parameterized SQL, no ORM), `db-migrate`, `express-validator`, `express-rate-limit`, `rate-limit-redis`, `ioredis`, `multer` 1.4, `file-type` 22, `node-cron` 3, `helmet` 7  
**Storage**: PostgreSQL 15+ (`link_previews`, `messages`, `conversation_user_state`, `user_blocks`), Redis (reused for rate limiting & `Idempotency-Key`), Local Disk (`IMediaStorage` abstraction for DM attachments & preview thumbnails)  
**Testing**: Manual verification + `psql` constraint & `EXPLAIN (ANALYZE, BUFFERS)` checks per `quickstart.md` (automated test runner deferred per Constitution Quality Standards; static gates: `pnpm run lint`, `pnpm run prettier:check`, `npx tsc --noEmit`)  
**Target Platform**: Linux/macOS Node.js REST API server (`server/`)  
**Project Type**: web-service (backend REST API; client UI integration out of scope for this plan)  
**Performance Goals**: Inbox list p95 < 200 ms at 1,000+ conversations (`SC-008`); thread history p95 < 150 ms at 10,000+ messages (`SC-008`); send response < 3s across all payload types (`SC-001`, `SC-009`), verified via `EXPLAIN ANALYZE` index scans and zero `COUNT(*)` queries  
**Constraints**: All DB changes via `db-migrate` (≤ 2 tables per migration); parameterized SQL only; strict TS (no `any`, no `?.!`, `preserve-caught-error`); cursor/keyset pagination only; SSRF protection per Constitution Article IX; `GET /api/messages/unread-count` explicitly excluded per `FR-007`  
**Scale/Scope**: 4 new tables split across 2 migrations (`link_previews`, `messages`, `conversation_user_state`, `user_blocks`); 13 API endpoints under `/api/messages`; 7 new `server/src/` files + 6 targeted integrations in existing `server/src/` files

---

## Constitution Check

*GATE: Evaluated before Phase 0 research and re-verified after Phase 1 design.*

| Principle | Requirement | Pre-Research Status | Post-Design Status | Design Evidence |
|---|---|---|---|---|
| **I. Full-Stack TypeScript Strictness** | Strict TS, no `any`, shared contracts | ✅ Pass | ✅ Pass | Explicit `TMessage`, `TConversation`, `TLinkPreview`, `TBlockEntry`, `TOtherParticipant` in `types/message.ts`; `unknown`/typed errors; no `?.!` |
| **II. Security & Auth Priority** | Zero-trust auth, CSRF, parameterized SQL (`pg`) | ✅ Pass | ✅ Pass | `authorize_user` on every route (`FR-035`); viewer identity from `req.user.id`; `$1..$N` parameterized SQL only; media endpoint enforces participant authorization |
| **III. Component-Driven UI & State** | Frontend Zustand / react-hook-form | ✅ N/A | ✅ N/A | Backend-only plan; frontend components out of scope |
| **IV. Relational Data Integrity** | `db-migrate` first, explicit transactions, no leaked schema | ✅ Pass | ✅ Pass | 2 reversible `db-migrate` migrations; `BEGIN/COMMIT/ROLLBACK` + `finally` release + `withRetry`; `classifyPgError` maps `23514`/`23503` cleanly; `ON DELETE SET NULL` preserves surviving history |
| **V. Predictable RESTful API** | Domain routes, standardized envelope | ✅ Pass | ✅ Pass | `/api/messages/*` REST routes; `sendResponse.success` / `sendResponse.error` & `AppError` envelopes |
| **VI. Tiered Rate Limiting** | `contentCreationLimiter` from env config | ✅ Pass | ✅ Pass | Reuses `contentCreationLimiter` (25 req/min/user, HTTP 429 + `Retry-After`) on `POST /api/messages/:recipientId` |
| **VII. File Upload Validation** | Magic-byte MIME, 5 MB cap, path safety | ✅ Pass | ✅ Pass | `multer.memoryStorage()` 5 MB cap; `validateFileMime` restricted to `['image/jpeg', 'image/png', 'image/webp']` for attachments & preview thumbnails; strict namespace/UUID regex |
| **VIII. Efficiency & Performance** | Keyset cursor pagination, zero `COUNT(*)` | ✅ Pass | ✅ Pass | Composite `(ts, id)` keyset cursors on inbox/requests/history; `conversation_user_state` eliminates `COUNT(*)` & `GROUP BY`; `limit + 1` pattern |
| **IX. Outbound Request Safety (v1.3.0)** | DNS/CIDR SSRF guard, redirect re-validation, timeouts, size/type caps, async unfurl, graceful degradation | ✅ Pass | ✅ Pass | `ssrfGuard.ts` (`http`/`https` ports 80/443, `dns.lookup` IPv4/IPv6 blocklist + IP-pinning agent, manual ≤3 redirects with re-check, 3s/5s timeouts, 1 MB HTML / 5 MB image caps); async non-blocking unfurl + `linkPreviewService.ts` |

**Gate Result**: All applicable gates pass pre-research and post-design. Zero constitution violations.

---

## Project Structure

### Documentation (this feature)

```text
specs/012-direct-messages/
├── spec.md                       # Authoritative specification (FR-001..FR-035)
├── plan.md                       # This file (/speckit-plan output)
├── research.md                   # Phase 0 — design decisions, seed overrides & rationale
├── data-model.md                 # Phase 1 — DDL, constraints, indexes, state transitions
├── quickstart.md                 # Phase 1 — migration, smoke test & EXPLAIN ANALYZE gates
├── contracts/
│   └── messages-api.md           # Phase 1 — REST endpoint & TypeScript contracts
├── checklists/
│   └── backend.md                # Pre-plan quality gate (40/40 passed)
└── tasks.md                      # Phase 2 output (/speckit.tasks — NOT created here)
```

### Source Code (`server/`)

```text
server/
├── migrations/
│   ├── <ts1>-direct-messages-core.js
│   ├── <ts2>-direct-messages-state-blocks.js
│   └── sqls/
│       ├── <ts1>-direct-messages-core-up.sql          # link_previews, messages
│       ├── <ts1>-direct-messages-core-down.sql
│       ├── <ts2>-direct-messages-state-blocks-up.sql  # conversation_user_state, user_blocks
│       └── <ts2>-direct-messages-state-blocks-down.sql
└── src/
    ├── types/
    │   └── message.ts                    # NEW — TMessage, TLinkPreview, TConversation, TBlockEntry, TOtherParticipant
    ├── models/
    │   └── message.ts                    # NEW — transactional DM, inbox/requests, read-receipt, soft-delete & block queries
    ├── services/
    │   ├── mediaStorage.ts               # NEW — IMediaStorage + LocalDiskMediaStorage (FR-033)
    │   └── linkPreviewService.ts         # NEW — URL normalization, OG/Twitter parser, 7d SWR cache, async queue, LRU eviction
    ├── utilities/
    │   ├── ssrfGuard.ts                  # NEW — DNS/CIDR validator, IP-pinned HTTP(S) agent, redirect re-validator (Art. IX)
    │   ├── uploadValidation.ts           # MODIFY — accept optional allowedMimes param (keep default for existing routes)
    │   └── scheduledTasks.ts             # MODIFY — register hourly link_previews LRU eviction task
    ├── middlewares/
    │   └── validations/
    │       └── messages.ts               # NEW — express-validator rules for send, key, media params
    ├── controllers/
    │   ├── messageController.ts          # NEW — handlers for send, inbox, requests, history, read, delete, blocks, media
    │   └── factory.ts                    # MODIFY — instantiate and export message_model
    ├── routes/
    │   ├── apis/
    │   │   └── messageRoutes.ts          # NEW — mount auth, contentCreationLimiter, idempotency, multer, validators
    │   └── index.ts                      # MODIFY — mount routes.use('/messages', messages)
    ├── configs/
    │   └── config.ts                     # MODIFY — add DM storage & link-preview env config with defaults
    └── index.ts                          # MODIFY — start scheduled link-preview LRU cleanup task
```

**Structure Decision**: Keep the smallest complete server-side module set matching existing conventions (`server/src/models/`, `controllers/`, `routes/apis/`, `middlewares/validations/`, `services/`, `utilities/`). Block and request operations live inside `models/message.ts` and `controllers/messageController.ts` because they share the `conversation_user_state` transaction boundaries directly. No client files are added or modified in this backend plan.

---

## Verification-Gated Execution Phases

Each implementation phase ends with a mandatory verification gate before advancing to the next phase.

### Phase A: Schema & Migrations (`FR-002`–`FR-005`, `FR-029`–`FR-031`, `FR-034`)
- **Scope**:
  - Author `direct-messages-core` (`link_previews`, `messages`) and `direct-messages-state-blocks` (`conversation_user_state`, `user_blocks`) JS wrappers + `up.sql`/`down.sql` scripts.
  - Add `DM_STORAGE_DIR` and `LINK_PREVIEW_*` config keys to `server/src/configs/config.ts`.
- **Verification Gate A**:
  - `pnpm run migrate:up`, `pnpm run migrate:down -c 2`, and `pnpm run migrate:up` succeed cleanly with zero leftover objects on `down`.
  - Direct `psql` inserts verify `chk_messages_no_self` and `chk_messages_content_length` reject self-DMs and blank/`>2000`-char payloads with SQLSTATE `23514`, while nullable `sender_id`/`recipient_id` allow `ON DELETE SET NULL`.

### Phase B: Storage & SSRF-Safe Link-Preview Services (`FR-022`–`FR-027`, `FR-033`, Articles VII & IX)
- **Scope**:
  - Parameterize `validateFileMime(buffer, allowedMimes?)` in `server/src/utilities/uploadValidation.ts`.
  - Implement `server/src/services/mediaStorage.ts` (`IMediaStorage`, `LocalDiskMediaStorage` with UUID filenames and path-safety checks).
  - Implement `server/src/utilities/ssrfGuard.ts` (scheme/port restriction, DNS resolution + private/metadata IPv4/IPv6 blocklist, IP-pinned socket lookup, manual ≤ 3-redirect re-validation, timeouts, byte/MIME caps).
  - Implement `server/src/services/linkPreviewService.ts` (URL normalization, OG/Twitter/meta extraction, 7-day stale-while-revalidate lookup/upsert, bounded async queue wired to `shutdownController`, thumbnail validation + `IMediaStorage` persistence, LRU eviction method) and schedule hourly eviction in `server/src/utilities/scheduledTasks.ts` + `server/src/index.ts`.
- **Verification Gate B**:
  - `npx tsc --noEmit && pnpm run lint && pnpm run prettier:check` pass in `server/`.
  - Unit/smoke checks verify SSRF guard blocks `127.0.0.1`, `10.0.0.1`, `169.254.169.254`, `[::1]`, `[::ffff:127.0.0.1]`, non-80/443 ports, and redirects into private IPs; valid PNG/JPEG/WebP buffers save under `storage/dm-media/` with UUID names while spoofed MIME bytes fail.

### Phase C: Core Messaging Model, Controller & Routes (`FR-001`–`FR-022`, `FR-031`–`FR-033`, `FR-035`)
- **Scope**:
  - Create `server/src/types/message.ts`, `server/src/models/message.ts`, `server/src/middlewares/validations/messages.ts`, `server/src/controllers/messageController.ts`, and `server/src/routes/apis/messageRoutes.ts`.
  - Register `message_model` in `server/src/controllers/factory.ts` and mount `/messages` in `server/src/routes/index.ts`.
  - Implement send (JSON + optional multipart image, `contentCreationLimiter`, `idempotency`, async link preview trigger), main inbox (`GET /conversations`), thread history (`GET /:userId` & `GET /conversations/:conversationKey` oldest-first with composite cursor), read receipts (`PATCH /:messageId/read`, `PATCH /read/:userId`, read-on-open), per-user soft delete (`DELETE /:messageId`), and authorized media delivery (`GET /media/:namespace/:filename`).
- **Verification Gate C**:
  - `npx tsc --noEmit && pnpm run lint && pnpm run prettier:check` pass in `server/`.
  - API smoke tests verify send (text, text+image, text+URL), `Idempotency-Key` replay, `422` on self-send/empty/`2001` chars, `404` on unknown recipient, `400`/`413` on spoofed/oversized image, oldest-first cursor pagination without skips/duplicates, idempotent read-marking, and per-user soft-delete visibility isolation + empty-conversation hiding.

### Phase D: Blocks, Message Requests & Account-Deletion Anonymization (`FR-020`, `FR-029`, `FR-034`)
- **Scope**:
  - Wire bidirectional `user_blocks` checks into send (`403` generic rejection) and expose `GET /blocks`, `POST /blocks/:userId`, `DELETE /blocks/:userId`.
  - Wire non-mutual follow detection into send (`conversation_user_state.inbox_status = 'request'`), expose `GET /requests`, `POST /requests/:userId/accept`, `POST /requests/:userId/decline`, and enforce the no-read-receipt guard when viewing pending requests.
  - Verify `"[deleted user]"` presentation in inbox and `/conversations/:conversationKey` history when a peer account is deleted (`ON DELETE SET NULL`).
- **Verification Gate D**:
  - Smoke tests confirm bidirectional `403` block enforcement + history preservation + unblock recovery; non-mutual DMs route to `/requests`, exclude from `/conversations` & main unread counts, do not emit `read_at` on preview, and promote on accept; deleting a test user preserves surviving participant history with `"[deleted user]"` and separates multiple deleted-user threads via `conversation_key`.

### Phase E: Scale, Performance & Final Quality Gate (`SC-001`–`SC-011`)
- **Scope**:
  - Seed synthetic dataset (1,000+ conversations, 10,000+ messages) in local test DB and run `EXPLAIN (ANALYZE, BUFFERS)` on inbox and thread history queries.
  - Run full static analysis across `server/` (`pnpm run lint`, `pnpm run prettier:check`, `npx tsc --noEmit`).
- **Verification Gate E**:
  - `EXPLAIN ANALYZE` confirms `idx_cus_inbox_feed` and `idx_messages_conv_created` index scans with zero `COUNT(*)` queries and latency well within `SC-008` targets (p95 < 200 ms inbox, < 150 ms history).
  - Zero ESLint warnings/errors, zero Prettier violations, zero TypeScript errors.

---

## Complexity Tracking

> No Constitution Check violations exist. One structural note recorded for transparency:

| Design Choice | Why Needed | Simpler Alternative Rejected Because |
|---|---|---|
| 4 tables split across 2 migrations (`link_previews` + `messages`, `conversation_user_state` + `user_blocks`) | Satisfies `FR-030` (surrogate PK link preview cache), `FR-031` (O(page) denormalized inbox/unread state), and `FR-034` (user blocks & requests) while keeping ≤ 2 tables per migration | Aggregating `messages` dynamically violates `FR-031`/`SC-008`; storing raw URLs or array flags on `messages` breaks `FR-030`/`FR-034` |
