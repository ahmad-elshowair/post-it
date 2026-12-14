import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import app from '../../src/app.js';
import errorMiddleware from '../../src/middlewares/error.js';
import { apiClient } from '../helpers/api.js';
import { useTestDatabase } from '../helpers/db.js';
import { createPost, createUser } from '../helpers/fixtures.js';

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

const createMiddlewareHarness = (pgCode: string) => {
  const harness = express();
  harness.get('/boom', (_req, _res, next) => {
    const pgErr = Object.assign(new Error('raw database error'), {
      code: pgCode,
      constraint: 'uq_secret_constraint',
      table: 'secret_table',
      schema: 'secret_schema',
      column: 'secret_column',
      detail: 'Key (secret_column)=(42) already exists.',
    });
    next(new Error('model wrapper', { cause: pgErr }));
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
    { code: '23505', status: 409, message: 'Resource already exists' },
    { code: '23503', status: 400, message: 'Referenced resource not found' },
    { code: '23514', status: 422, message: 'Data validation failed' },
    { code: '40001', status: 503, message: 'Service temporarily unavailable' },
    { code: '40P01', status: 503, message: 'Service temporarily unavailable' },
    { code: '08006', status: 503, message: 'Service temporarily unavailable' },
    { code: '57014', status: 503, message: 'Request timed out' },
    { code: '53300', status: 503, message: 'Service temporarily unavailable' },
    { code: '22P02', status: 500, message: 'An unexpected error occurred' },
  ])(
    'errorMiddleware classifies cause SQLSTATE $code to HTTP $status with no leaked metadata',
    async ({ code, status, message }) => {
      const harness = createMiddlewareHarness(code);

      const response = await request(harness).get('/boom');

      expect(response.status).toBe(status);
      expect(response.body).toMatchObject({
        success: false,
        status,
        message,
      });
      assertNoLeakedDetails(response.body);
    },
  );
});
