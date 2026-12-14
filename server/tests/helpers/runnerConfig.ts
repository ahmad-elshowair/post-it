import { configDefaults } from 'vitest/config';
import type { TestProjectInlineConfiguration, TestUserConfig } from 'vitest/config';
import { COVERAGE_THRESHOLDS } from './coverageSets.js';
import { failClosedReporter } from './failClosedReporter.js';

// ───── TEST RUNNER CONFIG ──────────────────────────────

// The `test` object of vitest.config.ts, kept under tests/helpers/ so that the type check, lint and prettier cover it.

export const SUITE_TEST_FILE = 'tests/setup/suite.test.ts' as const;
export const MODEL_TEST_GLOB = 'tests/model/**/*.test.ts' as const;
export const API_TEST_GLOB = 'tests/api/**/*.test.ts' as const;

const ANY_TEST_GLOB = 'tests/**/*.test.ts';
const SETUP_FILE = './tests/helpers/setup.ts';
const GLOBAL_SETUP_FILE = './tests/helpers/globalSetup.ts';

// `unit` takes every test file the other three do not, so a test file that no project collects cannot exist.
// The two projects that use the database run their files one at a time.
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

export const testConfig: TestUserConfig = {
  projects,
  setupFiles: [SETUP_FILE],
  globalSetup: [GLOBAL_SETUP_FILE],
  allowOnly: false,
  passWithNoTests: false,
  reporters: ['default', failClosedReporter],
  coverage: {
    provider: 'v8',
    include: ['src/**/*.ts'],
    exclude: ['src/**/*.test.ts'],
    thresholds: COVERAGE_THRESHOLDS,
  },
};

export default testConfig;
