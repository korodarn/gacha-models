# Changelog

All notable changes to `gacha-models` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added
- **Native UE Animation Extractor (`tools/cue4-cli/` + `tools/aes/`):**
  - Consolidated AES decryption keys in git-ignored `tools/aes/` (`mongil.aes`, `nte.aes`, `wuwa.aes`, `wuwa.keys.json`) and installed a local `.NET 10 SDK` under `tools/dotnet/`.
  - Built native Linux `CUE4Parse-Natives.so` (with `WITH_ACL`) and a `tools/cue4-cli` utility supporting `GAME_WutheringWaves` and `GAME_NevernessToEverness` (`list` and `export-anim` to `.psa` + rest-pose `.json`).
  - Extracted and converted a native WuWa test animation for **Yangyang** (`Client/Content/Aki/Character/Role/FemaleM/Yangyang/CommonAnim/Stand2.uasset` → `assets/originals/wuwa/yangyang/clips/stand2.glb`, 121 frames / 30.25 FPS / 4.000s, 177 bones, 56 mapped humanoid bones) and registered it in `meta.json` and `catalog.json`.
  - Extracted and converted a native NTE test animation for **Nitsa** (`HT/Content/Characters/Player/078_Nitsa/animation/Movement/char_Nitsa_base_stand_pe.uasset` → `assets/originals/nte/nitsa/clips/stand-pe.glb`, 161 frames / 60.375 FPS / 2.667s, 592 bones) using the stock UE5 fixture `.usmap` bundled in `tools/CUE4Parse`, and registered it in `meta.json` and `catalog.json`.
  - Added higher-movement native test clips: **Yangyang** `Stand1_Action01` (`stand1-action01.glb`, 382 frames / 12.700s, `emote`, up to `101.1°` arm delta) and **Nitsa** `char_Nitsa_base_run` (`run.glb`, 41 frames / 0.667s, `run`, up to `68.0°` calf delta; `char_Nitsa_base_stand_exclusive` was static at `0.0°` so `run` was selected instead).
- **Automated Animation QA Notes:** Added `docs/AUTOMATED_ANIMATION_QA.md` outlining a future two-layer pipeline (deterministic `verify-character.ts` filmstrip + `diagnostics.json` paired with local Qwen 4 visual anomaly triage).
- **WuWa Bone Normalization:** Updated `normalizeHumanoidBoneKey` in `src/viewer/humanoidBoneMap.ts` to map separator-less WuWa `Bip001` bone names (`Bip001Pelvis`, `Bip001LUpperArm`, `Bip001LFinger01`, etc.) with unit tests in `scripts/test-catalog.ts`.
- **P6 (Partial) — Cross-Model `.glb` → PMX Retargeting:** Added `HUMANOID_PARENT_MAP` and `resolveMmdBoneNameForHumanoidKey` in `src/viewer/humanoidBoneMap.ts` and updated `src/viewer/gltfRetargeter.ts`, `src/viewer/gltfAdapter.ts`, `src/viewer/gltfSpringPhysics.ts`, `src/viewer/viewerEngine.ts`, and `src/App.tsx` so pulled AKE/Mongil `.glb` clips can be retargeted onto WuWa/NTE `.pmx` characters in the Clip Picker.
- **Animation State Machine Cross-Fade Reset:** Reset procedural bone overrides (`_wasCustomMotion`) when transitioning into custom motion playback in `src/viewer/animationStateMachine.ts`.
- **Tests:** Added unit tests for `resolveMmdBoneNameForHumanoidKey` and `HUMANOID_PARENT_MAP` acyclicity in `scripts/test-catalog.ts`.

### Known Gaps (P6 Incomplete)
- **NTE Game-Specific `.usmap` Only Needed for Custom Types:** Core `UAnimSequence` / `USkeleton` animations export cleanly with `tools/CUE4Parse/CUE4Parse.Tests/Fixtures/UE5_8/Mappings/CUE4ParseFixtures-Uncompressed.usmap`, though a game-specific Patch 1.5 (`PC_150`) `.usmap` would still be needed for custom Hotta Blueprints/DataTables.
- **NTE IK Helper Bone Collision (`hand_l`/`hand_r`/`foot_l`/`foot_r`):** Nitsa's skeleton lists IK helper bones under `root_hand`/`root_foot` before `Bip001-L/R-Hand`/`Bip001-L/R-Foot`; first-hit-wins matching in `src/viewer/gltfRetargeter.ts` may pick the IK helpers until prioritized or filtered.
- Only two native WuWa test clips (`wuwa:yangyang/stand2`, `wuwa:yangyang/stand1-action01`) and two native NTE test clips (`nte:nitsa/stand-pe`, `nte:nitsa/run`) have been extracted so far; automated multi-character `extract-wuwa` / `extract-nte` scripts are not yet built.
- Cross-skeleton `.glb` → PMX retargeting still needs per-rig polish across all characters.

---

## [2026-12-18] (`9e719cf`)

### Added
- **P6 — Multi-Clip Pulling & Clip Picker UI:**
  - Added `scripts/lib/clipClassifier.ts` to categorize pulled clips (`idle`, `walk`, `run`, `emote`, `combat`).
  - Extended `scripts/pull-ake.ts` and `scripts/pull-mongil.ts` (and `scripts/lib/psaToGlb.ts`) to pull/convert multiple categorized clips into per-character `clips/` and `meta.json`.
  - Added in-viewer Clip Picker UI (`src/App.tsx`, `src/styles.css`, `vite.config.ts`) and MCP support (`packages/mcp-server/src/assetsCatalog.ts`, `protocol.ts`, `server.ts`).
- **P4 / P5 — Cross-Game Actions, Retargeting, & Unified Look-At:**
  - Added `src/viewer/gltfRetargeter.ts` and `src/viewer/humanoidBoneMap.ts` for humanoid `.glb` clip retargeting.
  - Updated `src/viewer/lookAtController.ts` and `src/viewer/endfieldFaceRig.ts` for unified head + eye cursor tracking across WuWa, NTE, AKE, and Mongil.

---

## [2026-12-17] (`6619e53`)

### Added
- **P1 — Error Logging & Copyable Notice:** Added `src/utils/errorLog.ts` and `/assets/__log` formatting for `logs/viewer-errors.log` with an in-app error notice.
- **P2 — Expanded Hitboxes:** Extended `src/viewer/hitboxManager.ts`, `src/viewer/types.ts`, and `src/viewer/animationStateMachine.ts` with leg/foot hitboxes and kick reactions.
- **P3 — In-App Model Puller UI:** Added `src/components/PullModelsModal.tsx`, `src/types/puller.ts`, and `scripts/lib/pullerMiddleware.ts` wired into `vite.config.ts`.
- **Verification Harness:** Added `scripts/verify-character.ts` for multi-angle character screenshots and diagnostics (`logs/verify/`).

---

## [2026-12-15 – 2026-12-16] (`119ec74` – `617bb08`)

### Added
- **Multi-Game Support (`AKE` & `Mongil`):** Added `scripts/pull-ake.ts`, `scripts/pull-mongil.ts`, `scripts/extract-mongil.ts`, `scripts/lib/psaToGlb.ts`, `src/viewer/gltfAdapter.ts`, `src/viewer/gltfSpringPhysics.ts`, `src/viewer/gltfToonPlugin.ts`, `src/viewer/endfieldFaceRig.ts`, and `src/viewer/boneFacialMorphs.ts`.
- **Roadmap & Modding Docs:** Added Section 7 (Post-M8 Roadmap `P1`–`P8`) to `PROJECT_OUTLINE.md` and `docs/OUTFIT_MODDING_AND_BLENDER_MCP.md`.
