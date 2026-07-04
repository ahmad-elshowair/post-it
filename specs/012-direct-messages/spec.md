# Feature Specification: Direct Messages

**Feature Branch**: `012-direct-messages`  
**Created**: 2026-07-04  
**Status**: Draft  
**Input**: User description: "Enable private one-to-one direct messaging between users in the post-it social app. Users can send text messages, view conversation history, and see their conversation list."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Send a Private Message (Priority: P1)

An authenticated user composes a text message and sends it privately to one other specific user. The message is recorded with its sender, recipient, content, and an accurate send timestamp, and it becomes part of the ongoing conversation between the two users. Empty messages and messages over the length cap are rejected, and a user can never send a message to themselves.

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
- What happens with soft delete visibility? Deletion is per-user: deleting a message on one side never hides it on the other side, and both sides can delete their own view independently.
- How does soft delete affect read state? It does not — deleting a message unread does not mark it as read, and deleting never retroactively changes whether a message was read.
- How are unread counts computed after deletes? A conversation's unread count reflects only messages the user has received, not yet read, and not soft-deleted on their side.
- How are user pairs grouped into conversations? Exactly one conversation exists per unordered participant pair, regardless of who sent the latest message.
- What does opening a conversation mark as read? Only the viewer's own incoming unread messages — it never marks the other party's messages as read, and each message is marked read at most once (idempotent).
- What happens to pagination when new messages arrive mid-pagination? The cursor uses a unique tie-breaker so identical timestamps never cause an item to be skipped or duplicated.
- What happens when a user has soft-deleted every message in a conversation on their side? That conversation no longer appears in their inbox, because no visible message remains for them.
- What happens when the same user opens the same conversation from multiple devices at once? Each unread message is marked read exactly once; no double-counting or drift occurs.
- What happens when a user spams messages? Sending is capped by the existing content-creation rate-limit tier (sourced from configuration) to prevent abuse.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST allow an authenticated user to send a private one-to-one text message to another specific user, storing the sender, recipient, content, and an accurate send timestamp, and returning the created message in the response
- **FR-002**: System MUST reject messages whose content is empty or whitespace-only, and messages whose content exceeds 2000 characters, before any data is written; the length bound is inclusive at 2000. This validation MUST also be enforced at the data layer so the rule cannot be bypassed by any client or code path
- **FR-003**: System MUST prevent a user from sending a message to themselves, enforced at the data layer so the rule cannot be bypassed by any client or code path
- **FR-004**: System MUST reject attempts to message a non-existent user with a not-found error before any message is created
- **FR-005**: System MUST derive conversations from messages grouped by the unordered participant pair, so that exactly one conversation exists per pair regardless of who sent the latest message
- **FR-006**: System MUST provide a conversation list (inbox) showing one entry per conversation the user is a party to — each entry showing the other participant, a preview/snippet of the most recent message, and that message's timestamp — ordered by most recent activity, with cursor-based pagination
- **FR-007**: System MUST show, for each conversation in the inbox, an unread count of messages the user has received in that conversation and not yet read; the user's own sent messages MUST never count toward their unread count
- **FR-008**: System MUST provide the full message history for a conversation with a specific user, ordered oldest-first (newest at the bottom for the chat UI), each entry showing content, sender identity, and send timestamp, with cursor-based pagination that loads older messages on demand
- **FR-009**: System MUST use cursor-based (keyset) pagination for both the conversation list and the message history, with a unique tie-breaker so identical timestamps never cause items to be skipped or duplicated, and MUST NOT execute full-table count queries to compute list size alongside these paginated endpoints
- **FR-010**: System MUST support read receipts: when the recipient opens a conversation, their incoming unread messages are marked as read with a read timestamp; the sender can see, per sent message, whether it has been read and when
- **FR-011**: System MUST mark each message as read at most once (idempotent); opening a conversation MUST mark only the viewer's own incoming unread messages as read and MUST NEVER mark the other party's messages as read
- **FR-012**: System MUST support per-user soft delete: a user can hide a message from their own view only; the message remains visible to the other participant. The sender's and recipient's delete state MUST be independent, tracked by separate per-user flags
- **FR-013**: System MUST reject attempts by a user to delete a message they are not a party to; repeated deletes of an already-deleted message by the same user MUST be a no-op (idempotent)
- **FR-014**: System MUST ensure unread counts, conversation previews, and message history exclude only the messages the viewing user has soft-deleted on their own side; a conversation MUST appear in a user's inbox only while at least one message remains visible to them on their side
- **FR-015**: System MUST enforce the existing content-creation rate-limit tier on message sending to prevent spam and abuse, with values sourced from configuration
- **FR-016**: All message write, read-marking, and delete operations MUST run within explicit transactions (with connections released in finally) to preserve referential integrity and keep state consistent under concurrent operations
- **FR-017**: Message send and delete endpoints MUST be idempotent where specified and MUST respond using the project's standardized response envelope (unified error and success fields)
- **FR-018**: Real-time push delivery (e.g., websockets) and message notifications are out of scope for v1; clients obtain updates on demand
- **FR-019**: Group chats, media/attachments, message editing, message reactions, and typing indicators are out of scope for v1
- **FR-020**: This feature does not introduce or depend on a block/mute system in v1; interactions with any future block feature are deferred

### Key Entities

- **Message**: A private text communication from one user to another, carrying its content, a send timestamp, read state (unread vs. read with a read timestamp), and separate per-user soft-delete flags for the sender and the recipient. Messages are uniquely identified and ordered chronologically within the unordered pair of participants.
- **Conversation** *(derived — not stored as a separate entity in v1)*: The set of messages exchanged between a specific unordered pair of users, surfaced to each user as a single inbox entry with the other participant, the most recent message preview/timestamp, and an unread count.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Users can send a private message and see it appear in the conversation within 3 seconds
- **SC-002**: The conversation list loads showing exactly one entry per person the user has messaged, ordered by most recent activity, with an accurate per-conversation unread count and latest-message preview
- **SC-003**: Message history renders oldest-first (newest at the bottom) with correct sender, content, and timestamp on every entry, and paginating to older messages returns complete results with no skipped or duplicated items across 10+ consecutive pages
- **SC-004**: Read receipts accurately reflect read state — a sender can reliably tell whether the recipient has opened their message, and the read state never reverts to unread
- **SC-005**: Self-message attempts are always blocked with a clear error, regardless of the client used
- **SC-006**: A soft-deleted message disappears only from the deleting user's view and remains fully visible to the other participant
- **SC-007**: Unread counts remain accurate after reads, soft deletes, and concurrent opens of the same conversation, with no drift
- **SC-008**: The conversation-list and message-history endpoints remain responsive at scale, returning the most recent data quickly even for users with a very large number of conversations or very long threads

## Assumptions

- DMs are one-to-one text only in v1; group chats, media/attachments, message editing, reactions, and typing indicators are out of scope (FR-019).
- Real-time push delivery (websockets/notifications) is deferred; clients fetch or poll on demand (FR-018).
- Read receipts are always on for v1; an opt-out setting is not part of this feature.
- Messages are retained until a user deletes them on their own side; there is no automatic retention window in v1.
- Conversations are derived from the messages table grouped by the unordered participant pair; no separate conversations table is introduced in v1.
- The existing authentication, rate-limiting, idempotency, and cursor-pagination infrastructure is reused.
- Per the constitution's pagination rule (Article VIII), the conversation-list and message-history endpoints use cursor-based pagination exclusively and do not execute full-table count queries to compute list size. Per-conversation unread counts are a required derived aggregate for the inbox (not a list-size count) and are computed efficiently; they are derived from read state rather than serving as a total-result count.
- Per-user soft delete uses separate boolean flags for sender and recipient so each side's visibility is independent; physical/permanent deletion is out of scope for v1.
- "Cannot message self", content non-empty, and the 2000-character cap are enforced at the data layer (CHECK constraints) in addition to application validation, per the tech lead's acceptance criteria, so they cannot be bypassed.
- This feature does not introduce or depend on a block/mute system in v1 (FR-020).
- Implementation adheres to the project constitution (Articles I–IX), including raw parameterized SQL via `pg` (Article I), migration-first delivery (Article II), TypeScript strict mode (Article III), transactional integrity (Article IV), RESTful envelope responses (Article V), tiered rate limiting on send (Article VI), and cursor-based pagination with no accompanying `COUNT(*)` (Article VIII).
