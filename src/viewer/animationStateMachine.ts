import { Space } from "@babylonjs/core/Maths/math.axis";
import { Quaternion } from "@babylonjs/core/Maths/math.vector";
import type { Camera } from "@babylonjs/core/Cameras/camera";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Scene } from "@babylonjs/core/scene";
import type { IMmdModel } from "babylon-mmd/esm/Runtime/IMmdModel";
import type { IMmdRuntimeBone } from "babylon-mmd/esm/Runtime/IMmdRuntimeBone";

import { resolvePresetMorphWeights, VOWEL_VISEMES } from "./expressions";
import { LookAtController } from "./lookAtController";
import { ProceduralIdleController } from "./proceduralIdle";
import type {
  AnimationState,
  BodyPartId,
  ExpressionPresetId,
} from "./types";

export type ReactionKind =
  | "headpat"
  | "face_poke"
  | "torso_poke"
  | "wave_l"
  | "wave_r";

interface ActiveReaction {
  kind: ReactionKind;
  elapsedSec: number;
  durationSec: number;
  morphWeights: Record<string, number>;
}

const CONTROLLED_BONE_NAMES = [
  "上半身",
  "上半身2",
  "首",
  "頭",
  "左肩",
  "右肩",
  "左目",
  "右目",
  "左腕",
  "左ひじ",
  "右腕",
  "右ひじ",
] as const;

function smoothstep01(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/**
 * Lightweight companion animation state machine managing smooth cross-fade
 * blending across `idle`, `reacting`, `speaking`, and `custom_motion` states,
 * while composing procedural idle, cursor look-at, and interaction reactions.
 */
export class AnimationStateMachine {
  private readonly _idle: ProceduralIdleController;
  private readonly _lookAt: LookAtController;

  private _model: IMmdModel | null = null;
  private _availableMorphs: string[] = [];
  private _bones = new Map<string, IMmdRuntimeBone>();
  private _blendedBones = new Map<string, Quaternion>();
  private _reactionMorphOwned = new Set<string>();
  private _speakingMorphName: string | null = null;
  private _speakingMorphOwned = false;

  private _state: AnimationState = "idle";
  private _reaction: ActiveReaction | null = null;
  private _speakingSimulated = false;
  private _speakingTimeSec = 0;
  private _customMotionActive = false;

  private _reactionBlend = 0;
  private _proceduralBlend = 1;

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
    return this._speakingSimulated;
  }

  public setSpeakingSimulated(enabled: boolean): void {
    if (this._speakingSimulated === enabled) return;
    this._speakingSimulated = enabled;
    this._speakingTimeSec = 0;
    if (!enabled) {
      this._clearSpeakingMorph();
    }
  }

  public attach(
    model: IMmdModel | null,
    rootMesh: AbstractMesh | null,
    availableMorphs: readonly string[]
  ): void {
    this._clearReactionMorphs({});
    this._clearSpeakingMorph();
    this._model = model;
    this._availableMorphs = [...availableMorphs];
    this._bones.clear();
    this._blendedBones.clear();
    this._reaction = null;
    this._reactionBlend = 0;
    this._speakingMorphName = null;

    this._idle.attach(model, availableMorphs);
    this._lookAt.attach(model, rootMesh);

    if (!model) return;

    for (const bone of model.runtimeBones) {
      if ((CONTROLLED_BONE_NAMES as readonly string[]).includes(bone.name)) {
        this._bones.set(bone.name, bone);
        this._blendedBones.set(bone.name, Quaternion.Identity());
      }
    }

    const morphSet = new Set(availableMorphs);
    for (const viseme of VOWEL_VISEMES) {
      for (const candidate of viseme.candidates) {
        if (morphSet.has(candidate)) {
          this._speakingMorphName = candidate;
          break;
        }
      }
      if (this._speakingMorphName) break;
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

  public triggerReaction(kind: ReactionKind, durationSec = 1.4): void {
    let preset: ExpressionPresetId = "happy";
    if (kind === "face_poke") preset = "surprised";
    else if (kind === "torso_poke") preset = "shy";

    const morphWeights = resolvePresetMorphWeights(preset, this._availableMorphs);
    if (kind === "headpat") {
      const shy = resolvePresetMorphWeights("shy", this._availableMorphs);
      for (const [k, v] of Object.entries(shy)) {
        if (!(k in morphWeights)) {
          morphWeights[k] = v * 0.55;
        }
      }
    }

    // If re-triggering the same reaction (e.g. continuous petting), keep it alive smoothly.
    if (this._reaction && this._reaction.kind === kind) {
      this._reaction.elapsedSec = Math.min(this._reaction.elapsedSec, 0.25);
      this._reaction.durationSec = Math.max(durationSec, 1.0);
      this._reaction.morphWeights = morphWeights;
      return;
    }

    this._reaction = {
      kind,
      elapsedSec: 0,
      durationSec,
      morphWeights,
    };
  }

  public update(
    dtSeconds: number,
    scene: Scene,
    camera: Camera,
    hasCustomMotion: boolean,
    baseMorphWeights: ReadonlyMap<string, number>
  ): void {
    const dt = Math.min(Math.max(dtSeconds, 0), 0.1);
    this._customMotionActive = hasCustomMotion;

    if (!this._model) {
      this._state = hasCustomMotion ? "custom_motion" : "idle";
      return;
    }

    // Advance reaction timer
    if (this._reaction) {
      this._reaction.elapsedSec += dt;
      if (this._reaction.elapsedSec >= this._reaction.durationSec || hasCustomMotion) {
        this._reaction = null;
      }
    }

    // Determine high-level state
    if (hasCustomMotion) {
      this._state = "custom_motion";
    } else if (this._reaction) {
      this._state = "reacting";
    } else if (this._speakingSimulated) {
      this._state = "speaking";
    } else {
      this._state = "idle";
    }

    // Smoothly blend procedural layer weight (0 during custom VMD motion, 1 otherwise)
    const targetProcBlend = hasCustomMotion ? 0 : 1;
    const procAlpha = 1 - Math.exp(-10 * dt);
    this._proceduralBlend += (targetProcBlend - this._proceduralBlend) * procAlpha;

    // Smoothly blend reaction weight
    let targetReactionWeight = 0;
    if (this._reaction && !hasCustomMotion) {
      const { elapsedSec, durationSec } = this._reaction;
      const fadeIn = smoothstep01(elapsedSec / 0.18);
      const fadeOut = smoothstep01((durationSec - elapsedSec) / 0.35);
      targetReactionWeight = Math.min(fadeIn, fadeOut);
    }
    const reactAlpha = 1 - Math.exp(-14 * dt);
    this._reactionBlend += (targetReactionWeight - this._reactionBlend) * reactAlpha;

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

    // 3. Reaction + speaking pose
    const reactionPose = this._computeReactionAndSpeakingPose(dt);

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

    // 5. Morph blending for reactions & simulated speaking
    this._updateReactionMorphs(baseMorphWeights);
    this._updateSpeakingMorph(dt, hasCustomMotion, baseMorphWeights);
  }

  private _computeReactionAndSpeakingPose(dt: number): Map<string, Quaternion> {
    const out = new Map<string, Quaternion>();

    if (this._reaction) {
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
      }
    } else if (this._speakingSimulated && !this._customMotionActive) {
      this._speakingTimeSec += dt;
      const nod = Math.sin(this._speakingTimeSec * 4.2) * 0.025;
      const tilt = Math.sin(this._speakingTimeSec * 1.9) * 0.03;
      out.set("頭", Quaternion.RotationYawPitchRoll(tilt, nod, tilt * 0.5));
    }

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

  private _updateSpeakingMorph(
    dt: number,
    hasCustomMotion: boolean,
    baseMorphWeights: ReadonlyMap<string, number>
  ): void {
    if (!this._model || !this._speakingMorphName) return;
    if (!this._speakingSimulated || hasCustomMotion) {
      this._clearSpeakingMorph(baseMorphWeights);
      return;
    }

    this._speakingTimeSec += dt;
    // Natural syllable-like envelope
    const raw =
      0.45 +
      0.32 * Math.sin(this._speakingTimeSec * 11.5) +
      0.23 * Math.sin(this._speakingTimeSec * 17.3 + 1.1);
    const weight = Math.max(0, Math.min(0.85, raw));
    const base = baseMorphWeights.get(this._speakingMorphName) ?? 0;
    this._model.morph.setMorphWeight(
      this._speakingMorphName,
      Math.max(base, weight)
    );
    this._speakingMorphOwned = true;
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

  private _clearSpeakingMorph(
    baseMorphWeights?: ReadonlyMap<string, number>
  ): void {
    if (!this._speakingMorphOwned) return;
    this._speakingMorphOwned = false;
    if (this._model && this._speakingMorphName) {
      const base = baseMorphWeights?.get(this._speakingMorphName) ?? 0;
      this._model.morph.setMorphWeight(this._speakingMorphName, base);
    }
  }
}
