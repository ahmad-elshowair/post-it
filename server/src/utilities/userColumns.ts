// ───── USER COLUMNS ──────────────────────────────

// Every column of `users`, in the order the table returns them, less the ones a response must never carry.
// Spelled out here and not read from the table, so that a column added later never reaches a response by itself.

export const SELF_USER_COLUMNS =
  'user_id, user_name, first_name, last_name, email, picture, cover, is_admin, bio, city, home_town, ' +
  'marital_status, number_of_followers, number_of_followings, is_online, created_at, updated_at';

export const PUBLIC_USER_COLUMNS =
  'user_id, user_name, first_name, last_name, picture, cover, is_admin, bio, city, home_town, ' +
  'marital_status, number_of_followers, number_of_followings, is_online, created_at, updated_at';
