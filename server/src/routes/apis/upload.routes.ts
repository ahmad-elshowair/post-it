import { randomUUID } from 'node:crypto';
import { Request, Response, Router } from 'express';
import fs from 'fs';
import multer from 'multer';
import path from 'path';
import config from '../../configs/config.js';
import authorizeUser from '../../middlewares/auth.js';
import { uploadLimiter } from '../../middlewares/rateLimiter.js';
import { sendResponse } from '../../utilities/response.js';
import {
  detectValidatedImageMime,
  resolveUploadStorageRoot,
  validateFolderName,
  validateOriginalFilename,
} from '../../utilities/uploadValidation.js';

const uploadRouter = Router();

// memoryStorage is a secure landing zone to allow magic-byte validation
// before committing the file to the persistent filesystem.
const storage = multer.memoryStorage();

const upload = multer({
  storage,
  limits: {
    fileSize: config.upload_max_size_bytes,
  },
});

// ───── UPLOAD ROUTE ──────────────────────────────

/**
 * @route POST /api/upload
 * @returns 200 with the path of the stored file, 400 on a missing file, a file name that carries a path, a
 *   refused folder or a refused MIME type, 401 on missing credentials, 403 on invalid credentials or CSRF
 *   failure, 413 over the size limit, 429 over the upload limit, 500 on any other upload or storage error
 */
uploadRouter.post('/', authorizeUser, uploadLimiter, (req: Request, res: Response) => {
  // Use a custom wrapper for upload middleware to catch Multer errors (like 413)
  upload.single('file')(req, res, async (err) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return sendResponse.error(res, 'File exceeds 5MB size limit', 413);
      }
      return sendResponse.error(res, `Upload error: ${err.message}`, 400);
    } else if (err) {
      return sendResponse.error(res, 'An unexpected error occurred during upload', 500);
    }

    try {
      const { folder = 'posts' } = req.body;

      // ───── VALIDATE PRESENCE ──────────────────────────────
      if (!req.file) {
        return sendResponse.error(res, 'No file uploaded', 400);
      }

      // ───── VALIDATE ORIGINAL NAME ──────────────────────────────
      if (!validateOriginalFilename(req.file.originalname)) {
        console.warn(
          JSON.stringify({
            level: 'warn',
            message: 'Security rejection: File name carries a path',
            type: 'UPLOAD_VALIDATION',
            ip: req.ip,
            reason: 'Path traversal sequence in the file name',
          }),
        );
        return sendResponse.error(res, 'File name contains a path or traversal sequence', 400);
      }

      // ───── VALIDATE FOLDER ──────────────────────────────
      if (!validateFolderName(folder)) {
        console.warn(
          JSON.stringify({
            level: 'warn',
            message: 'Security rejection: Invalid folder path',
            type: 'UPLOAD_VALIDATION',
            ip: req.ip,
            target: folder,
            reason: 'Path traversal attempt or prohibited folder',
          }),
        );
        return sendResponse.error(res, 'Invalid or prohibited target folder', 400);
      }

      // ───── VALIDATE MIME ──────────────────────────────
      const detected = await detectValidatedImageMime(req.file.buffer, config.upload_allowed_mimes);
      if (!detected) {
        console.warn(
          JSON.stringify({
            level: 'warn',
            message: 'Security rejection: Invalid MIME type detected',
            type: 'UPLOAD_VALIDATION',
            ip: req.ip,
            detectedMime: req.file.mimetype,
            reason: 'Magic-byte mismatch or prohibited type',
          }),
        );
        return sendResponse.error(
          res,
          'File content does not match its extension or is prohibited',
          400,
        );
      }

      // ───── PERSIST ──────────────────────────────
      const uploadPath = path.join(resolveUploadStorageRoot(), folder);
      const fileName = `${randomUUID()}.${detected.ext}`;
      const fullFilePath = path.resolve(uploadPath, fileName);

      // The name is the server's own, so this cannot fail today; it stays so that a day it can, nothing is written.
      if (!fullFilePath.startsWith(uploadPath + path.sep)) {
        return sendResponse.error(res, 'Invalid or prohibited target folder', 400);
      }

      fs.mkdirSync(uploadPath, { recursive: true });
      fs.writeFileSync(fullFilePath, req.file.buffer);

      const relativeFilePath = `api/images/${folder}/${fileName}`;

      console.info(
        `[UPLOAD_SUCCESS] File: ${fileName}, Folder: ${folder}, Size: ${req.file.size} bytes`,
      );
      return sendResponse.success(res, relativeFilePath);
    } catch (error) {
      // The error names the storage root; only this fixed message reaches the client.
      console.error('System error during file processing:', error);
      return sendResponse.error(res, 'Internal server error during file processing', 500);
    }
  });
});

export default uploadRouter;
