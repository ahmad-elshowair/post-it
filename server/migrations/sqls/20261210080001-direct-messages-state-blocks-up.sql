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

-- ───── USER BLOCKS INDEXES ──────────────────────────────
-- Covers reverse-direction block checks ("has target blocked sender?")
CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked_id
  ON user_blocks (blocked_id, blocker_id);
