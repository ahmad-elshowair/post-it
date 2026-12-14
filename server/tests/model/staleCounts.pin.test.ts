import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { user_model } from '../../src/controllers/factory.js';
import { queryOne, useTestDatabase } from '../helpers/db.js';
import {
  createBookmark,
  createComment,
  createFollow,
  createLike,
  createPost,
  createUsers,
} from '../helpers/fixtures.js';

// ───── KNOWN GAP PIN: STALE COUNTS AFTER USER CASCADE DELETE (FR-043b) ──────────────────────────────

useTestDatabase();

describe('known gap (FR-043b): cascade deletion leaves application-maintained counters stale', () => {
  it('leaves post, user, and tag counters above zero after hard-deleting a user whose rows cascade', async () => {
    const [otherUser, doomedUser] = await createUsers(2);
    const otherPost = await createPost({ user_id: otherUser.user_id });
    const doomedPost = await createPost({ user_id: doomedUser.user_id });

    // Seed direct rows and matching counters without running recounting or model toggle side effects.
    await createLike({ user_id: doomedUser.user_id, post_id: otherPost.post_id });
    await createComment({ user_id: doomedUser.user_id, post_id: otherPost.post_id });
    await createBookmark({ user_id: doomedUser.user_id, post_id: otherPost.post_id });
    await queryOne(
      `UPDATE posts
       SET number_of_likes = 1, number_of_comments = 1, number_of_bookmarks = 1
       WHERE post_id = $1`,
      [otherPost.post_id],
    );

    await createFollow({
      user_id_following: doomedUser.user_id,
      user_id_followed: otherUser.user_id,
    });
    await createFollow({
      user_id_following: otherUser.user_id,
      user_id_followed: doomedUser.user_id,
    });
    await queryOne(
      `UPDATE users
       SET number_of_followers = 1, number_of_followings = 1
       WHERE user_id = $1`,
      [otherUser.user_id],
    );

    const tagId = randomUUID();
    await queryOne(`INSERT INTO tags (tag_id, name, post_count) VALUES ($1, $2, 1)`, [
      tagId,
      'stale_pin_tag',
    ]);
    await queryOne(`INSERT INTO post_tags (post_id, tag_id) VALUES ($1, $2)`, [
      doomedPost.post_id,
      tagId,
    ]);

    await user_model.delete(doomedUser.user_id);

    const postCounts = await queryOne<{
      number_of_likes: number;
      number_of_comments: number;
      number_of_bookmarks: number;
    }>(
      `SELECT number_of_likes, number_of_comments, number_of_bookmarks
       FROM posts
       WHERE post_id = $1`,
      [otherPost.post_id],
    );
    const userCounts = await queryOne<{
      number_of_followers: number;
      number_of_followings: number;
    }>(
      `SELECT number_of_followers, number_of_followings
       FROM users
       WHERE user_id = $1`,
      [otherUser.user_id],
    );
    const tagRow = await queryOne<{ post_count: number }>(
      `SELECT post_count FROM tags WHERE tag_id = $1`,
      [tagId],
    );

    const actualRows = await queryOne<{
      likes_count: number;
      comments_count: number;
      bookmarks_count: number;
      followers_count: number;
      followings_count: number;
      post_tags_count: number;
    }>(
      `SELECT
         (SELECT count(*)::int FROM likes WHERE post_id = $1) AS likes_count,
         (SELECT count(*)::int FROM comments WHERE post_id = $1) AS comments_count,
         (SELECT count(*)::int FROM bookmarks WHERE post_id = $1) AS bookmarks_count,
         (SELECT count(*)::int FROM follows WHERE user_id_followed = $2) AS followers_count,
         (SELECT count(*)::int FROM follows WHERE user_id_following = $2) AS followings_count,
         (SELECT count(*)::int FROM post_tags WHERE tag_id = $3) AS post_tags_count`,
      [otherPost.post_id, otherUser.user_id, tagId],
    );

    // Every underlying row cascaded away to 0, while each application-maintained counter stayed at 1.
    expect(actualRows).toEqual({
      likes_count: 0,
      comments_count: 0,
      bookmarks_count: 0,
      followers_count: 0,
      followings_count: 0,
      post_tags_count: 0,
    });
    expect(postCounts?.number_of_likes).toBeGreaterThan(0);
    expect(postCounts?.number_of_comments).toBeGreaterThan(0);
    expect(postCounts?.number_of_bookmarks).toBeGreaterThan(0);
    expect(userCounts?.number_of_followers).toBeGreaterThan(0);
    expect(userCounts?.number_of_followings).toBeGreaterThan(0);
    expect(tagRow?.post_count).toBeGreaterThan(0);
  });
});
