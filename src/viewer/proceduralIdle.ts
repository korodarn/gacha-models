import { Space } from "@babylonjs/core/Maths/math.axis";
import { Quaternion } from "@babylonjs/core/Maths/math.vector";
import type { IMmdModel } from "babylon-mmd/esm/Runtime/IMmdModel";
import type { IMmdRuntimeBone } from "babylon-mmd/esm/Runtime/IMmdRuntimeBone";

const IDLE_BONE_NAMES = [
  "上半身",
  "上半身2",
  "首",
  "頭",
  "左肩",
  "右肩",
] as const;

type IdleBoneName = (typeof IDLE_BONE_NAMES)[number];

const BLINK_MORPH_CANDIDATES = ["まばたき", "Blink", "blink"] as const;

/**
 * Applies subtle breathing, head/upper-body micro-sway, and randomized eye blinks
 * when a character is idle (no active VMD/BVMD motion playing).
 */
export class ProceduralIdleController {
  private _model: IMmdModel | null = null;
  private _bones = new Map<IdleBoneName, IMmdRuntimeBone>();
  private _blinkMorphName: string | null = null;
  private _enabled = true;
  private _timeSec = 0;
  private _bonesDirty = false;
  private _blinkOwned = false;

  // Blink state machine
  private _nextBlinkInSec = 2.4;
  private _blinkElapsedSec = -1;
  private readonly _blinkDurationSec = 0.16;

  private readonly _tmpQuat = new Quaternion();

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

  public attach(model: IMmdModel | null, availableMorphs: readonly string[]): void {
    this._resetBones();
    this._resetBlink();
    this._model = model;
    this._bones.clear();
    this._blinkMorphName = null;
    this._timeSec = 0;
    this._nextBlinkInSec = 1.6 + Math.random() * 2.2;
    this._blinkElapsedSec = -1;

    if (!model) return;

    for (const bone of model.runtimeBones) {
      if ((IDLE_BONE_NAMES as readonly string[]).includes(bone.name)) {
        this._bones.set(bone.name as IdleBoneName, bone);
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
    if (!this._model || !this._enabled) {
      return;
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
      return;
    }

    // Gentle breathing + weight shift across torso, neck, head, and shoulders
    const breath = Math.sin(this._timeSec * 1.65);
    const sway = Math.sin(this._timeSec * 0.72);
    const headDrift = Math.sin(this._timeSec * 0.53 + 0.8);

    this._setBoneEuler("上半身", sway * 0.012, breath * 0.012, sway * 0.01);
    this._setBoneEuler("上半身2", -sway * 0.008, -breath * 0.018, 0);
    this._setBoneEuler("首", headDrift * 0.016, breath * 0.008, -sway * 0.008);
    this._setBoneEuler("頭", headDrift * 0.022, -breath * 0.01, sway * 0.012);
    this._setBoneEuler("左肩", 0, 0, -breath * 0.014);
    this._setBoneEuler("右肩", 0, 0, breath * 0.014);
    this._bonesDirty = true;

    // Auto-blink unless the user is manually overriding the blink morph slider
    if (this._blinkMorphName && manualBlinkWeight === null) {
      this._updateBlink(dt);
    } else if (this._blinkOwned) {
      this._blinkOwned = false;
    }
  }

  private _setBoneEuler(
    name: IdleBoneName,
    yaw: number,
    pitch: number,
    roll: number
  ): void {
    const bone = this._bones.get(name);
    if (!bone) return;
    Quaternion.RotationYawPitchRollToRef(yaw, pitch, roll, this._tmpQuat);
    bone.linkedBone.setRotationQuaternion(this._tmpQuat, Space.LOCAL);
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
