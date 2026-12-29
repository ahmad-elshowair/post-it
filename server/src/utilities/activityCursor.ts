import { TActivityCursor } from '../types/cursor.js';
import { isStrictUtcIso, isUuid, MAX_CURSOR_LENGTH } from './cursorValidation.js';

// ───── UNIFIED FEED CURSOR HELPERS ──────────────────────────────
// Composite cursor = base64("${activity_at_iso8601}|${activity_id}"), where
// activity_id is post_id for original posts and share_id for shares. The
// activity_id is a unique tie-breaker so pagination never skips/duplicates
// rows that share identical timestamps.

const BASE64_REGEX = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Writes a string instant as it is, so the six digits of a PostgreSQL microsecond timestamp survive; a `Date`
 * carries three.
 */
export const encodeActivityCursor = (activityAt: string | Date, activityId: string): string =>
  Buffer.from(
    `${typeof activityAt === 'string' ? activityAt : activityAt.toISOString()}|${activityId}`,
  ).toString('base64');

/** Returns null, and never throws, for a cursor this encoder did not write. */
export const decodeActivityCursor = (cursor: string): TActivityCursor | null => {
  if (cursor.length > MAX_CURSOR_LENGTH || !BASE64_REGEX.test(cursor)) {
    return null;
  }

  const [at, id, ...extraParts] = Buffer.from(cursor, 'base64').toString('utf8').split('|');
  if (extraParts.length > 0 || !isStrictUtcIso(at ?? '') || !isUuid(id ?? '')) {
    return null;
  }

  return { at, id };
};
