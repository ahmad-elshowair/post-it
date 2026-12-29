import { fileTypeFromBuffer } from 'file-type';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import config from '../../src/configs/config.js';
import {
  detectValidatedImageMime,
  resolveUploadStorageRoot,
  validateFileMime,
  validateFolderName,
  validateOriginalFilename,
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

describe('validateOriginalFilename', () => {
  it.each(['photo.png', 'my photo (1).JPG', 'héllo.webp', 'photo%20one.png', 'a.b.c.gif'])(
    'accepts %s, which carries no path',
    (originalName) => {
      expect(validateOriginalFilename(originalName)).toBe(true);
    },
  );

  it.each([
    { label: 'a parent directory', originalName: '../etc/passwd.png' },
    { label: 'a parent directory on Windows', originalName: '..\\windows\\system.png' },
    { label: 'a directory prefix', originalName: 'dir/photo.png' },
    { label: 'a Windows directory prefix', originalName: 'dir\\photo.png' },
    { label: 'a double dot inside the name', originalName: 'photo..png' },
    { label: 'a NUL byte', originalName: 'photo\0.png' },
    { label: 'an encoded parent directory', originalName: '%2e%2e%2fsecret.png' },
    { label: 'an encoded slash', originalName: 'photo%2f.png' },
    { label: 'an encoded backslash', originalName: 'photo%5c.png' },
    { label: 'an encoded parent directory in uppercase', originalName: '%2E%2E%2FSECRET.png' },
  ])('rejects $label', ({ originalName }) => {
    expect(validateOriginalFilename(originalName)).toBe(false);
  });
});

describe('resolveUploadStorageRoot', () => {
  const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // `config` reads the variable once, when it loads: a process that never set it is a module loaded without it.
  it('is the folder in use before the variable existed, resolved against the server root', async () => {
    vi.stubEnv('UPLOAD_STORAGE_DIR', undefined);
    vi.resetModules();
    const { resolveUploadStorageRoot: loadedWithoutTheVariable } =
      await import('../../src/utilities/uploadValidation.js');

    expect(loadedWithoutTheVariable()).toBe(path.join(SERVER_DIR, 'public/images'));
  });

  it('is the absolute folder the variable names', () => {
    vi.stubEnv('UPLOAD_STORAGE_DIR', '/srv/post-it/uploads');

    expect(resolveUploadStorageRoot()).toBe('/srv/post-it/uploads');
  });

  it('resolves a relative folder against the server root, not against the working directory', () => {
    vi.stubEnv('UPLOAD_STORAGE_DIR', 'var/uploads/nested');

    expect(resolveUploadStorageRoot()).toBe(path.join(SERVER_DIR, 'var/uploads/nested'));
  });

  it('reads the variable on every call, so a run can name its folder after the modules loaded', () => {
    vi.stubEnv('UPLOAD_STORAGE_DIR', '/tmp/first');
    const first = resolveUploadStorageRoot();
    vi.stubEnv('UPLOAD_STORAGE_DIR', '/tmp/second');

    expect(first).toBe('/tmp/first');
    expect(resolveUploadStorageRoot()).toBe('/tmp/second');
  });
});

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

  it('maps a GIF to gif when the caller names an allow-list that admits it', async () => {
    await expect(detectValidatedImageMime(TINY_GIF, config.upload_allowed_mimes)).resolves.toEqual({
      mime: 'image/gif',
      ext: 'gif',
    });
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
