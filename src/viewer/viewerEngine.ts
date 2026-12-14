import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera";
import { Engine } from "@babylonjs/core/Engines/engine";
import { PointerEventTypes, type PointerInfoPre } from "@babylonjs/core/Events/pointerEvents";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator";
import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { CreateGround } from "@babylonjs/core/Meshes/Builders/groundBuilder";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { Observer } from "@babylonjs/core/Misc/observable";
import { Scene } from "@babylonjs/core/scene";
import { ShadowOnlyMaterial } from "@babylonjs/materials/shadowOnly/shadowOnlyMaterial";

import type { CharacterCatalogEntry } from "../types/catalog";
import { MmdCharacterAdapter, registerMmdEngineHooks } from "./mmdAdapter";
import type {
  BackdropMode,
  CameraPreset,
  CharacterAdapter,
  LoadedCharacterHandle,
  ModelStats,
} from "./types";

interface CameraPose {
  alpha: number;
  beta: number;
  radius: number;
  target: Vector3;
}

interface CameraAnimation {
  startTime: number;
  durationMs: number;
  from: CameraPose;
  to: CameraPose;
}

export interface LoadedCharacterInfo {
  entry: CharacterCatalogEntry;
  stats: ModelStats;
  boneNames: string[];
  morphNames: string[];
}

function easeOutCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - clamped, 3);
}

/**
 * Self-contained Babylon.js 3D viewport engine managing camera presets,
 * lighting, backdrop transparency, adapter dispatch, and safe character swapping.
 */
export class ViewerEngine {
  private readonly _engine: Engine;
  private readonly _scene: Scene;
  private readonly _camera: ArcRotateCamera;
  private readonly _shadowGenerator: ShadowGenerator;
  private readonly _shadowGround: Mesh;
  private readonly _shadowMaterial: ShadowOnlyMaterial;
  private readonly _adapters: CharacterAdapter[];
  private readonly _resizeObserver: ResizeObserver;
  private readonly _renderObserver: Observer<Scene>;
  private readonly _pointerObserver: Observer<PointerInfoPre>;

  private _activeCharacter: LoadedCharacterHandle | null = null;
  private _cameraAnim: CameraAnimation | null = null;
  private _loadSeq = 0;
  private _disposed = false;
  private _wireframe = false;
  private _outlinesEnabled = true;

  public constructor(canvas: HTMLCanvasElement) {
    this._engine = new Engine(
      canvas,
      true,
      {
        alpha: true,
        premultipliedAlpha: false,
        preserveDrawingBuffer: true,
        stencil: true,
        antialias: true,
        doNotHandleContextLost: true,
      },
      true
    );

    // Must hook SDEF before ShadowGenerator or model shaders compile.
    registerMmdEngineHooks(this._engine);

    this._scene = new Scene(this._engine);
    this._scene.ambientColor = new Color3(0.35, 0.35, 0.35);

    this._camera = new ArcRotateCamera(
      "viewerCamera",
      -Math.PI / 2,
      Math.PI * 0.47,
      26,
      new Vector3(0, 9, 0),
      this._scene
    );
    this._camera.minZ = 0.1;
    this._camera.maxZ = 2000;
    this._camera.fov = 0.65;
    this._camera.inertia = 0.78;
    this._camera.wheelDeltaPercentage = 0.08;
    this._camera.panningSensibility = 500;
    this._camera.zoomToMouseLocation = true;
    this._camera.lowerRadiusLimit = 1.8;
    this._camera.upperRadiusLimit = 120;
    this._camera.attachControl(canvas, true);

    const hemiLight = new HemisphericLight(
      "hemiLight",
      new Vector3(0, 1, 0),
      this._scene
    );
    hemiLight.intensity = 0.62;
    hemiLight.specular = new Color3(0, 0, 0);
    hemiLight.groundColor = new Color3(0.42, 0.44, 0.5);

    const dirLight = new DirectionalLight(
      "keyLight",
      new Vector3(0.45, -0.85, 0.75).normalize(),
      this._scene
    );
    dirLight.position = new Vector3(-8, 22, -16);
    dirLight.intensity = 0.85;
    dirLight.shadowMinZ = 1;
    dirLight.shadowMaxZ = 60;
    dirLight.orthoTop = 22;
    dirLight.orthoBottom = -4;
    dirLight.orthoLeft = -12;
    dirLight.orthoRight = 12;

    this._shadowGenerator = new ShadowGenerator(1024, dirLight);
    this._shadowGenerator.usePercentageCloserFiltering = true;
    this._shadowGenerator.filteringQuality = ShadowGenerator.QUALITY_MEDIUM;
    this._shadowGenerator.bias = 0.004;

    this._shadowGround = CreateGround(
      "shadowGround",
      { width: 40, height: 40, subdivisions: 2 },
      this._scene
    );
    this._shadowGround.isPickable = false;
    this._shadowGround.receiveShadows = true;

    this._shadowMaterial = new ShadowOnlyMaterial("shadowOnly", this._scene);
    this._shadowMaterial.activeLight = dirLight;
    this._shadowMaterial.alpha = 0.34;
    this._shadowGround.material = this._shadowMaterial;

    this._adapters = [new MmdCharacterAdapter()];

    this.setBackdrop("dark");

    this._renderObserver = this._scene.onBeforeRenderObservable.add(() => {
      this._tickCameraAnimation();
    })!;

    this._pointerObserver = this._scene.onPrePointerObservable.add((info) => {
      if (
        info.type === PointerEventTypes.POINTERDOWN ||
        info.type === PointerEventTypes.POINTERWHEEL
      ) {
        this._cameraAnim = null;
      }
    })!;

    this._resizeObserver = new ResizeObserver(() => {
      if (!this._disposed) {
        this._engine.resize();
      }
    });
    this._resizeObserver.observe(canvas);

    this._engine.runRenderLoop(() => {
      if (!this._disposed && !this._scene.isDisposed) {
        this._scene.render();
      }
    });
  }

  public setBackdrop(mode: BackdropMode): void {
    if (this._disposed) return;
    if (mode === "dark") {
      this._scene.clearColor = new Color4(0.063, 0.075, 0.102, 1.0);
      this._shadowMaterial.alpha = 0.36;
    } else if (mode === "light") {
      this._scene.clearColor = new Color4(0.91, 0.925, 0.95, 1.0);
      this._shadowMaterial.alpha = 0.24;
    } else {
      this._scene.clearColor = new Color4(0, 0, 0, 0);
      this._shadowMaterial.alpha = 0.26;
    }
  }

  public setWireframe(enabled: boolean): void {
    this._wireframe = enabled;
    this._activeCharacter?.setWireframe(enabled);
  }

  public setOutlinesEnabled(enabled: boolean): void {
    this._outlinesEnabled = enabled;
    this._activeCharacter?.setOutlinesEnabled(enabled);
  }

  public setCameraPreset(preset: CameraPreset, animate = true): void {
    const pose = this._computeCameraPose(preset);
    if (!animate) {
      this._applyCameraPose(pose);
      return;
    }

    this._cameraAnim = {
      startTime: performance.now(),
      durationMs: 240,
      from: {
        alpha: this._camera.alpha,
        beta: this._camera.beta,
        radius: this._camera.radius,
        target: this._camera.target.clone(),
      },
      to: pose,
    };
  }

  public async loadCharacter(
    entry: CharacterCatalogEntry,
    assetBaseUrl = "/assets-store",
    onProgress?: (loaded: number, total: number) => void
  ): Promise<LoadedCharacterInfo | null> {
    if (this._disposed) return null;

    const adapter = this._adapters.find((candidate) =>
      candidate.supportedFormats.includes(entry.format)
    );
    if (!adapter) {
      throw new Error(`No character adapter supports format "${entry.format}"`);
    }

    const seq = ++this._loadSeq;
    const nextHandle = await adapter.load(
      this._scene,
      entry,
      assetBaseUrl,
      onProgress
    );

    if (this._disposed || seq !== this._loadSeq) {
      nextHandle.dispose();
      return null;
    }

    this._clearActiveCharacter();
    this._activeCharacter = nextHandle;

    for (const mesh of nextHandle.meshes) {
      this._shadowGenerator.addShadowCaster(mesh, false);
    }

    nextHandle.setWireframe(this._wireframe);
    nextHandle.setOutlinesEnabled(this._outlinesEnabled);

    const bounds = nextHandle.getBounds();
    this._shadowGround.position.y = bounds.min.y;
    this.setCameraPreset("full", false);

    return {
      entry: nextHandle.entry,
      stats: nextHandle.stats,
      boneNames: nextHandle.getBoneNames(),
      morphNames: nextHandle.getMorphNames(),
    };
  }

  public dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    this._loadSeq++;
    this._cameraAnim = null;

    this._resizeObserver.disconnect();
    this._scene.onBeforeRenderObservable.remove(this._renderObserver);
    this._scene.onPrePointerObservable.remove(this._pointerObserver);

    this._clearActiveCharacter();
    this._camera.detachControl();
    this._shadowGenerator.dispose();
    this._shadowMaterial.dispose(true, false);
    this._shadowGround.dispose(false, false);
    this._scene.dispose();
    this._engine.dispose();
  }

  private _clearActiveCharacter(): void {
    if (!this._activeCharacter) return;
    for (const mesh of this._activeCharacter.meshes) {
      this._shadowGenerator.removeShadowCaster(mesh, false);
    }
    this._activeCharacter.dispose();
    this._activeCharacter = null;
  }

  private _computeCameraPose(preset: CameraPreset): CameraPose {
    if (!this._activeCharacter) {
      return {
        alpha: -Math.PI / 2,
        beta: Math.PI * 0.47,
        radius: 26,
        target: new Vector3(0, 9, 0),
      };
    }

    const { min, center, height } = this._activeCharacter.getBounds();

    if (preset === "face") {
      return {
        alpha: -Math.PI / 2,
        beta: Math.PI * 0.49,
        radius: Math.max(3.2, height * 0.34),
        target: new Vector3(center.x, min.y + height * 0.88, center.z),
      };
    }

    if (preset === "upper") {
      return {
        alpha: -Math.PI / 2,
        beta: Math.PI * 0.48,
        radius: Math.max(6, height * 0.72),
        target: new Vector3(center.x, min.y + height * 0.72, center.z),
      };
    }

    return {
      alpha: -Math.PI / 2,
      beta: Math.PI * 0.47,
      radius: Math.max(12, height * 1.48),
      target: new Vector3(center.x, min.y + height * 0.52, center.z),
    };
  }

  private _applyCameraPose(pose: CameraPose): void {
    this._cameraAnim = null;
    this._camera.alpha = pose.alpha;
    this._camera.beta = pose.beta;
    this._camera.radius = pose.radius;
    this._camera.setTarget(pose.target);
  }

  private _tickCameraAnimation(): void {
    const anim = this._cameraAnim;
    if (!anim) return;

    const elapsed = performance.now() - anim.startTime;
    const t = easeOutCubic(elapsed / anim.durationMs);

    this._camera.alpha = anim.from.alpha + (anim.to.alpha - anim.from.alpha) * t;
    this._camera.beta = anim.from.beta + (anim.to.beta - anim.from.beta) * t;
    this._camera.radius =
      anim.from.radius + (anim.to.radius - anim.from.radius) * t;
    this._camera.setTarget(
      Vector3.Lerp(anim.from.target, anim.to.target, t)
    );

    if (elapsed >= anim.durationMs) {
      this._cameraAnim = null;
    }
  }
}
