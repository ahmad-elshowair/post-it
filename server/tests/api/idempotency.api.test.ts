import { randomUUID } from 'node:crypto';
import cookieParser from 'cookie-parser';
import express from 'express';
import { describe, expect, it } from 'vitest';
import app from '../../src/app.js';
import authorizeUser from '../../src/middlewares/auth.js';
import { idempotency } from '../../src/middlewares/idempotency.js';
import { apiClient } from '../helpers/api.js';
import { queryRows, useTestDatabase } from '../helpers/db.js';
import { redisFake } from '../helpers/fakes/redis.js';
import { createPost, createUsers } from '../helpers/fixtures.js';

// ───── IDEMPOTENCY MIDDLEWARE API ──────────────────────────────

useTestDatabase();

describe('idempotency middleware on POST /api/shares/:post_id', () => {
  it('replays the identical status and body on a duplicate key without creating a second row', async () => {
    const [author, sharer] = await createUsers(2);
    const post = await createPost({ user_id: author.user_id });
    const key = randomUUID();
    const client = apiClient(app, sharer.user_id);

    const first = await client.post(`/api/shares/${post.post_id}`).set('Idempotency-Key', key);
    const replay = await client.post(`/api/shares/${post.post_id}`).set('Idempotency-Key', key);

    expect(first.status).toBe(200);
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual(first.body);

    const rows = await queryRows(
      'SELECT share_id FROM shares WHERE user_id = $1 AND original_post_id = $2',
      [sharer.user_id, post.post_id],
    );
    expect(rows).toHaveLength(1);
  });

  it.each([
    { label: 'non-UUID v4 string', key: 'not-a-uuid-v4' },
    { label: 'UUID v1', key: '6ba7b810-9dad-11d1-80b4-00c04fd430c8' },
    { label: 'key longer than 128 characters', key: `${randomUUID()}-${'a'.repeat(100)}` },
  ])('returns 400 naming the UUID v4 rule for $label', async ({ key }) => {
    const [author, sharer] = await createUsers(2);
    const post = await createPost({ user_id: author.user_id });

    const response = await apiClient(app, sharer.user_id)
      .post(`/api/shares/${post.post_id}`)
      .set('Idempotency-Key', key);

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      success: false,
      status: 400,
      message: expect.stringMatching(/UUID v4/i),
    });
  });

  it('returns 409 when a claim on the key is already held', async () => {
    const [author, sharer] = await createUsers(2);
    const post = await createPost({ user_id: author.user_id });
    const key = randomUUID();

    redisFake.holdKey(
      redisFake.idempotencyKey({
        userId: sharer.user_id,
        method: 'POST',
        routePath: '/api/shares/:post_id',
        key,
      }),
    );

    const response = await apiClient(app, sharer.user_id)
      .post(`/api/shares/${post.post_id}`)
      .set('Idempotency-Key', key);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      success: false,
      status: 409,
      message: expect.any(String),
    });
  });

  it('fails open without caching when isRedisConnected is false', async () => {
    const [author, sharer] = await createUsers(2);
    const post = await createPost({ user_id: author.user_id });
    const key = randomUUID();

    redisFake.setConnected(false);

    const response = await apiClient(app, sharer.user_id)
      .post(`/api/shares/${post.post_id}`)
      .set('Idempotency-Key', key);

    expect(response.status).toBe(200);
    expect(redisFake.entries()).toEqual([]);

    const rows = await queryRows(
      'SELECT share_id FROM shares WHERE user_id = $1 AND original_post_id = $2',
      [sharer.user_id, post.post_id],
    );
    expect(rows).toHaveLength(1);
  });

  it('fails open without caching when Redis commands reject while connected', async () => {
    const [author, sharer] = await createUsers(2);
    const post = await createPost({ user_id: author.user_id });
    const key = randomUUID();

    redisFake.setAvailable(false);

    const response = await apiClient(app, sharer.user_id)
      .post(`/api/shares/${post.post_id}`)
      .set('Idempotency-Key', key);

    expect(response.status).toBe(200);
    expect(redisFake.entries()).toEqual([]);

    const rows = await queryRows(
      'SELECT share_id FROM shares WHERE user_id = $1 AND original_post_id = $2',
      [sharer.user_id, post.post_id],
    );
    expect(rows).toHaveLength(1);
  });

  it('allows 30 rapid requests without returning 429', async () => {
    const users = await createUsers(31);
    const author = users[0];
    const sharers = users.slice(1);
    const post = await createPost({ user_id: author.user_id });

    const statuses: number[] = [];
    for (const sharer of sharers) {
      const res = await apiClient(app, sharer.user_id)
        .post(`/api/shares/${post.post_id}`)
        .set('Idempotency-Key', randomUUID());
      statuses.push(res.status);
    }

    expect(statuses).toHaveLength(30);
    expect(statuses.every((status) => status === 200)).toBe(true);
  });
});

describe('idempotency method guard on a minimal Express app', () => {
  it('skips GET and DELETE without caching and claims only POST', async () => {
    const [user] = await createUsers(1);
    const key = randomUUID();

    const probeApp = express();
    probeApp.use(cookieParser());
    probeApp.use(express.json());
    probeApp.get('/probe', authorizeUser, idempotency, (_req, res) =>
      res.status(200).json({ method: 'GET' }),
    );
    probeApp.post('/probe', authorizeUser, idempotency, (_req, res) =>
      res.status(201).json({ method: 'POST' }),
    );
    probeApp.delete('/probe', authorizeUser, idempotency, (_req, res) =>
      res.status(200).json({ method: 'DELETE' }),
    );

    const client = apiClient(probeApp, user.user_id);

    const getRes = await client.get('/probe').set('Idempotency-Key', key);
    expect(getRes.status).toBe(200);
    expect(getRes.body).toEqual({ method: 'GET' });
    expect(redisFake.entries()).toEqual([]);

    const delRes = await client.delete('/probe').set('Idempotency-Key', key);
    expect(delRes.status).toBe(200);
    expect(delRes.body).toEqual({ method: 'DELETE' });
    expect(redisFake.entries()).toEqual([]);

    const postRes = await client.post('/probe').set('Idempotency-Key', key);
    expect(postRes.status).toBe(201);
    expect(postRes.body).toEqual({ method: 'POST' });
    expect(redisFake.entries()).toHaveLength(1);
  });
});

describe('idempotency replay on POST /api/messages/:recipientId', () => {
  it('returns two identical 201 responses and stores only one message', async () => {
    const [sender, recipient] = await createUsers(2);
    const key = randomUUID();
    const client = apiClient(app, sender.user_id);

    const first = await client
      .post(`/api/messages/${recipient.user_id}`)
      .set('Idempotency-Key', key)
      .send({ content: 'Hello there' });

    const replay = await client
      .post(`/api/messages/${recipient.user_id}`)
      .set('Idempotency-Key', key)
      .send({ content: 'Hello there' });

    expect(first.status).toBe(201);
    expect(replay.status).toBe(201);
    expect(replay.body).toEqual(first.body);

    const rows = await queryRows(
      'SELECT message_id FROM messages WHERE sender_id = $1 AND recipient_id = $2',
      [sender.user_id, recipient.user_id],
    );
    expect(rows).toHaveLength(1);
  });
});
