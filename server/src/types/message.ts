import type { Readable } from 'node:stream';

// ───── DIRECT MESSAGE DOMAIN TYPES ──────────────────────────────

export type TInboxStatus = 'inbox' | 'request';

export type TDmMediaNamespace = 'attachments' | 'previews';

export const DELETED_USER_DISPLAY_NAME = '[deleted user]' as const;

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
  userName: string;
  firstName: string | null;
  lastName: string | null;
  picture: string | null;
  isDeleted: boolean;
};

export type TConversation = {
  conversationKey: string;
  inboxStatus: TInboxStatus;
  otherParticipant: TOtherParticipant;
  lastMessage: {
    id: string;
    senderId: string | null;
    contentPreview: string;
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

export type TSavedMedia = {
  filename: string;
  publicPath: string;
};

export type TMediaReadResult = {
  stream: Readable;
  contentType: string;
  size: number;
};

// ───── CONVERSATION KEY HELPER ──────────────────────────────

/**
 * Derive the deterministic, order-independent 73-character `uuidA:uuidB` key for
 * a DM pair. Persisted on messages so threads remain grouped even if a participant
 * account is deleted and `sender_id`/`recipient_id` becomes `NULL`.
 *
 * @returns Lowercased sorted `uuidA:uuidB` conversation key
 */
export function buildConversationKey(userA: string, userB: string): string {
  const a = userA.toLowerCase();
  const b = userB.toLowerCase();
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}
