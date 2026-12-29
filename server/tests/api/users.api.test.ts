import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import app from '../../src/app.js';
import { apiClient, carriesPasswordHash, standardError } from '../helpers/api.js';
import { queryOne, queryRows, useTestDatabase } from '../helpers/db.js';
import { TEST_PASSWORD, createUser, createUsers } from '../helpers/fixtures.js';

// ───── USERS API ──────────────────────────────

useTestDatabase();

afterEach(() => {
  vi.restoreAllMocks();
});

// The columns of `users` as the API may show them: everything but the password hash, and in public the
// email address too.
const PUBLIC_USER_FIELDS = [
  'bio',
  'city',
  'cover',
  'created_at',
  'first_name',
  'home_town',
  'is_admin',
  'is_online',
  'last_name',
  'marital_status',
  'number_of_followers',
  'number_of_followings',
  'picture',
  'updated_at',
  'user_id',
  'user_name',
];
const SELF_USER_FIELDS = [
  ...PUBLIC_USER_FIELDS.slice(0, 4),
  'email',
  ...PUBLIC_USER_FIELDS.slice(4),
];

const sortedKeys = (value: Record<string, unknown>): string[] => Object.keys(value).sort();

type TCredential = { email: string; password: string };

const credentialOf = async (userId: string): Promise<TCredential | null> =>
  queryOne<TCredential>('SELECT email, password FROM users WHERE user_id = $1', [userId]);

/** Compared as one boolean, so that a failed assertion prints no hash. */
const credentialIs = async (userId: string, expected: TCredential | null): Promise<boolean> => {
  const actual = await credentialOf(userId);
  return actual?.email === expected?.email && actual?.password === expected?.password;
};

const expectCredentialUnchanged = async (
  userId: string,
  before: TCredential | null,
): Promise<void> => {
  expect(await credentialIs(userId, before)).toBe(true);
};

const NEW_PASSWORD = 'AnotherPassword456!';
const WRONG_PASSWORD = 'NotThePassword1!';

describe('GET /api/users', () => {
  it('lists users without a password hash or an email address, and with every other field', async () => {
    const [alice, bob] = await createUsers(2);

    const response = await apiClient(app, alice.user_id).get('/api/users');

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    const users = response.body.data as Record<string, unknown>[];
    expect(users.map((user) => user.user_id).sort()).toEqual([alice.user_id, bob.user_id].sort());
    for (const user of users) {
      expect(sortedKeys(user)).toEqual(PUBLIC_USER_FIELDS);
    }
    expect(carriesPasswordHash(response.body)).toBe(false);
  });

  it('answers 401 without credentials', async () => {
    const response = await apiClient(app).get('/api/users');

    expect(response.status).toBe(401);
    expect(response.body).toMatchObject({ success: false });
  });
});

describe('GET /api/users/:user_name', () => {
  it('returns a user without a password hash or an email address, and with every other field', async () => {
    const [alice, bob] = await createUsers(2);

    const response = await apiClient(app, alice.user_id).get(`/api/users/${bob.user_name}`);

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(sortedKeys(response.body.data)).toEqual(PUBLIC_USER_FIELDS);
    expect(response.body.data.user_id).toBe(bob.user_id);
    expect(carriesPasswordHash(response.body)).toBe(false);
  });

  it('returns the caller their own profile as publicly as any other', async () => {
    const user = await createUser();

    const response = await apiClient(app, user.user_id).get(`/api/users/${user.user_name}`);

    expect(response.status).toBe(200);
    expect(sortedKeys(response.body.data)).toEqual(PUBLIC_USER_FIELDS);
  });

  it('answers 404 for a name no user has', async () => {
    const user = await createUser();

    const response = await apiClient(app, user.user_id).get(
      `/api/users/${randomBytes(6).toString('hex')}`,
    );

    expect(response.status).toBe(404);
    expect(response.body).toEqual(standardError(404, 'User not found'));
  });
});

describe('PUT /api/users/update/:user_id', () => {
  const updateAs = (userId: string, payload: Record<string, unknown>) =>
    apiClient(app, userId).put(`/api/users/update/${userId}`).send(payload);

  it('returns the updated profile with the email address and without the password hash', async () => {
    const user = await createUser();

    const response = await updateAs(user.user_id, { bio: 'New bio', first_name: 'Renamed' });

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(sortedKeys(response.body.data)).toEqual(SELF_USER_FIELDS);
    expect(response.body.data).toMatchObject({
      user_id: user.user_id,
      email: user.email,
      bio: 'New bio',
      first_name: 'Renamed',
    });
    expect(carriesPasswordHash(response.body)).toBe(false);
  });

  it('updates non-credential fields without the current password', async () => {
    const user = await createUser();

    const response = await updateAs(user.user_id, { bio: 'No password needed', city: 'Hanoi' });

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ bio: 'No password needed', city: 'Hanoi' });
  });

  it('accepts the email the user already holds without the current password', async () => {
    const user = await createUser();

    const response = await updateAs(user.user_id, { email: user.email, bio: 'Same address' });

    expect(response.status).toBe(200);
  });

  it.each([
    {
      name: 'a new password',
      payload: (): Record<string, unknown> => ({ password: NEW_PASSWORD }),
    },
    {
      name: 'a new email address',
      payload: (): Record<string, unknown> => ({
        email: `moved_${randomBytes(4).toString('hex')}@example.com`,
      }),
    },
  ])(
    'answers 400 when $name is sent without the current password, and changes nothing',
    async ({ payload }) => {
      const user = await createUser();
      const before = await credentialOf(user.user_id);

      const response = await updateAs(user.user_id, payload());

      expect(response.status).toBe(400);
      expect(response.body).toEqual(
        standardError(400, 'Current password is required to change email or password'),
      );
      await expectCredentialUnchanged(user.user_id, before);
    },
  );

  it.each([
    { name: 'an empty string', current_password: '' },
    { name: 'a number', current_password: 123456 },
    { name: 'null', current_password: null },
  ])(
    'answers 400 when the current password is $name, and changes nothing',
    async ({ current_password }) => {
      const user = await createUser();
      const before = await credentialOf(user.user_id);

      const response = await updateAs(user.user_id, { password: NEW_PASSWORD, current_password });

      expect(response.status).toBe(400);
      expect(response.body).toEqual(
        standardError(400, 'Current password is required to change email or password'),
      );
      await expectCredentialUnchanged(user.user_id, before);
    },
  );

  it.each([
    {
      name: 'a new password',
      payload: (): Record<string, unknown> => ({ password: NEW_PASSWORD }),
    },
    {
      name: 'a new email address',
      payload: (): Record<string, unknown> => ({
        email: `moved_${randomBytes(4).toString('hex')}@example.com`,
      }),
    },
  ])(
    'answers 401 when $name is sent with a wrong current password, and changes nothing',
    async ({ payload }) => {
      const user = await createUser();
      const before = await credentialOf(user.user_id);

      const response = await updateAs(user.user_id, {
        ...payload(),
        current_password: WRONG_PASSWORD,
      });

      expect(response.status).toBe(401);
      expect(response.body).toEqual(standardError(401, 'Current password is incorrect'));
      await expectCredentialUnchanged(user.user_id, before);
    },
  );

  it('changes the password with the current password, and the old one stops working', async () => {
    const user = await createUser();

    const response = await updateAs(user.user_id, {
      password: NEW_PASSWORD,
      current_password: TEST_PASSWORD,
    });

    expect(response.status).toBe(200);
    const after = await credentialOf(user.user_id);
    expect(after?.password === user.password).toBe(false);
    const login = (password: string) =>
      apiClient(app).post('/api/auth/login').send({ email: user.email, password });
    expect((await login(TEST_PASSWORD)).status).toBe(401);
    expect((await login(NEW_PASSWORD)).status).toBe(200);
  });

  it('changes the email address with the current password', async () => {
    const user = await createUser();
    const newEmail = `moved_${randomBytes(4).toString('hex')}@example.com`;

    const response = await updateAs(user.user_id, {
      email: newEmail,
      current_password: TEST_PASSWORD,
    });

    expect(response.status).toBe(200);
    expect((await credentialOf(user.user_id))?.email === newEmail).toBe(true);
    expect(
      (
        await apiClient(app)
          .post('/api/auth/login')
          .send({ email: newEmail, password: TEST_PASSWORD })
      ).status,
    ).toBe(200);
  });

  it('refuses to update the profile of another user', async () => {
    const [alice, bob] = await createUsers(2);
    const rowsOfBob = (): Promise<{ bio: string }[]> =>
      queryRows<{ bio: string }>('SELECT bio FROM users WHERE user_id = $1', [bob.user_id]);
    const before = await rowsOfBob();

    const response = await apiClient(app, alice.user_id)
      .put(`/api/users/update/${bob.user_id}`)
      .send({ bio: 'Not mine' });

    expect(response.status).toBe(403);
    expect(await rowsOfBob()).toEqual(before);
  });
});
