import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import type { CharacterCatalogEntry, VariantCatalogEntry } from "../src/types/catalog.ts";
import {
  buildBaseCharacterGroups,
  filterCharacterGroups,
} from "../src/viewer/catalogFilter.ts";
import {
  HUMANOID_PARENT_MAP,
  normalizeHumanoidBoneKey,
  resolveMmdBoneNameForHumanoidKey,
} from "../src/viewer/humanoidBoneMap.ts";
import {
  EndfieldFaceRig,
  type WarfarinFaceRigData,
} from "../src/viewer/endfieldFaceRig.ts";
import {
  classifyClipCategory,
  selectCategorizedClips,
} from "./lib/clipClassifier.ts";
import {
  listVariantsForCharacter,
  readCatalog,
  resolveCharacterAndVariant,
} from "../packages/mcp-server/dist/assetsCatalog.js";
import {
  extractAkeCandidates,
  parseGlbExternalTextureBuffers,
} from "./pull-ake.ts";
import {
  importMongilModel,
  scanManifestCharacterAssets,
} from "./extract-mongil.ts";
import { discoverMongilCharacters } from "./pull-mongil.ts";
import { convertPsaToGlb } from "./lib/psaToGlb.ts";
import { parsePullListOutput } from "./lib/pullerMiddleware.ts";
import {
  classifyAuxSlot,
  matchEntries,
  rebuildCatalog,
  resolveFormatFromFilename,
  resolveUpstreamEntries,
  slugify,
  type UpstreamCharEntry,
} from "./lib/pull-phoshco.ts";

test("slugify and resolveFormatFromFilename handle edge cases", () => {
  assert.equal(slugify("Yangyang Xuanling"), "yangyang-xuanling");
  assert.equal(slugify("  !!!  "), "model");
  assert.equal(resolveFormatFromFilename("char.pmx"), "pmx");
  assert.equal(resolveFormatFromFilename("char.bpmx"), "bpmx");
  assert.equal(resolveFormatFromFilename("char.glb"), "glb");
  assert.equal(resolveFormatFromFilename("char.gltf"), "gltf");
});

test("classifyAuxSlot maps WuWa and glTF auxiliary texture suffixes", () => {
  assert.equal(classifyAuxSlot("AONMPB/T_Body_N.png"), "normal");
  assert.equal(classifyAuxSlot("AONMPB/T_Body_ID.png"), "id");
  assert.equal(classifyAuxSlot("AONMPB/T_Bangs_HM.png"), "hairMask");
  assert.equal(classifyAuxSlot("AONMPB/T_Eye_HET.png"), "het");
  assert.equal(classifyAuxSlot("AONMPB/T_Face_LD.png"), "lightDetail");
  assert.equal(classifyAuxSlot("AONMPB/T_Skin.png"), "skinLut");
  assert.equal(classifyAuxSlot("extra/Star.png"), "other");
  assert.equal(classifyAuxSlot("tex/diffuse.png"), null);
});

test("resolveUpstreamEntries and matchEntries support NTE base and skin entries", () => {
  const base: UpstreamCharEntry[] = [
    {
      id: 6001,
      name: "Mint",
      weaponType: "Sword",
      element: "Aero",
      gender: "Female",
      rarity: 5,
      directory: "nte/Mint",
      image: "nte/Mint.png",
      pmx: "Mint.pmx",
    },
  ];
  const skins: UpstreamCharEntry[] = [
    {
      id: 6002,
      name: "Mint",
      weaponType: "Sword",
      element: "Aero",
      gender: "Female",
      rarity: 5,
      directory: "nte/Mint Casual",
      image: "nte/Mint_Casual.png",
      pmx: "Mint_Casual.pmx",
    },
  ];

  const resolved = resolveUpstreamEntries(base, skins);
  assert.equal(resolved.length, 2);
  assert.equal(resolved[0].slug, "mint");
  assert.equal(resolved[1].slug, "mint-casual");
  assert.equal(resolved[1].isSkin, true);

  const matched = matchEntries(resolved, ["nte:mint"], false, "nte", "NTE");
  assert.equal(matched.length, 1);
  assert.equal(matched[0].slug, "mint");
});

test("rebuildCatalog + MCP assetsCatalog discover .glb variants", async () => {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "gacha-m8-test-"));
  try {
    const yangDir = path.join(tmpRoot, "originals", "wuwa", "yangyang", "model");
    await fsp.mkdir(yangDir, { recursive: true });
    await fsp.writeFile(path.join(yangDir, "Yangyang.pmx"), "mock-pmx");
    await fsp.writeFile(
      path.join(tmpRoot, "originals", "wuwa", "yangyang", "meta.json"),
      JSON.stringify({
        id: "wuwa:yangyang",
        upstreamId: 1,
        game: "wuwa",
        slug: "yangyang",
        name: "Yangyang",
        isSkin: false,
        element: "Aero",
        weaponType: "Sword",
        gender: "Female",
        rarity: 4,
        format: "pmx",
        modelPath: "originals/wuwa/yangyang/model/Yangyang.pmx",
        auxTextures: [],
        source: { repo: "Phoshco/ww", directory: "ww/Yangyang", pulledAt: "2026-12-15T00:00:00Z" },
      })
    );

    const akeDir = path.join(tmpRoot, "originals", "ake", "endministrator", "model");
    await fsp.mkdir(akeDir, { recursive: true });
    await fsp.writeFile(path.join(akeDir, "Endministrator.glb"), "mock-glb");
    await fsp.writeFile(
      path.join(tmpRoot, "originals", "ake", "endministrator", "meta.json"),
      JSON.stringify({
        id: "ake:endministrator",
        upstreamId: 2,
        game: "ake",
        slug: "endministrator",
        name: "Endministrator",
        isSkin: false,
        element: "Physical",
        weaponType: "Sword",
        gender: "Female",
        rarity: 6,
        format: "glb",
        modelPath: "originals/ake/endministrator/model/Endministrator.glb",
        auxTextures: [],
        source: { repo: "local", directory: "originals/ake/endministrator/model", pulledAt: "2026-12-15T00:00:00Z" },
      })
    );

    const variantDir = path.join(tmpRoot, "variants", "wuwa", "yangyang", "jacket-off");
    await fsp.mkdir(path.join(variantDir, "model"), { recursive: true });
    await fsp.writeFile(path.join(variantDir, "model", "Yangyang_NoJacket.glb"), "mock-glb");
    await fsp.writeFile(
      path.join(variantDir, "variant.json"),
      JSON.stringify({ name: "Jacket Off", status: "approved", parent_id: "wuwa:yangyang" })
    );

    const rebuilt = await rebuildCatalog(tmpRoot);
    assert.equal(rebuilt.characters.length, 2);

    const catalog = await readCatalog(tmpRoot);
    const yang = catalog.characters.find((c) => c.id === "wuwa:yangyang");
    assert.ok(yang);

    const variants = await listVariantsForCharacter(tmpRoot, catalog, yang);
    assert.equal(variants.length, 1);
    assert.equal(variants[0].variantId, "jacket-off");
    assert.equal(variants[0].format, "glb");

    const resolvedVariant = await resolveCharacterAndVariant(tmpRoot, "wuwa:yangyang", "jacket-off");
    assert.equal(resolvedVariant.variantId, "jacket-off");
    assert.equal(resolvedVariant.entry.format, "glb");
    assert.equal(
      resolvedVariant.entry.modelPath,
      "variants/wuwa/yangyang/jacket-off/model/Yangyang_NoJacket.glb"
    );
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  }
});

test("buildBaseCharacterGroups and filterCharacterGroups support multi-word tag & game filters", () => {
  const entries: CharacterCatalogEntry[] = [
    {
      id: "wuwa:changli",
      upstreamId: 1,
      game: "wuwa",
      slug: "changli",
      name: "Changli",
      isSkin: false,
      element: "Fusion",
      weaponType: "Sword",
      gender: "Female",
      rarity: 5,
      format: "pmx",
      modelPath: "originals/wuwa/changli/model/Changli.pmx",
      auxTextures: [],
      source: { repo: "Phoshco/ww", directory: "ww/Changli", pulledAt: "2026-12-15T00:00:00Z" },
    },
    {
      id: "wuwa:changli-skin",
      upstreamId: 2,
      game: "wuwa",
      slug: "changli-skin",
      name: "Changli Summer",
      isSkin: true,
      baseCharacterName: "Changli",
      element: "Fusion",
      weaponType: "Sword",
      gender: "Female",
      rarity: 5,
      format: "pmx",
      modelPath: "originals/wuwa/changli-skin/model/Changli.pmx",
      auxTextures: [],
      source: { repo: "Phoshco/ww", directory: "ww/ChangliSummer", pulledAt: "2026-12-15T00:00:00Z" },
    },
    {
      id: "nte:mint",
      upstreamId: 3,
      game: "nte",
      slug: "mint",
      name: "Mint",
      isSkin: false,
      element: "Cosmos",
      weaponType: "Universal",
      gender: "Female",
      rarity: 5,
      format: "pmx",
      modelPath: "originals/nte/mint/model/Mint.pmx",
      auxTextures: [],
      source: { repo: "Phoshco/nte", directory: "nte/Mint", pulledAt: "2026-12-15T00:00:00Z" },
    },
    {
      id: "mongil:nyanners",
      upstreamId: 4,
      game: "mongil",
      slug: "nyanners",
      name: "Nyanners",
      isSkin: false,
      element: "Universal",
      weaponType: "Staff",
      gender: "Female",
      rarity: 5,
      format: "glb",
      modelPath: "originals/mongil/nyanners/model/Nyanners.glb",
      auxTextures: [],
      source: { repo: "local", directory: "originals/mongil/nyanners/model", pulledAt: "2026-12-15T00:00:00Z" },
    },
  ];
  const variants: VariantCatalogEntry[] = [
    {
      variantId: "no-coat",
      characterId: "wuwa:changli",
      game: "wuwa",
      slug: "changli",
      name: "No Coat",
      status: "approved",
      format: "glb",
      modelPath: "variants/wuwa/changli/no-coat/model/Changli.glb",
    },
  ];

  const groups = buildBaseCharacterGroups(entries, variants);
  assert.equal(groups.length, 3);
  assert.equal(groups[0].variants.length, 2);
  assert.equal(groups[0].variants[0].label, "Summer");
  assert.equal(groups[0].variants[1].label, "No Coat");

  assert.deepEqual(
    filterCharacterGroups(groups, "wuwa cha").map((g) => g.base.id),
    ["wuwa:changli"]
  );
  assert.deepEqual(
    filterCharacterGroups(groups, "fusion sword").map((g) => g.base.id),
    ["wuwa:changli"]
  );
  assert.deepEqual(
    filterCharacterGroups(groups, "cosmos").map((g) => g.base.id),
    ["nte:mint"]
  );
  assert.deepEqual(
    filterCharacterGroups(groups, "mongil stardive").map((g) => g.base.id),
    ["mongil:nyanners"]
  );
});

test("extractAkeCandidates and parseGlbExternalTextureBuffers parse Warfarin payloads", () => {
  const candidates = extractAkeCandidates({
    models: {
      chr_0025_ardelia: {
        name: "Ardelia",
        model: { glb: "0123456789abcdef.bin" },
        element: "Nature",
        weaponType: "Arts Unit",
        rarity: 6,
      },
      wpn_sword_01: {
        name: "Ignored Weapon",
        model: "fedcba9876543210.bin",
      },
    },
  });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].slug, "ardelia");

  // Build a minimal GLB header + JSON chunk referencing ../textures/<16hex>.bin
  const docJson = Buffer.from(
    JSON.stringify({
      buffers: [
        { byteLength: 16 },
        { uri: "../textures/0123456789abcdef", byteLength: 32 },
      ],
    }),
    "utf8"
  );
  const paddedLen = Math.ceil(docJson.length / 4) * 4;
  const glb = Buffer.alloc(20 + paddedLen, 0x20);
  glb.write("glTF", 0, "ascii");
  glb.writeUInt32LE(2, 4);
  glb.writeUInt32LE(glb.length, 8);
  glb.writeUInt32LE(paddedLen, 12);
  glb.write("JSON", 16, "ascii");
  docJson.copy(glb, 20);

  assert.deepEqual(parseGlbExternalTextureBuffers(glb), ["0123456789abcdef"]);
});

test("scanManifestCharacterAssets and importMongilModel handle Mongil Stardive files", async () => {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "gacha-mongil-test-"));
  try {
    const manifestPath = path.join(tmpRoot, "Manifest_UFSFiles_Win64.txt");
    await fsp.writeFile(
      manifestPath,
      [
        "BigCat/Content/Characters/Hero/SK_Mina.uasset",
        "BigCat/Content/UI/Logo.uasset",
        "BigCat/Content/Characters/Hero/SK_Cloud.uasset",
      ].join("\n"),
      "utf8"
    );

    const matches = await scanManifestCharacterAssets(manifestPath, "mina");
    assert.deepEqual(matches, ["BigCat/Content/Characters/Hero/SK_Mina.uasset"]);

    const exportDir = path.join(tmpRoot, "exported");
    await fsp.mkdir(exportDir, { recursive: true });
    await fsp.writeFile(path.join(exportDir, "Mina.glb"), "mock-glb");

    const assetsDir = path.join(tmpRoot, "assets");
    const entry = await importMongilModel({
      sourcePath: exportDir,
      name: "Mina",
      element: "Fire",
      weaponType: "Sword",
      assetsRoot: assetsDir,
    });
    assert.equal(entry.id, "mongil:mina");
    assert.equal(entry.format, "glb");
    assert.equal(entry.modelPath, "originals/mongil/mina/model/Mina.glb");

    const catalog = await readCatalog(assetsDir);
    assert.equal(catalog.characters.length, 1);
    assert.equal(catalog.characters[0].id, "mongil:mina");
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  }
});

test("discoverMongilCharacters parses PC folders, skins, idles, and portraits", async () => {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "gacha-mongil-pc-"));
  try {
    const manifestPath = path.join(tmpRoot, "Manifest_UFSFiles_Win64.txt");
    await fsp.writeFile(
      manifestPath,
      [
        "BigCat/Content/BigCat/Character/PC/Mina/Mina.uasset\t2026-11-06T00:00:00Z",
        "BigCat/Content/BigCat/Character/PC/Mina/MinaBlack.uasset\t2026-11-06T00:00:00Z",
        "BigCat/Content/BigCat/Character/PC/Mina/Mina_Body_B.uasset\t2026-11-06T00:00:00Z",
        "BigCat/Content/BigCat/Character/PC/Mina/Animation/Sequence/Mina_N_Idle.uasset\t2026-11-06T00:00:00Z",
        "BigCat/Content/BigCat/UI/Texture/Character/Img_CharacterIllust_Mina.uasset\t2026-11-06T00:00:00Z",
        "BigCat/Content/BigCat/Character/PC/VernaSummer/VernaSummer.uasset\t2026-11-06T00:00:00Z",
      ].join("\n"),
      "utf8"
    );

    const chars = await discoverMongilCharacters(manifestPath);
    assert.equal(chars.length, 2);
    assert.equal(chars[0].name, "Mina");
    assert.equal(chars[0].isSkin, false);
    assert.equal(chars[0].altMeshAssets.length, 1);
    assert.equal(chars[0].idleAnimAssets.length, 1);
    assert.equal(chars[0].textureAssets.length, 1);
    assert.ok(chars[0].portraitAsset?.endsWith("Img_CharacterIllust_Mina.uasset"));

    assert.equal(chars[1].name, "VernaSummer");
    assert.equal(chars[1].isSkin, true);
    assert.equal(chars[1].baseCharacterName, "Verna");
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  }
});

test("convertPsaToGlb converts ActorX .psa chunks into a valid glTF 2.0 binary", () => {
  function makeChunk(id: string, dataSize: number, dataCount: number, payload: Buffer): Buffer {
    const hdr = Buffer.alloc(32, 0);
    hdr.write(id, 0, "ascii");
    hdr.writeUInt32LE(dataSize, 24);
    hdr.writeUInt32LE(dataCount, 28);
    return Buffer.concat([hdr, payload]);
  }

  const head = makeChunk("ANIMHEAD", 0, 0, Buffer.alloc(0));
  const bonePayload = Buffer.alloc(120, 0);
  bonePayload.write("Verna_Root", 0, "ascii");
  bonePayload.writeInt32LE(-1, 72);
  const bones = makeChunk("BONENAMES", 120, 1, bonePayload);

  const animPayload = Buffer.alloc(168, 0);
  animPayload.write("Verna_N_Idle", 0, "ascii");
  animPayload.writeInt32LE(1, 128);
  animPayload.writeFloatLE(30, 152);
  animPayload.writeInt32LE(0, 160);
  animPayload.writeInt32LE(2, 164);
  const anims = makeChunk("ANIMINFO", 168, 1, animPayload);

  const keyPayload = Buffer.alloc(32 * 2, 0);
  keyPayload.writeFloatLE(1, 24); // frame 0 qw = 1
  keyPayload.writeFloatLE(1, 32 + 24); // frame 1 qw = 1
  const keys = makeChunk("ANIMKEYS", 32, 2, keyPayload);

  const glb = convertPsaToGlb(Buffer.concat([head, bones, anims, keys]));
  assert.equal(glb.subarray(0, 4).toString("ascii"), "glTF");
  const jsonLen = glb.readUInt32LE(12);
  const doc = JSON.parse(glb.subarray(20, 20 + jsonLen).toString("utf8")) as {
    nodes: Array<{ name: string }>;
    animations: Array<{ name: string; channels: unknown[] }>;
  };
  assert.equal(doc.nodes[0].name, "Verna_Root");
  assert.equal(doc.animations[0].name, "Verna_N_Idle");
  assert.equal(doc.animations[0].channels.length, 2);
});

test("parsePullListOutput parses WuWa, NTE, AKE, and Mongil --list output", () => {
  const wuwaOut = [
    "[BASE] Yangyang               slug=yangyang                   Aero/Sword (.pmx)",
    "[SKIN] Yangyang Xuanling      slug=yangyang-xuanling          Aero/Sword (.pmx)",
    "",
    "Total: 2 entries",
  ].join("\n");
  const wuwa = parsePullListOutput("wuwa", wuwaOut);
  assert.equal(wuwa.length, 2);
  assert.deepEqual(wuwa[0], {
    id: "wuwa:yangyang",
    slug: "yangyang",
    name: "Yangyang",
    isSkin: false,
    meta: "Aero/Sword (.pmx)",
    query: "yangyang",
  });
  assert.equal(wuwa[1].isSkin, true);

  const akeOut = [
    "Ardelia                slug=ardelia                  key=chr_0001_ardelia (Fire/Arts)",
    "Total: 1 AKE operators (version 123)",
  ].join("\n");
  const ake = parsePullListOutput("ake", akeOut);
  assert.equal(ake.length, 1);
  assert.equal(ake[0].id, "ake:ardelia");
  assert.equal(ake[0].meta, "chr_0001_ardelia (Fire/Arts)");

  const mongilOut = [
    "[BASE] Verna              slug=verna              tex=4   idles=2  portrait=yes",
    "Total: 1 playable characters (4 pak/ucas/utoc archive files detected)",
  ].join("\n");
  const mongil = parsePullListOutput("mongil", mongilOut);
  assert.equal(mongil.length, 1);
  assert.equal(mongil[0].id, "mongil:verna");
});

test("classifyClipCategory and selectCategorizedClips categorize and cap AKE/Mongil clips", () => {
  assert.equal(classifyClipCategory("A_actor_ardelia_uiteam_idle_01"), "idle");
  assert.equal(classifyClipCategory("A_actor_ardelia_walk_loop"), "walk");
  assert.equal(classifyClipCategory("A_actor_ardelia_run_loop"), "run");
  assert.equal(classifyClipCategory("A_actor_ardelia_emote_wave"), "emote");
  assert.equal(classifyClipCategory("A_actor_ardelia_attack01"), "combat");
  assert.equal(classifyClipCategory("Verna_N_Idle"), "idle");
  assert.equal(classifyClipCategory("Verna_Walk"), "walk");
  assert.equal(classifyClipCategory("Verna_Run"), "run");
  assert.equal(classifyClipCategory("Verna_Skill_01"), "combat");

  const items = [
    { name: "A_actor_ardelia_idle_other", loop: true },
    { name: "A_actor_ardelia_uiteam_idle_01", loop: true },
    { name: "A_actor_ardelia_idle_03", loop: false },
    { name: "A_actor_ardelia_walk_start", loop: false },
    { name: "A_actor_ardelia_walk_01", loop: true },
    { name: "A_actor_ardelia_walk_02", loop: true },
    { name: "A_actor_ardelia_walk_03", loop: true },
    { name: "A_actor_ardelia_attack01", loop: false },
  ];
  const selected = selectCategorizedClips(items, { maxPerCategory: 2 });
  const primaryIdle = selected.find((s) => s.isPrimaryIdle);
  assert.equal(primaryIdle?.item.name, "A_actor_ardelia_uiteam_idle_01");
  assert.equal(selected.filter((s) => s.category === "idle").length, 2);
  assert.equal(selected.filter((s) => s.category === "walk").length, 2);
  assert.ok(selected.every((s) => s.item.name !== "A_actor_ardelia_walk_start"));
  assert.equal(selected.filter((s) => s.category === "combat").length, 1);
});

test("normalizeHumanoidBoneKey maps AKE, Mongil, Mixamo, and MMD bones identically", () => {
  const upperArmL = [
    "Bip001_L_UpperArm",
    "Bip001-L-UpperArm",
    "Verna-L-UpperArm",
    "mixamorig:LeftArm",
    "左腕",
  ];
  for (const name of upperArmL) {
    assert.equal(normalizeHumanoidBoneKey(name), "l_upperarm");
  }
  assert.equal(normalizeHumanoidBoneKey("Verna-R-Calf"), "r_calf");
  assert.equal(normalizeHumanoidBoneKey("Bip001_R_Calf"), "r_calf");
  assert.equal(normalizeHumanoidBoneKey("右ひざ"), "r_calf");
  assert.equal(normalizeHumanoidBoneKey("Verna-Spine2"), "spine2");
  assert.equal(normalizeHumanoidBoneKey("上半身2"), "spine2");
  assert.equal(normalizeHumanoidBoneKey("Bip001-Head"), "head");
  assert.equal(normalizeHumanoidBoneKey("頭"), "head");
  assert.equal(normalizeHumanoidBoneKey("Verna-L-Finger01"), "l_finger01");
  assert.equal(normalizeHumanoidBoneKey("Bip001_L_Finger01"), "l_finger01");
  assert.equal(normalizeHumanoidBoneKey("左親指１"), "l_finger01");
});

test("convertPsaToGlb reconstructs parent hierarchy and bind transforms from restPoseByName", () => {
  const makeChunk = (id: string, dataSize: number, count: number, payload: Buffer) => {
    const hdr = Buffer.alloc(32, 0);
    hdr.write(id, 0, "ascii");
    hdr.writeUInt32LE(dataSize, 24);
    hdr.writeUInt32LE(count, 28);
    return Buffer.concat([hdr, payload]);
  };
  const boneNames = ["Verna_Root", "Verna-Pelvis", "Verna-Spine"];
  const boneBuf = Buffer.alloc(120 * 3, 0);
  boneNames.forEach((name, i) => {
    boneBuf.write(name, i * 120, "utf8");
    // Simulate flat PSA parentIndex=0 for all bones
    boneBuf.writeInt32LE(0, i * 120 + 72);
  });
  const head = makeChunk("ANIMHEAD", 0, 0, Buffer.alloc(0));
  const bones = makeChunk("BONENAMES", 120, 3, boneBuf);

  const animInfoBuf = Buffer.alloc(168, 0);
  animInfoBuf.write("Verna_Walk", 0, "utf8");
  animInfoBuf.writeInt32LE(3, 128);
  animInfoBuf.writeFloatLE(30, 152);
  animInfoBuf.writeInt32LE(1, 164);
  const anims = makeChunk("ANIMINFO", 168, 1, animInfoBuf);

  const keyPayload = Buffer.alloc(32 * 3, 0);
  for (let i = 0; i < 3; i++) {
    keyPayload.writeFloatLE(1, i * 32 + 24);
  }
  const keys = makeChunk("ANIMKEYS", 32, 3, keyPayload);

  const restPose = new Map([
    ["Verna_Root", { translation: [0, 0, 0] as [number, number, number] }],
    ["Verna-Pelvis", { parentName: "Verna_Root" }],
    ["Verna-Spine", { parentName: "Verna-Pelvis" }],
  ]);

  const glb = convertPsaToGlb(Buffer.concat([head, bones, anims, keys]), 0, restPose);
  const doc = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString("utf8")) as {
    scenes: Array<{ nodes: number[] }>;
    nodes: Array<{ name: string; children?: number[] }>;
  };
  assert.deepEqual(doc.scenes[0].nodes, [0]);
  assert.deepEqual(doc.nodes[0].children, [1]);
  assert.deepEqual(doc.nodes[1].children, [2]);
});

test("resolveMmdBoneNameForHumanoidKey and HUMANOID_PARENT_MAP cover PMX targets and stay acyclic", () => {
  const fullPmx = new Set([
    "センター",
    "下半身",
    "上半身",
    "上半身2",
    "首",
    "頭",
    "左腕",
    "右ひざ",
    "左親指１",
  ]);
  assert.equal(resolveMmdBoneNameForHumanoidKey("pelvis", fullPmx), "センター");
  assert.equal(resolveMmdBoneNameForHumanoidKey("spine", fullPmx), "上半身");
  assert.equal(resolveMmdBoneNameForHumanoidKey("spine2", fullPmx), "上半身2");
  assert.equal(resolveMmdBoneNameForHumanoidKey("l_upperarm", fullPmx), "左腕");
  assert.equal(resolveMmdBoneNameForHumanoidKey("r_calf", fullPmx), "右ひざ");
  assert.equal(resolveMmdBoneNameForHumanoidKey("l_finger01", fullPmx), "左親指１");

  const withoutCenter = new Set(["下半身", "上半身"]);
  assert.equal(resolveMmdBoneNameForHumanoidKey("pelvis", withoutCenter), "下半身");

  // Verify HUMANOID_PARENT_MAP is acyclic and reaches "root" for every entry
  for (const key of Object.keys(HUMANOID_PARENT_MAP)) {
    const visited = new Set<string>();
    let cur: string | undefined = key;
    while (cur && cur !== "root") {
      assert.ok(!visited.has(cur), `Cycle detected in HUMANOID_PARENT_MAP at ${cur}`);
      visited.add(cur);
      cur = HUMANOID_PARENT_MAP[cur];
    }
    assert.equal(cur, "root", `Bone ${key} should terminate at root`);
  }
});

test("normalizeHumanoidBoneKey maps separator-less WuWa Bip001 bone names", () => {
  assert.equal(normalizeHumanoidBoneKey("Bip001Pelvis"), "pelvis");
  assert.equal(normalizeHumanoidBoneKey("Bip001Spine"), "spine");
  assert.equal(normalizeHumanoidBoneKey("Bip001Spine1"), "spine1");
  assert.equal(normalizeHumanoidBoneKey("Bip001Spine2"), "spine2");
  assert.equal(normalizeHumanoidBoneKey("Bip001Neck"), "neck");
  assert.equal(normalizeHumanoidBoneKey("Bip001Head"), "head");
  assert.equal(normalizeHumanoidBoneKey("Bip001LClavicle"), "l_clavicle");
  assert.equal(normalizeHumanoidBoneKey("Bip001LUpperArm"), "l_upperarm");
  assert.equal(normalizeHumanoidBoneKey("Bip001LForearm"), "l_forearm");
  assert.equal(normalizeHumanoidBoneKey("Bip001LHand"), "l_hand");
  assert.equal(normalizeHumanoidBoneKey("Bip001LFinger01"), "l_finger01");
  assert.equal(normalizeHumanoidBoneKey("Bip001RThigh"), "r_thigh");
  assert.equal(normalizeHumanoidBoneKey("Bip001RCalf"), "r_calf");
  assert.equal(normalizeHumanoidBoneKey("Bip001RFoot"), "r_foot");
  assert.equal(normalizeHumanoidBoneKey("Bip001RToe0"), "r_toe0");
});

test("EndfieldFaceRig prioritizes native vowel phoneme ctrls and wink fallback on Zhuang Fangyi", async () => {
  const facePath = path.resolve(
    "assets/originals/ake/zhuang-fangyi/face.json"
  );
  const raw = await fsp.readFile(facePath, "utf8");
  const data = JSON.parse(raw) as WarfarinFaceRigData;
  const rig = new EndfieldFaceRig(data, []);

  assert.deepEqual(rig.getVirtualMorphCtrlNames("あ"), ["mouth_a_normal_ctrl"]);
  assert.deepEqual(rig.getVirtualMorphCtrlNames("い"), ["mouth_i_normal_ctrl"]);
  assert.deepEqual(rig.getVirtualMorphCtrlNames("う"), ["mouth_u_normal_ctrl"]);
  assert.deepEqual(rig.getVirtualMorphCtrlNames("え"), ["mouth_e_normal_ctrl"]);
  assert.deepEqual(rig.getVirtualMorphCtrlNames("お"), ["mouth_o_normal_ctrl"]);
  assert.ok(
    rig.getVirtualMorphCtrlNames("ウィンク").includes("eye_thinkcloseeyes_a_R_ctrl")
  );
});
