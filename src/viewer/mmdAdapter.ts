import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent";
import { Constants } from "@babylonjs/core/Engines/constants";
import { _TGATextureLoader } from "@babylonjs/core/Materials/Textures/Loaders/tgaTextureLoader";
import { registerTextureLoader } from "@babylonjs/core/Materials/Textures/Loaders/textureLoaderManager";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import type { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Material } from "@babylonjs/core/Materials/material";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial";
import { LoadAssetContainerAsync } from "@babylonjs/core/Loading/sceneLoader";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";
import { RegisterBpmxLoader } from "babylon-mmd/esm/Loader/Optimized/bpmxLoader";
import { RegisterMmdOutlineRenderer } from "babylon-mmd/esm/Loader/mmdOutlineRenderer";
import { MmdStandardMaterial } from "babylon-mmd/esm/Loader/mmdStandardMaterial";
import { MmdStandardMaterialBuilder } from "babylon-mmd/esm/Loader/mmdStandardMaterialBuilder";
import { RegisterPmxLoader } from "babylon-mmd/esm/Loader/pmxLoader";
import { RegisterDxBmpTextureLoader } from "babylon-mmd/esm/Loader/registerDxBmpTextureLoader";
import { SdefInjector } from "babylon-mmd/esm/Loader/sdefInjector";
import "babylon-mmd/esm/Loader/Shaders/textureAlphaChecker.fragment";
import "babylon-mmd/esm/Loader/Shaders/textureAlphaChecker.vertex";
import type { MmdMesh } from "babylon-mmd/esm/Runtime/mmdMesh";

import type { CharacterCatalogEntry } from "../types/catalog";
import type { CharacterAdapter, CharacterBounds, LoadedCharacterHandle, ModelStats } from "./types";
import { WuWaAuxTextureResolver } from "./wuwaAuxDiscovery";
import {
  applyOutlineWidthScale,
  createSharedUniformState,
  DEFAULT_WUWA_SHADER_SETTINGS,
  type ShaderMode,
  type WuWaSharedUniformState,
  WuWaToonMaterialPlugin,
} from "./wuwaToonPlugin";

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

const BANGS_STENCIL_REF = 0x02;

interface EyeThroughHairSubMeshEntry {
  mesh: AbstractMesh;
  subMesh: SubMesh;
  multiMaterial: MultiMaterial | null;
  materialIndex: number;
  originalMaterial: MmdStandardMaterial;
  ghostMaterial: MmdStandardMaterial;
}

function configureBangsStencilWrite(
  material: MmdStandardMaterial,
  enabled: boolean
): void {
  material.stencil.enabled = enabled;
  material.stencil.func = Constants.ALWAYS;
  material.stencil.funcRef = BANGS_STENCIL_REF;
  material.stencil.funcMask = 0xff;
  material.stencil.mask = 0xff;
  material.stencil.opStencilDepthPass = Constants.REPLACE;
  material.stencil.opDepthFail = Constants.KEEP;
  material.stencil.opStencilFail = Constants.KEEP;
  material.stencil.backFunc = Constants.ALWAYS;
  material.stencil.backOpStencilDepthPass = Constants.REPLACE;
  material.stencil.backOpDepthFail = Constants.KEEP;
  material.stencil.backOpStencilFail = Constants.KEEP;
}

function createEyeThroughHairGhostMaterial(
  source: MmdStandardMaterial,
  scene: Scene,
  alpha: number
): MmdStandardMaterial {
  const ghost = new MmdStandardMaterial(`${source.name}_throughHair`, scene);
  ghost.diffuseTexture = source.diffuseTexture;
  ghost.diffuseColor.copyFrom(source.diffuseColor);
  ghost.emissiveColor.copyFrom(source.emissiveColor);
  ghost.ambientColor.copyFrom(source.ambientColor);
  ghost.specularColor.copyFrom(source.specularColor);
  ghost.specularPower = source.specularPower;
  ghost.useAlphaFromDiffuseTexture = source.useAlphaFromDiffuseTexture;
  ghost.alphaCutOff = source.alphaCutOff;
  ghost.toonTexture = source.toonTexture;
  ghost.sphereTexture = source.sphereTexture;
  ghost.sphereTextureBlendMode = source.sphereTextureBlendMode;
  ghost.ignoreDiffuseWhenToonTextureIsNull =
    source.ignoreDiffuseWhenToonTextureIsNull;
  ghost.applyAmbientColorToDiffuse = source.applyAmbientColorToDiffuse;

  ghost.renderOutline = false;
  ghost.depthFunction = Constants.GREATER;
  ghost.disableDepthWrite = true;
  ghost.forceDepthWrite = false;
  ghost.needDepthPrePass = false;
  ghost.transparencyMode = Material.MATERIAL_ALPHABLEND;
  ghost.alphaMode = Constants.ALPHA_COMBINE;
  ghost.alpha = Math.max(0, Math.min(1, alpha));
  ghost.backFaceCulling = true;

  ghost.stencil.enabled = true;
  ghost.stencil.func = Constants.EQUAL;
  ghost.stencil.funcRef = BANGS_STENCIL_REF;
  ghost.stencil.funcMask = BANGS_STENCIL_REF;
  ghost.stencil.mask = 0x00;
  ghost.stencil.opStencilDepthPass = Constants.KEEP;
  ghost.stencil.opDepthFail = Constants.KEEP;
  ghost.stencil.opStencilFail = Constants.KEEP;
  ghost.stencil.backFunc = Constants.EQUAL;
  ghost.stencil.backOpStencilDepthPass = Constants.KEEP;
  ghost.stencil.backOpDepthFail = Constants.KEEP;
  ghost.stencil.backOpStencilFail = Constants.KEEP;
  return ghost;
}

class MmdCharacterHandle implements LoadedCharacterHandle {
  public readonly entry: CharacterCatalogEntry;
  public readonly rootNode: TransformNode;
  public readonly meshes: AbstractMesh[];
  public readonly stats: ModelStats;

  private readonly _scene: Scene;
  private readonly _modelMesh: MmdMesh;
  private readonly _materials: Material[];
  private readonly _bangsMaterials: MmdStandardMaterial[];
  private readonly _ghostMaterials: MmdStandardMaterial[];
  private readonly _eyeThroughHairEntries: EyeThroughHairSubMeshEntry[];
  private readonly _initialOutlines: boolean[];
  private readonly _initialOutlineWidths: number[];
  private readonly _toonPlugins: WuWaToonMaterialPlugin[];
  private readonly _auxTextures: Texture[];
  private readonly _localMin: Vector3;
  private readonly _localMax: Vector3;
  private _shaderMode: ShaderMode;
  private _eyeThroughHairAlpha: number;
  private _wireframe = false;
  private _disposed = false;

  public constructor(
    scene: Scene,
    entry: CharacterCatalogEntry,
    rootNode: TransformNode,
    modelMesh: MmdMesh,
    meshes: AbstractMesh[],
    materials: Material[],
    bangsMaterials: MmdStandardMaterial[],
    ghostMaterials: MmdStandardMaterial[],
    eyeThroughHairEntries: EyeThroughHairSubMeshEntry[],
    shaderMode: ShaderMode,
    eyeThroughHairAlpha: number,
    toonPlugins: WuWaToonMaterialPlugin[],
    auxTextures: Texture[],
    stats: ModelStats,
    localBounds: { min: Vector3; max: Vector3 }
  ) {
    this._scene = scene;
    this.entry = entry;
    this.rootNode = rootNode;
    this._modelMesh = modelMesh;
    this.meshes = meshes;
    this._materials = materials;
    this._bangsMaterials = bangsMaterials;
    this._ghostMaterials = ghostMaterials;
    this._eyeThroughHairEntries = eyeThroughHairEntries;
    this._shaderMode = shaderMode;
    this._eyeThroughHairAlpha = eyeThroughHairAlpha;
    this._initialOutlines = materials.map((mat) =>
      Boolean((mat as MmdStandardMaterial).renderOutline)
    );
    this._initialOutlineWidths = materials.map((mat) => {
      const w = (mat as MmdStandardMaterial).outlineWidth;
      return typeof w === "number" ? w : 0.01;
    });
    this._toonPlugins = toonPlugins;
    this._auxTextures = auxTextures;
    this.stats = stats;
    this._localMin = localBounds.min;
    this._localMax = localBounds.max;
  }

  public getMmdMesh(): MmdMesh | null {
    return this._disposed ? null : this._modelMesh;
  }

  public getRigModel(): null {
    return null;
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
    this._wireframe = enabled;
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

  public setShaderMode(mode: ShaderMode): void {
    this._shaderMode = mode;
    const enabled = mode === "toon";
    for (const plugin of this._toonPlugins) {
      plugin.isEnabled = enabled;
    }
    for (const bangsMat of this._bangsMaterials) {
      bangsMat.stencil.enabled = enabled;
    }
  }

  public setOutlineWidthScale(scale: number): void {
    applyOutlineWidthScale(
      this._materials as MmdStandardMaterial[],
      this._initialOutlineWidths,
      scale
    );
  }

  public setEyeThroughHairAlpha(alpha: number): void {
    const clamped = Math.max(0, Math.min(1, alpha));
    this._eyeThroughHairAlpha = clamped;
    for (const ghostMat of this._ghostMaterials) {
      ghostMat.alpha = clamped;
    }
  }

  public renderEyeThroughHairPass(renderPassId: number): void {
    if (
      this._disposed ||
      this._wireframe ||
      this._shaderMode !== "toon" ||
      this._eyeThroughHairAlpha <= 0.005 ||
      this._eyeThroughHairEntries.length === 0
    ) {
      return;
    }

    const engine = this._scene.getEngine();
    const prevPassId = engine.currentRenderPassId;
    engine.currentRenderPassId = renderPassId;

    try {
      for (const entry of this._eyeThroughHairEntries) {
        if (!entry.mesh.isVisible || !entry.mesh.isEnabled()) continue;
        if (entry.multiMaterial) {
          entry.multiMaterial.subMaterials[entry.materialIndex] =
            entry.ghostMaterial;
          try {
            entry.subMesh.render(true);
          } finally {
            entry.multiMaterial.subMaterials[entry.materialIndex] =
              entry.originalMaterial;
          }
        } else {
          entry.mesh.material = entry.ghostMaterial;
          try {
            entry.subMesh.render(true);
          } finally {
            entry.mesh.material = entry.originalMaterial;
          }
        }
      }
    } finally {
      engine.currentRenderPassId = prevPassId;
      engine.setStencilBuffer(false);
      engine.setDepthFunction(Constants.LEQUAL);
      engine.setDepthWrite(true);
      engine.setAlphaMode(Constants.ALPHA_DISABLE);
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

    for (const ghostMat of this._ghostMaterials) {
      ghostMat.dispose(true, false);
    }

    for (const mat of this._materials) {
      mat.dispose(true, false);
    }

    for (const auxTex of this._auxTextures) {
      auxTex.dispose();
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
  private readonly _sharedShaderState: WuWaSharedUniformState;
  private readonly _getShaderMode: () => ShaderMode;
  private readonly _getEyeThroughHairAlpha: () => number;

  public constructor(
    sharedShaderState?: WuWaSharedUniformState,
    getShaderMode?: () => ShaderMode,
    getEyeThroughHairAlpha?: () => number
  ) {
    this._sharedShaderState =
      sharedShaderState ?? createSharedUniformState(DEFAULT_WUWA_SHADER_SETTINGS);
    this._getShaderMode = getShaderMode ?? (() => "toon");
    this._getEyeThroughHairAlpha =
      getEyeThroughHairAlpha ??
      (() => DEFAULT_WUWA_SHADER_SETTINGS.eyeThroughHairAlpha);
  }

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

    // Create a fresh material builder per load so babylon-mmd's internal texture
    // loader cache never wedges or collides across rapid character switches.
    const materialBuilder = createStandardMaterialBuilder();

    const container = await LoadAssetContainerAsync(fileName, scene, {
      rootUrl,
      onProgress: (event) => {
        if (!onProgress) return;
        const total = event.lengthComputable && event.total > 0 ? event.total : 0;
        onProgress(event.loaded, total);
      },
      pluginOptions: {
        mmdmodel: {
          materialBuilder,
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

    const ghostMaterials: MmdStandardMaterial[] = [];
    let auxResolver: WuWaAuxTextureResolver | null = null;
    let rootNode: TransformNode | null = null;

    try {
      const modelMesh = (container.rootNodes[0] ?? container.meshes[0]) as MmdMesh;
      if (!modelMesh || !modelMesh.metadata?.isMmdModel) {
        throw new Error(`Loaded asset "${entry.name}" is missing MMD model metadata`);
      }

      rootNode = new TransformNode(`character_${entry.slug}`, scene);
      modelMesh.parent = rootNode;

      const meshes = [...modelMesh.metadata.meshes];
      const materials = [...modelMesh.metadata.materials];

      auxResolver = new WuWaAuxTextureResolver(scene, entry, rootUrl);
      const shaderMode = this._getShaderMode();
      const shaderEnabled = shaderMode === "toon";
      const eyeThroughHairAlpha = this._getEyeThroughHairAlpha();
      const toonPlugins: WuWaToonMaterialPlugin[] = [];
      const bangsMaterials: MmdStandardMaterial[] = [];
      const ghostMaterialBySource = new Map<MmdStandardMaterial, MmdStandardMaterial>();
      let auxBoundCount = 0;

      for (const mat of materials) {
        const mmdMat = mat as MmdStandardMaterial;
        const auxMaps = auxResolver.resolveForMaterial(mmdMat);
        if (
          auxMaps.normal ||
          auxMaps.id ||
          auxMaps.hairMask ||
          auxMaps.lightDetail ||
          auxMaps.skinLut ||
          auxMaps.het
        ) {
          auxBoundCount += 1;
        }

        if (auxMaps.isBangs) {
          configureBangsStencilWrite(mmdMat, shaderEnabled);
          bangsMaterials.push(mmdMat);
        }

        const plugin = new WuWaToonMaterialPlugin(
          mmdMat,
          auxMaps,
          this._sharedShaderState,
          shaderEnabled
        );
        toonPlugins.push(plugin);

        if (auxMaps.isEyeThroughHair) {
          const ghostMat = createEyeThroughHairGhostMaterial(
            mmdMat,
            scene,
            eyeThroughHairAlpha
          );
          const ghostPlugin = new WuWaToonMaterialPlugin(
            ghostMat,
            auxMaps,
            this._sharedShaderState,
            shaderEnabled
          );
          toonPlugins.push(ghostPlugin);
          ghostMaterials.push(ghostMat);
          ghostMaterialBySource.set(mmdMat, ghostMat);
        }
      }

      const eyeThroughHairEntries: EyeThroughHairSubMeshEntry[] = [];
      const isSubMeshParkedBehindFace = (subMesh: SubMesh): boolean =>
        subMesh.getBoundingInfo().boundingBox.center.z > 0.05;

      for (const mesh of meshes) {
        if (!mesh.subMeshes || mesh.subMeshes.length === 0) continue;
        if (mesh.material instanceof MultiMaterial) {
          const multiMat = mesh.material;
          for (const subMesh of mesh.subMeshes) {
            if (isSubMeshParkedBehindFace(subMesh)) continue;
            const srcMat = multiMat.subMaterials[subMesh.materialIndex] as
              | MmdStandardMaterial
              | null
              | undefined;
            if (!srcMat) continue;
            const ghostMat = ghostMaterialBySource.get(srcMat);
            if (ghostMat) {
              eyeThroughHairEntries.push({
                mesh,
                subMesh,
                multiMaterial: multiMat,
                materialIndex: subMesh.materialIndex,
                originalMaterial: srcMat,
                ghostMaterial: ghostMat,
              });
            }
          }
        } else if (mesh.material) {
          const srcMat = mesh.material as MmdStandardMaterial;
          const ghostMat = ghostMaterialBySource.get(srcMat);
          if (ghostMat) {
            for (const subMesh of mesh.subMeshes) {
              if (isSubMeshParkedBehindFace(subMesh)) continue;
              eyeThroughHairEntries.push({
                mesh,
                subMesh,
                multiMaterial: null,
                materialIndex: subMesh.materialIndex,
                originalMaterial: srcMat,
                ghostMaterial: ghostMat,
              });
            }
          }
        }
      }

      const auxTextures = auxResolver.getLoadedTextures();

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
        auxBoundCount,
      };

      return new MmdCharacterHandle(
        scene,
        entry,
        rootNode,
        modelMesh,
        meshes,
        materials,
        bangsMaterials,
        ghostMaterials,
        eyeThroughHairEntries,
        shaderMode,
        eyeThroughHairAlpha,
        toonPlugins,
        auxTextures,
        stats,
        localBounds
      );
    } catch (err) {
      for (const ghostMat of ghostMaterials) {
        ghostMat.dispose(true, false);
      }
      if (auxResolver) {
        for (const tex of auxResolver.getLoadedTextures()) {
          tex.dispose();
        }
      }
      if (rootNode && !rootNode.isDisposed()) {
        rootNode.dispose(false, false);
      }
      container.dispose();
      throw err;
    }
  }
}
