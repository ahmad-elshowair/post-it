import { describe, expect, it } from 'vitest';
import { AppError } from '../../src/utilities/appError.js';
import { decodeCompositeCursor, encodeCompositeCursor } from '../../src/utilities/messageCursor.js';

// ───── MESSAGE COMPOSITE CURSOR CODEC ──────────────────────────────

const encodeRaw = (payload: unknown): string =>
  Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');

describe('encodeCompositeCursor and decodeCompositeCursor', () => {
  it('round-trips timestamp and id losslessly with microsecond precision', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const tsA = '2026-01-01T12:34:56.123456Z';
    const tsB = '2026-01-01T12:34:56.123457Z';

    const cursorA = encodeCompositeCursor(tsA, id);
    const cursorB = encodeCompositeCursor(tsB, id);

    expect(cursorA).not.toBe(cursorB);
    expect(decodeCompositeCursor(cursorA)).toEqual({ ts: tsA, id });
    expect(decodeCompositeCursor(cursorB)).toEqual({ ts: tsB, id });
  });

  it.each([
    { label: 'empty string', cursor: '' },
    { label: 'non-JSON payload', cursor: Buffer.from('not-json', 'utf8').toString('base64url') },
    { label: 'JSON null', cursor: encodeRaw(null) },
    { label: 'JSON array', cursor: encodeRaw(['2026-01-01T00:00:00Z', '1']) },
    { label: 'JSON primitive string', cursor: encodeRaw('2026-01-01T00:00:00Z') },
    { label: 'JSON primitive number', cursor: encodeRaw(42) },
    { label: 'missing ts field', cursor: encodeRaw({ id: 'abc' }) },
    { label: 'missing id field', cursor: encodeRaw({ ts: '2026-01-01T00:00:00Z' }) },
    { label: 'non-string ts', cursor: encodeRaw({ ts: 123, id: 'abc' }) },
    { label: 'non-string id', cursor: encodeRaw({ ts: '2026-01-01T00:00:00Z', id: 123 }) },
    { label: 'empty ts', cursor: encodeRaw({ ts: '', id: 'abc' }) },
    { label: 'empty id', cursor: encodeRaw({ ts: '2026-01-01T00:00:00Z', id: '' }) },
    { label: 'unparseable ts', cursor: encodeRaw({ ts: 'not-a-date', id: 'abc' }) },
  ])('throws AppError 400 Invalid pagination cursor for $label', ({ cursor }) => {
    let caught: unknown;
    try {
      decodeCompositeCursor(cursor);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(AppError);
    expect((caught as AppError).status).toBe(400);
    expect((caught as AppError).message).toBe('Invalid pagination cursor');
  });
});
