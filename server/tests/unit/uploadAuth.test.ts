import { randomBytes, randomUUID } from 'node:crypto';
import cookieParser from 'cookie-parser';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import config from '../../src/configs/config.js';
import uploadRouter from '../../src/routes/apis/upload.routes.js';
import { generateToken, hashFingerprint } from '../../src/utilities/tokens.js';

// ───── UPLOAD ROUTE AUTH ──────────────────────────────

const TEST_FINGERPRINT = 'upload-auth-unit-fingerprint';

const createTestApp = () => {
  const app = express();
  app.use(cookieParser());
  app.use(express.json());
  app.use('/', uploadRouter);
  return app;
};

describe('POST /api/upload authentication', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('answers 401 when no credentials are sent', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const response = await request(createTestApp()).post('/');

    expect(response.status).toBe(401);
    expect(response.body).toEqual({
      message: 'Authentication Required',
      error: 'Access Token is missing!',
    });
  });

  it('reaches the upload handler when valid credentials and CSRF are sent', async () => {
    const token = generateToken(
      { id: randomUUID(), is_admin: false, fingerprint: hashFingerprint(TEST_FINGERPRINT) },
      config.jwt_access_secret,
      '15m',
    );
    const csrf = randomBytes(16).toString('hex');

    const response = await request(createTestApp())
      .post('/')
      .set('Authorization', `Bearer ${token}`)
      .set('x-fingerprint', TEST_FINGERPRINT)
      .set('x-csrf-token', csrf)
      .set('Cookie', `__Secure-csrf_token=${csrf}`);

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      success: false,
      message: 'No file uploaded',
    });
  });
});
