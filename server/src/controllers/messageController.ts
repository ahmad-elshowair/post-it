import { NextFunction, Response } from 'express';
import config from '../configs/config.js';
import { ICustomRequest } from '../interfaces/ICustomRequest.js';
import linkPreviewService, {
  extractFirstUrl,
  normalizeUrl,
} from '../services/linkPreviewService.js';
import mediaStorage, { type TSavedMedia } from '../services/mediaStorage.js';
import type { TDmMediaNamespace, TLinkPreview, TMessage } from '../types/message.js';
import { sendResponse } from '../utilities/response.js';
import { detectValidatedImageMime } from '../utilities/uploadValidation.js';
import { message_model } from './factory.js';

// ───── SEND MESSAGE ──────────────────────────────

/**
 * Send a private direct message with trimmed text, optional image attachment,
 * and asynchronous SSRF-safe link preview unfurling.
 *
 * @route POST /api/messages/:recipientId
 * @param req - Express request carrying authenticated user, recipientId param, content, and optional image file
 * @param res - Express response
 * @param next - Express error forwarding callback
 * @returns 201 with created TMessage; 400/422 on validation errors; 403 if blocked; 404 if recipient missing
 */
const sendMessage = async (req: ICustomRequest, res: Response, next: NextFunction) => {
  let savedAttachment: TSavedMedia | null = null;

  try {
    const senderId = req.user?.id;
    if (!senderId) {
      return sendResponse.error(res, 'UNAUTHENTICATED!', 401);
    }

    const { recipientId } = req.params;
    const content = String(req.body.content);

    if (req.file) {
      const detected = await detectValidatedImageMime(
        req.file.buffer,
        config.dm_allowed_image_mimes,
      );
      if (!detected) {
        return sendResponse.error(
          res,
          'Invalid image format. Only JPEG, PNG, and WebP are allowed',
          400,
        );
      }

      savedAttachment = await mediaStorage.save('attachments', req.file.buffer, detected.mime);
    }

    const rawUrl = extractFirstUrl(content);
    const normalizedUrl = rawUrl ? normalizeUrl(rawUrl) : null;
    let cachedPreview: { preview: TLinkPreview; isStale: boolean } | null = null;

    if (normalizedUrl) {
      try {
        cachedPreview = await linkPreviewService.findCachedPreview(normalizedUrl);
      } catch (error) {
        console.warn(
          JSON.stringify({
            level: 'warn',
            event: 'link_preview_lookup_failed',
            url: normalizedUrl,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    }

    const created = await message_model.sendMessage({
      senderId,
      recipientId,
      content,
      imageUrl: savedAttachment ? savedAttachment.publicPath : null,
      linkPreviewId: cachedPreview ? cachedPreview.preview.id : null,
    });

    // Trigger non-blocking background link unfurling after transaction commits
    if (normalizedUrl) {
      if (!cachedPreview) {
        linkPreviewService.enqueueUnfurl(normalizedUrl, created.id);
      } else if (cachedPreview.isStale) {
        linkPreviewService.enqueueUnfurl(normalizedUrl);
      }
    }

    return sendResponse.success<TMessage>(res, created, 201);
  } catch (error) {
    if (savedAttachment) {
      await mediaStorage.delete('attachments', savedAttachment.filename).catch(() => undefined);
    }
    return next(error);
  }
};

// ───── MEDIA RETRIEVAL ──────────────────────────────

/**
 * Stream an authenticated DM attachment or cached preview thumbnail with private cache headers.
 *
 * @route GET /api/messages/media/:namespace/:filename
 * @param req - Express request carrying authenticated user and validated media params
 * @param res - Express response
 * @param next - Express error forwarding callback
 * @returns 200 streaming binary image with nosniff and private immutable cache headers; 404 when missing/unauthorized
 */
const getMessageMedia = async (req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return sendResponse.error(res, 'UNAUTHENTICATED!', 401);
    }

    const namespace = req.params.namespace as TDmMediaNamespace;
    const { filename } = req.params;

    if (namespace === 'attachments') {
      const publicPath = `/api/messages/media/attachments/${filename}`;
      const allowed = await message_model.canAccessAttachment(userId, publicPath);
      if (!allowed) {
        return sendResponse.error(res, 'Media not found', 404);
      }
    }

    const media = await mediaStorage.getReadStream(namespace, filename);
    if (!media) {
      return sendResponse.error(res, 'Media not found', 404);
    }

    res.setHeader('Content-Type', media.contentType);
    res.setHeader('Content-Length', String(media.size));
    res.setHeader('Cache-Control', 'private, max-age=86400, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    media.stream.on('error', (streamError) => {
      if (!res.headersSent) {
        next(streamError);
      } else {
        res.destroy(streamError);
      }
    });

    return media.stream.pipe(res);
  } catch (error) {
    return next(error);
  }
};

export default {
  sendMessage,
  getMessageMedia,
};
