import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import MessageModel from '../../src/models/message.js';
import { AppError } from '../../src/utilities/appError.js';
import { queryOne, useTestDatabase } from '../helpers/db.js';
import { createFollow, createUsers } from '../helpers/fixtures.js';

// ───── MESSAGE MODEL: SOFT DELETE ──────────────────────────────

useTestDatabase();

const messageModel = new MessageModel();

describe('MessageModel.softDeleteMessage', () => {
  it('sets per-user flags independently, is idempotent, updates unread count without marking read, and drops empty threads from inbox', async () => {
    const [alice, bob, outsider] = await createUsers(3);
    await createFollow({ user_id_following: alice.user_id, user_id_followed: bob.user_id });
    await createFollow({ user_id_following: bob.user_id, user_id_followed: alice.user_id });

    const imageUrl = '/api/messages/media/attachments/clip.jpg';
    const m1 = await messageModel.sendMessage({
      senderId: alice.user_id,
      recipientId: bob.user_id,
      content: 'First message',
      imageUrl,
    });
    const m2 = await messageModel.sendMessage({
      senderId: alice.user_id,
      recipientId: bob.user_id,
      content: 'Second unread message',
    });

    // Non-party gets 403; missing message gets 404.
    await expect(messageModel.softDeleteMessage(outsider.user_id, m1.id)).rejects.toBeInstanceOf(
      AppError,
    );
    await expect(messageModel.softDeleteMessage(outsider.user_id, m1.id)).rejects.toMatchObject({
      status: 403,
    });
    await expect(messageModel.softDeleteMessage(alice.user_id, randomUUID())).rejects.toMatchObject(
      {
        status: 404,
      },
    );

    // Sender deletes m1: hidden from sender (and sender loses attachment access), still visible to recipient.
    expect(await messageModel.softDeleteMessage(alice.user_id, m1.id)).toEqual({
      messageId: m1.id,
      deleted: true,
    });
    expect(await messageModel.canAccessAttachment(alice.user_id, imageUrl)).toBe(false);
    expect(await messageModel.canAccessAttachment(bob.user_id, imageUrl)).toBe(true);

    const aliceHistory = await messageModel.getConversationHistory(
      alice.user_id,
      m1.conversationKey,
    );
    expect(aliceHistory.data.map((m) => m.id)).toEqual([m2.id]);

    // Recipient deletes unread m2: unreadCount drops 2 -> 1 without marking m2 read, and last_visible rolls back to m1.
    expect(await messageModel.softDeleteMessage(bob.user_id, m2.id)).toEqual({
      messageId: m2.id,
      deleted: true,
    });
    // Repeat delete is idempotent and does not decrement unreadCount again.
    expect(await messageModel.softDeleteMessage(bob.user_id, m2.id)).toEqual({
      messageId: m2.id,
      deleted: true,
    });

    const m2Row = await queryOne<{
      is_read: boolean;
      read_at: Date | null;
      deleted_by_recipient: boolean;
      deleted_by_sender: boolean;
    }>(
      'SELECT is_read, read_at, deleted_by_recipient, deleted_by_sender FROM messages WHERE message_id = $1',
      [m2.id],
    );
    expect(m2Row).toEqual({
      is_read: false,
      read_at: null,
      deleted_by_recipient: true,
      deleted_by_sender: false,
    });

    const bobInboxAfterM2 = await messageModel.getConversations(bob.user_id);
    expect(bobInboxAfterM2.data).toHaveLength(1);
    expect(bobInboxAfterM2.data[0].unreadCount).toBe(1);
    expect(bobInboxAfterM2.data[0].lastMessage.id).toBe(m1.id);

    // Deleting Bob's last visible message (m1) removes the conversation from Bob's inbox.
    await messageModel.softDeleteMessage(bob.user_id, m1.id);
    const bobInboxAfterAll = await messageModel.getConversations(bob.user_id);
    expect(bobInboxAfterAll.data).toHaveLength(0);

    // Alice still sees her conversation (m2 remains visible to Alice).
    const aliceInbox = await messageModel.getConversations(alice.user_id);
    expect(aliceInbox.data).toHaveLength(1);
  });
});
