import type { Pool } from 'pg';
import config from '../configs/config.js';
import pool from '../database/pool.js';
import type { IMediaStorage } from '../interfaces/IMediaStorage.js';
import type { TLinkPreview } from '../types/message.js';
import type { TSafeFetchOptions, TSafeFetchResult } from '../types/ssrf.js';
import { shutdownController } from '../utilities/shutdown.js';
import { safeFetch, validateOutboundUrl } from '../utilities/ssrfGuard.js';
import { detectValidatedImageMime } from '../utilities/uploadValidation.js';
import mediaStorage from './mediaStorage.js';

// ───── CONSTANTS ──────────────────────────────

const MAX_CONCURRENT_UNFURLS = 5;
const MAX_QUEUED_URLS = 100;
const HTML_CONTENT_TYPES = ['text/html', 'application/xhtml+xml'] as const;
const URL_IN_TEXT_REGEX = /https?:\/\/[^\s<>"')]+/i;

const TRACKING_QUERY_PARAMS = new Set(['fbclid', 'gclid', 'mc_cid', 'mc_eid']);

// ───── URL & HTML PARSING HELPERS ──────────────────────────────

function stripTrailingPunctuation(raw: string): string {
  return raw.replace(/[.,!?;:]+$/, '');
}

/**
 * Extract the first HTTP(S) URL candidate from message text, stripping trailing
 * sentence punctuation (`.,!?;:`). V1 enforces at most one preview per message.
 *
 * @returns First extracted raw URL, or `null` when absent
 */
export function extractFirstUrl(content: string): string | null {
  const match = URL_IN_TEXT_REGEX.exec(content);
  if (!match) {
    return null;
  }

  const candidate = stripTrailingPunctuation(match[0]);
  return candidate.length > 0 ? candidate : null;
}

/**
 * Validate via `validateOutboundUrl` and canonically normalize a URL for cache
 * deduplication. Strips hash fragments, default ports, and tracking params
 * (`utm_*`, `fbclid`, `gclid`, `mc_cid`, `mc_eid`), then sorts remaining params.
 *
 * @returns Canonical URL string, or `null` if invalid or SSRF-blocked (never throws)
 */
export function normalizeUrl(rawUrl: string): string | null {
  try {
    const parsed = validateOutboundUrl(rawUrl.trim());
    parsed.hash = '';

    const keptEntries: [string, string][] = [];
    parsed.searchParams.forEach((value, key) => {
      const lowerKey = key.toLowerCase();
      if (lowerKey.startsWith('utm_') || TRACKING_QUERY_PARAMS.has(lowerKey)) {
        return;
      }
      keptEntries.push([key, value]);
    });

    keptEntries.sort(([aKey, aVal], [bKey, bVal]) => {
      if (aKey !== bKey) return aKey < bKey ? -1 : 1;
      if (aVal !== bVal) return aVal < bVal ? -1 : 1;
      return 0;
    });

    const normalizedParams = new URLSearchParams();
    for (const [key, value] of keptEntries) {
      normalizedParams.append(key, value);
    }
    parsed.search = normalizedParams.toString();

    return parsed.toString();
  } catch {
    return null;
  }
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function truncateText(input: string | null, maxLength: number): string | null {
  if (!input) return null;
  const cleaned = decodeHtmlEntities(input);
  if (!cleaned) return null;
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned;
}

function parseMetaTags(html: string): Map<string, string> {
  const metaMap = new Map<string, string>();
  const metaTagRegex = /<meta\b([^>]*?)\/?>/gi;
  const attrRegex = /([a-zA-Z0-9:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;

  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = metaTagRegex.exec(html)) !== null) {
    const attrsText = tagMatch[1];
    let keyName: string | undefined;
    let contentVal: string | undefined;

    let attrMatch: RegExpExecArray | null;
    attrRegex.lastIndex = 0;
    while ((attrMatch = attrRegex.exec(attrsText)) !== null) {
      const attrName = attrMatch[1].toLowerCase();
      const attrVal = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? '';
      if (attrName === 'property' || attrName === 'name') {
        keyName = attrVal.toLowerCase().trim();
      } else if (attrName === 'content') {
        contentVal = attrVal;
      }
    }

    if (keyName && contentVal !== undefined && !metaMap.has(keyName)) {
      metaMap.set(keyName, contentVal);
    }
  }

  return metaMap;
}

type TExtractedHtmlMetadata = {
  title: string | null;
  description: string | null;
  siteName: string | null;
  rawThumbnailUrl: string | null;
};

/**
 * Extract sanitized page metadata with fallback precedence (`og:*` -> `twitter:*` ->
 * `<title>` / `meta[name="description"]`). Resolves relative thumbnail URLs against
 * `baseUrl`, validates them via `validateOutboundUrl` (dropping blocked/invalid URLs
 * to `null`), and truncates title/description/siteName to 300/500/120 chars.
 *
 * @returns Sanitized metadata fields and optional SSRF-validated thumbnail URL
 */
export function extractHtmlMetadata(html: string, baseUrl: string): TExtractedHtmlMetadata {
  const meta = parseMetaTags(html);
  const titleTagMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);

  const title = truncateText(
    meta.get('og:title') ?? meta.get('twitter:title') ?? titleTagMatch?.[1] ?? null,
    300,
  );
  const description = truncateText(
    meta.get('og:description') ??
      meta.get('twitter:description') ??
      meta.get('description') ??
      null,
    500,
  );
  const siteName = truncateText(meta.get('og:site_name') ?? null, 120);

  let rawThumbnailUrl: string | null = null;
  const candidateThumb = meta.get('og:image') ?? meta.get('twitter:image') ?? null;
  if (candidateThumb) {
    try {
      const resolved = new URL(decodeHtmlEntities(candidateThumb), baseUrl).toString();
      validateOutboundUrl(resolved);
      rawThumbnailUrl = resolved;
    } catch {
      rawThumbnailUrl = null;
    }
  }

  return {
    title,
    description,
    siteName,
    rawThumbnailUrl,
  };
}

// ───── LINK PREVIEW SERVICE ──────────────────────────────

type TFetchFn = (rawUrl: string, options?: TSafeFetchOptions) => Promise<TSafeFetchResult>;

type TLinkPreviewRow = {
  link_preview_id: string;
  url: string;
  title: string | null;
  description: string | null;
  site_name: string | null;
  thumbnail_url: string | null;
  fetched_at: Date | string;
};

export class LinkPreviewService {
  private readonly storage: IMediaStorage;
  private readonly fetchFn: TFetchFn;
  private readonly dbPool: Pool;
  private readonly pendingQueue: string[] = [];
  private readonly inFlightUrls = new Set<string>();
  private readonly waitingMessageIds = new Map<string, Set<string>>();
  private activeCount = 0;

  constructor(deps?: { storage?: IMediaStorage; fetchFn?: TFetchFn; dbPool?: Pool }) {
    this.storage = deps?.storage ?? mediaStorage;
    this.fetchFn = deps?.fetchFn ?? safeFetch;
    this.dbPool = deps?.dbPool ?? pool;
  }

  /**
   * Look up a cached link preview by canonical URL and compute staleness against
   * `link_preview_cache_ttl_days` for stale-while-revalidate refresh.
   * Fires a non-blocking `last_accessed_at` update so LRU eviction retains hot entries.
   *
   * @returns Cached preview plus `isStale` flag, or `null` on cache miss
   */
  async findCachedPreview(
    normalizedUrl: string,
  ): Promise<{ preview: TLinkPreview; isStale: boolean } | null> {
    const result = await this.dbPool.query<TLinkPreviewRow>(
      `SELECT link_preview_id, url, title, description, site_name, thumbnail_url, fetched_at
       FROM link_previews
       WHERE url = $1
       LIMIT 1`,
      [normalizedUrl],
    );

    const row = result.rows[0];
    if (!row) {
      return null;
    }

    const ttlMs = config.link_preview_cache_ttl_days * 86_400_000;
    const ageMs = Date.now() - new Date(row.fetched_at).getTime();
    const isStale = ageMs > ttlMs;

    this.dbPool
      .query(
        `UPDATE link_previews
         SET last_accessed_at = CURRENT_TIMESTAMP
         WHERE link_preview_id = $1`,
        [row.link_preview_id],
      )
      .catch((error: unknown) => {
        console.warn(
          JSON.stringify({
            level: 'warn',
            event: 'link_preview_touch_failed',
            linkPreviewId: row.link_preview_id,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      });

    return {
      preview: {
        id: row.link_preview_id,
        url: row.url,
        title: row.title,
        description: row.description,
        siteName: row.site_name,
        thumbnailUrl: row.thumbnail_url,
      },
      isStale,
    };
  }

  /**
   * Queue an asynchronous SSRF-safe link unfurl with deduplication and bounded
   * concurrency (`MAX_CONCURRENT_UNFURLS` active, `MAX_QUEUED_URLS` queued).
   * No-ops during graceful shutdown and drops excess URLs with a warning when full.
   *
   * @param messageId - Optional message ID to backfill `messages.link_preview_id` on completion
   */
  enqueueUnfurl(normalizedUrl: string, messageId?: string): void {
    if (shutdownController.signal.aborted) {
      return;
    }

    if (messageId) {
      let waiters = this.waitingMessageIds.get(normalizedUrl);
      if (!waiters) {
        waiters = new Set<string>();
        this.waitingMessageIds.set(normalizedUrl, waiters);
      }
      waiters.add(messageId);
    }

    if (this.inFlightUrls.has(normalizedUrl)) {
      return;
    }

    if (this.pendingQueue.length >= MAX_QUEUED_URLS) {
      console.warn(
        JSON.stringify({
          level: 'warn',
          event: 'link_preview_queue_full',
          url: normalizedUrl,
        }),
      );
      return;
    }

    this.inFlightUrls.add(normalizedUrl);
    this.pendingQueue.push(normalizedUrl);
    setImmediate(() => {
      this.drainQueue();
    });
  }

  private drainQueue(): void {
    if (shutdownController.signal.aborted) {
      this.pendingQueue.length = 0;
      this.inFlightUrls.clear();
      this.waitingMessageIds.clear();
      return;
    }

    while (this.activeCount < MAX_CONCURRENT_UNFURLS && this.pendingQueue.length > 0) {
      const nextUrl = this.pendingQueue.shift();
      if (!nextUrl) continue;

      this.activeCount += 1;
      void this.processUrl(nextUrl);
    }
  }

  private async fetchAndStoreThumbnail(thumbnailUrl: string): Promise<string | null> {
    try {
      const thumbRes = await this.fetchFn(thumbnailUrl, {
        maxBytes: config.upload_max_size_bytes,
        allowedContentTypes: config.dm_allowed_image_mimes,
        signal: shutdownController.signal,
      });

      if (thumbRes.statusCode < 200 || thumbRes.statusCode >= 300) {
        return null;
      }

      const detected = await detectValidatedImageMime(thumbRes.body, config.dm_allowed_image_mimes);
      if (!detected) {
        return null;
      }

      const saved = await this.storage.save('previews', thumbRes.body, detected.mime);
      return saved.publicPath;
    } catch (error) {
      console.warn(
        JSON.stringify({
          level: 'warn',
          event: 'link_preview_thumbnail_failed',
          thumbnailUrl,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      return null;
    }
  }

  private async processUrl(normalizedUrl: string): Promise<void> {
    try {
      if (shutdownController.signal.aborted) {
        return;
      }

      const htmlRes = await this.fetchFn(normalizedUrl, {
        maxBytes: config.link_preview_max_html_bytes,
        allowedContentTypes: HTML_CONTENT_TYPES,
        signal: shutdownController.signal,
      });

      if (htmlRes.statusCode < 200 || htmlRes.statusCode >= 300) {
        console.warn(
          JSON.stringify({
            level: 'warn',
            event: 'link_preview_http_status',
            url: normalizedUrl,
            statusCode: htmlRes.statusCode,
          }),
        );
        return;
      }

      const htmlText = htmlRes.body.toString('utf8');
      const metadata = extractHtmlMetadata(htmlText, htmlRes.finalUrl);

      if (
        !metadata.title &&
        !metadata.description &&
        !metadata.siteName &&
        !metadata.rawThumbnailUrl
      ) {
        return;
      }

      const storedThumbnailUrl = metadata.rawThumbnailUrl
        ? await this.fetchAndStoreThumbnail(metadata.rawThumbnailUrl)
        : null;

      const upsertRes = await this.dbPool.query<{ link_preview_id: string }>(
        `INSERT INTO link_previews (
           url, title, description, site_name, thumbnail_url, fetched_at, last_accessed_at
         )
         VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
         ON CONFLICT (url) DO UPDATE
           SET title = EXCLUDED.title,
               description = EXCLUDED.description,
               site_name = EXCLUDED.site_name,
               thumbnail_url = COALESCE(EXCLUDED.thumbnail_url, link_previews.thumbnail_url),
               fetched_at = CURRENT_TIMESTAMP,
               last_accessed_at = CURRENT_TIMESTAMP
         RETURNING link_preview_id`,
        [
          normalizedUrl,
          metadata.title,
          metadata.description,
          metadata.siteName,
          storedThumbnailUrl,
        ],
      );

      const previewId = upsertRes.rows[0]?.link_preview_id;
      const waiters = this.waitingMessageIds.get(normalizedUrl);
      if (previewId && waiters && waiters.size > 0) {
        const messageIds = Array.from(waiters);
        await this.dbPool.query(
          `UPDATE messages
           SET link_preview_id = $1,
               updated_at = CURRENT_TIMESTAMP
           WHERE message_id = ANY($2::uuid[])
             AND link_preview_id IS NULL`,
          [previewId, messageIds],
        );
      }
    } catch (error) {
      console.warn(
        JSON.stringify({
          level: 'warn',
          event: 'link_preview_unfurl_failed',
          url: normalizedUrl,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    } finally {
      this.inFlightUrls.delete(normalizedUrl);
      this.waitingMessageIds.delete(normalizedUrl);
      this.activeCount = Math.max(0, this.activeCount - 1);
      this.drainQueue();
    }
  }

  /**
   * Evict least-recently-accessed `link_previews` rows beyond `link_preview_cache_max_rows`
   * and unlink any associated local preview thumbnail files via `IMediaStorage`.
   *
   * @returns Number of evicted preview rows
   */
  async evictStalePreviews(): Promise<number> {
    const result = await this.dbPool.query<{ thumbnail_url: string | null }>(
      `DELETE FROM link_previews
       WHERE link_preview_id IN (
         SELECT link_preview_id
         FROM link_previews
         ORDER BY last_accessed_at DESC
         OFFSET $1
       )
       RETURNING thumbnail_url`,
      [config.link_preview_cache_max_rows],
    );

    const previewPrefix = '/api/messages/media/previews/';
    for (const row of result.rows) {
      if (!row.thumbnail_url?.startsWith(previewPrefix)) {
        continue;
      }
      const filename = row.thumbnail_url.slice(previewPrefix.length);
      try {
        await this.storage.delete('previews', filename);
      } catch (error) {
        console.warn(
          JSON.stringify({
            level: 'warn',
            event: 'link_preview_thumbnail_cleanup_failed',
            filename,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    }

    return result.rowCount ?? 0;
  }
}

export const linkPreviewService = new LinkPreviewService();

export default linkPreviewService;
