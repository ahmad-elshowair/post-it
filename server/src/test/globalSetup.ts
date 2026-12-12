import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';
import { loadTestEnvironment } from './env.js';
import { PreflightError, checkTestDatabase } from './preflight.js';

// ───── THE PER-RUN MEDIA FOLDER ──────────────────────────────

/** What the folder starts with, under the system's temporary folder (FR-014). */
const MEDIA_DIR_PREFIX = 'post-it-test-';

// ───── WHY A RUN CANNOT START ──────────────────────────────

/**
 * Print why the run cannot start: the problem, then the command that fixes it.
 * Vitest prints its own report after this point, and the fail-closed reporter repeats the block as the
 * last lines of the run.
 */
const reportStartupFailure = (error: unknown): void => {
  const block =
    error instanceof PreflightError
      ? `${error.problem.message}\nfix: ${error.problem.fixCommand}`
      : error instanceof Error
        ? error.message
        : String(error);

  console.error(block);
};

// ───── THE GLOBAL SETUP ──────────────────────────────

/**
 * Run once per run, in the main process: refuse a machine that is not ready, then isolate what the run writes.
 * @param project - the project being run; it carries the provided context to every test file
 * @returns the teardown that removes the per-run media folder
 * @throws Error - when the environment file or the test database is not ready. No test is loaded then
 */
export default async function globalSetup(project: TestProject): Promise<() => Promise<void>> {
  try {
    await checkTestDatabase(loadTestEnvironment());
  } catch (error) {
    reportStartupFailure(error);
    throw error;
  }

  const mediaDir = await mkdtemp(join(tmpdir(), MEDIA_DIR_PREFIX));

  process.env.DM_STORAGE_DIR = mediaDir;
  project.provide('mediaDir', mediaDir);

  return async () => rm(mediaDir, { recursive: true, force: true });
}
