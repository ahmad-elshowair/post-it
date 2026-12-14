import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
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

describe('BookmarkModel.getUserBookmarks', () => {
  it('paginates user bookmarks most-recently-saved first across next, previous, and unknown cursor', async () => {
    const [author, reader] = await createUsers(2);
    const p1 = await createPost({ user_id: author.user_id });
    const p2 = await createPost({ user_id: author.user_id });
    const p3 = await createPost({ user_id: author.user_id });

    // Distinct timestamps prevent ties (O2: getUserBookmarks filters on created_at alone).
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

    const unknownCursor = await bookmarkModel.getUserBookmarks(
      reader.user_id,
      10,
      randomUUID(),
      'next',
    );
    expect(unknownCursor.map((b) => b.bookmark_id)).toEqual([
      b3.bookmark_id,
      b2.bookmark_id,
      b1.bookmark_id,
    ]);
  });
});
