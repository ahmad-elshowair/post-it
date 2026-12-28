import { randomBytes } from 'node:crypto';
import type { Application } from 'express';
import request from 'supertest';
import type { Test } from 'supertest';
import { TEST_FINGERPRINT, mintAccessToken } from './fixtures.js';
import type { TApiClient } from './types.js';

// ───── API TEST CLIENT ──────────────────────────────

/** The standard error envelope: `success: false`, the status and the message, and nothing else. */
export const standardError = (status: number, message: string): Record<string, unknown> => ({
  success: false,
  status,
  message,
});

/**
 * Without `userId` a request carries no credentials. With it, every request carries a minted Bearer token and
 * the `x-fingerprint` that token was minted with, and a mutating one also carries the `__Secure-csrf_token`
 * cookie and an `x-csrf-token` header of the same value.
 */
export function apiClient(app: Application, userId?: string): TApiClient {
  if (userId === undefined) {
    return {
      get: (path: string): Test => request(app).get(path),
      post: (path: string): Test => request(app).post(path),
      patch: (path: string): Test => request(app).patch(path),
      put: (path: string): Test => request(app).put(path),
      delete: (path: string): Test => request(app).delete(path),
    };
  }

  const token = mintAccessToken(userId);
  const csrfToken = randomBytes(32).toString('hex');

  const withAuth = (testRequest: Test, mutating: boolean): Test => {
    testRequest.set('Authorization', `Bearer ${token}`).set('x-fingerprint', TEST_FINGERPRINT);
    if (mutating) {
      testRequest.set('Cookie', `__Secure-csrf_token=${csrfToken}`).set('x-csrf-token', csrfToken);
    }
    return testRequest;
  };

  return {
    get: (path: string): Test => withAuth(request(app).get(path), false),
    post: (path: string): Test => withAuth(request(app).post(path), true),
    patch: (path: string): Test => withAuth(request(app).patch(path), true),
    put: (path: string): Test => withAuth(request(app).put(path), true),
    delete: (path: string): Test => withAuth(request(app).delete(path), true),
  };
}
