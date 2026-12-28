import request from 'supertest';
import type { Response, Test } from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import app from '../../src/app.js';
import { refresh_token_model } from '../../src/controllers/factory.js';
import { hashFingerprint } from '../../src/utilities/tokens.js';
import passwords from '../../src/utilities/passwords.js';
import { apiClient, standardError } from '../helpers/api.js';
import { queryOne, useTestDatabase } from '../helpers/db.js';
import { TEST_PASSWORD, createUser, grantRole } from '../helpers/fixtures.js';

// ───── AUTH API ──────────────────────────────

useTestDatabase();

afterEach(() => {
  vi.restoreAllMocks();
});

const INVALID_CREDENTIALS = 'Invalid email or password';
const WRONG_PASSWORD = 'NotThePassword1!';

const login = (email: string, password: string): Test =>
  apiClient(app).post('/api/auth/login').send({ email, password });

// Supertest types the header as one string; Node delivers `Set-Cookie` as one entry per cookie.
const cookieValue = (response: Response, name: string): string => {
  const prefix = `${name}=`;
  const setCookie: unknown = response.headers['set-cookie'];
  const cookie = (Array.isArray(setCookie) ? setCookie.map(String) : []).find((value) =>
    value.startsWith(prefix),
  );

  if (cookie === undefined) {
    throw new Error(`No "${name}" cookie was set`);
  }
  return cookie.split(';')[0].slice(prefix.length);
};

type TSession = { accessToken: string; fingerprint: string; refreshToken: string };

/** What a browser holds after signing in: the three cookies of the response. */
const signIn = async (email: string): Promise<TSession> => {
  const response = await login(email, TEST_PASSWORD);

  if (response.status !== 200) {
    throw new Error(`Sign-in answered ${String(response.status)}`);
  }
  return {
    accessToken: cookieValue(response, 'access_token'),
    fingerprint: cookieValue(response, 'x-fingerprint'),
    refreshToken: cookieValue(response, 'refresh_token'),
  };
};

const activeSessions = async (userId: string): Promise<number> =>
  (
    await queryOne<{ count: number }>(
      'SELECT count(*)::int AS count FROM refresh_tokens WHERE user_id = $1 AND is_revoked = false',
      [userId],
    )
  )?.count ?? -1;

describe('POST /api/auth/login', () => {
  it('answers 200 with the user and sets the session cookies', async () => {
    const user = await createUser();

    const response = await login(user.email, TEST_PASSWORD);

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      success: true,
      data: {
        user: { user_id: user.user_id },
        fingerprint: expect.any(String),
      },
    });
    expect(cookieValue(response, 'refresh_token')).toEqual(expect.any(String));
  });

  it('answers an unknown email and a wrong password byte for byte alike, after the same password check', async () => {
    const user = await createUser();
    const checkPassword = vi.spyOn(passwords, 'checkPassword');

    const unknownEmail = await login('nobody@example.com', TEST_PASSWORD);
    const wrongPassword = await login(user.email, WRONG_PASSWORD);

    expect(unknownEmail.status).toBe(401);
    expect(wrongPassword.text).toBe(unknownEmail.text);
    expect(unknownEmail.body).toEqual(standardError(401, INVALID_CREDENTIALS));

    expect(checkPassword).toHaveBeenCalledTimes(2);
    const [[unknownSent, unknownCheckedAgainst], [wrongSent, wrongCheckedAgainst]] =
      checkPassword.mock.calls;
    // Compared as booleans, so that a failure cannot print a hash.
    expect(unknownSent === TEST_PASSWORD).toBe(true);
    expect(unknownCheckedAgainst === passwords.getDummyHash()).toBe(true);
    expect(wrongSent === WRONG_PASSWORD).toBe(true);
    expect(wrongCheckedAgainst === user.password).toBe(true);
  });

  it('answers a suspended account the same 401 for a wrong password, and 403 only for the right one', async () => {
    const user = await createUser();
    await grantRole(user.user_id, 'banned');
    const unknownEmail = await login('nobody@example.com', TEST_PASSWORD);

    const wrongPassword = await login(user.email, WRONG_PASSWORD);
    const rightPassword = await login(user.email, TEST_PASSWORD);

    expect(wrongPassword.text).toBe(unknownEmail.text);
    expect(rightPassword.status).toBe(403);
    expect(rightPassword.body).toEqual(standardError(403, 'Account is suspended'));
  });

  it.each<{ name: string; email: string; password: string }>([
    { name: 'a malformed email', email: 'not-an-email', password: TEST_PASSWORD },
    {
      name: 'a password below the minimum length',
      email: 'somebody@example.com',
      password: '12345',
    },
  ])('answers 400 for $name before any password is checked', async ({ email, password }) => {
    const checkPassword = vi.spyOn(passwords, 'checkPassword');

    const response = await login(email, password);

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ success: false });
    expect(checkPassword).not.toHaveBeenCalled();
  });
});

describe('a consumed refresh token presented again', () => {
  /** A user with a session whose token a rotation already consumed, and two sessions still live. */
  const userWithConsumedSession = async () => {
    const user = await createUser();
    const consumed = await signIn(user.email);

    const rotation = await request(app)
      .post('/api/auth/refresh-token')
      .set(
        'Cookie',
        `refresh_token=${consumed.refreshToken}; x-fingerprint=${consumed.fingerprint}`,
      );

    if (rotation.status !== 200) {
      throw new Error(`The rotation answered ${String(rotation.status)}`);
    }
    await refresh_token_model.createToken(
      user.user_id,
      hashFingerprint('another-device'),
      new Date(Date.now() + 60_000),
    );

    return { userId: user.user_id, consumed };
  };

  it('answers 403 and revokes every session of the user on POST /api/auth/refresh-token', async () => {
    const { userId, consumed } = await userWithConsumedSession();
    expect(await activeSessions(userId)).toBe(2);

    const replay = await request(app)
      .post('/api/auth/refresh-token')
      .set(
        'Cookie',
        `refresh_token=${consumed.refreshToken}; x-fingerprint=${consumed.fingerprint}`,
      );

    expect(replay.status).toBe(403);
    expect(replay.body).toEqual({
      message: 'Authentication failed: Token has been revoked or expired!!',
      authenticated: false,
    });
    expect(await activeSessions(userId)).toBe(0);
  });

  it('answers 403 and revokes every session of the user on GET /api/auth/is-authenticated', async () => {
    const { userId, consumed } = await userWithConsumedSession();
    expect(await activeSessions(userId)).toBe(2);

    const replay = await request(app)
      .get('/api/auth/is-authenticated')
      .set('Authorization', `Bearer ${consumed.accessToken}`)
      .set('x-fingerprint', consumed.fingerprint)
      .set(
        'Cookie',
        `refresh_token=${consumed.refreshToken}; x-fingerprint=${consumed.fingerprint}`,
      );

    expect(replay.status).toBe(403);
    expect(replay.body).toEqual({
      message: 'Authentication failed: Token has been revoked or not found in database!!',
      authenticated: false,
    });
    expect(await activeSessions(userId)).toBe(0);
  });
});
