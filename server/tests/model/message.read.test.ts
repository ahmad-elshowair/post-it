import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import MessageModel from '../../src/models/message.js';
import { buildConversationKey } from '../../src/types/message.js';
import { AppError } from '../../src/utilities/appError.js';
import { queryOne, useTestDatabase } from '../helpers/db.js';
import { createFollow, createUsers } from '../helpers/fixtures.js';

// ───── MESSAGE MODEL: READ RECEIPTS ──────────────────────────────

useTestDatabase();

const messageModel = new MessageModel();

const makeMutualPair = async () => {
  const [alice, bob] = await createUsers(2);
  await createFollow({ user_id_following: alice.user_id, user_id_followed: bob.user_id });
  await createFollow({ user_id_following: bob.user_id, user_id_followed: alice.user_id });
  return [alice, bob] as const;
};

describe('MessageModel read-on-open, markConversationAsRead, and markMessageAsRead', () => {
  it('marks incoming inbox messages read on initial forward open, but never for requests', async () => {
    const [alice, bob] = await makeMutualPair();
    const [stranger, target] = await createUsers(2);

    const inboxMsg = await messageModel.sendMessage({
      senderId: alice.user_id,
      recipientId: bob.user_id,
      content: 'Accepted inbox message',
    });
    const reqMsg = await messageModel.sendMessage({
      senderId: stranger.user_id,
      recipientId: target.user_id,
      content: 'Pending request message',
    });

    // Opening accepted inbox marks incoming messages read and zeroes unreadCount.
    const inboxHistory = await messageModel.getConversationHistory(
      bob.user_id,
      inboxMsg.conversationKey,
    );
    expect(inboxHistory.data[0].isRead).toBe(true);
    expect(inboxHistory.data[0].readAt).toEqual(expect.any(String));

    const bobInbox = await messageModel.getConversations(bob.user_id);
    expect(bobInbox.data[0].unreadCount).toBe(0);

    // Opening pending request leaves isRead false and unreadCount unchanged.
    const reqHistory = await messageModel.getConversationHistory(
      target.user_id,
      reqMsg.conversationKey,
    );
    expect(reqHistory.data[0].isRead).toBe(false);
    expect(reqHistory.data[0].readAt).toBeNull();

    const targetReqs = await messageModel.getMessageRequests(target.user_id);
    expect(targetReqs.data[0].unreadCount).toBe(1);
  });

  it('markConversationAsRead is idempotent with immutable readAt and rejects pending requests', async () => {
    const [alice, bob] = await makeMutualPair();
    const [stranger, target] = await createUsers(2);

    expect(await messageModel.markConversationAsRead(alice.user_id, bob.user_id)).toEqual({
      markedCount: 0,
      readAt: null,
    });

    const m1 = await messageModel.sendMessage({
      senderId: alice.user_id,
      recipientId: bob.user_id,
      content: 'First unread',
    });
    const m2 = await messageModel.sendMessage({
      senderId: alice.user_id,
      recipientId: bob.user_id,
      content: 'Second unread',
    });

    const firstMark = await messageModel.markConversationAsRead(bob.user_id, alice.user_id);
    expect(firstMark.markedCount).toBe(2);
    expect(firstMark.readAt).toEqual(expect.any(String));

    const secondMark = await messageModel.markConversationAsRead(bob.user_id, alice.user_id);
    expect(secondMark.markedCount).toBe(0);
    expect(secondMark.readAt).toBe(firstMark.readAt);

    const stored = await queryOne<{ read_at: Date }>(
      'SELECT read_at FROM messages WHERE message_id = $1',
      [m1.id],
    );
    const stored2 = await queryOne<{ read_at: Date }>(
      'SELECT read_at FROM messages WHERE message_id = $1',
      [m2.id],
    );
    expect(stored?.read_at.toISOString()).toBe(firstMark.readAt);
    expect(stored2?.read_at.toISOString()).toBe(firstMark.readAt);

    await messageModel.sendMessage({
      senderId: stranger.user_id,
      recipientId: target.user_id,
      content: 'Request thread',
    });
    await expect(
      messageModel.markConversationAsRead(target.user_id, stranger.user_id),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('markMessageAsRead preserves original readAt, decrements unreadCount once, and enforces authorization', async () => {
    const [alice, bob] = await makeMutualPair();
    const [outsider, stranger, target] = await createUsers(3);

    const m1 = await messageModel.sendMessage({
      senderId: alice.user_id,
      recipientId: bob.user_id,
      content: 'One',
    });
    await messageModel.sendMessage({
      senderId: alice.user_id,
      recipientId: bob.user_id,
      content: 'Two',
    });

    const first = await messageModel.markMessageAsRead(bob.user_id, m1.id);
    expect(first).toEqual({
      messageId: m1.id,
      isRead: true,
      readAt: expect.any(String),
    });

    const second = await messageModel.markMessageAsRead(bob.user_id, m1.id);
    expect(second).toEqual(first);

    const state = await queryOne<{ unread_count: number }>(
      `SELECT unread_count FROM conversation_user_state
       WHERE user_id = $1 AND conversation_key = $2`,
      [bob.user_id, buildConversationKey(alice.user_id, bob.user_id)],
    );
    expect(state?.unread_count).toBe(1);

    // Sender and non-party receive 403.
    await expect(messageModel.markMessageAsRead(alice.user_id, m1.id)).rejects.toBeInstanceOf(
      AppError,
    );
    await expect(messageModel.markMessageAsRead(alice.user_id, m1.id)).rejects.toMatchObject({
      status: 403,
    });
    await expect(messageModel.markMessageAsRead(outsider.user_id, m1.id)).rejects.toMatchObject({
      status: 403,
    });

    // Pending request message receives 403.
    const reqMsg = await messageModel.sendMessage({
      senderId: stranger.user_id,
      recipientId: target.user_id,
      content: 'Pending',
    });
    await expect(messageModel.markMessageAsRead(target.user_id, reqMsg.id)).rejects.toMatchObject({
      status: 403,
    });

    // Missing or deleted-by-recipient message receives 404.
    await expect(messageModel.markMessageAsRead(bob.user_id, randomUUID())).rejects.toMatchObject({
      status: 404,
    });
    await messageModel.softDeleteMessage(bob.user_id, m1.id);
    await expect(messageModel.markMessageAsRead(bob.user_id, m1.id)).rejects.toMatchObject({
      status: 404,
    });
  });
});
