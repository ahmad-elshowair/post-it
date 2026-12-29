import { Request } from 'express';
import { describe, expect, it } from 'vitest';
import {
  createPaginationResult,
  getCursorPaginationOptions,
} from '../../src/utilities/pagination.js';

// ───── PAGINATION HELPERS ──────────────────────────────

const makeRequest = (query: Record<string, unknown> = {}): Request =>
  ({ query }) as unknown as Request;

describe('getCursorPaginationOptions', () => {
  it.each([
    { label: 'absent limit', query: {} },
    { label: 'empty string limit', query: { limit: '' } },
    { label: 'non-numeric limit', query: { limit: 'abc' } },
    { label: 'zero limit', query: { limit: '0' } },
  ])('falls back to default limit 10 (probe 11) for $label', ({ query }) => {
    const options = getCursorPaginationOptions(makeRequest(query));

    expect(options).toEqual({
      limit: 11,
      originalLimit: 10,
      cursor: undefined,
      direction: 'next',
    });
  });

  it('applies the limit-plus-one probe and preserves cursor and direction', () => {
    const options = getCursorPaginationOptions(
      makeRequest({ limit: '25', cursor: 'cur-99', direction: 'previous' }),
    );

    expect(options).toEqual({
      limit: 26,
      originalLimit: 25,
      cursor: 'cur-99',
      direction: 'previous',
    });
  });
});

describe('createPaginationResult', () => {
  type TItem = { id: string; label: string };
  const baseOptions = { limit: 4, originalLimit: 3, direction: 'next' as const };

  it('returns undefined cursors and hasMore false when data is empty', () => {
    const result = createPaginationResult<TItem>([], baseOptions, 'id');

    expect(result).toEqual({
      data: [],
      pagination: {
        hasMore: false,
        nextCursor: undefined,
        previousCursor: undefined,
      },
    });
  });

  it('returns hasMore false and no nextCursor when items are fewer than originalLimit', () => {
    const items: TItem[] = [
      { id: '1', label: 'a' },
      { id: '2', label: 'b' },
    ];

    const result = createPaginationResult(items, baseOptions, 'id');

    expect(result).toEqual({
      data: items,
      pagination: {
        hasMore: false,
        nextCursor: undefined,
        previousCursor: '1',
      },
    });
  });

  it('returns hasMore false and no nextCursor when items equal originalLimit', () => {
    const items: TItem[] = [
      { id: '1', label: 'a' },
      { id: '2', label: 'b' },
      { id: '3', label: 'c' },
    ];

    const result = createPaginationResult(items, baseOptions, 'id');

    expect(result).toEqual({
      data: items,
      pagination: {
        hasMore: false,
        nextCursor: undefined,
        previousCursor: '1',
      },
    });
  });

  it('slices the probe item and sets hasMore and nextCursor when items exceed originalLimit', () => {
    const items: TItem[] = [
      { id: '1', label: 'a' },
      { id: '2', label: 'b' },
      { id: '3', label: 'c' },
      { id: '4', label: 'd' },
    ];

    const result = createPaginationResult(items, baseOptions, 'id');

    expect(result).toEqual({
      data: items.slice(0, 3),
      pagination: {
        hasMore: true,
        nextCursor: '3',
        previousCursor: '1',
      },
    });
  });

  it('keeps the probe at the start when probeAtStart is true and there is more', () => {
    // A model that already reversed a previous page puts its probe row at index 0.
    const items: TItem[] = [
      { id: '9', label: 'probe' },
      { id: '4', label: 'd' },
      { id: '3', label: 'c' },
      { id: '2', label: 'b' },
    ];
    const previousOptions = { ...baseOptions, direction: 'previous' as const };

    const result = createPaginationResult(items, previousOptions, 'id', true);

    expect(result).toEqual({
      data: items.slice(1),
      pagination: {
        hasMore: true,
        nextCursor: '2',
        previousCursor: '4',
      },
    });
  });

  it('returns every item when probeAtStart is true and there is no more', () => {
    const items: TItem[] = [
      { id: '3', label: 'c' },
      { id: '2', label: 'b' },
      { id: '1', label: 'a' },
    ];

    const result = createPaginationResult(items, baseOptions, 'id', true);

    expect(result.data).toEqual(items);
    expect(result.pagination).toEqual({
      hasMore: false,
      nextCursor: undefined,
      previousCursor: '3',
    });
  });

  it('keeps the probe at the end when probeAtStart is omitted', () => {
    const items: TItem[] = [
      { id: '1', label: 'a' },
      { id: '2', label: 'b' },
      { id: '3', label: 'c' },
      { id: '9', label: 'probe' },
    ];
    const previousOptions = { ...baseOptions, direction: 'previous' as const };

    const result = createPaginationResult(items, previousOptions, 'id');

    expect(result.data).toEqual(items.slice(0, 3));
    expect(result.pagination.nextCursor).toBe('3');
  });
});
