-- ───── DROP MESSAGES INDEXES ──────────────────────────────
DROP INDEX IF EXISTS idx_messages_link_preview_id;
DROP INDEX IF EXISTS idx_messages_recipient_id;
DROP INDEX IF EXISTS idx_messages_sender_id;
DROP INDEX IF EXISTS idx_messages_unread_partial;
DROP INDEX IF EXISTS idx_messages_conv_created;

-- ───── DROP MESSAGES TABLE ──────────────────────────────
DROP TABLE IF EXISTS messages;

-- ───── DROP LINK PREVIEWS INDEXES & TABLE ──────────────────────────────
DROP INDEX IF EXISTS idx_link_previews_last_accessed;
DROP TABLE IF EXISTS link_previews;
