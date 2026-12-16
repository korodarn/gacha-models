# Outfit Modding, Base-Body Sourcing, & Blender MCP Strategy

> **Context:** Add-on notes to [PROJECT_OUTLINE.md](../PROJECT_OUTLINE.md) (specifically **P7 — Clothing Separation Assessment & External Skin / Outfit Loading**) covering WuWa/NTE modding repositories, using community base-body skins to solve culled-mesh gaps, and choosing the cheapest reliable model for Blender MCP automation.

---

## 1. Published Modding Repositories (WuWa & NTE)

| Game | Repository / Tool | Role | Format / Caveat |
| :--- | :--- | :--- | :--- |
| **WuWa** | [`SpectrumQT/WWMI-Tools`](https://github.com/SpectrumQT/WWMI-Tools) | Blender addon for importing frame-dumped/WWMI meshes and exporting mods. | Works with WWMI buffer layouts (`.ib`/`.vb` + `.ini` + `.dds`); requires Blender to convert to `.glb`/`.pmx`. |
| **WuWa** | [`SpectrumQT/WWMI-Assets`](https://github.com/SpectrumQT/WWMI-Assets) | Extracted WuWa character, base-body, and weapon assets formatted for `WWMI-Tools`. | Designed for Blender import via the WWMI N-panel. |
| **WuWa / NTE / AKE** | `PaoloESAN/gacha-setup` | Blender auto-rigging, shaders, and facial pipeline helpers across gacha titles. | Helper scripts for Blender pipelines. |
| **NTE** | [`CHN-HelloWorld/NEMI`](https://github.com/CHN-HelloWorld/NEMI) | 3DMigoto / runtime de-obfuscation & injection framework for NTE (`NEMIx3DMIGOTO`). | Runtime DX11 buffer overrides; fewer public `.pmx`/`.glb` base-body packs than WuWa. |
| **NTE** | [`ssice-a/mod_importer`](https://github.com/ssice-a/mod_importer) | XXMI-style mod importer adapted for NTE buffer/texture structures. | Runtime/buffer tooling; many NTE mods also ship as UE5 `.pak` overrides. |

---

## 2. Plausibility of Leveraging "Scandalous" / Base-Body Skins

**Assessment:** **Plausible and often the fastest shortcut** for obtaining a clean, un-culled body mesh for WuWa and NTE, with two practical caveats.

### Why It Works
- Official/game-ripped `.pmx` models (`Phoshco/ww`, `Phoshco/nte`) cull torso, hip, and leg geometry underneath clothing to save triangles, leaving holes if an outfit mesh is hidden or swapped.
- Community modders who create swimsuit, revealing, or NSFW skins have already reconstructed or grafted a **complete, un-culled base body mesh** matched to that character's skeleton, proportions, UV layout, and skin weights.

### Practical Caveats & Hybrid Pipeline
1. **3DMigoto Overrides vs. `.glb`/`.pmx`:**
   - Most WuWa/NTE mods on sites like GameBanana ship as **WWMI/NEMI runtime overrides** (`.ib`/`.vb` buffers + `.ini` + `.dds`), which Babylon.js cannot load directly.
   - To use them in `gacha-models`, either source mods where creators provide `.blend` / `.pmx` / `.glb` files directly, or import the WWMI mod into **Blender** via `WWMI-Tools` and export as `.glb`.
2. **Preserve Official Head, Facial Morphs, & Hair Physics (Hybrid Graft):**
   - WWMI-reconstructed meshes typically lack Aplaybox `.pmx` facial morphs (`まばたき`, vowel visemes `あ`/`い`/`う`/`え`/`お`) and MMD hair/skirt rigid-body physics.
   - **Recommended `gacha-model-editor` approach:** Keep the `Phoshco/ww` (or `Phoshco/nte`) head, hair, and facial morphs intact, and only graft the clean, un-culled base body mesh onto the torso/limbs in Blender.

---

## 3. Cheapest Reliable Models for Blender MCP Work

Gacha model work in Blender (weight transfer, armature merging, `WWMI-Tools` / `mmd_tools` operators, UV/material slot cleanup, `.glb` export) is bottlenecked by **accurate `bpy` Python scripting and multi-step error recovery**, not 3D artistic modeling.

### Why Local `qwen4` Struggles Here
- Small local models handle 1–3 step primitive modeling well, but struggle with multi-step `bpy` context/mode errors (`active_object`, `OBJECT`/`EDIT`/`POSE` mode switches, vertex-group weight transfers, coordinate-axis mismatches).
- **RAM/VRAM Contention:** Running a local LLM concurrently with Blender importing 4K textures, armatures, and high-poly meshes competes directly for system RAM/VRAM and risks OOM freezes. Offloading to a cloud model keeps local memory free for Blender.

### Recommended Cheap Models
1. **Best Value in T3 Code: `Gemini 4 Hydrogen` (or `Flash`)**
   - Fast, inexpensive, strong at `bpy` scripting + MCP tool loops, and supports vision if the Blender MCP returns viewport screenshots to verify exports.
2. **Cheapest External API Alternatives:**
   - **DeepSeek-V3 / DeepSeek-Chat:** Typically the lowest per-token cost for solid `bpy` Python + tool calling (text-only; cannot inspect viewport screenshots).
   - **Claude Haiku 4.5 / GPT-4o-mini / GPT-4.1-mini:** Low cost, reliable multi-step tool calling, and vision support for render checks.

### Cost-Minimizing Two-Step Workflow
1. Use **`Orchestrator (Neon)`** **once** to author and verify a clean, parameterized `bpy` pipeline script (e.g., *import base body + import PMX head/hair -> align/merge armatures -> transfer weights -> export `.glb`*).
2. Use **`Gemini 4 Hydrogen`** (or `Flash` / `Haiku`) via Blender MCP to execute that pipeline per character, inspect the viewport, and handle minor per-model tweaks.
