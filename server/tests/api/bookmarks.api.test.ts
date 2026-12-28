import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import app from '../../src/app.js';
import { apiClient } from '../helpers/api.js';
import { useTestDatabase } from '../helpers/db.js';
import { at, createBookmark, createPost, createUsers } from '../helpers/fixtures.js';

// ───── BOOKMARKS API ──────────────────────────────

useTestDatabase();

describe('GET /api/bookmarks', () => {
  it('pages bookmarks forward and backward without dropping the cursor-adjacent row', async () => {
    const [author, reader] = await createUsers(2);
    const posts = await Promise.all(
      Array.from({ length: 4 }, () => createPost({ user_id: author.user_id })),
    );
    const bookmarks = [];
    for (let i = 0; i < 4; i++) {
      bookmarks.push(
        await createBookmark({
          user_id: reader.user_id,
          post_id: posts[i].post_id,
          created_at: at(i + 1),
        }),
      );
    }
    const [b1, b2, b3, b4] = bookmarks;
    const client = apiClient(app, reader.user_id);

    const page1 = await client.get('/api/bookmarks?limit=2');
    expect(page1.status).toBe(200);
    expect(page1.body.pagination).toEqual({
      hasMore: true,
      nextCursor: b3.bookmark_id,
      previousCursor: b4.bookmark_id,
    });
    expect(page1.body.data.map((row: { bookmark_id: string }) => row.bookmark_id)).toEqual([
      b4.bookmark_id,
      b3.bookmark_id,
    ]);

    const prev = await client.get(
      `/api/bookmarks?limit=2&cursor=${b1.bookmark_id}&direction=previous`,
    );
    expect(prev.status).toBe(200);
    expect(prev.body.pagination).toEqual({
      hasMore: true,
      nextCursor: b2.bookmark_id,
      previousCursor: b3.bookmark_id,
    });
    expect(prev.body.data.map((row: { bookmark_id: string }) => row.bookmark_id)).toEqual([
      b3.bookmark_id,
      b2.bookmark_id,
    ]);
  });

  it.each([
    { label: 'malformed cursor', cursor: 'not-a-uuid' },
    { label: 'unknown cursor', cursor: randomUUID() },
  ])('returns 400 for a $label', async ({ cursor }) => {
    const [, reader] = await createUsers(2);

    const response = await apiClient(app, reader.user_id).get(`/api/bookmarks?cursor=${cursor}`);

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      success: false,
      status: 400,
      message: 'Invalid pagination cursor',
    });
  });

  it('returns 400 when another user bookmark id is used as cursor', async () => {
    const [author, reader, otherReader] = await createUsers(3);
    const post = await createPost({ user_id: author.user_id });
    const otherBookmark = await createBookmark({
      user_id: otherReader.user_id,
      post_id: post.post_id,
    });

    const response = await apiClient(app, reader.user_id).get(
      `/api/bookmarks?cursor=${otherBookmark.bookmark_id}`,
    );

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      success: false,
      status: 400,
      message: 'Invalid pagination cursor',
    });
  });

  it('returns 400 from paginationValidator when limit exceeds 50', async () => {
    const [, reader] = await createUsers(2);

    const response = await apiClient(app, reader.user_id).get('/api/bookmarks?limit=51');

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      success: false,
      message: 'validation error',
    });
  });
});
