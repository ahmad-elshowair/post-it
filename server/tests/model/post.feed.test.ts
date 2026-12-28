import { describe, expect, it, vi } from 'vitest';
import pool from '../../src/database/pool.js';
import BookmarkModel from '../../src/models/bookmark.js';
import LikeModel from '../../src/models/like.js';
import PostModel from '../../src/models/post.js';
import { decodeActivityCursor } from '../../src/utilities/activityCursor.js';
import { queryOne, useTestDatabase } from '../helpers/db.js';
import {
  T0,
  at,
  createBookmark,
  createFollow,
  createLike,
  createPost,
  createShare,
  createUsers,
} from '../helpers/fixtures.js';

// ───── UNIFIED FEED & TIMELINE MODEL ──────────────────────────────

useTestDatabase();

const postModel = new PostModel();

const deterministicUuid = (n: number): string =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('PostModel.feed and PostModel.userPosts', () => {
  it('interleaves posts and shares most-recent-first with attribution and embedded original post', async () => {
    const [author, sharer, viewer] = await createUsers(3);
    await createFollow({ user_id_following: viewer.user_id, user_id_followed: author.user_id });
    await createFollow({ user_id_following: viewer.user_id, user_id_followed: sharer.user_id });

    const olderPost = await createPost({
      user_id: author.user_id,
      description: 'Original post',
      updated_at: at(1),
    });
    const middleRepost = await createShare({
      user_id: sharer.user_id,
      original_post_id: olderPost.post_id,
      commentary: null,
      created_at: at(2),
    });
    const newerPost = await createPost({
      user_id: sharer.user_id,
      description: 'Standalone post',
      updated_at: at(3),
    });
    const newestQuote = await createShare({
      user_id: author.user_id,
      original_post_id: newerPost.post_id,
      commentary: 'Quote commentary',
      created_at: at(4),
    });

    const homeFeed = await postModel.feed(viewer.user_id, 11);

    expect(homeFeed.pagination.hasMore).toBe(false);
    expect(homeFeed.data.map((item) => item.activity_id)).toEqual([
      newestQuote.share_id,
      newerPost.post_id,
      middleRepost.share_id,
      olderPost.post_id,
    ]);

    expect(homeFeed.data[0]).toMatchObject({
      type: 'share',
      activity_id: newestQuote.share_id,
      post_id: newerPost.post_id,
      description: 'Standalone post',
      user_id: sharer.user_id,
      user_name: sharer.user_name,
      shared_by_user_id: author.user_id,
      shared_by_user_name: author.user_name,
      share_commentary: 'Quote commentary',
      is_shared: false,
    });
    expect(homeFeed.data[1]).toMatchObject({
      type: 'post',
      activity_id: newerPost.post_id,
      post_id: newerPost.post_id,
      user_id: sharer.user_id,
      shared_by_user_id: null,
      shared_by_user_name: null,
      share_commentary: null,
      is_shared: false,
    });
    expect(homeFeed.data[2]).toMatchObject({
      type: 'share',
      activity_id: middleRepost.share_id,
      post_id: olderPost.post_id,
      shared_by_user_id: sharer.user_id,
      shared_by_user_name: sharer.user_name,
      share_commentary: null,
    });

    const sharerTimeline = await postModel.userPosts(
      sharer.user_id,
      11,
      undefined,
      'next',
      viewer.user_id,
    );
    expect(sharerTimeline.data.map((item) => item.activity_id)).toEqual([
      newerPost.post_id,
      middleRepost.share_id,
    ]);
    expect(sharerTimeline.data.map((item) => item.type)).toEqual(['post', 'share']);
  });

  it('computes is_liked, is_bookmarked, and is_shared independently per viewer', async () => {
    const [author, viewerA, viewerB] = await createUsers(3);
    await createFollow({ user_id_following: viewerA.user_id, user_id_followed: author.user_id });
    await createFollow({ user_id_following: viewerB.user_id, user_id_followed: author.user_id });

    // Create viewer interactions via fixtures (direct inserts) so posts.updated_at stays fixed (O1).
    const post = await createPost({ user_id: author.user_id, updated_at: at(5) });
    await createLike({ user_id: viewerA.user_id, post_id: post.post_id, created_at: at(6) });
    await createBookmark({ user_id: viewerA.user_id, post_id: post.post_id, created_at: at(6) });
    const share = await createShare({
      user_id: viewerA.user_id,
      original_post_id: post.post_id,
      created_at: at(7),
    });

    const feedA = await postModel.feed(viewerA.user_id, 11);
    const feedB = await postModel.feed(viewerB.user_id, 11);

    expect(feedA.data.map((item) => item.activity_id)).toEqual([share.share_id, post.post_id]);
    for (const item of feedA.data) {
      expect(item).toMatchObject({
        is_liked: true,
        is_bookmarked: true,
        is_shared: true,
      });
    }

    expect(feedB.data.map((item) => item.activity_id)).toEqual([post.post_id]);
    expect(feedB.data[0]).toMatchObject({
      is_liked: false,
      is_bookmarked: false,
      is_shared: false,
    });

    const profileForA = await postModel.userPosts(
      author.user_id,
      11,
      undefined,
      'next',
      viewerA.user_id,
    );
    const profileForB = await postModel.userPosts(
      author.user_id,
      11,
      undefined,
      'next',
      viewerB.user_id,
    );
    expect(profileForA.data[0]).toMatchObject({
      is_liked: true,
      is_bookmarked: true,
      is_shared: true,
    });
    expect(profileForB.data[0]).toMatchObject({
      is_liked: false,
      is_bookmarked: false,
      is_shared: false,
    });
  });

  it('scopes the home feed to the viewer and followed accounts, excluding unfollowed shares', async () => {
    const [viewer, followedAuthor, followedSharer, unfollowedSharer, stranger] =
      await createUsers(5);
    await createFollow({
      user_id_following: viewer.user_id,
      user_id_followed: followedAuthor.user_id,
    });
    await createFollow({
      user_id_following: viewer.user_id,
      user_id_followed: followedSharer.user_id,
    });

    const viewerPost = await createPost({ user_id: viewer.user_id, updated_at: at(1) });
    const followedPost = await createPost({ user_id: followedAuthor.user_id, updated_at: at(2) });
    const strangerPost = await createPost({ user_id: stranger.user_id, updated_at: at(3) });
    const shareByFollowed = await createShare({
      user_id: followedSharer.user_id,
      original_post_id: strangerPost.post_id,
      created_at: at(4),
    });
    const shareByUnfollowed = await createShare({
      user_id: unfollowedSharer.user_id,
      original_post_id: followedPost.post_id,
      created_at: at(5),
    });

    const result = await postModel.feed(viewer.user_id, 21);
    const activityIds = result.data.map((item) => item.activity_id);

    expect(activityIds).toEqual([
      shareByFollowed.share_id,
      followedPost.post_id,
      viewerPost.post_id,
    ]);
    expect(activityIds).not.toContain(strangerPost.post_id);
    expect(activityIds).not.toContain(shareByUnfollowed.share_id);
  });

  it('paginates across 10+ pages and timestamp ties in both directions without skips or duplicates', async () => {
    const [viewer, author, thirdAuthor] = await createUsers(3);
    await createFollow({ user_id_following: viewer.user_id, user_id_followed: author.user_id });

    // Seed 33 mixed items (11 pages at pageSize = 3). Items 11..16 share the exact timestamp at(20)
    // and straddle a page boundary on tied posts so missing post tie-breakers fail this test.
    const oldestPost = await createPost({
      post_id: deterministicUuid(1),
      user_id: author.user_id,
      updated_at: new Date(T0.getTime() + 60_000),
    });
    const newestPost = await createPost({
      post_id: deterministicUuid(33),
      user_id: author.user_id,
      updated_at: new Date(T0.getTime() + 33 * 60_000),
    });

    const expectedOrder: string[] = [newestPost.post_id];

    // Ranks 32 down to 2 (rank 33 and rank 1 are created above).
    for (let rank = 32; rank >= 2; rank--) {
      // Ranks 23..18 (items 11..16 in newest-first order) all share at(20) across posts and shares:
      // rank 23 (pos 11): post ...023
      // rank 22 (pos 12): post ...022  <- page 4 ends here (cursor = at(20)|...022)
      // rank 21 (pos 13): share ...021 <- page 5 starts here
      // rank 20 (pos 14): post ...020  <- skipped if post tie-breaker is missing
      // rank 19 (pos 15): post ...019
      // rank 18 (pos 16): share ...018
      const isTieGroup = rank >= 18 && rank <= 23;
      const timestamp = isTieGroup ? at(20) : new Date(T0.getTime() + rank * 60_000);
      const isShare = isTieGroup ? rank === 21 || rank === 18 : rank % 3 === 0;
      const id = deterministicUuid(rank);

      if (isShare) {
        // Each share targets a distinct post owned by an unfollowed thirdAuthor so uq_share and self-share never trigger.
        const unfollowedTarget = await createPost({
          user_id: thirdAuthor.user_id,
          updated_at: T0,
        });
        await createShare({
          share_id: id,
          user_id: rank % 2 === 0 ? viewer.user_id : author.user_id,
          original_post_id: unfollowedTarget.post_id,
          created_at: timestamp,
        });
      } else {
        await createPost({
          post_id: id,
          user_id: rank % 2 === 0 ? author.user_id : viewer.user_id,
          updated_at: timestamp,
        });
      }

      expectedOrder.push(id);
    }

    expectedOrder.push(oldestPost.post_id);
    expect(expectedOrder).toHaveLength(33);

    // Forward pagination: limit = 4 -> pageSize = 3 -> 11 consecutive pages.
    const forwardPages: { ids: string[]; previousCursor?: string }[] = [];
    let nextCursor: string | undefined;
    for (let page = 0; page < 15; page++) {
      const result = await postModel.feed(viewer.user_id, 4, nextCursor, 'next');
      for (const item of result.data) {
        expect(['post', 'share']).toContain(item.type);
        expect(typeof item.is_shared).toBe('boolean');
      }
      forwardPages.push({
        ids: result.data.map((item) => item.activity_id as string),
        previousCursor: result.pagination.previousCursor,
      });
      if (!result.pagination.hasMore) {
        break;
      }
      nextCursor = result.pagination.nextCursor;
      expect(nextCursor).toEqual(expect.any(String));
    }

    expect(forwardPages.length).toBeGreaterThanOrEqual(11);
    const forwardIds = forwardPages.flatMap((p) => p.ids);
    expect(new Set(forwardIds).size).toBe(33);
    expect(forwardIds).toEqual(expectedOrder);

    // Backward pagination starting from the last page back to the first page.
    const lastPage = forwardPages[forwardPages.length - 1];
    const backwardPages: string[][] = [lastPage.ids];
    let prevCursor = lastPage.previousCursor;
    expect(prevCursor).toEqual(expect.any(String));

    for (let page = 0; page < 15; page++) {
      const result = await postModel.feed(viewer.user_id, 4, prevCursor, 'previous');
      backwardPages.unshift(result.data.map((item) => item.activity_id as string));
      if (!result.pagination.hasMore) {
        break;
      }
      prevCursor = result.pagination.previousCursor;
      expect(prevCursor).toEqual(expect.any(String));
    }

    const backwardIds = backwardPages.flat();
    expect(new Set(backwardIds).size).toBe(33);
    expect(backwardIds).toEqual(expectedOrder);
  });

  it('paginates userPosts across tied timestamps in both next and previous directions', async () => {
    const [owner, otherAuthor] = await createUsers(2);
    const sharedPostA = await createPost({ user_id: otherAuthor.user_id, updated_at: at(1) });
    const sharedPostB = await createPost({ user_id: otherAuthor.user_id, updated_at: at(1) });

    // 7 items on owner's timeline; 4 share at(10) across a pageSize = 2 (limit = 3) boundary.
    await createPost({
      post_id: deterministicUuid(17),
      user_id: owner.user_id,
      updated_at: at(20),
    });
    await createPost({
      post_id: deterministicUuid(16),
      user_id: owner.user_id,
      updated_at: at(10),
    });
    await createPost({
      post_id: deterministicUuid(15),
      user_id: owner.user_id,
      updated_at: at(10),
    });
    await createShare({
      share_id: deterministicUuid(14),
      user_id: owner.user_id,
      original_post_id: sharedPostA.post_id,
      created_at: at(10),
    });
    await createPost({
      post_id: deterministicUuid(13),
      user_id: owner.user_id,
      updated_at: at(10),
    });
    await createShare({
      share_id: deterministicUuid(12),
      user_id: owner.user_id,
      original_post_id: sharedPostB.post_id,
      created_at: at(5),
    });
    await createPost({ post_id: deterministicUuid(11), user_id: owner.user_id, updated_at: at(2) });

    const expected = [17, 16, 15, 14, 13, 12, 11].map(deterministicUuid);

    const forwardIds: string[] = [];
    let cursor: string | undefined;
    let lastPrevCursor: string | undefined;
    let lastPageIds: string[] = [];

    for (let i = 0; i < 6; i++) {
      const page = await postModel.userPosts(owner.user_id, 3, cursor, 'next', owner.user_id);
      const ids = page.data.map((item) => item.activity_id as string);
      forwardIds.push(...ids);
      lastPageIds = ids;
      lastPrevCursor = page.pagination.previousCursor;
      if (!page.pagination.hasMore) {
        break;
      }
      cursor = page.pagination.nextCursor;
    }

    expect(forwardIds).toEqual(expected);

    const backwardPages: string[][] = [lastPageIds];
    let prevCursor = lastPrevCursor;
    for (let i = 0; i < 6; i++) {
      const page = await postModel.userPosts(
        owner.user_id,
        3,
        prevCursor,
        'previous',
        owner.user_id,
      );
      backwardPages.unshift(page.data.map((item) => item.activity_id as string));
      if (!page.pagination.hasMore) {
        break;
      }
      prevCursor = page.pagination.previousCursor;
    }

    expect(backwardPages.flat()).toEqual(expected);
  });
});

describe('PostModel.index', () => {
  it('returns only original posts and excludes shares', async () => {
    const [author, sharer, viewer] = await createUsers(3);
    const p1 = await createPost({ user_id: author.user_id, updated_at: at(1) });
    const p2 = await createPost({ user_id: sharer.user_id, updated_at: at(2) });
    const p3 = await createPost({ user_id: author.user_id, updated_at: at(3) });
    await createShare({ user_id: sharer.user_id, original_post_id: p1.post_id, created_at: at(4) });
    await createShare({ user_id: viewer.user_id, original_post_id: p3.post_id, created_at: at(5) });

    const result = await postModel.index(viewer.user_id, 20);

    expect(result.posts.map((post) => post.post_id)).toEqual([p3.post_id, p2.post_id, p1.post_id]);
  });
});

// ───── MICROSECOND ACTIVITY CURSORS & FEED STABILITY ──────────────────────────────

const MICROS = '2026-01-01T00:01:00';

/** Writes an instant no `Date` can carry: PostgreSQL keeps six fractional digits, a `Date` three. */
const setPostUpdatedAt = (postId: string, instant: string): Promise<unknown> =>
  queryOne('UPDATE posts SET updated_at = $1::timestamptz WHERE post_id = $2', [instant, postId]);

const readPostUpdatedAt = async (postId: string): Promise<string | null> => {
  const row = await queryOne<{ updated_at_micros: string }>(
    `SELECT to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at_micros
     FROM posts WHERE post_id = $1`,
    [postId],
  );
  return row?.updated_at_micros ?? null;
};

const walkFeed = async (
  viewerId: string,
  pageSize: number,
): Promise<{ forward: string[]; backward: string[]; cursors: string[] }> => {
  const forward: string[] = [];
  const cursors: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const result = await postModel.feed(viewerId, pageSize + 1, cursor, 'next');
    forward.push(...result.data.map((item) => item.activity_id as string));
    for (const item of result.data) {
      expect(item).not.toHaveProperty('activity_cursor_at');
    }
    if (!result.pagination.hasMore) {
      return { forward, backward: [], cursors };
    }
    cursor = result.pagination.nextCursor;
    cursors.push(cursor as string);
  }
  throw new Error('the feed never reported the end of its pages');
};

describe('PostModel.feed with microsecond activity cursors', () => {
  it('pages two items written inside the same millisecond without skipping or repeating either', async () => {
    const [viewer, author] = await createUsers(2);
    await createFollow({ user_id_following: viewer.user_id, user_id_followed: author.user_id });

    const newest = await createPost({ post_id: deterministicUuid(4), user_id: author.user_id });
    const laterTie = await createPost({ post_id: deterministicUuid(3), user_id: author.user_id });
    const earlierTie = await createPost({ post_id: deterministicUuid(2), user_id: author.user_id });
    const oldest = await createPost({ post_id: deterministicUuid(1), user_id: author.user_id });
    await setPostUpdatedAt(newest.post_id, '2026-01-01T00:02:00.000000Z');
    await setPostUpdatedAt(laterTie.post_id, `${MICROS}.000002Z`);
    await setPostUpdatedAt(earlierTie.post_id, `${MICROS}.000001Z`);
    await setPostUpdatedAt(oldest.post_id, '2026-01-01T00:00:00.000000Z');
    const expected = [newest.post_id, laterTie.post_id, earlierTie.post_id, oldest.post_id];

    // Page size 2: the two items inside one millisecond sit on either side of the page boundary.
    const { forward, cursors } = await walkFeed(viewer.user_id, 2);
    expect(forward).toEqual(expected);
    expect(cursors).toHaveLength(1);
    expect(decodeActivityCursor(cursors[0])).toEqual({
      at: `${MICROS}.000002Z`,
      id: laterTie.post_id,
    });

    // Walk back from the last page to the first, one page at a time.
    const lastPage = await postModel.feed(viewer.user_id, 3, cursors[0], 'next');
    const backward: string[] = [...lastPage.data.map((item) => item.activity_id as string)];
    let previousCursor = lastPage.pagination.previousCursor;
    for (let page = 0; page < 10; page++) {
      const result = await postModel.feed(viewer.user_id, 3, previousCursor, 'previous');
      backward.unshift(...result.data.map((item) => item.activity_id as string));
      if (!result.pagination.hasMore) {
        break;
      }
      previousCursor = result.pagination.previousCursor;
    }
    expect(backward).toEqual(expected);
  });

  it('accepts a cursor issued before microseconds were kept and returns the page after it', async () => {
    const [viewer, author] = await createUsers(2);
    await createFollow({ user_id_following: viewer.user_id, user_id_followed: author.user_id });
    const newest = await createPost({ post_id: deterministicUuid(4), user_id: author.user_id });
    const laterTie = await createPost({ post_id: deterministicUuid(3), user_id: author.user_id });
    const earlierTie = await createPost({ post_id: deterministicUuid(2), user_id: author.user_id });
    await setPostUpdatedAt(newest.post_id, '2026-01-01T00:02:00.000000Z');
    await setPostUpdatedAt(laterTie.post_id, `${MICROS}.000002Z`);
    await setPostUpdatedAt(earlierTie.post_id, `${MICROS}.000001Z`);

    const legacyCursor = Buffer.from(`2026-01-01T00:02:00.000Z|${newest.post_id}`).toString(
      'base64',
    );

    const result = await postModel.feed(viewer.user_id, 11, legacyCursor, 'next');

    expect(result.data.map((item) => item.activity_id)).toEqual([
      laterTie.post_id,
      earlierTie.post_id,
    ]);
  });

  it.each([
    { label: 'an empty id', payload: `${MICROS}.000000Z|` },
    { label: 'an id that is not a UUID', payload: `${MICROS}.000000Z|not-a-uuid` },
    {
      label: 'a ts that is not the ISO format the server writes',
      payload: `2024|${deterministicUuid(1)}`,
    },
    { label: 'two pipes', payload: `${MICROS}.000000Z|extra|${deterministicUuid(1)}` },
  ])('refuses $label with 400 before any connection is opened', async ({ payload }) => {
    const [viewer] = await createUsers(1);
    const connectSpy = vi.spyOn(pool, 'connect');
    const cursor = Buffer.from(payload).toString('base64');

    try {
      await expect(postModel.feed(viewer.user_id, 11, cursor, 'next')).rejects.toMatchObject({
        name: 'AppError',
        status: 400,
        message: 'Invalid pagination cursor',
      });
      await expect(postModel.userPosts(viewer.user_id, 11, cursor, 'next')).rejects.toMatchObject({
        name: 'AppError',
        status: 400,
        message: 'Invalid pagination cursor',
      });
      expect(connectSpy).not.toHaveBeenCalled();
    } finally {
      connectSpy.mockRestore();
    }
  });

  it('keeps the update time and the feed position of a post through repeated likes and bookmarks', async () => {
    const [viewer, author] = await createUsers(2);
    await createFollow({ user_id_following: viewer.user_id, user_id_followed: author.user_id });
    const likeModel = new LikeModel();
    const bookmarkModel = new BookmarkModel();
    const oldest = await createPost({ user_id: author.user_id, updated_at: at(1) });
    const middle = await createPost({ user_id: author.user_id, updated_at: at(2) });
    const newest = await createPost({ user_id: author.user_id, updated_at: at(3) });
    const before = await readPostUpdatedAt(middle.post_id);

    for (let toggle = 0; toggle < 10; toggle++) {
      await likeModel.like({ user_id: viewer.user_id, post_id: middle.post_id });
      await bookmarkModel.toggle(viewer.user_id, middle.post_id);
      expect(await readPostUpdatedAt(middle.post_id)).toBe(before);
    }

    const feed = await postModel.feed(viewer.user_id, 11);
    expect(feed.data.map((item) => item.activity_id)).toEqual([
      newest.post_id,
      middle.post_id,
      oldest.post_id,
    ]);
    expect(before).toBe('2026-01-01T00:02:00.000000Z');
  });
});
