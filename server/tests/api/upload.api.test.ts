import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import app from '../../src/app.js';
import { apiClient } from '../helpers/api.js';
import { useTestDatabase } from '../helpers/db.js';

// ───── GENERAL UPLOAD API ──────────────────────────────

useTestDatabase();

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
const TINY_GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const getUploadDir = (): string => {
  const dir = process.env.UPLOAD_STORAGE_DIR;
  if (!dir) {
    throw new Error('UPLOAD_STORAGE_DIR must be set by tests/helpers/setup.ts');
  }
  return dir;
};

/** Every file under the per-run upload root, as a path relative to it. */
const storedFiles = async (root = getUploadDir()): Promise<string[]> => {
  const entries = await fsp.readdir(root, { withFileTypes: true, recursive: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)))
    .sort();
};

type TUploadOptions = { filename: string; contentType: string; folder?: string };

const uploadAs = (userId: string, bytes: Buffer, options: TUploadOptions) => {
  const test = apiClient(app, userId)
    .post('/api/upload')
    .attach('file', bytes, { filename: options.filename, contentType: options.contentType });
  return options.folder === undefined ? test : test.field('folder', options.folder);
};

// Empty the per-run upload folder between tests so files from one test never leak to the next.
afterEach(async () => {
  vi.restoreAllMocks();
  const uploadDir = getUploadDir();
  const entries = await fsp.readdir(uploadDir).catch(() => []);
  await Promise.all(
    entries.map((entry) => fsp.rm(path.join(uploadDir, entry), { recursive: true, force: true })),
  );
});

describe('POST /api/upload', () => {
  it('answers 401 without credentials, and writes nothing', async () => {
    const response = await apiClient(app)
      .post('/api/upload')
      .attach('file', TINY_PNG, { filename: 'tiny.png', contentType: 'image/png' });

    expect(response.status).toBe(401);
    expect(response.body).toEqual({
      success: false,
      message: 'Authentication Required',
      error: 'Access Token is missing!',
    });
    expect(await storedFiles()).toEqual([]);
  });

  it('answers 400 when no file is sent', async () => {
    const response = await apiClient(app, randomUUID()).post('/api/upload');

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ success: false, message: 'No file uploaded' });
  });

  // The multipart parser strips a real path before the route sees the name, so these are the forms that reach it.
  it.each([
    { label: 'an encoded parent directory and slashes', filename: '..%2fetc%2fpasswd.png' },
    { label: 'an encoded traversal in uppercase', filename: '%2E%2E%2Fsecret.png' },
    { label: 'an encoded Windows path', filename: '..%5cwin%5csystem.png' },
    { label: 'a double dot inside the name', filename: 'photo..png' },
  ])('answers 400 to a file name that carries $label, and writes nothing', async ({ filename }) => {
    const response = await uploadAs(randomUUID(), TINY_PNG, { filename, contentType: 'image/png' });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      success: false,
      message: 'File name contains a path or traversal sequence',
    });
    expect(await storedFiles()).toEqual([]);
  });

  it.each(['avatars', '../posts', 'posts/sub', 'POSTS'])(
    'answers 400 for the folder %s, and writes nothing',
    async (folder) => {
      const response = await uploadAs(randomUUID(), TINY_PNG, {
        filename: 'tiny.png',
        contentType: 'image/png',
        folder,
      });

      expect(response.status).toBe(400);
      expect(response.body).toEqual({
        success: false,
        message: 'Invalid or prohibited target folder',
      });
      expect(await storedFiles()).toEqual([]);
    },
  );

  it('answers 400 when the bytes are not an allowed image, whatever the name and the content type say', async () => {
    const response = await uploadAs(randomUUID(), Buffer.from('<script>alert(1)</script>'), {
      filename: 'photo.png',
      contentType: 'image/png',
    });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      success: false,
      message: 'File content does not match its extension or is prohibited',
    });
    expect(await storedFiles()).toEqual([]);
  });

  it('answers 413 over 5 MB, and writes nothing', async () => {
    const response = await uploadAs(randomUUID(), Buffer.alloc(5 * 1024 * 1024 + 1, 0x41), {
      filename: 'big.png',
      contentType: 'image/png',
    });

    expect(response.status).toBe(413);
    expect(response.body).toEqual({ success: false, message: 'File exceeds 5MB size limit' });
    expect(await storedFiles()).toEqual([]);
  });

  it('stores an image under a UUIDv4 name with the extension its bytes verify as, inside the configured root', async () => {
    const response = await uploadAs(randomUUID(), TINY_PNG, {
      filename: 'photo.jpg',
      contentType: 'image/jpeg',
    });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      success: true,
      data: expect.stringMatching(/^api\/images\/posts\/[0-9a-f-]+\.png$/),
    });
    const fileName = path.basename(response.body.data);
    expect(UUID_V4.test(fileName.slice(0, -4))).toBe(true);
    expect(await storedFiles()).toEqual([`posts/${fileName}`]);
    const stored = await fsp.readFile(path.join(getUploadDir(), 'posts', fileName));
    expect(Buffer.compare(stored, TINY_PNG)).toBe(0);
  });

  it('stores a GIF under the extension its bytes verify as', async () => {
    const response = await uploadAs(randomUUID(), TINY_GIF, {
      filename: 'animation.png',
      contentType: 'image/png',
    });

    expect(response.status).toBe(200);
    expect(response.body.data).toMatch(/^api\/images\/posts\/[0-9a-f-]+\.gif$/);
    expect(await storedFiles()).toEqual([`posts/${path.basename(response.body.data)}`]);
  });

  it('creates a folder of the allow-list that does not exist yet', async () => {
    const response = await uploadAs(randomUUID(), TINY_PNG, {
      filename: 'tiny.png',
      contentType: 'image/png',
      folder: 'covers',
    });

    expect(response.status).toBe(200);
    expect(path.dirname(response.body.data)).toBe('api/images/covers');
    expect(await storedFiles()).toEqual([`covers/${path.basename(response.body.data)}`]);
  });

  it('gives uploads that share a name and a millisecond a name each, so none overwrites another', async () => {
    const userId = randomUUID();

    const responses = await Promise.all(
      Array.from({ length: 12 }, () =>
        uploadAs(userId, TINY_PNG, { filename: 'same.png', contentType: 'image/png' }),
      ),
    );

    const storedNames = responses.map((response) => path.basename(response.body.data));
    expect(responses.every((response) => response.status === 200)).toBe(true);
    expect(new Set(storedNames).size).toBe(12);
    expect(await storedFiles()).toHaveLength(12);
  });

  it('answers 500 without the filesystem path when the root cannot be written to', async () => {
    // The route's own log names the root it failed on; it is not what this case is about.
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // A regular file where the route needs a folder: the write fails on every machine, root or not.
    const blocker = path.join(getUploadDir(), 'not-a-folder');
    await fsp.writeFile(blocker, 'x');
    const configuredRoot = process.env.UPLOAD_STORAGE_DIR;

    process.env.UPLOAD_STORAGE_DIR = path.join(blocker, 'uploads');
    try {
      const response = await uploadAs(randomUUID(), TINY_PNG, {
        filename: 'tiny.png',
        contentType: 'image/png',
      });

      expect(response.status).toBe(500);
      expect(response.body).toEqual({
        success: false,
        message: 'Internal server error during file processing',
      });
      expect(response.text).not.toContain(getUploadDir());
      expect(response.text).not.toContain('not-a-folder');
    } finally {
      process.env.UPLOAD_STORAGE_DIR = configuredRoot;
    }
  });
});

describe('GET /api/images/:folder/:filename', () => {
  const uploadAndPath = async (): Promise<string> => {
    const response = await uploadAs(randomUUID(), TINY_PNG, {
      filename: 'tiny.png',
      contentType: 'image/png',
    });
    if (response.status !== 200) {
      throw new Error(`The upload answered ${String(response.status)}`);
    }
    return `/${response.body.data}`;
  };

  it('serves a stored file with its content type and nosniff', async () => {
    const servedPath = await uploadAndPath();

    const response = await apiClient(app).get(servedPath);

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toMatch(/^image\/png/);
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.compare(response.body, TINY_PNG)).toBe(0);
  });

  it('still serves a file stored under a client-chosen name before the root was configurable', async () => {
    const legacyName = '28-12-2026-123-old_photo.png';
    await fsp.mkdir(path.join(getUploadDir(), 'posts'), { recursive: true });
    await fsp.writeFile(path.join(getUploadDir(), 'posts', legacyName), TINY_PNG);

    const response = await apiClient(app).get(`/api/images/posts/${legacyName}`);

    expect(response.status).toBe(200);
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.compare(response.body, TINY_PNG)).toBe(0);
  });

  it('answers 404 for a name that matches no file', async () => {
    const response = await apiClient(app).get(`/api/images/posts/${randomUUID()}.png`);

    expect(response.status).toBe(404);
  });

  it.each([
    '/api/images/posts/..%2f..%2f..%2fpackage.json',
    '/api/images/posts/..%5c..%5c..%5cpackage.json',
  ])('does not serve a path that leaves the root: %s', async (servedPath) => {
    const response = await apiClient(app).get(servedPath);

    expect(response.status).not.toBe(200);
    expect(response.text).not.toContain('"name": "server"');
  });
});
