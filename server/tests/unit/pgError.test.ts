import { describe, expect, it } from 'vitest';
import { classifyPgError } from '../../src/utilities/pgError.js';

// ───── PG ERROR CLASSIFIER ──────────────────────────────

type TFakePgError = Error & {
  code?: string;
  constraint?: string;
  table?: string;
  schema?: string;
  detail?: string;
  column?: string;
};

const makePgError = (
  code: string,
  metadata: Partial<Omit<TFakePgError, keyof Error | 'code'>> = {},
): TFakePgError => {
  const err = new Error(`pg ${code}`) as TFakePgError;
  err.code = code;
  Object.assign(err, metadata);
  return err;
};

describe('classifyPgError', () => {
  it.each([
    {
      code: '23505',
      httpStatus: 409,
      userMessage: 'Resource already exists',
      retryable: false,
    },
    {
      code: '23503',
      httpStatus: 400,
      userMessage: 'Referenced resource not found',
      retryable: false,
    },
    {
      code: '23514',
      httpStatus: 422,
      userMessage: 'Data validation failed',
      retryable: false,
    },
    {
      code: '40001',
      httpStatus: 503,
      userMessage: 'Service temporarily unavailable',
      retryable: true,
    },
    {
      code: '40P01',
      httpStatus: 503,
      userMessage: 'Service temporarily unavailable',
      retryable: true,
    },
    {
      code: '08006',
      httpStatus: 503,
      userMessage: 'Service temporarily unavailable',
      retryable: false,
    },
    {
      code: '57014',
      httpStatus: 503,
      userMessage: 'Request timed out',
      retryable: false,
    },
    {
      code: '53300',
      httpStatus: 503,
      userMessage: 'Service temporarily unavailable',
      retryable: false,
    },
  ])(
    'maps SQLSTATE $code to HTTP $httpStatus (retryable=$retryable)',
    ({ code, httpStatus, userMessage, retryable }) => {
      const result = classifyPgError(makePgError(code));

      expect(result).toEqual({
        httpStatus,
        userMessage,
        pgCode: code,
        pgDetail: {
          constraint: null,
          table: null,
          schema: null,
          detail: null,
          column: null,
        },
        retryable,
      });
    },
  );

  it('maps unmapped SQLSTATE codes to 500 with the generic message', () => {
    const result = classifyPgError(makePgError('22P02'));

    expect(result).toMatchObject({
      httpStatus: 500,
      userMessage: 'An unexpected error occurred',
      pgCode: '22P02',
      retryable: false,
    });
  });

  it('falls back to 500 UNKNOWN for plain errors and non-SQLSTATE codes', () => {
    expect(classifyPgError(new Error('plain failure'))).toMatchObject({
      httpStatus: 500,
      userMessage: 'An unexpected error occurred',
      pgCode: 'UNKNOWN',
      retryable: false,
    });

    expect(classifyPgError(makePgError('ENOENT'))).toMatchObject({
      httpStatus: 500,
      userMessage: 'An unexpected error occurred',
      pgCode: 'ENOENT',
      retryable: false,
    });
  });

  it('walks up to 5 cause-chain levels to locate and classify the underlying PG error', () => {
    const root = makePgError('23505', { constraint: 'uq_share' });
    const level1 = new Error('layer 1', { cause: root });
    const level2 = new Error('layer 2', { cause: level1 });
    const level3 = new Error('layer 3', { cause: level2 });
    const level4 = new Error('layer 4', { cause: level3 });

    // Depth 4 (top -> 1 -> 2 -> 3 -> 4) stays within the 5-step walk limit.
    expect(classifyPgError(level4)).toMatchObject({
      httpStatus: 409,
      pgCode: '23505',
      pgDetail: { constraint: 'uq_share' },
    });

    // Depth 5 exceeds the 5-step limit and falls back to the top-level error.
    const level5 = new Error('layer 5', { cause: level4 });
    expect(classifyPgError(level5)).toMatchObject({
      httpStatus: 500,
      pgCode: 'UNKNOWN',
    });
  });

  it('extracts constraint, table, schema, detail, and column metadata', () => {
    const pgErr = makePgError('23503', {
      constraint: 'fk_shares_post',
      table: 'shares',
      schema: 'public',
      detail: 'Key (original_post_id) is not present in table "posts".',
      column: 'original_post_id',
    });

    const wrapped = new Error('share model failure', { cause: pgErr });

    expect(classifyPgError(wrapped).pgDetail).toEqual({
      constraint: 'fk_shares_post',
      table: 'shares',
      schema: 'public',
      detail: 'Key (original_post_id) is not present in table "posts".',
      column: 'original_post_id',
    });
  });
});
