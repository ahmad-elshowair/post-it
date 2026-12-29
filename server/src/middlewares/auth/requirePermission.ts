import { NextFunction, Response } from 'express';
import RoleModel from '../../models/role.js';
import permissionCache from '../../services/permissionCache.js';
import { ICustomRequest } from '../../interfaces/ICustomRequest.js';

/**
 * Must be used after authorizeUser (req.user must be populated).
 * @param permissionName - e.g. 'roles.manage'
 * @returns 401 if no authenticated user is on the request, 403 if the user lacks the
 *   required permission or is banned; a failure of the cache or of the database is passed on to the
 *   error middleware, which classifies it
 */
const requirePermission = (permissionName: string) => {
  return async (req: ICustomRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.id) {
        res.status(401).json({
          success: false,
          message: 'Authentication Required',
          error: 'Missing user context',
        });
        return;
      }

      const userId = req.user.id;

      const cached = await permissionCache.get(userId);
      if (cached !== null) {
        if (cached.length === 0) {
          res
            .status(403)
            .json({ success: false, message: 'Forbidden', error: 'Insufficient permissions' });
          return;
        }

        if (!cached.includes(permissionName)) {
          res
            .status(403)
            .json({ success: false, message: 'Forbidden', error: 'Insufficient permissions' });
          return;
        }

        next();
        return;
      }

      const roleModel = new RoleModel();
      const permissions = await roleModel.getUserPermissions(userId);

      await permissionCache.set(userId, permissions);

      if (permissions.length === 0) {
        res
          .status(403)
          .json({ success: false, message: 'Forbidden', error: 'Insufficient permissions' });
        return;
      }

      if (!permissions.includes(permissionName)) {
        res
          .status(403)
          .json({ success: false, message: 'Forbidden', error: 'Insufficient permissions' });
        return;
      }

      next();
    } catch (error) {
      console.error('[REQUIRE PERMISSION] error:', error);
      next(error);
    }
  };
};

export default requirePermission;
