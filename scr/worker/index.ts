import http from "node:http";
import { AsyncLocalStorage } from "node:async_hooks";
import { httpServerHandler } from "cloudflare:node";
import { createApiApp } from "../../serverApp.js";
import { handleWorkerStreamVideoFetch } from "../../nodeVideoTransport.js";
import { createDurableObjectTvCastStore, TvCastRegistry, TvCastSession, type TvCastEnv } from "./tvCastDO.js";

export { TvCastRegistry, TvCastSession };

export interface WorkerEnv extends TvCastEnv {
  ASSETS: Fetcher;
  SUPABASE_URL?: string;
  VITE_SUPABASE_URL?: string;
  SUPABASE_ANON_KEY?: string;
  VITE_SUPABASE_ANON_KEY?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  LIVEKIT_URL?: string;
  LIVEKIT_API_KEY?: string;
  LIVEKIT_API_SECRET?: string;
}

const CLEAN_HTML_REWRITES: Record<string, string> = {
  "/": "/index.html",
  "/index": "/index.html",
  "/pkparty": "/pkparty.html",
  "/amigos": "/amigos.html",
  "/vip": "/vip.html",
  "/perfil": "/perfil.html",
  "/infantil": "/infantil.html",
  "/tv": "/tv.html",
  "/catalogo": "/catalogo.html",
  "/player": "/player.html",
  "/pesquisar": "/pesquisar.html",
  "/search": "/pesquisar.html",
  "/detalhes": "/detalhes.html",
  "/login": "/login.html",
  "/onboarding": "/onboarding.html",
  "/voice": "/voice.html",
  "/curso": "/curso.html",
  "/sitegrazy": "/sitegrazy.html",
  "/admin": "/admin.html",
  "/test": "/test.html"
};

const envContext = new AsyncLocalStorage<WorkerEnv>();
let latestEnv: WorkerEnv | null = null;

const tvCastStore = createDurableObjectTvCastStore(() => envContext.getStore() || latestEnv);

const apiApp = createApiApp({
  tvCastStore,
  getEnv: (key: string) => {
    const store = envContext.getStore() || latestEnv;
    const val = store ? (store as unknown as Record<string, unknown>)[key] : undefined;
    if (typeof val === "string" && val.length > 0) return val;
    return typeof process !== "undefined" ? process.env?.[key] : undefined;
  }
});

const nodeServer = http.createServer(apiApp);
const expressHandler = httpServerHandler(nodeServer as unknown as Parameters<typeof httpServerHandler>[0]);

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
    latestEnv = env;
    const url = new URL(request.url);
    const pathname = url.pathname;
    const lowerPath = pathname.toLowerCase();

    // 1. Blocked legacy channels & removed scraper endpoints
    if (lowerPath === "/canais" || lowerPath === "/canais.html") {
      return new Response("Gone", { status: 410 });
    }
    if (lowerPath === "/scraper" || lowerPath === "/scraper.html" || lowerPath.startsWith("/api/scrape")) {
      return new Response("Not Found", { status: 404 });
    }

    // 2. Native Web Streaming Proxy (GET/HEAD/OPTIONS, HTTP Range, 206 Partial Content, zero full-file buffering)
    if (lowerPath === "/api/stream-video") {
      return handleWorkerStreamVideoFetch(request);
    }

    // 3. Real-time TV Cast SSE Stream -> routed straight to the pairCode Durable Object
    const tvStreamMatch = pathname.match(/^\/api\/tv\/stream\/([^/]+)$/i);
    if (tvStreamMatch && request.method.toUpperCase() === "GET") {
      const pairCode = decodeURIComponent(tvStreamMatch[1] || "")
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "");
      if (!pairCode) {
        return Response.json(
          { error: "Código da TV não encontrado ou sessão expirada." },
          { status: 404 }
        );
      }
      const sessionStub = env.TV_SESSIONS.get(env.TV_SESSIONS.idFromName(pairCode));
      return sessionStub.fetch("https://tv-session/stream", {
        method: "GET",
        headers: request.headers,
        signal: request.signal
      });
    }

    // 4. All other backend API routes + dynamic /rave(.html) page -> Express via cloudflare:node httpServerHandler
    if (pathname.startsWith("/api/") || lowerPath === "/rave" || lowerPath === "/rave.html") {
      return envContext.run(env, async () => {
        return expressHandler.fetch!(request as any, env, ctx) as unknown as Promise<Response>;
      });
    }

    // 5. Clean URL rewrites matching existing routes (e.g. /pkparty -> /pkparty.html)
    const normalizedPath = lowerPath.length > 1 && lowerPath.endsWith("/") ? lowerPath.slice(0, -1) : lowerPath;
    const rewrittenHtml = CLEAN_HTML_REWRITES[normalizedPath];
    if (rewrittenHtml) {
      const assetUrl = new URL(url.toString());
      assetUrl.pathname = rewrittenHtml;
      return env.ASSETS.fetch(new Request(assetUrl.toString(), request));
    }

    // 6. Static Assets compiled by Vite in ./dist
    return env.ASSETS.fetch(request);
  }
} satisfies ExportedHandler<WorkerEnv>;
