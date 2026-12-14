import { describe, expect, it } from 'vitest';
import { decodeActivityCursor, encodeActivityCursor } from '../../src/utilities/activityCursor.js';

// ───── ACTIVITY CURSOR CODEC ──────────────────────────────

describe('encodeActivityCursor and decodeActivityCursor', () => {
  it('round-trips a timestamp and activity id losslessly', () => {
    const instant = new Date('2026-01-01T12:34:56.789Z');
    const activityId = '11111111-1111-4111-8111-111111111111';

    const encoded = encodeActivityCursor(instant, activityId);

    expect(decodeActivityCursor(encoded)).toEqual({
      at: '2026-01-01T12:34:56.789Z',
      id: activityId,
    });
  });

  it('preserves millisecond precision across adjacent instants', () => {
    const earlier = new Date('2026-01-01T00:00:00.123Z');
    const later = new Date('2026-01-01T00:00:00.124Z');
    const id = '11111111-1111-4111-8111-111111111111';

    const earlierCursor = encodeActivityCursor(earlier, id);
    const laterCursor = encodeActivityCursor(later, id);

    expect(earlierCursor).not.toBe(laterCursor);
    expect(decodeActivityCursor(earlierCursor)?.at).toBe('2026-01-01T00:00:00.123Z');
    expect(decodeActivityCursor(laterCursor)?.at).toBe('2026-01-01T00:00:00.124Z');
  });

  it.each([
    { label: 'empty string', cursor: '' },
    {
      label: 'base64 without pipe separator',
      cursor: Buffer.from('no-separator').toString('base64'),
    },
    {
      label: 'base64 with leading pipe and empty timestamp',
      cursor: Buffer.from('|some-id').toString('base64'),
    },
    { label: 'non-base64 punctuation', cursor: '!!!not-base64!!!' },
    { label: 'random symbols', cursor: '@@##$$%%' },
  ])('returns null without throwing for $label', ({ cursor }) => {
    expect(decodeActivityCursor(cursor)).toBeNull();
  });

  it('decodes a valid timestamp paired with an empty id', () => {
    const cursor = Buffer.from('2026-01-01T00:00:00.000Z|').toString('base64');

    expect(decodeActivityCursor(cursor)).toEqual({
      at: '2026-01-01T00:00:00.000Z',
      id: '',
    });
  });

  it('splits on the last pipe and decodes non-date timestamps without throwing', () => {
    const withExtraPipe = Buffer.from('2026-01-01T00:00:00.000Z|extra|id-1').toString('base64');
    const nonDate = Buffer.from('not-a-date|abc').toString('base64');

    expect(decodeActivityCursor(withExtraPipe)).toEqual({
      at: '2026-01-01T00:00:00.000Z|extra',
      id: 'id-1',
    });
    expect(decodeActivityCursor(nonDate)).toEqual({
      at: 'not-a-date',
      id: 'abc',
    });
  });
});
