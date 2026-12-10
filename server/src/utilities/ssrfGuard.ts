import type { LookupAddress } from 'node:dns';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import config from '../configs/config.js';

// ───── ERRORS & TYPES ──────────────────────────────

export class SsrfBlockedError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SsrfBlockedError';
  }
}

export type TDnsLookupFn = (
  hostname: string,
  options: { all: true; verbatim: true },
) => Promise<LookupAddress[]>;

export type TSafeFetchOptions = {
  maxRedirects?: number;
  connectTimeoutMs?: number;
  readTimeoutMs?: number;
  maxBytes?: number;
  allowedContentTypes?: readonly string[];
  signal?: AbortSignal;
  lookupFn?: TDnsLookupFn;
};

export type TSafeFetchResult = {
  finalUrl: string;
  statusCode: number;
  contentType: string;
  body: Buffer;
};

// ───── IP BLOCKLIST HELPERS ──────────────────────────────

function isBlockedIpv4Tuple(a: number, b: number, c: number, _d: number): boolean {
  if (a === 0) return true; // 0.0.0.0/8 ("this" network)
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local & cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 (IETF protocol)
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return true; // 224.0.0.0/4 (multicast) & 240.0.0.0/4 (reserved/broadcast)
  return false;
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) {
    return null;
  }

  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }

  return [nums[0], nums[1], nums[2], nums[3]];
}

function parseIpv6Groups(ip: string): number[] | null {
  let working = ip.toLowerCase();
  const lastColon = working.lastIndexOf(':');
  let embeddedV4Groups: number[] = [];

  if (working.includes('.')) {
    if (lastColon === -1) return null;
    const v4Part = working.slice(lastColon + 1);
    const octets = parseIpv4Octets(v4Part);
    if (!octets) return null;
    embeddedV4Groups = [(octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]];
    working = working.slice(0, lastColon);
  }

  const targetGroups = 8 - embeddedV4Groups.length;
  const doubleColonParts = working.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseSegment = (segment: string): number[] | null => {
    if (segment === '') return [];
    const tokens = segment.split(':');
    const parsed: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      parsed.push(parseInt(token, 16));
    }
    return parsed;
  };

  const head = parseSegment(doubleColonParts[0]);
  if (!head) return null;

  if (doubleColonParts.length === 2) {
    const tail = parseSegment(doubleColonParts[1]);
    if (!tail) return null;

    const missing = targetGroups - (head.length + tail.length);
    if (missing < 0) return null;
    return [...head, ...new Array<number>(missing).fill(0), ...tail, ...embeddedV4Groups];
  }

  const full = [...head, ...embeddedV4Groups];
  return full.length === 8 ? full : null;
}

/**
 * Check whether an IPv4 or IPv6 literal falls in any non-public range (loopback,
 * RFC1918, link-local/cloud metadata, CGNAT, ULA, multicast, IPv4-mapped `::ffff:`,
 * or NAT64 `64:ff9b::`). Fails closed (`true`) on unparseable inputs or zone IDs (`%`).
 *
 * @returns `true` if the address must be blocked for outbound requests
 */
export function isBlockedIp(ip: string): boolean {
  const cleaned = ip.trim().replace(/^\[|\]$/g, '');
  if (!cleaned || cleaned.includes('%')) {
    return true;
  }

  const version = net.isIP(cleaned);
  if (version === 4) {
    const octets = parseIpv4Octets(cleaned);
    if (!octets) return true;
    return isBlockedIpv4Tuple(octets[0], octets[1], octets[2], octets[3]);
  }

  if (version === 6) {
    const g = parseIpv6Groups(cleaned);
    if (!g) return true;

    const allZeroPrefix6 = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0;
    const isUnspecified = allZeroPrefix6 && g[5] === 0 && g[6] === 0 && g[7] === 0; // ::/128
    const isLoopback = allZeroPrefix6 && g[5] === 0 && g[6] === 0 && g[7] === 1; // ::1/128
    if (isUnspecified || isLoopback) return true;

    // ::ffff:0:0/96 (IPv4-mapped) & ::/96 (IPv4-compatible)
    if (allZeroPrefix6 && (g[5] === 0xffff || g[5] === 0)) {
      return isBlockedIpv4Tuple((g[6] >> 8) & 0xff, g[6] & 0xff, (g[7] >> 8) & 0xff, g[7] & 0xff);
    }

    // 64:ff9b::/96 (NAT64 well-known prefix)
    if (
      g[0] === 0x0064 &&
      g[1] === 0xff9b &&
      g[2] === 0 &&
      g[3] === 0 &&
      g[4] === 0 &&
      g[5] === 0
    ) {
      return isBlockedIpv4Tuple((g[6] >> 8) & 0xff, g[6] & 0xff, (g[7] >> 8) & 0xff, g[7] & 0xff);
    }

    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // 100::/64
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // 2001:db8::/32
    if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 (ULA)
    if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 (link-local)
    if ((g[0] & 0xff00) === 0xff00) return true; // ff00::/8 (multicast)

    return false;
  }

  return true;
}

// ───── URL & DNS VALIDATION ──────────────────────────────

/**
 * Enforce pre-DNS outbound URL rules: `http`/`https` only, no embedded credentials,
 * standard ports (80/443), and no `localhost`/`.local`/`.internal` hostnames.
 *
 * @returns Parsed `URL` instance
 * @throws SsrfBlockedError if the URL violates any outbound policy rule
 */
export function validateOutboundUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch (error) {
    throw new SsrfBlockedError('Invalid outbound URL', { cause: error });
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SsrfBlockedError(`Blocked URL scheme: ${parsed.protocol}`);
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new SsrfBlockedError('Blocked embedded URL credentials');
  }

  if (parsed.port !== '') {
    const validHttpPort = parsed.protocol === 'http:' && parsed.port === '80';
    const validHttpsPort = parsed.protocol === 'https:' && parsed.port === '443';
    if (!validHttpPort && !validHttpsPort) {
      throw new SsrfBlockedError(`Blocked non-standard port: ${parsed.port}`);
    }
  }

  const cleanHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !cleanHost ||
    cleanHost === 'localhost' ||
    cleanHost.endsWith('.localhost') ||
    cleanHost.endsWith('.local') ||
    cleanHost.endsWith('.internal')
  ) {
    throw new SsrfBlockedError(`Blocked internal hostname: ${cleanHost}`);
  }

  return parsed;
}

const defaultLookup: TDnsLookupFn = (hostname, options) => dns.lookup(hostname, options);

/**
 * Resolve all DNS A/AAAA records for a hostname (or validate an IP literal) and
 * reject the host if *any* returned address is blocked, preventing DNS round-robin bypass.
 *
 * @param lookupFn - Optional DNS resolver override for deterministic tests
 * @returns First validated public IP address and family to pin the outbound socket
 * @throws SsrfBlockedError on DNS failure, empty result, or any blocked IP
 */
export async function resolveAndValidateHost(
  hostname: string,
  lookupFn: TDnsLookupFn = defaultLookup,
): Promise<{ address: string; family: 4 | 6 }> {
  const cleanHost = hostname.trim().replace(/^\[|\]$/g, '');
  const literalFamily = net.isIP(cleanHost);

  if (literalFamily === 4 || literalFamily === 6) {
    if (isBlockedIp(cleanHost)) {
      throw new SsrfBlockedError(`Blocked IP target: ${cleanHost}`);
    }
    return { address: cleanHost, family: literalFamily };
  }

  let addresses: LookupAddress[];
  try {
    addresses = await lookupFn(cleanHost, { all: true, verbatim: true });
  } catch (error) {
    throw new SsrfBlockedError(`DNS lookup failed for host: ${cleanHost}`, { cause: error });
  }

  if (addresses.length === 0) {
    throw new SsrfBlockedError(`DNS lookup returned no addresses for host: ${cleanHost}`);
  }

  for (const entry of addresses) {
    if (isBlockedIp(entry.address)) {
      throw new SsrfBlockedError(`Blocked resolved IP address: ${entry.address}`);
    }
  }

  const first = addresses[0];
  const family: 4 | 6 = first.family === 6 ? 6 : 4;
  return { address: first.address, family };
}

// ───── PINNED-IP HTTP(S) TRANSPORT ──────────────────────────────

function createPinnedLookup(
  pinnedAddress: string,
  pinnedFamily: 4 | 6,
): http.AgentOptions['lookup'] {
  return ((
    _hostname: string,
    optionsOrCb: unknown,
    maybeCb?: (...args: unknown[]) => void,
  ): void => {
    const callback =
      typeof optionsOrCb === 'function' ? (optionsOrCb as (...args: unknown[]) => void) : maybeCb;
    const allRequested =
      typeof optionsOrCb === 'object' &&
      optionsOrCb !== null &&
      'all' in optionsOrCb &&
      Boolean((optionsOrCb as { all?: boolean }).all);

    if (!callback) return;

    if (allRequested) {
      callback(null, [{ address: pinnedAddress, family: pinnedFamily }]);
      return;
    }

    callback(null, pinnedAddress, pinnedFamily);
  }) as unknown as http.AgentOptions['lookup'];
}

function createAbortSignal(
  parentSignal: AbortSignal | undefined,
  timeoutMs: number,
): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(parentSignal?.reason);

  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort(parentSignal.reason);
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    controller.abort(new SsrfBlockedError('Request timed out'));
  }, timeoutMs);
  timer.unref();

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (parentSignal) {
        parentSignal.removeEventListener('abort', onParentAbort);
      }
    },
  };
}

function performPinnedRequest(
  targetUrl: URL,
  pinned: { address: string; family: 4 | 6 },
  options: {
    connectTimeoutMs: number;
    readTimeoutMs: number;
    maxBytes: number;
    allowedContentTypes?: readonly string[];
    signal?: AbortSignal;
  },
): Promise<{ statusCode: number; location?: string; contentType: string; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const isHttps = targetUrl.protocol === 'https:';
    const cleanHost = targetUrl.hostname.replace(/^\[|\]$/g, '');
    const pinnedLookup = createPinnedLookup(pinned.address, pinned.family);
    const agent = isHttps
      ? new https.Agent({ lookup: pinnedLookup, keepAlive: false })
      : new http.Agent({ lookup: pinnedLookup, keepAlive: false });

    const { signal, cleanup: cleanupAbort } = createAbortSignal(
      options.signal,
      options.connectTimeoutMs + options.readTimeoutMs,
    );

    let settled = false;
    const timers: { connect?: NodeJS.Timeout; read?: NodeJS.Timeout } = {};

    const finish = (
      err: unknown,
      result?: { statusCode: number; location?: string; contentType: string; body: Buffer },
    ) => {
      if (settled) return;
      settled = true;
      if (timers.connect) clearTimeout(timers.connect);
      if (timers.read) clearTimeout(timers.read);
      cleanupAbort();
      agent.destroy();
      if (err !== undefined && err !== null) {
        reject(err);
      } else if (result) {
        resolve(result);
      }
    };

    const requestFn = isHttps ? https.request : http.request;
    const reqOptions: https.RequestOptions = {
      protocol: targetUrl.protocol,
      hostname: cleanHost,
      port: targetUrl.port ? Number(targetUrl.port) : isHttps ? 443 : 80,
      path: `${targetUrl.pathname}${targetUrl.search}`,
      method: 'GET',
      agent,
      signal,
      headers: {
        'User-Agent': 'PostItLinkPreviewBot/1.0',
        Accept: options.allowedContentTypes?.join(', ') || '*/*',
        'Accept-Encoding': 'identity',
      },
      ...(isHttps && net.isIP(cleanHost) === 0 ? { servername: cleanHost } : {}),
    };

    const req = requestFn(reqOptions, (res) => {
      if (timers.connect) clearTimeout(timers.connect);

      timers.read = setTimeout(() => {
        req.destroy(new SsrfBlockedError('Outbound read timeout'));
      }, options.readTimeoutMs);
      timers.read.unref();

      const statusCode = res.statusCode ?? 0;
      const locationHeader = res.headers.location;
      const rawContentType = res.headers['content-type'] ?? '';
      const contentType = rawContentType.split(';')[0].trim().toLowerCase();

      if (statusCode >= 300 && statusCode < 400 && locationHeader) {
        res.resume();
        finish(null, { statusCode, location: locationHeader, contentType, body: Buffer.alloc(0) });
        return;
      }

      if (
        options.allowedContentTypes &&
        options.allowedContentTypes.length > 0 &&
        statusCode >= 200 &&
        statusCode < 300 &&
        !options.allowedContentTypes.includes(contentType)
      ) {
        res.destroy();
        finish(new SsrfBlockedError(`Disallowed Content-Type: ${contentType || 'unknown'}`));
        return;
      }

      const contentLengthHeader = res.headers['content-length'];
      if (contentLengthHeader) {
        const declaredSize = Number(contentLengthHeader);
        if (Number.isFinite(declaredSize) && declaredSize > options.maxBytes) {
          res.destroy();
          finish(
            new SsrfBlockedError(
              `Content-Length exceeds cap (${declaredSize} > ${options.maxBytes})`,
            ),
          );
          return;
        }
      }

      const chunks: Buffer[] = [];
      let receivedBytes = 0;

      res.on('data', (chunk: Buffer) => {
        receivedBytes += chunk.length;
        if (receivedBytes > options.maxBytes) {
          res.destroy(new SsrfBlockedError('Response body exceeds byte limit'));
          return;
        }
        chunks.push(chunk);
      });

      res.on('end', () => {
        finish(null, { statusCode, contentType, body: Buffer.concat(chunks) });
      });

      res.on('error', (err) => {
        finish(err);
      });
    });

    timers.connect = setTimeout(() => {
      req.destroy(new SsrfBlockedError('Outbound connect timeout'));
    }, options.connectTimeoutMs);
    timers.connect.unref();

    req.on('socket', (socket) => {
      if (socket.connecting) {
        socket.once('connect', () => {
          if (timers.connect) clearTimeout(timers.connect);
        });
      } else if (timers.connect) {
        clearTimeout(timers.connect);
      }
    });

    req.on('error', (err) => {
      finish(err);
    });

    req.end();
  });
}

// ───── SSRF-SAFE FETCH ENTRYPOINT ──────────────────────────────

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Execute an SSRF-protected HTTP(S) GET request. Pins each socket to a pre-validated
 * public IP (defeating DNS rebinding), manually re-validates every redirect hop up to
 * `maxRedirects`, and enforces connect/read timeouts, `Content-Type` allow-lists,
 * and streaming byte caps.
 *
 * @returns Final URL, HTTP status, normalized `Content-Type`, and buffered body
 * @throws SsrfBlockedError on SSRF violation, timeout, redirect overflow, or cap breach
 */
export async function safeFetch(
  rawUrl: string,
  options: TSafeFetchOptions = {},
): Promise<TSafeFetchResult> {
  const maxRedirects = options.maxRedirects ?? config.link_preview_max_redirects;
  const connectTimeoutMs = options.connectTimeoutMs ?? config.link_preview_connect_timeout_ms;
  const readTimeoutMs = options.readTimeoutMs ?? config.link_preview_read_timeout_ms;
  const maxBytes = options.maxBytes ?? config.link_preview_max_html_bytes;

  let currentUrl = rawUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (options.signal?.aborted) {
      throw new SsrfBlockedError('Request aborted');
    }

    const parsed = validateOutboundUrl(currentUrl);
    const pinned = await resolveAndValidateHost(parsed.hostname, options.lookupFn);

    const response = await performPinnedRequest(parsed, pinned, {
      connectTimeoutMs,
      readTimeoutMs,
      maxBytes,
      allowedContentTypes: options.allowedContentTypes,
      signal: options.signal,
    });

    if (REDIRECT_STATUSES.has(response.statusCode) && response.location) {
      if (hop === maxRedirects) {
        throw new SsrfBlockedError(`Exceeded max redirects (${maxRedirects})`);
      }
      currentUrl = new URL(response.location, parsed).toString();
      continue;
    }

    return {
      finalUrl: parsed.toString(),
      statusCode: response.statusCode,
      contentType: response.contentType,
      body: response.body,
    };
  }

  throw new SsrfBlockedError('Redirect loop terminated unexpectedly');
}
