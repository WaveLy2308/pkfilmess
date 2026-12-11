import {
  applyCorsHeaders,
  assertSafeExternalUrl,
  buildVideoProxyCorsHeaders,
  inferVideoMimeType,
  normalizeProxyTargetUrl,
  rewriteM3u8Manifest,
  type VideoProxyTransport
} from "../streamVideoProxy.ts";
import {
  computeCanonicalContentId,
  sha256Hex,
  signMediaToken,
  type MediaAccessScope
} from "./mediaSecurity.ts";
import type { SharedMediaStore, StoredMediaMeta } from "./r2RestStore.ts";

export const DEFAULT_BLOCK_SIZE_BYTES = 4 * 1024 * 1024; // 4 MiB aligned blocks
export const DEFAULT_VOD_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_HLS_SEG_TTL_MS = 12 * 60 * 60 * 1000;

export interface MediaDistributionMetrics {
  totalRequests: number;
  cacheHits: number;
  cacheMisses: number;
  coalescedRequests: number;
  originFetches: number;
  originBytesDownloaded: number;
  edgeBytesServed: number;
  incompleteRejected: number;
  poisonBlocked: number;
  rateLimited: number;
  liveFanoutStreams: number;
  liveFanoutSubscribers: number;
}

export interface MediaHeadMetadata {
  cid: string;
  totalBytes: number;
  contentType: string;
  acceptRanges: boolean;
  resolvedUrl: string;
  etag?: string;
  createdAt: number;
  expiresAt: number;
}

interface ParsedRange {
  hasRangeHeader: boolean;
  start: number;
  end: number | null;
  suffixLength: number | null;
}

export function parseHttpByteRange(rawRange: string | null): ParsedRange {
  const raw = String(rawRange || "").trim();
  if (!raw) {
    return { hasRangeHeader: false, start: 0, end: null, suffixLength: null };
  }
  const suffixMatch = raw.match(/^bytes=-(\d+)$/i);
  if (suffixMatch) {
    const suffixLength = Number(suffixMatch[1]);
    return {
      hasRangeHeader: true,
      start: 0,
      end: null,
      suffixLength: Number.isFinite(suffixLength) && suffixLength > 0 ? suffixLength : 0
    };
  }
  const match = raw.match(/^bytes=(\d+)-(\d*)$/i);
  if (!match) {
    return { hasRangeHeader: false, start: 0, end: null, suffixLength: null };
  }
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : null;
  return {
    hasRangeHeader: true,
    start: Number.isFinite(start) && start >= 0 ? start : 0,
    end: end !== null && Number.isFinite(end) && end >= start ? end : null,
    suffixLength: null
  };
}

export function parseContentRangeHeader(val: string | null): { start: number; end: number; total: number } | null {
  if (!val) return null;
  const m = val.match(/^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i);
  if (!m) return null;
  const start = Number(m[1]);
  const end = Number(m[2]);
  const total = m[3] === "*" ? NaN : Number(m[3]);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return { start, end, total };
}

export function isPlausibleMediaHeader(bytes: Uint8Array, contentType: string, targetUrl: string): boolean {
  if (bytes.byteLength === 0) return false;
  const ct = contentType.toLowerCase();
  if (ct.includes("text/html") || ct.includes("application/xhtml")) return false;

  // Check if plain HTML/JSON error leaked with wrong Content-Type
  const headSlice = bytes.subarray(0, Math.min(bytes.byteLength, 32));
  let asciiPrefix = "";
  for (let i = 0; i < headSlice.length; i++) {
    const b = headSlice[i];
    asciiPrefix += b >= 32 && b <= 126 ? String.fromCharCode(b) : " ";
  }
  const trimmedAscii = asciiPrefix.trim().toLowerCase();
  if (
    trimmedAscii.startsWith("<!doctype") ||
    trimmedAscii.startsWith("<html") ||
    trimmedAscii.startsWith("<head") ||
    trimmedAscii.startsWith("<script")
  ) {
    return false;
  }

  // HLS manifest
  if (/\.m3u8(\?|#|$)/i.test(targetUrl) || ct.includes("mpegurl")) {
    return trimmedAscii.includes("#extm3u");
  }
  // MPEG-TS sync byte 0x47
  if (/\.ts(\?|#|$)/i.test(targetUrl) || ct.includes("mp2t")) {
    return bytes[0] === 0x47 || bytes.byteLength >= 188;
  }
  // MP4 / MOV / M4S ('ftyp', 'styp', 'sidx', 'moov', 'mdat', 'free', 'wide')
  if (bytes.byteLength >= 8) {
    const boxType = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
    if (/^(ftyp|styp|sidx|moov|mdat|free|wide|moof|emsg)$/.test(boxType)) {
      return true;
    }
  }
  // FLV ('FLV') or WebM/MKV EBML (0x1A 0x45 0xDF 0xA3)
  if (bytes.byteLength >= 4) {
    if (bytes[0] === 0x46 && bytes[1] === 0x4c && bytes[2] === 0x56) return true;
    if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return true;
  }
  // Fallback for valid non-HTML video binary streams
  return !trimmedAscii.startsWith("{") && !trimmedAscii.startsWith("error");
}

async function readStreamWithLimit(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
  signal?: AbortSignal
): Promise<{ bytes: Uint8Array; truncatedOrAborted: boolean }> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let aborted = false;

  const onAbort = () => {
    aborted = true;
    reader.cancel().catch(() => {});
  };
  if (signal) {
    if (signal.aborted) {
      onAbort();
      return { bytes: new Uint8Array(0), truncatedOrAborted: true };
    }
    signal.addEventListener("abort", onAbort, { once: true });
  }

  try {
    while (!aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        total += value.byteLength;
        if (total > maxBytes) {
          aborted = true;
          await reader.cancel().catch(() => {});
          return { bytes: new Uint8Array(0), truncatedOrAborted: true };
        }
        chunks.push(value);
      }
    }
  } catch {
    return { bytes: new Uint8Array(0), truncatedOrAborted: true };
  } finally {
    if (signal) signal.removeEventListener("abort", onAbort);
    try {
      reader.releaseLock();
    } catch {}
  }

  if (aborted) {
    return { bytes: new Uint8Array(0), truncatedOrAborted: true };
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return { bytes: out, truncatedOrAborted: false };
}

interface LiveSubscriber {
  id: number;
  controller: ReadableStreamDefaultController<Uint8Array>;
  queuedBytes: number;
  closed: boolean;
}

interface ActiveLiveStream {
  cid: string;
  subscribers: Map<number, LiveSubscriber>;
  abortCtrl: AbortController;
  startedAt: number;
  readyPromise: Promise<void>;
}

/**
 * Shares a single upstream connection per live MPEG-TS stream across all active viewers in memory.
 */
export class LiveStreamFanOutHub {
  private readonly streams = new Map<string, ActiveLiveStream>();
  private nextSubId = 1;
  private readonly maxQueuedBytesPerSub = 8 * 1024 * 1024;

  getActiveCounts(): { streams: number; subscribers: number } {
    let subscribers = 0;
    for (const s of this.streams.values()) {
      subscribers += s.subscribers.size;
    }
    return { streams: this.streams.size, subscribers };
  }

  subscribeOrStart(
    cid: string,
    openUpstream: (signal: AbortSignal) => Promise<Response>,
    onOriginBytes?: (n: number) => void
  ): Promise<Response> {
    const attachSubscriber = (target: ActiveLiveStream): Response => {
      const subId = this.nextSubId++;
      let sub!: LiveSubscriber;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          sub = { id: subId, controller, queuedBytes: 0, closed: false };
          target.subscribers.set(subId, sub);
        },
        cancel() {
          if (sub) {
            sub.closed = true;
            target.subscribers.delete(subId);
          }
          if (target.subscribers.size === 0) {
            target.abortCtrl.abort();
          }
        }
      });
      const headers = new Headers({
        "Content-Type": "video/mp2t",
        "Cache-Control": "no-store, no-transform",
        ...buildVideoProxyCorsHeaders()
      });
      return new Response(stream, { status: 200, headers });
    };

    const existing = this.streams.get(cid);
    if (existing && !existing.abortCtrl.signal.aborted) {
      return existing.readyPromise.then(() => attachSubscriber(existing));
    }

    const abortCtrl = new AbortController();
    let resolveReady!: () => void;
    let rejectReady!: (err: unknown) => void;
    const readyPromise = new Promise<void>((res, rej) => {
      resolveReady = res;
      rejectReady = rej;
    });

    const currentEntry: ActiveLiveStream = {
      cid,
      subscribers: new Map(),
      abortCtrl,
      startedAt: Date.now(),
      readyPromise
    };
    this.streams.set(cid, currentEntry);

    const responsePromise = readyPromise.then(() => attachSubscriber(currentEntry));

    void (async () => {
      try {
        const upstreamRes = await openUpstream(abortCtrl.signal);
        if (!upstreamRes.ok || !upstreamRes.body) {
          throw new Error(`Live upstream HTTP ${upstreamRes.status}`);
        }
        resolveReady();

        const reader = upstreamRes.body.getReader();
        try {
          while (!abortCtrl.signal.aborted && currentEntry.subscribers.size > 0) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || value.byteLength === 0) continue;
            if (onOriginBytes) onOriginBytes(value.byteLength);

            for (const [id, sub] of currentEntry.subscribers.entries()) {
              if (sub.closed) {
                currentEntry.subscribers.delete(id);
                continue;
              }
              const desired = sub.controller.desiredSize;
              if (desired !== null && desired < -32) {
                sub.queuedBytes += value.byteLength;
                if (sub.queuedBytes > this.maxQueuedBytesPerSub) {
                  sub.closed = true;
                  currentEntry.subscribers.delete(id);
                  try {
                    sub.controller.error(new Error("Viewer slow backpressure limit"));
                  } catch {}
                  continue;
                }
              } else {
                sub.queuedBytes = 0;
              }
              try {
                sub.controller.enqueue(value);
              } catch {
                sub.closed = true;
                currentEntry.subscribers.delete(id);
              }
            }
          }
        } finally {
          reader.cancel().catch(() => {});
        }
      } catch (err) {
        rejectReady(err);
      } finally {
        for (const sub of currentEntry.subscribers.values()) {
          if (!sub.closed) {
            sub.closed = true;
            try {
              sub.controller.close();
            } catch {}
          }
        }
        currentEntry.subscribers.clear();
        if (this.streams.get(cid) === currentEntry) {
          this.streams.delete(cid);
        }
      }
    })();

    return responsePromise;
  }
}

export class SharedMediaCacheEngine {
  readonly store: SharedMediaStore;
  readonly blockSize: number;
  readonly vodTtlMs: number;
  readonly hlsSegTtlMs: number;
  readonly liveHub = new LiveStreamFanOutHub();

  private readonly inFlight = new Map<string, { promise: Promise<any>; waiters: number }>();
  private readonly metrics: MediaDistributionMetrics = {
    totalRequests: 0,
    cacheHits: 0,
    cacheMisses: 0,
    coalescedRequests: 0,
    originFetches: 0,
    originBytesDownloaded: 0,
    edgeBytesServed: 0,
    incompleteRejected: 0,
    poisonBlocked: 0,
    rateLimited: 0,
    liveFanoutStreams: 0,
    liveFanoutSubscribers: 0
  };

  constructor(options: {
    store: SharedMediaStore;
    blockSizeBytes?: number;
    vodTtlMs?: number;
    hlsSegTtlMs?: number;
  }) {
    this.store = options.store;
    this.blockSize = Math.max(512 * 1024, Number(options.blockSizeBytes || DEFAULT_BLOCK_SIZE_BYTES));
    this.vodTtlMs = Math.max(60_000, Number(options.vodTtlMs || DEFAULT_VOD_TTL_MS));
    this.hlsSegTtlMs = Math.max(30_000, Number(options.hlsSegTtlMs || DEFAULT_HLS_SEG_TTL_MS));
  }

  recordRateLimited(): void {
    this.metrics.rateLimited += 1;
  }

  getMetrics(): MediaDistributionMetrics {
    const live = this.liveHub.getActiveCounts();
    return {
      ...this.metrics,
      liveFanoutStreams: live.streams,
      liveFanoutSubscribers: live.subscribers
    };
  }

  private async runSingleflight<T>(
    flightKey: string,
    fn: () => Promise<T>
  ): Promise<{ value: T; coalesced: boolean; waiterCount: number }> {
    const existing = this.inFlight.get(flightKey);
    if (existing) {
      existing.waiters += 1;
      this.metrics.coalescedRequests += 1;
      const val = (await existing.promise) as T;
      return { value: val, coalesced: true, waiterCount: existing.waiters };
    }

    const holder = {
      waiters: 1,
      promise: (async () => {
        try {
          return await fn();
        } finally {
          if (this.inFlight.get(flightKey) === holder) {
            this.inFlight.delete(flightKey);
          }
        }
      })()
    };
    this.inFlight.set(flightKey, holder);
    const val = (await holder.promise) as T;
    return { value: val, coalesced: false, waiterCount: holder.waiters };
  }

  private async fetchUpstreamSingleAttempt(
    urlStr: string,
    options: {
      method: "GET" | "HEAD";
      rangeHeader?: string;
      signal?: AbortSignal;
      transport?: VideoProxyTransport;
      timeoutMs?: number;
    }
  ): Promise<{ response: Response; finalUrl: string }> {
    const inEdge = options.transport ? options.transport.isEdgeRuntime : typeof process === "undefined";
    const dnsLookup = options.transport?.dnsLookup;
    const timeoutMs = options.timeoutMs || 12000;
    const BROWSER_UA =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
    const EXOPLAYER_UA = "ExoPlayerLib/2.18.1 (Linux;Android 13) AndroidXMedia3/1.0.2";

    let currentUrl = await assertSafeExternalUrl(normalizeProxyTargetUrl(urlStr), dnsLookup, inEdge);

    for (let hop = 0; hop <= 5; hop++) {
      const headers: Record<string, string> = {
        "User-Agent": /imugosi\.|egecalu\./i.test(currentUrl.hostname) ? EXOPLAYER_UA : BROWSER_UA,
        Accept: "*/*"
      };
      if (/redetoons\./i.test(currentUrl.hostname)) {
        headers["Referer"] = "https://redetoons.fun/";
      }
      if (options.rangeHeader) {
        headers["Range"] = options.rangeHeader;
      }

      const runHopFetch = async (hdrs: Record<string, string>): Promise<Response> => {
        const controller = new AbortController();
        const onParentAbort = () => controller.abort();
        if (options.signal) {
          if (options.signal.aborted) {
            throw new DOMException("Aborted", "AbortError");
          }
          options.signal.addEventListener("abort", onParentAbort, { once: true });
        }
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          if (!inEdge && options.transport?.nodeFetchSingleHop) {
            const hopRes = await options.transport.nodeFetchSingleHop(
              currentUrl,
              options.method,
              hdrs,
              controller.signal,
              timeoutMs
            );
            return hopRes.response;
          }
          return await fetch(currentUrl.toString(), {
            method: options.method,
            headers: hdrs,
            redirect: "manual",
            signal: controller.signal
          });
        } finally {
          clearTimeout(timer);
          if (options.signal) options.signal.removeEventListener("abort", onParentAbort);
        }
      };

      let res = await runHopFetch(headers);
      if (hop === 0 && res.status === 403 && headers["User-Agent"] !== EXOPLAYER_UA) {
        try { await res.body?.cancel?.(); } catch {}
        res = await runHopFetch({ ...headers, "User-Agent": EXOPLAYER_UA });
      }

      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        try {
          await res.body?.cancel?.();
        } catch {}
        if (!loc || hop === 5) {
          throw new Error("Redirecionamento inválido na origem.");
        }
        const nextUrl = new URL(loc.trim(), currentUrl).toString();
        currentUrl = await assertSafeExternalUrl(nextUrl, dnsLookup, inEdge);
        continue;
      }

      const shieldUrl =
        !inEdge && typeof process !== "undefined" ? String(process.env?.ORIGIN_SHIELD_URL || "").trim() : "";
      if (shieldUrl && res.status === 403) {
        try { await res.body?.cancel?.(); } catch {}
        const shieldEndpoint = `${shieldUrl.replace(/\/+$/, "")}/api/stream-video?shield=1&url=${encodeURIComponent(
          urlStr
        )}`;
        const shieldHdrs: Record<string, string> = {};
        if (options.rangeHeader) shieldHdrs["Range"] = options.rangeHeader;
        const shieldKey = typeof process !== "undefined" ? String(process.env?.ORIGIN_SHIELD_KEY || "").trim() : "";
        if (shieldKey) shieldHdrs["X-Origin-Shield-Key"] = shieldKey;
        const shieldRes = await fetch(shieldEndpoint, {
          method: options.method,
          headers: shieldHdrs,
          signal: options.signal
        });
        return { response: shieldRes, finalUrl: currentUrl.toString() };
      }

      return { response: res, finalUrl: currentUrl.toString() };
    }

    throw new Error("Limite de redirecionamentos atingido.");
  }

  private async resolveOrFetchHeadMetadata(
    cid: string,
    sourceUrl: string,
    transport?: VideoProxyTransport
  ): Promise<MediaHeadMetadata | null> {
    const metaKey = `vod/${cid}/meta.json`;
    const cachedObj = await this.store.getObject(metaKey);
    if (cachedObj) {
      try {
        const read = await readStreamWithLimit(cachedObj.body, 64 * 1024);
        if (!read.truncatedOrAborted) {
          const parsed = JSON.parse(new TextDecoder().decode(read.bytes)) as MediaHeadMetadata;
          if (parsed && parsed.expiresAt > Date.now() && parsed.totalBytes > 0) {
            return parsed;
          }
        }
      } catch {}
    }

    const { value } = await this.runSingleflight(`meta:${cid}`, async () => {
      this.metrics.originFetches += 1;
      let { response, finalUrl } = await this.fetchUpstreamSingleAttempt(sourceUrl, {
        method: "HEAD",
        transport,
        timeoutMs: 9000
      });

      if (response.status === 405 || response.status === 501 || response.status === 403) {
        try {
          await response.body?.cancel?.();
        } catch {}
        const probe = await this.fetchUpstreamSingleAttempt(sourceUrl, {
          method: "GET",
          rangeHeader: "bytes=0-0",
          transport,
          timeoutMs: 9000
        });
        response = probe.response;
        finalUrl = probe.finalUrl;
      }

      const ct = (response.headers.get("content-type") || "").toLowerCase();
      try {
        await response.body?.cancel?.();
      } catch {}

      if (ct.includes("text/html") || ct.includes("application/xhtml")) {
        this.metrics.poisonBlocked += 1;
        throw new Error("Proteção anti-poisoning: origem retornou HTML em vez de mídia.");
      }

      if (!response.ok) {
        return null;
      }

      const cr = parseContentRangeHeader(response.headers.get("content-range"));
      const cl = Number(response.headers.get("content-length") || 0);
      const totalBytes = cr && Number.isFinite(cr.total) ? cr.total : cl;
      if (!Number.isFinite(totalBytes) || totalBytes <= 0) {
        return null;
      }

      const acceptRanges =
        response.status === 206 ||
        (response.headers.get("accept-ranges") || "").toLowerCase() === "bytes" ||
        Boolean(cr);

      const resolvedCt =
        !ct || ct.includes("octet-stream") ? inferVideoMimeType(finalUrl || sourceUrl) : ct.split(";")[0].trim();

      const now = Date.now();
      const meta: MediaHeadMetadata = {
        cid,
        totalBytes,
        contentType: resolvedCt,
        acceptRanges,
        resolvedUrl: finalUrl || sourceUrl,
        etag: response.headers.get("etag") || undefined,
        createdAt: now,
        expiresAt: now + this.vodTtlMs
      };

      const encoded = new TextEncoder().encode(JSON.stringify(meta));
      await this.store.putObject(metaKey, encoded, {
        contentType: "application/json",
        cid,
        complete: true,
        totalBytes,
        byteLength: encoded.byteLength,
        createdAt: now,
        expiresAt: meta.expiresAt,
        lastAccessAt: now
      });

      return meta;
    });

    return value;
  }

  private async fetchAndCacheAlignedBlock(
    cid: string,
    meta: MediaHeadMetadata,
    blockIndex: number,
    transport?: VideoProxyTransport
  ): Promise<{ key: string; byteLength: number; coalesced: boolean; waiterCount: number }> {
    const blockStart = blockIndex * this.blockSize;
    const blockEnd = Math.min(blockStart + this.blockSize - 1, meta.totalBytes - 1);
    const expectedLength = blockEnd - blockStart + 1;
    const blockKey = `vod/${cid}/b_${blockIndex}`;

    const flight = await this.runSingleflight(blockKey, async () => {
      // Double-check R2 inside singleflight in case another worker/thread finished milliseconds ago
      const head = await this.store.headObject(blockKey);
      if (head && head.meta.complete && head.size === expectedLength) {
        return { key: blockKey, byteLength: head.size };
      }

      this.metrics.originFetches += 1;
      const { response, finalUrl } = await this.fetchUpstreamSingleAttempt(meta.resolvedUrl, {
        method: "GET",
        rangeHeader: `bytes=${blockStart}-${blockEnd}`,
        transport,
        timeoutMs: 15000
      });

      if (response.status !== 206 && !(blockStart === 0 && response.status === 200)) {
        try {
          await response.body?.cancel?.();
        } catch {}
        throw new Error(`Origem retornou HTTP ${response.status} inesperado para bloco ${blockIndex}`);
      }

      const ct = (response.headers.get("content-type") || "").toLowerCase();
      if (ct.includes("text/html") || ct.includes("application/json")) {
        this.metrics.poisonBlocked += 1;
        try {
          await response.body?.cancel?.();
        } catch {}
        throw new Error("Proteção anti-poisoning: origem retornou HTML/JSON em bloco de mídia.");
      }

      if (response.status === 206) {
        const cr = parseContentRangeHeader(response.headers.get("content-range"));
        if (cr && cr.start !== blockStart) {
          this.metrics.poisonBlocked += 1;
          try {
            await response.body?.cancel?.();
          } catch {}
          throw new Error("Content-Range divergente do bloco solicitado.");
        }
      }

      if (!response.body) {
        this.metrics.incompleteRejected += 1;
        throw new Error("Resposta de origem sem corpo.");
      }

      const { bytes, truncatedOrAborted } = await readStreamWithLimit(
        response.body,
        expectedLength + 1024
      );
      if (truncatedOrAborted || bytes.byteLength !== expectedLength) {
        this.metrics.incompleteRejected += 1;
        throw new Error(
          `Bloco incompleto (${bytes.byteLength}/${expectedLength} bytes) — descartado antes do cache.`
        );
      }

      if (blockIndex === 0 && !isPlausibleMediaHeader(bytes, meta.contentType, finalUrl)) {
        this.metrics.poisonBlocked += 1;
        throw new Error("Cabeçalho binário inválido detectado no bloco 0.");
      }

      this.metrics.originBytesDownloaded += bytes.byteLength;
      const now = Date.now();
      const sha = await sha256Hex(bytes);
      const storeMeta: StoredMediaMeta = {
        contentType: meta.contentType,
        cid,
        complete: true,
        totalBytes: meta.totalBytes,
        blockIndex,
        byteLength: bytes.byteLength,
        createdAt: now,
        expiresAt: now + this.vodTtlMs,
        lastAccessAt: now,
        sha256: sha
      };
      await this.store.putObject(blockKey, bytes, storeMeta);
      return { key: blockKey, byteLength: bytes.byteLength };
    });

    return {
      key: flight.value.key,
      byteLength: flight.value.byteLength,
      coalesced: flight.coalesced,
      waiterCount: flight.waiterCount
    };
  }

  /**
   * Prefetches blockIndex+1 in background for Watch Party / sequential readers.
   */
  private triggerPrefetchIfSafe(cid: string, meta: MediaHeadMetadata, nextBlockIndex: number, transport?: VideoProxyTransport) {
    const nextStart = nextBlockIndex * this.blockSize;
    if (nextStart >= meta.totalBytes) return;
    const nextKey = `vod/${cid}/b_${nextBlockIndex}`;
    if (this.inFlight.has(nextKey)) return;
    void (async () => {
      try {
        const existing = await this.store.headObject(nextKey);
        if (existing) return;
        await this.fetchAndCacheAlignedBlock(cid, meta, nextBlockIndex, transport);
      } catch {}
    })();
  }

  /**
   * Main entry point for serving cached, coalesced, Range-compliant media streams.
   */
  async handleMediaRequest(params: {
    request: Request;
    sourceUrl: string;
    cid?: string;
    scope: MediaAccessScope;
    roomId?: string;
    transport?: VideoProxyTransport;
    buildSignedSegmentUrl?: (absSegmentUrl: string) => Promise<string>;
    fallbackLegacyProxy?: () => Promise<Response>;
  }): Promise<Response> {
    this.metrics.totalRequests += 1;
    const { request, sourceUrl, scope, transport, buildSignedSegmentUrl, fallbackLegacyProxy } = params;
    const method = request.method.toUpperCase();

    if (method === "OPTIONS") {
      return new Response(null, { status: 204, headers: buildVideoProxyCorsHeaders() });
    }
    if (method !== "GET" && method !== "HEAD") {
      return new Response(JSON.stringify({ error: "Method not allowed" }), {
        status: 405,
        headers: { "Content-Type": "application/json", ...buildVideoProxyCorsHeaders() }
      });
    }

    const cid = params.cid || (await computeCanonicalContentId(sourceUrl));
    const isPlaylist = /\.m3u8(\?|#|$)/i.test(sourceUrl);
    const isLiveTs = /\/live\//i.test(sourceUrl) && /\.ts(\?|#|$)/i.test(sourceUrl);

    // 1. Private / credentialed sources never share R2 objects across users
    if (scope === "private") {
      if (fallbackLegacyProxy) return fallbackLegacyProxy();
      const direct = await this.fetchUpstreamSingleAttempt(sourceUrl, {
        method: method as "GET" | "HEAD",
        rangeHeader: request.headers.get("range") || undefined,
        signal: request.signal,
        transport
      });
      const hdrs = new Headers(direct.response.headers);
      hdrs.set("Cache-Control", "private, no-store, no-transform");
      hdrs.set("X-PK-Cache", "BYPASS-PRIVATE");
      applyCorsHeaders(hdrs);
      return new Response(method === "HEAD" ? null : direct.response.body, {
        status: direct.response.status,
        headers: hdrs
      });
    }

    // 2. Continuous Live MPEG-TS hub (1 shared upstream connection -> N viewers)
    if (isLiveTs && method === "GET") {
      return this.liveHub.subscribeOrStart(
        cid,
        async (signal) => {
          const { response } = await this.fetchUpstreamSingleAttempt(sourceUrl, {
            method: "GET",
            signal,
            transport,
            timeoutMs: 12000
          });
          return response;
        },
        (bytesLen) => {
          this.metrics.originBytesDownloaded += bytesLen;
          this.metrics.edgeBytesServed += bytesLen;
        }
      );
    }

    // 3. HLS Manifest (.m3u8) with coalescing & signed segment rewriting
    if (isPlaylist) {
      const flight = await this.runSingleflight(`m3u8:${cid}`, async () => {
        this.metrics.originFetches += 1;
        const { response, finalUrl } = await this.fetchUpstreamSingleAttempt(sourceUrl, {
          method: "GET",
          signal: request.signal,
          transport,
          timeoutMs: 10000
        });
        if (!response.ok || !response.body) {
          try { await response.body?.cancel?.(); } catch {}
          throw new Error(`Manifest upstream HTTP ${response.status}`);
        }
        const read = await readStreamWithLimit(response.body, 4 * 1024 * 1024, request.signal);
        if (read.truncatedOrAborted) {
          throw new Error("Manifest truncado ou abortado.");
        }
        const text = new TextDecoder().decode(read.bytes);
        if (!text.trimStart().startsWith("#EXTM3U")) {
          this.metrics.poisonBlocked += 1;
          throw new Error("Playlist M3U8 inválida.");
        }
        this.metrics.originBytesDownloaded += read.bytes.byteLength;
        return { text, finalUrl };
      });

      const { text, finalUrl } = flight.value;
      const isVodPlaylist = /#EXT-X-ENDLIST/i.test(text);

      let rewritten = text;
      if (buildSignedSegmentUrl) {
        const lines = text.split(/\r?\n/);
        const mappedLines = await Promise.all(
          lines.map(async (line) => {
            const trimmed = line.trim();
            if (!trimmed) return line;
            if (trimmed.startsWith("#")) {
              const uriMatches = [...line.matchAll(/URI="([^"]+)"/gi)];
              if (uriMatches.length === 0) return line;
              let outLine = line;
              for (const m of uriMatches) {
                try {
                  const abs = new URL(m[1], finalUrl).toString();
                  const signed = await buildSignedSegmentUrl(abs);
                  outLine = outLine.replace(m[0], `URI="${signed}"`);
                } catch {}
              }
              return outLine;
            }
            try {
              const abs = new URL(trimmed, finalUrl).toString();
              return await buildSignedSegmentUrl(abs);
            } catch {
              return trimmed;
            }
          })
        );
        rewritten = mappedLines.join("\n");
      } else {
        rewritten = rewriteM3u8Manifest(text, finalUrl);
      }

      const payloadBytes = new TextEncoder().encode(rewritten);
      this.metrics.edgeBytesServed += payloadBytes.byteLength;
      const headers = new Headers({
        "Content-Type": "application/vnd.apple.mpegurl",
        "Cache-Control": isVodPlaylist ? "public, max-age=60" : "no-store, no-transform",
        "X-PK-Cache": flight.coalesced ? "COALESCED" : "MISS"
      });
      applyCorsHeaders(headers);
      return new Response(method === "HEAD" ? null : payloadBytes, { status: 200, headers });
    }

    // 4. Individual HLS VOD segments (.ts / .m4s / .aac) — whole segment cache
    const isHlsSegment = /\.(?:m4s|aac|vtt)(\?|#|$)/i.test(sourceUrl) ||
      (/\.(?:ts)(\?|#|$)/i.test(sourceUrl) && !request.headers.get("range"));

    if (isHlsSegment && !/\/live\//i.test(sourceUrl)) {
      const segHash = (await sha256Hex(sourceUrl)).slice(0, 24);
      const segKey = `hls/${cid}/${segHash}`;

      let obj = await this.store.getObject(segKey);
      let cacheStatus: "HIT" | "MISS" | "COALESCED" = "HIT";
      if (obj) {
        this.metrics.cacheHits += 1;
      } else {
        cacheStatus = "MISS";
        this.metrics.cacheMisses += 1;
        const flight = await this.runSingleflight(segKey, async () => {
          const check = await this.store.headObject(segKey);
          if (check) return check.size;
          this.metrics.originFetches += 1;
          const { response, finalUrl } = await this.fetchUpstreamSingleAttempt(sourceUrl, {
            method: "GET",
            signal: request.signal,
            transport,
            timeoutMs: 12000
          });
          const ct = (response.headers.get("content-type") || "").toLowerCase();
          if (ct.includes("text/html") || ct.includes("application/xhtml")) {
            this.metrics.poisonBlocked += 1;
            try { await response.body?.cancel?.(); } catch {}
            throw new Error("Proteção anti-poisoning: segmento HLS retornou HTML.");
          }
          if (!response.ok || !response.body) {
            try { await response.body?.cancel?.(); } catch {}
            throw new Error(`Segmento inválido HTTP ${response.status}`);
          }
          const maxSegBytes = 24 * 1024 * 1024;
          const read = await readStreamWithLimit(response.body, maxSegBytes, request.signal);
          const cl = Number(response.headers.get("content-length") || 0);
          if (read.truncatedOrAborted || read.bytes.byteLength === 0 || (cl > 0 && read.bytes.byteLength !== cl)) {
            this.metrics.incompleteRejected += 1;
            throw new Error("Segmento HLS incompleto — não armazenado.");
          }
          if (!isPlausibleMediaHeader(read.bytes, ct, finalUrl)) {
            this.metrics.poisonBlocked += 1;
            throw new Error("Segmento HLS falhou na validação de assinatura binária.");
          }
          this.metrics.originBytesDownloaded += read.bytes.byteLength;
          const now = Date.now();
          await this.store.putObject(segKey, read.bytes, {
            contentType: ct || inferVideoMimeType(finalUrl),
            cid,
            complete: true,
            byteLength: read.bytes.byteLength,
            createdAt: now,
            expiresAt: now + this.hlsSegTtlMs,
            lastAccessAt: now,
            sha256: await sha256Hex(read.bytes)
          });
          return read.bytes.byteLength;
        });
        if (flight.coalesced) cacheStatus = "COALESCED";
        obj = await this.store.getObject(segKey);
      }

      if (obj) {
        this.metrics.edgeBytesServed += obj.size;
        const headers = new Headers({
          "Content-Type": obj.meta.contentType,
          "Content-Length": String(obj.size),
          "Accept-Ranges": "bytes",
          "Cache-Control": "public, max-age=3600",
          "X-PK-Cache": cacheStatus
        });
        applyCorsHeaders(headers);
        if (method === "HEAD") {
          try { await obj.body.cancel(); } catch {}
          return new Response(null, { status: 200, headers });
        }
        return new Response(obj.body, { status: 200, headers });
      }
    }

    // 5. Aligned 4 MB Block Cache for MP4 / MKV / Byte-Range VOD
    const meta = await this.resolveOrFetchHeadMetadata(cid, sourceUrl, transport);
    if (!meta || !meta.acceptRanges || meta.totalBytes <= 0) {
      if (fallbackLegacyProxy) return fallbackLegacyProxy();
      const direct = await this.fetchUpstreamSingleAttempt(sourceUrl, {
        method: method as "GET" | "HEAD",
        rangeHeader: request.headers.get("range") || undefined,
        signal: request.signal,
        transport
      });
      const hdrs = new Headers(direct.response.headers);
      hdrs.set("X-PK-Cache", "BYPASS-UNRANGED");
      applyCorsHeaders(hdrs);
      return new Response(method === "HEAD" ? null : direct.response.body, {
        status: direct.response.status,
        headers: hdrs
      });
    }

    if (method === "HEAD") {
      const headers = new Headers({
        "Content-Type": meta.contentType,
        "Content-Length": String(meta.totalBytes),
        "Accept-Ranges": "bytes",
        "Cache-Control": "public, max-age=300",
        "X-PK-Cache": "HEAD-META"
      });
      applyCorsHeaders(headers);
      return new Response(null, { status: 200, headers });
    }

    const parsedRange = parseHttpByteRange(request.headers.get("range"));
    let reqStart = parsedRange.start;
    if (parsedRange.suffixLength !== null) {
      reqStart = Math.max(0, meta.totalBytes - parsedRange.suffixLength);
    }

    if (reqStart >= meta.totalBytes) {
      const h416 = new Headers({
        "Content-Range": `bytes */${meta.totalBytes}`,
        "Accept-Ranges": "bytes"
      });
      applyCorsHeaders(h416);
      return new Response(null, { status: 416, headers: h416 });
    }

    const blockIndex = Math.floor(reqStart / this.blockSize);
    const blockStart = blockIndex * this.blockSize;
    const blockEnd = Math.min(blockStart + this.blockSize - 1, meta.totalBytes - 1);
    const sliceEnd = parsedRange.end !== null ? Math.min(parsedRange.end, blockEnd) : blockEnd;
    const sliceOffsetInBlock = reqStart - blockStart;
    const sliceLength = sliceEnd - reqStart + 1;
    const blockKey = `vod/${cid}/b_${blockIndex}`;

    let obj = await this.store.getObject(blockKey, {
      offset: sliceOffsetInBlock,
      length: sliceLength
    });
    let cacheHeader: "HIT" | "MISS" | "COALESCED" = "HIT";

    if (obj) {
      this.metrics.cacheHits += 1;
    } else {
      this.metrics.cacheMisses += 1;
      const fill = await this.fetchAndCacheAlignedBlock(cid, meta, blockIndex, transport);
      cacheHeader = fill.coalesced ? "COALESCED" : "MISS";

      // Watch Party / concurrent reader lookahead prefetch of next 4 MB block
      if (params.roomId || fill.waiterCount >= 2 || blockIndex === 0) {
        this.triggerPrefetchIfSafe(cid, meta, blockIndex + 1, transport);
      }

      obj = await this.store.getObject(blockKey, {
        offset: sliceOffsetInBlock,
        length: sliceLength
      });
    }

    if (!obj) {
      throw new Error("Bloco de cache indisponível após gravação.");
    }

    this.metrics.edgeBytesServed += sliceLength;
    const statusCode = parsedRange.hasRangeHeader || meta.totalBytes > sliceLength ? 206 : 200;
    const headers = new Headers({
      "Content-Type": meta.contentType,
      "Content-Length": String(sliceLength),
      "Accept-Ranges": "bytes",
      "Cache-Control": "public, max-age=3600",
      "X-PK-Cache": cacheHeader,
      "X-PK-Block": String(blockIndex)
    });
    if (statusCode === 206) {
      headers.set("Content-Range", `bytes ${reqStart}-${sliceEnd}/${meta.totalBytes}`);
    }
    applyCorsHeaders(headers);

    return new Response(obj.body, { status: statusCode, headers });
  }
}

export async function buildSignedMediaUrl(params: {
  basePathOrOrigin: string;
  secret: string;
  sourceUrl: string;
  scope?: MediaAccessScope;
  uid?: string;
  rid?: string;
  ttlSeconds?: number;
}): Promise<{ url: string; cid: string; exp: number; scope: MediaAccessScope }> {
  const signed = await signMediaToken(params.secret, {
    sourceUrl: params.sourceUrl,
    scope: params.scope,
    uid: params.uid,
    rid: params.rid,
    ttlSeconds: params.ttlSeconds
  });
  const base = params.basePathOrOrigin.replace(/\/+$/, "");
  const path = base.startsWith("http://") || base.startsWith("https://")
    ? `${base}/api/media/stream`
    : `${base || ""}/api/media/stream`;
  return {
    url: `${path}?cid=${encodeURIComponent(signed.cid)}&t=${encodeURIComponent(signed.token)}`,
    cid: signed.cid,
    exp: signed.exp,
    scope: signed.scope
  };
}
