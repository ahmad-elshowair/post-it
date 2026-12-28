import { Request } from 'express';
import { ICursorPaginationOptions, IPaginatedResult } from '../interfaces/IPagination.js';

export const getCursorPaginationOptions = (req: Request): ICursorPaginationOptions => {
  const limit = parseInt(req.query.limit as string) || 10;
  return {
    limit: limit + 1,
    originalLimit: limit,
    cursor: req.query.cursor as string | undefined,
    direction: (req.query.direction as 'next' | 'previous') || 'next',
  };
};

/**
 * @param probeAtStart - the rows are already in display order, as a model leaves them after reversing a
 *   `previous` page, so the probe row is the first one and not the one past the page
 */
export const createPaginationResult = <T>(
  data: T[],
  options: ICursorPaginationOptions,
  idField: keyof T,
  probeAtStart: boolean = false,
): IPaginatedResult<T> => {
  const hasMore = data.length > options.originalLimit;
  const items = hasMore
    ? probeAtStart
      ? data.slice(data.length - options.originalLimit)
      : data.slice(0, options.originalLimit)
    : data;

  const lastItem = items[items.length - 1];
  const firstItem = items[0];

  return {
    data: items,
    pagination: {
      hasMore,
      nextCursor: hasMore && lastItem ? String(lastItem[idField]) : undefined,
      previousCursor: firstItem ? String(firstItem[idField]) : undefined,
    },
  };
};
