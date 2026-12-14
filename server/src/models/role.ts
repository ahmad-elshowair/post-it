import { PoolClient, QueryResult } from 'pg';
import pool from '../database/pool.js';
import { TPermission, TRole, TRoleWithPermissions, TUserRole } from '../types/role.js';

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

  /** Joins `externalClient` when provided; throws if the role is not found. */
  async getById(roleId: string, externalClient?: PoolClient): Promise<TRoleWithPermissions> {
    const connection = externalClient ?? (await pool.connect());
    const ownsConnection = !externalClient;
    try {
      const roleResult: QueryResult<TRole> = await connection.query(
        'SELECT role_id, name, description, is_system, created_at, updated_at FROM roles WHERE role_id = $1',
        [roleId],
      );

      if (roleResult.rowCount === 0) {
        throw new Error('Role not found');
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
      throw new Error(`Failed to create role: ${(error as Error).message}`, { cause: error });
    } finally {
      if (ownsTransaction) connection.release();
    }
  }

  /** Replaces description and permission set in one transaction (or joins `externalClient`). */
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
        throw new Error('Role not found');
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
      throw new Error(`Failed to update role: ${(error as Error).message}`, { cause: error });
    } finally {
      if (ownsTransaction) connection.release();
    }
  }

  /** System roles are rejected by a DB trigger; CASCADE removes user and permission mappings. */
  async delete(roleId: string, externalClient?: PoolClient): Promise<{ message: string }> {
    const connection = externalClient ?? (await pool.connect());
    const ownsTransaction = !externalClient;
    try {
      if (ownsTransaction) await connection.query('BEGIN');

      const result: QueryResult = await connection.query(
        'DELETE FROM roles WHERE role_id = $1 RETURNING role_id',
        [roleId],
      );

      if (result.rowCount === 0) {
        throw new Error('Role not found');
      }

      if (ownsTransaction) await connection.query('COMMIT');
      return { message: 'Role deleted successfully' };
    } catch (error) {
      if (ownsTransaction) await connection.query('ROLLBACK');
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

  /** Joins `externalClient` when provided; fails on duplicate assignment. */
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
      throw new Error(`Failed to assign role: ${(error as Error).message}`, { cause: error });
    } finally {
      if (ownsTransaction) connection.release();
    }
  }

  /** Joins `externalClient` when provided; throws if the assignment is absent. */
  async revokeRole(
    userId: string,
    roleId: string,
    externalClient?: PoolClient,
  ): Promise<{ message: string }> {
    const connection = externalClient ?? (await pool.connect());
    const ownsTransaction = !externalClient;
    try {
      if (ownsTransaction) await connection.query('BEGIN');

      const result: QueryResult = await connection.query(
        'DELETE FROM user_roles WHERE user_id = $1 AND role_id = $2 RETURNING user_id',
        [userId, roleId],
      );

      if (result.rowCount === 0) {
        throw new Error('Role assignment not found');
      }

      if (ownsTransaction) await connection.query('COMMIT');
      return { message: 'Role revoked successfully' };
    } catch (error) {
      if (ownsTransaction) await connection.query('ROLLBACK');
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
