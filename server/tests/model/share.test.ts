import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import pool from '../../src/database/pool.js';
import ShareModel from '../../src/models/share.js';
import { queryOne, queryRows, useTestDatabase } from '../helpers/db.js';
import { at, createPost, createShare, createUser, createUsers } from '../helpers/fixtures.js';

// ───── SHARE MODEL ──────────────────────────────

useTestDatabase();

const shareModel = new ShareModel();

const getShareCount = async (postId: string): Promise<number> => {
  const row = await queryOne<{ number_of_shares: number }>(
    'SELECT number_of_shares FROM posts WHERE post_id = $1',
    [postId],
  );
  return row?.number_of_shares ?? -1;
};

describe('ShareModel.share and ShareModel.unshare', () => {
  it('creates a simple repost with null commentary and increments the share counter', async () => {
    const [author, sharer] = await createUsers(2);
    const post = await createPost({ user_id: author.user_id });

    const result = await shareModel.share(sharer.user_id, post.post_id, null);

    expect(result.action).toBe('shared');
    expect(result.share).toMatchObject({
      share_id: expect.any(String),
      user_id: sharer.user_id,
      original_post_id: post.post_id,
      commentary: null,
    });
    expect(await getShareCount(post.post_id)).toBe(1);
  });

  it('creates a quote post preserving commentary', async () => {
    const [author, sharer] = await createUsers(2);
    const post = await createPost({ user_id: author.user_id });

    const result = await shareModel.share(sharer.user_id, post.post_id, 'Worth reading');

    expect(result.action).toBe('shared');
    expect(result.share?.commentary).toBe('Worth reading');
    expect(await getShareCount(post.post_id)).toBe(1);
  });

  it('is idempotent on duplicate share without adding a row or incrementing the counter', async () => {
    const [author, sharer] = await createUsers(2);
    const post = await createPost({ user_id: author.user_id });

    await shareModel.share(sharer.user_id, post.post_id, null);
    const duplicate = await shareModel.share(sharer.user_id, post.post_id, 'Ignored');

    expect(duplicate).toEqual({ share: null, action: 'already_shared' });
    const rows = await queryRows(
      'SELECT share_id FROM shares WHERE user_id = $1 AND original_post_id = $2',
      [sharer.user_id, post.post_id],
    );
    expect(rows).toHaveLength(1);
    expect(await getShareCount(post.post_id)).toBe(1);
  });

  it('rejects a self-share with SQLSTATE 23514', async () => {
    const author = await createUser();
    const post = await createPost({ user_id: author.user_id });

    const error = await shareModel
      .share(author.user_id, post.post_id, null)
      .catch((err: unknown) => err);

    expect(error).toBeInstanceOf(Error);
    expect((error as { cause?: { code?: string } }).cause?.code).toBe('23514');
    expect(await getShareCount(post.post_id)).toBe(0);
  });

  it('rejects sharing a non-existent post with SQLSTATE 23503', async () => {
    const sharer = await createUser();

    const error = await shareModel
      .share(sharer.user_id, randomUUID(), null)
      .catch((err: unknown) => err);

    expect(error).toBeInstanceOf(Error);
    expect((error as { cause?: { code?: string } }).cause?.code).toBe('23503');
  });

  it('removes the share row and decrements the counter on unshare', async () => {
    const [author, sharer] = await createUsers(2);
    const post = await createPost({ user_id: author.user_id });
    await shareModel.share(sharer.user_id, post.post_id, null);

    const result = await shareModel.unshare(sharer.user_id, post.post_id);

    expect(result).toEqual({ action: 'unshared' });
    const rows = await queryRows(
      'SELECT share_id FROM shares WHERE user_id = $1 AND original_post_id = $2',
      [sharer.user_id, post.post_id],
    );
    expect(rows).toHaveLength(0);
    expect(await getShareCount(post.post_id)).toBe(0);
  });

  it('treats unsharing an unshared post as a no-op and never drives the counter negative', async () => {
    const [author, stranger] = await createUsers(2);
    const post = await createPost({ user_id: author.user_id });

    const result = await shareModel.unshare(stranger.user_id, post.post_id);

    expect(result).toEqual({ action: 'unshared' });
    expect(await getShareCount(post.post_id)).toBe(0);
  });

  it('allows re-sharing a post after unsharing it', async () => {
    const [author, sharer] = await createUsers(2);
    const post = await createPost({ user_id: author.user_id });

    const first = await shareModel.share(sharer.user_id, post.post_id, null);
    await shareModel.unshare(sharer.user_id, post.post_id);
    const second = await shareModel.share(sharer.user_id, post.post_id, 'Back again');

    expect(second.action).toBe('shared');
    expect(second.share?.share_id).not.toBe(first.share?.share_id);
    expect(second.share?.commentary).toBe('Back again');
    expect(await getShareCount(post.post_id)).toBe(1);
  });
});

describe('ShareModel.isShared and ShareModel.getSharesByPostId', () => {
  it('reports isShared accurately before, during, and after sharing', async () => {
    const [author, sharer] = await createUsers(2);
    const post = await createPost({ user_id: author.user_id });

    expect(await shareModel.isShared(sharer.user_id, post.post_id)).toEqual({ isShared: false });

    await shareModel.share(sharer.user_id, post.post_id, null);
    expect(await shareModel.isShared(sharer.user_id, post.post_id)).toEqual({ isShared: true });

    await shareModel.unshare(sharer.user_id, post.post_id);
    expect(await shareModel.isShared(sharer.user_id, post.post_id)).toEqual({ isShared: false });
  });

  it('returns an empty list for an unshared post', async () => {
    const author = await createUser();
    const post = await createPost({ user_id: author.user_id });

    const sharers = await shareModel.getSharesByPostId(post.post_id);

    expect(sharers).toEqual([]);
  });

  it('lists sharers most-recent-first and paginates forward and backward by cursor', async () => {
    const [author, u1, u2, u3, u4, u5] = await createUsers(6);
    const post = await createPost({ user_id: author.user_id });

    const s1 = await createShare({
      user_id: u1.user_id,
      original_post_id: post.post_id,
      created_at: at(1),
    });
    const s2 = await createShare({
      user_id: u2.user_id,
      original_post_id: post.post_id,
      created_at: at(2),
    });
    const s3 = await createShare({
      user_id: u3.user_id,
      original_post_id: post.post_id,
      created_at: at(3),
    });
    const s4 = await createShare({
      user_id: u4.user_id,
      original_post_id: post.post_id,
      created_at: at(4),
    });
    const s5 = await createShare({
      user_id: u5.user_id,
      original_post_id: post.post_id,
      created_at: at(5),
    });

    const page1 = await shareModel.getSharesByPostId(post.post_id, 2, undefined, 'next');
    expect(page1.map((row) => row.share_id)).toEqual([s5.share_id, s4.share_id]);

    const page2 = await shareModel.getSharesByPostId(post.post_id, 2, s4.share_id, 'next');
    expect(page2.map((row) => row.share_id)).toEqual([s3.share_id, s2.share_id]);

    const page3 = await shareModel.getSharesByPostId(post.post_id, 2, s2.share_id, 'next');
    expect(page3.map((row) => row.share_id)).toEqual([s1.share_id]);

    const backToPage1 = await shareModel.getSharesByPostId(
      post.post_id,
      2,
      s3.share_id,
      'previous',
    );
    expect(backToPage1.map((row) => row.share_id)).toEqual([s5.share_id, s4.share_id]);
  });
});

// ───── WHO-SHARED LIST KEYSET PAGINATION ──────────────────────────────

const deterministicUuid = (n: number): string =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** Writes an instant no `Date` can carry: PostgreSQL keeps six fractional digits, a `Date` three. */
const setShareCreatedAt = (shareId: string, instant: string): Promise<unknown> =>
  queryOne('UPDATE shares SET created_at = $1::timestamptz WHERE share_id = $2', [
    instant,
    shareId,
  ]);

const INVALID_CURSOR = {
  name: 'AppError',
  status: 400,
  message: 'Invalid pagination cursor',
};

describe('ShareModel.getSharesByPostId keyset pagination', () => {
  it('pages shares written inside one millisecond, ties included, across a page boundary both ways', async () => {
    const [author, ...sharers] = await createUsers(6);
    const post = await createPost({ user_id: author.user_id });
    const sameInstant = '2026-01-01T00:10:00';
    const createAt = (n: number, sharerIndex: number) =>
      createShare({
        share_id: deterministicUuid(n),
        user_id: sharers[sharerIndex].user_id,
        original_post_id: post.post_id,
        created_at: at(10),
      });

    // Newest first, all inside one millisecond: two shares at the same microsecond, then two one microsecond apart.
    const s5 = await createAt(5, 0);
    const s4 = await createAt(4, 1);
    const s3 = await createAt(3, 2);
    const s2 = await createAt(2, 3);
    const s1 = await createAt(1, 4);
    await setShareCreatedAt(s5.share_id, `${sameInstant}.000004Z`);
    await setShareCreatedAt(s4.share_id, `${sameInstant}.000004Z`);
    await setShareCreatedAt(s3.share_id, `${sameInstant}.000002Z`);
    await setShareCreatedAt(s2.share_id, `${sameInstant}.000001Z`);
    await setShareCreatedAt(s1.share_id, '2026-01-01T00:01:00.000000Z');
    const ids = (rows: { share_id?: string }[]) => rows.map((row) => row.share_id);
    const expected = [s5, s4, s3, s2, s1].map((share) => share.share_id);

    // The model returns the page plus one probe row, so a page of two is asked for with 3.
    const page1 = await shareModel.getSharesByPostId(post.post_id, 3, undefined, 'next');
    expect(ids(page1)).toEqual(expected.slice(0, 3));

    const page2 = await shareModel.getSharesByPostId(post.post_id, 3, s4.share_id, 'next');
    expect(ids(page2)).toEqual([s3.share_id, s2.share_id, s1.share_id]);

    // Back from the first row of page two: fetched oldest first, so the probe is the row at index 0.
    const backToPage1 = await shareModel.getSharesByPostId(
      post.post_id,
      3,
      s3.share_id,
      'previous',
    );
    expect(ids(backToPage1)).toEqual([s5.share_id, s4.share_id]);

    const backFromOldest = await shareModel.getSharesByPostId(
      post.post_id,
      3,
      s1.share_id,
      'previous',
    );
    expect(ids(backFromOldest)).toEqual([s4.share_id, s3.share_id, s2.share_id]);

    const walkForward: (string | undefined)[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 5; page++) {
      const rows = await shareModel.getSharesByPostId(post.post_id, 3, cursor, 'next');
      const items = rows.slice(0, 2);
      walkForward.push(...ids(items));
      if (rows.length < 3) {
        break;
      }
      cursor = items[items.length - 1].share_id;
    }
    expect(walkForward).toEqual(expected);
  });

  it('refuses a cursor that names no share with 400', async () => {
    const author = await createUser();
    const post = await createPost({ user_id: author.user_id });

    await expect(
      shareModel.getSharesByPostId(post.post_id, 3, randomUUID(), 'next'),
    ).rejects.toMatchObject(INVALID_CURSOR);
  });

  it('refuses a cursor that names a share of another post with 400', async () => {
    const [author, sharer] = await createUsers(2);
    const post = await createPost({ user_id: author.user_id });
    const otherPost = await createPost({ user_id: author.user_id });
    const shareOfOtherPost = await createShare({
      user_id: sharer.user_id,
      original_post_id: otherPost.post_id,
    });

    await expect(
      shareModel.getSharesByPostId(post.post_id, 3, shareOfOtherPost.share_id, 'next'),
    ).rejects.toMatchObject(INVALID_CURSOR);
  });

  it('refuses a cursor that is not a UUID with 400 before any connection is opened', async () => {
    const author = await createUser();
    const post = await createPost({ user_id: author.user_id });
    const connectSpy = vi.spyOn(pool, 'connect');

    try {
      await expect(
        shareModel.getSharesByPostId(post.post_id, 3, 'not-a-uuid', 'next'),
      ).rejects.toMatchObject(INVALID_CURSOR);
      expect(connectSpy).not.toHaveBeenCalled();
    } finally {
      connectSpy.mockRestore();
    }
  });

  it('caps the page at 50 rows however large a limit the caller passes', async () => {
    const author = await createUser();
    const post = await createPost({ user_id: author.user_id });
    const sharers = await createUsers(55);
    for (const sharer of sharers) {
      await createShare({ user_id: sharer.user_id, original_post_id: post.post_id });
    }

    const rows = await shareModel.getSharesByPostId(post.post_id, 500, undefined, 'next');

    // 50 rows and the one probe row the caller reads `hasMore` from.
    expect(rows).toHaveLength(51);
  });
});
