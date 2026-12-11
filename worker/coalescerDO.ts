import { assertSafeExternalUrl, inferVideoMimeType, normalizeProxyTargetUrl } from "../streamVideoProxy.ts";
import { sha256Hex } from "../media/mediaSecurity.ts";
import { WorkerR2BucketStore } from "../media/r2RestStore.ts";
import {
  DEFAULT_BLOCK_SIZE_BYTES,
  DEFAULT_HLS_SEG_TTL_MS,
  DEFAULT_VOD_TTL_MS,
  isPlausibleMediaHeader,
  parseContentRangeHeader
} from "../media/sharedMediaCache.ts";
import type { DurableObjectStateLike, WorkerEnv } from "./cfTypes.ts";

interface FillBlockRequest {
  action: "fill-block" | "fill-segment" | "fetch-meta";
  cid: string;
  sourceUrl: string;
  blockIndex?: number;
  segKey?: string;
  totalBytes?: number;
  contentType?: string;
  prefetchNext?: boolean;
}

/**
 * Durable Object sharded by (cid:blockIndex) providing global Singleflight Request Coalescing
 * across all Cloudflare Edge locations without exceeding Worker 128 MB RAM or 6-connection limits.
 */
export class MediaCoalescerDO {
  private readonly state: DurableObjectStateLike;
  private readonly env: WorkerEnv;
  private activeFill: Promise<Response> | null = null;

  constructor(state: DurableObjectStateLike, env: WorkerEnv) {
    this.state = state;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    if (request.method !== "POST") {
      return new Response("Method not allowed", { status: 405 });
    }

    const payload = (await request.json()) as FillBlockRequest;
    if (this.activeFill) {
      const sharedRes = await this.activeFill;
      return sharedRes.clone();
    }

    const store = new WorkerR2BucketStore(
      this.env.MEDIA_CACHE_BUCKET,
      Number(this.env.MEDIA_CACHE_MAX_BYTES || 500 * 1024 * 1024 * 1024)
    );

    const runPromise = (async (): Promise<Response> => {
      if (payload.action === "fetch-meta") {
        return await this.handleFetchMeta(store, payload);
      }
      if (payload.action === "fill-segment") {
        return await this.handleFillSegment(store, payload);
      }
      return await this.handleFillBlock(store, payload);
    })();

    this.activeFill = runPromise;
    try {
      const result = await runPromise;
      return result.clone();
    } finally {
      this.activeFill = null;
    }
  }

  private async fetchOriginFromEdge(
    targetUrl: string,
    method: "GET" | "HEAD",
    rangeHeader?: string
  ): Promise<{ response: Response; finalUrl: string }> {
    let cur = await assertSafeExternalUrl(normalizeProxyTargetUrl(targetUrl), undefined, true);

    try {
      for (let hop = 0; hop <= 5; hop++) {
        const headers: Record<string, string> = {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
          Accept: "*/*"
        };
        if (rangeHeader) headers["Range"] = rangeHeader;
        if (/redetoons\./i.test(cur.hostname)) headers["Referer"] = "https://redetoons.fun/";

        const res = await fetch(cur.toString(), {
          method,
          headers,
          redirect: "manual"
        });
        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers.get("location");
          try { await res.body?.cancel?.(); } catch {}
          if (!loc || hop === 5) throw new Error("Too many redirects");
          cur = await assertSafeExternalUrl(new URL(loc.trim(), cur).toString(), undefined, true);
          continue;
        }
        return { response: res, finalUrl: cur.toString() };
      }
    } catch (edgeErr) {
      // Optional hybrid fallback to Node Origin-Shield for legacy TLSv1 / raw IP / custom port origins
      if (this.env.ORIGIN_SHIELD_URL) {
        const shieldUrl = `${this.env.ORIGIN_SHIELD_URL.replace(/\/+$/, "")}/api/stream-video?url=${encodeURIComponent(
          targetUrl
        )}`;
        const headers: Record<string, string> = {};
        if (rangeHeader) headers["Range"] = rangeHeader;
        if (this.env.ORIGIN_SHIELD_KEY) headers["X-Origin-Shield-Key"] = this.env.ORIGIN_SHIELD_KEY;
        const shieldRes = await fetch(shieldUrl, { method, headers });
        return { response: shieldRes, finalUrl: targetUrl };
      }
      throw edgeErr;
    }

    throw new Error("Origin fetch failed");
  }

  private async handleFetchMeta(store: WorkerR2BucketStore, payload: FillBlockRequest): Promise<Response> {
    const metaKey = `vod/${payload.cid}/meta.json`;
    const existing = await store.getObject(metaKey);
    if (existing) {
      const txt = await new Response(existing.body).text();
      return new Response(txt, { status: 200, headers: { "Content-Type": "application/json" } });
    }

    let { response, finalUrl } = await this.fetchOriginFromEdge(payload.sourceUrl, "HEAD");
    if (response.status === 405 || response.status === 501 || response.status === 403) {
      try { await response.body?.cancel?.(); } catch {}
      const probe = await this.fetchOriginFromEdge(payload.sourceUrl, "GET", "bytes=0-0");
      response = probe.response;
      finalUrl = probe.finalUrl;
    }
    const ct = (response.headers.get("content-type") || "").toLowerCase();
    try { await response.body?.cancel?.(); } catch {}

    if (!response.ok || ct.includes("text/html")) {
      return new Response(JSON.stringify({ ok: false, status: response.status }), {
        status: 502,
        headers: { "Content-Type": "application/json" }
      });
    }

    const cr = parseContentRangeHeader(response.headers.get("content-range"));
    const cl = Number(response.headers.get("content-length") || 0);
    const totalBytes = cr && Number.isFinite(cr.total) ? cr.total : cl;
    const acceptRanges =
      response.status === 206 ||
      (response.headers.get("accept-ranges") || "").toLowerCase() === "bytes" ||
      Boolean(cr);

    if (!Number.isFinite(totalBytes) || totalBytes <= 0 || !acceptRanges) {
      return new Response(JSON.stringify({ ok: false, acceptRanges: false }), {
        status: 422,
        headers: { "Content-Type": "application/json" }
      });
    }

    const now = Date.now();
    const meta = {
      cid: payload.cid,
      totalBytes,
      contentType: !ct || ct.includes("octet-stream") ? inferVideoMimeType(finalUrl) : ct.split(";")[0].trim(),
      acceptRanges: true,
      resolvedUrl: finalUrl,
      createdAt: now,
      expiresAt: now + DEFAULT_VOD_TTL_MS
    };
    const encoded = new TextEncoder().encode(JSON.stringify(meta));
    await store.putObject(metaKey, encoded, {
      contentType: "application/json",
      cid: payload.cid,
      complete: true,
      totalBytes,
      byteLength: encoded.byteLength,
      createdAt: now,
      expiresAt: meta.expiresAt,
      lastAccessAt: now
    });

    return new Response(JSON.stringify({ ok: true, meta }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  }

  private async handleFillBlock(store: WorkerR2BucketStore, payload: FillBlockRequest): Promise<Response> {
    const blockSize = Number(this.env.MEDIA_BLOCK_SIZE_BYTES || DEFAULT_BLOCK_SIZE_BYTES);
    const blockIndex = Number(payload.blockIndex || 0);
    const totalBytes = Number(payload.totalBytes || 0);
    const blockStart = blockIndex * blockSize;
    const blockEnd = Math.min(blockStart + blockSize - 1, totalBytes - 1);
    const expectedLen = blockEnd - blockStart + 1;
    const blockKey = `vod/${payload.cid}/b_${blockIndex}`;

    const head = await store.headObject(blockKey);
    if (head && head.meta.complete && head.size === expectedLen) {
      return new Response(JSON.stringify({ ok: true, key: blockKey, byteLength: head.size, hit: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    const { response, finalUrl } = await this.fetchOriginFromEdge(
      payload.sourceUrl,
      "GET",
      `bytes=${blockStart}-${blockEnd}`
    );
    const ct = (response.headers.get("content-type") || "").toLowerCase();
    if ((response.status !== 206 && !(blockStart === 0 && response.status === 200)) || ct.includes("text/html")) {
      try { await response.body?.cancel?.(); } catch {}
      return new Response(JSON.stringify({ ok: false, error: `Upstream HTTP ${response.status}` }), {
        status: 502,
        headers: { "Content-Type": "application/json" }
      });
    }

    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength !== expectedLen) {
      return new Response(
        JSON.stringify({ ok: false, error: `Incomplete block ${bytes.byteLength}/${expectedLen}` }),
        { status: 502, headers: { "Content-Type": "application/json" } }
      );
    }

    const mime = payload.contentType || inferVideoMimeType(finalUrl);
    if (blockIndex === 0 && !isPlausibleMediaHeader(bytes, mime, finalUrl)) {
      return new Response(JSON.stringify({ ok: false, error: "Invalid media magic bytes" }), {
        status: 502,
        headers: { "Content-Type": "application/json" }
      });
    }

    const now = Date.now();
    await store.putObject(blockKey, bytes, {
      contentType: mime,
      cid: payload.cid,
      complete: true,
      totalBytes,
      blockIndex,
      byteLength: bytes.byteLength,
      createdAt: now,
      expiresAt: now + DEFAULT_VOD_TTL_MS,
      lastAccessAt: now,
      sha256: await sha256Hex(bytes)
    });

    if (payload.prefetchNext && (blockIndex + 1) * blockSize < totalBytes) {
      const nextId = this.env.COALESCER_DO.idFromName(`${payload.cid}:b:${blockIndex + 1}`);
      const nextStub = this.env.COALESCER_DO.get(nextId);
      this.state.waitUntil(
        nextStub
          .fetch("https://do.internal/fill", {
            method: "POST",
            body: JSON.stringify({
              action: "fill-block",
              cid: payload.cid,
              sourceUrl: payload.sourceUrl,
              blockIndex: blockIndex + 1,
              totalBytes,
              contentType: mime,
              prefetchNext: false
            } satisfies FillBlockRequest)
          })
          .catch(() => {})
      );
    }

    return new Response(JSON.stringify({ ok: true, key: blockKey, byteLength: bytes.byteLength, hit: false }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  }

  private async handleFillSegment(store: WorkerR2BucketStore, payload: FillBlockRequest): Promise<Response> {
    const segKey = String(payload.segKey || "");
    if (!segKey) {
      return new Response(JSON.stringify({ ok: false }), { status: 400 });
    }
    const existing = await store.headObject(segKey);
    if (existing) {
      return new Response(JSON.stringify({ ok: true, key: segKey, hit: true }), { status: 200 });
    }
    const { response, finalUrl } = await this.fetchOriginFromEdge(payload.sourceUrl, "GET");
    const ct = (response.headers.get("content-type") || "").toLowerCase();
    if (!response.ok || ct.includes("text/html")) {
      try { await response.body?.cancel?.(); } catch {}
      return new Response(JSON.stringify({ ok: false, status: response.status }), { status: 502 });
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    const cl = Number(response.headers.get("content-length") || 0);
    if (bytes.byteLength === 0 || (cl > 0 && bytes.byteLength !== cl) || !isPlausibleMediaHeader(bytes, ct, finalUrl)) {
      return new Response(JSON.stringify({ ok: false, error: "Invalid/incomplete HLS segment" }), { status: 502 });
    }
    const now = Date.now();
    await store.putObject(segKey, bytes, {
      contentType: ct || inferVideoMimeType(finalUrl),
      cid: payload.cid,
      complete: true,
      byteLength: bytes.byteLength,
      createdAt: now,
      expiresAt: now + DEFAULT_HLS_SEG_TTL_MS,
      lastAccessAt: now,
      sha256: await sha256Hex(bytes)
    });
    return new Response(JSON.stringify({ ok: true, key: segKey, hit: false }), { status: 200 });
  }
}

/**
 * Distributed edge sliding-window rate limiter Durable Object.
 */
export class RateLimiterDO {
  private readonly state: DurableObjectStateLike;
  private count = 0;
  private resetAt = 0;

  constructor(state: DurableObjectStateLike) {
    this.state = state;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const limit = Math.max(20, Number(url.searchParams.get("limit") || 1200));
    const now = Date.now();
    if (!this.resetAt) {
      const saved = await this.state.storage.get<{ count: number; resetAt: number }>("w");
      if (saved) {
        this.count = saved.count;
        this.resetAt = saved.resetAt;
      }
    }
    if (now >= this.resetAt) {
      this.count = 0;
      this.resetAt = now + 60_000;
    }
    this.count += 1;
    const allowed = this.count <= limit;
    if (this.count % 10 === 1 || !allowed) {
      this.state.waitUntil(this.state.storage.put("w", { count: this.count, resetAt: this.resetAt }));
    }
    return new Response(
      JSON.stringify({
        allowed,
        remaining: Math.max(0, limit - this.count),
        retryAfterSec: allowed ? 0 : Math.max(1, Math.ceil((this.resetAt - now) / 1000))
      }),
      { status: allowed ? 200 : 429, headers: { "Content-Type": "application/json" } }
    );
  }
}
