import { randomUUID } from 'node:crypto';
import cookieParser from 'cookie-parser';
import express from 'express';
import type { Response } from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import config from '../../src/configs/config.js';
import type { ICustomRequest } from '../../src/interfaces/ICustomRequest.js';
import authorizeUser from '../../src/middlewares/auth.js';
import { generateToken, hashFingerprint } from '../../src/utilities/tokens.js';

// ───── FINGERPRINT ENFORCEMENT ──────────────────────────────

const VALID_FINGERPRINT = 'expected-client-fingerprint';

const createProbeApp = () => {
  const app = express();
  app.use(cookieParser());
  app.get('/probe', authorizeUser, (req: ICustomRequest, res: Response) => {
    res.status(200).json({ userId: req.user?.id });
  });
  return app;
};

describe('authorizeUser fingerprint enforcement', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('answers 403 when the token carries a fingerprint and the request omits it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const token = generateToken(
      { id: randomUUID(), is_admin: false, fingerprint: hashFingerprint(VALID_FINGERPRINT) },
      config.jwt_access_secret,
      '15m',
    );

    const response = await request(createProbeApp())
      .get('/probe')
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(403);
    expect(response.body).toEqual({
      message: 'Authentication Failed',
      error: 'Fingerprint Mismatch!',
    });
  });

  it('answers 403 when the request sends a mismatched fingerprint', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const token = generateToken(
      { id: randomUUID(), is_admin: false, fingerprint: hashFingerprint(VALID_FINGERPRINT) },
      config.jwt_access_secret,
      '15m',
    );

    const response = await request(createProbeApp())
      .get('/probe')
      .set('Authorization', `Bearer ${token}`)
      .set('x-fingerprint', 'wrong-fingerprint');

    expect(response.status).toBe(403);
    expect(response.body).toEqual({
      message: 'Authentication Failed',
      error: 'Fingerprint Mismatch!',
    });
  });

  it('answers 200 when the request sends the matching fingerprint', async () => {
    const userId = randomUUID();
    const token = generateToken(
      { id: userId, is_admin: false, fingerprint: hashFingerprint(VALID_FINGERPRINT) },
      config.jwt_access_secret,
      '15m',
    );

    const response = await request(createProbeApp())
      .get('/probe')
      .set('Authorization', `Bearer ${token}`)
      .set('x-fingerprint', VALID_FINGERPRINT);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ userId });
  });
});
