import { afterEach, describe, expect, it, vi } from 'vitest';

// ───── CONFIGURATION ──────────────────────────────

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe.each([
  ['DB_CONNECTION_TIMEOUT_MS', 'db_connection_timeout_ms', 5000],
  ['DB_POOL_MAX', 'db_pool_max', 20],
  ['DB_IDLE_TIMEOUT_MS', 'db_idle_timeout_ms', 30000],
] as const)('%s', (variable, setting, fallback) => {
  it.each<[string, number]>([
    ['250', 250],
    [' 1000 ', 1000],
    ['', fallback],
    ['abc', fallback],
    ['0', fallback],
    ['-5', fallback],
    ['12.5', fallback],
  ])('reads "%s" as %i', async (raw, expected) => {
    vi.stubEnv(variable, raw);

    const config = (await import('../../src/configs/config.js')).default;

    expect(config[setting]).toBe(expected);
  });
});
