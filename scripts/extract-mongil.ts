import { spawnSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

import type { CharacterCatalogEntry, CharacterClipEntry } from "../src/types/catalog.ts";
import {
  rebuildCatalog,
  resolveAssetsRoot,
  resolveFormatFromFilename,
  slugify,
} from "./lib/pull-phoshco.ts";

export const DEFAULT_MONGIL_GAME_DIR =
  "/home/korodarn/.steam/steam/steamapps/compatdata/2424009293/pfx/drive_c/Program Files/Netmarble/Netmarble Game/STARDIVE";

const MODEL_EXTS = new Set([".glb", ".gltf"]);
const COPYABLE_ASSET_EXTS = new Set([
  ".glb",
  ".gltf",
  ".bin",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".tga",
  ".bmp",
]);

export function resolveMongilGameDir(explicit?: string): string {
  return path.resolve(
    explicit?.trim() ||
      process.env.MONGIL_GAME_DIR?.trim() ||
      DEFAULT_MONGIL_GAME_DIR
  );
}

function findExecutable(name: string): string | null {
  const pathEnv = process.env.PATH ?? "";
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Not found in this PATH entry
    }
  }
  return null;
}

export async function scanManifestCharacterAssets(
  manifestPath: string,
  filter?: string,
  limit = 80
): Promise<string[]> {
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Manifest not found: ${manifestPath}`);
  }

  const filterTokens = (filter ?? "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  const results: string[] = [];
  const stream = fs.createReadStream(manifestPath, { encoding: "utf8" });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    const looksLikeChar =
      lower.includes("character") ||
      lower.includes("/sk_") ||
      lower.includes("\\sk_") ||
      lower.includes("/hero") ||
      lower.includes("\\hero");
    if (!looksLikeChar) continue;

    if (
      filterTokens.length > 0 &&
      !filterTokens.every((t) => lower.includes(t))
    ) {
      continue;
    }

    results.push(trimmed);
    if (results.length >= limit) {
      rl.close();
      stream.destroy();
      break;
    }
  }

  return results;
}

async function inspectInstallation(gameDir: string): Promise<void> {
  console.log(`Mongil: Star Dive game directory: ${gameDir}`);
  if (!fs.existsSync(gameDir)) {
    throw new Error(`Game directory not found: ${gameDir}`);
  }

  const paksDir = path.join(gameDir, "BigCat", "Content", "Paks");
  const manifestPath = path.join(gameDir, "Manifest_UFSFiles_Win64.txt");

  if (fs.existsSync(paksDir)) {
    const pakFiles = (await fsp.readdir(paksDir)).sort();
    console.log(`\nPaks directory (${paksDir}):`);
    for (const file of pakFiles) {
      const stat = await fsp.stat(path.join(paksDir, file));
      const mb = (stat.size / (1024 * 1024)).toFixed(1);
      console.log(`  - ${file} (${mb} MB)`);
    }
  } else {
    console.log(`\n[warn] Paks directory not found at ${paksDir}`);
  }

  console.log(
    `\nManifest: ${fs.existsSync(manifestPath) ? manifestPath : "(missing)"}`
  );

  const umodelPath = findExecutable("umodel");
  const fmodelPath = findExecutable("FModel") ?? findExecutable("fmodel");
  console.log(`\nExternal UE5 extractors on PATH:`);
  console.log(`  - umodel: ${umodelPath ?? "not found"}`);
  console.log(`  - FModel: ${fmodelPath ?? "not found"}`);
  if (!umodelPath && !fmodelPath) {
    console.log(
      `\nTip: Install UModel (Gildor2/UEViewer) or FModel, export a character to .glb/.gltf, then run:` +
        `\n  npm run extract:mongil -- --import /path/to/exported-dir --name "CharacterName"`
    );
  }
}

async function copyAssetTree(srcDir: string, destDir: string): Promise<string[]> {
  const copied: string[] = [];
  const queue: Array<{ src: string; rel: string }> = [{ src: srcDir, rel: "" }];

  while (queue.length > 0) {
    const current = queue.shift()!;
    const entries = await fsp.readdir(current.src, { withFileTypes: true });
    for (const entry of entries) {
      const srcPath = path.join(current.src, entry.name);
      const relPath = current.rel ? path.join(current.rel, entry.name) : entry.name;
      if (entry.isDirectory()) {
        queue.push({ src: srcPath, rel: relPath });
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!COPYABLE_ASSET_EXTS.has(ext)) continue;
        const destPath = path.join(destDir, relPath);
        await fsp.mkdir(path.dirname(destPath), { recursive: true });
        await fsp.copyFile(srcPath, destPath);
        copied.push(relPath.split(path.sep).join("/"));
      }
    }
  }

  return copied;
}

export async function importMongilModel(options: {
  sourcePath: string;
  name: string;
  slug?: string;
  portraitPath?: string;
  faceMeshRelPath?: string;
  idleClipPath?: string;
  clips?: CharacterClipEntry[];
  element?: string;
  weaponType?: string;
  gender?: string;
  rarity?: number;
  assetsRoot?: string;
}): Promise<CharacterCatalogEntry> {
  const assetsRoot = options.assetsRoot ?? resolveAssetsRoot();
  const resolvedSource = path.resolve(options.sourcePath);
  if (!fs.existsSync(resolvedSource)) {
    throw new Error(`Import source not found: ${resolvedSource}`);
  }

  const slug = slugify(options.slug?.trim() || options.name);
  const charRoot = path.join(assetsRoot, "originals", "mongil", slug);
  const modelDir = path.join(charRoot, "model");
  await fsp.mkdir(modelDir, { recursive: true });

  const stat = await fsp.stat(resolvedSource);
  let primaryRelModel: string | null = null;

  if (stat.isFile()) {
    const ext = path.extname(resolvedSource).toLowerCase();
    if (!MODEL_EXTS.has(ext)) {
      throw new Error(`Expected .glb or .gltf file, got: ${resolvedSource}`);
    }
    const fileName = path.basename(resolvedSource);
    await fsp.copyFile(resolvedSource, path.join(modelDir, fileName));
    primaryRelModel = fileName;
  } else if (stat.isDirectory()) {
    const copied = await copyAssetTree(resolvedSource, modelDir);
    copied.sort((a, b) => a.split("/").length - b.split("/").length);
    primaryRelModel =
      copied.find(
        (f) =>
          MODEL_EXTS.has(path.posix.extname(f).toLowerCase()) &&
          !/_face\.(?:gltf|glb)$/i.test(f)
      ) ??
      copied.find((f) => MODEL_EXTS.has(path.posix.extname(f).toLowerCase())) ??
      null;
    if (!primaryRelModel) {
      throw new Error(`No .glb or .gltf model found inside ${resolvedSource}`);
    }
  } else {
    throw new Error(`Unsupported source path: ${resolvedSource}`);
  }

  const meta: CharacterCatalogEntry = {
    id: `mongil:${slug}`,
    upstreamId: 0,
    game: "mongil",
    slug,
    name: options.name.trim(),
    isSkin: false,
    element: options.element?.trim() || "Unknown",
    weaponType: options.weaponType?.trim() || "Unknown",
    gender: options.gender?.trim() || "Unknown",
    rarity: options.rarity ?? 5,
    format: resolveFormatFromFilename(primaryRelModel),
    modelPath: path.posix.join("originals", "mongil", slug, "model", primaryRelModel),
    ...(options.portraitPath ? { portraitPath: options.portraitPath } : {}),
    ...(options.faceMeshRelPath
      ? {
          faceMeshPath: path.posix.join(
            "originals",
            "mongil",
            slug,
            "model",
            options.faceMeshRelPath
          ),
        }
      : {}),
    ...(options.idleClipPath ? { idleClipPath: options.idleClipPath } : {}),
    ...(options.clips && options.clips.length > 0 ? { clips: options.clips } : {}),
    auxTextures: [],
    source: {
      repo: "local:stardive",
      directory: resolvedSource,
      pulledAt: new Date().toISOString(),
    },
  };

  await fsp.writeFile(
    path.join(charRoot, "meta.json"),
    JSON.stringify(meta, null, 2) + "\n",
    "utf8"
  );

  await rebuildCatalog(assetsRoot);
  return meta;
}

function runUmodelExtract(options: {
  umodelBin: string;
  paksDir: string;
  ueVersion: string;
  aesKey?: string;
  targetFilter: string;
  outDir: string;
}): void {
  const args = [
    `-path=${options.paksDir}`,
    `-game=${options.ueVersion}`,
    ...(options.aesKey ? [`-aes=${options.aesKey}`] : []),
    "-export",
    "-gltf",
    `-out=${options.outDir}`,
    options.targetFilter,
  ];
  console.log(`Running: ${options.umodelBin} ${args.join(" ")}`);
  const result = spawnSync(options.umodelBin, args, { stdio: "inherit" });
  if (result.status !== 0) {
    throw new Error(`umodel exited with status ${result.status ?? "unknown"}`);
  }
}

function printHelp(): void {
  console.log(`Usage:
  npm run extract:mongil -- --inspect [--game-dir <dir>]
  npm run extract:mongil -- --list [filter] [--game-dir <dir>]
  npm run extract:mongil -- --import <file.glb|dir> --name "Character" [--slug <slug>] [--element <el>] [--weapon <wep>]
  npm run extract:mongil -- --extract <pkgFilter> --name "Character" [--umodel <bin>] [--aes <0x...>] [--ue-ver ue5.4]

Defaults:
  --game-dir  ${DEFAULT_MONGIL_GAME_DIR}
  --ue-ver    ue5.4`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let gameDirArg: string | undefined;
  let inspectMode = false;
  let listMode = false;
  let importPath: string | undefined;
  let extractFilter: string | undefined;
  let umodelBinArg: string | undefined;
  let aesKey: string | undefined;
  let ueVersion = "ue5.4";
  let nameArg: string | undefined;
  let slugArg: string | undefined;
  let elementArg: string | undefined;
  let weaponArg: string | undefined;
  const positional: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--help" || arg === "-h") {
      printHelp();
      return;
    } else if (arg === "--inspect") {
      inspectMode = true;
    } else if (arg === "--list") {
      listMode = true;
    } else if (arg === "--game-dir" && args[i + 1]) {
      gameDirArg = args[++i];
    } else if (arg === "--import" && args[i + 1]) {
      importPath = args[++i];
    } else if (arg === "--extract" && args[i + 1]) {
      extractFilter = args[++i];
    } else if (arg === "--umodel" && args[i + 1]) {
      umodelBinArg = args[++i];
    } else if (arg === "--aes" && args[i + 1]) {
      aesKey = args[++i];
    } else if (arg === "--ue-ver" && args[i + 1]) {
      ueVersion = args[++i];
    } else if (arg === "--name" && args[i + 1]) {
      nameArg = args[++i];
    } else if (arg === "--slug" && args[i + 1]) {
      slugArg = args[++i];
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

  const gameDir = resolveMongilGameDir(gameDirArg);

  if (inspectMode) {
    await inspectInstallation(gameDir);
    return;
  }

  if (listMode) {
    const manifestPath = path.join(gameDir, "Manifest_UFSFiles_Win64.txt");
    const filter = positional.join(" ");
    const matches = await scanManifestCharacterAssets(manifestPath, filter, 100);
    for (const m of matches) {
      console.log(m);
    }
    console.log(`\nShowing ${matches.length} matching manifest entries.`);
    return;
  }

  if (importPath) {
    const inferredName =
      nameArg?.trim() || path.parse(path.resolve(importPath)).name;
    const entry = await importMongilModel({
      sourcePath: importPath,
      name: inferredName,
      slug: slugArg,
      element: elementArg,
      weaponType: weaponArg,
    });
    console.log(`Imported ${entry.id} -> ${entry.modelPath}`);
    return;
  }

  if (extractFilter) {
    const umodelBin = umodelBinArg ?? findExecutable("umodel");
    if (!umodelBin) {
      throw new Error(
        `umodel executable not found. Pass --umodel /path/to/umodel, or export with FModel and run --import <dir> --name "<Name>".`
      );
    }
    const paksDir = path.join(gameDir, "BigCat", "Content", "Paks");
    if (!fs.existsSync(paksDir)) {
      throw new Error(`Paks directory not found: ${paksDir}`);
    }
    const staging = await fsp.mkdtemp(path.join(os.tmpdir(), "mongil-extract-"));
    try {
      runUmodelExtract({
        umodelBin,
        paksDir,
        ueVersion,
        aesKey,
        targetFilter: extractFilter,
        outDir: staging,
      });
      const charName = nameArg?.trim() || extractFilter.replace(/[^a-zA-Z0-9_-]+/g, " ").trim();
      const entry = await importMongilModel({
        sourcePath: staging,
        name: charName || "Mongil Character",
        slug: slugArg,
        element: elementArg,
        weaponType: weaponArg,
      });
      console.log(`Extracted & imported ${entry.id} -> ${entry.modelPath}`);
    } finally {
      await fsp.rm(staging, { recursive: true, force: true });
    }
    return;
  }

  printHelp();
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
