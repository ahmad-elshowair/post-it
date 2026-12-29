import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import type { Test } from 'supertest';
import { describe, expect, it } from 'vitest';
import app from '../../src/app.js';
import errorMiddleware from '../../src/middlewares/error.js';
import { apiClient, standardError } from '../helpers/api.js';
import { useTestDatabase } from '../helpers/db.js';
import { createComment, createPost, createUser, createUsers } from '../helpers/fixtures.js';
import type { TApiClient } from '../helpers/types.js';

// ───── HTTP ERROR BOUNDARY ──────────────────────────────

useTestDatabase();

const LEAK_MARKERS = [
  'uq_secret_constraint',
  'secret_table',
  'secret_schema',
  'secret_column',
  'Key (secret_column)',
  'model wrapper',
  'trg_check_self_share',
  'SELECT',
  'INSERT',
];

const assertNoLeakedDetails = (body: Record<string, unknown>): void => {
  expect(body).not.toHaveProperty('stack');
  const serialized = JSON.stringify(body);
  for (const marker of LEAK_MARKERS) {
    expect(serialized).not.toContain(marker);
  }
};

const pgCause = (code: string): Error =>
  Object.assign(new Error('raw database error'), {
    code,
    constraint: 'uq_secret_constraint',
    table: 'secret_table',
    schema: 'secret_schema',
    column: 'secret_column',
    detail: 'Key (secret_column)=(42) already exists.',
  });

const createMiddlewareHarness = (cause: Error) => {
  const harness = express();
  harness.get('/boom', (_req, _res, next) => {
    next(new Error('model wrapper', { cause }));
  });
  harness.use(errorMiddleware);
  return harness;
};

describe('database errors at the HTTP boundary (FR-025)', () => {
  it('maps self-share through the share controller to 422 without leaking database detail', async () => {
    const author = await createUser();
    const post = await createPost({ user_id: author.user_id });

    const response = await apiClient(app, author.user_id).post(`/api/shares/${post.post_id}`);

    expect(response.status).toBe(422);
    expect(response.body).toMatchObject({
      success: false,
      status: 422,
      message: 'Users cannot share their own posts',
    });
    assertNoLeakedDetails(response.body);
  });

  it('maps self-message through the message model to 422 without leaking database detail', async () => {
    const sender = await createUser();

    const response = await apiClient(app, sender.user_id)
      .post(`/api/messages/${sender.user_id}`)
      .send({ content: 'self message' });

    expect(response.status).toBe(422);
    expect(response.body).toMatchObject({
      success: false,
      status: 422,
      message: 'Cannot send a message to yourself',
    });
    assertNoLeakedDetails(response.body);
  });

  it.each([
    {
      label: 'SQLSTATE 23505',
      cause: pgCause('23505'),
      status: 409,
      message: 'Resource already exists',
      retryAfter: undefined,
    },
    {
      label: 'SQLSTATE 23503',
      cause: pgCause('23503'),
      status: 400,
      message: 'Referenced resource not found',
      retryAfter: undefined,
    },
    {
      label: 'SQLSTATE 23514',
      cause: pgCause('23514'),
      status: 422,
      message: 'Data validation failed',
      retryAfter: undefined,
    },
    {
      label: 'SQLSTATE 40001',
      cause: pgCause('40001'),
      status: 503,
      message: 'Service temporarily unavailable',
      retryAfter: '5',
    },
    {
      label: 'SQLSTATE 40P01',
      cause: pgCause('40P01'),
      status: 503,
      message: 'Service temporarily unavailable',
      retryAfter: '5',
    },
    {
      label: 'SQLSTATE 08006',
      cause: pgCause('08006'),
      status: 503,
      message: 'Service temporarily unavailable',
      retryAfter: '5',
    },
    {
      label: 'SQLSTATE 57014',
      cause: pgCause('57014'),
      status: 503,
      message: 'Request timed out',
      retryAfter: '5',
    },
    {
      label: 'SQLSTATE 53300',
      cause: pgCause('53300'),
      status: 503,
      message: 'Service temporarily unavailable',
      retryAfter: '5',
    },
    {
      label: 'SQLSTATE 22P02',
      cause: pgCause('22P02'),
      status: 500,
      message: 'An unexpected error occurred',
      retryAfter: undefined,
    },
    {
      label: 'a pool checkout that timed out',
      cause: new Error('timeout exceeded when trying to connect'),
      status: 503,
      message: 'Service temporarily unavailable',
      retryAfter: '5',
    },
    {
      label: 'a connection that did not finish connecting in time',
      cause: new Error('Connection terminated due to connection timeout', {
        cause: new Error('Connection terminated unexpectedly'),
      }),
      status: 503,
      message: 'Service temporarily unavailable',
      retryAfter: '5',
    },
  ])(
    'errorMiddleware classifies $label to HTTP $status with no leaked metadata',
    async ({ cause, status, message, retryAfter }) => {
      const response = await request(createMiddlewareHarness(cause)).get('/boom');

      expect(response.status).toBe(status);
      expect(response.body).toMatchObject({
        success: false,
        status,
        message,
      });
      expect(response.headers['retry-after']).toBe(retryAfter);
      assertNoLeakedDetails(response.body);
    },
  );
});

// ───── FORESEEN CONDITIONS NEVER ANSWER 500 ──────────────────────────────

type TSend = (client: TApiClient, id: string) => Test;

describe('a request for something that does not exist', () => {
  it.each<{ name: string; message: string; send: TSend }>([
    {
      name: 'GET /api/posts/:post_id',
      message: 'Post not found',
      send: (client, id) => client.get(`/api/posts/${id}`),
    },
    {
      name: 'PUT /api/posts/update/:post_id',
      message: 'Post not found',
      send: (client, id) => client.put(`/api/posts/update/${id}`).send({ description: 'Edited' }),
    },
    {
      name: 'DELETE /api/posts/delete/:post_id',
      message: 'Post not found',
      send: (client, id) => client.delete(`/api/posts/delete/${id}`),
    },
    {
      name: 'POST /api/bookmarks/:post_id',
      message: 'Post not found',
      send: (client, id) => client.post(`/api/bookmarks/${id}`),
    },
    {
      name: 'POST /api/posts/like/:post_id',
      message: 'Post not found',
      send: (client, id) => client.post(`/api/posts/like/${id}`),
    },
    {
      name: 'PUT /api/comments/update/:comment_id',
      message: 'Comment not found',
      send: (client, id) => client.put(`/api/comments/update/${id}`).send({ content: 'Edited' }),
    },
    {
      name: 'DELETE /api/comments/delete/:comment_id',
      message: 'Comment not found',
      send: (client, id) => client.delete(`/api/comments/delete/${id}`),
    },
  ])('$name answers 404 in the standard envelope', async ({ message, send }) => {
    const user = await createUser();

    const response = await send(apiClient(app, user.user_id), randomUUID());

    expect(response.status).toBe(404);
    expect(response.body).toEqual(standardError(404, message));
  });
});

describe('a request to change something that belongs to another user', () => {
  it.each<{ name: string; send: TSend }>([
    {
      name: 'PUT /api/comments/update/:comment_id',
      send: (client, id) => client.put(`/api/comments/update/${id}`).send({ content: 'Edited' }),
    },
    {
      name: 'DELETE /api/comments/delete/:comment_id',
      send: (client, id) => client.delete(`/api/comments/delete/${id}`),
    },
  ])('$name answers 403 in the standard envelope', async ({ send }) => {
    const [author, other] = await createUsers(2);
    const post = await createPost({ user_id: author.user_id });
    const comment = await createComment({ post_id: post.post_id, user_id: author.user_id });

    const response = await send(apiClient(app, other.user_id), comment.comment_id);

    expect(response.status).toBe(403);
    expect(response.body).toEqual(
      standardError(403, 'You are not authorized to modify this comment'),
    );
  });
});
