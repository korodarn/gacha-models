import { Space } from "@babylonjs/core/Maths/math.axis";
import { Quaternion } from "@babylonjs/core/Maths/math.vector";
import type { Camera } from "@babylonjs/core/Cameras/camera";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";

import {
  type BoneAxisFrame,
  type CanonicalBoneRole,
  charEulerToLocalQuat,
  computeBoneAxisFrame,
  resolveCanonicalBones,
} from "./boneMatcher";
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
  StandingPoseId,
} from "./types";

export type ReactionKind =
  | "headpat"
  | "face_poke"
  | "torso_poke"
  | "wave_l"
  | "wave_r"
  | "kick_l"
  | "kick_r"
  | "nod"
  | "shake_head"
  | "ponder"
  | "laugh_forward"
  | "laugh_back";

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
  private _bones = new Map<CanonicalBoneRole, CharacterRigBone>();
  private _axisFrames = new Map<CanonicalBoneRole, BoneAxisFrame>();
  private _blendedBones = new Map<CanonicalBoneRole, Quaternion>();
  private _reactionMorphOwned = new Set<string>();

  private _state: AnimationState = "idle";
  private _standingPose: StandingPoseId = "stand_neutral";
  private _standingPoseTimeSec = 0;
  private _reaction: ActiveReaction | null = null;
  private _expressionTransition: ExpressionTransition | null = null;
  private _speakingTimeSec = 0;
  private _speakingBlend = 0;
  private _speakingAmplitude = 0;

  private _reactionBlend = 0;
  private _reactionDecayRate = 14;
  private _proceduralBlend = 1;
  private _proceduralBlendRate = 10;
  private _wasCustomMotion = false;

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

  public get standingPose(): StandingPoseId {
    return this._standingPose;
  }

  public setStandingPose(pose: StandingPoseId): void {
    if (this._standingPose === pose) return;
    this._standingPose = pose;
    this._standingPoseTimeSec = 0;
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
    this._axisFrames.clear();
    this._blendedBones.clear();
    this._reaction = null;
    this._reactionBlend = 0;
    this._speakingBlend = 0;
    this._speakingAmplitude = 0;
    this._wasCustomMotion = false;

    this._idle.attach(model, availableMorphs);
    this._lookAt.attach(model, rootMesh);

    if (!model) return;

    const resolved = resolveCanonicalBones(model.runtimeBones);
    for (const [role, bone] of resolved) {
      this._bones.set(role, bone);
      this._axisFrames.set(role, computeBoneAxisFrame(bone));
      this._blendedBones.set(role, Quaternion.Identity());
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
      case "leg_l":
      case "foot_l":
        this.triggerReaction("kick_l", 1.25);
        return "kick_l";
      case "leg_r":
      case "foot_r":
        this.triggerReaction("kick_r", 1.25);
        return "kick_r";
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
    else if (kind === "kick_l" || kind === "kick_r") preset = "angry";
    else if (kind === "nod" || kind === "shake_head") preset = null;
    else if (kind === "ponder") preset = "sad";
    else if (kind === "laugh_forward" || kind === "laugh_back") preset = "happy";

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

    // 2. Look-at pose (slightly attenuated during strong reactions so head-tilt reads cleanly;
    //    ponder drives wandering eye movement up and side-to-side).
    const lookStrength = hasCustomMotion
      ? 0
      : Math.max(0.35, 1 - this._reactionBlend * 0.45);
    let gazeOverride:
      | { yawNorm: number; pitchNorm: number; weight: number }
      | undefined;
    if (this._reaction?.kind === "ponder" && this._reactionBlend > 0.01) {
      const pt = this._reaction.elapsedSec;
      gazeOverride = {
        yawNorm: Math.sin(pt * 2.15) * 0.85,
        pitchNorm: 0.55 + Math.sin(pt * 1.35) * 0.25,
        weight: this._reactionBlend,
      };
    }
    const lookPose = this._lookAt.computePose(
      dt,
      scene,
      camera,
      lookStrength,
      gazeOverride
    );

    // 3. Standing pose, reaction, & speaking poses
    const standingPose = this._computeStandingPose(dt, hasCustomMotion);
    const reactionPose = this._computeReactionPose();
    const speakingPose = this._computeSpeakingPose(dt, hasCustomMotion);

    // 4. Compose & cross-fade bones
    if (hasCustomMotion) {
      if (!this._wasCustomMotion) {
        const identity = Quaternion.Identity();
        for (const [, bone] of this._bones) {
          bone.linkedBone.setRotationQuaternion(identity, Space.LOCAL);
        }
        this._blendedBones.clear();
        this._proceduralBlend = 0;
        this._wasCustomMotion = true;
      }
    } else {
      this._wasCustomMotion = false;
      const blendAlpha = 1 - Math.exp(-14 * dt);
      const identity = Quaternion.Identity();

      for (const [role, bone] of this._bones) {
        let targetQuat = identity.clone();

        const idleQ = idlePose?.get(role as never);
        if (idleQ) {
          targetQuat = targetQuat.multiply(idleQ);
        }

        const standQ = standingPose.get(role);
        if (standQ) {
          targetQuat = targetQuat.multiply(standQ);
        }

        const lookQ = lookPose.get(bone.name);
        if (lookQ) {
          targetQuat = targetQuat.multiply(lookQ);
        }

        const reactQ = reactionPose.get(role);
        if (reactQ && this._reactionBlend > 0.005) {
          const weightedReact = Quaternion.Slerp(
            identity,
            reactQ,
            this._reactionBlend
          );
          targetQuat = targetQuat.multiply(weightedReact);
        }

        const speakQ = speakingPose.get(role);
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

        const prev = this._blendedBones.get(role) ?? identity;
        const next = Quaternion.Slerp(prev, targetQuat, blendAlpha);
        this._blendedBones.set(role, next);

        bone.linkedBone.setRotationQuaternion(next, Space.LOCAL);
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

  private _poseRot(
    role: CanonicalBoneRole,
    yawRad: number,
    pitchRad: number,
    rollRad: number
  ): Quaternion {
    return charEulerToLocalQuat(
      this._axisFrames.get(role),
      yawRad,
      pitchRad,
      rollRad
    );
  }

  private _computeStandingPose(
    dt: number,
    hasCustomMotion: boolean
  ): Map<CanonicalBoneRole, Quaternion> {
    const out = new Map<CanonicalBoneRole, Quaternion>();
    if (hasCustomMotion || this._standingPose === "stand_neutral") {
      return out;
    }

    this._standingPoseTimeSec += dt;
    const t = this._standingPoseTimeSec;

    switch (this._standingPose) {
      case "arms_relaxed": {
        out.set("upper_arm_l", this._poseRot("upper_arm_l", 0, 0.04, -0.18));
        out.set("upper_arm_r", this._poseRot("upper_arm_r", 0, 0.04, 0.18));
        out.set("forearm_l", this._poseRot("forearm_l", 0, 0.18, 0.04));
        out.set("forearm_r", this._poseRot("forearm_r", 0, 0.18, -0.04));
        break;
      }
      case "arms_crossed": {
        out.set("shoulder_l", this._poseRot("shoulder_l", 0.08, 0, -0.05));
        out.set("shoulder_r", this._poseRot("shoulder_r", -0.08, 0, 0.05));
        out.set("upper_arm_l", this._poseRot("upper_arm_l", -0.45, 0.55, 0.25));
        out.set("upper_arm_r", this._poseRot("upper_arm_r", 0.45, 0.55, -0.25));
        out.set("forearm_l", this._poseRot("forearm_l", -1.15, 0.65, 0.15));
        out.set("forearm_r", this._poseRot("forearm_r", 1.15, 0.65, -0.15));
        break;
      }
      case "hand_on_hip": {
        out.set("spine_upper", this._poseRot("spine_upper", 0.04, 0, -0.04));
        out.set("shoulder_r", this._poseRot("shoulder_r", 0, 0, -0.08));
        out.set("upper_arm_r", this._poseRot("upper_arm_r", 0.12, -0.15, -0.52));
        out.set("forearm_r", this._poseRot("forearm_r", 0.95, 0.45, 0.35));
        out.set("upper_arm_l", this._poseRot("upper_arm_l", 0, 0.05, -0.14));
        break;
      }
      case "wave_l": {
        const wave = Math.sin(t * 5.2) * 0.24;
        out.set("head", this._poseRot("head", 0.06, -0.03, -0.06));
        out.set("shoulder_l", this._poseRot("shoulder_l", 0, 0, 0.14));
        out.set("upper_arm_l", this._poseRot("upper_arm_l", 0, 0.25, 1.05));
        out.set("forearm_l", this._poseRot("forearm_l", 0, 0.45, 0.65 + wave));
        break;
      }
      case "wave_r": {
        const wave = Math.sin(t * 5.2) * 0.24;
        out.set("head", this._poseRot("head", -0.06, -0.03, 0.06));
        out.set("shoulder_r", this._poseRot("shoulder_r", 0, 0, -0.14));
        out.set("upper_arm_r", this._poseRot("upper_arm_r", 0, 0.25, -1.05));
        out.set("forearm_r", this._poseRot("forearm_r", 0, 0.45, -0.65 - wave));
        break;
      }
      case "wave_overhead": {
        const wave = Math.sin(t * 5.5) * 0.22;
        out.set("spine_upper", this._poseRot("spine_upper", 0, -0.04, -0.04));
        out.set("head", this._poseRot("head", -0.05, -0.06, 0.06));
        out.set("shoulder_r", this._poseRot("shoulder_r", 0, 0, -0.22));
        out.set("upper_arm_r", this._poseRot("upper_arm_r", 0, 0.2, -1.95));
        out.set("forearm_r", this._poseRot("forearm_r", 0, 0.15, -0.25 + wave));
        break;
      }
    }

    return out;
  }

  private _computeReactionPose(): Map<CanonicalBoneRole, Quaternion> {
    const out = new Map<CanonicalBoneRole, Quaternion>();
    if (!this._reaction) return out;

    const t = this._reaction.elapsedSec;
    switch (this._reaction.kind) {
      case "headpat": {
        const nod = Math.sin(t * 7.5) * 0.05;
        out.set("neck", this._poseRot("neck", 0, -0.06 + nod * 0.4, 0.09));
        out.set("head", this._poseRot("head", 0.04, -0.09 + nod, 0.14));
        out.set("shoulder_l", this._poseRot("shoulder_l", 0, 0, -0.04));
        out.set("shoulder_r", this._poseRot("shoulder_r", 0, 0, 0.04));
        break;
      }
      case "face_poke": {
        out.set("neck", this._poseRot("neck", 0.05, 0.07, -0.06));
        out.set("head", this._poseRot("head", 0.08, 0.1, -0.1));
        break;
      }
      case "torso_poke": {
        out.set("spine_lower", this._poseRot("spine_lower", 0.05, 0.04, -0.03));
        out.set("head", this._poseRot("head", -0.04, -0.05, 0.07));
        break;
      }
      case "wave_l": {
        const wave = Math.sin(t * 8.0) * 0.22;
        out.set("head", this._poseRot("head", 0.08, -0.04, -0.08));
        out.set("shoulder_l", this._poseRot("shoulder_l", 0, 0.08, 0.18));
        out.set("upper_arm_l", this._poseRot("upper_arm_l", 0.18, 0.62, 1.38));
        out.set("forearm_l", this._poseRot("forearm_l", 0.25, 0.92, 1.05 + wave));
        break;
      }
      case "wave_r": {
        const wave = Math.sin(t * 8.0) * 0.22;
        out.set("head", this._poseRot("head", -0.08, -0.04, 0.08));
        out.set("shoulder_r", this._poseRot("shoulder_r", 0, 0.08, -0.18));
        out.set("upper_arm_r", this._poseRot("upper_arm_r", -0.18, 0.62, -1.38));
        out.set("forearm_r", this._poseRot("forearm_r", -0.25, 0.92, -1.05 - wave));
        break;
      }
      case "kick_l": {
        const kick = Math.max(0, Math.sin(t * 6.5));
        out.set("spine_lower", this._poseRot("spine_lower", 0.06, -0.06 * kick, -0.05 * kick));
        out.set("head", this._poseRot("head", -0.08, 0.05, 0.06));
        out.set("thigh_l", this._poseRot("thigh_l", 0, 0.58 * kick, 0.08 * kick));
        out.set("calf_l", this._poseRot("calf_l", 0, -0.35 * kick, 0));
        out.set("foot_l", this._poseRot("foot_l", 0, -0.25 * kick, 0));
        break;
      }
      case "kick_r": {
        const kick = Math.max(0, Math.sin(t * 6.5));
        out.set("spine_lower", this._poseRot("spine_lower", -0.06, -0.06 * kick, 0.05 * kick));
        out.set("head", this._poseRot("head", 0.08, 0.05, -0.06));
        out.set("thigh_r", this._poseRot("thigh_r", 0, 0.58 * kick, -0.08 * kick));
        out.set("calf_r", this._poseRot("calf_r", 0, -0.35 * kick, 0));
        out.set("foot_r", this._poseRot("foot_r", 0, -0.25 * kick, 0));
        break;
      }
      case "nod": {
        const dip = Math.max(0, Math.sin(t * 9.5)) * 0.14;
        out.set("neck", this._poseRot("neck", 0, -dip * 0.4, 0));
        out.set("head", this._poseRot("head", 0, -dip, 0));
        break;
      }
      case "shake_head": {
        const shake = Math.sin(t * 10.5) * 0.18;
        out.set("neck", this._poseRot("neck", shake * 0.35, 0, 0));
        out.set("head", this._poseRot("head", shake, 0, shake * 0.08));
        break;
      }
      case "ponder": {
        // Gentle head tilt & side-to-side sway while eyes wander up/sideways
        const sway = Math.sin(t * 2.15) * 0.11;
        const bob = Math.sin(t * 1.35) * 0.04;
        out.set("spine_lower", this._poseRot("spine_lower", sway * 0.15, 0.02, 0.03));
        out.set("neck", this._poseRot("neck", sway * 0.35, 0.04 + bob * 0.3, 0.08));
        out.set("head", this._poseRot("head", sway, 0.06 + bob, 0.13));
        // Bring right hand up thoughtfully near chin/chest
        out.set("shoulder_r", this._poseRot("shoulder_r", 0, 0.06, -0.06));
        out.set("upper_arm_r", this._poseRot("upper_arm_r", -0.35, 0.55, -0.38));
        out.set("forearm_r", this._poseRot("forearm_r", -0.15, 0.72, -0.85));
        break;
      }
      case "laugh_forward": {
        // Rhythmic laugh leaning forward slightly with shoulders & hand
        const bounce = Math.abs(Math.sin(t * 11.0));
        const forward = 0.12 + bounce * 0.07;
        out.set("spine_lower", this._poseRot("spine_lower", 0, -forward * 0.65, 0));
        out.set("spine_upper", this._poseRot("spine_upper", 0, -forward * 0.45, 0));
        out.set("neck", this._poseRot("neck", 0, -0.04 - bounce * 0.04, 0));
        out.set("head", this._poseRot("head", Math.sin(t * 5.5) * 0.05, -0.08 - bounce * 0.08, 0.05));
        out.set("shoulder_l", this._poseRot("shoulder_l", 0, 0.03 * bounce, -0.04 * bounce));
        out.set("shoulder_r", this._poseRot("shoulder_r", 0, 0.03 * bounce, 0.04 * bounce));
        out.set("upper_arm_r", this._poseRot("upper_arm_r", -0.25, 0.42, -0.34));
        out.set("forearm_r", this._poseRot("forearm_r", 0, 0.55, -0.68 - bounce * 0.12));
        break;
      }
      case "laugh_back": {
        // Joyful laugh leaning backward with lively shoulder shake
        const bounce = Math.abs(Math.sin(t * 10.5));
        const back = 0.11 + bounce * 0.055;
        out.set("spine_lower", this._poseRot("spine_lower", 0, back * 0.55, 0));
        out.set("spine_upper", this._poseRot("spine_upper", 0, back * 0.45, 0));
        out.set("neck", this._poseRot("neck", 0, 0.06 + bounce * 0.05, 0));
        out.set("head", this._poseRot("head", Math.sin(t * 5.2) * 0.06, 0.12 + bounce * 0.09, -0.06));
        out.set("shoulder_l", this._poseRot("shoulder_l", 0, -0.04 * bounce, 0.06 * bounce));
        out.set("shoulder_r", this._poseRot("shoulder_r", 0, -0.04 * bounce, -0.06 * bounce));
        out.set("upper_arm_l", this._poseRot("upper_arm_l", 0.1, 0.25, 0.24 + bounce * 0.06));
        out.set("upper_arm_r", this._poseRot("upper_arm_r", -0.1, 0.25, -0.24 - bounce * 0.06));
        break;
      }
    }

    return out;
  }

  private _computeSpeakingPose(
    dt: number,
    hasCustomMotion: boolean
  ): Map<CanonicalBoneRole, Quaternion> {
    const out = new Map<CanonicalBoneRole, Quaternion>();
    if (!this._lipSync.isActive || hasCustomMotion || this._reaction) {
      return out;
    }

    this._speakingTimeSec += dt;
    const motionScale = 0.35 + 0.65 * this._speakingAmplitude;
    const nod = Math.sin(this._speakingTimeSec * 4.2) * 0.025 * motionScale;
    const tilt = Math.sin(this._speakingTimeSec * 1.9) * 0.03 * motionScale;
    out.set("head", this._poseRot("head", tilt, -nod, tilt * 0.5));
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
