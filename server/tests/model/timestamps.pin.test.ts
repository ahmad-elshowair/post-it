import { describe, expect, it } from 'vitest';
import { post_model, share_model } from '../../src/controllers/factory.js';
import { queryOne, useTestDatabase, withDatabaseTimeZone } from '../helpers/db.js';
import { T0, createFollow, createPost, createShare, createUsers } from '../helpers/fixtures.js';

// ───── KNOWN GAP PIN: MIXED TIMESTAMP TYPES IN FEED (FR-043a) ──────────────────────────────

useTestDatabase();

describe('known gap (FR-043a): mixed timestamp vs timestamptz types under non-UTC zones', () => {
  it('shifts posts.updated_at (timestamp) with Node TZ while shares.created_at (timestamptz) stays invariant', async () => {
    const [author, sharer] = await createUsers(2);
    const instant = new Date('2026-01-01T12:00:00.000Z');
    const post = await createPost({ user_id: author.user_id, updated_at: instant });
    await createShare({
      user_id: sharer.user_id,
      original_post_id: post.post_id,
      created_at: instant,
    });

    const utcPost = await post_model.fetchPostById(post.post_id);
    const utcShares = await share_model.getSharesByPostId(post.post_id);
    expect(utcPost.updated_at?.toISOString()).toBe('2026-01-01T12:00:00.000Z');
    expect(utcShares[0]?.shared_at.toISOString()).toBe('2026-01-01T12:00:00.000Z');

    try {
      process.env.TZ = 'Asia/Ho_Chi_Minh';

      const shiftedPost = await post_model.fetchPostById(post.post_id);
      const invariantShares = await share_model.getSharesByPostId(post.post_id);

      // pg interprets timestamp without time zone in the Node process zone (UTC+7 shifts the parsed instant by -7h).
      expect(shiftedPost.updated_at?.toISOString()).toBe('2026-01-01T05:00:00.000Z');
      expect(invariantShares[0]?.shared_at.toISOString()).toBe('2026-01-01T12:00:00.000Z');
    } finally {
      process.env.TZ = 'UTC';
    }

    expect(process.env.TZ).toBe('UTC');
    expect(new Date().getTimezoneOffset()).toBe(0);
  });

  it('swaps a post and a share written for the same instant when the database session zone is Asia/Ho_Chi_Minh', async () => {
    const [author, viewer] = await createUsers(2);
    await createFollow({ user_id_following: viewer.user_id, user_id_followed: author.user_id });

    // Under UTC both rows represent T0, so post_id (...0002) > share_id (...0001) orders post first.
    const post = await createPost({
      post_id: '00000000-0000-4000-8000-000000000002',
      user_id: author.user_id,
      updated_at: T0,
    });
    await createShare({
      share_id: '00000000-0000-4000-8000-000000000001',
      user_id: viewer.user_id,
      original_post_id: post.post_id,
      created_at: T0,
    });

    const utcFeed = await post_model.feed(viewer.user_id, 10);
    expect(utcFeed.data.map((item) => item.type)).toEqual(['post', 'share']);

    // Under UTC+7, UNION ALL coerces naive timestamp p.updated_at into +07 (7 hours earlier in UTC),
    // so s.created_at (+00) sorts ahead of p.updated_at.
    const shiftedFeed = await withDatabaseTimeZone('Asia/Ho_Chi_Minh', () =>
      post_model.feed(viewer.user_id, 10),
    );
    expect(shiftedFeed.data.map((item) => item.type)).toEqual(['share', 'post']);

    const restored = await queryOne<{ TimeZone: string }>('SHOW TimeZone');
    expect(restored?.TimeZone).toBe('UTC');

    await expect(
      withDatabaseTimeZone('Asia/Ho_Chi_Minh', async () => {
        throw new Error('simulated failure');
      }),
    ).rejects.toThrow('simulated failure');

    const afterError = await queryOne<{ TimeZone: string }>('SHOW TimeZone');
    expect(afterError?.TimeZone).toBe('UTC');
  });
});
