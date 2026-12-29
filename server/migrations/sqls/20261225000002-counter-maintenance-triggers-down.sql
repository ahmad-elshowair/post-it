-- ───── LOCK & STATEMENT BOUNDS ──────────────────────────────
-- No BEGIN or COMMIT here: db-migrate opens one transaction around this file and its own migrations-row
-- delete, so the two commit together. A BEGIN inside would only warn, and its COMMIT would land early.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- ───── DROP CHECK CONSTRAINTS & RESTORE NULLABILITY ──────────────────────────────
ALTER TABLE posts DROP CONSTRAINT IF EXISTS chk_posts_number_of_likes;
ALTER TABLE posts DROP CONSTRAINT IF EXISTS chk_posts_number_of_comments;
ALTER TABLE users DROP CONSTRAINT IF EXISTS chk_users_number_of_followers;
ALTER TABLE users DROP CONSTRAINT IF EXISTS chk_users_number_of_followings;

ALTER TABLE posts
  ALTER COLUMN number_of_likes DROP NOT NULL,
  ALTER COLUMN number_of_comments DROP NOT NULL;

ALTER TABLE users
  ALTER COLUMN number_of_followers DROP NOT NULL,
  ALTER COLUMN number_of_followings DROP NOT NULL;

-- ───── DROP TRIGGERS & FUNCTIONS ──────────────────────────────
DROP TRIGGER IF EXISTS trg_maintain_tag_post_count_on_delete ON post_tags;
DROP FUNCTION IF EXISTS maintain_tag_post_count_on_delete();
DROP TRIGGER IF EXISTS trg_maintain_tag_post_count_on_insert ON post_tags;
DROP FUNCTION IF EXISTS maintain_tag_post_count_on_insert();

DROP TRIGGER IF EXISTS trg_maintain_follow_counts_on_delete ON follows;
DROP FUNCTION IF EXISTS maintain_follow_counts_on_delete();
DROP TRIGGER IF EXISTS trg_maintain_follow_counts_on_insert ON follows;
DROP FUNCTION IF EXISTS maintain_follow_counts_on_insert();

DROP TRIGGER IF EXISTS trg_maintain_comment_count_on_delete ON comments;
DROP FUNCTION IF EXISTS maintain_comment_count_on_delete();
DROP TRIGGER IF EXISTS trg_maintain_comment_count_on_insert ON comments;
DROP FUNCTION IF EXISTS maintain_comment_count_on_insert();

DROP TRIGGER IF EXISTS trg_maintain_bookmark_count_on_delete ON bookmarks;
DROP FUNCTION IF EXISTS maintain_bookmark_count_on_delete();
DROP TRIGGER IF EXISTS trg_maintain_bookmark_count_on_insert ON bookmarks;
DROP FUNCTION IF EXISTS maintain_bookmark_count_on_insert();

DROP TRIGGER IF EXISTS trg_maintain_like_count_on_delete ON likes;
DROP FUNCTION IF EXISTS maintain_like_count_on_delete();
DROP TRIGGER IF EXISTS trg_maintain_like_count_on_insert ON likes;
DROP FUNCTION IF EXISTS maintain_like_count_on_insert();
