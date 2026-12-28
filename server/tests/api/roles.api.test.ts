import { randomUUID } from 'node:crypto';
import type { Test } from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import app from '../../src/app.js';
import pool from '../../src/database/pool.js';
import { apiClient, standardError } from '../helpers/api.js';
import { queryOne, queryRows, useTestDatabase } from '../helpers/db.js';
import { createUser, createUsers, grantRole, seededRoleId } from '../helpers/fixtures.js';

// ───── ROLES API ──────────────────────────────

useTestDatabase();

// The reset before each test leaves the role tables as they are, so a role created here would outlive its test.
afterEach(async () => {
  await pool.query('DELETE FROM roles WHERE is_system = FALSE');
});

const LAST_ACTIVE_SUPER_ADMIN = 'Cannot remove or suspend the last active super_admin';
const RUNS = 100;

/** A fresh user who holds `super_admin`, and `banned` as well when asked. */
const superAdmin = async (banned = false): Promise<string> => {
  const user = await createUser();
  await grantRole(user.user_id, 'super_admin');
  if (banned) {
    await grantRole(user.user_id, 'banned');
  }
  return user.user_id;
};

/** A fresh user who may assign roles without holding `super_admin`: the only actor who can reach the sole holder. */
const delegatedAdministrator = async (): Promise<string> => {
  const user = await createUser();
  await pool.query(
    `WITH new_role AS (
       INSERT INTO roles (name, description) VALUES ($1, 'May assign roles') RETURNING role_id
     ),
     granted AS (
       INSERT INTO role_permissions (role_id, permission_id)
       SELECT new_role.role_id, p.permission_id FROM new_role, permissions p
       WHERE p.name = 'roles.assign'
     )
     INSERT INTO user_roles (user_id, role_id) SELECT $2, role_id FROM new_role`,
    [`role_assign_${randomUUID().replaceAll('-', '')}`, user.user_id],
  );
  return user.user_id;
};

const holdsRole = async (userId: string, roleName: string): Promise<boolean> =>
  (
    await queryRows(
      `SELECT 1 FROM user_roles ur JOIN roles r ON r.role_id = ur.role_id
       WHERE ur.user_id = $1 AND r.name = $2`,
      [userId, roleName],
    )
  ).length > 0;

/**
 * Two fresh holders of `roleId`. The guard counts every active super admin in the system, so a race is about
 * its own pair only while no other pair exists: races run one at a time, each pair stripped afterwards.
 */
const holders = async (roleId: string): Promise<[string, string]> => {
  const userIds = (await createUsers(2)).map((user) => user.user_id);
  await pool.query('INSERT INTO user_roles (user_id, role_id) SELECT unnest($1::uuid[]), $2', [
    userIds,
    roleId,
  ]);
  return [userIds[0], userIds[1]];
};

/** Among `userIds`, those who hold `super_admin` and do not hold `banned`. */
const activeHolders = async (userIds: readonly string[]): Promise<string[]> =>
  (
    await queryRows<{ user_id: string }>(
      `SELECT ur.user_id FROM user_roles ur
       JOIN roles r ON r.role_id = ur.role_id
       WHERE r.name = 'super_admin' AND ur.user_id = ANY($1::uuid[])
         AND NOT EXISTS (
           SELECT 1 FROM user_roles b JOIN roles br ON br.role_id = b.role_id
           WHERE b.user_id = ur.user_id AND br.name = 'banned'
         )`,
      [userIds],
    )
  ).map((row) => row.user_id);

const accountExists = async (userId: string): Promise<boolean> =>
  (await queryOne('SELECT 1 FROM users WHERE user_id = $1', [userId])) !== null;

const revoke = (actorId: string, userId: string, roleId: string): Test =>
  apiClient(app, actorId).post(`/api/roles/${userId}/revoke`).send({ roleId });

const assign = (actorId: string, userId: string, roleId: string): Test =>
  apiClient(app, actorId).post(`/api/roles/${userId}/assign`).send({ roleId });

const deleteAccount = (userId: string): Test =>
  apiClient(app, userId).delete(`/api/users/delete/${userId}`);

const statusOf = async (request: Test): Promise<number> => (await request).status;

/** Two requests started in the same tick; their statuses afterwards, the smaller first. */
const together = async (
  request: () => Promise<number>,
  other: () => Promise<number>,
): Promise<string> => {
  const statuses = await Promise.all([request(), other()]);
  return statuses.sort((first, second) => first - second).join(',');
};

type TRace = (first: string, second: string) => Promise<string>;

/** Each holder removes the other, or their own account, in the same instant. */
const RACES: Record<string, TRace> = {
  revocations: async (first, second) => {
    const roleId = await seededRoleId('super_admin');
    return together(
      () => statusOf(revoke(first, second, roleId)),
      () => statusOf(revoke(second, first, roleId)),
    );
  },
  bans: async (first, second) => {
    const roleId = await seededRoleId('banned');
    return together(
      () => statusOf(assign(first, second, roleId)),
      () => statusOf(assign(second, first, roleId)),
    );
  },
  'account deletions': async (first, second) =>
    together(
      () => statusOf(deleteAccount(first)),
      () => statusOf(deleteAccount(second)),
    ),
};

describe('revoking super_admin', () => {
  it('lets a super admin give the role up while another active holder remains', async () => {
    const giver = await superAdmin();
    const other = await superAdmin();
    const roleId = await seededRoleId('super_admin');

    const response = await revoke(giver, giver, roleId);

    expect(response.status).toBe(200);
    expect(await holdsRole(giver, 'super_admin')).toBe(false);
    expect(await holdsRole(other, 'super_admin')).toBe(true);
  });

  it('lets a super admin revoke another holder while the revoker remains', async () => {
    const revoker = await superAdmin();
    const target = await superAdmin();
    const roleId = await seededRoleId('super_admin');

    const response = await revoke(revoker, target, roleId);

    expect(response.status).toBe(200);
    expect(await holdsRole(target, 'super_admin')).toBe(false);
    expect(await holdsRole(revoker, 'super_admin')).toBe(true);
  });

  it('refuses the only active holder and changes nothing', async () => {
    const sole = await superAdmin();
    const roleId = await seededRoleId('super_admin');

    const response = await revoke(sole, sole, roleId);

    expect(response.status).toBe(403);
    expect(response.body).toEqual(standardError(403, LAST_ACTIVE_SUPER_ADMIN));
    expect(await holdsRole(sole, 'super_admin')).toBe(true);
  });

  it('refuses an administrator who is not a super admin revoking the only active holder', async () => {
    const sole = await superAdmin();
    const administrator = await delegatedAdministrator();
    const roleId = await seededRoleId('super_admin');

    const response = await revoke(administrator, sole, roleId);

    expect(response.status).toBe(403);
    expect(response.body).toEqual(standardError(403, LAST_ACTIVE_SUPER_ADMIN));
    expect(await holdsRole(sole, 'super_admin')).toBe(true);
  });

  it('does not count a banned holder: refuses when the only other holder is banned', async () => {
    const sole = await superAdmin();
    await superAdmin(true);
    const roleId = await seededRoleId('super_admin');

    const response = await revoke(sole, sole, roleId);

    expect(response.status).toBe(403);
    expect(response.body).toEqual(standardError(403, LAST_ACTIVE_SUPER_ADMIN));
    expect(await holdsRole(sole, 'super_admin')).toBe(true);
  });

  it('answers 404 for a user who does not exist', async () => {
    const actor = await superAdmin();

    const response = await revoke(actor, randomUUID(), await seededRoleId('super_admin'));

    expect(response.status).toBe(404);
    expect(response.body).toEqual(standardError(404, 'User not found'));
  });

  it('answers 404 for a role that does not exist', async () => {
    const actor = await superAdmin();

    const response = await revoke(actor, actor, randomUUID());

    expect(response.status).toBe(404);
    expect(response.body).toEqual(standardError(404, 'Role not found'));
  });

  it('answers 404 when the user does not hold the role', async () => {
    const actor = await superAdmin();
    const user = await createUser();

    const response = await revoke(actor, user.user_id, await seededRoleId('super_admin'));

    expect(response.status).toBe(404);
    expect(response.body).toEqual(standardError(404, 'Role assignment not found'));
  });

  it('revokes a role other than super_admin from an ordinary user', async () => {
    const actor = await superAdmin();
    const user = await createUser();
    const moderatorRoleId = await grantRole(user.user_id, 'moderator');

    const response = await revoke(actor, user.user_id, moderatorRoleId);

    expect(response.status).toBe(200);
    expect(await holdsRole(user.user_id, 'moderator')).toBe(false);
  });
});

describe('assigning banned', () => {
  it('refuses the only active holder banning themselves and changes nothing', async () => {
    const sole = await superAdmin();
    const roleId = await seededRoleId('banned');

    const response = await assign(sole, sole, roleId);

    expect(response.status).toBe(403);
    expect(response.body).toEqual(standardError(403, LAST_ACTIVE_SUPER_ADMIN));
    expect(await holdsRole(sole, 'banned')).toBe(false);
  });

  it('refuses to ban the only active holder when another holder is already banned', async () => {
    const sole = await superAdmin();
    await superAdmin(true);
    const administrator = await delegatedAdministrator();

    const response = await assign(administrator, sole, await seededRoleId('banned'));

    expect(response.status).toBe(403);
    expect(response.body).toEqual(standardError(403, LAST_ACTIVE_SUPER_ADMIN));
    expect(await holdsRole(sole, 'banned')).toBe(false);
  });

  it('lets a holder be banned while another active holder remains', async () => {
    const target = await superAdmin();
    await superAdmin();
    const administrator = await delegatedAdministrator();

    const response = await assign(administrator, target, await seededRoleId('banned'));

    expect(response.status).toBe(200);
    expect(await holdsRole(target, 'banned')).toBe(true);
  });

  it('answers 404 for a user who does not exist', async () => {
    const administrator = await delegatedAdministrator();

    const response = await assign(administrator, randomUUID(), await seededRoleId('banned'));

    expect(response.status).toBe(404);
    expect(response.body).toEqual(standardError(404, 'User not found'));
  });

  it('answers 404 for a role that does not exist', async () => {
    const administrator = await delegatedAdministrator();
    const user = await createUser();

    const response = await assign(administrator, user.user_id, randomUUID());

    expect(response.status).toBe(404);
    expect(response.body).toEqual(standardError(404, 'Role not found'));
  });

  it('answers 409 for an already banned holder instead of a last-active refusal', async () => {
    const bannedHolder = await superAdmin(true);
    const administrator = await delegatedAdministrator();

    const response = await assign(administrator, bannedHolder, await seededRoleId('banned'));

    expect(response.status).toBe(409);
    expect(response.body).toEqual(standardError(409, 'User already has this role'));
  });

  it('answers 409 for a role the user already holds', async () => {
    const administrator = await delegatedAdministrator();
    const user = await createUser();
    const moderatorRoleId = await grantRole(user.user_id, 'moderator');

    const response = await assign(administrator, user.user_id, moderatorRoleId);

    expect(response.status).toBe(409);
    expect(response.body).toEqual(standardError(409, 'User already has this role'));
  });
});

describe('deleting the account', () => {
  it('refuses the only active holder and deletes nothing', async () => {
    const sole = await superAdmin();

    const response = await deleteAccount(sole);

    expect(response.status).toBe(403);
    expect(response.body).toEqual(standardError(403, LAST_ACTIVE_SUPER_ADMIN));
    expect(await accountExists(sole)).toBe(true);
  });

  it('refuses when the only other holder is banned', async () => {
    const sole = await superAdmin();
    await superAdmin(true);

    const response = await deleteAccount(sole);

    expect(response.status).toBe(403);
    expect(response.body).toEqual(standardError(403, LAST_ACTIVE_SUPER_ADMIN));
    expect(await accountExists(sole)).toBe(true);
  });

  it('lets a holder delete their account while another active holder remains', async () => {
    const holder = await superAdmin();
    await superAdmin();

    const response = await deleteAccount(holder);

    expect(response.status).toBe(200);
    expect(await accountExists(holder)).toBe(false);
  });
});

describe('role management', () => {
  it('answers 404 for a role that does not exist on update', async () => {
    const actor = apiClient(app, await superAdmin());

    const response = await actor
      .put(`/api/roles/${randomUUID()}`)
      .send({ description: 'Edited', permissionIds: [] });

    expect(response.status).toBe(404);
    expect(response.body).toEqual(standardError(404, 'Role not found'));
  });

  it('answers 404 for a role that does not exist on delete', async () => {
    const actor = apiClient(app, await superAdmin());

    const response = await actor.delete(`/api/roles/${randomUUID()}`);

    expect(response.status).toBe(404);
    expect(response.body).toEqual(standardError(404, 'Role not found'));
  });

  it('keeps answering 403 for a built-in role on delete', async () => {
    const actor = apiClient(app, await superAdmin());
    const moderatorRoleId = await seededRoleId('moderator');

    const response = await actor.delete(`/api/roles/${moderatorRoleId}`);

    expect(response.status).toBe(403);
    expect(response.body).toEqual(standardError(403, 'Cannot delete system-defined role'));
  });

  it('answers 409 for a name another role already has', async () => {
    const actor = apiClient(app, await superAdmin());
    const name = `role_${randomUUID().replaceAll('-', '')}`;
    const createRole = (): Test =>
      actor.post('/api/roles').send({ name, description: 'For a test', permissionIds: [] });

    expect((await createRole()).status).toBe(201);

    const duplicate = await createRole();

    expect(duplicate.status).toBe(409);
    expect(duplicate.body).toEqual(standardError(409, 'A role with this name already exists'));
  });
});

describe('two active holders acting at once', () => {
  it.each(Object.entries(RACES))(
    'leaves exactly one active holder in 100 races of mutual %s',
    async (_name, race) => {
      const superAdminRoleId = await seededRoleId('super_admin');
      const unfair: string[] = [];

      for (let run = 0; run < RUNS; run += 1) {
        const pair = await holders(superAdminRoleId);
        const statuses = await race(pair[0], pair[1]);
        const remaining = (await activeHolders(pair)).length;

        if (statuses !== '200,403' || remaining !== 1) {
          unfair.push(`run ${run}: statuses ${statuses}, ${remaining} active holder(s) left`);
        }

        await pool.query('DELETE FROM user_roles WHERE user_id = ANY($1::uuid[])', [pair]);
      }

      expect(unfair).toEqual([]);
    },
  );
});
