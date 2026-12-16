import { Space } from "@babylonjs/core/Maths/math.axis";
import { Quaternion } from "@babylonjs/core/Maths/math.vector";
import type { Camera } from "@babylonjs/core/Cameras/camera";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";

import { resolvePresetMorphWeights } from "./expressions";
import {
  LipSyncController,
  type LipSyncSnapshot,
  type SpeakingInput,
} from "./lipSyncController";
import { LookAtController } from "./lookAtController";
import { ProceduralIdleController } from "./proceduralIdle";
import type {
  AnimationState,
  BodyPartId,
  CharacterRigBone,
  CharacterRigModel,
  ExpressionPresetId,
} from "./types";

export type ReactionKind =
  | "headpat"
  | "face_poke"
  | "torso_poke"
  | "wave_l"
  | "wave_r"
  | "nod"
  | "shake_head";

interface ActiveReaction {
  kind: ReactionKind;
  elapsedSec: number;
  durationSec: number;
  loop: boolean;
  blendSec: number;
  morphWeights: Record<string, number>;
}

interface ExpressionTransition {
  fromWeights: Map<string, number>;
  targetWeights: Map<string, number>;
  elapsedSec: number;
  blendSec: number;
  holdSec: number | null;
  reverting: boolean;
  onExpire?: () => void;
  onApply?: (weights: Map<string, number>) => void;
}

const CONTROLLED_BONE_CANDIDATES: Record<string, readonly string[]> = {
  上半身: ["上半身", "spine", "Spine", "Bip001_Spine", "Bip001_Spine1", "spine_01", "mixamorig:Spine"],
  上半身2: ["上半身2", "chest", "Chest", "upperChest", "UpperChest", "Bip001_Spine2", "spine_02", "spine_03", "mixamorig:Spine2"],
  首: ["首", "neck", "Neck", "Bip001_Neck", "neck_01", "mixamorig:Neck"],
  頭: ["頭", "head", "Head", "Bip001_Head", "face_Head", "head_01", "Bip001 Head", "mixamorig:Head"],
  左肩: ["左肩", "leftShoulder", "LeftShoulder", "Bip001_L_Clavicle", "shoulder_l", "clavicle_l", "mixamorig:LeftShoulder"],
  右肩: ["右肩", "rightShoulder", "RightShoulder", "Bip001_R_Clavicle", "shoulder_r", "clavicle_r", "mixamorig:RightShoulder"],
  左目: ["左目", "eye_l", "Eye_L", "LeftEye", "leftEye", "eye.L"],
  右目: ["右目", "eye_r", "Eye_R", "RightEye", "rightEye", "eye.R"],
  左腕: ["左腕", "leftUpperArm", "LeftUpperArm", "Bip001_L_UpperArm", "upperarm_l", "mixamorig:LeftArm"],
  左ひじ: ["左ひじ", "leftLowerArm", "LeftLowerArm", "Bip001_L_Forearm", "lowerarm_l", "mixamorig:LeftForeArm"],
  右腕: ["右腕", "rightUpperArm", "RightUpperArm", "Bip001_R_UpperArm", "upperarm_r", "mixamorig:RightArm"],
  右ひじ: ["右ひじ", "rightLowerArm", "RightLowerArm", "Bip001_R_Forearm", "lowerarm_r", "mixamorig:RightForeArm"],
};

function smoothstep01(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/**
 * Lightweight companion animation state machine managing smooth cross-fade
 * blending across `idle`, `reacting`, `speaking`, and `custom_motion` states,
 * while composing procedural idle, cursor look-at, reactions, timed expressions,
 * and five-vowel viseme lip-sync.
 */
export class AnimationStateMachine {
  private readonly _idle: ProceduralIdleController;
  private readonly _lookAt: LookAtController;
  private readonly _lipSync = new LipSyncController();

  private _model: CharacterRigModel | null = null;
  private _availableMorphs: string[] = [];
  private _bones = new Map<string, CharacterRigBone>();
  private _blendedBones = new Map<string, Quaternion>();
  private _reactionMorphOwned = new Set<string>();

  private _state: AnimationState = "idle";
  private _reaction: ActiveReaction | null = null;
  private _expressionTransition: ExpressionTransition | null = null;
  private _speakingTimeSec = 0;
  private _speakingBlend = 0;
  private _speakingAmplitude = 0;

  private _reactionBlend = 0;
  private _reactionDecayRate = 14;
  private _proceduralBlend = 1;
  private _proceduralBlendRate = 10;

  public constructor(
    idleController: ProceduralIdleController,
    lookAtController: LookAtController
  ) {
    this._idle = idleController;
    this._lookAt = lookAtController;
  }

  public get state(): AnimationState {
    return this._state;
  }

  public get activeReaction(): string | null {
    return this._reaction?.kind ?? null;
  }

  public get speakingSimulated(): boolean {
    return this._lipSync.isActive;
  }

  public setSpeakingSimulated(enabled: boolean): void {
    this._lipSync.setSpeakingState({ active: enabled });
    if (!enabled) {
      this._speakingTimeSec = 0;
    }
  }

  public setSpeakingState(input: SpeakingInput): LipSyncSnapshot {
    if (input.active && !this._lipSync.isActive) {
      this._speakingTimeSec = 0;
    }
    return this._lipSync.setSpeakingState(input);
  }

  public getLipSyncSnapshot(): LipSyncSnapshot {
    return this._lipSync.getSnapshot();
  }

  public setProceduralBlendMs(blendMs?: number): void {
    if (blendMs === undefined || !Number.isFinite(blendMs)) {
      this._proceduralBlendRate = 10;
      return;
    }
    if (blendMs <= 16) {
      this._proceduralBlendRate = 120;
      return;
    }
    this._proceduralBlendRate = Math.max(2, Math.min(80, 3000 / blendMs));
  }

  public attach(
    model: CharacterRigModel | null,
    rootMesh: TransformNode | null,
    availableMorphs: readonly string[]
  ): void {
    this._clearReactionMorphs({});
    this._expressionTransition = null;
    this._lipSync.attach(model, availableMorphs);
    this._model = model;
    this._availableMorphs = [...availableMorphs];
    this._bones.clear();
    this._blendedBones.clear();
    this._reaction = null;
    this._reactionBlend = 0;
    this._speakingBlend = 0;
    this._speakingAmplitude = 0;

    this._idle.attach(model, availableMorphs);
    this._lookAt.attach(model, rootMesh);

    if (!model) return;

    for (const [canonicalName, candidates] of Object.entries(CONTROLLED_BONE_CANDIDATES)) {
      for (const candidate of candidates) {
        const lower = candidate.toLowerCase();
        const found =
          model.runtimeBones.find((b) => b.name === candidate) ??
          model.runtimeBones.find((b) => b.name.toLowerCase() === lower);
        if (found) {
          this._bones.set(canonicalName, found);
          this._blendedBones.set(canonicalName, Quaternion.Identity());
          // Also index by the actual bone name if different (used by LookAtController).
          if (found.name !== canonicalName && !this._bones.has(found.name)) {
            this._bones.set(found.name, found);
            this._blendedBones.set(found.name, Quaternion.Identity());
          }
          break;
        }
      }
    }
  }

  /**
   * Triggers a reaction appropriate for the interacted body part.
   */
  public triggerPartReaction(part: BodyPartId, isPet = false): ReactionKind {
    switch (part) {
      case "head":
      case "hair":
        this.triggerReaction("headpat", isPet ? 1.15 : 1.45);
        return "headpat";
      case "face":
        this.triggerReaction("face_poke", 1.25);
        return "face_poke";
      case "hand_l":
        this.triggerReaction("wave_l", 1.5);
        return "wave_l";
      case "hand_r":
        this.triggerReaction("wave_r", 1.5);
        return "wave_r";
      case "torso":
      default:
        this.triggerReaction("torso_poke", 1.2);
        return "torso_poke";
    }
  }

  public triggerReaction(
    kind: ReactionKind,
    durationSec = 1.4,
    options?: { loop?: boolean; blendMs?: number }
  ): void {
    const loop = options?.loop ?? false;
    const blendSec = Math.max(0.05, Math.min(1.5, (options?.blendMs ?? 180) / 1000));
    this._reactionDecayRate = Math.max(4, Math.min(60, 3.2 / blendSec));

    let morphWeights: Record<string, number> = {};
    let preset: ExpressionPresetId | null = "happy";
    if (kind === "face_poke") preset = "surprised";
    else if (kind === "torso_poke") preset = "shy";
    else if (kind === "nod" || kind === "shake_head") preset = null;

    if (preset) {
      morphWeights = resolvePresetMorphWeights(preset, this._availableMorphs);
      if (kind === "headpat") {
        const shy = resolvePresetMorphWeights("shy", this._availableMorphs);
        for (const [k, v] of Object.entries(shy)) {
          if (!(k in morphWeights)) {
            morphWeights[k] = v * 0.55;
          }
        }
      }
    }

    // If re-triggering the same reaction (e.g. continuous petting), keep it alive smoothly.
    if (this._reaction && this._reaction.kind === kind && !loop) {
      this._reaction.elapsedSec = Math.min(this._reaction.elapsedSec, 0.25);
      this._reaction.durationSec = Math.max(durationSec, 1.0);
      this._reaction.loop = loop;
      this._reaction.blendSec = blendSec;
      this._reaction.morphWeights = morphWeights;
      return;
    }

    this._reaction = {
      kind,
      elapsedSec: 0,
      durationSec,
      loop,
      blendSec,
      morphWeights,
    };
  }

  public clearReaction(blendMs?: number): void {
    if (blendMs !== undefined && Number.isFinite(blendMs)) {
      const blendSec = Math.max(0.04, blendMs / 1000);
      this._reactionDecayRate = Math.max(4, Math.min(80, 3.2 / blendSec));
    }
    this._reaction = null;
  }

  public setExpressionTarget(
    currentWeights: ReadonlyMap<string, number>,
    targetWeights: Record<string, number>,
    options?: {
      durationMs?: number;
      blendMs?: number;
      onApply?: (weights: Map<string, number>) => void;
      onExpire?: () => void;
    }
  ): void {
    const rawBlendSec = Math.max(0.03, (options?.blendMs ?? 180) / 1000);
    const holdSec =
      options?.durationMs !== undefined && options.durationMs > 0
        ? options.durationMs / 1000
        : null;
    const blendSec =
      holdSec !== null ? Math.min(rawBlendSec, Math.max(0.04, holdSec * 0.4)) : rawBlendSec;

    const fromWeights = new Map<string, number>(currentWeights);
    const nextTargets = new Map<string, number>();
    for (const [name, weight] of Object.entries(targetWeights)) {
      const clamped = Math.max(0, Math.min(1, weight));
      if (clamped > 0.001) {
        nextTargets.set(name, clamped);
      }
    }

    this._expressionTransition = {
      fromWeights,
      targetWeights: nextTargets,
      elapsedSec: 0,
      blendSec,
      holdSec,
      reverting: false,
      onApply: options?.onApply,
      onExpire: options?.onExpire,
    };
  }

  public clearExpressionTarget(): void {
    this._expressionTransition = null;
  }

  public update(
    dtSeconds: number,
    scene: Scene,
    camera: Camera,
    hasCustomMotion: boolean,
    baseMorphWeights: Map<string, number>
  ): void {
    const dt = Math.min(Math.max(dtSeconds, 0), 0.1);

    if (!this._model) {
      this._state = hasCustomMotion ? "custom_motion" : "idle";
      return;
    }

    // 0. Smooth & timed expression transitions (updates baseMorphWeights before overlays)
    this._updateExpressionTransition(dt, baseMorphWeights);

    // Advance reaction timer
    if (this._reaction) {
      this._reaction.elapsedSec += dt;
      if (
        hasCustomMotion ||
        (!this._reaction.loop &&
          this._reaction.elapsedSec >= this._reaction.durationSec)
      ) {
        this._reaction = null;
      }
    }

    // Determine high-level state
    if (hasCustomMotion) {
      this._state = "custom_motion";
    } else if (this._reaction) {
      this._state = "reacting";
    } else if (this._lipSync.isActive) {
      this._state = "speaking";
    } else {
      this._state = "idle";
    }

    // Smoothly blend procedural layer weight (0 during custom VMD motion, 1 otherwise)
    const targetProcBlend = hasCustomMotion ? 0 : 1;
    const procAlpha = 1 - Math.exp(-this._proceduralBlendRate * dt);
    this._proceduralBlend += (targetProcBlend - this._proceduralBlend) * procAlpha;

    // Smoothly blend reaction weight
    let targetReactionWeight = 0;
    if (this._reaction && !hasCustomMotion) {
      const { elapsedSec, durationSec, loop, blendSec } = this._reaction;
      const fadeIn = smoothstep01(elapsedSec / blendSec);
      const fadeOut = loop
        ? 1
        : smoothstep01((durationSec - elapsedSec) / Math.max(blendSec, 0.28));
      targetReactionWeight = Math.min(fadeIn, fadeOut);
    }
    const reactRate = this._reaction
      ? Math.max(4, Math.min(60, 3.2 / this._reaction.blendSec))
      : this._reactionDecayRate;
    const reactAlpha = 1 - Math.exp(-reactRate * dt);
    this._reactionBlend += (targetReactionWeight - this._reactionBlend) * reactAlpha;

    // Smoothly blend speaking pose weight
    const targetSpeakingWeight =
      !hasCustomMotion && this._lipSync.isActive && !this._reaction ? 1 : 0;
    const speakAlpha = 1 - Math.exp(-10 * dt);
    this._speakingBlend += (targetSpeakingWeight - this._speakingBlend) * speakAlpha;

    // 1. Idle pose + blink
    const blinkMorph = this._idle.getBlinkMorphName();
    const manualBlink =
      blinkMorph !== null && baseMorphWeights.has(blinkMorph)
        ? (baseMorphWeights.get(blinkMorph) ?? null)
        : null;
    const idlePose = this._idle.computePose(dt, hasCustomMotion, manualBlink);

    // 2. Look-at pose (slightly attenuated during strong reactions so head-tilt reads cleanly)
    const lookStrength = hasCustomMotion
      ? 0
      : Math.max(0.35, 1 - this._reactionBlend * 0.45);
    const lookPose = this._lookAt.computePose(dt, scene, camera, lookStrength);

    // 3. Reaction & speaking poses
    const reactionPose = this._computeReactionPose();
    const speakingPose = this._computeSpeakingPose(dt, hasCustomMotion);

    // 4. Compose & cross-fade bones
    if (!hasCustomMotion || this._proceduralBlend > 0.01) {
      const blendAlpha = 1 - Math.exp(-14 * dt);
      const identity = Quaternion.Identity();

      for (const [boneName, bone] of this._bones) {
        let targetQuat = identity.clone();

        const idleQ = idlePose?.get(boneName as never);
        if (idleQ) {
          targetQuat = targetQuat.multiply(idleQ);
        }

        const lookQ = lookPose.get(boneName);
        if (lookQ) {
          targetQuat = targetQuat.multiply(lookQ);
        }

        const reactQ = reactionPose.get(boneName);
        if (reactQ && this._reactionBlend > 0.005) {
          const weightedReact = Quaternion.Slerp(
            identity,
            reactQ,
            this._reactionBlend
          );
          targetQuat = targetQuat.multiply(weightedReact);
        }

        const speakQ = speakingPose.get(boneName);
        if (speakQ && this._speakingBlend > 0.005) {
          const weightedSpeak = Quaternion.Slerp(
            identity,
            speakQ,
            this._speakingBlend
          );
          targetQuat = targetQuat.multiply(weightedSpeak);
        }

        if (this._proceduralBlend < 0.999) {
          targetQuat = Quaternion.Slerp(
            identity,
            targetQuat,
            this._proceduralBlend
          );
        }

        const prev = this._blendedBones.get(boneName) ?? identity;
        const next = Quaternion.Slerp(prev, targetQuat, blendAlpha);
        this._blendedBones.set(boneName, next);

        if (!hasCustomMotion) {
          bone.linkedBone.setRotationQuaternion(next, Space.LOCAL);
        }
      }
    }

    // 5. Morph blending for reactions & 5-vowel lip-sync
    this._updateReactionMorphs(baseMorphWeights);
    this._speakingAmplitude = this._lipSync.update(
      dt,
      hasCustomMotion,
      baseMorphWeights
    );
  }

  private _updateExpressionTransition(
    dt: number,
    baseMorphWeights: Map<string, number>
  ): void {
    const tr = this._expressionTransition;
    if (!tr || !this._model) return;

    tr.elapsedSec += dt;
    const t = smoothstep01(tr.elapsedSec / tr.blendSec);

    const allKeys = new Set<string>([
      ...tr.fromWeights.keys(),
      ...tr.targetWeights.keys(),
    ]);

    for (const morphName of allKeys) {
      const from = tr.fromWeights.get(morphName) ?? 0;
      const to = tr.targetWeights.get(morphName) ?? 0;
      const next = Math.max(0, Math.min(1, from + (to - from) * t));
      if (next <= 0.001 && to === 0 && t >= 1) {
        baseMorphWeights.delete(morphName);
        this._model.morph.setMorphWeight(morphName, 0);
      } else {
        baseMorphWeights.set(morphName, next);
        this._model.morph.setMorphWeight(morphName, next);
      }
    }

    if (tr.holdSec !== null && !tr.reverting && tr.elapsedSec >= tr.holdSec) {
      tr.fromWeights = new Map(baseMorphWeights);
      tr.targetWeights = new Map();
      tr.elapsedSec = 0;
      tr.blendSec = 0.24;
      tr.reverting = true;
      tr.onApply?.(baseMorphWeights);
      return;
    }

    if (tr.elapsedSec >= tr.blendSec && (tr.holdSec === null || tr.reverting)) {
      this._expressionTransition = null;
      tr.onApply?.(baseMorphWeights);
      if (tr.reverting) {
        tr.onExpire?.();
      }
    }
  }

  private _computeReactionPose(): Map<string, Quaternion> {
    const out = new Map<string, Quaternion>();
    if (!this._reaction) return out;

    const t = this._reaction.elapsedSec;
    switch (this._reaction.kind) {
      case "headpat": {
        const nod = Math.sin(t * 7.5) * 0.05;
        out.set("首", Quaternion.RotationYawPitchRoll(0, -0.06 + nod * 0.4, 0.09));
        out.set("頭", Quaternion.RotationYawPitchRoll(0.04, -0.09 + nod, 0.14));
        out.set("左肩", Quaternion.RotationYawPitchRoll(0, 0, -0.04));
        out.set("右肩", Quaternion.RotationYawPitchRoll(0, 0, 0.04));
        break;
      }
      case "face_poke": {
        out.set("首", Quaternion.RotationYawPitchRoll(0.05, 0.07, -0.06));
        out.set("頭", Quaternion.RotationYawPitchRoll(0.08, 0.1, -0.1));
        break;
      }
      case "torso_poke": {
        out.set("上半身", Quaternion.RotationYawPitchRoll(0.05, 0.04, -0.03));
        out.set("頭", Quaternion.RotationYawPitchRoll(-0.04, -0.05, 0.07));
        break;
      }
      case "wave_l": {
        const wave = Math.sin(t * 8.0) * 0.24;
        out.set("頭", Quaternion.RotationYawPitchRoll(0.08, -0.04, -0.08));
        out.set("左肩", Quaternion.RotationYawPitchRoll(0, 0, 0.14));
        out.set("左腕", Quaternion.RotationYawPitchRoll(0, -0.25, 0.55));
        out.set("左ひじ", Quaternion.RotationYawPitchRoll(0, -0.45, 0.35 + wave));
        break;
      }
      case "wave_r": {
        const wave = Math.sin(t * 8.0) * 0.24;
        out.set("頭", Quaternion.RotationYawPitchRoll(-0.08, -0.04, 0.08));
        out.set("右肩", Quaternion.RotationYawPitchRoll(0, 0, -0.14));
        out.set("右腕", Quaternion.RotationYawPitchRoll(0, -0.25, -0.55));
        out.set("右ひじ", Quaternion.RotationYawPitchRoll(0, -0.45, -0.35 - wave));
        break;
      }
      case "nod": {
        const dip = Math.max(0, Math.sin(t * 9.5)) * 0.14;
        out.set("首", Quaternion.RotationYawPitchRoll(0, dip * 0.4, 0));
        out.set("頭", Quaternion.RotationYawPitchRoll(0, dip, 0));
        break;
      }
      case "shake_head": {
        const shake = Math.sin(t * 10.5) * 0.18;
        out.set("首", Quaternion.RotationYawPitchRoll(shake * 0.35, 0, 0));
        out.set("頭", Quaternion.RotationYawPitchRoll(shake, 0, shake * 0.08));
        break;
      }
    }

    return out;
  }

  private _computeSpeakingPose(
    dt: number,
    hasCustomMotion: boolean
  ): Map<string, Quaternion> {
    const out = new Map<string, Quaternion>();
    if (!this._lipSync.isActive || hasCustomMotion || this._reaction) {
      return out;
    }

    this._speakingTimeSec += dt;
    const motionScale = 0.35 + 0.65 * this._speakingAmplitude;
    const nod = Math.sin(this._speakingTimeSec * 4.2) * 0.025 * motionScale;
    const tilt = Math.sin(this._speakingTimeSec * 1.9) * 0.03 * motionScale;
    out.set("頭", Quaternion.RotationYawPitchRoll(tilt, nod, tilt * 0.5));
    return out;
  }

  private _updateReactionMorphs(baseMorphWeights: ReadonlyMap<string, number>): void {
    if (!this._model) return;
    const activeWeights = this._reaction?.morphWeights ?? {};
    const blend = this._reactionBlend;

    // Restore any morphs no longer in the active reaction
    for (const morphName of this._reactionMorphOwned) {
      if (!(morphName in activeWeights) || blend <= 0.005) {
        const base = baseMorphWeights.get(morphName) ?? 0;
        this._model.morph.setMorphWeight(morphName, base);
        if (blend <= 0.005) {
          this._reactionMorphOwned.delete(morphName);
        }
      }
    }

    if (blend <= 0.005) return;

    for (const [morphName, targetWeight] of Object.entries(activeWeights)) {
      const base = baseMorphWeights.get(morphName) ?? 0;
      const next = base + (targetWeight - base) * blend;
      this._model.morph.setMorphWeight(morphName, Math.max(0, Math.min(1, next)));
      this._reactionMorphOwned.add(morphName);
    }
  }

  private _clearReactionMorphs(baseMorphWeights: Record<string, number>): void {
    if (!this._model) {
      this._reactionMorphOwned.clear();
      return;
    }
    for (const morphName of this._reactionMorphOwned) {
      this._model.morph.setMorphWeight(morphName, baseMorphWeights[morphName] ?? 0);
    }
    this._reactionMorphOwned.clear();
  }
}
