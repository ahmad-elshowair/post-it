import { afterEach, describe, expect, it, vi } from 'vitest';
import app from '../../src/app.js';
import { post_model } from '../../src/controllers/factory.js';
import { apiClient } from '../helpers/api.js';
import { queryOne, useTestDatabase } from '../helpers/db.js';
import { at, createFollow, createPost, createShare, createUsers } from '../helpers/fixtures.js';

// ───── FEED ENDPOINTS & ACTIVITY CURSOR VALIDATION ──────────────────────────────

useTestDatabase();

afterEach(() => {
  vi.restoreAllMocks();
});

const UUID = '00000000-0000-4000-8000-000000000001';
const encodeRaw = (payload: string): string => Buffer.from(payload, 'utf8').toString('base64');

const MALFORMED_CURSORS = [
  {
    label: 'a cursor without the pipe separator',
    cursor: encodeRaw('no-separator'),
  },
  {
    label: 'a cursor whose timestamp is not a valid date',
    cursor: encodeRaw(`not-a-date|${UUID}`),
  },
  { label: 'a cursor whose timestamp is a bare year', cursor: encodeRaw(`2024|${UUID}`) },
  { label: 'a cursor with an empty id', cursor: encodeRaw('2026-01-01T00:05:00.000Z|') },
  {
    label: 'a cursor whose id is not a UUID',
    cursor: encodeRaw(`2026-01-01T00:05:00.000Z|not-a-uuid`),
  },
  {
    label: 'a cursor with more than one pipe',
    cursor: encodeRaw(`2026-01-01T00:05:00.000Z|extra|${UUID}`),
  },
  {
    label: 'a cursor longer than 512 characters',
    cursor: encodeRaw(`${' '.repeat(400)}2026-01-01T00:05:00.000Z|${UUID}`),
  },
];

const activityIds = (response: { body: { data: { activity_id: string }[] } }): string[] =>
  response.body.data.map((item) => item.activity_id);

describe('GET /api/posts/feed and GET /api/posts/user/:user_id', () => {
  it.each(MALFORMED_CURSORS)(
    'returns 400 on GET /api/posts/feed for $label without querying the model',
    async ({ cursor }) => {
      const [viewer] = await createUsers(1);
      const feedSpy = vi.spyOn(post_model, 'feed');

      const response = await apiClient(app, viewer.user_id)
        .get('/api/posts/feed')
        .query({ cursor });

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

      const response = await apiClient(app, viewer.user_id)
        .get(`/api/posts/user/${author.user_id}`)
        .query({ cursor });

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

  it('serves expected pages with type and is_shared on GET /api/posts/feed for absent, empty, and valid cursors', async () => {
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

    const page1 = await client.get('/api/posts/feed').query({ limit: 2 });
    expect(page1.status).toBe(200);
    expect(page1.body).toMatchObject({
      success: true,
      pagination: {
        hasMore: true,
        nextCursor: expect.any(String),
        previousCursor: expect.any(String),
      },
    });
    expect(activityIds(page1)).toEqual([s1.share_id, p2.post_id]);
    for (const item of page1.body.data) {
      expect(['post', 'share']).toContain(item.type);
      expect(typeof item.is_shared).toBe('boolean');
      expect(item).not.toHaveProperty('activity_cursor_at');
    }

    const emptyCursorPage = await client.get('/api/posts/feed').query({ limit: 2, cursor: '' });
    expect(emptyCursorPage.status).toBe(200);
    expect(activityIds(emptyCursorPage)).toEqual([s1.share_id, p2.post_id]);

    const page2 = await client
      .get('/api/posts/feed')
      .query({ limit: 2, cursor: page1.body.pagination.nextCursor });
    expect(page2.status).toBe(200);
    expect(page2.body.pagination.hasMore).toBe(false);
    expect(activityIds(page2)).toEqual([p1.post_id]);
    expect(page2.body.data[0]).toMatchObject({ type: 'post', is_shared: true });
  });

  it('serves expected pages with type and is_shared on GET /api/posts/user/:user_id for absent, empty, and valid cursors', async () => {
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

    const page1 = await client.get(`/api/posts/user/${profileOwner.user_id}`).query({ limit: 2 });
    expect(page1.status).toBe(200);
    expect(page1.body).toMatchObject({
      success: true,
      pagination: {
        hasMore: true,
        nextCursor: expect.any(String),
        previousCursor: expect.any(String),
      },
    });
    expect(activityIds(page1)).toEqual([p2.post_id, s1.share_id]);
    for (const item of page1.body.data) {
      expect(['post', 'share']).toContain(item.type);
      expect(typeof item.is_shared).toBe('boolean');
      expect(item).not.toHaveProperty('activity_cursor_at');
    }

    const emptyCursorPage = await client
      .get(`/api/posts/user/${profileOwner.user_id}`)
      .query({ limit: 2, cursor: '' });
    expect(emptyCursorPage.status).toBe(200);
    expect(activityIds(emptyCursorPage)).toEqual([p2.post_id, s1.share_id]);

    const page2 = await client
      .get(`/api/posts/user/${profileOwner.user_id}`)
      .query({ limit: 2, cursor: page1.body.pagination.nextCursor });
    expect(page2.status).toBe(200);
    expect(page2.body.pagination.hasMore).toBe(false);
    expect(activityIds(page2)).toEqual([p1.post_id]);
  });

  it.each([
    { label: 'GET /api/posts/feed', path: (_authorId: string) => '/api/posts/feed' },
    {
      label: 'GET /api/posts/user/:user_id',
      path: (authorId: string) => `/api/posts/user/${authorId}`,
    },
  ])('pages two posts written inside one millisecond both ways on $label', async ({ path }) => {
    const [author, viewer] = await createUsers(2);
    await createFollow({ user_id_following: viewer.user_id, user_id_followed: author.user_id });
    const setUpdatedAt = (postId: string, instant: string) =>
      queryOne('UPDATE posts SET updated_at = $1::timestamptz WHERE post_id = $2', [
        instant,
        postId,
      ]);

    // A Date carries three digits, so the instants are written as text to keep the six PostgreSQL stores.
    const newest = await createPost({ user_id: author.user_id });
    const laterTie = await createPost({ user_id: author.user_id });
    const earlierTie = await createPost({ user_id: author.user_id });
    const oldest = await createPost({ user_id: author.user_id });
    await setUpdatedAt(newest.post_id, '2026-01-01T00:02:00.000000Z');
    await setUpdatedAt(laterTie.post_id, '2026-01-01T00:01:00.000002Z');
    await setUpdatedAt(earlierTie.post_id, '2026-01-01T00:01:00.000001Z');
    await setUpdatedAt(oldest.post_id, '2026-01-01T00:00:00.000000Z');
    const expected = [newest.post_id, laterTie.post_id, earlierTie.post_id, oldest.post_id];

    const client = apiClient(app, viewer.user_id);

    const page1 = await client.get(path(author.user_id)).query({ limit: 2 });
    expect(page1.status).toBe(200);
    expect(activityIds(page1)).toEqual(expected.slice(0, 2));

    const page2 = await client
      .get(path(author.user_id))
      .query({ limit: 2, cursor: page1.body.pagination.nextCursor });
    expect(page2.status).toBe(200);
    expect(page2.body.pagination.hasMore).toBe(false);
    expect(activityIds(page2)).toEqual(expected.slice(2));

    const backToPage1 = await client.get(path(author.user_id)).query({
      limit: 2,
      cursor: page2.body.pagination.previousCursor,
      direction: 'previous',
    });
    expect(backToPage1.status).toBe(200);
    expect(backToPage1.body.pagination.hasMore).toBe(false);
    expect(activityIds(backToPage1)).toEqual(expected.slice(0, 2));

    const legacyCursor = encodeRaw(`2026-01-01T00:02:00.000Z|${newest.post_id}`);
    const legacyPage = await client.get(path(author.user_id)).query({
      limit: 2,
      cursor: legacyCursor,
    });
    expect(legacyPage.status).toBe(200);
    expect(activityIds(legacyPage)).toEqual(expected.slice(1, 3));
  });
});
