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
import type { MmdAnimation } from "babylon-mmd/esm/Loader/Animation/mmdAnimation";
import { BvmdLoader } from "babylon-mmd/esm/Loader/Optimized/bvmdLoader";
import { VmdLoader } from "babylon-mmd/esm/Loader/vmdLoader";
import "babylon-mmd/esm/Runtime/Animation/mmdRuntimeModelAnimation";
import type { MmdModel } from "babylon-mmd/esm/Runtime/mmdModel";
import { MmdRuntime } from "babylon-mmd/esm/Runtime/mmdRuntime";
import type { MmdRuntimeAnimationHandle } from "babylon-mmd/esm/Runtime/mmdRuntimeAnimationHandle";
import "babylon-mmd/esm/Runtime/Optimized/Animation/mmdWasmRuntimeModelAnimation";
import { MmdWasmAnimation } from "babylon-mmd/esm/Runtime/Optimized/Animation/mmdWasmAnimation";
import { MmdWasmInstanceTypeSPR } from "babylon-mmd/esm/Runtime/Optimized/InstanceType/singlePhysicsRelease";
import sprWasmUrl from "babylon-mmd/esm/Runtime/Optimized/wasm/spr/index_bg.wasm?url";
import { GetMmdWasmInstance, type IMmdWasmInstance, type IMmdWasmInstanceType } from "babylon-mmd/esm/Runtime/Optimized/mmdWasmInstance";
import type { MmdWasmModel } from "babylon-mmd/esm/Runtime/Optimized/mmdWasmModel";
import { MmdWasmRuntime } from "babylon-mmd/esm/Runtime/Optimized/mmdWasmRuntime";
import { MotionType } from "babylon-mmd/esm/Runtime/Optimized/Physics/Bind/motionType";
import { PhysicsStaticPlaneShape } from "babylon-mmd/esm/Runtime/Optimized/Physics/Bind/physicsShape";
import { RigidBody } from "babylon-mmd/esm/Runtime/Optimized/Physics/Bind/rigidBody";
import { RigidBodyConstructionInfo } from "babylon-mmd/esm/Runtime/Optimized/Physics/Bind/rigidBodyConstructionInfo";
import { MmdWasmPhysics } from "babylon-mmd/esm/Runtime/Optimized/Physics/mmdWasmPhysics";
import { MmdWasmPhysicsRuntimeImpl } from "babylon-mmd/esm/Runtime/Optimized/Physics/mmdWasmPhysicsRuntimeImpl";

import type { CharacterCatalogEntry } from "../types/catalog";
import { resolvePresetMorphWeights } from "./expressions";
import { MmdCharacterAdapter, registerMmdEngineHooks } from "./mmdAdapter";
import { ProceduralIdleController } from "./proceduralIdle";
import type {
  BackdropMode,
  CameraPreset,
  CharacterAdapter,
  ExpressionPresetId,
  LoadedCharacterHandle,
  ModelStats,
  MotionPlaybackState,
} from "./types";
import {
  createSharedUniformState,
  DEFAULT_WUWA_SHADER_SETTINGS,
  updateSharedUniformState,
  type WuWaShaderSettings,
  type WuWaSharedUniformState,
} from "./wuwaToonPlugin";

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
 * lighting, backdrop transparency, MMD runtime/physics, procedural idle,
 * morphs/expressions, and VMD/BVMD motion playback.
 */
export class ViewerEngine {
  private readonly _engine: Engine;
  private readonly _scene: Scene;
  private readonly _camera: ArcRotateCamera;
  private readonly _dirLight: DirectionalLight;
  private readonly _shadowGenerator: ShadowGenerator;
  private readonly _shadowGround: Mesh;
  private readonly _shadowMaterial: ShadowOnlyMaterial;
  private readonly _adapters: CharacterAdapter[];
  private readonly _idleController = new ProceduralIdleController();
  private readonly _sharedShaderState: WuWaSharedUniformState;
  private readonly _resizeObserver: ResizeObserver;
  private readonly _renderObserver: Observer<Scene>;
  private readonly _pointerObserver: Observer<PointerInfoPre>;

  private _mmdRuntime: MmdRuntime | MmdWasmRuntime;
  private _wasmInstance: IMmdWasmInstance | null = null;
  private _physicsEnabled = false;
  private _mmdModel: MmdModel | MmdWasmModel | null = null;

  private _loadedAnimation: MmdAnimation | null = null;
  private _loadedAnimationName: string | null = null;
  private _activeAnimHandle: MmdRuntimeAnimationHandle | null = null;
  private _motionSpeed = 1.0;
  private _motionLoop = true;
  private _userPaused = false;
  private _lastMotionEmitMs = 0;
  private _onMotionStateChange: ((state: MotionPlaybackState) => void) | null = null;

  private _morphWeights = new Map<string, number>();

  private _activeCharacter: LoadedCharacterHandle | null = null;
  private _cameraAnim: CameraAnimation | null = null;
  private _loadSeq = 0;
  private _disposed = false;
  private _wireframe = false;
  private _outlinesEnabled = true;
  private _shaderSettings: WuWaShaderSettings = { ...DEFAULT_WUWA_SHADER_SETTINGS };
  private _lastFrameTimestampMs = performance.now();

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

    this._mmdRuntime = this._createMmdRuntime(false);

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
    this._dirLight = dirLight;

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

    this._sharedShaderState = createSharedUniformState(this._shaderSettings);
    this._syncLightFromSharedState();
    this._adapters = [
      new MmdCharacterAdapter(
        this._sharedShaderState,
        () => this._shaderSettings.mode
      ),
    ];

    this.setBackdrop("dark");

    this._renderObserver = this._scene.onBeforeRenderObservable.add(() => {
      const now = performance.now();
      const dtSeconds = (now - this._lastFrameTimestampMs) / 1000;
      this._lastFrameTimestampMs = now;

      this._tickCameraAnimation();

      const blinkMorph = this._idleController.getBlinkMorphName();
      const manualBlink =
        blinkMorph !== null && this._morphWeights.has(blinkMorph)
          ? (this._morphWeights.get(blinkMorph) ?? null)
          : null;
      this._idleController.update(
        dtSeconds,
        this._loadedAnimation !== null,
        manualBlink
      );

      this._handleMotionLoopAndUiTick(now);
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

  public setMotionStateListener(
    listener: ((state: MotionPlaybackState) => void) | null
  ): void {
    this._onMotionStateChange = listener;
    this._emitMotionState(true);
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

  public setShaderSettings(settings: WuWaShaderSettings): void {
    this._shaderSettings = { ...settings };
    updateSharedUniformState(this._sharedShaderState, this._shaderSettings);
    this._syncLightFromSharedState();
    this._activeCharacter?.setShaderMode(this._shaderSettings.mode);
    this._activeCharacter?.setOutlineWidthScale(this._shaderSettings.outlineWidth);
  }

  private _syncLightFromSharedState(): void {
    const dir = this._sharedShaderState.lightDir;
    this._dirLight.direction.copyFromFloats(-dir.x, -dir.y, -dir.z);
    this._dirLight.position.copyFromFloats(
      dir.x * 24,
      Math.max(4, dir.y * 24 + 8),
      dir.z * 24
    );
  }

  public setProceduralIdleEnabled(enabled: boolean): void {
    this._idleController.setEnabled(enabled);
  }

  public async setPhysicsEnabled(enabled: boolean): Promise<void> {
    if (this._disposed || this._physicsEnabled === enabled) return;

    if (enabled && !this._wasmInstance) {
      const baseType = new MmdWasmInstanceTypeSPR();
      const instanceType: IMmdWasmInstanceType = {
        getWasmInstanceInner() {
          const inner = baseType.getWasmInstanceInner();
          return {
            ...inner,
            default: (moduleOrPath?: Parameters<typeof inner.default>[0]) =>
              inner.default(moduleOrPath ?? sprWasmUrl),
          } as typeof inner;
        },
      };
      this._wasmInstance = await GetMmdWasmInstance(instanceType);
      if (this._disposed) return;
    }

    const prevFrame = this._mmdRuntime.currentFrameTime;
    const wasPlaying =
      this._loadedAnimation !== null &&
      this._mmdRuntime.isAnimationPlaying &&
      !this._userPaused;

    this._detachMmdModel();
    this._mmdRuntime.dispose(this._scene);

    this._physicsEnabled = enabled;
    this._mmdRuntime = this._createMmdRuntime(enabled);
    this._attachActiveMmdModel();

    if (this._loadedAnimation && this._mmdModel) {
      this._bindAnimationToModel(this._loadedAnimation);
      await this._mmdRuntime.seekAnimation(prevFrame, true);
      if (wasPlaying) {
        await this._mmdRuntime.playAnimation();
      }
    }
    this._emitMotionState(true);
  }

  public async loadMotionFiles(files: File[]): Promise<void> {
    if (this._disposed || files.length === 0) return;

    const bvmdFile = files.find((f) => f.name.toLowerCase().endsWith(".bvmd"));
    const vmdFiles = files.filter((f) => f.name.toLowerCase().endsWith(".vmd"));

    let animation: MmdAnimation;
    let displayName: string;

    if (bvmdFile) {
      const loader = new BvmdLoader(this._scene);
      animation = await loader.loadAsync(bvmdFile.name, bvmdFile);
      displayName = bvmdFile.name.replace(/\.bvmd$/i, "");
    } else if (vmdFiles.length > 0) {
      const loader = new VmdLoader(this._scene);
      const buffers = await Promise.all(vmdFiles.map((f) => f.arrayBuffer()));
      displayName = vmdFiles.map((f) => f.name.replace(/\.vmd$/i, "")).join(" + ");
      animation = await loader.loadFromBufferAsync(
        displayName,
        buffers.length === 1 ? buffers[0] : buffers
      );
    } else {
      throw new Error("Unsupported motion file. Please use .vmd or .bvmd.");
    }

    if (this._disposed) return;

    this._loadedAnimation = animation;
    this._loadedAnimationName = displayName;
    this._userPaused = false;

    if (this._mmdModel) {
      this._bindAnimationToModel(animation);
      await this._mmdRuntime.seekAnimation(0, true);
      await this._mmdRuntime.playAnimation();
    }

    this._emitMotionState(true);
  }

  public async togglePlayPause(): Promise<void> {
    if (!this._loadedAnimation) return;
    if (this._mmdRuntime.isAnimationPlaying) {
      this._userPaused = true;
      this._mmdRuntime.pauseAnimation();
    } else {
      this._userPaused = false;
      if (
        this._mmdRuntime.animationFrameTimeDuration > 0 &&
        this._mmdRuntime.currentFrameTime >=
          this._mmdRuntime.animationFrameTimeDuration - 0.05
      ) {
        await this._mmdRuntime.seekAnimation(0, true);
      }
      await this._mmdRuntime.playAnimation();
    }
    this._emitMotionState(true);
  }

  public async seekMotion(timeSeconds: number): Promise<void> {
    if (!this._loadedAnimation) return;
    const frameTime = Math.max(0, timeSeconds * 30);
    await this._mmdRuntime.seekAnimation(frameTime, true);
    this._emitMotionState(true);
  }

  public setMotionSpeed(speed: number): void {
    this._motionSpeed = Math.max(0.1, Math.min(3.0, speed));
    this._mmdRuntime.timeScale = this._motionSpeed;
    this._emitMotionState(true);
  }

  public setMotionLoop(loop: boolean): void {
    this._motionLoop = loop;
    this._emitMotionState(true);
  }

  public clearMotion(): void {
    this._mmdRuntime.pauseAnimation();
    this._userPaused = false;
    if (this._mmdModel && this._activeAnimHandle !== null) {
      this._mmdModel.setRuntimeAnimation(null);
      this._mmdModel.destroyRuntimeAnimation(this._activeAnimHandle);
    }
    this._activeAnimHandle = null;
    this._loadedAnimation = null;
    this._loadedAnimationName = null;
    this._emitMotionState(true);
  }

  public setMorphWeight(morphName: string, weight: number): void {
    const clamped = Math.max(0, Math.min(1, weight));
    if (clamped === 0) {
      this._morphWeights.delete(morphName);
    } else {
      this._morphWeights.set(morphName, clamped);
    }
    this._mmdModel?.morph.setMorphWeight(morphName, clamped);
  }

  public resetMorphs(): void {
    this._morphWeights.clear();
    this._mmdModel?.morph.resetMorphWeights();
  }

  public applyExpressionPreset(presetId: ExpressionPresetId): Record<string, number> {
    this.resetMorphs();
    if (!this._activeCharacter || presetId === "neutral") {
      return {};
    }
    const resolved = resolvePresetMorphWeights(
      presetId,
      this._activeCharacter.getMorphNames()
    );
    for (const [name, weight] of Object.entries(resolved)) {
      this.setMorphWeight(name, weight);
    }
    return resolved;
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
    this._morphWeights.clear();

    for (const mesh of nextHandle.meshes) {
      this._shadowGenerator.addShadowCaster(mesh, false);
    }

    nextHandle.setWireframe(this._wireframe);
    nextHandle.setOutlinesEnabled(this._outlinesEnabled);
    nextHandle.setShaderMode(this._shaderSettings.mode);
    nextHandle.setOutlineWidthScale(this._shaderSettings.outlineWidth);

    this._attachActiveMmdModel();

    if (this._loadedAnimation && this._mmdModel) {
      this._bindAnimationToModel(this._loadedAnimation);
      await this._mmdRuntime.seekAnimation(0, true);
      if (!this._userPaused) {
        await this._mmdRuntime.playAnimation();
      }
    }

    const bounds = nextHandle.getBounds();
    this._shadowGround.position.y = bounds.min.y;
    this.setCameraPreset("full", false);
    this._emitMotionState(true);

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
    this._mmdRuntime.dispose(this._scene);
    this._camera.detachControl();
    this._shadowGenerator.dispose();
    this._shadowMaterial.dispose(true, false);
    this._shadowGround.dispose(false, false);
    this._scene.dispose();
    this._engine.dispose();
  }

  private _createMmdRuntime(physicsEnabled: boolean): MmdRuntime | MmdWasmRuntime {
    let runtime: MmdRuntime | MmdWasmRuntime;
    if (physicsEnabled && this._wasmInstance) {
      runtime = new MmdWasmRuntime(
        this._wasmInstance,
        this._scene,
        new MmdWasmPhysics(this._scene)
      );
      const physicsRuntime = runtime.physics?.getImpl(MmdWasmPhysicsRuntimeImpl);
      if (physicsRuntime) {
        const info = new RigidBodyConstructionInfo(runtime.wasmInstance);
        info.motionType = MotionType.Static;
        info.shape = new PhysicsStaticPlaneShape(
          physicsRuntime,
          new Vector3(0, 1, 0),
          0
        );
        const groundBody = new RigidBody(physicsRuntime, info);
        physicsRuntime.addRigidBodyToGlobal(groundBody);
      }
    } else {
      runtime = new MmdRuntime(this._scene);
    }

    runtime.timeScale = this._motionSpeed;
    runtime.register(this._scene);
    return runtime;
  }

  private _attachActiveMmdModel(): void {
    if (!this._activeCharacter) return;
    const mmdMesh = this._activeCharacter.getMmdMesh();
    if (!mmdMesh || !mmdMesh.metadata?.skeleton) {
      this._idleController.attach(null, []);
      return;
    }

    const model = this._mmdRuntime.createMmdModel(mmdMesh, {
      trimMetadata: false,
      buildPhysics: this._physicsEnabled,
    });
    this._mmdModel = model;

    for (const [name, weight] of this._morphWeights) {
      model.morph.setMorphWeight(name, weight);
    }

    this._idleController.attach(model, this._activeCharacter.getMorphNames());
  }

  private _detachMmdModel(): void {
    this._idleController.attach(null, []);
    if (this._mmdModel) {
      if (this._activeAnimHandle !== null) {
        this._mmdModel.setRuntimeAnimation(null);
        this._mmdModel.destroyRuntimeAnimation(this._activeAnimHandle);
        this._activeAnimHandle = null;
      }
      if (this._mmdRuntime instanceof MmdWasmRuntime) {
        this._mmdRuntime.destroyMmdModel(this._mmdModel as MmdWasmModel);
      } else {
        this._mmdRuntime.destroyMmdModel(this._mmdModel as MmdModel);
      }
      this._mmdModel = null;
    }
  }

  private _bindAnimationToModel(animation: MmdAnimation): void {
    if (!this._mmdModel) return;
    if (this._activeAnimHandle !== null) {
      this._mmdModel.setRuntimeAnimation(null);
      this._mmdModel.destroyRuntimeAnimation(this._activeAnimHandle);
      this._activeAnimHandle = null;
    }

    const bindable =
      this._physicsEnabled && this._wasmInstance
        ? new MmdWasmAnimation(animation, this._wasmInstance, this._scene)
        : animation;
    const handle = this._mmdModel.createRuntimeAnimation(bindable);
    this._mmdModel.setRuntimeAnimation(handle);
    this._activeAnimHandle = handle;
  }

  private _handleMotionLoopAndUiTick(nowMs: number): void {
    if (!this._loadedAnimation) return;

    const durationFrames = this._mmdRuntime.animationFrameTimeDuration;
    if (
      this._motionLoop &&
      !this._userPaused &&
      durationFrames > 0 &&
      !this._mmdRuntime.isAnimationPlaying &&
      this._mmdRuntime.currentFrameTime >= durationFrames - 0.05
    ) {
      void this._mmdRuntime.seekAnimation(0, true).then(() => {
        if (!this._disposed && !this._userPaused && this._loadedAnimation) {
          return this._mmdRuntime.playAnimation();
        }
        return undefined;
      });
    }

    if (nowMs - this._lastMotionEmitMs >= 66) {
      this._emitMotionState(false, nowMs);
    }
  }

  private _emitMotionState(force: boolean, nowMs = performance.now()): void {
    if (!this._onMotionStateChange) return;
    if (!force && nowMs - this._lastMotionEmitMs < 66) return;
    this._lastMotionEmitMs = nowMs;

    this._onMotionStateChange({
      hasMotion: this._loadedAnimation !== null,
      name: this._loadedAnimationName,
      isPlaying: this._loadedAnimation !== null && this._mmdRuntime.isAnimationPlaying,
      currentTime: this._mmdRuntime.currentTime,
      duration: this._mmdRuntime.animationDuration,
      speed: this._motionSpeed,
      loop: this._motionLoop,
    });
  }

  private _clearActiveCharacter(): void {
    this._detachMmdModel();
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
