import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent";
import { _TGATextureLoader } from "@babylonjs/core/Materials/Textures/Loaders/tgaTextureLoader";
import { registerTextureLoader } from "@babylonjs/core/Materials/Textures/Loaders/textureLoaderManager";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import { Material } from "@babylonjs/core/Materials/material";
import { LoadAssetContainerAsync } from "@babylonjs/core/Loading/sceneLoader";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";
import { RegisterBpmxLoader } from "babylon-mmd/esm/Loader/Optimized/bpmxLoader";
import { RegisterMmdOutlineRenderer } from "babylon-mmd/esm/Loader/mmdOutlineRenderer";
import type { MmdStandardMaterial } from "babylon-mmd/esm/Loader/mmdStandardMaterial";
import { MmdStandardMaterialBuilder } from "babylon-mmd/esm/Loader/mmdStandardMaterialBuilder";
import { RegisterPmxLoader } from "babylon-mmd/esm/Loader/pmxLoader";
import { RegisterDxBmpTextureLoader } from "babylon-mmd/esm/Loader/registerDxBmpTextureLoader";
import { SdefInjector } from "babylon-mmd/esm/Loader/sdefInjector";
import "babylon-mmd/esm/Loader/Shaders/textureAlphaChecker.fragment";
import "babylon-mmd/esm/Loader/Shaders/textureAlphaChecker.vertex";
import type { MmdMesh } from "babylon-mmd/esm/Runtime/mmdMesh";

import type { CharacterCatalogEntry } from "../types/catalog";
import type { CharacterAdapter, CharacterBounds, LoadedCharacterHandle, ModelStats } from "./types";

let loadersRegistered = false;
const sdefInjectedEngines = new WeakSet<AbstractEngine>();

/**
 * Register MMD/PMX/BPMX loaders, outline renderer, TGA/DX-BMP texture decoders,
 * and SDEF shader injection for the active Babylon engine.
 */
export function registerMmdEngineHooks(engine: AbstractEngine): void {
  if (!loadersRegistered) {
    loadersRegistered = true;
    RegisterPmxLoader();
    RegisterBpmxLoader();
    RegisterMmdOutlineRenderer();
    RegisterDxBmpTextureLoader();
    registerTextureLoader(".tga", () => new _TGATextureLoader());
  }

  if (!sdefInjectedEngines.has(engine)) {
    sdefInjectedEngines.add(engine);
    SdefInjector.OverrideEngineCreateEffect(engine);
  }
}

function encodeAssetPath(relativePath: string): string {
  return relativePath
    .split("/")
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function computeLocalTightBounds(meshes: readonly AbstractMesh[]): {
  min: Vector3;
  max: Vector3;
} {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  let hasPositions = false;

  for (const mesh of meshes) {
    if (!mesh.isVisible) continue;
    const positions = mesh.getVerticesData(VertexBuffer.PositionKind);
    if (!positions || positions.length < 3) continue;

    hasPositions = true;
    for (let i = 0; i < positions.length; i += 3) {
      const x = positions[i];
      const y = positions[i + 1];
      const z = positions[i + 2];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }
  }

  if (!hasPositions) {
    return {
      min: new Vector3(-3, 0, -3),
      max: new Vector3(3, 18, 3),
    };
  }

  return {
    min: new Vector3(minX, minY, minZ),
    max: new Vector3(maxX, maxY, maxZ),
  };
}

function createStandardMaterialBuilder(): MmdStandardMaterialBuilder {
  const builder = new MmdStandardMaterialBuilder();
  builder.afterBuildSingleMaterial = (material: MmdStandardMaterial): void => {
    material.forceDepthWrite = true;
    material.useAlphaFromDiffuseTexture = true;
    if (material.diffuseTexture) {
      material.diffuseTexture.hasAlpha = true;
    }
    if (material.transparencyMode === Material.MATERIAL_ALPHABLEND) {
      material.transparencyMode = Material.MATERIAL_ALPHATESTANDBLEND;
      material.alphaCutOff = 0.01;
    }
  };
  return builder;
}

class MmdCharacterHandle implements LoadedCharacterHandle {
  public readonly entry: CharacterCatalogEntry;
  public readonly rootNode: TransformNode;
  public readonly meshes: AbstractMesh[];
  public readonly stats: ModelStats;

  private readonly _scene: Scene;
  private readonly _modelMesh: MmdMesh;
  private readonly _materials: Material[];
  private readonly _initialOutlines: boolean[];
  private readonly _localMin: Vector3;
  private readonly _localMax: Vector3;
  private _disposed = false;

  public constructor(
    scene: Scene,
    entry: CharacterCatalogEntry,
    rootNode: TransformNode,
    modelMesh: MmdMesh,
    meshes: AbstractMesh[],
    materials: Material[],
    stats: ModelStats,
    localBounds: { min: Vector3; max: Vector3 }
  ) {
    this._scene = scene;
    this.entry = entry;
    this.rootNode = rootNode;
    this._modelMesh = modelMesh;
    this.meshes = meshes;
    this._materials = materials;
    this._initialOutlines = materials.map((mat) =>
      Boolean((mat as MmdStandardMaterial).renderOutline)
    );
    this.stats = stats;
    this._localMin = localBounds.min;
    this._localMax = localBounds.max;
  }

  public getMmdMesh(): MmdMesh | null {
    return this._disposed ? null : this._modelMesh;
  }

  public getBounds(): CharacterBounds {
    const worldMatrix = this.rootNode.getWorldMatrix();
    const min = Vector3.TransformCoordinates(this._localMin, worldMatrix);
    const max = Vector3.TransformCoordinates(this._localMax, worldMatrix);
    const actualMin = Vector3.Minimize(min, max);
    const actualMax = Vector3.Maximize(min, max);
    const center = actualMin.add(actualMax).scale(0.5);
    const height = Math.max(0.1, actualMax.y - actualMin.y);
    return { min: actualMin, max: actualMax, center, height };
  }

  public getBoneNames(): string[] {
    const metadata = this._modelMesh.metadata;
    if (!metadata) return [];
    if (metadata.skeleton) {
      return metadata.skeleton.bones.map((bone) => bone.name);
    }
    return metadata.bones.map((bone) => bone.name);
  }

  public getMorphNames(): string[] {
    const metadata = this._modelMesh.metadata;
    if (!metadata) return [];
    return metadata.morphs.map((morph) => morph.name);
  }

  public setWireframe(enabled: boolean): void {
    for (const mat of this._materials) {
      mat.wireframe = enabled;
    }
  }

  public setOutlinesEnabled(enabled: boolean): void {
    for (let i = 0; i < this._materials.length; i++) {
      const mat = this._materials[i] as unknown as Partial<MmdStandardMaterial>;
      if (typeof mat.renderOutline === "boolean") {
        mat.renderOutline = enabled ? this._initialOutlines[i] : false;
      }
    }
  }

  public dispose(): void {
    if (this._disposed) return;
    this._disposed = true;

    const textureRefCounts = new Map<BaseTexture, number>();
    for (const sceneMat of this._scene.materials) {
      const mmdMat = sceneMat as unknown as Partial<MmdStandardMaterial>;
      if (mmdMat.diffuseTexture) {
        textureRefCounts.set(
          mmdMat.diffuseTexture,
          (textureRefCounts.get(mmdMat.diffuseTexture) ?? 0) + 1
        );
      }
      if (mmdMat.sphereTexture) {
        textureRefCounts.set(
          mmdMat.sphereTexture,
          (textureRefCounts.get(mmdMat.sphereTexture) ?? 0) + 1
        );
      }
      if (mmdMat.toonTexture) {
        textureRefCounts.set(
          mmdMat.toonTexture,
          (textureRefCounts.get(mmdMat.toonTexture) ?? 0) + 1
        );
      }
    }

    for (const mat of this._materials) {
      const mmdMat = mat as unknown as Partial<MmdStandardMaterial>;
      if (mmdMat.diffuseTexture) {
        textureRefCounts.set(
          mmdMat.diffuseTexture,
          (textureRefCounts.get(mmdMat.diffuseTexture) ?? 1) - 1
        );
      }
      if (mmdMat.sphereTexture) {
        textureRefCounts.set(
          mmdMat.sphereTexture,
          (textureRefCounts.get(mmdMat.sphereTexture) ?? 1) - 1
        );
      }
      if (mmdMat.toonTexture) {
        textureRefCounts.set(
          mmdMat.toonTexture,
          (textureRefCounts.get(mmdMat.toonTexture) ?? 1) - 1
        );
      }
    }

    for (const [texture, count] of textureRefCounts) {
      if (count <= 0) {
        texture.dispose();
      }
    }

    for (const mat of this._materials) {
      mat.dispose(true, false);
    }

    const metadata = this._modelMesh.metadata;
    metadata?.skeleton?.dispose();

    for (const mesh of this.meshes) {
      if (!mesh.isDisposed()) {
        mesh.dispose(false, false);
      }
    }

    if (!this._modelMesh.isDisposed()) {
      this._modelMesh.dispose(false, false);
    }
    (this._modelMesh as { metadata: unknown }).metadata = null;

    if (!this.rootNode.isDisposed()) {
      this.rootNode.dispose(false, false);
    }
  }
}

/**
 * CharacterAdapter implementation for PMX and BPMX models via babylon-mmd.
 */
export class MmdCharacterAdapter implements CharacterAdapter {
  public readonly supportedFormats = ["pmx", "bpmx"] as const;
  private readonly _materialBuilder = createStandardMaterialBuilder();

  public async load(
    scene: Scene,
    entry: CharacterCatalogEntry,
    assetBaseUrl: string,
    onProgress?: (loaded: number, total: number) => void
  ): Promise<LoadedCharacterHandle> {
    registerMmdEngineHooks(scene.getEngine());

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
        mmdmodel: {
          materialBuilder: this._materialBuilder,
          buildSkeleton: !entry.exception,
          buildMorph: !entry.exception,
          loggingEnabled: false,
        },
      },
    });

    if (scene.isDisposed) {
      container.dispose();
      throw new Error("Scene disposed before model finished loading");
    }

    container.addAllToScene();

    const modelMesh = (container.rootNodes[0] ?? container.meshes[0]) as MmdMesh;
    if (!modelMesh || !modelMesh.metadata?.isMmdModel) {
      container.dispose();
      throw new Error(`Loaded asset "${entry.name}" is missing MMD model metadata`);
    }

    const rootNode = new TransformNode(`character_${entry.slug}`, scene);
    modelMesh.parent = rootNode;

    const meshes = [...modelMesh.metadata.meshes];
    const materials = [...modelMesh.metadata.materials];

    // Keep meshes pickable for Phase 3 raycast hitboxes; avoid phoshco-model-viewer's global freeze.
    let vertexCount = 0;
    for (const mesh of meshes) {
      mesh.alwaysSelectAsActiveMesh = true;
      mesh.receiveShadows = true;
      mesh.isPickable = true;
      vertexCount += mesh.getTotalVertices();
    }

    const metadata = modelMesh.metadata;
    const boneCount = metadata.skeleton?.bones.length ?? metadata.bones.length;
    const morphCount = metadata.morphs.length;
    const loadMs = Math.round(performance.now() - startTime);
    const localBounds = computeLocalTightBounds(meshes);

    const stats: ModelStats = {
      meshCount: meshes.length,
      vertexCount,
      materialCount: materials.length,
      boneCount,
      morphCount,
      format: entry.format.toUpperCase(),
      loadMs,
    };

    return new MmdCharacterHandle(
      scene,
      entry,
      rootNode,
      modelMesh,
      meshes,
      materials,
      stats,
      localBounds
    );
  }
}
