# Gacha Models — Revised Architecture & Playtest Roadmap

> **Status:** Architectural decisions finalized; upstream Wuthering Waves (WuWa) assets verified live so we can start immediately without standing up a game-file extractor first. Organized as 8 playable vertical slices (`M1`–`M8`) with a hands-on playtest hand-off after every milestone.

---

## 1. Vision, Quick-Hit Strategy, & Asset Sourcing (Verified Live)

1. **Immediate Quick Hit (WuWa First — Zero Extraction Needed to Start):**
   - Stand up a local 3D model & animation viewer quickly, prioritizing **Wuthering Waves (WuWa)** first, followed by **Neverness to Everness (NTE)**, **Arknights: Endfield (AKE)**, and **Mongil: Star Dive**.
   - **Verified Live WuWa Source (`Phoshco/ww`):**
     - [`wuwa.json`](https://phoshco.github.io/ww/wuwa.json) serves **72 base characters** (61 playable + 11 NPCs/bosses, spanning launch characters such as Rover, Yangyang, Jinhsi, Changli, Shorekeeper, Camellya, Carlotta, Zani, Cartethyia, and Phrolova through newer additions such as Chisa, Mornye, Lynae, Aemeath, Hiyuki, Denia, Lucilla, Hsin, and Anna).
     - [`skins.json`](https://phoshco.github.io/ww/skins.json) serves **30 skins / alternate forms** (including Jinhsi Peach Blossom, Fleurdelys, Changli/Carlotta/Zani/Lynae/Chisa skins, Solar5 outfits, and second-phase variants).
     - **Format:** 99 of 102 entries are standard `.pmx` files (only `Rover (Male)`, `Brant`, and `Lupa` are `.bpmx`), and `babylon-mmd` loads both `.pmx` and `.bpmx` natively.
     - **Major Phase 2 Discovery:** Official Kuro Games Aplaybox MMD releases repackaged in `Phoshco/ww` already include WuWa's UE4 auxiliary shading textures inside per-character `AONMPB/` or `extra/` subdirectories (verified in `Yangyang/AONMPB` and `Changli/Changli/extra`):
       - `*_D.png` (diffuse), `*_N.png` (normal), `*_ID.png` (material ID / ramp selector + metallic/roughness), `*_HM.png` (hair highlight shift mask), `*_HET.png` (face/eye SDF & highlight helper maps), `*_LD.png` (light/AO detail), and `*_Skin.png` (skin LUT).
     - **Starter Pull Approach:** Do **not** clone the full ~6.6 GB `Phoshco/ww` repo up front. Use a targeted CLI pull script (`scripts/pull-wuwa.ts`) that reads `wuwa.json` / `skins.json` and downloads only a selected starter pack (3–5 characters, ~30–80 MB total) + portraits + auxiliary texture folders into git-ignored `assets/originals/wuwa/<slug>/`.
     - **Animations / Motions Strategy:** `Phoshco/ww` ships models with MMD skeletons, rigid-body physics, and built-in PMX facial morphs (blink `まばたき`, expressions, Japanese vowel visemes `あ`/`い`/`う`/`え`/`お`), but not in-game UE4 lobby animations. For the quick hit, ship a built-in **procedural idle** (gentle breathing, subtle sway, automatic blinking) plus drag-and-drop `.vmd`/`.bvmd` playback so models feel alive immediately without waiting on extraction.
   - **Verified Live NTE Source (`Phoshco/nte`):**
     - [`nte.json`](https://phoshco.github.io/nte/nte.json) is also live with `.pmx` models (Zero, Mint, Adler, etc.), so NTE can reuse the exact same puller and MMD loader later.

2. **When Extraction *Is* Needed (Deferred Track — Not a Phase 1–4 Blocker):**
   - Only stand up an extraction pipeline later for:
     1. Native in-game WuWa `.ueanim` lobby/combat animations.
     2. Day-0 / unported WuWa characters or weapons not yet in `Phoshco/ww`.
     3. Target games without public PMX packs (such as **Mongil: Star Dive** UE5 assets, or raw **AKE** assets not sourced via Warfarin/Endfield-Studio packages).
   - Keep extractors inside `gacha-model-editor/extractors/` (e.g., WuWa: FModel / CUE4Parse + `ClostroOffi/wuwa-aes-archive` AES keys + `UEFormat` + `Wuwa_Setup_Wizard` in Blender -> export `.glb`/`.pmx`) rather than bloating `gacha-models`.

3. **In-Game Visual Fidelity, Desktop Companion, & Asset Customization:**
   - **In-Game Visual Fidelity:** Upgrade from flat MMD lighting to anime/cel-shaded quality using the pulled UE4 auxiliary maps (stepped toon ramps, hair highlight shift, Fresnel rim lighting, crisp inverted-hull outlines, face shadow SDFs, eye-through-hair rendering, and physics).
   - **Interactive AI Desktop Companion:** Run as a transparent overlay on CachyOS Wayland (`MangoWC`) with per-pixel click-through on empty space, character dragging, semantic body-part hitboxes (`head`, `face`, `hair`, `torso`, `hand_l`, `hand_r`), and a local MCP server bridging `assistant` + `voicebox` lip-sync.
   - **Immutable Originals vs. Derived Variants:** Keep `originals/` read-only while `gacha-model-editor` produces versioned `variants/` and hot-reloads approved edits back into `gacha-models`.

---

## 2. Ecosystem Mapping Across Projects

| Project | Role & Core Responsibilities | Explicit Boundaries (What It Does *Not* Own) | Integration / Interface |
| :--- | :--- | :--- | :--- |
| **`voicebox`** *(existing)* | Local TTS/STT model playground & evaluation; serves selected character voices. | Does not own conversation state, character cards, or 3D rendering. | Local HTTP/WebSocket API called by `assistant` (returning audio + phoneme/viseme or amplitude timing for lip-sync). |
| **`assistant`** *(existing)* | Core voice/text AI brain: conversation, memory/tracking, roleplay modes, character cards (personality, voice ID, model/variant ID), and MCP client orchestration. | Does not render 3D graphics or edit 3D meshes directly. | Calls `voicebox` for speech; calls `gacha-models` MCP to control the live character and subscribe to/poll user click/drag interactions. |
| **`gacha-models`** *(this repo)* | **Runtime 3D Viewer, Desktop Companion Shell, & Viewer MCP Server.** Owns the Vite + TypeScript + Babylon.js viewport, Tauri 2 Wayland overlay shell, and standalone TypeScript MCP server bridged over local WebSocket. | Read-only consumer of the local asset catalog. Does not perform Blender mesh edits, asset ripping, or manage edit queues. | Reads local asset catalog (`originals/` + approved `variants/`); exposes standalone stdio MCP server bridged via WebSocket to the active browser or Tauri viewport. |
| **`gacha-model-editor`** *(planned new project)* | **Asset Pipeline, Edit Request Queue, & Agent Workbench.** Stores edit requests ("swap outfit", "retarget animation", "fix outline"), dispatches them to Blender/conversion utilities, preserves immutable originals, and outputs versioned derived variants. | Does not act as the daily desktop companion overlay or conversational AI. | Exposes an MCP server for filing/updating/executing edit requests; writes into the shared asset store so `gacha-models` can inspect and compare variants. |
| **`gacha-model-editor/extractors/`** *(deferred until needed)* | Raw game `.pak`/`.uasset`/UE4/UE5 unpacking scripts, AES key tracking, and raw-to-PMX/GLB conversion tools (for WuWa `.ueanim`/day-0 characters, Mongil UE5, AKE, NTE). | Kept inside `gacha-model-editor` rather than `gacha-models` to avoid repo sprawl; not needed for Phase 1–4. | Outputs clean, standardized base models and animations into the shared immutable `originals/` store. |

---

## 3. Resolved Architectural Decisions

### Decision 1 — 3D Engine & Format Strategy: Babylon.js 9 + `babylon-mmd` (1.3+) on Vite + TypeScript + React
- **Single Long-Term Engine (No Prototype Rewrite):** Build straight on **Babylon.js 9 + `babylon-mmd` (1.3+)** with **Vite + TypeScript + React**.
- **Native MMD Feature Set:** Loads both `.pmx` and `.bpmx` models and `.vmd`/`.bvmd` motions out of the box with SDEF skinning, Havok/Bullet WASM rigid-body physics, built-in PMX facial/viseme morphs, and outline rendering.
- **Physics Mode (`MmdWasmInstanceTypeSPR`):** Use the single-threaded physics WASM build (`MmdWasmInstanceTypeSPR`, proven in [sceneBuilder.ts](references/phoshco-model-viewer/src/scene/sceneBuilder.ts)) so we do **not** require `COOP`/`COEP` response headers that break local/cross-origin texture & portrait fetches.
- **Why Not Three.js:** Modern Three.js (r170+) removed `MMDLoader`, and bulk-converting WuWa `.pmx` models to `.glb`/`.vrm` in Blender drops SDEF skinning, breaks MMD skirt/hair rigid-body physics, and is currently blocked locally by a broken `/usr/bin/blender` shared library dependency (`libhiprt0300264.so`).
- **Multi-Game Extensibility (`CharacterAdapter`):** Babylon natively loads `.glb`/`.gltf` (`@babylonjs/loaders/glTF`) in the same `Scene`. Define a thin `CharacterAdapter` interface (`load`, `setPose`, `playMotion`, `setMorph`, `getBoneWorldMatrix`, `getHitZones`, `dispose`) backed by:
  - `MmdCharacterAdapter` (Phase 1+: WuWa, NTE, `.pmx`/`.bpmx` + `.vmd`/`.bvmd`)
  - `GltfCharacterAdapter` (Phase 5: AKE, Mongil, Blender-exported variants in `.glb`)
- **Phase 2 Custom Shading:** Implement a clean-room `WuWaToonMaterialPlugin` (Babylon `MaterialPluginBase` or custom `IMmdMaterialBuilder`) that auto-discovers and binds sibling `AONMPB/` / `extra/` maps (`_N`, `_ID`, `_HM`, `_HET`, `_LD`, `_Skin`) while preserving `babylon-mmd` SDEF skinning, morph targets, and outlines.

### Decision 2 — Desktop Companion Shell on CachyOS Wayland (`MangoWC`) & Live MCP Bridge
- **Verified Target Host:** CachyOS Linux running pure Wayland (`XDG_SESSION_TYPE=wayland`, `WAYLAND_DISPLAY=wayland-0`, empty `DISPLAY`) under **`MangoWC`** (`XDG_CURRENT_DESKTOP=mango`, wlroots-based).
- **Wayland Windowing Constraint:** Standard XDG toplevel windows on Wayland cannot arbitrarily self-position `(x, y)`, guarantee always-on-top across compositors, or reliably perform per-pixel click-through.
- **Two-Stage Rollout:**
  1. **Phases 1–2 (Browser First):** Pure Vite web app at `localhost` with dark/light/transparent checkerboard backdrop toggles so visual, physics, and shader iteration has zero desktop-shell friction.
  2. **Phase 3 (Tauri 2 + `gtk-layer-shell`):** Wrap the web app in **Tauri 2** using **`gtk-layer-shell` (`zwlr_layer_shell_v1`)** on the overlay layer (`MangoWC` wlroots support), transparent WebView background, and **dynamic Wayland/GTK input-region masking** (`wl_surface.set_input_region` updated from the character's screen-space bounds/alpha mask so empty pixels pass clicks cleanly to windows underneath while the character stays clickable and draggable). Moving the companion repositions the character within the overlay canvas (or adjusts layer margins), enabling deterministic `move_character(x, y, scale)`. Keep a fallback frameless transparent window mode for non-layer-shell compositors / Windows.
- **MCP <-> Viewport Bridge:** Run a standalone lightweight TypeScript MCP server (`@modelcontextprotocol/sdk`) over stdio that bridges JSON-RPC commands and interaction events over local WebSocket (`ws://127.0.0.1:<port>`) to whichever viewport is currently connected (browser tab in Phases 1–2 or Tauri overlay in Phase 3+). Live screenshots (`capture_frame`) read directly from the active WebGL canvas (`canvas.toDataURL`) without launching headless Playwright.

### Decision 3 — Shared Asset Catalog & `gacha-model-editor` Contract
- **Configurable Root:** `GACHA_ASSETS_ROOT` defaults to `./assets` during local development and points to `~/.local/share/gacha-models/` once shared across `gacha-models`, `gacha-model-editor`, and `assistant`.
- **Directory Layout:**
  ```text
  $GACHA_ASSETS_ROOT/
    catalog.json
    originals/<game>/<slug>/
      meta.json
      portrait.png
      model/            # immutable .pmx/.bpmx/.glb + textures + AONMPB/extra maps
    variants/<game>/<slug>/<variant_id>/
      variant.json      # parent_id, request_id, created_at, status, notes
      model/            # derived outfit/shader/mesh variant
    motions/
      shared/           # reusable .vmd/.bvmd dances, idles, reactions
      <game>/<slug>/    # character-specific clips
    requests/
      <request_id>.json # lifecycle: pending -> in_progress -> needs_review -> approved | rejected
  ```
- **Git Hygiene:** Keep [assets/icon.svg](assets/icon.svg) tracked in git, and update [.gitignore](.gitignore) in M1 to ignore `assets/originals/`, `assets/variants/`, `assets/motions/`, `assets/requests/`, and `assets/catalog.json`.

### Decision 4 — Licensing Posture
- Keep `gacha-models` clean-room **MIT**.
- Treat `references/endfield-studio` (AGPL-3.0, with GPL-3.0 ports in [effToonMaterial.ts](references/endfield-studio/apps/studio-desktop/src/viewer/effToonMaterial.ts) and [faceRig.ts](references/endfield-studio/apps/studio-desktop/src/viewer/faceRig.ts)) strictly as architectural and visual inspiration—**do not copy-paste code** from GPL/AGPL files into `gacha-models`.
- Keep pulled Kuro Games MMD models strictly local/git-ignored for personal, non-commercial use in accordance with Kuro Games' distribution terms.

### Known Local & Reference Pitfalls to Respect
1. **Do Not Copy `phoshco-model-viewer`'s Post-Load Freeze:** [sceneBuilder.ts](references/phoshco-model-viewer/src/scene/sceneBuilder.ts#L856-L872) sets `mesh.isPickable = false` and `scene.skipPointerDownPicking = true` after load, which breaks Phase 3 raycasting/petting. Keep hit-testing working via bone-attached invisible hitbox colliders queried with a dedicated picking predicate.
2. **Local Blender Packaging Issue:** `/usr/bin/blender` currently fails to launch (`libhiprt0300264.so: cannot open shared object file`). This does **not** block M1–M7 (since `Phoshco/ww` already ships ready-to-load `.pmx`/`.bpmx` models), but must be resolved before Blender-based extraction or mesh editing in `gacha-model-editor` (M8+).

---

## 4. Reference Repositories Summary (`references/`)

All five reference repositories are cloned into `references/` (git-ignored via [.gitignore](.gitignore)):

1. **`phoshco-model-viewer` (`Phoshco/model-viewer`, MIT):**
   - Verified proof that `Phoshco/ww` (`wuwa.json` + `skins.json`) and `Phoshco/nte` (`nte.json`) serve ready-to-render `.pmx`/`.bpmx` character assets.
   - Good reference for `babylon-mmd` material alpha handling ([sceneBuilder.materials.ts](references/phoshco-model-viewer/src/sceneBuilder.materials.ts)) and `MmdWasmInstanceTypeSPR` single-threaded physics ([sceneBuilder.ts](references/phoshco-model-viewer/src/scene/sceneBuilder.ts)).
   - Pitfall noted above: freezes picking globally after load.
2. **`babylon-mmd-viewer` (`noname0310/babylon-mmd-viewer`, MIT):**
   - Cleanest reference for Babylon.js 9 + `babylon-mmd` 1.3.0 ([package.json](references/babylon-mmd-viewer/package.json), [modelLoader.ts](references/babylon-mmd-viewer/src/Viewer/modelLoader.ts), [viewerScene.ts](references/babylon-mmd-viewer/src/Viewer/viewerScene.ts)): explicit `ModelLoader` lifecycle, `disposeModel()` texture ref-counting, and `MmdWasmRuntime` setup without multi-game UI clutter.
3. **`endfield-studio` (`Arborsm/Endfield-Studio`, AGPL-3.0):**
   - Architectural inspiration for Tauri 2 desktop framing ([tauri.conf.json](references/endfield-studio/apps/studio-desktop/src-tauri/tauri.conf.json)), `FastMCP` tool shape ([__main__.py](references/endfield-studio/studio/mcp/__main__.py)), and anime cel-shading feature checklist (ramps, rim lights, face SDF, eye-through-hair, outlines). Clean-room reimplementation only due to AGPL-3.0 / GPL-3.0.
4. **`endfield-research-kit` (`Variante/endfield_research_kit`, MIT):**
   - Reference for local asset cataloging, material/shader metadata inspection, and serving extracted textures/models locally ([assets.js](references/endfield-research-kit/webui/assets.js)).
5. **`hsr-model-show` (`YCL0609/HSR-model-show`, MIT):**
   - Lightweight vanilla Three.js + `ammo.wasm.js` comparison reference ([3d.js](references/hsr-model-show/js/3d.js)); confirms `babylon-mmd` is far more complete for modern `.pmx`/`.bpmx` + `.bvmd` + SDEF playback.

---

## 5. Playable-Handoff Milestone Roadmap (`M1`–`M8`)

### Development Rhythm (Playtest Loop)
Every milestone ships as a small, runnable vertical slice using this loop:
> **Implement Milestone -> Handoff (`npm run dev` / launch command + playtest checklist) -> You Play With It -> Feedback -> Quick Adjustment Pass (or "Next") -> Next Milestone.**

---

### Phase 1 — Quick Hit: Local WuWa Model Viewer

#### **M1 — Starter WuWa Puller + First Live Viewer**
- **Goal:** Pull a lightweight starter pack of WuWa characters locally and view/orbit/switch them in a clean browser viewport.
- **Deliverables:**
  - Update [.gitignore](.gitignore) for `assets/originals/`, `assets/variants/`, `assets/motions/`, `assets/requests/`, and `assets/catalog.json` (keeping [assets/icon.svg](assets/icon.svg) tracked).
  - Scaffold Vite + TypeScript + React + Babylon.js 9 + `babylon-mmd` 1.3+ app with clean `CharacterAdapter` / `MmdCharacterAdapter` boundary and proper resource disposal (`disposeModel` texture ref-counting).
  - Build targeted CLI puller (`scripts/pull-wuwa.ts`) fetching selected characters/skins from `Phoshco/ww` (`wuwa.json` / `skins.json`), portraits, `.pmx`/`.bpmx`, base textures, and sibling `AONMPB/` / `extra/` maps into `assets/originals/wuwa/<slug>/` + `assets/catalog.json`.
  - Minimal floating HUD: character/skin picker (with portraits), orbit/zoom/pan + reset camera button, dark/light/transparent-checkerboard backdrop toggle.
- **Playtest Handoff (What You Play With):**
  - Run `npm run pull:wuwa -- --starter` and `npm run dev`.
  - Open localhost, swap between the 3–5 pulled WuWa characters (and any pulled skin), inspect textures/alpha/silhouette, test camera framing & backdrop toggles, and report what characters or UI/camera feels off.
- **Recommended Model:** **Orchestrator (Neon)** to scaffold cleanly and nail `babylon-mmd` + Vite + WASM bundling; **Gemini 4 Hydrogen** for follow-up UI tweaks or expanding puller CLI flags/characters.

#### **M2 — Motion, Physics, Procedural Idle, & Expression Playground**
- **Goal:** Make characters move, blink, emote, and react to physics immediately—even before pulling/extracting any in-game animations.
- **Deliverables:**
  - Toggleable `MmdWasmPhysics` (`MmdWasmInstanceTypeSPR`) with floor collider so hair/skirts/ribbons settle and swing naturally.
  - Built-in **Procedural Idle** controller (subtle chest/spine breathing, gentle weight sway, natural randomized eye blinks via PMX `まばたき`).
  - **Expression & Morph Drawer:** Quick preset buttons (Neutral, Happy, Shy, Surprised, Wink, Angry, Sad mapped safely to each model's available PMX morph names) + live sliders for facial morphs and mouth vowel visemes (`あ`/`い`/`う`/`え`/`お`).
  - Local / drag-and-drop `.vmd` and `.bvmd` motion loader with play/pause, timeline scrub, speed slider, and loop toggle.
- **Playtest Handoff (What You Play With):**
  - Toggle physics on/off while orbiting, verify the character breathes and blinks naturally in idle, click through expression & vowel morph sliders, and drop a `.vmd`/`.bvmd` dance/motion file onto the window.
- **Recommended Model:** **Orchestrator (Neon)** to wire `MmdWasmPhysics` + procedural bone/morph layering cleanly without overwriting `.vmd` motion; **Gemini 4 Hydrogen** for UI polish and refining expression preset mappings after playtesting.

---

### Phase 2 — In-Game WuWa Visual Fidelity

#### **M3 — WuWa Toon Shader v1 (Aux Map Auto-Discovery + Cel Shading)**
- **Goal:** Replace flat MMD shading with clean-room WuWa anime cel-shading driven by the `AONMPB/` / `extra/` maps already sitting in `Phoshco/ww`.
- **Deliverables:**
  - Clean-room `WuWaToonMaterialPlugin` + texture auto-discovery (`_N` normal, `_ID` material ramp/metallic mask, `_HM` hair highlight mask, `_LD` AO/light detail, `_Skin` LUT).
  - Stepped cel shadow ramp with soft terminator control, hair angel-ring specular shift (`_HM`), Fresnel rim light, and crisp distance-scaled inverted-hull outlines.
  - Live **Raw MMD vs. WuWa Toon** comparison toggle + collapsible shader tuning drawer (light azimuth/elevation, shadow softness, rim intensity, outline width).
- **Playtest Handoff (What You Play With):**
  - Flip back and forth between Raw MMD and WuWa Toon on multiple characters, drag light angle & outline sliders, and verify hair/metal/cloth/skin separate cleanly.
- **Recommended Model:** **Orchestrator (Neon)** for the Babylon custom shader / `MaterialPluginBase` + SDEF/morph compatibility; **Gemini 4 Hydrogen** for post-playtest shader preset tuning and drawer controls.

#### **M4 — Face SDF Shadows, Eye-Through-Hair, & Studio Polish**
- **Goal:** Nail close-up facial quality and overlay-ready presentation.
- **Deliverables:**
  - Head-bone-aligned **Face SDF shadow shading** driven by `_HET` / face normal smoothing so nose/cheek shadows stay clean at all light angles.
  - **Eye & brow-through-hair** subtle stencil/depth-alpha pass so eyes stay readable behind front bangs.
  - Post-processing & grounding: ACES tone mapping, subtle bloom, FXAA, soft transparent-friendly contact shadow disc under feet, and curated lighting presets (Daylight, Studio Soft, Night Neon, Transparent Overlay).
- **Playtest Handoff (What You Play With):**
  - Zoom in on the face, spin the directional light 360° around the character to verify smooth anime face shadows, inspect bangs over eyes, and test transparent overlay lighting presets.
- **Recommended Model:** **Orchestrator (Neon)** for face SDF coordinate space math and render-pass/stencil ordering; **Gemini 4 Hydrogen** for lighting preset polish and post-playtest adjustments.

---

### Phase 3 — Desktop Companion Shell & Interactivity (Wayland / MangoWC)

#### **M5 — Cursor Look-At, Body Hitboxes, & Animation State Machine (Browser First)**
- **Goal:** Prove all interactive companion behaviors cleanly in the browser before touching Wayland windowing.
- **Deliverables:**
  - Smooth damped **head + eye look-at cursor** tracking (respecting anatomical yaw/pitch clamps).
  - Bone-attached semantic **hitbox zones** (`head`, `face`, `hair`, `torso`, `hand_l`, `hand_r`) queried with a dedicated raycast predicate—without blocking orbit or dragging.
  - Click/pet/drag interaction events emitting structured payloads (`on_part_clicked`, `on_part_petted`, `on_drag_start`, `on_drag_end`) + instant visual reaction hooks (happy/shy expression + subtle head-tilt/wave).
  - Lightweight **Animation State Machine** (`idle` <-> `reacting` <-> `speaking` <-> `custom_motion`) with smooth cross-fade blending.
- **Playtest Handoff (What You Play With):**
  - Move cursor around screen to see eyes/head follow; click head to trigger headpat reaction; drag character around viewport; watch reactions blend smoothly back to idle.
- **Recommended Model:** **Orchestrator (Neon)** for quaternion look-at bone overrides + hitbox picking + blending state machine; **Gemini 4 Hydrogen** for tuning reaction presets, click thresholds, and debug event HUD.

#### **M6 — Tauri 2 Wayland Overlay Shell (`wlr-layer-shell` + Click-Through)**
- **Goal:** Float the character directly over your CachyOS `MangoWC` desktop with empty pixels passing clicks through to underlying windows.
- **Deliverables:**
  - Tauri 2 desktop crate (`src-tauri/`) configured with `gtk-layer-shell` (`zwlr_layer_shell_v1`) overlay mode on Wayland + frameless transparent window fallback.
  - Transparent WebView + **dynamic input-region masking** (`wl_surface.set_input_region` synced to the character's screen-space silhouette/bounds) so clicks outside the character hit your terminal/editor/browser behind it.
  - Drag-character-to-reposition on desktop, character scale shortcut/slider, always-on-top / pin toggle, and minimal tray/context menu to open controls or quit.
- **Playtest Handoff (What You Play With):**
  - Launch the desktop shell over your terminal/browser on `MangoWC`, click through empty space onto underlying windows, drag the character to a corner of the screen, resize her, and headpat her while working.
- **Recommended Model:** **Orchestrator (Neon)** for Rust/GTK/Wayland `gtk-layer-shell` + input-region synchronization; **Gemini 4 Hydrogen** for tray menu polish, packaging scripts, and layout tweaks.

---

### Phase 4 — MCP Server & `assistant` / `voicebox` Integration

#### **M7 — Standalone MCP Server, Live WebSocket Bridge, & Lip-Sync**
- **Goal:** Let `assistant` control the live on-screen companion and sync mouth movement with `voicebox` speech.
- **Deliverables:**
  - Standalone TypeScript stdio MCP server (`packages/mcp-server/`) using `@modelcontextprotocol/sdk`, communicating with the active browser or Tauri viewport over `ws://127.0.0.1:<port>`.
  - Core MCP tools:
    - `list_characters()` / `list_variants(character_id)`
    - `load_character(character_id, variant_id?)`
    - `play_animation(clip_id, loop?, blend_ms?)`
    - `set_expression(preset, weight?, duration_ms?)`
    - `set_speaking_state(active, amplitude_or_viseme?)` (driving PMX `あ`/`い`/`う`/`え`/`お` mouth morphs synced to `voicebox` audio/viseme envelopes)
    - `move_character(x, y, scale?)` / `set_camera(preset)`
    - `get_viewer_state()` / `poll_interactions()` (returns queued click/pet/drag events since last poll)
    - `capture_frame()` (returns PNG directly from the active WebGL canvas)
- **Playtest Handoff (What You Play With):**
  - Connect your AI client (or run the included MCP test script) while the viewer/companion is running: switch characters, trigger expressions, drive a simulated `voicebox` speaking envelope, read back headpat events, and capture a live frame.
- **Recommended Model:** **Orchestrator (Neon)** for the WebSocket protocol, MCP schema design, and viseme lip-sync smoothing; **Gemini 4 Hydrogen** for adding extra tool presets or test scripts.

---

### Phase 5 — Multi-Game Expansion, `gacha-model-editor` Sync, & Deferred Extractors

#### **M8 — Shared Catalog Hot-Reload, NTE / GLB Support, & Optional Extractors**
- **Goal:** Expand beyond WuWa `.pmx` into NTE, `.glb` models (AKE, Mongil, Blender variants), and live sync with `gacha-model-editor`.
- **Deliverables:**
  - Watch `catalog.json` / `variants/` (under `GACHA_ASSETS_ROOT`) for newly approved variants and support an in-viewer **Original vs. Variant** compare toggle.
  - Extend CLI puller to **NTE** (`https://phoshco.github.io/nte/nte.json`).
  - Implement `GltfCharacterAdapter` for `.glb`/`.gltf` characters (AKE, Mongil, Blender-edited variants) sharing the same hitboxes, look-at, state machine, and MCP tools.
  - Author `docs/WORKFLOWS.md` runbooks for adding games, converting assets, and (when needed) standing up UE4/UE5 extraction inside `gacha-model-editor/extractors/` (first resolving the local `libhiprt0300264.so` Blender issue if Blender conversion is used).
- **Playtest Handoff (What You Play With):**
  - Pull an NTE character or load a `.glb` character alongside WuWa models, drop a mock variant into `variants/` and watch hot-reload + original/variant comparison work.
- **Recommended Model:** **Orchestrator (Neon)** for `GltfCharacterAdapter` bone/morph normalization; **Gemini 4 Hydrogen** for the NTE puller extension, `docs/WORKFLOWS.md`, and catalog tests.

---

## 6. Model Selection Guide: `Orchestrator (Neon)` vs. `Gemini 4 Hydrogen`

Use this quick decision table across milestones and post-playtest iteration loops:

| Situation / Task | Best Model | Why |
| :--- | :--- | :--- |
| **Starting M1, M3, M4, M5, M6, or M7** | **`Orchestrator (Neon)`** | Complex multi-file architecture, Babylon `MaterialPluginBase` GLSL + SDEF/morph hooks, Face SDF math, `gtk-layer-shell` + Wayland input regions, and WebSocket/MCP contracts benefit from Neon planning + automatic execution delegation. |
| **Post-playtest UI / control / preset tweaks** | **`Gemini 4 Hydrogen`** | After you play with a milestone and ask to move buttons, adjust defaults, add camera/lighting presets, or tweak expression mappings, Hydrogen is faster and cheaper with tight, clear edits. |
| **Puller extensions & adding characters/games (`M1`, `M8`)** | **`Gemini 4 Hydrogen`** | Once `scripts/pull-wuwa.ts` exists, adding CLI flags, pulling more WuWa characters/skins, or adding `Phoshco/nte` follows an established pattern. |
| **Shader / physics / compositor debugging** | **`Orchestrator (Neon)`** | If a texture channel looks wrong, hair physics explode, or MangoWC swallows/blocks clicks, switch back to Neon for root-cause diagnosis. |
| **Docs, runbooks, & unit tests (`M8`)** | **`Gemini 4 Hydrogen`** | Well-scoped documentation (`docs/WORKFLOWS.md`) and test additions execute cleanly on Hydrogen. |

**Playtest Rhythm Rule of Thumb:**
- Stay on **`Orchestrator (Neon)`** when starting a new milestone (`M1` -> `M8`) or debugging rendering/physics/Wayland quirks.
- Switch to **`Gemini 4 Hydrogen`** for quick back-and-forth polish passes after playtesting a working build.

---

## 7. Post-M8 Roadmap: Consistency, Puller UI, New Interactions, & Scenes (Easiest -> Hardest)

Now that the core viewer, Tauri Wayland overlay, MCP bridge, and multi-game adapters (`wuwa`, `nte`, `ake`, `mongil`) are in place, the following additions are prioritized from **easiest to hardest** to evolve the app into a more consistent, customizable "gacha pet" & scene viewer.

### Prioritized Summary

| Priority | Addition | Status | Complexity | Primary Files / Areas | Recommended Model |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **P1** | Error Logging Polish & Copyable Log Notice | **Done** | **Easiest** | `vite.config.ts`, `src/App.tsx`, `src/utils/errorLog.ts`, `logs/viewer-errors.log` | **`Gemini 4 Hydrogen`** |
| **P2** | Expanded Hitboxes (Feet / Legs) & Kick Reactions | **Done** | **Easy** | `src/viewer/hitboxManager.ts`, `src/viewer/animationStateMachine.ts`, `src/viewer/types.ts` | **`Gemini 4 Hydrogen`** |
| **P3** | In-App Model Puller & Importer UI (`--list` + Import All) | **Done** | **Easy–Medium** | `src/components/PullModelsModal.tsx`, `scripts/lib/pullerMiddleware.ts`, `vite.config.ts`, `scripts/pull-*.ts` | **`Gemini 4 Hydrogen`** *(Neon if process-streaming/Tauri IPC gets complex)* |
| **P4** | Cross-Game Action Consistency (`wave`, Arm Poses, Bone Normalization) | **Done** | **Medium** | `src/viewer/animationStateMachine.ts`, `src/viewer/boneMatcher.ts` | **`Orchestrator (Neon)`** *(Hydrogen for extra pose presets)* |
| **P5** | Unified Look-At Cursor (Head + Eyes Together Across All 4 Games) | **Done** | **Medium** | `src/viewer/lookAtController.ts`, `src/viewer/endfieldFaceRig.ts` | **`Orchestrator (Neon)`** *(Hydrogen for Mongil bone patterns & sliders)* |
| **P6** | Pulling & Mapping Additional Animations (WuWa, NTE, AKE, Mongil) | **Done (Incomplete)** — AKE/Mongil multi-clip pulling, Clip Picker UI, & `.glb` retargeting (incl. `.glb` → PMX) implemented; native WuWa/NTE animations not yet pulled/mapped and retargeting needs polish | **Medium–Hard** | `scripts/pull-ake.ts`, `scripts/pull-mongil.ts`, `src/viewer/gltfRetargeter.ts`, `src/viewer/humanoidBoneMap.ts`, `assets/motions/` | **`Gemini 4 Hydrogen`** *(puller/UI)* / **`Orchestrator (Neon)`** *(retargeting)* |
| **P7** | Clothing Separation Assessment & External Skin / Outfit Loading | **Pending** | **Hard** | `src/viewer/`, `assets/variants/`, `gacha-model-editor`, [OUTFIT_MODDING_AND_BLENDER_MCP.md](docs/OUTFIT_MODDING_AND_BLENDER_MCP.md) | **`Gemini 4 Hydrogen`** *(inspector/importer/Blender MCP runs)* / **`Orchestrator (Neon)`** *(mesh/material swaps & `bpy` template)* |
| **P8** | 3D Background Scenes, Environments, & Walking / Full Idle Mode | **Pending** | **Hardest** | `src/viewer/viewerEngine.ts`, `assets/scenes/`, `references/endfield-studio` | **`Orchestrator (Neon)`** *(Hydrogen for extra stage presets)* |

---

### P1 (Easiest) — Error Logging Polish & Copyable Log Notice
- **Current State:** `vite.config.ts` already exposes `POST /assets/__log` writing to `logs/viewer-errors.log`, and `src/App.tsx` posts some errors there.
- **Goal:** Make every failure (model load, shader compile, pull script, adapter mismatch, WebSocket/MCP error) log with a clear area tag (`[viewer]`, `[puller]`, `[adapter]`, `[shader]`, `[mcp]`) and surface a non-intrusive toast/banner in the UI.
- **Deliverables:**
  - Standardize log format in `logs/viewer-errors.log` with area tags and timestamps.
  - Add an in-app error notice toast with a **"Copy Log Ref"** button that copies the exact log file path, area tag, timestamp, and short error summary to the clipboard so it can be pasted straight into chat for targeted fixes.
- **Recommended Model:** **`Gemini 4 Hydrogen`** — self-contained UI toast + log formatting.

### P2 (Easy) — Expanded Body Hitboxes (Feet / Legs) & Kick Reactions
- **Current State:** `src/viewer/hitboxManager.ts` defines 6 zones (`head`, `face`, `hair`, `torso`, `hand_l`, `hand_r`). All 4 game rigs already expose foot/leg bones (`左足首`/`右足首`, `Bip001_L_Foot`/`Bip001_R_Foot`, `*-L-Foot`/`*-R-Foot`).
- **Goal:** Add lower-body interaction targets so clicking/poking feet or legs triggers playful reactions.
- **Deliverables:**
  - Extend `BodyPartId` (`src/viewer/types.ts`) and `HITBOX_SPECS` (`src/viewer/hitboxManager.ts`) with `foot_l`, `foot_r` (and optionally `leg_l`, `leg_r`).
  - Add `kick_l` / `kick_r` procedural reactions in `animationStateMachine.ts` and forward the new part IDs through `poll_interactions` / MCP.
- **Recommended Model:** **`Gemini 4 Hydrogen`** — follows the existing `HITBOX_SPECS` pattern (best implemented alongside or right after P4 so kicks work across all rigs).

### P3 (Easy–Medium) — In-App Model Puller & Importer UI
- **Current State:** All 4 pull scripts (`scripts/pull-wuwa.ts`, `scripts/pull-nte.ts`, `scripts/pull-ake.ts`, `scripts/pull-mongil.ts`) already support `--list` on the CLI, but there is no in-app UI to browse or pull models.
- **Goal:** Let users discover, select, and pull models directly from the viewer without opening a terminal.
- **Deliverables:**
  - Add a **"Pull / Import Models"** button in the HUD opening a modal/drawer.
  - Game selector (`WuWa`, `NTE`, `AKE`, `Mongil`) that runs the corresponding `--list` catalog query, shows available models/skins with search/filter and "Already Pulled" badges.
  - Per-character checkboxes + **"Pull Selected"** and **"Import All"** actions, streaming live progress (including extraction/conversion steps for Mongil) and routing any failures to `logs/viewer-errors.log` with a copyable error notice.
- **Recommended Model:** **`Gemini 4 Hydrogen`** for the modal UI and Vite dev-middleware endpoints wrapping the existing pull scripts; switch to **`Orchestrator (Neon)`** if Tauri production-build sidecar spawning or cancellation requires Rust IPC work.

### P4 (Medium) — Cross-Game Action Consistency (`wave`, Arm Poses, & Bone Normalization)
- **Root Cause Found:** `src/viewer/animationStateMachine.ts` (`_computeReactionPose()` and `_computeSpeakingPose()`) currently hardcodes Japanese MMD bone names (`"頭"`, `"首"`, `"上半身"`, `"左肩"`, `"左腕"`, `"左ひじ"`, etc.). As a result, `wave_l`/`wave_r`, `headpat`, `face_poke`, `torso_poke`, `nod`, and `shake_head` work on WuWa/NTE (`.pmx`) but do nothing on AKE (`Bip001_*`) and Mongil (`<Char>-L-UpperArm`, etc.).
- **Goal:** Make every reaction and standing pose work consistently across all 4 games, and add selectable arm/standing pose variations.
- **Deliverables:**
  - Refactor `animationStateMachine.ts` to resolve canonical bone roles (`head`, `neck`, `spine_upper`, `shoulder_l/r`, `upper_arm_l/r`, `forearm_l/r`, `thigh_l/r`, `calf_l/r`, `foot_l/r`) via `src/viewer/boneMatcher.ts`, with per-rig rest-pose axis normalization so rotations bend the same direction on MMD, Bip001/UE, and Mongil skeletons.
  - Add selectable **Standing & Arm Pose Presets** (`stand_neutral`, `arms_relaxed`, `arms_crossed`, `hand_on_hip`, `wave_l`, `wave_r`, `wave_overhead`) that blend cleanly with `ProceduralIdleController`.
- **Recommended Model:** **`Orchestrator (Neon)`** for the cross-rig quaternion/local-axis normalization math; **`Gemini 4 Hydrogen`** for adding extra pose presets and HUD buttons once the normalizer is in place.

### P5 (Medium) — Unified Look-At Cursor (Head + Eyes Together Across All 4 Games)
- **Root Cause Found:**
  - `src/viewer/lookAtController.ts` only rotates `LEFT_EYE_CANDIDATES` / `RIGHT_EYE_CANDIDATES` (`["左目", "eye_l", ...]`), which matches WuWa/NTE `.pmx` models.
  - **Mongil** (`Verna_Face.gltf`) has eye bones named `Verna_L_Bn_Eye_Low` / `Verna_R_Bn_Eye_Low`, which miss the exact-name candidate list.
  - **AKE** (`face.json`) does not use simple eye-bone rotation; it drives gaze via `EndfieldFaceRig` pose controls (`eye_offset_u/d/l/r_{L,R}_ctrl`).
- **Goal:** Give every character natural, consistent **head + eye** cursor tracking.
- **Deliverables:**
  - Expand `lookAtController.ts` with pattern matching for Mongil eye bones (`*_L_Bn_Eye*` / `*_R_Bn_Eye*`).
  - Add a gaze-offset hook on `EndfieldFaceRig` (`src/viewer/endfieldFaceRig.ts`) so AKE characters smoothly blend `eye_offset_{u,d,l,r}_{L,R}_ctrl` alongside head/neck rotation.
  - Normalize head vs. eye tracking weights across all 4 games and expose Head Weight / Eye Weight sliders in the HUD.
- **Recommended Model:** **`Orchestrator (Neon)`** for `EndfieldFaceRig` gaze blending and coordinate calibration; **`Gemini 4 Hydrogen`** for Mongil bone-pattern matching and UI sliders.

### P6 (Medium–Hard) — Pulling & Mapping Additional Animations (WuWa, NTE, AKE, Mongil)
- **Current State & Upstream Opportunities:**
  - **AKE (`studio.warfarin.wiki`):** `scripts/pull-ake.ts` currently downloads only a single `idle.glb` from each operator's `clipsFile` (`clipsList`), even though upstream serves many clips (team idles, dialog loops, combat/walk/run/emotes).
  - **Mongil:** `scripts/pull-mongil.ts` + `scripts/lib/psaToGlb.ts` currently convert only one idle `.psa` -> `idle.glb`, while `Manifest_UFSFiles_Win64.txt` lists additional animation assets.
  - **WuWa / NTE:** `assets/motions/shared/` is already part of the catalog layout for reusable `.vmd`/`.bvmd` clips (leverages `references/phoshco-model-viewer` / `references/babylon-mmd-viewer` motion playback).
- **Goal:** Expand the animation library per character and support cross-model animation reuse where rigs are compatible.
- **Deliverables:**
  - Update `pull-ake.ts` and `pull-mongil.ts` to pull/convert multiple categorized clips (`idle`, `walk`, `run`, `emote`, `combat`) into `originals/<game>/<slug>/clips/` and list them in `meta.json`.
  - Add an in-viewer **Animation / Clip Picker** (per-character clips + `assets/motions/shared/`).
  - Investigate and implement bone-name retargeting so compatible humanoid `.glb` clips can play across AKE/Mongil characters (and explore `.vmd` <-> humanoid mapping).
- **Recommended Model:** **`Gemini 4 Hydrogen`** for extending `pull-ake.ts` / `pull-mongil.ts` and building the clip picker UI; **`Orchestrator (Neon)`** for cross-skeleton animation retargeting.

### P7 (Hard) — Clothing Separation Assessment & External Skin / Outfit Loading
- **Mesh & Material Separation Assessment (Verified in Pulled Assets):**
  - **AKE (`.glb`):** **High separation.** Materials are cleanly split (e.g., `M_actor_ardelia_cloth_01..05`, `_fur_01/02`, `_hair_01/02/t_01`, `_face_01`, `_body_01`, `_iris_01`), making material/part toggling, recoloring, and texture/part overrides straightforward.
  - **Mongil (`.gltf`):** **High separation.** Materials are cleanly split (`*_Cloth_MI`, `*_Tights_MI`, `*_Hair_MI`, `*_BangsHair_MI`, `*_Body_MI3`, `*_Face_MI3`).
  - **WuWa / NTE (`.pmx`):** **Moderate separation.** PMX material groups separate hair, face, eyes, and outfit layers, but base body geometry underneath clothing is often culled in-game—meaning full outfit swaps usually require loading a complete external skin `.pmx`/`.glb` rather than simply hiding a jacket/skirt mesh.
- **Goal:** Inspect separable parts in-viewer and support loading external community skins/outfits cleanly.
- **Deliverables:**
  - Add a **Material / Sub-Mesh Inspector** panel to toggle visibility and inspect texture slots per material (assessing outfit separability per character).
  - Add an **"Import External Skin / Variant"** flow that packages external `.pmx`/`.glb` models or texture-override packs into `assets/variants/<game>/<slug>/<variant_id>/`, leveraging the existing `variants-index.json` + SSE `__watch` hot-reload in `vite.config.ts`.
  - Defer true cross-mesh clothing kitbashing/refitting to `gacha-model-editor` (Blender pipeline, see [OUTFIT_MODDING_AND_BLENDER_MCP.md](docs/OUTFIT_MODDING_AND_BLENDER_MCP.md) for WWMI/NEMI repo landscape, un-culled base-body sourcing, hybrid head/body grafting, and Blender MCP model selection).
- **Recommended Model:** **`Gemini 4 Hydrogen`** for the Material Inspector UI, variant-import flow, and running parameterized Blender MCP scripts; **`Orchestrator (Neon)`** for runtime texture/material-override swapping and authoring the initial reusable `bpy` kitbashing scripts.

### P8 (Hardest) — 3D Background Scenes, Environments, & Walking / Full Idle Mode
- **Reference Inspiration:** `references/endfield-studio` already demonstrates self-contained stage `.glb` loading (`studioStage.ts` with custom wall ramp & floor SDF lines) and studio cyclorama gradients (`stageBackdrop.ts`), and `references/endfield-research-kit` includes 3D map/encounter scenes (`webui/src/features/map_recovery/scene3d.js`).
- **Goal:** When not running in transparent desktop-pet overlay mode, give characters a dedicated 3D stage/room environment where they can walk around or play full multi-clip idle scenes.
- **Deliverables:**
  - Add **Scene / Environment Mode** alongside Dark / Light / Transparent backdrops, loading `.glb` stage environments (`assets/scenes/<scene_id>/stage.glb`) with matched lighting, shadows, and floor bounds.
  - Add **Autonomous Walking & Full Idle Scene Mode**: let the character play full idle sequences, wander between waypoints on the stage floor (using pulled `walk` clips from P6 or procedural locomotion + smooth turn-toward-target), and pause to react when clicked.
- **Recommended Model:** **`Orchestrator (Neon)`** for stage `.glb` loading, floor bounds/physics integration, and waypoint locomotion state machine; **`Gemini 4 Hydrogen`** for adding extra stage presets and environment lighting adjustments.
