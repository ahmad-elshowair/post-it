# Feature Specification: Direct Messages

**Feature Branch**: `012-direct-messages`  
**Created**: 2026-07-04  
**Status**: Draft  
**Input**: User description: "Enable private one-to-one direct messaging between users in the post-it social app. Users can send text messages, view conversation history, and see their conversation list."

## Clarifications

### Session 2026-07-04

- Q: Should users be able to block messages from non-followers? → A: Out of scope for V1 — any authenticated user may DM any other user; abuse is handled by the existing content-creation rate-limit tier (FR-015) and the Reports feature (spec 008). A per-user block/mute list is deferred. ↻ **Reversed 2026-07-04**: user blocking + a message-requests inbox were moved INTO V1 scope as FR-034 (best-practice review flagged this as the highest-risk gap); per-conversation muting remains deferred post-V1 alongside notifications. Any user may still initiate a DM to any non-blocking user; non-mutual DMs are routed to a Requests inbox rather than rejected.
- Q: Which message types should V1 support (text, image, link preview)? → A: All three — text is always required; an optional single image attachment may accompany it, and link previews are auto-generated from URLs in the text body. This expands V1 scope and mandates a new constitutional principle on outbound-request/SSRF safety (Article IX, constitution v1.3.0).
- Q: Is there a maximum conversation limit per user? → A: No hard limit — conversations are created only as a side effect of sending (rate-limited by FR-015), and the inbox stays cursor-paginated so cardinality never degrades listing. A per-user conversation cap is out of scope for v1.
- Q: What happens to a user's DMs when their account is deleted? → A: Messages are NOT hard-deleted; the deleted user's identity is anonymized to a "[deleted user]" placeholder (ON DELETE SET NULL on both sender_id and recipient_id) and message content remains visible to the surviving participant, preserving their conversation history. The deleted user's own inbox/access is removed with the account.
- Q: To support user anonymization via `ON DELETE SET NULL` when an account is deleted, should the `sender_id` and `recipient_id` columns in the `messages` table be nullable? → A: Yes, make both columns nullable (`UUID` rather than `UUID NOT NULL`) to support native `ON DELETE SET NULL` behavior.
- Q: How should the link-preview data and its cache be modeled in the database? → A: A dedicated `link_previews` table. Refined via best-practices review (FR-030): surrogate primary key + `UNIQUE(url)` constraint, referenced from `messages` via a nullable `link_preview_id` foreign key (not a wide FK to the raw URL text); URLs normalized before lookup so duplicates collapse.
- Q: Where should the optional single image attachment path/URL be stored in the database? → A: A nullable `image_url` (or `image_path`) column directly on the `messages` table.
- Q: Should link-preview thumbnail images be downloaded and hosted locally on the server, or should we store and render the remote thumbnail URL directly? → A: Download, validate, and host locally. Refined via best-practices review (FR-033): stored through a pluggable storage abstraction (local filesystem for V1) under a non-enumerable path with unguessable filenames and cache headers, rather than a hardcoded public folder.
- Q: What is the expiration/refresh policy for cached link-preview results? → A: Consider cached link previews stale after 7 days; serve the cached version immediately and trigger an asynchronous background fetch to update the cache when a stale link is encountered.






## User Scenarios & Testing *(mandatory)*

### User Story 1 - Send a Private Message (Priority: P1)

An authenticated user composes a message and sends it privately to one other specific user. The message always has text content, may optionally carry a single image attachment, and—if the text contains a URL—gets an auto-generated link preview. The message is recorded with its sender, recipient, payload, and an accurate send timestamp, and becomes part of the ongoing conversation. Empty/over-length text is rejected, and a user can never message themselves.

**Why this priority**: Sending is the single entry point for the entire feature — without the ability to create a message, none of the other capabilities (inbox, history, read receipts, deletion) have any data to act on. This is the MVP foundation.

**Independent Test**: Send a message from one user to another and verify it is stored, timestamped, returned in the response, and visible to the recipient.

**Acceptance Scenarios**:

1. **Given** an authenticated user sends a valid message to another user, **When** the request is processed, **Then** the message is stored with sender, recipient, content, and an accurate send timestamp, and the created message is returned in the response
2. **Given** a user submits a message of exactly 2000 characters, **When** validated, **Then** it is accepted (the length bound is inclusive)
3. **Given** a user submits a message of 2001 characters, **When** validated, **Then** the request is rejected before any data is written
4. **Given** a user submits an empty or whitespace-only message, **When** validated, **Then** the request is rejected before any data is written
5. **Given** a user attempts to send a message to themselves, **When** the request is processed, **Then** it is rejected and no message is created, enforced at the data layer so the rule cannot be bypassed by any client or code path
6. **Given** a user attempts to message a non-existent user, **When** the request is processed, **Then** it is rejected with a not-found error and no message is created
7. **Given** an unauthenticated request attempts to send a message, **When** it reaches the API, **Then** it is rejected
8. **Given** a user sends a message with a valid single image attachment (≤ 5 MB, allowed MIME verified by magic bytes), **When** the request is processed, **Then** the image is stored and the created message (text + image) is returned in the response
9. **Given** a user sends a message whose text contains a URL, **When** the message is created, **Then** the message is delivered immediately and a link preview is generated asynchronously and attached when available; if the URL is a private/internal/cloud-metadata target, no fetch occurs and the message is still delivered without a preview

---

### User Story 2 - View Conversation List with Unread Counts (Priority: P1)

A user opens their inbox and sees one entry per person they have exchanged messages with. Each entry shows the other participant, a preview of the most recent message, that message's timestamp, and an unread count for the conversation. The list is ordered by most recent activity and paginated with a cursor.

**Why this priority**: The inbox is how users discover and return to their conversations. Together with Story 1 (send) and Story 3 (history) it forms the complete core loop — send, see the inbox, open a thread, and reply.

**Independent Test**: Exchange messages with several users and verify the inbox shows one entry per conversation, ordered by latest activity, with an accurate unread count per conversation.

**Acceptance Scenarios**:

1. **Given** a user has exchanged messages with three other users, **When** they open their conversation list, **Then** they see exactly three conversations, each showing the other participant, the most recent message preview, and its timestamp, ordered by most recent activity
2. **Given** a user has 3 unread messages from Alice and none from Bob, **When** they open their inbox, **Then** Alice's conversation shows an unread count of 3 and Bob's shows 0
3. **Given** a user has more conversations than one page can hold, **When** they paginate, **Then** older conversations load via cursor pagination without skipping or duplicating any conversation
4. **Given** a user has no conversations, **When** they open their inbox, **Then** they see an empty state
5. **Given** a new message arrives in an existing conversation, **When** the user refreshes the inbox, **Then** that conversation moves to the top and its preview, timestamp, and unread count reflect the new message

---

### User Story 3 - View Message History with a Specific User (Priority: P1)

A user opens a conversation with a specific person and sees the full back-and-forth history ordered chronologically with the newest messages at the bottom (oldest-first delivery for the chat UI). Each message shows its content, when it was sent, and who sent it. Older history loads via cursor pagination.

**Why this priority**: The conversation view is the core chat experience. Without it users can send but cannot read the thread, so the loop is incomplete. It is co-equal priority with Story 1 and Story 2.

**Independent Test**: Exchange a sequence of messages with one user and verify the thread renders oldest-first with correct sender, content, and timestamp on each entry, and that older messages load via cursor pagination.

**Acceptance Scenarios**:

1. **Given** two users have exchanged 10 messages, **When** one opens the conversation, **Then** messages are listed oldest-first (newest at the bottom), each showing content, sender identity, and send timestamp
2. **Given** a conversation longer than one page, **When** the user loads older messages, **Then** older messages load via cursor pagination oldest-first without skipping or duplicating any message
3. **Given** a user opens a conversation with someone they have never messaged, **When** the view loads, **Then** it shows an empty state
4. **Given** a message was soft-deleted by the other party, **When** the viewer opens the history, **Then** the message is still visible to the viewer (soft delete hides a message only from the user who deleted it)
5. **Given** the authenticated user opens a conversation containing unread incoming messages, **When** it loads, **Then** those incoming messages are marked as read and the inbox unread counts drop accordingly

---

### User Story 4 - Read Receipts (Priority: P2)

When a recipient opens a conversation, the incoming messages they have not yet seen are marked as read, and the sender can see whether each message they sent has been read (and when). This gives the sender confirmation that the recipient has seen their message.

**Why this priority**: Read receipts enrich the messaging experience and build trust in delivery, but they are not part of the minimum send/inbox/read loop. They layer on top of Story 3 (marking read on open).

**Independent Test**: Send a message, have the recipient open the conversation, and verify the sender sees the message marked as read with a read timestamp.

**Acceptance Scenarios**:

1. **Given** a sender sends a message, **When** the recipient has not yet opened the conversation, **Then** the sender sees the message as not-yet-read (no read timestamp)
2. **Given** the recipient opens the conversation containing the unread message, **When** it loads, **Then** the message is marked as read and a read timestamp is recorded
3. **Given** a message has been read, **When** the sender views the conversation, **Then** they see the message indicated as read with the read timestamp
4. **Given** a sender views their own sent messages, **When** the conversation renders, **Then** their own messages are always considered read (a user's own messages never count as unread to themselves)

---

### User Story 5 - Delete a Message (Soft Delete) (Priority: P2)

A user can remove a message from their own view. The deletion is private to them: it hides the message only from the user who deleted it, while the other participant still sees it. Both participants can independently delete their own view of any message.

**Why this priority**: User control over one's own inbox is valuable but builds on top of the core loop; it is not required for the MVP.

**Independent Test**: Send a message, have the sender soft-delete it, and verify it disappears from the sender's view but remains visible to the recipient.

**Acceptance Scenarios**:

1. **Given** a user deletes a message they sent, **When** they next view the conversation, **Then** that message no longer appears in their view
2. **Given** the sender deletes a message, **When** the recipient views the conversation, **Then** the message is still visible to the recipient
3. **Given** a user deletes a message they received, **When** they next view the conversation, **Then** that message no longer appears in their view, but it remains visible to the sender
4. **Given** a user attempts to delete a message they are not a party to, **When** the request is processed, **Then** it is rejected and nothing changes
5. **Given** a user deletes a message they have already deleted, **When** the request is processed, **Then** the operation is a no-op (idempotent)

---

### Edge Cases

- What happens when a user attempts to message themselves? The request is rejected and no message is created; enforcement happens at the data layer so it cannot be bypassed by any client or code path.
- What happens when content is empty or whitespace-only? It is rejected before any data is written.
- What happens when content is exactly 2000 characters? It is accepted — the bound is inclusive.
- What happens when content is 2001 characters? It is rejected by validation before any data is written.
- What happens when a user messages a non-existent user? The request is rejected with a not-found error before any message is created.
- What happens with soft delete visibility? Deletion is per-user: deleting a message on one side never hides it on the other side, and both sides can delete their own view independently. If both sender and recipient soft-delete the same message, the row (and any attachment) is retained in V1 and hidden from both users; physical purging is deferred post-V1.
- How does soft delete affect read state? It does not — deleting a message unread does not mark it as read, and deleting never retroactively changes whether a message was read.
- How are unread counts computed after deletes? A conversation's unread count reflects only messages the user has received, not yet read, and not soft-deleted on their side.
- How are user pairs grouped into conversations? Exactly one conversation exists per unordered participant pair, regardless of who sent the latest message.
- What does opening a conversation mark as read? Only the viewer's own incoming unread messages — it never marks the other party's messages as read, and each message is marked read at most once (idempotent).
- What happens to pagination when new messages arrive mid-pagination? The cursor uses a unique tie-breaker so identical timestamps never cause an item to be skipped or duplicated.
- What happens when a user has soft-deleted every message in a conversation on their side? That conversation no longer appears in their inbox, because no visible message remains for them.
- What happens when the same user opens the same conversation from multiple devices at once? Each unread message is marked read exactly once; no double-counting or drift occurs.
- What happens when a user spams messages? Sending is capped by the existing content-creation rate-limit tier (sourced from configuration) to prevent abuse.
- What happens when an image attachment exceeds 5 MB or has a disallowed MIME? It is rejected before any storage or message write; magic-byte validation catches mismatched extensions/Content-Type.
- What happens when a message contains a URL pointing to a private/internal/cloud-metadata IP? No outbound fetch is performed — SSRF protection blocks it; the message is still delivered with its text/image and rendered without a preview.
- What happens when a link-preview target is slow or unreachable? Message send is never blocked; unfurling runs asynchronously and either completes later or is omitted on failure.
- What happens with malicious/phishing URLs in V1? There is no URL reputation filtering in V1; abuse is handled by the Reports feature (spec 008) and rate limiting, not by preview generation.
- What happens to a user's DMs when they delete their account? Their messages are NOT removed; their identity is anonymized to a "[deleted user]" placeholder on every message they were party to (as sender or recipient), and the surviving participant retains the full conversation history. The deleted user's own inbox/access is removed with the account.
- What happens when a blocked user tries to DM the blocker (or the blocker tries to DM the blocked user)? While a block exists in either direction, neither party may send new DMs to the other (the blocker must unblock first); the send is rejected at send time with `403 Forbidden` and a generic error that does not leak block-list details, and no message is created. Existing history between them is retained unchanged. The block is revocable by the blocker.
- What happens when a non-mutual user sends a DM? It is not rejected — it is routed to the recipient's "Requests" inbox; it only enters the main inbox if the recipient accepts the request.
- What happens to a conversation when a block is later revoked? New DMs flow normally again; the prior history (and the requests-inbox routing state) is preserved per the recipient's accept decision.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST allow an authenticated user to send a private one-to-one message (required text content, optionally with a single image attachment per FR-021) to another specific user, storing the sender, recipient, payload, and an accurate send timestamp, and returning the created `Message` (`id`, `senderId`, `recipientId`, `content`, `imageUrl` nullable, `linkPreview` nullable — `null` immediately on send when async unfurling is pending, or populated on cache hit — `readAt` `null`, and `createdAt`) wrapped in the standardized response envelope (FR-017)
- **FR-002**: System MUST trim leading and trailing whitespace before validation and storage, enforce a minimum length of 1 non-whitespace character, and reject messages whose content is empty/whitespace-only or exceeds 2000 characters before any data is written; the length bound is inclusive at 2000. This validation MUST also be enforced at the data layer via `CHECK (char_length(btrim(content)) >= 1 AND char_length(content) <= 2000)` so the rule cannot be bypassed by any client or code path
- **FR-003**: System MUST prevent a user from sending a message to themselves, enforced at the data layer via `CHECK (sender_id <> recipient_id)` (which rejects equal non-null UUIDs while allowing `NULL` produced solely by `ON DELETE SET NULL` per FR-029) so the rule cannot be bypassed by any client or code path; on `POST`, the application layer MUST require both `sender_id` and `recipient_id` to be non-null and distinct
- **FR-004**: System MUST reject attempts to message a non-existent user with a not-found error before any message is created
- **FR-005**: System MUST derive conversations from messages grouped by the canonicalized unordered participant pair (e.g., `LEAST(sender_id, recipient_id)` / `GREATEST(sender_id, recipient_id)`), so that exactly one conversation exists per pair regardless of who sent the latest message. When a user account is deleted (`ON DELETE SET NULL`, FR-029), a stable conversation grouping key (computed prior to deletion, or an equivalent strategy finalized in `/speckit.plan`) MUST prevent distinct deleted-user threads from colliding under `NULL` and preserve FR-031 read-state tracking
- **FR-006**: System MUST provide a conversation list (inbox) showing one entry per conversation the user is a party to — each entry showing the other participant, a preview/snippet of the most recent message, and that message's timestamp — ordered by most recent activity, with cursor-based pagination
- **FR-007**: System MUST show, for each conversation in the inbox, an unread count of messages the user has received in that conversation and not yet read; the user's own sent messages MUST never count toward their unread count, and pending message requests (FR-034) MUST NOT contribute to main-inbox unread counts. A global unread-total endpoint is explicitly out of scope for v1 (only per-conversation unread counts are provided)
- **FR-008**: System MUST provide the full message history for a conversation with a specific user, ordered oldest-first (newest at the bottom for the chat UI), each entry showing content, sender identity, and send timestamp, with cursor-based pagination that loads older messages on demand
- **FR-009**: System MUST use cursor-based (keyset) pagination for both the conversation list and the message history, with a unique tie-breaker so identical timestamps never cause items to be skipped or duplicated, and MUST NOT execute full-table count queries to compute list size alongside these paginated endpoints
- **FR-010**: System MUST support read receipts: when the recipient opens a conversation, their incoming unread messages are marked as read with a read timestamp; the sender can see, per sent message, whether it has been read and when
- **FR-011**: System MUST mark each message as read at most once (idempotent); opening a conversation MUST mark only the viewer's own incoming unread messages as read and MUST NEVER mark the other party's messages as read. Previewing a pending message request (FR-034) MUST NOT mark messages read or emit read receipts until the recipient accepts the request
- **FR-012**: System MUST support per-user soft delete: a user can hide a message from their own view only; the message remains visible to the other participant. The sender's and recipient's delete state MUST be independent, tracked by separate per-user flags. When both parties soft-delete a message, the row (and any attachment) is retained in v1 and hidden from both users; physical garbage collection/purging is deferred post-v1
- **FR-013**: System MUST reject attempts by a user to delete a message they are not a party to; repeated deletes of an already-deleted message by the same user MUST be a no-op (idempotent)
- **FR-014**: System MUST ensure unread counts, conversation previews, and message history exclude only the messages the viewing user has soft-deleted on their own side; a conversation MUST appear in a user's inbox only while at least one message remains visible to them on their side
- **FR-015**: System MUST enforce the existing content-creation rate-limit tier on message sending to prevent spam and abuse, with values sourced from configuration
- **FR-016**: All message write, read-marking, and delete operations MUST run within explicit transactions (with connections released in finally) to preserve referential integrity and keep state consistent under concurrent operations
- **FR-017**: Message send and delete endpoints MUST be idempotent where specified and MUST respond using the project's standardized response envelope (unified error and success fields)
- **FR-018**: Real-time push delivery (e.g., websockets) and message notifications are out of scope for v1; clients obtain updates on demand
- **FR-019**: Group chats, message editing, message reactions, typing indicators, video/audio media, and multi-image albums are out of scope for v1. In-scope message payload: required text content (FR-002) plus an optional single image attachment (FR-021); link previews are auto-generated from URLs in the text (FR-023)
- **FR-020**: System MUST NOT hard-reject DMs based on the follower graph in v1 — any authenticated user may initiate a DM to any other user who has not blocked them (FR-034). Non-mutual DMs are not rejected; they are routed to a message-requests inbox (FR-034). Abuse beyond the block/requests mechanism is handled by the existing content-creation rate-limit tier (FR-015) and the Reports feature (spec 008)
- **FR-021**: System MUST allow a message to carry an optional single image attachment alongside its required text content. Image-only messages (empty text) are NOT supported in v1; text content MUST still satisfy FR-002. Multi-image albums and video/audio media are out of scope (FR-019)
- **FR-022**: Image attachments MUST reuse the existing file-upload controls — magic-byte MIME validation against an explicit allow-list (`image/jpeg`, `image/png`, `image/webp`), a strict 5 MB per-file cap, and path safety — per Constitution Article VII
- **FR-023**: When a message's text body contains one or more URLs, the system MUST asynchronously generate at most one link preview per message in v1 — derived from the first `http`/`https` URL detected in the text — extracting title, description, thumbnail, and site name by fetching the target and parsing Open Graph / Twitter Card / standard `<meta>` tags. Link previews are auto-derived, not chosen by the sender, and message send MUST NOT block on the fetch
- **FR-024**: Outbound URL fetching for link previews MUST enforce SSRF protection per Constitution Article IX: resolve the hostname and reject private/internal/link-local/cloud-metadata IP ranges (e.g. `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16` incl. cloud metadata, `::1`, `fc00::/7`) and re-validate after each redirect; restrict to `http`/`https` on ports 80/443; enforce connect/read timeouts, a max redirect count, and response size/content-type caps
- **FR-025**: Downloaded link-preview thumbnails MUST pass the same Article VII image validation (magic bytes, allow-list, size cap) before being stored via the storage abstraction (FR-033) — local filesystem for V1 under a non-enumerable path — and referenced via a local URL path
- **FR-026**: System MUST cache link-preview results per URL in the `link_previews` table (schema in FR-030). Cached entries older than 7 days are considered stale and MUST be refreshed asynchronously on request (stale-while-revalidate, serving the stale entry immediately). The table MUST also have an eviction/cap policy (e.g., LRU beyond a size threshold) to bound growth from an unbounded set of unique URLs
- **FR-027**: If a link-preview fetch fails, times out, or is blocked by SSRF protection, the message MUST still be delivered with its text/image intact and rendered without a preview (graceful degradation)
- **FR-028**: System MUST NOT impose a per-user conversation limit in v1; conversations are created only as a side effect of sending (capped by FR-015), and the conversation list remains cursor-paginated (FR-006/FR-009) so a large conversation count never degrades listing performance
- **FR-029**: When a user account is deleted, the system MUST NOT hard-delete their messages. Both message foreign keys (`sender_id` and `recipient_id`, which MUST be nullable `UUID` columns — `NULL` is written solely by this deletion cascade, never on `POST` per FR-003) MUST use `ON DELETE SET NULL` so the deleted user's identity is anonymized to a "[deleted user]" placeholder, while message content remains visible to the surviving participant — preserving their conversation history and a stable conversation grouping key (FR-005/FR-031) so distinct deleted-user threads never collide. The deleted user's own inbox and access are removed with the account
- **FR-030**: The `link_previews` table MUST use a surrogate primary key (e.g., `BIGSERIAL`/`UUID`) with a separate `UNIQUE(url)` constraint, and `messages` MUST reference it via a nullable `link_preview_id` foreign key (not a wide foreign key to the raw URL text). URLs MUST be normalized before lookup (strip tracking parameters such as `utm_*`, lowercase the host, drop default ports) so the same page collapses to one cached row
- **FR-031**: For inbox performance, unread state MUST be tracked via a denormalized `last_read_message_id` (or `last_read_at`) per (user, conversation) record, so per-conversation unread counts and the conversation list are computed in O(visible conversations) rather than by counting messages on every load. The record MUST be updated when a conversation is opened (FR-010/FR-011) and MUST remain consistent under concurrent opens
- **FR-032**: The message-send endpoint MUST accept an `Idempotency-Key` header (reusing the project's existing idempotency infrastructure, spec 007) so that client retries on flaky networks do not create duplicate messages; a retried request with a known key MUST return the original result
- **FR-033**: Image and link-preview-thumbnail storage MUST be accessed through a pluggable storage abstraction (local filesystem for V1, swappable to object storage such as S3 later), with unguessable random/UUID filenames and appropriate cache headers. Direct public-path enumeration MUST NOT be possible
- **FR-034**: System MUST support a per-user block and a message-requests inbox to protect users from unwanted DMs. A user can block any other user; while a block exists in either direction, neither party may send new DMs to the other (the blocker must unblock first), and blocked sends MUST be rejected at send time with `403 Forbidden` and a generic error message that does not leak block-list details. Blocks MUST be enforceable consistently and revocable by the blocker, and blocking MUST NOT delete existing conversation history. Additionally, DMs from a sender the recipient does not follow (non-mutual) MUST be routed into a separate "Requests" inbox rather than the main conversation list and MUST NOT contribute to main-inbox unread counts (FR-007). Viewing a pending request MUST NOT mark messages read or emit read receipts (FR-011); the recipient can accept a request (promoting that conversation to the main inbox, enabling read receipts, and allowing future DMs directly into the main inbox) or decline it (soft-deleting the pending messages on the recipient's side; future DMs from that sender continue routing to Requests unless blocked). DMs from accepted or already-followed senders go directly to the main inbox
- **FR-035**: All DM endpoints MUST require authentication (`401` on unauthenticated requests). Read endpoints (main inbox, requests inbox, message history, and read receipts) MUST authorize strictly against the authenticated user's session ID (`sender_id` or `recipient_id`) — never trusting a client-supplied viewer or sender ID — so a user can never read or probe another user's conversations or messages

### Key Entities

- **Message**: A private communication from one user to another, carrying required text content, an optional single image attachment (stored as a nullable `image_url` column), and an optional auto-generated link preview (referenced via a nullable `link_preview_id` foreign key); plus a send timestamp, read state (unread vs. read with a read timestamp), and separate per-user soft-delete flags for the sender and the recipient. Messages are uniquely identified and ordered chronologically within the unordered pair of participants.
- **Link Preview** *(derived, cached)*: Title, description, thumbnail, and site name extracted server-side from a URL found in a message body. Cached in a dedicated `link_previews` table with a **surrogate primary key + `UNIQUE(url)` constraint**, referenced by a nullable `link_preview_id` foreign key on `messages` (FR-030). URLs are normalized before lookup so duplicates collapse. Lifecycle is independent of the message — a preview may arrive shortly after the message due to async unfurling, and may be absent on fetch failure/SSRF block.
- **Conversation** *(derived — not stored as a separate entity in v1)*: The set of messages exchanged between a specific unordered pair of users, surfaced to each user as a single inbox entry with the other participant, the most recent message preview/timestamp, and an unread count. Unread state is tracked via a denormalized per-(user, conversation) `last_read_message_id` for O(1) inbox performance (FR-031).
- **Block**: A directed relationship recording that one user has blocked another. Prevents the blocked user from sending new DMs to the blocker (FR-034). Independent of the follower graph. Revocable by the blocker. Does not delete existing message history.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Users can send a private message across all supported payload types (text-only, text+image, text+URL) and see it appear in the conversation within 3 seconds, with link-preview unfurling completing asynchronously without blocking send
- **SC-002**: The conversation list loads showing exactly one entry per person the user has messaged, ordered by most recent activity, with an accurate per-conversation unread count and latest-message preview
- **SC-003**: Message history renders oldest-first (newest at the bottom) with correct sender, content, and timestamp on every entry, and paginating to older messages returns complete results with no skipped or duplicated items across 10+ consecutive pages
- **SC-004**: Read receipts accurately reflect read state — a sender can reliably tell whether the recipient has opened their message, and the read state never reverts to unread
- **SC-005**: Self-message attempts are always blocked with a clear error, regardless of the client used
- **SC-006**: A soft-deleted message disappears only from the deleting user's view and remains fully visible to the other participant
- **SC-007**: Unread counts remain accurate after reads, soft deletes, and concurrent opens of the same conversation, with no drift
- **SC-008**: The conversation-list and message-history endpoints meet explicit latency targets at scale — p95 < 200 ms for the conversation list (1,000+ conversations) and p95 < 150 ms for message history (10,000+ messages) — verified via `EXPLAIN ANALYZE` showing index scans and zero `COUNT(*)` queries
- **SC-009**: Users can attach a single validated image (MIME-checked via magic bytes, ≤ 5 MB) and see it render in the conversation within 3 seconds
- **SC-010**: Messages containing a URL render a link preview when one is available, and an SSRF attempt (e.g. a URL pointing to cloud metadata or an internal/private IP) is always blocked and never triggers an outbound fetch
- **SC-011**: A link-preview fetch failure or timeout never blocks or fails message delivery — the message renders with text/image intact and no preview

## Assumptions

- DMs are one-to-one in v1 and support three payload elements: required text content, an optional single image attachment, and an auto-generated link preview for URLs in the text. Group chats, message editing, reactions, typing indicators, video/audio media, and multi-image albums are out of scope (FR-019). Image-only (empty-text) messages are not supported in v1.
- Outbound link-preview fetching introduces an SSRF surface; it is governed by a new constitutional principle (Article IX — outbound-request/SSRF safety), added in constitution v1.3.0 specifically to accept this V1 scope decision. Image uploads reuse the existing Article VII controls.
- Constitution v1.3.0 (ratified 2026-07-04) already incorporates Article IX (outbound-request/SSRF safety); implementation of link previews adheres directly to the ratified constitution.
- Real-time push delivery (websockets/notifications) is deferred; clients fetch or poll on demand (FR-018).
- Read receipts are always on for v1; an opt-out setting is not part of this feature.
- Messages are retained until a user deletes them on their own side; there is no automatic retention window in v1.
- Conversations are derived from the messages table grouped by the unordered participant pair; no separate conversations table is introduced in v1.
- There is no per-user conversation limit in v1 (FR-028); the conversation-list query must remain efficient at high cardinality via appropriate indexing (deferred to the plan phase).
- The existing authentication, rate-limiting, idempotency, and cursor-pagination infrastructure is reused.
- Per the constitution's pagination rule (Article VIII), the conversation-list and message-history endpoints use cursor-based pagination exclusively and do not execute full-table count queries to compute list size. Per-conversation unread counts are a required derived aggregate for the inbox (not a list-size count) and are computed efficiently from read state (FR-031); a global unread-total endpoint is out of scope for v1.
- Per-user soft delete uses separate boolean flags for sender and recipient so each side's visibility is independent; physical/permanent deletion is out of scope for v1.
- Account deletion is handled via `ON DELETE SET NULL` on both message foreign keys (sender_id, recipient_id): the deleted user is rendered as a "[deleted user]" placeholder while message content is preserved for the surviving participant (FR-029). This satisfies Article IV (graceful cascade, no orphaned data) without destroying the other party's conversation history.
- "Cannot message self", content non-empty, and the 2000-character cap are enforced at the data layer (CHECK constraints) in addition to application validation, per the tech lead's acceptance criteria, so they cannot be bypassed.
- This feature includes a per-user block capability and a message-requests inbox in v1 (FR-034): any user may initiate a DM to any non-blocking user, but either party is prevented from sending while a block exists and non-mutual DMs are routed to a Requests inbox (per-conversation muting is deferred post-V1 alongside notifications). Follower-graph *hard-rejection* of DMs remains out of scope — non-mutual DMs are routed, not blocked (FR-020). Abuse is additionally mitigated via rate limiting (FR-015) and the Reports feature (spec 008).
- Implementation adheres to the project constitution (Articles I–IX): TypeScript strict mode (Article I); security/authentication and parameterized SQL via `pg` (Article II); component-driven UI and Zustand/react-hook-form state management (Article III); migration-first delivery via `db-migrate` covering all new DM tables (`messages`, `link_previews`, `user_blocks`, read-state/request tables) and explicit transactional integrity (Article IV); RESTful standardized envelope responses (Article V); tiered rate limiting on send (Article VI); image upload validation (Article VII); cursor-based pagination with no accompanying `COUNT(*)` (Article VIII); and outbound-request/SSRF safety for link previews (Article IX).
- V1 introduces two performance/scalability mechanisms from a best-practices review: a pluggable storage abstraction for media (FR-033, local FS for V1) and a denormalized per-(user, conversation) read-state tracker (FR-031) so the inbox stays fast at scale. Link previews use a surrogate-PK schema (FR-030) and send accepts an `Idempotency-Key` (FR-032).

## Deferred & Follow-Up (Post-V1)

These items are explicitly out of V1 scope (per the clarifications) but are **scheduled follow-ups** because they materially affect the safety, UX, or integrity of a social DM feature. They are recorded here so they are not lost between iterations.

1. **Real-time delivery, presence, typing indicators, and per-conversation muting** — WebSocket/SSE push, online/last-seen presence, typing indicators, and notification muting. Polling (FR-018) is the V1 compromise; real-time is a **V1.1 priority** because polling a DM inbox is a poor, battery-draining UX that makes chat feel broken.
2. **DM-specific proactive moderation** — DMs are the highest-risk channel for phishing, spam, and illegal content precisely because they are private. V1 relies on *reactive* Reports (spec 008) only. Follow-up: Safe-Browsing-style URL screening, image hash matching, and link-wrapping.
3. **Read-receipt privacy opt-out** — read receipts are always-on in V1; a per-user opt-out is a common privacy expectation and is scheduled post-V1. (Note: `link_previews` eviction, originally bundled with this item, was pulled into V1 scope as FR-026.)

> Blocking + message-requests inbox was originally listed here but was **pulled into V1 scope as FR-034** (best-practice review: highest-risk gap). Per-conversation muting remains deferred to V1.1 alongside notifications.
