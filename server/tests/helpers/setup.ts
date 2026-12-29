import { beforeEach, inject, vi } from 'vitest';
import { loadTestEnvironment } from './env.js';
import { linkPreviewFake } from './fakes/linkPreview.js';
import { redisFake } from './fakes/redis.js';

// ───── TEST SETUP ──────────────────────────────

// Before any application module is imported, so .env.test always wins over the shell and over server/.env.
loadTestEnvironment();

// Assigned again for every file: a file that failed to restore the zone cannot pass it to the next.
process.env.TZ = 'UTC';

const perRunFolder = (name: 'mediaDir' | 'uploadDir'): string => {
  const folder = inject(name);

  if (typeof folder !== 'string') {
    throw new Error(
      `The per-run folder "${name}" is missing. The global setup of tests/helpers/globalSetup.ts provides it.`,
    );
  }
  return folder;
};

// Assigned after .env.test was loaded, so an entry in that file cannot send a test's files elsewhere.
process.env.DM_STORAGE_DIR = perRunFolder('mediaDir');
process.env.UPLOAD_STORAGE_DIR = perRunFolder('uploadDir');

// Vitest hoists both calls above the imports. Each factory returns the fake module itself, never a copy:
// a copy would hand every importer a value of `isRedisConnected` frozen at the time of the copy.
vi.mock('../../src/database/redis.js', async () => import('./fakes/redis.js'));

vi.mock('../../src/services/linkPreviewService.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/services/linkPreviewService.js')>();
  const fake = await import('./fakes/linkPreview.js');

  // Only the instance is replaced: extractFirstUrl and normalizeUrl stay the real parsers.
  return { ...actual, default: fake.linkPreviewFake, linkPreviewService: fake.linkPreviewFake };
});

// The first import of the replaced module settles which instance of the fake every importer receives for the rest
// of the file. That result outlives vi.resetModules(), and a fresh import of the fake does not, so the import is
// made here, where the instance is the one the reset below empties.
await import('../../src/database/redis.js');

beforeEach(() => {
  redisFake.reset();

  for (const mock of Object.values(linkPreviewFake)) {
    mock.mockReset();
  }
});
