import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_ROUTE_PREFIX = "/assets-store/";

const MIME_TYPES: Record<string, string> = {
  ".json": "application/json; charset=utf-8",
  ".pmx": "application/octet-stream",
  ".bpmx": "application/octet-stream",
  ".vmd": "application/octet-stream",
  ".bvmd": "application/octet-stream",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".bmp": "image/bmp",
  ".tga": "image/x-tga",
  ".webp": "image/webp",
  ".spa": "image/png",
  ".sph": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
};

function resolveCaseInsensitivePath(root: string, relativeParts: string[]): string | null {
  let current = root;
  for (const part of relativeParts) {
    if (!part || part === ".") continue;
    if (part === "..") return null;

    const direct = path.join(current, part);
    if (fs.existsSync(direct)) {
      current = direct;
      continue;
    }

    let entries: string[];
    try {
      entries = fs.readdirSync(current);
    } catch {
      return null;
    }

    const targetLower = part.toLowerCase();
    const matched = entries.find((entry) => entry.toLowerCase() === targetLower);
    if (!matched) return null;
    current = path.join(current, matched);
  }
  return current;
}

function createAssetMiddleware(assetsRoot: string) {
  return (req: IncomingMessage, res: ServerResponse, next: () => void): void => {
    const rawUrl = req.url ?? "";
    const qIndex = rawUrl.indexOf("?");
    const pathname = qIndex >= 0 ? rawUrl.slice(0, qIndex) : rawUrl;
    if (!pathname.startsWith(ASSETS_ROUTE_PREFIX)) {
      next();
      return;
    }

    const encodedRel = pathname.slice(ASSETS_ROUTE_PREFIX.length);
    let decodedRel: string;
    try {
      decodedRel = decodeURIComponent(encodedRel);
    } catch {
      res.statusCode = 400;
      res.end("Malformed URI");
      return;
    }

    const normalizedRel = decodedRel.replace(/\\/g, "/").replace(/^\/+/, "");
    const candidate = path.resolve(assetsRoot, normalizedRel);
    if (candidate !== assetsRoot && !candidate.startsWith(assetsRoot + path.sep)) {
      res.statusCode = 403;
      res.end("Forbidden");
      return;
    }

    let resolvedPath: string | null = null;
    try {
      if (fs.statSync(candidate).isFile()) {
        resolvedPath = candidate;
      }
    } catch {
      const parts = normalizedRel.split("/").filter(Boolean);
      const fallback = resolveCaseInsensitivePath(assetsRoot, parts);
      if (fallback) {
        try {
          if (fs.statSync(fallback).isFile()) {
            resolvedPath = fallback;
          }
        } catch {
          resolvedPath = null;
        }
      }
    }

    if (!resolvedPath) {
      res.statusCode = 404;
      res.end("Not Found");
      return;
    }

    const ext = path.extname(resolvedPath).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
    res.setHeader("Content-Type", contentType);
    if (ext === ".json") {
      res.setHeader("Cache-Control", "no-cache");
    }

    const stat = fs.statSync(resolvedPath);
    res.setHeader("Content-Length", String(stat.size));

    if (req.method === "HEAD") {
      res.statusCode = 200;
      res.end();
      return;
    }

    const stream = fs.createReadStream(resolvedPath);
    stream.on("error", () => {
      if (!res.headersSent) {
        res.statusCode = 500;
      }
      res.end("Read error");
    });
    stream.pipe(res);
  };
}

function assetStorePlugin(): Plugin {
  const assetsRoot = path.resolve(
    process.env.GACHA_ASSETS_ROOT || path.resolve(__dirname, "assets")
  );
  const middleware = createAssetMiddleware(assetsRoot);

  return {
    name: "gacha-assets-store",
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}

export default defineConfig({
  plugins: [react(), assetStorePlugin()],
  optimizeDeps: {
    exclude: ["babylon-mmd"],
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
  },
  preview: {
    host: "127.0.0.1",
    port: 4173,
  },
});
