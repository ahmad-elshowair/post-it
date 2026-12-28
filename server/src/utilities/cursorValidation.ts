// ───── CURSOR VALIDATION HELPERS ──────────────────────────────

export const MAX_CURSOR_LENGTH = 512;

// The validator on the route refuses a larger limit; a model clamps to it so that a direct caller cannot ask
// for a whole table.
export const MAX_PAGE_SIZE = 50;

// Three fractional digits for a cursor issued before microseconds were kept, six for one issued since.
const STRICT_UTC_ISO_REGEX = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.\d{3,6}Z$/;
const UUID_PATTERN = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const UUID_REGEX = new RegExp(`^${UUID_PATTERN}$`, 'i');
const CONVERSATION_KEY_REGEX = new RegExp(`^${UUID_PATTERN}:${UUID_PATTERN}$`, 'i');

export const isStrictUtcIso = (value: string): boolean => {
  const match = STRICT_UTC_ISO_REGEX.exec(value);
  if (match === null) {
    return false;
  }

  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  // A date that does not exist, 30 February or the 24th hour, rolls into the next month or day instead of failing.
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second
  );
};

export const isUuid = (value: string): boolean => UUID_REGEX.test(value);

/** The two ids are in the order the key is stored in: the smaller one first. */
export const isConversationKey = (value: string): boolean => {
  if (!CONVERSATION_KEY_REGEX.test(value)) {
    return false;
  }
  const [first, second] = value.toLowerCase().split(':');
  return first < second;
};
