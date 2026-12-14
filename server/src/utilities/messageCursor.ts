import { AppError } from './appError.js';

// ───── COMPOSITE MESSAGE CURSOR HELPERS ──────────────────────────────

export type TCompositeCursor = {
  ts: string;
  id: string;
};

export function encodeCompositeCursor(ts: string, id: string): string {
  return Buffer.from(JSON.stringify({ ts, id }), 'utf8').toString('base64url');
}

export function decodeCompositeCursor(rawCursor: string): TCompositeCursor {
  try {
    const decoded = Buffer.from(rawCursor, 'base64url').toString('utf8');
    const parsed: unknown = JSON.parse(decoded);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      typeof (parsed as { ts?: unknown }).ts !== 'string' ||
      typeof (parsed as { id?: unknown }).id !== 'string'
    ) {
      throw new AppError('Invalid pagination cursor', 400);
    }

    const { ts, id } = parsed as TCompositeCursor;
    if (!ts || !id || Number.isNaN(Date.parse(ts))) {
      throw new AppError('Invalid pagination cursor', 400);
    }
    return { ts, id };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    throw new AppError('Invalid pagination cursor', 400, true, { cause: error });
  }
}
