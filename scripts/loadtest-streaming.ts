import http from "node:http";
import crypto from "node:crypto";
import { createApiApp } from "../serverApp.ts";
import { getSharedMediaEngine, getSharedMediaStore } from "../media/nodeMediaGateway.ts";
import { runMediaCacheGc } from "../media/r2RestStore.ts";
import { getMediaSigningSecret, signMediaToken, verifyMediaToken } from "../media/mediaSecurity.ts";

/**
 * Authorized Synthetic Media Origin (in-process test double intercepted cleanly for *.filmasso.example).
 * Keeps production SSRF guards 100% active without bypassing assertSafeExternalUrl!
 */
const SYNTHETIC_MP4_SIZE = 12 * 1024 * 1024; // 12 MiB (3 aligned 4 MiB blocks)
const SYNTHETIC_MP4_DATA = (() => {
  const buf = new Uint8Array(SYNTHETIC_MP4_SIZE);
  // Valid ISO BMFF 'ftypisom' header at offset 0 so anti-poisoning magic check passes
  buf.set([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d], 0);
  for (let i = 12; i < buf.length; i++) {
    buf[i] = (i * 31 + 7) & 0xff;
  }
  return buf;
})();

const SYNTHETIC_TS_SEGMENT = (() => {
  const buf = new Uint8Array(512 * 1024); // 512 KiB valid MPEG-TS packets (0x47 sync every 188 bytes)
  for (let i = 0; i < buf.length; i += 188) {
    buf[i] = 0x47;
    if (i + 1 < buf.length) buf[i + 1] = 0x40;
  }
  return buf;
})();

const originStats = {
  requests: 0,
  bytesOut: 0,
  latencyMsTotal: 0
};

function installAuthorizedTestOriginInterceptor() {
  const originalFetch = globalThis.fetch.bind(globalThis);

  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

    // Intercept DNS-over-HTTPS queries ONLY for our isolated *.filmasso.example test host
    if (rawUrl.includes("filmasso.example") && (rawUrl.includes("dns-query") || rawUrl.includes("dns.google"))) {
      return new Response(
        JSON.stringify({
          Status: 0,
          Answer: [{ name: "origin.filmasso.example", type: 1, TTL: 300, data: "93.184.216.34" }]
        }),
        { status: 200, headers: { "Content-Type": "application/dns-json" } }
      );
    }

    if (rawUrl.startsWith("https://origin.filmasso.example/")) {
      const u = new URL(rawUrl);
      const method = (init?.method || "GET").toUpperCase();
      originStats.requests += 1;

      // Simulate realistic origin RTT (35ms)
      await new Promise((r) => setTimeout(r, 35));
      originStats.latencyMsTotal += 35;

      // Poisoning test endpoint (returns HTML disguised or error)
      if (u.pathname === "/poison.mp4") {
        return new Response("<html><body>Blocked Error</body></html>", {
          status: 200,
          headers: { "Content-Type": "text/html", "Content-Length": "40" }
        });
      }

      // Truncated / incomplete response test endpoint
      if (u.pathname === "/truncated.mp4") {
        if (method === "HEAD") {
          return new Response(null, {
            status: 200,
            headers: {
              "Content-Type": "video/mp4",
              "Content-Length": String(SYNTHETIC_MP4_SIZE),
              "Accept-Ranges": "bytes"
            }
          });
        }
        const partial = SYNTHETIC_MP4_DATA.subarray(0, 1024);
        return new Response(partial, {
          status: 206,
          headers: {
            "Content-Type": "video/mp4",
            "Content-Length": "1024",
            "Content-Range": `bytes 0-4194303/${SYNTHETIC_MP4_SIZE}` // mismatches actual 1024 bytes!
          }
        });
      }

      // Authorized HLS playlist & segments
      if (u.pathname === "/hls/master.m3u8") {
        const m3u8 = [
          "#EXTM3U",
          "#EXT-X-VERSION:3",
          "#EXT-X-TARGETDURATION:6",
          "#EXTINF:6.0,",
          "/hls/seg0.ts",
          "#EXTINF:6.0,",
          "/hls/seg1.ts",
          "#EXT-X-ENDLIST"
        ].join("\n");
        const bytes = new TextEncoder().encode(m3u8);
        originStats.bytesOut += bytes.byteLength;
        return new Response(bytes, {
          status: 200,
          headers: { "Content-Type": "application/vnd.apple.mpegurl", "Content-Length": String(bytes.byteLength) }
        });
      }

      if (u.pathname.startsWith("/hls/seg") && u.pathname.endsWith(".ts")) {
        originStats.bytesOut += SYNTHETIC_TS_SEGMENT.byteLength;
        return new Response(SYNTHETIC_TS_SEGMENT, {
          status: 200,
          headers: {
            "Content-Type": "video/mp2t",
            "Content-Length": String(SYNTHETIC_TS_SEGMENT.byteLength)
          }
        });
      }

      // Authorized MP4 movie(s)
      if (method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: {
            "Content-Type": "video/mp4",
            "Content-Length": String(SYNTHETIC_MP4_SIZE),
            "Accept-Ranges": "bytes"
          }
        });
      }

      const rangeHdr =
        (init?.headers instanceof Headers
          ? init.headers.get("range")
          : (init?.headers as Record<string, string> | undefined)?.Range ||
            (init?.headers as Record<string, string> | undefined)?.range) || "";

      if (rangeHdr) {
        const m = rangeHdr.match(/^bytes=(\d+)-(\d*)$/i);
        if (m) {
          const start = Number(m[1]);
          const end = m[2] ? Math.min(Number(m[2]), SYNTHETIC_MP4_SIZE - 1) : SYNTHETIC_MP4_SIZE - 1;
          const slice = SYNTHETIC_MP4_DATA.subarray(start, end + 1);
          originStats.bytesOut += slice.byteLength;
          return new Response(slice, {
            status: 206,
            headers: {
              "Content-Type": "video/mp4",
              "Content-Length": String(slice.byteLength),
              "Content-Range": `bytes ${start}-${end}/${SYNTHETIC_MP4_SIZE}`,
              "Accept-Ranges": "bytes"
            }
          });
        }
      }

      originStats.bytesOut += SYNTHETIC_MP4_DATA.byteLength;
      return new Response(SYNTHETIC_MP4_DATA, {
        status: 200,
        headers: {
          "Content-Type": "video/mp4",
          "Content-Length": String(SYNTHETIC_MP4_SIZE),
          "Accept-Ranges": "bytes"
        }
      });
    }

    return originalFetch(input, init);
  };
}

async function runSecurityAndIntegrityChecks(baseUrl: string) {
  console.log("\n=== 1. Verificando Segurança, Anti-Poisoning, Token Assinado e GC ===");

  // A. Token signing & tampering test
  const secret = getMediaSigningSecret();
  const signed = await signMediaToken(secret, {
    sourceUrl: "https://origin.filmasso.example/vod/movie_1.mp4",
    scope: "vod",
    rid: "room-demo"
  });
  const verified = await verifyMediaToken(secret, signed.token);
  if (verified.sourceUrl !== "https://origin.filmasso.example/vod/movie_1.mp4") {
    throw new Error("Token unseal mismatch");
  }

  const tampered = signed.token.slice(0, -2) + "xx";
  const tamperedRes = await fetch(`${baseUrl}/api/media/stream?cid=${signed.cid}&t=${encodeURIComponent(tampered)}`);
  if (tamperedRes.status !== 403) {
    throw new Error(`Expected 403 on tampered token, got ${tamperedRes.status}`);
  }
  console.log("  [OK] Token HMAC + AES-GCM validado (tampering bloqueado com HTTP 403)");

  // B. SSRF protection check
  const ssrfRes = await fetch(`${baseUrl}/api/media-token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: "http://127.0.0.1:3000/secret.mp4" })
  });
  if (ssrfRes.status !== 403) {
    throw new Error(`Expected 403 on loopback SSRF, got ${ssrfRes.status}`);
  }
  console.log("  [OK] Proteção SSRF ativa (loopback/IP privado bloqueado com HTTP 403)");

  // C. Anti-cache-poisoning (HTML disguised as .mp4)
  const poisonTokenRes = await fetch(`${baseUrl}/api/media-token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: "https://origin.filmasso.example/poison.mp4" })
  });
  const poisonTokenJson = (await poisonTokenRes.json()) as { url: string };
  const poisonStreamRes = await fetch(`${baseUrl}${poisonTokenJson.url}`, {
    headers: { Range: "bytes=0-1023" }
  });
  if (poisonStreamRes.ok) {
    throw new Error("Poisoned HTML response should not succeed");
  }
  console.log("  [OK] Anti-cache-poisoning validado (HTML rejeitado antes de gravar no cache)");

  // D. Incomplete response rejection
  const truncTokRes = await fetch(`${baseUrl}/api/media-token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: "https://origin.filmasso.example/truncated.mp4" })
  });
  const truncTokJson = (await truncTokRes.json()) as { url: string; cid: string };
  const truncStreamRes = await fetch(`${baseUrl}${truncTokJson.url}`, {
    headers: { Range: "bytes=0-4194303" }
  });
  if (truncStreamRes.ok) {
    throw new Error("Truncated block should be rejected");
  }
  const headAfterTrunc = await getSharedMediaStore().headObject(`vod/${truncTokJson.cid}/b_0`);
  if (headAfterTrunc !== null) {
    throw new Error("Incomplete block leaked into shared cache");
  }
  const secMetrics = getSharedMediaEngine().getMetrics();
  if (secMetrics.poisonBlocked < 1 || secMetrics.incompleteRejected < 1) {
    throw new Error(`Expected anti-poisoning/incomplete rejection metrics >= 1, got ${JSON.stringify(secMetrics)}`);
  }
  console.log("  [OK] Proteção contra resposta incompleta validada (bloco truncado descartado)");

  // E. HLS Manifest rewriting + signed segments
  const hlsTokRes = await fetch(`${baseUrl}/api/media-token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: "https://origin.filmasso.example/hls/master.m3u8" })
  });
  const hlsTokJson = (await hlsTokRes.json()) as { url: string };
  const m3u8Res = await fetch(`${baseUrl}${hlsTokJson.url}`);
  const m3u8Body = await m3u8Res.text();
  if (!m3u8Res.ok || !m3u8Body.includes("/api/media/stream?cid=")) {
    throw new Error("HLS playlist rewriting failed");
  }
  const segUrlLine = m3u8Body.split("\n").find((l) => l.includes("/api/media/stream"))!;
  const segRes = await fetch(`${baseUrl}${segUrlLine.trim()}`);
  if (!segRes.ok || segRes.headers.get("content-type") !== "video/mp2t") {
    throw new Error("HLS signed segment fetch failed");
  }
  await segRes.arrayBuffer();
  console.log("  [OK] HLS .m3u8 reescrito com URLs assinadas + segmento .ts cacheado");

  // F. Legacy /api/stream-video compatibility check (routes safely via shared cache)
  const legacyRes = await fetch(
    `${baseUrl}/api/stream-video?url=${encodeURIComponent("https://origin.filmasso.example/vod/movie_1.mp4")}`,
    { headers: { Range: "bytes=0-1023" } }
  );
  if (legacyRes.status !== 206) {
    throw new Error(`Expected 206 on legacy /api/stream-video, got ${legacyRes.status}`);
  }
  const legacyBuf = new Uint8Array(await legacyRes.arrayBuffer());
  if (legacyBuf.byteLength !== 1024 || legacyBuf[0] !== SYNTHETIC_MP4_DATA[0]) {
    throw new Error("Legacy /api/stream-video payload integrity mismatch");
  }
  console.log("  [OK] Rota legada /api/stream-video compatível via cache compartilhado (HTTP 206)");

  // G. GC TTL & Quota test
  const gcStats = await runMediaCacheGc(getSharedMediaStore());
  console.log(`  [OK] GC executado (objetos=${gcStats.scanned}, expirados=${gcStats.expiredDeleted})`);
}

async function simulateViewerSession(
  baseUrl: string,
  viewerIdx: number,
  movieUrl: string,
  roomId: string | undefined
) {
  const tokenRes = await fetch(`${baseUrl}/api/media-token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: movieUrl, ...(roomId ? { roomId } : {}) })
  });
  if (!tokenRes.ok) {
    return { ok: false, status: tokenRes.status, ttfbMs: 0, bytes: 0, reqs: 1, errors: 1 };
  }
  const tok = (await tokenRes.json()) as { url: string };
  const streamUrl = `${baseUrl}${tok.url}`;

  let totalBytes = 0;
  let reqs = 0;
  let errors = 0;
  let firstTtfb = 0;

  // Step 1: initial header + playback start (bytes 0 - 524287)
  // Step 2: seek jump (middle block ~4.5 MB)
  // Step 3: pause simulation (40ms) + resume next segment (~8.2 MB)
  const ranges = [
    "bytes=0-524287",
    `bytes=${4 * 1024 * 1024 + (viewerIdx % 4) * 65536}-${4 * 1024 * 1024 + (viewerIdx % 4) * 65536 + 524287}`,
    `bytes=${8 * 1024 * 1024}-${8 * 1024 * 1024 + 524287}`
  ];

  for (let i = 0; i < ranges.length; i++) {
    if (i === 2) {
      // Simulate brief pause/resume
      await new Promise((r) => setTimeout(r, 25));
    }
    const t0 = performance.now();
    reqs += 1;
    const res = await fetch(streamUrl, {
      headers: { Range: ranges[i] }
    });
    const ttfb = performance.now() - t0;
    if (i === 0) firstTtfb = ttfb;

    if (res.status !== 206 && res.status !== 200) {
      errors += 1;
      try { await res.body?.cancel?.(); } catch {}
      continue;
    }
    const buf = new Uint8Array(await res.arrayBuffer());
    totalBytes += buf.byteLength;

    // Spot-check byte integrity against synthetic MP4
    const expectedStart = Number(ranges[i].match(/^bytes=(\d+)-/)![1]);
    if (buf[0] !== SYNTHETIC_MP4_DATA[expectedStart]) {
      errors += 1;
    }
  }

  return { ok: errors === 0, status: 206, ttfbMs: firstTtfb, bytes: totalBytes, reqs, errors };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function runStage(baseUrl: string, concurrency: number, isWatchPartyBurst: boolean) {
  const engine = getSharedMediaEngine();
  const beforeMetrics = engine.getMetrics();
  const beforeOriginReqs = originStats.requests;
  const beforeOriginBytes = originStats.bytesOut;

  const tStart = performance.now();
  const tasks = Array.from({ length: concurrency }, (_, i) => {
    const titleId = isWatchPartyBurst ? "party_cold" : String((i % 5) + 1);
    const movieUrl = `https://origin.filmasso.example/vod/movie_${titleId}.mp4`;
    return simulateViewerSession(baseUrl, i, movieUrl, isWatchPartyBurst ? "party_room_1" : undefined);
  });

  const results = await Promise.all(tasks);
  const elapsedSec = Math.max(0.001, (performance.now() - tStart) / 1000);
  const afterMetrics = engine.getMetrics();

  const totalReqs = results.reduce((acc, r) => acc + r.reqs, 0);
  const totalErrors = results.reduce((acc, r) => acc + r.errors, 0);
  const totalBytes = results.reduce((acc, r) => acc + r.bytes, 0);
  const ttfbs = results.map((r) => r.ttfbMs).sort((a, b) => a - b);

  const stageHits = afterMetrics.cacheHits - beforeMetrics.cacheHits;
  const stageMisses = afterMetrics.cacheMisses - beforeMetrics.cacheMisses;
  const stageCoalesced = afterMetrics.coalescedRequests - beforeMetrics.coalescedRequests;
  const stageOriginReqs = originStats.requests - beforeOriginReqs;
  const stageOriginBytes = originStats.bytesOut - beforeOriginBytes;
  const hitRatio = stageHits + stageCoalesced + stageMisses > 0
    ? ((stageHits + stageCoalesced) / Math.max(1, stageHits + stageMisses)) * 100
    : 0;
  const memMb = Math.round(process.memoryUsage().rss / (1024 * 1024));

  console.log(
    `\n[Stage ${concurrency} viewers${isWatchPartyBurst ? " (Watch Party Burst)" : ""}]` +
      `\n  • Duração: ${elapsedSec.toFixed(2)}s | RPS médio: ${(totalReqs / elapsedSec).toFixed(1)} req/s` +
      `\n  • Egress entregue: ${(totalBytes / (1024 * 1024)).toFixed(2)} MB (${((totalBytes * 8) / (elapsedSec * 1e6)).toFixed(1)} Mbps)` +
      `\n  • Origem acessada: ${stageOriginReqs} reqs (${(stageOriginBytes / (1024 * 1024)).toFixed(2)} MB) | Coalesced: ${stageCoalesced}` +
      `\n  • Cache Hits: ${stageHits} | Cache Misses: ${stageMisses} | Eficiência Cache/Coalesce: ${Math.min(100, hitRatio).toFixed(1)}%` +
      `\n  • TTFB p50: ${percentile(ttfbs, 50).toFixed(1)} ms | p95: ${percentile(ttfbs, 95).toFixed(1)} ms | p99: ${percentile(ttfbs, 99).toFixed(1)} ms` +
      `\n  • Erros HTTP/integridade: ${totalErrors}/${totalReqs} | RSS Memória processo: ${memMb} MB`
  );

  if (totalErrors > 0) {
    throw new Error(`Stage ${concurrency} had ${totalErrors} errors`);
  }
}

async function main() {
  // Raise rate-limiter ceiling for local synthetic 500-concurrent loop from 1 single IP
  process.env.MEDIA_RATE_LIMIT_PER_MIN = "50000";
  process.env.MEDIA_CACHE_MAX_BYTES = String(512 * 1024 * 1024);

  installAuthorizedTestOriginInterceptor();
  const app = createApiApp({
    mediaTransport: {
      isEdgeRuntime: false,
      dnsLookup: async (host: string) => (host === "origin.filmasso.example" ? ["93.184.216.34"] : [])
    }
  });
  const server = http.createServer(app);

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  console.log(`Load test server listening at ${baseUrl}`);

  try {
    await runSecurityAndIntegrityChecks(baseUrl);

    console.log("\n=== 2. Testes Progressivos de Reprodução Real (10 → 50 → 100 → 250 → 500) ===");
    for (const count of [10, 50, 100, 250, 500]) {
      await runStage(baseUrl, count, false);
    }

    console.log("\n=== 3. Teste Watch Party Thundering-Herd Burst (500 espectadores simultâneos no mesmo segundo) ===");
    await runStage(baseUrl, 500, true);

    const finalMetrics = getSharedMediaEngine().getMetrics();
    const storeStats = await getSharedMediaStore().getStats();
    console.log("\n=== Resumo Final ===");
    console.log("  • Métricas Engine:", JSON.stringify(finalMetrics));
    console.log("  • Storage Stats:", JSON.stringify(storeStats));
  } finally {
    server.close();
  }
}

main().catch((err) => {
  console.error("LOAD TEST FAILED:", err);
  process.exit(1);
});
