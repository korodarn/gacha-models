import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type {
  AssetCatalog,
  AuxTextureEntry,
  AuxTextureSlot,
  CharacterCatalogEntry,
  CharacterClipEntry,
} from "../../src/types/catalog.ts";
import {
  classifyClipCategory,
  formatClipDisplayName,
} from "./clipClassifier.ts";

export interface UpstreamCharEntry {
  id: number;
  name: string;
  weaponType: string;
  element: string;
  gender: string;
  rarity: number;
  directory: string;
  image: string;
  pmx: string;
  exception?: boolean;
}

export interface ResolvedUpstreamEntry extends UpstreamCharEntry {
  isSkin: boolean;
  slug: string;
  baseCharacterName?: string;
}

export interface PhoshcoGameConfig {
  game: "wuwa" | "nte";
  label: string;
  scriptName: string;
  baseCatalogUrl: string;
  skinsCatalogUrl?: string;
  repoOwner: string;
  repoName: string;
  repoBranch: string;
  directoryPrefix: string;
  starterNames: readonly string[];
}

interface RemoteFileSpec {
  repoPath: string;
  relPath: string;
  size: number;
}

interface GitHubContentItem {
  name: string;
  path: string;
  sha: string;
  size: number;
  type: "file" | "dir";
}

interface GitHubTreeResponse {
  truncated: boolean;
  tree: Array<{
    path: string;
    type: "blob" | "tree" | string;
    size?: number;
  }>;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const DOWNLOAD_CONCURRENCY = 6;
const IMAGE_EXTS = new Set([".png", ".tga", ".bmp", ".jpg", ".jpeg", ".webp"]);

export function resolveAssetsRoot(): string {
  return path.resolve(
    process.env.GACHA_ASSETS_ROOT || path.join(PROJECT_ROOT, "assets")
  );
}

export function slugify(input: string): string {
  const ascii = input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return ascii || "model";
}

export function resolveFormatFromFilename(
  filename: string
): CharacterCatalogEntry["format"] {
  const ext = path.posix.extname(filename).toLowerCase();
  if (ext === ".bpmx") return "bpmx";
  if (ext === ".glb") return "glb";
  if (ext === ".gltf") return "gltf";
  return "pmx";
}

function encodeRepoPath(repoPath: string): string {
  return repoPath
    .split("/")
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function stripLeadingPrefix(value: string, prefix: string): string {
  const normalizedPrefix = prefix.endsWith("/") ? prefix : `${prefix}/`;
  return value.startsWith(normalizedPrefix)
    ? value.slice(normalizedPrefix.length)
    : value;
}

function buildGitHubHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    "User-Agent": "gacha-models-puller",
    Accept: "application/vnd.github+json",
  };
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function fetchWithRetry(
  url: string,
  headers: Record<string, string> = {},
  retries = 2
): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const response = await fetch(url, { headers });
      if (response.ok) return response;
      if (response.status === 404 || response.status === 403) {
        const body = await response.text().catch(() => "");
        throw new Error(
          `HTTP ${response.status} for ${url}${body ? `: ${body.slice(0, 200)}` : ""}`
        );
      }
      lastError = new Error(`HTTP ${response.status} for ${url}`);
    } catch (err) {
      lastError = err;
      if (err instanceof Error && err.message.startsWith("HTTP 404")) {
        throw err;
      }
    }
    if (attempt < retries) {
      await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function fetchJson<T>(
  url: string,
  headers: Record<string, string> = {}
): Promise<T> {
  const res = await fetchWithRetry(url, headers);
  return (await res.json()) as T;
}

export function resolveUpstreamEntries(
  baseChars: UpstreamCharEntry[],
  skinChars: UpstreamCharEntry[]
): ResolvedUpstreamEntry[] {
  const combined: Array<UpstreamCharEntry & { isSkin: boolean }> = [
    ...baseChars.map((item) => ({ ...item, isSkin: false })),
    ...skinChars.map((item) => ({ ...item, isSkin: true })),
  ];

  const usedSlugs = new Set<string>();
  return combined.map((item) => {
    const baseSlug = slugify(item.name);
    let candidateSlug = baseSlug;

    if (item.isSkin) {
      const dirLeaf = item.directory.split("/").filter(Boolean).pop() || "skin";
      const leafSlug = slugify(dirLeaf);
      candidateSlug = leafSlug.startsWith(baseSlug)
        ? leafSlug
        : `${baseSlug}-${leafSlug}`;
    }

    if (usedSlugs.has(candidateSlug)) {
      const pmxStemSlug = slugify(
        path.basename(item.pmx, path.extname(item.pmx))
      );
      const withStem = `${candidateSlug}-${pmxStemSlug}`;
      if (!usedSlugs.has(withStem)) {
        candidateSlug = withStem;
      } else {
        let counter = 2;
        while (usedSlugs.has(`${candidateSlug}-${counter}`)) counter++;
        candidateSlug = `${candidateSlug}-${counter}`;
      }
    }

    usedSlugs.add(candidateSlug);
    return {
      ...item,
      slug: candidateSlug,
      baseCharacterName: item.isSkin ? item.name : undefined,
    };
  });
}

async function loadUpstreamCatalog(
  config: PhoshcoGameConfig
): Promise<ResolvedUpstreamEntry[]> {
  const baseChars = await fetchJson<UpstreamCharEntry[]>(config.baseCatalogUrl);
  let skinChars: UpstreamCharEntry[] = [];
  if (config.skinsCatalogUrl) {
    try {
      skinChars = await fetchJson<UpstreamCharEntry[]>(config.skinsCatalogUrl);
    } catch (err) {
      if (!(err instanceof Error && err.message.startsWith("HTTP 404"))) {
        throw err;
      }
    }
  }
  return resolveUpstreamEntries(baseChars, skinChars);
}

function normalizeQuery(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

export function matchEntries(
  catalog: ResolvedUpstreamEntry[],
  queries: string[],
  includeSkins: boolean,
  game: PhoshcoGameConfig["game"],
  label: string
): ResolvedUpstreamEntry[] {
  const selected = new Map<string, ResolvedUpstreamEntry>();

  for (const rawQuery of queries) {
    const q = normalizeQuery(rawQuery);
    const qSlug = slugify(rawQuery);
    const pool = includeSkins ? catalog : catalog.filter((entry) => !entry.isSkin);

    let matches = pool.filter(
      (entry) =>
        normalizeQuery(entry.name) === q ||
        entry.slug === qSlug ||
        `${game}:${entry.slug}` === q
    );

    if (matches.length === 0 && !includeSkins) {
      matches = catalog.filter(
        (entry) =>
          normalizeQuery(entry.name) === q ||
          entry.slug === qSlug ||
          `${game}:${entry.slug}` === q
      );
    }

    if (matches.length === 0) {
      matches = pool.filter(
        (entry) =>
          normalizeQuery(entry.name).includes(q) || entry.slug.includes(qSlug)
      );
    }

    if (matches.length === 0) {
      throw new Error(
        `No ${label} character matched query "${rawQuery}". Run with --list to inspect available entries.`
      );
    }

    for (const m of matches) {
      selected.set(m.slug, m);
    }
  }

  return Array.from(selected.values());
}

async function listRepoDirFiles(
  config: PhoshcoGameConfig,
  repoDir: string
): Promise<RemoteFileSpec[]> {
  const headers = buildGitHubHeaders();
  const rootUrl = `https://api.github.com/repos/${config.repoOwner}/${config.repoName}/contents/${encodeRepoPath(repoDir)}?ref=${config.repoBranch}`;
  const rootItems = await fetchJson<GitHubContentItem[]>(rootUrl, headers);

  const files: RemoteFileSpec[] = [];
  const prefix = repoDir.endsWith("/") ? repoDir : `${repoDir}/`;

  for (const item of rootItems) {
    if (item.type === "file") {
      files.push({
        repoPath: item.path,
        relPath: item.path.startsWith(prefix)
          ? item.path.slice(prefix.length)
          : item.name,
        size: item.size,
      });
      continue;
    }

    if (item.type === "dir") {
      const treeUrl = `https://api.github.com/repos/${config.repoOwner}/${config.repoName}/git/trees/${item.sha}?recursive=1`;
      const tree = await fetchJson<GitHubTreeResponse>(treeUrl, headers);
      if (tree.truncated) {
        const nested = await listRepoDirFiles(config, item.path);
        for (const nestedFile of nested) {
          files.push({
            repoPath: nestedFile.repoPath,
            relPath: `${item.name}/${nestedFile.relPath}`,
            size: nestedFile.size,
          });
        }
      } else {
        for (const node of tree.tree) {
          if (node.type !== "blob") continue;
          const fullRepoPath = `${item.path}/${node.path}`;
          files.push({
            repoPath: fullRepoPath,
            relPath: `${item.name}/${node.path}`,
            size: node.size ?? -1,
          });
        }
      }
    }
  }

  return files;
}

async function downloadFile(
  url: string,
  destPath: string,
  expectedSize: number,
  force: boolean
): Promise<"downloaded" | "skipped"> {
  if (!force && expectedSize >= 0) {
    try {
      const stat = await fsp.stat(destPath);
      if (stat.isFile() && stat.size === expectedSize) {
        return "skipped";
      }
    } catch {
      // File missing; proceed to download
    }
  }

  const res = await fetchWithRetry(url, { "User-Agent": "gacha-models-puller" });
  const buffer = Buffer.from(await res.arrayBuffer());
  await fsp.mkdir(path.dirname(destPath), { recursive: true });
  await fsp.writeFile(destPath, buffer);
  return "downloaded";
}

async function runPool<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (true) {
      const current = nextIndex++;
      if (current >= items.length) return;
      results[current] = await worker(items[current], current);
    }
  }

  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

export function classifyAuxSlot(relPosixPath: string): AuxTextureSlot | null {
  const lower = relPosixPath.toLowerCase();
  const ext = path.posix.extname(lower);
  if (!IMAGE_EXTS.has(ext)) return null;

  const base = path.posix.basename(lower, ext);
  if (base.endsWith("_n") || base.endsWith("_normal")) return "normal";
  if (base.endsWith("_id")) return "id";
  if (base.endsWith("_hm")) return "hairMask";
  if (base.endsWith("_het")) return "het";
  if (base.endsWith("_ld") || base.endsWith("_ld2")) return "lightDetail";
  if (base.endsWith("_skin") || base === "toon_skin" || base === "spa_skin") {
    return "skinLut";
  }

  const inAuxFolder =
    lower.startsWith("aonmpb/") ||
    lower.includes("/aonmpb/") ||
    lower.startsWith("extra/") ||
    lower.includes("/extra/");
  return inAuxFolder ? "other" : null;
}

export function collectAuxTextures(relPaths: string[]): AuxTextureEntry[] {
  const aux: AuxTextureEntry[] = [];
  for (const rel of relPaths) {
    const posixRel = rel.replace(/\\/g, "/");
    const slot = classifyAuxSlot(posixRel);
    if (!slot) continue;
    aux.push({
      slot,
      relativePath: posixRel,
      filename: path.posix.basename(posixRel),
    });
  }
  aux.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  return aux;
}

async function pullPortrait(
  config: PhoshcoGameConfig,
  entry: ResolvedUpstreamEntry,
  charRoot: string,
  force: boolean
): Promise<string | undefined> {
  if (!entry.image) return undefined;
  const ext = path.posix.extname(entry.image) || ".png";
  const destFileName = `portrait${ext}`;
  const destPath = path.join(charRoot, destFileName);
  const relToAssets = path.posix.join(
    "originals",
    config.game,
    entry.slug,
    destFileName
  );

  if (!force && fs.existsSync(destPath)) {
    return relToAssets;
  }

  const primaryUrl = `https://phoshco.github.io/${encodeRepoPath(entry.image)}`;
  const fallbackPath = stripLeadingPrefix(entry.image, config.directoryPrefix);
  const fallbackUrl = `https://raw.githubusercontent.com/${config.repoOwner}/${config.repoName}/${config.repoBranch}/${encodeRepoPath(fallbackPath)}`;

  try {
    await downloadFile(primaryUrl, destPath, -1, true);
    return relToAssets;
  } catch {
    try {
      await downloadFile(fallbackUrl, destPath, -1, true);
      return relToAssets;
    } catch (err) {
      console.warn(
        `  [warn] Could not download portrait for ${entry.name}: ${(err as Error).message}`
      );
      return undefined;
    }
  }
}

async function pullEntry(
  config: PhoshcoGameConfig,
  assetsRoot: string,
  entry: ResolvedUpstreamEntry,
  force: boolean
): Promise<void> {
  const repoDir = stripLeadingPrefix(entry.directory, config.directoryPrefix);
  const charRoot = path.join(assetsRoot, "originals", config.game, entry.slug);
  const modelDir = path.join(charRoot, "model");

  console.log(
    `\nPulling ${entry.name} (${entry.slug}) from ${config.repoOwner}/${config.repoName}/${repoDir}...`
  );
  const files = await listRepoDirFiles(config, repoDir);
  if (files.length === 0) {
    throw new Error(`No files found upstream in ${repoDir}`);
  }

  let downloadedCount = 0;
  let skippedCount = 0;

  await runPool(files, DOWNLOAD_CONCURRENCY, async (file) => {
    const rawUrl = `https://raw.githubusercontent.com/${config.repoOwner}/${config.repoName}/${config.repoBranch}/${encodeRepoPath(file.repoPath)}`;
    const destPath = path.join(modelDir, file.relPath);
    const status = await downloadFile(rawUrl, destPath, file.size, force);
    if (status === "downloaded") downloadedCount++;
    else skippedCount++;
  });

  const portraitPath = await pullPortrait(config, entry, charRoot, force);
  const auxTextures = collectAuxTextures(files.map((f) => f.relPath));
  const format = resolveFormatFromFilename(entry.pmx);

  const meta: CharacterCatalogEntry = {
    id: `${config.game}:${entry.slug}`,
    upstreamId: entry.id,
    game: config.game,
    slug: entry.slug,
    name: entry.name,
    isSkin: entry.isSkin,
    ...(entry.baseCharacterName
      ? { baseCharacterName: entry.baseCharacterName }
      : {}),
    element: entry.element,
    weaponType: entry.weaponType,
    gender: entry.gender,
    rarity: entry.rarity,
    format,
    modelPath: path.posix.join(
      "originals",
      config.game,
      entry.slug,
      "model",
      entry.pmx
    ),
    ...(portraitPath ? { portraitPath } : {}),
    auxTextures,
    ...(entry.exception ? { exception: true } : {}),
    source: {
      repo: `${config.repoOwner}/${config.repoName}`,
      directory: entry.directory,
      pulledAt: new Date().toISOString(),
    },
  };

  await fsp.mkdir(charRoot, { recursive: true });
  await fsp.writeFile(
    path.join(charRoot, "meta.json"),
    JSON.stringify(meta, null, 2) + "\n",
    "utf8"
  );

  console.log(
    `  Done: ${downloadedCount} downloaded, ${skippedCount} cached, ${auxTextures.length} aux maps indexed.`
  );
}

export async function rebuildCatalog(
  assetsRoot = resolveAssetsRoot()
): Promise<AssetCatalog> {
  const originalsRoot = path.join(assetsRoot, "originals");
  const characters: CharacterCatalogEntry[] = [];

  if (fs.existsSync(originalsRoot)) {
    const games = await fsp.readdir(originalsRoot, { withFileTypes: true });
    for (const gameDir of games) {
      if (!gameDir.isDirectory()) continue;
      const gamePath = path.join(originalsRoot, gameDir.name);
      const slugs = await fsp.readdir(gamePath, { withFileTypes: true });
      for (const slugDir of slugs) {
        if (!slugDir.isDirectory()) continue;
        const metaPath = path.join(gamePath, slugDir.name, "meta.json");
        if (!fs.existsSync(metaPath)) continue;
        const raw = await fsp.readFile(metaPath, "utf8");
        const entry = JSON.parse(raw) as CharacterCatalogEntry;
        const clipsDir = path.join(gamePath, slugDir.name, "clips");
        if (fs.existsSync(clipsDir)) {
          const existingByPath = new Map(
            (entry.clips ?? []).map((c) => [c.path, c])
          );
          const diskFiles = (await fsp.readdir(clipsDir))
            .filter((f) => /\.(?:glb|vmd|bvmd)$/i.test(f))
            .sort();
          if (diskFiles.length > 0) {
            const mergedClips: CharacterClipEntry[] = [];
            for (const fileName of diskFiles) {
              const relPath = path.posix.join(
                "originals",
                entry.game,
                entry.slug,
                "clips",
                fileName
              );
              const existing = existingByPath.get(relPath);
              if (existing) {
                mergedClips.push(existing);
                continue;
              }
              const stem = path.parse(fileName).name;
              const ext = path.extname(fileName).toLowerCase().slice(1) as
                | "glb"
                | "vmd"
                | "bvmd";
              const category =
                stem.toLowerCase() === "idle"
                  ? "idle"
                  : classifyClipCategory(stem);
              mergedClips.push({
                id: `${entry.id}/${stem}`,
                name: formatClipDisplayName(stem, category),
                category,
                path: relPath,
                format: ext,
                loop: category === "idle" || category === "walk" || category === "run",
                sourceGame: entry.game,
              });
            }
            entry.clips = mergedClips;
            if (!entry.idleClipPath) {
              const idleClip =
                mergedClips.find((c) => c.path.endsWith("/idle.glb")) ??
                mergedClips.find((c) => c.category === "idle");
              if (idleClip) entry.idleClipPath = idleClip.path;
            }
          }
        }
        characters.push(entry);
      }
    }
  }

  characters.sort((a, b) => {
    if (a.game !== b.game) return a.game.localeCompare(b.game);
    if (a.isSkin !== b.isSkin) return a.isSkin ? 1 : -1;
    if (a.upstreamId !== b.upstreamId) return a.upstreamId - b.upstreamId;
    return a.name.localeCompare(b.name);
  });

  const catalog: AssetCatalog = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    characters,
  };

  await fsp.mkdir(assetsRoot, { recursive: true });
  await fsp.writeFile(
    path.join(assetsRoot, "catalog.json"),
    JSON.stringify(catalog, null, 2) + "\n",
    "utf8"
  );

  return catalog;
}

function printHelp(config: PhoshcoGameConfig): void {
  const starterHint =
    config.starterNames.length > 0
      ? config.starterNames.join(", ")
      : "first available character";
  console.log(`Usage:
  npm run ${config.scriptName} -- --starter
  npm run ${config.scriptName} -- "CharacterA" "CharacterB" [--skins] [--force]
  npm run ${config.scriptName} -- --list [filter]
  npm run ${config.scriptName} -- --reindex

Options:
  --starter   Pull starter character(s) (${starterHint})
  --skins     Include skins/alternate forms from skins.json
  --list      List available upstream ${config.label} characters & skins
  --force     Re-download existing files even if size matches
  --reindex   Rebuild assets/catalog.json from local meta.json files offline
  --help      Show this help text`);
}

export async function runPhoshcoPuller(
  config: PhoshcoGameConfig,
  argv: string[]
): Promise<void> {
  const assetsRoot = resolveAssetsRoot();
  let useStarter = false;
  let includeSkins = false;
  let listMode = false;
  let force = false;
  let reindexOnly = false;
  const positional: string[] = [];

  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") {
      printHelp(config);
      return;
    } else if (arg === "--starter") {
      useStarter = true;
    } else if (arg === "--skins") {
      includeSkins = true;
    } else if (arg === "--list") {
      listMode = true;
    } else if (arg === "--force") {
      force = true;
    } else if (arg === "--reindex") {
      reindexOnly = true;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  if (reindexOnly) {
    const catalog = await rebuildCatalog(assetsRoot);
    console.log(
      `Reindexed ${catalog.characters.length} character(s) into ${path.join(assetsRoot, "catalog.json")}`
    );
    return;
  }

  if (listMode) {
    const catalog = await loadUpstreamCatalog(config);
    const filter = positional.join(" ").trim().toLowerCase();
    const rows = filter
      ? catalog.filter(
          (item) =>
            item.name.toLowerCase().includes(filter) ||
            item.slug.includes(filter)
        )
      : catalog;
    for (const row of rows) {
      const kind = row.isSkin ? "SKIN" : "BASE";
      console.log(
        `[${kind}] ${row.name.padEnd(22)} slug=${row.slug.padEnd(26)} ${row.element}/${row.weaponType} (${path.posix.extname(row.pmx)})`
      );
    }
    console.log(`\nTotal: ${rows.length} entries`);
    return;
  }

  const upstream = await loadUpstreamCatalog(config);
  const queries = [...positional];
  if (useStarter) {
    const starterList =
      config.starterNames.length > 0
        ? config.starterNames
        : upstream.filter((e) => !e.isSkin).slice(0, 1).map((e) => e.name);
    for (const starter of starterList) {
      if (!queries.includes(starter)) queries.push(starter);
    }
  }

  if (queries.length === 0) {
    printHelp(config);
    process.exitCode = 1;
    return;
  }

  const targets = matchEntries(
    upstream,
    queries,
    includeSkins,
    config.game,
    config.label
  );
  console.log(
    `Matched ${targets.length} character(s): ${targets.map((t) => t.slug).join(", ")}`
  );

  for (const target of targets) {
    await pullEntry(config, assetsRoot, target, force);
  }

  const localCatalog = await rebuildCatalog(assetsRoot);
  console.log(
    `\nUpdated ${path.join(assetsRoot, "catalog.json")} (${localCatalog.characters.length} total entries).`
  );
}
