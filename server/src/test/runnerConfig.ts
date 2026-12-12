import { configDefaults } from 'vitest/config';
import type { TestProjectInlineConfiguration, TestUserConfig } from 'vitest/config';
import { COVERAGE_THRESHOLDS } from './coverageSets.js';
import { failClosedReporter } from './failClosedReporter.js';

// The `test` object of vitest.config.ts. It lives here, inside the `include` of tsconfig.json and the lint and
// prettier globs, so every rule of FR-039 covers the configuration.

// ───── THE FILES OF EACH LAYER, WRITTEN ONCE ──────────────────────────────

export const SUITE_TEST_FILE = 'src/test/suite.test.ts' as const;
export const MODEL_TEST_GLOB = 'src/models/**/*.test.ts' as const;
export const API_TEST_GLOB = 'src/**/*.api.test.ts' as const;

/** Every test file under src/. */
const ANY_TEST_GLOB = 'src/**/*.test.ts';

/** What a worker runs before every test file, and what the main process runs once per run. */
const SETUP_FILE = './src/test/setup.ts';
const GLOBAL_SETUP_FILE = './src/test/globalSetup.ts';

// ───── THE FOUR PROJECTS, IN THE ORDER THEY RUN ──────────────────────────────

// `unit` takes every test file the other three do not, so a test file that no project collects cannot exist.
// The two projects that use the database never overlap: each runs its files one at a time (FR-016).
const projects: TestProjectInlineConfiguration[] = [
  {
    test: { name: 'setup', include: [SUITE_TEST_FILE], sequence: { groupOrder: 0 } },
  },
  {
    test: {
      name: 'unit',
      include: [ANY_TEST_GLOB],
      exclude: [...configDefaults.exclude, SUITE_TEST_FILE, MODEL_TEST_GLOB, API_TEST_GLOB],
      sequence: { groupOrder: 1 },
    },
  },
  {
    test: {
      name: 'model',
      include: [MODEL_TEST_GLOB],
      sequence: { groupOrder: 2 },
      fileParallelism: false,
    },
  },
  {
    test: {
      name: 'api',
      include: [API_TEST_GLOB],
      sequence: { groupOrder: 3 },
      fileParallelism: false,
    },
  },
];

// ───── THE TEST OBJECT ──────────────────────────────

/** The value of the `test` key in vitest.config.ts. */
export const testConfig: TestUserConfig = {
  projects,
  setupFiles: [SETUP_FILE],
  globalSetup: [GLOBAL_SETUP_FILE],
  // Fail closed: a focused test fails the run, and a run with no test fails too (FR-002, FR-039).
  allowOnly: false,
  passWithNoTests: false,
  reporters: ['default', failClosedReporter],
  coverage: {
    provider: 'v8',
    include: ['src/**/*.ts'],
    exclude: ['src/test/**', 'src/**/*.test.ts'],
    thresholds: COVERAGE_THRESHOLDS,
  },
};

export default testConfig;
