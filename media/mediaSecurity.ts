const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

let ephemeralProcessSecret: string | null = null;

function deriveDeterministicSecret(seed: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < seed.length; i++) {
    const c = seed.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  return `pk_${h1.toString(16).padStart(8, "0")}_${h2.toString(16).padStart(8, "0")}_${seed.length.toString(16)}`;
}

export function getMediaSigningSecret(explicitSecret?: string): string {
  const fromParam = String(explicitSecret || "").trim();
  if (fromParam.length >= 16) return fromParam;

  const fromEnv =
    typeof process !== "undefined" && process.env?.MEDIA_SIGNING_SECRET
      ? String(process.env.MEDIA_SIGNING_SECRET).trim()
      : "";
  if (fromEnv.length >= 16) return fromEnv;

  if (!ephemeralProcessSecret && typeof process !== "undefined" && process.env) {
    const seedParts = [
      process.env.SUPABASE_SERVICE_ROLE_KEY,
      process.env.LIVEKIT_API_SECRET,
      process.env.MUVI_PASSWORD,
      process.env.VERCEL_PROJECT_PRODUCTION_URL,
      process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "https://dtqwnzdjugqsqwmfntfr.supabase.co"
    ].filter(Boolean);
    if (seedParts.length > 0) {
      ephemeralProcessSecret = deriveDeterministicSecret(seedParts.join("|"));
    }
  }

  if (!ephemeralProcessSecret) {
    const buf = new Uint8Array(32);
    crypto.getRandomValues(buf);
    ephemeralProcessSecret = toBase64Url(buf);
  }
  return ephemeralProcessSecret;
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function fromBase64Url(b64Url: string): Uint8Array {
  const b64 = b64Url.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64Url.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const data = typeof input === "string" ? textEncoder.encode(input) : input;
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

/**
 * Computes a deterministic, credential-stripped contentId for cache sharing.
 * Embedded user/pass or transient cache-buster query params are never leaked into shared cache keys.
 */
export async function computeCanonicalContentId(rawUrl: string): Promise<string> {
  let canonical = String(rawUrl || "").trim();
  try {
    const parsed = new URL(canonical);
    parsed.username = "";
    parsed.password = "";
    parsed.hash = "";
    const dropParams = ["_r", "_cb", "__t", "_t", "cachebust", "cb"];
    for (const p of dropParams) {
      parsed.searchParams.delete(p);
    }
    parsed.searchParams.sort();
    canonical = parsed.toString();
  } catch {
    canonical = canonical.replace(/\/\/[^/@]+@/, "//");
  }
  const fullHash = await sha256Hex(canonical);
  return fullHash.slice(0, 32);
}

export type MediaAccessScope = "public" | "vod" | "watchparty" | "private";

export function classifySourceScope(
  rawUrl: string,
  options?: { explicitPrivate?: boolean; roomId?: string; hasCallerAuthHeaders?: boolean }
): MediaAccessScope {
  if (options?.explicitPrivate || options?.hasCallerAuthHeaders) {
    return "private";
  }
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username || parsed.password) {
      return "private";
    }
    if (parsed.searchParams.get("private") === "1") {
      return "private";
    }
    if (/\/(?:movie|series|live)\/[^/?#]+\/[^/?#]+(?:\/|$)/i.test(parsed.pathname)) {
      return "private";
    }
    if (/(?:^|\.)(?:imugosi|egecalu)\.[a-z0-9.-]+$/i.test(parsed.hostname)) {
      return "private";
    }
    const sensitiveParams = ["sid", "session", "jsessionid", "phpsessid"];
    for (const key of sensitiveParams) {
      if (parsed.searchParams.has(key)) return "private";
    }
  } catch {
    return "private";
  }
  if (options?.roomId) return "watchparty";
  return "vod";
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    textEncoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}

async function deriveAesKey(secret: string): Promise<CryptoKey> {
  const hashBytes = await crypto.subtle.digest(
    "SHA-256",
    textEncoder.encode(`filmasso:aes-gcm:v1:${secret}`)
  );
  return crypto.subtle.importKey("raw", hashBytes, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function sealSourceUrl(secret: string, sourceUrl: string): Promise<string> {
  const key = await deriveAesKey(secret);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    textEncoder.encode(sourceUrl)
  );
  return `${toBase64Url(iv)}.${toBase64Url(new Uint8Array(encrypted))}`;
}

export async function unsealSourceUrl(secret: string, sealed: string): Promise<string> {
  const parts = String(sealed || "").split(".");
  if (parts.length !== 2) throw new Error("Envelope inválido.");
  const iv = fromBase64Url(parts[0]);
  const cipher = fromBase64Url(parts[1]);
  const ivCopy = new Uint8Array(iv.byteLength);
  ivCopy.set(iv);
  const cipherCopy = new Uint8Array(cipher.byteLength);
  cipherCopy.set(cipher);
  const key = await deriveAesKey(secret);
  const plainBuf = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: ivCopy },
    key,
    cipherCopy
  );
  return textDecoder.decode(plainBuf);
}

export interface MediaTokenPayload {
  v: 1;
  cid: string;
  enc: string;
  scope: MediaAccessScope;
  uid?: string;
  rid?: string;
  iat: number;
  exp: number;
}

export async function signMediaToken(
  secret: string,
  params: {
    sourceUrl: string;
    cid?: string;
    scope?: MediaAccessScope;
    uid?: string;
    rid?: string;
    ttlSeconds?: number;
  }
): Promise<{ token: string; cid: string; exp: number; scope: MediaAccessScope }> {
  const nowSec = Math.floor(Date.now() / 1000);
  const ttl = Math.max(60, Math.min(Number(params.ttlSeconds || 14400), 86400));
  const exp = nowSec + ttl;
  const cid = params.cid || (await computeCanonicalContentId(params.sourceUrl));
  const scope = params.scope || classifySourceScope(params.sourceUrl, { roomId: params.rid });
  const enc = await sealSourceUrl(secret, params.sourceUrl);

  const payload: MediaTokenPayload = {
    v: 1,
    cid,
    enc,
    scope,
    ...(params.uid ? { uid: String(params.uid).slice(0, 64) } : {}),
    ...(params.rid ? { rid: String(params.rid).slice(0, 64) } : {}),
    iat: nowSec,
    exp
  };

  const bodyB64 = toBase64Url(textEncoder.encode(JSON.stringify(payload)));
  const signingInput = `v1.${bodyB64}`;
  const hmacKey = await importHmacKey(secret);
  const sigBuf = await crypto.subtle.sign("HMAC", hmacKey, textEncoder.encode(signingInput));
  const sigB64 = toBase64Url(new Uint8Array(sigBuf));
  return {
    token: `${signingInput}.${sigB64}`,
    cid,
    exp,
    scope
  };
}

export async function verifyMediaToken(
  secret: string,
  token: string
): Promise<{ payload: MediaTokenPayload; sourceUrl: string }> {
  const parts = String(token || "").trim().split(".");
  if (parts.length !== 3 || parts[0] !== "v1") {
    throw new Error("Token de mídia malformado.");
  }

  const signingInput = `${parts[0]}.${parts[1]}`;
  const providedSig = fromBase64Url(parts[2]);
  const hmacKey = await importHmacKey(secret);
  const expectedSig = new Uint8Array(
    await crypto.subtle.sign("HMAC", hmacKey, textEncoder.encode(signingInput))
  );
  if (!timingSafeEqualBytes(providedSig, expectedSig)) {
    throw new Error("Assinatura do token inválida.");
  }

  const payload = JSON.parse(textDecoder.decode(fromBase64Url(parts[1]))) as MediaTokenPayload;
  if (!payload || payload.v !== 1 || !payload.cid || !payload.enc) {
    throw new Error("Payload do token inválido.");
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(payload.exp) || payload.exp <= nowSec) {
    throw new Error("Token de mídia expirado.");
  }

  const sourceUrl = await unsealSourceUrl(secret, payload.enc);
  return { payload, sourceUrl };
}

export const VOD_GATE_COOKIE_NAME = "pk_vod_gate";

export function parseCookiesFromHeader(cookieHeader: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  const raw = String(cookieHeader || "");
  if (!raw) return out;
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export async function signVodGateToken(
  secret: string,
  uid: string,
  ttlSeconds = 14400
): Promise<{ token: string; exp: number }> {
  const nowSec = Math.floor(Date.now() / 1000);
  const exp = nowSec + Math.max(60, Math.min(Number(ttlSeconds || 14400), 86400));
  const payload = { v: 1, uid: String(uid || "").slice(0, 64), iat: nowSec, exp };
  const bodyB64 = toBase64Url(textEncoder.encode(JSON.stringify(payload)));
  const signingInput = `vg1.${bodyB64}`;
  const hmacKey = await importHmacKey(secret);
  const sigBuf = await crypto.subtle.sign("HMAC", hmacKey, textEncoder.encode(signingInput));
  return {
    token: `${signingInput}.${toBase64Url(new Uint8Array(sigBuf))}`,
    exp
  };
}

export async function verifyVodGateToken(
  secret: string,
  token: string
): Promise<{ uid: string; exp: number } | null> {
  const parts = String(token || "").trim().split(".");
  if (parts.length !== 3 || parts[0] !== "vg1") return null;
  try {
    const signingInput = `${parts[0]}.${parts[1]}`;
    const providedSig = fromBase64Url(parts[2]);
    const hmacKey = await importHmacKey(secret);
    const expectedSig = new Uint8Array(
      await crypto.subtle.sign("HMAC", hmacKey, textEncoder.encode(signingInput))
    );
    if (!timingSafeEqualBytes(providedSig, expectedSig)) return null;
    const payload = JSON.parse(textDecoder.decode(fromBase64Url(parts[1]))) as {
      v?: number;
      uid?: string;
      exp?: number;
    };
    const nowSec = Math.floor(Date.now() / 1000);
    if (!payload || payload.v !== 1 || !payload.uid || !Number.isFinite(payload.exp) || (payload.exp || 0) <= nowSec) {
      return null;
    }
    return { uid: String(payload.uid), exp: Number(payload.exp) };
  } catch {
    return null;
  }
}

export function buildVodGateSetCookieHeader(
  token: string,
  maxAgeSeconds = 14400,
  isSecure = true
): string {
  const safeMaxAge = Math.max(60, Math.min(Math.floor(maxAgeSeconds), 86400));
  const encoded = encodeURIComponent(token);
  if (isSecure) {
    return `${VOD_GATE_COOKIE_NAME}=${encoded}; HttpOnly; Path=/; Max-Age=${safeMaxAge}; SameSite=None; Secure; Partitioned`;
  }
  return `${VOD_GATE_COOKIE_NAME}=${encoded}; HttpOnly; Path=/; Max-Age=${safeMaxAge}; SameSite=Lax`;
}

export function validateMediaRequestOrigin(
  requestUrl: string,
  headers: Headers,
  extraAllowedOrigins?: string
): { ok: boolean; reason?: string } {
  const secFetchSite = String(headers.get("sec-fetch-site") || "").trim().toLowerCase();
  if (secFetchSite === "cross-site") {
    return { ok: false, reason: "Requisição cross-site não autorizada." };
  }

  const rawOrigin = headers.get("origin") || "";
  const rawReferer = headers.get("referer") || "";
  const candidate = rawOrigin || rawReferer;
  if (!candidate) {
    return { ok: true };
  }

  let callerOrigin: URL;
  try {
    callerOrigin = new URL(candidate);
  } catch {
    return { ok: false, reason: "Origin inválido." };
  }

  const callerHostWithPort = callerOrigin.host.toLowerCase();
  const callerHost = callerOrigin.hostname.toLowerCase();

  let selfOrigin: URL | null = null;
  try {
    selfOrigin = new URL(requestUrl);
  } catch {}

  if (selfOrigin) {
    const selfHostWithPort = selfOrigin.host.toLowerCase();
    const selfHost = selfOrigin.hostname.toLowerCase();
    if (callerHostWithPort === selfHostWithPort || callerHost === selfHost) {
      return { ok: true };
    }
  }

  const xfh = String(headers.get("x-forwarded-host") || "").split(",")[0].trim().toLowerCase();
  const hostHdr = String(headers.get("host") || "").split(",")[0].trim().toLowerCase();
  for (const serverHostRaw of [xfh, hostHdr]) {
    if (!serverHostRaw) continue;
    const serverHostNoPort = serverHostRaw.replace(/:\d+$/, "");
    if (callerHostWithPort === serverHostRaw || callerHost === serverHostNoPort) {
      return { ok: true };
    }
  }

  if (callerHost === "localhost" || callerHost === "127.0.0.1") {
    if (!selfOrigin || selfOrigin.hostname === "localhost" || selfOrigin.hostname === "127.0.0.1") {
      return { ok: true };
    }
  }

  const allowRaw =
    extraAllowedOrigins ||
    (typeof process !== "undefined" ? process.env?.MEDIA_ALLOWED_ORIGINS || "" : "");
  const allowedList = allowRaw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  if (allowedList.length > 0) {
    const matched = allowedList.some((entry) => {
      if (entry === "*") return false;
      if (entry.startsWith("http://") || entry.startsWith("https://")) {
        try {
          return new URL(entry).origin.toLowerCase() === callerOrigin.origin.toLowerCase();
        } catch {
          return false;
        }
      }
      return callerHost === entry || callerHost.endsWith(`.${entry}`);
    });
    if (matched) return { ok: true };
  }

  return { ok: false, reason: "Origem não autorizada." };
}

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, { count: number; resetAtMs: number }>();
  private readonly maxPerWindow: number;
  private readonly windowMs: number;
  private readonly maxBuckets: number;

  constructor(options?: { maxPerWindow?: number; windowMs?: number; maxBuckets?: number }) {
    this.maxPerWindow = Math.max(10, Number(options?.maxPerWindow || 900));
    this.windowMs = Math.max(1000, Number(options?.windowMs || 60_000));
    this.maxBuckets = Math.max(500, Number(options?.maxBuckets || 20_000));
  }

  check(key: string): { allowed: boolean; remaining: number; retryAfterSec: number } {
    const now = Date.now();
    const k = String(key || "anon").slice(0, 128);
    let entry = this.buckets.get(k);

    if (!entry || entry.resetAtMs <= now) {
      if (this.buckets.size >= this.maxBuckets) {
        for (const [bk, bv] of this.buckets.entries()) {
          if (bv.resetAtMs <= now) this.buckets.delete(bk);
          if (this.buckets.size < this.maxBuckets * 0.85) break;
        }
        if (this.buckets.size >= this.maxBuckets) {
          const oldest = this.buckets.keys().next().value;
          if (oldest) this.buckets.delete(oldest);
        }
      }
      entry = { count: 1, resetAtMs: now + this.windowMs };
      this.buckets.set(k, entry);
      return {
        allowed: true,
        remaining: Math.max(0, this.maxPerWindow - 1),
        retryAfterSec: 0
      };
    }

    entry.count += 1;
    if (entry.count > this.maxPerWindow) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Math.max(1, Math.ceil((entry.resetAtMs - now) / 1000))
      };
    }

    return {
      allowed: true,
      remaining: Math.max(0, this.maxPerWindow - entry.count),
      retryAfterSec: 0
    };
  }
}

export function extractClientIp(headers: Headers): string {
  const cfIp = headers.get("cf-connecting-ip");
  if (cfIp) return cfIp.trim();
  const xff = headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  const realIp = headers.get("x-real-ip");
  if (realIp) return realIp.trim();
  return "unknown";
}
