import { NextFunction, Request, Response } from 'express';
import config from '../configs/config.js';
import { ICustomRequest } from '../interfaces/ICustomRequest.js';
import { IUserPayload } from '../interfaces/IUserPayload.js';
import {
  handleInvalidToken,
  rotateTokens,
  sendAuthStatusResponse,
  validateAuthToken,
  validateFingerprint,
} from '../utilities/auth-helpers.js';
import { AppError } from '../utilities/appError.js';
import { sendResponse } from '../utilities/response.js';
import {
  calculateExpirationDate,
  clearAuthCookies,
  generateFingerprint,
  generateToken,
  hashFingerprint,
  setTokensInCookies,
} from '../utilities/tokens.js';
import { auth_model, refresh_token_model, user_model } from './factory.js';

// ───── REGISTRATION & LOGIN ──────────────────────────────

/**
 * Creates the user and a session: sets the tokens in HttpOnly cookies and stores the refresh
 * token.
 * @route POST /api/auth/register
 * @returns 201 with the user and the fingerprint
 */
const register = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const fingerprint = generateFingerprint();
    const hashedFingerprint = hashFingerprint(fingerprint);
    const user = await auth_model.register(req.body);

    const payload: IUserPayload = {
      id: user.user_id,
      is_admin: user.is_admin,
      fingerprint: hashedFingerprint,
    };

    const access_token = generateToken(
      payload,
      config.jwt_access_secret,
      config.access_token_expiry,
    );

    const refresh_token = generateToken(
      payload,
      config.jwt_refresh_secret,
      config.refresh_token_expiry,
    );

    const expiresAt = calculateExpirationDate(config.refresh_token_expiry);

    await refresh_token_model.createToken(user.user_id!, hashedFingerprint, expiresAt);

    setTokensInCookies(res, access_token, refresh_token, fingerprint);

    return sendResponse.success(
      res,
      {
        user: {
          user_id: user.user_id,
          email: user.email,
          is_admin: user.is_admin,
          user_name: user.user_name,
          first_name: user.first_name,
          last_name: user.last_name,
          picture: user.picture,
          cover: user.cover,
        },
        ...(config.csrf_protection_enabled && {
          csrf: res.getHeader('X-CSRF-Token'),
        }),
        fingerprint: fingerprint,
      },
      201,
    );
  } catch (error) {
    console.error('[AUTH]: Register Error: ', error);
    next(error);
  }
};

/**
 * Sets the tokens in HttpOnly cookies and stores a refresh token, after revoking every
 * refresh token the user had.
 * @route POST /api/auth/login
 * @returns 200 with the user and the fingerprint, 401 for an email nobody registered or a wrong password, 403
 *   for a suspended account
 */
const login = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { email, password } = req.body;
    const user = await auth_model.login(email, password);

    const fingerprint = generateFingerprint();
    const hashedFingerprint = hashFingerprint(fingerprint);

    const payload: IUserPayload = {
      id: user.user_id,
      is_admin: user.is_admin,
      fingerprint: hashedFingerprint,
    };

    const access_token = generateToken(
      payload,
      config.jwt_access_secret,
      config.access_token_expiry,
    );
    const refresh_token = generateToken(
      payload,
      config.jwt_refresh_secret,
      config.refresh_token_expiry,
    );

    const expiresAt = calculateExpirationDate(config.refresh_token_expiry);

    await refresh_token_model.revokeAllUserTokens(user.user_id!);

    await refresh_token_model.createToken(user.user_id!, hashedFingerprint, expiresAt);

    setTokensInCookies(res, access_token, refresh_token, fingerprint);

    return sendResponse.success(
      res,
      {
        user: {
          user_id: user.user_id,
          email: user.email,
          is_admin: user.is_admin,
          user_name: user.user_name,
          first_name: user.first_name,
          last_name: user.last_name,
          picture: user.picture,
          cover: user.cover,
        },
        ...(config.csrf_protection_enabled && {
          csrf: res.getHeader('X-CSRF-Token'),
        }),
        fingerprint: fingerprint,
      },
      200,
    );
  } catch (error) {
    console.error('[AUTH]: Login Error: ', error);
    next(error);
  }
};

// ───── LOGOUT, TOKEN REFRESH & AUTH STATUS ──────────────────────────────

// A consumed token that is presented again means it was stolen: every session of its user goes, the thief's
// included, before the caller refuses it.
const checkTokenStatus = async (userId: string, fingerprintHash: string) => {
  const status = await refresh_token_model.verifyTokenStatus(userId, fingerprintHash);

  if (status === 'revoked') {
    await refresh_token_model.revokeAllUserTokens(userId);
  }

  return status;
};

/**
 * Revokes every refresh token of the user and clears the auth cookies; a failed revocation
 * or online-status update is logged, not reported.
 * @route POST /api/auth/logout
 * @returns 200 on logout, 401 if unauthenticated
 */
const logout = async (req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.id;

    if (!userId) {
      return next(new AppError('Unauthorized: User ID is Missing!', 401));
    }

    try {
      await user_model.updateOnlineStatus(userId, false);
    } catch (error) {
      console.warn(`Failed to update online status for user: ${userId}`, error);
    }

    try {
      await refresh_token_model.revokeAllUserTokens(userId);
    } catch (error) {
      console.warn(`Failed to revoke all refresh tokens for user: ${userId}`, error);
    }

    clearAuthCookies(res);
    return sendResponse.success(res, 'Logout Successfully!', 200);
  } catch (error) {
    console.error('Logout Error:', error);
    next(error);
  }
};

/**
 * Rotates the refresh token and sets the new tokens in HttpOnly cookies.
 * @route POST /api/auth/refresh-token
 * @returns 200 with `authenticated: true` and the user; 401 when the refresh token or the fingerprint is
 *   missing or invalid, or when the user no longer exists; 403 for a fingerprint mismatch or a refresh
 *   token that is revoked or expired, which also revokes every refresh token of the user
 */
const refreshToken = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const tokeValidationResult = validateAuthToken(req);
    if (!tokeValidationResult.valid) {
      return handleInvalidToken(res, tokeValidationResult.reason);
    }

    const decodeUser = tokeValidationResult.user;

    if (!decodeUser?.id) {
      return handleInvalidToken(res, 'Invalid token payload');
    }

    const fingerprintValidationResult = validateFingerprint(req, decodeUser);
    if (!fingerprintValidationResult.valid) {
      return handleInvalidToken(res, fingerprintValidationResult.reason, decodeUser.id);
    }

    const tokenStatus = await checkTokenStatus(
      decodeUser.id,
      hashFingerprint(fingerprintValidationResult.fingerprint!),
    );
    if (tokenStatus !== 'valid') {
      return handleInvalidToken(res, 'Token has been revoked or expired!', decodeUser.id);
    }

    const tokenRotation = await rotateTokens(decodeUser, fingerprintValidationResult.fingerprint!);

    return await sendAuthStatusResponse(res, decodeUser.id, tokenRotation);
  } catch (error) {
    next(error);
  }
};

/**
 * Answers the authentication status and, like the refresh endpoint, rotates the refresh token and
 * sets the new tokens in HttpOnly cookies.
 * @route GET /api/auth/is-authenticated
 * @returns 200 with `authenticated: true` and the user; 401 when the refresh token or the fingerprint is
 *   missing or invalid, or when the user no longer exists; 403 for a fingerprint mismatch or a refresh
 *   token that is revoked or expired, which also revokes every refresh token of the user
 */
const checkAuthStatus = async (req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    const tokenValidationResult = validateAuthToken(req);
    if (!tokenValidationResult.valid) {
      return handleInvalidToken(res, tokenValidationResult.reason);
    }

    const decodeUser = tokenValidationResult.user;

    if (!decodeUser?.id) {
      return handleInvalidToken(res, 'Invalid token payload');
    }

    const fingerprintValidationResult = validateFingerprint(req, decodeUser);
    if (!fingerprintValidationResult.valid) {
      return handleInvalidToken(res, fingerprintValidationResult.reason, decodeUser.id);
    }

    const tokenStatus = await checkTokenStatus(
      decodeUser.id,
      hashFingerprint(fingerprintValidationResult.fingerprint!),
    );
    if (tokenStatus !== 'valid') {
      return handleInvalidToken(
        res,
        'Token has been revoked or not found in database!',
        decodeUser.id,
      );
    }

    const tokenRotation = await rotateTokens(decodeUser, fingerprintValidationResult.fingerprint!);

    return await sendAuthStatusResponse(res, decodeUser.id, tokenRotation);
  } catch (error) {
    next(error);
  }
};

export default {
  register,
  login,
  refreshToken,
  logout,
  checkAuthStatus,
};
