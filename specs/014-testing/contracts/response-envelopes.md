# Contracts: Response Envelopes Asserted by the API Tests

**Feature**: 014-testing | **Date**: 2026-12-12 | **Spec**: [spec.md](../spec.md)

The API tests assert two things on every response: the HTTP status and the shape of the body (FR-027). This document fixes what those are. It describes the responses the server gives today; it changes nothing except the rows marked **new in 014**.

## 1. Rules the assertions follow

- **Required fields, each with its type.** The shape of a body is the fields its outcome must contain, and a test asserts each of them with its type: `success` is `true`, `data` is an object or an array, an id is a string. It never asserts that a field is absent, because error bodies differ by producer today (O3), and asserting an absence would break when they are unified. `success` is asserted only where the producer emits it: the authentication middleware's body has none.
- **The implementation is followed.** Where a documented contract disagrees with the implemented response, tests follow the implementation (O4): the is-shared endpoint returns `isShared`, and the pagination fields are `hasMore`, `nextCursor` and `previousCursor`.
- **No stack trace.** The error middleware adds `stack` only when `node_env` is `development`. The suite runs with `test`, so no asserted body carries one.
- **No database detail.** No body of an error carries a constraint, table, column or SQL text (US4 scenario 9).

## 2. Envelopes by producer

| Producer | Where | Status | Body |
|---|---|---|---|
| Success | `src/utilities/response.ts:4-20` | per endpoint | `{ success: true, data }`. When the payload holds both `data` and `pagination`, the body is `{ success: true, data: <items>, pagination: { hasMore, nextCursor?, previousCursor? } }` |
| Controller error | `src/utilities/response.ts:21-32` | per call | `{ success: false, message, error? }` |
| Validation | `src/middlewares/validation.ts:7-11` | 400 | `{ success: false, message: 'validation error', errors: [...] }`; each error has `msg`, `path` and `location` |
| Message-send validation | `src/middlewares/validations/messages.ts:37-55` | 400 for a `params` error, 422 for a `body` error | `{ success: false, message: 'validation error', errors: [...] }` |
| Authentication | `src/middlewares/auth.ts:22-25`, `:34-37`, `:82-115` | 401 or 403 | `{ message, error }`, with no `success` field (O3) |
| Error middleware, any branch | `src/middlewares/error.ts:27-32`, `:62-67`, `:86-91` | per error | `{ success: false, status, message }` |
| Idempotency | `src/middlewares/idempotency.ts:40-45`, `:93-97` | 400 or 409 | `{ success: false, status, message }` |
| Upload size | `src/routes/apis/message.routes.ts:35-37` | 413 | `{ success: false, message }`, the message names the size limit |
| No route | `src/index.ts:108-110` | 404 | the string `'YOU HAVE GOT LOST !'` |

## 3. Shares (`/api/shares`)

Middlewares in order are in `src/routes/apis/shares.routes.ts:13-47`. The validation rules are in `src/middlewares/validations/shares.ts:4-32`.

| Request | Status | Body the test asserts |
|---|---|---|
| `POST /api/shares/:post_id`, another user's post, first time | 200 | `{ success: true, data: { share_id, user_id, original_post_id, commentary, created_at } }` |
| `POST /api/shares/:post_id`, the same user and post again | 200 | `{ success: true, data: { action: 'already_shared' } }`; one share row exists and the share count did not change |
| `POST /api/shares/:post_id`, the user's own post | 422 | `{ success: false, status: 422, message: 'Users cannot share their own posts' }` |
| `POST /api/shares/:post_id`, a post that does not exist | 404 | `{ success: false, status: 404, message: 'Post not found' }` |
| `POST /api/shares/:post_id`, commentary over 280 characters | 400 | validation envelope; one error has `path` `commentary`; no share was written |
| `POST /api/shares/:post_id`, an id that is not a UUID, or a commentary that is not a string | 400 | validation envelope; no share was written |
| `POST /api/shares/:post_id`, commentary blank or spaces only | 200 | success envelope; the stored `commentary` is `null` |
| `POST /api/shares/:post_id`, no credentials | 401 | `{ message, error }` |
| `POST /api/shares/:post_id`, credentials but no CSRF header | 403 | `{ message, error }` |
| `DELETE /api/shares/:post_id`, shared or not | 200 | `{ success: true, data: { action: 'unshared' } }` |
| `GET /api/shares/post/:post_id` | 200 | `{ success: true, data: [...], pagination }`; each item has `share_id`, `user_id`, `user_name`, `shared_at`; newest first |
| `GET /api/shares/is-shared/:post_id` | 200 | `{ success: true, data: { isShared: boolean } }` |

## 4. Feed endpoints: the one behavior change (**new in 014**, FR-043c)

Both routes are in `src/routes/apis/posts.routes.ts:82-97`.

| Request | Status before | Status now | Body the test asserts |
|---|---|---|---|
| `GET /api/posts/feed?cursor=<no separator>` | 200, page one | **400** | validation envelope; one error has `path` `cursor`; no query ran |
| `GET /api/posts/feed?cursor=<timestamp not a date>` | 500 | **400** | same |
| `GET /api/posts/feed` with no cursor, or `?cursor=` | 200 | 200 | `{ success: true, data: [...], pagination }`, the first page |
| `GET /api/posts/feed?cursor=<a cursor the API issued>` | 200 | 200 | the page after that cursor |
| `GET /api/posts/user/:user_id?cursor=<either malformed shape>` | 200 or 500 | **400** | validation envelope |
| `GET /api/posts/user/:user_id` with no cursor, an empty cursor or a valid one | 200 | 200 | the expected page |

## 5. Direct Messages (`/api/messages`)

Routes and their middlewares are in `src/routes/apis/message.routes.ts:51-166`; the handlers in `src/controllers/message.controller.ts`.

| Request | Status | Body the test asserts |
|---|---|---|
| `POST /api/messages/:recipientId`, text | 201 | `{ success: true, data: TMessage }`; `data.id`, `data.conversationKey`, `data.senderId`, `data.recipientId`, `data.content` are present |
| `POST /api/messages/:recipientId`, with a valid image | 201 | success envelope; `data.imageUrl` is `/api/messages/media/attachments/<filename>` |
| `POST /api/messages/:recipientId`, content empty, spaces only, or 2001 characters | 422 | message-send validation envelope; nothing stored |
| `POST /api/messages/:recipientId`, recipient is the sender | 422 | error-middleware envelope `{ success: false, status: 422, message }`; nothing stored |
| `POST /api/messages/:recipientId`, recipient id is not a UUID | 400 | message-send validation envelope |
| `POST /api/messages/:recipientId`, recipient does not exist | 404 | error-middleware envelope |
| `POST /api/messages/:recipientId`, no credentials | 401 | authentication envelope |
| `POST /api/messages/:recipientId`, a block exists in either direction | 403 | error-middleware envelope; the message does not name the block or the blocker; nothing stored |
| `POST /api/messages/:recipientId`, image over 5 MB | 413 | `{ success: false, message: 'Image exceeds 5MB size limit' }`; nothing stored and nothing written to disk |
| `POST /api/messages/:recipientId`, a non-image named as one | 400 | `{ success: false, message: 'Invalid image format. Only JPEG, PNG, and WebP are allowed' }`; nothing stored and nothing written to disk |
| `GET /api/messages/conversations`, `/requests`, `/conversations/:conversationKey`, `/:userId`, `/blocks` | 200 | `{ success: true, data: [...], pagination }` |
| the same, with a malformed `cursor` | 400 | error-middleware envelope; `message` is `'Invalid pagination cursor'` |
| `PATCH /api/messages/read/:userId` and `PATCH /api/messages/:messageId/read` | 200 | success envelope with `readAt` |
| either, by the sender, a non-party, or on a pending request | 403 | error-middleware envelope; nothing changed |
| `DELETE /api/messages/:messageId`, once and again | 200 | success envelope with `deleted: true`; the second call changes nothing |
| `DELETE /api/messages/:messageId`, by a non-party | 403 | error-middleware envelope |
| `DELETE /api/messages/:messageId`, message does not exist | 404 | error-middleware envelope |
| `POST /api/messages/requests/:userId/accept` and `/decline` | 200 | success envelope |
| the same, when no request is pending | 404 | error-middleware envelope |
| `POST /api/messages/blocks/:userId`, once and again | 200 | success envelope with `blocked: true`; the second call adds no row |
| `DELETE /api/messages/blocks/:userId` | 200 | success envelope with `blocked: false` |
| `POST /api/messages/blocks/:userId`, self | 422 | error-middleware envelope |
| `POST /api/messages/blocks/:userId`, unknown user | 404 | error-middleware envelope |
| `GET /api/messages/media/attachments/:filename`, a participant | 200 | the image bytes, with an image `Content-Type` |
| the same, not a participant | 404 | `{ success: false, message: 'Media not found' }` |

`TMessage`, `TConversation` and `TBlockEntry` are the existing types in `src/types/message.ts:20-63`; the tests assert against them.

## 6. Idempotency, on every mutating route that mounts the middleware

| Case | Status | Body the test asserts |
|---|---|---|
| First request with an `Idempotency-Key` | the endpoint's own | the endpoint's own body |
| Replay with the same key | the same status | the identical body; no second resource |
| Key that is not a UUID v4, or longer than 128 characters | 400 | `{ success: false, status: 400, message }`, the message names the UUID v4 rule |
| A claim on the key is already held | 409 | `{ success: false, status: 409, message }` |
| Key sent on `GET` or `DELETE`, with the middleware mounted on a small application built inside the test because no such route mounts it | the handler's own | the handler ran and the store stayed empty |
| Store flag down (`setConnected(false)`) | the endpoint's own | the request is processed exactly once and nothing is cached |
| Store rejecting while the flag is up (`setAvailable(false)`) | the endpoint's own | the request is processed exactly once and nothing is cached |

## 7. The error middleware's own classification

Exercised through the real middleware mounted on a small application inside the test, because no route in scope lets a mapped code reach it unclassified (research.md, section 13).

| `cause` carried by the error | Status | Body the test asserts |
|---|---|---|
| `23505` | 409 | `{ success: false, status: 409, message }` |
| `23503` | 400 | `{ success: false, status: 400, message }` |
| `23514` | 422 | `{ success: false, status: 422, message }` |
| `40001`, `40P01`, `08006`, `57014`, `53300` | 503 | `{ success: false, status: 503, message }` |
| a code that is not mapped, such as `22P02` | 500 | `{ success: false, status: 500, message: 'An unexpected error occurred' }` |

No body contains the `constraint`, `table`, `schema`, `column` or `detail` that the cause carried.
