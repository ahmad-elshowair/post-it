import { body, param, query } from 'express-validator';
import { ALLOWED_UPDATE_FIELDS } from '../../utilities/build-update-query.js';
import { validateUUID } from './common.js';
import { paginationValidator } from './pagination.js';

export const validateGetUsers = paginationValidator;

export const validateUpdateUser = [
  ...validateUUID('user_id', 'User ID'),

  body()
    .custom((value: Record<string, unknown>) =>
      Object.keys(value ?? {}).some((field) => ALLOWED_UPDATE_FIELDS.has(field)),
    )
    .withMessage('Provide at least one updatable field'),

  body('user_name')
    .optional()
    .isString()
    .withMessage('Username must be a string')
    .isLength({
      min: 3,
      max: 30,
    })
    .withMessage('Username must be between 3 and 30 characters long')
    .matches(/^[a-zA-Z0-9_-]+$/)
    .withMessage('Username must be alphanumeric with underscores and hyphens only'),

  body('first_name')
    .optional()
    .isString()
    .withMessage('First name must be a string')
    .isLength({ min: 3, max: 50 })
    .withMessage('First name must be between 3 and 50 characters long'),

  body('last_name')
    .optional()
    .isString()
    .withMessage('Last name must be a string')
    .isLength({ min: 3, max: 50 })
    .withMessage('Last name must be between 3 and 50 characters long'),

  body('email')
    .optional()
    .isEmail()
    .withMessage('Email must be a valid email address')
    .normalizeEmail(),

  body('password')
    .optional()
    .isString()
    .withMessage('Password must be a string')
    .isLength({ min: 6, max: 64 })
    .withMessage('Password must be between 6 and 64 characters long'),

  body('bio')
    .optional()
    .isString()
    .withMessage('Bio must be a string')
    .trim()
    .isLength({ max: 500 })
    .withMessage('Bio must be between 0 and 500 characters long'),

  body('city')
    .optional()
    .isString()
    .withMessage('City must be a string')
    .trim()
    .isLength({ max: 50 })
    .withMessage('City must be at most 50 characters long'),

  body('marital_status')
    .optional()
    .isIn(['single', 'married', 'divorced', 'widowed', ''])
    .withMessage('Invalid marital status'),

  body('home_town')
    .optional()
    .isString()
    .withMessage('Home town must be a string')
    .trim()
    .isLength({ max: 50 })
    .withMessage('Home town must be at most 50 characters long'),

  body('picture')
    .optional()
    .isString()
    .withMessage('Picture must be a string')
    .trim()
    .isLength({ max: 255 })
    .withMessage('Picture must be at most 255 characters long')
    .matches(/^(?:https?:\/\/[^\s"'<>]+|\/?[A-Za-z0-9._~/-]*)$/)
    .withMessage('Picture must be a file path or an http(s) URL'),

  body('cover')
    .optional()
    .isString()
    .withMessage('Cover must be a string')
    .trim()
    .isLength({ max: 255 })
    .withMessage('Cover must be at most 255 characters long')
    .matches(/^(?:https?:\/\/[^\s"'<>]+|\/?[A-Za-z0-9._~/-]*)$/)
    .withMessage('Cover must be a file path or an http(s) URL'),
];

export const validateDeleteUser = validateUUID('user_id', 'User ID');

export const validateGetUserById = validateUUID('user_id', 'User ID');

export const validateGetUserByUsername = [
  param('user_name')
    .notEmpty()
    .withMessage('User name is required')
    .isString()
    .withMessage('User name must be a string')
    .isLength({ min: 3, max: 30 })
    .withMessage('User name must be between 3 and 30 characters long')
    .matches(/^[a-zA-Z0-9_-]+$/)
    .withMessage('User name must be alphanumeric with underscores and hyphens only'),
];

export const validateGetFriends = [
  ...validateUUID('user_id', 'User ID'),

  query('is_online')
    .optional()
    .custom((value) => {
      if (value === 'true' || value === 'false' || value === '1' || value === '0') {
        return true;
      }
      throw new Error('is_online must be a boolean value');
    }),
];
