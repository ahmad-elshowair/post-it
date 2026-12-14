import { afterEach, describe, expect, it, vi } from 'vitest';
import app from '../../src/app.js';
import { post_model } from '../../src/controllers/factory.js';
import { apiClient } from '../helpers/api.js';
import { useTestDatabase } from '../helpers/db.js';
import { at, createFollow, createPost, createShare, createUsers } from '../helpers/fixtures.js';

// ───── FEED ENDPOINTS & ACTIVITY CURSOR VALIDATION ──────────────────────────────

useTestDatabase();

afterEach(() => {
  vi.restoreAllMocks();
});

const MALFORMED_CURSORS = [
  {
    label: 'a cursor without the pipe separator',
    cursor: Buffer.from('no-separator').toString('base64'),
  },
  {
    label: 'a cursor whose timestamp is not a valid date',
    cursor: Buffer.from('not-a-date|00000000-0000-4000-8000-000000000001').toString('base64'),
  },
];

describe('GET /api/posts/feed and GET /api/posts/user/:user_id', () => {
  it.each(MALFORMED_CURSORS)(
    'returns 400 on GET /api/posts/feed for $label without querying the model',
    async ({ cursor }) => {
      const [viewer] = await createUsers(1);
      const feedSpy = vi.spyOn(post_model, 'feed');

      const response = await apiClient(app, viewer.user_id).get(
        `/api/posts/feed?cursor=${encodeURIComponent(cursor)}`,
      );

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({
        success: false,
        message: 'validation error',
      });
      expect(response.body.errors).toHaveLength(1);
      expect(response.body.errors[0]).toMatchObject({
        path: 'cursor',
        location: 'query',
        msg: expect.any(String),
      });
      expect(feedSpy).not.toHaveBeenCalled();
    },
  );

  it.each(MALFORMED_CURSORS)(
    'returns 400 on GET /api/posts/user/:user_id for $label without querying the model',
    async ({ cursor }) => {
      const [author, viewer] = await createUsers(2);
      const userPostsSpy = vi.spyOn(post_model, 'userPosts');

      const response = await apiClient(app, viewer.user_id).get(
        `/api/posts/user/${author.user_id}?cursor=${encodeURIComponent(cursor)}`,
      );

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({
        success: false,
        message: 'validation error',
      });
      expect(response.body.errors).toHaveLength(1);
      expect(response.body.errors[0]).toMatchObject({
        path: 'cursor',
        location: 'query',
        msg: expect.any(String),
      });
      expect(userPostsSpy).not.toHaveBeenCalled();
    },
  );

  it('serves expected pages with type and is_shared on GET /api/posts/feed for absent, empty, valid, and empty-id cursors', async () => {
    const [author, viewer] = await createUsers(2);
    await createFollow({ user_id_following: viewer.user_id, user_id_followed: author.user_id });

    const p1 = await createPost({ user_id: author.user_id, updated_at: at(1) });
    const p2 = await createPost({ user_id: author.user_id, updated_at: at(2) });
    const s1 = await createShare({
      user_id: viewer.user_id,
      original_post_id: p1.post_id,
      created_at: at(3),
    });

    const client = apiClient(app, viewer.user_id);

    const page1 = await client.get('/api/posts/feed?limit=2');
    expect(page1.status).toBe(200);
    expect(page1.body).toMatchObject({
      success: true,
      pagination: {
        hasMore: true,
        nextCursor: expect.any(String),
        previousCursor: expect.any(String),
      },
    });
    expect(page1.body.data).toHaveLength(2);
    expect(page1.body.data.map((item: { activity_id: string }) => item.activity_id)).toEqual([
      s1.share_id,
      p2.post_id,
    ]);
    for (const item of page1.body.data) {
      expect(['post', 'share']).toContain(item.type);
      expect(typeof item.is_shared).toBe('boolean');
    }

    const emptyCursorPage = await client.get('/api/posts/feed?limit=2&cursor=');
    expect(emptyCursorPage.status).toBe(200);
    expect(
      emptyCursorPage.body.data.map((item: { activity_id: string }) => item.activity_id),
    ).toEqual([s1.share_id, p2.post_id]);

    const page2 = await client.get(
      `/api/posts/feed?limit=2&cursor=${encodeURIComponent(page1.body.pagination.nextCursor)}`,
    );
    expect(page2.status).toBe(200);
    expect(page2.body.pagination.hasMore).toBe(false);
    expect(page2.body.data.map((item: { activity_id: string }) => item.activity_id)).toEqual([
      p1.post_id,
    ]);
    expect(page2.body.data[0]).toMatchObject({ type: 'post', is_shared: true });

    const validTimestampEmptyId = Buffer.from('2026-01-01T00:05:00.000Z|').toString('base64');
    const emptyIdPage = await client.get(
      `/api/posts/feed?cursor=${encodeURIComponent(validTimestampEmptyId)}`,
    );
    expect(emptyIdPage.status).toBe(200);
    expect(emptyIdPage.body).toMatchObject({
      success: true,
      data: expect.any(Array),
      pagination: expect.any(Object),
    });
  });

  it('serves expected pages with type and is_shared on GET /api/posts/user/:user_id for absent, empty, valid, and empty-id cursors', async () => {
    const [profileOwner, otherAuthor, viewer] = await createUsers(3);
    const otherPost = await createPost({ user_id: otherAuthor.user_id, updated_at: at(0) });

    const p1 = await createPost({ user_id: profileOwner.user_id, updated_at: at(1) });
    const s1 = await createShare({
      user_id: profileOwner.user_id,
      original_post_id: otherPost.post_id,
      created_at: at(2),
    });
    const p2 = await createPost({ user_id: profileOwner.user_id, updated_at: at(3) });

    const client = apiClient(app, viewer.user_id);

    const page1 = await client.get(`/api/posts/user/${profileOwner.user_id}?limit=2`);
    expect(page1.status).toBe(200);
    expect(page1.body).toMatchObject({
      success: true,
      pagination: {
        hasMore: true,
        nextCursor: expect.any(String),
        previousCursor: expect.any(String),
      },
    });
    expect(page1.body.data.map((item: { activity_id: string }) => item.activity_id)).toEqual([
      p2.post_id,
      s1.share_id,
    ]);
    for (const item of page1.body.data) {
      expect(['post', 'share']).toContain(item.type);
      expect(typeof item.is_shared).toBe('boolean');
    }

    const emptyCursorPage = await client.get(
      `/api/posts/user/${profileOwner.user_id}?limit=2&cursor=`,
    );
    expect(emptyCursorPage.status).toBe(200);
    expect(
      emptyCursorPage.body.data.map((item: { activity_id: string }) => item.activity_id),
    ).toEqual([p2.post_id, s1.share_id]);

    const page2 = await client.get(
      `/api/posts/user/${profileOwner.user_id}?limit=2&cursor=${encodeURIComponent(page1.body.pagination.nextCursor)}`,
    );
    expect(page2.status).toBe(200);
    expect(page2.body.pagination.hasMore).toBe(false);
    expect(page2.body.data.map((item: { activity_id: string }) => item.activity_id)).toEqual([
      p1.post_id,
    ]);

    const validTimestampEmptyId = Buffer.from('2026-01-01T00:05:00.000Z|').toString('base64');
    const emptyIdPage = await client.get(
      `/api/posts/user/${profileOwner.user_id}?cursor=${encodeURIComponent(validTimestampEmptyId)}`,
    );
    expect(emptyIdPage.status).toBe(200);
    expect(emptyIdPage.body).toMatchObject({
      success: true,
      data: expect.any(Array),
      pagination: expect.any(Object),
    });
  });
});
