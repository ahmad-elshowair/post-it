# Quickstart & Verification Guide: Direct Messages

**Feature**: `012-direct-messages`  
**Date**: 2026-12-10

---

## 1. Environment Variables (Optional Overrides with Safe Defaults)

Add to `server/.env` only if overriding defaults in `server/src/configs/config.ts`:

```env
DM_STORAGE_DIR=storage/dm-media
LINK_PREVIEW_CONNECT_TIMEOUT_MS=3000
LINK_PREVIEW_READ_TIMEOUT_MS=5000
LINK_PREVIEW_MAX_REDIRECTS=3
LINK_PREVIEW_MAX_HTML_BYTES=1048576
LINK_PREVIEW_CACHE_TTL_DAYS=7
LINK_PREVIEW_CACHE_MAX_ROWS=10000
```

Existing variables reused without modification: `RATE_LIMIT_CONTENT_WINDOW_MS`, `RATE_LIMIT_CONTENT_MAX`, `UPLOAD_MAX_SIZE_BYTES`, `REDIS_URL`, `PG_*`.

---

## 2. Database Migrations (Phase A Gate)

From `server/`:

```bash
# Apply migrations (creates link_previews, messages, conversation_user_state, user_blocks)
pnpm run migrate:up

# Verify rollback reversibility and re-apply cleanly
pnpm run migrate:down -c 2
pnpm run migrate:up
```

Verify tables, constraints, and indexes in `psql`:

```sql
\d link_previews
\d messages
\d conversation_user_state
\d user_blocks
```

---

## 3. Data-Layer Constraint Verification (Phase A Gate)

Verify DB-level invariants cannot be bypassed (`FR-002`, `FR-003`):

```sql
-- Must FAIL with SQLSTATE 23514 (chk_messages_no_self)
INSERT INTO messages (conversation_key, sender_id, recipient_id, content)
VALUES ('00000000-0000-4000-8000-000000000001:00000000-0000-4000-8000-000000000001',
        '00000000-0000-4000-8000-000000000001',
        '00000000-0000-4000-8000-000000000001',
        'self');

-- Must FAIL with SQLSTATE 23514 (chk_messages_content_length)
INSERT INTO messages (conversation_key, sender_id, recipient_id, content)
VALUES ('00000000-0000-4000-8000-000000000001:00000000-0000-4000-8000-000000000002',
        '00000000-0000-4000-8000-000000000001',
        '00000000-0000-4000-8000-000000000002',
        '   ');
```

---

## 4. API & Security Smoke Checks (Phases B–D Gates)

Assume `$ALICE_TOKEN`, `$BOB_TOKEN`, `$CSRF`, `$ALICE_ID`, `$BOB_ID`, and `http://localhost:5000/api` (adjust port/cookies per local `.env`):

1. **Send text message + Idempotency replay (`FR-001`, `FR-032`)**:
   ```bash
   KEY=$(uuidgen | tr '[:upper:]' '[:lower:]')
   curl -X POST "http://localhost:5000/api/messages/$BOB_ID" \
     -H "Authorization: Bearer $ALICE_TOKEN" \
     -H "Idempotency-Key: $KEY" \
     -H "Content-Type: application/json" \
     -d '{"content":"  Hello Bob!  "}'
   # Repeat with same $KEY -> returns identical message ID without creating a duplicate
   ```

2. **Boundary & rejection checks (`FR-002`–`FR-004`, `FR-022`)**:
   - Empty / whitespace-only `"   "` → `422`
   - 2000 chars → `201`; 2001 chars → `422`
   - Self-send (`POST /api/messages/$ALICE_ID`) → `422`
   - Non-existent UUID → `404`
   - Unauthenticated request → `401`
   - Spoofed `.png` extension containing `text/plain` bytes → `400`
   - File > 5 MB → `413`

3. **Non-mutual Requests Inbox & Read Receipts (`FR-010`, `FR-011`, `FR-034`)**:
   - If Bob does NOT follow Alice:
     - `GET /api/messages/conversations` (Bob) → excludes Alice's thread.
     - `GET /api/messages/requests` (Bob) → lists Alice's thread with `unreadCount: 1`.
     - `GET /api/messages/$ALICE_ID` (Bob) → previews messages; Alice's `isRead` remains `false` and `readAt` remains `null`.
     - `POST /api/messages/requests/$ALICE_ID/accept` (Bob) → promotes to `'inbox'`, marks incoming unread messages read, sets `readAt`.

4. **Bidirectional Block (`FR-034`)**:
   - `POST /api/messages/blocks/$ALICE_ID` (Bob) → `200`
   - `POST /api/messages/$BOB_ID` (Alice) → `403 Forbidden` (generic message)
   - `POST /api/messages/$ALICE_ID` (Bob) → `403 Forbidden`
   - `DELETE /api/messages/blocks/$ALICE_ID` (Bob) → `200`; sending resumes.

5. **Soft Delete & Conversation Hiding (`FR-012`–`FR-014`)**:
   - `DELETE /api/messages/$MSG_ID` (Alice) → `200`; repeated call → `200` (idempotent).
   - Alice's `GET /api/messages/$BOB_ID` omits `$MSG_ID`; Bob's view still contains `$MSG_ID`.
   - Deleting all visible messages on Alice's side removes the conversation from Alice's `GET /api/messages/conversations`.

6. **SSRF & Link Preview (`FR-023`–`FR-027`, `SC-010`, `SC-011`)**:
   - Send `"Check http://169.254.169.254/latest/meta-data/"` → `201`, `linkPreview: null`, server logs SSRF rejection, zero outbound socket connections.
   - Send `"Check https://example.com"` → `201` immediately (`< 3s`), then `GET /api/messages/$BOB_ID` shows populated `linkPreview` once async fetch finishes.

7. **Account Deletion Anonymization (`FR-029`)**:
   - Delete Bob's user row in a test DB → Alice's `GET /api/messages/conversations` still lists the thread with `otherParticipant.userId: null`, `otherParticipant.userName: "[deleted user]"`, and `GET /api/messages/conversations/$CONV_KEY` returns full message history.

---

## 5. Performance & Static Quality Gates (Phase E Gate)

Run `EXPLAIN (ANALYZE, BUFFERS)` against seeded test data (1,000+ conversations, 10,000+ messages) to confirm `SC-008`:

```sql
-- Main inbox query: expect Index Scan using idx_cus_inbox_feed (< 200 ms p95, zero COUNT(*))
EXPLAIN (ANALYZE, BUFFERS)
SELECT cus.conversation_key, cus.unread_count, m.content
FROM conversation_user_state cus
JOIN messages m ON m.message_id = cus.last_visible_message_id
WHERE cus.user_id = '<USER_UUID>'
  AND cus.inbox_status = 'inbox'
  AND cus.last_visible_message_id IS NOT NULL
ORDER BY cus.last_visible_message_at DESC, cus.conversation_key DESC
LIMIT 21;

-- Thread history query: expect Index Scan using idx_messages_conv_created (< 150 ms p95, zero COUNT(*))
EXPLAIN (ANALYZE, BUFFERS)
SELECT message_id, sender_id, recipient_id, content, created_at
FROM messages
WHERE conversation_key = '<CONV_KEY>'
  AND ((sender_id = '<USER_UUID>' AND deleted_by_sender = FALSE)
    OR (recipient_id = '<USER_UUID>' AND deleted_by_recipient = FALSE))
ORDER BY created_at DESC, message_id DESC
LIMIT 21;
```

Run static checks in `server/`:

```bash
pnpm run lint
pnpm run prettier:check
npx tsc --noEmit
```
