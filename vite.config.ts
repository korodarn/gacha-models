import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

import {
  classifyClipCategory,
  formatClipDisplayName,
} from "./scripts/lib/clipClassifier.ts";
import {
  handlePullListRequest,
  handlePullRunRequest,
  isPullerGameId,
} from "./scripts/lib/pullerMiddleware.ts";
import type {
  CharacterCatalogEntry,
  MotionIndexEntry,
  MotionsIndex,
} from "./src/types/catalog.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_ROUTE_PREFIX = "/assets-store/";

const MIME_TYPES: Record<string, string> = {
  ".json": "application/json; charset=utf-8",
  ".pmx": "application/octet-stream",
  ".bpmx": "application/octet-stream",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json; charset=utf-8",
  ".bin": "application/octet-stream",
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

const MODEL_EXTS = new Set([".pmx", ".bpmx", ".glb", ".gltf"]);

function findFirstModelFile(dir: string): string | null {
  if (!fs.existsSync(dir)) return null;
  const queue: string[] = [dir];
  while (queue.length > 0) {
    const current = queue.shift()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isFile() && MODEL_EXTS.has(path.extname(entry.name).toLowerCase())) {
        return fullPath;
      }
      if (entry.isDirectory()) {
        queue.push(fullPath);
      }
    }
  }
  return null;
}

function scanVariantsIndex(assetsRoot: string) {
  const variantsRoot = path.join(assetsRoot, "variants");
  const variants: Array<Record<string, unknown>> = [];
  if (!fs.existsSync(variantsRoot)) {
    return { generatedAt: new Date().toISOString(), variants };
  }

  let games: fs.Dirent[] = [];
  try {
    games = fs.readdirSync(variantsRoot, { withFileTypes: true });
  } catch {
    return { generatedAt: new Date().toISOString(), variants };
  }

  for (const gameDir of games) {
    if (!gameDir.isDirectory()) continue;
    const game = gameDir.name;
    const gamePath = path.join(variantsRoot, game);
    let slugs: fs.Dirent[] = [];
    try {
      slugs = fs.readdirSync(gamePath, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const slugDir of slugs) {
      if (!slugDir.isDirectory()) continue;
      const slug = slugDir.name;
      const slugPath = path.join(gamePath, slug);
      let variantDirs: fs.Dirent[] = [];
      try {
        variantDirs = fs.readdirSync(slugPath, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const vDir of variantDirs) {
        if (!vDir.isDirectory()) continue;
        const variantId = vDir.name;
        const variantRoot = path.join(slugPath, variantId);
        const variantJsonPath = path.join(variantRoot, "variant.json");
        let meta: Record<string, unknown> = {};
        if (fs.existsSync(variantJsonPath)) {
          try {
            meta = JSON.parse(fs.readFileSync(variantJsonPath, "utf8")) as Record<string, unknown>;
          } catch {
            meta = {};
          }
        }

        const explicitRel =
          typeof meta.modelPath === "string"
            ? meta.modelPath
            : typeof meta.model_path === "string"
              ? meta.model_path
              : null;
        let resolvedModelFile: string | null = null;
        if (explicitRel) {
          const fromRoot = path.resolve(assetsRoot, explicitRel);
          const fromVariant = path.resolve(variantRoot, explicitRel);
          if (fs.existsSync(fromRoot)) resolvedModelFile = fromRoot;
          else if (fs.existsSync(fromVariant)) resolvedModelFile = fromVariant;
        }
        if (!resolvedModelFile) {
          resolvedModelFile = findFirstModelFile(path.join(variantRoot, "model"));
        }
        if (!resolvedModelFile) continue;

        const ext = path.extname(resolvedModelFile).toLowerCase();
        const format =
          ext === ".bpmx" ? "bpmx" : ext === ".glb" ? "glb" : ext === ".gltf" ? "gltf" : "pmx";
        const modelPath = path.relative(assetsRoot, resolvedModelFile).split(path.sep).join("/");
        const characterId = `${game}:${slug}`;

        variants.push({
          variantId,
          characterId,
          game,
          slug,
          name: typeof meta.name === "string" ? meta.name : variantId,
          status: typeof meta.status === "string" ? meta.status : "approved",
          format,
          modelPath,
          parentId:
            typeof meta.parent_id === "string"
              ? meta.parent_id
              : typeof meta.parentId === "string"
                ? meta.parentId
                : characterId,
          ...(typeof meta.request_id === "string" || typeof meta.requestId === "string"
            ? { requestId: meta.request_id ?? meta.requestId }
            : {}),
          ...(typeof meta.created_at === "string" || typeof meta.createdAt === "string"
            ? { createdAt: meta.created_at ?? meta.createdAt }
            : {}),
          ...(typeof meta.notes === "string" ? { notes: meta.notes } : {}),
        });
      }
    }
  }

  return { generatedAt: new Date().toISOString(), variants };
}

function scanMotionsIndex(assetsRoot: string): MotionsIndex {
  const shared: MotionIndexEntry[] = [];
  const byCharacter: Record<string, MotionIndexEntry[]> = {};
  const retargetableGlb: MotionIndexEntry[] = [];

  const listFilesRec = (dir: string): string[] => {
    if (!fs.existsSync(dir)) return [];
    const out: string[] = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) out.push(...listFilesRec(full));
      else if (ent.isFile()) out.push(full);
    }
    return out;
  };

  const toPosixRel = (absPath: string) =>
    path.relative(assetsRoot, absPath).split(path.sep).join("/");

  const motionsRoot = path.join(assetsRoot, "motions");
  const sharedDir = path.join(motionsRoot, "shared");
  for (const filePath of listFilesRec(sharedDir).sort()) {
    const ext = path.extname(filePath).toLowerCase();
    if (ext !== ".vmd" && ext !== ".bvmd" && ext !== ".glb") continue;
    const stem = path.parse(filePath).name;
    const category = classifyClipCategory(stem);
    const rel = toPosixRel(filePath);
    shared.push({
      clipId: `shared/${path.relative(sharedDir, filePath).split(path.sep).join("/")}`,
      name: formatClipDisplayName(stem, category),
      category,
      format: ext.slice(1) as "vmd" | "bvmd" | "glb",
      scope: "shared",
      path: rel,
      loop: true,
    });
  }

  // Per-character motions under assets/motions/<game>/<slug>/
  if (fs.existsSync(motionsRoot)) {
    for (const gameEnt of fs.readdirSync(motionsRoot, { withFileTypes: true })) {
      if (!gameEnt.isDirectory() || gameEnt.name === "shared") continue;
      const gameDir = path.join(motionsRoot, gameEnt.name);
      for (const slugEnt of fs.readdirSync(gameDir, { withFileTypes: true })) {
        if (!slugEnt.isDirectory()) continue;
        const charId = `${gameEnt.name}:${slugEnt.name}`;
        const charMotionDir = path.join(gameDir, slugEnt.name);
        for (const filePath of listFilesRec(charMotionDir).sort()) {
          const ext = path.extname(filePath).toLowerCase();
          if (ext !== ".vmd" && ext !== ".bvmd" && ext !== ".glb") continue;
          const stem = path.parse(filePath).name;
          const category = classifyClipCategory(stem);
          const rel = toPosixRel(filePath);
          (byCharacter[charId] ??= []).push({
            clipId: `${charId}/${stem}`,
            name: formatClipDisplayName(stem, category),
            category,
            format: ext.slice(1) as "vmd" | "bvmd" | "glb",
            scope: "character",
            path: rel,
            characterId: charId,
            sourceGame: gameEnt.name as CharacterCatalogEntry["game"],
            loop: category === "idle" || category === "walk" || category === "run",
          });
        }
      }
    }
  }

  // Read catalog.json (or scan originals/*/meta.json) for categorized .glb clips
  let catalogChars: CharacterCatalogEntry[] = [];
  const catalogPath = path.join(assetsRoot, "catalog.json");
  if (fs.existsSync(catalogPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(catalogPath, "utf8")) as {
        characters?: CharacterCatalogEntry[];
      };
      if (Array.isArray(parsed.characters)) {
        catalogChars = parsed.characters;
      }
    } catch {
      catalogChars = [];
    }
  }

  for (const ch of catalogChars) {
    const seenPaths = new Set((byCharacter[ch.id] ?? []).map((e) => e.path));
    const list = (byCharacter[ch.id] ??= []);

    if (Array.isArray(ch.clips) && ch.clips.length > 0) {
      for (const c of ch.clips) {
        if (seenPaths.has(c.path)) continue;
        seenPaths.add(c.path);
        const item: MotionIndexEntry = {
          clipId: c.id,
          name: c.name,
          category: c.category,
          format: c.format,
          scope: "character",
          path: c.path,
          characterId: ch.id,
          characterName: ch.name,
          sourceGame: c.sourceGame ?? ch.game,
          loop: c.loop,
          durationSec: c.durationSec,
        };
        list.push(item);
        if (c.format === "glb") {
          retargetableGlb.push(item);
        }
      }
    } else {
      const clipsDir = path.join(assetsRoot, "originals", ch.game, ch.slug, "clips");
      for (const filePath of listFilesRec(clipsDir).sort()) {
        const ext = path.extname(filePath).toLowerCase();
        if (ext !== ".glb" && ext !== ".vmd" && ext !== ".bvmd") continue;
        const rel = toPosixRel(filePath);
        if (seenPaths.has(rel)) continue;
        seenPaths.add(rel);
        const stem = path.parse(filePath).name;
        const category =
          stem.toLowerCase() === "idle" ? "idle" : classifyClipCategory(stem);
        const item: MotionIndexEntry = {
          clipId: `${ch.id}/${stem}`,
          name: formatClipDisplayName(stem, category),
          category,
          format: ext.slice(1) as "glb" | "vmd" | "bvmd",
          scope: "character",
          path: rel,
          characterId: ch.id,
          characterName: ch.name,
          sourceGame: ch.game,
          loop: category === "idle" || category === "walk" || category === "run",
        };
        list.push(item);
        if (item.format === "glb") {
          retargetableGlb.push(item);
        }
      }
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    shared,
    byCharacter,
    retargetableGlb,
  };
}

function createAssetMiddleware(assetsRoot: string) {
  const sseClients = new Set<ServerResponse>();
  let watcherStarted = false;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;

  const broadcastChange = (reason: string): void => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      const payload = `event: catalog-changed\ndata: ${JSON.stringify({ reason, timestamp: Date.now() })}\n\n`;
      for (const client of sseClients) {
        if (!client.writableEnded) {
          client.write(payload);
        }
      }
    }, 250);
  };

  const ensureWatcher = (): void => {
    if (watcherStarted || !fs.existsSync(assetsRoot)) return;
    watcherStarted = true;
    try {
      fs.watch(assetsRoot, { recursive: true }, (_eventType, filename) => {
        if (!filename) {
          broadcastChange("assets-changed");
          return;
        }
        const normalized = filename.replace(/\\/g, "/");
        if (
          normalized === "catalog.json" ||
          normalized.startsWith("variants/") ||
          normalized.startsWith("motions/") ||
          normalized.includes("/clips/") ||
          normalized.endsWith("/meta.json")
        ) {
          broadcastChange(normalized);
        }
      });
    } catch {
      // Recursive fs.watch may not be supported on all filesystems; polling fallback handles it.
    }
  };

  return (req: IncomingMessage, res: ServerResponse, next: () => void): void => {
    const rawUrl = req.url ?? "";
    const qIndex = rawUrl.indexOf("?");
    const pathname = qIndex >= 0 ? rawUrl.slice(0, qIndex) : rawUrl;
    if (!pathname.startsWith(ASSETS_ROUTE_PREFIX)) {
      next();
      return;
    }

    const encodedRel = pathname.slice(ASSETS_ROUTE_PREFIX.length);
    if (encodedRel === "__log" && req.method === "POST") {
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      req.on("data", (chunk: Buffer) => {
        totalBytes += chunk.length;
        if (totalBytes <= 65536) {
          chunks.push(chunk);
        }
      });
      req.on("end", () => {
        try {
          const rawBody = Buffer.concat(chunks).toString("utf8");
          const parsed = JSON.parse(rawBody) as {
            timestamp?: string;
            level?: string;
            area?: string;
            message?: string;
            details?: string;
          };
          const logDir = path.join(__dirname, "logs");
          fs.mkdirSync(logDir, { recursive: true });
          const logPath = path.join(logDir, "viewer-errors.log");
          const ts = parsed.timestamp || new Date().toISOString();
          const level = (parsed.level || "error").toUpperCase();
          const area =
            (parsed.area || "viewer")
              .toLowerCase()
              .replace(/[^a-z0-9_-]/g, "") || "viewer";
          const msg = (parsed.message || "").replace(/\r?\n/g, " ");
          const details = parsed.details
            ? ` | ${parsed.details.replace(/\r?\n/g, " ")}`
            : "";
          fs.appendFileSync(
            logPath,
            `[${ts}] [${level}] [${area}] ${msg}${details}\n`,
            "utf8"
          );
          res.statusCode = 200;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ ok: true, logPath }));
        } catch {
          res.statusCode = 400;
          res.end("Invalid log payload");
        }
      });
      return;
    }

    if (encodedRel === "__watch") {
      ensureWatcher();
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      });
      res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
      sseClients.add(res);
      req.on("close", () => {
        sseClients.delete(res);
      });
      return;
    }

    if (encodedRel === "__pull/list" && req.method === "GET") {
      const urlObj = new URL(rawUrl, "http://127.0.0.1");
      const game = urlObj.searchParams.get("game");
      if (!isPullerGameId(game)) {
        res.statusCode = 400;
        res.end("Invalid game parameter");
        return;
      }
      void handlePullListRequest(game, __dirname, assetsRoot, res);
      return;
    }

    if (encodedRel === "__pull/run" && req.method === "POST") {
      void handlePullRunRequest(req, res, __dirname, assetsRoot);
      return;
    }

    if (encodedRel === "variants-index.json") {
      const payload = JSON.stringify(scanVariantsIndex(assetsRoot), null, 2);
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Content-Length", String(Buffer.byteLength(payload)));
      res.statusCode = 200;
      res.end(req.method === "HEAD" ? undefined : payload);
      return;
    }

    if (encodedRel === "motions-index.json") {
      const payload = JSON.stringify(scanMotionsIndex(assetsRoot), null, 2);
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Content-Length", String(Buffer.byteLength(payload)));
      res.statusCode = 200;
      res.end(req.method === "HEAD" ? undefined : payload);
      return;
    }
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
  server: {
    host: "127.0.0.1",
    port: Number(process.env.PORT) || 5173,
  },
  preview: {
    host: "127.0.0.1",
    port: 4173,
  },
});
