# Contract: Error Envelopes, Auth, RBAC & User Projections (`FR-015`, `FR-020`–`FR-023`, `FR-035`–`FR-037`)

**Spec**: [spec.md](../spec.md) | **Constitution**: v1.7.0 (Articles I, II, IV, V)

---

## 1. Unified Response Envelope (`FR-023`, `O3`, Article V)

- Every **success** response carries `success: true`.
- Every **error** response carries `success: false` and `message`.
- Producer-specific detail fields stay unchanged: `error` (`sendResponse.error` and `middlewares/auth.ts`), `status` (`middlewares/error.ts`), `errors` (`validationMiddleware`).

### All 8 `server/src/middlewares/auth.ts` Responses (adding `success: false`)

| Line | HTTP | `success` (new) | `message` (byte-identical) | `error` (byte-identical) |
|---|---|---|---|---|
| `:21` | `401` | `false` | `'Authentication Required'` | `'Access Token is missing!'` |
| `:31` | `403` | `false` | `'Authentication Failed'` | `'Invalid or Expired Access token'` |
| `:45` | `403` | `false` | `'Authentication Failed'` | `'Fingerprint Mismatch!'` |
| `:70` | `403` | `false` | `'Authentication failed'` | `'Missing or Invalid CSRF token format!'` |
| `:79` | `403` | `false` | `'Authentication failed'` | `'Missing CSRF cookie!'` |
| `:93` | `403` | `false` | `'Authentication failed'` | `'CSRF token mismatch!'` |
| `:100` | `403` | `false` | `'Authentication failed'` | `'Failed to verify CSRF token!'` |
| `:113` | `403` | `false` | `'Authentication Failed'` | `'Invalid Access token'` |

Additionally, a valid JWT payload lacking `decodedUser.id` is rejected with `403` `{ success: false, message: 'Authentication Failed', error: 'Invalid or Expired Access token' }`, guaranteeing `req.user.id` for all downstream handlers (`FR-031`).

### The 5 Refusals of `server/src/middlewares/auth/requirePermission.ts` (adding `success: false`)

| Line | HTTP | `success` (new) | `message` (byte-identical) | `error` (byte-identical) |
|---|---|---|---|---|
| `:16` | `401` | `false` | `'Authentication Required'` | `'Missing user context'` |
| `:25` | `403` | `false` | `'Forbidden'` | `'Insufficient permissions'` |
| `:30` | `403` | `false` | `'Forbidden'` | `'Insufficient permissions'` |
| `:44` | `403` | `false` | `'Forbidden'` | `'Insufficient permissions'` |
| `:49` | `403` | `false` | `'Forbidden'` | `'Insufficient permissions'` |

A failure of the middleware's own (the permission cache or the database throwing) is passed on to the error middleware, which classifies it as everywhere else: a pool checkout that timed out answers `503` with `Retry-After: 5`, anything else `500`, each in the envelope of that middleware (`success`, `status`, `message`). Until Step 8 Phase D the middleware answered `500 { success: false, message: 'Internal Server Error', error: 'Permission check failed' }` itself; that was the sixth row of this table. Changed on 2026-12-28 on Ahmad's answer through the question tool (`spec.md`, Clarifications, Session 2026-12-28 of Phase D).

### `server/src/utilities/auth-helpers.ts` Responses (adding `success: false` / `success: true`)

| Function & Line | HTTP | `success` (new) | Existing Fields (byte-identical) |
|---|---|---|---|
| `handleInvalidToken` (`:99`) | `401` / `403` | `false` | `message: \`Authentication failed: ${reason}!\``, `authenticated: false` |
| `sendAuthStatusResponse` (`:119`) | `401` | `false` | `message: \`Authentication failed: ${userData.error}\``, `authenticated: false` |
| `sendAuthStatusResponse` (`:132`) | `200` | `true` | `message`, `authenticated: true`, `user`, optional `csrf`, `fingerprint`, `expiresAt` |

**Client compatibility verified (`2026-12-25`)**: `client/src/api/ApiError.ts` and `client/src/services/authService.ts` match `error === 'CSRF token mismatch!'` and read `message`/`errors` only; `useSecureApi.ts` reads `success` only on `2xx` responses. Zero client changes required for the envelope. Corrected `2026-12-28`: one client change is required for a status. `client/src/api/axiosInstance.ts` read every `401` outside the refresh route as an expired session and reloaded the login page over the `401` of FR-022; it leaves `/auth/login` to the caller since. The same interceptor meets the `401` of a wrong `current_password` (FR-037) in Phase D.

---

## 2. Retryable Database & Pool-Timeout `503` Contract (`FR-010`, `FR-015`)

| Condition / SQLSTATE | `pgCode` in logs | HTTP | Headers | JSON Body |
|---|---|---|---|---|
| Deadlock detected (`40P01`) | `'40P01'` | `503` | `Retry-After: 5` | `{ success: false, status: 503, message: 'Service temporarily unavailable' }` |
| Serialization failure (`40001`) | `'40001'` | `503` | `Retry-After: 5` | `{ success: false, status: 503, message: 'Service temporarily unavailable' }` |
| Connection failure (`08006`) | `'08006'` | `503` | `Retry-After: 5` | `{ success: false, status: 503, message: 'Service temporarily unavailable' }` |
| Statement timeout (`57014`) | `'57014'` | `503` | `Retry-After: 5` | `{ success: false, status: 503, message: 'Request timed out' }` |
| Too many connections (`53300`) | `'53300'` | `503` | `Retry-After: 5` | `{ success: false, status: 503, message: 'Service temporarily unavailable' }` |
| Pool connect timeout (`timeout exceeded when trying to connect` / `Connection terminated due to connection timeout`) | `'POOL_TIMEOUT'` | `503` | `Retry-After: 5` | `{ success: false, status: 503, message: 'Service temporarily unavailable' }` |

No SQL text, table name, column name, constraint name, or filesystem path appears in any response body (Article IV).

---

## 3. Error Status Parity Matrix (`FR-021`, `FR-022`)

| Route / Model Method | Condition | Pre-015 | Spec 015 | Body (`message`) |
|---|---|---|---|---|
| `GET /api/posts/:post_id` (`PostModel.fetchPostById`) | Missing post | `500` | `404` | `'Post not found'` |
| `PUT /api/posts/update/:post_id` (`PostModel.update`) | Missing post | `500` | `404` | `'Post not found'` |
| `DELETE /api/posts/delete/:post_id` (`PostModel.delete`) | Missing post | `500` | `404` | `'Post not found'` |
| `POST /api/bookmarks/:post_id` (`BookmarkModel.toggle`) | Missing post | `500` | `404` | `'Post not found'` |
| `POST /api/posts/like/:post_id` (`LikeModel.like`) | Missing post | `500` | `404` | `'Post not found'` |
| `PUT /api/comments/update/:comment_id` (`CommentModel.update`) | Missing comment | `500` | `404` | `'Comment not found'` |
| `PUT /api/comments/update/:comment_id` (`CommentModel.update`) | Non-owner | `500` | `403` | `'You are not authorized to modify this comment'` |
| `DELETE /api/comments/delete/:comment_id` (`CommentModel.delete`) | Missing comment | `500` | `404` | `'Comment not found'` |
| `DELETE /api/comments/delete/:comment_id` (`CommentModel.delete`) | Non-owner | `500` | `403` | `'You are not authorized to modify this comment'` |
| `PUT/DELETE /api/roles/:id` (`RoleModel.getById`/`update`/`delete`, `getById` model layer) | Missing role | `500` | `404` | `'Role not found'` |
| `DELETE /api/roles/:id` (`RoleModel.delete`) | Built-in system role | `500`/`403` | `403` | `'Cannot delete system-defined role'` |
| `POST /api/roles` (`RoleModel.create`) | Duplicate role name | `409` (str match) | `409` (`23505`) | `'A role with this name already exists'` |
| `POST /api/roles/:userId/assign` (`RoleModel.assignRole`) | Missing user or role | `400`/`500` | `404` | `'User not found'` / `'Role not found'` |
| `POST /api/roles/:userId/assign` (`RoleModel.assignRole`) | Duplicate assignment | `409` (str match) | `409` | `'User already has this role'` |
| `POST /api/roles/:userId/revoke` (`RoleModel.revokeRole`) | Missing role or assignment | `500` | `404` | `'Role not found'` / `'Role assignment not found'` |
| `POST /api/auth/login` (`loginValidation` + `AuthModel.login`) | Unknown email | `400` (discloses) | `401` | `'Invalid email or password'` (runs dummy bcrypt check) |
| `POST /api/auth/login` (`loginValidation` + `AuthModel.login`) | Wrong password | `400` (discloses) | `401` | `'Invalid email or password'` (byte-identical to unknown email) |
| `POST /api/auth/login` (`AuthModel.login`) | Banned + wrong password | `400` | `401` | `'Invalid email or password'` |
| `POST /api/auth/login` (`AuthModel.login`) | Banned + valid password | `500` | `403` | `'Account is suspended'` |

Malformed email or password shorter than 6 characters on `POST /api/auth/login` continues returning `400` from `loginValidation` before any lookup. Passwords longer than 64 characters are NOT rejected on login (`FR-035`).

---

## 4. Last Active `super_admin` Preservation (`FR-020`)

All 4 paths serialize on `pg_advisory_xact_lock(hashtext('post_it:super_admin_guard'))` inside the caller's single transaction connection. Active holder = holds `super_admin` AND does NOT hold `banned`.

| Path | Condition | HTTP | Body / Outcome |
|---|---|---|---|
| `POST /api/roles/:userId/revoke` (self or other) | Target is active `super_admin` & `otherActiveCount === 0` | `403` | `{ success: false, status: 403, message: 'Cannot remove or suspend the last active super_admin' }` |
| `POST /api/roles/:userId/revoke` (self or other) | `otherActiveCount >= 1` (or target is already `banned`) | `200` | Revocation succeeds |
| `DELETE /api/users/delete/:user_id` | Target is active `super_admin` & `otherActiveCount === 0` | `403` | `{ success: false, status: 403, message: 'Cannot remove or suspend the last active super_admin' }` |
| `DELETE /api/users/delete/:user_id` | `otherActiveCount >= 1` | `200` | Account hard-deleted |
| `POST /api/roles/:userId/assign` (`role = 'banned'`) | Missing target user or role | `404` | `'User not found'` / `'Role not found'` |
| `POST /api/roles/:userId/assign` (`role = 'banned'`) | Target already holds `banned` | `409` | `'User already has this role'` (checked before last-admin guard) |
| `POST /api/roles/:userId/assign` (`role = 'banned'`) | Target holds `super_admin` & `otherActiveCount === 0` | `403` | `'Cannot remove or suspend the last active super_admin'` |
| `POST /api/roles/:userId/assign` (`role = 'banned'`) | Target holds `super_admin` & `otherActiveCount >= 1` | `200` | Ban assignment succeeds |

---

## 5. Area 6: Registration, User Projections & Credential Changes (`FR-035`–`FR-037`)

### `POST /api/auth/register` (`FR-035`)

| Field | Rules | Escaping |
|---|---|---|
| `user_name` | trimmed string, length `6..30`, `/^[a-zA-Z0-9_-]+$/`, unique | **None** (no HTML entity escaping) |
| `first_name` | trimmed string, length `3..50` | **None** (`O'Brien`, `Tom & Jerry` stored verbatim) |
| `last_name` | trimmed string, length `3..50` | **None** |
| `email` | valid email, `normalizeEmail()`, unique | unchanged |
| `password` | string, length `6..64` | hashed with `bcryptjs` + pepper |

### User Response Projections (`FR-036`)

| Endpoint | `password` | `email` | Other Fields |
|---|---|---|---|
| `GET /api/users` | **Omitted** | **Omitted** | Unchanged (`TPublicUser`) |
| `GET /api/users/:user_name` | **Omitted** | **Omitted** | Unchanged (`TPublicUser`) |
| `PUT /api/users/update/:user_id` | **Omitted** | Included (caller's own row) | Unchanged (`TSafeUser`) |
| `POST /api/auth/register` | **Omitted** | Included | Unchanged explicit DTO |
| `POST /api/auth/login` | **Omitted** | Included | Unchanged explicit DTO |
| Nested user objects in posts/comments/shares/DMs | **Omitted** | **Omitted** | Unchanged |

### `PUT /api/users/update/:user_id` Credential Change Matrix (`FR-037`)

Evaluated inside `UserModel.update`'s single transaction after `SELECT email, password FROM users WHERE user_id = $1 FOR UPDATE`:

| Request Payload | `current_password` | HTTP | Outcome |
|---|---|---|---|
| Changes `password` | omitted, `""`, or non-string | `400` | `'Current password is required to change email or password'`; DB unchanged |
| Changes `email` (differs from stored) | omitted, `""`, or non-string | `400` | `'Current password is required to change email or password'`; DB unchanged |
| Changes `password` or `email` | non-empty string, wrong hash | `401` | `'Current password is incorrect'`; DB unchanged |
| Changes `password` or `email` | matches stored hash | `200` | Update applied; returns `TSafeUser` (no `password`) |
| Sends `email` equal to stored email (no `password`) | omitted | `200` | Update applied; no `current_password` required |
| Non-credential fields only (`bio`, `first_name`, etc.) | omitted | `200` | Update applied; no `current_password` required |
