import express from "express";
import path from "path";
import fs from "fs";
import dotenv from "dotenv";
import { createApiApp } from "./serverApp.ts";

dotenv.config();

async function startServer() {
  const app = createApiApp();
  const PORT = Number(process.env.PORT) || 3000;

  app.use((req, res, next) => {
    const reqPath = String(req.path || "").toLowerCase();
    if (reqPath === "/canais" || reqPath === "/canais.html") {
      return res.status(410).send("Gone");
    }
    next();
  });

  if (process.env.NODE_ENV !== "production") {
    const vitePromise = (async () => {
      const { createServer: createViteServer } = await import("vite");
      return await createViteServer({
        server: { middlewareMode: true },
        appType: "spa",
      });
    })();

    const ASSET_EXT_RE = /\.(?:js|mjs|cjs|ts|tsx|jsx|css|scss|map|png|jpe?g|gif|webp|avif|svg|ico|json|woff2?|ttf|eot|mp4|webm|m3u8|txt|xml|html?)$/i;

    app.use((req, _res, next) => {
      if (req.method === "GET" && req.path && !req.path.startsWith("/api/") && !req.path.startsWith("/play/")) {
        const qIdx = req.url.indexOf("?");
        const qs = qIdx >= 0 ? req.url.slice(qIdx) : "";
        if (/^\/profile\/[^/]+\/?$/i.test(req.path) && !ASSET_EXT_RE.test(req.path)) {
          req.url = `/perfil.html${qs}`;
        } else if (!req.path.includes(".")) {
          const seg = req.path === "/" ? "index" : req.path.replace(/^\/+|\/+$/g, "");
          if (seg && !seg.includes("/")) {
            const candidate = path.join(process.cwd(), `${seg}.html`);
            if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
              req.url = `/${seg}.html${qs}`;
            }
          }
        }
      }
      next();
    });

    app.use(async (req, res, next) => {
      try {
        const vite = await vitePromise;
        vite.middlewares(req, res, next);
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      const url = req.path;
      if (/^\/profile\/[^/]+\/?$/i.test(url)) {
        const perfilPath = path.join(distPath, "perfil.html");
        if (fs.existsSync(perfilPath)) {
          res.sendFile(perfilPath);
          return;
        }
      }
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
