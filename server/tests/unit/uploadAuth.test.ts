import { randomBytes, randomUUID } from 'node:crypto';
import cookieParser from 'cookie-parser';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import request from 'supertest';
import type { Test } from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import config from '../../src/configs/config.js';
import type { ICustomRequest } from '../../src/interfaces/ICustomRequest.js';
import uploadRouter from '../../src/routes/apis/upload.routes.js';
import { generateToken, hashFingerprint } from '../../src/utilities/tokens.js';

// ───── UPLOAD ROUTE AUTH ──────────────────────────────

const TEST_FINGERPRINT = 'upload-auth-unit-fingerprint';
const CSRF_VALUE = randomBytes(16).toString('hex');

// Stands in for the upload limiter and records what the request holds when the limiter runs.
const limiterProbe = vi.hoisted(() => {
  const seen: { userSet: boolean; fileSet: boolean }[] = [];
  const uploadLimiter = (req: Request, _res: Response, next: NextFunction): void => {
    seen.push({
      userSet: (req as ICustomRequest).user !== undefined,
      fileSet: req.file !== undefined,
    });
    next();
  };
  return { seen, uploadLimiter };
});

vi.mock('../../src/middlewares/rateLimiter.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/middlewares/rateLimiter.js')>()),
  uploadLimiter: limiterProbe.uploadLimiter,
}));

const createTestApp = () => {
  const app = express();
  app.use(cookieParser());
  app.use(express.json());
  app.use('/', uploadRouter);
  return app;
};

const tokenFor = (userId: string): string =>
  generateToken(
    { id: userId, is_admin: false, fingerprint: hashFingerprint(TEST_FINGERPRINT) },
    config.jwt_access_secret,
    '15m',
  );

/** A mutating request that carries a verified token for `userId`, its fingerprint and matching CSRF material. */
const signedPost = (userId: string): Test =>
  request(createTestApp())
    .post('/')
    .set('Authorization', `Bearer ${tokenFor(userId)}`)
    .set('x-fingerprint', TEST_FINGERPRINT)
    .set('x-csrf-token', CSRF_VALUE)
    .set('Cookie', `__Secure-csrf_token=${CSRF_VALUE}`);

describe('POST /api/upload authentication', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    limiterProbe.seen.length = 0;
  });

  it('answers 401 when no credentials are sent', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const response = await request(createTestApp()).post('/');

    expect(response.status).toBe(401);
    expect(response.body).toEqual({
      success: false,
      message: 'Authentication Required',
      error: 'Access Token is missing!',
    });
  });

  it('reaches the upload handler when valid credentials and CSRF are sent', async () => {
    const response = await signedPost(randomUUID());

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      success: false,
      message: 'No file uploaded',
    });
  });

  it('runs the upload limiter after the authentication has set the user and before the file is read', async () => {
    const response = await signedPost(randomUUID());

    expect(response.status).toBe(400);
    expect(limiterProbe.seen).toEqual([{ userSet: true, fileSet: false }]);
  });

  it('never reaches the upload limiter when no credentials are sent', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await request(createTestApp()).post('/');

    expect(limiterProbe.seen).toEqual([]);
  });
});
