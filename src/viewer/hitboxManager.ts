import "@babylonjs/core/Culling/ray";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder";
import { CreateSphere } from "@babylonjs/core/Meshes/Builders/sphereBuilder";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";

import { findNamedBone } from "./boneMatcher";
import type { BodyPartId, CharacterRigBone, CharacterRigModel } from "./types";

interface HitboxSpec {
  part: BodyPartId;
  boneCandidates: readonly string[];
  shape: "sphere" | "box";
  size: [number, number, number];
  localOffset: [number, number, number];
  debugColor: [number, number, number];
}

const HITBOX_SPECS: readonly HitboxSpec[] = [
  {
    part: "head",
    boneCandidates: ["頭", "head", "Head", "mixamorig:Head", "Bip001 Head", "Bip001_Head", "face_Head", "head_01"],
    shape: "sphere",
    size: [1.85, 1.45, 1.85],
    localOffset: [0, 1.15, 0.08],
    debugColor: [0.35, 0.85, 1.0],
  },
  {
    part: "face",
    boneCandidates: ["頭", "head", "Head", "mixamorig:Head", "Bip001 Head", "Bip001_Head", "face_Head", "head_01"],
    shape: "sphere",
    size: [1.45, 1.45, 1.15],
    localOffset: [0, 0.38, -0.62],
    debugColor: [1.0, 0.55, 0.72],
  },
  {
    part: "hair",
    boneCandidates: ["頭", "head", "Head", "mixamorig:Head", "Bip001 Head", "Bip001_Head", "face_Head", "head_01"],
    shape: "box",
    size: [2.25, 2.2, 1.55],
    localOffset: [0, 0.2, 0.78],
    debugColor: [0.68, 0.55, 1.0],
  },
  {
    part: "torso",
    boneCandidates: [
      "上半身2",
      "上半身",
      "torso",
      "upperChest",
      "UpperChest",
      "chest",
      "Chest",
      "spine_03",
      "spine_02",
      "spine2",
      "spine1",
      "spine",
      "Spine",
      "Bip001_Spine2",
      "Bip001_Spine1",
      "Bip001_Spine",
      "Bip001 Spine2",
      "Bip001 Spine1",
      "Bip001 Spine",
      "mixamorig:Spine2",
      "mixamorig:Spine1",
      "Bip001_Pelvis",
      "腰",
    ],
    shape: "sphere",
    size: [2.8, 3.6, 2.8],
    localOffset: [0, 0, 0],
    debugColor: [0.35, 0.95, 0.65],
  },
  {
    part: "hand_l",
    boneCandidates: [
      "左手首",
      "左ひじ",
      "LeftHand",
      "leftHand",
      "hand_l",
      "l-hand",
      "Bip001_L_Hand",
      "Bip001_L_Forearm",
      "mixamorig:LeftHand",
      "Bip001 L Hand",
    ],
    shape: "sphere",
    size: [1.35, 1.35, 1.35],
    localOffset: [0, 0, 0],
    debugColor: [1.0, 0.82, 0.32],
  },
  {
    part: "hand_r",
    boneCandidates: [
      "右手首",
      "右ひじ",
      "RightHand",
      "rightHand",
      "hand_r",
      "r-hand",
      "Bip001_R_Hand",
      "Bip001_R_Forearm",
      "mixamorig:RightHand",
      "Bip001 R Hand",
    ],
    shape: "sphere",
    size: [1.35, 1.35, 1.35],
    localOffset: [0, 0, 0],
    debugColor: [1.0, 0.62, 0.28],
  },
  {
    part: "leg_l",
    boneCandidates: [
      "左ひざ",
      "左足",
      "LeftLowerLeg",
      "leftLowerLeg",
      "LeftLeg",
      "leftLeg",
      "l-calf",
      "l-thigh",
      "Bip001_L_Calf",
      "Bip001_L_Thigh",
      "calf_l",
      "thigh_l",
      "mixamorig:LeftLeg",
      "mixamorig:LeftUpLeg",
      "Bip001 L Calf",
    ],
    shape: "box",
    size: [1.8, 3.2, 1.8],
    localOffset: [0, -0.3, 0],
    debugColor: [0.45, 0.72, 1.0],
  },
  {
    part: "leg_r",
    boneCandidates: [
      "右ひざ",
      "右足",
      "RightLowerLeg",
      "rightLowerLeg",
      "RightLeg",
      "rightLeg",
      "r-calf",
      "r-thigh",
      "Bip001_R_Calf",
      "Bip001_R_Thigh",
      "calf_r",
      "thigh_r",
      "mixamorig:RightLeg",
      "mixamorig:RightUpLeg",
      "Bip001 R Calf",
    ],
    shape: "box",
    size: [1.8, 3.2, 1.8],
    localOffset: [0, -0.3, 0],
    debugColor: [0.35, 0.58, 0.95],
  },
  {
    part: "foot_l",
    boneCandidates: [
      "左足首",
      "LeftFoot",
      "leftFoot",
      "foot_l",
      "l-foot",
      "Bip001_L_Foot",
      "mixamorig:LeftFoot",
      "Bip001 L Foot",
    ],
    shape: "sphere",
    size: [1.35, 1.0, 1.65],
    localOffset: [0, -0.25, -0.25],
    debugColor: [0.95, 0.45, 0.85],
  },
  {
    part: "foot_r",
    boneCandidates: [
      "右足首",
      "RightFoot",
      "rightFoot",
      "foot_r",
      "r-foot",
      "Bip001_R_Foot",
      "mixamorig:RightFoot",
      "Bip001 R Foot",
    ],
    shape: "sphere",
    size: [1.35, 1.0, 1.65],
    localOffset: [0, -0.25, -0.25],
    debugColor: [0.85, 0.35, 0.78],
  },
];

interface BoundHitbox {
  spec: HitboxSpec;
  bone: CharacterRigBone;
  mesh: Mesh;
  material: StandardMaterial;
  localOffset: Vector3;
}

export interface HitboxPickResult {
  part: BodyPartId;
  worldPoint: Vector3;
  distance: number;
}

/**
 * Manages bone-attached invisible semantic hitbox colliders for body parts
 * (`head`, `face`, `hair`, `torso`, `hand_l`, `hand_r`, `leg_l`, `leg_r`,
 * `foot_l`, `foot_r`), queried via a dedicated picking predicate so character
 * meshes can remain unpickable.
 */
export class HitboxManager {
  private readonly _scene: Scene;
  private _rootMesh: TransformNode | null = null;
  private _hitboxes: BoundHitbox[] = [];
  private _meshToPart = new Map<AbstractMesh, BodyPartId>();
  private _debugVisible = false;

  private readonly _tmpBoneMat = new Matrix();
  private readonly _tmpWorldMat = new Matrix();
  private readonly _tmpScale = new Vector3();
  private readonly _tmpRot = new Quaternion();
  private readonly _tmpPos = new Vector3();
  private readonly _tmpOffsetWorld = new Vector3();

  private readonly _pickPredicate = (mesh: AbstractMesh): boolean =>
    this._meshToPart.has(mesh);

  public constructor(scene: Scene) {
    this._scene = scene;
  }

  public get debugVisible(): boolean {
    return this._debugVisible;
  }

  public setDebugVisible(visible: boolean): void {
    this._debugVisible = visible;
    for (const hb of this._hitboxes) {
      hb.mesh.isVisible = visible;
    }
  }

  public attach(
    model: CharacterRigModel | null,
    rootMesh: TransformNode | null,
    characterHeight: number
  ): void {
    this.detach();
    if (!model || !rootMesh) return;

    this._rootMesh = rootMesh;
    const heightScale = Math.max(0.4, characterHeight / 16);

    for (const spec of HITBOX_SPECS) {
      const bone = findNamedBone(model.runtimeBones, spec.boneCandidates);
      if (!bone) continue;

      const mat = new StandardMaterial(`hitboxMat_${spec.part}`, this._scene);
      mat.diffuseColor = new Color3(...spec.debugColor);
      mat.emissiveColor = new Color3(
        spec.debugColor[0] * 0.45,
        spec.debugColor[1] * 0.45,
        spec.debugColor[2] * 0.45
      );
      mat.alpha = 0.28;
      mat.wireframe = true;
      mat.disableLighting = true;

      const mesh =
        spec.shape === "sphere"
          ? CreateSphere(
              `hitbox_${spec.part}`,
              {
                diameterX: spec.size[0] * heightScale,
                diameterY: spec.size[1] * heightScale,
                diameterZ: spec.size[2] * heightScale,
                segments: 10,
              },
              this._scene
            )
          : CreateBox(
              `hitbox_${spec.part}`,
              {
                width: spec.size[0] * heightScale,
                height: spec.size[1] * heightScale,
                depth: spec.size[2] * heightScale,
              },
              this._scene
            );

      mesh.material = mat;
      mesh.isPickable = true;
      mesh.isVisible = this._debugVisible;
      mesh.alwaysSelectAsActiveMesh = true;
      mesh.rotationQuaternion = new Quaternion();

      this._hitboxes.push({
        spec,
        bone,
        mesh,
        material: mat,
        localOffset: new Vector3(
          spec.localOffset[0] * heightScale,
          spec.localOffset[1] * heightScale,
          spec.localOffset[2] * heightScale
        ),
      });
      this._meshToPart.set(mesh, spec.part);
    }

    this.updateTransforms();
  }

  public updateTransforms(): void {
    if (!this._rootMesh || this._hitboxes.length === 0) return;
    const rootWorld = this._rootMesh.getWorldMatrix();

    for (const hb of this._hitboxes) {
      hb.bone.getWorldMatrixToRef(this._tmpBoneMat);
      this._tmpBoneMat.multiplyToRef(rootWorld, this._tmpWorldMat);
      this._tmpWorldMat.decompose(this._tmpScale, this._tmpRot, this._tmpPos);

      Vector3.TransformNormalToRef(
        hb.localOffset,
        this._tmpWorldMat,
        this._tmpOffsetWorld
      );
      hb.mesh.position.copyFrom(this._tmpPos).addInPlace(this._tmpOffsetWorld);
      if (hb.mesh.rotationQuaternion) {
        hb.mesh.rotationQuaternion.copyFrom(this._tmpRot);
      }
    }
  }

  public pick(pointerX: number, pointerY: number): HitboxPickResult | null {
    if (this._hitboxes.length === 0) return null;
    const hit = this._scene.pick(
      pointerX,
      pointerY,
      this._pickPredicate,
      false
    );
    if (!hit?.hit || !hit.pickedMesh || !hit.pickedPoint) {
      return null;
    }
    const part = this._meshToPart.get(hit.pickedMesh);
    if (!part) return null;
    return {
      part,
      worldPoint: hit.pickedPoint.clone(),
      distance: hit.distance,
    };
  }

  public getDiagnostics(): {
    bound: Array<{
      part: BodyPartId;
      boneName: string;
      worldCenter: { x: number; y: number; z: number };
      worldSize: { x: number; y: number; z: number };
    }>;
    missing: BodyPartId[];
  } {
    this.updateTransforms();
    const boundParts = new Set<BodyPartId>();
    const bound = this._hitboxes.map((hb) => {
      boundParts.add(hb.spec.part);
      hb.mesh.computeWorldMatrix(true);
      const bi = hb.mesh.getBoundingInfo().boundingBox;
      const center = bi.centerWorld;
      const ext = bi.extendSizeWorld;
      return {
        part: hb.spec.part,
        boneName: hb.bone.name,
        worldCenter: {
          x: Number(center.x.toFixed(4)),
          y: Number(center.y.toFixed(4)),
          z: Number(center.z.toFixed(4)),
        },
        worldSize: {
          x: Number((ext.x * 2).toFixed(4)),
          y: Number((ext.y * 2).toFixed(4)),
          z: Number((ext.z * 2).toFixed(4)),
        },
      };
    });
    const missing = HITBOX_SPECS.map((s) => s.part).filter(
      (part) => !boundParts.has(part)
    );
    return { bound, missing };
  }

  public detach(): void {
    for (const hb of this._hitboxes) {
      hb.mesh.dispose(false, false);
      hb.material.dispose(true, false);
    }
    this._hitboxes = [];
    this._meshToPart.clear();
    this._rootMesh = null;
  }

  public dispose(): void {
    this.detach();
  }
}
