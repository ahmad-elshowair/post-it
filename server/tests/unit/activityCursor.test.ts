import { describe, expect, it } from 'vitest';
import { decodeActivityCursor, encodeActivityCursor } from '../../src/utilities/activityCursor.js';

// ───── ACTIVITY CURSOR CODEC ──────────────────────────────

const ACTIVITY_ID = '11111111-1111-4111-8111-111111111111';
const TS_MS = '2026-01-01T12:34:56.789Z';

const encodeRaw = (payload: string): string => Buffer.from(payload, 'utf8').toString('base64');

describe('encodeActivityCursor and decodeActivityCursor', () => {
  it('round-trips a timestamp and activity id losslessly', () => {
    const instant = new Date(TS_MS);

    const encoded = encodeActivityCursor(instant, ACTIVITY_ID);

    expect(decodeActivityCursor(encoded)).toEqual({ at: TS_MS, id: ACTIVITY_ID });
  });

  it('preserves millisecond precision across adjacent instants', () => {
    const earlier = new Date('2026-01-01T00:00:00.123Z');
    const later = new Date('2026-01-01T00:00:00.124Z');

    const earlierCursor = encodeActivityCursor(earlier, ACTIVITY_ID);
    const laterCursor = encodeActivityCursor(later, ACTIVITY_ID);

    expect(earlierCursor).not.toBe(laterCursor);
    expect(decodeActivityCursor(earlierCursor)?.at).toBe('2026-01-01T00:00:00.123Z');
    expect(decodeActivityCursor(laterCursor)?.at).toBe('2026-01-01T00:00:00.124Z');
  });

  it('preserves all six microsecond digits of a string instant', () => {
    const earlier = encodeActivityCursor('2026-01-01T00:00:00.123456Z', ACTIVITY_ID);
    const later = encodeActivityCursor('2026-01-01T00:00:00.123457Z', ACTIVITY_ID);

    expect(earlier).not.toBe(later);
    expect(decodeActivityCursor(earlier)).toEqual({
      at: '2026-01-01T00:00:00.123456Z',
      id: ACTIVITY_ID,
    });
    expect(decodeActivityCursor(later)).toEqual({
      at: '2026-01-01T00:00:00.123457Z',
      id: ACTIVITY_ID,
    });
  });

  it('decodes a cursor issued before microsecond precision, with three fractional digits', () => {
    expect(decodeActivityCursor(encodeRaw(`${TS_MS}|${ACTIVITY_ID}`))).toEqual({
      at: TS_MS,
      id: ACTIVITY_ID,
    });
  });

  it.each([
    { label: 'empty string', cursor: '' },
    {
      label: 'base64 without pipe separator',
      cursor: encodeRaw('no-separator'),
    },
    {
      label: 'base64 with leading pipe and empty timestamp',
      cursor: encodeRaw('|some-id'),
    },
    { label: 'non-base64 punctuation', cursor: '!!!not-base64!!!' },
    { label: 'random symbols', cursor: '@@##$$%%' },
    {
      label: 'more than one pipe',
      cursor: encodeRaw(`${TS_MS}|extra|${ACTIVITY_ID}`),
    },
    {
      label: 'more than 512 characters',
      cursor: encodeRaw(`${' '.repeat(400)}${TS_MS}|${ACTIVITY_ID}`),
    },
    { label: 'an empty id', cursor: encodeRaw(`${TS_MS}|`) },
    { label: 'an id that is not a UUID', cursor: encodeRaw(`${TS_MS}|not-a-uuid`) },
    {
      label: 'an id that carries a conversation key',
      cursor: encodeRaw(`${TS_MS}|${ACTIVITY_ID}:${ACTIVITY_ID}`),
    },
  ])('returns null without throwing for $label', ({ cursor }) => {
    expect(decodeActivityCursor(cursor)).toBeNull();
  });

  it.each([
    { label: 'not a date', at: 'not-a-date' },
    { label: 'a bare year', at: '2024' },
    { label: 'without fractional digits', at: '2026-01-01T00:00:00Z' },
    { label: 'with a non-UTC offset', at: '2026-01-01T00:00:00.000+07:00' },
    { label: 'with seven fractional digits', at: '2026-01-01T00:00:00.1234567Z' },
    { label: 'an impossible calendar date', at: '2026-02-30T00:00:00.000Z' },
  ])('returns null for a timestamp that is $label', ({ at }) => {
    expect(decodeActivityCursor(encodeRaw(`${at}|${ACTIVITY_ID}`))).toBeNull();
  });
});
