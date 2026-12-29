import { randomBytes } from 'node:crypto';
import request from 'supertest';
import type { Response, Test } from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import app from '../../src/app.js';
import { refresh_token_model } from '../../src/controllers/factory.js';
import { hashFingerprint } from '../../src/utilities/tokens.js';
import passwords from '../../src/utilities/passwords.js';
import { apiClient, carriesPasswordHash, standardError } from '../helpers/api.js';
import { queryOne, queryRows, useTestDatabase } from '../helpers/db.js';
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
    expect(carriesPasswordHash(response.body)).toBe(false);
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
      success: false,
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
      success: false,
      message: 'Authentication failed: Token has been revoked or not found in database!!',
      authenticated: false,
    });
    expect(await activeSessions(userId)).toBe(0);
  });
});

describe('GET /api/auth/is-authenticated', () => {
  it('answers 200 with success true, the user and the rotated session', async () => {
    const user = await createUser();
    const session = await signIn(user.email);

    const response = await request(app)
      .get('/api/auth/is-authenticated')
      .set('Authorization', `Bearer ${session.accessToken}`)
      .set('x-fingerprint', session.fingerprint)
      .set('Cookie', `refresh_token=${session.refreshToken}; x-fingerprint=${session.fingerprint}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      success: true,
      message: 'Authentication successful: Tokens refreshed and rotated!',
      authenticated: true,
      user: {
        user_id: user.user_id,
        email: user.email,
        is_admin: false,
        user_name: user.user_name,
        first_name: user.first_name,
        last_name: user.last_name,
        picture: '',
        cover: '',
      },
      csrf: expect.stringMatching(/^[0-9a-f]{64}$/),
      fingerprint: expect.any(String),
      expiresAt: expect.any(String),
    });
    expect(carriesPasswordHash(response.body)).toBe(false);
  });
});

describe('POST /api/auth/register', () => {
  const registrationOf = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    user_name: `user_${randomBytes(6).toString('hex')}`,
    email: `${randomBytes(8).toString('hex')}@example.com`,
    password: TEST_PASSWORD,
    first_name: 'First',
    last_name: 'Last',
    ...overrides,
  });

  const register = (overrides: Record<string, unknown> = {}): Test =>
    apiClient(app).post('/api/auth/register').send(registrationOf(overrides));

  const storedNamesOf = async (
    userName: string,
  ): Promise<{ first_name: string; last_name: string } | null> =>
    queryOne<{ first_name: string; last_name: string }>(
      'SELECT first_name, last_name FROM users WHERE user_name = $1',
      [userName],
    );

  it('stores a first name and a last name as typed, with the apostrophe and the ampersand', async () => {
    const userName = `obrien_${randomBytes(4).toString('hex')}`;

    const response = await register({
      user_name: userName,
      first_name: "O'Brien",
      last_name: 'Tom & Jerry',
    });

    expect(response.status).toBe(201);
    expect(response.body.data.user).toMatchObject({
      user_name: userName,
      first_name: "O'Brien",
      last_name: 'Tom & Jerry',
    });
    expect(await storedNamesOf(userName)).toEqual({
      first_name: "O'Brien",
      last_name: 'Tom & Jerry',
    });
    expect(carriesPasswordHash(response.body)).toBe(false);
  });

  it('stores a name without the whitespace around it', async () => {
    const userName = `padded_${randomBytes(4).toString('hex')}`;

    const response = await register({ user_name: `  ${userName}  `, first_name: '  Ann  ' });

    expect(response.status).toBe(201);
    expect(await storedNamesOf(userName)).toEqual({ first_name: 'Ann', last_name: 'Last' });
  });

  it.each([
    { name: 'a user name with a space', overrides: { user_name: 'bad name' } },
    { name: 'a user name with a dot', overrides: { user_name: 'name.dot' } },
    { name: 'a user name of 31 characters', overrides: { user_name: 'a'.repeat(31) } },
    { name: 'a user name of 5 characters', overrides: { user_name: 'a'.repeat(5) } },
    { name: 'a first name of 51 characters', overrides: { first_name: 'f'.repeat(51) } },
    { name: 'a last name of 51 characters', overrides: { last_name: 'l'.repeat(51) } },
    { name: 'a password of 65 characters', overrides: { password: 'p'.repeat(65) } },
  ])('answers 400 to $name, and stores nothing', async ({ overrides }) => {
    const response = await register(overrides);

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ success: false });
    expect(await queryRows('SELECT user_id FROM users')).toHaveLength(0);
  });

  it.each([
    { name: 'a user name of exactly 30 characters', overrides: { user_name: 'a'.repeat(30) } },
    {
      name: 'a first name and a last name of exactly 50 characters',
      overrides: { first_name: 'f'.repeat(50), last_name: 'l'.repeat(50) },
    },
    { name: 'a password of exactly 64 characters', overrides: { password: 'p'.repeat(64) } },
    {
      name: 'a user name with an underscore and a hyphen',
      overrides: { user_name: 'under_score-9' },
    },
  ])('accepts $name', async ({ overrides }) => {
    const response = await register(overrides);

    expect(response.status).toBe(201);
    expect(await queryRows('SELECT user_id FROM users')).toHaveLength(1);
  });

  it('lets an account registered before these rules log in with its long name and its long password', async () => {
    const legacyPassword = 'L'.repeat(80);
    const user = await createUser({
      user_name: 'legacy_user_with_a_name_longer_than_thirty_characters',
      password: passwords.hashPassword(legacyPassword),
    });

    const response = await login(user.email, legacyPassword);

    expect(response.status).toBe(200);
    expect(carriesPasswordHash(response.body)).toBe(false);
  });
});
