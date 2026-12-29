import dotenv from 'dotenv';

dotenv.config();

// ───── DATABASE VARIABLES BY MODE ──────────────────────────────

type TDatabaseVariable = 'PORT' | 'HOST' | 'USER' | 'PASSWORD' | 'DATABASE';

// FR-007: under test the database settings come from the suite's own variables, so no PG_* value of server/.env or
// of the shell can name a database.
const databaseVariable = (name: TDatabaseVariable): string | undefined =>
  process.env[`${process.env.NODE_ENV === 'test' ? 'TEST_PG' : 'PG'}_${name}`];

/** A value that is unset, malformed, fractional, zero or negative leaves the setting at `fallback`. */
const parsePositiveInt = (raw: string | undefined, fallback: number): number => {
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

export default {
  // ───── SERVER CONFIGURATION ──────────────────────────────
  port: Number(process.env.PORT),
  base_url: String(process.env.BASE_URL),
  client_url_dev: String(process.env.CLIENT_URL_DEV),
  client_url_prod: String(process.env.CLIENT_URL_PROD),
  node_env: String(process.env.NODE_ENV),

  // ───── POSTGRESQL DATABASE CONFIGURATION ──────────────────────────────
  pg_port: Number(databaseVariable('PORT')),
  pg_host: databaseVariable('HOST'),
  pg_user: databaseVariable('USER'),
  pg_password: databaseVariable('PASSWORD'),
  pg_database: databaseVariable('DATABASE'),
  db_pool_max: parsePositiveInt(process.env.DB_POOL_MAX, 20),
  db_connection_timeout_ms: parsePositiveInt(process.env.DB_CONNECTION_TIMEOUT_MS, 5000),
  db_idle_timeout_ms: parsePositiveInt(process.env.DB_IDLE_TIMEOUT_MS, 30000),

  // ───── AUTHENTICATION SECURITY SETTINGS ──────────────────────────────
  jwt_access_secret: String(process.env.JWT_ACCESS_SECRET),
  jwt_refresh_secret: String(process.env.JWT_REFRESH_SECRET),

  // ───── PASSWORD HASHING SETTINGS ──────────────────────────────
  salt: Number(process.env.SALT_ROUNDS),
  pepper: process.env.PEPPER,

  // ───── TOKEN EXPIRATION SETTINGS (IN MINUTES/DAYS) ──────────────────────────────
  access_token_expiry: process.env.ACCESS_TOKEN_EXPIRY as '15m',
  refresh_token_expiry: process.env.REFRESH_TOKEN_EXPIRY as '7d',

  // ───── ENHANCED SECURITY FEATURES ──────────────────────────────
  csrf_protection_enabled: process.env.CSRF_PROTECTION_ENABLED !== 'false',

  // ───── COOKIE SECURITY SETTINGS ──────────────────────────────
  cookie_secure: process.env.NODE_ENV === 'production' || process.env.COOKIE_SECURE === 'true',
  cookie_same_site: process.env.COOKIE_SAME_SITE || 'strict',

  // ───── TOKEN SECURITY SETTINGS ──────────────────────────────
  token_issuer: process.env.TOKEN_ISSUER || 'chat-it-api',
  token_audience: process.env.TOKEN_AUDIENCE || 'chat-it-client',

  // ───── REDIS CONFIGURATION ──────────────────────────────
  redisUrl: String(process.env.REDIS_URL || 'redis://localhost:6379'),

  // ───── RATE LIMITING (TIERED THRESHOLDS) ──────────────────────────────
  rate_limit_global_window_ms: Number(process.env.RATE_LIMIT_GLOBAL_WINDOW_MS || 60000), // 1 minute
  rate_limit_global_max_requests: Number(process.env.RATE_LIMIT_GLOBAL_MAX || 150), // 150 requests per minute

  // ───── AUTH GROUP LIMITING (REGISTRATION, LOGIN, PASSWORD RESET) ──────────────────────────────
  rate_limit_auth_window_ms: Number(process.env.RATE_LIMIT_AUTH_WINDOW_MS || 900000), // 15 minutes
  rate_limit_auth_max_requests: Number(process.env.RATE_LIMIT_AUTH_MAX || 5), // 5 attempts per 15 minutes

  // ───── TOKEN REFRESH LIMITING (SESSION RENEWALS) ──────────────────────────────
  rate_limit_refresh_window_ms: Number(process.env.RATE_LIMIT_REFRESH_WINDOW_MS || 60000), // 1 minute
  rate_limit_refresh_max_requests: Number(process.env.RATE_LIMIT_REFRESH_MAX || 30), // 30 requests per minute

  // ───── CONTENT CREATION GROUP LIMITING (POSTS, COMMENTS) ──────────────────────────────
  rate_limit_content_window_ms: Number(process.env.RATE_LIMIT_CONTENT_WINDOW_MS || 60000), // 1 minute
  rate_limit_content_max_requests: Number(process.env.RATE_LIMIT_CONTENT_MAX || 25), // 25 posts/comments per minute

  // ───── UPLOAD LIMITING (ONE TIER OF ITS OWN, PER AUTHENTICATED USER) ──────────────────────────────
  rate_limit_upload_window_ms: parsePositiveInt(process.env.RATE_LIMIT_UPLOAD_WINDOW_MS, 60000), // 1 minute
  rate_limit_upload_max_requests: parsePositiveInt(process.env.RATE_LIMIT_UPLOAD_MAX, 10), // 10 uploads per minute

  // ───── FILE UPLOAD SETTINGS ──────────────────────────────
  upload_max_size_bytes: Number(process.env.UPLOAD_MAX_SIZE_BYTES || 5242880), // 5MB
  upload_allowed_mimes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
  upload_allowed_folders: ['posts', 'profiles', 'covers'],
  upload_storage_dir: process.env.UPLOAD_STORAGE_DIR || 'public/images',

  // ───── TAG HASHTAG SETTINGS ──────────────────────────────
  tag_trending_window_hours: Number(process.env.TAG_TRENDING_WINDOW_HOURS || 24),
  rate_limit_tag_search_window_ms: Number(process.env.RATE_LIMIT_TAG_SEARCH_WINDOW_MS || 60000),
  rate_limit_tag_search_max: Number(process.env.RATE_LIMIT_TAG_SEARCH_MAX || 30),

  // ───── SESSION MANAGEMENT ──────────────────────────────
  enable_token_rotation: process.env.ENABLE_TOKEN_ROTATION !== 'false',
  enable_fingerprinting: process.env.ENABLE_FINGERPRINTING !== 'false',

  // ───── DIRECT MESSAGES & LINK PREVIEW SETTINGS ──────────────────────────────
  dm_storage_dir: process.env.DM_STORAGE_DIR || 'storage/dm-media',
  dm_allowed_image_mimes: ['image/jpeg', 'image/png', 'image/webp'],
  link_preview_connect_timeout_ms: Number(process.env.LINK_PREVIEW_CONNECT_TIMEOUT_MS || 3000),
  link_preview_read_timeout_ms: Number(process.env.LINK_PREVIEW_READ_TIMEOUT_MS || 5000),
  link_preview_max_redirects: Number(process.env.LINK_PREVIEW_MAX_REDIRECTS || 3),
  link_preview_max_html_bytes: Number(process.env.LINK_PREVIEW_MAX_HTML_BYTES || 1048576),
  link_preview_cache_ttl_days: Number(process.env.LINK_PREVIEW_CACHE_TTL_DAYS || 7),
  link_preview_cache_max_rows: Number(process.env.LINK_PREVIEW_CACHE_MAX_ROWS || 10000),
};
