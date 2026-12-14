import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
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
