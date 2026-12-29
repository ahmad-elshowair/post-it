import crypto from 'crypto';
import { NextFunction, Response } from 'express';
import config from '../configs/config.js';
import { ICustomRequest } from '../interfaces/ICustomRequest.js';
import { hashFingerprint, verifyAccessToken } from '../utilities/tokens.js';

const authorizeUser = (req: ICustomRequest, res: Response, next: NextFunction) => {
  try {
    // The cookie is the preferred carrier of the token; the Authorization header is the fallback.
    const accessTokenName =
      config.node_env === 'development' ? 'access_token' : '__Host-access_token';

    const token =
      req.cookies[accessTokenName] ||
      (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')
        ? req.headers.authorization.split(' ')[1]
        : null);

    if (!token) {
      console.error(` No token found in the cookies (${accessTokenName}) or Authorization header`);
      return res.status(401).json({
        success: false,
        message: 'Authentication Required',
        error: 'Access Token is missing!',
      });
    }

    const decodedUser = verifyAccessToken(token);

    // A verified token without a user id would leave every handler without an identity.
    if (!decodedUser?.id) {
      console.error('Token verification failed - invalid or expired token');

      return res.status(403).json({
        success: false,
        message: 'Authentication Failed',
        error: 'Invalid or Expired Access token',
      });
    }

    const fingerprintName =
      config.node_env === 'development' ? 'x-fingerprint' : '__Host-x-fingerprint';

    const fingerprint = req.cookies[fingerprintName] || (req.headers['x-fingerprint'] as string);

    if (decodedUser.fingerprint) {
      if (!fingerprint || hashFingerprint(fingerprint) !== decodedUser.fingerprint) {
        console.warn(`Potential token theft detected for user ID: ${decodedUser.id}`);
        return res.status(403).json({
          success: false,
          message: 'Authentication Failed',
          error: 'Fingerprint Mismatch!',
        });
      }
    }

    // ───── CSRF CHECK ──────────────────────────────
    if (config.csrf_protection_enabled) {
      if (req.method.toUpperCase() === 'GET') {
        req.user = decodedUser;
        return next();
      }

      const csrfToken = (req.headers['x-csrf-token'] ||
        req.headers['csrf-token'] ||
        req.headers['X-CSRF-Token'] ||
        req.headers['CSRF-Token']) as string;

      const csrfTokenName =
        config.node_env === 'development' ? 'csrf_token' : '__Secure-csrf_token';

      const storedCsrfToken = req.cookies[csrfTokenName];

      if (!csrfToken || typeof csrfToken !== 'string') {
        console.error('CSRF validation failed - missing or invalid format in header');
        return res.status(403).json({
          success: false,
          message: 'Authentication failed',
          error: 'Missing or Invalid CSRF token format!',
        });
      }

      if (!storedCsrfToken) {
        console.error('CSRF validation failed - missing cookie');
        return res.status(403).json({
          success: false,
          message: 'Authentication failed',
          error: 'Missing CSRF cookie!',
        });
      }

      // Constant-time comparison, to prevent timing attacks.
      try {
        const tokenMatch = crypto.timingSafeEqual(
          Buffer.from(csrfToken, 'utf8'),
          Buffer.from(storedCsrfToken, 'utf8'),
        );
        if (!tokenMatch) {
          console.error('CSRF validation failed - token mismatch');
          return res.status(403).json({
            success: false,
            message: 'Authentication failed',
            error: 'CSRF token mismatch!',
          });
        }
      } catch (error) {
        console.error('CSRF validation error: ', error);
        return res.status(403).json({
          success: false,
          message: 'Authentication failed',
          error: 'Failed to verify CSRF token!',
        });
      }
    }

    req.user = decodedUser;

    next();
  } catch (error) {
    console.error('Authentication error: ', error);
    return res.status(403).json({
      success: false,
      message: 'Authentication Failed',
      error: 'Invalid Access token',
    });
  }
};
export default authorizeUser;
