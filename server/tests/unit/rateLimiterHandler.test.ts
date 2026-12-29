import type { Request, Response } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ICustomRequest } from '../../src/interfaces/ICustomRequest.js';
import { contentLimitHandler, uploadLimitHandler } from '../../src/middlewares/rateLimiter.js';

// ───── RATE LIMIT HANDLERS ──────────────────────────────

const createStubResponse = (): {
  res: Response;
  status: ReturnType<typeof vi.fn>;
  json: ReturnType<typeof vi.fn>;
} => {
  const json = vi.fn();
  const status = vi.fn().mockReturnValue({ json });
  const getHeader = vi.fn().mockReturnValue('60');
  const res = { status, getHeader } as unknown as Response;
  return { res, status, json };
};

describe('contentLimitHandler', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('logs a single structured JSON line and answers 429 with CONTENT_LIMIT_EXCEEDED', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const req = {
      ip: '127.0.0.1',
      path: '/api/posts/create',
      user: { id: 'user-42' },
    } as unknown as ICustomRequest;
    const { res, status, json } = createStubResponse();

    contentLimitHandler(req as Request, res);

    expect(warnSpy).toHaveBeenCalledTimes(1);
    const logged = JSON.parse(String(warnSpy.mock.calls[0]?.[0])) as Record<string, unknown>;
    expect(logged).toEqual({
      level: 'warn',
      message: 'Content creation rate limit exceeded',
      type: 'CONTENT_LIMIT',
      ip: '127.0.0.1',
      userId: 'user-42',
      path: '/api/posts/create',
    });

    expect(status).toHaveBeenCalledWith(429);
    expect(json).toHaveBeenCalledWith({
      success: false,
      message: 'Content creation limit exceeded. Please wait before posting again.',
      error: {
        code: 'CONTENT_LIMIT_EXCEEDED',
        retry_after: '60',
      },
    });
  });

  it('logs userId as anonymous when req.user is absent', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const req = {
      ip: '10.0.0.2',
      path: '/api/comments',
    } as unknown as Request;
    const { res } = createStubResponse();

    contentLimitHandler(req, res);

    expect(warnSpy).toHaveBeenCalledTimes(1);
    const logged = JSON.parse(String(warnSpy.mock.calls[0]?.[0])) as Record<string, unknown>;
    expect(logged.userId).toBe('anonymous');
  });
});

describe('uploadLimitHandler', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('logs a single structured JSON line and answers 429 with UPLOAD_LIMIT_EXCEEDED', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const req = {
      ip: '127.0.0.1',
      path: '/api/upload',
      user: { id: 'user-42' },
    } as unknown as ICustomRequest;
    const { res, status, json } = createStubResponse();

    uploadLimitHandler(req as Request, res);

    expect(warnSpy).toHaveBeenCalledTimes(1);
    const logged = JSON.parse(String(warnSpy.mock.calls[0]?.[0])) as Record<string, unknown>;
    expect(logged).toEqual({
      level: 'warn',
      message: 'Upload rate limit exceeded',
      type: 'UPLOAD_LIMIT',
      ip: '127.0.0.1',
      userId: 'user-42',
      path: '/api/upload',
    });

    expect(status).toHaveBeenCalledWith(429);
    expect(json).toHaveBeenCalledWith({
      success: false,
      message: 'Upload limit exceeded. Please wait before uploading again.',
      error: {
        code: 'UPLOAD_LIMIT_EXCEEDED',
        retry_after: '60',
      },
    });
  });

  it('logs userId as anonymous when req.user is absent', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const req = {
      ip: '10.0.0.2',
      path: '/api/upload',
    } as unknown as Request;
    const { res } = createStubResponse();

    uploadLimitHandler(req as Request, res);

    expect(warnSpy).toHaveBeenCalledTimes(1);
    const logged = JSON.parse(String(warnSpy.mock.calls[0]?.[0])) as Record<string, unknown>;
    expect(logged.userId).toBe('anonymous');
  });
});
