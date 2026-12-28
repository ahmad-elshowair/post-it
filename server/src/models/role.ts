import { PoolClient, QueryResult } from 'pg';
import pool from '../database/pool.js';
import { TPermission, TRole, TRoleWithPermissions, TUserRole } from '../types/role.js';
import { AppError } from '../utilities/appError.js';
import { classifyPgError } from '../utilities/pgError.js';

// A refusal of a unique key, found through whatever wrapped the database error.
const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Error && classifyPgError(error).pgCode === '23505';

class RoleModel {
  async index(): Promise<TRoleWithPermissions[]> {
    const connection: PoolClient = await pool.connect();
    try {
      const rolesResult: QueryResult<TRole> = await connection.query(
        'SELECT role_id, name, description, is_system, created_at, updated_at FROM roles ORDER BY name ASC',
      );

      if (rolesResult.rowCount === 0) {
        return [];
      }

      const permsResult: QueryResult<{ role_id: string } & TPermission> = await connection.query(
        `SELECT rp.role_id, p.permission_id, p.name, p.description, p.resource, p.action, p.created_at
         FROM role_permissions rp
         JOIN permissions p ON rp.permission_id = p.permission_id`,
      );

      const permsByRole = new Map<string, TPermission[]>();
      for (const row of permsResult.rows) {
        const { role_id, ...perm } = row;
        const list = permsByRole.get(role_id) ?? [];
        list.push(perm);
        permsByRole.set(role_id, list);
      }

      return rolesResult.rows.map((role) => ({
        ...role,
        permissions: permsByRole.get(role.role_id) ?? [],
      }));
    } catch (error) {
      throw new Error(`Failed to list roles: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }

  /**
   * Joins `externalClient` when provided.
   * @throws AppError (404) if no role has that ID
   */
  async getById(roleId: string, externalClient?: PoolClient): Promise<TRoleWithPermissions> {
    const connection = externalClient ?? (await pool.connect());
    const ownsConnection = !externalClient;
    try {
      const roleResult: QueryResult<TRole> = await connection.query(
        'SELECT role_id, name, description, is_system, created_at, updated_at FROM roles WHERE role_id = $1',
        [roleId],
      );

      if (roleResult.rowCount === 0) {
        throw new AppError('Role not found', 404);
      }

      const permsResult: QueryResult<TPermission> = await connection.query(
        `SELECT p.permission_id, p.name, p.description, p.resource, p.action, p.created_at
         FROM role_permissions rp
         JOIN permissions p ON rp.permission_id = p.permission_id
         WHERE rp.role_id = $1`,
        [roleId],
      );

      return { ...roleResult.rows[0], permissions: permsResult.rows };
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      throw new Error(`Failed to get role: ${(error as Error).message}`, { cause: error });
    } finally {
      if (ownsConnection) connection.release();
    }
  }

  async getByName(name: string): Promise<TRole | null> {
    const connection: PoolClient = await pool.connect();
    try {
      const result: QueryResult<TRole> = await connection.query(
        'SELECT role_id, name, description, is_system, created_at, updated_at FROM roles WHERE name = $1',
        [name],
      );
      return result.rowCount === 0 ? null : result.rows[0];
    } catch (error) {
      throw new Error(`Failed to get role by name: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }

  /** Creates a custom role and assigns permissions in one transaction (or joins `externalClient`). */
  async create(
    name: string,
    description: string,
    permissionIds: string[],
    externalClient?: PoolClient,
  ): Promise<TRoleWithPermissions> {
    const connection = externalClient ?? (await pool.connect());
    const ownsTransaction = !externalClient;
    try {
      if (ownsTransaction) await connection.query('BEGIN');

      const insertResult: QueryResult<TRole> = await connection.query(
        `INSERT INTO roles (name, description)
         VALUES ($1, $2)
         RETURNING role_id, name, description, is_system, created_at, updated_at`,
        [name, description],
      );

      const role = insertResult.rows[0];

      if (permissionIds.length > 0) {
        const values = permissionIds.map((_, i) => `($1, $${i + 2})`).join(', ');
        await connection.query(
          `INSERT INTO role_permissions (role_id, permission_id) VALUES ${values}`,
          [role.role_id, ...permissionIds],
        );
      }

      if (ownsTransaction) await connection.query('COMMIT');

      const permsResult: QueryResult<TPermission> = await connection.query(
        `SELECT p.permission_id, p.name, p.description, p.resource, p.action, p.created_at
         FROM role_permissions rp
         JOIN permissions p ON rp.permission_id = p.permission_id
         WHERE rp.role_id = $1`,
        [role.role_id],
      );

      return { ...role, permissions: permsResult.rows };
    } catch (error) {
      if (ownsTransaction) await connection.query('ROLLBACK');
      if (isUniqueViolation(error)) {
        throw new AppError('A role with this name already exists', 409, true, { cause: error });
      }
      throw new Error(`Failed to create role: ${(error as Error).message}`, { cause: error });
    } finally {
      if (ownsTransaction) connection.release();
    }
  }

  /**
   * Replaces description and permission set in one transaction (or joins `externalClient`).
   * @throws AppError (404) if no role has that ID
   */
  async update(
    roleId: string,
    description: string,
    permissionIds: string[],
    externalClient?: PoolClient,
  ): Promise<TRoleWithPermissions> {
    const connection = externalClient ?? (await pool.connect());
    const ownsTransaction = !externalClient;
    try {
      if (ownsTransaction) await connection.query('BEGIN');

      const updateResult: QueryResult<TRole> = await connection.query(
        `UPDATE roles SET description = $1, updated_at = NOW()
         WHERE role_id = $2
         RETURNING role_id, name, description, is_system, created_at, updated_at`,
        [description, roleId],
      );

      if (updateResult.rowCount === 0) {
        throw new AppError('Role not found', 404);
      }

      await connection.query('DELETE FROM role_permissions WHERE role_id = $1', [roleId]);

      if (permissionIds.length > 0) {
        const values = permissionIds.map((_, i) => `($1, $${i + 2})`).join(', ');
        await connection.query(
          `INSERT INTO role_permissions (role_id, permission_id) VALUES ${values}`,
          [roleId, ...permissionIds],
        );
      }

      if (ownsTransaction) await connection.query('COMMIT');

      const permsResult: QueryResult<TPermission> = await connection.query(
        `SELECT p.permission_id, p.name, p.description, p.resource, p.action, p.created_at
         FROM role_permissions rp
         JOIN permissions p ON rp.permission_id = p.permission_id
         WHERE rp.role_id = $1`,
        [roleId],
      );

      return { ...updateResult.rows[0], permissions: permsResult.rows };
    } catch (error) {
      if (ownsTransaction) await connection.query('ROLLBACK');
      if (error instanceof AppError) {
        throw error;
      }
      throw new Error(`Failed to update role: ${(error as Error).message}`, { cause: error });
    } finally {
      if (ownsTransaction) connection.release();
    }
  }

  /**
   * Refuses a system role before the database trigger that refuses it too; CASCADE removes user and permission
   * mappings.
   * @throws AppError (404) if no role has that ID, (403) for a system role
   */
  async delete(roleId: string, externalClient?: PoolClient): Promise<{ message: string }> {
    const connection = externalClient ?? (await pool.connect());
    const ownsTransaction = !externalClient;
    try {
      if (ownsTransaction) await connection.query('BEGIN');

      const existing: QueryResult<Pick<TRole, 'is_system'>> = await connection.query(
        'SELECT is_system FROM roles WHERE role_id = $1',
        [roleId],
      );

      if (existing.rowCount === 0) {
        throw new AppError('Role not found', 404);
      }
      if (existing.rows[0].is_system) {
        throw new AppError('Cannot delete system-defined role', 403);
      }

      const result: QueryResult = await connection.query(
        'DELETE FROM roles WHERE role_id = $1 RETURNING role_id',
        [roleId],
      );

      if (result.rowCount === 0) {
        throw new AppError('Role not found', 404);
      }

      if (ownsTransaction) await connection.query('COMMIT');
      return { message: 'Role deleted successfully' };
    } catch (error) {
      if (ownsTransaction) await connection.query('ROLLBACK');
      if (error instanceof AppError) {
        throw error;
      }
      throw new Error(`Failed to delete role: ${(error as Error).message}`, { cause: error });
    } finally {
      if (ownsTransaction) connection.release();
    }
  }

  async getAllPermissions(): Promise<TPermission[]> {
    const connection: PoolClient = await pool.connect();
    try {
      const result: QueryResult<TPermission> = await connection.query(
        'SELECT permission_id, name, description, resource, action, created_at FROM permissions ORDER BY resource, action',
      );
      return result.rows;
    } catch (error) {
      throw new Error(`Failed to get permissions: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }

  async getUserRoles(userId: string): Promise<TRole[]> {
    const connection: PoolClient = await pool.connect();
    try {
      const result: QueryResult<TRole> = await connection.query(
        `SELECT r.role_id, r.name, r.description, r.is_system, r.created_at, r.updated_at
         FROM user_roles ur
         JOIN roles r ON ur.role_id = r.role_id
         WHERE ur.user_id = $1`,
        [userId],
      );
      return result.rows;
    } catch (error) {
      throw new Error(`Failed to get user roles: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }

  /** Resolves union of role permissions; returns `[]` for `'banned'` users (deny-first, FR-024 spec 005). */
  async getUserPermissions(userId: string): Promise<string[]> {
    const connection: PoolClient = await pool.connect();
    try {
      const bannedResult: QueryResult = await connection.query(
        `SELECT 1 FROM user_roles ur
         JOIN roles r ON ur.role_id = r.role_id
         WHERE ur.user_id = $1 AND r.name = 'banned'`,
        [userId],
      );

      if (bannedResult.rowCount !== 0 && bannedResult.rowCount !== null) {
        return [];
      }

      const result: QueryResult<{ name: string }> = await connection.query(
        `SELECT DISTINCT p.name
         FROM user_roles ur
         JOIN role_permissions rp ON ur.role_id = rp.role_id
         JOIN permissions p ON rp.permission_id = p.permission_id
         WHERE ur.user_id = $1`,
        [userId],
      );

      return result.rows.map((r) => r.name);
    } catch (error) {
      throw new Error(`Failed to get user permissions: ${(error as Error).message}`, {
        cause: error,
      });
    } finally {
      connection.release();
    }
  }

  private async assertUserExists(userId: string, connection: PoolClient): Promise<void> {
    const result = await connection.query('SELECT 1 FROM users WHERE user_id = $1', [userId]);

    if (result.rowCount === 0) {
      throw new AppError('User not found', 404);
    }
  }

  // Throws AppError (404) when no role has that ID.
  private async roleName(roleId: string, connection: PoolClient): Promise<string> {
    const result: QueryResult<Pick<TRole, 'name'>> = await connection.query(
      'SELECT name FROM roles WHERE role_id = $1',
      [roleId],
    );

    if (result.rowCount === 0) {
      throw new AppError('Role not found', 404);
    }
    return result.rows[0].name;
  }

  // Read ahead of the write, so that an already banned holder is a duplicate and never a last-active refusal.
  private async assertNotAssigned(
    userId: string,
    roleId: string,
    connection: PoolClient,
  ): Promise<void> {
    const result = await connection.query(
      'SELECT 1 FROM user_roles WHERE user_id = $1 AND role_id = $2',
      [userId, roleId],
    );

    if ((result.rowCount ?? 0) > 0) {
      throw new AppError('User already has this role', 409);
    }
  }

  /**
   * Runs on the caller's open transaction, which holds the lock until it ends: two attempts made at once take
   * turns, and the second reads what the first committed.
   * @param userId - the user about to lose the role, their standing or their account
   * @throws AppError (403) when that would leave no `super_admin` holder who is not `banned`
   */
  async assertNotLastActiveSuperAdmin(client: PoolClient, userId: string): Promise<void> {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('post_it:super_admin_guard'))`);

    const result: QueryResult<{
      holds_super_admin: boolean;
      is_banned: boolean;
      another_active_holder: boolean;
    }> = await client.query(
      `WITH holder AS (
         SELECT ur.user_id, r.name
         FROM user_roles ur
         JOIN roles r ON r.role_id = ur.role_id
         WHERE r.name IN ('super_admin', 'banned')
       )
       SELECT EXISTS (SELECT 1 FROM holder WHERE user_id = $1 AND name = 'super_admin')
                AS holds_super_admin,
              EXISTS (SELECT 1 FROM holder WHERE user_id = $1 AND name = 'banned') AS is_banned,
              EXISTS (
                SELECT 1 FROM holder other
                WHERE other.name = 'super_admin'
                  AND other.user_id <> $1
                  AND NOT EXISTS (
                    SELECT 1 FROM holder banned
                    WHERE banned.user_id = other.user_id AND banned.name = 'banned'
                  )
              ) AS another_active_holder`,
      [userId],
    );

    const { holds_super_admin, is_banned, another_active_holder } = result.rows[0];

    if (holds_super_admin && !is_banned && !another_active_holder) {
      throw new AppError('Cannot remove or suspend the last active super_admin', 403);
    }
  }

  /**
   * Joins `externalClient` when provided.
   * @throws AppError (404) if the user or the role does not exist, (409) if the user already holds the role,
   *   (403) if assigning `banned` would leave no active super admin
   */
  async assignRole(
    userId: string,
    roleId: string,
    assignedBy: string,
    externalClient?: PoolClient,
  ): Promise<TUserRole> {
    const connection = externalClient ?? (await pool.connect());
    const ownsTransaction = !externalClient;
    try {
      if (ownsTransaction) await connection.query('BEGIN');

      await this.assertUserExists(userId, connection);
      const roleName = await this.roleName(roleId, connection);
      await this.assertNotAssigned(userId, roleId, connection);
      if (roleName === 'banned') {
        await this.assertNotLastActiveSuperAdmin(connection, userId);
      }

      const result: QueryResult<TUserRole> = await connection.query(
        `INSERT INTO user_roles (user_id, role_id, assigned_by)
         VALUES ($1, $2, $3)
         RETURNING user_id, role_id, assigned_by, assigned_at`,
        [userId, roleId, assignedBy],
      );

      if (ownsTransaction) await connection.query('COMMIT');
      return result.rows[0];
    } catch (error) {
      if (ownsTransaction) await connection.query('ROLLBACK');
      if (error instanceof AppError) {
        throw error;
      }
      if (isUniqueViolation(error)) {
        throw new AppError('User already has this role', 409, true, { cause: error });
      }
      throw new Error(`Failed to assign role: ${(error as Error).message}`, { cause: error });
    } finally {
      if (ownsTransaction) connection.release();
    }
  }

  /**
   * Joins `externalClient` when provided.
   * @throws AppError (404) if the user or the role does not exist or the user does not hold the role, (403) if
   *   revoking `super_admin` would leave no active super admin
   */
  async revokeRole(
    userId: string,
    roleId: string,
    externalClient?: PoolClient,
  ): Promise<{ message: string }> {
    const connection = externalClient ?? (await pool.connect());
    const ownsTransaction = !externalClient;
    try {
      if (ownsTransaction) await connection.query('BEGIN');

      await this.assertUserExists(userId, connection);
      const roleName = await this.roleName(roleId, connection);
      if (roleName === 'super_admin') {
        await this.assertNotLastActiveSuperAdmin(connection, userId);
      }

      const result: QueryResult = await connection.query(
        'DELETE FROM user_roles WHERE user_id = $1 AND role_id = $2 RETURNING user_id',
        [userId, roleId],
      );

      if (result.rowCount === 0) {
        throw new AppError('Role assignment not found', 404);
      }

      if (ownsTransaction) await connection.query('COMMIT');
      return { message: 'Role revoked successfully' };
    } catch (error) {
      if (ownsTransaction) await connection.query('ROLLBACK');
      if (error instanceof AppError) {
        throw error;
      }
      throw new Error(`Failed to revoke role: ${(error as Error).message}`, { cause: error });
    } finally {
      if (ownsTransaction) connection.release();
    }
  }

  async hasRole(userId: string, roleName: string): Promise<boolean> {
    const connection: PoolClient = await pool.connect();
    try {
      const result: QueryResult = await connection.query(
        `SELECT 1 FROM user_roles ur
         JOIN roles r ON ur.role_id = r.role_id
         WHERE ur.user_id = $1 AND r.name = $2`,
        [userId, roleName],
      );
      return (result.rowCount ?? 0) > 0;
    } catch (error) {
      throw new Error(`Failed to check role: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }

  /** Checks `resource.action` permission across roles; `'banned'` users always return `false`. */
  async hasPermission(userId: string, permissionName: string): Promise<boolean> {
    const connection: PoolClient = await pool.connect();
    try {
      const bannedResult: QueryResult = await connection.query(
        `SELECT 1 FROM user_roles ur
         JOIN roles r ON ur.role_id = r.role_id
         WHERE ur.user_id = $1 AND r.name = 'banned'`,
        [userId],
      );

      if ((bannedResult.rowCount ?? 0) > 0) {
        return false;
      }

      const result: QueryResult = await connection.query(
        `SELECT 1
         FROM user_roles ur
         JOIN role_permissions rp ON ur.role_id = rp.role_id
         JOIN permissions p ON rp.permission_id = p.permission_id
         WHERE ur.user_id = $1 AND p.name = $2`,
        [userId, permissionName],
      );

      return (result.rowCount ?? 0) > 0;
    } catch (error) {
      throw new Error(`Failed to check permission: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }
}

export default RoleModel;
