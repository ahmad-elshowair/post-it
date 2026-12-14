import config from '../../src/configs/config.js';

// ───── CONCURRENCY HELPERS ──────────────────────────────

/** Return the application pool's `max` so deliberate concurrency stays within it. */
export function poolConcurrency(): number {
  return config.db_pool_max;
}

/**
 * Runs `task` across `items` with at most `limit` in flight. The results keep the input order, and after
 * one rejection no further task is started.
 */
export async function mapWithConcurrentLimit<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<R>,
): Promise<R[]> {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError(`limit must be a positive integer, received ${String(limit)}`);
  }

  if (items.length === 0) {
    return [];
  }

  const results = new Array<R>(items.length);
  let nextIndex = 0;
  let failed = false;

  const worker = async (): Promise<void> => {
    while (!failed && nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      try {
        results[currentIndex] = await task(items[currentIndex]);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };

  const workerCount = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  return results;
}
