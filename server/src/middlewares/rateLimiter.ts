import { NextFunction, Request, RequestHandler, Response } from 'express';
import rateLimit from 'express-rate-limit';
import type { Options } from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';
import { createHash } from 'node:crypto';
import config from '../configs/config.js';
import redisClient from '../database/redis.js';
import { sendResponse } from '../utilities/response.js';
import { ICustomRequest } from '../interfaces/ICustomRequest.js';

// ───── RATE LIMIT HELPERS ──────────────────────────────

// If Redis is down, the command is queued but our timeout will trigger first.
const safeSendCommand = async (...args: string[]) => {
  const timeoutPromise = new Promise((_, reject) =>
    setTimeout(() => reject(new Error('Redis command timeout')), 200),
  );

  return Promise.race([
    // @ts-expect-error - ioredis and rate-limit-redis type mismatch
    redisClient.call(...args),
    timeoutPromise,
  ]).catch((err) => {
    console.warn(`[SECURITY_FAILOPEN] Redis store failure for rate limiter: ${err.message}`);
    throw err;
  });
};

// One JSON line, as OR-002 asks: the log of every 429 is structured and names the source IP,
// the endpoint and the limiter that refused.
const limitHandler = (req: Request, res: Response) => {
  let type = 'GLOBAL_LIMIT';
  if (req.path.includes('/login')) type = 'LOGIN_LIMIT';
  else if (req.path.includes('/register')) type = 'REGISTER_LIMIT';
  else if (req.path.includes('/refresh-token')) type = 'REFRESH_LIMIT';

  console.warn(
    JSON.stringify({
      level: 'warn',
      message: 'Rate limit exceeded',
      type: type,
      ip: req.ip,
      userId: (req as ICustomRequest).user?.id || 'anonymous',
      path: req.path,
    }),
  );

  return sendResponse.error(res, 'Too many requests, please try again later.', 429, {
    code: 'RATE_LIMIT_EXCEEDED',
    retry_after: res.getHeader('Retry-After'),
  });
};

// ───── LIMITER FACTORY ──────────────────────────────

/**
 * FR-029: under test every limiter lets a request through unchanged. The options are built inside the factory,
 * because express-rate-limit initialises the store when a limiter is created, and no store may be built over the
 * fake of the suite.
 */
export const createRateLimiter = (buildOptions: () => Partial<Options>): RequestHandler =>
  config.node_env === 'test'
    ? (_req: Request, _res: Response, next: NextFunction) => {
        next();
      }
    : rateLimit(buildOptions());

// ───── GLOBAL LIMITER ──────────────────────────────

export const globalLimiter = createRateLimiter(() => ({
  windowMs: config.rate_limit_global_window_ms,
  max: config.rate_limit_global_max_requests,
  standardHeaders: true,
  legacyHeaders: false,
  passOnStoreError: true,
  store: new RedisStore({
    // @ts-expect-error - ioredis and rate-limit-redis type mismatch
    sendCommand: safeSendCommand,
    prefix: 'rl:global:',
  }),
  handler: limitHandler,
}));

// ───── LOGIN LIMITER ──────────────────────────────

/** Keyed by IP. */
export const loginLimiter = createRateLimiter(() => ({
  windowMs: config.rate_limit_auth_window_ms,
  max: config.rate_limit_auth_max_requests,
  standardHeaders: true,
  legacyHeaders: false,
  passOnStoreError: true,
  store: new RedisStore({
    // @ts-expect-error - ioredis and rate-limit-redis type mismatch
    sendCommand: safeSendCommand,
    prefix: 'rl:auth:login:',
  }),
  handler: limitHandler,
}));

// ───── REGISTER LIMITER ──────────────────────────────

/** Keyed by IP, and counted apart from the login limiter. */
export const registerLimiter = createRateLimiter(() => ({
  windowMs: config.rate_limit_auth_window_ms,
  max: config.rate_limit_auth_max_requests,
  standardHeaders: true,
  legacyHeaders: false,
  passOnStoreError: true,
  store: new RedisStore({
    // @ts-expect-error - ioredis and rate-limit-redis type mismatch
    sendCommand: safeSendCommand,
    prefix: 'rl:auth:register:',
  }),
  handler: limitHandler,
}));

// ───── REFRESH LIMITER ──────────────────────────────

/** Runs before the auth middleware (FR-010). */
export const refreshLimiter = createRateLimiter(() => ({
  windowMs: config.rate_limit_refresh_window_ms,
  max: config.rate_limit_refresh_max_requests,
  standardHeaders: true,
  legacyHeaders: false,
  passOnStoreError: true,
  validate: { keyGeneratorIpFallback: false },
  keyGenerator: (req: Request) => {
    const cookieValue = req.cookies?.refresh_token;
    if (cookieValue) {
      return createHash('sha256').update(cookieValue).digest('hex').slice(0, 16);
    }
    return req.ip || 'anonymous';
  },
  store: new RedisStore({
    // @ts-expect-error - ioredis and rate-limit-redis type mismatch
    sendCommand: safeSendCommand,
    prefix: 'rl:refresh:',
  }),
  handler: limitHandler,
}));

// ───── CONTENT CREATION LIMITER ──────────────────────────────

/** Logs a structured warning and answers 429 when a user exceeds content creation limits. */
export const contentLimitHandler = (req: Request, res: Response) => {
  const customReq = req as ICustomRequest;
  console.warn(
    JSON.stringify({
      level: 'warn',
      message: 'Content creation rate limit exceeded',
      type: 'CONTENT_LIMIT',
      ip: req.ip,
      userId: customReq.user?.id || 'anonymous',
      path: req.path,
    }),
  );

  return sendResponse.error(
    res,
    'Content creation limit exceeded. Please wait before posting again.',
    429,
    {
      code: 'CONTENT_LIMIT_EXCEEDED',
      retry_after: res.getHeader('Retry-After'),
    },
  );
};

export const contentCreationLimiter = createRateLimiter(() => ({
  windowMs: config.rate_limit_content_window_ms,
  max: config.rate_limit_content_max_requests,
  standardHeaders: true,
  legacyHeaders: false,
  passOnStoreError: true,
  validate: { keyGeneratorIpFallback: false },
  keyGenerator: (req: Request) => {
    const customReq = req as ICustomRequest;
    return customReq.user?.id || req.ip || 'anonymous';
  },
  store: new RedisStore({
    // @ts-expect-error - ioredis and rate-limit-redis type mismatch
    sendCommand: safeSendCommand,
    prefix: 'rl:content:',
  }),
  handler: contentLimitHandler,
}));

// ───── UPLOAD LIMITER ──────────────────────────────

/** Logs a structured warning and answers 429 when a user exceeds the upload limit. */
export const uploadLimitHandler = (req: Request, res: Response) => {
  const customReq = req as ICustomRequest;
  console.warn(
    JSON.stringify({
      level: 'warn',
      message: 'Upload rate limit exceeded',
      type: 'UPLOAD_LIMIT',
      ip: req.ip,
      userId: customReq.user?.id || 'anonymous',
      path: req.path,
    }),
  );

  return sendResponse.error(
    res,
    'Upload limit exceeded. Please wait before uploading again.',
    429,
    {
      code: 'UPLOAD_LIMIT_EXCEEDED',
      retry_after: res.getHeader('Retry-After'),
    },
  );
};

/**
 * Keyed by user, so it must be mounted after `authorizeUser`. A file costs up to 5 MB, so the tier is tighter
 * than the one for posts and comments.
 */
export const uploadLimiter = createRateLimiter(() => ({
  windowMs: config.rate_limit_upload_window_ms,
  max: config.rate_limit_upload_max_requests,
  standardHeaders: true,
  legacyHeaders: false,
  passOnStoreError: true,
  validate: { keyGeneratorIpFallback: false },
  keyGenerator: (req: Request) => {
    const customReq = req as ICustomRequest;
    return customReq.user?.id || req.ip || 'anonymous';
  },
  store: new RedisStore({
    // @ts-expect-error - ioredis and rate-limit-redis type mismatch
    sendCommand: safeSendCommand,
    prefix: 'rl:upload:',
  }),
  handler: uploadLimitHandler,
}));

// ───── TAG SEARCH LIMITER ──────────────────────────────

/** Keyed by IP. */
export const tagSearchLimiter = createRateLimiter(() => ({
  windowMs: config.rate_limit_tag_search_window_ms,
  max: config.rate_limit_tag_search_max,
  standardHeaders: true,
  legacyHeaders: false,
  passOnStoreError: true,
  store: new RedisStore({
    // @ts-expect-error - ioredis and rate-limit-redis type mismatch
    sendCommand: safeSendCommand,
    prefix: 'rl:tag-search:',
  }),
  handler: limitHandler,
}));
