import { describe, expect, it } from 'vitest';
import { post_model, share_model } from '../../src/controllers/factory.js';
import { queryOne, useTestDatabase, withDatabaseTimeZone } from '../helpers/db.js';
import { at, createFollow, createPost, createShare, createUsers } from '../helpers/fixtures.js';

// ───── TIME ZONE INVARIANCE: FEED, TIMELINE, SINGLE POST AND SHARE ──────────────────────────────

useTestDatabase();

const ZONES = ['UTC', 'Asia/Ho_Chi_Minh', 'America/New_York'] as const;

const OFFSET_MINUTES: Record<(typeof ZONES)[number], number> = {
  UTC: 0,
  'Asia/Ho_Chi_Minh': -420,
  'America/New_York': 300,
};

const deterministicUuid = (n: number): string =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// Reads as a deployment in `zone` would: its process zone and every database session it opens.
const inZone = async <T>(zone: (typeof ZONES)[number], read: () => Promise<T>): Promise<T> => {
  process.env.TZ = zone;
  try {
    return await withDatabaseTimeZone(zone, read);
  } finally {
    process.env.TZ = 'UTC';
  }
};

type TZoneSnapshot = {
  sessionZone: string;
  processOffsetMinutes: number;
  feedPages: string[][];
  feedBackward: string[];
  feedInstants: string[];
  authorTimeline: string[];
  sharerTimeline: string[];
  postInstants: string[];
  shareInstants: string[];
};

const PAGE_CAP = 10;

const readFeedForward = async (
  viewerId: string,
): Promise<{
  pages: string[][];
  instants: string[];
  lastPage: { ids: string[]; cursor: string | undefined };
}> => {
  const pages: string[][] = [];
  const instants: string[] = [];
  let cursor: string | undefined;

  for (let pageNumber = 0; pageNumber < PAGE_CAP; pageNumber++) {
    const page = await post_model.feed(viewerId, 3, cursor);
    const ids = page.data.map((item) => item.activity_id as string);
    pages.push(ids);
    instants.push(...page.data.map((item) => (item.activity_at as Date).toISOString()));

    if (!page.pagination.hasMore) {
      return {
        pages,
        instants,
        lastPage: { ids, cursor: page.pagination.previousCursor },
      };
    }
    cursor = page.pagination.nextCursor;
  }

  throw new Error('The feed never reported its last page');
};

const readFeedBackward = async (
  viewerId: string,
  start: { ids: string[]; cursor: string | undefined },
): Promise<string[]> => {
  const ids = [...start.ids];
  let cursor = start.cursor;

  for (let pageNumber = 0; pageNumber < PAGE_CAP; pageNumber++) {
    const page = await post_model.feed(viewerId, 3, cursor, 'previous');
    ids.unshift(...page.data.map((item) => item.activity_id as string));

    if (!page.pagination.hasMore) {
      return ids;
    }
    cursor = page.pagination.previousCursor;
  }

  throw new Error('The feed never reported its first page');
};

const readSnapshot = async (viewer: {
  viewerId: string;
  authorId: string;
  sharerId: string;
  postIds: string[];
  sharedPostId: string;
}): Promise<TZoneSnapshot> => {
  const session = await queryOne<{ TimeZone: string }>('SHOW TimeZone');
  const forward = await readFeedForward(viewer.viewerId);

  const postInstants: string[] = [];
  for (const postId of viewer.postIds) {
    const post = await post_model.fetchPostById(postId);
    postInstants.push((post.updated_at as Date).toISOString());
  }

  const shares = await share_model.getSharesByPostId(viewer.sharedPostId);

  return {
    sessionZone: session?.TimeZone ?? '',
    // Read at a winter instant, since New York leaves standard time in summer.
    processOffsetMinutes: at(0).getTimezoneOffset(),
    feedPages: forward.pages,
    feedBackward: await readFeedBackward(viewer.viewerId, forward.lastPage),
    feedInstants: forward.instants,
    authorTimeline: (
      await post_model.userPosts(viewer.authorId, 11, undefined, 'next', viewer.viewerId)
    ).data.map((item) => item.activity_id as string),
    sharerTimeline: (
      await post_model.userPosts(viewer.sharerId, 11, undefined, 'next', viewer.viewerId)
    ).data.map((item) => item.activity_id as string),
    postInstants,
    shareInstants: shares.map((share) => share.shared_at.toISOString()),
  };
};

describe('time zone invariance of the feed, the timeline, a single post and a share', () => {
  it('opens every connection with its session time zone fixed to UTC', async () => {
    const SHOW = 'SHOW TimeZone';

    // Concurrent reads take three different connections of the pool.
    const sessions = await Promise.all([queryOne(SHOW), queryOne(SHOW), queryOne(SHOW)]);
    expect(sessions).toEqual([{ TimeZone: 'UTC' }, { TimeZone: 'UTC' }, { TimeZone: 'UTC' }]);
  });

  it('returns the same order, the same instants and the same cursor pages in every zone', async () => {
    const [author, sharer, viewer] = await createUsers(3);
    await createFollow({ user_id_following: viewer.user_id, user_id_followed: author.user_id });
    await createFollow({ user_id_following: viewer.user_id, user_id_followed: sharer.user_id });

    // A post and a share at one instant, at(30): the tie goes to their ids, never to a zone.
    const p0 = await createPost({ user_id: author.user_id, updated_at: at(5) });
    const p1 = await createPost({ user_id: author.user_id, updated_at: at(10) });
    const s1 = await createShare({
      user_id: sharer.user_id,
      original_post_id: p1.post_id,
      created_at: at(20),
    });
    const tiedPost = await createPost({
      post_id: deterministicUuid(2),
      user_id: author.user_id,
      updated_at: at(30),
    });
    const tiedShare = await createShare({
      share_id: deterministicUuid(1),
      user_id: sharer.user_id,
      original_post_id: p0.post_id,
      created_at: at(30),
    });
    const p2 = await createPost({ user_id: sharer.user_id, updated_at: at(40) });

    const expected = {
      feedPages: [
        [p2.post_id, tiedPost.post_id],
        [tiedShare.share_id, s1.share_id],
        [p1.post_id, p0.post_id],
      ],
      feedBackward: [
        p2.post_id,
        tiedPost.post_id,
        tiedShare.share_id,
        s1.share_id,
        p1.post_id,
        p0.post_id,
      ],
      feedInstants: [40, 30, 30, 20, 10, 5].map((minute) => at(minute).toISOString()),
      authorTimeline: [tiedPost.post_id, p1.post_id, p0.post_id],
      sharerTimeline: [p2.post_id, tiedShare.share_id, s1.share_id],
      postInstants: [at(30).toISOString(), at(5).toISOString()],
      shareInstants: [at(20).toISOString()],
    };

    for (const zone of ZONES) {
      const { sessionZone, processOffsetMinutes, ...received } = await inZone(zone, () =>
        readSnapshot({
          viewerId: viewer.user_id,
          authorId: author.user_id,
          sharerId: sharer.user_id,
          postIds: [tiedPost.post_id, p0.post_id],
          sharedPostId: p1.post_id,
        }),
      );

      // Both zones were really in force for the read, or the comparison below would prove nothing.
      expect(sessionZone, zone).toBe(zone);
      expect(processOffsetMinutes, zone).toBe(OFFSET_MINUTES[zone]);
      expect(received, zone).toEqual(expected);
    }

    expect(await queryOne('SHOW TimeZone')).toEqual({ TimeZone: 'UTC' });
  });

  it('returns to UTC on the next connection after a zoned read throws', async () => {
    await expect(
      inZone('Asia/Ho_Chi_Minh', async () => {
        throw new Error('simulated failure');
      }),
    ).rejects.toThrow('simulated failure');

    expect(await queryOne('SHOW TimeZone')).toEqual({ TimeZone: 'UTC' });
    expect(process.env.TZ).toBe('UTC');
  });
});
