import { randomBytes, randomUUID } from 'node:crypto';
import express from 'express';
import type { Application, NextFunction, Request, Response } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import errorMiddleware from '../../src/middlewares/error.js';
import { validationMiddleware } from '../../src/middlewares/validation.js';
import { registerValidation } from '../../src/middlewares/validations/userAuth.js';
import UserModel from '../../src/models/user.js';
import passwords from '../../src/utilities/passwords.js';
import { carriesPasswordHash } from '../helpers/api.js';
import { queryOne, useTestDatabase } from '../helpers/db.js';
import { TEST_PASSWORD, createUser } from '../helpers/fixtures.js';
import { AppError } from '../../src/utilities/appError.js';

useTestDatabase();

const model = new UserModel();

// The columns of `users` a public read may return: everything but the password hash and the email address.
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

// ───── PROBES ──────────────────────────────

// A lost connection rejects with an error whose message names the host and the port of .env.test,
// so an assertion compares this shape and never the error itself.
const settle = (run: () => Promise<unknown>): Promise<Record<string, unknown>> =>
  run().then(
    () => ({ resolved: true }),
    (error: unknown) =>
      error instanceof AppError
        ? { rejected: 'AppError', status: error.status, message: error.message }
        : { rejected: error instanceof Error ? error.name : typeof error },
  );

const probeApp = (run: () => Promise<unknown>): Application => {
  const app = express();

  app.get('/', (_req: Request, res: Response, next: NextFunction) => {
    void run().then((data) => res.json(data), next);
  });
  app.use(errorMiddleware);

  return app;
};

const registerApp = (): Application => {
  const app = express();

  app.use(express.json());
  app.post('/', registerValidation, validationMiddleware, (_req: Request, res: Response) => {
    res.sendStatus(200);
  });

  return app;
};

const registrationOf = (userName: string): Record<string, string> => ({
  user_name: userName,
  email: `${randomBytes(8).toString('hex')}@example.com`,
  password: TEST_PASSWORD,
  first_name: 'First',
  last_name: 'Last',
});

// ───── A USER WHO DOES NOT EXIST ──────────────────────────────

const MISSING_USER_CALLS = [
  { name: 'getUserById', run: (): Promise<unknown> => model.getUserById(randomUUID()) },
  {
    name: 'getUserByUsername',
    run: (): Promise<unknown> =>
      model.getUserByUsername(`missing_${randomBytes(6).toString('hex')}`),
  },
  {
    name: 'update',
    run: (): Promise<unknown> =>
      model.update(randomUUID(), {
        user_name: 'missing_user',
        email: 'missing@example.com',
        password: TEST_PASSWORD,
        first_name: 'Missing',
        last_name: 'User',
      }),
  },
  { name: 'delete', run: (): Promise<unknown> => model.delete(randomUUID()) },
  {
    name: 'updateOnlineStatus',
    run: (): Promise<unknown> => model.updateOnlineStatus(randomUUID(), true),
  },
];

describe('a user who does not exist', () => {
  it.each(MISSING_USER_CALLS)(
    '$name throws AppError 404 "User not found", which the error middleware answers with 404',
    async ({ run }) => {
      expect(await settle(run)).toEqual({
        rejected: 'AppError',
        status: 404,
        message: 'User not found',
      });

      const response = await request(probeApp(run)).get('/');

      expect(response.status).toBe(404);
      expect(response.body).toMatchObject({
        success: false,
        status: 404,
        message: 'User not found',
      });
    },
  );
});

// ───── THE NAME CHECK OF registerValidation ──────────────────────────────

// checkUserNameExists tells a free name from a taken one by the words of the model's error.
describe('the name check of registerValidation', () => {
  it('accepts a name that no user has', async () => {
    const userName = `free_${randomBytes(6).toString('hex')}`;

    const response = await request(registerApp()).post('/').send(registrationOf(userName));

    expect(response.status).toBe(200);
  });

  it('rejects a name that a user has, with that one error', async () => {
    const user = await createUser();

    const response = await request(registerApp()).post('/').send(registrationOf(user.user_name));

    expect(response.status).toBe(400);
    const { errors } = response.body as { errors: Array<{ path: string; msg: string }> };
    expect(errors.map((error) => error.path)).toEqual(['user_name']);
    expect(/^USERNAME ALREADY EXISTS!+$/.test(errors[0].msg)).toBe(true);
  });
});

// ───── A USER WHO EXISTS ──────────────────────────────

describe('a user who exists', () => {
  it('update returns the row with the new first name, its email address and no password hash', async () => {
    const user = await createUser();

    const updated = await model.update(user.user_id, {
      first_name: 'Renamed',
      last_name: 'Renamed',
    });

    expect(updated).toMatchObject({
      user_id: user.user_id,
      email: user.email,
      first_name: 'Renamed',
    });
    expect(carriesPasswordHash(updated)).toBe(false);
    expect('password' in updated).toBe(false);
  });

  it('updateOnlineStatus returns the row online', async () => {
    const user = await createUser();

    const updated = await model.updateOnlineStatus(user.user_id, true);

    expect(updated).toMatchObject({ user_id: user.user_id, is_online: true });
  });

  it('delete answers with its message and the row is gone', async () => {
    const user = await createUser();

    await expect(model.delete(user.user_id)).resolves.toEqual({
      message: 'User deleted successfully',
    });
    expect(
      await queryOne('SELECT user_id FROM users WHERE user_id = $1', [user.user_id]),
    ).toBeNull();
  });
});

// ───── WHAT A READ OF USERS RETURNS ──────────────────────────────

// No read that reaches a response may carry the hash; getUserById is read by the session code, which needs
// the email address and the hash, and by no response.
describe('what a read of users returns', () => {
  it('getUserByUsername returns every column but the password hash and the email address', async () => {
    const user = await createUser();

    const row = await model.getUserByUsername(user.user_name);

    expect(row.user_id).toBe(user.user_id);
    expect(Object.keys(row).sort()).toEqual([...PUBLIC_USER_FIELDS]);
    expect(carriesPasswordHash(row)).toBe(false);
  });

  it('indexWithPagination returns every column but the password hash and the email address', async () => {
    const user = await createUser();

    const { users } = await model.indexWithPagination(10, '', 'next');

    expect(users.map((row) => row.user_id)).toEqual([user.user_id]);
    expect(Object.keys(users[0]).sort()).toEqual(PUBLIC_USER_FIELDS);
    expect(carriesPasswordHash(users)).toBe(false);
  });

  it('getUserById returns the whole row, hash included, for the code that verifies a credential', async () => {
    const user = await createUser();

    const row = await model.getUserById(user.user_id);

    expect(row.password === user.password).toBe(true);
    expect(row.email === user.email).toBe(true);
  });
});

// ───── A CREDENTIAL CHANGE ──────────────────────────────

describe('a credential change through update', () => {
  const NEW_PASSWORD = 'AnotherPassword456!';

  it('answers 404 for a user who does not exist before it asks for the current password', async () => {
    const outcome = await settle(() =>
      model.update(randomUUID(), { password: NEW_PASSWORD, current_password: TEST_PASSWORD }),
    );

    expect(outcome).toEqual({ rejected: 'AppError', status: 404, message: 'User not found' });
  });

  it.each([
    { name: 'omitted', payload: (): Record<string, unknown> => ({ password: NEW_PASSWORD }) },
    {
      name: 'an empty string',
      payload: (): Record<string, unknown> => ({ password: NEW_PASSWORD, current_password: '' }),
    },
    {
      name: 'a number',
      payload: (): Record<string, unknown> => ({ password: NEW_PASSWORD, current_password: 42 }),
    },
  ])(
    'throws AppError 400 when the current password is $name, and changes nothing',
    async ({ payload }) => {
      const user = await createUser();

      const outcome = await settle(() => model.update(user.user_id, payload()));

      expect(outcome).toEqual({
        rejected: 'AppError',
        status: 400,
        message: 'Current password is required to change email or password',
      });
      const stored = await model.getUserById(user.user_id);
      expect(stored.password === user.password).toBe(true);
    },
  );

  it('throws AppError 401 for a wrong current password, and changes nothing', async () => {
    const user = await createUser();

    const outcome = await settle(() =>
      model.update(user.user_id, {
        email: 'moved@example.com',
        current_password: 'NotThePassword1!',
      }),
    );

    expect(outcome).toEqual({
      rejected: 'AppError',
      status: 401,
      message: 'Current password is incorrect',
    });
    const stored = await model.getUserById(user.user_id);
    expect(stored.email === user.email).toBe(true);
  });

  it('asks for the current password only when the email address changes', async () => {
    const user = await createUser();

    const sameAddress = await model.update(user.user_id, { email: user.email, bio: 'Same' });

    expect(sameAddress.bio === 'Same').toBe(true);
  });

  it('sets the new password once the current password is proven', async () => {
    const user = await createUser();

    const updated = await model.update(user.user_id, {
      password: NEW_PASSWORD,
      current_password: TEST_PASSWORD,
    });

    const stored = await model.getUserById(user.user_id);
    expect(passwords.checkPassword(NEW_PASSWORD, stored.password)).toBe(true);
    expect(passwords.checkPassword(TEST_PASSWORD, stored.password)).toBe(false);
    expect(carriesPasswordHash(updated)).toBe(false);
  });
});
