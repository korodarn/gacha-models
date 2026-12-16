import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";

interface FacialBoneRecord {
  node: TransformNode;
  restPos: Vector3;
  restQuat: Quaternion;
  role:
    | "jaw"
    | "lipDown"
    | "lipUp"
    | "lipCornerL"
    | "lipCornerR"
    | "eyelidUpL"
    | "eyelidUpR"
    | "browL"
    | "browR";
}

function classifyFacialBone(name: string): FacialBoneRecord["role"] | null {
  const lower = name.toLowerCase();
  if (/tooth|eyeshadow|cheek|nose|eyeline/i.test(lower)) return null;

  if (/jaw/i.test(lower)) return "jaw";
  if (/lip_down|lipdw/i.test(lower)) return "lipDown";
  if (/lip_up|lipup/i.test(lower)) return "lipUp";
  if (/lipside|_l_bn_lip_low/i.test(lower)) {
    return /_r_/i.test(lower) ? "lipCornerR" : "lipCornerL";
  }
  if (/eyelid_up|_eye_bn0[123]/i.test(lower)) {
    return /_r_/i.test(lower) ? "eyelidUpR" : "eyelidUpL";
  }
  if (/eyebrow|_brow_bn/i.test(lower)) {
    return /_r_/i.test(lower) ? "browR" : "browL";
  }
  return null;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Fallback bone-driven facial morph controller for glTF characters without
 * vertex MorphTargets or Endfield face.json (e.g. Mongil: Star Dive Face meshes).
 * Exposes standard PMX-compatible virtual morph names (`まばたき`, `あ`/`い`/`う`/`え`/`お`,
 * and expression presets) by driving jaw, lip, eyelid, and brow TransformNodes.
 */
export class BoneFacialMorphController {
  private readonly _rootNode: TransformNode;
  private readonly _bones: FacialBoneRecord[] = [];
  private readonly _weights = new Map<string, number>();

  private readonly _tmpInvParent = new Matrix();
  private readonly _tmpHeadDelta = new Vector3();
  private readonly _tmpWorldDelta = new Vector3();
  private readonly _tmpLocalDelta = new Vector3();

  public constructor(
    rootNode: TransformNode,
    candidateNodes: readonly TransformNode[]
  ) {
    this._rootNode = rootNode;
    const seen = new Set<string>();
    for (const node of candidateNodes) {
      if (!node.name || seen.has(node.name)) continue;
      const role = classifyFacialBone(node.name);
      if (!role) continue;
      seen.add(node.name);
      const rq =
        node.rotationQuaternion?.clone() ??
        Quaternion.FromEulerVector(node.rotation);
      if (!node.rotationQuaternion) {
        node.rotationQuaternion = rq.clone();
      }
      this._bones.push({
        node,
        restPos: node.position.clone(),
        restQuat: rq,
        role,
      });
    }
  }

  public hasFacialBones(): boolean {
    return this._bones.length > 0;
  }

  public getMorphNames(): string[] {
    if (this._bones.length === 0) return [];
    const roles = new Set(this._bones.map((b) => b.role));
    const names: string[] = [];

    if (roles.has("eyelidUpL") || roles.has("eyelidUpR")) {
      names.push("まばたき", "ウィンク");
    }
    if (roles.has("jaw") || roles.has("lipDown") || roles.has("lipUp")) {
      names.push("あ", "い", "う", "え", "お");
    }
    if (
      roles.has("lipCornerL") ||
      roles.has("lipCornerR") ||
      roles.has("browL") ||
      roles.has("browR")
    ) {
      names.push("笑い", "怒り", "困る", "びっくり", "照れ");
    }
    return names;
  }

  public setMorphWeight(morphName: string, weight: number): void {
    const clamped = clamp01(weight);
    if (clamped <= 0) {
      this._weights.delete(morphName);
    } else {
      this._weights.set(morphName, clamped);
    }
    this.reapplyPose();
  }

  public resetMorphWeights(): void {
    if (this._weights.size === 0) return;
    this._weights.clear();
    this.reapplyPose();
  }

  public reapplyPose(): void {
    if (this._bones.length === 0) return;

    const wA = this._weights.get("あ") ?? 0;
    const wI = this._weights.get("い") ?? 0;
    const wU = this._weights.get("う") ?? 0;
    const wE = this._weights.get("え") ?? 0;
    const wO = this._weights.get("お") ?? 0;
    const wBlink = this._weights.get("まばたき") ?? 0;
    const wWink = this._weights.get("ウィンク") ?? 0;
    const wHappy = this._weights.get("笑い") ?? 0;
    const wAngry = this._weights.get("怒り") ?? 0;
    const wSad = this._weights.get("困る") ?? 0;
    const wSurprised = this._weights.get("びっくり") ?? 0;
    const wShy = this._weights.get("照れ") ?? 0;

    // Combined mouth opening & width in character-space units (16-unit viewer height)
    const mouthOpen = clamp01(
      wA * 1.0 + wO * 0.85 + wE * 0.65 + wU * 0.35 + wI * 0.25 + wSurprised * 0.65
    );
    const mouthWide = clamp01(wI * 0.9 + wHappy * 1.0 + wShy * 0.35) - clamp01(wU * 0.7 + wO * 0.4);
    const eyeCloseL = clamp01(wBlink + wHappy * 0.45);
    const eyeCloseR = clamp01(wBlink + wWink + wHappy * 0.45);
    const browLift =
      clamp01(wSurprised * 0.9 + wSad * 0.45) - clamp01(wAngry * 0.85);

    this._rootNode.computeWorldMatrix(true);
    const rootWorld = this._rootNode.getWorldMatrix();

    for (const item of this._bones) {
      let dx = 0;
      let dy = 0;
      let dz = 0;

      switch (item.role) {
        case "jaw":
          dy = -0.14 * mouthOpen;
          break;
        case "lipDown":
          dy = -0.11 * mouthOpen;
          break;
        case "lipUp":
          dy = 0.035 * mouthOpen;
          break;
        case "lipCornerL":
          dx = 0.055 * mouthWide;
          dy = 0.03 * (wHappy + wShy * 0.5) - 0.03 * (wSad + wAngry * 0.5);
          break;
        case "lipCornerR":
          dx = -0.055 * mouthWide;
          dy = 0.03 * (wHappy + wShy * 0.5) - 0.03 * (wSad + wAngry * 0.5);
          break;
        case "eyelidUpL":
          dy = -0.08 * eyeCloseL;
          break;
        case "eyelidUpR":
          dy = -0.08 * eyeCloseR;
          break;
        case "browL":
        case "browR":
          dy = 0.055 * browLift;
          break;
      }

      if (Math.abs(dx) < 1e-5 && Math.abs(dy) < 1e-5 && Math.abs(dz) < 1e-5) {
        item.node.position.copyFrom(item.restPos);
        continue;
      }

      this._tmpHeadDelta.set(dx, dy, dz);
      Vector3.TransformNormalToRef(
        this._tmpHeadDelta,
        rootWorld,
        this._tmpWorldDelta
      );
      const parent = item.node.parent as TransformNode | null;
      if (parent) {
        parent.computeWorldMatrix(true);
        parent.getWorldMatrix().invertToRef(this._tmpInvParent);
        Vector3.TransformNormalToRef(
          this._tmpWorldDelta,
          this._tmpInvParent,
          this._tmpLocalDelta
        );
      } else {
        this._tmpLocalDelta.copyFrom(this._tmpWorldDelta);
      }

      item.node.position.copyFrom(item.restPos).addInPlace(this._tmpLocalDelta);
    }
  }
}
