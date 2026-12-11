import type { IncomingMessage, ServerResponse } from "node:http";
import http from "node:http";
import https from "node:https";
import dns from "node:dns/promises";
import net from "node:net";
import crypto from "node:crypto";
import { Readable } from "node:stream";
import {
  buildVideoProxyCorsHeaders,
  handleStreamVideoFetch,
  type VideoProxyTransport
} from "./streamVideoProxy.ts";
import {
  handleSignedMediaStreamFetch,
  tryServeStreamVideoThroughSharedCache
} from "./media/nodeMediaGateway.ts";

function isCloudflareWorkersRuntime(): boolean {
  try {
    return (
      typeof (globalThis as any).WebSocketPair !== "undefined" ||
      (typeof navigator !== "undefined" && /Cloudflare-Workers/i.test(String(navigator.userAgent || "")))
    );
  } catch {
    return false;
  }
}

let cachedHttpAgent: http.Agent | null = null;
let cachedInsecureAgent: https.Agent | null = null;
let cachedLegacyInsecureAgent: https.Agent | null = null;

function getHttpAgent(): http.Agent {
  if (!cachedHttpAgent) {
    cachedHttpAgent = new http.Agent({
      keepAlive: true,
      keepAliveMsecs: 20000,
      maxSockets: 256,
      maxFreeSockets: 64,
      scheduling: "lifo"
    });
  }
  return cachedHttpAgent;
}

function getInsecureHttpsAgent(): https.Agent {
  if (!cachedInsecureAgent) {
    cachedInsecureAgent = new https.Agent({
      rejectUnauthorized: false,
      checkServerIdentity: () => undefined,
      keepAlive: true,
      keepAliveMsecs: 20000,
      maxSockets: 256,
      maxFreeSockets: 64,
      scheduling: "lifo"
    });
  }
  return cachedInsecureAgent;
}

function getLegacyInsecureHttpsAgent(): https.Agent {
  if (!cachedLegacyInsecureAgent) {
    const legacyFlag = (crypto as any)?.constants?.SSL_OP_LEGACY_SERVER_CONNECT || 0;
    const unsafeRenegotiation = (crypto as any)?.constants?.SSL_OP_ALLOW_UNSAFE_LEGACY_RENEGOTIATION || 0;
    cachedLegacyInsecureAgent = new https.Agent({
      rejectUnauthorized: false,
      checkServerIdentity: () => undefined,
      keepAlive: true,
      keepAliveMsecs: 20000,
      maxSockets: 64,
      maxFreeSockets: 16,
      minVersion: "TLSv1",
      ciphers: "DEFAULT:@SECLEVEL=0",
      secureOptions: legacyFlag | unsafeRenegotiation
    });
  }
  return cachedLegacyInsecureAgent;
}

function isTlsHandshakeError(err: any): boolean {
  const combined = `${err?.code || ""} ${err?.cause?.code || ""} ${err?.message || ""} ${err?.cause?.message || ""}`;
  return /(ERR_SSL|ERR_TLS|EPROTO|UNABLE_TO_VERIFY|SELF_SIGNED|CERT_|DEPTH_ZERO|HOSTNAME_MISMATCH|ALPN|HANDSHAKE|CIPHER|WRONG_VERSION|UNSUPPORTED_PROTOCOL|DH_KEY)/i.test(
    combined
  );
}

export async function nodeDnsLookup(host: string): Promise<string[]> {
  const records = await dns.lookup(host, { all: true, verbatim: true });
  return Array.isArray(records) ? records.map((r) => r.address).filter(Boolean) : [];
}

function isTransientSocketError(err: any): boolean {
  const combined = `${err?.code || ""} ${err?.cause?.code || ""} ${err?.message || ""} ${err?.cause?.message || ""}`;
  return /(ECONNRESET|EPIPE|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|ERR_HTTP_|HPE_|socket hang up|premature|timeout)/i.test(
    combined
  );
}

function nodeRequestSingleAttempt(
  target: URL,
  method: string,
  reqHeaders: Record<string, string>,
  parentAbort: AbortSignal | undefined,
  timeoutMs: number,
  opts: { useLegacyTls?: boolean; forceIpv4?: boolean; noKeepAlive?: boolean } = {}
): Promise<{ response: Response; finalUrl: string }> {
  return new Promise((resolve, reject) => {
    if (parentAbort?.aborted) {
      return reject(new DOMException("Aborted", "AbortError"));
    }

    const isHttps = target.protocol === "https:";
    const isWorkers = isCloudflareWorkersRuntime();
    if (isWorkers && isHttps) {
      return reject(Object.assign(new Error("ERR_TLS_EDGE_UNSUPPORTED"), { code: "ERR_TLS_EDGE_UNSUPPORTED" }));
    }
    const mod = isHttps ? https : http;
    let settled = false;
    let socketConnected = false;
    let reusedKeepAlive = false;
    let upstreamReq: http.ClientRequest | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanupConnect = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (parentAbort) {
        parentAbort.removeEventListener("abort", onParentAbort);
      }
    };

    const onParentAbort = () => {
      cleanupConnect();
      if (!settled) {
        settled = true;
        try {
          upstreamReq?.destroy();
        } catch {}
        reject(new DOMException("Aborted", "AbortError"));
      }
    };
    if (parentAbort) {
      parentAbort.addEventListener("abort", onParentAbort, { once: true });
    }

    timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanupConnect();
        const timeoutErr: any = new Error(socketConnected ? "Upstream socket timeout" : "Upstream connect timeout");
        timeoutErr.socketConnected = socketConnected;
        timeoutErr.reusedKeepAlive = reusedKeepAlive;
        try {
          upstreamReq?.destroy(timeoutErr);
        } catch {}
        reject(timeoutErr);
      }
    }, timeoutMs);

    const agent =
      isWorkers || opts.noKeepAlive
        ? false
        : isHttps
          ? opts.useLegacyTls
            ? getLegacyInsecureHttpsAgent()
            : getInsecureHttpsAgent()
          : getHttpAgent();

    const finalHeaders: Record<string, string> = { ...reqHeaders };
    if (opts.noKeepAlive && !finalHeaders["Connection"] && !finalHeaders["connection"]) {
      finalHeaders["Connection"] = "close";
    }

    const hostname = target.hostname.replace(/^\[|\]$/g, "");
    const requestOptions: https.RequestOptions = {
      method,
      headers: finalHeaders,
      insecureHTTPParser: true,
      agent,
      ...(opts.forceIpv4 ? { family: 4 } : {}),
      ...(isHttps
        ? {
            rejectUnauthorized: false,
            checkServerIdentity: () => undefined,
            ...(net.isIP(hostname) ? { servername: undefined } : {})
          }
        : {})
    };

    upstreamReq = mod.request(target, requestOptions, (incoming) => {
      cleanupConnect();
      try {
        upstreamReq?.setTimeout(0);
      } catch {}
      if (settled) {
        incoming.destroy();
        return;
      }
      settled = true;

      const onStreamAbort = () => {
        try {
          incoming.destroy();
        } catch {}
      };
      if (parentAbort?.aborted) {
        onStreamAbort();
      } else if (parentAbort) {
        parentAbort.addEventListener("abort", onStreamAbort, { once: true });
        incoming.once("close", () => parentAbort.removeEventListener("abort", onStreamAbort));
      }

      const headers = new Headers();
      for (const [k, v] of Object.entries(incoming.headers)) {
        if (v === undefined) continue;
        if (Array.isArray(v)) {
          v.forEach((item) => headers.append(k, item));
        } else {
          headers.set(k, v);
        }
      }

      const status = incoming.statusCode || 502;
      if (method === "HEAD" || (status >= 300 && status < 400) || status === 204 || status === 304) {
        incoming.resume();
        resolve({
          response: new Response(null, { status, headers }),
          finalUrl: target.toString()
        });
        return;
      }

      const bodyStream = new ReadableStream<Uint8Array>({
        start(controller) {
          let streamClosed = false;
          let idleTimer: ReturnType<typeof setTimeout> | null = null;

          const clearIdle = () => {
            if (idleTimer) {
              clearTimeout(idleTimer);
              idleTimer = null;
            }
          };

          const resetIdle = () => {
            clearIdle();
            idleTimer = setTimeout(() => {
              if (!streamClosed) {
                streamClosed = true;
                const stallErr = new Error("Upstream stream body idle timeout");
                try {
                  incoming.destroy(stallErr);
                } catch {}
                try {
                  controller.error(stallErr);
                } catch {}
              }
            }, 18000);
          };

          resetIdle();

          incoming.on("data", (chunk: Buffer | string) => {
            if (streamClosed) return;
            resetIdle();
            try {
              const bytes = typeof chunk === "string" ? Buffer.from(chunk) : new Uint8Array(chunk);
              controller.enqueue(bytes);
            } catch {}
          });
          incoming.on("end", () => {
            clearIdle();
            if (!streamClosed) {
              streamClosed = true;
              try {
                controller.close();
              } catch {}
            }
          });
          incoming.on("error", (streamErr) => {
            clearIdle();
            if (!streamClosed) {
              streamClosed = true;
              try {
                controller.error(streamErr);
              } catch {}
            }
          });
          incoming.on("close", () => {
            clearIdle();
            if (!streamClosed && !(incoming as any).complete) {
              streamClosed = true;
              try {
                controller.error(new Error("Upstream connection closed prematurely"));
              } catch {}
            }
          });
        },
        cancel() {
          try {
            incoming.destroy();
          } catch {}
        }
      });

      resolve({
        response: new Response(bodyStream, { status, headers }),
        finalUrl: target.toString()
      });
    });

    upstreamReq.on("socket", (sock) => {
      if (!sock.connecting) {
        socketConnected = true;
        if (!opts.noKeepAlive) {
          reusedKeepAlive = true;
        }
      } else {
        const markEvent = isHttps ? "secureConnect" : "connect";
        sock.once(markEvent, () => {
          socketConnected = true;
        });
      }
    });

    upstreamReq.setTimeout(timeoutMs, () => {
      if (!settled) {
        settled = true;
        cleanupConnect();
        const timeoutErr: any = new Error("Upstream socket timeout");
        timeoutErr.socketConnected = socketConnected;
        timeoutErr.reusedKeepAlive = reusedKeepAlive;
        try {
          upstreamReq?.destroy(timeoutErr);
        } catch {}
        reject(timeoutErr);
      }
    });

    upstreamReq.on("error", (err: any) => {
      cleanupConnect();
      if (err && typeof err === "object") {
        if (socketConnected) err.socketConnected = true;
        if (reusedKeepAlive) err.reusedKeepAlive = true;
      }
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    upstreamReq.end();
  });
}

export async function nodeFetchSingleHop(
  target: URL,
  method: string,
  reqHeaders: Record<string, string>,
  parentAbort: AbortSignal | undefined,
  timeoutMs: number,
  opts: { noKeepAlive?: boolean } = {}
): Promise<{ response: Response; finalUrl: string }> {
  const hopStartMs = Date.now();
  const hostname = target.hostname.replace(/^\[|\]$/g, "");
  const isIpLiteral = net.isIP(hostname) !== 0;
  const primaryTimeoutMs = Math.min(timeoutMs, 8500);

  try {
    return await nodeRequestSingleAttempt(target, method, reqHeaders, parentAbort, primaryTimeoutMs, {
      noKeepAlive: opts.noKeepAlive
    });
  } catch (err: any) {
    if (parentAbort?.aborted || err?.name === "AbortError") throw err;

    if (target.protocol === "https:" && isTlsHandshakeError(err)) {
      try {
        return await nodeRequestSingleAttempt(target, method, reqHeaders, parentAbort, Math.min(timeoutMs, 5500), {
          useLegacyTls: true,
          noKeepAlive: true
        });
      } catch (legacyErr: any) {
        if (parentAbort?.aborted || legacyErr?.name === "AbortError") throw legacyErr;
        err = legacyErr;
      }
    }

    const code = String(err?.code || "");
    const msg = String(err?.message || "");
    const isTransient = isTransientSocketError(err);

    // Retry immediately on a fresh non-keep-alive socket ONLY when a reused pooled socket reset early
    if (
      !opts.noKeepAlive &&
      err?.reusedKeepAlive &&
      /ECONNRESET|EPIPE|HPE_|socket hang up|premature/i.test(`${code} ${msg}`) &&
      Date.now() - hopStartMs < 6500 &&
      timeoutMs >= 2500
    ) {
      try {
        return await nodeRequestSingleAttempt(target, method, reqHeaders, parentAbort, Math.min(timeoutMs, 6000), {
          useLegacyTls: target.protocol === "https:" && isTlsHandshakeError(err),
          noKeepAlive: true
        });
      } catch (freshErr: any) {
        if (parentAbort?.aborted || freshErr?.name === "AbortError") throw freshErr;
        err = freshErr;
      }
    }

    const codeAfter = String(err?.code || "");
    const msgAfter = String(err?.message || "");
    const isNetworkTimeout = /ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|ECONNRESET|ECONNREFUSED|timeout/i.test(
      `${codeAfter} ${msgAfter}`
    );

    // Retry with forced IPv4 + fresh socket ONLY when initial connect failed (never on mid-stream stall)
    if (
      !isIpLiteral &&
      !err?.socketConnected &&
      (isNetworkTimeout || isTransient) &&
      Date.now() - hopStartMs < 7000 &&
      timeoutMs >= 3000
    ) {
      return await nodeRequestSingleAttempt(target, method, reqHeaders, parentAbort, Math.min(timeoutMs, 4500), {
        useLegacyTls: target.protocol === "https:",
        forceIpv4: true,
        noKeepAlive: true
      });
    }

    if (isIpLiteral && /ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|timeout/i.test(`${codeAfter} ${msgAfter}`)) {
      (err as any).skipHttpsUpgrade = true;
    }

    throw err;
  }
}

export function createVideoProxyTransport(): VideoProxyTransport {
  if (isCloudflareWorkersRuntime()) {
    return { isEdgeRuntime: true };
  }
  return {
    isEdgeRuntime: false,
    dnsLookup: nodeDnsLookup,
    nodeFetchSingleHop,
    nodeRequestSingleAttempt
  };
}

export async function handleWorkerStreamVideoFetch(request: Request): Promise<Response> {
  const transport = createVideoProxyTransport();
  return tryServeStreamVideoThroughSharedCache(request, transport, () =>
    handleStreamVideoFetch(request, transport)
  );
}

function setNodeCorsHeaders(res: ServerResponse): void {
  for (const [k, v] of Object.entries(buildVideoProxyCorsHeaders())) {
    res.setHeader(k, v);
  }
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  if (!res.headersSent) {
    res.statusCode = statusCode;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
  }
  res.end(JSON.stringify(payload));
}

function extractRawUrlFromRequest(req: IncomingMessage): string {
  const anyReq = req as IncomingMessage & {
    query?: Record<string, string | string[] | undefined>;
    originalUrl?: string;
  };
  const candidatePaths = [anyReq.originalUrl, req.url].filter(Boolean) as string[];
  for (const rawPath of candidatePaths) {
    try {
      const parsed = new URL(rawPath, "http://localhost");
      const val = parsed.searchParams.get("url") || parsed.searchParams.get("src");
      if (val) return val;
    } catch {}
  }
  const qVal = anyReq.query?.url || anyReq.query?.src;
  if (Array.isArray(qVal)) return String(qVal[0] || "");
  return typeof qVal === "string" ? qVal : "";
}

async function bridgeWebMediaHandler(
  req: IncomingMessage,
  res: ServerResponse,
  webHandler: (webRequest: Request, transport: VideoProxyTransport) => Promise<Response>,
  transportOverride?: VideoProxyTransport
): Promise<void> {
  setNodeCorsHeaders(res);

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }

  const abortController = new AbortController();
  let clientClosed = false;
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;

  const cleanup = () => {
    clientClosed = true;
    try {
      abortController.abort();
    } catch {}
    if (activeReader) {
      activeReader.cancel().catch(() => {});
      activeReader = null;
    }
  };
  const onResClose = () => {
    if (!res.writableFinished) {
      cleanup();
    }
  };
  res.on("close", onResClose);

  try {
    const rawUrl = extractRawUrlFromRequest(req);
    const rawCandidatePath =
      (req as any).originalUrl ||
      req.url ||
      (rawUrl ? `/api/stream-video?url=${encodeURIComponent(rawUrl)}` : "/api/stream-video");
    const safePath = rawCandidatePath.startsWith("/") ? rawCandidatePath : `/${rawCandidatePath}`;
    const reqHeaders = new Headers();
    const SKIP_REQ_HEADERS = new Set([
      "connection",
      "keep-alive",
      "transfer-encoding",
      "upgrade",
      "proxy-connection",
      "content-length"
    ]);
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined || SKIP_REQ_HEADERS.has(k.toLowerCase())) continue;
      try {
        if (Array.isArray(v)) {
          v.forEach((item) => {
            try {
              reqHeaders.append(k, String(item));
            } catch {}
          });
        } else {
          reqHeaders.set(k, String(v));
        }
      } catch {}
    }

    const rawProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
    const proto = rawProto === "https" ? "https" : "http";
    const rawHostHdr = String(req.headers["x-forwarded-host"] || req.headers.host || "localhost")
      .split(",")[0]
      .trim();
    const safeHost = /^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(rawHostHdr) ? rawHostHdr : "localhost";

    let requestTargetUrl = `${proto}://${safeHost}${safePath}`;
    try {
      new URL(requestTargetUrl);
    } catch {
      requestTargetUrl = `${proto}://${safeHost}/api/stream-video?url=${encodeURIComponent(rawUrl)}`;
    }

    const webRequest = new Request(requestTargetUrl, {
      method: req.method === "HEAD" ? "HEAD" : "GET",
      headers: reqHeaders,
      signal: abortController.signal
    });

    const transport = transportOverride || createVideoProxyTransport();
    const webResponse = await webHandler(webRequest, transport);
    if (clientClosed || res.destroyed || res.writableEnded) {
      try {
        await webResponse.body?.cancel?.();
      } catch {}
      return;
    }

    res.statusCode = webResponse.status;
    webResponse.headers.forEach((val, key) => {
      res.setHeader(key, val);
    });

    if (req.method === "HEAD" || !webResponse.body) {
      try {
        await webResponse.body?.cancel?.();
      } catch {}
      res.end();
      return;
    }

    activeReader = webResponse.body.getReader();
    const expectedLenHeader = webResponse.headers.get("content-length");
    const expectedLen = expectedLenHeader ? Number(expectedLenHeader) : 0;
    let bytesWritten = 0;
    let streamError: unknown = null;

    try {
      while (!clientClosed && !res.destroyed && !res.writableEnded) {
        const { done, value } = await activeReader.read();
        if (done || clientClosed || res.destroyed || res.writableEnded) break;
        if (value && value.byteLength > 0) {
          bytesWritten += value.byteLength;
          const ok = res.write(Buffer.from(value));
          if (!ok && !clientClosed && !res.destroyed) {
            await new Promise<void>((resolve) => {
              const onDone = () => {
                res.off("drain", onDone);
                res.off("close", onDone);
                resolve();
              };
              res.once("drain", onDone);
              res.once("close", onDone);
            });
          }
        }
      }
    } catch (readErr) {
      streamError = readErr;
    } finally {
      if (activeReader) {
        activeReader.cancel().catch(() => {});
        activeReader = null;
      }
      const isTruncated =
        !clientClosed &&
        (streamError !== null || (expectedLen > 0 && bytesWritten < expectedLen));

      if (!res.writableEnded && !res.destroyed) {
        if (isTruncated) {
          // Destroy socket instead of sending clean EOF on truncated 206 chunks so <video> seamlessly Range-resumes
          try {
            res.destroy(streamError instanceof Error ? streamError : new Error("Truncated upstream video stream"));
          } catch {}
        } else {
          res.end();
        }
      }
    }
  } catch (err: any) {
    if (clientClosed || err?.name === "AbortError") {
      if (!res.writableEnded && !res.destroyed) res.end();
      return;
    }
    if (!res.headersSent) {
      res.setHeader("Cache-Control", "no-store");
      sendJson(res, 500, { error: "Falha ao transmitir mídia." });
    } else if (!res.writableEnded && !res.destroyed) {
      try {
        res.destroy(err instanceof Error ? err : new Error("Stream aborted"));
      } catch {}
    }
  } finally {
    res.off("close", onResClose);
  }
}

/**
 * Express / Node IncomingMessage adapter for /api/stream-video (with shared cache + legacy fallback).
 */
export async function handleStreamVideoRequest(
  req: IncomingMessage,
  res: ServerResponse,
  transportOverride?: VideoProxyTransport
): Promise<void> {
  return bridgeWebMediaHandler(
    req,
    res,
    (webReq, transport) =>
      tryServeStreamVideoThroughSharedCache(webReq, transport, () => handleStreamVideoFetch(webReq, transport)),
    transportOverride
  );
}

/**
 * Express / Node IncomingMessage adapter for signed /api/media/stream requests.
 */
export async function handleSignedMediaStreamNodeRequest(
  req: IncomingMessage,
  res: ServerResponse,
  transportOverride?: VideoProxyTransport
): Promise<void> {
  return bridgeWebMediaHandler(
    req,
    res,
    (webReq, transport) =>
      handleSignedMediaStreamFetch(webReq, transport, (resolvedUrl) => {
        const legacyUrl = new URL(webReq.url, "http://localhost");
        legacyUrl.pathname = "/api/stream-video";
        legacyUrl.search = `?url=${encodeURIComponent(resolvedUrl)}`;
        return handleStreamVideoFetch(
          new Request(legacyUrl.toString(), {
            method: webReq.method,
            headers: webReq.headers,
            signal: webReq.signal
          }),
          transport
        );
      }),
    transportOverride
  );
}
