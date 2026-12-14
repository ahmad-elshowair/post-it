import { describe, expect, it } from 'vitest';
import { mapWithConcurrentLimit } from '../helpers/concurrency.js';

// ───── MAP WITH CONCURRENT LIMIT ──────────────────────────────

// Lets the workers run up to their next await before the case reads what they started.
const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

type TGatedTask = {
  started: number[];
  resolve(item: number): void;
  reject(item: number, error: Error): void;
};

const gatedTask = (): TGatedTask & { task(item: number): Promise<number> } => {
  const started: number[] = [];
  const gates = new Map<number, { resolve: () => void; reject: (error: Error) => void }>();

  const task = (item: number): Promise<number> =>
    new Promise<number>((resolve, reject) => {
      started.push(item);
      gates.set(item, { resolve: () => resolve(item * 10), reject });
    });

  return {
    started,
    task,
    resolve: (item) => gates.get(item)?.resolve(),
    reject: (item, error) => gates.get(item)?.reject(error),
  };
};

describe('mapWithConcurrentLimit', () => {
  it('runs at most limit tasks at once and returns the results in input order', async () => {
    const gated = gatedTask();

    const run = mapWithConcurrentLimit([0, 1, 2, 3], 2, gated.task);
    await settled();
    expect(gated.started).toEqual([0, 1]);

    gated.resolve(1);
    await settled();
    expect(gated.started).toEqual([0, 1, 2]);

    gated.resolve(0);
    await settled();
    expect(gated.started).toEqual([0, 1, 2, 3]);

    gated.resolve(2);
    gated.resolve(3);
    await expect(run).resolves.toEqual([0, 10, 20, 30]);
  });

  it('rejects with the error of the first task that rejects, and starts no task after it', async () => {
    const gated = gatedTask();
    const failure = new Error('task failed');

    const run = mapWithConcurrentLimit([0, 1, 2, 3], 2, gated.task);
    await settled();

    gated.reject(1, failure);
    await expect(run).rejects.toBe(failure);

    gated.resolve(0);
    await settled();
    expect(gated.started).toEqual([0, 1]);
  });

  it('refuses a limit that is not a positive integer before it starts a task', async () => {
    const gated = gatedTask();

    for (const limit of [0, -1, 1.5, Number.NaN]) {
      await expect(mapWithConcurrentLimit([0], limit, gated.task)).rejects.toThrow(RangeError);
    }
    expect(gated.started).toEqual([]);
  });

  it('returns an empty array for no items', async () => {
    const gated = gatedTask();

    await expect(mapWithConcurrentLimit([], 3, gated.task)).resolves.toEqual([]);
    expect(gated.started).toEqual([]);
  });
});
