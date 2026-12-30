import type { Camera } from "@babylonjs/core/Cameras/camera";
import "@babylonjs/core/Culling/ray";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";

import {
  type BoneAxisFrame,
  CANONICAL_BONE_CANDIDATES,
  charEulerToLocalQuat,
  computeBoneAxisFrame,
  findNamedBone,
} from "./boneMatcher";
import type { CharacterRigBone, CharacterRigModel } from "./types";

const MONGIL_LEFT_EYE_RE =
  /(?:^|_)(?:l|left)[_-](?:bn[_-]?eye|eye[_-]?bn)(?:[_-]?low)?$/i;
const MONGIL_RIGHT_EYE_RE =
  /(?:^|_)(?:r|right)[_-](?:bn[_-]?eye|eye[_-]?bn)(?:[_-]?low)?$/i;

const HEAD_DEADZONE_RAD = 0.08;

function findEyeBone(
  bones: readonly CharacterRigBone[],
  side: "l" | "r"
): CharacterRigBone | null {
  const candidates =
    side === "l"
      ? CANONICAL_BONE_CANDIDATES.eye_l
      : CANONICAL_BONE_CANDIDATES.eye_r;
  const exact = findNamedBone(bones, candidates);
  if (exact) return exact;

  const pattern = side === "l" ? MONGIL_LEFT_EYE_RE : MONGIL_RIGHT_EYE_RE;
  return (
    bones.find(
      (b) =>
        pattern.test(b.name) &&
        !/eyelash|eyeshadow|bn\d{2}/i.test(b.name)
    ) ?? null
  );
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * Smoothly damped head, neck, and eye cursor look-at controller with
 * anatomical yaw/pitch limits, behind-character falloff, slight-movement
 * eye-lead deadzone, character-space axis normalization, and EndfieldFaceRig
 * gaze offset support.
 */
export class LookAtController {
  private _enabled = true;
  private _headWeight = 1.0;
  private _eyeWeight = 1.0;
  private _model: CharacterRigModel | null = null;
  private _rootMesh: TransformNode | null = null;

  private _neckBone: CharacterRigBone | null = null;
  private _headBone: CharacterRigBone | null = null;
  private _leftEyeBone: CharacterRigBone | null = null;
  private _rightEyeBone: CharacterRigBone | null = null;

  private _neckFrame: BoneAxisFrame | undefined;
  private _headFrame: BoneAxisFrame | undefined;
  private _leftEyeFrame: BoneAxisFrame | undefined;
  private _rightEyeFrame: BoneAxisFrame | undefined;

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

  public get headWeight(): number {
    return this._headWeight;
  }

  public get eyeWeight(): number {
    return this._eyeWeight;
  }

  public setWeights(headWeight: number, eyeWeight: number): void {
    this._headWeight = clamp(headWeight, 0, 2);
    this._eyeWeight = clamp(eyeWeight, 0, 2);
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
      this._neckFrame = undefined;
      this._headFrame = undefined;
      this._leftEyeFrame = undefined;
      this._rightEyeFrame = undefined;
      return;
    }

    this._neckBone = findNamedBone(
      model.runtimeBones,
      CANONICAL_BONE_CANDIDATES.neck
    );
    this._headBone = findNamedBone(
      model.runtimeBones,
      CANONICAL_BONE_CANDIDATES.head
    );
    this._leftEyeBone = findEyeBone(model.runtimeBones, "l");
    this._rightEyeBone = findEyeBone(model.runtimeBones, "r");

    this._neckFrame = this._neckBone
      ? computeBoneAxisFrame(this._neckBone)
      : undefined;
    this._headFrame = this._headBone
      ? computeBoneAxisFrame(this._headBone)
      : undefined;
    this._leftEyeFrame = this._leftEyeBone
      ? computeBoneAxisFrame(this._leftEyeBone)
      : undefined;
    this._rightEyeFrame = this._rightEyeBone
      ? computeBoneAxisFrame(this._rightEyeBone)
      : undefined;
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
   * Returns a map of runtime bone name -> local rotation quaternion.
   */
  public computePose(
    dtSeconds: number,
    scene: Scene,
    camera: Camera,
    strength = 1.0,
    gazeOverride?: { yawNorm: number; pitchNorm: number; weight: number }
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
        // Character faces -Z in local space.
        const rawYaw = Math.atan2(-this._tmpDirLocal.x, -this._tmpDirLocal.z);
        const rawPitch = Math.asin(clamp(this._tmpDirLocal.y, -1, 1));

        // Smoothly attenuate look-at if cursor ray points behind the character.
        const backFade =
          Math.abs(rawYaw) > 1.35
            ? clamp(1 - (Math.abs(rawYaw) - 1.35) / 0.55, 0, 1)
            : 1;
        const effectiveStrength = strength * backFade;

        // Slight movements lead with the eyes; larger angles bring neck + head along.
        const angleMag = Math.hypot(rawYaw, rawPitch);
        const headLeadScale =
          angleMag > HEAD_DEADZONE_RAD
            ? (angleMag - HEAD_DEADZONE_RAD) / angleMag
            : 0;

        targetHeadYaw =
          clamp(rawYaw * headLeadScale * this._headWeight, -0.72, 0.72) *
          effectiveStrength;
        targetHeadPitch =
          clamp(rawPitch * headLeadScale * this._headWeight, -0.38, 0.46) *
          effectiveStrength;

        // Eyes track slightly faster and cover small movements on their own.
        targetEyeYaw =
          clamp(rawYaw * 0.42 * this._eyeWeight, -0.28, 0.28) *
          effectiveStrength;
        targetEyePitch =
          clamp(rawPitch * 0.45 * this._eyeWeight, -0.2, 0.24) *
          effectiveStrength;
      }
    }

    const headAlpha = 1 - Math.exp(-8.5 * dt);
    const eyeAlpha = 1 - Math.exp(-15.0 * dt);

    this._headYaw += (targetHeadYaw - this._headYaw) * headAlpha;
    this._headPitch += (targetHeadPitch - this._headPitch) * headAlpha;
    this._eyeYaw += (targetEyeYaw - this._eyeYaw) * eyeAlpha;
    this._eyePitch += (targetEyePitch - this._eyePitch) * eyeAlpha;

    const overrideW = gazeOverride ? clamp(gazeOverride.weight, 0, 1) : 0;
    const finalEyeYaw =
      overrideW > 0.001
        ? this._eyeYaw * (1 - overrideW) + clamp(gazeOverride!.yawNorm, -1, 1) * 0.28 * overrideW
        : this._eyeYaw;
    const finalEyePitch =
      overrideW > 0.001
        ? this._eyePitch * (1 - overrideW) + clamp(gazeOverride!.pitchNorm, -1, 1) * 0.24 * overrideW
        : this._eyePitch;

    // Drive AKE EndfieldFaceRig gaze controls when present
    if (this._model?.morph.setGazeOffset) {
      const normYaw = clamp(finalEyeYaw / 0.28, -1, 1);
      const normPitch = clamp(finalEyePitch / 0.24, -1, 1);
      this._model.morph.setGazeOffset(normYaw, normPitch);
    }

    const out = new Map<string, Quaternion>();
    if (
      Math.abs(this._headYaw) < 1e-4 &&
      Math.abs(this._headPitch) < 1e-4 &&
      Math.abs(finalEyeYaw) < 1e-4 &&
      Math.abs(finalEyePitch) < 1e-4
    ) {
      return out;
    }

    if (this._neckBone) {
      out.set(
        this._neckBone.name,
        charEulerToLocalQuat(
          this._neckFrame,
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
        charEulerToLocalQuat(
          this._headFrame,
          this._headYaw * headShare,
          this._headPitch * headShare,
          0
        )
      );
    }
    if (this._leftEyeBone) {
      out.set(
        this._leftEyeBone.name,
        charEulerToLocalQuat(
          this._leftEyeFrame,
          finalEyeYaw,
          finalEyePitch,
          0
        )
      );
    }
    if (this._rightEyeBone) {
      out.set(
        this._rightEyeBone.name,
        charEulerToLocalQuat(
          this._rightEyeFrame,
          finalEyeYaw,
          finalEyePitch,
          0
        )
      );
    }

    return out;
  }
}
