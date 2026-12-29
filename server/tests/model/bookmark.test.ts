import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import pool from '../../src/database/pool.js';
import BookmarkModel from '../../src/models/bookmark.js';
import { mapWithConcurrentLimit, poolConcurrency } from '../helpers/concurrency.js';
import { queryOne, queryRows, useTestDatabase } from '../helpers/db.js';
import { at, createBookmark, createPost, createUser, createUsers } from '../helpers/fixtures.js';

// ───── BOOKMARK MODEL ──────────────────────────────

useTestDatabase();

const bookmarkModel = new BookmarkModel();

const getBookmarkState = async (postId: string): Promise<{ counter: number; rowCount: number }> => {
  const postRow = await queryOne<{ number_of_bookmarks: number }>(
    'SELECT number_of_bookmarks FROM posts WHERE post_id = $1',
    [postId],
  );
  const bookmarkRows = await queryRows<{ bookmark_id: string }>(
    'SELECT bookmark_id FROM bookmarks WHERE post_id = $1',
    [postId],
  );
  return {
    counter: postRow?.number_of_bookmarks ?? -1,
    rowCount: bookmarkRows.length,
  };
};

describe('BookmarkModel.toggle and BookmarkModel.isBookmarked', () => {
  it('toggles bookmark status and maintains posts.number_of_bookmarks equal to stored rows', async () => {
    const [author, reader] = await createUsers(2);
    const post = await createPost({ user_id: author.user_id });

    expect(await bookmarkModel.isBookmarked(reader.user_id, post.post_id)).toEqual({
      isBookmarked: false,
    });

    const added = await bookmarkModel.toggle(reader.user_id, post.post_id);
    expect(added).toMatchObject({
      action: 'bookmarked',
      bookmark_id: expect.any(String),
      post_id: post.post_id,
      user_id: reader.user_id,
    });
    expect(await getBookmarkState(post.post_id)).toEqual({ counter: 1, rowCount: 1 });
    expect(await bookmarkModel.isBookmarked(reader.user_id, post.post_id)).toEqual({
      isBookmarked: true,
    });

    const removed = await bookmarkModel.toggle(reader.user_id, post.post_id);
    expect(removed).toMatchObject({
      action: 'unbookmarked',
      bookmark_id: expect.any(String),
    });
    expect(await getBookmarkState(post.post_id)).toEqual({ counter: 0, rowCount: 0 });
    expect(await bookmarkModel.isBookmarked(reader.user_id, post.post_id)).toEqual({
      isBookmarked: false,
    });

    const readded = await bookmarkModel.toggle(reader.user_id, post.post_id);
    expect(readded.action).toBe('bookmarked');
    expect(await getBookmarkState(post.post_id)).toEqual({ counter: 1, rowCount: 1 });
  });

  it('rejects missing posts and missing required fields without inserting a row', async () => {
    const reader = await createUser();
    const missingPostId = randomUUID();

    await expect(bookmarkModel.toggle(reader.user_id, missingPostId)).rejects.toThrow(
      'Post not found',
    );
    await expect(bookmarkModel.toggle('', missingPostId)).rejects.toThrow(
      'Missing required fields',
    );
    expect(
      await queryRows('SELECT bookmark_id FROM bookmarks WHERE user_id = $1', [reader.user_id]),
    ).toEqual([]);
  });

  it('never duplicates rows or desynchronizes the counter when the same user toggles concurrently', async () => {
    const [author, reader] = await createUsers(2);
    const post = await createPost({ user_id: author.user_id });

    await queryOne('SELECT 1');

    await mapWithConcurrentLimit(Array.from({ length: 10 }), poolConcurrency(), () =>
      bookmarkModel.toggle(reader.user_id, post.post_id),
    );

    const afterBurstFromUnbookmarked = await getBookmarkState(post.post_id);
    expect(afterBurstFromUnbookmarked.rowCount).toBeGreaterThanOrEqual(0);
    expect(afterBurstFromUnbookmarked.rowCount).toBeLessThanOrEqual(1);
    expect(afterBurstFromUnbookmarked.counter).toBe(afterBurstFromUnbookmarked.rowCount);

    // Ensure bookmarked state, then run a second concurrent burst to verify counter stays non-negative and synced.
    if (afterBurstFromUnbookmarked.rowCount === 0) {
      await bookmarkModel.toggle(reader.user_id, post.post_id);
    }

    await mapWithConcurrentLimit(Array.from({ length: 10 }), poolConcurrency(), () =>
      bookmarkModel.toggle(reader.user_id, post.post_id),
    );

    const afterBurstFromBookmarked = await getBookmarkState(post.post_id);
    expect(afterBurstFromBookmarked.rowCount).toBeGreaterThanOrEqual(0);
    expect(afterBurstFromBookmarked.rowCount).toBeLessThanOrEqual(1);
    expect(afterBurstFromBookmarked.counter).toBe(afterBurstFromBookmarked.rowCount);
  });

  it('maintains accurate counter across 20 concurrent distinct-user bookmarks and removals', async () => {
    const author = await createUser();
    const readers = await createUsers(20);
    const post = await createPost({ user_id: author.user_id });

    await queryOne('SELECT 1');

    await mapWithConcurrentLimit(readers, poolConcurrency(), (reader) =>
      bookmarkModel.toggle(reader.user_id, post.post_id),
    );
    expect(await getBookmarkState(post.post_id)).toEqual({ counter: 20, rowCount: 20 });

    await mapWithConcurrentLimit(readers, poolConcurrency(), (reader) =>
      bookmarkModel.toggle(reader.user_id, post.post_id),
    );
    expect(await getBookmarkState(post.post_id)).toEqual({ counter: 0, rowCount: 0 });
  });
});

const deterministicUuid = (n: number): string =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const setBookmarkCreatedAt = (bookmarkId: string, instant: string): Promise<unknown> =>
  queryOne('UPDATE bookmarks SET created_at = $1::timestamptz WHERE bookmark_id = $2', [
    instant,
    bookmarkId,
  ]);

const INVALID_CURSOR = {
  name: 'AppError',
  status: 400,
  message: 'Invalid pagination cursor',
};

describe('BookmarkModel.getUserBookmarks', () => {
  it('paginates user bookmarks most-recently-saved first across next and previous', async () => {
    const [author, reader] = await createUsers(2);
    const p1 = await createPost({ user_id: author.user_id });
    const p2 = await createPost({ user_id: author.user_id });
    const p3 = await createPost({ user_id: author.user_id });

    const b1 = await createBookmark({
      user_id: reader.user_id,
      post_id: p1.post_id,
      created_at: at(1),
    });
    const b2 = await createBookmark({
      user_id: reader.user_id,
      post_id: p2.post_id,
      created_at: at(2),
    });
    const b3 = await createBookmark({
      user_id: reader.user_id,
      post_id: p3.post_id,
      created_at: at(3),
    });

    const page1 = await bookmarkModel.getUserBookmarks(reader.user_id, 2, undefined, 'next');
    expect(page1.map((b) => b.bookmark_id)).toEqual([b3.bookmark_id, b2.bookmark_id]);

    const page2 = await bookmarkModel.getUserBookmarks(reader.user_id, 2, b2.bookmark_id, 'next');
    expect(page2.map((b) => b.bookmark_id)).toEqual([b1.bookmark_id]);

    const prev = await bookmarkModel.getUserBookmarks(
      reader.user_id,
      2,
      b2.bookmark_id,
      'previous',
    );
    expect(prev.map((b) => b.bookmark_id)).toEqual([b3.bookmark_id]);
  });

  it('pages bookmarks with identical timestamps and sub-ms differences without skipping or repeating', async () => {
    const [author, reader] = await createUsers(2);
    const posts = await Promise.all(
      Array.from({ length: 5 }, () => createPost({ user_id: author.user_id })),
    );
    const sameInstant = '2026-01-01T00:10:00';
    const makeBookmark = (n: number, postIndex: number) =>
      createBookmark({
        bookmark_id: deterministicUuid(n),
        user_id: reader.user_id,
        post_id: posts[postIndex].post_id,
        created_at: at(10),
      });

    const b5 = await makeBookmark(5, 0);
    const b4 = await makeBookmark(4, 1);
    const b3 = await makeBookmark(3, 2);
    const b2 = await makeBookmark(2, 3);
    const b1 = await makeBookmark(1, 4);
    await setBookmarkCreatedAt(b5.bookmark_id, `${sameInstant}.000004Z`);
    await setBookmarkCreatedAt(b4.bookmark_id, `${sameInstant}.000004Z`);
    await setBookmarkCreatedAt(b3.bookmark_id, `${sameInstant}.000002Z`);
    await setBookmarkCreatedAt(b2.bookmark_id, `${sameInstant}.000001Z`);
    await setBookmarkCreatedAt(b1.bookmark_id, '2026-01-01T00:01:00.000000Z');
    const ids = (rows: { bookmark_id?: string }[]) => rows.map((row) => row.bookmark_id);

    const page1 = await bookmarkModel.getUserBookmarks(reader.user_id, 3, undefined, 'next');
    expect(ids(page1)).toEqual([b5.bookmark_id, b4.bookmark_id, b3.bookmark_id]);

    const page2 = await bookmarkModel.getUserBookmarks(reader.user_id, 3, b4.bookmark_id, 'next');
    expect(ids(page2)).toEqual([b3.bookmark_id, b2.bookmark_id, b1.bookmark_id]);

    const backToPage1 = await bookmarkModel.getUserBookmarks(
      reader.user_id,
      3,
      b3.bookmark_id,
      'previous',
    );
    expect(ids(backToPage1)).toEqual([b5.bookmark_id, b4.bookmark_id]);

    const backFromOldest = await bookmarkModel.getUserBookmarks(
      reader.user_id,
      3,
      b1.bookmark_id,
      'previous',
    );
    expect(ids(backFromOldest)).toEqual([b4.bookmark_id, b3.bookmark_id, b2.bookmark_id]);
  });

  it('refuses unknown, out-of-scope, and malformed cursors with 400', async () => {
    const [author, reader, otherReader] = await createUsers(3);
    const post = await createPost({ user_id: author.user_id });
    const otherBookmark = await createBookmark({
      user_id: otherReader.user_id,
      post_id: post.post_id,
    });

    await expect(
      bookmarkModel.getUserBookmarks(reader.user_id, 10, randomUUID(), 'next'),
    ).rejects.toMatchObject(INVALID_CURSOR);

    await expect(
      bookmarkModel.getUserBookmarks(reader.user_id, 10, otherBookmark.bookmark_id, 'next'),
    ).rejects.toMatchObject(INVALID_CURSOR);

    const connectSpy = vi.spyOn(pool, 'connect');
    try {
      await expect(
        bookmarkModel.getUserBookmarks(reader.user_id, 10, 'not-a-uuid', 'next'),
      ).rejects.toMatchObject(INVALID_CURSOR);
      expect(connectSpy).not.toHaveBeenCalled();
    } finally {
      connectSpy.mockRestore();
    }
  });

  it('clamps limit to MAX_PAGE_SIZE + 1 even when called directly with a larger limit', async () => {
    const [author, reader] = await createUsers(2);
    const posts = await Promise.all(
      Array.from({ length: 53 }, () => createPost({ user_id: author.user_id })),
    );
    await Promise.all(
      posts.map((post, i) =>
        createBookmark({
          user_id: reader.user_id,
          post_id: post.post_id,
          created_at: at(i + 1),
        }),
      ),
    );

    const rows = await bookmarkModel.getUserBookmarks(reader.user_id, 200, undefined, 'next');
    expect(rows).toHaveLength(51);
  });
});
