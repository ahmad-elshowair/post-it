import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import app from '../../src/app.js';
import { apiClient } from '../helpers/api.js';
import { mapWithConcurrentLimit, poolConcurrency } from '../helpers/concurrency.js';
import { queryOne, queryRows, useTestDatabase } from '../helpers/db.js';
import {
  TEST_FINGERPRINT,
  at,
  createPost,
  createShare,
  createUser,
  createUsers,
  mintAccessToken,
} from '../helpers/fixtures.js';

// ───── SHARES API ──────────────────────────────

useTestDatabase();

const getShareCount = async (postId: string): Promise<number> => {
  const row = await queryOne<{ number_of_shares: number }>(
    'SELECT number_of_shares FROM posts WHERE post_id = $1',
    [postId],
  );
  return row?.number_of_shares ?? -1;
};

describe('POST /api/shares/:post_id', () => {
  it('returns 401 with { message, error } when no credentials are sent', async () => {
    const author = await createUser();
    const post = await createPost({ user_id: author.user_id });

    const response = await apiClient(app).post(`/api/shares/${post.post_id}`);

    expect(response.status).toBe(401);
    expect(response.body).toMatchObject({
      message: expect.any(String),
      error: expect.any(String),
    });
  });

  it('returns 403 with { message, error } when credentials are sent without a CSRF header', async () => {
    const [author, sharer] = await createUsers(2);
    const post = await createPost({ user_id: author.user_id });
    const token = mintAccessToken(sharer.user_id);

    const response = await request(app)
      .post(`/api/shares/${post.post_id}`)
      .set('Authorization', `Bearer ${token}`)
      .set('x-fingerprint', TEST_FINGERPRINT)
      .set('Cookie', '__Secure-csrf_token=only-cookie');

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      message: expect.any(String),
      error: expect.any(String),
    });
  });

  it('returns 200 with the created share when authenticated with CSRF', async () => {
    const author = await createUser();
    const sharer = await createUser();
    const post = await createPost({ user_id: author.user_id });

    const response = await apiClient(app, sharer.user_id).post(`/api/shares/${post.post_id}`);

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      success: true,
      data: {
        share_id: expect.any(String),
        user_id: sharer.user_id,
        original_post_id: post.post_id,
        commentary: null,
        created_at: expect.any(String),
      },
    });
  });

  it('returns 200 with already_shared on a duplicate share without adding a row or changing the count', async () => {
    const [author, sharer] = await createUsers(2);
    const post = await createPost({ user_id: author.user_id });
    const client = apiClient(app, sharer.user_id);

    await client.post(`/api/shares/${post.post_id}`);
    const duplicate = await client.post(`/api/shares/${post.post_id}`);

    expect(duplicate.status).toBe(200);
    expect(duplicate.body).toMatchObject({
      success: true,
      data: { action: 'already_shared' },
    });

    const rows = await queryRows(
      'SELECT share_id FROM shares WHERE user_id = $1 AND original_post_id = $2',
      [sharer.user_id, post.post_id],
    );
    expect(rows).toHaveLength(1);
    expect(await getShareCount(post.post_id)).toBe(1);
  });

  it('returns 422 when a user attempts to share their own post', async () => {
    const author = await createUser();
    const post = await createPost({ user_id: author.user_id });

    const response = await apiClient(app, author.user_id).post(`/api/shares/${post.post_id}`);

    expect(response.status).toBe(422);
    expect(response.body).toMatchObject({
      success: false,
      status: 422,
      message: 'Users cannot share their own posts',
    });
  });

  it('returns 404 when the target post does not exist', async () => {
    const sharer = await createUser();

    const response = await apiClient(app, sharer.user_id).post(`/api/shares/${randomUUID()}`);

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({
      success: false,
      status: 404,
      message: 'Post not found',
    });
  });

  it('returns 400 with a commentary validation error when commentary exceeds 280 characters', async () => {
    const [author, sharer] = await createUsers(2);
    const post = await createPost({ user_id: author.user_id });

    const response = await apiClient(app, sharer.user_id)
      .post(`/api/shares/${post.post_id}`)
      .send({ commentary: 'a'.repeat(281) });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      success: false,
      message: 'validation error',
      errors: expect.arrayContaining([
        expect.objectContaining({ path: 'commentary', location: 'body' }),
      ]),
    });
    expect(await getShareCount(post.post_id)).toBe(0);
  });

  it('returns 400 when post_id is not a valid UUID', async () => {
    const sharer = await createUser();

    const response = await apiClient(app, sharer.user_id).post('/api/shares/not-a-uuid');

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      success: false,
      message: 'validation error',
      errors: expect.arrayContaining([
        expect.objectContaining({ path: 'post_id', location: 'params' }),
      ]),
    });
  });

  it('returns 400 when commentary is not a string and writes no share', async () => {
    const [author, sharer] = await createUsers(2);
    const post = await createPost({ user_id: author.user_id });

    const response = await apiClient(app, sharer.user_id)
      .post(`/api/shares/${post.post_id}`)
      .send({ commentary: 12345 });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      success: false,
      message: 'validation error',
      errors: expect.arrayContaining([
        expect.objectContaining({ path: 'commentary', location: 'body' }),
      ]),
    });
    expect(await getShareCount(post.post_id)).toBe(0);
  });

  it.each([
    { label: 'empty string', commentary: '' },
    { label: 'spaces only', commentary: '   \t  ' },
  ])('normalizes $label commentary to null', async ({ commentary }) => {
    const [author, sharer] = await createUsers(2);
    const post = await createPost({ user_id: author.user_id });

    const response = await apiClient(app, sharer.user_id)
      .post(`/api/shares/${post.post_id}`)
      .send({ commentary });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      success: true,
      data: { commentary: null },
    });

    const stored = await queryOne<{ commentary: string | null }>(
      'SELECT commentary FROM shares WHERE share_id = $1',
      [response.body.data.share_id],
    );
    expect(stored?.commentary).toBeNull();
  });

  it('reaches exactly 100 shares when 100 users share one post concurrently via the API', async () => {
    const author = await createUser();
    const sharers = await createUsers(100);
    const post = await createPost({ user_id: author.user_id });

    // Warm the pool before the burst so cold-connection setup stays out of the concurrent window.
    await queryOne('SELECT 1');

    const responses = await mapWithConcurrentLimit(sharers, poolConcurrency(), (sharer) =>
      apiClient(app, sharer.user_id).post(`/api/shares/${post.post_id}`),
    );

    expect(responses.every((res) => res.status === 200)).toBe(true);
    expect(await getShareCount(post.post_id)).toBe(100);
  }, 15_000);
});

describe('DELETE /api/shares/:post_id', () => {
  it('returns 200 with action unshared both when shared and when not shared', async () => {
    const [author, sharer] = await createUsers(2);
    const post = await createPost({ user_id: author.user_id });
    const client = apiClient(app, sharer.user_id);

    await client.post(`/api/shares/${post.post_id}`);
    expect(await getShareCount(post.post_id)).toBe(1);

    const first = await client.delete(`/api/shares/${post.post_id}`);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ success: true, data: { action: 'unshared' } });
    expect(await getShareCount(post.post_id)).toBe(0);

    const second = await client.delete(`/api/shares/${post.post_id}`);
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({ success: true, data: { action: 'unshared' } });
    expect(await getShareCount(post.post_id)).toBe(0);
  });
});

describe('GET /api/shares/post/:post_id and GET /api/shares/is-shared/:post_id', () => {
  it('returns paginated sharers newest first', async () => {
    const [author, u1, u2, u3] = await createUsers(4);
    const post = await createPost({ user_id: author.user_id });

    const s1 = await createShare({
      user_id: u1.user_id,
      original_post_id: post.post_id,
      created_at: at(1),
    });
    const s2 = await createShare({
      user_id: u2.user_id,
      original_post_id: post.post_id,
      created_at: at(2),
    });
    const s3 = await createShare({
      user_id: u3.user_id,
      original_post_id: post.post_id,
      created_at: at(3),
    });

    const page1 = await apiClient(app, author.user_id).get(
      `/api/shares/post/${post.post_id}?limit=2`,
    );

    expect(page1.status).toBe(200);
    expect(page1.body).toMatchObject({
      success: true,
      pagination: {
        hasMore: true,
        nextCursor: s2.share_id,
        previousCursor: s3.share_id,
      },
    });
    expect(page1.body.data).toHaveLength(2);
    expect(page1.body.data[0]).toMatchObject({
      share_id: s3.share_id,
      user_id: u3.user_id,
      user_name: u3.user_name,
      shared_at: expect.any(String),
    });
    expect(page1.body.data[1].share_id).toBe(s2.share_id);

    const page2 = await apiClient(app, author.user_id).get(
      `/api/shares/post/${post.post_id}?limit=2&cursor=${s2.share_id}`,
    );

    expect(page2.status).toBe(200);
    expect(page2.body.pagination.hasMore).toBe(false);
    expect(page2.body.data.map((row: { share_id: string }) => row.share_id)).toEqual([s1.share_id]);
  });

  it('pages sharers backward with probeAtStart so the cursor-adjacent row is not dropped', async () => {
    const [author, ...sharers] = await createUsers(5);
    const post = await createPost({ user_id: author.user_id });
    const shares = [];
    for (let i = 0; i < 4; i++) {
      shares.push(
        await createShare({
          user_id: sharers[i].user_id,
          original_post_id: post.post_id,
          created_at: at(i + 1),
        }),
      );
    }
    const [s1, s2, s3, s4] = shares;

    const prev = await apiClient(app, author.user_id).get(
      `/api/shares/post/${post.post_id}?limit=2&cursor=${s1.share_id}&direction=previous`,
    );

    expect(prev.status).toBe(200);
    expect(prev.body.pagination.hasMore).toBe(true);
    expect(prev.body.data.map((row: { share_id: string }) => row.share_id)).toEqual([
      s3.share_id,
      s2.share_id,
    ]);
    expect(prev.body.pagination.previousCursor).toBe(s3.share_id);
    expect(prev.body.pagination.nextCursor).toBe(s2.share_id);
    expect(s4.share_id).toBeTruthy();
  });

  it.each([
    { label: 'malformed cursor', cursor: 'not-a-uuid' },
    { label: 'unknown cursor', cursor: randomUUID() },
  ])('returns 400 for a $label on GET /api/shares/post/:post_id', async ({ cursor }) => {
    const author = await createUser();
    const post = await createPost({ user_id: author.user_id });

    const response = await apiClient(app, author.user_id).get(
      `/api/shares/post/${post.post_id}?cursor=${cursor}`,
    );

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      success: false,
      status: 400,
      message: 'Invalid pagination cursor',
    });
  });

  it('returns 400 from paginationValidator when limit exceeds 50', async () => {
    const author = await createUser();
    const post = await createPost({ user_id: author.user_id });

    const response = await apiClient(app, author.user_id).get(
      `/api/shares/post/${post.post_id}?limit=51`,
    );

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      success: false,
      message: 'validation error',
    });
  });

  it('returns { isShared: boolean } for the authenticated user', async () => {
    const [author, sharer] = await createUsers(2);
    const post = await createPost({ user_id: author.user_id });
    const client = apiClient(app, sharer.user_id);

    const before = await client.get(`/api/shares/is-shared/${post.post_id}`);
    expect(before.status).toBe(200);
    expect(before.body).toMatchObject({ success: true, data: { isShared: false } });

    await client.post(`/api/shares/${post.post_id}`);

    const after = await client.get(`/api/shares/is-shared/${post.post_id}`);
    expect(after.status).toBe(200);
    expect(after.body).toMatchObject({ success: true, data: { isShared: true } });
  });
});
