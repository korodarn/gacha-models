import "@babylonjs/loaders/glTF";
import type { AnimationGroup } from "@babylonjs/core/Animations/animationGroup";
import { LoadAssetContainerAsync } from "@babylonjs/core/Loading/sceneLoader";
import type { AssetContainer } from "@babylonjs/core/assetContainer";
import type { Bone } from "@babylonjs/core/Bones/bone";
import type { Material } from "@babylonjs/core/Materials/material";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import type { Space } from "@babylonjs/core/Maths/math.axis";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { MorphTarget } from "@babylonjs/core/Morph/morphTarget";
import type { Scene } from "@babylonjs/core/scene";

import type { CharacterCatalogEntry } from "../types/catalog";
import { BoneFacialMorphController } from "./boneFacialMorphs";
import { findNamedBone } from "./boneMatcher";
import { EndfieldFaceRig, type WarfarinFaceRigData } from "./endfieldFaceRig";
import { GltfSpringPhysics } from "./gltfSpringPhysics";
import {
  classifyGltfMaterialCategory,
  GltfToonMaterialPlugin,
} from "./gltfToonPlugin";
import type {
  CharacterAdapter,
  CharacterBounds,
  CharacterRigBone,
  CharacterRigModel,
  LoadedCharacterHandle,
  ModelStats,
} from "./types";
import type { ShaderMode, WuWaSharedUniformState } from "./wuwaToonPlugin";

const TARGET_CHARACTER_HEIGHT = 16;
const ENDFIELD_SHADOW_MASK_MAT_RE =
  /(?:^m_(?:eye(?:white)?shadow|hairshadow)|_(?:bangshair|eye)_shadow_mi)/i;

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

interface AdditiveBoneWrapper {
  rigBone: CharacterRigBone;
  applyPostAnimation(hasAnimatedBase: boolean): void;
}

function isNearIdentity(q: Quaternion): boolean {
  return (
    Math.abs(q.x) < 1e-4 &&
    Math.abs(q.y) < 1e-4 &&
    Math.abs(q.z) < 1e-4 &&
    Math.abs(Math.abs(q.w) - 1) < 1e-4
  );
}

function createBoneWrapper(
  bone: Bone,
  rootNode: TransformNode
): AdditiveBoneWrapper {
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
  const tmpInvRoot = new Matrix();
  const tmpRot = new Quaternion();
  const tmpDecScale = new Vector3();
  const tmpDecRot = new Quaternion();
  const tmpDecPos = new Vector3();
  const unitScale = Vector3.One();
  const pendingAdditive = Quaternion.Identity();
  let hasPending = false;

  const rigBone: CharacterRigBone = {
    name: bone.name,
    getWorldMatrixToRef(result: Matrix): Matrix {
      rootNode.computeWorldMatrix(true);
      if (linkedTn) {
        linkedTn.computeWorldMatrix(true);
        rootNode.getWorldMatrix().invertToRef(tmpInvRoot);
        linkedTn.getWorldMatrix().multiplyToRef(tmpInvRoot, tmpCombined);
      } else {
        bone.computeAbsoluteMatrices();
        tmpCombined.copyFrom(bone.getAbsoluteMatrix());
      }
      // Strip gltfRoot scaling (~10x) so HitboxManager's localOffset isn't over-scaled.
      tmpCombined.decompose(tmpDecScale, tmpDecRot, tmpDecPos);
      Matrix.ComposeToRef(unitScale, tmpDecRot, tmpDecPos, result);
      return result;
    },
    linkedBone: {
      setRotationQuaternion(quat: Quaternion, _space?: Space): void {
        pendingAdditive.copyFrom(quat);
        hasPending = !isNearIdentity(quat);
      },
    },
  };

  return {
    rigBone,
    applyPostAnimation(hasAnimatedBase: boolean): void {
      if (!hasPending) {
        if (!hasAnimatedBase) {
          if (linkedTn) {
            if (!linkedTn.rotationQuaternion) {
              linkedTn.rotationQuaternion = restQuat.clone();
            } else {
              linkedTn.rotationQuaternion.copyFrom(restQuat);
            }
          } else {
            bone.setRotationQuaternion(restQuat);
          }
        }
        return;
      }
      if (linkedTn) {
        if (!linkedTn.rotationQuaternion) {
          linkedTn.rotationQuaternion = restQuat.clone();
        }
        if (hasAnimatedBase) {
          linkedTn.rotationQuaternion.multiplyInPlace(pendingAdditive);
        } else {
          restQuat.multiplyToRef(pendingAdditive, linkedTn.rotationQuaternion);
        }
      } else {
        restQuat.multiplyToRef(pendingAdditive, tmpRot);
        bone.setRotationQuaternion(tmpRot);
      }
    },
  };
}

function createTransformNodeBoneWrapper(
  node: TransformNode,
  rootNode: TransformNode
): AdditiveBoneWrapper {
  const restQuat =
    node.rotationQuaternion?.clone() ??
    Quaternion.FromEulerVector(node.rotation);

  if (!node.rotationQuaternion) {
    node.rotationQuaternion = restQuat.clone();
  }

  const tmpInvRoot = new Matrix();
  const tmpCombined = new Matrix();
  const tmpDecScale = new Vector3();
  const tmpDecRot = new Quaternion();
  const tmpDecPos = new Vector3();
  const unitScale = Vector3.One();
  const pendingAdditive = Quaternion.Identity();
  let hasPending = false;

  const rigBone: CharacterRigBone = {
    name: node.name,
    getWorldMatrixToRef(result: Matrix): Matrix {
      rootNode.computeWorldMatrix(true);
      node.computeWorldMatrix(true);
      rootNode.getWorldMatrix().invertToRef(tmpInvRoot);
      node.getWorldMatrix().multiplyToRef(tmpInvRoot, tmpCombined);
      tmpCombined.decompose(tmpDecScale, tmpDecRot, tmpDecPos);
      Matrix.ComposeToRef(unitScale, tmpDecRot, tmpDecPos, result);
      return result;
    },
    linkedBone: {
      setRotationQuaternion(quat: Quaternion, _space?: Space): void {
        pendingAdditive.copyFrom(quat);
        hasPending = !isNearIdentity(quat);
      },
    },
  };

  return {
    rigBone,
    applyPostAnimation(hasAnimatedBase: boolean): void {
      if (!node.rotationQuaternion) {
        node.rotationQuaternion = restQuat.clone();
      }
      if (!hasPending) {
        if (!hasAnimatedBase) {
          node.rotationQuaternion.copyFrom(restQuat);
        }
        return;
      }
      if (hasAnimatedBase) {
        node.rotationQuaternion.multiplyInPlace(pendingAdditive);
      } else {
        restQuat.multiplyToRef(pendingAdditive, node.rotationQuaternion);
      }
    },
  };
}

class GltfCharacterHandle implements LoadedCharacterHandle {
  public readonly entry: CharacterCatalogEntry;
  public readonly rootNode: TransformNode;
  public readonly meshes: AbstractMesh[];
  public readonly stats: ModelStats;

  private readonly _container: AssetContainer;
  private readonly _extraDisposables: Array<{ dispose(): void }>;
  private readonly _springPhysics: GltfSpringPhysics;
  private readonly _materials: Material[];
  private readonly _toonPlugins: GltfToonMaterialPlugin[];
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
    extraDisposables: Array<{ dispose(): void }>,
    springPhysics: GltfSpringPhysics,
    meshes: AbstractMesh[],
    materials: Material[],
    toonPlugins: GltfToonMaterialPlugin[],
    rigModel: CharacterRigModel,
    boneNames: string[],
    morphNames: string[],
    stats: ModelStats,
    localBounds: { min: Vector3; max: Vector3 }
  ) {
    this.entry = entry;
    this.rootNode = rootNode;
    this._container = container;
    this._extraDisposables = extraDisposables;
    this._springPhysics = springPhysics;
    this.meshes = meshes;
    this._materials = materials;
    this._toonPlugins = toonPlugins;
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

  public setShaderMode(mode: ShaderMode): void {
    const enabled = mode === "toon";
    for (const plugin of this._toonPlugins) {
      plugin.isEnabled = enabled;
    }
  }

  public setOutlineWidthScale(_scale: number): void {
    // No-op for glTF PBR materials.
  }

  public setEyeThroughHairAlpha(_alpha: number): void {
    // No-op for glTF PBR materials.
  }

  public setPhysicsEnabled(enabled: boolean): void {
    this._springPhysics.setEnabled(enabled);
  }

  public renderEyeThroughHairPass(_renderPassId: number): void {
    // No-op for glTF PBR materials.
  }

  public dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    for (const item of this._extraDisposables) {
      item.dispose();
    }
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
  private readonly _sharedShaderState?: WuWaSharedUniformState;
  private readonly _getShaderMode?: () => ShaderMode;

  public constructor(
    sharedShaderState?: WuWaSharedUniformState,
    getShaderMode?: () => ShaderMode
  ) {
    this._sharedShaderState = sharedShaderState;
    this._getShaderMode = getShaderMode;
  }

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
      // Standard glTF characters (e.g. Endfield) face +Z -> rotate 180° to face -Z.
      // UModel-exported UE5 Mongil glTFs face -X -> rotate -90° to face -Z.
      gltfRoot.rotation.y = entry.game === "mongil" ? -Math.PI / 2 : Math.PI;

      for (const topNode of container.rootNodes) {
        topNode.parent = gltfRoot;
      }

      const meshes = container.meshes.filter((m) => m.getTotalVertices() > 0);
      const materials = [...container.materials];
      const allTransformNodes: TransformNode[] = [...container.transformNodes];
      const extraDisposables: Array<{ dispose(): void }> = [];
      const faceSyncPairs: Array<{ src: TransformNode; dst: TransformNode }> = [];

      // Load optional modular face SkeletalMesh (e.g. Mongil Face/<Name>_Face.gltf)
      // into the same gltfRoot so scale, grounding, and facing stay aligned.
      if (entry.faceMeshPath && !scene.isDisposed) {
        try {
          const encodedFacePath = encodeAssetPath(entry.faceMeshPath);
          const faceSlash = encodedFacePath.lastIndexOf("/");
          const faceRootUrl =
            faceSlash >= 0
              ? `${base}/${encodedFacePath.slice(0, faceSlash + 1)}`
              : `${base}/`;
          const faceFileName =
            faceSlash >= 0 ? encodedFacePath.slice(faceSlash + 1) : encodedFacePath;

          const faceContainer = await LoadAssetContainerAsync(faceFileName, scene, {
            rootUrl: faceRootUrl,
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
            faceContainer.dispose();
          } else {
            faceContainer.addAllToScene();
            extraDisposables.push(faceContainer);

            // Attach modular face directly to the body's Head bone (unwrapping glTF's
            // __root__ so we don't double-flip Z handedness).
            const bodyHeadNode = findNamedBone(container.transformNodes, [
              "Head",
              "Bip001_Head",
              "head",
            ]);
            if (bodyHeadNode) {
              for (const topNode of faceContainer.rootNodes) {
                const children = [...topNode.getChildren(undefined, true)];
                if (topNode.name === "__root__" && children.length > 0) {
                  for (const child of children) {
                    child.parent = bodyHeadNode;
                  }
                } else {
                  topNode.parent = bodyHeadNode;
                }
              }
            } else {
              for (const topNode of faceContainer.rootNodes) {
                topNode.parent = gltfRoot;
              }
            }

            for (const m of faceContainer.meshes) {
              if (m.getTotalVertices() > 0) meshes.push(m);
            }
            for (const mat of faceContainer.materials) {
              materials.push(mat);
            }
            for (const ftn of faceContainer.transformNodes) {
              allTransformNodes.push(ftn);
            }

            // Pair any other matching bone TransformNodes when not parented to Head.
            if (!bodyHeadNode) {
              const bodyNodes = new Map<string, TransformNode>();
              for (const tn of container.transformNodes) {
                if (tn.name && !bodyNodes.has(tn.name)) {
                  bodyNodes.set(tn.name, tn);
                }
              }
              for (const ftn of faceContainer.transformNodes) {
                if (!ftn.name) continue;
                const src = bodyNodes.get(ftn.name);
                if (src) {
                  faceSyncPairs.push({ src, dst: ftn });
                }
              }
            }
          }
        } catch {
          // Optional modular face mesh failed to load; continue with body mesh.
        }
      }

      // Hide Endfield/Mongil shader-mask overlay meshes (eyeshadow / hairshadow)
      // whose mask/placeholder materials render as opaque cyan or yellow under PBR.
      const toonPlugins: GltfToonMaterialPlugin[] = [];
      const toonEnabled = (this._getShaderMode?.() ?? "toon") === "toon";
      for (const mat of materials) {
        if (isEndfieldShadowMaskMaterial(mat)) {
          mat.alpha = 0;
          const pbr = mat as unknown as { transparencyMode?: number };
          if ("transparencyMode" in pbr) {
            pbr.transparencyMode = 2; // PBRMATERIAL_ALPHABLEND
          }
          continue;
        }
        if (this._sharedShaderState && mat instanceof PBRMaterial) {
          const category = classifyGltfMaterialCategory(mat.name);
          toonPlugins.push(
            new GltfToonMaterialPlugin(
              mat,
              category,
              this._sharedShaderState,
              toonEnabled
            )
          );
        }
      }
      for (const mesh of meshes) {
        // Prevent Babylon from falsely frustum-culling skinned sub-meshes (like faces)
        // when zooming in or dragging, since static bounds reflect the unskinned rest pose.
        mesh.alwaysSelectAsActiveMesh = true;
        // UE5 / Unity anime glTFs pack outline/shadow/mask weights into COLOR_0
        // rather than albedo tint; disable vertex color multiplication so skin,
        // eyes, and cloth render with their true diffuse texture colors.
        mesh.useVertexColors = false;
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
      const boneWrappers: AdditiveBoneWrapper[] = [];
      const seenBoneNames = new Set<string>();
      for (const skeleton of container.skeletons) {
        for (const bone of skeleton.bones) {
          if (seenBoneNames.has(bone.name)) continue;
          seenBoneNames.add(bone.name);
          boneWrappers.push(createBoneWrapper(bone, rootNode));
        }
      }
      if (boneWrappers.length === 0) {
        for (const tn of container.transformNodes) {
          if (seenBoneNames.has(tn.name)) continue;
          seenBoneNames.add(tn.name);
          boneWrappers.push(createTransformNodeBoneWrapper(tn, rootNode));
        }
      }
      const runtimeBones: CharacterRigBone[] = boneWrappers.map((w) => w.rigBone);

      // Build unified morph target controller across all MorphTargetManagers.
      const morphTargetsByName = new Map<string, MorphTarget[]>();
      const morphNames: string[] = [];
      for (const mesh of meshes) {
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

      // Load optional Warfarin/Endfield bone-driven facial rig (face.json).
      let faceRig: EndfieldFaceRig | null = null;
      if (entry.faceRigPath) {
        try {
          const faceUrl = `${base}/${encodeAssetPath(entry.faceRigPath)}`;
          const faceRes = await fetch(faceUrl);
          if (faceRes.ok && !scene.isDisposed) {
            const faceData = (await faceRes.json()) as WarfarinFaceRigData;
            faceRig = new EndfieldFaceRig(faceData, container.transformNodes);
            for (const vm of faceRig.getMorphNames()) {
              if (!morphTargetsByName.has(vm)) {
                morphNames.push(vm);
              }
            }
          }
        } catch {
          // Optional facial rig failed to load; continue without facial morphs.
        }
      }

      // Fallback bone-driven facial morphs (e.g. Mongil Face skeletal rigs)
      let boneFacialMorphs: BoneFacialMorphController | null = null;
      if (!faceRig && morphNames.length === 0) {
        const candidate = new BoneFacialMorphController(
          rootNode,
          allTransformNodes
        );
        if (candidate.hasFacialBones()) {
          boneFacialMorphs = candidate;
          for (const vm of candidate.getMorphNames()) {
            morphNames.push(vm);
          }
        }
      }
      // Load and retarget optional looping idle clip (clips/idle.glb),
      // excluding facial rig bones so EndfieldFaceRig owns eyes/lips/jaw cleanly.
      const faceBoneSet = new Set(faceRig?.getBoneNames() ?? []);
      let hasIdleClip = false;
      if (entry.idleClipPath && !scene.isDisposed) {
        try {
          const encodedClipPath = encodeAssetPath(entry.idleClipPath);
          const clipSlash = encodedClipPath.lastIndexOf("/");
          const clipRootUrl =
            clipSlash >= 0
              ? `${base}/${encodedClipPath.slice(0, clipSlash + 1)}`
              : `${base}/`;
          const clipFileName =
            clipSlash >= 0 ? encodedClipPath.slice(clipSlash + 1) : encodedClipPath;

          const clipContainer = await LoadAssetContainerAsync(clipFileName, scene, {
            rootUrl: clipRootUrl,
          });
          if (scene.isDisposed) {
            clipContainer.dispose();
          } else {
            extraDisposables.push(clipContainer);
            const srcGroup: AnimationGroup | undefined = clipContainer.animationGroups[0];
            if (srcGroup) {
              const nodeByName = new Map<string, TransformNode>();
              // Prefer actual skeleton joint TransformNodes so outer wrapper nodes
              // sharing the character name (e.g. Mongil's root "Verna" vs bone "Verna")
              // never shadow the real skeleton bone.
              for (const skeleton of container.skeletons) {
                for (const bone of skeleton.bones) {
                  const tn = bone.getTransformNode();
                  if (tn && bone.name && !nodeByName.has(bone.name)) {
                    nodeByName.set(bone.name, tn);
                  }
                }
              }
              for (const tn of container.transformNodes) {
                if (tn.name && !nodeByName.has(tn.name)) {
                  nodeByName.set(tn.name, tn);
                }
              }
              const retargeted = srcGroup.clone(
                `idle_${entry.slug}`,
                (oldTarget) => {
                  const name = (oldTarget as { name?: string } | null)?.name;
                  if (!name || faceBoneSet.has(name)) return null;
                  return nodeByName.get(name) ?? null;
                },
                true
              );
              srcGroup.stop();
              extraDisposables.push(retargeted);
              retargeted.start(true, 1.0);
              hasIdleClip = true;
            }
          }
        } catch {
          // Optional idle clip failed to load; procedural idle remains active.
        }
      }

      // Secondary spring physics for hair, coat, skirt, ribbon, and sleeve joints.
      // Exclude face bones, mesh nodes, and the root/head ancestor chain so
      // spring sway never tilts the character mesh away from modular faces.
      const springExcluded = new Set<string>(faceBoneSet);
      for (const m of meshes) {
        if (m.name) springExcluded.add(m.name);
      }
      const bodyHeadForSpring = findNamedBone(container.transformNodes, [
        "Head",
        "Bip001_Head",
        "head",
      ]);
      let anc = bodyHeadForSpring?.parent ?? null;
      while (anc) {
        if (anc.name) springExcluded.add(anc.name);
        anc = anc.parent;
      }
      if (bodyHeadForSpring?.name) springExcluded.add(bodyHeadForSpring.name);

      const springPhysics = new GltfSpringPhysics(
        rootNode,
        container.transformNodes,
        springExcluded
      );

      // Apply additive reactions/look-at, facial rig, and spring physics AFTER Babylon's
      // AnimationGroup pass so idle.glb never clobbers reactions, lip-sync, or physics.
      let lastPostAnimMs = performance.now();
      const afterAnimObserver = scene.onAfterAnimationsObservable.add(() => {
        const now = performance.now();
        const dtSec = Math.min(0.05, Math.max(0.001, (now - lastPostAnimMs) / 1000));
        lastPostAnimMs = now;

        for (const wrapper of boneWrappers) {
          wrapper.applyPostAnimation(hasIdleClip);
        }
        for (const { src, dst } of faceSyncPairs) {
          dst.position.copyFrom(src.position);
          if (src.rotationQuaternion) {
            if (!dst.rotationQuaternion) {
              dst.rotationQuaternion = src.rotationQuaternion.clone();
            } else {
              dst.rotationQuaternion.copyFrom(src.rotationQuaternion);
            }
          } else {
            dst.rotation.copyFrom(src.rotation);
          }
        }
        faceRig?.reapplyPose();
        boneFacialMorphs?.reapplyPose();
        springPhysics.stepAndApply(dtSec, hasIdleClip);
      });
      extraDisposables.push({
        dispose: () => {
          scene.onAfterAnimationsObservable.remove(afterAnimObserver);
        },
      });

      const rigModel: CharacterRigModel = {
        runtimeBones,
        morph: {
          setMorphWeight(morphName: string, weight: number): void {
            const targets = morphTargetsByName.get(morphName);
            if (targets) {
              const clamped = Math.max(0, Math.min(1, weight));
              for (const t of targets) {
                t.influence = clamped;
              }
            }
            faceRig?.setMorphWeight(morphName, weight);
            boneFacialMorphs?.setMorphWeight(morphName, weight);
          },
          resetMorphWeights(): void {
            for (const targets of morphTargetsByName.values()) {
              for (const t of targets) {
                t.influence = 0;
              }
            }
            faceRig?.resetMorphWeights();
            boneFacialMorphs?.resetMorphWeights();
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
        extraDisposables,
        springPhysics,
        meshes,
        materials,
        toonPlugins,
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
