import { describe, expect, it } from 'vitest';
import { AppError } from '../../src/utilities/appError.js';
import { decodeCompositeCursor, encodeCompositeCursor } from '../../src/utilities/messageCursor.js';

// ───── MESSAGE COMPOSITE CURSOR CODEC ──────────────────────────────

const UUID_A = '00000000-0000-4000-8000-000000000001';
const UUID_B = '00000000-0000-4000-8000-000000000002';
const TS_MS = '2026-01-01T12:34:56.123Z';
const TS_US = '2026-01-01T12:34:56.123456Z';

const encodeRaw = (payload: unknown): string =>
  Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');

const expectInvalidCursor = (cursor: string, keyFormat?: 'uuid' | 'conversation_key') => {
  let caught: unknown;
  try {
    decodeCompositeCursor(cursor, keyFormat);
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeInstanceOf(AppError);
  expect((caught as AppError).status).toBe(400);
  expect((caught as AppError).message).toBe('Invalid pagination cursor');
};

describe('encodeCompositeCursor and decodeCompositeCursor', () => {
  it('round-trips timestamp and id losslessly with microsecond precision', () => {
    const id = '11111111-1111-4111-8111-111111111111';

    const cursorA = encodeCompositeCursor(TS_US, id);
    const cursorB = encodeCompositeCursor('2026-01-01T12:34:56.123457Z', id);

    expect(cursorA).not.toBe(cursorB);
    expect(decodeCompositeCursor(cursorA)).toEqual({ ts: TS_US, id });
    expect(decodeCompositeCursor(cursorB)).toEqual({ ts: '2026-01-01T12:34:56.123457Z', id });
  });

  it('accepts a cursor issued before microsecond precision, with three fractional digits', () => {
    expect(decodeCompositeCursor(encodeCompositeCursor(TS_MS, UUID_A))).toEqual({
      ts: TS_MS,
      id: UUID_A,
    });
  });

  it.each([
    { label: 'empty string', cursor: '' },
    { label: 'non-JSON payload', cursor: Buffer.from('not-json', 'utf8').toString('base64url') },
    { label: 'JSON null', cursor: encodeRaw(null) },
    { label: 'JSON array', cursor: encodeRaw(['2026-01-01T00:00:00Z', '1']) },
    { label: 'JSON primitive string', cursor: encodeRaw('2026-01-01T00:00:00Z') },
    { label: 'JSON primitive number', cursor: encodeRaw(42) },
    { label: 'missing ts field', cursor: encodeRaw({ id: UUID_A }) },
    { label: 'missing id field', cursor: encodeRaw({ ts: TS_MS }) },
    { label: 'unexpected extra field', cursor: encodeRaw({ ts: TS_MS, id: UUID_A, extra: 1 }) },
    { label: 'non-string ts', cursor: encodeRaw({ ts: 123, id: UUID_A }) },
    { label: 'non-string id', cursor: encodeRaw({ ts: TS_MS, id: 123 }) },
    { label: 'empty ts', cursor: encodeRaw({ ts: '', id: UUID_A }) },
    { label: 'empty id', cursor: encodeRaw({ ts: TS_MS, id: '' }) },
    { label: 'unparseable ts', cursor: encodeRaw({ ts: 'not-a-date', id: UUID_A }) },
    { label: 'id that is not a UUID', cursor: encodeRaw({ ts: TS_MS, id: 'not-a-uuid' }) },
    {
      label: 'id that is a conversation key where a message id is expected',
      cursor: encodeCompositeCursor(TS_MS, `${UUID_A}:${UUID_B}`),
    },
    {
      // The padding is JSON whitespace, so only the length rule can refuse this cursor.
      label: 'more than 512 characters',
      cursor: Buffer.from(
        `${' '.repeat(500)}${JSON.stringify({ ts: TS_MS, id: UUID_A })}`,
        'utf8',
      ).toString('base64url'),
    },
    {
      label: 'standard base64 with padding instead of base64url',
      cursor: Buffer.from(JSON.stringify({ ts: TS_MS, id: UUID_A }), 'utf8').toString('base64'),
    },
    {
      label: 'padded base64url',
      cursor: `${encodeRaw({ ts: TS_MS, id: UUID_A })}=`,
    },
  ])('throws AppError 400 Invalid pagination cursor for $label', ({ cursor }) => {
    expectInvalidCursor(cursor);
  });

  it.each([
    { label: 'a bare year', ts: '2024' },
    { label: 'no fractional digits', ts: '2026-01-01T12:34:56Z' },
    { label: 'a non-UTC offset', ts: '2026-01-01T12:34:56+07:00' },
    { label: 'seven fractional digits', ts: '2026-01-01T12:34:56.1234567Z' },
    { label: 'an impossible calendar date', ts: '2026-02-30T00:00:00.000Z' },
    { label: 'an impossible hour', ts: '2026-01-01T24:00:00.000Z' },
    { label: 'a space in place of T', ts: '2026-01-01 12:34:56.123Z' },
  ])('throws AppError 400 for a timestamp that is $label', ({ ts }) => {
    expectInvalidCursor(encodeRaw({ ts, id: UUID_A }));
  });
});

describe('decodeCompositeCursor with the conversation_key format', () => {
  it('round-trips a canonical conversation key', () => {
    const cursor = encodeCompositeCursor(TS_US, `${UUID_A}:${UUID_B}`);

    expect(decodeCompositeCursor(cursor, 'conversation_key')).toEqual({
      ts: TS_US,
      id: `${UUID_A}:${UUID_B}`,
    });
  });

  it('returns an uppercase conversation key in the lowercase the database stores', () => {
    const uppercaseKey = `${UUID_A.toUpperCase()}:${UUID_B.toUpperCase()}`;

    expect(
      decodeCompositeCursor(encodeCompositeCursor(TS_MS, uppercaseKey), 'conversation_key'),
    ).toEqual({
      ts: TS_MS,
      id: `${UUID_A}:${UUID_B}`,
    });
  });

  it.each([
    { label: 'a single UUID', id: UUID_A },
    { label: 'a reversed pair', id: `${UUID_B}:${UUID_A}` },
    { label: 'a pair of the same UUID', id: `${UUID_A}:${UUID_A}` },
    { label: 'an extra colon', id: `${UUID_A}:${UUID_B}:${UUID_A}` },
    { label: 'a part that is not a UUID', id: `not-a-uuid:${UUID_B}` },
  ])('throws AppError 400 for $label', ({ id }) => {
    expectInvalidCursor(encodeCompositeCursor(TS_MS, id), 'conversation_key');
  });
});
