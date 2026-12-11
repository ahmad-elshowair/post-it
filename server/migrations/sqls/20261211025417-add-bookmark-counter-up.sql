ALTER TABLE posts ADD COLUMN IF NOT EXISTS number_of_bookmarks INTEGER NOT NULL DEFAULT 0;

UPDATE posts p
SET number_of_bookmarks = (SELECT COUNT(*) FROM bookmarks b WHERE b.post_id = p.post_id);

ALTER TABLE posts
ADD CONSTRAINT chk_posts_number_of_bookmarks CHECK (number_of_bookmarks >= 0);