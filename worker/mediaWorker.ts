import { applyCorsHeaders, assertSafeExternalUrl, buildVideoProxyCorsHeaders } from "../streamVideoProxy.ts";
import {
  extractClientIp,
  sha256Hex,
  signMediaToken,
  validateMediaRequestOrigin,
  verifyMediaToken
} from "../media/mediaSecurity.ts";
import { runMediaCacheGc, WorkerR2BucketStore } from "../media/r2RestStore.ts";
import {
  DEFAULT_BLOCK_SIZE_BYTES,
  parseHttpByteRange,
  type MediaHeadMetadata
} from "../media/sharedMediaCache.ts";
import type { ExecutionContextLike, ScheduledEventLike, WorkerEnv } from "./cfTypes.ts";
export { MediaCoalescerDO, RateLimiterDO } from "./coalescerDO.ts";

function jsonWorkerResponse(status: number, body: unknown, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...buildVideoProxyCorsHeaders(),
      ...(extraHeaders || {})
    }
  });
}

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContextLike): Promise<Response> {
    const method = request.method.toUpperCase();
    if (method === "OPTIONS") {
      return new Response(null, { status: 204, headers: buildVideoProxyCorsHeaders() });
    }
    if (method !== "GET" && method !== "HEAD") {
      return jsonWorkerResponse(405, { error: "Method not allowed" });
    }

    const originCheck = validateMediaRequestOrigin(request.url, request.headers, env.MEDIA_ALLOWED_ORIGINS);
    if (!originCheck.ok) {
      return jsonWorkerResponse(403, { error: originCheck.reason || "Origem recusada." });
    }

    const reqUrl = new URL(request.url);
    const token = reqUrl.searchParams.get("t") || reqUrl.searchParams.get("token") || "";
    if (!token) {
      return jsonWorkerResponse(401, { error: "Token assinado obrigatório." });
    }

    let verified: Awaited<ReturnType<typeof verifyMediaToken>>;
    try {
      verified = await verifyMediaToken(env.MEDIA_SIGNING_SECRET, token);
    } catch (err: any) {
      return jsonWorkerResponse(403, { error: err?.message || "Token inválido." });
    }

    const { payload, sourceUrl } = verified;
    const reqCid = reqUrl.searchParams.get("cid");
    if (reqCid && reqCid !== payload.cid) {
      return jsonWorkerResponse(403, { error: "CID divergente." });
    }

    // Distributed rate limiting via RateLimiterDO (optional binding)
    if (env.RATE_LIMITER_DO) {
      const ip = extractClientIp(request.headers);
      const rlId = env.RATE_LIMITER_DO.idFromName(`${ip}:${payload.uid || "pub"}`);
      const rlStub = env.RATE_LIMITER_DO.get(rlId);
      const rlRes = await rlStub.fetch("https://do.internal/rl?limit=1200");
      if (rlRes.status === 429) {
        const rlJson = (await rlRes.json().catch(() => ({}))) as { retryAfterSec?: number };
        return jsonWorkerResponse(
          429,
          { error: "Rate limit exceeded" },
          { "Retry-After": String(rlJson.retryAfterSec || 5) }
        );
      }
    }

    try {
      await assertSafeExternalUrl(sourceUrl, undefined, true);
    } catch (err: any) {
      return jsonWorkerResponse(403, { error: err?.message || "Destino bloqueado." });
    }

    // Private streams bypass shared R2 / Edge Cache completely
    if (payload.scope === "private") {
      const upstream = await fetch(sourceUrl, {
        method,
        headers: request.headers.get("range") ? { Range: request.headers.get("range")! } : undefined
      });
      const hdrs = new Headers(upstream.headers);
      hdrs.set("Cache-Control", "private, no-store, no-transform");
      applyCorsHeaders(hdrs);
      return new Response(method === "HEAD" ? null : upstream.body, {
        status: upstream.status,
        headers: hdrs
      });
    }

    const store = new WorkerR2BucketStore(
      env.MEDIA_CACHE_BUCKET,
      Number(env.MEDIA_CACHE_MAX_BYTES || 500 * 1024 * 1024 * 1024)
    );
    const blockSize = Number(env.MEDIA_BLOCK_SIZE_BYTES || DEFAULT_BLOCK_SIZE_BYTES);
    const edgeCache = (globalThis as any).caches?.default as
      | { match(req: Request): Promise<Response | undefined>; put(req: Request, res: Response): Promise<void> }
      | undefined;

    // 1. HLS Playlist rewriting with signed segment tokens
    if (/\.m3u8(\?|#|$)/i.test(sourceUrl)) {
      const upstream = await fetch(sourceUrl);
      if (!upstream.ok) return jsonWorkerResponse(502, { error: `Manifest HTTP ${upstream.status}` });
      const text = await upstream.text();
      if (!text.trimStart().startsWith("#EXTM3U")) {
        return jsonWorkerResponse(502, { error: "Playlist inválida." });
      }
      const baseOrigin = env.MEDIA_CDN_BASE_URL || reqUrl.origin;
      const lines = text.split(/\r?\n/);
      const rewritten = await Promise.all(
        lines.map(async (line) => {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith("#")) return line;
          const abs = new URL(trimmed, sourceUrl).toString();
          const segSig = await signMediaToken(env.MEDIA_SIGNING_SECRET, {
            sourceUrl: abs,
            scope: payload.scope,
            uid: payload.uid,
            rid: payload.rid,
            ttlSeconds: 14400
          });
          return `${baseOrigin.replace(/\/+$/, "")}/api/media/stream?cid=${encodeURIComponent(
            segSig.cid
          )}&t=${encodeURIComponent(segSig.token)}`;
        })
      );
      const headers = new Headers({
        "Content-Type": "application/vnd.apple.mpegurl",
        "Cache-Control": /#EXT-X-ENDLIST/i.test(text) ? "public, max-age=60" : "no-store"
      });
      applyCorsHeaders(headers);
      return new Response(rewritten.join("\n"), { status: 200, headers });
    }

    // 2. HLS Segments (.ts / .m4s / .aac) — Edge Cache + R2 + CoalescerDO
    if (/\.(?:m4s|aac|vtt|ts)(\?|#|$)/i.test(sourceUrl) && !/\/live\//i.test(sourceUrl)) {
      const segHash = (await sha256Hex(sourceUrl)).slice(0, 24);
      const segKey = `hls/${payload.cid}/${segHash}`;
      const cacheKeyReq = new Request(`https://media-cache.internal/v1/${segKey}`);

      if (edgeCache && method === "GET") {
        const edgeHit = await edgeCache.match(cacheKeyReq);
        if (edgeHit) {
          const h = new Headers(edgeHit.headers);
          h.set("X-PK-Cache", "EDGE-HIT");
          applyCorsHeaders(h);
          return new Response(edgeHit.body, { status: 200, headers: h });
        }
      }

      let r2Obj = await store.getObject(segKey);
      let cacheStatus = "R2-HIT";
      if (!r2Obj) {
        cacheStatus = "COALESCED-MISS";
        const doId = env.COALESCER_DO.idFromName(`${payload.cid}:seg:${segHash}`);
        const doStub = env.COALESCER_DO.get(doId);
        const fillRes = await doStub.fetch("https://do.internal/fill", {
          method: "POST",
          body: JSON.stringify({
            action: "fill-segment",
            cid: payload.cid,
            sourceUrl,
            segKey
          })
        });
        if (!fillRes.ok) {
          return jsonWorkerResponse(502, { error: "Falha ao carregar segmento HLS." });
        }
        r2Obj = await store.getObject(segKey);
      }

      if (!r2Obj) return jsonWorkerResponse(502, { error: "Segmento indisponível no R2." });

      const headers = new Headers({
        "Content-Type": r2Obj.meta.contentType,
        "Content-Length": String(r2Obj.size),
        "Accept-Ranges": "bytes",
        "Cache-Control": "public, max-age=3600",
        "X-PK-Cache": cacheStatus
      });
      applyCorsHeaders(headers);

      if (method === "HEAD") {
        try { await r2Obj.body.cancel(); } catch {}
        return new Response(null, { status: 200, headers });
      }

      if (edgeCache) {
        const [clientBody, edgeBody] = r2Obj.body.tee();
        ctx.waitUntil(edgeCache.put(cacheKeyReq, new Response(edgeBody, { status: 200, headers })));
        return new Response(clientBody, { status: 200, headers });
      }
      return new Response(r2Obj.body, { status: 200, headers });
    }

    // 3. VOD Aligned 4 MB Block Engine — Edge Cache + R2 + CoalescerDO
    const metaKey = `vod/${payload.cid}/meta.json`;
    let meta: MediaHeadMetadata | null = null;
    const metaObj = await store.getObject(metaKey);
    if (metaObj) {
      try {
        meta = JSON.parse(await new Response(metaObj.body).text()) as MediaHeadMetadata;
      } catch {}
    }

    if (!meta || meta.expiresAt <= Date.now()) {
      const metaId = env.COALESCER_DO.idFromName(`${payload.cid}:meta`);
      const metaStub = env.COALESCER_DO.get(metaId);
      const metaRes = await metaStub.fetch("https://do.internal/fill", {
        method: "POST",
        body: JSON.stringify({ action: "fetch-meta", cid: payload.cid, sourceUrl })
      });
      if (!metaRes.ok) {
        return jsonWorkerResponse(502, { error: "Origem não suporta Range ou indisponível." });
      }
      const parsed = (await metaRes.json()) as { ok: boolean; meta?: MediaHeadMetadata };
      meta = parsed.meta || null;
    }

    if (!meta || !meta.acceptRanges || meta.totalBytes <= 0) {
      return jsonWorkerResponse(502, { error: "Metadados de mídia inválidos." });
    }

    if (method === "HEAD") {
      const hdrs = new Headers({
        "Content-Type": meta.contentType,
        "Content-Length": String(meta.totalBytes),
        "Accept-Ranges": "bytes",
        "Cache-Control": "public, max-age=300"
      });
      applyCorsHeaders(hdrs);
      return new Response(null, { status: 200, headers: hdrs });
    }

    const parsedRange = parseHttpByteRange(request.headers.get("range"));
    let reqStart = parsedRange.start;
    if (parsedRange.suffixLength !== null) {
      reqStart = Math.max(0, meta.totalBytes - parsedRange.suffixLength);
    }
    if (reqStart >= meta.totalBytes) {
      const h416 = new Headers({ "Content-Range": `bytes */${meta.totalBytes}`, "Accept-Ranges": "bytes" });
      applyCorsHeaders(h416);
      return new Response(null, { status: 416, headers: h416 });
    }

    const blockIndex = Math.floor(reqStart / blockSize);
    const blockStart = blockIndex * blockSize;
    const blockEnd = Math.min(blockStart + blockSize - 1, meta.totalBytes - 1);
    const sliceEnd = parsedRange.end !== null ? Math.min(parsedRange.end, blockEnd) : blockEnd;
    const sliceOffsetInBlock = reqStart - blockStart;
    const sliceLength = sliceEnd - reqStart + 1;
    const blockKey = `vod/${payload.cid}/b_${blockIndex}`;

    let r2Slice = await store.getObject(blockKey, {
      offset: sliceOffsetInBlock,
      length: sliceLength
    });
    let cacheHeader = "R2-HIT";

    if (!r2Slice) {
      cacheHeader = "COALESCED-MISS";
      const doId = env.COALESCER_DO.idFromName(`${payload.cid}:b:${blockIndex}`);
      const doStub = env.COALESCER_DO.get(doId);
      const fillRes = await doStub.fetch("https://do.internal/fill", {
        method: "POST",
        body: JSON.stringify({
          action: "fill-block",
          cid: payload.cid,
          sourceUrl: meta.resolvedUrl || sourceUrl,
          blockIndex,
          totalBytes: meta.totalBytes,
          contentType: meta.contentType,
          prefetchNext: Boolean(payload.rid || blockIndex === 0)
        })
      });
      if (!fillRes.ok) {
        return jsonWorkerResponse(502, { error: "Falha ao preencher bloco no cache R2." });
      }
      r2Slice = await store.getObject(blockKey, {
        offset: sliceOffsetInBlock,
        length: sliceLength
      });
    }

    if (!r2Slice) {
      return jsonWorkerResponse(502, { error: "Bloco indisponível no R2." });
    }

    const status = parsedRange.hasRangeHeader || meta.totalBytes > sliceLength ? 206 : 200;
    const headers = new Headers({
      "Content-Type": meta.contentType,
      "Content-Length": String(sliceLength),
      "Accept-Ranges": "bytes",
      "Cache-Control": "public, max-age=3600",
      "X-PK-Cache": cacheHeader,
      "X-PK-Block": String(blockIndex)
    });
    if (status === 206) {
      headers.set("Content-Range", `bytes ${reqStart}-${sliceEnd}/${meta.totalBytes}`);
    }
    applyCorsHeaders(headers);

    return new Response(r2Slice.body, { status, headers });
  },

  async scheduled(_event: ScheduledEventLike, env: WorkerEnv, ctx: ExecutionContextLike): Promise<void> {
    const store = new WorkerR2BucketStore(
      env.MEDIA_CACHE_BUCKET,
      Number(env.MEDIA_CACHE_MAX_BYTES || 500 * 1024 * 1024 * 1024)
    );
    ctx.waitUntil(runMediaCacheGc(store));
  }
};
