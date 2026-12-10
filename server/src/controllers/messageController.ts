import { NextFunction, Response } from 'express';
import config from '../configs/config.js';
import { ICustomRequest } from '../interfaces/ICustomRequest.js';
import type { IPaginatedResult } from '../interfaces/IPagination.js';
import linkPreviewService, {
  extractFirstUrl,
  normalizeUrl,
} from '../services/linkPreviewService.js';
import mediaStorage from '../services/mediaStorage.js';
import {
  buildConversationKey,
  type TBlockEntry,
  type TDmMediaNamespace,
  type TLinkPreview,
  type TMessage,
  type TSavedMedia,
  type TConversation,
} from '../types/message.js';
import { sendResponse } from '../utilities/response.js';
import { detectValidatedImageMime } from '../utilities/uploadValidation.js';
import { message_model } from './factory.js';

// ───── SEND MESSAGE ──────────────────────────────

/**
 * Send a private direct message with trimmed text, optional magic-byte-validated image,
 * and non-blocking async link-preview unfurling. Cleans up any newly persisted attachment
 * on failure so orphaned files are not left behind when the DB transaction rolls back.
 *
 * @route POST /api/messages/:recipientId
 * @returns `201` with created `TMessage`; `400` on invalid image MIME; `401` unauthenticated; `403`/`404`/`422` via error middleware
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

// ───── CONVERSATION LISTS & HISTORY ──────────────────────────────

function parsePaginationQuery(req: ICustomRequest): {
  limit: number;
  cursor: string | undefined;
  direction: 'next' | 'previous';
} {
  const rawLimit = req.query.limit;
  const limit = typeof rawLimit === 'number' ? rawLimit : rawLimit ? Number(rawLimit) : 20;
  const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
  const direction = req.query.direction === 'previous' ? 'previous' : 'next';
  return { limit, cursor, direction };
}

/**
 * List the authenticated user's main inbox conversations ordered most-recent-first using
 * keyset cursor pagination over `conversation_user_state` (excludes pending `'request'` threads).
 *
 * @route GET /api/messages/conversations
 * @returns `200` with paginated `TConversation[]` envelope; `400` on malformed cursor; `401` if unauthenticated
 */
const getConversations = async (req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return sendResponse.error(res, 'UNAUTHENTICATED!', 401);
    }

    const { limit, cursor, direction } = parsePaginationQuery(req);

    const result = await message_model.getConversations(userId, {
      inboxStatus: 'inbox',
      limit,
      cursor,
      direction,
    });

    return sendResponse.success<IPaginatedResult<TConversation>>(res, result, 200);
  } catch (error) {
    return next(error);
  }
};

/**
 * Fetch oldest-first message history with a peer user via `conversationKey` derived from
 * the authenticated caller and `:userId`. Marks incoming `'inbox'` messages read on initial
 * forward load while leaving pending `'request'` threads unread.
 *
 * @route GET /api/messages/:userId
 * @returns `200` with paginated oldest-first `TMessage[]`; `400` on malformed cursor; `401` if unauthenticated
 */
const getConversationByUser = async (req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return sendResponse.error(res, 'UNAUTHENTICATED!', 401);
    }

    const { limit, cursor, direction } = parsePaginationQuery(req);
    const conversationKey = buildConversationKey(userId, req.params.userId);
    const result = await message_model.getConversationHistory(userId, conversationKey, {
      limit,
      cursor,
      direction,
    });

    return sendResponse.success<IPaginatedResult<TMessage>>(res, result, 200);
  } catch (error) {
    return next(error);
  }
};

/**
 * Fetch oldest-first message history by canonical `conversationKey`, preserving thread access
 * after a peer deletes their account (`ON DELETE SET NULL`). Enforces participant authorization (`403`).
 *
 * @route GET /api/messages/conversations/:conversationKey
 * @returns `200` with paginated oldest-first `TMessage[]`; `403` for non-participants; `400`/`401` on invalid input/auth
 */
const getConversationByKey = async (req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return sendResponse.error(res, 'UNAUTHENTICATED!', 401);
    }

    const { limit, cursor, direction } = parsePaginationQuery(req);
    const result = await message_model.getConversationHistory(userId, req.params.conversationKey, {
      limit,
      cursor,
      direction,
    });

    return sendResponse.success<IPaginatedResult<TMessage>>(res, result, 200);
  } catch (error) {
    return next(error);
  }
};

// ───── MEDIA RETRIEVAL ──────────────────────────────

/**
 * Stream an authenticated DM attachment or cached preview thumbnail with `nosniff` and
 * `private, max-age=86400, immutable` cache headers. Attachment access requires non-deleted
 * participation (`404` otherwise to avoid leaking resource existence).
 *
 * @route GET /api/messages/media/:namespace/:filename
 * @returns `200` streaming image bytes, `401` when unauthenticated, or `404` when unauthorized/missing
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

// ───── READ RECEIPTS ──────────────────────────────

/**
 * Idempotently mark all incoming non-deleted unread messages in an accepted conversation as read
 * (`inbox_status = 'inbox'`), resetting `unread_count = 0`. Rejects pending requests (`403`).
 *
 * @route PATCH /api/messages/read/:userId
 * @returns `200` with `{ markedCount, readAt }`; `401` unauthenticated; `403` if pending request
 */
const markConversationAsRead = async (req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return sendResponse.error(res, 'UNAUTHENTICATED!', 401);
    }

    const result = await message_model.markConversationAsRead(userId, req.params.userId);
    return sendResponse.success(res, result, 200);
  } catch (error) {
    return next(error);
  }
};

/**
 * Idempotently mark a single incoming message as read for the authenticated recipient,
 * preserving the original `readAt` on repeat calls and decrementing `unread_count` at most once.
 *
 * @route PATCH /api/messages/:messageId/read
 * @returns `200` with `{ messageId, isRead: true, readAt }`; `401` unauthenticated; `403` sender/non-party/request; `404` missing
 */
const markMessageAsRead = async (req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return sendResponse.error(res, 'UNAUTHENTICATED!', 401);
    }

    const result = await message_model.markMessageAsRead(userId, req.params.messageId);
    return sendResponse.success(res, result, 200);
  } catch (error) {
    return next(error);
  }
};

// ───── SOFT DELETE ──────────────────────────────

/**
 * Idempotently soft-delete a message on the authenticated participant's side without altering
 * the other participant's copy or read receipt state. Hides empty threads from the caller's inbox.
 *
 * @route DELETE /api/messages/:messageId
 * @returns `200` with `{ messageId, deleted: true }`; `401` unauthenticated; `403` non-party; `404` missing
 */
const deleteMessage = async (req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return sendResponse.error(res, 'UNAUTHENTICATED!', 401);
    }

    const result = await message_model.softDeleteMessage(userId, req.params.messageId);
    return sendResponse.success(res, result, 200);
  } catch (error) {
    return next(error);
  }
};

// ───── MESSAGE REQUESTS & USER BLOCKS ──────────────────────────────

/**
 * List pending non-mutual message requests (`inbox_status = 'request'`) ordered most-recent-first.
 *
 * @route GET /api/messages/requests
 * @returns `200` with paginated `TConversation[]`; `400` malformed cursor; `401` unauthenticated
 */
const getRequests = async (req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return sendResponse.error(res, 'UNAUTHENTICATED!', 401);
    }

    const { limit, cursor, direction } = parsePaginationQuery(req);
    const result = await message_model.getMessageRequests(userId, { limit, cursor, direction });
    return sendResponse.success<IPaginatedResult<TConversation>>(res, result, 200);
  } catch (error) {
    return next(error);
  }
};

/**
 * Accept a pending message request from `:userId`, promoting the thread to `'inbox'` and
 * marking incoming non-deleted messages read.
 *
 * @route POST /api/messages/requests/:userId/accept
 * @returns `200` with `{ conversationKey, inboxStatus: 'inbox' }`; `401` unauthenticated; `404` missing request
 */
const acceptRequest = async (req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return sendResponse.error(res, 'UNAUTHENTICATED!', 401);
    }

    const result = await message_model.acceptMessageRequest(userId, req.params.userId);
    return sendResponse.success(res, result, 200);
  } catch (error) {
    return next(error);
  }
};

/**
 * Decline a pending message request from `:userId`, soft-deleting incoming messages on the
 * recipient's side without marking them read while keeping `'request'` routing for future DMs.
 *
 * @route POST /api/messages/requests/:userId/decline
 * @returns `200` with `{ conversationKey, declined: true }`; `401` unauthenticated; `404` missing request
 */
const declineRequest = async (req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return sendResponse.error(res, 'UNAUTHENTICATED!', 401);
    }

    const result = await message_model.declineMessageRequest(userId, req.params.userId);
    return sendResponse.success(res, result, 200);
  } catch (error) {
    return next(error);
  }
};

/**
 * List users currently blocked by the authenticated caller using keyset pagination.
 *
 * @route GET /api/messages/blocks
 * @returns `200` with paginated `TBlockEntry[]`; `400` malformed cursor; `401` unauthenticated
 */
const getBlocks = async (req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return sendResponse.error(res, 'UNAUTHENTICATED!', 401);
    }

    const { limit, cursor, direction } = parsePaginationQuery(req);
    const result = await message_model.listBlockedUsers(userId, { limit, cursor, direction });
    return sendResponse.success<IPaginatedResult<TBlockEntry>>(res, result, 200);
  } catch (error) {
    return next(error);
  }
};

/**
 * Idempotently block `:userId` from exchanging direct messages with the caller while preserving
 * existing thread history.
 *
 * @route POST /api/messages/blocks/:userId
 * @returns `200` with `{ blockedUserId, blocked: true }`; `401` unauthenticated; `404` user missing; `422` self-block
 */
const blockUser = async (req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return sendResponse.error(res, 'UNAUTHENTICATED!', 401);
    }

    const result = await message_model.blockUser(userId, req.params.userId);
    return sendResponse.success(res, result, 200);
  } catch (error) {
    return next(error);
  }
};

/**
 * Idempotently remove a DM block against `:userId` while preserving history and request routing.
 *
 * @route DELETE /api/messages/blocks/:userId
 * @returns `200` with `{ blockedUserId, blocked: false }`; `401` unauthenticated
 */
const unblockUser = async (req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.id;
    if (!userId) {
      return sendResponse.error(res, 'UNAUTHENTICATED!', 401);
    }

    const result = await message_model.unblockUser(userId, req.params.userId);
    return sendResponse.success(res, result, 200);
  } catch (error) {
    return next(error);
  }
};

export default {
  sendMessage,
  getMessageMedia,
  getConversations,
  getConversationByUser,
  getConversationByKey,
  markConversationAsRead,
  markMessageAsRead,
  deleteMessage,
  getRequests,
  acceptRequest,
  declineRequest,
  getBlocks,
  blockUser,
  unblockUser,
};
