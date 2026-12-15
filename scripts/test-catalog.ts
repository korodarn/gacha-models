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
  listVariantsForCharacter,
  readCatalog,
  resolveCharacterAndVariant,
} from "../packages/mcp-server/dist/assetsCatalog.js";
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
