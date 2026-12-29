import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import app from '../../src/app.js';
import pool from '../../src/database/pool.js';
import MessageModel from '../../src/models/message.js';
import { buildConversationKey } from '../../src/types/message.js';
import { encodeCompositeCursor } from '../../src/utilities/messageCursor.js';
import { apiClient, standardError } from '../helpers/api.js';
import { queryOne, queryRows, useTestDatabase } from '../helpers/db.js';
import { linkPreviewFake } from '../helpers/fakes/linkPreview.js';
import { createFollow, createUsers } from '../helpers/fixtures.js';

// ───── DIRECT MESSAGES API ──────────────────────────────

useTestDatabase();

const messageModel = new MessageModel();

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

const getMediaDir = (): string => {
  const dir = process.env.DM_STORAGE_DIR;
  if (!dir) {
    throw new Error('DM_STORAGE_DIR must be set by tests/helpers/setup.ts');
  }
  return dir;
};

const listStoredAttachments = async (): Promise<string[]> =>
  fsp.readdir(path.join(getMediaDir(), 'attachments')).catch(() => []);

const makeMutualUsers = async () => {
  const [alice, bob] = await createUsers(2);
  await createFollow({ user_id_following: alice.user_id, user_id_followed: bob.user_id });
  await createFollow({ user_id_following: bob.user_id, user_id_followed: alice.user_id });
  return [alice, bob] as const;
};

const insertLinkPreview = async (url: string): Promise<string> => {
  const id = randomUUID();
  await queryOne(
    `INSERT INTO link_previews (link_preview_id, url, title, description, site_name, thumbnail_url)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, url, 'Cached Title', 'Cached Summary', 'Example', null],
  );
  return id;
};

// Empty the per-run media folder between tests so files from one test never leak to the next.
afterEach(async () => {
  const mediaDir = getMediaDir();
  const entries = await fsp.readdir(mediaDir).catch(() => []);
  await Promise.all(
    entries.map((entry) => fsp.rm(path.join(mediaDir, entry), { recursive: true, force: true })),
  );
});

describe('POST /api/messages/:recipientId', () => {
  it('returns 201 with a TMessage envelope and trims message content', async () => {
    const [sender, recipient] = await createUsers(2);

    const response = await apiClient(app, sender.user_id)
      .post(`/api/messages/${recipient.user_id}`)
      .send({ content: '  Hello there  ' });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      success: true,
      data: {
        id: expect.any(String),
        conversationKey: buildConversationKey(sender.user_id, recipient.user_id),
        senderId: sender.user_id,
        recipientId: recipient.user_id,
        content: 'Hello there',
        imageUrl: null,
        linkPreview: null,
        isRead: false,
        readAt: null,
        createdAt: expect.any(String),
      },
    });
  });

  it('persists a valid multipart image inside DM_STORAGE_DIR only', async () => {
    const [sender, recipient] = await createUsers(2);

    const response = await apiClient(app, sender.user_id)
      .post(`/api/messages/${recipient.user_id}`)
      .field('content', 'Image payload')
      .attach('image', TINY_PNG, { filename: 'tiny.png', contentType: 'image/png' });

    expect(response.status).toBe(201);
    expect(response.body.data.imageUrl).toMatch(
      /^\/api\/messages\/media\/attachments\/[0-9a-f-]+\.png$/,
    );

    const filename = path.basename(response.body.data.imageUrl);
    const stored = await listStoredAttachments();
    expect(stored).toEqual([filename]);
    const bytes = await fsp.readFile(path.join(getMediaDir(), 'attachments', filename));
    expect(Buffer.compare(bytes, TINY_PNG)).toBe(0);
  });

  it('delegates URL unfurling to linkPreviewFake without outbound requests and hydrates cached previews', async () => {
    const [sender, recipient] = await createUsers(2);
    const client = apiClient(app, sender.user_id);

    const missResponse = await client
      .post(`/api/messages/${recipient.user_id}`)
      .send({ content: 'See https://example.com/post?utm_source=news&b=2&a=1#section!' });

    expect(missResponse.status).toBe(201);
    expect(linkPreviewFake.enqueueUnfurl).toHaveBeenCalledTimes(1);
    expect(linkPreviewFake.enqueueUnfurl).toHaveBeenCalledWith(
      'https://example.com/post?a=1&b=2',
      missResponse.body.data.id,
    );

    const cachedUrl = 'https://example.com/cached';
    const previewId = await insertLinkPreview(cachedUrl);
    const previewObj = {
      id: previewId,
      url: cachedUrl,
      title: 'Cached Title',
      description: 'Cached Summary',
      siteName: 'Example',
      thumbnailUrl: null,
    };

    linkPreviewFake.enqueueUnfurl.mockClear();
    linkPreviewFake.findCachedPreview.mockResolvedValueOnce({
      preview: previewObj,
      isStale: false,
    });
    const freshResponse = await client
      .post(`/api/messages/${recipient.user_id}`)
      .send({ content: `Read ${cachedUrl}` });

    expect(freshResponse.status).toBe(201);
    expect(freshResponse.body.data.linkPreview).toEqual(previewObj);
    expect(linkPreviewFake.enqueueUnfurl).not.toHaveBeenCalled();

    linkPreviewFake.findCachedPreview.mockResolvedValueOnce({
      preview: previewObj,
      isStale: true,
    });
    const staleResponse = await client
      .post(`/api/messages/${recipient.user_id}`)
      .send({ content: `Revisit ${cachedUrl}` });

    expect(staleResponse.status).toBe(201);
    expect(staleResponse.body.data.linkPreview).toEqual(previewObj);
    expect(linkPreviewFake.enqueueUnfurl).toHaveBeenCalledWith(cachedUrl);

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      linkPreviewFake.findCachedPreview.mockRejectedValueOnce(new Error('cache unavailable'));
      const fallbackResponse = await client
        .post(`/api/messages/${recipient.user_id}`)
        .send({ content: `Fallback ${cachedUrl}` });

      expect(fallbackResponse.status).toBe(201);
      expect(warnSpy).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it.each([
    { label: 'empty content', content: '' },
    { label: 'whitespace-only content', content: '   \t\n  ' },
    { label: '2001 characters', content: 'a'.repeat(2001) },
  ])('returns 422 and stores nothing for $label', async ({ content }) => {
    const [sender, recipient] = await createUsers(2);

    const response = await apiClient(app, sender.user_id)
      .post(`/api/messages/${recipient.user_id}`)
      .send({ content });

    expect(response.status).toBe(422);
    expect(response.body).toMatchObject({
      success: false,
      message: 'validation error',
      errors: expect.any(Array),
    });
    expect(await queryRows('SELECT message_id FROM messages')).toHaveLength(0);
  });

  it('returns 422 without storing a message on self-send', async () => {
    const [user] = await createUsers(1);

    const response = await apiClient(app, user.user_id)
      .post(`/api/messages/${user.user_id}`)
      .send({ content: 'Self DM' });

    expect(response.status).toBe(422);
    expect(response.body).toMatchObject({
      success: false,
      status: 422,
      message: expect.any(String),
    });
    expect(await queryRows('SELECT message_id FROM messages')).toHaveLength(0);
  });

  it('returns 400 when recipientId is not a valid UUID', async () => {
    const [sender] = await createUsers(1);

    const response = await apiClient(app, sender.user_id)
      .post('/api/messages/not-a-uuid')
      .send({ content: 'Hello' });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      success: false,
      message: 'validation error',
      errors: expect.any(Array),
    });
  });

  it('returns 404 for unknown recipient and cleans up any newly uploaded attachment', async () => {
    const [sender] = await createUsers(1);

    const textResponse = await apiClient(app, sender.user_id)
      .post(`/api/messages/${randomUUID()}`)
      .send({ content: 'Missing peer' });

    expect(textResponse.status).toBe(404);
    expect(textResponse.body).toMatchObject({
      success: false,
      status: 404,
      message: expect.any(String),
    });

    const uploadResponse = await apiClient(app, sender.user_id)
      .post(`/api/messages/${randomUUID()}`)
      .field('content', 'Orphan prevention')
      .attach('image', TINY_PNG, { filename: 'tiny.png', contentType: 'image/png' });

    expect(uploadResponse.status).toBe(404);
    expect(await listStoredAttachments()).toEqual([]);
  });

  it('returns 401 when credentials are missing', async () => {
    const [recipient] = await createUsers(1);

    const response = await apiClient(app)
      .post(`/api/messages/${recipient.user_id}`)
      .send({ content: 'No auth' });

    expect(response.status).toBe(401);
    expect(response.body).toMatchObject({
      message: expect.any(String),
      error: expect.any(String),
    });
  });

  it('returns 403 with a generic message when blocked in either direction', async () => {
    const [alice, bob] = await createUsers(2);
    await apiClient(app, alice.user_id).post(`/api/messages/blocks/${bob.user_id}`);

    const fromBlocker = await apiClient(app, alice.user_id)
      .post(`/api/messages/${bob.user_id}`)
      .send({ content: 'From blocker' });
    const fromBlocked = await apiClient(app, bob.user_id)
      .post(`/api/messages/${alice.user_id}`)
      .send({ content: 'From blocked' });

    for (const response of [fromBlocker, fromBlocked]) {
      expect(response.status).toBe(403);
      expect(response.body).toMatchObject({
        success: false,
        status: 403,
        message: expect.any(String),
      });
      expect(String(response.body.message)).not.toMatch(/block/i);
    }
    expect(await queryRows('SELECT message_id FROM messages')).toHaveLength(0);
  });

  it('returns 413 for an image over 5 MB without storing a row or writing to disk', async () => {
    const [sender, recipient] = await createUsers(2);
    const oversized = Buffer.alloc(5 * 1024 * 1024 + 1, 0x41);

    const response = await apiClient(app, sender.user_id)
      .post(`/api/messages/${recipient.user_id}`)
      .field('content', 'Too large')
      .attach('image', oversized, { filename: 'big.png', contentType: 'image/png' });

    expect(response.status).toBe(413);
    expect(response.body).toMatchObject({
      success: false,
      message: 'Image exceeds 5MB size limit',
    });
    expect(await queryRows('SELECT message_id FROM messages')).toHaveLength(0);
    expect(await listStoredAttachments()).toEqual([]);
  });

  it('returns 400 for a spoofed image without storing a row or writing to disk', async () => {
    const [sender, recipient] = await createUsers(2);
    const spoofed = Buffer.from('not actually a png file');

    const response = await apiClient(app, sender.user_id)
      .post(`/api/messages/${recipient.user_id}`)
      .field('content', 'Spoofed upload')
      .attach('image', spoofed, { filename: 'fake.png', contentType: 'image/png' });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      success: false,
      message: 'Invalid image format. Only JPEG, PNG, and WebP are allowed',
    });
    expect(await queryRows('SELECT message_id FROM messages')).toHaveLength(0);
    expect(await listStoredAttachments()).toEqual([]);
  });

  it('returns 400 for a GIF, which the general upload admits and a Direct Message does not', async () => {
    const [sender, recipient] = await createUsers(2);
    const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

    const response = await apiClient(app, sender.user_id)
      .post(`/api/messages/${recipient.user_id}`)
      .field('content', 'Animated')
      .attach('image', gif, { filename: 'tiny.gif', contentType: 'image/gif' });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      success: false,
      message: 'Invalid image format. Only JPEG, PNG, and WebP are allowed',
    });
    expect(await queryRows('SELECT message_id FROM messages')).toHaveLength(0);
    expect(await listStoredAttachments()).toEqual([]);
  });
});

describe('DM inbox, requests, history, and blocks queries', () => {
  it('orders and paginates inbox, requests, and history, and denies non-party history access', async () => {
    const [alice, bob] = await makeMutualUsers();
    const [stranger, outsider] = await createUsers(2);

    const m1 = await messageModel.sendMessage({
      senderId: alice.user_id,
      recipientId: bob.user_id,
      content: 'First',
    });
    const m2 = await messageModel.sendMessage({
      senderId: alice.user_id,
      recipientId: bob.user_id,
      content: 'Second',
    });
    const m3 = await messageModel.sendMessage({
      senderId: alice.user_id,
      recipientId: bob.user_id,
      content: 'Third',
    });
    await messageModel.sendMessage({
      senderId: stranger.user_id,
      recipientId: bob.user_id,
      content: 'Request preview',
    });

    const bobClient = apiClient(app, bob.user_id);

    const inbox = await bobClient.get('/api/messages/conversations').query({ limit: 1 });
    expect(inbox.status).toBe(200);
    expect(inbox.body.data).toHaveLength(1);
    expect(inbox.body.data[0].otherParticipant.userId).toBe(alice.user_id);
    expect(inbox.body.pagination.hasMore).toBe(false);

    const requests = await bobClient.get('/api/messages/requests').query({ limit: 1 });
    expect(requests.status).toBe(200);
    expect(requests.body.data).toHaveLength(1);
    expect(requests.body.data[0].otherParticipant.userId).toBe(stranger.user_id);

    const page1 = await bobClient.get(`/api/messages/${alice.user_id}`).query({ limit: 2 });
    expect(page1.status).toBe(200);
    expect(page1.body.data.map((m: { id: string }) => m.id)).toEqual([m2.id, m3.id]);
    expect(page1.body.pagination.hasMore).toBe(true);

    const page2 = await bobClient.get(`/api/messages/${alice.user_id}`).query({
      limit: 2,
      cursor: page1.body.pagination.nextCursor,
    });
    expect(page2.status).toBe(200);
    expect(page2.body.data.map((m: { id: string }) => m.id)).toEqual([m1.id]);

    const conversationKey = buildConversationKey(alice.user_id, bob.user_id);
    const byKey = await bobClient.get(`/api/messages/conversations/${conversationKey}`).query({
      limit: 2,
      cursor: page2.body.pagination.previousCursor,
      direction: 'previous',
    });
    expect(byKey.status).toBe(200);
    expect(byKey.body.data.map((m: { id: string }) => m.id)).toEqual([m2.id, m3.id]);

    const denied = await apiClient(app, outsider.user_id).get(
      `/api/messages/conversations/${conversationKey}`,
    );
    expect(denied.status).toBe(403);
    expect(denied.body).toMatchObject({ success: false, status: 403, message: expect.any(String) });
  });

  it.each([
    {
      label: 'conversations',
      pathBuilder: (_peerId: string, _key: string) => '/api/messages/conversations',
    },
    { label: 'requests', pathBuilder: (_peerId: string, _key: string) => '/api/messages/requests' },
    {
      label: 'conversation by key',
      pathBuilder: (_peerId: string, key: string) => `/api/messages/conversations/${key}`,
    },
    {
      label: 'conversation by user',
      pathBuilder: (peerId: string, _key: string) => `/api/messages/${peerId}`,
    },
    { label: 'blocks', pathBuilder: (_peerId: string, _key: string) => '/api/messages/blocks' },
  ])('returns 400 on malformed cursor for $label', async ({ pathBuilder }) => {
    const [alice, bob] = await createUsers(2);
    const key = buildConversationKey(alice.user_id, bob.user_id);

    const response = await apiClient(app, alice.user_id)
      .get(pathBuilder(bob.user_id, key))
      .query({ cursor: 'not-a-valid-cursor' });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      success: false,
      status: 400,
      message: 'Invalid pagination cursor',
    });
  });

  const cursorEndpoints = [
    {
      label: 'conversations',
      path: (_peerId: string, _key: string) => '/api/messages/conversations',
    },
    { label: 'requests', path: (_peerId: string, _key: string) => '/api/messages/requests' },
    {
      label: 'conversation by key',
      path: (_peerId: string, key: string) => `/api/messages/conversations/${key}`,
    },
    {
      label: 'conversation by user',
      path: (peerId: string, _key: string) => `/api/messages/${peerId}`,
    },
    { label: 'blocks', path: (_peerId: string, _key: string) => '/api/messages/blocks' },
  ];
  const keyedList = new Set(['conversations', 'requests']);
  const ts = '2026-01-01T12:34:56.123456Z';
  const malformedFor = (label: string) =>
    keyedList.has(label)
      ? [
          {
            kind: 'a single UUID where a conversation key is expected',
            cursor: encodeCompositeCursor(ts, randomUUID()),
          },
          {
            kind: 'a ts of a bare year',
            cursor: encodeCompositeCursor('2024', `${randomUUID()}:${randomUUID()}`),
          },
        ]
      : [
          {
            kind: 'a conversation key where a UUID is expected',
            cursor: encodeCompositeCursor(ts, `${randomUUID()}:${randomUUID()}`),
          },
          { kind: 'an id that is not a UUID', cursor: encodeCompositeCursor(ts, 'not-a-uuid') },
          { kind: 'a ts of a bare year', cursor: encodeCompositeCursor('2024', randomUUID()) },
        ];

  it.each(
    cursorEndpoints.flatMap((endpoint) =>
      malformedFor(endpoint.label).map((malformed) => ({ ...endpoint, ...malformed })),
    ),
  )('returns 400 without querying the database for $kind on $label', async ({ path, cursor }) => {
    const [alice, bob] = await createUsers(2);
    const key = buildConversationKey(alice.user_id, bob.user_id);
    const connectSpy = vi.spyOn(pool, 'connect');
    const querySpy = vi.spyOn(pool, 'query');

    try {
      const response = await apiClient(app, alice.user_id)
        .get(path(bob.user_id, key))
        .query({ cursor });

      expect(response.status).toBe(400);
      expect(response.body).toEqual(standardError(400, 'Invalid pagination cursor'));
      expect(connectSpy).not.toHaveBeenCalled();
      expect(querySpy).not.toHaveBeenCalled();
    } finally {
      connectSpy.mockRestore();
      querySpy.mockRestore();
    }
  });

  it('pages the conversation list and the request list by a cursor that carries a conversation key', async () => {
    const [alice, bob] = await makeMutualUsers();
    const [charlie, dana] = await createUsers(2);
    await createFollow({ user_id_following: charlie.user_id, user_id_followed: bob.user_id });
    await createFollow({ user_id_following: bob.user_id, user_id_followed: charlie.user_id });
    const otherUserId = (response: {
      body: { data: { otherParticipant: { userId: string } }[] };
    }) => response.body.data.map((entry) => entry.otherParticipant.userId);
    await messageModel.sendMessage({
      senderId: alice.user_id,
      recipientId: bob.user_id,
      content: 'Inbox 1',
    });
    await messageModel.sendMessage({
      senderId: charlie.user_id,
      recipientId: bob.user_id,
      content: 'Inbox 2',
    });
    await messageModel.sendMessage({
      senderId: dana.user_id,
      recipientId: bob.user_id,
      content: 'Request',
    });
    const bobClient = apiClient(app, bob.user_id);

    const inbox = await bobClient.get('/api/messages/conversations').query({ limit: 1 });
    expect(inbox.status).toBe(200);
    expect(inbox.body.pagination.hasMore).toBe(true);
    expect(otherUserId(inbox)).toEqual([charlie.user_id]);

    const inboxPage2 = await bobClient.get('/api/messages/conversations').query({
      limit: 1,
      cursor: inbox.body.pagination.nextCursor,
    });
    expect(inboxPage2.status).toBe(200);
    expect(inboxPage2.body.pagination.hasMore).toBe(false);
    expect(otherUserId(inboxPage2)).toEqual([alice.user_id]);

    const requests = await bobClient.get('/api/messages/requests').query({ limit: 1 });
    expect(requests.status).toBe(200);
    expect(otherUserId(requests)).toEqual([dana.user_id]);
  });
});

describe('PATCH /api/messages read receipts and DELETE soft delete', () => {
  it('marks messages read idempotently and rejects sender, non-party, missing, and pending-request reads', async () => {
    const [alice, bob] = await makeMutualUsers();
    const [stranger, outsider] = await createUsers(2);

    const m1 = await messageModel.sendMessage({
      senderId: alice.user_id,
      recipientId: bob.user_id,
      content: 'One',
    });
    const m2 = await messageModel.sendMessage({
      senderId: alice.user_id,
      recipientId: bob.user_id,
      content: 'Two',
    });
    const pending = await messageModel.sendMessage({
      senderId: stranger.user_id,
      recipientId: bob.user_id,
      content: 'Pending',
    });

    const senderRead = await apiClient(app, alice.user_id).patch(`/api/messages/${m1.id}/read`);
    expect(senderRead.status).toBe(403);

    const outsiderRead = await apiClient(app, outsider.user_id).patch(
      `/api/messages/${m1.id}/read`,
    );
    expect(outsiderRead.status).toBe(403);

    const bobClient = apiClient(app, bob.user_id);
    expect((await bobClient.patch(`/api/messages/read/${stranger.user_id}`)).status).toBe(403);
    expect((await bobClient.patch(`/api/messages/${pending.id}/read`)).status).toBe(403);

    const pendingRow = await queryOne<{ is_read: boolean }>(
      'SELECT is_read FROM messages WHERE message_id = $1',
      [pending.id],
    );
    expect(pendingRow?.is_read).toBe(false);

    const singleRead1 = await bobClient.patch(`/api/messages/${m1.id}/read`);
    const singleRead2 = await bobClient.patch(`/api/messages/${m1.id}/read`);
    expect(singleRead1.status).toBe(200);
    expect(singleRead2.status).toBe(200);
    expect(singleRead1.body).toMatchObject({
      success: true,
      data: { messageId: m1.id, isRead: true, readAt: expect.any(String) },
    });
    expect(singleRead2.body.data.readAt).toBe(singleRead1.body.data.readAt);

    const convoRead1 = await bobClient.patch(`/api/messages/read/${alice.user_id}`);
    const convoRead2 = await bobClient.patch(`/api/messages/read/${alice.user_id}`);
    expect(convoRead1.status).toBe(200);
    expect(convoRead1.body).toMatchObject({
      success: true,
      data: { markedCount: 1, readAt: expect.any(String) },
    });
    expect(convoRead2.status).toBe(200);
    expect(convoRead2.body.data.markedCount).toBe(0);

    const row2 = await queryOne<{ is_read: boolean }>(
      'SELECT is_read FROM messages WHERE message_id = $1',
      [m2.id],
    );
    expect(row2?.is_read).toBe(true);

    const missingRead = await bobClient.patch(`/api/messages/${randomUUID()}/read`);
    expect(missingRead.status).toBe(404);
  });

  it('soft-deletes idempotently and returns 403 for a non-party and 404 when missing', async () => {
    const [alice, bob, outsider] = await createUsers(3);
    const msg = await messageModel.sendMessage({
      senderId: alice.user_id,
      recipientId: bob.user_id,
      content: 'Delete me',
    });

    const outsiderDelete = await apiClient(app, outsider.user_id).delete(`/api/messages/${msg.id}`);
    expect(outsiderDelete.status).toBe(403);

    const aliceClient = apiClient(app, alice.user_id);
    const first = await aliceClient.delete(`/api/messages/${msg.id}`);
    const repeat = await aliceClient.delete(`/api/messages/${msg.id}`);
    expect(first.status).toBe(200);
    expect(repeat.status).toBe(200);
    expect(first.body).toEqual({
      success: true,
      data: { messageId: msg.id, deleted: true },
    });
    expect(repeat.body).toEqual(first.body);

    const missing = await aliceClient.delete(`/api/messages/${randomUUID()}`);
    expect(missing.status).toBe(404);
  });
});

describe('POST /api/messages/requests/:userId accept/decline and blocks endpoints', () => {
  it('accepts or declines pending message requests and returns 404 when none is pending', async () => {
    const [senderA, senderB, recipient] = await createUsers(3);
    await messageModel.sendMessage({
      senderId: senderA.user_id,
      recipientId: recipient.user_id,
      content: 'Accept this',
    });
    await messageModel.sendMessage({
      senderId: senderB.user_id,
      recipientId: recipient.user_id,
      content: 'Decline this',
    });

    const recipientClient = apiClient(app, recipient.user_id);
    const accept = await recipientClient.post(`/api/messages/requests/${senderA.user_id}/accept`);
    expect(accept.status).toBe(200);
    expect(accept.body).toMatchObject({
      success: true,
      data: {
        conversationKey: buildConversationKey(senderA.user_id, recipient.user_id),
        inboxStatus: 'inbox',
      },
    });

    const acceptAgain = await recipientClient.post(
      `/api/messages/requests/${senderA.user_id}/accept`,
    );
    expect(acceptAgain.status).toBe(404);

    const decline = await recipientClient.post(`/api/messages/requests/${senderB.user_id}/decline`);
    expect(decline.status).toBe(200);
    expect(decline.body).toMatchObject({
      success: true,
      data: {
        conversationKey: buildConversationKey(senderB.user_id, recipient.user_id),
        declined: true,
      },
    });

    const declineMissing = await recipientClient.post(
      `/api/messages/requests/${randomUUID()}/decline`,
    );
    expect(declineMissing.status).toBe(404);
  });

  it('idempotently blocks and unblocks users, lists blocks, and enforces 422/404 guards', async () => {
    const [alice, bob] = await createUsers(2);
    const aliceClient = apiClient(app, alice.user_id);

    const selfBlock = await aliceClient.post(`/api/messages/blocks/${alice.user_id}`);
    expect(selfBlock.status).toBe(422);

    const missingBlock = await aliceClient.post(`/api/messages/blocks/${randomUUID()}`);
    expect(missingBlock.status).toBe(404);

    const firstBlock = await aliceClient.post(`/api/messages/blocks/${bob.user_id}`);
    const repeatBlock = await aliceClient.post(`/api/messages/blocks/${bob.user_id}`);
    expect(firstBlock.status).toBe(200);
    expect(repeatBlock.status).toBe(200);
    expect(firstBlock.body).toEqual({
      success: true,
      data: { blockedUserId: bob.user_id, blocked: true },
    });
    expect(
      await queryRows('SELECT blocker_id FROM user_blocks WHERE blocker_id = $1', [alice.user_id]),
    ).toHaveLength(1);

    const list = await aliceClient.get('/api/messages/blocks');
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0].blockedUserId).toBe(bob.user_id);

    const unblock = await aliceClient.delete(`/api/messages/blocks/${bob.user_id}`);
    expect(unblock.status).toBe(200);
    expect(unblock.body).toEqual({
      success: true,
      data: { blockedUserId: bob.user_id, blocked: false },
    });
  });
});

describe('GET /api/messages/media/:namespace/:filename', () => {
  it('streams attachment bytes to participants with security headers and returns 404 for non-participants or missing files', async () => {
    const [sender, recipient, outsider] = await createUsers(3);

    const upload = await apiClient(app, sender.user_id)
      .post(`/api/messages/${recipient.user_id}`)
      .field('content', 'Media check')
      .attach('image', TINY_PNG, { filename: 'tiny.png', contentType: 'image/png' });
    expect(upload.status).toBe(201);
    const mediaPath: string = upload.body.data.imageUrl;

    const senderMedia = await apiClient(app, sender.user_id).get(mediaPath);
    expect(senderMedia.status).toBe(200);
    expect(senderMedia.headers['content-type']).toMatch(/^image\/png/);
    expect(senderMedia.headers['content-length']).toBe(String(TINY_PNG.length));
    expect(senderMedia.headers['cache-control']).toBe('private, max-age=86400, immutable');
    expect(senderMedia.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.compare(senderMedia.body, TINY_PNG)).toBe(0);

    const recipientMedia = await apiClient(app, recipient.user_id).get(mediaPath);
    expect(recipientMedia.status).toBe(200);

    const outsiderMedia = await apiClient(app, outsider.user_id).get(mediaPath);
    expect(outsiderMedia.status).toBe(404);
    expect(outsiderMedia.body).toEqual({ success: false, message: 'Media not found' });

    const unauthMedia = await apiClient(app).get(mediaPath);
    expect(unauthMedia.status).toBe(401);

    const filename = path.basename(mediaPath);
    await fsp.rm(path.join(getMediaDir(), 'attachments', filename));
    const missingDiskMedia = await apiClient(app, sender.user_id).get(mediaPath);
    expect(missingDiskMedia.status).toBe(404);
    expect(missingDiskMedia.body).toEqual({ success: false, message: 'Media not found' });

    const missingPreview = await apiClient(app, sender.user_id).get(
      `/api/messages/media/previews/${randomUUID()}.png`,
    );
    expect(missingPreview.status).toBe(404);
    expect(missingPreview.body).toEqual({ success: false, message: 'Media not found' });
  });

  it('answers 404 to a participant who deleted the message that carried the attachment, and 200 to the other', async () => {
    const [sender, recipient] = await createUsers(2);

    const upload = await apiClient(app, sender.user_id)
      .post(`/api/messages/${recipient.user_id}`)
      .field('content', 'To be deleted')
      .attach('image', TINY_PNG, { filename: 'tiny.png', contentType: 'image/png' });
    const mediaPath: string = upload.body.data.imageUrl;

    const deletion = await apiClient(app, sender.user_id).delete(
      `/api/messages/${upload.body.data.id}`,
    );
    expect(deletion.status).toBe(200);

    const deletedForSender = await apiClient(app, sender.user_id).get(mediaPath);
    expect(deletedForSender.status).toBe(404);
    expect(deletedForSender.body).toEqual({ success: false, message: 'Media not found' });

    const keptForRecipient = await apiClient(app, recipient.user_id).get(mediaPath);
    expect(keptForRecipient.status).toBe(200);
    expect(Buffer.compare(keptForRecipient.body, TINY_PNG)).toBe(0);
  });

  // A preview is shared by every conversation that mentions the same link, and its name cannot be listed.
  it('serves a preview thumbnail to any signed-in user who can name it, and 401 without credentials', async () => {
    const [, , outsider] = await createUsers(3);
    const previewName = `${randomUUID()}.png`;
    await fsp.mkdir(path.join(getMediaDir(), 'previews'), { recursive: true });
    await fsp.writeFile(path.join(getMediaDir(), 'previews', previewName), TINY_PNG);
    const previewPath = `/api/messages/media/previews/${previewName}`;

    const response = await apiClient(app, outsider.user_id).get(previewPath);

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toMatch(/^image\/png/);
    expect(response.headers['content-length']).toBe(String(TINY_PNG.length));
    expect(response.headers['cache-control']).toBe('private, max-age=86400, immutable');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.compare(response.body, TINY_PNG)).toBe(0);

    const unauthenticated = await apiClient(app).get(previewPath);
    expect(unauthenticated.status).toBe(401);
  });

  it.each([
    {
      label: 'a path that climbs out of the attachments namespace',
      servedPath: (): string =>
        `/api/messages/media/attachments/..%2f..%2fpreviews%2f${randomUUID()}.png`,
    },
    {
      label: 'a path that climbs out of the previews namespace',
      servedPath: (): string =>
        `/api/messages/media/previews/..%2fattachments%2f${randomUUID()}.png`,
    },
    {
      label: 'a file name that is not a UUID',
      servedPath: (): string => '/api/messages/media/attachments/not-a-uuid.png',
    },
    {
      label: 'an extension the namespace never stores',
      servedPath: (): string => `/api/messages/media/attachments/${randomUUID()}.gif`,
    },
    {
      label: 'a namespace that does not exist',
      servedPath: (): string => `/api/messages/media/other/${randomUUID()}.png`,
    },
  ])('answers 400, and never 200, to $label', async ({ servedPath }) => {
    const [user] = await createUsers(1);

    const response = await apiClient(app, user.user_id).get(servedPath());

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ success: false });
  });
});
