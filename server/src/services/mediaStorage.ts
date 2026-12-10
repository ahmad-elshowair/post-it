import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import config from '../configs/config.js';
import type { TDmMediaNamespace } from '../types/message.js';
import { AppError } from '../utilities/appError.js';

// ───── CONSTANTS & VALIDATION REGEX ──────────────────────────────

export const MEDIA_FILENAME_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp)$/;

export const EXT_TO_MIME: Readonly<Record<'jpg' | 'png' | 'webp', string>> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

const MIME_TO_EXT: Readonly<Record<string, 'jpg' | 'png' | 'webp'>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const ALLOWED_NAMESPACES: ReadonlySet<TDmMediaNamespace> = new Set(['attachments', 'previews']);

// ───── STORAGE INTERFACE & TYPES ──────────────────────────────

export type TSavedMedia = {
  filename: string;
  publicPath: string;
};

export type TMediaReadResult = {
  stream: Readable;
  contentType: string;
  size: number;
};

export interface IMediaStorage {
  save(namespace: TDmMediaNamespace, buffer: Buffer, mime: string): Promise<TSavedMedia>;
  getReadStream(namespace: TDmMediaNamespace, filename: string): Promise<TMediaReadResult | null>;
  delete(namespace: TDmMediaNamespace, filename: string): Promise<void>;
}

// ───── LOCAL DISK MEDIA STORAGE ──────────────────────────────

export class LocalDiskMediaStorage implements IMediaStorage {
  private readonly baseDir: string;

  constructor(baseDir: string = path.resolve(process.cwd(), config.dm_storage_dir)) {
    this.baseDir = path.resolve(baseDir);
  }

  private resolveSafePath(namespace: TDmMediaNamespace, filename: string): string {
    if (!ALLOWED_NAMESPACES.has(namespace)) {
      throw new AppError('Invalid media namespace', 400);
    }
    if (!MEDIA_FILENAME_REGEX.test(filename)) {
      throw new AppError('Invalid media filename', 400);
    }

    const namespaceDir = path.resolve(this.baseDir, namespace);
    const resolved = path.resolve(namespaceDir, filename);

    if (!resolved.startsWith(namespaceDir + path.sep)) {
      throw new AppError('Invalid media path', 400);
    }

    return resolved;
  }

  /**
   * Persist magic-byte-validated image bytes under a non-enumerable UUIDv4 filename
   * (file mode `0o640`, creating the namespace directory on demand).
   * Callers must validate `buffer` and `mime` via `detectValidatedImageMime` first.
   *
   * @returns Generated filename and authenticated media API path
   * @throws AppError (400) if `namespace` or `mime` is not allow-listed
   */
  async save(namespace: TDmMediaNamespace, buffer: Buffer, mime: string): Promise<TSavedMedia> {
    if (!ALLOWED_NAMESPACES.has(namespace)) {
      throw new AppError('Invalid media namespace', 400);
    }

    const ext = MIME_TO_EXT[mime];
    if (!ext) {
      throw new AppError('Unsupported media MIME type', 400);
    }

    const filename = `${randomUUID()}.${ext}`;
    const targetPath = this.resolveSafePath(namespace, filename);

    await fsp.mkdir(path.dirname(targetPath), { recursive: true });
    await fsp.writeFile(targetPath, buffer, { mode: 0o640 });

    return {
      filename,
      publicPath: `/api/messages/media/${namespace}/${filename}`,
    };
  }

  /**
   * Open a read stream for a stored media file after strict namespace, UUIDv4 filename,
   * and directory-boundary validation.
   *
   * @returns Read stream, MIME type, and byte size, or `null` if missing/not a file
   * @throws AppError (400) on invalid namespace, filename, or path traversal attempt
   */
  async getReadStream(
    namespace: TDmMediaNamespace,
    filename: string,
  ): Promise<TMediaReadResult | null> {
    const targetPath = this.resolveSafePath(namespace, filename);

    try {
      const stats = await fsp.stat(targetPath);
      if (!stats.isFile()) {
        return null;
      }

      const ext = filename.split('.').pop() as 'jpg' | 'png' | 'webp';
      const contentType = EXT_TO_MIME[ext];
      const stream = fs.createReadStream(targetPath);

      return {
        stream,
        contentType,
        size: stats.size,
      };
    } catch (error) {
      const nodeErr = error as NodeJS.ErrnoException;
      if (nodeErr.code === 'ENOENT') {
        return null;
      }
      throw error;
    }
  }

  /**
   * Delete a stored media file idempotently after strict path validation.
   * Ignores `ENOENT`; rethrows unexpected filesystem errors.
   *
   * @throws AppError (400) on invalid namespace, filename, or path traversal attempt
   */
  async delete(namespace: TDmMediaNamespace, filename: string): Promise<void> {
    const targetPath = this.resolveSafePath(namespace, filename);

    try {
      await fsp.unlink(targetPath);
    } catch (error) {
      const nodeErr = error as NodeJS.ErrnoException;
      if (nodeErr.code === 'ENOENT') {
        return;
      }
      throw error;
    }
  }
}

export const mediaStorage: IMediaStorage = new LocalDiskMediaStorage();

export default mediaStorage;
