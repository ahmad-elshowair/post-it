import { randomBytes, randomUUID } from 'node:crypto';
import cookieParser from 'cookie-parser';
import express from 'express';
import type { Response } from 'express';
import request from 'supertest';
import type { Test } from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import config from '../../src/configs/config.js';
import type { ICustomRequest } from '../../src/interfaces/ICustomRequest.js';
import authorizeUser from '../../src/middlewares/auth.js';
import { generateToken, hashFingerprint } from '../../src/utilities/tokens.js';

// ───── AUTHENTICATION MIDDLEWARE ──────────────────────────────

const VALID_FINGERPRINT = 'expected-client-fingerprint';
const CSRF_COOKIE = '__Secure-csrf_token';
const CSRF_HEADER_VALUE = randomBytes(32).toString('hex');
const OTHER_CSRF_VALUE = randomBytes(32).toString('hex');

const createProbeApp = (parsesCookies = true) => {
  const app = express();
  if (parsesCookies) {
    app.use(cookieParser());
  }
  app.all('/probe', authorizeUser, (req: ICustomRequest, res: Response) => {
    res.status(200).json({ userId: req.user?.id });
  });
  return app;
};

/** A token for a random user, bound to `VALID_FINGERPRINT` unless `payload` says otherwise. */
const tokenFor = (payload: Record<string, unknown> = {}): string =>
  generateToken(
    {
      id: randomUUID(),
      is_admin: false,
      fingerprint: hashFingerprint(VALID_FINGERPRINT),
      ...payload,
    },
    config.jwt_access_secret,
    '15m',
  );

/** A mutating request that carries a verified token and its fingerprint, and no CSRF material. */
const signedPost = (token: string): Test =>
  request(createProbeApp())
    .post('/probe')
    .set('Authorization', `Bearer ${token}`)
    .set('x-fingerprint', VALID_FINGERPRINT);

describe('authorizeUser', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe.each([
    {
      name: 'a request without a token',
      status: 401,
      body: { message: 'Authentication Required', error: 'Access Token is missing!' },
      send: (): Test => request(createProbeApp()).get('/probe'),
    },
    {
      name: 'a token that does not verify',
      status: 403,
      body: { message: 'Authentication Failed', error: 'Invalid or Expired Access token' },
      send: (): Test =>
        request(createProbeApp()).get('/probe').set('Authorization', 'Bearer not-a-token'),
    },
    {
      name: 'a token whose payload carries no user id',
      status: 403,
      body: { message: 'Authentication Failed', error: 'Invalid or Expired Access token' },
      send: (): Test =>
        request(createProbeApp())
          .get('/probe')
          .set('Authorization', `Bearer ${tokenFor({ id: undefined })}`),
    },
    {
      name: 'a token bound to a fingerprint and a request without one',
      status: 403,
      body: { message: 'Authentication Failed', error: 'Fingerprint Mismatch!' },
      send: (): Test =>
        request(createProbeApp()).get('/probe').set('Authorization', `Bearer ${tokenFor()}`),
    },
    {
      name: 'a mutating request without a CSRF header',
      status: 403,
      body: { message: 'Authentication failed', error: 'Missing or Invalid CSRF token format!' },
      send: (): Test => signedPost(tokenFor()),
    },
    {
      name: 'a mutating request with a CSRF header and no CSRF cookie',
      status: 403,
      body: { message: 'Authentication failed', error: 'Missing CSRF cookie!' },
      send: (): Test => signedPost(tokenFor()).set('x-csrf-token', CSRF_HEADER_VALUE),
    },
    {
      name: 'a CSRF header that differs from the cookie',
      status: 403,
      body: { message: 'Authentication failed', error: 'CSRF token mismatch!' },
      send: (): Test =>
        signedPost(tokenFor())
          .set('x-csrf-token', OTHER_CSRF_VALUE)
          .set('Cookie', `${CSRF_COOKIE}=${CSRF_HEADER_VALUE}`),
    },
    {
      name: 'a CSRF header of another length than the cookie, which the comparison refuses',
      status: 403,
      body: { message: 'Authentication failed', error: 'Failed to verify CSRF token!' },
      send: (): Test =>
        signedPost(tokenFor())
          .set('x-csrf-token', 'short')
          .set('Cookie', `${CSRF_COOKIE}=${CSRF_HEADER_VALUE}`),
    },
    {
      name: 'a request whose cookies the middleware cannot read',
      status: 403,
      body: { message: 'Authentication Failed', error: 'Invalid Access token' },
      send: (): Test => request(createProbeApp(false)).get('/probe'),
    },
  ])('answers $name', ({ status, body, send }) => {
    it(`with ${status}, success false and its fields as before`, async () => {
      const response = await send();

      expect(response.status).toBe(status);
      expect(response.body).toEqual({ success: false, ...body });
    });
  });

  it('answers 200 when the request sends the matching fingerprint', async () => {
    const userId = randomUUID();

    const response = await request(createProbeApp())
      .get('/probe')
      .set('Authorization', `Bearer ${tokenFor({ id: userId })}`)
      .set('x-fingerprint', VALID_FINGERPRINT);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ userId });
  });

  it('reaches the handler of a mutating request whose CSRF header matches the cookie', async () => {
    const userId = randomUUID();

    const response = await signedPost(tokenFor({ id: userId }))
      .set('x-csrf-token', CSRF_HEADER_VALUE)
      .set('Cookie', `${CSRF_COOKIE}=${CSRF_HEADER_VALUE}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ userId });
  });
});
