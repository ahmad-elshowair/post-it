import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import app from '../../src/app.js';
import authorizeUser from '../../src/middlewares/auth.js';
import { useTestDatabase } from '../helpers/db.js';

// ───── EVERY AUTHENTICATED ROUTE WITHOUT CREDENTIALS ──────────────────────────────

useTestDatabase();

// Pinned on purpose. A route that loses the authentication middleware, and a route nobody has classified yet,
// both fail the first case below until this list is changed by hand.
const AUTHENTICATED_ROUTES = [
  'delete /api/comments/delete/:comment_id',
  'delete /api/follows/unfollow',
  'delete /api/messages/:messageId',
  'delete /api/messages/blocks/:userId',
  'delete /api/posts/delete/:post_id',
  'delete /api/roles/:id',
  'delete /api/shares/:post_id',
  'delete /api/users/delete/:user_id',
  'get /api/audit',
  'get /api/auth/is-authenticated',
  'get /api/bookmarks',
  'get /api/bookmarks/is-bookmarked/:post_id',
  'get /api/comments/:comment_id/replies',
  'get /api/follows/followers',
  'get /api/follows/followings',
  'get /api/follows/is-followed/:followed_id',
  'get /api/follows/num-followers',
  'get /api/follows/num-followings',
  'get /api/messages/:userId',
  'get /api/messages/blocks',
  'get /api/messages/conversations',
  'get /api/messages/conversations/:conversationKey',
  'get /api/messages/media/:namespace/:filename',
  'get /api/messages/requests',
  'get /api/posts/:post_id',
  'get /api/posts/:post_id/comments',
  'get /api/posts/all',
  'get /api/posts/feed',
  'get /api/posts/is-liked/:post_id',
  'get /api/posts/user/:user_id',
  'get /api/reports',
  'get /api/reports/stats',
  'get /api/roles',
  'get /api/roles/permissions',
  'get /api/search',
  'get /api/shares/is-shared/:post_id',
  'get /api/shares/post/:post_id',
  'get /api/users',
  'get /api/users/:user_name',
  'get /api/users/friends/:user_id',
  'get /api/users/unknowns',
  'patch /api/messages/:messageId/read',
  'patch /api/messages/read/:userId',
  'patch /api/reports/:id/dismiss',
  'patch /api/reports/:id/resolve',
  'post /api/auth/logout',
  'post /api/bookmarks/:post_id',
  'post /api/comments/create',
  'post /api/follows/follow',
  'post /api/messages/:recipientId',
  'post /api/messages/blocks/:userId',
  'post /api/messages/requests/:userId/accept',
  'post /api/messages/requests/:userId/decline',
  'post /api/posts/create',
  'post /api/posts/like/:post_id',
  'post /api/reports',
  'post /api/roles',
  'post /api/roles/:userId/assign',
  'post /api/roles/:userId/revoke',
  'post /api/shares/:post_id',
  'post /api/upload',
  'put /api/comments/update/:comment_id',
  'put /api/posts/update/:post_id',
  'put /api/roles/:id',
  'put /api/users/update/:user_id',
];

const PUBLIC_ROUTES = [
  'get ',
  'get /api/tags/:name/posts',
  'get /api/tags/search',
  'get /api/tags/trending',
  'post /api/auth/login',
  'post /api/auth/refresh-token',
  'post /api/auth/register',
];

type TStackLayer = {
  handle: ((...args: never[]) => unknown) & { stack?: TStackLayer[] };
  regexp: { source: string };
  route?: { path: string; methods: Record<string, boolean>; stack: TStackLayer[] };
};

// Express keeps a mounted router's path as a regexp only (`^\/api\/?(?=\/|$)`), never as the string.
const mountPathOf = (layer: TStackLayer): string =>
  layer.regexp.source
    .replace(/^\^/, '')
    .replace(/\(\?=\\\/\|\$\)$/, '')
    .replace(/\\\/\?$/, '')
    .replace(/\\\//g, '/');

/** Every route of the application as `method path`, by whether its chain carries the authentication middleware. */
const routesOf = (
  stack: TStackLayer[],
  prefix = '',
): { authenticated: string[]; public: string[] } => {
  const found = { authenticated: [] as string[], public: [] as string[] };
  for (const layer of stack) {
    if (layer.route) {
      const path = layer.route.path === '/' ? prefix : `${prefix}${layer.route.path}`;
      for (const method of Object.keys(layer.route.methods)) {
        const behind = layer.route.stack.some((step) => step.handle === authorizeUser);
        found[behind ? 'authenticated' : 'public'].push(`${method} ${path}`);
      }
    } else if (layer.handle.stack) {
      const inner = routesOf(layer.handle.stack, `${prefix}${mountPathOf(layer)}`);
      found.authenticated.push(...inner.authenticated);
      found.public.push(...inner.public);
    }
  }
  return found;
};

const UNAUTHENTICATED = {
  success: false,
  message: 'Authentication Required',
  error: 'Access Token is missing!',
};

describe('every route behind the authentication middleware', () => {
  it('is one of the routes classified here, authenticated or public, and no other', () => {
    const application = app as unknown as { _router: { stack: TStackLayer[] } };
    const found = routesOf(application._router.stack);

    expect([...found.authenticated].sort()).toEqual(AUTHENTICATED_ROUTES);
    expect([...found.public].sort()).toEqual(PUBLIC_ROUTES);
  });

  // The identity a handler reads is set by the middleware, never by a guard of the handler's own.
  it.each(AUTHENTICATED_ROUTES)('%s answers 401 before any handler runs', async (route) => {
    const [method, path] = route.split(' ') as [string, string];
    const probe = request(app)[method as 'get'](path.replace(/:[^/]+/g, () => randomUUID()));
    const response = await (method === 'get' ? probe : probe.send({}));

    expect(response.status).toBe(401);
    expect(response.body).toEqual(UNAUTHENTICATED);
  });
});
