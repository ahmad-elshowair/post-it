// Types that two or more test modules share. A type that only one file uses stays local to that file.

// ───── ENVIRONMENT ──────────────────────────────

/** Connection settings of the test database, as src/test/env.ts reads them from .env.test. */
export type TTestDatabaseSettings = {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
};

// ───── PREFLIGHT ──────────────────────────────

/** What the preflight found wrong, and the exact command that fixes it. */
export type TPreflightProblem = {
  message: string;
  fixCommand: string;
};

// ───── COVERAGE ──────────────────────────────

export type TCoverageLayer = 'utilities' | 'models' | 'controllers';

export type TMeasuredSet = {
  layer: TCoverageLayer;
  files: readonly string[];
  threshold: number;
};

// ───── PROVIDED CONTEXT ──────────────────────────────

// What src/test/globalSetup.ts hands to every test file, where src/test/setup.ts reads it with `inject`.

declare module 'vitest' {
  interface ProvidedContext {
    /** The per-run folder a test's attachments land in. The global setup creates it and its teardown removes it (FR-014). */
    mediaDir: string;
  }
}
