import { PoolClient, QueryResult } from 'pg';
import db from '../database/pool.js';
import { TFollowers, TFollowings } from '../types/follow.js';

export default class FollowModel {
  async isFollowing(following_id: string, followed_id: string): Promise<{ is_following: boolean }> {
    if (!following_id || !followed_id) {
      throw new Error('Missing required fields: following_id and followed_id are required');
    }
    const connection: PoolClient = await db.connect();
    try {
      const sql = `
        SELECT EXISTS(
          SELECT 1
          FROM follows
          WHERE user_id_following = $1 AND user_id_followed = $2
        ) AS is_following;
      `;
      const result: QueryResult<{ is_following: boolean }> = await connection.query(sql, [
        following_id,
        followed_id,
      ]);

      return result.rows[0];
    } catch (error) {
      console.error('[FOLLOW MODEL] isFollowing error', error);
      throw new Error(`Failed to check follow model error: ${(error as Error).message}`, {
        cause: error,
      });
    } finally {
      connection.release();
    }
  }

  /** Idempotent via `ON CONFLICT DO NOTHING`; increments follower/following counts only on insert. */
  async follow(
    user_id_following: string,
    user_id_followed: string,
  ): Promise<{ message: string; action: 'followed' | 'already_following' }> {
    if (!user_id_following || !user_id_followed) {
      throw new Error(
        'Missing required fields: user_id_following and user_id_followed are required',
      );
    }
    const connection: PoolClient = await db.connect();
    try {
      await connection.query('BEGIN');

      const insertSql = `
        INSERT INTO follows (user_id_following, user_id_followed)
        VALUES ($1, $2)
        ON CONFLICT (user_id_following, user_id_followed) DO NOTHING
      `;
      const insertResult = await connection.query(insertSql, [user_id_following, user_id_followed]);

      if (insertResult.rowCount === 1) {
        await connection.query(
          'UPDATE users SET number_of_followings = number_of_followings + 1 WHERE user_id = $1',
          [user_id_following],
        );
        await connection.query(
          'UPDATE users SET number_of_followers = number_of_followers + 1 WHERE user_id = $1',
          [user_id_followed],
        );
        await connection.query('COMMIT');
        return { message: `Followed successfully!`, action: 'followed' };
      } else {
        await connection.query('COMMIT');
        return { message: `Already Following this User!`, action: 'already_following' };
      }
    } catch (error) {
      await connection.query('ROLLBACK');
      console.error('[FOLLOW MODEL] follow error', error);
      throw new Error(`Failed to follow user: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }

  /** Decrements follower/following counts (clamped at 0) only when a row is deleted. */
  async unFollow(
    user_id_following: string,
    user_id_followed: string,
  ): Promise<{ message: string }> {
    if (!user_id_following || !user_id_followed) {
      throw new Error(
        'Missing required fields: user_id_following and user_id_followed are required',
      );
    }
    const connection: PoolClient = await db.connect();
    try {
      await connection.query('BEGIN');

      const deleteSql = `
        DELETE FROM follows
        WHERE user_id_following = $1 AND user_id_followed = $2
      `;
      const deleteResult = await connection.query(deleteSql, [user_id_following, user_id_followed]);

      if (deleteResult.rowCount === 1) {
        await connection.query(
          'UPDATE users SET number_of_followings = number_of_followings - 1 WHERE user_id = $1 AND number_of_followings > 0',
          [user_id_following],
        );
        await connection.query(
          'UPDATE users SET number_of_followers = number_of_followers - 1 WHERE user_id = $1 AND number_of_followers > 0',
          [user_id_followed],
        );
        await connection.query('COMMIT');
        return { message: `Unfollowed successfully!` };
      } else {
        await connection.query('COMMIT');
        return { message: `Not currently following this user!` };
      }
    } catch (error) {
      await connection.query('ROLLBACK');
      console.error('[FOLLOW MODEL] unFollow error', error);
      throw new Error(`Failed to unfollow user: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }

  async getNumberOfFollowings(user_id: string): Promise<number> {
    if (!user_id) {
      throw new Error('Missing required fields: user_id is required');
    }
    const connection: PoolClient = await db.connect();
    try {
      const sql = `
          SELECT
            COUNT(DISTINCT user_id_followed) AS "followings"
          FROM
            follows
          WHERE
            user_id_following = $1;
      `;

      const result = await connection.query(sql, [user_id]);

      return parseInt(result.rows[0].followings);
    } catch (error) {
      console.error('[FOLLOW MODEL] getNumberOfFollowings error', error);
      throw new Error(`Failed to get number of followings: ${(error as Error).message}`, {
        cause: error,
      });
    } finally {
      connection.release();
    }
  }

  async getNumberOfFollowers(user_id: string): Promise<number> {
    if (!user_id) {
      throw new Error('Missing required fields: user_id is required');
    }
    const connection: PoolClient = await db.connect();
    try {
      const sql = `
          SELECT
            COUNT(DISTINCT f.user_id_following) AS "followers"
          FROM
            follows AS f
          WHERE
            f.user_id_followed = $1
        `;
      const result = await connection.query(sql, [user_id]);

      return parseInt(result.rows[0].followers);
    } catch (error) {
      console.error('[FOLLOW MODEL] getNumberOfFollowers error', error);
      throw new Error(`Failed to get number of followers: ${(error as Error).message}`, {
        cause: error,
      });
    } finally {
      connection.release();
    }
  }

  /** @param cursor - `user_id` of the edge item from the previous page */
  async getFollowings(
    user_id: string,
    limit: number = 10,
    cursor?: string,
    direction: 'next' | 'previous' = 'next',
  ): Promise<{ followings: TFollowings[] }> {
    if (!user_id) {
      throw new Error('Missing required fields: user_id is required');
    }

    const connection: PoolClient = await db.connect();
    try {
      await connection.query('BEGIN');
      const params: (string | number)[] = [user_id];

      let sql = `
      SELECT
        u.user_id,
        u.user_name,
        u.first_name,
        u.last_name,
        u.picture,
        u.cover,
        u.bio,
        u.number_of_followers,
        u.number_of_followings
			FROM
			users u
			JOIN follows f ON u.user_id = f.user_id_followed
			WHERE f.user_id_following = $1`;

      if (cursor) {
        if (direction === 'next') {
          sql += ` AND f.created_at < (SELECT created_at FROM follows WHERE user_id_following = $1 AND user_id_followed = $2)`;
        } else {
          sql += ` AND f.created_at > (SELECT created_at FROM follows WHERE user_id_following = $1 AND user_id_followed = $2)`;
        }
        params.push(cursor);
      }
      sql += direction === 'next' ? ' ORDER BY f.created_at DESC' : ' ORDER BY f.created_at ASC';
      sql += ` LIMIT $${params.length + 1}`;

      params.push(limit);

      const result: QueryResult<TFollowings> = await connection.query(sql, params);

      const followings = result.rows;
      await connection.query('COMMIT');
      return { followings };
    } catch (error) {
      await connection.query('ROLLBACK');
      console.error('[FOLLOW MODEL] getFollowings error', error);
      throw new Error(`Failed to get followings: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }

  /** @param cursor - `user_id` of the edge item from the previous page */
  async getFollowers(
    user_id: string,
    limit: number = 10,
    cursor?: string,
    direction: 'next' | 'previous' = 'next',
  ): Promise<{ followers: TFollowers[] }> {
    if (!user_id) {
      throw new Error('Missing required fields: user_id is required');
    }
    const connection: PoolClient = await db.connect();
    try {
      await connection.query('BEGIN');
      const params: (string | number)[] = [user_id];

      let sql = `
        SELECT
          u.user_id,
          u.user_name,
          u.first_name,
          u.last_name,
          u.picture,
          u.cover,
          u.bio,
          u.number_of_followers,
          u.number_of_followings,
          f.created_at 
        FROM
          users u
        JOIN follows f ON u.user_id = f.user_id_following
			WHERE f.user_id_followed = ($1)`;

      if (cursor) {
        if (direction === 'next') {
          sql += ` AND f.created_at < (SELECT created_at FROM follows WHERE user_id_followed = $1 AND user_id_following = $2)`;
        } else {
          sql += ` AND f.created_at > (SELECT created_at FROM follows WHERE user_id_followed = $1 AND user_id_following = $2)`;
        }
        params.push(cursor);
      }
      sql += direction === 'next' ? ' ORDER BY f.created_at DESC' : ' ORDER BY f.created_at ASC';
      sql += ` LIMIT $${params.length + 1}`;

      params.push(limit);

      const result: QueryResult<TFollowers> = await connection.query(sql, params);
      const followers = result.rows;

      await connection.query('COMMIT');
      return { followers };
    } catch (error) {
      await connection.query('ROLLBACK');
      console.error('[FOLLOW MODEL] getFollowers error', error);
      throw new Error(`Failed to get followers: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }
}
