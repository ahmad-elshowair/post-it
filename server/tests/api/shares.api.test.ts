import { describe, expect, it } from 'vitest';
import app from '../../src/app.js';
import { apiClient } from '../helpers/api.js';
import { useTestDatabase } from '../helpers/db.js';
import { createPost, createUser } from '../helpers/fixtures.js';

// ───── SHARES API ──────────────────────────────

useTestDatabase();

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
});
