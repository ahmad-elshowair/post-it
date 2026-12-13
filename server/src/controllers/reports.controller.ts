import { NextFunction, Response } from 'express';
import pool from '../database/pool.js';
import { emitAudit } from '../services/auditEmitter.js';
import { report_model } from './factory.js';
import { ICustomRequest } from '../interfaces/ICustomRequest.js';
import { AppError } from '../utilities/appError.js';
import { sendResponse } from '../utilities/response.js';
import { TargetType, ReportStatus } from '../types/report.js';

type ModerationAction = 'report.dismiss' | 'report.resolve';
type ModerationStatus = 'dismissed' | 'resolved';

// If model returns null (report not pending), rolls back and opens a separate connection via
// getById() to distinguish 404 (not found) from 409 (already handled). This second connection is
// self-managed by the model's `pool.query`.
const handleModerationAction = (
  action: ModerationAction,
  status: ModerationStatus,
  modelMethod: 'dismiss' | 'resolve',
) => {
  /**
   * Writes the new status and its audit record in one transaction.
   * @route PATCH /api/reports/:id/dismiss
   * @route PATCH /api/reports/:id/resolve
   * @returns 200 with the updated report, 401 if unauthenticated, 404 if no report has that ID, 409 if the
   *   report is no longer pending
   */
  return async (req: ICustomRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { resolution_note } = req.body;
      const actorId = req.user?.id;

      if (!actorId) {
        return sendResponse.error(res, 'Authentication required', 401);
      }

      const connection = await pool.connect();
      try {
        await connection.query('BEGIN');

        const report = await report_model[modelMethod](connection, id, actorId, resolution_note);

        if (!report) {
          await connection.query('ROLLBACK');
          const existing = await report_model.getById(id);
          if (!existing) {
            return next(new AppError('Report not found', 404));
          }
          return next(new AppError('Report is no longer pending', 409));
        }

        await emitAudit({
          client: connection,
          actorId,
          actorType: 'user',
          action,
          entityType: 'report',
          entityId: id,
          previousValues: { status: 'pending' },
          newValues: { status, resolution_note: resolution_note ?? null },
          ipAddress: req.ip,
        });

        await connection.query('COMMIT');
        return sendResponse.success(res, report, 200);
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
};

// ───── CREATE & LIST REPORTS ──────────────────────────────

/**
 * The target is a post, a comment or a user profile.
 * @route POST /api/reports
 * @returns 201 with created report, 401 if unauthenticated, 403 on self-report, 404 if target not found, 409 on
 *   duplicate
 */
const createReport = async (req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const { target_type, target_id, reason, description } = req.body;
    const reporterId = req.user?.id;

    if (!reporterId) {
      return sendResponse.error(res, 'Authentication required', 401);
    }

    const exists = await report_model.targetExists(target_type as TargetType, target_id as string);
    if (!exists) {
      return sendResponse.error(res, 'Target not found', 404);
    }

    const ownerId = await report_model.getTargetOwnerId(
      target_type as TargetType,
      target_id as string,
    );
    if (ownerId === reporterId) {
      return sendResponse.error(res, 'You cannot report your own content', 403);
    }

    const report = await report_model.create({
      reporter_id: reporterId,
      target_type,
      target_id,
      reason,
      description,
    });

    return sendResponse.success(res, report, 201);
  } catch (error) {
    next(error);
  }
};

/**
 * Offset pagination, for holders of `reports.manage` only.
 * @route GET /api/reports
 * @returns 200 with paginated report list
 */
const listReports = async (req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const status = req.query.status as ReportStatus | undefined;
    const targetType = req.query.targetType as TargetType | undefined;
    const limit = (req.query.limit as number | undefined) ?? 20;
    const offset = (req.query.offset as number | undefined) ?? 0;

    const result = await report_model.list({ status, targetType }, limit, offset);

    return sendResponse.success(res, result, 200);
  } catch (error) {
    next(error);
  }
};

// ───── DISMISS, RESOLVE & STATS ──────────────────────────────

const dismissReport = handleModerationAction('report.dismiss', 'dismissed', 'dismiss');

const resolveReport = handleModerationAction('report.resolve', 'resolved', 'resolve');

/**
 * @route GET /api/reports/stats
 * @returns 200 with { pending, dismissed, resolved } counts
 */
const getReportStats = async (_req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const counts = await report_model.countByStatus();
    return sendResponse.success(res, counts, 200);
  } catch (error) {
    next(error);
  }
};

export default {
  createReport,
  listReports,
  dismissReport,
  resolveReport,
  getReportStats,
};
