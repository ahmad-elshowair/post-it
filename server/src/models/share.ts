import { PoolClient, QueryResult } from 'pg';
import pool from '../database/pool.js';
import { TShare, TShareUser } from '../types/share.js';
import { AppError } from '../utilities/appError.js';
import { isUuid, MAX_PAGE_SIZE } from '../utilities/cursorValidation.js';

class ShareModel {
  private validateRequiredFields(fields: Record<string, unknown>, fieldsNames: string[]): void {
    const missingFields = fieldsNames.filter((fieldName) => !fields[fieldName]);
    if (missingFields.length > 0) {
      throw new Error(`Missing required fields: ${missingFields.join(', ')} are required`);
    }
  }

  /**
   * Idempotent via `ON CONFLICT DO NOTHING`. Does NOT touch `posts.number_of_shares`
   * (maintained by the `AFTER INSERT` trigger — updating here would double-count).
   * @param commentary - already normalized to null if blank
   * @throws on FK violation (`23503`, missing post) or self-share trigger (`23514`)
   */
  async share(
    userId: string,
    postId: string,
    commentary: string | null,
  ): Promise<{ share: TShare | null; action: 'shared' | 'already_shared' }> {
    this.validateRequiredFields({ user_id: userId, post_id: postId }, ['user_id', 'post_id']);

    const connection: PoolClient = await pool.connect();
    try {
      await connection.query('BEGIN');

      const sql = `
        INSERT INTO shares (user_id, original_post_id, commentary)
        VALUES ($1, $2, $3)
        ON CONFLICT (user_id, original_post_id) DO NOTHING
        RETURNING share_id, user_id, original_post_id, commentary, created_at
      `;
      const result: QueryResult<TShare> = await connection.query(sql, [userId, postId, commentary]);

      await connection.query('COMMIT');

      if (result.rowCount === 1) {
        return { share: result.rows[0], action: 'shared' };
      }
      return { share: null, action: 'already_shared' };
    } catch (error) {
      await connection.query('ROLLBACK');
      throw new Error(`share model: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }

  /** Idempotent no-op if unshared; `posts.number_of_shares` is decremented by the `AFTER DELETE` trigger. */
  async unshare(userId: string, postId: string): Promise<{ action: 'unshared' }> {
    this.validateRequiredFields({ user_id: userId, post_id: postId }, ['user_id', 'post_id']);

    const connection: PoolClient = await pool.connect();
    try {
      await connection.query('BEGIN');

      const sql = `
        DELETE FROM shares
        WHERE user_id = $1 AND original_post_id = $2
      `;
      await connection.query(sql, [userId, postId]);

      await connection.query('COMMIT');
      return { action: 'unshared' };
    } catch (error) {
      await connection.query('ROLLBACK');
      throw new Error(`unshare model: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }

  /**
   * Ordered most-recent-first; expects `limit + 1` from caller for `hasMore` detection, and returns at most
   * `MAX_PAGE_SIZE + 1` rows.
   * @param cursor - `share_id` of the edge item from the previous page
   * @throws AppError (400) when the cursor is not a UUID or names no share of this post
   */
  async getSharesByPostId(
    postId: string,
    limit: number = 20,
    cursor?: string,
    direction: 'next' | 'previous' = 'next',
  ): Promise<TShareUser[]> {
    this.validateRequiredFields({ post_id: postId }, ['post_id']);

    if (cursor && !isUuid(cursor)) {
      throw new AppError('Invalid pagination cursor', 400);
    }
    const pageLimit = Math.min(Math.max(1, limit), MAX_PAGE_SIZE + 1);

    const connection: PoolClient = await pool.connect();
    try {
      const params: (string | number)[] = [postId];

      let sql = `
        SELECT
          s.share_id,
          s.user_id,
          u.user_name,
          u.first_name,
          u.last_name,
          u.picture,
          s.created_at AS shared_at
        FROM
          shares s
        JOIN
          users u ON u.user_id = s.user_id
        WHERE
          s.original_post_id = $1
      `;

      if (cursor) {
        const anchor = await connection.query(
          `SELECT to_char(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts
           FROM shares s
           WHERE s.share_id = $2 AND s.original_post_id = $1`,
          [postId, cursor],
        );
        if (anchor.rowCount === 0) {
          throw new AppError('Invalid pagination cursor', 400);
        }

        params.push(anchor.rows[0].cursor_ts, cursor);
        const operator = direction === 'next' ? '<' : '>';
        sql += ` AND (s.created_at, s.share_id) ${operator} ($2::timestamptz, $3::uuid)`;
      }

      sql +=
        direction === 'next'
          ? ' ORDER BY s.created_at DESC, s.share_id DESC'
          : ' ORDER BY s.created_at ASC, s.share_id ASC';

      sql += ` LIMIT $${params.length + 1}`;
      params.push(pageLimit);

      const result: QueryResult<TShareUser> = await connection.query(sql, params);

      return direction === 'previous' ? result.rows.reverse() : result.rows;
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      console.error('[SHARE MODEL] getSharesByPostId error', error);
      throw new Error(`Failed to get shares by post id: ${(error as Error).message}`, {
        cause: error,
      });
    } finally {
      connection.release();
    }
  }

  async isShared(userId: string, postId: string): Promise<{ isShared: boolean }> {
    this.validateRequiredFields({ user_id: userId, post_id: postId }, ['user_id', 'post_id']);

    const connection: PoolClient = await pool.connect();
    try {
      const sql = `
        SELECT 1
        FROM shares
        WHERE user_id = $1 AND original_post_id = $2
      `;
      const result: QueryResult = await connection.query(sql, [userId, postId]);

      return { isShared: result.rows.length > 0 };
    } catch (error) {
      console.error('[SHARE MODEL] isShared error', error);
      throw new Error(`Failed to check share: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }
}

export default ShareModel;
