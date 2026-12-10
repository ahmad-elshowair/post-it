import { fileTypeFromBuffer } from 'file-type';
import config from '../configs/config.js';

export type TValidatedImageExt = 'jpg' | 'png' | 'webp';

const MIME_TO_EXT: Record<string, TValidatedImageExt> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/**
 * Validate raw buffer magic bytes against an allowed MIME type list.
 *
 * @param buffer - Uploaded or fetched file bytes
 * @param allowedMimes - Allowed MIME types (defaults to global upload config)
 * @returns True if magic bytes match an allowed MIME type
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
 * Detect image MIME type and canonical extension from buffer magic bytes.
 *
 * @param buffer - Image bytes to inspect
 * @param allowedMimes - Allowed image MIME types (defaults to DM allow-list)
 * @returns Validated MIME type and canonical extension, or null if invalid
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
 * Validates the folder name to prevent path traversal and ensure it's in the allowed list.
 */
export const validateFolderName = (folder: string): boolean => {
  if (!folder || typeof folder !== 'string') return false;

  // Strict allow-list check from configuration
  // This inherently prevents path traversal like "../../etc"
  return config.upload_allowed_folders.includes(folder);
};
