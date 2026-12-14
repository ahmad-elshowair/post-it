import { describe, expect, it } from 'vitest';
import MessageModel from '../../src/models/message.js';
import { buildConversationKey } from '../../src/types/message.js';
import { AppError } from '../../src/utilities/appError.js';
import { queryRows, useTestDatabase } from '../helpers/db.js';
import {
  createConversationState,
  createFollow,
  createMessage,
  createUsers,
} from '../helpers/fixtures.js';

// ───── MESSAGE MODEL: CONVERSATIONS & INBOX ──────────────────────────────

useTestDatabase();

const messageModel = new MessageModel();

describe('MessageModel.getConversations', () => {
  it('maintains one conversation per participant pair regardless of who sent last', async () => {
    const [alice, bob] = await createUsers(2);
    await createFollow({ user_id_following: alice.user_id, user_id_followed: bob.user_id });
    await createFollow({ user_id_following: bob.user_id, user_id_followed: alice.user_id });

    const first = await messageModel.sendMessage({
      senderId: alice.user_id,
      recipientId: bob.user_id,
      content: 'Hi Bob',
    });
    const second = await messageModel.sendMessage({
      senderId: bob.user_id,
      recipientId: alice.user_id,
      content: 'Hi Alice',
    });

    const key = buildConversationKey(alice.user_id, bob.user_id);
    expect(first.conversationKey).toBe(key);
    expect(second.conversationKey).toBe(key);

    const rows = await queryRows(
      'SELECT user_id, conversation_key FROM conversation_user_state WHERE conversation_key = $1',
      [key],
    );
    expect(rows).toHaveLength(2);

    const aliceInbox = await messageModel.getConversations(alice.user_id);
    const bobInbox = await messageModel.getConversations(bob.user_id);

    expect(aliceInbox.data).toHaveLength(1);
    expect(aliceInbox.data[0]).toMatchObject({
      conversationKey: key,
      inboxStatus: 'inbox',
      unreadCount: 1,
      lastMessage: { id: second.id, senderId: bob.user_id, contentPreview: 'Hi Alice' },
    });

    // Bob sent the second message, so his own sent message does not increment his unreadCount.
    expect(bobInbox.data).toHaveLength(1);
    expect(bobInbox.data[0]).toMatchObject({
      conversationKey: key,
      inboxStatus: 'inbox',
      unreadCount: 1,
      lastMessage: { id: second.id, senderId: bob.user_id, contentPreview: 'Hi Alice' },
    });
  });

  it('orders inbox by latest activity, tracks unread counts, excludes pending requests, and paginates', async () => {
    const [viewer, peer1, peer2, peer3, requestSender] = await createUsers(5);

    const m1 = await createMessage({
      sender_id: peer1.user_id,
      recipient_id: viewer.user_id,
      content: 'Oldest inbox message',
      created_at: '2026-01-01T10:00:00.000001Z',
    });
    await createConversationState({
      user_id: viewer.user_id,
      other_user_id: peer1.user_id,
      inbox_status: 'inbox',
      unread_count: 1,
      last_visible_message_id: m1.message_id,
      last_visible_message_at: '2026-01-01T10:00:00.000001Z',
    });

    const m2 = await createMessage({
      sender_id: viewer.user_id,
      recipient_id: peer2.user_id,
      content: 'x'.repeat(135),
      image_url: '/api/messages/media/attachments/pic.png',
      created_at: '2026-01-01T10:01:00.000001Z',
    });
    await createConversationState({
      user_id: viewer.user_id,
      other_user_id: peer2.user_id,
      inbox_status: 'inbox',
      unread_count: 0,
      last_visible_message_id: m2.message_id,
      last_visible_message_at: '2026-01-01T10:01:00.000001Z',
    });

    const m3 = await createMessage({
      sender_id: peer3.user_id,
      recipient_id: viewer.user_id,
      content: 'Newest inbox message',
      created_at: '2026-01-01T10:02:00.000001Z',
    });
    await createConversationState({
      user_id: viewer.user_id,
      other_user_id: peer3.user_id,
      inbox_status: 'inbox',
      unread_count: 4,
      last_visible_message_id: m3.message_id,
      last_visible_message_at: '2026-01-01T10:02:00.000001Z',
    });

    const reqMsg = await createMessage({
      sender_id: requestSender.user_id,
      recipient_id: viewer.user_id,
      content: 'Pending request should stay out of inbox',
      created_at: '2026-01-01T10:05:00.000001Z',
    });
    await createConversationState({
      user_id: viewer.user_id,
      other_user_id: requestSender.user_id,
      inbox_status: 'request',
      unread_count: 1,
      last_visible_message_id: reqMsg.message_id,
      last_visible_message_at: '2026-01-01T10:05:00.000001Z',
    });

    const page1 = await messageModel.getConversations(viewer.user_id, { limit: 2 });
    expect(page1.pagination.hasMore).toBe(true);
    expect(page1.data.map((c) => c.otherParticipant.userId)).toEqual([
      peer3.user_id,
      peer2.user_id,
    ]);
    expect(page1.data[0].unreadCount).toBe(4);
    expect(page1.data[1].unreadCount).toBe(0);
    expect(page1.data[1].lastMessage.hasImage).toBe(true);
    expect(page1.data[1].lastMessage.contentPreview.endsWith('…')).toBe(true);
    expect(page1.data[1].lastMessage.contentPreview).toHaveLength(120);

    const page2 = await messageModel.getConversations(viewer.user_id, {
      limit: 2,
      cursor: page1.pagination.nextCursor,
    });
    expect(page2.pagination.hasMore).toBe(false);
    expect(page2.data.map((c) => c.otherParticipant.userId)).toEqual([peer1.user_id]);

    const back = await messageModel.getConversations(viewer.user_id, {
      limit: 2,
      cursor: page2.pagination.previousCursor,
      direction: 'previous',
    });
    expect(back.data.map((c) => c.otherParticipant.userId)).toEqual([peer3.user_id, peer2.user_id]);
  });

  it('rejects a malformed cursor with AppError 400', async () => {
    const [viewer] = await createUsers(1);

    await expect(
      messageModel.getConversations(viewer.user_id, { cursor: 'not-valid' }),
    ).rejects.toMatchObject({
      status: 400,
      message: 'Invalid pagination cursor',
    });

    let caught: unknown;
    try {
      await messageModel.getConversations(viewer.user_id, { cursor: 'not-valid' });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AppError);
  });
});
