-- ───── DROP USER BLOCKS INDEXES & TABLE ──────────────────────────────
DROP INDEX IF EXISTS idx_user_blocks_blocked_id;
DROP TABLE IF EXISTS user_blocks;

-- ───── DROP CONVERSATION USER STATE INDEXES & TABLE ──────────────────────────────
DROP INDEX IF EXISTS idx_cus_other_user_id;
DROP INDEX IF EXISTS idx_cus_inbox_feed;
DROP TABLE IF EXISTS conversation_user_state;
