import { spawnSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

import type { CharacterClipEntry } from "../src/types/catalog.ts";
import {
  DEFAULT_MONGIL_GAME_DIR,
  importMongilModel,
  resolveMongilGameDir,
} from "./extract-mongil.ts";
import {
  formatClipDisplayName,
  selectCategorizedClips,
} from "./lib/clipClassifier.ts";
import {
  rebuildCatalog,
  resolveAssetsRoot,
  slugify,
} from "./lib/pull-phoshco.ts";
import { convertPsaToGlb, type PsaRestPoseNode } from "./lib/psaToGlb.ts";

export interface MongilCharacterManifest {
  name: string;
  slug: string;
  isSkin: boolean;
  baseCharacterName?: string;
  meshAsset: string;
  faceMeshAsset?: string;
  altMeshAssets: string[];
  idleAnimAssets: string[];
  animAssets: string[];
  textureAssets: string[];
  portraitAsset?: string;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");
const LOCAL_UMODEL_DIR = path.join(PROJECT_ROOT, "tools", "umodel");
const STARTER_NAMES = ["Mina", "Cloud"];
const PAK_EXTS = new Set([".pak", ".ucas", ".utoc"]);

function findLocalUmodel(): string | null {
  const candidates = [
    "umodel_materials_ue5.exe",
    "umodel_materials.exe",
    "umodel",
    "umodel_64",
    "umodel_64.exe",
    "umodel.exe",
  ];
  for (const name of candidates) {
    const fullPath = path.join(LOCAL_UMODEL_DIR, name);
    if (fs.existsSync(fullPath)) {
      return fullPath;
    }
  }
  return null;
}

function loadLocalAesKey(): string | undefined {
  const envKey = process.env.MONGIL_AES_KEY?.trim();
  if (envKey) return envKey;
  const aesFile = path.join(LOCAL_UMODEL_DIR, "mongil.aes");
  if (fs.existsSync(aesFile)) {
    const raw = fs.readFileSync(aesFile, "utf8").trim();
    if (raw) return raw;
  }
  return undefined;
}

function findExecutable(names: readonly string[]): string | null {
  const pathEnv = process.env.PATH ?? "";
  for (const name of names) {
    for (const dir of pathEnv.split(path.delimiter)) {
      if (!dir) continue;
      const candidate = path.join(dir, name);
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {
        // Not in this PATH entry
      }
    }
  }
  return null;
}

function detectSkinMeta(dirName: string): {
  isSkin: boolean;
  baseCharacterName?: string;
} {
  const summerMatch = dirName.match(/^([A-Za-z0-9]+)(Summer|Winter|Swim|Dress|Alt)$/i);
  if (summerMatch) {
    return { isSkin: true, baseCharacterName: summerMatch[1] };
  }
  const underscoreMatch = dirName.match(/^([A-Za-z0-9]+)_([A-Za-z0-9]+)$/);
  if (underscoreMatch) {
    return { isSkin: true, baseCharacterName: underscoreMatch[1] };
  }
  return { isSkin: false };
}

/**
 * Streams Manifest_UFSFiles_Win64.txt and extracts structured playable character
 * manifests from BigCat/Content/BigCat/Character/PC/<Name>/.
 */
export async function discoverMongilCharacters(
  manifestPath: string
): Promise<MongilCharacterManifest[]> {
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Manifest not found: ${manifestPath}`);
  }

  interface MutableChar {
    name: string;
    meshAsset: string | null;
    faceMeshAsset?: string;
    altMeshAssets: string[];
    idleAnimAssets: string[];
    animAssets: string[];
    textureAssets: string[];
    portraitAsset?: string;
  }

  const byName = new Map<string, MutableChar>();
  const portraitsByLower = new Map<string, string>();

  const stream = fs.createReadStream(manifestPath, { encoding: "utf8" });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

  for await (const rawLine of rl) {
    const tabIdx = rawLine.indexOf("\t");
    const assetPath = (tabIdx >= 0 ? rawLine.slice(0, tabIdx) : rawLine).trim();
    if (!assetPath.endsWith(".uasset")) continue;

    // 1. Portrait textures under UI/Texture/Character/Img_CharacterIllust_<Name>.uasset
    const portraitMatch = assetPath.match(
      /^BigCat\/Content\/BigCat\/UI\/Texture\/Character\/Img_CharacterIllust_([^/]+)\.uasset$/i
    );
    if (portraitMatch) {
      portraitsByLower.set(portraitMatch[1].toLowerCase(), assetPath);
      continue;
    }

    // 2. Playable character folder under BigCat/Content/BigCat/Character/PC/<Name>/
    const pcMatch = assetPath.match(
      /^BigCat\/Content\/BigCat\/Character\/PC\/([^/]+)\/(.+)\.uasset$/
    );
    if (!pcMatch) continue;

    const charName = pcMatch[1];
    const relNoExt = pcMatch[2];
    let rec = byName.get(charName);
    if (!rec) {
      rec = {
        name: charName,
        meshAsset: null,
        altMeshAssets: [],
        idleAnimAssets: [],
        animAssets: [],
        textureAssets: [],
      };
      byName.set(charName, rec);
    }

    // Root-level mesh assets (e.g. Mina.uasset, MinaBlack.uasset)
    if (!relNoExt.includes("/")) {
      if (relNoExt.toLowerCase() === charName.toLowerCase()) {
        rec.meshAsset = assetPath;
      } else if (
        relNoExt.toLowerCase().startsWith(charName.toLowerCase()) &&
        !/_(?:MI|BP|B|N|ARM|Mask|SRMask|Skeleton|PhysicsAsset|AnimBP)$/i.test(relNoExt) &&
        !relNoExt.includes("_")
      ) {
        rec.altMeshAssets.push(assetPath);
      } else if (/_(?:B|N|ARM|Mask|SRMask)$/i.test(relNoExt)) {
        rec.textureAssets.push(assetPath);
      }
      continue;
    }

    if (/^Animation\/Sequence\/[^/]+$/i.test(relNoExt)) {
      if (
        !/(?:_Face|_Facial|_Cam|_Weapon|_Montage|_Add)$/i.test(relNoExt) &&
        !/_(?:Start|End)_/i.test(relNoExt)
      ) {
        rec.animAssets.push(assetPath);
      }
      if (/(?:_N_Idle|_A_Idle|_Idle)$/i.test(relNoExt)) {
        rec.idleAnimAssets.push(assetPath);
      }
    } else if (/^Face\/[^/]+_Face$/i.test(relNoExt)) {
      rec.faceMeshAsset = assetPath;
    } else if (/^Face\/.*_(?:B|N|ARM|Mask|SRMask)$/i.test(relNoExt)) {
      rec.textureAssets.push(assetPath);
    }
  }

  const results: MongilCharacterManifest[] = [];
  for (const rec of byName.values()) {
    const meshAsset =
      rec.meshAsset ??
      `BigCat/Content/BigCat/Character/PC/${rec.name}/${rec.name}.uasset`;
    const skinMeta = detectSkinMeta(rec.name);
    const portraitAsset =
      portraitsByLower.get(rec.name.toLowerCase()) ??
      (skinMeta.baseCharacterName
        ? portraitsByLower.get(skinMeta.baseCharacterName.toLowerCase())
        : undefined);

    rec.altMeshAssets.sort();
    rec.idleAnimAssets.sort();
    rec.animAssets.sort();
    rec.textureAssets.sort();

    results.push({
      name: rec.name,
      slug: slugify(rec.name),
      isSkin: skinMeta.isSkin,
      ...(skinMeta.baseCharacterName
        ? { baseCharacterName: skinMeta.baseCharacterName }
        : {}),
      meshAsset,
      ...(rec.faceMeshAsset ? { faceMeshAsset: rec.faceMeshAsset } : {}),
      altMeshAssets: rec.altMeshAssets,
      idleAnimAssets: rec.idleAnimAssets,
      animAssets: rec.animAssets,
      textureAssets: rec.textureAssets,
      ...(portraitAsset ? { portraitAsset } : {}),
    });
  }

  results.sort((a, b) => a.name.localeCompare(b.name));
  return results;
}

/**
 * Collects all .pak/.ucas/.utoc archive files across both BigCat/Content/Paks
 * and BigCat/Saved/PersistentDownloadDir/M2/pakchunk*.
 */
export async function collectMongilPakFiles(gameDir: string): Promise<string[]> {
  const roots = [
    path.join(gameDir, "BigCat", "Content", "Paks"),
    path.join(gameDir, "BigCat", "Saved", "PersistentDownloadDir", "M2"),
  ];

  const found: string[] = [];
  const queue = roots.filter((r) => fs.existsSync(r));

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
        if (PAK_EXTS.has(path.extname(entry.name).toLowerCase())) {
          found.push(fullPath);
        }
      }
    }
  }

  found.sort();
  return found;
}

async function createMergedPakDir(pakFiles: readonly string[]): Promise<string> {
  const mergedDir = await fsp.mkdtemp(path.join(os.tmpdir(), "mongil-paks-"));
  const seen = new Set<string>();
  for (const file of pakFiles) {
    const baseName = path.basename(file);
    if (seen.has(baseName)) continue;
    seen.add(baseName);
    await fsp.symlink(file, path.join(mergedDir, baseName));
  }
  return mergedDir;
}

function toUnrealPackagePath(uassetPath: string): string {
  // BigCat/Content/BigCat/Character/PC/Mina/Mina.uasset -> BigCat/Character/PC/Mina/Mina
  return uassetPath
    .replace(/^BigCat\/Content\//i, "")
    .replace(/\.uasset$/i, "");
}

function toWinePath(linuxPath: string): string {
  const res = spawnSync("winepath", ["-w", linuxPath], { encoding: "utf8" });
  if (res.status === 0 && res.stdout.trim()) {
    return res.stdout.trim();
  }
  return `Z:${linuxPath.replace(/\//g, "\\")}`;
}

function runUmodel(options: {
  umodelBin: string;
  paksDir: string;
  ueVersion: string;
  aesKey?: string;
  asGltf?: boolean;
  extraArgs?: readonly string[];
  packages: readonly string[];
  outDir: string;
}): void {
  const isExe = options.umodelBin.toLowerCase().endsWith(".exe");
  const effectivePaksDir = isExe ? toWinePath(options.paksDir) : options.paksDir;
  const effectiveOutDir = isExe ? toWinePath(options.outDir) : options.outDir;

  const pkgArgs = options.packages.map((p) => `-pkg=${p}`);
  const umodelArgs = [
    `-path=${effectivePaksDir}`,
    `-game=${options.ueVersion}`,
    ...(options.aesKey ? [`-aes=${options.aesKey}`] : []),
    "-export",
    ...(options.asGltf !== false ? ["-gltf", "-png"] : []),
    ...(options.extraArgs ?? []),
    `-out=${effectiveOutDir}`,
    ...pkgArgs,
  ];

  let cmd = options.umodelBin;
  let args = umodelArgs;
  if (isExe) {
    const wineBin = findExecutable(["wine"]);
    if (!wineBin) {
      throw new Error(`Windows executable ${options.umodelBin} requires wine on PATH.`);
    }
    cmd = wineBin;
    args = [options.umodelBin, ...umodelArgs];
  }

  console.log(`  Running: ${cmd} ${args.slice(0, 8).join(" ")} ... (${options.packages.length} pkg(s))`);
  const res = spawnSync(cmd, args, { stdio: "inherit" });
  if (res.status !== 0) {
    throw new Error(`umodel exited with status ${res.status ?? "unknown"}`);
  }
}

async function listFilesRecursive(dir: string): Promise<string[]> {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  const queue = [dir];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const entries = await fsp.readdir(cur, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) queue.push(full);
      else if (entry.isFile()) results.push(full);
    }
  }
  return results;
}

function resolveMaterialSlotKey(materialName: string): string {
  const lower = materialName.toLowerCase();
  if (lower.includes("bangshair") || lower.includes("hair")) return "hair";
  if (lower.includes("eyebrow") || lower.includes("eyelash")) return "face";
  if (lower.includes("eye")) return "eye";
  if (lower.includes("face")) return "face";
  if (lower.includes("cloth")) return "cloth";
  if (lower.includes("tights")) return "tights";
  if (lower.includes("tail")) return "tail";
  if (lower.includes("body")) return "body";
  return "";
}

/**
 * Patches UModel's exported .gltf so placeholder neon materials are replaced
 * with the character's exported *_B.png diffuse and *_N.png normal textures.
 */
export async function patchMongilGltfMaterials(
  gltfPath: string,
  searchRootDir: string
): Promise<number> {
  const raw = await fsp.readFile(gltfPath, "utf8");
  const doc = JSON.parse(raw) as {
    materials?: Array<{
      name?: string;
      pbrMetallicRoughness?: {
        baseColorFactor?: number[];
        baseColorTexture?: { index: number };
        metallicFactor?: number;
        roughnessFactor?: number;
      };
      normalTexture?: { index: number };
    }>;
    images?: Array<{ uri: string }>;
    textures?: Array<{ source: number }>;
  };

  const allFiles = await listFilesRecursive(searchRootDir);
  const pngFiles = allFiles.filter((f) => f.toLowerCase().endsWith(".png"));
  if (!doc.materials || pngFiles.length === 0) return 0;

  const gltfDir = path.dirname(gltfPath);
  const images = doc.images ?? [];
  const textures = doc.textures ?? [];
  const uriToTexIndex = new Map<string, number>();

  const ensureTextureIndex = (absPngPath: string): number => {
    const relUri = path.relative(gltfDir, absPngPath).split(path.sep).join("/");
    const existing = uriToTexIndex.get(relUri);
    if (existing !== undefined) return existing;
    const imgIdx = images.length;
    images.push({ uri: relUri });
    const texIdx = textures.length;
    textures.push({ source: imgIdx });
    uriToTexIndex.set(relUri, texIdx);
    return texIdx;
  };

  const findPng = (slot: string, suffix: "_b" | "_n"): string | null => {
    if (!slot) return null;
    const exactEnd = `_${slot}${suffix}.png`;
    const exact = pngFiles.find((f) => path.basename(f).toLowerCase().endsWith(exactEnd));
    if (exact) return exact;
    const loose = pngFiles.find((f) => {
      const bn = path.basename(f).toLowerCase();
      return bn.includes(`_${slot}_`) && bn.endsWith(`${suffix}.png`);
    });
    if (loose) return loose;
    if (slot === "tights") {
      return findPng("body", suffix) ?? findPng("cloth", suffix);
    }
    return null;
  };

  let boundCount = 0;
  for (const mat of doc.materials) {
    const matName = mat.name ?? "";
    if (/shadow_mi/i.test(matName)) continue;

    const slot = resolveMaterialSlotKey(matName);
    const diffusePng = findPng(slot, "_b");
    const normalPng = findPng(slot, "_n");

    mat.pbrMetallicRoughness = mat.pbrMetallicRoughness ?? {};
    if (diffusePng) {
      mat.pbrMetallicRoughness.baseColorFactor = [1, 1, 1, 1];
      mat.pbrMetallicRoughness.metallicFactor = 0;
      mat.pbrMetallicRoughness.roughnessFactor = 0.85;
      mat.pbrMetallicRoughness.baseColorTexture = {
        index: ensureTextureIndex(diffusePng),
      };
      boundCount++;
    }
    if (normalPng) {
      mat.normalTexture = { index: ensureTextureIndex(normalPng) };
    }
  }

  if (boundCount > 0) {
    doc.images = images;
    doc.textures = textures;
    await fsp.writeFile(gltfPath, JSON.stringify(doc, null, 2) + "\n", "utf8");
  }
  return boundCount;
}

function matchMongilCharacters(
  characters: readonly MongilCharacterManifest[],
  queries: readonly string[]
): MongilCharacterManifest[] {
  const matched: MongilCharacterManifest[] = [];
  for (const raw of queries) {
    const q = raw.trim().toLowerCase();
    const qSlug = slugify(raw);
    const hit =
      characters.find(
        (c) =>
          c.name.toLowerCase() === q ||
          c.slug === qSlug ||
          `mongil:${c.slug}` === q
      ) ??
      characters.find(
        (c) => c.name.toLowerCase().includes(q) || c.slug.includes(qSlug)
      );
    if (!hit) {
      throw new Error(
        `No Mongil character matched "${raw}". Run --list to see all ${characters.length} playable characters.`
      );
    }
    if (!matched.some((m) => m.slug === hit.slug)) {
      matched.push(hit);
    }
  }
  return matched;
}

function printHelp(): void {
  console.log(`Usage:
  npm run pull:mongil -- --list [filter]
  npm run pull:mongil -- --info "Mina"
  npm run pull:mongil -- --starter [--umodel <path>] [--ue-ver ue5.4] [--aes <0x...>]
  npm run pull:mongil -- "Mina" "Cloud" [--umodel <path>]
  npm run pull:mongil -- --import <file.glb|dir> --name "Mina" [--element Fire] [--weapon Sword]
  npm run pull:mongil -- --reindex

Options:
  --list              List all playable Mongil: Star Dive characters from Manifest_UFSFiles_Win64.txt
  --info <name>       Show exact mesh, idle anims, textures, and portrait paths for a character
  --starter           Pull starter characters (${STARTER_NAMES.join(", ")})
  --umodel <path>     Path to native umodel or Windows umodel_64.exe (auto-runs via wine)
  --ue-ver <ver>      Unreal version for umodel (default: ue5.4)
  --aes <key>         Optional AES key if required
  --all-clips         Export all categorized animation clips
  --max-clips <n>     Max clips per category (default: 2)
  --import <path>     Import an exported .glb/.gltf (or folder) into assets/originals/mongil/
  --game-dir <dir>    Override STARDIVE install directory (default: ${DEFAULT_MONGIL_GAME_DIR})
  --reindex           Rebuild assets/catalog.json offline
  --help              Show this help text`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const assetsRoot = resolveAssetsRoot();
  let gameDirArg: string | undefined;
  let listMode = false;
  let infoTarget: string | undefined;
  let useStarter = false;
  let reindexOnly = false;
  let importPath: string | undefined;
  let nameArg: string | undefined;
  let elementArg: string | undefined;
  let weaponArg: string | undefined;
  let umodelArg = process.env.UMODEL_BIN?.trim() || undefined;
  let ueVersion = "ue5.4";
  let aesKey: string | undefined = loadLocalAesKey();
  let allClips = false;
  let maxClips = 2;
  const positional: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--help" || arg === "-h") {
      printHelp();
      return;
    } else if (arg === "--list") {
      listMode = true;
    } else if (arg === "--info" && args[i + 1]) {
      infoTarget = args[++i];
    } else if (arg === "--starter") {
      useStarter = true;
    } else if (arg === "--all-clips") {
      allClips = true;
    } else if (arg === "--max-clips" && args[i + 1]) {
      const parsed = parseInt(args[++i], 10);
      if (Number.isFinite(parsed) && parsed > 0) maxClips = parsed;
    } else if (arg === "--reindex") {
      reindexOnly = true;
    } else if (arg === "--game-dir" && args[i + 1]) {
      gameDirArg = args[++i];
    } else if (arg === "--umodel" && args[i + 1]) {
      umodelArg = args[++i];
    } else if (arg === "--ue-ver" && args[i + 1]) {
      ueVersion = args[++i];
    } else if (arg === "--aes" && args[i + 1]) {
      aesKey = args[++i];
    } else if (arg === "--import" && args[i + 1]) {
      importPath = args[++i];
    } else if (arg === "--name" && args[i + 1]) {
      nameArg = args[++i];
    } else if (arg === "--element" && args[i + 1]) {
      elementArg = args[++i];
    } else if (arg === "--weapon" && args[i + 1]) {
      weaponArg = args[++i];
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

  if (importPath) {
    const charName = nameArg?.trim() || path.parse(path.resolve(importPath)).name;
    const entry = await importMongilModel({
      sourcePath: importPath,
      name: charName,
      element: elementArg,
      weaponType: weaponArg,
      assetsRoot,
    });
    console.log(`Imported ${entry.id} -> ${entry.modelPath}`);
    return;
  }

  const gameDir = resolveMongilGameDir(gameDirArg);
  const manifestPath = path.join(gameDir, "Manifest_UFSFiles_Win64.txt");
  const characters = await discoverMongilCharacters(manifestPath);

  if (listMode) {
    const filter = positional.join(" ").trim().toLowerCase();
    const rows = filter
      ? characters.filter(
          (c) =>
            c.name.toLowerCase().includes(filter) || c.slug.includes(filter)
        )
      : characters;
    for (const row of rows) {
      const kind = row.isSkin ? "SKIN" : "BASE";
      console.log(
        `[${kind}] ${row.name.padEnd(18)} slug=${row.slug.padEnd(18)} tex=${String(row.textureAssets.length).padEnd(3)} idles=${String(row.idleAnimAssets.length).padEnd(2)} portrait=${row.portraitAsset ? "yes" : "no"}`
      );
    }
    const pakFiles = await collectMongilPakFiles(gameDir);
    console.log(
      `\nTotal: ${rows.length} playable characters (${pakFiles.length} pak/ucas/utoc archive files detected)`
    );
    return;
  }

  if (infoTarget) {
    const [target] = matchMongilCharacters(characters, [infoTarget]);
    const pakFiles = await collectMongilPakFiles(gameDir);
    console.log(`Character: ${target.name} (mongil:${target.slug})`);
    console.log(`  Mesh:      ${toUnrealPackagePath(target.meshAsset)}`);
    if (target.altMeshAssets.length > 0) {
      console.log(
        `  Alt Mesh:  ${target.altMeshAssets.map(toUnrealPackagePath).join(", ")}`
      );
    }
    console.log(
      `  Portrait:  ${target.portraitAsset ? toUnrealPackagePath(target.portraitAsset) : "(not found)"}`
    );
    console.log(
      `  Idles (${target.idleAnimAssets.length}): ${target.idleAnimAssets.map((a) => path.posix.basename(a, ".uasset")).join(", ") || "(none)"}`
    );
    console.log(`  Textures:  ${target.textureAssets.length} root textures`);
    console.log(`  Archives:  ${pakFiles.length} files across Paks/ and PersistentDownloadDir/M2/`);
    return;
  }

  const queries = [...positional];
  if (useStarter) {
    for (const s of STARTER_NAMES) {
      if (!queries.includes(s)) queries.push(s);
    }
  }
  if (queries.length === 0) {
    printHelp();
    process.exitCode = 1;
    return;
  }

  const targets = matchMongilCharacters(characters, queries);
  const pakFiles = await collectMongilPakFiles(gameDir);
  if (pakFiles.length === 0) {
    throw new Error(`No .pak/.ucas/.utoc archives found under ${gameDir}`);
  }

  const umodelBin =
    umodelArg ??
    findLocalUmodel() ??
    findExecutable(["umodel", "umodel_64", "umodel_64.exe"]);
  if (!umodelBin) {
    console.log(
      `Matched ${targets.length} Mongil character(s): ${targets.map((t) => t.name).join(", ")}`
    );
    console.log(`Detected ${pakFiles.length} UE5 archive files (Paks/ + PersistentDownloadDir/M2/).`);
    console.log(`\nNo umodel binary found on PATH or UMODEL_BIN.`);
    console.log(`To extract automatically (supports native umodel or Windows umodel_64.exe via wine):`);
    console.log(
      `  npm run pull:mongil -- ${targets.map((t) => `"${t.name}"`).join(" ")} --umodel /path/to/umodel_64.exe`
    );
    console.log(`\nOr export with FModel from these package paths and import:`);
    for (const t of targets) {
      console.log(`  - ${t.name}: ${toUnrealPackagePath(t.meshAsset)}`);
    }
    console.log(
      `  npm run pull:mongil -- --import /path/to/exported-dir --name "${targets[0].name}"`
    );
    process.exitCode = 1;
    return;
  }

  const mergedPaksDir = await createMergedPakDir(pakFiles);
  try {
    for (const target of targets) {
      console.log(`\nPulling Mongil ${target.name} (${toUnrealPackagePath(target.meshAsset)})...`);
      const staging = await fsp.mkdtemp(path.join(os.tmpdir(), "mongil-stage-"));
      try {
        const baseChar =
          target.isSkin && target.baseCharacterName
            ? characters.find(
                (c) =>
                  c.name.toLowerCase() ===
                  target.baseCharacterName?.toLowerCase()
              )
            : undefined;

        const basePkgs = [
          toUnrealPackagePath(target.meshAsset),
          ...target.textureAssets
            .filter((t) => /_(?:B|N)\.uasset$/i.test(t))
            .map(toUnrealPackagePath),
          ...(baseChar
            ? baseChar.textureAssets
                .filter((t) => /_Eye_B\.uasset$/i.test(t))
                .map(toUnrealPackagePath)
            : []),
          ...(target.portraitAsset ? [toUnrealPackagePath(target.portraitAsset)] : []),
        ];

        runUmodel({
          umodelBin,
          paksDir: mergedPaksDir,
          ueVersion,
          aesKey,
          packages: basePkgs,
          outDir: staging,
        });

        // Export modular Face mesh separately so a morph-target bug on a skin's Face
        // can cleanly fall back to -nomorph or the base character's Face mesh.
        const faceCandidates: string[] = [];
        if (target.faceMeshAsset) {
          faceCandidates.push(toUnrealPackagePath(target.faceMeshAsset));
        }
        if (baseChar?.faceMeshAsset) {
          const baseFacePkg = toUnrealPackagePath(baseChar.faceMeshAsset);
          if (!faceCandidates.includes(baseFacePkg)) {
            faceCandidates.push(baseFacePkg);
          }
        }

        for (const facePkg of faceCandidates) {
          let ok = false;
          for (const extraArgs of [[] as string[], ["-nomorph"]]) {
            try {
              runUmodel({
                umodelBin,
                paksDir: mergedPaksDir,
                ueVersion,
                aesKey,
                extraArgs,
                packages: [facePkg],
                outDir: staging,
              });
              ok = true;
              break;
            } catch {
              // Retry with -nomorph or next candidate
            }
          }
          if (ok) break;
        }

        const stagedFiles = await listFilesRecursive(staging);
        const gltfFiles = stagedFiles.filter((f) => f.toLowerCase().endsWith(".gltf"));
        let boundTextures = 0;
        for (const gltfFile of gltfFiles) {
          boundTextures += await patchMongilGltfMaterials(gltfFile, staging);
        }

        const faceGltfAbs = gltfFiles.find((f) => /_face\.gltf$/i.test(f));
        const faceMeshRelPath = faceGltfAbs
          ? path.relative(staging, faceGltfAbs).split(path.sep).join("/")
          : undefined;

        let portraitRel: string | undefined;
        const portraitSrc = stagedFiles.find((f) =>
          /img_characterillust_.*\.png$/i.test(path.basename(f))
        );
        if (portraitSrc) {
          const charRoot = path.join(assetsRoot, "originals", "mongil", target.slug);
          await fsp.mkdir(charRoot, { recursive: true });
          await fsp.copyFile(portraitSrc, path.join(charRoot, "portrait.png"));
          portraitRel = path.posix.join("originals", "mongil", target.slug, "portrait.png");
        }

        // Build rest-pose hierarchy map from the exported body .gltf for PSA -> GLB
        const restPoseByName = new Map<string, PsaRestPoseNode>();
        const bodyGltfAbs = gltfFiles.find((f) => !/_face\.gltf$/i.test(f));
        if (bodyGltfAbs) {
          try {
            const doc = JSON.parse(await fsp.readFile(bodyGltfAbs, "utf8")) as {
              nodes?: Array<{
                name?: string;
                children?: number[];
                translation?: [number, number, number];
                rotation?: [number, number, number, number];
              }>;
            };
            const nodesList = doc.nodes ?? [];
            const parentOfIdx = new Map<number, number>();
            nodesList.forEach((n, pIdx) => {
              for (const childIdx of n.children ?? []) {
                parentOfIdx.set(childIdx, pIdx);
              }
            });
            nodesList.forEach((n, idx) => {
              if (!n.name) return;
              const pIdx = parentOfIdx.get(idx);
              const parentName = pIdx !== undefined ? nodesList[pIdx]?.name : undefined;
              restPoseByName.set(n.name, {
                ...(parentName ? { parentName } : {}),
                ...(n.translation ? { translation: n.translation } : {}),
                ...(n.rotation ? { rotation: n.rotation } : {}),
              });
            });
          } catch {
            // Fall back to PSA frame-0 rest pose
          }
        }

        // Export and convert categorized AnimSequences (.psa -> clips/*.glb)
        let idleClipPath: string | undefined;
        const clips: CharacterClipEntry[] = [];
        const animPool =
          target.animAssets.length > 0
            ? target.animAssets
            : baseChar?.animAssets ?? [];
        const animCandidates = animPool.map((assetPath) => {
          const stem = path.posix.basename(assetPath, ".uasset");
          return {
            name: stem,
            assetPath,
            loop: /idle|walk|run/i.test(stem),
          };
        });
        const selectedAnims = selectCategorizedClips(animCandidates, {
          maxPerCategory: maxClips,
          includeAll: allClips,
        });

        if (selectedAnims.length > 0) {
          const animStage = await fsp.mkdtemp(path.join(os.tmpdir(), "mongil-anim-"));
          try {
            const animPkgs = selectedAnims.map((s) =>
              toUnrealPackagePath(s.item.assetPath)
            );
            try {
              runUmodel({
                umodelBin,
                paksDir: mergedPaksDir,
                ueVersion,
                aesKey,
                asGltf: false,
                packages: animPkgs,
                outDir: animStage,
              });
            } catch {
              // Fallback: export one by one so a single failing sequence does not abort others
              for (const pkg of animPkgs) {
                try {
                  runUmodel({
                    umodelBin,
                    paksDir: mergedPaksDir,
                    ueVersion,
                    aesKey,
                    asGltf: false,
                    packages: [pkg],
                    outDir: animStage,
                  });
                } catch {
                  // Skip failing animation sequence
                }
              }
            }

            const animFiles = await listFilesRecursive(animStage);
            const psaFiles = animFiles.filter((f) =>
              f.toLowerCase().endsWith(".psa")
            );
            const clipsDir = path.join(
              assetsRoot,
              "originals",
              "mongil",
              target.slug,
              "clips"
            );
            await fsp.mkdir(clipsDir, { recursive: true });

            for (const sel of selectedAnims) {
              const stemLower = sel.item.name.toLowerCase();
              const psaFile =
                psaFiles.find(
                  (f) => path.basename(f, ".psa").toLowerCase() === stemLower
                ) ??
                psaFiles.find((f) =>
                  path.basename(f, ".psa").toLowerCase().includes(stemLower)
                );
              if (!psaFile) continue;
              try {
                const psaBuf = await fsp.readFile(psaFile);
                const glbBuf = convertPsaToGlb(
                  psaBuf,
                  0,
                  restPoseByName.size > 0 ? restPoseByName : undefined
                );
                const filename = sel.isPrimaryIdle
                  ? "idle.glb"
                  : `${sel.slug}.glb`;
                await fsp.writeFile(path.join(clipsDir, filename), glbBuf);
                const relPath = path.posix.join(
                  "originals",
                  "mongil",
                  target.slug,
                  "clips",
                  filename
                );
                if (sel.isPrimaryIdle) {
                  idleClipPath = relPath;
                }
                clips.push({
                  id: `mongil:${target.slug}/${sel.slug}`,
                  name: formatClipDisplayName(sel.item.name, sel.category),
                  category: sel.category,
                  path: relPath,
                  format: "glb",
                  loop: sel.item.loop,
                  sourceGame: "mongil",
                });
              } catch (err) {
                console.warn(
                  `  [warn] Clip ${sel.item.name} conversion failed: ${(err as Error).message}`
                );
              }
            }
          } catch (err) {
            console.warn(
              `  [warn] Clip export failed: ${(err as Error).message}`
            );
          } finally {
            await fsp.rm(animStage, { recursive: true, force: true });
          }
        }

        const entry = await importMongilModel({
          sourcePath: staging,
          name: target.name,
          slug: target.slug,
          portraitPath: portraitRel,
          faceMeshRelPath,
          idleClipPath,
          clips,
          assetsRoot,
        });
        console.log(
          `  Done: ${entry.id} -> ${entry.modelPath} (${boundTextures} material(s) textured${faceMeshRelPath ? ", face mesh linked" : ""}${clips.length > 0 ? `, ${clips.length} clip(s) saved` : idleClipPath ? ", idle clip saved" : ""}${portraitRel ? ", portrait saved" : ""})`
        );
      } finally {
        await fsp.rm(staging, { recursive: true, force: true });
      }
    }
  } finally {
    await fsp.rm(mergedPaksDir, { recursive: true, force: true });
  }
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
