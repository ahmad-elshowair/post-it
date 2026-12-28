import { NextFunction, Response } from 'express';
import RoleModel from '../models/role.js';
import pool from '../database/pool.js';
import { emitAudit } from '../services/auditEmitter.js';
import permissionCache from '../services/permissionCache.js';
import { ICustomRequest } from '../interfaces/ICustomRequest.js';
import { sendResponse } from '../utilities/response.js';

const roleModel = new RoleModel();

// ───── ROLE & PERMISSION LISTS ──────────────────────────────

/**
 * List all roles with their permission sets.
 * @route GET /api/roles
 * @returns 200 with array of roles
 */
const listRoles = async (_req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const roles = await roleModel.index();
    return sendResponse.success(res, roles, 200);
  } catch (error) {
    next(error);
  }
};

/**
 * @route GET /api/roles/permissions
 * @returns 200 with array of permissions
 */
const listPermissions = async (_req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const permissions = await roleModel.getAllPermissions();
    return sendResponse.success(res, permissions, 200);
  } catch (error) {
    next(error);
  }
};

// ───── ROLE CREATE, UPDATE & DELETE ──────────────────────────────

/**
 * Create a new custom role with selected permissions.
 * @route POST /api/roles
 * @returns 201 with the created role, 400 on validation failure, 409 on duplicate
 */
const createRole = async (req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const { name, description, permissionIds } = req.body;
    const actorId = req.user?.id;

    if (!name || !description) {
      return sendResponse.error(res, 'name and description are required', 400);
    }

    if (!Array.isArray(permissionIds)) {
      return sendResponse.error(res, 'permissionIds must be an array', 400);
    }

    const connection = await pool.connect();
    try {
      await connection.query('BEGIN');

      const role = await roleModel.create(name, description, permissionIds, connection);

      await emitAudit({
        client: connection,
        actorId: actorId!,
        actorType: 'user',
        action: 'role.create',
        entityType: 'role',
        entityId: role.role_id,
        previousValues: null,
        newValues: { name: role.name, description: role.description, permissionIds },
        ipAddress: req.ip,
      });

      await connection.query('COMMIT');
      return sendResponse.success(res, role, 201);
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally {
      connection.release();
    }
  } catch (error) {
    next(error);
  }
};

/**
 * Update a custom role's description and permissions.
 * @route PUT /api/roles/:id
 * @returns 200 with updated role, 400 on validation failure
 */
const updateRole = async (req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const { description, permissionIds } = req.body;
    const actorId = req.user?.id;

    if (!description) {
      return sendResponse.error(res, 'description is required', 400);
    }

    if (!Array.isArray(permissionIds)) {
      return sendResponse.error(res, 'permissionIds must be an array', 400);
    }

    const connection = await pool.connect();
    try {
      await connection.query('BEGIN');

      const previousRole = await roleModel.getById(id, connection);
      const previousValues = {
        description: previousRole.description,
        permissionIds: previousRole.permissions.map((p) => p.permission_id),
      };

      const role = await roleModel.update(id, description, permissionIds, connection);

      await emitAudit({
        client: connection,
        actorId: actorId!,
        actorType: 'user',
        action: 'role.update',
        entityType: 'role',
        entityId: id,
        previousValues,
        newValues: { description, permissionIds },
        ipAddress: req.ip,
      });

      await connection.query('COMMIT');
      await permissionCache.invalidateAll();
      return sendResponse.success(res, role, 200);
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally {
      connection.release();
    }
  } catch (error) {
    next(error);
  }
};

/**
 * System roles are protected at the DB trigger level.
 * @route DELETE /api/roles/:id
 * @returns 200 with confirmation, 403 for a system-defined role
 */
const deleteRole = async (req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const actorId = req.user?.id;

    const connection = await pool.connect();
    try {
      await connection.query('BEGIN');

      const previousRole = await roleModel.getById(id, connection);
      const previousValues = {
        name: previousRole.name,
        description: previousRole.description,
        is_system: previousRole.is_system,
      };

      await roleModel.delete(id, connection);

      await emitAudit({
        client: connection,
        actorId: actorId!,
        actorType: 'user',
        action: 'role.delete',
        entityType: 'role',
        entityId: id,
        previousValues,
        newValues: null,
        ipAddress: req.ip,
      });

      await connection.query('COMMIT');
      await permissionCache.invalidateAll();
      return sendResponse.success(res, { message: 'Role deleted successfully' }, 200);
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally {
      connection.release();
    }
  } catch (error) {
    next(error);
  }
};

// ───── ROLE ASSIGNMENT & REVOCATION ──────────────────────────────

/**
 * @route POST /api/roles/:userId/assign
 * @returns 200 with the assignment record, 400 if roleId is missing, 403 when assigning `banned` would leave
 *   no active super admin, 404 for a user or a role that does not exist, 409 on duplicate
 */
const assignRole = async (req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const { userId } = req.params;
    const { roleId } = req.body;
    const assignedBy = req.user?.id;

    if (!roleId) {
      return sendResponse.error(res, 'roleId is required', 400);
    }

    const connection = await pool.connect();
    try {
      await connection.query('BEGIN');

      const assignment = await roleModel.assignRole(userId, roleId, assignedBy!, connection);

      const assignedRole = await roleModel.getById(roleId, connection);

      await emitAudit({
        client: connection,
        actorId: assignedBy!,
        actorType: 'user',
        action: 'role.assign',
        entityType: 'user_role',
        entityId: userId,
        previousValues: null,
        newValues: {
          role_id: roleId,
          role_name: assignedRole.name,
          assigned_by: assignedBy,
        },
        ipAddress: req.ip,
      });

      await connection.query('COMMIT');
      await permissionCache.invalidate(userId);
      return sendResponse.success(res, assignment, 200);
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally {
      connection.release();
    }
  } catch (error) {
    next(error);
  }
};

/**
 * @route POST /api/roles/:userId/revoke
 * @returns 200 with confirmation, 400 if roleId is missing, 403 when the revocation would leave no active
 *   super admin, 404 for a user, a role or an assignment that does not exist
 */
const revokeRole = async (req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const { userId } = req.params;
    const { roleId } = req.body;
    const revokedBy = req.user?.id;

    if (!roleId) {
      return sendResponse.error(res, 'roleId is required', 400);
    }

    const connection = await pool.connect();
    try {
      await connection.query('BEGIN');

      const revokedRole = await roleModel.getById(roleId, connection);
      const previousValues = {
        role_id: roleId,
        role_name: revokedRole.name,
      };

      const result = await roleModel.revokeRole(userId, roleId, connection);

      await emitAudit({
        client: connection,
        actorId: revokedBy!,
        actorType: 'user',
        action: 'role.revoke',
        entityType: 'user_role',
        entityId: userId,
        previousValues,
        newValues: null,
        ipAddress: req.ip,
      });

      await connection.query('COMMIT');
      await permissionCache.invalidate(userId);
      return sendResponse.success(res, result, 200);
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally {
      connection.release();
    }
  } catch (error) {
    next(error);
  }
};

export default {
  listRoles,
  listPermissions,
  createRole,
  updateRole,
  deleteRole,
  assignRole,
  revokeRole,
};
