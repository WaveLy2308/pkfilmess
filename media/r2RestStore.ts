import { sha256Hex } from "./mediaSecurity.ts";

export interface StoredMediaMeta {
  contentType: string;
  cid: string;
  complete: boolean;
  totalBytes?: number;
  blockIndex?: number;
  byteLength: number;
  createdAt: number;
  expiresAt: number;
  lastAccessAt: number;
  sha256?: string;
}

export interface StoredMediaHead {
  key: string;
  size: number;
  etag?: string;
  meta: StoredMediaMeta;
}

export interface StoredMediaObject {
  key: string;
  size: number;
  etag?: string;
  meta: StoredMediaMeta;
  body: ReadableStream<Uint8Array>;
}

export interface StoredListEntry {
  key: string;
  size: number;
  uploadedAt: number;
  lastAccessAt: number;
  expiresAt: number;
}

export interface SharedMediaStore {
  readonly backendName: string;
  readonly maxCacheBytes: number;
  getObject(key: string, range?: { offset: number; length: number }): Promise<StoredMediaObject | null>;
  headObject(key: string): Promise<StoredMediaHead | null>;
  putObject(key: string, data: Uint8Array, meta: StoredMediaMeta): Promise<void>;
  deleteObjects(keys: string[]): Promise<void>;
  listObjects(prefix: string, cursor?: string, limit?: number): Promise<{
    objects: StoredListEntry[];
    truncated: boolean;
    cursor?: string;
  }>;
  getStats(): Promise<{
    backend: string;
    totalBytes: number;
    objectCount: number;
    maxBytes: number;
  }>;
}

function parseMetaFromRecord(
  raw: Record<string, string | undefined>,
  fallbackSize: number,
  fallbackKey: string
): StoredMediaMeta {
  const now = Date.now();
  return {
    contentType: raw["content-type"] || raw.contentType || "application/octet-stream",
    cid: raw.cid || fallbackKey.split("/")[1] || "unknown",
    complete: raw.complete !== "false" && raw.complete !== "0",
    totalBytes: raw["total-bytes"] ? Number(raw["total-bytes"]) : raw.totalBytes ? Number(raw.totalBytes) : undefined,
    blockIndex:
      raw["block-index"] !== undefined
        ? Number(raw["block-index"])
        : raw.blockIndex !== undefined
          ? Number(raw.blockIndex)
          : undefined,
    byteLength: raw["byte-length"] ? Number(raw["byte-length"]) : fallbackSize,
    createdAt: raw["created-at"] ? Number(raw["created-at"]) : now,
    expiresAt: raw["expires-at"] ? Number(raw["expires-at"]) : now + 24 * 3600 * 1000,
    lastAccessAt: raw["last-access-at"] ? Number(raw["last-access-at"]) : now,
    sha256: raw.sha256 || undefined
  };
}

function serializeMetaMap(meta: StoredMediaMeta): Record<string, string> {
  const out: Record<string, string> = {
    "content-type": meta.contentType,
    cid: meta.cid,
    complete: meta.complete ? "true" : "false",
    "byte-length": String(meta.byteLength),
    "created-at": String(meta.createdAt),
    "expires-at": String(meta.expiresAt),
    "last-access-at": String(meta.lastAccessAt)
  };
  if (meta.totalBytes !== undefined && Number.isFinite(meta.totalBytes)) {
    out["total-bytes"] = String(meta.totalBytes);
  }
  if (meta.blockIndex !== undefined && Number.isFinite(meta.blockIndex)) {
    out["block-index"] = String(meta.blockIndex);
  }
  if (meta.sha256) {
    out.sha256 = meta.sha256;
  }
  return out;
}

export interface R2BindingLike {
  get(
    key: string,
    options?: { range?: { offset: number; length: number } }
  ): Promise<{
    key: string;
    size: number;
    etag: string;
    body: ReadableStream<Uint8Array>;
    httpMetadata?: { contentType?: string };
    customMetadata?: Record<string, string>;
  } | null>;
  head(key: string): Promise<{
    key: string;
    size: number;
    etag: string;
    uploaded: Date;
    httpMetadata?: { contentType?: string };
    customMetadata?: Record<string, string>;
  } | null>;
  put(
    key: string,
    value: Uint8Array | ArrayBuffer | ReadableStream<Uint8Array>,
    options?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> }
  ): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
  list(options?: {
    prefix?: string;
    cursor?: string;
    limit?: number;
    include?: Array<"httpMetadata" | "customMetadata">;
  }): Promise<{
    objects: Array<{
      key: string;
      size: number;
      uploaded: Date;
      customMetadata?: Record<string, string>;
    }>;
    truncated: boolean;
    cursor?: string;
  }>;
}

/**
 * Native Cloudflare Worker R2Bucket binding adapter (zero-copy ReadableStream).
 */
export class WorkerR2BucketStore implements SharedMediaStore {
  readonly backendName = "cloudflare-r2-binding";
  readonly maxCacheBytes: number;
  private readonly bucket: R2BindingLike;

  constructor(bucket: R2BindingLike, maxCacheBytes = 500 * 1024 * 1024 * 1024) {
    this.bucket = bucket;
    this.maxCacheBytes = maxCacheBytes;
  }

  async getObject(key: string, range?: { offset: number; length: number }): Promise<StoredMediaObject | null> {
    const obj = await this.bucket.get(key, range ? { range } : undefined);
    if (!obj || !obj.body) return null;
    const meta = parseMetaFromRecord(
      {
        ...(obj.customMetadata || {}),
        ...(obj.httpMetadata?.contentType ? { "content-type": obj.httpMetadata.contentType } : {})
      },
      obj.size,
      key
    );
    if (!meta.complete || meta.expiresAt <= Date.now()) {
      return null;
    }
    return {
      key: obj.key,
      size: obj.size,
      etag: obj.etag,
      meta,
      body: obj.body
    };
  }

  async headObject(key: string): Promise<StoredMediaHead | null> {
    const obj = await this.bucket.head(key);
    if (!obj) return null;
    const meta = parseMetaFromRecord(
      {
        ...(obj.customMetadata || {}),
        ...(obj.httpMetadata?.contentType ? { "content-type": obj.httpMetadata.contentType } : {})
      },
      obj.size,
      key
    );
    if (!meta.complete || meta.expiresAt <= Date.now()) {
      return null;
    }
    return {
      key: obj.key,
      size: obj.size,
      etag: obj.etag,
      meta
    };
  }

  async putObject(key: string, data: Uint8Array, meta: StoredMediaMeta): Promise<void> {
    if (!meta.complete) {
      throw new Error("Recusado gravar objeto incompleto no cache R2.");
    }
    await this.bucket.put(key, data, {
      httpMetadata: { contentType: meta.contentType },
      customMetadata: serializeMetaMap(meta)
    });
  }

  async deleteObjects(keys: string[]): Promise<void> {
    if (!keys.length) return;
    for (let i = 0; i < keys.length; i += 1000) {
      await this.bucket.delete(keys.slice(i, i + 1000));
    }
  }

  async listObjects(prefix: string, cursor?: string, limit = 500) {
    const res = await this.bucket.list({
      prefix,
      cursor,
      limit,
      include: ["customMetadata"]
    });
    return {
      objects: (res.objects || []).map((o) => {
        const cm = o.customMetadata || {};
        const uploadedAt = o.uploaded ? o.uploaded.getTime() : Date.now();
        return {
          key: o.key,
          size: o.size,
          uploadedAt,
          lastAccessAt: cm["last-access-at"] ? Number(cm["last-access-at"]) : uploadedAt,
          expiresAt: cm["expires-at"] ? Number(cm["expires-at"]) : uploadedAt + 24 * 3600 * 1000
        };
      }),
      truncated: Boolean(res.truncated),
      cursor: res.cursor
    };
  }

  async getStats() {
    let totalBytes = 0;
    let objectCount = 0;
    let cursor: string | undefined;
    let guard = 0;
    do {
      const page = await this.listObjects("", cursor, 1000);
      for (const item of page.objects) {
        totalBytes += item.size;
        objectCount += 1;
      }
      cursor = page.truncated ? page.cursor : undefined;
      guard += 1;
    } while (cursor && guard < 20);
    return {
      backend: this.backendName,
      totalBytes,
      objectCount,
      maxBytes: this.maxCacheBytes
    };
  }
}

async function hmacSha256Raw(key: Uint8Array | string, data: string): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const keyBytes = typeof key === "string" ? enc.encode(key) : key;
  const keyCopy = new Uint8Array(keyBytes.byteLength);
  keyCopy.set(keyBytes);
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyCopy,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, enc.encode(data));
  return new Uint8Array(sig);
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

function encodeRfc3986Path(path: string): string {
  return path
    .split("/")
    .map((seg) => encodeURIComponent(seg).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))
    .join("/");
}

/**
 * Zero-dependency S3 SigV4 adapter for Cloudflare R2 over HTTPS (Node.js / Vercel / Origin-Shield).
 */
export class R2S3SigV4Store implements SharedMediaStore {
  readonly backendName = "cloudflare-r2-s3";
  readonly maxCacheBytes: number;
  private readonly endpointUrl: URL;
  private readonly bucket: string;
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;
  private readonly region: string;

  constructor(config: {
    endpoint: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
    region?: string;
    maxCacheBytes?: number;
  }) {
    this.endpointUrl = new URL(config.endpoint.replace(/\/+$/, ""));
    this.bucket = config.bucket;
    this.accessKeyId = config.accessKeyId;
    this.secretAccessKey = config.secretAccessKey;
    this.region = config.region || "auto";
    this.maxCacheBytes = config.maxCacheBytes || 500 * 1024 * 1024 * 1024;
  }

  private async signedFetch(
    method: string,
    keyPath: string,
    queryPairs: Array<[string, string]> = [],
    extraHeaders: Record<string, string> = {},
    body?: Uint8Array
  ): Promise<Response> {
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
    const dateStamp = amzDate.slice(0, 8);
    const cleanKey = keyPath.replace(/^\/+/, "");
    const canonicalUri = cleanKey
      ? `/${encodeRfc3986Path(this.bucket)}/${encodeRfc3986Path(cleanKey)}`
      : `/${encodeRfc3986Path(this.bucket)}`;

    const sortedQuery = [...queryPairs].sort((a, b) => a[0].localeCompare(b[0]));
    const canonicalQuery = sortedQuery
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join("&");

    const payloadHash = body ? await sha256Hex(body) : "UNSIGNED-PAYLOAD";

    const headersLower: Record<string, string> = {
      host: this.endpointUrl.host,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate
    };
    for (const [k, v] of Object.entries(extraHeaders)) {
      headersLower[k.toLowerCase()] = v.trim();
    }

    const signedHeaderKeys = Object.keys(headersLower).sort();
    const canonicalHeaders = signedHeaderKeys.map((k) => `${k}:${headersLower[k]}\n`).join("");
    const signedHeadersStr = signedHeaderKeys.join(";");

    const canonicalRequest = [
      method.toUpperCase(),
      canonicalUri,
      canonicalQuery,
      canonicalHeaders,
      signedHeadersStr,
      payloadHash
    ].join("\n");

    const scope = `${dateStamp}/${this.region}/s3/aws4_request`;
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      scope,
      await sha256Hex(canonicalRequest)
    ].join("\n");

    const kDate = await hmacSha256Raw(`AWS4${this.secretAccessKey}`, dateStamp);
    const kRegion = await hmacSha256Raw(kDate, this.region);
    const kService = await hmacSha256Raw(kRegion, "s3");
    const kSigning = await hmacSha256Raw(kService, "aws4_request");
    const signature = bytesToHex(await hmacSha256Raw(kSigning, stringToSign));

    const authHeader = `AWS4-HMAC-SHA256 Credential=${this.accessKeyId}/${scope}, SignedHeaders=${signedHeadersStr}, Signature=${signature}`;
    const targetUrl = `${this.endpointUrl.origin}${canonicalUri}${canonicalQuery ? `?${canonicalQuery}` : ""}`;

    const reqHeaders = new Headers();
    for (const [k, v] of Object.entries(headersLower)) {
      if (k !== "host") reqHeaders.set(k, v);
    }
    reqHeaders.set("Authorization", authHeader);

    let reqBody: BodyInit | undefined;
    if (body) {
      const copy = new Uint8Array(body.byteLength);
      copy.set(body);
      reqBody = copy.buffer;
    }

    return fetch(targetUrl, {
      method,
      headers: reqHeaders,
      body: reqBody
    });
  }

  private extractAmzMeta(headers: Headers, fallbackSize: number, key: string): StoredMediaMeta {
    const raw: Record<string, string | undefined> = {};
    headers.forEach((val, hKey) => {
      const lower = hKey.toLowerCase();
      if (lower.startsWith("x-amz-meta-")) {
        raw[lower.slice("x-amz-meta-".length)] = val;
      } else if (lower === "content-type") {
        raw["content-type"] = val;
      }
    });
    return parseMetaFromRecord(raw, fallbackSize, key);
  }

  async getObject(key: string, range?: { offset: number; length: number }): Promise<StoredMediaObject | null> {
    const extra: Record<string, string> = {};
    if (range) {
      const end = range.offset + Math.max(1, range.length) - 1;
      extra["range"] = `bytes=${range.offset}-${end}`;
    }
    const res = await this.signedFetch("GET", key, [], extra);
    if (res.status === 404 || !res.ok || !res.body) {
      try { await res.body?.cancel?.(); } catch {}
      return null;
    }
    const size = Number(res.headers.get("content-length") || 0);
    const meta = this.extractAmzMeta(res.headers, size, key);
    if (!meta.complete || meta.expiresAt <= Date.now()) {
      try { await res.body?.cancel?.(); } catch {}
      return null;
    }
    return {
      key,
      size: meta.byteLength || size,
      etag: res.headers.get("etag") || undefined,
      meta,
      body: res.body
    };
  }

  async headObject(key: string): Promise<StoredMediaHead | null> {
    const res = await this.signedFetch("HEAD", key);
    try { await res.body?.cancel?.(); } catch {}
    if (!res.ok) return null;
    const size = Number(res.headers.get("content-length") || 0);
    const meta = this.extractAmzMeta(res.headers, size, key);
    if (!meta.complete || meta.expiresAt <= Date.now()) return null;
    return {
      key,
      size,
      etag: res.headers.get("etag") || undefined,
      meta
    };
  }

  async putObject(key: string, data: Uint8Array, meta: StoredMediaMeta): Promise<void> {
    if (!meta.complete) {
      throw new Error("Recusado gravar objeto incompleto no cache R2.");
    }
    const headers: Record<string, string> = {
      "content-type": meta.contentType
    };
    for (const [mk, mv] of Object.entries(serializeMetaMap(meta))) {
      headers[`x-amz-meta-${mk}`] = mv;
    }
    const res = await this.signedFetch("PUT", key, [], headers, data);
    if (!res.ok) {
      const errTxt = await res.text().catch(() => "");
      throw new Error(`Falha ao gravar no R2 (${res.status}): ${errTxt.slice(0, 200)}`);
    }
    try { await res.body?.cancel?.(); } catch {}
  }

  async deleteObjects(keys: string[]): Promise<void> {
    for (const key of keys) {
      const res = await this.signedFetch("DELETE", key);
      try { await res.body?.cancel?.(); } catch {}
    }
  }

  async listObjects(prefix: string, cursor?: string, limit = 500) {
    const q: Array<[string, string]> = [
      ["list-type", "2"],
      ["max-keys", String(Math.min(1000, Math.max(1, limit)))]
    ];
    if (prefix) q.push(["prefix", prefix]);
    if (cursor) q.push(["continuation-token", cursor]);
    const res = await this.signedFetch("GET", "", q);
    if (!res.ok) {
      try { await res.body?.cancel?.(); } catch {}
      return { objects: [], truncated: false };
    }
    const xml = await res.text();
    const objects: StoredListEntry[] = [];
    const contentBlocks = xml.match(/<Contents>[\s\S]*?<\/Contents>/g) || [];
    for (const block of contentBlocks) {
      const key = block.match(/<Key>([\s\S]*?)<\/Key>/)?.[1] || "";
      const size = Number(block.match(/<Size>(\d+)<\/Size>/)?.[1] || 0);
      const lastModStr = block.match(/<LastModified>([\s\S]*?)<\/LastModified>/)?.[1] || "";
      const uploadedAt = lastModStr ? Date.parse(lastModStr) || Date.now() : Date.now();
      if (key) {
        objects.push({
          key,
          size,
          uploadedAt,
          lastAccessAt: uploadedAt,
          expiresAt: uploadedAt + 24 * 3600 * 1000
        });
      }
    }
    const truncated = /<IsTruncated>true<\/IsTruncated>/i.test(xml);
    const nextToken = xml.match(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/)?.[1];
    return { objects, truncated, cursor: nextToken };
  }

  async getStats() {
    let totalBytes = 0;
    let objectCount = 0;
    let cursor: string | undefined;
    let guard = 0;
    do {
      const page = await this.listObjects("", cursor, 1000);
      for (const item of page.objects) {
        totalBytes += item.size;
        objectCount += 1;
      }
      cursor = page.truncated ? page.cursor : undefined;
      guard += 1;
    } while (cursor && guard < 10);
    return {
      backend: this.backendName,
      totalBytes,
      objectCount,
      maxBytes: this.maxCacheBytes
    };
  }
}

/**
 * Bounded LRU + TTL shared store used in local dev/testing when R2 env credentials are not yet configured.
 */
export class BoundedDevMemoryStore implements SharedMediaStore {
  readonly backendName = "dev-bounded-lru-memory";
  readonly maxCacheBytes: number;
  private readonly entries = new Map<string, { data: Uint8Array; meta: StoredMediaMeta }>();
  private currentBytes = 0;

  constructor(maxCacheBytes = 256 * 1024 * 1024) {
    this.maxCacheBytes = Math.max(8 * 1024 * 1024, maxCacheBytes);
  }

  private evictIfNeeded(neededBytes: number): void {
    const now = Date.now();
    for (const [k, v] of this.entries.entries()) {
      if (v.meta.expiresAt <= now) {
        this.entries.delete(k);
        this.currentBytes -= v.data.byteLength;
      }
    }
    while (this.currentBytes + neededBytes > this.maxCacheBytes && this.entries.size > 0) {
      const oldestKey = this.entries.keys().next().value;
      if (!oldestKey) break;
      const old = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (old) this.currentBytes -= old.data.byteLength;
    }
  }

  async getObject(key: string, range?: { offset: number; length: number }): Promise<StoredMediaObject | null> {
    const hit = this.entries.get(key);
    if (!hit) return null;
    const now = Date.now();
    if (!hit.meta.complete || hit.meta.expiresAt <= now) {
      this.entries.delete(key);
      this.currentBytes -= hit.data.byteLength;
      return null;
    }
    hit.meta.lastAccessAt = now;
    // Refresh LRU order
    this.entries.delete(key);
    this.entries.set(key, hit);

    const slice = range
      ? hit.data.subarray(range.offset, Math.min(hit.data.byteLength, range.offset + range.length))
      : hit.data;

    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(slice);
        controller.close();
      }
    });
    return {
      key,
      size: hit.data.byteLength,
      etag: hit.meta.sha256,
      meta: { ...hit.meta },
      body
    };
  }

  async headObject(key: string): Promise<StoredMediaHead | null> {
    const hit = this.entries.get(key);
    if (!hit) return null;
    if (!hit.meta.complete || hit.meta.expiresAt <= Date.now()) {
      this.entries.delete(key);
      this.currentBytes -= hit.data.byteLength;
      return null;
    }
    return {
      key,
      size: hit.data.byteLength,
      etag: hit.meta.sha256,
      meta: { ...hit.meta }
    };
  }

  async putObject(key: string, data: Uint8Array, meta: StoredMediaMeta): Promise<void> {
    if (!meta.complete) {
      throw new Error("Recusado gravar bloco incompleto.");
    }
    const existing = this.entries.get(key);
    if (existing) {
      this.entries.delete(key);
      this.currentBytes -= existing.data.byteLength;
    }
    if (data.byteLength > this.maxCacheBytes) {
      return;
    }
    this.evictIfNeeded(data.byteLength);
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    this.entries.set(key, { data: copy, meta: { ...meta } });
    this.currentBytes += copy.byteLength;
  }

  async deleteObjects(keys: string[]): Promise<void> {
    for (const k of keys) {
      const hit = this.entries.get(k);
      if (hit) {
        this.entries.delete(k);
        this.currentBytes -= hit.data.byteLength;
      }
    }
  }

  async listObjects(prefix: string, _cursor?: string, limit = 1000) {
    const list: StoredListEntry[] = [];
    for (const [k, v] of this.entries.entries()) {
      if (prefix && !k.startsWith(prefix)) continue;
      list.push({
        key: k,
        size: v.data.byteLength,
        uploadedAt: v.meta.createdAt,
        lastAccessAt: v.meta.lastAccessAt,
        expiresAt: v.meta.expiresAt
      });
      if (list.length >= limit) break;
    }
    return { objects: list, truncated: false };
  }

  async getStats() {
    return {
      backend: this.backendName,
      totalBytes: this.currentBytes,
      objectCount: this.entries.size,
      maxBytes: this.maxCacheBytes
    };
  }
}

export async function runMediaCacheGc(
  store: SharedMediaStore,
  nowMs = Date.now()
): Promise<{ scanned: number; expiredDeleted: number; quotaDeleted: number; remainingBytes: number }> {
  const allEntries: StoredListEntry[] = [];
  let cursor: string | undefined;
  let guard = 0;

  do {
    const page = await store.listObjects("", cursor, 1000);
    allEntries.push(...page.objects);
    cursor = page.truncated ? page.cursor : undefined;
    guard += 1;
  } while (cursor && guard < 25);

  const expiredKeys: string[] = [];
  const active: StoredListEntry[] = [];
  let activeBytes = 0;

  for (const item of allEntries) {
    if (item.expiresAt <= nowMs) {
      expiredKeys.push(item.key);
    } else {
      active.push(item);
      activeBytes += item.size;
    }
  }

  if (expiredKeys.length > 0) {
    await store.deleteObjects(expiredKeys);
  }

  const quotaKeys: string[] = [];
  const targetWatermark = Math.floor(store.maxCacheBytes * 0.85);
  if (activeBytes > store.maxCacheBytes) {
    active.sort((a, b) => a.lastAccessAt - b.lastAccessAt);
    for (const item of active) {
      if (activeBytes <= targetWatermark) break;
      quotaKeys.push(item.key);
      activeBytes -= item.size;
    }
    if (quotaKeys.length > 0) {
      await store.deleteObjects(quotaKeys);
    }
  }

  return {
    scanned: allEntries.length,
    expiredDeleted: expiredKeys.length,
    quotaDeleted: quotaKeys.length,
    remainingBytes: Math.max(0, activeBytes)
  };
}

export function createStoreFromEnv(env?: Record<string, string | undefined>): SharedMediaStore {
  const e = env || (typeof process !== "undefined" ? process.env : {});
  const maxBytesRaw = Number(e?.MEDIA_CACHE_MAX_BYTES || 0);
  const endpoint = String(e?.R2_ENDPOINT || "").trim();
  const bucket = String(e?.R2_BUCKET || "").trim();
  const accessKeyId = String(e?.R2_ACCESS_KEY_ID || "").trim();
  const secretAccessKey = String(e?.R2_SECRET_ACCESS_KEY || "").trim();

  if (endpoint && bucket && accessKeyId && secretAccessKey) {
    return new R2S3SigV4Store({
      endpoint,
      bucket,
      accessKeyId,
      secretAccessKey,
      region: String(e?.R2_REGION || "auto"),
      maxCacheBytes: maxBytesRaw > 0 ? maxBytesRaw : 500 * 1024 * 1024 * 1024
    });
  }

  return new BoundedDevMemoryStore(maxBytesRaw > 0 ? maxBytesRaw : 256 * 1024 * 1024);
}
