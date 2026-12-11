import express from "express";
import path from "path";
import fs from "fs";
import dns from "dns/promises";
import net from "net";
import { AccessToken } from "livekit-server-sdk";
import { createClient } from "@supabase/supabase-js";
import dotenv from "dotenv";

dotenv.config();

function escapeHtmlServer(val: unknown): string {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function safeHttpUrlServer(rawUrl: unknown, fallback: string): string {
  const s = String(rawUrl ?? "").trim();
  if (!s) return fallback;
  try {
    const parsed = new URL(s);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
  } catch (_) {}
  return fallback;
}

function isPrivateOrBlockedIp(ipRaw: string): boolean {
  const ip = ipRaw.replace(/^\[|\]$/g, "").toLowerCase();
  if (!ip) return true;

  if (ip.startsWith("::ffff:")) {
    return isPrivateOrBlockedIp(ip.slice(7));
  }

  const ipv4Type = net.isIPv4(ip);
  if (ipv4Type) {
    const parts = ip.split(".").map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }

  if (net.isIPv6(ip)) {
    if (ip === "::" || ip === "::1") return true;
    const firstHextet = parseInt(ip.split(":")[0] || "0", 16);
    if ((firstHextet & 0xfe00) === 0xfc00) return true; // ULA fc00::/7
    if ((firstHextet & 0xffc0) === 0xfe80) return true; // Link-local fe80::/10
    if ((firstHextet & 0xff00) === 0xff00) return true; // Multicast ff00::/8
    return false;
  }

  return true;
}

async function assertSafeExternalUrl(rawUrl: string): Promise<URL> {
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

  const host = parsed.hostname.toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error("Host local bloqueado.");
  }

  if (net.isIP(host)) {
    if (isPrivateOrBlockedIp(host)) {
      throw new Error("Endereço IP privado bloqueado.");
    }
    return parsed;
  }

  const records = await dns.lookup(host, { all: true, verbatim: true });
  if (!records || records.length === 0) {
    throw new Error("Não foi possível resolver o host.");
  }
  for (const rec of records) {
    if (isPrivateOrBlockedIp(rec.address)) {
      throw new Error("Destino aponta para rede privada bloqueada.");
    }
  }
  return parsed;
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json());

  // Intercept rave.html first in both dev and production
  app.get("/rave.html", (req, res) => {
    const rawNome = String(req.query.nome || req.query.name || "Todo Mundo em Pânico 4").slice(0, 140);
    const defaultCapa = "https://image.tmdb.org/t/p/w1280/kGUO0Kef6DWfYrxt5Z2X4jYqaXS.jpg";
    const defaultMp4 = "https://redetoons.fun/todo-mundo-em-panico-4-2006/YjmGKCbQXh.mp4";
    const safeCapa = safeHttpUrlServer(req.query.capa, defaultCapa);
    const safeMp4 = safeHttpUrlServer(req.query.player || req.query.url || req.query.mp4, defaultMp4);

    const rawBaseId = String(req.query.id || "4257");
    const safeBaseId = /^[a-zA-Z0-9_-]{1,32}$/.test(rawBaseId) ? rawBaseId : "4257";

    const protocol = req.secure || req.headers["x-forwarded-proto"] === "https" ? "https" : "http";
    const rawHost = String(req.headers.host || "redetoons.cards");
    const safeHost = /^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(rawHost) ? rawHost : "redetoons.cards";
    const backUrl = `${protocol}://${safeHost}/detalhes.html?id=${encodeURIComponent(safeBaseId)}`;

    const ldJson = JSON.stringify({
      "@context": "https://schema.org",
      "@type": "VideoObject",
      name: `${rawNome} - RedeToons.cards`,
      description: `Assista ${rawNome}`,
      thumbnailUrl: [safeCapa],
      uploadDate: "2006-04-12T00:00:00+00:00",
      inLanguage: "pt",
      interactionStatistic: {
        "@type": "InteractionCounter",
        interactionType: {
          "@type": "WatchAction"
        },
        userInteractionCount: 5237
      },
      duration: "PT1H23M",
      contentUrl: safeMp4,
      embedUrl: safeMp4
    }, null, 2).replace(/</g, "\\u003c");

    const escapedNome = escapeHtmlServer(rawNome);
    const escapedCapa = escapeHtmlServer(safeCapa);
    const escapedBackUrl = escapeHtmlServer(backUrl);

    const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <script type="application/ld+json">
${ldJson}
  </script>
  <title>${escapedNome} - RedeToons.cards</title>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <link rel="canonical" href="${escapedBackUrl}">
  <link rel="alternate" hreflang="pt-BR" href="${escapedBackUrl}">
  <link rel="alternate" hreflang="en" href="${escapedBackUrl}">
  <link rel="alternate" hreflang="x-default" href="${escapedBackUrl}">
  <meta property="og:locale" content="pt_BR">
  <meta property="og:locale:alternate" content="en_US">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background: #1a1a1a;
      color: #eee;
      font-family: -apple-system, sans-serif;
      padding: 12px;
      max-width: 480px;
      margin: 0 auto;
    }
    a { color: #ccc; text-decoration: none; }

    /* Botão voltar — SVG de seta branca */
    .back {
      display: inline-flex;
      align-items: center;
      padding: 8px 0;
    }
    .back svg { opacity: .85; }
    .back:active svg { opacity: 1; }

    h1 { font-size: 20px; margin: 8px 0 4px; }
    h2 { font-size: 14px; color: #999; margin-bottom: 12px; }

    /* Seletor de temporadas */
    .sh {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 12px 10px;
      background: #1a1a1a;
      border-bottom: 1px solid #333;
      font-weight: 700;
      font-size: 15px;
      cursor: pointer;
    }
    .sh:active { background: #222; }
    .tg { font-size: 12px; color: #888; }

    /* Lista de episódios */
    .el { background: #151515; }
    .ep {
      display: block;
      padding: 10px 14px;
      border-bottom: 1px solid #222;
      color: #bbb;
      font-size: 14px;
    }
    .ep:active { background: #222; }
    .ep.active {
      color: #e50914;
      font-weight: 700;
      background: #1c0a0a;
    }
  </style>
</head>
<body>
  <img src="${escapedCapa}" alt="${escapedNome}" loading="lazy" style="width:100%;max-height:220px;object-fit:cover;border-radius:8px">

  <a class="back" href="${escapedBackUrl}">
    <svg width="28" height="28" viewBox="0 0 24 24" fill="white">
      <path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z"/>
    </svg>
  </a>

  <h1>${escapedNome}</h1>
  <p style="color:#aaa;font-size:13px;margin:4px 0 2px">⏱ 1h 23min</p>

  <script>
    function t(id, el) {
      var e = document.getElementById(id);
      var s = el.querySelector('.tg');
      if (e.style.display === 'none') {
        e.style.display = 'block';
        s.textContent = '▲';
      } else {
        e.style.display = 'none';
        s.textContent = '▼';
      }
    }
  </script>
<script defer src="https://static.cloudflareinsights.com/beacon.min.js/v4513226cdae34746b4dedf0b4dfa099e1781791509496" integrity="sha512-ZE9pZaUXND66v380QUtch/5sE9tPFh2zg45pR2PB0CVkCtOREv2AJKkSidISWkysEuQ0EH8faUU5du78bx87UQ==" data-cf-beacon='{"version":"2024.11.0","token":"ec18ecbb58544c9087a6326cd4edc0be","r":1,"server_timing":{"name":{"cfCacheStatus":true,"cfEdge":true,"cfExtPri":true,"cfL4":true,"cfOrigin":true,"cfSpeedBrain":true},"location_startswith":null}}' crossorigin="anonymous"></script>
</body>
</html>`;

    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(html);
  });

  // Serve static API or general routes
  app.get("/api/health", (req, res) => {
    res.json({ status: "ok", timestamp: new Date().toISOString() });
  });

  // Video Streaming Proxy for direct MP4 playback with Byte-Range support & SSRF protection
  app.get("/api/stream-video", async (req, res) => {
    const rawUrl = (req.query.url || req.query.src) as string;
    if (!rawUrl || typeof rawUrl !== "string") {
      return res.status(400).json({ error: "Missing video url" });
    }

    try {
      let targetUrl = rawUrl.trim();
      if (targetUrl.startsWith("http://awnagk.gviudclrb.com")) {
        targetUrl = targetUrl.replace("http://", "https://");
      }

      const headers: Record<string, string> = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
        "Referer": "https://redetoons.cards/",
        "Accept": "*/*"
      };

      if (req.headers.range) {
        headers["Range"] = String(req.headers.range);
      }

      let currentUrl = await assertSafeExternalUrl(targetUrl);
      let response: Response | null = null;
      const maxRedirects = 3;

      for (let hop = 0; hop <= maxRedirects; hop++) {
        response = await fetch(currentUrl.toString(), {
          method: "GET",
          headers,
          redirect: "manual"
        });

        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get("location");
          if (!location || hop === maxRedirects) {
            return res.status(400).json({ error: "Too many or invalid redirects" });
          }
          const nextUrl = new URL(location, currentUrl).toString();
          currentUrl = await assertSafeExternalUrl(nextUrl);
          continue;
        }
        break;
      }

      if (!response) {
        return res.status(502).json({ error: "Upstream unavailable" });
      }

      res.status(response.status);

      const forwardHeaders = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag'];
      response.headers.forEach((val, key) => {
        if (forwardHeaders.includes(key.toLowerCase())) {
          res.setHeader(key, val);
        }
      });
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Headers", "*");

      if (!response.body) {
        return res.end();
      }

      const reader = response.body.getReader();
      const pump = async () => {
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!res.writableEnded) {
              res.write(Buffer.from(value));
            }
          }
          if (!res.writableEnded) res.end();
        } catch (e) {
          if (!res.writableEnded) res.end();
        }
      };
      await pump();
    } catch (err: any) {
      const msg = err?.message || "Streaming proxy failed";
      const isBlocked = /inválida|bloquead|não permitid|resolver|redirects/i.test(msg);
      console.error("Video proxy error:", msg);
      if (!res.headersSent) {
        res.status(isBlocked ? 403 : 500).json({ error: msg });
      }
    }
  });

  // Mock Authorized Test Page Endpoint for instant testing
  app.get("/api/scrape/test-page", (req, res) => {
    const host = req.headers.host || "localhost:3000";
    const protocol = req.secure || req.headers["x-forwarded-proto"] === "https" ? "https" : "http";
    const baseUrl = `${protocol}://${host}`;

    const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <title>Catálogo Autorizado de Demonstração - MP4 Scraper Test</title>
  <meta name="description" content="Página de teste autorizada para validação de scrapers de mídia.">
</head>
<body style="font-family: sans-serif; background: #0f172a; color: #f8fafc; padding: 2rem;">
  <h1>🎬 Catálogo Autorizado de Mídias para Teste</h1>
  <p>Esta página é mantida para testes de análise de mídia em ambiente de teste.</p>

  <div class="catalog-grid" style="display: grid; gap: 1.5rem; margin-top: 2rem;">
    <!-- Movie 1: Standard MP4 in video tag -->
    <article class="movie-card" data-title="Todo Mundo em Pânico 4 (2006)">
      <h2>Todo Mundo em Pânico 4 (2006)</h2>
      <p>Categoria: Comédia | Qualidade: 1080p</p>
      <video controls width="400" src="https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4" poster="https://image.tmdb.org/t/p/w500/kGUO0Kef6DWfYrxt5Z2X4jYqaXS.jpg"></video>
      <br>
      <a href="https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4" class="download-link" title="Download Todo Mundo em Pânico 4 MP4">Download Direto MP4</a>
    </article>

    <!-- Movie 2: Source Tag inside video -->
    <article class="movie-card" data-title="Sintel - O Filme (2010)">
      <h2>Sintel - O Filme (2010)</h2>
      <p>Categoria: Animação / Fantasia</p>
      <video controls width="400">
        <source src="https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/Sintel.mp4" type="video/mp4" title="Sintel HD MP4 Link">
      </video>
    </article>

    <!-- Movie 3: M3U8 Live Stream Link -->
    <article class="movie-card" data-title="Canal de Notícias - Stream HLS M3U8">
      <h2>Canal de Notícias 24h (Stream HLS M3U8)</h2>
      <p>Categoria: Ao Vivo / HLS</p>
      <a href="https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8" class="stream-link" title="Canal de Notícias M3U8 Stream">Assistir Stream M3U8</a>
    </article>

    <!-- Movie 4: Inline JavaScript Player Config -->
    <article class="movie-card" data-title="Tears of Steel - Animação Sci-Fi">
      <h2>Tears of Steel - Animação Sci-Fi</h2>
      <p>Player embutido via JavaScript</p>
      <div id="player-container"></div>
      <script>
        window.playerConfig = {
          file: "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/TearsOfSteel.mp4",
          hls: "https://demo.unified-streaming.com/k8s/features/stable/video/tears-of-steel/tears-of-steel.ism/.m3u8",
          title: "Tears of Steel Sci-Fi Movie"
        };
      </script>
    </article>

    <!-- Internal Link for Deep Crawling Test -->
    <article class="movie-card" data-title="Página Secundária do Catálogo">
      <h2>Mais Conteúdos no Catálogo (Página 2)</h2>
      <p>Siga este link para testar a busca em profundidade (Deep Crawling)</p>
      <a href="${baseUrl}/api/scrape/test-page-2" class="catalog-next">Ir para Página 2 do Catálogo</a>
    </article>
  </div>
</body>
</html>`;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(html);
  });

  // Mock Authorized Test Page 2 Endpoint (Subpage for Deep Crawling)
  app.get("/api/scrape/test-page-2", (req, res) => {
    const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <title>Catálogo Autorizado - Página 2</title>
</head>
<body style="font-family: sans-serif; background: #0f172a; color: #f8fafc; padding: 2rem;">
  <h1>🎬 Catálogo Autorizado - Subpágina 2</h1>
  <div class="catalog-grid">
    <article class="movie-card" data-title="Elephants Dream (2006)">
      <h2>Elephants Dream (2006)</h2>
      <video controls width="400" src="https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ElephantsDream.mp4"></video>
      <a href="https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ElephantsDream.mp4">Elephants Dream Direct Link MP4</a>
    </article>

    <article class="movie-card" data-title="Stream HLS - Big Buck Bunny M3U8">
      <h2>Stream HLS - Big Buck Bunny M3U8</h2>
      <a href="https://multiplatform-f.akamaihd.net/i/multi/will/bbb/big_buck_bunny_,640x360_400,640x360_700,640x360_1000,.f4v.csmil/master.m3u8">Assistir Master Stream M3U8</a>
    </article>
  </div>
</body>
</html>`;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(html);
  });

  // Main Standard Scrape Endpoint (POST /api/scrape)
  app.post("/api/scrape", async (req, res) => {
    try {
      const { url, deepCrawl = false, maxPages = 10, maxDepth = 2 } = req.body || {};

      if (!url || typeof url !== 'string') {
        return res.status(400).json({ success: false, error: "URL inválida ou não fornecida." });
      }

      const { runScraper } = await import("./src/scraper.js");
      const result = await runScraper({
        url,
        deepCrawl: Boolean(deepCrawl),
        maxPages: Number(maxPages) || 10,
        maxDepth: Number(maxDepth) || 2
      });

      return res.json(result);
    } catch (error: any) {
      console.error("[Scrape API Error]:", error);
      return res.status(500).json({ success: false, error: error.message || "Falha na análise da página." });
    }
  });

  // Streaming Scrape Endpoint with Server-Sent Events (POST /api/scrape/stream)
  app.post("/api/scrape/stream", async (req, res) => {
    try {
      const { url, deepCrawl = false, maxPages = 10, maxDepth = 2 } = req.body || {};

      if (!url || typeof url !== 'string') {
        return res.status(400).json({ success: false, error: "URL inválida ou não fornecida." });
      }

      // Configure SSE Headers
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      const sendEvent = (data: any) => {
        res.write(`data: ${JSON.stringify(data)}\n\n`);
      };

      const abortController = new AbortController();

      req.on('close', () => {
        abortController.abort();
      });

      const { runScraper } = await import("./src/scraper.js");

      sendEvent({ type: 'start', message: `Conectado. Iniciando análise de ${url}...` });

      await runScraper(
        {
          url,
          deepCrawl: Boolean(deepCrawl),
          maxPages: Number(maxPages) || 10,
          maxDepth: Number(maxDepth) || 2
        },
        (update) => {
          sendEvent(update);
        },
        abortController.signal
      );

      res.end();
    } catch (error: any) {
      console.error("[Scrape Stream Error]:", error);
      res.write(`data: ${JSON.stringify({ type: 'error', error: error.message || "Erro no streaming do scraper." })}\n\n`);
      res.end();
    }
  });

  // LiveKit Token endpoint (Authenticated via Supabase JWT + Room/Auditor check)
  const handleLiveKitToken = async (req: express.Request, res: express.Response) => {
    try {
      const authHeader = req.headers.authorization || "";
      const accessToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";

      if (!accessToken) {
        return res.status(401).json({ error: "Autenticação obrigatória para acessar o chat de voz." });
      }

      const apiKey = process.env.LIVEKIT_API_KEY;
      const apiSecret = process.env.LIVEKIT_API_SECRET;
      const livekitUrl = process.env.LIVEKIT_URL;

      if (!apiKey || !apiSecret || !livekitUrl) {
        console.error("[LiveKit Token] LIVEKIT_URL, LIVEKIT_API_KEY ou LIVEKIT_API_SECRET não configurados no servidor.");
        return res.status(503).json({ error: "Serviço de voz não configurado no servidor." });
      }

      const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "https://dtqwnzdjugqsqwmfntfr.supabase.co";
      const supabaseKey =
        process.env.SUPABASE_SERVICE_ROLE_KEY ||
        process.env.SUPABASE_ANON_KEY ||
        process.env.VITE_SUPABASE_ANON_KEY ||
        "sb_publishable_pBlKyjThU1fzTsHw0MxI1w_bgSYBlE3";

      // Client scoped with caller Bearer JWT so RLS and auth.getUser validate identity reliably
      const supabaseClient = createClient(supabaseUrl, supabaseKey, {
        global: {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
        auth: {
          persistSession: false,
          autoRefreshToken: false,
        },
      });

      const { data: userData, error: userErr } = await supabaseClient.auth.getUser(accessToken);
      if (userErr || !userData?.user) {
        return res.status(401).json({ error: "Sessão Supabase inválida ou expirada." });
      }

      const user = userData.user;
      const roomRaw = String(req.body?.room || req.query.room || "").trim();
      const cleanCode = roomRaw.toUpperCase().replace(/^VOICE-/, "").replace(/[^A-Z0-9_-]/g, "");

      if (!cleanCode || cleanCode.length < 3 || cleanCode.length > 32) {
        return res.status(400).json({ error: "Código de sala inválido." });
      }

      const { data: profile, error: profileErr } = await supabaseClient
        .from("profiles")
        .select("id, display_name, role, banned")
        .eq("id", user.id)
        .maybeSingle();

      if (profileErr || !profile || profile.banned) {
        return res.status(403).json({ error: "Usuário não autorizado ou banido." });
      }

      const { data: roomRow, error: roomErr } = await supabaseClient
        .from("rooms")
        .select("id, code, host_id, is_active")
        .eq("code", cleanCode)
        .eq("is_active", true)
        .maybeSingle();

      if (roomErr || !roomRow) {
        return res.status(404).json({ error: "Sala não encontrada ou encerrada." });
      }

      const { data: memberRow, error: memberErr } = await supabaseClient
        .from("room_members")
        .select("status, is_auditor")
        .eq("room_id", roomRow.id)
        .eq("user_id", user.id)
        .maybeSingle();

      if (memberErr) {
        return res.status(403).json({ error: "Não foi possível validar sua participação na sala." });
      }

      const isHost = roomRow.host_id === user.id;
      const isApprovedMember = memberRow?.status === "approved";

      if (!isApprovedMember && !(isHost && (!memberRow || !["banned", "rejected", "pending"].includes(memberRow.status)))) {
        return res.status(403).json({ error: "Você não tem autorização aprovada para entrar no áudio desta sala." });
      }

      // Stealth auditor privilege ONLY from verified database role + explicit room_members.is_auditor
      const isAuditor = Boolean(
        memberRow?.is_auditor === true &&
        (profile.role === "auditor" || profile.role === "admin")
      );

      const roomName = `voice-${cleanCode}`;
      const finalIdentity = isAuditor ? `auditor_${user.id}` : `user_${user.id}`;
      const displayName = isAuditor
        ? "Auditor"
        : (profile.display_name || user.email?.split("@")[0] || "Usuário PK");

      const at = new AccessToken(apiKey, apiSecret, {
        identity: finalIdentity,
        name: displayName,
        metadata: JSON.stringify({ isAuditor, stealth: isAuditor, userId: user.id }),
        ttl: "2h",
      });

      at.addGrant({
        roomJoin: true,
        room: roomName,
        canPublish: !isAuditor,
        canSubscribe: true,
        canPublishData: !isAuditor,
      });

      const token = await at.toJwt();
      return res.json({ token, url: livekitUrl, roomName, isAuditor });
    } catch (error: any) {
      console.error("[LiveKit Token Error]:", error);
      return res.status(500).json({ error: error.message || "Falha ao gerar token LiveKit." });
    }
  };

  app.get("/api/livekit/token", handleLiveKitToken);
  app.post("/api/livekit/token", handleLiveKitToken);

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      const url = req.path;
      const cleanUrl = url === "/" ? "index.html" : url.replace(/^\/+/, "");
      const filePath = path.join(distPath, cleanUrl);
      const htmlPath = filePath.endsWith(".html") ? filePath : `${filePath}.html`;
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        res.sendFile(filePath);
      } else if (fs.existsSync(htmlPath) && fs.statSync(htmlPath).isFile()) {
        res.sendFile(htmlPath);
      } else {
        res.sendFile(path.join(distPath, "index.html"));
      }
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
