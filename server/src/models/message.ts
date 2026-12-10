import { PoolClient, QueryResult } from 'pg';
import pool from '../database/pool.js';
import type { IPaginatedResult } from '../interfaces/IPagination.js';
import {
  buildConversationKey,
  DELETED_USER_DISPLAY_NAME,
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
}
