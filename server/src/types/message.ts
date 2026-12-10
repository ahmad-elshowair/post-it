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

// ───── CONVERSATION KEY HELPER ──────────────────────────────

/**
 * Derive the canonical 73-character conversation key for an unordered user pair.
 *
 * @param userA - First participant UUID
 * @param userB - Second participant UUID
 * @returns Lowercased sorted `uuidA:uuidB` key
 */
export function buildConversationKey(userA: string, userB: string): string {
  const a = userA.toLowerCase();
  const b = userB.toLowerCase();
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}
