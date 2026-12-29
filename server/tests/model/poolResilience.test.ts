import { Client } from 'pg';
import type { PoolClient } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import app from '../../src/app.js';
import { bookmark_model, post_model, share_model } from '../../src/controllers/factory.js';
import pool, { warmPool } from '../../src/database/pool.js';
import { apiClient, standardError } from '../helpers/api.js';
import { emptyPool, useTestDatabase } from '../helpers/db.js';
import { createPost, createUser } from '../helpers/fixtures.js';

// ───── POOL RESILIENCE ──────────────────────────────

useTestDatabase();

const BURST = 100;
const RUNS = 100;
const CHECKOUT_TIMEOUT = 'timeout exceeded when trying to connect';
const CONFIGURED_MAXIMUM: number = pool.options.max;
const CONFIGURED_TIMEOUT_MS: number | undefined = pool.options.connectionTimeoutMillis;

afterEach(() => {
  vi.restoreAllMocks();
});

/** Leave the pool with no connection at all: the state of a server that has just started. */
const startCold = async (): Promise<void> => {
  await emptyPool();
  expect(pool.totalCount).toBe(0);
};

/** Shrink the pool to one connection, hold it, and shorten the wait of the next checkout. */
const exhaustPool = async (): Promise<{ held: PoolClient; restore: () => Promise<void> }> => {
  await startCold();
  pool.options.max = 1;
  pool.options.connectionTimeoutMillis = 200;
  const held = await pool.connect();

  return {
    held,
    restore: async () => {
      pool.options.max = CONFIGURED_MAXIMUM;
      pool.options.connectionTimeoutMillis = CONFIGURED_TIMEOUT_MS;
      await emptyPool();
    },
  };
};

describe('a cold pool under a burst', () => {
  it('serves 100 requests in each of 100 consecutive runs', async () => {
    expect(pool.options.max).toBe(20);
    const failed: string[] = [];

    for (let run = 0; run < RUNS; run += 1) {
      await startCold();

      const settled = await Promise.allSettled(
        Array.from({ length: BURST }, async () => {
          const client = await pool.connect();
          try {
            await client.query('SELECT 1');
          } finally {
            client.release();
          }
        }),
      );

      const rejections = settled.filter((outcome) => outcome.status === 'rejected');
      if (rejections.length > 0) {
        // Reasons are counted, not printed: a connection error can name the host and the port of a settings file.
        const timeouts = rejections.filter(
          (outcome) =>
            outcome.reason instanceof Error && outcome.reason.message === CHECKOUT_TIMEOUT,
        ).length;
        failed.push(
          `run ${run}: ${rejections.length} rejected, ${timeouts} of them a checkout timeout`,
        );
      }
    }

    expect(failed).toEqual([]);
  });

  it('answers 200 to 100 requests sent together', async () => {
    const client = apiClient(app, (await createUser()).user_id);
    await startCold();

    const statuses = await Promise.all(
      Array.from({ length: BURST }, async () => (await client.get('/api/posts/all')).status),
    );

    expect(statuses).toEqual(Array.from({ length: BURST }, () => 200));
  });
});

describe('warmPool', () => {
  it('leaves one open connection for the first request', async () => {
    await startCold();

    await warmPool();

    expect(pool.totalCount).toBe(1);
    expect(pool.idleCount).toBe(1);
  });

  it('rejects when no connection can be obtained, and the pool serves afterwards', async () => {
    const { held, restore } = await exhaustPool();

    try {
      await expect(warmPool()).rejects.toThrow(CHECKOUT_TIMEOUT);
    } finally {
      held.release();
      await restore();
    }

    await warmPool();
  });
});

describe('a request that cannot obtain a connection in time', () => {
  it('answers 503 with Retry-After: 5 in the standard envelope', async () => {
    const client = apiClient(app, (await createUser()).user_id);
    const { held, restore } = await exhaustPool();

    try {
      const response = await client.get('/api/posts/all');

      expect(response.status).toBe(503);
      expect(response.headers['retry-after']).toBe('5');
      expect(response.body).toEqual(standardError(503, 'Service temporarily unavailable'));
    } finally {
      held.release();
      await restore();
    }
  });
});

describe('read-only lists', () => {
  it.each<[string, (ids: { userId: string; postId: string }) => Promise<unknown>]>([
    ['PostModel.index', () => post_model.index()],
    ['PostModel.feed', ({ userId }) => post_model.feed(userId)],
    ['PostModel.userPosts', ({ userId }) => post_model.userPosts(userId)],
    ['ShareModel.getSharesByPostId', ({ postId }) => share_model.getSharesByPostId(postId)],
    ['BookmarkModel.getUserBookmarks', ({ userId }) => bookmark_model.getUserBookmarks(userId)],
  ])('%s takes one round trip and opens no transaction', async (_name, run) => {
    const user = await createUser();
    const post = await createPost({ user_id: user.user_id });
    const query = vi.spyOn(Client.prototype, 'query');

    await run({ userId: user.user_id, postId: post.post_id });

    const statements: string[] = query.mock.calls.map((call: readonly unknown[]) => {
      const text: unknown = call[0];
      return (typeof text === 'string' ? text : (text as { text: string }).text).trim();
    });
    expect(statements).toHaveLength(1);
    expect(statements[0]).toContain('SELECT');
  });
});
