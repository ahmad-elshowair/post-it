import { PoolClient, QueryResult } from 'pg';
import pool from '../database/pool.js';
import { TargetType, TReport, TReportInput, ReportStatus } from '../types/report.js';

class ReportModel {
  private validateRequiredFields(fields: Record<string, unknown>, fieldNames: string[]): void {
    const missingFields = fieldNames.filter((name) => !fields[name]);
    if (missingFields.length > 0) {
      throw new Error(`Missing required fields: ${missingFields.join(', ')} are required`);
    }
  }

  /** Uses explicit SQL per target type with no dynamic table or column interpolation. */
  async targetExists(targetType: TargetType, targetId: string): Promise<boolean> {
    const connection: PoolClient = await pool.connect();
    try {
      let sql: string;
      switch (targetType) {
        case 'post':
          sql = 'SELECT 1 FROM posts WHERE post_id = $1 LIMIT 1';
          break;
        case 'comment':
          sql = 'SELECT 1 FROM comments WHERE comment_id = $1 LIMIT 1';
          break;
        case 'user':
          sql = 'SELECT 1 FROM users WHERE user_id = $1 LIMIT 1';
          break;
      }

      const result: QueryResult = await connection.query(sql!, [targetId]);
      return result.rowCount !== null && result.rowCount > 0;
    } catch (error) {
      throw new Error(`Target existence check failed: ${(error as Error).message}`, {
        cause: error,
      });
    } finally {
      connection.release();
    }
  }

  /** Short-circuits for `targetType === 'user'` without opening a DB connection. */
  async getTargetOwnerId(targetType: TargetType, targetId: string): Promise<string | null> {
    if (targetType === 'user') {
      return targetId;
    }

    const connection: PoolClient = await pool.connect();
    try {
      let sql: string;
      if (targetType === 'post') {
        sql = 'SELECT user_id FROM posts WHERE post_id = $1';
      } else {
        sql = 'SELECT user_id FROM comments WHERE comment_id = $1';
      }

      const result: QueryResult = await connection.query(sql, [targetId]);
      if (result.rowCount === 0) {
        return null;
      }
      return result.rows[0].user_id as string;
    } catch (error) {
      throw new Error(`Target owner lookup failed: ${(error as Error).message}`, {
        cause: error,
      });
    } finally {
      connection.release();
    }
  }

  /** DB UNIQUE constraint (`23505`) bubbles up for duplicate detection. */
  async create(input: TReportInput): Promise<TReport> {
    this.validateRequiredFields(
      {
        reporter_id: input.reporter_id,
        target_type: input.target_type,
        target_id: input.target_id,
        reason: input.reason,
      },
      ['reporter_id', 'target_type', 'target_id', 'reason'],
    );

    const sql = `
      INSERT INTO reports (reporter_id, target_type, target_id, reason, description)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING report_id, reporter_id, target_type, target_id, reason, description,
                status, resolved_by, resolution_note, created_at, updated_at, resolved_at
    `;
    const result: QueryResult<TReport> = await pool.query(sql, [
      input.reporter_id,
      input.target_type,
      input.target_id,
      input.reason,
      input.description ?? null,
    ]);
    return result.rows[0];
  }

  /** Joins `externalClient` when provided. */
  async getById(reportId: string, externalClient?: PoolClient): Promise<TReport | null> {
    const connection = externalClient ?? (await pool.connect());
    const ownsConnection = !externalClient;
    try {
      const sql = `
        SELECT report_id, reporter_id, target_type, target_id, reason, description,
               status, resolved_by, resolution_note, created_at, updated_at, resolved_at
        FROM reports
        WHERE report_id = $1
      `;
      const result: QueryResult<TReport> = await connection.query(sql, [reportId]);
      return result.rows[0] ?? null;
    } finally {
      if (ownsConnection) connection.release();
    }
  }

  /** Runs COUNT and data queries with separate parameter arrays to avoid mutation issues. */
  async list(
    filters: { status?: ReportStatus; targetType?: TargetType },
    limit: number = 20,
    offset: number = 0,
  ): Promise<{ data: TReport[]; total: number }> {
    const connection: PoolClient = await pool.connect();
    try {
      const conditions: string[] = [];
      const filterParams: (string | number)[] = [];
      let paramIndex = 1;

      if (filters.status) {
        conditions.push(`status = $${paramIndex++}`);
        filterParams.push(filters.status);
      }
      if (filters.targetType) {
        conditions.push(`target_type = $${paramIndex++}`);
        filterParams.push(filters.targetType);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      const countSql = `SELECT COUNT(*) AS total FROM reports ${whereClause}`;
      const countResult: QueryResult<{ total: string }> = await connection.query(
        countSql,
        filterParams,
      );
      const total = parseInt(countResult.rows[0].total, 10);

      const dataSql = `
        SELECT report_id, reporter_id, target_type, target_id, reason, description,
               status, resolved_by, resolution_note, created_at, updated_at, resolved_at
        FROM reports
        ${whereClause}
        ORDER BY created_at DESC
        LIMIT $${paramIndex++} OFFSET $${paramIndex++}
      `;
      const dataParams = [...filterParams, limit, offset];

      const dataResult: QueryResult<TReport> = await connection.query(dataSql, dataParams);

      return { data: dataResult.rows, total };
    } catch (error) {
      throw new Error(`Failed to list reports: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }

  /** Joins the caller's transaction (`client`); returns `null` if the report is no longer pending. */
  async dismiss(
    client: PoolClient,
    reportId: string,
    resolvedBy: string,
    resolutionNote?: string,
  ): Promise<TReport | null> {
    const sql = `
      UPDATE reports
      SET status = 'dismissed',
          resolved_by = $2,
          resolution_note = $3,
          resolved_at = CURRENT_TIMESTAMP
      WHERE report_id = $1 AND status = 'pending'
      RETURNING report_id, reporter_id, target_type, target_id, reason, description,
                status, resolved_by, resolution_note, created_at, updated_at, resolved_at
    `;
    const result: QueryResult<TReport> = await client.query(sql, [
      reportId,
      resolvedBy,
      resolutionNote ?? null,
    ]);
    return result.rows[0] ?? null;
  }

  /** Joins the caller's transaction (`client`); returns `null` if the report is no longer pending. */
  async resolve(
    client: PoolClient,
    reportId: string,
    resolvedBy: string,
    resolutionNote?: string,
  ): Promise<TReport | null> {
    const sql = `
      UPDATE reports
      SET status = 'resolved',
          resolved_by = $2,
          resolution_note = $3,
          resolved_at = CURRENT_TIMESTAMP
      WHERE report_id = $1 AND status = 'pending'
      RETURNING report_id, reporter_id, target_type, target_id, reason, description,
                status, resolved_by, resolution_note, created_at, updated_at, resolved_at
    `;
    const result: QueryResult<TReport> = await client.query(sql, [
      reportId,
      resolvedBy,
      resolutionNote ?? null,
    ]);
    return result.rows[0] ?? null;
  }

  async countByStatus(): Promise<Record<ReportStatus, number>> {
    const sql = `
      SELECT status, COUNT(*)::int AS count
      FROM reports
      GROUP BY status
    `;
    const result: QueryResult<{ status: ReportStatus; count: number }> = await pool.query(sql);

    const counts: Record<ReportStatus, number> = {
      pending: 0,
      dismissed: 0,
      resolved: 0,
    };

    for (const row of result.rows) {
      counts[row.status] = row.count;
    }

    return counts;
  }
}

export default ReportModel;
