import { describe, expect, it } from 'vitest';
import BookmarkModel from '../../src/models/bookmark.js';
import LikeModel from '../../src/models/like.js';
import MessageModel from '../../src/models/message.js';
import ShareModel from '../../src/models/share.js';
import { buildConversationKey } from '../../src/types/message.js';
import { mapWithConcurrentLimit, poolConcurrency } from '../helpers/concurrency.js';
import { queryOne, queryRows, useTestDatabase } from '../helpers/db.js';
import { createFollow, createPost, createUsers } from '../helpers/fixtures.js';

// ───── ON CONFLICT IDEMPOTENCY ──────────────────────────────

useTestDatabase();

const shareModel = new ShareModel();
const likeModel = new LikeModel();
const bookmarkModel = new BookmarkModel();
const messageModel = new MessageModel();

describe('ON CONFLICT idempotency across models (FR-024)', () => {
  it('keeps one share row and counter 1 on sequential and concurrent duplicate share attempts', async () => {
    const [author, sharerSeq, sharerConc] = await createUsers(3);
    const post = await createPost({ user_id: author.user_id });

    const first = await shareModel.share(sharerSeq.user_id, post.post_id, 'first');
    const duplicate = await shareModel.share(sharerSeq.user_id, post.post_id, 'ignored');
    expect(first.action).toBe('shared');
    expect(duplicate).toEqual({ share: null, action: 'already_shared' });

    await queryOne('SELECT 1');

    const concurrentResults = await mapWithConcurrentLimit(
      Array.from({ length: 10 }),
      poolConcurrency(),
      () => shareModel.share(sharerConc.user_id, post.post_id, 'burst'),
    );

    expect(concurrentResults.filter((r) => r.action === 'shared')).toHaveLength(1);
    expect(concurrentResults.filter((r) => r.action === 'already_shared')).toHaveLength(9);

    const rows = await queryRows<{ share_id: string }>(
      'SELECT share_id FROM shares WHERE original_post_id = $1',
      [post.post_id],
    );
    const postRow = await queryOne<{ number_of_shares: number }>(
      'SELECT number_of_shares FROM posts WHERE post_id = $1',
      [post.post_id],
    );
    expect(rows).toHaveLength(2);
    expect(postRow?.number_of_shares).toBe(2);
  });

  it('keeps one like row and unchanged counter on sequential and concurrent ON CONFLICT inserts', async () => {
    const [author, liker] = await createUsers(2);
    const post = await createPost({ user_id: author.user_id });

    await likeModel.like({ user_id: liker.user_id, post_id: post.post_id });

    const duplicateSql = `
      INSERT INTO likes (user_id, post_id)
      VALUES ($1, $2)
      ON CONFLICT (user_id, post_id) DO NOTHING
      RETURNING like_id
    `;
    expect(await queryRows(duplicateSql, [liker.user_id, post.post_id])).toEqual([]);

    await queryOne('SELECT 1');

    const concurrent = await mapWithConcurrentLimit(
      Array.from({ length: 10 }),
      poolConcurrency(),
      () => queryRows(duplicateSql, [liker.user_id, post.post_id]),
    );
    expect(concurrent.every((r) => r.length === 0)).toBe(true);

    const rows = await queryRows<{ like_id: string }>(
      'SELECT like_id FROM likes WHERE user_id = $1 AND post_id = $2',
      [liker.user_id, post.post_id],
    );
    const postRow = await queryOne<{ number_of_likes: number }>(
      'SELECT number_of_likes FROM posts WHERE post_id = $1',
      [post.post_id],
    );
    expect(rows).toHaveLength(1);
    expect(postRow?.number_of_likes).toBe(1);
  });

  it('keeps one bookmark row and unchanged counter on sequential and concurrent ON CONFLICT inserts', async () => {
    const [author, reader] = await createUsers(2);
    const post = await createPost({ user_id: author.user_id });

    await bookmarkModel.toggle(reader.user_id, post.post_id);

    const duplicateSql = `
      INSERT INTO bookmarks (user_id, post_id)
      VALUES ($1, $2)
      ON CONFLICT (user_id, post_id) DO NOTHING
      RETURNING bookmark_id
    `;
    expect(await queryRows(duplicateSql, [reader.user_id, post.post_id])).toEqual([]);

    await queryOne('SELECT 1');

    const concurrent = await mapWithConcurrentLimit(
      Array.from({ length: 10 }),
      poolConcurrency(),
      () => queryRows(duplicateSql, [reader.user_id, post.post_id]),
    );
    expect(concurrent.every((r) => r.length === 0)).toBe(true);

    const rows = await queryRows<{ bookmark_id: string }>(
      'SELECT bookmark_id FROM bookmarks WHERE user_id = $1 AND post_id = $2',
      [reader.user_id, post.post_id],
    );
    const postRow = await queryOne<{ number_of_bookmarks: number }>(
      'SELECT number_of_bookmarks FROM posts WHERE post_id = $1',
      [post.post_id],
    );
    expect(rows).toHaveLength(1);
    expect(postRow?.number_of_bookmarks).toBe(1);
  });

  it('keeps one user_blocks row on sequential and concurrent duplicate blockUser calls', async () => {
    const [blocker, blockedSeq, blockedConc] = await createUsers(3);

    expect(await messageModel.blockUser(blocker.user_id, blockedSeq.user_id)).toEqual({
      blockedUserId: blockedSeq.user_id,
      blocked: true,
    });
    expect(await messageModel.blockUser(blocker.user_id, blockedSeq.user_id)).toEqual({
      blockedUserId: blockedSeq.user_id,
      blocked: true,
    });

    await queryOne('SELECT 1');

    const concurrent = await mapWithConcurrentLimit(
      Array.from({ length: 10 }),
      poolConcurrency(),
      () => messageModel.blockUser(blocker.user_id, blockedConc.user_id),
    );
    expect(concurrent.every((r) => r.blocked)).toBe(true);

    const rows = await queryRows<{ blocked_id: string }>(
      'SELECT blocked_id FROM user_blocks WHERE blocker_id = $1 ORDER BY blocked_id',
      [blocker.user_id],
    );
    expect(rows).toHaveLength(2);
  });

  it('upserts conversation_user_state without duplicating rows sequentially or concurrently', async () => {
    const [sender, recipient] = await createUsers(2);
    await createFollow({ user_id_following: sender.user_id, user_id_followed: recipient.user_id });
    await createFollow({ user_id_following: recipient.user_id, user_id_followed: sender.user_id });

    for (let i = 1; i <= 3; i++) {
      await messageModel.sendMessage({
        senderId: sender.user_id,
        recipientId: recipient.user_id,
        content: `seq-${i}`,
      });
    }

    await queryOne('SELECT 1');

    await mapWithConcurrentLimit(
      Array.from({ length: 8 }, (_, idx) => idx + 1),
      poolConcurrency(),
      (idx) =>
        messageModel.sendMessage({
          senderId: sender.user_id,
          recipientId: recipient.user_id,
          content: `conc-${idx}`,
        }),
    );

    const conversationKey = buildConversationKey(sender.user_id, recipient.user_id);
    const states = await queryRows<{ user_id: string; unread_count: number; inbox_status: string }>(
      `SELECT user_id, unread_count, inbox_status
       FROM conversation_user_state
       WHERE conversation_key = $1`,
      [conversationKey],
    );

    expect(states).toHaveLength(2);
    expect(states.find((s) => s.user_id === sender.user_id)).toMatchObject({
      inbox_status: 'inbox',
      unread_count: 0,
    });
    expect(states.find((s) => s.user_id === recipient.user_id)).toMatchObject({
      inbox_status: 'inbox',
      unread_count: 11,
    });
  });
});
