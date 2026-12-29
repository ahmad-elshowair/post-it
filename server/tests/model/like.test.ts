import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import pool from '../../src/database/pool.js';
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

const deterministicUuid = (n: number): string =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const setLikeCreatedAt = (postId: string, userId: string, instant: string): Promise<unknown> =>
  queryOne('UPDATE likes SET created_at = $1::timestamptz WHERE post_id = $2 AND user_id = $3', [
    instant,
    postId,
    userId,
  ]);

const INVALID_CURSOR = {
  name: 'AppError',
  status: 400,
  message: 'Invalid pagination cursor',
};

describe('LikeModel.getLikesByPostId', () => {
  it('paginates likers most-recent-first across next and previous directions', async () => {
    const [author, u1, u2, u3] = await createUsers(4);
    const post = await createPost({ user_id: author.user_id });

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

  it('pages likers with identical timestamps and sub-ms differences without skipping or repeating', async () => {
    const author = await createUser();
    const likers = await Promise.all(
      [1, 2, 3, 4, 5].map((n) => createUser({ user_id: deterministicUuid(n) })),
    );
    const [u1, u2, u3, u4, u5] = likers;
    const post = await createPost({ user_id: author.user_id });
    const sameInstant = '2026-01-01T00:10:00';

    await Promise.all(likers.map((u) => createLike({ user_id: u.user_id, post_id: post.post_id })));
    await setLikeCreatedAt(post.post_id, u5.user_id, `${sameInstant}.000004Z`);
    await setLikeCreatedAt(post.post_id, u4.user_id, `${sameInstant}.000004Z`);
    await setLikeCreatedAt(post.post_id, u3.user_id, `${sameInstant}.000002Z`);
    await setLikeCreatedAt(post.post_id, u2.user_id, `${sameInstant}.000001Z`);
    await setLikeCreatedAt(post.post_id, u1.user_id, '2026-01-01T00:01:00.000000Z');
    const ids = (rows: { user_id?: string }[]) => rows.map((row) => row.user_id);

    const page1 = await likeModel.getLikesByPostId(post.post_id, 3, '', 'next');
    expect(ids(page1.users)).toEqual([u5.user_id, u4.user_id, u3.user_id]);

    const page2 = await likeModel.getLikesByPostId(post.post_id, 3, u4.user_id, 'next');
    expect(ids(page2.users)).toEqual([u3.user_id, u2.user_id, u1.user_id]);

    const backToPage1 = await likeModel.getLikesByPostId(post.post_id, 3, u3.user_id, 'previous');
    expect(ids(backToPage1.users)).toEqual([u5.user_id, u4.user_id]);

    const backFromOldest = await likeModel.getLikesByPostId(
      post.post_id,
      3,
      u1.user_id,
      'previous',
    );
    expect(ids(backFromOldest.users)).toEqual([u4.user_id, u3.user_id, u2.user_id]);
  });

  it('refuses unknown, out-of-scope, and malformed cursors with 400', async () => {
    const [author, liker] = await createUsers(2);
    const post = await createPost({ user_id: author.user_id });
    const otherPost = await createPost({ user_id: author.user_id });
    await createLike({ user_id: liker.user_id, post_id: otherPost.post_id });

    await expect(
      likeModel.getLikesByPostId(post.post_id, 10, randomUUID(), 'next'),
    ).rejects.toMatchObject(INVALID_CURSOR);

    await expect(
      likeModel.getLikesByPostId(post.post_id, 10, liker.user_id, 'next'),
    ).rejects.toMatchObject(INVALID_CURSOR);

    const connectSpy = vi.spyOn(pool, 'connect');
    try {
      await expect(
        likeModel.getLikesByPostId(post.post_id, 10, 'not-a-uuid', 'next'),
      ).rejects.toMatchObject(INVALID_CURSOR);
      expect(connectSpy).not.toHaveBeenCalled();
    } finally {
      connectSpy.mockRestore();
    }
  });

  it('clamps limit to MAX_PAGE_SIZE + 1 even when called directly with a larger limit', async () => {
    const author = await createUser();
    const likers = await createUsers(53);
    const post = await createPost({ user_id: author.user_id });
    await Promise.all(
      likers.map((u, i) =>
        createLike({ user_id: u.user_id, post_id: post.post_id, created_at: at(i + 1) }),
      ),
    );

    const result = await likeModel.getLikesByPostId(post.post_id, 200, '', 'next');
    expect(result.users).toHaveLength(51);
  });
});
