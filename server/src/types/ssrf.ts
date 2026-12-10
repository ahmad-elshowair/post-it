import type { LookupAddress } from 'node:dns';

// ───── SSRF & OUTBOUND FETCH TYPES ──────────────────────────────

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
