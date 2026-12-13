// ───── SHARED TEST TYPES ──────────────────────────────

export type TTestDatabaseSettings = {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
};

export type TPreflightProblem = {
  message: string;
  fixCommand: string;
};

export type TCoverageLayer = 'utilities' | 'models' | 'controllers';

export type TMeasuredSet = {
  layer: TCoverageLayer;
  files: readonly string[];
  threshold: number;
};

// `inject('mediaDir')` is typed from here; src/test/globalSetup.ts provides the value.
declare module 'vitest' {
  interface ProvidedContext {
    mediaDir: string;
  }
}
