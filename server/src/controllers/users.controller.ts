import { NextFunction, Request, Response } from 'express';
import { ICustomRequest } from '../interfaces/ICustomRequest.js';
import { IPaginatedResult } from '../interfaces/IPagination.js';
import { TFriend, TPublicUser, TSafeUser, TUnknownUser } from '../types/users.js';
import { createPaginationResult, getCursorPaginationOptions } from '../utilities/pagination.js';
import { sendResponse } from '../utilities/response.js';
import { authenticatedUserId } from '../utilities/auth-helpers.js';
import { user_model } from './factory.js';

// ───── USER LOOKUP ──────────────────────────────

/**
 * Retrieve a paginated list of all users.
 * @route GET /api/users
 * @returns 200 with the paginated list of users
 */
export const getUsers = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const paginationOptions = getCursorPaginationOptions(req);
    const { users } = await user_model.indexWithPagination(
      paginationOptions.limit,
      paginationOptions.cursor!,
      paginationOptions.direction,
    );

    const result = createPaginationResult(
      users,
      paginationOptions,
      'user_id',
      paginationOptions.direction === 'previous',
    );

    return sendResponse.success<IPaginatedResult<TPublicUser>>(res, result, 200);
  } catch (error) {
    console.error('[USER CONTROLLER] getUsers error: ', error);
    next(error);
  }
};

/**
 * @route GET /api/users/:user_name
 * @returns 200 with the requested user, or 400/404 on error
 */
const getUserByUsername = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { user_name } = req.params;
    const user = await user_model.getUserByUsername(user_name);
    return sendResponse.success<TPublicUser>(res, user, 200);
  } catch (error) {
    console.error('[USER CONTROLLER] getUserByUsername error: ', error);
    next(error);
  }
};

/**
 * On no route for now; kept for a future endpoint by ID. Before it gets one, the row must be projected as
 * `getUserByUsername` is: the model's read by ID carries the hash, which the session code needs.
 * @returns 200 with the requested user, 404 if no user has that ID
 */
const getUserById = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { user_id } = req.params;
    const user = await user_model.getUserById(user_id);
    return sendResponse.success<TPublicUser>(res, user, 200);
  } catch (error) {
    console.error('[USER CONTROLLER] getUserById error: ', error);
    next(error);
  }
};

// ───── PROFILE UPDATE & DELETION ──────────────────────────────

/**
 * @route PUT /api/users/update/:user_id
 * @returns 200 with the updated user profile, 400 when the password or the email address changes without a
 *   `current_password`, 401 if unauthenticated or when the `current_password` is wrong, 403 for another user's
 *   profile, 404 if no user has that ID
 */
const update = async (req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const { user_id } = req.params;
    const userData = req.body;

    const logged_in_user_id = authenticatedUserId(req);
    if (logged_in_user_id !== user_id) {
      return sendResponse.error(res, 'You are not authorized to update this user', 403);
    }
    const updated_user = await user_model.update(user_id, userData);
    return sendResponse.success<TSafeUser>(res, updated_user, 200);
  } catch (error) {
    console.error('[USER CONTROLLER] update error: ', error);
    next(error);
  }
};

/**
 * @route DELETE /api/users/delete/:user_id
 * @returns 200 on successful deletion, 401 if unauthenticated, 403 for another user's account or for the last
 *   active super admin, 404 if no user has that ID
 */
const deleteUser = async (req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const { user_id } = req.params;
    const logged_in_user_id = authenticatedUserId(req);

    if (logged_in_user_id !== user_id) {
      return sendResponse.error(res, 'You are not authorized to delete this user', 403);
    }
    const deleted_user = await user_model.delete(user_id);
    return sendResponse.success<{ message: string }>(res, deleted_user);
  } catch (error) {
    console.error('[USER CONTROLLER] delete error: ', error);
    next(error);
  }
};

// ───── USER SUGGESTIONS & FRIENDS ──────────────────────────────

/**
 * Retrieve a list of unknown users (users not currently followed).
 * @route GET /api/users/unknowns
 * @returns 200 with a list of unknown users, 400 if the request carries no user
 */
const getUnknownUsers = async (req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const user_id = authenticatedUserId(req);
    const unknowns = await user_model.getUnknowns(user_id);
    return sendResponse.success<TUnknownUser[]>(res, unknowns);
  } catch (error) {
    console.error('[USER CONTROLLER] getUnknownUsers error: ', error);
    next(error);
  }
};

/**
 * Retrieve a paginated list of a user's friends (mutual followers).
 * @route GET /api/users/friends/:user_id
 * @returns 200 with a paginated list of friends
 */
const getFriends = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user_id = req.params.user_id;
    const isOnline = req.query.is_online === 'true';

    const paginationOptions = getCursorPaginationOptions(req);
    const { users } = await user_model.getFriends(
      user_id,
      isOnline,
      paginationOptions.limit,
      paginationOptions.cursor,
      paginationOptions.direction,
    );
    const result = createPaginationResult(users, paginationOptions, 'user_id');
    return sendResponse.success<IPaginatedResult<TFriend>>(res, result);
  } catch (error) {
    console.error('[USER CONTROLLER] getFriends error: ', error);
    next(error);
  }
};

export default {
  getUsers,
  update,
  getUserById,
  getUserByUsername,
  deleteUser,
  getUnknownUsers,
  getFriends,
};
