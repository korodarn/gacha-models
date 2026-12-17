import { Space } from "@babylonjs/core/Maths/math.axis";
import { Quaternion } from "@babylonjs/core/Maths/math.vector";

import {
  type BoneAxisFrame,
  CANONICAL_BONE_CANDIDATES,
  type CanonicalBoneRole,
  charEulerToLocalQuat,
  computeBoneAxisFrame,
  findNamedBone,
} from "./boneMatcher";
import type { CharacterRigBone, CharacterRigModel } from "./types";

const IDLE_BONE_ROLES = [
  "spine_lower",
  "spine_upper",
  "neck",
  "head",
  "shoulder_l",
  "shoulder_r",
] as const satisfies readonly CanonicalBoneRole[];

type IdleBoneName = (typeof IDLE_BONE_ROLES)[number];

const BLINK_MORPH_CANDIDATES = ["まばたき", "Blink", "blink", "eyeBlinkLeft", "Fcl_EYE_Close"] as const;

/**
 * Applies subtle breathing, head/upper-body micro-sway, and randomized eye blinks
 * when a character is idle (no active VMD/BVMD motion playing).
 */
export class ProceduralIdleController {
  private _model: CharacterRigModel | null = null;
  private _bones = new Map<IdleBoneName, CharacterRigBone>();
  private _axisFrames = new Map<IdleBoneName, BoneAxisFrame>();
  private _blinkMorphName: string | null = null;
  private _enabled = true;
  private _timeSec = 0;
  private _bonesDirty = false;
  private _blinkOwned = false;

  // Blink state machine
  private _nextBlinkInSec = 2.4;
  private _blinkElapsedSec = -1;
  private readonly _blinkDurationSec = 0.16;

  public get enabled(): boolean {
    return this._enabled;
  }

  public setEnabled(enabled: boolean): void {
    if (this._enabled === enabled) return;
    this._enabled = enabled;
    if (!enabled) {
      this._resetBones();
      this._resetBlink();
    }
  }

  public attach(model: CharacterRigModel | null, availableMorphs: readonly string[]): void {
    this._resetBones();
    this._resetBlink();
    this._model = model;
    this._bones.clear();
    this._axisFrames.clear();
    this._blinkMorphName = null;
    this._timeSec = 0;
    this._nextBlinkInSec = 1.6 + Math.random() * 2.2;
    this._blinkElapsedSec = -1;

    if (!model) return;

    for (const role of IDLE_BONE_ROLES) {
      const found = findNamedBone(model.runtimeBones, CANONICAL_BONE_CANDIDATES[role]);
      if (found) {
        this._bones.set(role, found);
        this._axisFrames.set(role, computeBoneAxisFrame(found));
      }
    }

    const morphSet = new Set(availableMorphs);
    for (const candidate of BLINK_MORPH_CANDIDATES) {
      if (morphSet.has(candidate)) {
        this._blinkMorphName = candidate;
        break;
      }
    }
  }

  public getBlinkMorphName(): string | null {
    return this._blinkMorphName;
  }

  public update(
    dtSeconds: number,
    hasActiveMotion: boolean,
    manualBlinkWeight: number | null
  ): void {
    const offsets = this.computePose(
      dtSeconds,
      hasActiveMotion,
      manualBlinkWeight
    );
    if (!offsets) return;
    for (const [name, quat] of offsets) {
      const bone = this._bones.get(name);
      if (bone) {
        bone.linkedBone.setRotationQuaternion(quat, Space.LOCAL);
      }
    }
    this._bonesDirty = true;
  }

  /**
   * Advances procedural idle timers and auto-blink, returning the desired
   * local bone rotation offsets without writing directly to the skeleton.
   * Returns null when disabled or when a custom motion is active.
   */
  public computePose(
    dtSeconds: number,
    hasActiveMotion: boolean,
    manualBlinkWeight: number | null
  ): Map<IdleBoneName, Quaternion> | null {
    if (!this._model || !this._enabled) {
      return null;
    }

    const dt = Math.min(Math.max(dtSeconds, 0), 0.1);
    this._timeSec += dt;

    if (hasActiveMotion) {
      if (this._bonesDirty) {
        this._resetBones();
      }
      if (this._blinkOwned) {
        this._resetBlink();
      }
      return null;
    }

    // Gentle breathing + weight shift across torso, neck, head, and shoulders
    const breath = Math.sin(this._timeSec * 1.65);
    const sway = Math.sin(this._timeSec * 0.72);
    const headDrift = Math.sin(this._timeSec * 0.53 + 0.8);

    const out = new Map<IdleBoneName, Quaternion>();
    out.set(
      "spine_lower",
      charEulerToLocalQuat(
        this._axisFrames.get("spine_lower"),
        sway * 0.012,
        breath * 0.012,
        sway * 0.01
      )
    );
    out.set(
      "spine_upper",
      charEulerToLocalQuat(
        this._axisFrames.get("spine_upper"),
        -sway * 0.008,
        -breath * 0.018,
        0
      )
    );
    out.set(
      "neck",
      charEulerToLocalQuat(
        this._axisFrames.get("neck"),
        headDrift * 0.016,
        breath * 0.008,
        -sway * 0.008
      )
    );
    out.set(
      "head",
      charEulerToLocalQuat(
        this._axisFrames.get("head"),
        headDrift * 0.022,
        -breath * 0.01,
        sway * 0.012
      )
    );
    out.set(
      "shoulder_l",
      charEulerToLocalQuat(this._axisFrames.get("shoulder_l"), 0, 0, -breath * 0.014)
    );
    out.set(
      "shoulder_r",
      charEulerToLocalQuat(this._axisFrames.get("shoulder_r"), 0, 0, breath * 0.014)
    );

    // Auto-blink unless the user is manually overriding the blink morph slider
    if (this._blinkMorphName && manualBlinkWeight === null) {
      this._updateBlink(dt);
    } else if (this._blinkOwned) {
      this._blinkOwned = false;
    }

    return out;
  }

  private _updateBlink(dt: number): void {
    if (!this._model || !this._blinkMorphName) return;

    if (this._blinkElapsedSec < 0) {
      this._nextBlinkInSec -= dt;
      if (this._nextBlinkInSec <= 0) {
        this._blinkElapsedSec = 0;
      }
      return;
    }

    this._blinkElapsedSec += dt;
    const progress = this._blinkElapsedSec / this._blinkDurationSec;
    if (progress >= 1) {
      this._model.morph.setMorphWeight(this._blinkMorphName, 0);
      this._blinkOwned = false;
      this._blinkElapsedSec = -1;
      // Occasional double-blink feels natural
      this._nextBlinkInSec =
        Math.random() < 0.18 ? 0.16 : 2.6 + Math.random() * 3.2;
      return;
    }

    // Triangle pulse: quick close, smooth open
    const weight = progress < 0.4 ? progress / 0.4 : (1 - progress) / 0.6;
    this._model.morph.setMorphWeight(
      this._blinkMorphName,
      Math.max(0, Math.min(1, weight))
    );
    this._blinkOwned = true;
  }

  private _resetBones(): void {
    if (!this._bonesDirty) return;
    this._bonesDirty = false;
    const identity = Quaternion.Identity();
    for (const bone of this._bones.values()) {
      bone.linkedBone.setRotationQuaternion(identity, Space.LOCAL);
    }
  }

  private _resetBlink(): void {
    if (!this._blinkOwned) return;
    this._blinkOwned = false;
    if (this._model && this._blinkMorphName) {
      this._model.morph.setMorphWeight(this._blinkMorphName, 0);
    }
  }
}
