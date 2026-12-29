import { TCompositeCursor, TMessageCursorKeyFormat } from '../types/cursor.js';
import { AppError } from './appError.js';
import {
  isConversationKey,
  isStrictUtcIso,
  isUuid,
  MAX_CURSOR_LENGTH,
} from './cursorValidation.js';

// ───── COMPOSITE MESSAGE CURSOR HELPERS ──────────────────────────────

const BASE64URL_REGEX = /^[A-Za-z0-9_-]+$/;

const KEY_FORMAT_CHECKS: Record<TMessageCursorKeyFormat, (id: string) => boolean> = {
  uuid: isUuid,
  conversation_key: isConversationKey,
};

export function encodeCompositeCursor(ts: string, id: string): string {
  return Buffer.from(JSON.stringify({ ts, id }), 'utf8').toString('base64url');
}

/**
 * @param keyFormat - what the `id` names on the endpoint that reads the cursor: a message or user id, or a
 *   conversation key on the conversation and request lists
 * @throws AppError (400) 'Invalid pagination cursor' when the cursor was not written by `encodeCompositeCursor`
 *   for that key format
 */
export function decodeCompositeCursor(
  rawCursor: string,
  keyFormat: TMessageCursorKeyFormat = 'uuid',
): TCompositeCursor {
  try {
    if (rawCursor.length > MAX_CURSOR_LENGTH || !BASE64URL_REGEX.test(rawCursor)) {
      throw new AppError('Invalid pagination cursor', 400);
    }

    const parsed: unknown = JSON.parse(Buffer.from(rawCursor, 'base64url').toString('utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new AppError('Invalid pagination cursor', 400);
    }

    const keys = Object.keys(parsed);
    if (keys.length !== 2 || !keys.includes('ts') || !keys.includes('id')) {
      throw new AppError('Invalid pagination cursor', 400);
    }

    const { ts, id } = parsed as Record<string, unknown>;
    if (
      typeof ts !== 'string' ||
      typeof id !== 'string' ||
      !isStrictUtcIso(ts) ||
      !KEY_FORMAT_CHECKS[keyFormat](id)
    ) {
      throw new AppError('Invalid pagination cursor', 400);
    }

    // The database compares a conversation key as text against the lowercase keys it stores.
    return { ts, id: keyFormat === 'conversation_key' ? id.toLowerCase() : id };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    throw new AppError('Invalid pagination cursor', 400, true, { cause: error });
  }
}
