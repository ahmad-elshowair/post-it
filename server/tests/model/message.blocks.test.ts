import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import MessageModel from '../../src/models/message.js';
import { AppError } from '../../src/utilities/appError.js';
import { queryRows, useTestDatabase } from '../helpers/db.js';
import { createFollow, createUsers } from '../helpers/fixtures.js';

// ───── MESSAGE MODEL: BLOCKS ──────────────────────────────

useTestDatabase();

const messageModel = new MessageModel();

describe('MessageModel blockUser, unblockUser, and listBlockedUsers', () => {
  it('blocks and unblocks idempotently, rejects self-block 422 and unknown user 404, and preserves history', async () => {
    const [alice, bob] = await createUsers(2);
    await createFollow({ user_id_following: alice.user_id, user_id_followed: bob.user_id });
    await createFollow({ user_id_following: bob.user_id, user_id_followed: alice.user_id });

    const prior = await messageModel.sendMessage({
      senderId: alice.user_id,
      recipientId: bob.user_id,
      content: 'Message before block',
    });

    await expect(messageModel.blockUser(alice.user_id, alice.user_id)).rejects.toBeInstanceOf(
      AppError,
    );
    await expect(messageModel.blockUser(alice.user_id, alice.user_id)).rejects.toMatchObject({
      status: 422,
    });
    await expect(messageModel.blockUser(alice.user_id, randomUUID())).rejects.toMatchObject({
      status: 404,
    });

    expect(await messageModel.blockUser(alice.user_id, bob.user_id)).toEqual({
      blockedUserId: bob.user_id,
      blocked: true,
    });
    expect(await messageModel.blockUser(alice.user_id, bob.user_id)).toEqual({
      blockedUserId: bob.user_id,
      blocked: true,
    });
    expect(
      await queryRows('SELECT blocked_id FROM user_blocks WHERE blocker_id = $1', [alice.user_id]),
    ).toHaveLength(1);

    // Existing history stays readable while new sends are blocked.
    const history = await messageModel.getConversationHistory(alice.user_id, prior.conversationKey);
    expect(history.data.map((m) => m.id)).toEqual([prior.id]);
    await expect(
      messageModel.sendMessage({
        senderId: bob.user_id,
        recipientId: alice.user_id,
        content: 'Blocked reply',
      }),
    ).rejects.toMatchObject({ status: 403 });

    expect(await messageModel.unblockUser(alice.user_id, bob.user_id)).toEqual({
      blockedUserId: bob.user_id,
      blocked: false,
    });
    expect(await messageModel.unblockUser(alice.user_id, bob.user_id)).toEqual({
      blockedUserId: bob.user_id,
      blocked: false,
    });
    expect(
      await queryRows('SELECT blocked_id FROM user_blocks WHERE blocker_id = $1', [alice.user_id]),
    ).toEqual([]);
  });

  it('paginates listBlockedUsers most-recently-blocked first and rejects malformed cursors', async () => {
    const [blocker, b1, b2, b3] = await createUsers(4);

    await messageModel.blockUser(blocker.user_id, b1.user_id);
    await messageModel.blockUser(blocker.user_id, b2.user_id);
    await messageModel.blockUser(blocker.user_id, b3.user_id);

    const page1 = await messageModel.listBlockedUsers(blocker.user_id, { limit: 2 });
    expect(page1.pagination.hasMore).toBe(true);
    expect(page1.data.map((entry) => entry.blockedUserId)).toEqual([b3.user_id, b2.user_id]);

    const page2 = await messageModel.listBlockedUsers(blocker.user_id, {
      limit: 2,
      cursor: page1.pagination.nextCursor,
    });
    expect(page2.pagination.hasMore).toBe(false);
    expect(page2.data.map((entry) => entry.blockedUserId)).toEqual([b1.user_id]);

    const prev = await messageModel.listBlockedUsers(blocker.user_id, {
      limit: 2,
      cursor: page2.pagination.previousCursor,
      direction: 'previous',
    });
    expect(prev.data.map((entry) => entry.blockedUserId)).toEqual([b3.user_id, b2.user_id]);

    await expect(
      messageModel.listBlockedUsers(blocker.user_id, { cursor: 'malformed' }),
    ).rejects.toMatchObject({ status: 400, message: 'Invalid pagination cursor' });
  });
});
