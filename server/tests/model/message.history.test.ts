import { describe, expect, it } from 'vitest';
import MessageModel from '../../src/models/message.js';
import { buildConversationKey } from '../../src/types/message.js';
import { AppError } from '../../src/utilities/appError.js';
import { useTestDatabase } from '../helpers/db.js';
import { createConversationState, createMessage, createUsers } from '../helpers/fixtures.js';

// ───── MESSAGE MODEL: HISTORY & MICROSECOND PAGINATION ──────────────────────────────

useTestDatabase();

const messageModel = new MessageModel();

describe('MessageModel.getConversationHistory', () => {
  it('paginates oldest-first across microsecond-precision ties straddling a page boundary', async () => {
    const [alice, bob] = await createUsers(2);
    const conversationKey = buildConversationKey(alice.user_id, bob.user_id);

    // Deterministic UUIDs guarantee m2 < m3 when both share the exact microsecond .123456Z.
    const m1 = await createMessage({
      message_id: '00000000-0000-4000-8000-000000000001',
      conversation_key: conversationKey,
      sender_id: alice.user_id,
      recipient_id: bob.user_id,
      content: 'm1 oldest',
      created_at: '2026-01-01T12:00:00.123455Z',
    });
    const m2 = await createMessage({
      message_id: '00000000-0000-4000-8000-000000000002',
      conversation_key: conversationKey,
      sender_id: bob.user_id,
      recipient_id: alice.user_id,
      content: 'm2 tie lower id',
      created_at: '2026-01-01T12:00:00.123456Z',
    });
    const m3 = await createMessage({
      message_id: '00000000-0000-4000-8000-000000000003',
      conversation_key: conversationKey,
      sender_id: alice.user_id,
      recipient_id: bob.user_id,
      content: 'm3 tie higher id',
      created_at: '2026-01-01T12:00:00.123456Z',
    });
    const m4 = await createMessage({
      message_id: '00000000-0000-4000-8000-000000000004',
      conversation_key: conversationKey,
      sender_id: bob.user_id,
      recipient_id: alice.user_id,
      content: 'm4 newest',
      created_at: '2026-01-01T12:00:00.123457Z',
    });

    await createConversationState({
      user_id: alice.user_id,
      other_user_id: bob.user_id,
      conversation_key: conversationKey,
      inbox_status: 'inbox',
      last_visible_message_id: m4.message_id,
      last_visible_message_at: '2026-01-01T12:00:00.123457Z',
    });

    // Latest page (oldest-first): [m3, m4], leaving m2 (.123456Z) on the other side of the boundary.
    const latestPage = await messageModel.getConversationHistory(alice.user_id, conversationKey, {
      limit: 2,
    });
    expect(latestPage.pagination.hasMore).toBe(true);
    expect(latestPage.data.map((m) => m.id)).toEqual([m3.message_id, m4.message_id]);

    // Walk backward into older messages: [m1, m2].
    const olderPage = await messageModel.getConversationHistory(alice.user_id, conversationKey, {
      limit: 2,
      cursor: latestPage.pagination.nextCursor,
      direction: 'next',
    });
    expect(olderPage.pagination.hasMore).toBe(false);
    expect(olderPage.data.map((m) => m.id)).toEqual([m1.message_id, m2.message_id]);

    // Walk forward back toward newer messages from olderPage.previousCursor: [m3, m4].
    const newerPage = await messageModel.getConversationHistory(alice.user_id, conversationKey, {
      limit: 2,
      cursor: olderPage.pagination.previousCursor,
      direction: 'previous',
    });
    expect(newerPage.pagination.hasMore).toBe(false);
    expect(newerPage.data.map((m) => m.id)).toEqual([m3.message_id, m4.message_id]);

    const seen = [...olderPage.data, ...latestPage.data].map((m) => m.id);
    expect(seen).toEqual([m1.message_id, m2.message_id, m3.message_id, m4.message_id]);
  });

  it('rejects a non-party caller with AppError 403', async () => {
    const [alice, bob, outsider] = await createUsers(3);
    const conversationKey = buildConversationKey(alice.user_id, bob.user_id);

    let caught: unknown;
    try {
      await messageModel.getConversationHistory(outsider.user_id, conversationKey);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(AppError);
    expect((caught as AppError).status).toBe(403);
  });

  it('rejects a malformed composite cursor with AppError 400', async () => {
    const [alice, bob] = await createUsers(2);
    const conversationKey = buildConversationKey(alice.user_id, bob.user_id);

    let caught: unknown;
    try {
      await messageModel.getConversationHistory(alice.user_id, conversationKey, {
        cursor: 'bad-cursor',
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(AppError);
    expect((caught as AppError).status).toBe(400);
    expect((caught as AppError).message).toBe('Invalid pagination cursor');
  });
});
