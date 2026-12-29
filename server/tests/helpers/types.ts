import type { Pool } from 'pg';
import type { Test } from 'supertest';

// ───── SHARED TEST TYPES ──────────────────────────────

export type TTestDatabaseSettings = {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
};

export type TPreflightProblem = {
  message: string;
  fixCommand: string;
};

export type TCoverageLayer = 'utilities' | 'models' | 'controllers' | 'middlewares' | 'routes';

export type TMetricThresholds = {
  statements: number;
  branches: number;
  functions: number;
  lines: number;
};

export type TMeasuredSet = {
  layer: TCoverageLayer;
  files: readonly string[];
  threshold: number;
  perMetric?: TMetricThresholds;
};

export type TResetTarget = Pick<Pool, 'query'> & {
  options: { database?: string };
};

export type TApiClient = {
  get(path: string): Test;
  post(path: string): Test;
  patch(path: string): Test;
  put(path: string): Test;
  delete(path: string): Test;
};

// ───── FIXTURE ROW TYPES ──────────────────────────────

export type TUserRow = {
  user_id: string;
  user_name: string;
  email: string;
  password: string;
  first_name: string | null;
  last_name: string | null;
  picture?: string;
  cover?: string;
  is_admin?: boolean;
  bio?: string;
  city?: string;
  home_town?: string;
  marital_status?: string;
  number_of_followers?: number;
  number_of_followings?: number;
  is_online?: boolean;
  created_at?: Date | string;
  updated_at?: Date | string;
};

export type TPostRow = {
  post_id: string;
  user_id: string;
  description: string | null;
  image?: string;
  number_of_likes?: number;
  number_of_comments?: number;
  number_of_shares?: number;
  number_of_bookmarks?: number;
  created_at?: Date | string;
  updated_at: Date | string;
};

export type TCommentRow = {
  comment_id: string;
  post_id: string;
  user_id: string;
  content: string;
  parent_comment_id?: string | null;
  created_at: Date | string;
  updated_at?: Date | string;
};

export type TShareRow = {
  share_id: string;
  user_id: string;
  original_post_id: string;
  commentary: string | null;
  created_at: Date | string;
};

export type TFollowRow = {
  id: string;
  user_id_following: string;
  user_id_followed: string;
  created_on: Date | string;
};

export type TMessageRow = {
  message_id: string;
  conversation_key: string;
  sender_id: string | null;
  recipient_id: string | null;
  content: string;
  image_url?: string | null;
  link_preview_id?: string | null;
  is_read?: boolean;
  read_at?: Date | string | null;
  deleted_by_sender?: boolean;
  deleted_by_recipient?: boolean;
  created_at: Date | string;
  updated_at?: Date | string;
};

export type TConversationStateRow = {
  user_id: string;
  conversation_key: string;
  other_user_id: string | null;
  inbox_status: 'inbox' | 'request';
  last_read_message_id?: string | null;
  last_read_at?: Date | string | null;
  unread_count: number;
  last_visible_message_id: string | null;
  last_visible_message_at: Date | string | null;
  updated_at?: Date | string;
};

export type TBlockRow = {
  blocker_id: string;
  blocked_id: string;
  created_at?: Date | string;
};

export type TLikeRow = {
  like_id: string;
  user_id: string;
  post_id: string;
  created_at: Date | string;
};

export type TBookmarkRow = {
  bookmark_id: string;
  user_id: string;
  post_id: string;
  created_at: Date | string;
};

// `inject('mediaDir')` and `inject('uploadDir')` are typed from here; tests/helpers/globalSetup.ts provides both.
declare module 'vitest' {
  interface ProvidedContext {
    mediaDir: string;
    uploadDir: string;
  }
}
