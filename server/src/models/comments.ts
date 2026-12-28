import { QueryResult } from 'pg';
import pool from '../database/pool.js';
import { IComment } from '../types/comments.js';
import { AppError } from '../utilities/appError.js';

class CommentModel {
  async create(comment: IComment): Promise<IComment> {
    const connection = await pool.connect();
    try {
      await connection.query('BEGIN');
      const sql = `
            INSERT INTO comments (post_id, user_id, content, parent_comment_id)
            VALUES ($1, $2, $3, $4)
            RETURNING *
        `;

      const insertComment = await connection.query(sql, [
        comment.post_id,
        comment.user_id,
        comment.content,
        comment.parent_comment_id,
      ]);

      await connection.query('COMMIT');
      return insertComment.rows[0];
    } catch (error) {
      await connection.query('ROLLBACK');
      console.error(error);
      throw new Error(`create comment model error: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }

  /** @throws AppError (404) if no comment has that ID, (403) if another user wrote it */
  async update(comment_id: string, content: string, user_id: string): Promise<IComment> {
    const connection = await pool.connect();
    try {
      await connection.query('BEGIN');

      const commentExist = await connection.query(
        'SELECT user_id FROM comments WHERE comment_id = $1',
        [comment_id],
      );
      if (commentExist.rowCount === 0) {
        throw new AppError('Comment not found', 404);
      }
      if (commentExist.rows[0].user_id !== user_id) {
        throw new AppError('You are not authorized to modify this comment', 403);
      }

      const sql = `
            UPDATE comments
            SET content = $2, updated_at = CURRENT_TIMESTAMP
            WHERE comment_id = $1
            RETURNING *
        `;
      const updateComment = await connection.query(sql, [comment_id, content]);

      await connection.query('COMMIT');
      return updateComment.rows[0];
    } catch (error) {
      await connection.query('ROLLBACK');
      if (error instanceof AppError) {
        throw error;
      }
      console.error(error);
      throw new Error(`update comment model error: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }

  /** @throws AppError (404) if no comment has that ID, (403) if another user wrote it */
  async delete(comment_id: string, user_id: string): Promise<{ message: string }> {
    const connection = await pool.connect();
    try {
      await connection.query('BEGIN');

      const checkCommentExist = await connection.query(
        'SELECT user_id FROM comments WHERE comment_id = $1',
        [comment_id],
      );
      if (checkCommentExist.rowCount === 0) {
        throw new AppError('Comment not found', 404);
      }
      if (checkCommentExist.rows[0].user_id !== user_id) {
        throw new AppError('You are not authorized to modify this comment', 403);
      }

      const sql = `
            DELETE FROM comments
            WHERE comment_id = $1
        `;

      await connection.query(sql, [comment_id]);

      await connection.query('COMMIT');
      return { message: 'Comment deleted successfully' };
    } catch (error) {
      await connection.query('ROLLBACK');
      if (error instanceof AppError) {
        throw error;
      }
      console.error(error);
      throw new Error(`delete comment model error: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }

  async getCommentsByPostId(post_id: string): Promise<IComment[]> {
    const connection = await pool.connect();
    try {
      const sql = `
            SELECT 
                c.comment_id,
                c.post_id,
                c.user_id,
                c.content,
                c.created_at,
                c.updated_at,
                c.parent_comment_id,
                u.picture,
                u.first_name,
                u.last_name,
                u.user_name
            FROM 
                comments AS c
            JOIN 
                users AS u ON c.user_id = u.user_id
            WHERE 
                c.post_id = $1
            ORDER BY 
                c.created_at ASC
        `;

      const comments: QueryResult<IComment> = await connection.query(sql, [post_id]);

      return comments.rows;
    } catch (error) {
      console.error(error);
      throw new Error(`get comments by post id model error: ${(error as Error).message}`, {
        cause: error,
      });
    } finally {
      connection.release();
    }
  }

  async getRepliesByCommentId(comment_id: string): Promise<IComment[]> {
    const connection = await pool.connect();
    try {
      const sql = `
            SELECT 
                c.comment_id,
                c.post_id,
                c.user_id,
                c.content,
                c.created_at,
                c.updated_at,
                c.parent_comment_id,
                u.picture,
                u.first_name,
                u.last_name,
                u.user_name
            FROM 
                comments AS c
            JOIN 
                users AS u ON c.user_id = u.user_id
            WHERE 
                c.parent_comment_id = $1
            ORDER BY 
                c.created_at ASC
        `;

      const replies: QueryResult<IComment> = await connection.query(sql, [comment_id]);

      return replies.rows;
    } catch (error) {
      console.error(error);
      throw new Error(`get replies by comment id model error: ${(error as Error).message}`, {
        cause: error,
      });
    } finally {
      connection.release();
    }
  }
}

export default CommentModel;
