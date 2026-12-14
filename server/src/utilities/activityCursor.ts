// ───── UNIFIED FEED CURSOR HELPERS ──────────────────────────────
// Composite cursor = base64("${activity_at_iso8601}|${activity_id}"), where
// activity_id is post_id for original posts and share_id for shares. The
// activity_id is a unique tie-breaker so pagination never skips/duplicates
// rows that share identical timestamps.

export const encodeActivityCursor = (activityAt: Date, activityId: string): string =>
  Buffer.from(`${activityAt.toISOString()}|${activityId}`).toString('base64');

export const decodeActivityCursor = (cursor: string): { at: string; id: string } | null => {
  try {
    const decoded = Buffer.from(cursor, 'base64').toString('utf8');
    const sep = decoded.lastIndexOf('|');
    if (sep <= 0) {
      return null;
    }
    return { at: decoded.slice(0, sep), id: decoded.slice(sep + 1) };
  } catch {
    return null;
  }
};
