import { fileTypeFromBuffer } from 'file-type';
import { describe, expect, it, vi } from 'vitest';
import {
  detectValidatedImageMime,
  validateFileMime,
  validateFolderName,
} from '../../src/utilities/uploadValidation.js';

vi.mock('file-type', async (importOriginal) => {
  const actual = await importOriginal<typeof import('file-type')>();
  return {
    ...actual,
    fileTypeFromBuffer: vi.fn(actual.fileTypeFromBuffer),
  };
});

// ───── UPLOAD VALIDATION HELPERS ──────────────────────────────

// Minimal real binary headers/frames recognized by file-type magic-byte inspection.
const TINY_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48,
  0x00, 0x48, 0x00, 0x00, 0xff, 0xd9,
]);
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
const TINY_WEBP = Buffer.from(
  'UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=',
  'base64',
);
const TINY_GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

describe('validateFolderName', () => {
  it.each(['posts', 'profiles', 'covers'])('allows allow-listed folder %s', (folder) => {
    expect(validateFolderName(folder)).toBe(true);
  });

  it.each([
    { label: 'empty string', folder: '' },
    { label: 'unlisted directory', folder: 'avatars' },
    { label: 'parent traversal prefix', folder: '../posts' },
    { label: 'parent traversal suffix', folder: 'posts/..' },
    { label: 'nested path', folder: 'posts/sub' },
    { label: 'absolute path', folder: '/etc/passwd' },
    { label: 'null byte injection', folder: 'posts\0' },
    { label: 'uppercase variant', folder: 'POSTS' },
  ])('rejects $label', ({ folder }) => {
    expect(validateFolderName(folder)).toBe(false);
  });
});

describe('validateFileMime', () => {
  it.each([
    { label: 'JPEG', buffer: TINY_JPEG },
    { label: 'PNG', buffer: TINY_PNG },
    { label: 'WebP', buffer: TINY_WEBP },
    { label: 'GIF', buffer: TINY_GIF },
  ])('accepts genuine $label magic bytes', async ({ buffer }) => {
    await expect(validateFileMime(buffer)).resolves.toBe(true);
  });

  it.each([
    { label: 'empty buffer', buffer: Buffer.alloc(0) },
    { label: 'plain text masquerading as image', buffer: Buffer.from('not really a jpeg') },
    { label: 'SVG markup', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>') },
    { label: 'PDF header', buffer: Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n') },
  ])('rejects $label', async ({ buffer }) => {
    await expect(validateFileMime(buffer)).resolves.toBe(false);
  });

  it('rejects a valid GIF when allowedMimes excludes image/gif', async () => {
    await expect(
      validateFileMime(TINY_GIF, ['image/jpeg', 'image/png', 'image/webp']),
    ).resolves.toBe(false);
  });

  it('fails closed to false when fileTypeFromBuffer throws', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      vi.mocked(fileTypeFromBuffer).mockRejectedValueOnce(new Error('corrupt stream'));
      await expect(validateFileMime(TINY_PNG)).resolves.toBe(false);
      expect(errorSpy).toHaveBeenCalledTimes(1);
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe('detectValidatedImageMime', () => {
  it.each([
    { label: 'JPEG', buffer: TINY_JPEG, expected: { mime: 'image/jpeg', ext: 'jpg' } },
    { label: 'PNG', buffer: TINY_PNG, expected: { mime: 'image/png', ext: 'png' } },
    { label: 'WebP', buffer: TINY_WEBP, expected: { mime: 'image/webp', ext: 'webp' } },
  ])('detects $label and maps it to canonical extension', async ({ buffer, expected }) => {
    await expect(detectValidatedImageMime(buffer)).resolves.toEqual(expected);
  });

  it.each([
    { label: 'GIF (disallowed for DM attachments)', buffer: TINY_GIF },
    { label: 'empty buffer', buffer: Buffer.alloc(0) },
    { label: 'plain text spoof', buffer: Buffer.from('PNG fake header') },
    { label: 'SVG payload', buffer: Buffer.from('<svg><script>alert(1)</script></svg>') },
    { label: 'PDF payload', buffer: Buffer.from('%PDF-1.7\n') },
  ])('returns null for $label', async ({ buffer }) => {
    await expect(detectValidatedImageMime(buffer)).resolves.toBeNull();
  });

  it('returns null when an allowed MIME has no canonical DM extension mapping', async () => {
    await expect(detectValidatedImageMime(TINY_GIF, ['image/gif'])).resolves.toBeNull();
  });

  it('fails closed to null when fileTypeFromBuffer throws', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      vi.mocked(fileTypeFromBuffer).mockRejectedValueOnce(new Error('corrupt stream'));
      await expect(detectValidatedImageMime(TINY_PNG)).resolves.toBeNull();
      expect(errorSpy).toHaveBeenCalledTimes(1);
    } finally {
      errorSpy.mockRestore();
    }
  });
});
