import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";

export interface WarfarinFaceAnimationCurve {
  rate: number;
  duration: number;
  pauseBlink?: boolean;
  parts: Record<string, Array<[string, number[]]>>;
}

export interface WarfarinFaceEmotionDef {
  parts: Record<string, Array<[string, number]>>;
  blink?: string;
}

export interface WarfarinFaceRigData {
  bones: string[];
  base: number[][];
  ctrls: Record<string, number[][]>;
  emotions: Record<string, WarfarinFaceEmotionDef>;
  blinks?: Record<string, WarfarinFaceAnimationCurve>;
}

const DEG2RAD = Math.PI / 180;
const AXIS_X = new Vector3(1, 0, 0);
const AXIS_Y = new Vector3(0, 1, 0);
const AXIS_Z = new Vector3(0, 0, 1);

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function unityPoseToGltfLocal(
  pose: ArrayLike<number>,
  outPos: Vector3,
  outQuat: Quaternion,
  outScale: Vector3,
  scratch: { qx: Quaternion; qy: Quaternion; qz: Quaternion; qtmp: Quaternion }
): void {
  const tx = pose[0] ?? 0;
  const ty = pose[1] ?? 0;
  const tz = pose[2] ?? 0;
  const rx = pose[3] ?? 0;
  const ry = pose[4] ?? 0;
  const rz = pose[5] ?? 0;
  const sx = pose[6] ?? 1;
  const sy = pose[7] ?? 1;
  const sz = pose[8] ?? 1;

  Quaternion.RotationAxisToRef(AXIS_Z, rz * DEG2RAD, scratch.qz);
  Quaternion.RotationAxisToRef(AXIS_X, rx * DEG2RAD, scratch.qx);
  Quaternion.RotationAxisToRef(AXIS_Y, ry * DEG2RAD, scratch.qy);
  // Warfarin face.json exports intrinsic ZYX Euler angles: Rz(rz) * Ry(ry) * Rx(rx)
  scratch.qz.multiplyToRef(scratch.qy, scratch.qtmp);
  scratch.qtmp.multiplyToRef(scratch.qx, outQuat);

  outPos.set(-tx, ty, tz);
  outScale.set(sx || 1, sy || 1, sz || 1);
}

interface CompiledCtrl {
  bones: Int32Array;
  deltas: Float32Array;
}

type VirtualMorphBinding = Array<{ ctrlIdx: number; weight: number }>;

const EMOTION_MORPH_SPECS: Array<{
  morphName: string;
  emotionCandidates: readonly string[];
}> = [
  { morphName: "笑い", emotionCandidates: ["happym", "smilea", "happys", "happyl"] },
  { morphName: "照れ", emotionCandidates: ["shya", "tsunderea"] },
  { morphName: "びっくり", emotionCandidates: ["surprisedla", "surprisedsa", "surprisedlb"] },
  { morphName: "ウィンク", emotionCandidates: ["winka"] },
  { morphName: "怒り", emotionCandidates: ["angrym", "angrys", "angryl"] },
  { morphName: "困る", emotionCandidates: ["sadm", "worrieda", "sads"] },
];

const VOWEL_MORPH_SPECS: Array<{
  morphName: string;
  ctrlCandidates: readonly string[];
  scale: number;
}> = [
  {
    morphName: "あ",
    ctrlCandidates: [
      "mouth_a_normal_ctrl",
      "mouth_surprised_l_a_ctrl",
      "mouth_laugh_a_ctrl",
      "mouth_happy_l_ctrl",
    ],
    scale: 0.85,
  },
  {
    morphName: "い",
    ctrlCandidates: [
      "mouth_i_normal_ctrl",
      "mouth_happy_m_ctrl",
      "mouth_smile_a_ctrl",
      "mouth_happy_s_ctrl",
    ],
    scale: 0.8,
  },
  {
    morphName: "う",
    ctrlCandidates: [
      "mouth_u_normal_ctrl",
      "mouth_o_normal_ctrl",
      "mouth_puzzle_a_ctrl",
      "mouth_surprised_s_a_ctrl",
    ],
    scale: 0.75,
  },
  {
    morphName: "え",
    ctrlCandidates: [
      "mouth_e_normal_ctrl",
      "mouth_happy_s_ctrl",
      "mouth_surprised_s_b_ctrl",
    ],
    scale: 0.85,
  },
  {
    morphName: "お",
    ctrlCandidates: [
      "mouth_o_normal_ctrl",
      "mouth_surprised_l_b_ctrl",
      "mouth_surprised_s_a_ctrl",
    ],
    scale: 0.85,
  },
];

/**
 * Evaluates Warfarin/Endfield bone-driven facial rigs (`face.json`) onto
 * glTF TransformNodes and exposes standard PMX-compatible virtual morph names
 * (`まばたき`, `あ`/`い`/`う`/`え`/`お`, and expression presets).
 */
export class EndfieldFaceRig {
  private readonly _bones: Array<TransformNode | null>;
  private readonly _restPos: Float32Array;
  private readonly _restQuat: Float32Array;
  private readonly _restScale: Float32Array;
  private readonly _basePos: Float32Array;
  private readonly _invBaseQuat: Float32Array;
  private readonly _baseScale: Float32Array;
  private readonly _basePose: Float32Array;
  private readonly _workPose: Float32Array;
  private readonly _ctrls: CompiledCtrl[] = [];
  private readonly _ctrlNames: string[] = [];
  private readonly _ctrlIndex = new Map<string, number>();
  private readonly _virtualMorphs = new Map<string, VirtualMorphBinding>();
  private readonly _morphWeights = new Map<string, number>();
  private _gazeYawNorm = 0;
  private _gazePitchNorm = 0;
  private readonly _ctrlWeights: Float32Array;
  private readonly _touchedBones: Uint8Array;

  private readonly _tmpPos = new Vector3();
  private readonly _tmpQuat = new Quaternion();
  private readonly _tmpScale = new Vector3();
  private readonly _tmpBaseQuat = new Quaternion();
  private readonly _tmpDeltaQuat = new Quaternion();
  private readonly _tmpRestQuat = new Quaternion();
  private readonly _scratch = {
    qx: new Quaternion(),
    qy: new Quaternion(),
    qz: new Quaternion(),
    qtmp: new Quaternion(),
  };

  public constructor(
    data: WarfarinFaceRigData,
    transformNodes: readonly TransformNode[]
  ) {
    const nodeMap = new Map<string, TransformNode>();
    for (const tn of transformNodes) {
      if (tn.name && !nodeMap.has(tn.name)) {
        nodeMap.set(tn.name, tn);
      }
    }

    this._bones = (data.bones ?? []).map((name) => nodeMap.get(name) ?? null);
    const nBones = this._bones.length;
    this._restPos = new Float32Array(nBones * 3);
    this._restQuat = new Float32Array(nBones * 4);
    this._restScale = new Float32Array(nBones * 3);
    this._basePos = new Float32Array(nBones * 3);
    this._invBaseQuat = new Float32Array(nBones * 4);
    this._baseScale = new Float32Array(nBones * 3);
    this._basePose = new Float32Array(nBones * 9);
    this._workPose = new Float32Array(nBones * 9);
    this._touchedBones = new Uint8Array(nBones);

    for (let i = 0; i < nBones; i++) {
      const b = this._bones[i];
      if (b) {
        const rq =
          b.rotationQuaternion ?? Quaternion.FromEulerVector(b.rotation);
        this._restPos[i * 3 + 0] = b.position.x;
        this._restPos[i * 3 + 1] = b.position.y;
        this._restPos[i * 3 + 2] = b.position.z;
        this._restQuat[i * 4 + 0] = rq.x;
        this._restQuat[i * 4 + 1] = rq.y;
        this._restQuat[i * 4 + 2] = rq.z;
        this._restQuat[i * 4 + 3] = rq.w;
        this._restScale[i * 3 + 0] = b.scaling.x;
        this._restScale[i * 3 + 1] = b.scaling.y;
        this._restScale[i * 3 + 2] = b.scaling.z;
      }

      const row = data.base?.[i] ?? [0, 0, 0, 0, 0, 0, 1, 1, 1];
      for (let k = 0; k < 9; k++) {
        this._basePose[i * 9 + k] = row[k] ?? (k >= 6 ? 1 : 0);
      }
      unityPoseToGltfLocal(
        this._basePose.subarray(i * 9, i * 9 + 9),
        this._tmpPos,
        this._tmpQuat,
        this._tmpScale,
        this._scratch
      );
      this._basePos[i * 3 + 0] = this._tmpPos.x;
      this._basePos[i * 3 + 1] = this._tmpPos.y;
      this._basePos[i * 3 + 2] = this._tmpPos.z;
      this._tmpQuat.conjugateToRef(this._tmpBaseQuat);
      this._invBaseQuat[i * 4 + 0] = this._tmpBaseQuat.x;
      this._invBaseQuat[i * 4 + 1] = this._tmpBaseQuat.y;
      this._invBaseQuat[i * 4 + 2] = this._tmpBaseQuat.z;
      this._invBaseQuat[i * 4 + 3] = this._tmpBaseQuat.w;
      this._baseScale[i * 3 + 0] = this._tmpScale.x || 1;
      this._baseScale[i * 3 + 1] = this._tmpScale.y || 1;
      this._baseScale[i * 3 + 2] = this._tmpScale.z || 1;
    }

    for (const [name, entries] of Object.entries(data.ctrls ?? {})) {
      const idx = this._ctrls.length;
      this._ctrlIndex.set(name, idx);
      const bones = new Int32Array(entries.length);
      const deltas = new Float32Array(entries.length * 9);
      entries.forEach((row, r) => {
        bones[r] = row[0] ?? 0;
        for (let k = 1; k < row.length && k <= 9; k++) {
          deltas[r * 9 + (k - 1)] = row[k] ?? 0;
        }
      });
      this._ctrls.push({ bones, deltas });
      this._ctrlNames.push(name);
    }

    this._ctrlWeights = new Float32Array(this._ctrls.length);
    this._buildVirtualMorphs(data);
  }

  private _buildVirtualMorphs(data: WarfarinFaceRigData): void {
    // 1. Blink ("まばたき") from data.blinks peak sample weights
    const blinkCurves = Object.values(data.blinks ?? {});
    if (blinkCurves.length > 0) {
      const firstBlink = blinkCurves[0];
      const binding: VirtualMorphBinding = [];
      for (const list of Object.values(firstBlink.parts ?? {})) {
        for (const [ctrlName, samples] of list) {
          const ctrlIdx = this._ctrlIndex.get(ctrlName);
          if (ctrlIdx === undefined || !samples.length) continue;
          let peak = 0;
          for (const s of samples) {
            if (s > peak) peak = s;
          }
          if (peak > 0.01) {
            binding.push({ ctrlIdx, weight: clamp01(peak) });
          }
        }
      }
      if (binding.length > 0) {
        this._virtualMorphs.set("まばたき", binding);
      }
    }

    // 2. Expression presets from data.emotions
    const emotions = data.emotions ?? {};
    for (const spec of EMOTION_MORPH_SPECS) {
      for (const candidate of spec.emotionCandidates) {
        const em = emotions[candidate];
        if (!em) continue;
        const binding: VirtualMorphBinding = [];
        for (const list of Object.values(em.parts ?? {})) {
          for (const [ctrlName, weight] of list) {
            const ctrlIdx = this._ctrlIndex.get(ctrlName);
            if (ctrlIdx !== undefined && weight > 0) {
              binding.push({ ctrlIdx, weight });
            }
          }
        }
        if (binding.length > 0) {
          this._virtualMorphs.set(spec.morphName, binding);
          break;
        }
      }
    }

    if (!this._virtualMorphs.has("ウィンク")) {
      for (const candidate of [
        "eye_thinkcloseeyes_a_R_ctrl",
        "eye_thinkcloseeyes_a_L_ctrl",
      ]) {
        const ctrlIdx = this._ctrlIndex.get(candidate);
        if (ctrlIdx !== undefined) {
          this._virtualMorphs.set("ウィンク", [{ ctrlIdx, weight: 0.95 }]);
          break;
        }
      }
    }

    // 3. Vowel visemes ("あ"/"い"/"う"/"え"/"お") from mouth ctrls
    for (const spec of VOWEL_MORPH_SPECS) {
      for (const candidate of spec.ctrlCandidates) {
        const ctrlIdx = this._ctrlIndex.get(candidate);
        if (ctrlIdx !== undefined) {
          this._virtualMorphs.set(spec.morphName, [
            { ctrlIdx, weight: spec.scale },
          ]);
          break;
        }
      }
    }
  }

  public getBoneNames(): string[] {
    return this._bones.flatMap((b) => (b?.name ? [b.name] : []));
  }

  public getMorphNames(): string[] {
    return Array.from(this._virtualMorphs.keys());
  }

  public getVirtualMorphCtrlNames(morphName: string): string[] {
    const binding = this._virtualMorphs.get(morphName);
    if (!binding) return [];
    return binding
      .map((entry) => this._ctrlNames[entry.ctrlIdx])
      .filter((name): name is string => typeof name === "string");
  }

  public reapplyPose(): void {
    if (
      this._morphWeights.size === 0 &&
      Math.abs(this._gazeYawNorm) < 1e-4 &&
      Math.abs(this._gazePitchNorm) < 1e-4
    ) {
      return;
    }
    this._applyPose();
  }

  public setGazeOffset(yawNorm: number, pitchNorm: number): void {
    const nextYaw = Math.max(-1, Math.min(1, yawNorm));
    const nextPitch = Math.max(-1, Math.min(1, pitchNorm));
    if (
      Math.abs(nextYaw - this._gazeYawNorm) < 1e-4 &&
      Math.abs(nextPitch - this._gazePitchNorm) < 1e-4
    ) {
      return;
    }
    this._gazeYawNorm = nextYaw;
    this._gazePitchNorm = nextPitch;
    this._applyPose();
  }

  public setMorphWeight(morphName: string, weight: number): void {
    if (!this._virtualMorphs.has(morphName)) return;
    const clamped = clamp01(weight);
    if (clamped <= 0) {
      this._morphWeights.delete(morphName);
    } else {
      this._morphWeights.set(morphName, clamped);
    }
    this._applyPose();
  }

  public resetMorphWeights(): void {
    if (this._morphWeights.size === 0) return;
    this._morphWeights.clear();
    this._applyPose();
  }

  private _applyPose(): void {
    this._ctrlWeights.fill(0);
    for (const [morphName, morphWeight] of this._morphWeights) {
      const binding = this._virtualMorphs.get(morphName);
      if (!binding) continue;
      for (const { ctrlIdx, weight } of binding) {
        const next = this._ctrlWeights[ctrlIdx] + morphWeight * weight;
        this._ctrlWeights[ctrlIdx] = next > 1 ? 1 : next;
      }
    }

    const applyGazeCtrl = (ctrlName: string, amount: number) => {
      if (amount <= 1e-4) return;
      const idx = this._ctrlIndex.get(ctrlName);
      if (idx === undefined) return;
      const next = this._ctrlWeights[idx] + amount;
      this._ctrlWeights[idx] = next > 1 ? 1 : next;
    };
    if (this._gazeYawNorm > 0) {
      applyGazeCtrl("eye_offset_r_L_ctrl", this._gazeYawNorm);
      applyGazeCtrl("eye_offset_r_R_ctrl", this._gazeYawNorm);
    } else if (this._gazeYawNorm < 0) {
      applyGazeCtrl("eye_offset_l_L_ctrl", -this._gazeYawNorm);
      applyGazeCtrl("eye_offset_l_R_ctrl", -this._gazeYawNorm);
    }
    if (this._gazePitchNorm > 0) {
      applyGazeCtrl("eye_offset_u_L_ctrl", this._gazePitchNorm);
      applyGazeCtrl("eye_offset_u_R_ctrl", this._gazePitchNorm);
    } else if (this._gazePitchNorm < 0) {
      applyGazeCtrl("eye_offset_d_L_ctrl", -this._gazePitchNorm);
      applyGazeCtrl("eye_offset_d_R_ctrl", -this._gazePitchNorm);
    }

    const nextTouched = new Uint8Array(this._bones.length);
    this._workPose.set(this._basePose);
    for (let c = 0; c < this._ctrls.length; c++) {
      const w = this._ctrlWeights[c];
      if (w <= 0) continue;
      const { bones, deltas } = this._ctrls[c];
      for (let j = 0; j < bones.length; j++) {
        const bi = bones[j];
        nextTouched[bi] = 1;
        const dst = bi * 9;
        const src = j * 9;
        for (let k = 0; k < 9; k++) {
          this._workPose[dst + k] += w * deltas[src + k];
        }
      }
    }

    for (let i = 0; i < this._bones.length; i++) {
      const bone = this._bones[i];
      if (!bone) continue;
      if (!nextTouched[i] && !this._touchedBones[i]) continue;

      if (!nextTouched[i]) {
        // Restore exact glTF rest pose
        bone.position.set(
          this._restPos[i * 3 + 0],
          this._restPos[i * 3 + 1],
          this._restPos[i * 3 + 2]
        );
        if (!bone.rotationQuaternion) {
          bone.rotationQuaternion = new Quaternion();
        }
        bone.rotationQuaternion.set(
          this._restQuat[i * 4 + 0],
          this._restQuat[i * 4 + 1],
          this._restQuat[i * 4 + 2],
          this._restQuat[i * 4 + 3]
        );
        bone.scaling.set(
          this._restScale[i * 3 + 0],
          this._restScale[i * 3 + 1],
          this._restScale[i * 3 + 2]
        );
        this._touchedBones[i] = 0;
        continue;
      }

      this._touchedBones[i] = 1;
      unityPoseToGltfLocal(
        this._workPose.subarray(i * 9, i * 9 + 9),
        this._tmpPos,
        this._tmpQuat,
        this._tmpScale,
        this._scratch
      );

      // Apply only delta from data.base onto the loaded glTF rest pose
      bone.position.set(
        this._restPos[i * 3 + 0] + (this._tmpPos.x - this._basePos[i * 3 + 0]),
        this._restPos[i * 3 + 1] + (this._tmpPos.y - this._basePos[i * 3 + 1]),
        this._restPos[i * 3 + 2] + (this._tmpPos.z - this._basePos[i * 3 + 2])
      );

      this._tmpBaseQuat.set(
        this._invBaseQuat[i * 4 + 0],
        this._invBaseQuat[i * 4 + 1],
        this._invBaseQuat[i * 4 + 2],
        this._invBaseQuat[i * 4 + 3]
      );
      this._tmpBaseQuat.multiplyToRef(this._tmpQuat, this._tmpDeltaQuat);
      this._tmpRestQuat.set(
        this._restQuat[i * 4 + 0],
        this._restQuat[i * 4 + 1],
        this._restQuat[i * 4 + 2],
        this._restQuat[i * 4 + 3]
      );
      if (!bone.rotationQuaternion) {
        bone.rotationQuaternion = new Quaternion();
      }
      this._tmpRestQuat.multiplyToRef(this._tmpDeltaQuat, bone.rotationQuaternion);

      bone.scaling.set(
        this._restScale[i * 3 + 0] * (this._tmpScale.x / this._baseScale[i * 3 + 0]),
        this._restScale[i * 3 + 1] * (this._tmpScale.y / this._baseScale[i * 3 + 1]),
        this._restScale[i * 3 + 2] * (this._tmpScale.z / this._baseScale[i * 3 + 2])
      );
    }
  }
}
