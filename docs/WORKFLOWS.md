# Asset & Companion Workflows (`docs/WORKFLOWS.md`)

This runbook covers pulling upstream models, adding new games or `.glb`/`.gltf` characters, hot-reloading variants from `gacha-model-editor`, resolving the local Blender `libhiprt0300264.so` issue, and standing up UE4/UE5 extraction when needed.

---

## 1. Shared Asset Store Layout (`GACHA_ASSETS_ROOT`)

By default the viewer, Vite dev server, Tauri overlay, and MCP server all read from `./assets` (override with `GACHA_ASSETS_ROOT=/path/to/shared-assets`):

```text
$GACHA_ASSETS_ROOT/
  catalog.json
  originals/
    <game>/<slug>/
      meta.json          # CharacterCatalogEntry
      portrait.png
      model/             # .pmx / .bpmx / .glb / .gltf + textures
  variants/
    <game>/<slug>/<variant_id>/
      variant.json       # Optional metadata (name, status, modelPath, notes)
      model/             # Edited .pmx / .bpmx / .glb / .gltf + textures
  motions/
    shared/*.vmd|*.bvmd
    <game>/<slug>/*.vmd|*.bvmd
```

---

## 2. Pulling Characters (WuWa & NTE)

Both pullers share `scripts/lib/pull-phoshco.ts` and update `$GACHA_ASSETS_ROOT/catalog.json` automatically:

```bash
# Wuthering Waves (Phoshco/ww)
npm run pull:wuwa -- --starter
npm run pull:wuwa -- --list
npm run pull:wuwa -- "Changli" "Shorekeeper" --skins

# Neverness to Everness (Phoshco/nte)
npm run pull:nte -- --list
npm run pull:nte -- --starter
npm run pull:nte -- "Mint" --skins --force

# Rebuild catalog.json offline from all local originals/<game>/<slug>/meta.json
npm run pull:wuwa -- --reindex
```

Tip: Set `GITHUB_TOKEN` (or `GH_TOKEN`) if you hit GitHub API rate limits while pulling multiple characters.

---

## 3. Adding `.glb` / `.gltf` Characters (AKE, Mongil, Blender Exports)

`GltfCharacterAdapter` (`src/viewer/gltfAdapter.ts`) loads `.glb` and `.gltf` models via `@babylonjs/loaders/glTF` and adapts their `Skeleton`/`TransformNode` hierarchy and `MorphTargetManager` targets into the shared `CharacterRigModel` interface used by hitboxes, cursor look-at, procedural idle, expressions, lip-sync, and MCP tools.

To register a local `.glb` character:

1. Place the model and any external textures under `$GACHA_ASSETS_ROOT/originals/<game>/<slug>/model/`.
2. Create `$GACHA_ASSETS_ROOT/originals/<game>/<slug>/meta.json`:
   ```json
   {
     "id": "ake:endministrator",
     "upstreamId": 1,
     "game": "ake",
     "slug": "endministrator",
     "name": "Endministrator",
     "isSkin": false,
     "element": "Physical",
     "weaponType": "Sword",
     "gender": "Female",
     "rarity": 6,
     "format": "glb",
     "modelPath": "originals/ake/endministrator/model/Endministrator.glb",
     "auxTextures": [],
     "source": {
       "repo": "local",
       "directory": "originals/ake/endministrator/model",
       "pulledAt": "2026-12-15T00:00:00.000Z"
     }
   }
   ```
3. Run `npm run pull:wuwa -- --reindex` to include it in `catalog.json`.

### Rig & Morph Conventions for `.glb`
- **Scale normalization:** Meter-scale glTF characters (`height < 4.5`) are automatically normalized to the viewer's ~16-unit height scale and grounded at `y = 0`.
- **Bones:** MMD (`頭`, `首`, `上半身2`, `左手首`, `右手首`), VRM/glTF (`head`, `neck`, `chest`, `leftHand`, `rightHand`), Mixamo (`mixamorig:Head`, ...), and UE (`head_01`, `spine_02`, ...) bone names are matched case-insensitively.
- **Morphs:** Standard ARKit/VRM/MMD morph names (`Blink`, `まばたき`, `あ`/`い`/`う`/`え`/`お`, `A`/`I`/`U`/`E`/`O`) are bound automatically.

---

## 4. Hot-Reload & Original vs. Variant Comparison

The Vite middleware (`vite.config.ts`) watches `catalog.json` and `variants/` via `/assets-store/__watch` (SSE) and serves `/assets-store/variants-index.json` (with a 5-second polling fallback in Tauri).

To drop in a variant (manually or from `gacha-model-editor`):

1. Export the edited model into `$GACHA_ASSETS_ROOT/variants/<game>/<slug>/<variant_id>/model/`.
2. Optionally add `variant.json`:
   ```json
   {
     "name": "Jacket Off",
     "status": "approved",
     "parent_id": "wuwa:yangyang",
     "notes": "Blender outfit edit"
   }
   ```
   Variants with `"status": "approved"` (or omitted `status`) appear immediately in the viewer's **Original vs. Variant** bar and via MCP `list_variants` / `load_character(character_id, variant_id)`.

---

## 5. Adding a New Phoshco-Style Game

1. Add a thin entrypoint `scripts/pull-<game>.ts` calling `runPhoshcoPuller(config, process.argv.slice(2))` from `scripts/lib/pull-phoshco.ts`.
2. Add `"pull:<game>": "node scripts/pull-<game>.ts"` to `package.json`.
3. If the new game introduces a new `game` literal, add it to `CharacterCatalogEntry["game"]` in `src/types/catalog.ts` and `packages/mcp-server/src/protocol.ts`.

---

## 6. Resolving the Local Blender `libhiprt0300264.so` Issue

On Arch/CachyOS systems where `/usr/bin/blender` fails to launch with:

```text
blender: error while loading shared libraries: libhiprt0300264.so: cannot open shared object file
```

Resolve it before running headless Blender conversion or `gacha-model-editor` mesh scripts:

1. **Install/reinstall the matching `hiprt` package** (or check `pacman -F libhiprt0300264.so` / `pacman -S hiprt` if available in your repo).
2. **Or use the official Blender tarball / Flatpak** (`flatpak install flathub org.blender.Blender` or download from `blender.org/download/`) and point `BLENDER_BIN=/path/to/blender` for headless conversion scripts.
3. Verify headless launch:
   ```bash
   blender --background --version
   ```

---

## 7. Standing Up UE4/UE5 Extraction (`gacha-model-editor/extractors/`)

When a game's models are not available in an upstream `.pmx`/`.glb` repo, stand up extraction inside the sibling `gacha-model-editor/extractors/` workspace:

1. **Tooling:** Use **FModel** / **CUE4Parse** (for `.pak`/`.utoc`/`.ucas` UE4/UE5 archives) or **UModel** (`umodel_64`) for SkeletalMesh + Texture2D export.
2. **AES Keys & Mappings:** Store per-game AES keys and `.usmap` mapping files outside git (e.g. `~/.config/gacha-model-editor/keys/`).
3. **Export Pipeline:**
   - Extract SkeletalMesh + textures (Diffuse, Normal, ID/Mask, LightDetail) into a staging directory.
   - Convert `.psk`/`.psa` or `.gltf` in headless Blender (using the fixed `BLENDER_BIN`) to clean `.glb` (or `.pmx` via `blender_mmd_tools`) with normalized scale and standard bone/morph names.
   - Write the output + `meta.json` (or `variant.json`) directly into `$GACHA_ASSETS_ROOT/originals/<game>/<slug>/` or `$GACHA_ASSETS_ROOT/variants/<game>/<slug>/<variant_id>/` so the viewer hot-reloads it immediately.

---

## 8. MCP Server & Companion Verification

```bash
npm run mcp:build
npm run mcp:start    # stdio MCP + ws://127.0.0.1:17890
npm run mcp:test     # end-to-end MCP tool smoke test
```
