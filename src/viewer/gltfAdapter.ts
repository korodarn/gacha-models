import "@babylonjs/loaders/glTF";
import { LoadAssetContainerAsync } from "@babylonjs/core/Loading/sceneLoader";
import type { AssetContainer } from "@babylonjs/core/assetContainer";
import type { Bone } from "@babylonjs/core/Bones/bone";
import type { Material } from "@babylonjs/core/Materials/material";
import type { Space } from "@babylonjs/core/Maths/math.axis";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { MorphTarget } from "@babylonjs/core/Morph/morphTarget";
import type { Scene } from "@babylonjs/core/scene";

import type { CharacterCatalogEntry } from "../types/catalog";
import type {
  CharacterAdapter,
  CharacterBounds,
  CharacterRigBone,
  CharacterRigModel,
  LoadedCharacterHandle,
  ModelStats,
} from "./types";
import type { ShaderMode } from "./wuwaToonPlugin";

const TARGET_CHARACTER_HEIGHT = 16;
const ENDFIELD_SHADOW_MASK_MAT_RE = /^m_(?:eye(?:white)?shadow|hairshadow)/i;

function isEndfieldShadowMaskMaterial(mat: Material | null | undefined): boolean {
  if (!mat) return false;
  if (ENDFIELD_SHADOW_MASK_MAT_RE.test(mat.name)) return true;
  const anyMat = mat as unknown as {
    albedoTexture?: { name?: string };
    diffuseTexture?: { name?: string };
  };
  const texName = anyMat.albedoTexture?.name ?? anyMat.diffuseTexture?.name ?? "";
  return /^t_actor_common_(?:eyeshadow|hairshadow)/i.test(texName);
}

function encodeAssetPath(relPath: string): string {
  return relPath
    .split("/")
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function computeLocalBounds(
  meshes: readonly AbstractMesh[],
  rootNode: TransformNode
): { min: Vector3; max: Vector3 } {
  rootNode.computeWorldMatrix(true);
  const invRoot = rootNode.getWorldMatrix().clone().invert();
  const min = new Vector3(Infinity, Infinity, Infinity);
  const max = new Vector3(-Infinity, -Infinity, -Infinity);
  let hasBounds = false;

  for (const mesh of meshes) {
    if (mesh.getTotalVertices() <= 0) continue;
    mesh.computeWorldMatrix(true);
    const boundingBox = mesh.getBoundingInfo().boundingBox;
    for (const corner of boundingBox.vectorsWorld) {
      const localCorner = Vector3.TransformCoordinates(corner, invRoot);
      min.minimizeInPlace(localCorner);
      max.maximizeInPlace(localCorner);
      hasBounds = true;
    }
  }

  if (!hasBounds) {
    return {
      min: new Vector3(-2.5, 0, -2.5),
      max: new Vector3(2.5, TARGET_CHARACTER_HEIGHT, 2.5),
    };
  }

  return { min, max };
}

function createBoneWrapper(bone: Bone, rootNode: TransformNode): CharacterRigBone {
  const linkedTn = bone.getTransformNode();
  const restQuat = linkedTn
    ? (
        linkedTn.rotationQuaternion?.clone() ??
        Quaternion.FromEulerVector(linkedTn.rotation)
      )
    : (bone.rotationQuaternion?.clone() ?? Quaternion.Identity());

  if (linkedTn && !linkedTn.rotationQuaternion) {
    linkedTn.rotationQuaternion = restQuat.clone();
  }

  const tmpCombined = new Matrix();
  const tmpRot = new Quaternion();

  return {
    name: bone.name,
    getWorldMatrixToRef(result: Matrix): Matrix {
      if (linkedTn) {
        linkedTn.computeWorldMatrix(true);
        result.copyFrom(linkedTn.getWorldMatrix());
        return result;
      }
      bone.computeAbsoluteMatrices();
      rootNode.computeWorldMatrix(true);
      bone.getAbsoluteMatrix().multiplyToRef(rootNode.getWorldMatrix(), tmpCombined);
      result.copyFrom(tmpCombined);
      return result;
    },
    linkedBone: {
      setRotationQuaternion(quat: Quaternion, _space?: Space): void {
        restQuat.multiplyToRef(quat, tmpRot);
        if (linkedTn) {
          if (!linkedTn.rotationQuaternion) {
            linkedTn.rotationQuaternion = tmpRot.clone();
          } else {
            linkedTn.rotationQuaternion.copyFrom(tmpRot);
          }
        } else {
          bone.setRotationQuaternion(tmpRot);
        }
      },
    },
  };
}

function createTransformNodeBoneWrapper(node: TransformNode): CharacterRigBone {
  const restQuat =
    node.rotationQuaternion?.clone() ??
    Quaternion.FromEulerVector(node.rotation);

  if (!node.rotationQuaternion) {
    node.rotationQuaternion = restQuat.clone();
  }

  const tmpRot = new Quaternion();

  return {
    name: node.name,
    getWorldMatrixToRef(result: Matrix): Matrix {
      node.computeWorldMatrix(true);
      result.copyFrom(node.getWorldMatrix());
      return result;
    },
    linkedBone: {
      setRotationQuaternion(quat: Quaternion, _space?: Space): void {
        restQuat.multiplyToRef(quat, tmpRot);
        if (!node.rotationQuaternion) {
          node.rotationQuaternion = tmpRot.clone();
        } else {
          node.rotationQuaternion.copyFrom(tmpRot);
        }
      },
    },
  };
}

class GltfCharacterHandle implements LoadedCharacterHandle {
  public readonly entry: CharacterCatalogEntry;
  public readonly rootNode: TransformNode;
  public readonly meshes: AbstractMesh[];
  public readonly stats: ModelStats;

  private readonly _container: AssetContainer;
  private readonly _materials: Material[];
  private readonly _rigModel: CharacterRigModel;
  private readonly _boneNames: string[];
  private readonly _morphNames: string[];
  private readonly _localMin: Vector3;
  private readonly _localMax: Vector3;
  private _disposed = false;

  public constructor(
    entry: CharacterCatalogEntry,
    rootNode: TransformNode,
    container: AssetContainer,
    meshes: AbstractMesh[],
    materials: Material[],
    rigModel: CharacterRigModel,
    boneNames: string[],
    morphNames: string[],
    stats: ModelStats,
    localBounds: { min: Vector3; max: Vector3 }
  ) {
    this.entry = entry;
    this.rootNode = rootNode;
    this._container = container;
    this.meshes = meshes;
    this._materials = materials;
    this._rigModel = rigModel;
    this._boneNames = boneNames;
    this._morphNames = morphNames;
    this.stats = stats;
    this._localMin = localBounds.min;
    this._localMax = localBounds.max;
  }

  public getMmdMesh(): null {
    return null;
  }

  public getRigModel(): CharacterRigModel | null {
    return this._disposed ? null : this._rigModel;
  }

  public getBounds(): CharacterBounds {
    this.rootNode.computeWorldMatrix(true);
    const worldMatrix = this.rootNode.getWorldMatrix();
    const min = Vector3.TransformCoordinates(this._localMin, worldMatrix);
    const max = Vector3.TransformCoordinates(this._localMax, worldMatrix);
    const actualMin = Vector3.Minimize(min, max);
    const actualMax = Vector3.Maximize(min, max);
    return {
      min: actualMin,
      max: actualMax,
      center: actualMin.add(actualMax).scale(0.5),
      height: Math.max(0.1, actualMax.y - actualMin.y),
    };
  }

  public getBoneNames(): string[] {
    return this._boneNames;
  }

  public getMorphNames(): string[] {
    return this._morphNames;
  }

  public setWireframe(enabled: boolean): void {
    for (const mat of this._materials) {
      mat.wireframe = enabled;
    }
  }

  public setOutlinesEnabled(_enabled: boolean): void {
    // glTF PBR materials do not use MMD toon outline shells.
  }

  public setShaderMode(_mode: ShaderMode): void {
    // glTF PBR materials render with standard Babylon PBR pipeline.
  }

  public setOutlineWidthScale(_scale: number): void {
    // No-op for glTF PBR materials.
  }

  public setEyeThroughHairAlpha(_alpha: number): void {
    // No-op for glTF PBR materials.
  }

  public renderEyeThroughHairPass(_renderPassId: number): void {
    // No-op for glTF PBR materials.
  }

  public dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    this._container.dispose();
    if (!this.rootNode.isDisposed()) {
      this.rootNode.dispose(false, false);
    }
  }
}

/**
 * CharacterAdapter implementation for .glb and .gltf models via @babylonjs/loaders/glTF.
 * Builds a unified CharacterRigModel from Babylon Skeletons/TransformNodes and MorphTargetManagers
 * so hitboxes, cursor look-at, procedural idle, expressions, lip-sync, and MCP tools all work.
 */
export class GltfCharacterAdapter implements CharacterAdapter {
  public readonly supportedFormats = ["glb", "gltf"] as const;

  public async load(
    scene: Scene,
    entry: CharacterCatalogEntry,
    assetBaseUrl: string,
    onProgress?: (loaded: number, total: number) => void
  ): Promise<LoadedCharacterHandle> {
    const startTime = performance.now();
    const base = assetBaseUrl.replace(/\/+$/, "");
    const encodedModelPath = encodeAssetPath(entry.modelPath);
    const lastSlash = encodedModelPath.lastIndexOf("/");
    const rootUrl =
      lastSlash >= 0
        ? `${base}/${encodedModelPath.slice(0, lastSlash + 1)}`
        : `${base}/`;
    const fileName =
      lastSlash >= 0 ? encodedModelPath.slice(lastSlash + 1) : encodedModelPath;

    const container = await LoadAssetContainerAsync(fileName, scene, {
      rootUrl,
      onProgress: (event) => {
        if (!onProgress) return;
        const total = event.lengthComputable && event.total > 0 ? event.total : 0;
        onProgress(event.loaded, total);
      },
      pluginOptions: {
        gltf: {
          preprocessUrlAsync: async (url: string) => {
            try {
              const baseHref =
                typeof window !== "undefined" ? window.location.href : "http://127.0.0.1/";
              return new URL(url, baseHref).href;
            } catch {
              return url;
            }
          },
        },
      },
    });

    if (scene.isDisposed) {
      container.dispose();
      throw new Error("Scene disposed before glTF model finished loading");
    }

    container.addAllToScene();

    // Stop any embedded glTF animation groups so procedural idle & look-at can drive bones cleanly.
    for (const animGroup of container.animationGroups) {
      animGroup.stop();
    }

    let rootNode: TransformNode | null = null;
    try {
      rootNode = new TransformNode(`character_${entry.slug}`, scene);
      const gltfRoot = new TransformNode(`gltf_root_${entry.slug}`, scene);
      gltfRoot.parent = rootNode;

      for (const topNode of container.rootNodes) {
        topNode.parent = gltfRoot;
      }

      const meshes = container.meshes.filter((m) => m.getTotalVertices() > 0);
      const materials = [...container.materials];

      // Hide Endfield shader-mask overlay meshes (eyeshadow / eyewhiteshadow / hairshadow)
      // whose packed RGB mask textures render as opaque cyan under standard PBR.
      for (const mat of materials) {
        if (isEndfieldShadowMaskMaterial(mat)) {
          mat.alpha = 0;
        }
      }
      for (const mesh of meshes) {
        if (isEndfieldShadowMaskMaterial(mesh.material)) {
          mesh.isVisible = false;
        }
      }

      // Normalize meter-scale glTF models (~1.6m) to the viewer's ~16-unit height scale
      // and ground their feet at y = 0.
      const rawBounds = computeLocalBounds(meshes, rootNode);
      const rawHeight = Math.max(0.01, rawBounds.max.y - rawBounds.min.y);
      if (rawHeight > 0.05 && rawHeight < 4.5) {
        const scaleFactor = TARGET_CHARACTER_HEIGHT / rawHeight;
        gltfRoot.scaling.scaleInPlace(scaleFactor);
      }

      const scaledBounds = computeLocalBounds(meshes, rootNode);
      if (Math.abs(scaledBounds.min.y) > 0.001) {
        gltfRoot.position.y -= scaledBounds.min.y;
      }

      const localBounds = computeLocalBounds(meshes, rootNode);

      // Build unified bone wrappers from Skeleton(s) or TransformNodes.
      const runtimeBones: CharacterRigBone[] = [];
      const seenBoneNames = new Set<string>();
      for (const skeleton of container.skeletons) {
        for (const bone of skeleton.bones) {
          if (seenBoneNames.has(bone.name)) continue;
          seenBoneNames.add(bone.name);
          runtimeBones.push(createBoneWrapper(bone, rootNode));
        }
      }
      if (runtimeBones.length === 0) {
        for (const tn of container.transformNodes) {
          if (seenBoneNames.has(tn.name)) continue;
          seenBoneNames.add(tn.name);
          runtimeBones.push(createTransformNodeBoneWrapper(tn));
        }
      }

      // Build unified morph target controller across all MorphTargetManagers.
      const morphTargetsByName = new Map<string, MorphTarget[]>();
      const morphNames: string[] = [];
      for (const mesh of container.meshes) {
        const manager = mesh.morphTargetManager;
        if (!manager) continue;
        for (let i = 0; i < manager.numTargets; i++) {
          const target = manager.getTarget(i);
          if (!target.name) continue;
          let list = morphTargetsByName.get(target.name);
          if (!list) {
            list = [];
            morphTargetsByName.set(target.name, list);
            morphNames.push(target.name);
          }
          list.push(target);
        }
      }

      const rigModel: CharacterRigModel = {
        runtimeBones,
        morph: {
          setMorphWeight(morphName: string, weight: number): void {
            const targets = morphTargetsByName.get(morphName);
            if (!targets) return;
            const clamped = Math.max(0, Math.min(1, weight));
            for (const t of targets) {
              t.influence = clamped;
            }
          },
          resetMorphWeights(): void {
            for (const targets of morphTargetsByName.values()) {
              for (const t of targets) {
                t.influence = 0;
              }
            }
          },
        },
      };

      const vertexCount = meshes.reduce(
        (sum, mesh) => sum + mesh.getTotalVertices(),
        0
      );

      const stats: ModelStats = {
        meshCount: meshes.length,
        vertexCount,
        materialCount: materials.length,
        boneCount: runtimeBones.length,
        morphCount: morphNames.length,
        format: entry.format.toUpperCase(),
        loadMs: Math.round(performance.now() - startTime),
      };

      return new GltfCharacterHandle(
        entry,
        rootNode,
        container,
        meshes,
        materials,
        rigModel,
        runtimeBones.map((b) => b.name),
        morphNames,
        stats,
        localBounds
      );
    } catch (err) {
      if (rootNode && !rootNode.isDisposed()) {
        rootNode.dispose(false, false);
      }
      container.dispose();
      throw err;
    }
  }
}
