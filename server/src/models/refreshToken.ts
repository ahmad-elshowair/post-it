import { PoolClient, QueryResult } from 'pg';
import pool from '../database/pool.js';
import { RefreshToken } from '../types/refreshToken.js';

type TTokenStatus = 'valid' | 'revoked' | 'invalid';

class RefreshTokenModel {
  /** Joins `externalClient` when provided; a caller that passes one commits the insert itself. */
  async createToken(
    userId: string,
    fingerprintHash: string,
    expiresAt: Date,
    externalClient?: PoolClient,
  ): Promise<string> {
    const connection = externalClient ?? (await pool.connect());
    const ownsConnection = !externalClient;
    try {
      if (ownsConnection) await connection.query('BEGIN');
      const sql =
        'INSERT INTO refresh_tokens (user_id, fingerprint_hash, expires_at) VALUES($1, $2, $3) RETURNING *';

      const values = [userId, fingerprintHash, expiresAt];

      const result: QueryResult<RefreshToken> = await connection.query(sql, values);
      if (ownsConnection) await connection.query('COMMIT');
      return result.rows[0].token_id;
    } catch (error) {
      if (ownsConnection) await connection.query('ROLLBACK');
      console.error('error creating refresh token', error);
      throw new Error(`create refresh token model error: ${(error as Error).message}`, {
        cause: error,
      });
    } finally {
      if (ownsConnection) connection.release();
    }
  }

  /**
   * Revoking the consumed token and issuing its successor is one transaction: a failure at any step leaves the
   * consumed token valid and writes no successor, and no reader ever sees a successor beside a valid consumed token.
   */
  async rotateToken(
    userId: string,
    oldFingerprintHash: string,
    newFingerprintHash: string,
    expiresAt: Date,
  ): Promise<string> {
    const connection = await pool.connect();
    try {
      await connection.query('BEGIN');

      const sql = `
        UPDATE refresh_tokens
        SET is_revoked = true, revoked_at = $1
        WHERE user_id = $2 AND fingerprint_hash = $3 AND is_revoked = false
      `;

      const values = [new Date(), userId, oldFingerprintHash];

      await connection.query(sql, values);

      const newTokenId = await this.createToken(userId, newFingerprintHash, expiresAt, connection);
      await connection.query('COMMIT');
      return newTokenId;
    } catch (error) {
      await connection.query('ROLLBACK');
      console.error('error rotating refresh token', error);
      throw new Error(`rotate refresh token model error: ${(error as Error).message}`, {
        cause: error,
      });
    } finally {
      connection.release();
    }
  }

  /**
   * Judge a presented token by the row it was issued from.
   * @returns `'valid'` while its row is neither revoked nor expired; `'revoked'` once a rotation or a revocation of
   *   every session turned that row off, which means a consumed token is presented again; `'invalid'` when no row
   *   matches or the row expired without ever being revoked
   */
  async verifyTokenStatus(userId: string, fingerprintHash: string): Promise<TTokenStatus> {
    const connection = await pool.connect();
    try {
      const sql = `SELECT is_revoked, expires_at > $3 AS unexpired
        FROM refresh_tokens
        WHERE user_id = $1
        AND fingerprint_hash = $2`;

      const values = [userId, fingerprintHash, new Date()];

      const result: QueryResult<Pick<RefreshToken, 'is_revoked'> & { unexpired: boolean }> =
        await connection.query(sql, values);

      if (result.rows.some((row) => !row.is_revoked && row.unexpired)) {
        return 'valid';
      }
      if (result.rows.some((row) => row.is_revoked)) {
        return 'revoked';
      }
      return 'invalid';
    } catch (error) {
      console.error('error verifying refresh token', error);
      throw new Error(`verify refresh token model error: ${(error as Error).message}`, {
        cause: error,
      });
    } finally {
      connection.release();
    }
  }

  async revokeAllUserTokens(userId: string): Promise<number | null> {
    const connection = await pool.connect();
    try {
      await connection.query('BEGIN');
      const sql = `
        UPDATE refresh_tokens
        SET is_revoked = true, revoked_at = $1
        WHERE user_id = $2 AND is_revoked = false
      `;
      const values = [new Date(), userId];
      const result = await connection.query(sql, values);

      await connection.query('COMMIT');

      return result.rowCount;
    } catch (error) {
      await connection.query('ROLLBACK');
      console.error('error revoking all user tokens', error);
      throw new Error(`revoke all user tokens model error: ${(error as Error).message}`, {
        cause: error,
      });
    } finally {
      connection.release();
    }
  }

  // Deletes tokens expired for more than 7 days to preserve a short audit window.
  async removeExpiredTokens(): Promise<number | null> {
    const connection = await pool.connect();
    try {
      await connection.query('BEGIN');
      const sql = `
      DELETE FROM refresh_tokens
      WHERE expires_at < $1
      `;

      const expireDate = new Date();
      expireDate.setDate(expireDate.getDate() - 7);

      const result = await connection.query(sql, [expireDate]);

      await connection.query('COMMIT');

      return result.rowCount;
    } catch (error) {
      await connection.query('ROLLBACK');
      console.error('error removing all expired token', error);
      throw new Error(`remove expired token model error: ${(error as Error).message}`, {
        cause: error,
      });
    } finally {
      connection.release();
    }
  }
}

export default RefreshTokenModel;
