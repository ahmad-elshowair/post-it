import { PoolClient, QueryResult } from 'pg';
import pool from '../database/pool.js';
import { TBookmark } from '../types/bookmark.js';
import { AppError } from '../utilities/appError.js';
import { isUuid, MAX_PAGE_SIZE } from '../utilities/cursorValidation.js';

class BookmarkModel {
  private validateRequiredFields(fields: Record<string, unknown>, fieldsNames: string[]): void {
    const missingFields = fieldsNames.filter((fieldName) => !fields[fieldName]);
    if (missingFields.length > 0) {
      throw new Error(`Missing required fields: ${missingFields.join(', ')} are required`);
    }
  }

  /**
   * Creates or removes a bookmark in a transaction; `posts.number_of_bookmarks` is kept by the triggers on
   * `bookmarks`.
   * @throws AppError (404) if the post does not exist; an Error if required fields are missing
   */
  async toggle(
    userId: string,
    postId: string,
  ): Promise<
    | {
        bookmark_id: string;
        post_id: string;
        user_id: string;
        created_at: Date;
        action: 'bookmarked';
      }
    | { bookmark_id: string; action: 'unbookmarked' }
    | { message: string; action: 'bookmarked' | 'unbookmarked' }
  > {
    this.validateRequiredFields({ user_id: userId, post_id: postId }, ['user_id', 'post_id']);

    const connection: PoolClient = await pool.connect();
    try {
      await connection.query('BEGIN');

      const postCheckSql = `
        SELECT p.post_id
        FROM posts p
        WHERE p.post_id = $1
      `;
      const postCheck: QueryResult = await connection.query(postCheckSql, [postId]);

      if (postCheck.rowCount === 0) {
        throw new AppError('Post not found', 404);
      }

      const bookmarkStatusSql = `
        SELECT bookmark_id
        FROM bookmarks
        WHERE user_id = $1 AND post_id = $2
      `;
      const statusCheck: QueryResult = await connection.query(bookmarkStatusSql, [userId, postId]);

      const isAlreadyBookmarked = statusCheck.rowCount !== null && statusCheck.rowCount > 0;

      if (isAlreadyBookmarked) {
        const existingBookmarkId = statusCheck.rows[0].bookmark_id;
        const deleteSql = `
          DELETE FROM bookmarks
          WHERE post_id = $1 AND user_id = $2
        `;
        const deleteResult = await connection.query(deleteSql, [postId, userId]);

        await connection.query('COMMIT');
        if (deleteResult.rowCount === 1) {
          return { bookmark_id: existingBookmarkId, action: 'unbookmarked' };
        }
        return { message: 'Post unbookmarked successfully', action: 'unbookmarked' };
      } else {
        const insertSql = `
          INSERT INTO bookmarks (user_id, post_id)
          VALUES ($1, $2)
          ON CONFLICT (user_id, post_id) DO NOTHING
          RETURNING bookmark_id, post_id, user_id, created_at
        `;
        const insertResult: QueryResult = await connection.query(insertSql, [userId, postId]);

        if (insertResult.rowCount === 1) {
          const row = insertResult.rows[0];
          await connection.query('COMMIT');
          return {
            bookmark_id: row.bookmark_id,
            post_id: row.post_id,
            user_id: row.user_id,
            created_at: row.created_at,
            action: 'bookmarked',
          };
        }

        await connection.query('COMMIT');
        return { message: 'Post bookmarked successfully', action: 'bookmarked' };
      }
    } catch (error) {
      await connection.query('ROLLBACK');
      if (error instanceof AppError) {
        throw error;
      }
      console.error('[BOOKMARK MODEL] toggle error', error);
      throw new Error(`Bookmark toggle failed: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }

  /**
   * Ordered most-recently-saved first; expects `limit + 1` from caller for `hasMore` detection, and returns
   * at most `MAX_PAGE_SIZE + 1` rows.
   * @param cursor - `bookmark_id` from the edge of the previous page
   * @throws AppError (400) when the cursor is not a UUID or names no bookmark of this user
   */
  async getUserBookmarks(
    userId: string,
    limit: number = 20,
    cursor?: string,
    direction: 'next' | 'previous' = 'next',
  ): Promise<TBookmark[]> {
    this.validateRequiredFields({ user_id: userId }, ['user_id']);

    if (cursor && !isUuid(cursor)) {
      throw new AppError('Invalid pagination cursor', 400);
    }
    const pageLimit = Math.min(Math.max(1, limit), MAX_PAGE_SIZE + 1);

    const connection: PoolClient = await pool.connect();
    try {
      const params: (string | number)[] = [userId];

      let sql = `
        SELECT
          bookmark_id,
          user_id,
          post_id,
          created_at
        FROM
          bookmarks
        WHERE
          user_id = $1
      `;

      if (cursor) {
        const anchor = await connection.query(
          `SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts
           FROM bookmarks
           WHERE bookmark_id = $2 AND user_id = $1`,
          [userId, cursor],
        );
        if (anchor.rowCount === 0) {
          throw new AppError('Invalid pagination cursor', 400);
        }

        params.push(anchor.rows[0].cursor_ts, cursor);
        const operator = direction === 'next' ? '<' : '>';
        sql += ` AND (created_at, bookmark_id) ${operator} ($2::timestamptz, $3::uuid)`;
      }

      sql +=
        direction === 'next'
          ? ' ORDER BY created_at DESC, bookmark_id DESC'
          : ' ORDER BY created_at ASC, bookmark_id ASC';

      sql += ` LIMIT $${params.length + 1}`;
      params.push(pageLimit);

      const result: QueryResult<TBookmark> = await connection.query(sql, params);

      return direction === 'previous' ? result.rows.reverse() : result.rows;
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      console.error('[BOOKMARK MODEL] getUserBookmarks error', error);
      throw new Error(`Failed to get user bookmarks: ${(error as Error).message}`, {
        cause: error,
      });
    } finally {
      connection.release();
    }
  }

  async isBookmarked(userId: string, postId: string): Promise<{ isBookmarked: boolean }> {
    this.validateRequiredFields({ user_id: userId, post_id: postId }, ['user_id', 'post_id']);

    const connection: PoolClient = await pool.connect();
    try {
      const sql = `
        SELECT 1
        FROM bookmarks
        WHERE user_id = $1 AND post_id = $2
      `;
      const result: QueryResult = await connection.query(sql, [userId, postId]);

      return { isBookmarked: result.rows.length > 0 };
    } catch (error) {
      console.error('[BOOKMARK MODEL] isBookmarked error', error);
      throw new Error(`Failed to check bookmark: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }
}

export default BookmarkModel;
