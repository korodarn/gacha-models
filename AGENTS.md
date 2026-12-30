# Repository Conventions for Agents & Contributors

1. **Maintain `CHANGELOG.md`:**
   - Add a concise entry under `## [Unreleased]` (`Added`, `Changed`, `Fixed`, or `Known Gaps`) for every meaningful feature, fix, or script change.
   - When committing or cutting a milestone, move `[Unreleased]` items into a dated/tagged section if appropriate.

2. **Write Descriptive Commit Messages:**
   - Summarize the actual change in the commit subject (do not reuse old commit messages).

3. **Keep `PROJECT_OUTLINE.md` Roadmap Status Current:**
   - Update the status column in Section 7 (`Done`, `Done (Incomplete)`, `In Progress`, `Pending`) whenever a roadmap item (`P1`–`P8`) lands or changes scope.

4. **Avatar Embed & Asset-Serving Conventions:**
   - `?mode=avatar` applies `.avatar-embed` to hide the standalone transparent checkerboard so the WebGL alpha channel composites directly over host pages; supports optional `bgColor`, `radiusScale`, and `targetY` URL params and the loopback `postMessage` bridge (`avatar.ready`, `avatar.speaking`, `avatar.perform`, `avatar.character`, `avatar.reset`).
   - AKE `.glb` models (e.g., `zhuang-fangyi.glb`) reference external **extensionless WebP buffers** (`../textures/<16-hex-hash>`). Any static host must preserve directory layout and serve them as raw binary without extension allowlists or SPA HTML fallback.
   - Imports from `@babylonjs/core/...` inside modules executed by `node --test` (e.g., `src/viewer/endfieldFaceRig.ts`) must include the explicit `.js` extension for Node ESM resolution.
   - Endfield `face.json` rigs use intrinsic `ZYX` Euler order (`unityPoseToGltfLocal`), glTF models must respect `extras.visible === false`, and vowel visemes should prioritize `mouth_*_normal_ctrl`.
