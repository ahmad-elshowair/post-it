import { NextFunction, Request, Response, Router } from 'express';
import multer from 'multer';
import config from '../../configs/config.js';
import messageController from '../../controllers/message.controller.js';
import authorize_user from '../../middlewares/auth.js';
import { idempotency } from '../../middlewares/idempotency.js';
import { contentCreationLimiter } from '../../middlewares/rateLimiter.js';
import { validationMiddleware } from '../../middlewares/validation.js';
import { validateUUID } from '../../middlewares/validations/common.js';
import {
  sendMessageValidationMiddleware,
  validateConversationKey,
  validateMediaParams,
  validateSendMessage,
} from '../../middlewares/validations/messages.js';
import { paginationValidator } from '../../middlewares/validations/pagination.js';
import { sendResponse } from '../../utilities/response.js';

// ───── MULTER MEMORY LANDING ZONE ──────────────────────────────

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: config.upload_max_size_bytes,
  },
});

const uploadDmImage = (req: Request, res: Response, next: NextFunction) => {
  if (!req.is('multipart/form-data')) {
    return next();
  }

  return upload.single('image')(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return sendResponse.error(res, 'Image exceeds 5MB size limit', 413);
      }
      return sendResponse.error(res, `Upload error: ${err.message}`, 400);
    }
    if (err) {
      return next(err);
    }
    return next();
  });
};

// ───── DIRECT MESSAGE ROUTES ──────────────────────────────

const messageRoutes: Router = Router();

messageRoutes.get(
  '/conversations',
  authorize_user,
  paginationValidator,
  validationMiddleware,
  messageController.getConversations,
);

messageRoutes.get(
  '/conversations/:conversationKey',
  authorize_user,
  validateConversationKey,
  paginationValidator,
  validationMiddleware,
  messageController.getConversationByKey,
);

messageRoutes.get(
  '/requests',
  authorize_user,
  paginationValidator,
  validationMiddleware,
  messageController.getRequests,
);

messageRoutes.post(
  '/requests/:userId/accept',
  authorize_user,
  validateUUID('userId', 'User ID'),
  validationMiddleware,
  messageController.acceptRequest,
);

messageRoutes.post(
  '/requests/:userId/decline',
  authorize_user,
  validateUUID('userId', 'User ID'),
  validationMiddleware,
  messageController.declineRequest,
);

messageRoutes.get(
  '/blocks',
  authorize_user,
  paginationValidator,
  validationMiddleware,
  messageController.getBlocks,
);

messageRoutes.post(
  '/blocks/:userId',
  authorize_user,
  validateUUID('userId', 'User ID'),
  validationMiddleware,
  messageController.blockUser,
);

messageRoutes.delete(
  '/blocks/:userId',
  authorize_user,
  validateUUID('userId', 'User ID'),
  validationMiddleware,
  messageController.unblockUser,
);

messageRoutes.get(
  '/media/:namespace/:filename',
  authorize_user,
  validateMediaParams,
  validationMiddleware,
  messageController.getMessageMedia,
);

messageRoutes.get(
  '/:userId',
  authorize_user,
  validateUUID('userId', 'User ID'),
  paginationValidator,
  validationMiddleware,
  messageController.getConversationByUser,
);

messageRoutes.patch(
  '/read/:userId',
  authorize_user,
  validateUUID('userId', 'User ID'),
  validationMiddleware,
  messageController.markConversationAsRead,
);

messageRoutes.patch(
  '/:messageId/read',
  authorize_user,
  validateUUID('messageId', 'Message ID'),
  validationMiddleware,
  messageController.markMessageAsRead,
);

messageRoutes.post(
  '/:recipientId',
  authorize_user,
  contentCreationLimiter,
  idempotency,
  uploadDmImage,
  validateSendMessage,
  sendMessageValidationMiddleware,
  messageController.sendMessage,
);

messageRoutes.delete(
  '/:messageId',
  authorize_user,
  validateUUID('messageId', 'Message ID'),
  validationMiddleware,
  messageController.deleteMessage,
);

export default messageRoutes;
