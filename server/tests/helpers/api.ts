import { randomBytes } from 'node:crypto';
import type { Application } from 'express';
import request from 'supertest';
import type { Response, Test } from 'supertest';
import { TEST_FINGERPRINT, mintAccessToken } from './fixtures.js';
import type { TApiClient } from './types.js';

// ───── API TEST CLIENT ──────────────────────────────

/** The standard error envelope: `success: false`, the status and the message, and nothing else. */
export const standardError = (status: number, message: string): Record<string, unknown> => ({
  success: false,
  status,
  message,
});

// A bcrypt hash: the version, the cost, the salt and the digest.
const BCRYPT_HASH = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

function* stringsOf(value: unknown): Generator<string> {
  if (typeof value === 'string') {
    yield value;
  } else if (Array.isArray(value)) {
    for (const item of value) {
      yield* stringsOf(item);
    }
  } else if (value !== null && typeof value === 'object') {
    for (const item of Object.values(value)) {
      yield* stringsOf(item);
    }
  }
}

/**
 * Whether any string of a response body, at any depth, is a bcrypt hash: the shape of every password the
 * server stores. A boolean, so that a failed assertion prints neither the hash nor where it sat.
 */
export const carriesPasswordHash = (body: unknown): boolean =>
  [...stringsOf(body)].some((text) => BCRYPT_HASH.test(text));

/** Refuses a body that carries a password hash anywhere in it. Every response of `apiClient` passes here. */
const refusePasswordHash = (response: Response): void => {
  if (carriesPasswordHash(response.body)) {
    throw new Error(
      `A response carried a password hash: ${response.request.method} ${response.request.url}`,
    );
  }
};

/**
 * Without `userId` a request carries no credentials. With it, every request carries a minted Bearer token and
 * the `x-fingerprint` that token was minted with, and a mutating one also carries the `__Secure-csrf_token`
 * cookie and an `x-csrf-token` header of the same value. Every response is refused when its body carries a
 * password hash.
 */
export function apiClient(app: Application, userId?: string): TApiClient {
  if (userId === undefined) {
    return {
      get: (path: string): Test => request(app).get(path).expect(refusePasswordHash),
      post: (path: string): Test => request(app).post(path).expect(refusePasswordHash),
      patch: (path: string): Test => request(app).patch(path).expect(refusePasswordHash),
      put: (path: string): Test => request(app).put(path).expect(refusePasswordHash),
      delete: (path: string): Test => request(app).delete(path).expect(refusePasswordHash),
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
    get: (path: string): Test => withAuth(request(app).get(path).expect(refusePasswordHash), false),
    post: (path: string): Test =>
      withAuth(request(app).post(path).expect(refusePasswordHash), true),
    patch: (path: string): Test =>
      withAuth(request(app).patch(path).expect(refusePasswordHash), true),
    put: (path: string): Test => withAuth(request(app).put(path).expect(refusePasswordHash), true),
    delete: (path: string): Test =>
      withAuth(request(app).delete(path).expect(refusePasswordHash), true),
  };
}
