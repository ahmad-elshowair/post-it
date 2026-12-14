import { describe, expect, it } from 'vitest';
import ShareModel from '../../src/models/share.js';
import { mapWithConcurrentLimit, poolConcurrency } from '../helpers/concurrency.js';
import { queryOne, queryRows, useTestDatabase } from '../helpers/db.js';
import { createPost, createShare, createUser, createUsers } from '../helpers/fixtures.js';

// ───── SHARE COUNTERS & TRIGGERS ──────────────────────────────

useTestDatabase();

const shareModel = new ShareModel();

const getShareCount = async (postId: string): Promise<number> => {
  const row = await queryOne<{ number_of_shares: number }>(
    'SELECT number_of_shares FROM posts WHERE post_id = $1',
    [postId],
  );
  return row?.number_of_shares ?? -1;
};

describe('share counter concurrency and cascades', () => {
  it('reaches exactly 100 on 100 concurrent shares and returns to 0 on concurrent unshares', async () => {
    const author = await createUser();
    const sharers = await createUsers(100);
    const post = await createPost({ user_id: author.user_id });

    await mapWithConcurrentLimit(sharers, poolConcurrency(), (sharer) =>
      shareModel.share(sharer.user_id, post.post_id, null),
    );
    expect(await getShareCount(post.post_id)).toBe(100);

    await mapWithConcurrentLimit(sharers, poolConcurrency(), (sharer) =>
      shareModel.unshare(sharer.user_id, post.post_id),
    );
    expect(await getShareCount(post.post_id)).toBe(0);

    // Extra concurrent unshares on an already-0 post must not drive the counter negative.
    await mapWithConcurrentLimit(sharers.slice(0, 10), poolConcurrency(), (sharer) =>
      shareModel.unshare(sharer.user_id, post.post_id),
    );
    expect(await getShareCount(post.post_id)).toBe(0);
  }, 15_000);

  it('decrements every post shared by a user when that user account is deleted', async () => {
    const [author, sharer] = await createUsers(2);
    const postA = await createPost({ user_id: author.user_id });
    const postB = await createPost({ user_id: author.user_id });

    await shareModel.share(sharer.user_id, postA.post_id, null);
    await shareModel.share(sharer.user_id, postB.post_id, null);
    expect(await getShareCount(postA.post_id)).toBe(1);
    expect(await getShareCount(postB.post_id)).toBe(1);

    await queryOne('DELETE FROM users WHERE user_id = $1', [sharer.user_id]);

    expect(await getShareCount(postA.post_id)).toBe(0);
    expect(await getShareCount(postB.post_id)).toBe(0);
  });

  it('removes all share rows when the original post is deleted', async () => {
    const [author, sharer1, sharer2] = await createUsers(3);
    const post = await createPost({ user_id: author.user_id });

    await shareModel.share(sharer1.user_id, post.post_id, null);
    await shareModel.share(sharer2.user_id, post.post_id, 'Nice');

    await queryOne('DELETE FROM posts WHERE post_id = $1', [post.post_id]);

    const remaining = await queryRows('SELECT share_id FROM shares WHERE original_post_id = $1', [
      post.post_id,
    ]);
    expect(remaining).toHaveLength(0);
  });

  it('maintains posts.number_of_shares solely via database triggers without double-counting', async () => {
    const [author, rawSharer, modelSharer] = await createUsers(3);
    const post = await createPost({ user_id: author.user_id });

    await createShare({ user_id: rawSharer.user_id, original_post_id: post.post_id });
    expect(await getShareCount(post.post_id)).toBe(1);

    await shareModel.share(modelSharer.user_id, post.post_id, null);
    expect(await getShareCount(post.post_id)).toBe(2);

    await shareModel.unshare(modelSharer.user_id, post.post_id);
    expect(await getShareCount(post.post_id)).toBe(1);
  });
});
