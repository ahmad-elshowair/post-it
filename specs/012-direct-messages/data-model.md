# Data Model: Direct Messages

**Feature**: `012-direct-messages`  
**Date**: 2026-12-10  
**Migrations**:
1. `direct-messages-core` (`link_previews`, `messages`)
2. `direct-messages-state-blocks` (`conversation_user_state`, `user_blocks`)

---

## Entity Relationship Overview

```text
users (existing)
  ├──< messages (sender_id NULLABLE, ON DELETE SET NULL)
  ├──< messages (recipient_id NULLABLE, ON DELETE SET NULL)
  ├──< conversation_user_state (user_id NOT NULL, ON DELETE CASCADE)
  ├──< conversation_user_state (other_user_id NULLABLE, ON DELETE SET NULL)
  ├──< user_blocks (blocker_id NOT NULL, ON DELETE CASCADE)
  └──< user_blocks (blocked_id NOT NULL, ON DELETE CASCADE)

link_previews
  └──< messages (link_preview_id NULLABLE, ON DELETE SET NULL)

messages
  └──< conversation_user_state (last_read_message_id NULLABLE, ON DELETE SET NULL)
  └──< conversation_user_state (last_visible_message_id NULLABLE, ON DELETE SET NULL)
```

---

## Migration 1: `direct-messages-core`

### Table 1: `link_previews` (`FR-023`, `FR-026`, `FR-030`)

Stores normalized URL metadata cached across messages, with a surrogate UUID primary key and a separate `UNIQUE(url)` constraint.

```sql
-- ───── LINK PREVIEWS TABLE ──────────────────────────────
CREATE TABLE IF NOT EXISTS link_previews (
  link_preview_id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  url TEXT NOT NULL,
  title TEXT NULL,
  description TEXT NULL,
  site_name TEXT NULL,
  thumbnail_url TEXT NULL,
  fetched_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_accessed_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT uq_link_previews_url UNIQUE (url),
  CONSTRAINT chk_link_previews_url_nonempty CHECK (char_length(btrim(url)) >= 1)
);

-- Supports hourly LRU eviction (FR-026)
CREATE INDEX IF NOT EXISTS idx_link_previews_last_accessed
  ON link_previews (last_accessed_at ASC);
```

| Column | Type | Nullable | Default | Purpose |
|---|---|---|---|---|
| `link_preview_id` | `UUID` | No | `uuid_generate_v4()` | Surrogate PK (`FR-030`) |
| `url` | `TEXT` | No | — | Normalized canonical URL; unique (`FR-030`) |
| `title` | `TEXT` | Yes | `NULL` | Extracted OG/Twitter/`<title>` (truncated app-side e.g. 300 chars) |
| `description` | `TEXT` | Yes | `NULL` | Extracted OG/Twitter/`<meta name="description">` |
| `site_name` | `TEXT` | Yes | `NULL` | Extracted `og:site_name` or hostname fallback |
| `thumbnail_url` | `TEXT` | Yes | `NULL` | Local API media path (`/api/messages/media/previews/<uuid>.<ext>`) (`FR-025`/`FR-033`) |
| `fetched_at` | `TIMESTAMPTZ` | No | `CURRENT_TIMESTAMP` | Used for 7-day staleness check (`FR-026`) |
| `last_accessed_at` | `TIMESTAMPTZ` | No | `CURRENT_TIMESTAMP` | Used for LRU eviction (`FR-026`) |

---

### Table 2: `messages` (`FR-001`–`FR-005`, `FR-010`–`FR-014`, `FR-021`, `FR-029`)

Stores private 1-to-1 messages with nullable participant FKs for account-deletion anonymization and an immutable `conversation_key`.

```sql
-- ───── MESSAGES TABLE ──────────────────────────────
CREATE TABLE IF NOT EXISTS messages (
  message_id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  conversation_key VARCHAR(73) NOT NULL,
  sender_id UUID NULL,
  recipient_id UUID NULL,
  content TEXT NOT NULL,
  image_url TEXT NULL,
  link_preview_id UUID NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  read_at TIMESTAMP WITH TIME ZONE NULL,
  deleted_by_sender BOOLEAN NOT NULL DEFAULT FALSE,
  deleted_by_recipient BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT fk_messages_sender
    FOREIGN KEY (sender_id) REFERENCES users(user_id) ON DELETE SET NULL,
  CONSTRAINT fk_messages_recipient
    FOREIGN KEY (recipient_id) REFERENCES users(user_id) ON DELETE SET NULL,
  CONSTRAINT fk_messages_link_preview
    FOREIGN KEY (link_preview_id) REFERENCES link_previews(link_preview_id) ON DELETE SET NULL,

  CONSTRAINT chk_messages_no_self
    CHECK (sender_id <> recipient_id),
  CONSTRAINT chk_messages_content_length
    CHECK (char_length(btrim(content)) >= 1 AND char_length(content) <= 2000),
  CONSTRAINT chk_messages_read_consistency
    CHECK ((is_read = FALSE AND read_at IS NULL) OR (is_read = TRUE AND read_at IS NOT NULL))
);

-- ───── MESSAGES INDEXES ──────────────────────────────
-- Primary thread history keyset scan (FR-008, FR-009, SC-008)
CREATE INDEX IF NOT EXISTS idx_messages_conv_created
  ON messages (conversation_key, created_at DESC, message_id DESC);

-- Partial index for unread message look-ups & mark-read updates
CREATE INDEX IF NOT EXISTS idx_messages_unread_partial
  ON messages (recipient_id, conversation_key, created_at ASC, message_id ASC)
  WHERE is_read = FALSE AND deleted_by_recipient = FALSE;

-- FK indexes for ON DELETE SET NULL cascades and per-user queries
CREATE INDEX IF NOT EXISTS idx_messages_sender_id
  ON messages (sender_id)
  WHERE sender_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_messages_recipient_id
  ON messages (recipient_id)
  WHERE recipient_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_messages_link_preview_id
  ON messages (link_preview_id)
  WHERE link_preview_id IS NOT NULL;
```

#### Constraint & Semantics Notes

1. **`chk_messages_no_self`**: `CHECK (sender_id <> recipient_id)` evaluates to `UNKNOWN` (passes) if either column is `NULL` (from `ON DELETE SET NULL` per `FR-029`), and evaluates to `FALSE` (rejects with SQLSTATE `23514`) whenever both are non-null and equal (`FR-003`, `CHK006`). Application layer (`POST`) strictly requires both `sender_id` and `recipient_id` to be non-null UUIDs.
2. **`chk_messages_content_length`**: Application layer trims `content` before insert; DB constraint enforces `char_length(btrim(content)) >= 1 AND char_length(content) <= 2000` (`FR-002`).
3. **`conversation_key`**: Always `LEAST(sender_id, recipient_id)::text || ':' || GREATEST(sender_id, recipient_id)::text` at insert time. Never mutated afterward, so surviving participant threads never collide if the peer account is deleted (`FR-005`, `FR-029`).
4. **`chk_messages_read_consistency`**: Guarantees `is_read` and `read_at` can never fall out of sync.

---

## Migration 2: `direct-messages-state-blocks`

### Table 3: `conversation_user_state` (`FR-031`, `FR-034`, `SC-008`)

Denormalized per-`(user_id, conversation_key)` inbox projection & read-state tracker.

```sql
-- ───── CONVERSATION USER STATE TABLE ──────────────────────────────
CREATE TABLE IF NOT EXISTS conversation_user_state (
  user_id UUID NOT NULL,
  conversation_key VARCHAR(73) NOT NULL,
  other_user_id UUID NULL,
  inbox_status VARCHAR(16) NOT NULL DEFAULT 'inbox',
  last_read_message_id UUID NULL,
  last_read_at TIMESTAMP WITH TIME ZONE NULL,
  unread_count INTEGER NOT NULL DEFAULT 0,
  last_visible_message_id UUID NULL,
  last_visible_message_at TIMESTAMP WITH TIME ZONE NULL,
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,

  PRIMARY KEY (user_id, conversation_key),

  CONSTRAINT fk_cus_user
    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE,
  CONSTRAINT fk_cus_other_user
    FOREIGN KEY (other_user_id) REFERENCES users(user_id) ON DELETE SET NULL,
  CONSTRAINT fk_cus_last_read_message
    FOREIGN KEY (last_read_message_id) REFERENCES messages(message_id) ON DELETE SET NULL,
  CONSTRAINT fk_cus_last_visible_message
    FOREIGN KEY (last_visible_message_id) REFERENCES messages(message_id) ON DELETE SET NULL,

  CONSTRAINT chk_cus_inbox_status
    CHECK (inbox_status IN ('inbox', 'request')),
  CONSTRAINT chk_cus_unread_nonnegative
    CHECK (unread_count >= 0),
  CONSTRAINT chk_cus_not_self
    CHECK (user_id <> other_user_id)
);

-- ───── CONVERSATION USER STATE INDEXES ──────────────────────────────
-- Covers both main inbox and requests inbox keyset pagination in O(page_size)
CREATE INDEX IF NOT EXISTS idx_cus_inbox_feed
  ON conversation_user_state (user_id, inbox_status, last_visible_message_at DESC, conversation_key DESC)
  WHERE last_visible_message_id IS NOT NULL;

-- Covers ON DELETE SET NULL when other_user_id is deleted
CREATE INDEX IF NOT EXISTS idx_cus_other_user_id
  ON conversation_user_state (other_user_id)
  WHERE other_user_id IS NOT NULL;
```

### Table 4: `user_blocks` (`FR-034`)

Directed per-user block relationship. While a row exists in **either** direction (`(sender, recipient)` or `(recipient, sender)`), neither user may send new DMs to the other.

```sql
-- ───── USER BLOCKS TABLE ──────────────────────────────
CREATE TABLE IF NOT EXISTS user_blocks (
  blocker_id UUID NOT NULL,
  blocked_id UUID NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,

  PRIMARY KEY (blocker_id, blocked_id),

  CONSTRAINT fk_user_blocks_blocker
    FOREIGN KEY (blocker_id) REFERENCES users(user_id) ON DELETE CASCADE,
  CONSTRAINT fk_user_blocks_blocked
    FOREIGN KEY (blocked_id) REFERENCES users(user_id) ON DELETE CASCADE,
  CONSTRAINT chk_user_blocks_no_self
    CHECK (blocker_id <> blocked_id)
);

-- Covers reverse-direction block checks ("has target blocked sender?")
CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked_id
  ON user_blocks (blocked_id, blocker_id);
```

---

## State Transitions & Transactional Invariants

> **Timestamp Invariant**: Neither `messages` nor `conversation_user_state` defines an `ON UPDATE` trigger; every `UPDATE` statement against those tables MUST explicitly set `updated_at = CURRENT_TIMESTAMP`.
> **Lock Ordering Invariant**: Transactions touching both tables MUST always lock `conversation_user_state` (`FOR UPDATE`) **before** `messages` (`FOR UPDATE`) to prevent deadlocks (`40P01`) under concurrent operations.

### 1. Send Message (`POST /api/messages/:recipientId`)
Inside `withRetry` + `BEGIN ... COMMIT` (`finally` release):
1. Check `sender_id !== recipient_id` (and DB `CHECK` enforces as backstop).
2. Verify `recipient_id` exists in `users` (`404` if missing).
3. Check bidirectional block in `user_blocks` (`WHERE (blocker_id = $1 AND blocked_id = $2) OR (blocker_id = $2 AND blocked_id = $1)`). If found, reject with `403 Forbidden` (generic message).
4. Determine recipient's `inbox_status`:
   - Lock/inspect existing `conversation_user_state` rows in deterministic `(user_id, conversation_key)` order (`ORDER BY user_id ASC FOR UPDATE` if rows exist).
   - If recipient already has `inbox_status = 'inbox'`, keep `'inbox'`.
   - Else if `follows` has `(user_id_following = recipient_id AND user_id_followed = sender_id)`, set `'inbox'`.
   - Else set `'request'`.
5. Insert row into `messages` (`link_preview_id` populated on fresh/stale cache hit, else `NULL`).
6. Upsert `conversation_user_state` for **sender** (`inbox_status = 'inbox'`, `unread_count` unchanged, `last_visible_message_id = message_id`, `last_visible_message_at = created_at`).
7. Upsert `conversation_user_state` for **recipient** (`inbox_status = computed`, `unread_count = unread_count + 1`, `last_visible_message_id = message_id`, `last_visible_message_at = created_at`).

### 2. Open Conversation / Mark Read (`GET /api/messages/:userId`, `PATCH /api/messages/read/:userId`, `PATCH /api/messages/:messageId/read`)
- **Pending Request Guard (`FR-011`, `FR-034`)**: Check viewer's `conversation_user_state.inbox_status`. If `inbox_status = 'request'`, **skip** read-marking completely — previewing a request does NOT mark messages read or emit `read_at`.
- **Main Inbox (`inbox_status = 'inbox'`)**:
  - Lock viewer's `conversation_user_state` row `FOR UPDATE`.
  - Update incoming unread messages (`WHERE conversation_key = $1 AND recipient_id = $2 AND is_read = FALSE AND deleted_by_recipient = FALSE` — and for single-message read, `AND message_id = $3`) setting `is_read = TRUE, read_at = COALESCE(read_at, CURRENT_TIMESTAMP), updated_at = CURRENT_TIMESTAMP`.
  - Update `conversation_user_state`: `last_read_message_id`, `last_read_at`, `updated_at = CURRENT_TIMESTAMP`, and decrement/reset `unread_count = GREATEST(0, unread_count - updated_count)` (or `0` when marking whole conversation read).
  - Never touches messages where `sender_id = viewer_id` (`FR-011`).

### 3. Soft Delete (`DELETE /api/messages/:messageId`)
Inside `withRetry` + `BEGIN ... COMMIT`:
1. Select `(message_id, conversation_key, sender_id, recipient_id)` by `message_id` (non-locking) to validate existence (`404` if missing) and participation (`403` if viewer is neither `sender_id` nor `recipient_id`).
2. Lock viewer's `conversation_user_state` row `FOR UPDATE` first (consistent lock order: `conversation_user_state` → `messages`).
3. Lock the `messages` row by `message_id` `FOR UPDATE` and check viewer's flag (`deleted_by_sender` or `deleted_by_recipient`):
   - If already `TRUE`, return idempotently (`200`, no-op) (`FR-013`).
4. Set viewer's delete flag to `TRUE` and `updated_at = CURRENT_TIMESTAMP` (never alters `is_read` or `read_at`, `Edge Cases`).
5. Update viewer's locked `conversation_user_state` row (`updated_at = CURRENT_TIMESTAMP`):
   - If the message was unread (`is_read = FALSE` and viewer is `recipient_id`), decrement `unread_count = GREATEST(0, unread_count - 1)`.
   - If `last_visible_message_id = message_id`, query the latest remaining visible message for `(viewer_id, conversation_key)` (`ORDER BY created_at DESC, message_id DESC LIMIT 1`) and update `last_visible_message_id` / `last_visible_message_at` (setting both to `NULL` if none remain, hiding the conversation from the inbox per `FR-014`).

### 4. Message Request Accept / Decline (`FR-034`)
- **Accept (`POST /api/messages/requests/:userId/accept`)**:
  - Locks viewer's `conversation_user_state` row (`inbox_status = 'request'`), updates `inbox_status = 'inbox'`, marks incoming non-deleted unread messages as read (`is_read = TRUE, read_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP`), resets `unread_count = 0`, and sets `last_read_message_id`, `last_read_at`, and `updated_at = CURRENT_TIMESTAMP`.
- **Decline (`POST /api/messages/requests/:userId/decline`)**:
  - Locks viewer's `conversation_user_state` row (`inbox_status = 'request'`), sets `deleted_by_recipient = TRUE, updated_at = CURRENT_TIMESTAMP` on all incoming messages in that `conversation_key` where `recipient_id = viewer_id AND deleted_by_recipient = FALSE`, resets `unread_count = 0`, sets `updated_at = CURRENT_TIMESTAMP`, and recomputes `last_visible_message_id` / `last_visible_message_at` (`NULL` if no sent messages exist). Keeps `inbox_status = 'request'` so future non-blocked DMs continue routing to Requests.

### 5. Account Deletion (`FR-029`)
- PostgreSQL FK cascades handle deletion atomically when a row in `users` is deleted:
  - `conversation_user_state.user_id` (`ON DELETE CASCADE`) removes the deleted user's inbox/request rows.
  - `user_blocks` (`ON DELETE CASCADE`) removes block rows involving the deleted user.
  - `messages.sender_id` and `messages.recipient_id` (`ON DELETE SET NULL`) retain all messages while nulling the deleted user's UUID; `conversation_user_state.other_user_id` (`ON DELETE SET NULL`) nulls the peer pointer on the surviving participant's row.
  - Application presenter maps `sender_id === null` / `other_user_id === null` to `{ userId: null, userName: '[deleted user]', firstName: null, lastName: null, picture: null, isDeleted: true }`.

---

## Expected Query Plans (`SC-008`)

- **Inbox / Requests List** (`1,000+` conversations, target p95 < 200 ms):
  ```sql
  SELECT cus.*, m.content, m.image_url, m.sender_id, u.user_name, ...
  FROM conversation_user_state cus
  JOIN messages m ON m.message_id = cus.last_visible_message_id
  LEFT JOIN users u ON u.user_id = cus.other_user_id
  WHERE cus.user_id = $1
    AND cus.inbox_status = $2
    AND cus.last_visible_message_id IS NOT NULL
    AND (cus.last_visible_message_at, cus.conversation_key) < ($3, $4)
  ORDER BY cus.last_visible_message_at DESC, cus.conversation_key DESC
  LIMIT $5;
  ```
  Plan: `Index Scan using idx_cus_inbox_feed` → `Nested Loop` PK lookups on `messages` and `users`. **Zero `COUNT(*)`**, **zero sequential scans**.

- **Conversation History** (`10,000+` messages, target p95 < 150 ms):
  ```sql
  SELECT m.*, lp.url, lp.title, ...
  FROM messages m
  LEFT JOIN link_previews lp ON lp.link_preview_id = m.link_preview_id
  WHERE m.conversation_key = $1
    AND ((m.sender_id = $2 AND m.deleted_by_sender = FALSE)
      OR (m.recipient_id = $2 AND m.deleted_by_recipient = FALSE))
    AND (m.created_at, m.message_id) < ($3, $4)
  ORDER BY m.created_at DESC, m.message_id DESC
  LIMIT $5;
  ```
  Plan: `Index Scan using idx_messages_conv_created` with filter on soft-delete flags → `Nested Loop Left Join` PK lookup on `link_previews`. **Zero `COUNT(*)`**.
