ALTER TABLE posts DROP CONSTRAINT IF EXISTS chk_posts_number_of_bookmarks;

ALTER TABLE posts DROP COLUMN IF EXISTS number_of_bookmarks;
