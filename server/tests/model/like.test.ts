import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import LikeModel from '../../src/models/like.js';
import { mapWithConcurrentLimit, poolConcurrency } from '../helpers/concurrency.js';
import { queryOne, queryRows, useTestDatabase } from '../helpers/db.js';
import { at, createLike, createPost, createUser, createUsers } from '../helpers/fixtures.js';

// ───── LIKE MODEL ──────────────────────────────

useTestDatabase();

const likeModel = new LikeModel();

const getLikeState = async (postId: string): Promise<{ counter: number; rowCount: number }> => {
  const postRow = await queryOne<{ number_of_likes: number }>(
    'SELECT number_of_likes FROM posts WHERE post_id = $1',
    [postId],
  );
  const likeRows = await queryRows<{ like_id: string }>(
    'SELECT like_id FROM likes WHERE post_id = $1',
    [postId],
  );
  return {
    counter: postRow?.number_of_likes ?? -1,
    rowCount: likeRows.length,
  };
};

describe('LikeModel.like and LikeModel.checkIfLiked', () => {
  it('toggles like status and maintains posts.number_of_likes equal to stored rows', async () => {
    const [author, liker] = await createUsers(2);
    const post = await createPost({ user_id: author.user_id });

    expect(await likeModel.checkIfLiked(liker.user_id, post.post_id)).toEqual({ isLiked: false });

    const first = await likeModel.like({ user_id: liker.user_id, post_id: post.post_id });
    expect(first.action).toBe('liked');
    expect(await getLikeState(post.post_id)).toEqual({ counter: 1, rowCount: 1 });
    expect(await likeModel.checkIfLiked(liker.user_id, post.post_id)).toEqual({ isLiked: true });

    const second = await likeModel.like({ user_id: liker.user_id, post_id: post.post_id });
    expect(second.action).toBe('unliked');
    expect(await getLikeState(post.post_id)).toEqual({ counter: 0, rowCount: 0 });
    expect(await likeModel.checkIfLiked(liker.user_id, post.post_id)).toEqual({ isLiked: false });

    const third = await likeModel.like({ user_id: liker.user_id, post_id: post.post_id });
    expect(third.action).toBe('liked');
    expect(await getLikeState(post.post_id)).toEqual({ counter: 1, rowCount: 1 });
  });

  it('rejects missing posts and missing required fields without inserting a row', async () => {
    const liker = await createUser();
    const missingPostId = randomUUID();

    await expect(
      likeModel.like({ user_id: liker.user_id, post_id: missingPostId }),
    ).rejects.toThrow('Post not found');
    await expect(likeModel.like({ user_id: '', post_id: missingPostId })).rejects.toThrow(
      'Missing required fields',
    );
    expect(
      await queryRows('SELECT like_id FROM likes WHERE user_id = $1', [liker.user_id]),
    ).toEqual([]);
  });

  it('never duplicates rows or desynchronizes the counter when the same user toggles concurrently', async () => {
    const [author, liker] = await createUsers(2);
    const post = await createPost({ user_id: author.user_id });

    await queryOne('SELECT 1');

    await mapWithConcurrentLimit(Array.from({ length: 10 }), poolConcurrency(), () =>
      likeModel.like({ user_id: liker.user_id, post_id: post.post_id }),
    );

    const afterBurstFromUnliked = await getLikeState(post.post_id);
    expect(afterBurstFromUnliked.rowCount).toBeGreaterThanOrEqual(0);
    expect(afterBurstFromUnliked.rowCount).toBeLessThanOrEqual(1);
    expect(afterBurstFromUnliked.counter).toBe(afterBurstFromUnliked.rowCount);

    // Ensure liked state, then run a second concurrent burst to verify counter stays non-negative and synced.
    if (afterBurstFromUnliked.rowCount === 0) {
      await likeModel.like({ user_id: liker.user_id, post_id: post.post_id });
    }

    await mapWithConcurrentLimit(Array.from({ length: 10 }), poolConcurrency(), () =>
      likeModel.like({ user_id: liker.user_id, post_id: post.post_id }),
    );

    const afterBurstFromLiked = await getLikeState(post.post_id);
    expect(afterBurstFromLiked.rowCount).toBeGreaterThanOrEqual(0);
    expect(afterBurstFromLiked.rowCount).toBeLessThanOrEqual(1);
    expect(afterBurstFromLiked.counter).toBe(afterBurstFromLiked.rowCount);
  });

  it('maintains accurate counter across 20 concurrent distinct-user likes and unlikes', async () => {
    const author = await createUser();
    const likers = await createUsers(20);
    const post = await createPost({ user_id: author.user_id });

    await queryOne('SELECT 1');

    await mapWithConcurrentLimit(likers, poolConcurrency(), (liker) =>
      likeModel.like({ user_id: liker.user_id, post_id: post.post_id }),
    );
    expect(await getLikeState(post.post_id)).toEqual({ counter: 20, rowCount: 20 });

    await mapWithConcurrentLimit(likers, poolConcurrency(), (liker) =>
      likeModel.like({ user_id: liker.user_id, post_id: post.post_id }),
    );
    expect(await getLikeState(post.post_id)).toEqual({ counter: 0, rowCount: 0 });
  });
});

describe('LikeModel.getLikesByPostId', () => {
  it('paginates likers most-recent-first across next and previous directions', async () => {
    const [author, u1, u2, u3] = await createUsers(4);
    const post = await createPost({ user_id: author.user_id });

    // Distinct timestamps prevent ties (O2: getLikesByPostId filters on created_at alone).
    await createLike({ user_id: u1.user_id, post_id: post.post_id, created_at: at(1) });
    await createLike({ user_id: u2.user_id, post_id: post.post_id, created_at: at(2) });
    await createLike({ user_id: u3.user_id, post_id: post.post_id, created_at: at(3) });

    const page1 = await likeModel.getLikesByPostId(post.post_id, 2, '', 'next');
    expect(page1.users.map((u) => u.user_id)).toEqual([u3.user_id, u2.user_id]);

    const page2 = await likeModel.getLikesByPostId(post.post_id, 2, u2.user_id, 'next');
    expect(page2.users.map((u) => u.user_id)).toEqual([u1.user_id]);

    const prev = await likeModel.getLikesByPostId(post.post_id, 2, u2.user_id, 'previous');
    expect(prev.users.map((u) => u.user_id)).toEqual([u3.user_id]);
  });
});
