import { describe, expect, it } from 'vitest';
import MessageModel from '../../src/models/message.js';
import { AppError } from '../../src/utilities/appError.js';
import { queryOne, useTestDatabase } from '../helpers/db.js';
import { createUsers } from '../helpers/fixtures.js';

// ───── MESSAGE MODEL: REQUESTS ──────────────────────────────

useTestDatabase();

const messageModel = new MessageModel();

describe('MessageModel message requests (getMessageRequests, accept, decline)', () => {
  it('routes non-mutual DMs to requests, leaves preview unread, and promotes + marks read on accept', async () => {
    const [sender, recipient] = await createUsers(2);

    const msg = await messageModel.sendMessage({
      senderId: sender.user_id,
      recipientId: recipient.user_id,
      content: 'Hello from a stranger',
    });

    const recipientInbox = await messageModel.getConversations(recipient.user_id);
    expect(recipientInbox.data).toHaveLength(0);

    const requests = await messageModel.getMessageRequests(recipient.user_id);
    expect(requests.data).toHaveLength(1);
    expect(requests.data[0]).toMatchObject({
      conversationKey: msg.conversationKey,
      inboxStatus: 'request',
      unreadCount: 1,
    });

    // Previewing emits no read receipt.
    const preview = await messageModel.getConversationHistory(
      recipient.user_id,
      msg.conversationKey,
    );
    expect(preview.data[0].isRead).toBe(false);
    expect(preview.data[0].readAt).toBeNull();

    const accepted = await messageModel.acceptMessageRequest(recipient.user_id, sender.user_id);
    expect(accepted).toEqual({
      conversationKey: msg.conversationKey,
      inboxStatus: 'inbox',
    });

    expect((await messageModel.getMessageRequests(recipient.user_id)).data).toHaveLength(0);
    const promotedInbox = await messageModel.getConversations(recipient.user_id);
    expect(promotedInbox.data).toHaveLength(1);
    expect(promotedInbox.data[0]).toMatchObject({
      inboxStatus: 'inbox',
      unreadCount: 0,
    });

    const msgRow = await queryOne<{ is_read: boolean; read_at: Date | null }>(
      'SELECT is_read, read_at FROM messages WHERE message_id = $1',
      [msg.id],
    );
    expect(msgRow?.is_read).toBe(true);
    expect(msgRow?.read_at).toBeInstanceOf(Date);

    // Accepting again when no request is pending throws 404.
    await expect(
      messageModel.acceptMessageRequest(recipient.user_id, sender.user_id),
    ).rejects.toBeInstanceOf(AppError);
    await expect(
      messageModel.acceptMessageRequest(recipient.user_id, sender.user_id),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('declining soft-deletes incoming messages without marking read, is idempotent, and keeps request routing', async () => {
    const [sender, recipient, unrelated] = await createUsers(3);

    const msg = await messageModel.sendMessage({
      senderId: sender.user_id,
      recipientId: recipient.user_id,
      content: 'Unwanted request',
    });

    const declined = await messageModel.declineMessageRequest(recipient.user_id, sender.user_id);
    expect(declined).toEqual({
      conversationKey: msg.conversationKey,
      declined: true,
    });

    // Repeating decline keeps request routing intact and remains idempotent.
    expect(await messageModel.declineMessageRequest(recipient.user_id, sender.user_id)).toEqual({
      conversationKey: msg.conversationKey,
      declined: true,
    });

    const msgRow = await queryOne<{
      is_read: boolean;
      read_at: Date | null;
      deleted_by_recipient: boolean;
    }>('SELECT is_read, read_at, deleted_by_recipient FROM messages WHERE message_id = $1', [
      msg.id,
    ]);
    expect(msgRow).toEqual({
      is_read: false,
      read_at: null,
      deleted_by_recipient: true,
    });

    expect((await messageModel.getMessageRequests(recipient.user_id)).data).toHaveLength(0);

    // Declining when no request exists throws 404.
    await expect(
      messageModel.declineMessageRequest(recipient.user_id, unrelated.user_id),
    ).rejects.toMatchObject({ status: 404 });

    // A future non-mutual message still routes to requests.
    const followUp = await messageModel.sendMessage({
      senderId: sender.user_id,
      recipientId: recipient.user_id,
      content: 'Second attempt',
    });
    const requestsAfter = await messageModel.getMessageRequests(recipient.user_id);
    expect(requestsAfter.data).toHaveLength(1);
    expect(requestsAfter.data[0].lastMessage.id).toBe(followUp.id);
    expect(requestsAfter.data[0].unreadCount).toBe(1);
  });
});
