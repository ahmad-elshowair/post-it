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

-- ───── LINK PREVIEWS INDEXES ──────────────────────────────
-- Supports hourly LRU eviction (FR-026)
CREATE INDEX IF NOT EXISTS idx_link_previews_last_accessed
  ON link_previews (last_accessed_at ASC);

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
