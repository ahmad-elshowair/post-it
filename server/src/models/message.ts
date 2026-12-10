import { PoolClient, QueryResult } from 'pg';
import pool from '../database/pool.js';
import type { IPaginatedResult } from '../interfaces/IPagination.js';
import {
  buildConversationKey,
  DELETED_USER_DISPLAY_NAME,
  TBlockEntry,
  TConversation,
  TInboxStatus,
  TLinkPreview,
  TMessage,
} from '../types/message.js';
import { AppError } from '../utilities/appError.js';
import { classifyPgError } from '../utilities/pgError.js';
import { shutdownController } from '../utilities/shutdown.js';
import { withRetry } from '../utilities/withRetry.js';

// ───── CONSTANTS & PAGINATION CURSOR HELPERS ──────────────────────────────

const DEFAULT_CONVERSATION_LIMIT = 20;
const MAX_CONVERSATION_LIMIT = 50;
const CONTENT_PREVIEW_MAX_LEN = 120;

type TCompositeCursor = {
  ts: string;
  id: string;
};

function encodeCompositeCursor(ts: string, id: string): string {
  return Buffer.from(JSON.stringify({ ts, id }), 'utf8').toString('base64url');
}

function decodeCompositeCursor(rawCursor: string): TCompositeCursor {
  try {
    const decoded = Buffer.from(rawCursor, 'base64url').toString('utf8');
    const parsed: unknown = JSON.parse(decoded);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      typeof (parsed as { ts?: unknown }).ts !== 'string' ||
      typeof (parsed as { id?: unknown }).id !== 'string'
    ) {
      throw new AppError('Invalid pagination cursor', 400);
    }

    const { ts, id } = parsed as TCompositeCursor;
    if (!ts || !id || Number.isNaN(Date.parse(ts))) {
      throw new AppError('Invalid pagination cursor', 400);
    }
    return { ts, id };
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    throw new AppError('Invalid pagination cursor', 400, true, { cause: error });
  }
}

function formatContentPreview(content: string): string {
  return content.length > CONTENT_PREVIEW_MAX_LEN
    ? `${content.slice(0, CONTENT_PREVIEW_MAX_LEN - 1)}…`
    : content;
}

// ───── INTERNAL DATABASE ROW SHAPES ──────────────────────────────

type TMessageRow = {
  message_id: string;
  conversation_key: string;
  sender_id: string | null;
  recipient_id: string | null;
  content: string;
  image_url: string | null;
  link_preview_id: string | null;
  is_read: boolean;
  read_at: Date | string | null;
  created_at: Date | string;
};

type TLinkPreviewRow = {
  link_preview_id: string;
  url: string;
  title: string | null;
  description: string | null;
  site_name: string | null;
  thumbnail_url: string | null;
};

type TSendMessageParams = {
  senderId: string;
  recipientId: string;
  content: string;
  imageUrl?: string | null;
  linkPreviewId?: string | null;
};

type TListConversationsOptions = {
  inboxStatus?: TInboxStatus;
  limit?: number;
  cursor?: string;
  direction?: 'next' | 'previous';
};

type TConversationRow = {
  conversation_key: string;
  inbox_status: TInboxStatus;
  unread_count: number;
  other_user_id: string | null;
  other_user_name: string | null;
  other_first_name: string | null;
  other_last_name: string | null;
  other_picture: string | null;
  last_message_id: string;
  last_message_sender_id: string | null;
  last_message_content: string;
  last_message_image_url: string | null;
  last_message_created_at: Date | string;
  cursor_ts: string;
};

type TConversationHistoryOptions = {
  limit?: number;
  cursor?: string;
  direction?: 'next' | 'previous';
};

type TMessageWithPreviewRow = TMessageRow & {
  cursor_ts: string;
  lp_id: string | null;
  lp_url: string | null;
  lp_title: string | null;
  lp_description: string | null;
  lp_site_name: string | null;
  lp_thumbnail_url: string | null;
};

type TListBlocksOptions = {
  limit?: number;
  cursor?: string;
  direction?: 'next' | 'previous';
};

type TBlockRow = {
  blocked_id: string;
  user_name: string;
  first_name: string | null;
  last_name: string | null;
  picture: string | null;
  created_at: Date | string;
  cursor_ts: string;
};

// ───── ROW MAPPING HELPERS ──────────────────────────────

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapLinkPreviewRow(row: TLinkPreviewRow): TLinkPreview {
  return {
    id: row.link_preview_id,
    url: row.url,
    title: row.title,
    description: row.description,
    siteName: row.site_name,
    thumbnailUrl: row.thumbnail_url,
  };
}

function mapMessageRow(row: TMessageRow, linkPreview: TLinkPreview | null): TMessage {
  return {
    id: row.message_id,
    conversationKey: row.conversation_key,
    senderId: row.sender_id,
    recipientId: row.recipient_id,
    content: row.content,
    imageUrl: row.image_url,
    linkPreview,
    isRead: row.is_read,
    readAt: row.read_at ? toIsoString(row.read_at) : null,
    createdAt: toIsoString(row.created_at),
  };
}

// ───── MESSAGE MODEL ──────────────────────────────

export default class MessageModel {
  private async upsertParticipantState(
    client: PoolClient,
    params: {
      userId: string;
      otherUserId: string;
      conversationKey: string;
      isSender: boolean;
      initialInboxStatus: TInboxStatus;
      messageId: string;
      createdAt: Date | string;
    },
  ): Promise<void> {
    if (params.isSender) {
      await client.query(
        `INSERT INTO conversation_user_state (
           user_id,
           conversation_key,
           other_user_id,
           inbox_status,
           unread_count,
           last_visible_message_id,
           last_visible_message_at,
           updated_at
         )
         VALUES ($1, $2, $3, 'inbox', 0, $4, $5, CURRENT_TIMESTAMP)
         ON CONFLICT (user_id, conversation_key) DO UPDATE
           SET other_user_id = EXCLUDED.other_user_id,
               inbox_status = 'inbox',
               last_visible_message_id = EXCLUDED.last_visible_message_id,
               last_visible_message_at = EXCLUDED.last_visible_message_at,
               updated_at = CURRENT_TIMESTAMP`,
        [
          params.userId,
          params.conversationKey,
          params.otherUserId,
          params.messageId,
          params.createdAt,
        ],
      );
      return;
    }

    await client.query(
      `INSERT INTO conversation_user_state (
         user_id,
         conversation_key,
         other_user_id,
         inbox_status,
         unread_count,
         last_visible_message_id,
         last_visible_message_at,
         updated_at
       )
       VALUES ($1, $2, $3, $4, 1, $5, $6, CURRENT_TIMESTAMP)
       ON CONFLICT (user_id, conversation_key) DO UPDATE
         SET other_user_id = EXCLUDED.other_user_id,
             unread_count = conversation_user_state.unread_count + 1,
             last_visible_message_id = EXCLUDED.last_visible_message_id,
             last_visible_message_at = EXCLUDED.last_visible_message_at,
             updated_at = CURRENT_TIMESTAMP`,
      [
        params.userId,
        params.conversationKey,
        params.otherUserId,
        params.initialInboxStatus,
        params.messageId,
        params.createdAt,
      ],
    );
  }

  /**
   * Persist a new private message and atomically update both participants' inbox state inside
   * a retryable transaction. Verifies recipient existence and bidirectional blocks, routes
   * non-mutual first-time recipients to `'request'`, and upserts `conversation_user_state` in
   * deterministic ascending `user_id` order to prevent dual-row deadlocks.
   *
   * @returns Newly created direct message with cached `linkPreview` when already present
   * @throws AppError `422` on self-send or CHECK violation (`23514`), `404` when recipient missing, `403` when blocked
   */
  async sendMessage(params: TSendMessageParams): Promise<TMessage> {
    if (params.senderId.toLowerCase() === params.recipientId.toLowerCase()) {
      throw new AppError('Cannot send a message to yourself', 422);
    }

    return withRetry(
      async () => {
        const client: PoolClient = await pool.connect();
        try {
          await client.query('BEGIN');

          const recipientCheck = await client.query<{ user_id: string }>(
            `SELECT user_id FROM users WHERE user_id = $1 LIMIT 1`,
            [params.recipientId],
          );
          if ((recipientCheck.rowCount ?? 0) === 0) {
            throw new AppError('Recipient not found', 404);
          }

          const blockCheck = await client.query(
            `SELECT 1
             FROM user_blocks
             WHERE (blocker_id = $1 AND blocked_id = $2)
                OR (blocker_id = $2 AND blocked_id = $1)
             LIMIT 1`,
            [params.senderId, params.recipientId],
          );
          if ((blockCheck.rowCount ?? 0) > 0) {
            throw new AppError('Unable to send message to this user', 403);
          }

          const conversationKey = buildConversationKey(params.senderId, params.recipientId);

          const insertRes: QueryResult<TMessageRow> = await client.query(
            `INSERT INTO messages (
               conversation_key,
               sender_id,
               recipient_id,
               content,
               image_url,
               link_preview_id
             )
             VALUES ($1, $2, $3, $4, $5, $6)
             RETURNING
               message_id,
               conversation_key,
               sender_id,
               recipient_id,
               content,
               image_url,
               link_preview_id,
               is_read,
               read_at,
               created_at`,
            [
              conversationKey,
              params.senderId,
              params.recipientId,
              params.content,
              params.imageUrl ?? null,
              params.linkPreviewId ?? null,
            ],
          );

          const messageRow = insertRes.rows[0];

          const followCheck = await client.query(
            `SELECT 1
             FROM follows
             WHERE user_id_following = $1 AND user_id_followed = $2
             LIMIT 1`,
            [params.recipientId, params.senderId],
          );
          const recipientInitialStatus: TInboxStatus =
            (followCheck.rowCount ?? 0) > 0 ? 'inbox' : 'request';

          // Deterministic ascending user_id lock order prevents dual-row upsert deadlocks
          const participants = [
            {
              userId: params.senderId,
              otherUserId: params.recipientId,
              isSender: true,
              initialInboxStatus: 'inbox' as TInboxStatus,
            },
            {
              userId: params.recipientId,
              otherUserId: params.senderId,
              isSender: false,
              initialInboxStatus: recipientInitialStatus,
            },
          ].sort((a, b) => a.userId.toLowerCase().localeCompare(b.userId.toLowerCase()));

          for (const participant of participants) {
            await this.upsertParticipantState(client, {
              ...participant,
              conversationKey,
              messageId: messageRow.message_id,
              createdAt: messageRow.created_at,
            });
          }

          let linkPreview: TLinkPreview | null = null;
          if (messageRow.link_preview_id) {
            const previewRes: QueryResult<TLinkPreviewRow> = await client.query(
              `SELECT link_preview_id, url, title, description, site_name, thumbnail_url
               FROM link_previews
               WHERE link_preview_id = $1
               LIMIT 1`,
              [messageRow.link_preview_id],
            );
            if (previewRes.rows[0]) {
              linkPreview = mapLinkPreviewRow(previewRes.rows[0]);
            }
          }

          await client.query('COMMIT');
          return mapMessageRow(messageRow, linkPreview);
        } catch (error) {
          await client.query('ROLLBACK').catch(() => undefined);

          if (error instanceof AppError) {
            throw error;
          }

          const classified = classifyPgError(error as Error);
          if (classified.retryable) {
            throw error;
          }
          if (classified.pgCode === '23514') {
            throw new AppError('Message validation failed', 422, true, { cause: error });
          }
          if (classified.pgCode === '23503') {
            throw new AppError('Recipient not found', 404, true, { cause: error });
          }

          throw error;
        } finally {
          client.release();
        }
      },
      {
        signal: shutdownController.signal,
        requestPath: 'MessageModel.sendMessage',
      },
    );
  }

  /**
   * Verify whether the user is a sender (`deleted_by_sender = FALSE`) or recipient
   * (`deleted_by_recipient = FALSE`) on a message referencing `imageUrl`.
   *
   * @returns `true` when the caller may stream the stored attachment
   */
  async canAccessAttachment(userId: string, imageUrl: string): Promise<boolean> {
    const result = await pool.query(
      `SELECT 1
       FROM messages
       WHERE image_url = $1
         AND (
           (sender_id = $2 AND deleted_by_sender = FALSE)
           OR (recipient_id = $2 AND deleted_by_recipient = FALSE)
         )
       LIMIT 1`,
      [imageUrl, userId],
    );

    return (result.rowCount ?? 0) > 0;
  }

  /**
   * Fetch keyset-paginated conversations for a user's main inbox or message requests without
   * executing `COUNT(*)`. Uses `idx_cus_inbox_feed` and microsecond-precision composite
   * cursors `(last_visible_message_at, conversation_key)` so ties never skip or duplicate.
   *
   * @returns Most-recent-first page of `TConversation` items plus `hasMore` and opaque cursors
   * @throws AppError `400` if `cursor` is malformed
   */
  async getConversations(
    userId: string,
    options: TListConversationsOptions = {},
  ): Promise<IPaginatedResult<TConversation>> {
    const inboxStatus: TInboxStatus = options.inboxStatus ?? 'inbox';
    const rawLimit = options.limit ?? DEFAULT_CONVERSATION_LIMIT;
    const limit = Math.min(Math.max(1, Math.trunc(rawLimit)), MAX_CONVERSATION_LIMIT);
    const direction = options.direction === 'previous' ? 'previous' : 'next';
    const parsedCursor = options.cursor ? decodeCompositeCursor(options.cursor) : null;

    const params: unknown[] = [userId, inboxStatus];
    let cursorClause = '';
    let orderClause = 'ORDER BY cus.last_visible_message_at DESC, cus.conversation_key DESC';

    if (parsedCursor) {
      params.push(parsedCursor.ts, parsedCursor.id);
      if (direction === 'previous') {
        cursorClause =
          'AND (cus.last_visible_message_at, cus.conversation_key) > ($3::timestamptz, $4)';
        orderClause = 'ORDER BY cus.last_visible_message_at ASC, cus.conversation_key ASC';
      } else {
        cursorClause =
          'AND (cus.last_visible_message_at, cus.conversation_key) < ($3::timestamptz, $4)';
      }
    }

    params.push(limit + 1);
    const limitParamRef = `$${params.length}`;

    const result: QueryResult<TConversationRow> = await pool.query(
      `SELECT
         cus.conversation_key,
         cus.inbox_status,
         cus.unread_count,
         cus.other_user_id,
         u.user_name AS other_user_name,
         u.first_name AS other_first_name,
         u.last_name AS other_last_name,
         u.picture AS other_picture,
         m.message_id AS last_message_id,
         m.sender_id AS last_message_sender_id,
         m.content AS last_message_content,
         m.image_url AS last_message_image_url,
         cus.last_visible_message_at AS last_message_created_at,
         to_char(
           cus.last_visible_message_at AT TIME ZONE 'UTC',
           'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
         ) AS cursor_ts
       FROM conversation_user_state cus
       INNER JOIN messages m
         ON m.message_id = cus.last_visible_message_id
       LEFT JOIN users u
         ON u.user_id = cus.other_user_id
       WHERE cus.user_id = $1
         AND cus.inbox_status = $2
         AND cus.last_visible_message_id IS NOT NULL
         ${cursorClause}
       ${orderClause}
       LIMIT ${limitParamRef}`,
      params,
    );

    const hasMore = result.rows.length > limit;
    const slicedRows = result.rows.slice(0, limit);
    if (direction === 'previous' && parsedCursor) {
      slicedRows.reverse();
    }

    const data: TConversation[] = slicedRows.map((row) => {
      const isDeleted = row.other_user_id === null;
      return {
        conversationKey: row.conversation_key,
        inboxStatus: row.inbox_status,
        otherParticipant: {
          userId: row.other_user_id,
          userName: row.other_user_name ?? DELETED_USER_DISPLAY_NAME,
          firstName: isDeleted ? null : row.other_first_name,
          lastName: isDeleted ? null : row.other_last_name,
          picture: isDeleted ? null : row.other_picture,
          isDeleted,
        },
        lastMessage: {
          id: row.last_message_id,
          senderId: row.last_message_sender_id,
          contentPreview: formatContentPreview(row.last_message_content),
          hasImage: row.last_message_image_url !== null,
          createdAt: toIsoString(row.last_message_created_at),
        },
        unreadCount: row.unread_count,
      };
    });

    const firstRow = slicedRows[0];
    const lastRow = slicedRows[slicedRows.length - 1];
    const isBackward = direction === 'previous' && Boolean(parsedCursor);

    const nextCursor = isBackward
      ? lastRow
        ? encodeCompositeCursor(lastRow.cursor_ts, lastRow.conversation_key)
        : undefined
      : hasMore && lastRow
        ? encodeCompositeCursor(lastRow.cursor_ts, lastRow.conversation_key)
        : undefined;

    const previousCursor = isBackward
      ? hasMore && firstRow
        ? encodeCompositeCursor(firstRow.cursor_ts, firstRow.conversation_key)
        : undefined
      : parsedCursor && firstRow
        ? encodeCompositeCursor(firstRow.cursor_ts, firstRow.conversation_key)
        : undefined;

    return {
      data,
      pagination: {
        hasMore,
        ...(nextCursor !== undefined && { nextCursor }),
        ...(previousCursor !== undefined && { previousCursor }),
      },
    };
  }

  /**
   * Fetch visible 1-to-1 message history for a canonical `conversationKey`, ordered oldest-first
   * (`created_at ASC, message_id ASC`), with backwards keyset pagination into older messages.
   * On an initial forward load (`direction === 'next'` without `cursor`), atomically marks
   * incoming non-deleted `'inbox'` messages read (`is_read`, `read_at`, `unread_count = 0`),
   * while leaving pending `'request'` threads unread.
   *
   * @returns Oldest-first page of `TMessage` items with hydrated `linkPreview` and cursors
   * @throws AppError `403` if caller is not a party to `conversationKey`, or `400` on malformed cursor
   */
  async getConversationHistory(
    viewerId: string,
    conversationKey: string,
    options: TConversationHistoryOptions = {},
  ): Promise<IPaginatedResult<TMessage>> {
    const canonicalKey = conversationKey.toLowerCase();
    const parts = canonicalKey.split(':');
    const normalizedViewer = viewerId.toLowerCase();
    if (parts.length !== 2 || (parts[0] !== normalizedViewer && parts[1] !== normalizedViewer)) {
      throw new AppError('You are not authorized to view this conversation', 403);
    }

    const rawLimit = options.limit ?? DEFAULT_CONVERSATION_LIMIT;
    const limit = Math.min(Math.max(1, Math.trunc(rawLimit)), MAX_CONVERSATION_LIMIT);
    const direction = options.direction === 'previous' ? 'previous' : 'next';
    const parsedCursor = options.cursor ? decodeCompositeCursor(options.cursor) : null;

    // Perform read-on-open only on initial forward load of an accepted 'inbox' thread
    if (direction === 'next' && !parsedCursor) {
      await withRetry(
        async () => {
          const client: PoolClient = await pool.connect();
          try {
            await client.query('BEGIN');

            // Lock conversation_user_state before updating messages (consistent lock order)
            const stateRes = await client.query<{
              inbox_status: TInboxStatus;
              unread_count: number;
              last_read_at: Date | string | null;
            }>(
              `SELECT inbox_status, unread_count, last_read_at
               FROM conversation_user_state
               WHERE user_id = $1 AND conversation_key = $2
               FOR UPDATE`,
              [viewerId, canonicalKey],
            );

            const state = stateRes.rows[0];
            if (state && state.inbox_status === 'inbox') {
              await this.markIncomingInboxMessagesRead(client, viewerId, canonicalKey, state);
            }

            await client.query('COMMIT');
          } catch (error) {
            await client.query('ROLLBACK').catch(() => undefined);
            throw error;
          } finally {
            client.release();
          }
        },
        {
          signal: shutdownController.signal,
          requestPath: 'MessageModel.getConversationHistory.markReadOnOpen',
        },
      );
    }

    const params: unknown[] = [canonicalKey, viewerId];
    let cursorClause = '';
    const isBackward = direction === 'previous' && Boolean(parsedCursor);
    const orderClause = isBackward
      ? 'ORDER BY m.created_at ASC, m.message_id ASC'
      : 'ORDER BY m.created_at DESC, m.message_id DESC';

    if (parsedCursor) {
      params.push(parsedCursor.ts, parsedCursor.id);
      cursorClause = isBackward
        ? 'AND (m.created_at, m.message_id) > ($3::timestamptz, $4::uuid)'
        : 'AND (m.created_at, m.message_id) < ($3::timestamptz, $4::uuid)';
    }

    params.push(limit + 1);
    const limitParamRef = `$${params.length}`;

    // Use IS DISTINCT FROM so messages remain visible after peer account deletion (NULL FKs)
    const historyRes: QueryResult<TMessageWithPreviewRow> = await pool.query(
      `SELECT
         m.message_id,
         m.conversation_key,
         m.sender_id,
         m.recipient_id,
         m.content,
         m.image_url,
         m.link_preview_id,
         m.is_read,
         m.read_at,
         m.created_at,
         to_char(
           m.created_at AT TIME ZONE 'UTC',
           'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
         ) AS cursor_ts,
         lp.link_preview_id AS lp_id,
         lp.url AS lp_url,
         lp.title AS lp_title,
         lp.description AS lp_description,
         lp.site_name AS lp_site_name,
         lp.thumbnail_url AS lp_thumbnail_url
       FROM messages m
       LEFT JOIN link_previews lp
         ON lp.link_preview_id = m.link_preview_id
       WHERE m.conversation_key = $1
         AND (m.sender_id IS DISTINCT FROM $2 OR m.deleted_by_sender = FALSE)
         AND (m.recipient_id IS DISTINCT FROM $2 OR m.deleted_by_recipient = FALSE)
         ${cursorClause}
       ${orderClause}
       LIMIT ${limitParamRef}`,
      params,
    );

    const hasMore = historyRes.rows.length > limit;
    const slicedRows = historyRes.rows.slice(0, limit);
    if (!isBackward) {
      slicedRows.reverse();
    }

    const data: TMessage[] = slicedRows.map((row) => {
      const linkPreview: TLinkPreview | null =
        row.lp_id && row.lp_url
          ? {
              id: row.lp_id,
              url: row.lp_url,
              title: row.lp_title,
              description: row.lp_description,
              siteName: row.lp_site_name,
              thumbnailUrl: row.lp_thumbnail_url,
            }
          : null;
      return mapMessageRow(row, linkPreview);
    });

    const firstRow = slicedRows[0];
    const lastRow = slicedRows[slicedRows.length - 1];

    const nextCursor = isBackward
      ? firstRow
        ? encodeCompositeCursor(firstRow.cursor_ts, firstRow.message_id)
        : undefined
      : hasMore && firstRow
        ? encodeCompositeCursor(firstRow.cursor_ts, firstRow.message_id)
        : undefined;

    const previousCursor = isBackward
      ? hasMore && lastRow
        ? encodeCompositeCursor(lastRow.cursor_ts, lastRow.message_id)
        : undefined
      : parsedCursor && lastRow
        ? encodeCompositeCursor(lastRow.cursor_ts, lastRow.message_id)
        : undefined;

    return {
      data,
      pagination: {
        hasMore,
        ...(nextCursor !== undefined && { nextCursor }),
        ...(previousCursor !== undefined && { previousCursor }),
      },
    };
  }

  private async withTransaction<T>(
    requestPath: string,
    fn: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    return withRetry(
      async () => {
        const client: PoolClient = await pool.connect();
        try {
          await client.query('BEGIN');
          const result = await fn(client);
          await client.query('COMMIT');
          return result;
        } catch (error) {
          await client.query('ROLLBACK').catch(() => undefined);
          throw error;
        } finally {
          client.release();
        }
      },
      {
        signal: shutdownController.signal,
        requestPath,
      },
    );
  }

  private async markIncomingInboxMessagesRead(
    client: PoolClient,
    viewerId: string,
    conversationKey: string,
    state: { unread_count: number; last_read_at: Date | string | null },
  ): Promise<{ markedCount: number; readAt: string | null }> {
    const markedRes = await client.query<{
      message_id: string;
      created_at: Date | string;
      read_at: Date | string;
    }>(
      `UPDATE messages
       SET is_read = TRUE,
           read_at = COALESCE(read_at, CURRENT_TIMESTAMP),
           updated_at = CURRENT_TIMESTAMP
       WHERE conversation_key = $1
         AND recipient_id = $2
         AND is_read = FALSE
         AND deleted_by_recipient = FALSE
       RETURNING message_id, created_at, read_at`,
      [conversationKey, viewerId],
    );

    if (markedRes.rows.length > 0) {
      const latestMarked = markedRes.rows.reduce((best, curr) => {
        const bestTime = new Date(best.created_at).getTime();
        const currTime = new Date(curr.created_at).getTime();
        if (currTime !== bestTime) {
          return currTime > bestTime ? curr : best;
        }
        return curr.message_id > best.message_id ? curr : best;
      });

      await client.query(
        `UPDATE conversation_user_state
         SET unread_count = 0,
             last_read_message_id = $3,
             last_read_at = $4,
             updated_at = CURRENT_TIMESTAMP
         WHERE user_id = $1 AND conversation_key = $2`,
        [viewerId, conversationKey, latestMarked.message_id, latestMarked.read_at],
      );

      return {
        markedCount: markedRes.rows.length,
        readAt: toIsoString(latestMarked.read_at),
      };
    }

    if (state.unread_count !== 0) {
      await client.query(
        `UPDATE conversation_user_state
         SET unread_count = 0,
             updated_at = CURRENT_TIMESTAMP
         WHERE user_id = $1 AND conversation_key = $2`,
        [viewerId, conversationKey],
      );
    }

    return {
      markedCount: 0,
      readAt: state.last_read_at ? toIsoString(state.last_read_at) : null,
    };
  }

  /**
   * Idempotently mark all incoming non-deleted messages in an `'inbox'` conversation as read
   * and zero the caller's `unread_count` inside a retryable transaction. Rejects pending
   * `'request'` threads (`403`) so previews never trigger read receipts.
   *
   * @returns Count of newly marked messages and effective `readAt` timestamp
   * @throws AppError `403` when the conversation is a pending message request
   */
  async markConversationAsRead(
    viewerId: string,
    otherUserId: string,
  ): Promise<{ markedCount: number; readAt: string | null }> {
    const conversationKey = buildConversationKey(viewerId, otherUserId);

    return this.withTransaction('MessageModel.markConversationAsRead', async (client) => {
      const stateRes = await client.query<{
        inbox_status: TInboxStatus;
        unread_count: number;
        last_read_at: Date | string | null;
      }>(
        `SELECT inbox_status, unread_count, last_read_at
         FROM conversation_user_state
         WHERE user_id = $1 AND conversation_key = $2
         FOR UPDATE`,
        [viewerId, conversationKey],
      );

      const state = stateRes.rows[0];
      if (!state) {
        return { markedCount: 0, readAt: null };
      }

      if (state.inbox_status !== 'inbox') {
        throw new AppError('Cannot mark a pending message request as read', 403);
      }

      return this.markIncomingInboxMessagesRead(client, viewerId, conversationKey, state);
    });
  }

  /**
   * Idempotently mark a single incoming message as read (`recipient_id = viewerId`) and
   * decrement `conversation_user_state.unread_count` inside a transaction that locks
   * `conversation_user_state` before `messages` to avoid deadlocks. Preserves original `readAt`
   * on repeat calls and rejects sender, non-party, or `'request'` access (`403`).
   *
   * @returns Message read receipt status and immutable `readAt` timestamp
   * @throws AppError `404` if missing or deleted for recipient; `403` if sender, non-party, or request
   */
  async markMessageAsRead(
    viewerId: string,
    messageId: string,
  ): Promise<{ messageId: string; isRead: true; readAt: string }> {
    return this.withTransaction('MessageModel.markMessageAsRead', async (client) => {
      const lookupRes = await client.query<{
        conversation_key: string;
        recipient_id: string | null;
        deleted_by_recipient: boolean;
      }>(
        `SELECT conversation_key, recipient_id, deleted_by_recipient
         FROM messages
         WHERE message_id = $1`,
        [messageId],
      );

      const initialRow = lookupRes.rows[0];
      if (!initialRow) {
        throw new AppError('Message not found', 404);
      }
      if (initialRow.recipient_id?.toLowerCase() !== viewerId.toLowerCase()) {
        throw new AppError('You are not authorized to mark this message as read', 403);
      }
      if (initialRow.deleted_by_recipient) {
        throw new AppError('Message not found', 404);
      }

      // Lock conversation_user_state before messages to maintain consistent lock order
      const stateRes = await client.query<{ inbox_status: TInboxStatus }>(
        `SELECT inbox_status
         FROM conversation_user_state
         WHERE user_id = $1 AND conversation_key = $2
         FOR UPDATE`,
        [viewerId, initialRow.conversation_key],
      );

      const state = stateRes.rows[0];
      if (!state || state.inbox_status !== 'inbox') {
        throw new AppError('Cannot mark a pending message request as read', 403);
      }

      const lockedMsgRes = await client.query<{
        message_id: string;
        is_read: boolean;
        read_at: Date | string | null;
        deleted_by_recipient: boolean;
      }>(
        `SELECT message_id, is_read, read_at, deleted_by_recipient
         FROM messages
         WHERE message_id = $1
         FOR UPDATE`,
        [messageId],
      );

      const lockedMsg = lockedMsgRes.rows[0];
      if (!lockedMsg || lockedMsg.deleted_by_recipient) {
        throw new AppError('Message not found', 404);
      }

      if (lockedMsg.is_read && lockedMsg.read_at) {
        return {
          messageId: lockedMsg.message_id,
          isRead: true,
          readAt: toIsoString(lockedMsg.read_at),
        };
      }

      const updatedMsgRes = await client.query<{
        message_id: string;
        read_at: Date | string;
      }>(
        `UPDATE messages
         SET is_read = TRUE,
             read_at = COALESCE(read_at, CURRENT_TIMESTAMP),
             updated_at = CURRENT_TIMESTAMP
         WHERE message_id = $1
         RETURNING message_id, read_at`,
        [messageId],
      );
      const updatedMsg = updatedMsgRes.rows[0];

      await client.query(
        `UPDATE conversation_user_state
         SET unread_count = GREATEST(unread_count - 1, 0),
             last_read_message_id = $3,
             last_read_at = $4,
             updated_at = CURRENT_TIMESTAMP
         WHERE user_id = $1 AND conversation_key = $2`,
        [viewerId, initialRow.conversation_key, updatedMsg.message_id, updatedMsg.read_at],
      );

      return {
        messageId: updatedMsg.message_id,
        isRead: true,
        readAt: toIsoString(updatedMsg.read_at),
      };
    });
  }

  /**
   * Idempotently soft-delete a message for only the requesting participant (`sender_id` or
   * `recipient_id`) inside a transaction that locks `conversation_user_state` before `messages`.
   * Preserves `is_read`/`read_at` and the peer's copy, decrements recipient `unread_count` when
   * deleting an unread incoming message, and refreshes `last_visible_message_id` (clearing it
   * to `NULL` so empty threads disappear from the caller's inbox).
   *
   * @returns Confirmation `{ messageId, deleted: true }`
   * @throws AppError `404` when missing, or `403` when caller is neither sender nor recipient
   */
  async softDeleteMessage(
    viewerId: string,
    messageId: string,
  ): Promise<{ messageId: string; deleted: true }> {
    const normalizedViewer = viewerId.toLowerCase();

    return this.withTransaction('MessageModel.softDeleteMessage', async (client) => {
      const lookupRes = await client.query<{
        message_id: string;
        conversation_key: string;
        sender_id: string | null;
        recipient_id: string | null;
      }>(
        `SELECT message_id, conversation_key, sender_id, recipient_id
         FROM messages
         WHERE message_id = $1`,
        [messageId],
      );

      const initialRow = lookupRes.rows[0];
      if (!initialRow) {
        throw new AppError('Message not found', 404);
      }

      const isSender = initialRow.sender_id?.toLowerCase() === normalizedViewer;
      const isRecipient = initialRow.recipient_id?.toLowerCase() === normalizedViewer;
      if (!isSender && !isRecipient) {
        throw new AppError('You are not authorized to delete this message', 403);
      }

      // Lock conversation_user_state before messages to prevent deadlocks
      const stateRes = await client.query<{
        last_visible_message_id: string | null;
        unread_count: number;
      }>(
        `SELECT last_visible_message_id, unread_count
         FROM conversation_user_state
         WHERE user_id = $1 AND conversation_key = $2
         FOR UPDATE`,
        [viewerId, initialRow.conversation_key],
      );
      const state = stateRes.rows[0];

      const lockedRes = await client.query<{
        message_id: string;
        is_read: boolean;
        deleted_by_sender: boolean;
        deleted_by_recipient: boolean;
      }>(
        `SELECT message_id, is_read, deleted_by_sender, deleted_by_recipient
         FROM messages
         WHERE message_id = $1
         FOR UPDATE`,
        [messageId],
      );
      const locked = lockedRes.rows[0];
      if (!locked) {
        throw new AppError('Message not found', 404);
      }

      const alreadyDeleted = isSender ? locked.deleted_by_sender : locked.deleted_by_recipient;
      if (alreadyDeleted) {
        return { messageId: locked.message_id, deleted: true };
      }

      const updateFlagSql = isSender
        ? `UPDATE messages
           SET deleted_by_sender = TRUE,
               updated_at = CURRENT_TIMESTAMP
           WHERE message_id = $1`
        : `UPDATE messages
           SET deleted_by_recipient = TRUE,
               updated_at = CURRENT_TIMESTAMP
           WHERE message_id = $1`;
      await client.query(updateFlagSql, [messageId]);

      if (state) {
        const unreadDecrement = isRecipient && !locked.is_read ? 1 : 0;

        if (state.last_visible_message_id === messageId) {
          const nextVisible = await this.findLatestVisibleMessage(
            client,
            initialRow.conversation_key,
            viewerId,
          );

          await client.query(
            `UPDATE conversation_user_state
             SET unread_count = GREATEST(unread_count - $3, 0),
                 last_visible_message_id = $4,
                 last_visible_message_at = $5,
                 updated_at = CURRENT_TIMESTAMP
             WHERE user_id = $1 AND conversation_key = $2`,
            [
              viewerId,
              initialRow.conversation_key,
              unreadDecrement,
              nextVisible ? nextVisible.message_id : null,
              nextVisible ? nextVisible.created_at : null,
            ],
          );
        } else if (unreadDecrement > 0) {
          await client.query(
            `UPDATE conversation_user_state
             SET unread_count = GREATEST(unread_count - 1, 0),
                 updated_at = CURRENT_TIMESTAMP
             WHERE user_id = $1 AND conversation_key = $2`,
            [viewerId, initialRow.conversation_key],
          );
        }
      }

      return { messageId: locked.message_id, deleted: true };
    });
  }

  private async findLatestVisibleMessage(
    client: PoolClient,
    conversationKey: string,
    viewerId: string,
  ): Promise<{ message_id: string; created_at: Date | string } | undefined> {
    const res = await client.query<{ message_id: string; created_at: Date | string }>(
      `SELECT message_id, created_at
       FROM messages
       WHERE conversation_key = $1
         AND (sender_id IS DISTINCT FROM $2 OR deleted_by_sender = FALSE)
         AND (recipient_id IS DISTINCT FROM $2 OR deleted_by_recipient = FALSE)
       ORDER BY created_at DESC, message_id DESC
       LIMIT 1`,
      [conversationKey, viewerId],
    );
    return res.rows[0];
  }

  /**
   * Fetch keyset-paginated pending message-request conversations (`inbox_status = 'request'`).
   *
   * @returns Most-recent-first page of `TConversation` request entries
   */
  async getMessageRequests(
    userId: string,
    options: Omit<TListConversationsOptions, 'inboxStatus'> = {},
  ): Promise<IPaginatedResult<TConversation>> {
    return this.getConversations(userId, { ...options, inboxStatus: 'request' });
  }

  /**
   * Promote a pending message request to `'inbox'`, mark all incoming non-deleted messages
   * read, and zero `unread_count` inside a retryable transaction.
   *
   * @returns Promoted conversation key and updated `'inbox'` status
   * @throws AppError `404` when no pending request exists for that sender
   */
  async acceptMessageRequest(
    viewerId: string,
    senderUserId: string,
  ): Promise<{ conversationKey: string; inboxStatus: 'inbox' }> {
    const conversationKey = buildConversationKey(viewerId, senderUserId);

    return this.withTransaction('MessageModel.acceptMessageRequest', async (client) => {
      const stateRes = await client.query<{
        inbox_status: TInboxStatus;
        unread_count: number;
        last_read_at: Date | string | null;
      }>(
        `SELECT inbox_status, unread_count, last_read_at
         FROM conversation_user_state
         WHERE user_id = $1 AND conversation_key = $2
         FOR UPDATE`,
        [viewerId, conversationKey],
      );

      const state = stateRes.rows[0];
      if (!state || state.inbox_status !== 'request') {
        throw new AppError('Message request not found', 404);
      }

      await client.query(
        `UPDATE conversation_user_state
         SET inbox_status = 'inbox',
             updated_at = CURRENT_TIMESTAMP
         WHERE user_id = $1 AND conversation_key = $2`,
        [viewerId, conversationKey],
      );

      await this.markIncomingInboxMessagesRead(client, viewerId, conversationKey, state);

      return { conversationKey, inboxStatus: 'inbox' };
    });
  }

  /**
   * Decline a pending message request by soft-deleting incoming messages on the recipient's side
   * without setting `is_read`/`read_at`, zeroing `unread_count`, and recomputing
   * `last_visible_message_id` while retaining `'request'` routing for future non-blocked DMs.
   *
   * @returns Declined confirmation with canonical `conversationKey`
   * @throws AppError `404` when no pending request exists for that sender
   */
  async declineMessageRequest(
    viewerId: string,
    senderUserId: string,
  ): Promise<{ conversationKey: string; declined: true }> {
    const conversationKey = buildConversationKey(viewerId, senderUserId);

    return this.withTransaction('MessageModel.declineMessageRequest', async (client) => {
      // Lock conversation_user_state before updating messages (consistent lock order)
      const stateRes = await client.query<{ inbox_status: TInboxStatus }>(
        `SELECT inbox_status
         FROM conversation_user_state
         WHERE user_id = $1 AND conversation_key = $2
         FOR UPDATE`,
        [viewerId, conversationKey],
      );

      const state = stateRes.rows[0];
      if (!state || state.inbox_status !== 'request') {
        throw new AppError('Message request not found', 404);
      }

      await client.query(
        `UPDATE messages
         SET deleted_by_recipient = TRUE,
             updated_at = CURRENT_TIMESTAMP
         WHERE conversation_key = $1
           AND recipient_id = $2
           AND deleted_by_recipient = FALSE`,
        [conversationKey, viewerId],
      );

      const nextVisible = await this.findLatestVisibleMessage(client, conversationKey, viewerId);

      await client.query(
        `UPDATE conversation_user_state
         SET unread_count = 0,
             last_visible_message_id = $3,
             last_visible_message_at = $4,
             updated_at = CURRENT_TIMESTAMP
         WHERE user_id = $1 AND conversation_key = $2`,
        [
          viewerId,
          conversationKey,
          nextVisible ? nextVisible.message_id : null,
          nextVisible ? nextVisible.created_at : null,
        ],
      );

      return { conversationKey, declined: true };
    });
  }

  /**
   * Fetch keyset-paginated users currently blocked by `blockerId`, ordered most-recently-blocked first.
   *
   * @returns Page of `TBlockEntry` items with opaque composite cursors
   * @throws AppError `400` if `cursor` is malformed
   */
  async listBlockedUsers(
    blockerId: string,
    options: TListBlocksOptions = {},
  ): Promise<IPaginatedResult<TBlockEntry>> {
    const rawLimit = options.limit ?? DEFAULT_CONVERSATION_LIMIT;
    const limit = Math.min(Math.max(1, Math.trunc(rawLimit)), MAX_CONVERSATION_LIMIT);
    const direction = options.direction === 'previous' ? 'previous' : 'next';
    const parsedCursor = options.cursor ? decodeCompositeCursor(options.cursor) : null;
    const isBackward = direction === 'previous' && Boolean(parsedCursor);

    const params: unknown[] = [blockerId];
    let cursorClause = '';
    const orderClause = isBackward
      ? 'ORDER BY ub.created_at ASC, ub.blocked_id ASC'
      : 'ORDER BY ub.created_at DESC, ub.blocked_id DESC';

    if (parsedCursor) {
      params.push(parsedCursor.ts, parsedCursor.id);
      cursorClause = isBackward
        ? 'AND (ub.created_at, ub.blocked_id) > ($2::timestamptz, $3::uuid)'
        : 'AND (ub.created_at, ub.blocked_id) < ($2::timestamptz, $3::uuid)';
    }

    params.push(limit + 1);
    const limitParamRef = `$${params.length}`;

    const result: QueryResult<TBlockRow> = await pool.query(
      `SELECT
         ub.blocked_id,
         u.user_name,
         u.first_name,
         u.last_name,
         u.picture,
         ub.created_at,
         to_char(
           ub.created_at AT TIME ZONE 'UTC',
           'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
         ) AS cursor_ts
       FROM user_blocks ub
       INNER JOIN users u
         ON u.user_id = ub.blocked_id
       WHERE ub.blocker_id = $1
         ${cursorClause}
       ${orderClause}
       LIMIT ${limitParamRef}`,
      params,
    );

    const hasMore = result.rows.length > limit;
    const slicedRows = result.rows.slice(0, limit);
    if (isBackward) {
      slicedRows.reverse();
    }

    const data: TBlockEntry[] = slicedRows.map((row) => ({
      blockedUserId: row.blocked_id,
      userName: row.user_name,
      firstName: row.first_name,
      lastName: row.last_name,
      picture: row.picture,
      createdAt: toIsoString(row.created_at),
    }));

    const firstRow = slicedRows[0];
    const lastRow = slicedRows[slicedRows.length - 1];

    const nextCursor = isBackward
      ? lastRow
        ? encodeCompositeCursor(lastRow.cursor_ts, lastRow.blocked_id)
        : undefined
      : hasMore && lastRow
        ? encodeCompositeCursor(lastRow.cursor_ts, lastRow.blocked_id)
        : undefined;

    const previousCursor = isBackward
      ? hasMore && firstRow
        ? encodeCompositeCursor(firstRow.cursor_ts, firstRow.blocked_id)
        : undefined
      : parsedCursor && firstRow
        ? encodeCompositeCursor(firstRow.cursor_ts, firstRow.blocked_id)
        : undefined;

    return {
      data,
      pagination: {
        hasMore,
        ...(nextCursor !== undefined && { nextCursor }),
        ...(previousCursor !== undefined && { previousCursor }),
      },
    };
  }

  /**
   * Idempotently block a target user from exchanging future DMs with `blockerId` while
   * preserving existing message history.
   *
   * @returns Confirmation `{ blockedUserId, blocked: true }`
   * @throws AppError `422` on self-block, or `404` if target user does not exist
   */
  async blockUser(
    blockerId: string,
    targetUserId: string,
  ): Promise<{ blockedUserId: string; blocked: true }> {
    if (blockerId.toLowerCase() === targetUserId.toLowerCase()) {
      throw new AppError('Cannot block yourself', 422);
    }

    return this.withTransaction('MessageModel.blockUser', async (client) => {
      const targetCheck = await client.query<{ user_id: string }>(
        `SELECT user_id FROM users WHERE user_id = $1 LIMIT 1`,
        [targetUserId],
      );
      if ((targetCheck.rowCount ?? 0) === 0) {
        throw new AppError('User not found', 404);
      }

      await client.query(
        `INSERT INTO user_blocks (blocker_id, blocked_id)
         VALUES ($1, $2)
         ON CONFLICT (blocker_id, blocked_id) DO NOTHING`,
        [blockerId, targetUserId],
      );

      return { blockedUserId: targetUserId, blocked: true };
    });
  }

  /**
   * Idempotently remove a DM block while preserving existing message history and inbox routing state.
   *
   * @returns Confirmation `{ blockedUserId, blocked: false }`
   */
  async unblockUser(
    blockerId: string,
    targetUserId: string,
  ): Promise<{ blockedUserId: string; blocked: false }> {
    await pool.query(`DELETE FROM user_blocks WHERE blocker_id = $1 AND blocked_id = $2`, [
      blockerId,
      targetUserId,
    ]);
    return { blockedUserId: targetUserId, blocked: false };
  }
}
