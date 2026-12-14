import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type {
  AssetCatalog,
  AuxTextureEntry,
  AuxTextureSlot,
  CharacterCatalogEntry,
} from "../src/types/catalog.ts";

interface UpstreamCharEntry {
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

interface ResolvedUpstreamEntry extends UpstreamCharEntry {
  isSkin: boolean;
  slug: string;
  baseCharacterName?: string;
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
const PROJECT_ROOT = path.resolve(__dirname, "..");
const ASSETS_ROOT = path.resolve(
  process.env.GACHA_ASSETS_ROOT || path.join(PROJECT_ROOT, "assets")
);

const BASE_CATALOG_URL = "https://phoshco.github.io/ww/wuwa.json";
const SKINS_CATALOG_URL = "https://phoshco.github.io/ww/skins.json";
const REPO_OWNER = "Phoshco";
const REPO_NAME = "ww";
const REPO_BRANCH = "main";
const STARTER_NAMES = ["Yangyang", "Yangyang Xuanling"];
const DOWNLOAD_CONCURRENCY = 6;
const IMAGE_EXTS = new Set([".png", ".tga", ".bmp", ".jpg", ".jpeg", ".webp"]);

function slugify(input: string): string {
  const ascii = input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return ascii || "model";
}

function encodeRepoPath(repoPath: string): string {
  return repoPath
    .split("/")
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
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
        throw new Error(`HTTP ${response.status} for ${url}${body ? `: ${body.slice(0, 200)}` : ""}`);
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

async function fetchJson<T>(url: string, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetchWithRetry(url, headers);
  return (await res.json()) as T;
}

async function loadUpstreamCatalog(): Promise<ResolvedUpstreamEntry[]> {
  const [baseChars, skinChars] = await Promise.all([
    fetchJson<UpstreamCharEntry[]>(BASE_CATALOG_URL),
    fetchJson<UpstreamCharEntry[]>(SKINS_CATALOG_URL),
  ]);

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
      const pmxStemSlug = slugify(path.basename(item.pmx, path.extname(item.pmx)));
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

function normalizeQuery(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function matchEntries(
  catalog: ResolvedUpstreamEntry[],
  queries: string[],
  includeSkins: boolean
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
        `wuwa:${entry.slug}` === q
    );

    if (matches.length === 0 && !includeSkins) {
      matches = catalog.filter(
        (entry) =>
          normalizeQuery(entry.name) === q ||
          entry.slug === qSlug ||
          `wuwa:${entry.slug}` === q
      );
    }

    if (matches.length === 0) {
      matches = pool.filter(
        (entry) =>
          normalizeQuery(entry.name).includes(q) || entry.slug.includes(qSlug)
      );
    }

    if (matches.length === 0) {
      throw new Error(`No WuWa character matched query "${rawQuery}". Run with --list to inspect available entries.`);
    }

    for (const m of matches) {
      selected.set(m.slug, m);
    }
  }

  return Array.from(selected.values());
}

async function listRepoDirFiles(repoDir: string): Promise<RemoteFileSpec[]> {
  const headers = buildGitHubHeaders();
  const rootUrl = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/contents/${encodeRepoPath(repoDir)}?ref=${REPO_BRANCH}`;
  const rootItems = await fetchJson<GitHubContentItem[]>(rootUrl, headers);

  const files: RemoteFileSpec[] = [];
  const prefix = repoDir.endsWith("/") ? repoDir : `${repoDir}/`;

  for (const item of rootItems) {
    if (item.type === "file") {
      files.push({
        repoPath: item.path,
        relPath: item.path.startsWith(prefix) ? item.path.slice(prefix.length) : item.name,
        size: item.size,
      });
      continue;
    }

    if (item.type === "dir") {
      const treeUrl = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/git/trees/${item.sha}?recursive=1`;
      const tree = await fetchJson<GitHubTreeResponse>(treeUrl, headers);
      if (tree.truncated) {
        const nested = await listRepoDirFiles(item.path);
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

function classifyAuxSlot(relPosixPath: string): AuxTextureSlot | null {
  const lower = relPosixPath.toLowerCase();
  const ext = path.posix.extname(lower);
  if (!IMAGE_EXTS.has(ext)) return null;

  const base = path.posix.basename(lower, ext);
  if (base.endsWith("_n")) return "normal";
  if (base.endsWith("_id")) return "id";
  if (base.endsWith("_hm")) return "hairMask";
  if (base.endsWith("_het")) return "het";
  if (base.endsWith("_ld")) return "lightDetail";
  if (base.endsWith("_skin")) return "skinLut";

  const inAuxFolder =
    lower.startsWith("aonmpb/") ||
    lower.includes("/aonmpb/") ||
    lower.startsWith("extra/") ||
    lower.includes("/extra/");
  return inAuxFolder ? "other" : null;
}

function collectAuxTextures(relPaths: string[]): AuxTextureEntry[] {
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
  entry: ResolvedUpstreamEntry,
  charRoot: string,
  force: boolean
): Promise<string | undefined> {
  if (!entry.image) return undefined;
  const ext = path.posix.extname(entry.image) || ".png";
  const destFileName = `portrait${ext}`;
  const destPath = path.join(charRoot, destFileName);
  const relToAssets = path.posix.join("originals", "wuwa", entry.slug, destFileName);

  if (!force && fs.existsSync(destPath)) {
    return relToAssets;
  }

  const primaryUrl = `https://phoshco.github.io/${encodeRepoPath(entry.image)}`;
  const fallbackPath = entry.image.replace(/^ww\//, "");
  const fallbackUrl = `https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/${REPO_BRANCH}/${encodeRepoPath(fallbackPath)}`;

  try {
    await downloadFile(primaryUrl, destPath, -1, true);
    return relToAssets;
  } catch {
    try {
      await downloadFile(fallbackUrl, destPath, -1, true);
      return relToAssets;
    } catch (err) {
      console.warn(`  [warn] Could not download portrait for ${entry.name}: ${(err as Error).message}`);
      return undefined;
    }
  }
}

async function pullEntry(entry: ResolvedUpstreamEntry, force: boolean): Promise<void> {
  const repoDir = entry.directory.replace(/^ww\//, "");
  const charRoot = path.join(ASSETS_ROOT, "originals", "wuwa", entry.slug);
  const modelDir = path.join(charRoot, "model");

  console.log(`\nPulling ${entry.name} (${entry.slug}) from ${REPO_OWNER}/${REPO_NAME}/${repoDir}...`);
  const files = await listRepoDirFiles(repoDir);
  if (files.length === 0) {
    throw new Error(`No files found upstream in ${repoDir}`);
  }

  let downloadedCount = 0;
  let skippedCount = 0;

  await runPool(files, DOWNLOAD_CONCURRENCY, async (file) => {
    const rawUrl = `https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/${REPO_BRANCH}/${encodeRepoPath(file.repoPath)}`;
    const destPath = path.join(modelDir, file.relPath);
    const status = await downloadFile(rawUrl, destPath, file.size, force);
    if (status === "downloaded") downloadedCount++;
    else skippedCount++;
  });

  const portraitPath = await pullPortrait(entry, charRoot, force);
  const auxTextures = collectAuxTextures(files.map((f) => f.relPath));

  const formatExt = path.posix.extname(entry.pmx).toLowerCase();
  const format: CharacterCatalogEntry["format"] =
    formatExt === ".bpmx" ? "bpmx" : formatExt === ".glb" ? "glb" : "pmx";

  const meta: CharacterCatalogEntry = {
    id: `wuwa:${entry.slug}`,
    upstreamId: entry.id,
    game: "wuwa",
    slug: entry.slug,
    name: entry.name,
    isSkin: entry.isSkin,
    ...(entry.baseCharacterName ? { baseCharacterName: entry.baseCharacterName } : {}),
    element: entry.element,
    weaponType: entry.weaponType,
    gender: entry.gender,
    rarity: entry.rarity,
    format,
    modelPath: path.posix.join("originals", "wuwa", entry.slug, "model", entry.pmx),
    ...(portraitPath ? { portraitPath } : {}),
    auxTextures,
    ...(entry.exception ? { exception: true } : {}),
    source: {
      repo: `${REPO_OWNER}/${REPO_NAME}`,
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

async function rebuildCatalog(): Promise<AssetCatalog> {
  const originalsRoot = path.join(ASSETS_ROOT, "originals");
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

  await fsp.mkdir(ASSETS_ROOT, { recursive: true });
  await fsp.writeFile(
    path.join(ASSETS_ROOT, "catalog.json"),
    JSON.stringify(catalog, null, 2) + "\n",
    "utf8"
  );

  return catalog;
}

function printHelp(): void {
  console.log(`Usage:
  npm run pull:wuwa -- --starter
  npm run pull:wuwa -- "Changli" "Shorekeeper" [--skins] [--force]
  npm run pull:wuwa -- --list [filter]
  npm run pull:wuwa -- --reindex

Options:
  --starter   Pull the starter pair (${STARTER_NAMES.join(", ")})
  --skins     Include skins/alternate forms from skins.json
  --list      List available upstream WuWa characters & skins
  --force     Re-download existing files even if size matches
  --reindex   Rebuild assets/catalog.json from local meta.json files offline
  --help      Show this help text`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let useStarter = false;
  let includeSkins = false;
  let listMode = false;
  let force = false;
  let reindexOnly = false;
  const positional: string[] = [];

  for (const arg of args) {
    if (arg === "--help" || arg === "-h") {
      printHelp();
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
    const catalog = await rebuildCatalog();
    console.log(`Reindexed ${catalog.characters.length} character(s) into ${path.join(ASSETS_ROOT, "catalog.json")}`);
    return;
  }

  if (listMode) {
    const catalog = await loadUpstreamCatalog();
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

  const queries = [...positional];
  if (useStarter) {
    for (const starter of STARTER_NAMES) {
      if (!queries.includes(starter)) queries.push(starter);
    }
  }

  if (queries.length === 0) {
    printHelp();
    process.exitCode = 1;
    return;
  }

  const upstream = await loadUpstreamCatalog();
  const targets = matchEntries(upstream, queries, includeSkins);
  console.log(`Matched ${targets.length} character(s): ${targets.map((t) => t.slug).join(", ")}`);

  for (const target of targets) {
    await pullEntry(target, force);
  }

  const localCatalog = await rebuildCatalog();
  console.log(`\nUpdated ${path.join(ASSETS_ROOT, "catalog.json")} (${localCatalog.characters.length} total entries).`);
}

main().catch((err) => {
  console.error(`\n[error] ${(err as Error).message}`);
  process.exitCode = 1;
});
