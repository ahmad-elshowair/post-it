import { PoolClient, QueryResult } from 'pg';
import pool from '../database/pool.js';
import { Like, TUsersLike } from '../types/like.js';
import { AppError } from '../utilities/appError.js';

class LikeModel {
  private validateRequiredFields(fields: Record<string, unknown>, fieldsNames: string[]): void {
    const missingFields = fieldsNames.filter((fieldName) => !fields[fieldName]);
    if (missingFields.length > 0) {
      throw new Error(`Missing required fields: ${missingFields.join(', ')} are required`);
    }
  }

  /**
   * Toggles like status in a transaction; `posts.number_of_likes` is kept by the triggers on `likes`.
   * @throws AppError (404) if the post does not exist; an Error if required fields are missing
   */
  async like(like: Like): Promise<{ message: string; action: 'liked' | 'unliked' }> {
    this.validateRequiredFields(like, ['post_id', 'user_id']);

    const connection: PoolClient = await pool.connect();
    try {
      await connection.query('BEGIN');

      const postCheckSql = `
        SELECT p.post_id
        FROM posts p
        WHERE p.post_id = $1
      `;

      const postCheck: QueryResult = await connection.query(postCheckSql, [like.post_id]);

      if (postCheck.rowCount === 0) {
        throw new AppError('Post not found', 404);
      }

      const likeStatusSql = `
        SELECT 1
        FROM likes
        WHERE user_id = $1 AND post_id = $2
      `;
      const likeStatus: QueryResult = await connection.query(likeStatusSql, [
        like.user_id,
        like.post_id,
      ]);

      const isAlreadyLiked = likeStatus.rowCount !== null && likeStatus.rowCount > 0;
      let message: string;
      let action: 'liked' | 'unliked';

      if (isAlreadyLiked) {
        const unlikeSql = `
          DELETE FROM likes
          WHERE post_id = $1 AND user_id = $2
        `;
        await connection.query(unlikeSql, [like.post_id, like.user_id]);
        message = 'Like removed successfully';
        action = 'unliked';
      } else {
        const likeSql = `
          INSERT INTO likes (user_id, post_id)
          VALUES ($1, $2)
          ON CONFLICT (user_id, post_id) DO NOTHING
        `;
        await connection.query(likeSql, [like.user_id, like.post_id]);
        message = 'Post liked successfully';
        action = 'liked';
      }

      await connection.query('COMMIT');
      return { message, action };
    } catch (error) {
      await connection.query('ROLLBACK');
      if (error instanceof AppError) {
        throw error;
      }
      console.error('[LIKE MODEL] like error', error);
      throw new Error(`Like operation failed: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }

  async checkIfLiked(user_id: string, post_id: string): Promise<{ isLiked: boolean }> {
    this.validateRequiredFields({ user_id, post_id }, ['user_id', 'post_id']);

    const connection: PoolClient = await pool.connect();

    try {
      const sql = `
				SELECT 1
				FROM likes
				WHERE user_id = $1 AND post_id = $2
    `;
      const result: QueryResult<Record<string, unknown>> = await connection.query(sql, [
        user_id,
        post_id,
      ]);

      return { isLiked: result.rows.length > 0 };
    } catch (error) {
      console.error('[LIKE MODEL] checkIfLiked error', error);
      throw new Error(`Failed to check like: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }

  /** @param cursor - `user_id` of the edge item from the previous page */
  async getLikesByPostId(
    post_id: string,
    limit: number = 10,
    cursor: string,
    direction: 'next' | 'previous' = 'next',
  ): Promise<{ users: TUsersLike[] }> {
    this.validateRequiredFields({ post_id }, ['post_id']);

    const connection: PoolClient = await pool.connect();
    try {
      const params: (string | number)[] = [post_id];

      let sql = `
        SELECT
          u.user_id,
          u.first_name,
          u.last_name,
          u.picture,
          l.created_at AS liked_at
        FROM
          likes l
        JOIN
          users u ON l.user_id = u.user_id
        WHERE
          l.post_id = $1
      `;

      if (cursor) {
        if (direction === 'next') {
          sql +=
            ' AND l.created_at < (SELECT created_at FROM likes WHERE post_id = $1 AND user_id = $2)';
        } else {
          sql +=
            ' AND l.created_at > (SELECT created_at FROM likes WHERE post_id = $1 AND user_id = $2)';
        }
        params.push(cursor);
      }

      sql += direction === 'next' ? ' ORDER BY l.created_at DESC' : ' ORDER BY l.created_at ASC';

      sql += ` LIMIT $${params.length + 1}`;

      params.push(limit);

      const result: QueryResult<TUsersLike> = await connection.query(sql, params);

      return { users: result.rows };
    } catch (error) {
      console.error('[LIKE MODEL] getLikesByPostId error', error);
      throw new Error(`Failed to get likes by post id: ${(error as Error).message}`, {
        cause: error,
      });
    } finally {
      connection.release();
    }
  }
}

export default LikeModel;
