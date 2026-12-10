import { NextFunction, Request, Response } from 'express';
import { body, param, validationResult } from 'express-validator';
import { MEDIA_FILENAME_REGEX } from '../../services/mediaStorage.js';

// ───── CONSTANTS ──────────────────────────────

const CONVERSATION_KEY_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ───── SEND MESSAGE VALIDATION ──────────────────────────────

export const validateSendMessage = [
  param('recipientId')
    .notEmpty()
    .withMessage('Recipient ID is required')
    .isUUID()
    .withMessage('Recipient ID must be a valid UUID'),
  body('content')
    .exists({ values: 'null' })
    .withMessage('Message content is required')
    .isString()
    .withMessage('Message content must be a string')
    .trim()
    .isLength({ min: 1, max: 2000 })
    .withMessage('Message content must be between 1 and 2000 characters'),
];

/**
 * Validate `POST /api/messages/:recipientId` returning 400 on param errors and 422 on body errors.
 *
 * @param req - Express request
 * @param res - Express response
 * @param next - Express next callback
 * @returns HTTP 400 or 422 JSON error envelope when validation fails
 */
export const sendMessageValidationMiddleware = (
  req: Request,
  res: Response,
  next: NextFunction,
): Response | void => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    const allErrors = errors.array();
    const hasParamError = allErrors.some(
      (err) => err.type === 'field' && err.location === 'params',
    );
    return res.status(hasParamError ? 400 : 422).json({
      success: false,
      message: 'validation error',
      errors: allErrors,
    });
  }
  next();
};

// ───── CONVERSATION KEY VALIDATION ──────────────────────────────

export const validateConversationKey = [
  param('conversationKey')
    .notEmpty()
    .withMessage('Conversation key is required')
    .matches(CONVERSATION_KEY_REGEX)
    .withMessage('Conversation key must be a valid canonical UUID pair'),
];

// ───── MEDIA PARAM VALIDATION ──────────────────────────────

export const validateMediaParams = [
  param('namespace').isIn(['attachments', 'previews']).withMessage('Invalid media namespace'),
  param('filename').matches(MEDIA_FILENAME_REGEX).withMessage('Invalid media filename'),
];
