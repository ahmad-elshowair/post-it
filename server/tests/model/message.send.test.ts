import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import MessageModel from '../../src/models/message.js';
import { buildConversationKey } from '../../src/types/message.js';
import { AppError } from '../../src/utilities/appError.js';
import { queryOne, useTestDatabase } from '../helpers/db.js';
import { createBlock, createUsers } from '../helpers/fixtures.js';

// ───── MESSAGE MODEL: SEND ──────────────────────────────

useTestDatabase();

const messageModel = new MessageModel();

const expectAppError = async (fn: () => Promise<unknown>, status: number): Promise<AppError> => {
  try {
    await fn();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).status).toBe(status);
    return error as AppError;
  }
  throw new Error(`Expected AppError ${status}`);
};

describe('MessageModel.sendMessage', () => {
  it('persists a message with canonical conversationKey, imageUrl, and hydrated linkPreview', async () => {
    const [sender, recipient, outsider] = await createUsers(3);
    const linkPreviewId = randomUUID();
    await queryOne(
      `INSERT INTO link_previews (link_preview_id, url, title, description, site_name, thumbnail_url)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        linkPreviewId,
        'https://example.com/article',
        'Example Article',
        'Summary',
        'Example',
        'https://example.com/thumb.png',
      ],
    );

    const imageUrl = '/api/messages/media/attachments/photo.jpg';
    const message = await messageModel.sendMessage({
      senderId: sender.user_id,
      recipientId: recipient.user_id,
      content: 'Check this out',
      imageUrl,
      linkPreviewId,
    });

    expect(message).toMatchObject({
      id: expect.any(String),
      conversationKey: buildConversationKey(sender.user_id, recipient.user_id),
      senderId: sender.user_id,
      recipientId: recipient.user_id,
      content: 'Check this out',
      imageUrl,
      isRead: false,
      readAt: null,
      createdAt: expect.any(String),
      linkPreview: {
        id: linkPreviewId,
        url: 'https://example.com/article',
        title: 'Example Article',
        description: 'Summary',
        siteName: 'Example',
        thumbnailUrl: 'https://example.com/thumb.png',
      },
    });

    expect(await messageModel.canAccessAttachment(sender.user_id, imageUrl)).toBe(true);
    expect(await messageModel.canAccessAttachment(recipient.user_id, imageUrl)).toBe(true);
    expect(await messageModel.canAccessAttachment(outsider.user_id, imageUrl)).toBe(false);
  });

  it('rejects self-send with AppError 422', async () => {
    const [user] = await createUsers(1);

    const err = await expectAppError(
      () =>
        messageModel.sendMessage({
          senderId: user.user_id,
          recipientId: user.user_id,
          content: 'Talking to myself',
        }),
      422,
    );
    expect(err.message).toBe('Cannot send a message to yourself');
  });

  it('rejects unknown recipient with AppError 404', async () => {
    const [sender] = await createUsers(1);

    await expectAppError(
      () =>
        messageModel.sendMessage({
          senderId: sender.user_id,
          recipientId: randomUUID(),
          content: 'Into the void',
        }),
      404,
    );
  });

  it.each([
    { label: 'sender blocked recipient', reverse: false },
    { label: 'recipient blocked sender', reverse: true },
  ])('rejects with AppError 403 when $label', async ({ reverse }) => {
    const [sender, recipient] = await createUsers(2);
    await createBlock({
      blocker_id: reverse ? recipient.user_id : sender.user_id,
      blocked_id: reverse ? sender.user_id : recipient.user_id,
    });

    await expectAppError(
      () =>
        messageModel.sendMessage({
          senderId: sender.user_id,
          recipientId: recipient.user_id,
          content: 'Blocked message',
        }),
      403,
    );
  });

  it('surfaces database CHECK constraint 23514 inside transaction as AppError 422', async () => {
    const [sender, recipient] = await createUsers(2);

    const err = await expectAppError(
      () =>
        messageModel.sendMessage({
          senderId: sender.user_id,
          recipientId: recipient.user_id,
          content: '',
        }),
      422,
    );
    expect((err.cause as { code?: string } | undefined)?.code).toBe('23514');

    // Direct self-insert also fails the DB chk_messages_no_self constraint with SQLSTATE 23514.
    const selfDbErr = await queryOne(
      `INSERT INTO messages (conversation_key, sender_id, recipient_id, content)
       VALUES ($1, $2, $2, 'self')`,
      [buildConversationKey(sender.user_id, sender.user_id), sender.user_id],
    ).catch((error: unknown) => error as { code?: string });
    expect(selfDbErr).toMatchObject({ code: '23514' });
  });
});
