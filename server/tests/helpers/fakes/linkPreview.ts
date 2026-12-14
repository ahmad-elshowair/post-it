import { vi } from 'vitest';
import type { LinkPreviewService } from '../../../src/services/linkPreviewService.js';

// ───── LINK PREVIEW FAKE ──────────────────────────────

// Stands in for the service instance, so a test makes no outbound request and reads no link_previews row.
export const linkPreviewFake = {
  // A cache miss, so no message reads link_previews through the service.
  findCachedPreview: vi.fn<LinkPreviewService['findCachedPreview']>(async () => null),

  // Schedules nothing: the real method would fetch the URL later.
  enqueueUnfurl: vi.fn<LinkPreviewService['enqueueUnfurl']>(async () => undefined),

  // Only a scheduled job calls it, and the suite starts none.
  evictStalePreviews: vi.fn<LinkPreviewService['evictStalePreviews']>(async () => 0),
};
