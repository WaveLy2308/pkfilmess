import { validateMediaRequestOrigin } from "./media/mediaSecurity.ts";

export interface VideoProxyTransport {
  isEdgeRuntime: boolean;
  dnsLookup?: (host: string) => Promise<string[]>;
  nodeFetchSingleHop?: (
    target: URL,
    method: string,
    reqHeaders: Record<string, string>,
    parentAbort: AbortSignal | undefined,
    timeoutMs: number,
    opts?: { noKeepAlive?: boolean }
  ) => Promise<{ response: Response; finalUrl: string }>;
  nodeRequestSingleAttempt?: (
    target: URL,
    method: string,
    reqHeaders: Record<string, string>,
    parentAbort: AbortSignal | undefined,
    timeoutMs: number,
    opts?: { useLegacyTls?: boolean; forceIpv4?: boolean; noKeepAlive?: boolean }
  ) => Promise<{ response: Response; finalUrl: string }>;
}

function isCloudflareOrEdgeRuntime(): boolean {
  try {
    return (
      typeof (globalThis as any).WebSocketPair !== "undefined" ||
      typeof (globalThis as any).EdgeRuntime !== "undefined" ||
      typeof process === "undefined" ||
      (typeof navigator !== "undefined" && /Cloudflare-Workers/i.test(String(navigator.userAgent || "")))
    );
  } catch {
    return true;
  }
}

export function isValidIpv4(ipRaw: string): boolean {
  const parts = ipRaw.split(".");
  if (parts.length !== 4) return false;
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return false;
    const n = Number(part);
    if (n < 0 || n > 255) return false;
  }
  return true;
}

function parseIpv6Hextets(ipRaw: string): number[] | null {
  const ip = ipRaw.toLowerCase();
  if (!ip.includes(":") || /[^0-9a-f:.]/i.test(ip)) return null;

  const doubleColonParts = ip.split("::");
  if (doubleColonParts.length > 2) return null;

  const parseSegment = (seg: string, allowEmbeddedV4: boolean): number[] | null => {
    if (!seg) return [];
    const tokens = seg.split(":");
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (!tok) return null;
      if (tok.includes(".")) {
        if (!allowEmbeddedV4 || i !== tokens.length - 1 || !isValidIpv4(tok)) return null;
        const octets = tok.split(".").map(Number);
        out.push(((octets[0] << 8) | octets[1]) >>> 0);
        out.push(((octets[2] << 8) | octets[3]) >>> 0);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(parseInt(tok, 16));
      }
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const hextets = parseSegment(doubleColonParts[0], true);
    return hextets && hextets.length === 8 ? hextets : null;
  }

  const left = parseSegment(doubleColonParts[0], false);
  const right = parseSegment(doubleColonParts[1], true);
  if (!left || !right) return null;
  const totalExplicit = left.length + right.length;
  if (totalExplicit >= 8) return null;
  const zerosNeeded = 8 - totalExplicit;
  return [...left, ...new Array<number>(zerosNeeded).fill(0), ...right];
}

export function detectIpVersion(ipRaw: string): 0 | 4 | 6 {
  const ip = String(ipRaw || "").replace(/^\[|\]$/g, "").trim();
  if (!ip) return 0;
  if (isValidIpv4(ip)) return 4;
  if (parseIpv6Hextets(ip) !== null) return 6;
  return 0;
}

function isBlockedIpv4Octets(octets: number[]): boolean {
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

export function isPrivateOrBlockedIp(ipRaw: string): boolean {
  const ip = String(ipRaw || "").replace(/^\[|\]$/g, "").toLowerCase().trim();
  if (!ip) return true;

  if (isValidIpv4(ip)) {
    return isBlockedIpv4Octets(ip.split(".").map(Number));
  }

  const hextets = parseIpv6Hextets(ip);
  if (!hextets) return true;

  const isAllZero = hextets.every((h) => h === 0);
  if (isAllZero) return true; // ::
  if (hextets.slice(0, 7).every((h) => h === 0) && hextets[7] === 1) return true; // ::1

  // IPv4-mapped IPv6 (::ffff:0:0/96) or IPv4-compatible IPv6 (::/96)
  if (
    hextets[0] === 0 &&
    hextets[1] === 0 &&
    hextets[2] === 0 &&
    hextets[3] === 0 &&
    hextets[4] === 0 &&
    (hextets[5] === 0xffff || hextets[5] === 0)
  ) {
    const octets = [
      (hextets[6] >> 8) & 0xff,
      hextets[6] & 0xff,
      (hextets[7] >> 8) & 0xff,
      hextets[7] & 0xff
    ];
    return isBlockedIpv4Octets(octets);
  }

  // NAT64 (64:ff9b::/96)
  if (
    hextets[0] === 0x0064 &&
    hextets[1] === 0xff9b &&
    hextets[2] === 0 &&
    hextets[3] === 0 &&
    hextets[4] === 0 &&
    hextets[5] === 0
  ) {
    const octets = [
      (hextets[6] >> 8) & 0xff,
      hextets[6] & 0xff,
      (hextets[7] >> 8) & 0xff,
      hextets[7] & 0xff
    ];
    return isBlockedIpv4Octets(octets);
  }

  // 6to4 (2002::/16)
  if (hextets[0] === 0x2002) {
    const octets = [
      (hextets[1] >> 8) & 0xff,
      hextets[1] & 0xff,
      (hextets[2] >> 8) & 0xff,
      hextets[2] & 0xff
    ];
    if (isBlockedIpv4Octets(octets)) return true;
  }

  const h0 = hextets[0];
  if ((h0 & 0xfe00) === 0xfc00) return true; // fc00::/7 Unique Local
  if ((h0 & 0xffc0) === 0xfe80) return true; // fe80::/10 Link-Local
  if ((h0 & 0xffc0) === 0xfec0) return true; // fec0::/10 Deprecated Site-Local
  if ((h0 & 0xff00) === 0xff00) return true; // ff00::/8 Multicast
  return false;
}

function isLikelyCloudflareIp(ipRaw: string): boolean {
  const ip = ipRaw.replace(/^\[|\]$/g, "").toLowerCase().trim();
  if (!isValidIpv4(ip)) return false;
  const [a, b] = ip.split(".").map(Number);
  return (
    (a === 104 && b >= 16 && b <= 31) ||
    (a === 172 && b >= 64 && b <= 71) ||
    (a === 162 && (b === 158 || b === 159)) ||
    (a === 188 && b === 114) ||
    (a === 141 && b === 101) ||
    (a === 190 && b === 93) ||
    (a === 198 && b === 41) ||
    (a === 197 && b === 234) ||
    (a === 173 && b === 245) ||
    (a === 108 && b === 162) ||
    (a === 131 && b === 0)
  );
}

function createLinkedTimeoutSignal(
  parentSignal: AbortSignal | undefined,
  timeoutMs: number,
  extraSignal?: AbortSignal | undefined
): { signal: AbortSignal; didTimeOut: () => boolean; cleanup: () => void } {
  const controller = new AbortController();
  let timedOut = false;
  const onParentAbort = () => {
    try {
      controller.abort();
    } catch {}
  };
  for (const sig of [parentSignal, extraSignal]) {
    if (!sig) continue;
    if (sig.aborted) {
      onParentAbort();
    } else {
      sig.addEventListener("abort", onParentAbort, { once: true });
    }
  }
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      controller.abort();
    } catch {}
  }, timeoutMs);

  return {
    signal: controller.signal,
    didTimeOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      for (const sig of [parentSignal, extraSignal]) {
        if (sig) sig.removeEventListener("abort", onParentAbort);
      }
    }
  };
}

const DNS_CACHE_TTL_MS = 300_000;
const DNS_CACHE_MAX = 2500;
const dnsResolutionCache = new Map<string, { addresses: string[]; expiresAt: number }>();
const dnsInFlightCache = new Map<string, Promise<string[]>>();

const RESOLVED_MIRROR_CACHE_TTL_MS = 15 * 60 * 1000;
const RESOLVED_MIRROR_CACHE_MAX = 2500;
const resolvedMirrorCache = new Map<
  string,
  { url: string; referer: string | null; userAgent: string; expiresAt: number }
>();

const NEGATIVE_ATTEMPT_TTL_MS = 60_000;
const NEGATIVE_ATTEMPT_MAX = 2000;
const negativeAttemptCache = new Map<string, number>();

function isAttemptInNegativeCooldown(attemptKey: string): boolean {
  const exp = negativeAttemptCache.get(attemptKey);
  if (!exp) return false;
  if (exp <= Date.now()) {
    negativeAttemptCache.delete(attemptKey);
    return false;
  }
  return true;
}

function markAttemptNegativeCooldown(attemptKey: string): void {
  if (!attemptKey) return;
  if (negativeAttemptCache.size >= NEGATIVE_ATTEMPT_MAX) {
    const oldest = negativeAttemptCache.keys().next().value;
    if (oldest) negativeAttemptCache.delete(oldest);
  }
  negativeAttemptCache.set(attemptKey, Date.now() + NEGATIVE_ATTEMPT_TTL_MS);
}

function getCachedMirrorHint(targetUrl: string) {
  const cached = resolvedMirrorCache.get(targetUrl);
  if (!cached) return null;
  if (cached.expiresAt <= Date.now()) {
    resolvedMirrorCache.delete(targetUrl);
    return null;
  }
  return cached;
}

function setCachedMirrorHint(targetUrl: string, url: string, referer: string | null, userAgent: string) {
  if (!targetUrl || !url) return;
  if (resolvedMirrorCache.size >= RESOLVED_MIRROR_CACHE_MAX) {
    const oldestKey = resolvedMirrorCache.keys().next().value;
    if (oldestKey) resolvedMirrorCache.delete(oldestKey);
  }
  resolvedMirrorCache.set(targetUrl, {
    url,
    referer,
    userAgent,
    expiresAt: Date.now() + RESOLVED_MIRROR_CACHE_TTL_MS
  });
}

async function queryDohHost(host: string, inEdgeRuntime = false): Promise<string[]> {
  const endpoints = inEdgeRuntime
    ? [`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=A`]
    : [
        `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=A`,
        `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=AAAA`,
        `https://dns.google/resolve?name=${encodeURIComponent(host)}&type=A`
      ];
  const linked = createLinkedTimeoutSignal(undefined, 4000);
  try {
    const results = await Promise.allSettled(
      endpoints.map((u) =>
        fetch(u, {
          headers: { Accept: "application/dns-json" },
          signal: linked.signal
        })
      )
    );

    const addresses: string[] = [];
    for (const settled of results) {
      if (settled.status !== "fulfilled" || !settled.value.ok) continue;
      try {
        const json: any = await settled.value.json();
        for (const ans of json?.Answer || []) {
          if (
            (ans?.type === 1 || ans?.type === 28) &&
            typeof ans?.data === "string" &&
            detectIpVersion(ans.data) !== 0
          ) {
            if (!addresses.includes(ans.data)) addresses.push(ans.data);
          }
        }
      } catch {
        // ignore malformed record
      }
    }
    return addresses;
  } finally {
    linked.cleanup();
  }
}

async function resolveHostAddresses(
  host: string,
  dnsLookup?: (host: string) => Promise<string[]>,
  inEdgeRuntime = false
): Promise<string[]> {
  const now = Date.now();
  const cached = dnsResolutionCache.get(host);
  if (cached && cached.expiresAt > now) {
    return cached.addresses;
  }

  const inFlight = dnsInFlightCache.get(host);
  if (inFlight) {
    return inFlight;
  }

  const lookupPromise = (async (): Promise<string[]> => {
    let addresses: string[] = [];
    if (dnsLookup) {
      try {
        const records = await dnsLookup(host);
        if (Array.isArray(records) && records.length > 0) {
          addresses = records.filter((addr) => detectIpVersion(addr) !== 0);
        }
      } catch {
        // Fall back to DoH
      }
    }

    if (addresses.length === 0) {
      addresses = await queryDohHost(host, inEdgeRuntime);
    }

    if (addresses.length === 0) {
      await new Promise((r) => setTimeout(r, 150));
      if (dnsLookup) {
        try {
          const retryRecords = await dnsLookup(host);
          if (Array.isArray(retryRecords) && retryRecords.length > 0) {
            addresses = retryRecords.filter((addr) => detectIpVersion(addr) !== 0);
          }
        } catch {}
      }
      if (addresses.length === 0) {
        addresses = await queryDohHost(host, inEdgeRuntime);
      }
    }

    if (addresses.length > 0) {
      if (dnsResolutionCache.size >= DNS_CACHE_MAX) {
        const firstKey = dnsResolutionCache.keys().next().value;
        if (firstKey) dnsResolutionCache.delete(firstKey);
      }
      dnsResolutionCache.set(host, { addresses, expiresAt: Date.now() + DNS_CACHE_TTL_MS });
    }
    return addresses;
  })();

  dnsInFlightCache.set(host, lookupPromise);
  try {
    return await lookupPromise;
  } finally {
    if (dnsInFlightCache.get(host) === lookupPromise) {
      dnsInFlightCache.delete(host);
    }
  }
}

export async function assertSafeExternalUrl(
  rawUrl: string,
  dnsLookup?: (host: string) => Promise<string[]>,
  inEdgeRuntime = false
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("URL inválida.");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Protocolo não permitido.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Credenciais na URL não são permitidas.");
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    throw new Error("Host local bloqueado.");
  }

  if (detectIpVersion(host) !== 0) {
    if (isPrivateOrBlockedIp(host)) {
      throw new Error("Endereço IP privado bloqueado.");
    }
    return parsed;
  }

  const addresses = await resolveHostAddresses(host, dnsLookup, inEdgeRuntime);
  if (!addresses || addresses.length === 0) {
    throw new Error("Não foi possível resolver o host.");
  }
  for (const addr of addresses) {
    if (isPrivateOrBlockedIp(addr)) {
      throw new Error("Destino aponta para rede privada bloqueada.");
    }
  }
  return parsed;
}

export function inferVideoMimeType(urlStr: string): string {
  const lower = urlStr.toLowerCase().split("?")[0].split("#")[0];
  if (lower.endsWith(".m3u8")) return "application/vnd.apple.mpegurl";
  if (lower.endsWith(".webm") || lower.endsWith(".mkv")) return "video/webm";
  if (lower.endsWith(".ogv") || lower.endsWith(".ogg")) return "video/ogg";
  if (lower.endsWith(".mov")) return "video/quicktime";
  if (lower.endsWith(".ts")) return "video/mp2t";
  if (lower.endsWith(".flv")) return "video/x-flv";
  return "video/mp4";
}

export function buildVideoProxyCorsHeaders(): Record<string, string> {
  return {
    "Cross-Origin-Resource-Policy": "same-origin",
    "Vary": "Origin",
    "X-Robots-Tag": "noindex, nofollow"
  };
}

export function applyCorsHeaders(headers: Headers): void {
  for (const [k, v] of Object.entries(buildVideoProxyCorsHeaders())) {
    headers.set(k, v);
  }
}

function jsonFetchResponse(status: number, payload: unknown, extraHeaders?: Record<string, string>): Response {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...buildVideoProxyCorsHeaders(),
    ...(extraHeaders || {})
  });
  return new Response(JSON.stringify(payload), { status, headers });
}

export function normalizeProxyTargetUrl(input: string): string {
  let s = String(input || "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .trim()
    .replace(/&amp;/gi, "&");
  const iframeMatch = s.match(/<iframe[^>]+src=["']([^"']+)["']/i);
  if (iframeMatch?.[1]) {
    s = iframeMatch[1].trim();
  }
  s = s.replace(/<[^>]*>/g, "").trim();
  if (/https?%3A%2F%2F/i.test(s)) {
    try {
      s = decodeURIComponent(s);
    } catch {}
  }
  s = s.replace(/%20(?=https?:\/\/)/gi, " ");
  if (s.startsWith("//") && s.length > 2) {
    s = `https:${s}`;
  }
  const vodMatch = s.match(
    /https?:\/\/(?:awnagk\.gviudclrb\.com|fcoidok\.cisantkdh\.com)(?::\d+)?\/vod\/[a-z0-9_-]+_media\.(?:mp4|m3u8|webm|mov|m4v|ts|flv|mkv)(?:[?#][^\s"'<>\\]*?(?=(?:https?:\/\/)|[\s"'<>\\]|$))?/i
  );
  if (vodMatch?.[0]) {
    s = vodMatch[0];
  } else {
    const allUrls = s.match(/https?:\/\/[^\s"'<>\\]+?(?=(?:https?:\/\/)|[\s"'<>\\]|$)/gi) || [];
    if (allUrls.length > 0) {
      const mediaExtUrl = allUrls.find((u) => /\.(?:mp4|m3u8|webm|mov|m4v|ts|flv|mkv)(?:[?#]|$)/i.test(u));
      s = mediaExtUrl || allUrls[0];
    } else if (/^(?:awnagk\.gviudclrb\.com|fcoidok\.cisantkdh\.com)(?::\d+)?\//i.test(s)) {
      s = `http://${s}`;
    } else if (/^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\//.test(s)) {
      s = `http://${s}`;
    } else if (/^[a-z0-9.-]+\.[a-z]{2,}:\d+\//i.test(s)) {
      s = `http://${s}`;
    } else if (/^[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?\/.+\.(?:mp4|m3u8|webm|mov|m4v|ts|mkv|flv)(?:[?#].*)?$/i.test(s)) {
      s = `https://${s}`;
    } else {
      return "";
    }
  }
  s = s.replace(/(?:%22|%27|%20|%0A|%0D|["',;\s])+$/gi, "").trim();
  if (/^https?:\/\/awnagk\.gviudclrb\.com(?::\d+)?\b/i.test(s)) {
    s = s.replace(/^https?:\/\/awnagk\.gviudclrb\.com(?::\d+)?/i, "http://awnagk.gviudclrb.com");
  } else {
    s = s.replace(/^(http:\/\/[^/:]+):80(?=\/|$)/i, "$1");
    s = s.replace(/^(https:\/\/[^/:]+):443(?=\/|$)/i, "$1");
  }
  return s;
}

export function rewriteM3u8Manifest(
  manifestText: string,
  baseManifestUrl: string,
  toProxiedOverride?: (absUrl: string) => string
): string {
  const toProxied = (rawUri: string): string => {
    const cleaned = String(rawUri || "").trim();
    if (!cleaned || cleaned.startsWith("data:") || cleaned.startsWith("blob:")) return cleaned;
    if (cleaned.includes("/api/stream-video") || cleaned.includes("/api/media/stream")) return cleaned;
    try {
      const absUrl = new URL(cleaned, baseManifestUrl);
      if (absUrl.protocol !== "http:" && absUrl.protocol !== "https:") {
        return "";
      }
      if (toProxiedOverride) {
        return toProxiedOverride(absUrl.toString());
      }
      return `/api/stream-video?url=${encodeURIComponent(absUrl.toString())}`;
    } catch {
      return cleaned;
    }
  };

  return manifestText
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith("#")) {
        return line.replace(/URI="([^"]+)"/gi, (_m, uri) => `URI="${toProxied(uri)}"`);
      }
      return toProxied(trimmed);
    })
    .join("\n");
}

function isRetryableEdgeBlockStatus(status: number, contentType: string, isPlaylist: boolean): boolean {
  return (
    status === 403 ||
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    status === 520 ||
    status === 521 ||
    status === 522 ||
    status === 523 ||
    status === 524 ||
    status === 530 ||
    (contentType.includes("text/html") && !isPlaylist)
  );
}

/**
 * Pure Web Fetch API handler for /api/stream-video.
 * Runs identically in Cloudflare Pages Functions (no node:* deps), Cloudflare Workers, and Express/Node.
 */
export async function handleStreamVideoFetch(
  request: Request,
  transport?: VideoProxyTransport
): Promise<Response> {
  const method = request.method.toUpperCase();

  const originCheck = validateMediaRequestOrigin(request.url, request.headers);
  if (!originCheck.ok) {
    return jsonFetchResponse(403, { error: originCheck.reason || "Origem não autorizada." });
  }

  if (method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: buildVideoProxyCorsHeaders()
    });
  }

  if (method !== "GET" && method !== "HEAD") {
    return jsonFetchResponse(405, { error: "Method not allowed" });
  }

  const reqUrl = new URL(request.url, "http://localhost");
  const rawUrl = reqUrl.searchParams.get("url") || reqUrl.searchParams.get("src") || "";
  if (!rawUrl) {
    return jsonFetchResponse(400, { error: "Missing video url" });
  }

  const inEdgeRuntime = transport ? transport.isEdgeRuntime : isCloudflareOrEdgeRuntime();
  const dnsLookup = transport?.dnsLookup;
  const isHeadRequest = method === "HEAD";
  const parentAbort = request.signal;
  const requestStartMs = Date.now();

  try {
    const targetUrl = normalizeProxyTargetUrl(rawUrl);
    if (!/^https?:\/\//i.test(targetUrl)) {
      return jsonFetchResponse(400, { error: "URL de vídeo inválida." });
    }
    await assertSafeExternalUrl(targetUrl, dnsLookup, inEdgeRuntime);

    const reqMode = (reqUrl.searchParams.get("mode") || "").trim().toLowerCase();
    const isPlaylist = /\.m3u8(\?|#|$)/i.test(targetUrl);
    const isVercelRuntime = typeof process !== "undefined" && Boolean(process.env?.VERCEL);
    const UPSTREAM_TIMEOUT_MS = inEdgeRuntime ? 7500 : 8500;
    const PROXY_BUDGET_MS = inEdgeRuntime ? 18500 : 24000;
    const MAX_PROXY_RANGE_BYTES = inEdgeRuntime
      ? 8 * 1024 * 1024
      : isVercelRuntime
        ? 12 * 1024 * 1024
        : 24 * 1024 * 1024;
    const BROWSER_UA =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
    const EXOPLAYER_UA = "ExoPlayerLib/2.18.1 (Linux;Android 13) AndroidXMedia3/1.0.2";
    const MEDIA_UA = "Lavf/60.16.100";
    const VLC_UA = "VLC/3.0.20 LibVLC/3.0.20";

    const rawRange = (request.headers.get("range") || "").trim();
    let requestedStartOffset = 0;
    let forwardedRange = rawRange;
    let wasRangeClamped = false;

    if (!isHeadRequest && !isPlaylist && rawRange) {
      const rangeMatch = rawRange.match(/^bytes=(\d+)-(\d*)$/i);
      if (rangeMatch) {
        const start = Number(rangeMatch[1]);
        const rawEnd = rangeMatch[2] ? Number(rangeMatch[2]) : NaN;
        if (Number.isFinite(start) && start >= 0) {
          requestedStartOffset = start;
          if (!Number.isFinite(rawEnd) || rawEnd < start || rawEnd - start + 1 > MAX_PROXY_RANGE_BYTES) {
            forwardedRange = `bytes=${start}-${start + MAX_PROXY_RANGE_BYTES - 1}`;
            wasRangeClamped = true;
          }
        }
      }
    }

    const canUseEdgeSocketFallback = async (u: URL): Promise<boolean> => {
      if (inEdgeRuntime || !transport?.nodeRequestSingleAttempt || u.protocol === "https:") {
        return false;
      }
      try {
        const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
        if (detectIpVersion(host) !== 0) return !isLikelyCloudflareIp(host);
        const addrs = await resolveHostAddresses(host, dnsLookup);
        return addrs.length > 0 && !addrs.some(isLikelyCloudflareIp);
      } catch {
        return false;
      }
    };

    const fetchSingleHopWithSchemeFallback = async (
      hopUrl: URL,
      reqMethod: string,
      reqHeaders: Record<string, string>,
      failedHttpsUrls: Set<string>,
      fetchedNonSocketUrls: Set<string>,
      retriedSocketForUrl: Set<string>,
      forceSocket = false,
      hopSignal?: AbortSignal,
      noKeepAlive = false
    ): Promise<{ response: Response; finalUrl: string; usedUrl: URL; usedSocket: boolean }> => {
      const edgeFetchAttempt = async (u: URL): Promise<{ response: Response; finalUrl: string }> => {
        const linked = createLinkedTimeoutSignal(hopSignal || parentAbort, UPSTREAM_TIMEOUT_MS);
        try {
          const fetchOpts: RequestInit & { cf?: Record<string, unknown> } = {
            method: reqMethod,
            headers: reqHeaders,
            redirect: "manual",
            signal: linked.signal
          };
          if (inEdgeRuntime) {
            fetchOpts.cf = { cacheTtl: 0, cacheEverything: false };
          }
          const r = await fetch(u.toString(), fetchOpts);
          return { response: r, finalUrl: u.toString() };
        } catch (err: any) {
          if (linked.didTimeOut() && !(hopSignal || parentAbort)?.aborted) {
            const timeoutErr: any = new Error("Upstream fetch timeout");
            timeoutErr.skipHttpsUpgrade = true;
            throw timeoutErr;
          }
          throw err;
        } finally {
          linked.cleanup();
        }
      };

      const executeSingle = async (
        u: URL,
        forceSockOverride = forceSocket
      ): Promise<{ response: Response; finalUrl: string; usedSocket: boolean }> => {
        const effectiveSignal = hopSignal || parentAbort;
        if (!inEdgeRuntime && transport?.nodeFetchSingleHop) {
          const r = await transport.nodeFetchSingleHop(u, reqMethod, reqHeaders, effectiveSignal, UPSTREAM_TIMEOUT_MS, {
            noKeepAlive
          });
          return { ...r, usedSocket: true };
        }

        const hostname = u.hostname.replace(/^\[|\]$/g, "");
        const isRawIp = detectIpVersion(hostname) !== 0;
        const hasNonStandardPort =
          Boolean(u.port) &&
          !((u.protocol === "http:" && u.port === "80") || (u.protocol === "https:" && u.port === "443"));

        // Node runtime raw IP / non-standard port socket fallback
        if (
          !inEdgeRuntime &&
          u.protocol === "http:" &&
          (forceSockOverride || isRawIp || hasNonStandardPort) &&
          transport?.nodeRequestSingleAttempt
        ) {
          try {
            retriedSocketForUrl.add(u.toString());
            const sockRes = await transport.nodeRequestSingleAttempt(
              u,
              reqMethod,
              reqHeaders,
              hopSignal || parentAbort,
              Math.min(UPSTREAM_TIMEOUT_MS, 7000)
            );
            return { ...sockRes, usedSocket: true };
          } catch (sockErr: any) {
            if ((hopSignal || parentAbort)?.aborted) throw sockErr;
            if (isRawIp || hasNonStandardPort || forceSockOverride) {
              const errMsg = `${sockErr?.code || ""} ${sockErr?.message || ""}`;
              if (
                isRawIp ||
                hasNonStandardPort ||
                /timed?\s*out|ETIMEDOUT|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|network|socket/i.test(errMsg)
              ) {
                (sockErr as any).skipHttpsUpgrade = true;
              }
              throw sockErr;
            }
          }
        }

        try {
          const primary = await edgeFetchAttempt(u);
          if (u.protocol === "http:") {
            fetchedNonSocketUrls.add(u.toString());
          }
          const st = primary.response.status;
          const ct = (primary.response.headers.get("content-type") || "").toLowerCase();

          if (st === 525 || st === 526) {
            try {
              await primary.response.body?.cancel?.();
            } catch {}
            throw new Error(`ERR_TLS_UPSTREAM_${st}`);
          }

          if (isRetryableEdgeBlockStatus(st, ct, isPlaylist)) {
            if (await canUseEdgeSocketFallback(u)) {
              try {
                retriedSocketForUrl.add(u.toString());
                const sockFallback = await transport!.nodeRequestSingleAttempt!(
                  u,
                  reqMethod,
                  reqHeaders,
                  hopSignal || parentAbort,
                  Math.min(UPSTREAM_TIMEOUT_MS, 7000)
                );
                const fSt = sockFallback.response.status;
                const fCt = (sockFallback.response.headers.get("content-type") || "").toLowerCase();
                if (fSt < 400 && (!fCt.includes("text/html") || isPlaylist)) {
                  try {
                    await primary.response.body?.cancel?.();
                  } catch {}
                  return { ...sockFallback, usedSocket: true };
                }
                try {
                  await sockFallback.response.body?.cancel?.();
                } catch {}
              } catch {}
            }

            // For http:// origins blocked behind Cloudflare edge (e.g., http://fcoidok...), try HTTPS on the same hop before returning the error.
            if (
              u.protocol === "http:" &&
              !isRawIp &&
              !hasNonStandardPort &&
              !/awnagk\.gviudclrb\.com/i.test(u.hostname)
            ) {
              const httpsCand = u
                .toString()
                .replace(/^http:\/\//i, "https://")
                .replace(/^(https:\/\/[^/:]+):80(?=\/|$)/i, "$1");
              if (!failedHttpsUrls.has(httpsCand)) {
                try {
                  const safeHttpsObj = await assertSafeExternalUrl(httpsCand, dnsLookup);
                  const httpsRes = await edgeFetchAttempt(safeHttpsObj);
                  const hSt = httpsRes.response.status;
                  const hCt = (httpsRes.response.headers.get("content-type") || "").toLowerCase();
                  if (hSt < 400 && (!hCt.includes("text/html") || isPlaylist)) {
                    try {
                      await primary.response.body?.cancel?.();
                    } catch {}
                    return { ...httpsRes, finalUrl: safeHttpsObj.toString(), usedSocket: false };
                  }
                  failedHttpsUrls.add(httpsCand);
                  failedHttpsUrls.add(safeHttpsObj.toString());
                  try {
                    await httpsRes.response.body?.cancel?.();
                  } catch {}
                } catch {
                  failedHttpsUrls.add(httpsCand);
                }
              }
            }
          }

          return { ...primary, usedSocket: false };
        } catch (fetchErr: any) {
          if ((hopSignal || parentAbort)?.aborted) throw fetchErr;
          if (await canUseEdgeSocketFallback(u)) {
            retriedSocketForUrl.add(u.toString());
            const sockRes = await transport!.nodeRequestSingleAttempt!(
              u,
              reqMethod,
              reqHeaders,
              hopSignal || parentAbort,
              UPSTREAM_TIMEOUT_MS
            );
            return { ...sockRes, usedSocket: true };
          }
          if (isRawIp && u.protocol === "http:") {
            (fetchErr as any).skipHttpsUpgrade = true;
          }
          throw fetchErr;
        }
      };

      try {
        const res = await executeSingle(hopUrl, forceSocket);
        let usedUrl = hopUrl;
        try {
          if (res.finalUrl) usedUrl = new URL(res.finalUrl);
        } catch {}
        return { ...res, usedUrl };
      } catch (primaryErr: any) {
        if ((hopSignal || parentAbort)?.aborted || primaryErr?.skipHttpsUpgrade) throw primaryErr;

        if (hopUrl.protocol === "https:") {
          const primaryErrMsg = `${primaryErr?.code || ""} ${primaryErr?.message || ""}`;
          const isHttpTimeout = Boolean(primaryErr?.socketConnected) && /timeout|ETIMEDOUT/i.test(primaryErrMsg);
          if (isHttpTimeout || (/fcoidok\.cisantkdh\.com/i.test(hopUrl.hostname) && /timeout|ETIMEDOUT/i.test(primaryErrMsg))) {
            throw primaryErr;
          }
          failedHttpsUrls.add(hopUrl.toString());
          const httpFallback = hopUrl
            .toString()
            .replace(/^https:\/\//i, "http://")
            .replace(/^(http:\/\/[^/:]+):443(?=\/|$)/i, "$1");
          const safeHttpUrlObj = await assertSafeExternalUrl(httpFallback, dnsLookup);
          const alreadyFetchedNoSock =
            fetchedNonSocketUrls.has(safeHttpUrlObj.toString()) &&
            !retriedSocketForUrl.has(safeHttpUrlObj.toString()) &&
            (await canUseEdgeSocketFallback(safeHttpUrlObj));
          try {
            const res = await executeSingle(safeHttpUrlObj, forceSocket || alreadyFetchedNoSock);
            return { ...res, usedUrl: safeHttpUrlObj };
          } catch (httpSamePortErr) {
            const customHttpsPort =
              hopUrl.port && hopUrl.port !== "443" && hopUrl.port !== "80";
            if (customHttpsPort) {
              const stdHttpObj = new URL(safeHttpUrlObj.toString());
              stdHttpObj.port = "";
              const safeStdHttp = await assertSafeExternalUrl(stdHttpObj.toString(), dnsLookup);
              const res2 = await executeSingle(safeStdHttp, forceSocket);
              return { ...res2, usedUrl: safeStdHttp };
            }
            throw httpSamePortErr;
          }
        }

        const hopHost = hopUrl.hostname.replace(/^\[|\]$/g, "");
        const hopIsRawIp = detectIpVersion(hopHost) !== 0;
        const hopHasCustomPort = Boolean(hopUrl.port) && hopUrl.port !== "80";
        const primaryErrMsg = `${primaryErr?.code || ""} ${primaryErr?.message || ""}`;
        const isUnreachableTimeout = /timed?\s*out|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH/i.test(primaryErrMsg);

        if (hopUrl.protocol === "http:" && !/awnagk\.gviudclrb\.com/i.test(hopUrl.hostname)) {
          if (hopIsRawIp || hopHasCustomPort || isUnreachableTimeout) {
            (primaryErr as any).skipHttpsUpgrade = true;
            throw primaryErr;
          }
          const httpsFallback = hopUrl
            .toString()
            .replace(/^http:\/\//i, "https://")
            .replace(/^(https:\/\/[^/:]+):80(?=\/|$)/i, "$1");
          if (!failedHttpsUrls.has(httpsFallback)) {
            const safeHttpsUrlObj = await assertSafeExternalUrl(httpsFallback, dnsLookup);
            try {
              const res = await executeSingle(safeHttpsUrlObj, forceSocket);
              return { ...res, usedUrl: safeHttpsUrlObj };
            } catch (httpsFallbackErr) {
              failedHttpsUrls.add(httpsFallback);
              failedHttpsUrls.add(safeHttpsUrlObj.toString());
              throw httpsFallbackErr;
            }
          }
        }

        throw primaryErr;
      }
    };

    const sharedFailedHttpsUrls = new Set<string>();

    const extractRootHost = (h: string) => {
      const parts = h.toLowerCase().split(".").filter(Boolean);
      return parts.length >= 2 ? parts.slice(-2).join(".") : h.toLowerCase();
    };

    const fetchWithRedirects = async (
      startUrl: string,
      opts: {
        referer?: string | null;
        method?: string;
        range?: string | null;
        userAgent?: string;
        signal?: AbortSignal;
        noKeepAlive?: boolean;
      } = {}
    ): Promise<{ response: Response | null; finalUrl: string; blockedByWafAfterRedirect?: boolean }> => {
      let currentUrl = await assertSafeExternalUrl(startUrl, dnsLookup);
      let resp: Response | null = null;
      let resolvedUrl = currentUrl.toString();
      const maxRedirects = 6;
      const reqMethod = opts.method || (isHeadRequest ? "HEAD" : "GET");
      let activeReferer = opts.referer || null;
      let redirectedAtLeastOnce = false;
      const failedHttpsUrls = sharedFailedHttpsUrls;
      const fetchedNonSocketUrls = new Set<string>();
      const retriedSocketForUrl = new Set<string>();
      const cookieJar = new Map<string, string>();
      const effectiveAbort = opts.signal || parentAbort;

      const collectSetCookies = (headers: Headers) => {
        const list: string[] =
          typeof (headers as any).getSetCookie === "function"
            ? ((headers as any).getSetCookie() as string[])
            : headers.get("set-cookie")
              ? [headers.get("set-cookie") as string]
              : [];
        for (const rawCookie of list) {
          const kv = String(rawCookie || "").split(";")[0].trim();
          const eq = kv.indexOf("=");
          if (eq > 0) {
            cookieJar.set(kv.slice(0, eq).trim(), kv.slice(eq + 1).trim());
          }
        }
      };

      for (let hop = 0; hop <= maxRedirects; hop++) {
        const reqHeaders: Record<string, string> = {
          "User-Agent": opts.userAgent || BROWSER_UA,
          Accept: "*/*",
          "Accept-Encoding": "identity"
        };
        if (activeReferer) {
          reqHeaders["Referer"] = activeReferer;
        }
        if (opts.range) {
          reqHeaders["Range"] = opts.range;
        }
        if (cookieJar.size > 0) {
          reqHeaders["Cookie"] = Array.from(cookieJar.entries())
            .map(([k, v]) => `${k}=${v}`)
            .join("; ");
        }

        let hopResult = await fetchSingleHopWithSchemeFallback(
          currentUrl,
          reqMethod,
          reqHeaders,
          failedHttpsUrls,
          fetchedNonSocketUrls,
          retriedSocketForUrl,
          false,
          effectiveAbort,
          Boolean(opts.noKeepAlive)
        );
        // Retry a post-redirect edge hop once with a fresh socket if upstream returned transient 500/502/503/504/429
        if (
          hop > 0 &&
          (hopResult.response.status === 500 ||
            hopResult.response.status === 502 ||
            hopResult.response.status === 503 ||
            hopResult.response.status === 504 ||
            hopResult.response.status === 429) &&
          Date.now() - requestStartMs + 1500 < PROXY_BUDGET_MS &&
          !effectiveAbort?.aborted
        ) {
          try {
            await hopResult.response.body?.cancel?.();
          } catch {}
          await new Promise((r) => setTimeout(r, 260));
          if (!effectiveAbort?.aborted) {
            hopResult = await fetchSingleHopWithSchemeFallback(
              currentUrl,
              reqMethod,
              reqHeaders,
              failedHttpsUrls,
              fetchedNonSocketUrls,
              retriedSocketForUrl,
              true,
              effectiveAbort,
              true
            );
          }
        }
        resp = hopResult.response;
        collectSetCookies(resp.headers);
        const effectiveHopUrl = hopResult.usedUrl;
        currentUrl = effectiveHopUrl;
        resolvedUrl = hopResult.finalUrl || currentUrl.toString();

        if (resp.status >= 300 && resp.status < 400) {
          const location = resp.headers.get("location");
          try {
            await resp.body?.cancel?.();
          } catch {}
          if (!location || hop === maxRedirects) {
            throw new Error("Too many or invalid redirects");
          }
          const safeLocation = location.trim().replace(/ /g, "%20");
          const nextUrlStr = new URL(safeLocation, currentUrl).toString();
          const prevOrigin = currentUrl.origin;
          const prevRoot = extractRootHost(currentUrl.hostname);
          let nextUrlObj = await assertSafeExternalUrl(nextUrlStr, dnsLookup);

          if (nextUrlObj.protocol === "https:" && failedHttpsUrls.has(nextUrlObj.toString())) {
            const hopStr = effectiveHopUrl.toString();
            if (
              !hopResult.usedSocket &&
              effectiveHopUrl.protocol === "http:" &&
              !retriedSocketForUrl.has(hopStr) &&
              (await canUseEdgeSocketFallback(effectiveHopUrl))
            ) {
              const sockHop = await fetchSingleHopWithSchemeFallback(
                effectiveHopUrl,
                reqMethod,
                reqHeaders,
                failedHttpsUrls,
                fetchedNonSocketUrls,
                retriedSocketForUrl,
                true,
                effectiveAbort
              );
              resp = sockHop.response;
              collectSetCookies(resp.headers);
              currentUrl = sockHop.usedUrl;
              resolvedUrl = sockHop.finalUrl || currentUrl.toString();
              if (resp.status >= 300 && resp.status < 400) {
                const sockLoc = resp.headers.get("location");
                try {
                  await resp.body?.cancel?.();
                } catch {}
                if (!sockLoc) {
                  throw new Error("Too many or invalid redirects");
                }
                const sockNextObj = await assertSafeExternalUrl(
                  new URL(sockLoc.trim().replace(/ /g, "%20"), currentUrl).toString(),
                  dnsLookup
                );
                if (sockNextObj.protocol === "https:" && failedHttpsUrls.has(sockNextObj.toString())) {
                  throw new Error("Redirect loop to failing HTTPS upstream");
                }
                nextUrlObj = sockNextObj;
              } else {
                break;
              }
            } else {
              throw new Error("Redirect loop to failing HTTPS upstream");
            }
          }

          if (extractRootHost(nextUrlObj.hostname) !== prevRoot) {
            cookieJar.clear();
          }
          redirectedAtLeastOnce = true;
          currentUrl = nextUrlObj;
          resolvedUrl = currentUrl.toString();
          if (currentUrl.origin !== prevOrigin && !/redetoons\./i.test(currentUrl.hostname)) {
            activeReferer = null;
          }
          continue;
        }
        break;
      }
      const finalCt = (resp?.headers?.get("content-type") || "").toLowerCase();
      const blockedByWafAfterRedirect =
        redirectedAtLeastOnce &&
        Boolean(resp) &&
        resp!.status === 403 &&
        (Boolean(resp!.headers.get("cf-ray")) || finalCt.includes("text/html"));
      return { response: resp, finalUrl: resolvedUrl, blockedByWafAfterRedirect };
    };

    if (reqMode === "resolve" && method === "GET") {
      try {
        let curParsed = await assertSafeExternalUrl(targetUrl, dnsLookup, inEdgeRuntime);
        const startUrlStr = curParsed.toString();
        const linked = createLinkedTimeoutSignal(parentAbort, 5500);
        try {
          let resolvedTarget = startUrlStr;
          const resolveCookieJar = new Map<string, string>();
          const applyResolveCookies = (headers: Headers) => {
            const list: string[] =
              typeof (headers as any).getSetCookie === "function"
                ? ((headers as any).getSetCookie() as string[])
                : headers.get("set-cookie")
                  ? [headers.get("set-cookie") as string]
                  : [];
            for (const rawCookie of list) {
              const kv = String(rawCookie || "").split(";")[0].trim();
              const eq = kv.indexOf("=");
              if (eq > 0) {
                resolveCookieJar.set(kv.slice(0, eq).trim(), kv.slice(eq + 1).trim());
              }
            }
          };

          const resolveSingleHop = async (u: URL, ua: string): Promise<Response> => {
            const hopHeaders: Record<string, string> = {
              "User-Agent": ua,
              Accept: "*/*"
            };
            if (u.hostname.toLowerCase().includes("redetoons.")) {
              hopHeaders["Referer"] = "https://redetoons.fun/";
            }
            if (resolveCookieJar.size > 0) {
              hopHeaders["Cookie"] = Array.from(resolveCookieJar.entries())
                .map(([k, v]) => `${k}=${v}`)
                .join("; ");
            }
            if (transport?.nodeFetchSingleHop) {
              const r = await transport.nodeFetchSingleHop(u, "GET", hopHeaders, linked.signal, 4500, { noKeepAlive: true });
              return r.response;
            }
            return await fetch(u.toString(), {
              method: "GET",
              headers: hopHeaders,
              redirect: "manual",
              signal: linked.signal
            });
          };

          const preferExoOnTarget = /imugosi\.|egecalu\.|\/(?:series|movie|live)\//i.test(targetUrl);
          for (let hop = 0; hop < 4; hop++) {
            const uaOrder =
              hop === 0 && preferExoOnTarget
                ? [EXOPLAYER_UA, BROWSER_UA, MEDIA_UA]
                : [BROWSER_UA, MEDIA_UA, EXOPLAYER_UA];
            let hopRes = await resolveSingleHop(curParsed, uaOrder[0]);
            if (hop === 0 && (hopRes.status === 403 || hopRes.status >= 500)) {
              for (let uIdx = 1; uIdx < uaOrder.length; uIdx++) {
                try { await hopRes.body?.cancel?.(); } catch {}
                hopRes = await resolveSingleHop(curParsed, uaOrder[uIdx]);
                if (hopRes.status >= 300 && hopRes.status < 400) break;
                if (hopRes.ok) break;
              }
            }
            applyResolveCookies(hopRes.headers);
            if (hopRes.status >= 300 && hopRes.status < 400) {
              const loc = hopRes.headers.get("location");
              try { await hopRes.body?.cancel?.(); } catch {}
              if (!loc) break;
              const absLoc = new URL(loc.trim().replace(/ /g, "%20"), curParsed).toString();
              const safeLoc = await assertSafeExternalUrl(absLoc, dnsLookup, inEdgeRuntime);
              resolvedTarget = safeLoc.toString();
              if (extractRootHost(safeLoc.hostname) !== extractRootHost(curParsed.hostname)) {
                resolveCookieJar.clear();
              }
              curParsed = safeLoc;
              continue;
            }
            try { await hopRes.body?.cancel?.(); } catch {}
            break;
          }

          const resolvedParsed = new URL(resolvedTarget);
          const rHost = resolvedParsed.hostname.replace(/^\[|\]$/g, "");
          const rIsRawIp = detectIpVersion(rHost) !== 0;
          const rHasCustomPort =
            Boolean(resolvedParsed.port) && resolvedParsed.port !== "80" && resolvedParsed.port !== "443";
          const httpsUrl =
            !rIsRawIp && !rHasCustomPort
              ? resolvedTarget
                  .replace(/^http:\/\//i, "https://")
                  .replace(/^(https:\/\/[^/:]+):80(?=\/|$)/i, "$1")
              : "";
          return jsonFetchResponse(200, {
            ok: true,
            redirected: resolvedTarget !== startUrlStr,
            resolvedUrl: resolvedTarget,
            httpsUrl
          });
        } finally {
          linked.cleanup();
        }
      } catch (resolveErr: any) {
        return jsonFetchResponse(502, {
          ok: false,
          error: resolveErr?.message || "Falha ao resolver redirecionamento."
        });
      }
    }

    const isAcceptableResponse = (r: Response | null): boolean => {
      if (!r || r.status >= 400) return false;
      const ct = (r.headers.get("content-type") || "").toLowerCase();
      if (ct.includes("text/html") && !isPlaylist) return false;
      if (
        requestedStartOffset > 0 &&
        !isHeadRequest &&
        !isPlaylist &&
        r.status === 200 &&
        !r.headers.get("content-range")
      ) {
        return false;
      }
      return true;
    };

    const isRedetoons = /redetoons\./i.test(targetUrl);
    const isAwnagk = /awnagk\.gviudclrb\.com/i.test(targetUrl);
    const isFcoidok = /fcoidok\.cisantkdh\.com/i.test(targetUrl);
    let targetOrigin = "";
    try {
      targetOrigin = new URL(targetUrl).origin;
    } catch {}

    const altSchemeUrl = (() => {
      try {
        const parsedTarget = new URL(targetUrl);
        const targetHost = parsedTarget.hostname.replace(/^\[|\]$/g, "");
        if (parsedTarget.protocol === "http:") {
          if (isAwnagk || detectIpVersion(targetHost) !== 0) return "";
          if (parsedTarget.port && parsedTarget.port !== "80") return "";
          return targetUrl.replace(/^http:\/\//i, "https://").replace(/^(https:\/\/[^/:]+):80(?=\/|$)/i, "$1");
        }
        if (parsedTarget.protocol === "https:") {
          return targetUrl.replace(/^https:\/\//i, "http://").replace(/^(http:\/\/[^/:]+):443(?=\/|$)/i, "$1");
        }
      } catch {}
      return "";
    })();

    const mirrorFallbackUrl = (() => {
      try {
        const parsedTarget = new URL(targetUrl);
        if (!/^\/vod\/[^/?#]+_media\.(?:mp4|ts|m3u8|mkv|flv|webm|mov|m4v)$/i.test(parsedTarget.pathname)) {
          return "";
        }
        if (isFcoidok) {
          return `http://awnagk.gviudclrb.com${parsedTarget.pathname}${parsedTarget.search}`;
        }
        if (isAwnagk) {
          return `https://fcoidok.cisantkdh.com${parsedTarget.pathname}${parsedTarget.search}`;
        }
      } catch {}
      return "";
    })();

    const rawAttempts: Array<{
      url: string;
      referer?: string | null;
      method?: string;
      range?: string | null;
      userAgent?: string;
      noKeepAlive?: boolean;
    }> = [];

    const isIptvExoHost = /imugosi\.|egecalu\./i.test(targetUrl);
    const pushTargetPrimaryAttempts = () => {
      rawAttempts.push({
        url: targetUrl,
        referer: isRedetoons ? "https://redetoons.fun/" : null,
        method: isHeadRequest ? "HEAD" : "GET",
        range: forwardedRange || null,
        userAgent: isIptvExoHost ? EXOPLAYER_UA : BROWSER_UA
      });
      if (isHeadRequest) {
        rawAttempts.push({
          url: targetUrl,
          referer: isRedetoons ? "https://redetoons.fun/" : null,
          method: "GET",
          range: "bytes=0-0",
          userAgent: isIptvExoHost ? EXOPLAYER_UA : BROWSER_UA
        });
      }
    };

    const pushMirrorAttempts = () => {
      if (!mirrorFallbackUrl) return;
      rawAttempts.push({
        url: mirrorFallbackUrl,
        referer: null,
        method: isHeadRequest ? "HEAD" : "GET",
        range: forwardedRange || null,
        userAgent: BROWSER_UA
      });
      if (isHeadRequest) {
        rawAttempts.push({
          url: mirrorFallbackUrl,
          referer: null,
          method: "GET",
          range: "bytes=0-0",
          userAgent: BROWSER_UA
        });
      }
    };

    // On Cloudflare edge workers, fcoidok (Cloudflare-proxied) often hits CF-to-CF 403/1000,
    // whereas the CacheFly mirror (awnagk) succeeds directly in ~20ms. Prioritize mirror first on edge.
    if (inEdgeRuntime && isFcoidok && mirrorFallbackUrl) {
      pushMirrorAttempts();
      pushTargetPrimaryAttempts();
    } else {
      pushTargetPrimaryAttempts();
      pushMirrorAttempts();
    }

    if (!isAwnagk && !isFcoidok) {
      if (!isRedetoons) {
        // Try Android ExoPlayer / media player UAs early on IPTV & external VOD hosts before Referer spoofing
        rawAttempts.push({
          url: targetUrl,
          referer: null,
          method: isHeadRequest ? "HEAD" : "GET",
          range: forwardedRange || null,
          userAgent: isIptvExoHost ? BROWSER_UA : EXOPLAYER_UA,
          noKeepAlive: true
        });
        rawAttempts.push({
          url: targetUrl,
          referer: null,
          method: isHeadRequest ? "HEAD" : "GET",
          range: forwardedRange || null,
          userAgent: MEDIA_UA,
          noKeepAlive: true
        });
        rawAttempts.push({
          url: targetUrl,
          referer: null,
          method: isHeadRequest ? "HEAD" : "GET",
          range: forwardedRange || null,
          userAgent: VLC_UA,
          noKeepAlive: true
        });
      }

      rawAttempts.push({
        url: targetUrl,
        referer: isRedetoons ? "https://redetoons.cards/" : targetOrigin ? `${targetOrigin}/` : null,
        method: "GET",
        range: forwardedRange || null,
        userAgent: BROWSER_UA,
        noKeepAlive: true
      });

      if (isRedetoons) {
        rawAttempts.push({
          url: targetUrl,
          referer: null,
          method: "GET",
          range: forwardedRange || null,
          userAgent: BROWSER_UA
        });
        rawAttempts.push({
          url: targetUrl,
          referer: null,
          method: "GET",
          range: forwardedRange || null,
          userAgent: MEDIA_UA
        });
      }
    }

    if (altSchemeUrl) {
      rawAttempts.push({
        url: altSchemeUrl,
        referer: null,
        method: "GET",
        range: forwardedRange || null,
        userAgent: BROWSER_UA,
        noKeepAlive: true
      });
      if (!isAwnagk && !isFcoidok) {
        rawAttempts.push({
          url: altSchemeUrl,
          referer: null,
          method: "GET",
          range: forwardedRange || null,
          userAgent: MEDIA_UA,
          noKeepAlive: true
        });
      }
    }

    if (!isAwnagk && !isFcoidok && !isRedetoons) {
      rawAttempts.push({
        url: targetUrl,
        referer: null,
        method: "GET",
        range: requestedStartOffset === 0 ? null : forwardedRange || null,
        userAgent: VLC_UA,
        noKeepAlive: true
      });
    }

    const cachedMirrorHint = getCachedMirrorHint(targetUrl);

    const seenKeys = new Set<string>();
    const filteredAttempts = rawAttempts.filter((a) => {
      const k = `${a.url}|${a.referer || ""}|${a.method || "GET"}|${a.range || ""}|${a.userAgent || ""}|${a.noKeepAlive ? 1 : 0}`;
      if (seenKeys.has(k)) return false;
      seenKeys.add(k);
      return true;
    });

    // If a working mirror & UA were already verified recently for this exact URL, move that exact combo first
    const attempts = (() => {
      if (!cachedMirrorHint || isHeadRequest) return filteredAttempts;
      let hintIdx = filteredAttempts.findIndex(
        (a) =>
          a.url === cachedMirrorHint.url &&
          (a.userAgent || BROWSER_UA) === cachedMirrorHint.userAgent &&
          (a.referer || null) === cachedMirrorHint.referer
      );
      if (hintIdx < 0) {
        hintIdx = filteredAttempts.findIndex((a) => a.url === cachedMirrorHint.url);
      }
      if (hintIdx <= 0) return filteredAttempts;
      const hinted = {
        ...filteredAttempts[hintIdx],
        referer: cachedMirrorHint.referer,
        userAgent: cachedMirrorHint.userAgent || filteredAttempts[hintIdx].userAgent
      };
      return [hinted, ...filteredAttempts.slice(0, hintIdx), ...filteredAttempts.slice(hintIdx + 1)];
    })();

    let response: Response | null = null;
    let resolvedFinalUrl = targetUrl;
    let winningAttempt: (typeof attempts)[number] | null = null;
    const permanentUnreachableUrls = new Set<string>();
    let lastAttemptStatus = 0;

    const executeAttemptWithRangeFallback = async (
      attempt: (typeof attempts)[number],
      signalOverride?: AbortSignal
    ): Promise<{ response: Response | null; finalUrl: string; blockedByWafAfterRedirect?: boolean }> => {
      let { response: candidate, finalUrl, blockedByWafAfterRedirect } = await fetchWithRedirects(attempt.url, {
        ...attempt,
        signal: signalOverride
      });

      if (
        candidate &&
        (candidate.status === 416 || candidate.status === 500 || candidate.status === 501 || candidate.status === 400) &&
        wasRangeClamped &&
        attempt.range === forwardedRange &&
        rawRange &&
        rawRange !== forwardedRange
      ) {
        try {
          await candidate.body?.cancel?.();
        } catch {}
        const retryRes = await fetchWithRedirects(attempt.url, {
          ...attempt,
          range: rawRange,
          noKeepAlive: true,
          signal: signalOverride
        });
        candidate = retryRes.response;
        finalUrl = retryRes.finalUrl;
        blockedByWafAfterRedirect = retryRes.blockedByWafAfterRedirect;
      }

      // Drop Range header when upstream rejects Range (416 / 501 / 400) or throws 500/502/503 (or 403 on small probe range) at offset 0
      const isTinyProbeRange = Boolean(attempt.range && /^bytes=0-(?:0|31|63)$/i.test(attempt.range));
      if (
        candidate &&
        !isHeadRequest &&
        requestedStartOffset === 0 &&
        Boolean(attempt.range) &&
        (candidate.status === 416 ||
          candidate.status === 501 ||
          candidate.status === 400 ||
          candidate.status === 500 ||
          candidate.status === 502 ||
          (candidate.status === 403 && isTinyProbeRange))
      ) {
        try {
          await candidate.body?.cancel?.();
        } catch {}
        const unRangedRes = await fetchWithRedirects(attempt.url, {
          ...attempt,
          range: null,
          noKeepAlive: true,
          signal: signalOverride
        });
        candidate = unRangedRes.response;
        finalUrl = unRangedRes.finalUrl;
        blockedByWafAfterRedirect = unRangedRes.blockedByWafAfterRedirect;
      }

      return { response: candidate, finalUrl, blockedByWafAfterRedirect };
    };

    const considerCandidate = async (
      candidate: Response | null,
      finalUrl: string,
      attempt: (typeof attempts)[number]
    ): Promise<boolean> => {
      lastAttemptStatus = candidate?.status || 0;
      if (isAcceptableResponse(candidate)) {
        try {
          if (response && response !== candidate) {
            await response.body?.cancel?.();
          }
        } catch {}
        response = candidate;
        resolvedFinalUrl = finalUrl || attempt.url;
        winningAttempt = attempt;
        return true;
      }
      if (candidate) {
        const ct = (candidate.headers.get("content-type") || "").toLowerCase();
        const candidateIsHtml = ct.includes("text/html") && !isPlaylist;
        const isUnranged200ForSeek =
          requestedStartOffset > 0 &&
          !isHeadRequest &&
          !isPlaylist &&
          candidate.status === 200 &&
          !candidate.headers.get("content-range");
        const isEdgeFcoidokBlock =
          inEdgeRuntime &&
          candidate.status === 403 &&
          /fcoidok\.cisantkdh\.com/i.test(finalUrl || attempt.url);
        if (
          !response ||
          (response.status >= 500 && candidate.status < 500 && !isEdgeFcoidokBlock) ||
          (isUnranged200ForSeek && !candidateIsHtml)
        ) {
          try {
            await response?.body?.cancel?.();
          } catch {}
          response = candidate;
          resolvedFinalUrl = finalUrl || attempt.url;
        } else {
          try {
            await candidate.body?.cancel?.();
          } catch {}
        }
      }
      return false;
    };

    // Speculative hedged racing is disabled by default to avoid doubling origin load at 500+ concurrency;
    // enable explicitly via ENABLE_HEDGED_RACING=1 only when low-concurrency multi-CDN racing is desired.
    const hedgedRacingEnabled =
      typeof process !== "undefined" && process.env?.ENABLE_HEDGED_RACING === "1";
    let startSeqIdx = 0;
    const distinctSecondIdx = attempts.findIndex((a, idx) => idx > 0 && a.url !== attempts[0]?.url);
    if (hedgedRacingEnabled && !cachedMirrorHint && !isHeadRequest && distinctSecondIdx === 1) {
      startSeqIdx = 2;
      const a0 = attempts[0];
      const a1 = attempts[1];
      const raceCtrl0 = new AbortController();
      const raceCtrl1 = new AbortController();
      let onRaceAbortNotify: (() => void) | null = null;
      const linkToParent = () => {
        try { raceCtrl0.abort(); } catch {}
        try { raceCtrl1.abort(); } catch {}
        if (onRaceAbortNotify) onRaceAbortNotify();
      };
      if (parentAbort) {
        if (parentAbort.aborted) linkToParent();
        else parentAbort.addEventListener("abort", linkToParent, { once: true });
      }

      try {
        await new Promise<void>((resolveRace, rejectRace) => {
          let settledCount = 0;
          let a1Started = false;
          let winnerFound = false;
          let raceFinished = false;
          let fatalSecurityErr: any = null;
          let hedgeTimer: ReturnType<typeof setTimeout> | null = null;

          const finishRace = () => {
            if (raceFinished) return;
            raceFinished = true;
            if (hedgeTimer) {
              clearTimeout(hedgeTimer);
              hedgeTimer = null;
            }
            if (fatalSecurityErr) rejectRace(fatalSecurityErr);
            else resolveRace();
          };
          onRaceAbortNotify = finishRace;
          if (parentAbort?.aborted) {
            finishRace();
            return;
          }

          const runBranch = async (attempt: (typeof attempts)[number], ownCtrl: AbortController, peerCtrl: AbortController, isSecond: boolean) => {
            try {
              const res = await executeAttemptWithRangeFallback(attempt, ownCtrl.signal);
              if (winnerFound || raceFinished || parentAbort?.aborted) {
                try { await res.response?.body?.cancel?.(); } catch {}
                return;
              }
              const won = await considerCandidate(res.response, res.finalUrl, attempt);
              if (won && !winnerFound) {
                winnerFound = true;
                try { peerCtrl.abort(); } catch {}
                finishRace();
                return;
              }
              if (!isSecond && !a1Started && !parentAbort?.aborted) {
                if (hedgeTimer) {
                  clearTimeout(hedgeTimer);
                  hedgeTimer = null;
                }
                startBranch1();
              }
            } catch (err: any) {
              if (!winnerFound && !raceFinished && !parentAbort?.aborted && !ownCtrl.signal.aborted) {
                const errMsg = String(err?.message || "");
                if (/inválida|bloquead|credenciais|permitid|resolver/i.test(errMsg)) {
                  fatalSecurityErr = err;
                  winnerFound = true;
                  try { peerCtrl.abort(); } catch {}
                  finishRace();
                  return;
                }
                if (err?.skipHttpsUpgrade && altSchemeUrl && attempt.url === targetUrl) {
                  permanentUnreachableUrls.add(altSchemeUrl);
                }
              }
              if (!isSecond && !a1Started && !winnerFound && !parentAbort?.aborted) {
                if (hedgeTimer) {
                  clearTimeout(hedgeTimer);
                  hedgeTimer = null;
                }
                startBranch1();
              }
            } finally {
              settledCount += 1;
              if (!winnerFound && ((a1Started && settledCount >= 2) || parentAbort?.aborted)) {
                finishRace();
              }
            }
          };

          const startBranch1 = () => {
            if (a1Started || winnerFound || raceFinished || parentAbort?.aborted) return;
            a1Started = true;
            runBranch(a1, raceCtrl1, raceCtrl0, true);
          };

          hedgeTimer = setTimeout(startBranch1, 1400);
          runBranch(a0, raceCtrl0, raceCtrl1, false);
        });
      } finally {
        if (parentAbort) parentAbort.removeEventListener("abort", linkToParent);
      }
    }

    for (let i = startSeqIdx; i < attempts.length && !winningAttempt; i++) {
      const attempt = attempts[i];
      if (parentAbort?.aborted) break;
      if (i > 0 && Date.now() - requestStartMs >= PROXY_BUDGET_MS) break;
      if (permanentUnreachableUrls.has(attempt.url)) continue;

      const negKey = `${attempt.url}|${attempt.userAgent || BROWSER_UA}`;
      if (i < attempts.length - 1 && isAttemptInNegativeCooldown(negKey)) {
        continue;
      }

      if (
        i > 0 &&
        attempt.url === attempts[i - 1]?.url &&
        (lastAttemptStatus === 500 ||
          lastAttemptStatus === 502 ||
          lastAttemptStatus === 503 ||
          lastAttemptStatus === 504 ||
          lastAttemptStatus === 429 ||
          lastAttemptStatus === 0) &&
        Date.now() - requestStartMs + 550 < PROXY_BUDGET_MS
      ) {
        const delayMs = lastAttemptStatus === 500 || lastAttemptStatus === 429 ? 420 : 320;
        await new Promise((r) => setTimeout(r, delayMs));
        if (parentAbort?.aborted) break;
      }

      try {
        const { response: candidate, finalUrl, blockedByWafAfterRedirect } = await executeAttemptWithRangeFallback(attempt);
        if (await considerCandidate(candidate, finalUrl, attempt)) {
          negativeAttemptCache.delete(negKey);
          break;
        }
        const candStatus = candidate?.status || 0;
        if (candStatus === 404 || candStatus === 410) {
          permanentUnreachableUrls.add(attempt.url);
          markAttemptNegativeCooldown(negKey);
        } else if (candStatus === 403 || candStatus >= 500) {
          markAttemptNegativeCooldown(negKey);
        }
        if (blockedByWafAfterRedirect && attempt.url === targetUrl) {
          // Hop 1 already succeeded and redirected to a Cloudflare-protected storage node; avoid hammering Hop 1 with MEDIA_UA/Referer
          break;
        }
      } catch (attemptErr: any) {
        if (parentAbort?.aborted) break;
        const errMsg = String(attemptErr?.message || "");
        if (/inválida|bloquead|credenciais|permitid|resolver/i.test(errMsg)) {
          throw attemptErr;
        }
        lastAttemptStatus = 0;
        markAttemptNegativeCooldown(negKey);
        if (attemptErr?.skipHttpsUpgrade && altSchemeUrl) {
          permanentUnreachableUrls.add(altSchemeUrl);
        }
      }
    }

    if (winningAttempt) {
      setCachedMirrorHint(
        targetUrl,
        winningAttempt.url,
        winningAttempt.referer || null,
        winningAttempt.userAgent || BROWSER_UA
      );
    } else if (cachedMirrorHint) {
      resolvedMirrorCache.delete(targetUrl);
    }

    if (parentAbort?.aborted) {
      try {
        await response?.body?.cancel?.();
      } catch {}
      return new Response(null, { status: 499, headers: buildVideoProxyCorsHeaders() });
    }

    if (!response) {
      return jsonFetchResponse(502, { error: "Upstream unavailable" });
    }

    const selectedCt = (response.headers.get("content-type") || "").toLowerCase();
    const originShieldUrl =
      typeof process !== "undefined" ? String(process.env?.ORIGIN_SHIELD_URL || "").trim() : "";
    const isShieldHop = reqUrl.searchParams.get("shield") === "1";

    if (
      originShieldUrl &&
      !isShieldHop &&
      (response.status === 403 || (selectedCt.includes("text/html") && !isPlaylist))
    ) {
      try {
        await response.body?.cancel?.();
      } catch {}
      const shieldEndpoint = `${originShieldUrl.replace(/\/+$/, "")}/api/stream-video?shield=1&url=${encodeURIComponent(targetUrl)}`;
      const shieldHeaders: Record<string, string> = {};
      if (forwardedRange) shieldHeaders["Range"] = forwardedRange;
      const shieldKey = typeof process !== "undefined" ? String(process.env?.ORIGIN_SHIELD_KEY || "").trim() : "";
      if (shieldKey) shieldHeaders["X-Origin-Shield-Key"] = shieldKey;
      const shieldRes = await fetch(shieldEndpoint, {
        method,
        headers: shieldHeaders,
        signal: parentAbort
      });
      if (shieldRes.ok || shieldRes.status === 206) {
        const shHdrs = new Headers(shieldRes.headers);
        applyCorsHeaders(shHdrs);
        return new Response(isHeadRequest ? null : shieldRes.body, {
          status: shieldRes.status,
          headers: shHdrs
        });
      }
      try { await shieldRes.body?.cancel?.(); } catch {}
    }

    if (selectedCt.includes("text/html") && !isPlaylist) {
      try {
        await response.body?.cancel?.();
      } catch {}
      return jsonFetchResponse(502, {
        error: "Origem retornou página HTML em vez de vídeo."
      });
    }

    if (response.status >= 400) {
      try {
        await response.body?.cancel?.();
      } catch {}
      return jsonFetchResponse(response.status, { error: `Upstream HTTP ${response.status}` });
    }

    const upstreamType = (response.headers.get("content-type") || "").toLowerCase();
    const responseLooksLikePlaylist =
      isPlaylist ||
      /\.m3u8(\?|#|$)/i.test(resolvedFinalUrl) ||
      upstreamType.includes("mpegurl") ||
      upstreamType.includes("m3u8");

    const upstreamContentLength = Number(response.headers.get("content-length") || 0);

    if (
      requestedStartOffset > 0 &&
      !isHeadRequest &&
      !responseLooksLikePlaylist &&
      response.status === 200 &&
      !response.headers.get("content-range")
    ) {
      try {
        await response.body?.cancel?.();
      } catch {}
      const h416 = new Headers({
        "Content-Range": upstreamContentLength > 0 ? `bytes */${upstreamContentLength}` : "bytes */*",
        "Accept-Ranges": "none",
        "Cache-Control": "private, no-store, no-transform"
      });
      applyCorsHeaders(h416);
      return new Response(null, { status: 416, headers: h416 });
    }

    const outStatus = isHeadRequest && response.status === 206 ? 200 : response.status;
    const outHeaders = new Headers();

    const forwardHeaders = [
      "content-type",
      "content-length",
      "content-range",
      "accept-ranges",
      "last-modified",
      "etag"
    ];
    response.headers.forEach((val, key) => {
      const lowerKey = key.toLowerCase();
      if (!forwardHeaders.includes(lowerKey)) return;
      if (isHeadRequest && lowerKey === "content-range") return;
      if (responseLooksLikePlaylist && (lowerKey === "content-length" || lowerKey === "content-range")) return;
      outHeaders.set(key, val);
    });

    if (responseLooksLikePlaylist) {
      outHeaders.set("Content-Type", "application/vnd.apple.mpegurl");
    } else if (
      !upstreamType ||
      upstreamType.includes("application/octet-stream") ||
      upstreamType.includes("binary/octet-stream") ||
      upstreamType.includes("text/plain") ||
      upstreamType.includes("application/mp4") ||
      upstreamType.includes("matroska") ||
      upstreamType.includes("force-download") ||
      !upstreamType.includes("/")
    ) {
      outHeaders.set("Content-Type", inferVideoMimeType(resolvedFinalUrl || targetUrl));
    }

    if (isHeadRequest) {
      const contentRange = response.headers.get("content-range");
      const totalMatch = contentRange?.match(/\/(\d+)$/);
      if (totalMatch?.[1]) {
        outHeaders.set("Content-Length", totalMatch[1]);
      }
    }

    if (!outHeaders.get("accept-ranges")) {
      const supportsRanges =
        response.status === 206 || Boolean(response.headers.get("content-range"));
      outHeaders.set("Accept-Ranges", supportsRanges ? "bytes" : "none");
    }
    outHeaders.set("Cache-Control", "private, no-store, no-transform");
    applyCorsHeaders(outHeaders);

    if (isHeadRequest || !response.body) {
      try {
        await response.body?.cancel?.();
      } catch {}
      return new Response(null, { status: outStatus, headers: outHeaders });
    }

    if (responseLooksLikePlaylist && !rawRange) {
      try {
        const rawText = await response.text();
        const outText = rawText.trimStart().startsWith("#EXTM3U")
          ? rewriteM3u8Manifest(rawText, resolvedFinalUrl)
          : rawText;
        return new Response(outText, { status: outStatus, headers: outHeaders });
      } catch {
        return jsonFetchResponse(502, { error: "Falha ao ler playlist M3U8 de origem." });
      }
    }

    return new Response(response.body, { status: outStatus, headers: outHeaders });
  } catch (err: any) {
    if (parentAbort?.aborted || err?.name === "AbortError") {
      return new Response(null, { status: 499, headers: buildVideoProxyCorsHeaders() });
    }
    const msg = err?.message || "Streaming proxy failed";
    const isBlocked = /inválida|bloquead|credenciais|permitid|resolver|redirects/i.test(msg);
    console.error("Video proxy error:", msg);
    return jsonFetchResponse(isBlocked ? 403 : 500, {
      error: isBlocked ? msg : "Falha ao transmitir mídia."
    });
  }
}
