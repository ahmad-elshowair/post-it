import { PoolClient, QueryResult } from 'pg';
import pool from '../database/pool.js';
import { IPaginatedResult } from '../interfaces/IPagination.js';
import { IFeedPost } from '../interfaces/IPost.js';
import { Post } from '../types/post.js';
import { TActivityCursor } from '../types/cursor.js';
import { AppError } from '../utilities/appError.js';
import { decodeActivityCursor, encodeActivityCursor } from '../utilities/activityCursor.js';
import { isUuid, MAX_PAGE_SIZE } from '../utilities/cursorValidation.js';
import { extractHashtags } from '../utilities/extractHashtags.js';
import TagModel from './tag.js';

const tag_model = new TagModel();

// `activity_cursor_at` is the instant with all six digits of the database, kept for the cursor and never sent.
type TFeedPostRow = IFeedPost & { activity_cursor_at?: string };

const CURSOR_AT_POST = `to_char(p.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const CURSOR_AT_SHARE = `to_char(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** @throws AppError (400) when a cursor is given that no feed page ever wrote */
const decodeFeedCursor = (cursor?: string): TActivityCursor | null => {
  if (!cursor) {
    return null;
  }
  const decoded = decodeActivityCursor(cursor);
  if (!decoded) {
    throw new AppError('Invalid pagination cursor', 400);
  }
  return decoded;
};

const buildFeedPage = (
  rows: TFeedPostRow[],
  pageSize: number,
  direction: 'next' | 'previous' = 'next',
): IPaginatedResult<IFeedPost> => {
  const hasMore = rows.length > pageSize;
  // Slice the +1 probe row before reversing so previous-page queries drop the probe, not the cursor-adjacent row.
  const sliced = hasMore ? rows.slice(0, pageSize) : rows;
  const items = direction === 'next' ? sliced : [...sliced].reverse();
  const first = items[0];
  const last = items[items.length - 1];
  const cursorOf = (row: TFeedPostRow | undefined): string | undefined =>
    row?.activity_cursor_at && row.activity_id
      ? encodeActivityCursor(row.activity_cursor_at, row.activity_id)
      : undefined;

  return {
    data: items.map(({ activity_cursor_at: _activityCursorAt, ...item }) => item),
    pagination: {
      hasMore,
      nextCursor: hasMore ? cursorOf(last) : undefined,
      previousCursor: cursorOf(first),
    },
  };
};

class PostModel {
  // Takes the caller's connection: both callers hold a transaction while they ask.
  private async checkPostExist(id: string, connection: PoolClient): Promise<boolean> {
    const post: QueryResult<Post> = await connection.query(
      `SELECT * FROM posts WHERE post_id = $1`,
      [id],
    );
    return (post.rowCount ?? 0) > 0;
  }

  async create(post: Post): Promise<Post> {
    const connection = await pool.connect();
    try {
      await connection.query('BEGIN');
      const sql = 'INSERT INTO posts (user_id, description, image) VALUES($1, $2, $3) RETURNING *';
      const insertPost: QueryResult<Post> = await connection.query(sql, [
        post.user_id,
        post.description,
        post.image,
      ]);
      await tag_model.syncPostTags(
        insertPost.rows[0].post_id!,
        extractHashtags(post.description),
        connection,
      );
      await connection.query('COMMIT');
      return insertPost.rows[0];
    } catch (error) {
      await connection.query('ROLLBACK');
      throw new Error(`create post model: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }

  /** @throws AppError (404) if no post has that ID */
  async fetchPostById(post_id: string, userId?: string): Promise<IFeedPost> {
    const connection = await pool.connect();
    try {
      let extraSelects = '';
      let likeJoin = '';
      let bookmarkJoin = '';
      const params: string[] = [post_id];

      if (userId) {
        params.push(userId);
        likeJoin = `LEFT JOIN likes l ON l.post_id = p.post_id AND l.user_id = $2`;
        bookmarkJoin = `LEFT JOIN bookmarks b ON b.post_id = p.post_id AND b.user_id = $2`;
        extraSelects = `,
      CASE WHEN l.user_id IS NOT NULL THEN true ELSE false END AS is_liked,
      CASE WHEN b.user_id IS NOT NULL THEN true ELSE false END AS is_bookmarked`;
      }

      const sql = `
        SELECT
          p.post_id, p.description, p.updated_at, p.image, p.number_of_likes,
          p.number_of_comments, p.number_of_shares, u.user_id, u.user_name, u.picture, u.first_name,
          u.last_name${extraSelects},
          (SELECT COALESCE(json_agg(t.name), '[]'::json) FROM post_tags pt JOIN tags t ON t.tag_id = pt.tag_id WHERE pt.post_id = p.post_id) AS tags
        FROM posts p
        JOIN users u ON p.user_id = u.user_id
        ${likeJoin}
        ${bookmarkJoin}
        WHERE p.post_id = $1
      `;

      const post: QueryResult<IFeedPost> = await connection.query(sql, params);
      if (post.rowCount === 0) {
        throw new AppError('Post not found', 404);
      }
      return post.rows[0];
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      throw new Error(`fetch post by id model: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }

  /**
   * Global discovery feed — excludes shares. Returns at most `MAX_PAGE_SIZE + 1` rows.
   * @throws AppError (400) when the cursor is not a UUID or names no post
   */
  async index(
    userId?: string,
    limit: number = 10,
    cursor?: string,
    direction: 'next' | 'previous' = 'next',
  ): Promise<{ posts: IFeedPost[] }> {
    if (cursor && !isUuid(cursor)) {
      throw new AppError('Invalid pagination cursor', 400);
    }
    const pageLimit = Math.min(Math.max(1, limit), MAX_PAGE_SIZE + 1);

    const connection = await pool.connect();
    try {
      const params: (string | number)[] = [];
      let paramIdx = 1;

      let userIdParam = '';
      let likeJoin = '';
      let bookmarkJoin = '';
      let extraSelects = '';

      if (userId) {
        params.push(userId);
        userIdParam = `$${paramIdx}`;
        paramIdx++;
        likeJoin = `LEFT JOIN likes l ON l.post_id = p.post_id AND l.user_id = ${userIdParam}`;
        bookmarkJoin = `LEFT JOIN bookmarks b ON b.post_id = p.post_id AND b.user_id = ${userIdParam}`;
        extraSelects = `,
      CASE WHEN l.user_id IS NOT NULL THEN true ELSE false END AS is_liked,
      CASE WHEN b.user_id IS NOT NULL THEN true ELSE false END AS is_bookmarked`;
      }

      let sql = `
        SELECT
          p.post_id,
          p.description,
          p.updated_at,
          p.image,
          p.number_of_likes,
          p.number_of_comments,
          p.number_of_shares,
          u.user_id,
          u.user_name,
          u.picture,
          u.first_name,
          u.last_name${extraSelects},
          (SELECT COALESCE(json_agg(t.name), '[]'::json) FROM post_tags pt JOIN tags t ON t.tag_id = pt.tag_id WHERE pt.post_id = p.post_id) AS tags
        FROM
          posts p
        JOIN
          users u
        ON
          p.user_id = u.user_id
        ${likeJoin}
        ${bookmarkJoin}
      `;

      if (cursor) {
        const anchor = await connection.query(
          `SELECT to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts
           FROM posts
           WHERE post_id = $1`,
          [cursor],
        );
        if (anchor.rowCount === 0) {
          throw new AppError('Invalid pagination cursor', 400);
        }

        const operator = direction === 'next' ? '<' : '>';
        sql += ` WHERE (p.updated_at, p.post_id) ${operator} ($${paramIdx}::timestamptz, $${paramIdx + 1}::uuid)`;
        params.push(anchor.rows[0].cursor_ts, cursor);
        paramIdx += 2;
      }

      sql +=
        direction === 'next'
          ? ' ORDER BY p.updated_at DESC, p.post_id DESC'
          : ' ORDER BY p.updated_at ASC, p.post_id ASC';

      sql += ` LIMIT $${paramIdx}`;

      params.push(pageLimit);

      const result: QueryResult<IFeedPost> = await connection.query(sql, params);

      const posts = direction === 'previous' ? result.rows.reverse() : result.rows;

      return { posts };
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      throw new Error(`index model: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }

  /** @throws AppError (404) if no post has that ID */
  async update(id: string, post: Post): Promise<Post> {
    const connection = await pool.connect();
    try {
      await connection.query('BEGIN');
      const exists = await this.checkPostExist(id, connection);
      if (!exists) {
        throw new AppError('Post not found', 404);
      }
      const updatePost: QueryResult<Post> = await connection.query(
        'UPDATE posts SET description = $1, image = $2, updated_at = $3 WHERE post_id = $4 RETURNING *',
        [post.description, post.image, post.updated_at, id],
      );
      if (updatePost.rowCount === 0) {
        throw new AppError('Post not found', 404);
      }
      await tag_model.syncPostTags(id, extractHashtags(post.description), connection);
      await connection.query('COMMIT');
      return updatePost.rows[0];
    } catch (error) {
      await connection.query('ROLLBACK');
      if (error instanceof AppError) {
        throw error;
      }
      throw new Error(`update model: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }

  /** @throws AppError (404) if no post has that ID */
  async delete(id: string): Promise<{ message: string }> {
    const connection = await pool.connect();
    try {
      await connection.query('BEGIN');
      const exists = await this.checkPostExist(id, connection);
      if (!exists) {
        throw new AppError('Post not found', 404);
      }

      const deleteResult = await connection.query('DELETE FROM posts WHERE post_id = $1', [id]);
      if (deleteResult.rowCount === 0) {
        throw new AppError('Post not found', 404);
      }
      await connection.query('COMMIT');
      return { message: `POST: ${id} HAS BEEN DELETED !` };
    } catch (error) {
      await connection.query('ROLLBACK');
      if (error instanceof AppError) {
        throw error;
      }
      throw new Error(`delete model: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }

  /**
   * Profile timeline uniting posts and shares via `UNION ALL` with a composite cursor.
   * Viewer state (`is_liked`, `is_bookmarked`, `is_shared`) is projected via `EXISTS` to avoid N+1 queries (FR-021, spec 011).
   * @param limit - page size (already +1 for `hasMore`)
   * @param userId - viewer (defaults to `user_id` for interaction state)
   */
  async userPosts(
    user_id: string,
    limit: number = 10,
    cursor?: string,
    direction: 'next' | 'previous' = 'next',
    userId?: string,
  ): Promise<IPaginatedResult<IFeedPost>> {
    const decoded = decodeFeedCursor(cursor);
    const connection = await pool.connect();
    try {
      const viewerId = userId ?? user_id;
      const pageSize = Math.max(0, limit - 1);
      // The instant is bound as the six-digit string, because a Date would keep three digits only.
      const cursorAt: string | null = decoded ? decoded.at : null;
      const cursorId: string | null = decoded ? decoded.id : null;
      const next = direction === 'next';
      const order = next ? 'DESC' : 'ASC';

      const postCmp = next
        ? '(p.updated_at < $3 OR (p.updated_at = $3 AND p.post_id < $4::uuid))'
        : '(p.updated_at > $3 OR (p.updated_at = $3 AND p.post_id > $4::uuid))';
      const shareCmp = next
        ? '(s.created_at < $3 OR (s.created_at = $3 AND s.share_id < $4::uuid))'
        : '(s.created_at > $3 OR (s.created_at = $3 AND s.share_id > $4::uuid))';

      const sql = `
        (
          SELECT
            'post'::text AS type,
            p.post_id::text AS activity_id,
            p.updated_at AS activity_at,
            ${CURSOR_AT_POST} AS activity_cursor_at,
            p.post_id, p.description, p.image,
            p.number_of_likes, p.number_of_comments, p.number_of_shares,
            p.user_id, u.user_name, u.picture, u.first_name, u.last_name,
            NULL::uuid AS shared_by_user_id,
            NULL::text AS shared_by_user_name,
            NULL::varchar AS share_commentary,
            EXISTS (SELECT 1 FROM likes l WHERE l.post_id = p.post_id AND l.user_id = $2) AS is_liked,
            EXISTS (SELECT 1 FROM bookmarks b WHERE b.post_id = p.post_id AND b.user_id = $2) AS is_bookmarked,
            EXISTS (SELECT 1 FROM shares sh WHERE sh.original_post_id = p.post_id AND sh.user_id = $2) AS is_shared,
            COALESCE((SELECT json_agg(t.name) FROM post_tags pt JOIN tags t ON t.tag_id = pt.tag_id WHERE pt.post_id = p.post_id), '[]'::json) AS tags
          FROM posts p
          JOIN users u ON u.user_id = p.user_id
          WHERE p.user_id = $1 AND ($3::timestamptz IS NULL OR ${postCmp})
          ORDER BY p.updated_at ${order}, p.post_id ${order}
          LIMIT $5
        )
        UNION ALL
        (
          SELECT
            'share'::text AS type,
            s.share_id::text AS activity_id,
            s.created_at AS activity_at,
            ${CURSOR_AT_SHARE} AS activity_cursor_at,
            p.post_id, p.description, p.image,
            p.number_of_likes, p.number_of_comments, p.number_of_shares,
            p.user_id, pu.user_name, pu.picture, pu.first_name, pu.last_name,
            s.user_id AS shared_by_user_id,
            su.user_name::text AS shared_by_user_name,
            s.commentary AS share_commentary,
            EXISTS (SELECT 1 FROM likes l WHERE l.post_id = p.post_id AND l.user_id = $2) AS is_liked,
            EXISTS (SELECT 1 FROM bookmarks b WHERE b.post_id = p.post_id AND b.user_id = $2) AS is_bookmarked,
            EXISTS (SELECT 1 FROM shares sh WHERE sh.original_post_id = p.post_id AND sh.user_id = $2) AS is_shared,
            COALESCE((SELECT json_agg(t.name) FROM post_tags pt JOIN tags t ON t.tag_id = pt.tag_id WHERE pt.post_id = p.post_id), '[]'::json) AS tags
          FROM shares s
          JOIN posts p ON p.post_id = s.original_post_id
          JOIN users pu ON pu.user_id = p.user_id
          JOIN users su ON su.user_id = s.user_id
          WHERE s.user_id = $1 AND ($3 IS NULL OR ${shareCmp})
          ORDER BY s.created_at ${order}, s.share_id ${order}
          LIMIT $5
        )
        ORDER BY activity_at ${order}, activity_id ${order}
        LIMIT $5
      `;

      const result: QueryResult<TFeedPostRow> = await connection.query(sql, [
        user_id,
        viewerId,
        cursorAt,
        cursorId,
        limit,
      ]);

      return buildFeedPage(result.rows, pageSize, direction);
    } catch (error) {
      throw new Error(`userPosts model: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }

  /**
   * Home feed uniting posts and shares of `user_id` and followed accounts via `UNION ALL`.
   * Each branch pre-filters to the follow graph and pre-limits before the outer sort (FR-021, spec 011).
   * @param limit - page size (already +1 for `hasMore`)
   */
  async feed(
    user_id: string,
    limit: number = 10,
    cursor?: string,
    direction: 'next' | 'previous' = 'next',
  ): Promise<IPaginatedResult<IFeedPost>> {
    const decoded = decodeFeedCursor(cursor);
    const connection = await pool.connect();
    try {
      const pageSize = Math.max(0, limit - 1);
      // The instant is bound as the six-digit string, because a Date would keep three digits only.
      const cursorAt: string | null = decoded ? decoded.at : null;
      const cursorId: string | null = decoded ? decoded.id : null;
      const next = direction === 'next';
      const order = next ? 'DESC' : 'ASC';

      const postCmp = next
        ? '(p.updated_at < $2 OR (p.updated_at = $2 AND p.post_id < $3::uuid))'
        : '(p.updated_at > $2 OR (p.updated_at = $2 AND p.post_id > $3::uuid))';
      const shareCmp = next
        ? '(s.created_at < $2 OR (s.created_at = $2 AND s.share_id < $3::uuid))'
        : '(s.created_at > $2 OR (s.created_at = $2 AND s.share_id > $3::uuid))';

      const sql = `
        (
          SELECT
            'post'::text AS type,
            p.post_id::text AS activity_id,
            p.updated_at AS activity_at,
            ${CURSOR_AT_POST} AS activity_cursor_at,
            p.post_id, p.description, p.image,
            p.number_of_likes, p.number_of_comments, p.number_of_shares,
            p.user_id, u.user_name, u.picture, u.first_name, u.last_name,
            NULL::uuid AS shared_by_user_id,
            NULL::text AS shared_by_user_name,
            NULL::varchar AS share_commentary,
            EXISTS (SELECT 1 FROM likes l WHERE l.post_id = p.post_id AND l.user_id = $1) AS is_liked,
            EXISTS (SELECT 1 FROM bookmarks b WHERE b.post_id = p.post_id AND b.user_id = $1) AS is_bookmarked,
            EXISTS (SELECT 1 FROM shares sh WHERE sh.original_post_id = p.post_id AND sh.user_id = $1) AS is_shared,
            COALESCE((SELECT json_agg(t.name) FROM post_tags pt JOIN tags t ON t.tag_id = pt.tag_id WHERE pt.post_id = p.post_id), '[]'::json) AS tags
          FROM posts p
          JOIN users u ON u.user_id = p.user_id
          WHERE
            (p.user_id = $1
              OR p.user_id IN (SELECT user_id_followed FROM follows WHERE user_id_following = $1))
            AND ($2::timestamptz IS NULL OR ${postCmp})
          ORDER BY p.updated_at ${order}, p.post_id ${order}
          LIMIT $4
        )
        UNION ALL
        (
          SELECT
            'share'::text AS type,
            s.share_id::text AS activity_id,
            s.created_at AS activity_at,
            ${CURSOR_AT_SHARE} AS activity_cursor_at,
            p.post_id, p.description, p.image,
            p.number_of_likes, p.number_of_comments, p.number_of_shares,
            p.user_id, pu.user_name, pu.picture, pu.first_name, pu.last_name,
            s.user_id AS shared_by_user_id,
            su.user_name::text AS shared_by_user_name,
            s.commentary AS share_commentary,
            EXISTS (SELECT 1 FROM likes l WHERE l.post_id = p.post_id AND l.user_id = $1) AS is_liked,
            EXISTS (SELECT 1 FROM bookmarks b WHERE b.post_id = p.post_id AND b.user_id = $1) AS is_bookmarked,
            EXISTS (SELECT 1 FROM shares sh WHERE sh.original_post_id = p.post_id AND sh.user_id = $1) AS is_shared,
            COALESCE((SELECT json_agg(t.name) FROM post_tags pt JOIN tags t ON t.tag_id = pt.tag_id WHERE pt.post_id = p.post_id), '[]'::json) AS tags
          FROM shares s
          JOIN posts p ON p.post_id = s.original_post_id
          JOIN users pu ON pu.user_id = p.user_id
          JOIN users su ON su.user_id = s.user_id
          WHERE
            (s.user_id = $1
              OR s.user_id IN (SELECT user_id_followed FROM follows WHERE user_id_following = $1))
            AND ($2 IS NULL OR ${shareCmp})
          ORDER BY s.created_at ${order}, s.share_id ${order}
          LIMIT $4
        )
        ORDER BY activity_at ${order}, activity_id ${order}
        LIMIT $4
      `;

      const result: QueryResult<TFeedPostRow> = await connection.query(sql, [
        user_id,
        cursorAt,
        cursorId,
        limit,
      ]);

      return buildFeedPage(result.rows, pageSize, direction);
    } catch (error) {
      throw new Error(`feed model: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }
}

export default PostModel;
