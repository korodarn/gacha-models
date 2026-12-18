import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  BUILTIN_ANIMATION_CLIPS,
  type BridgeAuxTextureEntry,
  type BridgeAuxTextureSlot,
  type BridgeCatalogEntry,
  type CharacterVariantInfo,
  type MotionClipInfo,
} from "./protocol.js";

export interface AssetCatalogFile {
  schemaVersion: number;
  generatedAt?: string;
  characters: BridgeCatalogEntry[];
}

interface RawVariantJson {
  name?: string;
  parent_id?: string;
  parentId?: string;
  request_id?: string;
  requestId?: string;
  created_at?: string;
  createdAt?: string;
  status?: string;
  notes?: string;
  modelPath?: string;
  model_path?: string;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const IMAGE_EXTS = new Set([".png", ".tga", ".bmp", ".jpg", ".jpeg", ".webp"]);
const MODEL_EXTS = new Set([".pmx", ".bpmx", ".glb", ".gltf"]);

export function resolveAssetsRoot(explicitRoot?: string): string {
  const fromArg = explicitRoot?.trim();
  if (fromArg) return path.resolve(fromArg);

  const fromEnv = process.env.GACHA_ASSETS_ROOT?.trim();
  if (fromEnv) return path.resolve(fromEnv);

  // From packages/mcp-server/dist -> repo root is 3 levels up
  const repoRoot = path.resolve(__dirname, "..", "..", "..");
  const repoAssets = path.join(repoRoot, "assets");
  if (fs.existsSync(repoAssets)) {
    return repoAssets;
  }

  return path.resolve(process.cwd(), "assets");
}

function toPosix(relPath: string): string {
  return relPath.split(path.sep).join("/");
}

function classifyAuxSlot(filename: string): BridgeAuxTextureSlot {
  const stem = path.parse(filename).name.toLowerCase();
  if (stem.endsWith("_n") || stem.endsWith("_normal")) return "normal";
  if (stem.endsWith("_id")) return "id";
  if (stem.endsWith("_hm")) return "hairMask";
  if (stem.endsWith("_het")) return "het";
  if (stem.endsWith("_ld") || stem.endsWith("_ld2")) return "lightDetail";
  if (stem.endsWith("_skin") || stem === "toon_skin" || stem === "spa_skin") {
    return "skinLut";
  }
  return "other";
}

async function listFilesRecursive(dir: string): Promise<string[]> {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  const queue: string[] = [dir];

  while (queue.length > 0) {
    const current = queue.shift()!;
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        queue.push(fullPath);
      } else if (entry.isFile()) {
        results.push(fullPath);
      }
    }
  }
  return results;
}

export async function readCatalog(assetsRoot: string): Promise<AssetCatalogFile> {
  const catalogPath = path.join(assetsRoot, "catalog.json");
  try {
    const raw = await fsp.readFile(catalogPath, "utf8");
    const parsed = JSON.parse(raw) as Partial<AssetCatalogFile>;
    return {
      schemaVersion: parsed.schemaVersion ?? 1,
      generatedAt: parsed.generatedAt,
      characters: Array.isArray(parsed.characters) ? parsed.characters : [],
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      return { schemaVersion: 1, characters: [] };
    }
    throw new Error(
      `Failed to read catalog at ${catalogPath}: ${(err as Error).message}`
    );
  }
}

export function findCharacterInCatalog(
  catalog: AssetCatalogFile,
  query: string
): BridgeCatalogEntry | null {
  const q = query.trim();
  if (!q) return null;
  const qLower = q.toLowerCase();

  return (
    catalog.characters.find((c) => c.id === q) ??
    catalog.characters.find((c) => c.slug === q) ??
    catalog.characters.find((c) => c.id.toLowerCase() === qLower) ??
    catalog.characters.find((c) => c.slug.toLowerCase() === qLower) ??
    catalog.characters.find((c) => c.name.toLowerCase() === qLower) ??
    null
  );
}

export async function listVariantsForCharacter(
  assetsRoot: string,
  catalog: AssetCatalogFile,
  character: BridgeCatalogEntry
): Promise<CharacterVariantInfo[]> {
  const results: CharacterVariantInfo[] = [];

  // 1. Official skins in catalog.json belonging to the same character
  const baseNameLower = (character.baseCharacterName ?? character.name).toLowerCase();
  for (const candidate of catalog.characters) {
    if (candidate.id === character.id) continue;
    if (candidate.game !== character.game || !candidate.isSkin) continue;
    const candidateBase = candidate.baseCharacterName?.toLowerCase();
    if (candidateBase === baseNameLower) {
      results.push({
        variantId: candidate.id,
        kind: "skin",
        characterId: character.id,
        name: `${candidate.name} (${candidate.slug})`,
        status: "approved",
        modelPath: candidate.modelPath,
        format: candidate.format,
        catalogEntryId: candidate.id,
      });
    }
  }

  // 2. Derived variants on disk under $GACHA_ASSETS_ROOT/variants/<game>/<slug>/<variant_id>/
  const variantsDir = path.join(
    assetsRoot,
    "variants",
    character.game,
    character.slug
  );
  if (!fs.existsSync(variantsDir)) {
    return results;
  }

  let dirEntries: fs.Dirent[];
  try {
    dirEntries = await fsp.readdir(variantsDir, { withFileTypes: true });
  } catch {
    return results;
  }

  for (const dirEntry of dirEntries) {
    if (!dirEntry.isDirectory()) continue;
    const variantId = dirEntry.name;
    const variantRoot = path.join(variantsDir, variantId);
    const variantJsonPath = path.join(variantRoot, "variant.json");

    let meta: RawVariantJson = {};
    if (fs.existsSync(variantJsonPath)) {
      try {
        meta = JSON.parse(
          await fsp.readFile(variantJsonPath, "utf8")
        ) as RawVariantJson;
      } catch {
        meta = {};
      }
    }

    const modelDir = path.join(variantRoot, "model");
    const explicitRel = meta.modelPath ?? meta.model_path;
    let resolvedModelFile: string | null = null;

    if (explicitRel) {
      const candidateFromRoot = path.resolve(assetsRoot, explicitRel);
      const candidateFromVariant = path.resolve(variantRoot, explicitRel);
      if (fs.existsSync(candidateFromRoot)) {
        resolvedModelFile = candidateFromRoot;
      } else if (fs.existsSync(candidateFromVariant)) {
        resolvedModelFile = candidateFromVariant;
      }
    }

    if (!resolvedModelFile && fs.existsSync(modelDir)) {
      const files = await listFilesRecursive(modelDir);
      // Prefer shallowest model file first
      files.sort((a, b) => a.split(path.sep).length - b.split(path.sep).length);
      resolvedModelFile =
        files.find((f) => MODEL_EXTS.has(path.extname(f).toLowerCase())) ?? null;
    }

    if (!resolvedModelFile) continue;

    const ext = path.extname(resolvedModelFile).toLowerCase();
    const format: "pmx" | "bpmx" | "glb" | "gltf" =
      ext === ".bpmx"
        ? "bpmx"
        : ext === ".glb"
          ? "glb"
          : ext === ".gltf"
            ? "gltf"
            : "pmx";

    results.push({
      variantId,
      kind: "variant",
      characterId: character.id,
      name: meta.name ?? variantId,
      status: meta.status ?? "approved",
      modelPath: toPosix(path.relative(assetsRoot, resolvedModelFile)),
      format,
      parentId: meta.parent_id ?? meta.parentId ?? character.id,
      requestId: meta.request_id ?? meta.requestId,
      createdAt: meta.created_at ?? meta.createdAt,
      notes: meta.notes,
    });
  }

  return results;
}

export async function resolveCharacterAndVariant(
  assetsRoot: string,
  characterQuery: string,
  variantId?: string
): Promise<{
  character: BridgeCatalogEntry;
  variantId: string | null;
  entry: BridgeCatalogEntry;
}> {
  const catalog = await readCatalog(assetsRoot);
  const character = findCharacterInCatalog(catalog, characterQuery);
  if (!character) {
    const available = catalog.characters.map((c) => c.id).join(", ");
    throw new Error(
      `Character "${characterQuery}" not found in catalog. Available: ${available || "(none)"}`
    );
  }

  const trimmedVariant = variantId?.trim();
  if (
    !trimmedVariant ||
    trimmedVariant === "original" ||
    trimmedVariant === character.id
  ) {
    return { character, variantId: null, entry: character };
  }

  const variants = await listVariantsForCharacter(assetsRoot, catalog, character);
  const matched = variants.find(
    (v) =>
      v.variantId === trimmedVariant ||
      v.catalogEntryId === trimmedVariant ||
      v.variantId.toLowerCase() === trimmedVariant.toLowerCase()
  );

  if (!matched) {
    const avail = variants.map((v) => v.variantId).join(", ");
    throw new Error(
      `Variant "${trimmedVariant}" not found for ${character.id}. Available: ${avail || "(none)"}`
    );
  }

  if (matched.kind === "skin" && matched.catalogEntryId) {
    const skinEntry = findCharacterInCatalog(catalog, matched.catalogEntryId);
    if (skinEntry) {
      return {
        character,
        variantId: matched.variantId,
        entry: skinEntry,
      };
    }
  }

  // Build derived catalog entry for filesystem variant under variants/<game>/<slug>/<variant_id>/
  const modelAbsPath = path.resolve(assetsRoot, matched.modelPath);
  const modelDir = path.dirname(modelAbsPath);
  const auxFiles = await listFilesRecursive(modelDir);
  const auxTextures: BridgeAuxTextureEntry[] = [];

  for (const filePath of auxFiles) {
    const ext = path.extname(filePath).toLowerCase();
    if (!IMAGE_EXTS.has(ext)) continue;
    const rel = toPosix(path.relative(modelDir, filePath));
    const slot = classifyAuxSlot(path.basename(filePath));
    if (slot !== "other" || rel.includes("/")) {
      auxTextures.push({
        slot,
        relativePath: rel,
        filename: path.basename(filePath),
      });
    }
  }

  const variantEntry: BridgeCatalogEntry = {
    ...character,
    name: `${character.name} [${matched.name}]`,
    format: matched.format,
    modelPath: matched.modelPath,
    auxTextures,
  };

  return {
    character,
    variantId: matched.variantId,
    entry: variantEntry,
  };
}

export async function listMotionClips(
  assetsRoot: string,
  character?: BridgeCatalogEntry | null
): Promise<MotionClipInfo[]> {
  const motionsRoot = path.join(assetsRoot, "motions");
  const scanDirs: Array<{ dir: string; scope: "shared" | "character" }> = [];
  if (fs.existsSync(motionsRoot)) {
    scanDirs.push({ dir: path.join(motionsRoot, "shared"), scope: "shared" });
    if (character) {
      scanDirs.push({
        dir: path.join(motionsRoot, character.game, character.slug),
        scope: "character",
      });
    } else {
      try {
        const topEntries = await fsp.readdir(motionsRoot, { withFileTypes: true });
        for (const entry of topEntries) {
          if (!entry.isDirectory() || entry.name === "shared") continue;
          scanDirs.push({
            dir: path.join(motionsRoot, entry.name),
            scope: "character",
          });
        }
      } catch {
        // Ignore read failures
      }
    }
  }

  const clips: MotionClipInfo[] = [];
  const seen = new Set<string>();

  for (const { dir, scope } of scanDirs) {
    const files = await listFilesRecursive(dir);
    files.sort();
    for (const filePath of files) {
      const ext = path.extname(filePath).toLowerCase();
      if (ext !== ".vmd" && ext !== ".bvmd" && ext !== ".glb") continue;

      const relToAssets = toPosix(path.relative(assetsRoot, filePath));
      if (seen.has(relToAssets)) continue;
      seen.add(relToAssets);

      const relToMotions = toPosix(path.relative(motionsRoot, filePath));
      let sizeBytes = 0;
      try {
        sizeBytes = (await fsp.stat(filePath)).size;
      } catch {
        sizeBytes = 0;
      }

      clips.push({
        clipId: relToMotions,
        name: path.parse(filePath).name,
        format: ext === ".bvmd" ? "bvmd" : ext === ".glb" ? "glb" : "vmd",
        scope,
        relativePath: relToAssets,
        sizeBytes,
      });
    }
  }

  // Also include categorized .glb clips from originals/<game>/<slug>/clips/
  const catalog = await readCatalog(assetsRoot);
  const targetChars = character ? [character] : catalog.characters;
  for (const ch of targetChars) {
    const metaClips = Array.isArray(ch.clips) ? ch.clips : [];
    const byPath = new Map(metaClips.map((c) => [c.path, c]));
    const clipsDir = path.join(assetsRoot, "originals", ch.game, ch.slug, "clips");
    const files = await listFilesRecursive(clipsDir);
    files.sort();
    for (const filePath of files) {
      const ext = path.extname(filePath).toLowerCase();
      if (ext !== ".glb" && ext !== ".vmd" && ext !== ".bvmd") continue;
      const relToAssets = toPosix(path.relative(assetsRoot, filePath));
      if (seen.has(relToAssets)) continue;
      seen.add(relToAssets);

      const meta = byPath.get(relToAssets);
      let sizeBytes = 0;
      try {
        sizeBytes = (await fsp.stat(filePath)).size;
      } catch {
        sizeBytes = 0;
      }
      const stem = path.parse(filePath).name;
      clips.push({
        clipId: meta?.id ?? `${ch.id}/${stem}`,
        name: meta?.name ?? stem,
        format: (meta?.format ?? ext.slice(1)) as "vmd" | "bvmd" | "glb",
        scope: "character",
        relativePath: relToAssets,
        sizeBytes,
        ...(meta?.category ? { category: meta.category } : {}),
        characterId: ch.id,
        sourceGame: meta?.sourceGame ?? ch.game,
      });
    }
  }

  return clips;
}

export async function resolveAnimationClip(
  assetsRoot: string,
  clipId: string,
  activeCharacter?: BridgeCatalogEntry | null
): Promise<
  | { kind: "builtin"; clipId: string }
  | { kind: "motion_file"; clip: MotionClipInfo }
> {
  const trimmed = clipId.trim();
  const lower = trimmed.toLowerCase();

  if (lower === "wave") {
    return { kind: "builtin", clipId: "wave_r" };
  }

  const builtin = BUILTIN_ANIMATION_CLIPS.find((c) => c.id === lower);
  if (builtin) {
    return { kind: "builtin", clipId: builtin.id };
  }

  const scopedClips = await listMotionClips(assetsRoot, activeCharacter);
  const allClips =
    activeCharacter !== undefined && activeCharacter !== null
      ? await listMotionClips(assetsRoot, null)
      : scopedClips;

  const pool = [...scopedClips];
  for (const c of allClips) {
    if (!pool.some((p) => p.relativePath === c.relativePath)) {
      pool.push(c);
    }
  }

  const match =
    pool.find((c) => c.clipId === trimmed) ??
    pool.find((c) => c.relativePath === trimmed) ??
    pool.find((c) => c.clipId.toLowerCase() === lower) ??
    pool.find((c) => path.posix.basename(c.clipId).toLowerCase() === lower) ??
    pool.find((c) => c.name.toLowerCase() === lower);

  if (match) {
    return { kind: "motion_file", clip: match };
  }

  const builtinIds = BUILTIN_ANIMATION_CLIPS.map((c) => c.id).join(", ");
  const motionIds = pool.map((c) => c.clipId).join(", ");
  throw new Error(
    `Animation clip "${clipId}" not found. Built-in clips: ${builtinIds}. Motion files: ${motionIds || "(none in assets/motions)"}.`
  );
}
