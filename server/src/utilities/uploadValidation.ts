import { fileTypeFromBuffer } from 'file-type';
import config from '../configs/config.js';

export type TValidatedImageExt = 'jpg' | 'png' | 'webp';

const MIME_TO_EXT: Record<string, TValidatedImageExt> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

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
 * Detect an image's MIME type from magic bytes and map it to a canonical extension
 * (`jpg`, `png`, or `webp`) so stored filenames never trust client-provided extensions.
 * Fails closed to `null` on detection failure, disallowed MIME, or unmapped extension.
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
 * Validate an upload folder name against the configured allow-list to block path traversal.
 *
 * @returns `true` when `folder` is an allow-listed upload directory
 */
export const validateFolderName = (folder: string): boolean => {
  if (!folder || typeof folder !== 'string') return false;

  // Strict allow-list check from configuration
  // This inherently prevents path traversal like "../../etc"
  return config.upload_allowed_folders.includes(folder);
};
