import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { CharacterCatalogEntry, CharacterClipEntry } from "../src/types/catalog.ts";
import {
  formatClipDisplayName,
  selectCategorizedClips,
} from "./lib/clipClassifier.ts";
import {
  rebuildCatalog,
  resolveAssetsRoot,
  slugify,
} from "./lib/pull-phoshco.ts";

interface WarfarinCatalogEntry {
  name?: string;
  model?: string | { glb?: string };
  file?: string;
  face?: string;
  clips?: string;
  element?: string;
  weapon?: string;
  weaponType?: string;
  rarity?: number;
  gender?: string;
  [key: string]: unknown;
}

interface WarfarinClipMeta {
  file?: string;
  name?: string;
  loop?: boolean;
  duration?: number;
}

interface WarfarinCatalog {
  models?: Record<string, WarfarinCatalogEntry>;
}

export interface AkeCharacterCandidate {
  key: string;
  slug: string;
  name: string;
  modelFile: string;
  faceFile?: string;
  clipsFile?: string;
  element: string;
  weaponType: string;
  gender: string;
  rarity: number;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");
const LOCAL_ICONS_DIR = path.join(
  PROJECT_ROOT,
  "references",
  "endfield-studio",
  "assets",
  "character_icons"
);
const STUDIO_INDEX_URL = "https://studio.warfarin.wiki/";
const STUDIO_ASSETS_BASE = "https://assets.warfarin.wiki/studio";
const FALLBACK_VERSION = "c0727135872664fd4c33eabd73c925dd";
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const STARTER_QUERIES = ["ardelia", "endminf"];

async function fetchBuffer(url: string): Promise<Buffer> {
  const res = await fetch(url, {
    headers: {
      "User-Agent": BROWSER_UA,
      Referer: STUDIO_INDEX_URL,
    },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return Buffer.from(await res.arrayBuffer());
}

async function discoverStudioVersion(): Promise<string> {
  try {
    const html = (await fetchBuffer(STUDIO_INDEX_URL)).toString("utf8");
    const directMatch = html.match(/\/studio\/([0-9a-f]{32})\//);
    if (directMatch) return directMatch[1];

    const chunkMatches = html.matchAll(
      /_app\/immutable\/(?:entry\/app|chunks)\/[A-Za-z0-9_.-]+\.js/g
    );
    let checked = 0;
    for (const m of chunkMatches) {
      if (checked++ >= 6) break;
      try {
        const js = (await fetchBuffer(`${STUDIO_INDEX_URL}${m[0]}`)).toString("utf8");
        const verMatch = js.match(/assets\.warfarin\.wiki\/studio\/([0-9a-f]{32})/);
        if (verMatch) return verMatch[1];
      } catch {
        // Try next chunk
      }
    }
  } catch {
    // Fall back to known working studio version hash
  }
  return FALLBACK_VERSION;
}

export function extractAkeCandidates(catalog: WarfarinCatalog): AkeCharacterCandidate[] {
  const models = catalog.models ?? {};
  const candidates: AkeCharacterCandidate[] = [];
  const usedSlugs = new Set<string>();

  for (const [key, entry] of Object.entries(models)) {
    if (!key.startsWith("chr_")) continue;
    const rawModel =
      typeof entry.model === "object" && entry.model !== null
        ? entry.model.glb
        : entry.model ?? entry.file;
    const modelFile = String(rawModel ?? "").trim();
    if (!modelFile) continue;

    const rawName = String(entry.name ?? key).trim();
    let slug = slugify(rawName || key);
    if (usedSlugs.has(slug)) {
      slug = slugify(`${rawName}-${key}`);
    }
    usedSlugs.add(slug);

    candidates.push({
      key,
      slug,
      name: rawName || key,
      modelFile,
      ...(typeof entry.face === "string" && entry.face ? { faceFile: entry.face } : {}),
      ...(typeof entry.clips === "string" && entry.clips ? { clipsFile: entry.clips } : {}),
      element: String(entry.element ?? "Unknown"),
      weaponType: String(entry.weaponType ?? entry.weapon ?? "Unknown"),
      gender: String(entry.gender ?? "Unknown"),
      rarity: typeof entry.rarity === "number" ? entry.rarity : 5,
    });
  }

  candidates.sort((a, b) => a.name.localeCompare(b.name));
  return candidates;
}

export function parseGlbExternalTextureBuffers(glbBuffer: Buffer): string[] {
  if (glbBuffer.length < 20) return [];
  if (glbBuffer.subarray(0, 4).toString("ascii") !== "glTF") return [];
  const jsonLen = glbBuffer.readUInt32LE(12);
  if (20 + jsonLen > glbBuffer.length) return [];

  let doc: { buffers?: Array<{ uri?: string }> };
  try {
    doc = JSON.parse(glbBuffer.subarray(20, 20 + jsonLen).toString("utf8")) as {
      buffers?: Array<{ uri?: string }>;
    };
  } catch {
    return [];
  }

  const uris: string[] = [];
  for (const buf of doc.buffers ?? []) {
    const uri = buf.uri ?? "";
    const match = uri.match(/^\.\.\/textures\/([0-9a-f]{16}(?:\.bin)?)$/);
    if (match) {
      uris.push(match[1]);
    }
  }
  return Array.from(new Set(uris));
}

function findLocalPortraitIcon(candidate: AkeCharacterCandidate): string | null {
  if (!fs.existsSync(LOCAL_ICONS_DIR)) return null;
  const files = fs.readdirSync(LOCAL_ICONS_DIR);
  const slugCompact = candidate.slug.replace(/[^a-z0-9]/g, "");
  const keyTail = candidate.key.split("_").pop()?.toLowerCase() ?? "";

  for (const file of files) {
    if (!file.toLowerCase().endsWith(".png")) continue;
    const stem = path.basename(file, ".png").toLowerCase();
    if (stem === slugCompact || stem === keyTail || stem === candidate.slug) {
      return path.join(LOCAL_ICONS_DIR, file);
    }
  }
  return null;
}

async function pullAkeCandidate(
  candidate: AkeCharacterCandidate,
  version: string,
  assetsRoot: string,
  force: boolean,
  clipOptions?: { maxPerCategory?: number; includeAll?: boolean }
): Promise<void> {
  const charRoot = path.join(assetsRoot, "originals", "ake", candidate.slug);
  const modelDir = path.join(charRoot, "model");
  const texDir = path.join(charRoot, "textures");
  const glbFilename = `${candidate.slug}.glb`;
  const glbDest = path.join(modelDir, glbFilename);

  await fsp.mkdir(modelDir, { recursive: true });

  let glbBuffer: Buffer;
  if (!force && fs.existsSync(glbDest)) {
    glbBuffer = await fsp.readFile(glbDest);
  } else {
    console.log(`\nPulling AKE ${candidate.name} (${candidate.key})...`);
    const url = `${STUDIO_ASSETS_BASE}/${version}/models/${candidate.modelFile}`;
    glbBuffer = await fetchBuffer(url);
    await fsp.writeFile(glbDest, glbBuffer);
  }

  const extTextures = parseGlbExternalTextureBuffers(glbBuffer);
  let downloadedTex = 0;
  if (extTextures.length > 0) {
    await fsp.mkdir(texDir, { recursive: true });
    for (const texUriName of extTextures) {
      const texDest = path.join(texDir, texUriName);
      if (!force && fs.existsSync(texDest)) continue;
      const remoteName = texUriName.endsWith(".bin")
        ? texUriName
        : `${texUriName}.bin`;
      const texUrl = `${STUDIO_ASSETS_BASE}/${version}/textures/${remoteName}`;
      const texBuf = await fetchBuffer(texUrl);
      await fsp.writeFile(texDest, texBuf);
      downloadedTex++;
    }
  }

  let portraitPath: string | undefined;
  const localIcon = findLocalPortraitIcon(candidate);
  if (localIcon) {
    const portraitDest = path.join(charRoot, "portrait.png");
    await fsp.copyFile(localIcon, portraitDest);
    portraitPath = path.posix.join("originals", "ake", candidate.slug, "portrait.png");
  }

  let faceRigPath: string | undefined;
  if (candidate.faceFile) {
    const faceDest = path.join(charRoot, "face.json");
    if (force || !fs.existsSync(faceDest)) {
      try {
        const faceBuf = await fetchBuffer(
          `${STUDIO_ASSETS_BASE}/${version}/data/${candidate.faceFile}`
        );
        await fsp.writeFile(faceDest, faceBuf);
      } catch (err) {
        console.warn(`  [warn] Could not download face.json: ${(err as Error).message}`);
      }
    }
    if (fs.existsSync(faceDest)) {
      faceRigPath = path.posix.join("originals", "ake", candidate.slug, "face.json");
    }
  }

  let idleClipPath: string | undefined;
  const clips: CharacterClipEntry[] = [];
  if (candidate.clipsFile) {
    const clipsDir = path.join(charRoot, "clips");
    const idleDest = path.join(clipsDir, "idle.glb");
    try {
      const clipsBuf = await fetchBuffer(
        `${STUDIO_ASSETS_BASE}/${version}/data/${candidate.clipsFile}`
      );
      const clipsList = JSON.parse(clipsBuf.toString("utf8")) as WarfarinClipMeta[];
      const valid = clipsList.filter(
        (c): c is WarfarinClipMeta & { file: string; name: string } =>
          Boolean(c.file && c.name)
      );
      const selected = selectCategorizedClips(valid, {
        maxPerCategory: clipOptions?.maxPerCategory ?? 2,
        includeAll: clipOptions?.includeAll ?? false,
      });

      if (selected.length > 0) {
        await fsp.mkdir(clipsDir, { recursive: true });
      }
      for (const sel of selected) {
        const filename = sel.isPrimaryIdle ? "idle.glb" : `${sel.slug}.glb`;
        const dest = path.join(clipsDir, filename);
        if (force || !fs.existsSync(dest)) {
          try {
            const clipBuf = await fetchBuffer(
              `${STUDIO_ASSETS_BASE}/${version}/clips/${sel.item.file}`
            );
            await fsp.writeFile(dest, clipBuf);
          } catch (err) {
            console.warn(
              `  [warn] Could not download clip ${sel.item.name}: ${(err as Error).message}`
            );
          }
        }
        if (fs.existsSync(dest)) {
          const relPath = path.posix.join("originals", "ake", candidate.slug, "clips", filename);
          if (sel.isPrimaryIdle) {
            idleClipPath = relPath;
          }
          clips.push({
            id: `ake:${candidate.slug}/${sel.slug}`,
            name: formatClipDisplayName(sel.item.name, sel.category),
            category: sel.category,
            path: relPath,
            format: "glb",
            ...(typeof sel.item.loop === "boolean" ? { loop: sel.item.loop } : {}),
            ...(typeof sel.item.duration === "number"
              ? { durationSec: Number(sel.item.duration.toFixed(3)) }
              : {}),
            sourceGame: "ake",
          });
        }
      }
    } catch (err) {
      console.warn(`  [warn] Could not fetch clips list: ${(err as Error).message}`);
      if (fs.existsSync(idleDest)) {
        idleClipPath = path.posix.join("originals", "ake", candidate.slug, "clips", "idle.glb");
      }
    }
  }

  const meta: CharacterCatalogEntry = {
    id: `ake:${candidate.slug}`,
    upstreamId: 0,
    game: "ake",
    slug: candidate.slug,
    name: candidate.name,
    isSkin: false,
    element: candidate.element,
    weaponType: candidate.weaponType,
    gender: candidate.gender,
    rarity: candidate.rarity,
    format: "glb",
    modelPath: path.posix.join("originals", "ake", candidate.slug, "model", glbFilename),
    ...(portraitPath ? { portraitPath } : {}),
    ...(faceRigPath ? { faceRigPath } : {}),
    ...(idleClipPath ? { idleClipPath } : {}),
    ...(clips.length > 0 ? { clips } : {}),
    auxTextures: [],
    source: {
      repo: "studio.warfarin.wiki",
      directory: candidate.key,
      pulledAt: new Date().toISOString(),
    },
  };

  await fsp.writeFile(
    path.join(charRoot, "meta.json"),
    JSON.stringify(meta, null, 2) + "\n",
    "utf8"
  );

  console.log(
    `  Done: ${glbFilename} (${extTextures.length} texture buffer(s), ${downloadedTex} downloaded, ${clips.length} clip(s)).`
  );
}

function printHelp(): void {
  console.log(`Usage:
  npm run pull:ake -- --list [filter]
  npm run pull:ake -- --starter
  npm run pull:ake -- "Ardelia" "Endministrator" [--force]
  npm run pull:ake -- --reindex

Options:
  --starter           Pull starter operator(s) (${STARTER_QUERIES.join(", ")})
  --list              List available Arknights: Endfield operators
  --version <hash>    Override Warfarin Studio 32-char version hash
  --all-clips         Download all categorized clips instead of capped per category
  --max-clips <n>     Max clips per category (default: 2)
  --force             Re-download existing .glb and texture buffers
  --reindex           Rebuild assets/catalog.json offline
  --help              Show this help text`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const assetsRoot = resolveAssetsRoot();
  let listMode = false;
  let useStarter = false;
  let force = false;
  let reindexOnly = false;
  let allClips = false;
  let maxClips = 2;
  let explicitVersion: string | null = null;
  const positional: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--help" || arg === "-h") {
      printHelp();
      return;
    } else if (arg === "--list") {
      listMode = true;
    } else if (arg === "--starter") {
      useStarter = true;
    } else if (arg === "--force") {
      force = true;
    } else if (arg === "--all-clips") {
      allClips = true;
    } else if (arg === "--max-clips" && args[i + 1]) {
      const parsed = parseInt(args[++i], 10);
      if (Number.isFinite(parsed) && parsed > 0) maxClips = parsed;
    } else if (arg === "--reindex") {
      reindexOnly = true;
    } else if (arg === "--version" && args[i + 1]) {
      explicitVersion = args[++i];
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

  const version = explicitVersion ?? (await discoverStudioVersion());
  const catalogRaw = await fetchBuffer(
    `${STUDIO_ASSETS_BASE}/${version}/data/catalog-v8.json`
  );
  const catalogJson = JSON.parse(catalogRaw.toString("utf8")) as WarfarinCatalog;
  const candidates = extractAkeCandidates(catalogJson);

  if (listMode) {
    const filter = positional.join(" ").trim().toLowerCase();
    const rows = filter
      ? candidates.filter(
          (c) =>
            c.name.toLowerCase().includes(filter) ||
            c.slug.includes(filter) ||
            c.key.toLowerCase().includes(filter)
        )
      : candidates;
    for (const row of rows) {
      console.log(
        `${row.name.padEnd(22)} slug=${row.slug.padEnd(24)} key=${row.key} (${row.element}/${row.weaponType})`
      );
    }
    console.log(`\nTotal: ${rows.length} AKE operators (version ${version})`);
    return;
  }

  const queries = [...positional];
  if (useStarter) {
    for (const q of STARTER_QUERIES) {
      if (!queries.includes(q)) queries.push(q);
    }
  }
  if (queries.length === 0) {
    printHelp();
    process.exitCode = 1;
    return;
  }

  const targets: AkeCharacterCandidate[] = [];
  for (const rawQuery of queries) {
    const q = rawQuery.trim().toLowerCase();
    const match =
      candidates.find(
        (c) =>
          c.name.toLowerCase() === q ||
          c.slug === q ||
          c.key.toLowerCase() === q ||
          `ake:${c.slug}` === q
      ) ??
      candidates.find(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          c.slug.includes(q) ||
          c.key.toLowerCase().includes(q)
      );
    if (!match) {
      throw new Error(`No AKE operator matched "${rawQuery}". Run --list to inspect.`);
    }
    if (!targets.some((t) => t.key === match.key)) {
      targets.push(match);
    }
  }

  for (const target of targets) {
    await pullAkeCandidate(target, version, assetsRoot, force, {
      maxPerCategory: maxClips,
      includeAll: allClips,
    });
  }

  const rebuilt = await rebuildCatalog(assetsRoot);
  console.log(
    `\nUpdated ${path.join(assetsRoot, "catalog.json")} (${rebuilt.characters.length} total entries).`
  );
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main().catch((err) => {
    console.error(`\n[error] ${(err as Error).message}`);
    process.exitCode = 1;
  });
}
