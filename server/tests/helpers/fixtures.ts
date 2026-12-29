import { randomBytes, randomUUID } from 'node:crypto';
import { faker } from '@faker-js/faker';
import type { QueryResultRow } from 'pg';
import config from '../../src/configs/config.js';
import pool from '../../src/database/pool.js';
import { buildConversationKey } from '../../src/types/message.js';
import passwords from '../../src/utilities/passwords.js';
import { generateToken, hashFingerprint } from '../../src/utilities/tokens.js';
import type {
  TBlockRow,
  TBookmarkRow,
  TCommentRow,
  TConversationStateRow,
  TFollowRow,
  TLikeRow,
  TMessageRow,
  TPostRow,
  TShareRow,
  TUserRow,
} from './types.js';

// ───── TIME & UNIQUENESS HELPERS ──────────────────────────────

export const T0 = new Date('2026-01-01T00:00:00.000Z');

/** Return an instant `minutes` after `T0`. */
export function at(minutes: number): Date {
  return new Date(T0.getTime() + minutes * 60_000);
}

let sequence = 0;
let cachedPasswordHash: string | null = null;

const nextTag = (): string => {
  sequence += 1;
  return `${sequence}_${randomBytes(3).toString('hex')}`;
};

/** The password of every user a fixture creates. */
export const TEST_PASSWORD = 'TestPassword123!';

// Hashing once per process avoids paying bcrypt cost for every test user.
const sharedPasswordHash = (): string => {
  if (cachedPasswordHash === null) {
    cachedPasswordHash = passwords.hashPassword(TEST_PASSWORD);
  }
  return cachedPasswordHash;
};

const quoteIdentifier = (identifier: string): string => `"${identifier.replace(/"/g, '""')}"`;

// The columns come from the first row, so every row must carry the same keys.
async function insertRows<T extends QueryResultRow>(
  table: string,
  rows: readonly T[],
): Promise<T[]> {
  if (rows.length === 0) {
    return [];
  }

  const columns = Object.keys(rows[0]).filter((key) => rows[0][key] !== undefined);
  const params: unknown[] = [];
  const valueTuples = rows.map((row) => {
    const placeholders = columns.map((column) => {
      params.push(row[column]);
      return `$${params.length}`;
    });
    return `(${placeholders.join(', ')})`;
  });

  const columnList = columns.map(quoteIdentifier).join(', ');
  const sql = `INSERT INTO ${quoteIdentifier(table)} (${columnList}) VALUES ${valueTuples.join(', ')} RETURNING *`;
  const result = await pool.query<T>(sql, params);
  return result.rows;
}

async function insertOne<T extends QueryResultRow>(table: string, row: T): Promise<T> {
  const [inserted] = await insertRows(table, [row]);
  return inserted;
}

// ───── USERS ──────────────────────────────

/**
 * A `make*` function returns a plain row and writes nothing; the `create*` beside it inserts that row and
 * returns it as stored. Every field takes an override. User names never repeat, and e-mail addresses end in
 * `example.com`.
 */
export function makeUser(overrides?: Partial<TUserRow>): TUserRow {
  const tag = nextTag();
  return {
    user_id: randomUUID(),
    user_name: `user_${tag}`,
    email: `user_${tag}@example.com`,
    password: sharedPasswordHash(),
    first_name: faker.person.firstName().slice(0, 50),
    last_name: faker.person.lastName().slice(0, 50),
    ...overrides,
  };
}

export async function createUser(overrides?: Partial<TUserRow>): Promise<TUserRow> {
  return insertOne('users', makeUser(overrides));
}

export async function createUsers(
  count: number,
  overrides?: Partial<TUserRow>,
): Promise<TUserRow[]> {
  if (count <= 0) {
    return [];
  }
  const rows = Array.from({ length: count }, () => makeUser(overrides));
  return insertRows('users', rows);
}

// ───── POSTS ──────────────────────────────

/**
 * `updated_at` is set on purpose: a post inserted without one takes `now()`, and the feed orders and pages
 * by it.
 */
export function makePost(overrides?: Partial<TPostRow>): TPostRow {
  return {
    post_id: randomUUID(),
    user_id: overrides?.user_id ?? randomUUID(),
    description: faker.lorem.sentence().slice(0, 500),
    updated_at: T0,
    ...overrides,
  };
}

export async function createPost(overrides?: Partial<TPostRow>): Promise<TPostRow> {
  return insertOne('posts', makePost(overrides));
}

export async function createPosts(
  count: number,
  overrides?: Partial<TPostRow>,
): Promise<TPostRow[]> {
  if (count <= 0) {
    return [];
  }
  const rows = Array.from({ length: count }, () => makePost(overrides));
  return insertRows('posts', rows);
}

// ───── COMMENTS, SHARES & FOLLOWS ──────────────────────────────

export function makeComment(overrides?: Partial<TCommentRow>): TCommentRow {
  return {
    comment_id: randomUUID(),
    post_id: overrides?.post_id ?? randomUUID(),
    user_id: overrides?.user_id ?? randomUUID(),
    content: faker.lorem.sentence(),
    created_at: T0,
    ...overrides,
  };
}

export async function createComment(overrides?: Partial<TCommentRow>): Promise<TCommentRow> {
  return insertOne('comments', makeComment(overrides));
}

export function makeShare(overrides?: Partial<TShareRow>): TShareRow {
  return {
    share_id: randomUUID(),
    user_id: overrides?.user_id ?? randomUUID(),
    original_post_id: overrides?.original_post_id ?? randomUUID(),
    commentary: null,
    created_at: T0,
    ...overrides,
  };
}

/**
 * The two counter triggers on `shares` fire for this row as for any other, so `posts.number_of_shares` is
 * kept without `ShareModel`.
 */
export async function createShare(overrides?: Partial<TShareRow>): Promise<TShareRow> {
  return insertOne('shares', makeShare(overrides));
}

export function makeFollow(overrides?: Partial<TFollowRow>): TFollowRow {
  return {
    id: randomUUID(),
    user_id_following: overrides?.user_id_following ?? randomUUID(),
    user_id_followed: overrides?.user_id_followed ?? randomUUID(),
    created_on: T0,
    ...overrides,
  };
}

export async function createFollow(overrides?: Partial<TFollowRow>): Promise<TFollowRow> {
  return insertOne('follows', makeFollow(overrides));
}

// ───── DIRECT MESSAGES & BLOCKS ──────────────────────────────

/** `conversation_key` is derived from the two ids unless the override carries one. */
export function makeMessage(overrides?: Partial<TMessageRow>): TMessageRow {
  const senderId = overrides?.sender_id !== undefined ? overrides.sender_id : randomUUID();
  const recipientId = overrides?.recipient_id !== undefined ? overrides.recipient_id : randomUUID();
  const conversationKey =
    overrides?.conversation_key ??
    buildConversationKey(senderId ?? randomUUID(), recipientId ?? randomUUID());

  return {
    message_id: randomUUID(),
    conversation_key: conversationKey,
    sender_id: senderId,
    recipient_id: recipientId,
    content: faker.lorem.sentence().slice(0, 2000),
    created_at: T0,
    ...overrides,
  };
}

export async function createMessage(overrides?: Partial<TMessageRow>): Promise<TMessageRow> {
  return insertOne('messages', makeMessage(overrides));
}

/** `conversation_key` is derived from the two ids unless the override carries one. */
export function makeConversationState(
  overrides?: Partial<TConversationStateRow>,
): TConversationStateRow {
  const userId = overrides?.user_id ?? randomUUID();
  const otherUserId =
    overrides?.other_user_id !== undefined ? overrides.other_user_id : randomUUID();
  const conversationKey =
    overrides?.conversation_key ?? buildConversationKey(userId, otherUserId ?? randomUUID());

  return {
    user_id: userId,
    conversation_key: conversationKey,
    other_user_id: otherUserId,
    inbox_status: 'inbox',
    unread_count: 0,
    last_visible_message_id: null,
    last_visible_message_at: null,
    ...overrides,
  };
}

export async function createConversationState(
  overrides?: Partial<TConversationStateRow>,
): Promise<TConversationStateRow> {
  return insertOne('conversation_user_state', makeConversationState(overrides));
}

export function makeBlock(overrides?: Partial<TBlockRow>): TBlockRow {
  return {
    blocker_id: overrides?.blocker_id ?? randomUUID(),
    blocked_id: overrides?.blocked_id ?? randomUUID(),
    ...overrides,
  };
}

export async function createBlock(overrides?: Partial<TBlockRow>): Promise<TBlockRow> {
  return insertOne('user_blocks', makeBlock(overrides));
}

// ───── LIKES & BOOKMARKS ──────────────────────────────

export function makeLike(overrides?: Partial<TLikeRow>): TLikeRow {
  return {
    like_id: randomUUID(),
    user_id: overrides?.user_id ?? randomUUID(),
    post_id: overrides?.post_id ?? randomUUID(),
    created_at: T0,
    ...overrides,
  };
}

/**
 * The two counter triggers on `likes` fire for this row as for any other, so `posts.number_of_likes` is
 * kept without `LikeModel`.
 */
export async function createLike(overrides?: Partial<TLikeRow>): Promise<TLikeRow> {
  return insertOne('likes', makeLike(overrides));
}

export function makeBookmark(overrides?: Partial<TBookmarkRow>): TBookmarkRow {
  return {
    bookmark_id: randomUUID(),
    user_id: overrides?.user_id ?? randomUUID(),
    post_id: overrides?.post_id ?? randomUUID(),
    created_at: T0,
    ...overrides,
  };
}

/**
 * The two counter triggers on `bookmarks` fire for this row as for any other, so `posts.number_of_bookmarks`
 * is kept without `BookmarkModel`.
 */
export async function createBookmark(overrides?: Partial<TBookmarkRow>): Promise<TBookmarkRow> {
  return insertOne('bookmarks', makeBookmark(overrides));
}

// ───── ROLES ──────────────────────────────

export async function seededRoleId(roleName: string): Promise<string> {
  const role = await pool.query<{ role_id: string }>('SELECT role_id FROM roles WHERE name = $1', [
    roleName,
  ]);

  if (role.rowCount === 0) {
    throw new Error(`No role is named "${roleName}"`);
  }

  return role.rows[0].role_id;
}

/** Returns the id of the role granted. */
export async function grantRole(userId: string, roleName: string): Promise<string> {
  const roleId = await seededRoleId(roleName);
  await insertOne('user_roles', { user_id: userId, role_id: roleId });
  return roleId;
}

// ───── AUTH TOKENS ──────────────────────────────

export const TEST_FINGERPRINT = 'test-fingerprint';

/**
 * The token carries the hash of `TEST_FINGERPRINT`: `verifyAccessToken` refuses a token without one, and
 * `apiClient` sends the same value in `x-fingerprint`.
 */
export function mintAccessToken(userId: string): string {
  return generateToken(
    { id: userId, fingerprint: hashFingerprint(TEST_FINGERPRINT) },
    config.jwt_access_secret,
    config.access_token_expiry,
  );
}
