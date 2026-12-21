# Automated Animation & Retargeting QA Notes

> **Status:** Design notes only — not implemented yet.

## Motivation

Manual spot-checks in the interactive viewer make it easy to confuse accidental camera or model movement with genuine retargeting bugs (for example, twisted wrists/ankles, flipped bone axes, stuck A/T-poses, or IK helper bone collisions). Building deterministic automated capture and verification scaffolding separates real defects from human viewport drift and lets us test clips systematically across all four games (`wuwa`, `nte`, `ake`, `mongil`).

## Proposed Two-Layer Pipeline

To keep ongoing QA fast and low-cost (zero cloud tokens for routine triage), split checks into two stages:

### 1. Deterministic Capture & Numeric Diagnostics
- Extend `scripts/verify-character.ts` with `--clip <clipId>` (and optional `--seek` / frame samples).
- Lock the default camera framing and character rotation before capture so manual state never interferes.
- Capture a multi-frame filmstrip across key playback percentages (e.g., `0% / 25% / 50% / 75%`) from front, 3/4, and side angles into a contact sheet under `logs/verify/`.
- Emit a structured `diagnostics.json` alongside the images containing:
  - Per-bone normalized max angular delta across the clip (flagging frozen/stuck tracks or extreme spikes).
  - Quaternion norm and non-finite value checks.
  - IK vs. FK bone match report (e.g., detecting helper collisions like NTE's `hand_l`/`foot_l` under `root_hand`/`root_foot` preceding `Bip001-*`).
  - Limb world-direction sanity checks (catching inverted elbows/knees or tilted roots).

### 2. Local Qwen 4 VLM Visual Inspection (First-Pass Gate)
- Feed the contact sheet images plus `diagnostics.json` to a local **Qwen 4** instance (via local API or MCP).
- Use a compact structured grading rubric:
  - Verdict: `pass | warn | fail`
  - Flagged joints / symptoms: inverted bends, stuck A/T-pose, twisted wrists/ankles, severe mesh clipping, tilted root, floating/sunk feet.
- Escalate only `warn`/`fail` results to a stronger model for root-cause debugging and retargeter fixes.

## Why Local Qwen 4 Fits Well

Visual anomaly triage against a bounded checklist and numeric diagnostics is significantly more constrained than open-ended 3D asset generation. Since local Qwen 4 has already worked well over MCP for basic Blender modeling, it is a strong candidate as a zero-cost first-pass gate before spending larger-model budget on fixes.

## Future Considerations (When Implementing)
- **Image resolution:** Wrist, finger, and ankle twists can hide in low-resolution thumbnails; keep close-up crops or sufficient tile resolution in the contact sheet.
- **Deterministic animation stepping:** Add a deterministic `seek(timeSec)` hook on the viewer engine so frame captures do not depend on wall-clock timing or render speed.
- **Baseline fixtures:** Store small known-good and known-bad reference captures per game (`wuwa`, `nte`, `ake`, `mongil`) to catch regressions when updating `humanoidBoneMap.ts` or `gltfRetargeter.ts`.
