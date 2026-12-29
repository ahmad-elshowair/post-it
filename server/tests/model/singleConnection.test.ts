import { randomUUID } from 'node:crypto';
import type { NextFunction, Response } from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import reportsController from '../../src/controllers/reports.controller.js';
import {
  auth_model,
  post_model,
  refresh_token_model,
  user_model,
} from '../../src/controllers/factory.js';
import pool from '../../src/database/pool.js';
import { ICustomRequest } from '../../src/interfaces/ICustomRequest.js';
import RoleModel from '../../src/models/role.js';
import { emptyPool, queryOne, useTestDatabase } from '../helpers/db.js';
import {
  TEST_PASSWORD,
  createPost,
  createUser,
  createUsers,
  grantRole,
  seededRoleId,
} from '../helpers/fixtures.js';

// ───── ONE CONNECTION PER TRANSACTION ──────────────────────────────

useTestDatabase();

const role_model = new RoleModel();

// A second checkout waits this long for the only connection before the pool refuses it: a nested checkout ends
// as that refusal, and a method that needs none answers long before.
const NESTED_CHECKOUT_TIMEOUT_MS = 1_000;

const CONFIGURED_MAXIMUM: number = pool.options.max;
const CONFIGURED_TIMEOUT_MS: number | undefined = pool.options.connectionTimeoutMillis;

beforeEach(async () => {
  await emptyPool();
  pool.options.max = 1;
  pool.options.connectionTimeoutMillis = NESTED_CHECKOUT_TIMEOUT_MS;
});

afterEach(async () => {
  pool.options.max = CONFIGURED_MAXIMUM;
  pool.options.connectionTimeoutMillis = CONFIGURED_TIMEOUT_MS;
  await emptyPool();
});

type TModerationHandler = (
  req: ICustomRequest,
  res: Response,
  next: NextFunction,
) => Promise<unknown>;

/** Two active super admins, so that removing or suspending the first is allowed. */
const activeSuperAdmins = async (): Promise<{ target: string; other: string; roleId: string }> => {
  const [target, other] = await createUsers(2);
  const roleId = await grantRole(target.user_id, 'super_admin');
  await grantRole(other.user_id, 'super_admin');
  return { target: target.user_id, other: other.user_id, roleId };
};

const insertReport = (reporterId: string, status: 'pending' | 'dismissed'): Promise<string> =>
  queryOne<{ report_id: string }>(
    `INSERT INTO reports (reporter_id, target_type, target_id, reason, status)
     VALUES ($1, 'post', $2, 'other', $3)
     RETURNING report_id`,
    [reporterId, randomUUID(), status],
  ).then((row) => {
    if (row === null) {
      throw new Error('The report was not inserted');
    }
    return row.report_id;
  });

const moderationRequest = (reportId: string, actorId: string): ICustomRequest =>
  ({
    params: { id: reportId },
    body: {},
    user: { id: actorId },
    ip: '127.0.0.1',
  }) as unknown as ICustomRequest;

/** Run a moderation handler the way Express would and return the response it wrote and what it handed to `next`. */
const runModeration = async (
  handler: TModerationHandler,
  reportId: string,
  actorId: string,
): Promise<{ status: ReturnType<typeof vi.fn>; next: ReturnType<typeof vi.fn> }> => {
  const json = vi.fn();
  const status = vi.fn(() => ({ json }));
  const next = vi.fn();

  await handler(moderationRequest(reportId, actorId), { status } as unknown as Response, next);

  return { status, next };
};

describe('a pool of one connection', () => {
  it('lets UserModel.update finish', async () => {
    const user = await createUser();

    const updated = await user_model.update(user.user_id, {
      user_name: user.user_name,
      email: user.email,
      password: TEST_PASSWORD,
      current_password: TEST_PASSWORD,
      first_name: 'Renamed',
      last_name: user.last_name ?? 'Last',
    });

    expect(updated).toMatchObject({ user_id: user.user_id, first_name: 'Renamed' });
  });

  it('lets UserModel.delete finish for a super admin whom another active super admin outlives', async () => {
    const { target, other } = await activeSuperAdmins();

    await expect(user_model.delete(target)).resolves.toEqual({
      message: 'User deleted successfully',
    });
    expect(await queryOne('SELECT user_id FROM users WHERE user_id = $1', [target])).toBeNull();
    expect(await queryOne('SELECT user_id FROM users WHERE user_id = $1', [other])).not.toBeNull();
  });

  it('lets UserModel.updateOnlineStatus finish', async () => {
    const user = await createUser();

    await expect(user_model.updateOnlineStatus(user.user_id, true)).resolves.toMatchObject({
      user_id: user.user_id,
      is_online: true,
    });
  });

  it('lets PostModel.update finish', async () => {
    const author = await createUser();
    const post = await createPost({ user_id: author.user_id });

    await expect(
      post_model.update(post.post_id, {
        user_id: post.user_id,
        description: 'Edited',
        image: post.image ?? '',
        updated_at: new Date(),
      }),
    ).resolves.toMatchObject({ post_id: post.post_id, description: 'Edited' });
  });

  it('lets PostModel.delete finish', async () => {
    const author = await createUser();
    const post = await createPost({ user_id: author.user_id });

    await expect(post_model.delete(post.post_id)).resolves.toEqual({
      message: `POST: ${post.post_id} HAS BEEN DELETED !`,
    });
    expect(
      await queryOne('SELECT post_id FROM posts WHERE post_id = $1', [post.post_id]),
    ).toBeNull();
  });

  it('lets the login of an offline user finish', async () => {
    const user = await createUser({ is_online: false });

    await expect(auth_model.login(user.email, TEST_PASSWORD)).resolves.toMatchObject({
      user_id: user.user_id,
      is_online: true,
    });
  });

  it('lets RefreshTokenModel.rotateToken finish', async () => {
    const user = await createUser();
    const consumedHash = randomUUID();
    await refresh_token_model.createToken(
      user.user_id,
      consumedHash,
      new Date(Date.now() + 60_000),
    );

    const successorId = await refresh_token_model.rotateToken(
      user.user_id,
      consumedHash,
      randomUUID(),
      new Date(Date.now() + 60_000),
    );

    expect(
      await queryOne('SELECT user_id FROM refresh_tokens WHERE token_id = $1', [successorId]),
    ).toEqual({
      user_id: user.user_id,
    });
  });

  it('lets RoleModel.revokeRole finish on a connection of its own', async () => {
    const { target, roleId } = await activeSuperAdmins();

    await expect(role_model.revokeRole(target, roleId)).resolves.toEqual({
      message: 'Role revoked successfully',
    });
  });

  it("lets RoleModel.revokeRole finish on the caller's connection", async () => {
    const { target, roleId } = await activeSuperAdmins();
    const connection = await pool.connect();
    try {
      await connection.query('BEGIN');
      await role_model.revokeRole(target, roleId, connection);
      await connection.query('COMMIT');
    } finally {
      connection.release();
    }

    expect(
      await queryOne('SELECT user_id FROM user_roles WHERE user_id = $1 AND role_id = $2', [
        target,
        roleId,
      ]),
    ).toBeNull();
  });

  it("lets RoleModel.assignRole of 'banned' finish on a connection of its own", async () => {
    const { target, other } = await activeSuperAdmins();
    const bannedRoleId = await seededRoleId('banned');

    await expect(role_model.assignRole(target, bannedRoleId, other)).resolves.toMatchObject({
      user_id: target,
      role_id: bannedRoleId,
    });
  });

  it("lets RoleModel.assignRole of 'banned' finish on the caller's connection", async () => {
    const { target, other } = await activeSuperAdmins();
    const bannedRoleId = await seededRoleId('banned');
    const connection = await pool.connect();
    try {
      await connection.query('BEGIN');
      await role_model.assignRole(target, bannedRoleId, other, connection);
      await connection.query('COMMIT');
    } finally {
      connection.release();
    }

    expect(
      await queryOne('SELECT assigned_by FROM user_roles WHERE user_id = $1 AND role_id = $2', [
        target,
        bannedRoleId,
      ]),
    ).toEqual({ assigned_by: other });
  });
});

// ───── THE MODERATION HANDLERS ──────────────────────────────

// A handler that holds a connection while it looks a report up must do so on that connection.
describe('the moderation handlers on a pool of one connection', () => {
  it('dismiss a pending report, write its audit record and answer 200', async () => {
    const [reporter, moderator] = await createUsers(2);
    const reportId = await insertReport(reporter.user_id, 'pending');

    const { status, next } = await runModeration(
      reportsController.dismissReport,
      reportId,
      moderator.user_id,
    );

    expect(status).toHaveBeenCalledWith(200);
    expect(next).not.toHaveBeenCalled();
    expect(await queryOne('SELECT status FROM reports WHERE report_id = $1', [reportId])).toEqual({
      status: 'dismissed',
    });
    expect(
      await queryOne(
        'SELECT count(*)::int AS count FROM audit_log WHERE action = $1 AND entity_id = $2',
        ['report.dismiss', reportId],
      ),
    ).toEqual({ count: 1 });
  });

  it.each([
    { name: 'dismiss', handler: reportsController.dismissReport },
    { name: 'resolve', handler: reportsController.resolveReport },
  ])('$name of a report that is no longer pending answers 409', async ({ handler }) => {
    const [reporter, moderator] = await createUsers(2);
    const reportId = await insertReport(reporter.user_id, 'dismissed');

    const { status, next } = await runModeration(handler, reportId, moderator.user_id);

    expect(status).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ status: 409, message: 'Report is no longer pending' }),
    );
  });

  it('resolve of a report that does not exist answers 404', async () => {
    const [, moderator] = await createUsers(2);

    const { status, next } = await runModeration(
      reportsController.resolveReport,
      randomUUID(),
      moderator.user_id,
    );

    expect(status).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ status: 404, message: 'Report not found' }),
    );
  });
});
