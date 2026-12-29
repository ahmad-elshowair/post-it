import { QueryResult } from 'pg';
import { user_model } from '../controllers/factory.js';
import db from '../database/pool.js';
import { TRegisterCredentials, TUser } from '../types/users.js';
import { AppError } from '../utilities/appError.js';
import passwords from '../utilities/passwords.js';

class AuthModel {
  async register(registerCredentials: TRegisterCredentials): Promise<TUser> {
    const connection = await db.connect();
    try {
      await connection.query('BEGIN');

      const hashedPassword = passwords.hashPassword(registerCredentials.password);
      const sql = `
          INSERT INTO users (
            first_name,
            last_name,
            user_name,
            email,
            password,
            is_online
          ) 
          VALUES ($1, $2, $3, $4, $5, $6)
          RETURNING *`;
      const values = [
        registerCredentials.first_name,
        registerCredentials.last_name,
        registerCredentials.user_name,
        registerCredentials.email,
        hashedPassword,
        true,
      ];

      const result: QueryResult<TUser> = await connection.query(sql, values);

      const userRoleResult: QueryResult<{ role_id: string }> = await connection.query(
        "SELECT role_id FROM roles WHERE name = 'user'",
      );
      if (userRoleResult.rows.length > 0) {
        await connection.query('INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)', [
          result.rows[0].user_id,
          userRoleResult.rows[0].role_id,
        ]);
      }

      await connection.query('COMMIT');

      return result.rows[0];
    } catch (error) {
      await connection.query('ROLLBACK');
      console.error(`[AUTH MODEL] register error: ${(error as Error).message}`);

      throw new Error(`failed to register user: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }

  /**
   * @throws AppError (401) for an email nobody registered or a wrong password, the same answer for both; (403)
   *   for a suspended account, judged only once the password is proven
   */
  async login(email: string, password: string): Promise<TUser> {
    const connection = await db.connect();
    let inTransaction = false;
    try {
      const result = await connection.query<TUser>('SELECT * FROM users WHERE email=$1', [email]);
      const user = result.rows[0];

      // The password goes through bcrypt even when no account matches, so the time taken tells nothing.
      const isPasswordValid = passwords.checkPassword(
        password,
        user?.password ?? passwords.getDummyHash(),
      );
      if (!user || !isPasswordValid) {
        throw new AppError('Invalid email or password', 401);
      }

      const bannedCheck = await connection.query(
        `SELECT 1 FROM user_roles ur
         JOIN roles r ON ur.role_id = r.role_id
         WHERE ur.user_id = $1 AND r.name = 'banned'`,
        [user.user_id],
      );
      if (bannedCheck.rowCount !== 0 && bannedCheck.rowCount !== null) {
        throw new AppError('Account is suspended', 403);
      }

      if (user.is_online === false) {
        await connection.query('BEGIN');
        inTransaction = true;
        await user_model.updateOnlineStatus(user.user_id as string, true, connection);
        const updatedUserResult = await connection.query<TUser>(
          'SELECT * FROM users WHERE user_id=$1',
          [user.user_id],
        );

        await connection.query('COMMIT');
        inTransaction = false;
        return updatedUserResult.rows[0];
      }
      return user;
    } catch (error) {
      // A failure before BEGIN has nothing to roll back.
      if (inTransaction) await connection.query('ROLLBACK');
      if (error instanceof AppError) {
        throw error;
      }
      console.error(`[AUTH MODEL] login error: ${(error as Error).message}`);
      throw new Error(`failed to login user: ${(error as Error).message}`, { cause: error });
    } finally {
      connection.release();
    }
  }
}

export default AuthModel;
