import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";

import type { CharacterRigBone } from "./types";

export interface NamedBoneLike {
  readonly name: string;
}

export type CanonicalBoneRole =
  | "spine_lower"
  | "spine_upper"
  | "neck"
  | "head"
  | "eye_l"
  | "eye_r"
  | "shoulder_l"
  | "upper_arm_l"
  | "forearm_l"
  | "hand_l"
  | "shoulder_r"
  | "upper_arm_r"
  | "forearm_r"
  | "hand_r"
  | "thigh_l"
  | "calf_l"
  | "foot_l"
  | "thigh_r"
  | "calf_r"
  | "foot_r";

export const CANONICAL_BONE_CANDIDATES: Record<
  CanonicalBoneRole,
  readonly string[]
> = {
  spine_lower: [
    "上半身",
    "spine",
    "Spine",
    "spine1",
    "Bip001_Spine",
    "Bip001_Spine1",
    "Bip001 Spine",
    "Bip001 Spine1",
    "spine_01",
    "mixamorig:Spine",
  ],
  spine_upper: [
    "上半身2",
    "chest",
    "Chest",
    "upperChest",
    "UpperChest",
    "spine2",
    "Bip001_Spine2",
    "Bip001 Spine2",
    "spine_02",
    "spine_03",
    "mixamorig:Spine2",
  ],
  neck: [
    "首",
    "neck",
    "Neck",
    "Bip001_Neck",
    "Bip001 Neck",
    "neck_01",
    "mixamorig:Neck",
  ],
  head: [
    "頭",
    "head",
    "Head",
    "Bip001_Head",
    "Bip001 Head",
    "face_Head",
    "head_01",
    "mixamorig:Head",
  ],
  eye_l: ["左目", "eye_l", "Eye_L", "LeftEye", "leftEye", "eye.L"],
  eye_r: ["右目", "eye_r", "Eye_R", "RightEye", "rightEye", "eye.R"],
  shoulder_l: [
    "左肩",
    "leftShoulder",
    "LeftShoulder",
    "l-clavicle",
    "Bip001_L_Clavicle",
    "Bip001 L Clavicle",
    "shoulder_l",
    "clavicle_l",
    "mixamorig:LeftShoulder",
  ],
  upper_arm_l: [
    "左腕",
    "leftUpperArm",
    "LeftUpperArm",
    "l-upperarm",
    "Bip001_L_UpperArm",
    "Bip001 L UpperArm",
    "upperarm_l",
    "mixamorig:LeftArm",
  ],
  forearm_l: [
    "左ひじ",
    "leftLowerArm",
    "LeftLowerArm",
    "l-forearm",
    "Bip001_L_Forearm",
    "Bip001 L Forearm",
    "lowerarm_l",
    "mixamorig:LeftForeArm",
  ],
  hand_l: [
    "左手首",
    "leftHand",
    "LeftHand",
    "l-hand",
    "Bip001_L_Hand",
    "Bip001 L Hand",
    "hand_l",
    "mixamorig:LeftHand",
  ],
  shoulder_r: [
    "右肩",
    "rightShoulder",
    "RightShoulder",
    "r-clavicle",
    "Bip001_R_Clavicle",
    "Bip001 R Clavicle",
    "shoulder_r",
    "clavicle_r",
    "mixamorig:RightShoulder",
  ],
  upper_arm_r: [
    "右腕",
    "rightUpperArm",
    "RightUpperArm",
    "r-upperarm",
    "Bip001_R_UpperArm",
    "Bip001 R UpperArm",
    "upperarm_r",
    "mixamorig:RightArm",
  ],
  forearm_r: [
    "右ひじ",
    "rightLowerArm",
    "RightLowerArm",
    "r-forearm",
    "Bip001_R_Forearm",
    "Bip001 R Forearm",
    "lowerarm_r",
    "mixamorig:RightForeArm",
  ],
  hand_r: [
    "右手首",
    "rightHand",
    "RightHand",
    "r-hand",
    "Bip001_R_Hand",
    "Bip001 R Hand",
    "hand_r",
    "mixamorig:RightHand",
  ],
  thigh_l: [
    "左足",
    "leftUpperLeg",
    "LeftUpperLeg",
    "l-thigh",
    "Bip001_L_Thigh",
    "Bip001 L Thigh",
    "thigh_l",
    "mixamorig:LeftUpLeg",
  ],
  calf_l: [
    "左ひざ",
    "leftLowerLeg",
    "LeftLowerLeg",
    "l-calf",
    "Bip001_L_Calf",
    "Bip001 L Calf",
    "calf_l",
    "mixamorig:LeftLeg",
  ],
  foot_l: [
    "左足首",
    "leftFoot",
    "LeftFoot",
    "l-foot",
    "Bip001_L_Foot",
    "Bip001 L Foot",
    "foot_l",
    "mixamorig:LeftFoot",
  ],
  thigh_r: [
    "右足",
    "rightUpperLeg",
    "RightUpperLeg",
    "r-thigh",
    "Bip001_R_Thigh",
    "Bip001 R Thigh",
    "thigh_r",
    "mixamorig:RightUpLeg",
  ],
  calf_r: [
    "右ひざ",
    "rightLowerLeg",
    "RightLowerLeg",
    "r-calf",
    "Bip001_R_Calf",
    "Bip001 R Calf",
    "calf_r",
    "mixamorig:RightLeg",
  ],
  foot_r: [
    "右足首",
    "rightFoot",
    "RightFoot",
    "r-foot",
    "Bip001_R_Foot",
    "Bip001 R Foot",
    "foot_r",
    "mixamorig:RightFoot",
  ],
};

function stripBonePrefix(name: string): string {
  // Strips character/rig prefixes such as "Verna-Head" -> "head",
  // "mixamorig:Head" -> "head", "Bip001_Head" -> "head", "Bip001-Head" -> "head".
  return name
    .replace(/^[A-Za-z0-9_]+[-:]/, "")
    .trim()
    .toLowerCase();
}

/**
 * Finds a bone by exact name, case-insensitive name, or prefix-stripped name
 * (handling Mongil `<CharName>-Head`, `<CharName>-Spine2`, `<CharName>-L-Hand`,
 * `Bip001-Head`, etc.).
 */
export function findNamedBone<T extends NamedBoneLike>(
  bones: readonly T[],
  candidates: readonly string[]
): T | null {
  for (const candidate of candidates) {
    const exact = bones.find((b) => b.name === candidate);
    if (exact) return exact;
  }

  for (const candidate of candidates) {
    const lower = candidate.toLowerCase();
    const ci = bones.find((b) => b.name.toLowerCase() === lower);
    if (ci) return ci;
  }

  for (const candidate of candidates) {
    const lower = candidate.toLowerCase();
    const stripped = bones.find((b) => stripBonePrefix(b.name) === lower);
    if (stripped) return stripped;
  }

  return null;
}

export function resolveCanonicalBones<T extends NamedBoneLike>(
  bones: readonly T[]
): Map<CanonicalBoneRole, T> {
  const resolved = new Map<CanonicalBoneRole, T>();
  for (const [role, candidates] of Object.entries(CANONICAL_BONE_CANDIDATES) as Array<
    [CanonicalBoneRole, readonly string[]]
  >) {
    const found = findNamedBone(bones, candidates);
    if (found) {
      resolved.set(role, found);
    }
  }
  return resolved;
}

export interface BoneAxisFrame {
  restCharRot: Quaternion;
  invRestCharRot: Quaternion;
}

const _tmpBoneMat = new Matrix();
const _tmpScale = new Vector3();
const _tmpPos = new Vector3();

/**
 * Captures a bone's rest-pose orientation in character space (`rootNode` space:
 * `-Z` forward, `+Y` up, `+X` character-left) so character-space Euler offsets
 * can be conjugated into the bone's native local axes across MMD, Bip001, and
 * Mongil skeletons.
 */
export function computeBoneAxisFrame(bone: CharacterRigBone): BoneAxisFrame {
  const rot = Quaternion.Identity();
  bone.getWorldMatrixToRef(_tmpBoneMat);
  _tmpBoneMat.decompose(_tmpScale, rot, _tmpPos);
  rot.normalize();
  return {
    restCharRot: rot.clone(),
    invRestCharRot: Quaternion.Inverse(rot),
  };
}

/**
 * Converts a desired character-space rotation `(yaw, pitch, roll)` into a
 * local-space additive quaternion for `bone.linkedBone.setRotationQuaternion`.
 */
export function charEulerToLocalQuat(
  frame: BoneAxisFrame | undefined,
  yawRad: number,
  pitchRad: number,
  rollRad: number
): Quaternion {
  const qChar = Quaternion.RotationYawPitchRoll(yawRad, pitchRad, rollRad);
  if (!frame) return qChar;
  return frame.invRestCharRot.multiply(qChar).multiply(frame.restCharRot);
}
