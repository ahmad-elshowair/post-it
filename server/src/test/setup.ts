import { beforeEach, inject, vi } from 'vitest';
import { loadTestEnvironment } from './env.js';
import { linkPreviewFake } from './fakes/linkPreview.js';
import { redisFake } from './fakes/redis.js';

// Runs before every test file, in its worker: the environment of the context, the module fakes, and a clean
// fake before every test.

// ───── THE ENVIRONMENT OF THIS TEST CONTEXT ──────────────────────────────

// Before any application module is imported, so .env.test always wins over the shell and over server/.env.
loadTestEnvironment();

// Assigned again for every file: one that failed to restore the zone cannot pass it to the next (FR-035).
process.env.TZ = 'UTC';

const mediaDir = inject('mediaDir');

if (typeof mediaDir !== 'string') {
  throw new Error(
    'The per-run media folder is missing. The global setup of src/test/globalSetup.ts provides it.',
  );
}

// Assigned after .env.test was loaded, so an entry in that file cannot send a test's files elsewhere (FR-014).
process.env.DM_STORAGE_DIR = mediaDir;

// ───── THE MODULE FAKES ──────────────────────────────

// Vitest hoists both calls above the imports. Each factory returns the fake module itself, never a copy:
// a copy would hand every importer a value of `isRedisConnected` frozen at the time of the copy.
vi.mock('../database/redis.js', async () => import('./fakes/redis.js'));

vi.mock('../services/linkPreviewService.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/linkPreviewService.js')>();
  const fake = await import('./fakes/linkPreview.js');

  // Only the instance is replaced. extractFirstUrl and normalizeUrl stay the real parsers.
  return { ...actual, default: fake.linkPreviewFake, linkPreviewService: fake.linkPreviewFake };
});

// ───── A CLEAN FAKE BEFORE EVERY TEST ──────────────────────────────

beforeEach(() => {
  redisFake.reset();

  for (const mock of Object.values(linkPreviewFake)) {
    mock.mockReset();
  }
});
