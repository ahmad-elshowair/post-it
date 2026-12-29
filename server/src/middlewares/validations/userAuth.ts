import { ValidationChain, check } from 'express-validator';
import { QueryResult } from 'pg';
import { user_model } from '../../controllers/factory.js';
import db from '../../database/pool.js';

export const checkLength = (field: string, min: number, message: string): ValidationChain =>
  check(field).isLength({ min }).withMessage(message);

// Trimmed first, so that a length rule holds for the name that is stored and not for the space around it.
const checkUserNameLength: ValidationChain = check('user_name')
  .trim()
  .isLength({ min: 6 })
  .withMessage('USERNAME MUST BE AT LEAST 6 CHARACTERS LONG !')
  .isLength({ max: 30 })
  .withMessage('USERNAME MUST BE AT MOST 30 CHARACTERS LONG !')
  // The profile route reads a user name back under this alphabet; a name outside it could never be reached.
  .matches(/^[a-zA-Z0-9_-]+$/)
  .withMessage('USERNAME MUST USE LETTERS, DIGITS, AN UNDERSCORE OR A HYPHEN ONLY !');

const checkFirstNameLength: ValidationChain = check('first_name')
  .trim()
  .isLength({ min: 3 })
  .withMessage('THE FIRST NAME MUST BE AT LEAST 3 CHARACTERS!')
  .isLength({ max: 50 })
  .withMessage('THE FIRST NAME MUST BE AT MOST 50 CHARACTERS!');

const checkLastNameLength: ValidationChain = check('last_name')
  .trim()
  .isLength({ min: 3 })
  .withMessage('THE LAST NAME MUST BE AT LEAST 3 CHARACTERS!')
  .isLength({ max: 50 })
  .withMessage('THE LAST NAME MUST BE AT MOST 50 CHARACTERS!');

const checkPasswordLength: ValidationChain = checkLength(
  'password',
  6,
  'PASSWORD MUST BE AT LEAST 6 CHARACTERS LONG !',
);

// The same maximum the profile update sets on a new password: two paths that set one credential agree.
// Registration only: an account that set a longer password before this rule must still log in.
const checkPasswordLengthOnRegistration: ValidationChain = checkLength(
  'password',
  6,
  'PASSWORD MUST BE AT LEAST 6 CHARACTERS LONG !',
)
  .isLength({ max: 64 })
  .withMessage('PASSWORD MUST BE AT MOST 64 CHARACTERS LONG !');

const checkIsEmail: ValidationChain = check('email')
  .isEmail()
  .withMessage("Invalid email format! Example: 'example@domain-name.com'")
  .normalizeEmail();

const checkUserNameExists: ValidationChain = check('user_name').custom(
  async (user_name: string) => {
    try {
      const user = await user_model.getUserByUsername(user_name);
      if (user) {
        throw new Error('USERNAME ALREADY EXISTS!');
      }
    } catch (error) {
      if (error instanceof Error && !error.message.includes('User not found')) {
        throw new Error(`${(error as Error).message}!`, { cause: error });
      }
    }
  },
);

const isEmailExist: ValidationChain = check('email').custom(async (email: string) => {
  const connection = await db.connect();
  try {
    await connection.query('BEGIN');
    const result: QueryResult<{ email: string }> = await connection.query(
      'SELECT email FROM users WHERE email=$1',
      [email],
    );

    if (result.rows[0]) {
      throw new Error(`EMAIL ALREADY EXISTS !`);
    }
    await connection.query('COMMIT');
  } catch (error) {
    await connection.query('ROLLBACK');
    throw new Error(`${(error as Error).message}`, { cause: error });
  } finally {
    connection.release();
  }
});
export const registerValidation = [
  checkIsEmail,
  checkPasswordLengthOnRegistration,
  checkUserNameLength,
  checkFirstNameLength,
  checkLastNameLength,
  isEmailExist,
  checkUserNameExists,
];
export const loginValidation = [checkIsEmail, checkPasswordLength];
