import dotenv from "dotenv";
import { createApiApp } from "../serverApp.ts";

dotenv.config({ quiet: true });

const app = createApiApp();

export default function handler(req: any, res: any) {
  try {
    const rawUrl = String(req?.url || "/");
    const parsed = new URL(rawUrl, "http://localhost");
    const pkRoute = parsed.searchParams.get("__pk_route");
    if (pkRoute) {
      parsed.searchParams.delete("__pk_route");
      const qs = parsed.searchParams.toString();
      const targetPath = pkRoute.startsWith("/") ? pkRoute : `/${pkRoute}`;
      if (
        (targetPath.startsWith("/api/") || targetPath.startsWith("/play/")) &&
        targetPath !== "/api/index" &&
        targetPath !== "/api/index.ts"
      ) {
        const nextUrl = qs ? `${targetPath}?${qs}` : targetPath;
        req.url = nextUrl;
        req.originalUrl = nextUrl;
      } else {
        const nextUrl = qs ? `${parsed.pathname}?${qs}` : parsed.pathname;
        req.url = nextUrl;
        req.originalUrl = nextUrl;
      }
    } else if (
      parsed.pathname === "/api/index" ||
      parsed.pathname === "/api/index.ts" ||
      parsed.pathname === "/api"
    ) {
      const orig = String(
        req?.headers?.["x-vercel-original-url"] ||
        req?.headers?.["x-forwarded-uri"] ||
        req?.headers?.["x-rewrite-url"] ||
        ""
      ).trim();
      if (orig.startsWith("/api/") || orig.startsWith("/play/")) {
        req.url = orig;
        req.originalUrl = orig;
      }
    }
    return app(req, res);
  } catch (err: any) {
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: err?.message || "Erro interno na função da API." }));
    }
  }
}

