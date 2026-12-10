# API Contracts: Direct Messages

**Feature**: `012-direct-messages`  
**Base Path**: `/api/messages`  
**Date**: 2026-12-10

---

## Global Conventions

1. **Authentication (`FR-035`)**: Every `/api/messages/*` endpoint runs `authorize_user` first (`401` on missing token, `403` on invalid/expired token or CSRF mismatch on mutating requests). Viewer identity is always derived from `req.user.id`, never from request parameters or body.
2. **Response Envelope (`FR-017`, Constitution Article V)**:
   - Success: `{ "success": true, "data": <payload> }`
   - Paginated Success: `{ "success": true, "data": <items[]>, "pagination": { "hasMore": boolean, "nextCursor"?: string, "previousCursor"?: string } }`
   - Error (`sendResponse.error` / `errorMiddleware`): `{ "success": false, "message": string, "status"?: number, "error"?: unknown }`
3. **Rate Limiting (`FR-015`, Constitution Article VI)**: `POST /api/messages/:recipientId` applies `contentCreationLimiter` (`25` req / `1` min per authenticated user; `429` + `Retry-After`).
4. **Idempotency (`FR-032`)**: `POST /api/messages/:recipientId` applies `idempotency` middleware (`Idempotency-Key: <UUID v4>` header). Replayed keys within 24h return the original cached non-5xx response.
5. **Express Route Ordering**: Static/specific routes (`/conversations`, `/conversations/:conversationKey`, `/requests`, `/requests/:userId/accept`, `/requests/:userId/decline`, `/blocks`, `/blocks/:userId`, `/media/:namespace/:filename`, `/read/:userId`) MUST be registered **before** parameterized `/:userId` and `/:messageId` routes.
6. **Out-of-Scope Endpoint (`FR-007`)**: `GET /api/messages/unread-count` (global unread total) is **intentionally excluded** in V1. Only per-conversation `unreadCount` values in inbox responses are supported.

---

## Shared TypeScript Contract Shapes (`server/src/types/message.ts`)

```typescript
export type TLinkPreview = {
  id: string;
  url: string;
  title: string | null;
  description: string | null;
  siteName: string | null;
  thumbnailUrl: string | null;
};

export type TMessage = {
  id: string;
  conversationKey: string;
  senderId: string | null;
  recipientId: string | null;
  content: string;
  imageUrl: string | null;
  linkPreview: TLinkPreview | null;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
};

export type TOtherParticipant = {
  userId: string | null;
  userName: string; // "[deleted user]" when userId === null
  firstName: string | null;
  lastName: string | null;
  picture: string | null;
  isDeleted: boolean;
};

export type TConversation = {
  conversationKey: string;
  inboxStatus: 'inbox' | 'request';
  otherParticipant: TOtherParticipant;
  lastMessage: {
    id: string;
    senderId: string | null;
    contentPreview: string; // truncated snippet (e.g. max 120 chars)
    hasImage: boolean;
    createdAt: string;
  };
  unreadCount: number;
};

export type TBlockEntry = {
  blockedUserId: string;
  userName: string;
  firstName: string | null;
  lastName: string | null;
  picture: string | null;
  createdAt: string;
};
```

---

## Endpoints

### 1. Send Direct Message (`FR-001`–`FR-004`, `FR-015`, `FR-021`–`FR-024`, `FR-032`, `FR-034`)

- **Route**: `POST /api/messages/:recipientId`
- **Middleware**: `authorize_user` → `contentCreationLimiter` → `idempotency` → `uploadDmImage` (multer `memoryStorage`, `5 MB` cap, field `image`, optional — also accepts `application/json`) → `validateSendMessage` → `validationMiddleware`
- **Params**: `recipientId` (UUID, required)
- **Body**:
  - `content` (string, required; trimmed before validation; `1 <= char_length <= 2000`)
  - `image` (optional single file in `multipart/form-data`, ≤ 5 MB, magic bytes `image/jpeg | image/png | image/webp`)
- **Success (`201 Created`)**:
  ```json
  {
    "success": true,
    "data": {
      "id": "uuid",
      "conversationKey": "uuidA:uuidB",
      "senderId": "uuid",
      "recipientId": "uuid",
      "content": "Check this out https://example.com",
      "imageUrl": "/api/messages/media/attachments/9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d.png",
      "linkPreview": null,
      "isRead": false,
      "readAt": null,
      "createdAt": "2026-12-10T00:00:00.000Z"
    }
  }
  ```
  *(Note: `linkPreview` is populated immediately on `link_previews` cache hit, or `null` while async unfurling runs.)*
- **Errors**:
  - `400`: Invalid `recipientId` UUID, invalid `Idempotency-Key`, invalid/mismatched image MIME magic bytes
  - `401`: Unauthenticated
  - `403`: Blocked in either direction (`"Unable to send message to this user"` — generic, leaks no block-list details)
  - `404`: Recipient user does not exist
  - `409`: Concurrent in-flight `Idempotency-Key`
  - `413`: Image exceeds 5 MB limit
  - `422`: Self-message (`senderId === recipientId`), empty/whitespace-only `content`, or `content.length > 2000` (enforced via `express-validator`/`AppError` pre-insert; any DB `23514` fallback is mapped cleanly without leaking constraint names)
  - `429`: `contentCreationLimiter` exceeded (includes `Retry-After`)

---

### 2. List Main Inbox Conversations (`FR-006`, `FR-007`, `FR-009`, `FR-014`, `FR-031`)

- **Route**: `GET /api/messages/conversations`
- **Middleware**: `authorize_user` → `paginationValidator` → `validationMiddleware`
- **Query**: `limit` (1–50, default 20), `cursor` (opaque base64url token), `direction` (`'next' | 'previous'`, default `'next'`)
- **Behavior**: Returns conversations where `inbox_status = 'inbox'` and `last_visible_message_id IS NOT NULL`, ordered by `(last_visible_message_at DESC, conversation_key DESC)`.
- **Success (`200 OK`)**: `IPaginatedResult<TConversation>`

---

### 3. List Message Requests Inbox (`FR-034`, `FR-007`, `FR-009`)

- **Route**: `GET /api/messages/requests`
- **Middleware**: `authorize_user` → `paginationValidator` → `validationMiddleware`
- **Query**: `limit` (1–50, default 20), `cursor`, `direction`
- **Behavior**: Returns conversations where `inbox_status = 'request'` and `last_visible_message_id IS NOT NULL`, ordered most-recent-first. Pending requests do NOT appear in `/conversations` and do NOT contribute to main-inbox unread counts.
- **Success (`200 OK`)**: `IPaginatedResult<TConversation>`

---

### 4. Accept / Decline Message Request (`FR-034`)

- **Accept**: `POST /api/messages/requests/:userId/accept`
  - **Middleware**: `authorize_user` → `validateUUID('userId', 'User ID')` → `validationMiddleware`
  - **Behavior**: Promotes `(viewer, conversation_key)` from `'request'` to `'inbox'`, marks incoming non-deleted unread messages as read (`is_read = TRUE`, `read_at = NOW()`), resets `unread_count = 0`.
  - **Success (`200 OK`)**: `{ "success": true, "data": { "conversationKey": "...", "inboxStatus": "inbox" } }`
  - **Errors**: `404` if no pending request exists for that user.

- **Decline**: `POST /api/messages/requests/:userId/decline`
  - **Middleware**: `authorize_user` → `validateUUID('userId', 'User ID')` → `validationMiddleware`
  - **Behavior**: Soft-deletes all incoming messages on the recipient's side (`deleted_by_recipient = TRUE`, preserving `is_read`), resets `unread_count = 0`, recomputes `last_visible_message_id` (`NULL` if no sent messages). Future non-blocked DMs from that sender still route to `'request'`.
  - **Success (`200 OK`)**: `{ "success": true, "data": { "conversationKey": "...", "declined": true } }`

---

### 5. View Conversation History (`FR-008`–`FR-011`, `FR-014`, `FR-029`, `FR-034`, `FR-035`)

- **By Peer User ID**: `GET /api/messages/:userId`
- **By Conversation Key** *(supports threads where peer account was deleted via `ON DELETE SET NULL`)*: `GET /api/messages/conversations/:conversationKey`
- **Middleware**: `authorize_user` → param validator (`validateUUID('userId', ...)` or `validateConversationKey`) → `paginationValidator` → `validationMiddleware`
- **Query**: `limit` (1–50, default 20), `cursor` (opaque base64url token), `direction` (`'next' | 'previous'`, default `'next'`)
- **Behavior**:
  - Returns messages visible to the authenticated user (excluding `deleted_by_sender` when `sender_id = viewer` and `deleted_by_recipient` when `recipient_id = viewer`), **ordered oldest-first** (`created_at ASC, message_id ASC`) for chat rendering (`FR-008`, `SC-003`), while `cursor` pages backwards into older history (`direction = 'next'`).
  - **Read-on-open (`FR-010`, `FR-011`, `FR-034`)**: When `inbox_status = 'inbox'` and `direction = 'next'` without an older `cursor` (initial conversation load), atomically marks incoming non-deleted unread messages as read and updates `conversation_user_state`. When `inbox_status = 'request'`, **never** marks messages read or sets `read_at`.
  - When `sender_id` or `recipient_id` is `NULL` (deleted account), the response carries `null` for that ID and conversation metadata shows `"[deleted user]"` (`FR-029`).
- **Success (`200 OK`)**: `IPaginatedResult<TMessage>`
- **Errors**: `400` invalid UUID/conversationKey, `401` unauthenticated, `403` if authenticated user is not a party to `:conversationKey`.

---

### 6. Mark Messages Read (`FR-010`, `FR-011`, `FR-031`)

- **Mark Conversation Read**: `PATCH /api/messages/read/:userId`
  - **Middleware**: `authorize_user` → `validateUUID('userId', 'User ID')` → `validationMiddleware`
  - **Behavior**: Marks all incoming non-deleted unread messages in that conversation as read (`inbox_status = 'inbox'` only; rejects/no-ops if pending `'request'` per `FR-011`). Idempotent.
  - **Success (`200 OK`)**: `{ "success": true, "data": { "markedCount": number, "readAt": string | null } }`

- **Mark Single Message Read**: `PATCH /api/messages/:messageId/read`
  - **Middleware**: `authorize_user` → `validateUUID('messageId', 'Message ID')` → `validationMiddleware`
  - **Behavior**: Authorizes `recipient_id === viewer` (`403` if viewer is sender or non-party, `404` if not found or deleted by recipient, `403` if conversation is still `'request'`). Marks read at most once (idempotent).
  - **Success (`200 OK`)**: `{ "success": true, "data": { "messageId": string, "isRead": true, "readAt": string } }`

---

### 7. Soft-Delete Message (`FR-012`, `FR-013`, `FR-014`)

- **Route**: `DELETE /api/messages/:messageId`
- **Middleware**: `authorize_user` → `validateUUID('messageId', 'Message ID')` → `validationMiddleware`
- **Behavior**: Verifies viewer is `sender_id` or `recipient_id` (`403` otherwise, `404` if message does not exist). Sets viewer's `deleted_by_sender` or `deleted_by_recipient` flag without altering `is_read`/`read_at`. Repeated calls by the same user are an idempotent no-op (`200 OK`). Updates `conversation_user_state` (`unread_count`, `last_visible_message_id`, `last_visible_message_at`).
- **Success (`200 OK`)**: `{ "success": true, "data": { "messageId": string, "deleted": true } }`

---

### 8. User Blocking (`FR-034`)

- **List Blocked Users**: `GET /api/messages/blocks`
  - **Middleware**: `authorize_user` → `paginationValidator` → `validationMiddleware`
  - **Success (`200 OK`)**: `IPaginatedResult<TBlockEntry>`
- **Block User**: `POST /api/messages/blocks/:userId`
  - **Middleware**: `authorize_user` → `validateUUID('userId', 'User ID')` → `validationMiddleware`
  - **Behavior**: Rejects self-block (`422`), verifies target user exists (`404`), inserts `(viewer, userId)` with `ON CONFLICT DO NOTHING` (idempotent). Preserves existing message history.
  - **Success (`200 OK`)**: `{ "success": true, "data": { "blockedUserId": string, "blocked": true } }`
- **Unblock User**: `DELETE /api/messages/blocks/:userId`
  - **Middleware**: `authorize_user` → `validateUUID('userId', 'User ID')` → `validationMiddleware`
  - **Behavior**: Deletes `(viewer, userId)` row (idempotent). Preserves prior history and request-inbox routing state.
  - **Success (`200 OK`)**: `{ "success": true, "data": { "blockedUserId": string, "blocked": false } }`

---

### 9. Media Retrieval (`FR-033`, `FR-022`, `FR-025`)

- **Route**: `GET /api/messages/media/:namespace/:filename`
- **Middleware**: `authorize_user` → `validateMediaParams` (`namespace` in `['attachments', 'previews']`, `filename` strictly `<uuidv4>.(jpg|png|webp)`) → `validationMiddleware`
- **Authorization**:
  - For `attachments`: verifies authenticated user is `sender_id` (with `deleted_by_sender = FALSE`) OR `recipient_id` (with `deleted_by_recipient = FALSE`) on a `messages` row referencing that `image_url` (`404` otherwise, avoiding leaking attachment existence).
  - For `previews`: requires authenticated user (`404` if file missing).
- **Headers**: `Content-Type` matching file extension, `Cache-Control: private, max-age=86400, immutable`, `X-Content-Type-Options: nosniff`.
