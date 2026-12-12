import { vi } from 'vitest';
import type { LinkPreviewService } from '../../services/linkPreviewService.js';

// A stand-in for the instance that src/services/linkPreviewService.ts exports. The setup file registers it
// as the replacement of that instance, so a test never reaches the database through it and no outbound
// request starts (FR-014, FR-015). `extractFirstUrl` and `normalizeUrl` stay the real functions.

/** The three methods a caller can use on the service instance, each a mock that records its calls. */
export const linkPreviewFake = {
  // Answers a cache miss, so no message ever reads link_previews through it.
  findCachedPreview: vi.fn<LinkPreviewService['findCachedPreview']>(async () => null),

  // Records the URL it is handed and schedules nothing: the real method would fetch that URL later.
  enqueueUnfurl: vi.fn<LinkPreviewService['enqueueUnfurl']>(async () => undefined),

  // Answers that nothing was evicted. Only a scheduled job calls it, and the suite never starts one.
  evictStalePreviews: vi.fn<LinkPreviewService['evictStalePreviews']>(async () => 0),
};
