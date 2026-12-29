import { fileTypeFromBuffer } from 'file-type';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import config from '../configs/config.js';

type TValidatedImageExt = 'jpg' | 'png' | 'webp' | 'gif';

const MIME_TO_EXT: Record<string, TValidatedImageExt> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

const SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// The multipart parser strips a real path from a file name before the route sees it. The check does not rely
// on that, so a parser set to keep paths cannot carry one past it.
const UNSAFE_FILENAME_PART = /[\\/]|\.\.|%2e%2e|%2f|%5c|\0/i;

/**
 * @returns `true` when `originalName` carries no path character and no URL-encoded traversal sequence
 */
export const validateOriginalFilename = (originalName: string): boolean =>
  !UNSAFE_FILENAME_PART.test(originalName);

/**
 * The folder uploads are written to and served from: `UPLOAD_STORAGE_DIR` when the process sets it, else the
 * configured default. The variable is read on every call, so a run can name its folder after the modules
 * loaded, and a relative value is resolved against the server root, wherever the process was started from.
 */
export const resolveUploadStorageRoot = (): string =>
  path.resolve(SERVER_ROOT, process.env.UPLOAD_STORAGE_DIR || config.upload_storage_dir);

/**
 * Verify a buffer's actual magic bytes against `allowedMimes` (ignoring client
 * `Content-Type` headers and extensions). Fails closed to `false` on unknown type
 * or detection error.
 *
 * @returns `true` when detected magic-byte MIME is allow-listed
 */
export const validateFileMime = async (
  buffer: Buffer,
  allowedMimes: readonly string[] = config.upload_allowed_mimes,
): Promise<boolean> => {
  try {
    const typeResult = await fileTypeFromBuffer(buffer);

    if (!typeResult) {
      return false;
    }

    return allowedMimes.includes(typeResult.mime);
  } catch (error) {
    console.error('Error detecting file type:', error);
    return false;
  }
};

/**
 * Detect an image's MIME type from magic bytes and map it to a canonical extension (`jpg`, `png`, `webp` or
 * `gif`) so stored filenames never trust client-provided extensions. Which of them a caller admits is its
 * `allowedMimes`. Fails closed to `null` on detection failure or disallowed MIME.
 *
 * @returns Validated MIME type and canonical extension, or `null` if rejected
 */
export const detectValidatedImageMime = async (
  buffer: Buffer,
  allowedMimes: readonly string[] = config.dm_allowed_image_mimes,
): Promise<{ mime: string; ext: TValidatedImageExt } | null> => {
  try {
    const typeResult = await fileTypeFromBuffer(buffer);
    if (!typeResult || !allowedMimes.includes(typeResult.mime)) {
      return null;
    }

    const ext = MIME_TO_EXT[typeResult.mime];
    if (!ext) {
      return null;
    }

    return { mime: typeResult.mime, ext };
  } catch (error) {
    console.error('Error detecting image mime:', error);
    return null;
  }
};

/**
 * The allow-list is what blocks path traversal.
 *
 * @returns `true` when `folder` is an allow-listed upload directory
 */
export const validateFolderName = (folder: string): boolean => {
  if (!folder || typeof folder !== 'string') return false;

  return config.upload_allowed_folders.includes(folder);
};
