import { query } from 'express-validator';
import { decodeActivityCursor } from '../../utilities/activityCursor.js';

// Rejects malformed feed cursors before any query runs (FR-043c); absent or empty means page one.
export const activityCursorValidator = [
  query('cursor')
    .optional({ values: 'falsy' })
    .custom((value: unknown) => {
      if (typeof value !== 'string') {
        return true;
      }
      const decoded = decodeActivityCursor(value);
      if (!decoded || Number.isNaN(new Date(decoded.at).getTime())) {
        throw new Error('Invalid pagination cursor');
      }
      return true;
    }),
];
