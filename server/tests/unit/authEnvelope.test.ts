import { randomUUID } from 'node:crypto';
import cookieParser from 'cookie-parser';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import type { Response as SupertestResponse } from 'supertest';
import request from 'supertest';
import type { Test } from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import config from '../../src/configs/config.js';
import { AppError } from '../../src/utilities/appError.js';
import type { ICustomRequest } from '../../src/interfaces/ICustomRequest.js';
import requirePermission from '../../src/middlewares/auth/requirePermission.js';
import {
  authenticatedUserId,
  handleInvalidToken,
  sendAuthStatusResponse,
} from '../../src/utilities/auth-helpers.js';

// ───── AUTH LAYER RESPONSE ENVELOPE ──────────────────────────────

const USER_ID = randomUUID();
const PERMISSION = 'roles.manage';

// Each of the three stands between the auth layer and the database. Replaced, none builds a pool.
const collaborators = vi.hoisted(() => ({
  getUserPermissions: vi.fn(),
  cacheGet: vi.fn(),
  cacheSet: vi.fn(),
  getUserById: vi.fn(),
}));

vi.mock('../../src/controllers/factory.js', () => ({
  user_model: { getUserById: collaborators.getUserById },
  refresh_token_model: { rotateToken: vi.fn() },
}));

vi.mock('../../src/models/role.js', () => ({
  default: class {
    getUserPermissions = collaborators.getUserPermissions;
  },
}));

vi.mock('../../src/services/permissionCache.js', () => ({
  default: { get: collaborators.cacheGet, set: collaborators.cacheSet },
}));

const permissionApp = (withUser = true) => {
  const app = express();
  if (withUser) {
    app.use((req: ICustomRequest, _res: Response, next: NextFunction) => {
      req.user = { id: USER_ID };
      next();
    });
  }
  app.get('/probe', requirePermission(PERMISSION), (_req: Request, res: Response) => {
    res.sendStatus(204);
  });
  return app;
};

const statusApp = () => {
  const app = express();
  app.use(cookieParser());
  app.get('/invalid', (_req: Request, res: Response) => {
    handleInvalidToken(res, 'Token expired', USER_ID);
  });
  app.get('/status', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      await sendAuthStatusResponse(res, USER_ID, {
        access_token: 'access-sentinel',
        refresh_token: 'refresh-sentinel',
        fingerprint: 'fingerprint-sentinel',
        expiresAt: new Date('2026-12-31T00:00:00.000Z'),
      });
    } catch (error) {
      next(error);
    }
  });
  return app;
};

describe('requirePermission', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    collaborators.cacheGet.mockResolvedValue(null);
    collaborators.cacheSet.mockResolvedValue(undefined);
    collaborators.getUserPermissions.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe.each([
    {
      name: 'no user on the request',
      status: 401,
      body: { message: 'Authentication Required', error: 'Missing user context' },
      send: (): Test => request(permissionApp(false)).get('/probe'),
    },
    {
      name: 'a cached empty permission list',
      status: 403,
      body: { message: 'Forbidden', error: 'Insufficient permissions' },
      arrange: (): void => {
        collaborators.cacheGet.mockResolvedValue([]);
      },
      send: (): Test => request(permissionApp()).get('/probe'),
    },
    {
      name: 'a cached list without the permission',
      status: 403,
      body: { message: 'Forbidden', error: 'Insufficient permissions' },
      arrange: (): void => {
        collaborators.cacheGet.mockResolvedValue(['other.permission']);
      },
      send: (): Test => request(permissionApp()).get('/probe'),
    },
    {
      name: 'an empty permission list read from the database',
      status: 403,
      body: { message: 'Forbidden', error: 'Insufficient permissions' },
      arrange: (): void => {
        collaborators.getUserPermissions.mockResolvedValue([]);
      },
      send: (): Test => request(permissionApp()).get('/probe'),
    },
    {
      name: 'a permission list read from the database without the permission',
      status: 403,
      body: { message: 'Forbidden', error: 'Insufficient permissions' },
      arrange: (): void => {
        collaborators.getUserPermissions.mockResolvedValue(['other.permission']);
      },
      send: (): Test => request(permissionApp()).get('/probe'),
    },
  ])('answers $name', ({ status, body, arrange, send }) => {
    it(`with ${status}, success false and its fields as before`, async () => {
      arrange?.();

      const response = await send();

      expect(response.status).toBe(status);
      expect(response.body).toEqual({ success: false, ...body });
    });
  });

  // Classified where every other failure is, so that a pool checkout that timed out is a 503 here too, and not
  // the 500 this middleware used to answer for it.
  it('hands a failure of its own to the error middleware instead of answering for it', async () => {
    collaborators.getUserPermissions.mockRejectedValue(new Error('offline'));
    const forwarded: unknown[] = [];
    const classify = (error: unknown, _req: Request, res: Response, _next: NextFunction): void => {
      forwarded.push(error);
      res.sendStatus(503);
    };
    const app = permissionApp();
    app.use(classify);

    const response = await request(app).get('/probe');

    expect(forwarded).toEqual([expect.objectContaining({ message: 'offline' })]);
    expect(response.status).toBe(503);
  });

  it.each([
    {
      source: 'the cache',
      arrange: (): void => {
        collaborators.cacheGet.mockResolvedValue([PERMISSION]);
      },
    },
    {
      source: 'the database',
      arrange: (): void => {
        collaborators.getUserPermissions.mockResolvedValue([PERMISSION]);
      },
    },
  ])('lets the request through on the permission from $source', async ({ arrange }) => {
    arrange();

    const response = await request(permissionApp()).get('/probe');

    expect(response.status).toBe(204);
  });
});

describe('the auth status helpers', () => {
  const csrfCookieOf = (response: SupertestResponse): string | undefined => {
    const setCookie: unknown = response.headers['set-cookie'];
    const cookie = (Array.isArray(setCookie) ? setCookie.map(String) : []).find((value) =>
      value.startsWith('csrf_token='),
    );
    return cookie?.split(';')[0].slice('csrf_token='.length);
  };

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    collaborators.getUserById.mockResolvedValue({
      user_id: USER_ID,
      email: 'status@example.com',
      is_admin: false,
      user_name: 'status_user',
      first_name: 'Status',
      last_name: 'User',
      picture: null,
      cover: null,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    { name: 'without a user id', userId: undefined, status: 401 },
    { name: 'with a user id', userId: USER_ID, status: 403 },
  ])(
    'handleInvalidToken answers $name with success false and its fields as before',
    async ({ userId, status }) => {
      const app = express();
      app.get('/invalid', (_req: Request, res: Response) => {
        handleInvalidToken(res, 'Token expired', userId);
      });

      const response = await request(app).get('/invalid');

      expect(response.status).toBe(status);
      expect(response.body).toEqual({
        success: false,
        message: 'Authentication failed: Token expired!',
        authenticated: false,
      });
    },
  );

  it('sendAuthStatusResponse answers 401 with success false when the user cannot be read', async () => {
    collaborators.getUserById.mockRejectedValue(new Error('offline sentinel'));

    const response = await request(statusApp()).get('/status');

    expect(response.status).toBe(401);
    expect(response.body).toEqual({
      success: false,
      message: 'Authentication failed: [AUTH HELPERS] Failed to fetch user data offline sentinel',
      authenticated: false,
    });
  });

  it('sendAuthStatusResponse answers 200 with success true, the user and the rotated session', async () => {
    const response = await request(statusApp()).get('/status');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      success: true,
      message: 'Authentication successful: Tokens refreshed and rotated!',
      authenticated: true,
      user: {
        user_id: USER_ID,
        email: 'status@example.com',
        is_admin: false,
        user_name: 'status_user',
        first_name: 'Status',
        last_name: 'User',
        picture: null,
        cover: null,
      },
      ...(config.csrf_protection_enabled && { csrf: expect.stringMatching(/^[0-9a-f]{64}$/) }),
      fingerprint: 'fingerprint-sentinel',
      expiresAt: '2026-12-31T00:00:00.000Z',
    });

    if (config.csrf_protection_enabled) {
      expect(csrfCookieOf(response)).toBe(response.body.csrf);
    }
  });
});

describe('authenticatedUserId', () => {
  const requestWith = (user: ICustomRequest['user']): ICustomRequest =>
    ({ user }) as ICustomRequest;

  it('returns the id of the user the authentication middleware put on the request', () => {
    expect(authenticatedUserId(requestWith({ id: USER_ID }))).toBe(USER_ID);
  });

  it.each([
    { name: 'no user', user: undefined },
    { name: 'a user without an id', user: { is_admin: false } },
  ])(
    'throws AppError 401 for $name, which is a route mounted without the middleware',
    ({ user }) => {
      let thrown: unknown;
      try {
        authenticatedUserId(requestWith(user));
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(AppError);
      expect((thrown as AppError).status).toBe(401);
      expect((thrown as AppError).message).toBe('Authentication Required');
    },
  );
});
