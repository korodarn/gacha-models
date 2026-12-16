import type { Camera } from "@babylonjs/core/Cameras/camera";
import "@babylonjs/core/Culling/ray";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";

import type { CharacterRigBone, CharacterRigModel } from "./types";

const NECK_CANDIDATES = ["首", "neck", "Neck", "Bip001_Neck", "mixamorig:Neck", "neck_01"] as const;
const HEAD_CANDIDATES = ["頭", "head", "Head", "Bip001_Head", "face_Head", "mixamorig:Head", "Bip001 Head", "head_01"] as const;
const LEFT_EYE_CANDIDATES = ["左目", "eye_l", "Eye_L", "LeftEye", "leftEye", "eye.L"] as const;
const RIGHT_EYE_CANDIDATES = ["右目", "eye_r", "Eye_R", "RightEye", "rightEye", "eye.R"] as const;

function findBone(
  bones: readonly CharacterRigBone[],
  candidates: readonly string[]
): CharacterRigBone | null {
  for (const name of candidates) {
    const lower = name.toLowerCase();
    const found =
      bones.find((b) => b.name === name) ??
      bones.find((b) => b.name.toLowerCase() === lower);
    if (found) return found;
  }
  return null;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * Smoothly damped head, neck, and eye cursor look-at controller with
 * anatomical yaw/pitch limits and behind-character falloff.
 */
export class LookAtController {
  private _enabled = true;
  private _model: CharacterRigModel | null = null;
  private _rootMesh: TransformNode | null = null;

  private _neckBone: CharacterRigBone | null = null;
  private _headBone: CharacterRigBone | null = null;
  private _leftEyeBone: CharacterRigBone | null = null;
  private _rightEyeBone: CharacterRigBone | null = null;

  private _pointerActive = false;
  private _pointerX = 0;
  private _pointerY = 0;

  // Damped yaw/pitch state (radians)
  private _headYaw = 0;
  private _headPitch = 0;
  private _eyeYaw = 0;
  private _eyePitch = 0;

  private readonly _tmpHeadBoneMat = new Matrix();
  private readonly _tmpHeadWorldMat = new Matrix();
  private readonly _tmpInvRootMat = new Matrix();
  private readonly _tmpHeadWorldPos = new Vector3();
  private readonly _tmpTargetWorldPos = new Vector3();
  private readonly _tmpDirWorld = new Vector3();
  private readonly _tmpDirLocal = new Vector3();

  public get enabled(): boolean {
    return this._enabled;
  }

  public setEnabled(enabled: boolean): void {
    this._enabled = enabled;
  }

  public attach(model: CharacterRigModel | null, rootMesh: TransformNode | null): void {
    this._model = model;
    this._rootMesh = rootMesh;
    this._headYaw = 0;
    this._headPitch = 0;
    this._eyeYaw = 0;
    this._eyePitch = 0;

    if (!model) {
      this._neckBone = null;
      this._headBone = null;
      this._leftEyeBone = null;
      this._rightEyeBone = null;
      return;
    }

    this._neckBone = findBone(model.runtimeBones, NECK_CANDIDATES);
    this._headBone = findBone(model.runtimeBones, HEAD_CANDIDATES);
    this._leftEyeBone = findBone(model.runtimeBones, LEFT_EYE_CANDIDATES);
    this._rightEyeBone = findBone(model.runtimeBones, RIGHT_EYE_CANDIDATES);
  }

  public setPointer(canvasX: number, canvasY: number): void {
    this._pointerActive = true;
    this._pointerX = canvasX;
    this._pointerY = canvasY;
  }

  public clearPointer(): void {
    this._pointerActive = false;
  }

  /**
   * Computes the damped look-at bone rotations for this frame.
   * Returns a map of MMD bone name -> local rotation quaternion.
   */
  public computePose(
    dtSeconds: number,
    scene: Scene,
    camera: Camera,
    strength = 1.0
  ): Map<string, Quaternion> {
    const dt = Math.min(Math.max(dtSeconds, 0), 0.1);
    let targetHeadYaw = 0;
    let targetHeadPitch = 0;
    let targetEyeYaw = 0;
    let targetEyePitch = 0;

    if (
      this._enabled &&
      this._pointerActive &&
      this._model &&
      this._rootMesh &&
      this._headBone &&
      strength > 0.01
    ) {
      this._headBone.getWorldMatrixToRef(this._tmpHeadBoneMat);
      this._tmpHeadBoneMat.multiplyToRef(
        this._rootMesh.getWorldMatrix(),
        this._tmpHeadWorldMat
      );
      Vector3.TransformCoordinatesFromFloatsToRef(
        0,
        0,
        0,
        this._tmpHeadWorldMat,
        this._tmpHeadWorldPos
      );

      const camDist = Vector3.Distance(camera.position, this._tmpHeadWorldPos);
      const rayDist = Math.max(3.5, camDist * 0.72);
      const ray = scene.createPickingRay(
        this._pointerX,
        this._pointerY,
        Matrix.Identity(),
        camera
      );
      ray.origin.addToRef(
        ray.direction.scale(rayDist),
        this._tmpTargetWorldPos
      );

      this._tmpTargetWorldPos.subtractToRef(
        this._tmpHeadWorldPos,
        this._tmpDirWorld
      );

      this._rootMesh.getWorldMatrix().invertToRef(this._tmpInvRootMat);
      Vector3.TransformNormalToRef(
        this._tmpDirWorld,
        this._tmpInvRootMat,
        this._tmpDirLocal
      );

      if (this._tmpDirLocal.lengthSquared() > 1e-6) {
        this._tmpDirLocal.normalize();
        // MMD character faces -Z in local space.
        const rawYaw = Math.atan2(-this._tmpDirLocal.x, -this._tmpDirLocal.z);
        const rawPitch = Math.asin(clamp(this._tmpDirLocal.y, -1, 1));

        // Smoothly attenuate look-at if cursor ray points behind the character.
        const backFade =
          Math.abs(rawYaw) > 1.35
            ? clamp(1 - (Math.abs(rawYaw) - 1.35) / 0.55, 0, 1)
            : 1;
        const effectiveStrength = strength * backFade;

        targetHeadYaw = clamp(rawYaw, -0.72, 0.72) * effectiveStrength;
        targetHeadPitch = clamp(rawPitch, -0.38, 0.46) * effectiveStrength;

        // Eyes track slightly further and faster than the head.
        targetEyeYaw = clamp(rawYaw * 0.42, -0.28, 0.28) * effectiveStrength;
        targetEyePitch = clamp(rawPitch * 0.45, -0.20, 0.24) * effectiveStrength;
      }
    }

    const headAlpha = 1 - Math.exp(-8.5 * dt);
    const eyeAlpha = 1 - Math.exp(-15.0 * dt);

    this._headYaw += (targetHeadYaw - this._headYaw) * headAlpha;
    this._headPitch += (targetHeadPitch - this._headPitch) * headAlpha;
    this._eyeYaw += (targetEyeYaw - this._eyeYaw) * eyeAlpha;
    this._eyePitch += (targetEyePitch - this._eyePitch) * eyeAlpha;

    const out = new Map<string, Quaternion>();
    if (
      Math.abs(this._headYaw) < 1e-4 &&
      Math.abs(this._headPitch) < 1e-4 &&
      Math.abs(this._eyeYaw) < 1e-4 &&
      Math.abs(this._eyePitch) < 1e-4
    ) {
      return out;
    }

    if (this._neckBone) {
      out.set(
        this._neckBone.name,
        Quaternion.RotationYawPitchRoll(
          this._headYaw * 0.35,
          this._headPitch * 0.35,
          0
        )
      );
    }
    if (this._headBone) {
      const headShare = this._neckBone ? 0.65 : 1.0;
      out.set(
        this._headBone.name,
        Quaternion.RotationYawPitchRoll(
          this._headYaw * headShare,
          this._headPitch * headShare,
          0
        )
      );
    }
    if (this._leftEyeBone) {
      out.set(
        this._leftEyeBone.name,
        Quaternion.RotationYawPitchRoll(this._eyeYaw, this._eyePitch, 0)
      );
    }
    if (this._rightEyeBone) {
      out.set(
        this._rightEyeBone.name,
        Quaternion.RotationYawPitchRoll(this._eyeYaw, this._eyePitch, 0)
      );
    }

    return out;
  }
}
