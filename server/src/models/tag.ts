import { PoolClient, QueryResult } from 'pg';
import pool from '../database/pool.js';
import { IFeedPost } from '../interfaces/IPost.js';

const TAGS_SUBQUERY = `
  (
    SELECT COALESCE(json_agg(t2.name), '[]'::json)
    FROM post_tags pt2
    JOIN tags t2 ON t2.tag_id = pt2.tag_id
    WHERE pt2.post_id = p.post_id
  ) AS tags
`;

class TagModel {
  /** Race-condition-safe via CTE upsert; joins `connection` when provided. */
  async findOrCreate(name: string, connection?: PoolClient): Promise<string> {
    const client = connection || (await pool.connect());
    try {
      const sql = `
        WITH ins AS (
          INSERT INTO tags (name)
          VALUES ($1)
          ON CONFLICT (name) DO NOTHING
          RETURNING tag_id
        )
        SELECT tag_id FROM ins
        UNION ALL
        SELECT tag_id FROM tags WHERE name = $1
        LIMIT 1
      `;
      const result: QueryResult<{ tag_id: string }> = await client.query(sql, [name]);
      return result.rows[0].tag_id;
    } catch (error) {
      throw new Error(`findOrCreate tag: ${(error as Error).message}`, { cause: error });
    } finally {
      if (!connection) (client as PoolClient).release();
    }
  }

  /**
   * Reconciles post tags via set-diff (`toRemove`, `toAdd`) within the caller's transaction;
   * returns early with zero writes if the tag set is unchanged. `tags.post_count` is kept by the triggers
   * on `post_tags`.
   */
  async syncPostTags(postId: string, tagNames: string[], connection: PoolClient): Promise<void> {
    const currentResult = await connection.query(
      `SELECT t.name, t.tag_id FROM post_tags pt JOIN tags t ON t.tag_id = pt.tag_id WHERE pt.post_id = $1`,
      [postId],
    );

    const currentMap = new Map<string, string>();
    for (const row of currentResult.rows) {
      currentMap.set(row.name, row.tag_id);
    }

    const newSet = new Set(tagNames);
    const currentSet = new Set(currentMap.keys());

    const toRemove = [...currentSet].filter((n) => !newSet.has(n));
    const toAdd = [...newSet].filter((n) => !currentSet.has(n));

    if (toRemove.length === 0 && toAdd.length === 0) return;

    // One ascending order for every tag the edit touches: two edits that swap the same tags on different
    // posts then lock the same `tags` row first and wait for each other instead of deadlocking. The order
    // is that of the code units, never a locale's, so that every server process agrees on it.
    const mutations: { name: string; tagId?: string }[] = [
      ...toRemove.map((name) => ({ name, tagId: currentMap.get(name) })),
      ...toAdd.map((name) => ({ name })),
    ].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    for (const { name, tagId } of mutations) {
      if (tagId !== undefined) {
        await connection.query(`DELETE FROM post_tags WHERE post_id = $1 AND tag_id = $2`, [
          postId,
          tagId,
        ]);
        continue;
      }

      const addedTagId = await this.findOrCreate(name, connection);
      await connection.query(
        `INSERT INTO post_tags (post_id, tag_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [postId, addedTagId],
      );
    }
  }

  /** Includes per-viewer `is_liked` and `is_bookmarked` state when `userId` is provided. */
  async getPostsByTag(
    name: string,
    userId?: string,
    limit: number = 11,
    cursor?: string,
    direction: 'next' | 'previous' = 'next',
  ): Promise<IFeedPost[]> {
    const connection = await pool.connect();
    try {
      const params: (string | number)[] = [name];
      let paramIdx = 2;

      let likeJoin = '';
      let bookmarkJoin = '';
      let extraSelects = '';

      if (userId) {
        params.push(userId);
        const uidParam = `$${paramIdx}`;
        paramIdx++;
        likeJoin = `LEFT JOIN likes l ON l.post_id = p.post_id AND l.user_id = ${uidParam}`;
        bookmarkJoin = `LEFT JOIN bookmarks b ON b.post_id = p.post_id AND b.user_id = ${uidParam}`;
        extraSelects = `,
      CASE WHEN l.user_id IS NOT NULL THEN true ELSE false END AS is_liked,
      CASE WHEN b.user_id IS NOT NULL THEN true ELSE false END AS is_bookmarked`;
      } else {
        extraSelects = `,
      false AS is_liked,
      false AS is_bookmarked`;
      }

      let cursorCondition = '';
      if (cursor) {
        params.push(cursor);
        if (direction === 'next') {
          cursorCondition = ` AND p.updated_at < (SELECT updated_at FROM posts WHERE post_id = $${paramIdx})`;
        } else {
          cursorCondition = ` AND p.updated_at > (SELECT updated_at FROM posts WHERE post_id = $${paramIdx})`;
        }
        paramIdx++;
      }

      const orderDirection = direction === 'next' ? 'DESC' : 'ASC';

      const sql = `
        SELECT
          p.post_id, p.description, p.updated_at, p.image, p.number_of_likes,
          p.number_of_comments,
          u.user_id, u.user_name, u.picture, u.first_name, u.last_name${extraSelects},
          ${TAGS_SUBQUERY}
        FROM posts p
        JOIN users u ON p.user_id = u.user_id
        JOIN post_tags pt ON pt.post_id = p.post_id
        JOIN tags t ON t.tag_id = pt.tag_id
        ${likeJoin}
        ${bookmarkJoin}
        WHERE t.name = $1${cursorCondition}
        ORDER BY p.updated_at ${orderDirection}, p.post_id ${orderDirection}
        LIMIT $${paramIdx}
      `;
      params.push(limit);

      const result: QueryResult<IFeedPost> = await connection.query(sql, params);
      return direction === 'previous' ? result.rows.reverse() : result.rows;
    } catch (error) {
      throw new Error(`getPostsByTag: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }

  /** Ranks tags by recent `post_tags` activity within `windowHours`, capped at `limit`. */
  async getTrending(windowHours: number, limit: number = 20): Promise<unknown[]> {
    const connection = await pool.connect();
    try {
      const sql = `
        SELECT
          t.tag_id,
          t.name,
          t.post_count,
          COUNT(pt.post_id)::int AS recent_count
        FROM tags t
        JOIN post_tags pt ON pt.tag_id = t.tag_id
        WHERE pt.created_at > NOW() - make_interval(hours => $1)
        GROUP BY t.tag_id, t.name, t.post_count
        ORDER BY recent_count DESC, t.post_count DESC
        LIMIT $2
      `;
      const result = await connection.query(sql, [windowHours, limit]);
      return result.rows;
    } catch (error) {
      throw new Error(`getTrending: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }

  /** Lowers `pg_trgm` similarity threshold to `0.1` for short prefix/substring queries. */
  async search(query: string, limit: number = 20): Promise<unknown[]> {
    const connection = await pool.connect();
    try {
      await connection.query(`SELECT set_limit(0.1)`);

      const sql = `
        SELECT tag_id, name, post_count
        FROM tags
        WHERE name % $1
        ORDER BY post_count DESC
        LIMIT $2
      `;
      const result = await connection.query(sql, [query, limit]);
      return result.rows;
    } catch (error) {
      throw new Error(`search tags: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }

  /** Deletes tags with `post_count = 0` and returns the removed row count. */
  async cleanOrphans(): Promise<number> {
    const connection = await pool.connect();
    try {
      const result = await connection.query(`DELETE FROM tags WHERE post_count = 0`);
      return result.rowCount ?? 0;
    } catch (error) {
      throw new Error(`cleanOrphans: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }
}

export default TagModel;
