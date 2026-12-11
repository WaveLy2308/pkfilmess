import {
  assertSafeExternalUrl,
  buildVideoProxyCorsHeaders,
  normalizeProxyTargetUrl,
  type VideoProxyTransport
} from "../streamVideoProxy.ts";
import {
  classifySourceScope,
  computeCanonicalContentId,
  extractClientIp,
  getMediaSigningSecret,
  parseCookiesFromHeader,
  SlidingWindowRateLimiter,
  validateMediaRequestOrigin,
  verifyMediaToken,
  verifyVodGateToken,
  VOD_GATE_COOKIE_NAME,
  type MediaAccessScope
} from "./mediaSecurity.ts";
import { createStoreFromEnv, runMediaCacheGc, type SharedMediaStore } from "./r2RestStore.ts";
import {
  buildSignedMediaUrl,
  DEFAULT_BLOCK_SIZE_BYTES,
  SharedMediaCacheEngine
} from "./sharedMediaCache.ts";

let singletonStore: SharedMediaStore | null = null;
let singletonEngine: SharedMediaCacheEngine | null = null;
let singletonRateLimiter: SlidingWindowRateLimiter | null = null;
let gcTimerStarted = false;

export function getSharedMediaStore(): SharedMediaStore {
  if (!singletonStore) {
    singletonStore = createStoreFromEnv();
  }
  return singletonStore;
}

export function getSharedMediaEngine(): SharedMediaCacheEngine {
  if (!singletonEngine) {
    const blockSize = Number(
      (typeof process !== "undefined" && process.env?.MEDIA_BLOCK_SIZE_BYTES) || DEFAULT_BLOCK_SIZE_BYTES
    );
    const vodTtlMs = Number(
      (typeof process !== "undefined" && process.env?.MEDIA_VOD_TTL_MS) || 24 * 60 * 60 * 1000
    );
    singletonEngine = new SharedMediaCacheEngine({
      store: getSharedMediaStore(),
      blockSizeBytes: blockSize,
      vodTtlMs
    });

    if (!gcTimerStarted && typeof setInterval === "function" && typeof process !== "undefined") {
      gcTimerStarted = true;
      const interval = setInterval(() => {
        void runMediaCacheGc(singletonStore!).catch(() => {});
      }, 15 * 60 * 1000);
      if (typeof (interval as any).unref === "function") {
        (interval as any).unref();
      }
    }
  }
  return singletonEngine;
}

export function getMediaRateLimiter(): SlidingWindowRateLimiter {
  if (!singletonRateLimiter) {
    const maxPerMin = Number(
      (typeof process !== "undefined" && process.env?.MEDIA_RATE_LIMIT_PER_MIN) || 1200
    );
    singletonRateLimiter = new SlidingWindowRateLimiter({
      maxPerWindow: maxPerMin,
      windowMs: 60_000
    });
  }
  return singletonRateLimiter;
}

function jsonResp(status: number, body: unknown, extraHeaders?: Record<string, string>): Response {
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

export async function handleSignedMediaStreamFetch(
  request: Request,
  transport?: VideoProxyTransport,
  fallbackLegacy?: (resolvedUrl: string) => Promise<Response>
): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "OPTIONS") {
    return new Response(null, { status: 204, headers: buildVideoProxyCorsHeaders() });
  }
  if (method !== "GET" && method !== "HEAD") {
    return jsonResp(405, { error: "Method not allowed" });
  }

  const originCheck = validateMediaRequestOrigin(request.url, request.headers);
  if (!originCheck.ok) {
    return jsonResp(403, { error: originCheck.reason || "Origem recusada." });
  }

  const urlObj = new URL(request.url, "http://localhost");
  const token = urlObj.searchParams.get("t") || urlObj.searchParams.get("token") || "";
  if (!token) {
    return jsonResp(401, { error: "Token de mídia ausente." });
  }

  const secret = getMediaSigningSecret();
  let verified: Awaited<ReturnType<typeof verifyMediaToken>>;
  try {
    verified = await verifyMediaToken(secret, token);
  } catch (err: any) {
    return jsonResp(403, { error: err?.message || "Token inválido ou expirado." });
  }

  const clientIp = extractClientIp(request.headers);
  const rateKey = `${clientIp}:${verified.payload.uid || verified.payload.rid || "pub"}`;
  const engine = getSharedMediaEngine();
  const rl = getMediaRateLimiter().check(rateKey);
  if (!rl.allowed) {
    engine.recordRateLimited();
    return jsonResp(
      429,
      { error: "Limite de requisições de mídia excedido. Tente novamente em instantes." },
      { "Retry-After": String(rl.retryAfterSec) }
    );
  }

  const reqCid = urlObj.searchParams.get("cid");
  if (reqCid && reqCid !== verified.payload.cid) {
    return jsonResp(403, { error: "Identificador de conteúdo divergente do token." });
  }

  const verifiedHeaderUid = String(request.headers.get("x-pk-verified-uid") || "").trim();
  const cookies = parseCookiesFromHeader(request.headers.get("cookie"));
  const gateCookie = cookies[VOD_GATE_COOKIE_NAME] || "";
  const verifiedGate = gateCookie ? await verifyVodGateToken(secret, gateCookie) : null;

  if (verified.payload.uid) {
    const secFetchSite = String(request.headers.get("sec-fetch-site") || "").trim().toLowerCase();
    const hasSameOriginContext =
      originCheck.ok &&
      (secFetchSite === "same-origin" ||
        secFetchSite === "same-site" ||
        Boolean(request.headers.get("referer") || request.headers.get("origin")));

    const uidMatches = verifiedHeaderUid
      ? verifiedHeaderUid === verified.payload.uid
      : gateCookie
        ? Boolean(verifiedGate && verifiedGate.uid === verified.payload.uid)
        : hasSameOriginContext;
    if (!uidMatches) {
      return jsonResp(403, { error: "Sessão não autorizada para reproduzir esta mídia." });
    }
  } else if (!(verified.payload.scope === "watchparty" && verified.payload.rid)) {
    return jsonResp(403, { error: "Token de mídia sem vínculo de sessão válido." });
  }

  const inEdge = transport ? transport.isEdgeRuntime : typeof process === "undefined";
  try {
    await assertSafeExternalUrl(verified.sourceUrl, transport?.dnsLookup, inEdge);
  } catch (ssrfErr: any) {
    return jsonResp(403, { error: ssrfErr?.message || "Origem bloqueada pela validação de segurança." });
  }

  const basePathOrOrigin =
    (typeof process !== "undefined" && process.env?.MEDIA_CDN_BASE_URL) || "";

  return engine.handleMediaRequest({
    request,
    sourceUrl: verified.sourceUrl,
    cid: verified.payload.cid,
    scope: verified.payload.scope,
    roomId: verified.payload.rid,
    transport,
    buildSignedSegmentUrl: async (absSegUrl: string) => {
      const signed = await buildSignedMediaUrl({
        basePathOrOrigin,
        secret,
        sourceUrl: absSegUrl,
        scope: verified.payload.scope,
        uid: verified.payload.uid,
        rid: verified.payload.rid,
        ttlSeconds: 14400
      });
      return signed.url;
    },
    fallbackLegacyProxy: fallbackLegacy ? () => fallbackLegacy(verified.sourceUrl) : undefined
  });
}

export async function handleIssueMediaTokenFetch(
  request: Request,
  options?: {
    uid?: string;
    dnsLookup?: (host: string) => Promise<string[]>;
  }
): Promise<Response> {
  if (request.method.toUpperCase() === "OPTIONS") {
    return new Response(null, { status: 204, headers: buildVideoProxyCorsHeaders() });
  }

  const originCheck = validateMediaRequestOrigin(request.url, request.headers);
  if (!originCheck.ok) {
    return jsonResp(403, { error: originCheck.reason || "Origem não autorizada." });
  }

  if (!options?.uid) {
    return jsonResp(401, { error: "Autenticação obrigatória para gerar token de mídia." });
  }

  const clientIp = extractClientIp(request.headers);
  const rl = getMediaRateLimiter().check(`tok:${clientIp}:${options.uid}`);
  if (!rl.allowed) {
    return jsonResp(429, { error: "Muitas emissões de token." }, { "Retry-After": String(rl.retryAfterSec) });
  }

  let rawUrl = "";
  let roomId = "";
  let explicitPrivate = false;

  const reqUrlObj = new URL(request.url, "http://localhost");
  if (request.method.toUpperCase() === "POST") {
    try {
      const body = (await request.json()) as Record<string, unknown>;
      rawUrl = String(body?.url || body?.src || "").trim();
      roomId = String(body?.roomId || body?.rid || "").trim();
      explicitPrivate = Boolean(body?.private);
    } catch {
      return jsonResp(400, { error: "JSON inválido." });
    }
  } else {
    rawUrl = String(reqUrlObj.searchParams.get("url") || reqUrlObj.searchParams.get("src") || "").trim();
    roomId = String(reqUrlObj.searchParams.get("roomId") || reqUrlObj.searchParams.get("rid") || "").trim();
    explicitPrivate = reqUrlObj.searchParams.get("private") === "1";
  }

  const normalized = normalizeProxyTargetUrl(rawUrl);
  if (!normalized || !/^https?:\/\//i.test(normalized)) {
    return jsonResp(400, { error: "URL de mídia inválida." });
  }

  try {
    await assertSafeExternalUrl(normalized, options?.dnsLookup, false);
  } catch (err: any) {
    return jsonResp(403, { error: err?.message || "URL bloqueada." });
  }

  const scope: MediaAccessScope = classifySourceScope(normalized, {
    explicitPrivate,
    roomId: roomId || undefined
  });

  const secret = getMediaSigningSecret();
  const basePathOrOrigin =
    (typeof process !== "undefined" && process.env?.MEDIA_CDN_BASE_URL) || "";

  const issued = await buildSignedMediaUrl({
    basePathOrOrigin,
    secret,
    sourceUrl: normalized,
    scope,
    uid: options?.uid,
    rid: roomId || undefined,
    ttlSeconds: 14400
  });

  return jsonResp(200, {
    ok: true,
    url: issued.url,
    cid: issued.cid,
    exp: issued.exp,
    scope: issued.scope
  });
}

export async function tryServeStreamVideoThroughSharedCache(
  request: Request,
  transport: VideoProxyTransport,
  fallbackLegacy: () => Promise<Response>
): Promise<Response> {
  if (typeof process !== "undefined" && process.env?.MEDIA_SHARED_CACHE === "0") {
    return fallbackLegacy();
  }

  const method = request.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    return fallbackLegacy();
  }

  const reqUrl = new URL(request.url, "http://localhost");
  const mode = (reqUrl.searchParams.get("mode") || "").toLowerCase();
  const rawUrl = reqUrl.searchParams.get("url") || reqUrl.searchParams.get("src") || "";
  const rawRange = (request.headers.get("range") || "").trim();

  // Preserve fast legacy path for resolve probes, tiny 32-byte format probes, or redetoons embed links
  if (
    !rawUrl ||
    mode === "resolve" ||
    /^bytes=0-(?:0|31|63)$/i.test(rawRange) ||
    /redetoons\./i.test(rawUrl)
  ) {
    return fallbackLegacy();
  }

  const normalized = normalizeProxyTargetUrl(rawUrl);
  if (!normalized || !/^https?:\/\//i.test(normalized)) {
    return fallbackLegacy();
  }

  const inEdge = transport ? transport.isEdgeRuntime : typeof process === "undefined";
  try {
    await assertSafeExternalUrl(normalized, transport?.dnsLookup, inEdge);
  } catch {
    return fallbackLegacy();
  }

  const scope = classifySourceScope(normalized, {
    explicitPrivate: reqUrl.searchParams.get("private") === "1",
    roomId: reqUrl.searchParams.get("rid") || undefined
  });

  if (scope === "private") {
    return fallbackLegacy();
  }

  const engine = getSharedMediaEngine();
  const cid = await computeCanonicalContentId(normalized);
  const clientIp = extractClientIp(request.headers);
  const rl = getMediaRateLimiter().check(`sv:${clientIp}`);
  if (!rl.allowed) {
    engine.recordRateLimited();
    return jsonResp(
      429,
      { error: "Limite de requisições excedido." },
      { "Retry-After": String(rl.retryAfterSec) }
    );
  }

  try {
    return await engine.handleMediaRequest({
      request,
      sourceUrl: normalized,
      cid,
      scope,
      roomId: reqUrl.searchParams.get("rid") || undefined,
      transport,
      fallbackLegacyProxy: fallbackLegacy
    });
  } catch {
    return fallbackLegacy();
  }
}
