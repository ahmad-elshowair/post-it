import { describe, expect, it } from 'vitest';
import { user_model } from '../../src/controllers/factory.js';
import MessageModel from '../../src/models/message.js';
import { DELETED_USER_DISPLAY_NAME, buildConversationKey } from '../../src/types/message.js';
import { useTestDatabase } from '../helpers/db.js';
import { createFollow, createUsers } from '../helpers/fixtures.js';

// ───── MESSAGE MODEL: DELETED PARTICIPANT VISIBILITY ──────────────────────────────

useTestDatabase();

const messageModel = new MessageModel();

describe('MessageModel visibility after participant account deletion', () => {
  it('preserves conversation and message history under [deleted user] when a participant is deleted', async () => {
    const [survivor, departed] = await createUsers(2);
    await createFollow({ user_id_following: survivor.user_id, user_id_followed: departed.user_id });
    await createFollow({ user_id_following: departed.user_id, user_id_followed: survivor.user_id });

    const sentByDeparted = await messageModel.sendMessage({
      senderId: departed.user_id,
      recipientId: survivor.user_id,
      content: 'From departed user',
    });
    const sentBySurvivor = await messageModel.sendMessage({
      senderId: survivor.user_id,
      recipientId: departed.user_id,
      content: 'Reply from survivor',
    });

    await user_model.delete(departed.user_id);

    const inbox = await messageModel.getConversations(survivor.user_id);
    expect(inbox.data).toHaveLength(1);
    expect(inbox.data[0]).toMatchObject({
      conversationKey: buildConversationKey(survivor.user_id, departed.user_id),
      otherParticipant: {
        userId: null,
        userName: DELETED_USER_DISPLAY_NAME,
        firstName: null,
        lastName: null,
        picture: null,
        isDeleted: true,
      },
      lastMessage: {
        id: sentBySurvivor.id,
        senderId: survivor.user_id,
        contentPreview: 'Reply from survivor',
      },
    });

    const history = await messageModel.getConversationHistory(
      survivor.user_id,
      sentByDeparted.conversationKey,
    );
    expect(history.data).toHaveLength(2);
    expect(history.data[0]).toMatchObject({
      id: sentByDeparted.id,
      senderId: null,
      recipientId: survivor.user_id,
      content: 'From departed user',
    });
    expect(history.data[1]).toMatchObject({
      id: sentBySurvivor.id,
      senderId: survivor.user_id,
      recipientId: null,
      content: 'Reply from survivor',
    });

    // Survivor can still soft-delete messages after peer deletion without NULL-comparison bugs.
    expect(await messageModel.softDeleteMessage(survivor.user_id, sentByDeparted.id)).toEqual({
      messageId: sentByDeparted.id,
      deleted: true,
    });
    const afterDelete = await messageModel.getConversationHistory(
      survivor.user_id,
      sentByDeparted.conversationKey,
    );
    expect(afterDelete.data.map((m) => m.id)).toEqual([sentBySurvivor.id]);
  });
});
