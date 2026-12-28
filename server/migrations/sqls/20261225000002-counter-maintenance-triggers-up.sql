-- ───── LOCK & STATEMENT BOUNDS ──────────────────────────────
-- No BEGIN or COMMIT here: db-migrate opens one transaction around this file and its own migrations-row
-- insert, so the two commit together. A BEGIN inside would only warn, and its COMMIT would land early.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- ───── LIKES COUNTER TRIGGERS ──────────────────────────────
CREATE OR REPLACE FUNCTION maintain_like_count_on_insert()
RETURNS TRIGGER AS $$
BEGIN
  UPDATE posts
  SET number_of_likes = COALESCE(number_of_likes, 0) + 1
  WHERE post_id = NEW.post_id;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_maintain_like_count_on_insert
AFTER INSERT ON likes
FOR EACH ROW
EXECUTE FUNCTION maintain_like_count_on_insert();

CREATE OR REPLACE FUNCTION maintain_like_count_on_delete()
RETURNS TRIGGER AS $$
BEGIN
  -- Safe under ON DELETE CASCADE on posts: affects 0 rows when parent post is already gone.
  UPDATE posts
  SET number_of_likes = GREATEST(0, COALESCE(number_of_likes, 0) - 1)
  WHERE post_id = OLD.post_id;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_maintain_like_count_on_delete
AFTER DELETE ON likes
FOR EACH ROW
EXECUTE FUNCTION maintain_like_count_on_delete();

-- ───── BOOKMARKS COUNTER TRIGGERS ──────────────────────────────
CREATE OR REPLACE FUNCTION maintain_bookmark_count_on_insert()
RETURNS TRIGGER AS $$
BEGIN
  UPDATE posts
  SET number_of_bookmarks = COALESCE(number_of_bookmarks, 0) + 1
  WHERE post_id = NEW.post_id;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_maintain_bookmark_count_on_insert
AFTER INSERT ON bookmarks
FOR EACH ROW
EXECUTE FUNCTION maintain_bookmark_count_on_insert();

CREATE OR REPLACE FUNCTION maintain_bookmark_count_on_delete()
RETURNS TRIGGER AS $$
BEGIN
  -- Safe under ON DELETE CASCADE on posts: affects 0 rows when parent post is already gone.
  UPDATE posts
  SET number_of_bookmarks = GREATEST(0, COALESCE(number_of_bookmarks, 0) - 1)
  WHERE post_id = OLD.post_id;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_maintain_bookmark_count_on_delete
AFTER DELETE ON bookmarks
FOR EACH ROW
EXECUTE FUNCTION maintain_bookmark_count_on_delete();

-- ───── COMMENTS COUNTER TRIGGERS (INCLUDES REPLIES VIA CASCADE) ──────────────────────────────
CREATE OR REPLACE FUNCTION maintain_comment_count_on_insert()
RETURNS TRIGGER AS $$
BEGIN
  UPDATE posts
  SET number_of_comments = COALESCE(number_of_comments, 0) + 1
  WHERE post_id = NEW.post_id;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_maintain_comment_count_on_insert
AFTER INSERT ON comments
FOR EACH ROW
EXECUTE FUNCTION maintain_comment_count_on_insert();

CREATE OR REPLACE FUNCTION maintain_comment_count_on_delete()
RETURNS TRIGGER AS $$
BEGIN
  -- Fires once per deleted comment and once per cascaded reply.
  UPDATE posts
  SET number_of_comments = GREATEST(0, COALESCE(number_of_comments, 0) - 1)
  WHERE post_id = OLD.post_id;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_maintain_comment_count_on_delete
AFTER DELETE ON comments
FOR EACH ROW
EXECUTE FUNCTION maintain_comment_count_on_delete();

-- ───── FOLLOWS COUNTER TRIGGERS (DETERMINISTIC ASCENDING LOCK ORDER) ──────────────────────────────
CREATE OR REPLACE FUNCTION maintain_follow_counts_on_insert()
RETURNS TRIGGER AS $$
BEGIN
  -- Lock users rows in ascending user_id order to prevent mutual-follow deadlocks.
  IF NEW.user_id_following < NEW.user_id_followed THEN
    UPDATE users
    SET number_of_followings = COALESCE(number_of_followings, 0) + 1
    WHERE user_id = NEW.user_id_following;
    UPDATE users
    SET number_of_followers = COALESCE(number_of_followers, 0) + 1
    WHERE user_id = NEW.user_id_followed;
  ELSE
    UPDATE users
    SET number_of_followers = COALESCE(number_of_followers, 0) + 1
    WHERE user_id = NEW.user_id_followed;
    UPDATE users
    SET number_of_followings = COALESCE(number_of_followings, 0) + 1
    WHERE user_id = NEW.user_id_following;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_maintain_follow_counts_on_insert
AFTER INSERT ON follows
FOR EACH ROW
EXECUTE FUNCTION maintain_follow_counts_on_insert();

CREATE OR REPLACE FUNCTION maintain_follow_counts_on_delete()
RETURNS TRIGGER AS $$
BEGIN
  -- The same ascending order as the insert trigger: two users unfollowing each other at once lock the
  -- same row first, so they wait for each other instead of deadlocking.
  IF OLD.user_id_following < OLD.user_id_followed THEN
    UPDATE users
    SET number_of_followings = GREATEST(0, COALESCE(number_of_followings, 0) - 1)
    WHERE user_id = OLD.user_id_following;
    UPDATE users
    SET number_of_followers = GREATEST(0, COALESCE(number_of_followers, 0) - 1)
    WHERE user_id = OLD.user_id_followed;
  ELSE
    UPDATE users
    SET number_of_followers = GREATEST(0, COALESCE(number_of_followers, 0) - 1)
    WHERE user_id = OLD.user_id_followed;
    UPDATE users
    SET number_of_followings = GREATEST(0, COALESCE(number_of_followings, 0) - 1)
    WHERE user_id = OLD.user_id_following;
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_maintain_follow_counts_on_delete
AFTER DELETE ON follows
FOR EACH ROW
EXECUTE FUNCTION maintain_follow_counts_on_delete();

-- ───── POST_TAGS COUNTER TRIGGERS ──────────────────────────────
CREATE OR REPLACE FUNCTION maintain_tag_post_count_on_insert()
RETURNS TRIGGER AS $$
BEGIN
  UPDATE tags
  SET post_count = COALESCE(post_count, 0) + 1
  WHERE tag_id = NEW.tag_id;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_maintain_tag_post_count_on_insert
AFTER INSERT ON post_tags
FOR EACH ROW
EXECUTE FUNCTION maintain_tag_post_count_on_insert();

CREATE OR REPLACE FUNCTION maintain_tag_post_count_on_delete()
RETURNS TRIGGER AS $$
BEGIN
  UPDATE tags
  SET post_count = GREATEST(0, COALESCE(post_count, 0) - 1)
  WHERE tag_id = OLD.tag_id;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_maintain_tag_post_count_on_delete
AFTER DELETE ON post_tags
FOR EACH ROW
EXECUTE FUNCTION maintain_tag_post_count_on_delete();

-- ───── ONE-TIME BACKFILL ──────────────────────────────
-- Only the rows whose counters drifted are rewritten, and neither posts nor users has an updated_at
-- trigger, so no update time moves.
UPDATE posts p
SET
  number_of_likes = (SELECT COUNT(*)::int FROM likes l WHERE l.post_id = p.post_id),
  number_of_bookmarks = (SELECT COUNT(*)::int FROM bookmarks b WHERE b.post_id = p.post_id),
  number_of_comments = (SELECT COUNT(*)::int FROM comments c WHERE c.post_id = p.post_id),
  number_of_shares = (SELECT COUNT(*)::int FROM shares s WHERE s.original_post_id = p.post_id)
WHERE
  p.number_of_likes IS DISTINCT FROM (SELECT COUNT(*)::int FROM likes l WHERE l.post_id = p.post_id)
  OR p.number_of_bookmarks IS DISTINCT FROM (SELECT COUNT(*)::int FROM bookmarks b WHERE b.post_id = p.post_id)
  OR p.number_of_comments IS DISTINCT FROM (SELECT COUNT(*)::int FROM comments c WHERE c.post_id = p.post_id)
  OR p.number_of_shares IS DISTINCT FROM (SELECT COUNT(*)::int FROM shares s WHERE s.original_post_id = p.post_id);

UPDATE users u
SET
  number_of_followers = (SELECT COUNT(*)::int FROM follows f WHERE f.user_id_followed = u.user_id),
  number_of_followings = (SELECT COUNT(*)::int FROM follows f WHERE f.user_id_following = u.user_id)
WHERE
  u.number_of_followers IS DISTINCT FROM (SELECT COUNT(*)::int FROM follows f WHERE f.user_id_followed = u.user_id)
  OR u.number_of_followings IS DISTINCT FROM (SELECT COUNT(*)::int FROM follows f WHERE f.user_id_following = u.user_id);

UPDATE tags t
SET post_count = (SELECT COUNT(*)::int FROM post_tags pt WHERE pt.tag_id = t.tag_id)
WHERE t.post_count IS DISTINCT FROM (SELECT COUNT(*)::int FROM post_tags pt WHERE pt.tag_id = t.tag_id);

-- ───── ENFORCE NOT NULL ON FORMERLY NULLABLE COUNTERS ──────────────────────────────
ALTER TABLE posts
  ALTER COLUMN number_of_likes SET NOT NULL,
  ALTER COLUMN number_of_comments SET NOT NULL;

ALTER TABLE users
  ALTER COLUMN number_of_followers SET NOT NULL,
  ALTER COLUMN number_of_followings SET NOT NULL;

-- ───── NON-NEGATIVE CHECK CONSTRAINTS ──────────────────────────────
-- Each is added only where its name is free, so a database that already carries one is not stopped.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_posts_number_of_likes') THEN
    ALTER TABLE posts ADD CONSTRAINT chk_posts_number_of_likes CHECK (number_of_likes >= 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_posts_number_of_comments') THEN
    ALTER TABLE posts ADD CONSTRAINT chk_posts_number_of_comments CHECK (number_of_comments >= 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_users_number_of_followers') THEN
    ALTER TABLE users ADD CONSTRAINT chk_users_number_of_followers CHECK (number_of_followers >= 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_users_number_of_followings') THEN
    ALTER TABLE users ADD CONSTRAINT chk_users_number_of_followings CHECK (number_of_followings >= 0);
  END IF;
END $$;
