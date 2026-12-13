import { NextFunction, Response } from 'express';
import { ICustomRequest } from '../interfaces/ICustomRequest.js';
import { IPaginatedResult } from '../interfaces/IPagination.js';
import { TBookmark } from '../types/bookmark.js';
import { createPaginationResult, getCursorPaginationOptions } from '../utilities/pagination.js';
import { sendResponse } from '../utilities/response.js';
import { bookmark_model } from './factory.js';

// ───── BOOKMARK TOGGLE ──────────────────────────────

/**
 * @route POST /api/bookmarks/:post_id
 * @returns 200 with bookmark record or unbookmark confirmation, or 401 if unauthenticated
 */
const toggle = async (req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const user_id = req.user?.id;
    if (!user_id) {
      return sendResponse.error(res, 'UNAUTHENTICATED!', 401, 'USER ID IS REQUIRED!');
    }

    const post_id = req.params.post_id;

    const result = await bookmark_model.toggle(user_id, post_id);

    if (result.action === 'unbookmarked') {
      return sendResponse.success<{ bookmark_id: string; action: 'unbookmarked' }>(
        res,
        result as { bookmark_id: string; action: 'unbookmarked' },
        200,
      );
    }

    return sendResponse.success<{
      bookmark_id: string;
      post_id: string;
      user_id: string;
      created_at: Date;
      action: 'bookmarked';
    }>(
      res,
      result as {
        bookmark_id: string;
        post_id: string;
        user_id: string;
        created_at: Date;
        action: 'bookmarked';
      },
      200,
    );
  } catch (error) {
    if ((error as Error).message === 'Post not found') {
      return sendResponse.error(res, 'Post not found', 404);
    }
    console.error('[bookmarksController] toggle error :', error);
    next(error);
  }
};

// ───── BOOKMARK LIST & STATUS ──────────────────────────────

/**
 * Retrieve a paginated list of the authenticated user's bookmarks.
 * @route GET /api/bookmarks
 * @returns 200 with paginated bookmarks, or 401 if unauthenticated
 */
const getBookmarks = async (req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const user_id = req.user?.id;
    if (!user_id) {
      return sendResponse.error(res, 'UNAUTHENTICATED!', 401, 'USER ID IS REQUIRED!');
    }

    const options = getCursorPaginationOptions(req);
    options.originalLimit = Math.min(options.originalLimit, 50);
    options.limit = options.originalLimit + 1;

    const bookmarks = await bookmark_model.getUserBookmarks(
      user_id,
      options.limit,
      options.cursor,
      options.direction,
    );

    const result = createPaginationResult(bookmarks, options, 'bookmark_id');

    return sendResponse.success<IPaginatedResult<TBookmark>>(res, result, 200);
  } catch (error) {
    console.error('[bookmarksController] getBookmarks error :', error);
    next(error);
  }
};

/**
 * Check if the authenticated user has bookmarked a specific post.
 * @route GET /api/bookmarks/is-bookmarked/:post_id
 * @returns 200 with boolean indicating bookmark status, or 401 if unauthenticated
 */
const checkBookmark = async (req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const user_id = req.user?.id;
    if (!user_id) {
      return sendResponse.error(res, 'UNAUTHENTICATED!', 401, 'USER ID IS REQUIRED!');
    }

    const post_id = req.params.post_id;

    const result = await bookmark_model.isBookmarked(user_id, post_id);
    return sendResponse.success<{ isBookmarked: boolean }>(res, result, 200);
  } catch (error) {
    console.error('[bookmarksController] checkBookmark error :', error);
    next(error);
  }
};

export default {
  toggle,
  getBookmarks,
  checkBookmark,
};
