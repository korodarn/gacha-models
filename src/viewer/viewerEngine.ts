import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera";
import "@babylonjs/core/Culling/ray";
import "@babylonjs/core/Engines/AbstractEngine/abstractEngine.renderPass";
import { Engine } from "@babylonjs/core/Engines/engine";
import { PointerEventTypes, type PointerInfoPre } from "@babylonjs/core/Events/pointerEvents";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { LoadAssetContainerAsync } from "@babylonjs/core/Loading/sceneLoader";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator";
import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent";
import { ImageProcessingConfiguration } from "@babylonjs/core/Materials/imageProcessingConfiguration";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { Plane } from "@babylonjs/core/Maths/math.plane";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { CreateDisc } from "@babylonjs/core/Meshes/Builders/discBuilder";
import { CreateGround } from "@babylonjs/core/Meshes/Builders/groundBuilder";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { Observer } from "@babylonjs/core/Misc/observable";
import { DefaultRenderingPipeline } from "@babylonjs/core/PostProcesses/RenderPipeline/Pipelines/defaultRenderingPipeline";
import type { RenderingGroupInfo } from "@babylonjs/core/Rendering/renderingManager";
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

import type { RigDiagnosticsResult } from "../../packages/mcp-server/src/protocol";
import type { CharacterCatalogEntry } from "../types/catalog";
import { AnimationStateMachine, type ReactionKind } from "./animationStateMachine";
import { findNamedBone } from "./boneMatcher";
import { EXPRESSION_PRESETS, resolvePresetMorphWeights } from "./expressions";
import { HitboxManager } from "./hitboxManager";
import type { LipSyncSnapshot, SpeakingInput } from "./lipSyncController";
import { LookAtController } from "./lookAtController";
import { GltfCharacterAdapter } from "./gltfAdapter";
import { retargetGltfClipToMmdAnimation } from "./gltfRetargeter";
import { MmdCharacterAdapter, registerMmdEngineHooks } from "./mmdAdapter";
import { ProceduralIdleController } from "./proceduralIdle";
import type {
  BackdropMode,
  BodyPartId,
  CameraPreset,
  CharacterAdapter,
  CharacterRigBone,
  CharacterRigModel,
  CompanionStateSnapshot,
  ExpressionPresetId,
  InteractionEvent,
  InteractionEventType,
  LoadedCharacterHandle,
  ModelStats,
  MotionPlaybackState,
  StandingPoseId,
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

export interface CameraStateSnapshot {
  alpha: number;
  beta: number;
  radius: number;
  target: { x: number; y: number; z: number };
}

export interface CharacterTransformSnapshot {
  position: { x: number; y: number; z: number };
  normalizedPosition: { x: number; y: number } | null;
  rotationDeg: { x: number; y: number; z: number };
  scale: number;
  screenRect: { x: number; y: number; width: number; height: number } | null;
}

export interface CapturedFrameResult {
  dataBase64: string;
  mimeType: string;
  width: number;
  height: number;
}

function easeOutCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - clamped, 3);
}

function createContactShadowTexture(scene: Scene): DynamicTexture {
  const size = 256;
  const tex = new DynamicTexture("contactShadowTex", size, scene, true);
  const ctx = tex.getContext();
  const half = size / 2;
  ctx.clearRect(0, 0, size, size);
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, "rgba(8, 12, 22, 0.92)");
  grad.addColorStop(0.32, "rgba(8, 12, 22, 0.62)");
  grad.addColorStop(0.68, "rgba(8, 12, 22, 0.18)");
  grad.addColorStop(1.0, "rgba(8, 12, 22, 0.0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  tex.hasAlpha = true;
  tex.update(false);
  return tex;
}

const HEAD_BONE_CANDIDATES = ["頭", "head", "Head", "Bip001_Head", "face_Head"] as const;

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
  private readonly _contactShadowDisc: Mesh;
  private readonly _contactShadowMat: StandardMaterial;
  private readonly _contactShadowTex: DynamicTexture;
  private readonly _pipeline: DefaultRenderingPipeline;
  private readonly _eyeThroughHairPassId: number;
  private readonly _canvas: HTMLCanvasElement;
  private readonly _adapters: CharacterAdapter[];
  private readonly _idleController = new ProceduralIdleController();
  private readonly _lookAtController = new LookAtController();
  private readonly _stateMachine: AnimationStateMachine;
  private readonly _hitboxManager: HitboxManager;
  private readonly _sharedShaderState: WuWaSharedUniformState;
  private readonly _resizeObserver: ResizeObserver;
  private readonly _beforeAnimObserver: Observer<Scene>;
  private readonly _renderObserver: Observer<Scene>;
  private readonly _afterGroupObserver: Observer<RenderingGroupInfo>;
  private readonly _pointerObserver: Observer<PointerInfoPre>;

  private readonly _tmpHeadBoneMat = new Matrix();
  private readonly _tmpHeadWorldMat = new Matrix();
  private readonly _tmpHeadOrigin = new Vector3();

  private _mmdRuntime: MmdRuntime | MmdWasmRuntime;
  private _wasmInstance: IMmdWasmInstance | null = null;
  private _physicsEnabled = false;
  private _mmdModel: MmdModel | MmdWasmModel | null = null;
  private _headBone: CharacterRigBone | null = null;
  private _characterHeight = 16;

  private _loadedAnimation: MmdAnimation | null = null;
  private _loadedAnimationName: string | null = null;
  private _activeAnimHandle: MmdRuntimeAnimationHandle | null = null;
  private _motionSpeed = 1.0;
  private _motionLoop = true;
  private _userPaused = false;
  private _lastMotionEmitMs = 0;
  private _onMotionStateChange: ((state: MotionPlaybackState) => void) | null = null;

  private _morphWeights = new Map<string, number>();
  private _activeExpressionPreset = "neutral";
  private _onExpressionChange:
    | ((preset: string, morphValues: Record<string, number>) => void)
    | null = null;

  private _activeCharacter: LoadedCharacterHandle | null = null;
  private _cameraLocked = false;
  private _bustFramingOverride: { radiusScale?: number; targetY?: number } | null = null;
  private _cameraAnim: CameraAnimation | null = null;
  private _loadSeq = 0;
  private _disposed = false;
  private _wireframe = false;
  private _outlinesEnabled = true;
  private _characterScale = 1.0;
  private _shaderSettings: WuWaShaderSettings = { ...DEFAULT_WUWA_SHADER_SETTINGS };
  private _lastAnimTimestampMs = performance.now();
  private readonly _onCanvasPointerLeave = (): void => {
    this._lookAtController.clearPointer();
    this._hoveredPart = null;
    this._lastCtrlScalePos = null;
    this._canvas.style.cursor = "default";
  };
  private readonly _onWindowKeyUp = (e: KeyboardEvent): void => {
    if (e.key === "Control") {
      this._lastCtrlScalePos = null;
      this._canvas.style.cursor =
        this._hoveredPart === "torso"
          ? "grab"
          : this._hoveredPart !== null
            ? "pointer"
            : "default";
    }
  };
  private readonly _onWindowBlur = (): void => {
    this._lastCtrlScalePos = null;
  };
  private readonly _onCanvasContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  // M5 Companion interaction & state tracking
  private _eventSeq = 0;
  private _hoveredPart: BodyPartId | null = null;
  private _pointerDownInfo: {
    x: number;
    y: number;
    timeMs: number;
    part: BodyPartId | null;
    worldPoint: Vector3 | null;
    shiftKey: boolean;
  } | null = null;
  private _isDraggingCharacter = false;
  private _dragPlane: Plane | null = null;
  private _dragOffset = new Vector3();
  private _dragPart: BodyPartId | null = null;
  private _cameraAttached = true;
  private _lastCtrlScalePos: { x: number; y: number } | null = null;
  private _onCharacterScaleChange: ((scale: number) => void) | null = null;
  private _onCharacterRotationChange:
    | ((rot: { x: number; y: number; z: number }) => void)
    | null = null;
  private _isRightRotating = false;
  private _rightRotatePivot = new Vector3();
  private _lastRightRotatePos = { x: 0, y: 0 };

  // Petting gesture detection (back-and-forth movement over head/hair)
  private _lastPetCheckX = 0;
  private _lastPetDirX = 0;
  private _petAccumTravel = 0;
  private _lastPetEmitMs = 0;

  private _lastCompanionEmitMs = 0;
  private _lastCompanionSig = "";
  private _onCompanionStateChange:
    | ((snapshot: CompanionStateSnapshot) => void)
    | null = null;
  private _onInteraction: ((event: InteractionEvent) => void) | null = null;

  public constructor(canvas: HTMLCanvasElement) {
    this._canvas = canvas;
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

    // Soft radial contact shadow disc that grounds feet cleanly on any backdrop (including transparent overlay).
    this._contactShadowTex = createContactShadowTexture(this._scene);
    this._contactShadowMat = new StandardMaterial("contactShadowMat", this._scene);
    this._contactShadowMat.disableLighting = true;
    this._contactShadowMat.diffuseTexture = this._contactShadowTex;
    this._contactShadowMat.useAlphaFromDiffuseTexture = true;
    this._contactShadowMat.emissiveColor = new Color3(0, 0, 0);
    this._contactShadowMat.diffuseColor = new Color3(0, 0, 0);
    this._contactShadowMat.backFaceCulling = false;
    this._contactShadowMat.disableDepthWrite = true;
    this._contactShadowMat.alpha = this._shaderSettings.contactShadowAlpha;

    this._contactShadowDisc = CreateDisc(
      "contactShadowDisc",
      { radius: 1, tessellation: 48 },
      this._scene
    );
    this._contactShadowDisc.rotation.x = Math.PI / 2;
    this._contactShadowDisc.position.y = 0.015;
    this._contactShadowDisc.scaling.set(3.6, 3.6, 1);
    this._contactShadowDisc.isPickable = false;
    this._contactShadowDisc.material = this._contactShadowMat;

    // M4 Post-Processing: ACES tone mapping, subtle bloom, FXAA (alpha-safe for transparent overlay).
    // Use samples = 1 (FXAA handles antialiasing) to avoid WebGL2 MSAA alpha-resolve dithering on Linux.
    // hdr = true ensures StandardMaterial/MmdStandardMaterial outputs linear color to ImageProcessingPostProcess,
    // which applies ACES tone mapping and converts back to sRGB (fromLinearSpace = true).
    this._pipeline = new DefaultRenderingPipeline(
      "wuwaStudioPipeline",
      true,
      this._scene,
      [this._camera]
    );
    this._pipeline.samples = 1;
    this._pipeline.bloomThreshold = 0.85;
    this._pipeline.bloomKernel = 48;
    this._pipeline.bloomScale = 0.5;
    this._pipeline.imageProcessingEnabled = true;
    this._pipeline.imageProcessing.fromLinearSpace = true;
    this._pipeline.imageProcessing.ditheringEnabled = false;
    this._pipeline.imageProcessing.toneMappingType =
      ImageProcessingConfiguration.TONEMAPPING_ACES;
    this._syncPostProcessingFromSettings();

    this._eyeThroughHairPassId = this._engine.createRenderPassId(
      "wuwaEyeThroughHair"
    );

    this._sharedShaderState = createSharedUniformState(this._shaderSettings);
    this._syncLightFromSharedState();
    this._adapters = [
      new MmdCharacterAdapter(
        this._sharedShaderState,
        () => this._shaderSettings.mode,
        () => this._shaderSettings.eyeThroughHairAlpha
      ),
      new GltfCharacterAdapter(
        this._sharedShaderState,
        () => this._shaderSettings.mode
      ),
    ];

    this._stateMachine = new AnimationStateMachine(
      this._idleController,
      this._lookAtController
    );
    this._hitboxManager = new HitboxManager(this._scene);

    this.setBackdrop("dark");

    // Run procedural idle, look-at, and reaction state machine BEFORE MmdRuntime.beforePhysics().
    this._beforeAnimObserver = this._scene.onBeforeAnimationsObservable.add(
      () => {
        const now = performance.now();
        const dtSeconds = (now - this._lastAnimTimestampMs) / 1000;
        this._lastAnimTimestampMs = now;

        this._stateMachine.update(
          dtSeconds,
          this._scene,
          this._camera,
          this._hasCustomMotion(),
          this._morphWeights
        );
      },
      undefined,
      true
    )!;

    this._renderObserver = this._scene.onBeforeRenderObservable.add(() => {
      const now = performance.now();

      this._tickCameraAnimation();
      this._hitboxManager.updateTransforms();
      this._syncHeadBoneUniforms();
      this._handleMotionLoopAndUiTick(now);
      this._emitCompanionState(false, now);
    })!;

    this._afterGroupObserver = this._scene.onAfterRenderingGroupObservable.add(
      (info) => {
        if (info.renderingGroupId === 0) {
          this._activeCharacter?.renderEyeThroughHairPass(
            this._eyeThroughHairPassId
          );
        }
      }
    )!;

    this._pointerObserver = this._scene.onPrePointerObservable.add((info) => {
      this._handlePointerEvent(info);
    })!;
    canvas.addEventListener("pointerleave", this._onCanvasPointerLeave);
    canvas.addEventListener("contextmenu", this._onCanvasContextMenu);
    window.addEventListener("keyup", this._onWindowKeyUp);
    window.addEventListener("blur", this._onWindowBlur);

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

  public setCompanionStateListener(
    listener: ((snapshot: CompanionStateSnapshot) => void) | null
  ): void {
    this._onCompanionStateChange = listener;
    this._emitCompanionState(true);
  }

  public setInteractionListener(
    listener: ((event: InteractionEvent) => void) | null
  ): void {
    this._onInteraction = listener;
  }

  public setCharacterScaleListener(
    listener: ((scale: number) => void) | null
  ): void {
    this._onCharacterScaleChange = listener;
  }

  public setCharacterRotationListener(
    listener: ((rot: { x: number; y: number; z: number }) => void) | null
  ): void {
    this._onCharacterRotationChange = listener;
  }

  public setExpressionChangeListener(
    listener: ((preset: string, morphValues: Record<string, number>) => void) | null
  ): void {
    this._onExpressionChange = listener;
  }

  public setLookAtEnabled(enabled: boolean): void {
    this._lookAtController.setEnabled(enabled);
    this._emitCompanionState(true);
  }

  public setLookAtWeights(headWeight: number, eyeWeight: number): void {
    this._lookAtController.setWeights(headWeight, eyeWeight);
    this._emitCompanionState(true);
  }

  public setHitboxesVisible(visible: boolean): void {
    this._hitboxManager.setDebugVisible(visible);
    this._emitCompanionState(true);
  }

  public setSpeakingSimulated(enabled: boolean): void {
    this._stateMachine.setSpeakingSimulated(enabled);
    this._emitCompanionState(true);
  }

  public setSpeakingState(input: SpeakingInput): LipSyncSnapshot {
    const snapshot = this._stateMachine.setSpeakingState(input);
    this._emitCompanionState(true);
    return snapshot;
  }

  public getLipSyncSnapshot(): LipSyncSnapshot {
    return this._stateMachine.getLipSyncSnapshot();
  }

  public triggerPartReaction(part: BodyPartId, isPet = false): void {
    this._stateMachine.triggerPartReaction(part, isPet);
    this._emitCompanionState(true);
  }

  public setStandingPose(pose: StandingPoseId): void {
    this._stateMachine.setStandingPose(pose);
    this._emitCompanionState(true);
  }

  public resetCharacterPosition(): void {
    if (!this._activeCharacter) return;
    this._activeCharacter.rootNode.position.set(0, 0, 0);
    this._activeCharacter.rootNode.rotation.set(0, 0, 0);
    this._activeCharacter.rootNode.rotationQuaternion = Quaternion.Identity();
    this._syncGroundAndShadowToCharacter();
    this._onCharacterRotationChange?.({ x: 0, y: 0, z: 0 });
  }

  public resetCharacterRotation(): void {
    if (!this._activeCharacter) return;
    this._activeCharacter.rootNode.rotation.set(0, 0, 0);
    this._activeCharacter.rootNode.rotationQuaternion = Quaternion.Identity();
    this._syncGroundAndShadowToCharacter();
    this._onCharacterRotationChange?.({ x: 0, y: 0, z: 0 });
  }

  public getCharacterRotationDeg(): { x: number; y: number; z: number } {
    if (!this._activeCharacter) return { x: 0, y: 0, z: 0 };
    const q = this._activeCharacter.rootNode.rotationQuaternion;
    if (!q) {
      const r = this._activeCharacter.rootNode.rotation;
      const radToDeg = 180 / Math.PI;
      return {
        x: Math.round(r.x * radToDeg),
        y: Math.round(r.y * radToDeg),
        z: Math.round(r.z * radToDeg),
      };
    }
    const euler = q.toEulerAngles();
    const radToDeg = 180 / Math.PI;
    return {
      x: Math.round(euler.x * radToDeg),
      y: Math.round(euler.y * radToDeg),
      z: Math.round(euler.z * radToDeg),
    };
  }

  public setCharacterRotationDeg(xDeg: number, yDeg: number, zDeg: number): void {
    if (!this._activeCharacter) return;
    const degToRad = Math.PI / 180;
    this._activeCharacter.rootNode.rotationQuaternion =
      Quaternion.FromEulerAngles(
        xDeg * degToRad,
        yDeg * degToRad,
        zDeg * degToRad
      );
    this._syncGroundAndShadowToCharacter();
  }

  public setCharacterScale(scale: number): void {
    const clamped = Math.max(0.35, Math.min(2.5, scale));
    this._characterScale = clamped;
    if (!this._activeCharacter) return;
    this._activeCharacter.rootNode.scaling.set(clamped, clamped, clamped);
    this._syncGroundAndShadowToCharacter();
  }

  public moveCharacter(
    x: number,
    y: number,
    scale?: number,
    coordinateSpace: "normalized" | "pixels" | "world" = "normalized"
  ): CharacterTransformSnapshot {
    if (!this._activeCharacter) {
      throw new Error("No character is currently loaded.");
    }

    if (scale !== undefined && Number.isFinite(scale)) {
      this.setCharacterScale(scale);
      this._onCharacterScaleChange?.(this._characterScale);
    }

    const root = this._activeCharacter.rootNode;
    if (coordinateSpace === "world") {
      root.position.set(x, y, root.position.z);
    } else {
      root.computeWorldMatrix(true);
      const bounds = this._activeCharacter.getBounds();
      const centerOffset = bounds.center.subtract(root.position);
      const cssW = this._canvas.clientWidth || this._engine.getRenderWidth() || 1280;
      const cssH =
        this._canvas.clientHeight || this._engine.getRenderHeight() || 800;
      const pointerX =
        coordinateSpace === "pixels" ? x : Math.max(0, Math.min(1, x)) * cssW;
      const pointerY =
        coordinateSpace === "pixels" ? y : Math.max(0, Math.min(1, y)) * cssH;
      const camForward = this._camera.getForwardRay(1).direction.normalize();
      const plane = Plane.FromPositionAndNormal(this._camera.target, camForward);
      const hitPt = this._projectPointerToDragPlane(pointerX, pointerY, plane);
      if (hitPt) {
        root.position.copyFrom(hitPt).subtractInPlace(centerOffset);
      }
    }

    root.computeWorldMatrix(true);
    this._syncGroundAndShadowToCharacter();
    this._hitboxManager.updateTransforms();
    this._syncHeadBoneUniforms();

    return this.getCharacterTransform()!;
  }

  public getCharacterTransform(): CharacterTransformSnapshot | null {
    if (!this._activeCharacter) return null;
    const root = this._activeCharacter.rootNode;
    root.computeWorldMatrix(true);

    const euler = root.rotationQuaternion
      ? root.rotationQuaternion.toEulerAngles()
      : root.rotation;
    const radToDeg = 180 / Math.PI;

    let normalizedPosition: { x: number; y: number } | null = null;
    const renderWidth = this._engine.getRenderWidth();
    const renderHeight = this._engine.getRenderHeight();
    if (renderWidth > 0 && renderHeight > 0) {
      const bounds = this._activeCharacter.getBounds();
      const viewport = this._camera.viewport.toGlobal(renderWidth, renderHeight);
      const projected = Vector3.Project(
        bounds.center,
        Matrix.Identity(),
        this._scene.getTransformMatrix(),
        viewport
      );
      if (Number.isFinite(projected.x) && Number.isFinite(projected.y)) {
        normalizedPosition = {
          x: Number((projected.x / renderWidth).toFixed(4)),
          y: Number((projected.y / renderHeight).toFixed(4)),
        };
      }
    }

    return {
      position: {
        x: Number(root.position.x.toFixed(3)),
        y: Number(root.position.y.toFixed(3)),
        z: Number(root.position.z.toFixed(3)),
      },
      normalizedPosition,
      rotationDeg: {
        x: Math.round(euler.x * radToDeg),
        y: Math.round(euler.y * radToDeg),
        z: Math.round(euler.z * radToDeg),
      },
      scale: Number(this._characterScale.toFixed(3)),
      screenRect: this.getCharacterScreenRect(18),
    };
  }

  public getViewportDimensions(): { width: number; height: number } {
    return {
      width: this._canvas.clientWidth || this._engine.getRenderWidth() || 0,
      height: this._canvas.clientHeight || this._engine.getRenderHeight() || 0,
    };
  }

  public getCameraState(): CameraStateSnapshot {
    return {
      alpha: Number(this._camera.alpha.toFixed(4)),
      beta: Number(this._camera.beta.toFixed(4)),
      radius: Number(this._camera.radius.toFixed(3)),
      target: {
        x: Number(this._camera.target.x.toFixed(3)),
        y: Number(this._camera.target.y.toFixed(3)),
        z: Number(this._camera.target.z.toFixed(3)),
      },
    };
  }

  public getCompanionStateSnapshot(): CompanionStateSnapshot {
    return {
      animState: this._stateMachine.state,
      standingPose: this._stateMachine.standingPose,
      activeReaction: this._stateMachine.activeReaction,
      lookAtEnabled: this._lookAtController.enabled,
      lookAtHeadWeight: this._lookAtController.headWeight,
      lookAtEyeWeight: this._lookAtController.eyeWeight,
      hitboxesVisible: this._hitboxManager.debugVisible,
      hoveredPart: this._hoveredPart,
      isDraggingCharacter: this._isDraggingCharacter,
      speakingSimulated: this._stateMachine.speakingSimulated,
      lipSyncMode: this._stateMachine.getLipSyncSnapshot().mode,
    };
  }

  private _hasCustomMotion(): boolean {
    return (
      this._loadedAnimation !== null ||
      Boolean(this._activeCharacter?.hasCustomClipActive?.())
    );
  }

  public getMotionPlaybackState(): MotionPlaybackState {
    if (this._activeCharacter?.hasCustomClipActive?.()) {
      return this._activeCharacter.getClipPlaybackState!();
    }
    return {
      hasMotion: this._loadedAnimation !== null,
      name: this._loadedAnimationName,
      isPlaying:
        this._loadedAnimation !== null && this._mmdRuntime.isAnimationPlaying,
      currentTime: this._mmdRuntime.currentTime,
      duration: this._mmdRuntime.animationDuration,
      speed: this._motionSpeed,
      loop: this._motionLoop,
    };
  }

  public getExpressionState(): {
    activePreset: string;
    morphValues: Record<string, number>;
  } {
    return {
      activePreset: this._activeExpressionPreset,
      morphValues: Object.fromEntries(this._morphWeights),
    };
  }

  public getRigDiagnostics(): RigDiagnosticsResult {
    const ch = this._activeCharacter;
    if (!ch) {
      return {
        loaded: false,
        characterId: null,
        name: null,
        format: null,
        boneCount: 0,
        meshCount: 0,
        rootPosition: { x: 0, y: 0, z: 0 },
        rootRotationDeg: { x: 0, y: 0, z: 0 },
        scale: this._characterScale,
        bounds: null,
        headBoneName: null,
        headBoneWorldPos: null,
        hitboxes: { bound: [], missing: [] },
        meshes: [],
        sampleBoneNames: [],
      };
    }

    ch.rootNode.computeWorldMatrix(true);
    const rootWorld = ch.rootNode.getWorldMatrix();
    const rotDeg = this.getCharacterRotationDeg();
    const bounds = ch.getBounds();
    const rigModel = ch.getRigModel();
    const boneNames = ch.getBoneNames();

    let headBoneName: string | null = null;
    let headBoneWorldPos: { x: number; y: number; z: number } | null = null;
    if (rigModel) {
      const headBone = findNamedBone(rigModel.runtimeBones, [
        "頭",
        "head",
        "Head",
        "Bip001_Head",
        "Bip001 Head",
        "face_Head",
        "head_01",
      ]);
      if (headBone) {
        headBoneName = headBone.name;
        const boneMat = new Matrix();
        const worldMat = new Matrix();
        headBone.getWorldMatrixToRef(boneMat);
        boneMat.multiplyToRef(rootWorld, worldMat);
        const pos = worldMat.getTranslation();
        headBoneWorldPos = {
          x: Number(pos.x.toFixed(4)),
          y: Number(pos.y.toFixed(4)),
          z: Number(pos.z.toFixed(4)),
        };
      }
    }

    const meshes = ch.meshes.map((m) => {
      m.computeWorldMatrix(true);
      const bi = m.getBoundingInfo().boundingBox;
      const c = bi.centerWorld;
      const e = bi.extendSizeWorld;
      return {
        name: m.name,
        vertexCount: m.getTotalVertices(),
        worldCenter: {
          x: Number(c.x.toFixed(4)),
          y: Number(c.y.toFixed(4)),
          z: Number(c.z.toFixed(4)),
        },
        worldExtent: {
          x: Number((e.x * 2).toFixed(4)),
          y: Number((e.y * 2).toFixed(4)),
          z: Number((e.z * 2).toFixed(4)),
        },
        parentName: m.parent?.name ?? null,
        skeletonName: m.skeleton?.name ?? null,
        hasMorphTargets: Boolean(m.morphTargetManager && m.morphTargetManager.numTargets > 0),
      };
    });

    return {
      loaded: true,
      characterId: ch.entry.id,
      name: ch.entry.name,
      format: ch.stats.format,
      boneCount: ch.stats.boneCount,
      meshCount: ch.stats.meshCount,
      rootPosition: {
        x: Number(ch.rootNode.position.x.toFixed(4)),
        y: Number(ch.rootNode.position.y.toFixed(4)),
        z: Number(ch.rootNode.position.z.toFixed(4)),
      },
      rootRotationDeg: rotDeg,
      scale: Number(this._characterScale.toFixed(4)),
      bounds: {
        min: {
          x: Number(bounds.min.x.toFixed(4)),
          y: Number(bounds.min.y.toFixed(4)),
          z: Number(bounds.min.z.toFixed(4)),
        },
        max: {
          x: Number(bounds.max.x.toFixed(4)),
          y: Number(bounds.max.y.toFixed(4)),
          z: Number(bounds.max.z.toFixed(4)),
        },
        center: {
          x: Number(bounds.center.x.toFixed(4)),
          y: Number(bounds.center.y.toFixed(4)),
          z: Number(bounds.center.z.toFixed(4)),
        },
        height: Number(bounds.height.toFixed(4)),
      },
      headBoneName,
      headBoneWorldPos,
      hitboxes: this._hitboxManager.getDiagnostics(),
      meshes,
      sampleBoneNames: boneNames.slice(0, 40),
    };
  }

  public async captureFrame(options?: {
    maxWidth?: number;
    format?: "png" | "jpeg";
    quality?: number;
  }): Promise<CapturedFrameResult> {
    if (this._disposed) {
      throw new Error("ViewerEngine is disposed.");
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const timer = window.setTimeout(done, 100);
      window.requestAnimationFrame(() => {
        window.clearTimeout(timer);
        done();
      });
    });

    if (this._disposed) {
      throw new Error("ViewerEngine is disposed.");
    }

    this._scene.render();

    const srcW = this._canvas.width;
    const srcH = this._canvas.height;
    if (srcW <= 0 || srcH <= 0) {
      throw new Error("Viewport canvas has zero dimensions.");
    }

    const format = options?.format === "jpeg" ? "jpeg" : "png";
    const mimeType = format === "jpeg" ? "image/jpeg" : "image/png";
    const quality = Math.max(0.1, Math.min(1, options?.quality ?? 0.92));
    const maxWidth = options?.maxWidth ?? 1280;

    let outW = srcW;
    let outH = srcH;
    let dataUrl: string;

    if (maxWidth > 0 && srcW > maxWidth) {
      outW = Math.round(maxWidth);
      outH = Math.max(1, Math.round((srcH * outW) / srcW));
      const offscreen = document.createElement("canvas");
      offscreen.width = outW;
      offscreen.height = outH;
      const ctx = offscreen.getContext("2d");
      if (!ctx) {
        throw new Error("Failed to acquire 2D context for frame downscaling.");
      }
      ctx.clearRect(0, 0, outW, outH);
      ctx.drawImage(this._canvas, 0, 0, outW, outH);
      dataUrl = offscreen.toDataURL(mimeType, quality);
    } else {
      dataUrl = this._canvas.toDataURL(mimeType, quality);
    }

    const commaIdx = dataUrl.indexOf(",");
    const dataBase64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
    return { dataBase64, mimeType, width: outW, height: outH };
  }

  /**
   * Projects the active character's world-space bounding box into CSS-pixel
   * viewport coordinates for desktop overlay input-region masking.
   */
  public getCharacterScreenRect(
    paddingPx = 18
  ): { x: number; y: number; width: number; height: number } | null {
    if (this._disposed || !this._activeCharacter) return null;
    const renderWidth = this._engine.getRenderWidth();
    const renderHeight = this._engine.getRenderHeight();
    const cssWidth = this._canvas.clientWidth || renderWidth;
    const cssHeight = this._canvas.clientHeight || renderHeight;
    if (renderWidth <= 0 || renderHeight <= 0 || cssWidth <= 0 || cssHeight <= 0) {
      return null;
    }

    const bounds = this._activeCharacter.getBounds();
    const { min, max } = bounds;
    const corners = [
      new Vector3(min.x, min.y, min.z),
      new Vector3(max.x, min.y, min.z),
      new Vector3(min.x, max.y, min.z),
      new Vector3(max.x, max.y, min.z),
      new Vector3(min.x, min.y, max.z),
      new Vector3(max.x, min.y, max.z),
      new Vector3(min.x, max.y, max.z),
      new Vector3(max.x, max.y, max.z),
    ];

    const viewport = this._camera.viewport.toGlobal(renderWidth, renderHeight);
    const transform = this._scene.getTransformMatrix();
    const identity = Matrix.Identity();

    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    let visibleCount = 0;

    for (const corner of corners) {
      const p = Vector3.Project(corner, identity, transform, viewport);
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      if (p.z < 0 || p.z > 1) continue;
      const cx = (p.x / renderWidth) * cssWidth;
      const cy = (p.y / renderHeight) * cssHeight;
      if (cx < minX) minX = cx;
      if (cy < minY) minY = cy;
      if (cx > maxX) maxX = cx;
      if (cy > maxY) maxY = cy;
      visibleCount += 1;
    }

    if (visibleCount === 0) {
      return null;
    }

    const x = Math.max(0, Math.floor(minX - paddingPx));
    const y = Math.max(0, Math.floor(minY - paddingPx));
    const right = Math.min(cssWidth, Math.ceil(maxX + paddingPx));
    const bottom = Math.min(cssHeight, Math.ceil(maxY + paddingPx));
    const width = right - x;
    const height = bottom - y;
    if (width <= 0 || height <= 0) {
      return null;
    }
    return { x, y, width, height };
  }

  public setBackdrop(mode: BackdropMode): void {
    if (this._disposed) return;
    if (mode === "dark") {
      this._scene.clearColor = new Color4(0.063, 0.075, 0.102, 1.0);
      this._shadowGround.isVisible = true;
      this._shadowMaterial.alpha = 0.32;
    } else if (mode === "light") {
      this._scene.clearColor = new Color4(0.91, 0.925, 0.95, 1.0);
      this._shadowGround.isVisible = true;
      this._shadowMaterial.alpha = 0.22;
    } else {
      this._scene.clearColor = new Color4(0, 0, 0, 0);
      // Hide directional ground plane on transparent overlay so only the soft contact disc grounds feet.
      this._shadowGround.isVisible = false;
      this._shadowMaterial.alpha = 0.0;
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
    this._syncPostProcessingFromSettings();
    this._contactShadowMat.alpha = Math.max(
      0,
      Math.min(1, this._shaderSettings.contactShadowAlpha)
    );
    this._contactShadowDisc.isVisible =
      this._shaderSettings.contactShadowAlpha > 0.005;
    this._activeCharacter?.setShaderMode(this._shaderSettings.mode);
    this._activeCharacter?.setOutlineWidthScale(this._shaderSettings.outlineWidth);
    this._activeCharacter?.setEyeThroughHairAlpha(
      this._shaderSettings.eyeThroughHairAlpha
    );
  }

  private _syncPostProcessingFromSettings(): void {
    const s = this._shaderSettings;
    this._pipeline.fxaaEnabled = s.fxaaEnabled;
    this._pipeline.imageProcessing.toneMappingEnabled = s.toneMappingEnabled;
    this._pipeline.imageProcessing.exposure = s.exposure;
    this._pipeline.imageProcessing.contrast = s.contrast;
    const bloom = Math.max(0, s.bloomIntensity);
    this._pipeline.bloomEnabled = bloom > 0.005;
    this._pipeline.bloomWeight = bloom;
  }

  private _syncHeadBoneUniforms(): void {
    const mmdMesh = this._activeCharacter?.getMmdMesh();
    if (!this._activeCharacter || !mmdMesh) return;

    const headRadius = Math.max(0.65, this._characterHeight * 0.068);

    if (this._headBone) {
      this._headBone.getWorldMatrixToRef(this._tmpHeadBoneMat);
      this._tmpHeadBoneMat.multiplyToRef(
        mmdMesh.getWorldMatrix(),
        this._tmpHeadWorldMat
      );

      Vector3.TransformNormalFromFloatsToRef(
        0,
        0,
        -1,
        this._tmpHeadWorldMat,
        this._sharedShaderState.headForward
      ).normalize();
      Vector3.TransformNormalFromFloatsToRef(
        0,
        1,
        0,
        this._tmpHeadWorldMat,
        this._sharedShaderState.headUp
      ).normalize();
      Vector3.CrossToRef(
        this._sharedShaderState.headUp,
        this._sharedShaderState.headForward,
        this._sharedShaderState.headRight
      ).normalize();

      Vector3.TransformCoordinatesFromFloatsToRef(
        0,
        0,
        0,
        this._tmpHeadWorldMat,
        this._tmpHeadOrigin
      );
      const upShift = this._characterHeight * 0.045;
      const fwdShift = this._characterHeight * 0.014;
      this._sharedShaderState.headCenterAndRadius.set(
        this._tmpHeadOrigin.x +
          this._sharedShaderState.headUp.x * upShift +
          this._sharedShaderState.headForward.x * fwdShift,
        this._tmpHeadOrigin.y +
          this._sharedShaderState.headUp.y * upShift +
          this._sharedShaderState.headForward.y * fwdShift,
        this._tmpHeadOrigin.z +
          this._sharedShaderState.headUp.z * upShift +
          this._sharedShaderState.headForward.z * fwdShift,
        headRadius
      );
      return;
    }

    const bounds = this._activeCharacter.getBounds();
    this._sharedShaderState.headForward.set(0, 0, -1);
    this._sharedShaderState.headRight.set(-1, 0, 0);
    this._sharedShaderState.headUp.set(0, 1, 0);
    this._sharedShaderState.headCenterAndRadius.set(
      bounds.center.x,
      bounds.min.y + bounds.height * 0.88,
      bounds.center.z,
      headRadius
    );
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
    this._activeCharacter?.setPhysicsEnabled?.(enabled);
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

  private async _loadGltfClipForMmdModel(
    source: { url: string } | { file: File },
    displayName: string,
    options?: {
      loop?: boolean;
      blendMs?: number;
      sourceGame?: CharacterCatalogEntry["game"];
    }
  ): Promise<MotionPlaybackState> {
    if (!this._mmdModel || !this._activeCharacter) {
      throw new Error("No active MMD model loaded for .glb retargeting.");
    }

    let objUrl: string | null = null;
    let clipContainer;
    try {
      if ("file" in source) {
        objUrl = URL.createObjectURL(source.file);
        clipContainer = await LoadAssetContainerAsync(objUrl, this._scene, {
          pluginExtension: ".glb",
        });
      } else {
        const slashIdx = source.url.lastIndexOf("/");
        const rootUrl = slashIdx >= 0 ? source.url.slice(0, slashIdx + 1) : "";
        const fileName = slashIdx >= 0 ? source.url.slice(slashIdx + 1) : source.url;
        clipContainer = await LoadAssetContainerAsync(fileName, this._scene, {
          rootUrl,
        });
      }
    } finally {
      if (objUrl) URL.revokeObjectURL(objUrl);
    }

    let animation: MmdAnimation;
    let matchedBones = 0;
    try {
      if (this._disposed || !this._mmdModel || !this._activeCharacter) {
        throw new Error("Character changed while loading .glb clip.");
      }
      const srcGroup = clipContainer.animationGroups[0];
      if (!srcGroup) {
        throw new Error(`No animation found inside ${displayName}.`);
      }
      const res = retargetGltfClipToMmdAnimation({
        scene: this._scene,
        srcGroup,
        clipRootNodes: clipContainer.rootNodes,
        targetBoneNames: this._activeCharacter.getBoneNames(),
        sourceGame: options?.sourceGame,
        name: displayName,
      });
      srcGroup.stop();
      animation = res.animation;
      matchedBones = res.matchedBones;
    } finally {
      clipContainer.dispose();
    }

    if (matchedBones === 0) {
      throw new Error(
        `Clip "${displayName}" matched 0 humanoid bones on ${this._activeCharacter.entry.name}.`
      );
    }

    this._loadedAnimation = animation;
    this._loadedAnimationName = displayName;
    this._userPaused = false;
    this._motionLoop = options?.loop ?? true;
    this._stateMachine.setProceduralBlendMs(options?.blendMs);
    this._bindAnimationToModel(animation);
    await this._mmdRuntime.seekAnimation(0, true);
    await this._mmdRuntime.playAnimation();
    this._emitMotionState(true);
    this._emitCompanionState(true);
    return this.getMotionPlaybackState();
  }

  public async loadMotionFiles(files: File[]): Promise<void> {
    if (this._disposed || files.length === 0) return;

    const glbFile = files.find((f) => f.name.toLowerCase().endsWith(".glb"));
    const bvmdFile = files.find((f) => f.name.toLowerCase().endsWith(".bvmd"));
    const vmdFiles = files.filter((f) => f.name.toLowerCase().endsWith(".vmd"));

    if (glbFile) {
      if (this._activeCharacter?.playGltfClipFromFile) {
        this._clearMmdMotionOnly();
        this._stateMachine.setProceduralBlendMs(undefined);
        await this._activeCharacter.playGltfClipFromFile(glbFile);
        this._emitMotionState(true);
        this._emitCompanionState(true);
        return;
      }
      if (this._mmdModel) {
        const displayName = glbFile.name.replace(/\.(?:glb|gltf)$/i, "");
        await this._loadGltfClipForMmdModel({ file: glbFile }, displayName, {
          loop: this._motionLoop,
        });
        return;
      }
      throw new Error("No compatible character loaded for .glb animation clip.");
    }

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
      throw new Error("Unsupported motion file. Please use .vmd, .bvmd, or .glb.");
    }

    if (this._disposed) return;

    this._stateMachine.setProceduralBlendMs(undefined);

    if (this._mmdModel) {
      this._loadedAnimation = animation;
      this._loadedAnimationName = displayName;
      this._userPaused = false;
      this._bindAnimationToModel(animation);
      await this._mmdRuntime.seekAnimation(0, true);
      await this._mmdRuntime.playAnimation();
    } else if (this._activeCharacter?.playRetargetedMmdAnimation) {
      this._clearMmdMotionOnly();
      this._activeCharacter.playRetargetedMmdAnimation(animation, displayName, {
        loop: this._motionLoop,
      });
    } else {
      this._loadedAnimation = animation;
      this._loadedAnimationName = displayName;
    }

    this._emitMotionState(true);
    this._emitCompanionState(true);
  }

  public async loadMotionFromUrl(
    url: string,
    displayName: string,
    format: "vmd" | "bvmd" | "glb",
    options?: {
      loop?: boolean;
      blendMs?: number;
      sourceGame?: CharacterCatalogEntry["game"];
      sourceCharacterId?: string;
    }
  ): Promise<MotionPlaybackState> {
    if (this._disposed) {
      throw new Error("ViewerEngine is disposed.");
    }

    if (format === "glb") {
      if (this._activeCharacter?.playGltfClipFromUrl) {
        this._clearMmdMotionOnly();
        this._stateMachine.setProceduralBlendMs(options?.blendMs);
        const state = await this._activeCharacter.playGltfClipFromUrl(
          url,
          displayName,
          {
            loop: options?.loop ?? true,
            sourceGame: options?.sourceGame,
            sourceCharacterId: options?.sourceCharacterId,
          }
        );
        this._emitMotionState(true);
        this._emitCompanionState(true);
        return state;
      }
      if (this._mmdModel) {
        return this._loadGltfClipForMmdModel({ url }, displayName, {
          loop: options?.loop ?? true,
          blendMs: options?.blendMs,
          sourceGame: options?.sourceGame,
        });
      }
      throw new Error("No compatible character loaded for .glb animation clip.");
    }

    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(
        `Failed to fetch motion clip (${response.status} ${response.statusText})`
      );
    }
    const buffer = await response.arrayBuffer();
    if (this._disposed) {
      throw new Error("ViewerEngine is disposed.");
    }

    let animation: MmdAnimation;
    if (format === "bvmd") {
      const loader = new BvmdLoader(this._scene);
      animation = loader.loadFromBuffer(displayName, buffer);
    } else {
      const loader = new VmdLoader(this._scene);
      animation = await loader.loadFromBufferAsync(displayName, buffer);
    }

    if (this._disposed) {
      throw new Error("ViewerEngine is disposed.");
    }

    this._motionLoop = options?.loop ?? true;
    this._stateMachine.setProceduralBlendMs(options?.blendMs);

    if (this._mmdModel) {
      this._loadedAnimation = animation;
      this._loadedAnimationName = displayName;
      this._userPaused = false;
      this._bindAnimationToModel(animation);
      await this._mmdRuntime.seekAnimation(0, true);
      await this._mmdRuntime.playAnimation();
    } else if (this._activeCharacter?.playRetargetedMmdAnimation) {
      this._clearMmdMotionOnly();
      this._activeCharacter.playRetargetedMmdAnimation(animation, displayName, {
        loop: this._motionLoop,
      });
    } else {
      this._loadedAnimation = animation;
      this._loadedAnimationName = displayName;
    }

    this._emitMotionState(true);
    this._emitCompanionState(true);
    return this.getMotionPlaybackState();
  }

  public playBuiltinAnimation(
    clipId: string,
    options?: { loop?: boolean; blendMs?: number }
  ): {
    animState: CompanionStateSnapshot["animState"];
    loop: boolean;
    blendMs: number;
  } {
    const normalized = clipId.trim().toLowerCase();
    const blendMs = options?.blendMs ?? 180;

    if (normalized === "idle") {
      this._stateMachine.setProceduralBlendMs(blendMs);
      this._stateMachine.clearReaction(blendMs);
      if (this._loadedAnimation) {
        this.clearMotion(blendMs);
      }
      this._emitCompanionState(true);
      return {
        animState: this._stateMachine.state,
        loop: options?.loop ?? true,
        blendMs,
      };
    }

    const mappedKind: ReactionKind | null =
      normalized === "wave"
        ? "wave_r"
        : normalized === "headpat" ||
            normalized === "face_poke" ||
            normalized === "torso_poke" ||
            normalized === "wave_l" ||
            normalized === "wave_r" ||
            normalized === "nod" ||
            normalized === "shake_head" ||
            normalized === "ponder" ||
            normalized === "laugh_forward" ||
            normalized === "laugh_back"
          ? (normalized as ReactionKind)
          : null;

    if (!mappedKind) {
      throw new Error(`Unknown built-in animation clip "${clipId}".`);
    }

    if (this._loadedAnimation) {
      this.clearMotion(blendMs);
    }

    const defaultDurationMap: Record<ReactionKind, number> = {
      headpat: 1.45,
      face_poke: 1.25,
      torso_poke: 1.2,
      wave_l: 1.5,
      wave_r: 1.5,
      kick_l: 1.25,
      kick_r: 1.25,
      nod: 1.15,
      shake_head: 1.2,
      ponder: 2.8,
      laugh_forward: 2.2,
      laugh_back: 2.2,
    };

    const loop = options?.loop ?? false;
    this._stateMachine.triggerReaction(
      mappedKind,
      defaultDurationMap[mappedKind],
      { loop, blendMs }
    );
    this._emitCompanionState(true);

    return {
      animState: this._stateMachine.state,
      loop,
      blendMs,
    };
  }

  public async togglePlayPause(): Promise<void> {
    if (this._activeCharacter?.hasCustomClipActive?.()) {
      this._activeCharacter.toggleClipPlayPause?.();
      this._emitMotionState(true);
      return;
    }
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
    if (this._activeCharacter?.hasCustomClipActive?.()) {
      this._activeCharacter.seekClip?.(timeSeconds);
      this._emitMotionState(true);
      return;
    }
    if (!this._loadedAnimation) return;
    const frameTime = Math.max(0, timeSeconds * 30);
    await this._mmdRuntime.seekAnimation(frameTime, true);
    this._emitMotionState(true);
  }

  public setMotionSpeed(speed: number): void {
    this._motionSpeed = Math.max(0.1, Math.min(3.0, speed));
    this._mmdRuntime.timeScale = this._motionSpeed;
    this._activeCharacter?.setClipSpeed?.(this._motionSpeed);
    this._emitMotionState(true);
  }

  public setMotionLoop(loop: boolean): void {
    this._motionLoop = loop;
    this._activeCharacter?.setClipLoop?.(loop);
    this._emitMotionState(true);
  }

  private _clearMmdMotionOnly(): void {
    this._mmdRuntime.pauseAnimation();
    this._userPaused = false;
    if (this._mmdModel && this._activeAnimHandle !== null) {
      this._mmdModel.setRuntimeAnimation(null);
      this._mmdModel.destroyRuntimeAnimation(this._activeAnimHandle);
    }
    this._activeAnimHandle = null;
    this._loadedAnimation = null;
    this._loadedAnimationName = null;
  }

  public clearMotion(blendMs?: number): void {
    this._stateMachine.setProceduralBlendMs(blendMs);
    this._clearMmdMotionOnly();
    this._activeCharacter?.stopCustomClip?.(true);
    this._emitMotionState(true);
    this._emitCompanionState(true);
  }

  public setMorphWeight(morphName: string, weight: number): void {
    this._stateMachine.clearExpressionTarget();
    const clamped = Math.max(0, Math.min(1, weight));
    if (clamped === 0) {
      this._morphWeights.delete(morphName);
    } else {
      this._morphWeights.set(morphName, clamped);
    }
    const rigModel = this._mmdModel ?? this._activeCharacter?.getRigModel() ?? null;
    rigModel?.morph.setMorphWeight(morphName, clamped);
  }

  public resetMorphs(): void {
    this._stateMachine.clearExpressionTarget();
    this._activeExpressionPreset = "neutral";
    this._morphWeights.clear();
    const rigModel = this._mmdModel ?? this._activeCharacter?.getRigModel() ?? null;
    rigModel?.morph.resetMorphWeights();
  }

  public applyExpressionPreset(presetId: ExpressionPresetId): Record<string, number> {
    this.resetMorphs();
    this._activeExpressionPreset = presetId;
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

  public setExpression(
    preset: string,
    weight = 1.0,
    durationMs?: number
  ): {
    preset: string;
    weight: number;
    durationMs: number | null;
    appliedMorphs: Record<string, number>;
  } {
    if (!this._activeCharacter) {
      throw new Error("No character is currently loaded.");
    }

    const clampedWeight = Math.max(0, Math.min(1, weight));
    const trimmed = preset.trim();
    const lower = trimmed.toLowerCase();
    const availableMorphs = this._activeCharacter.getMorphNames();

    let targetMorphs: Record<string, number> = {};
    let resolvedPresetName = trimmed;

    if (lower === "neutral" || clampedWeight <= 0.001) {
      resolvedPresetName = "neutral";
      targetMorphs = {};
    } else {
      const presetDef = EXPRESSION_PRESETS.find((p) => p.id === lower);
      if (presetDef) {
        resolvedPresetName = presetDef.id;
        const baseResolved = resolvePresetMorphWeights(
          presetDef.id,
          availableMorphs
        );
        for (const [k, v] of Object.entries(baseResolved)) {
          targetMorphs[k] = Number((v * clampedWeight).toFixed(3));
        }
      } else {
        const exactMorph =
          availableMorphs.find((m) => m === trimmed) ??
          availableMorphs.find((m) => m.toLowerCase() === lower);
        if (!exactMorph) {
          throw new Error(
            `Unknown expression preset or morph "${preset}". Valid presets: ${EXPRESSION_PRESETS.map((p) => p.id).join(", ")}.`
          );
        }
        resolvedPresetName = exactMorph;
        targetMorphs = { [exactMorph]: Number(clampedWeight.toFixed(3)) };
      }
    }

    this._activeExpressionPreset = resolvedPresetName;
    const effectiveDuration =
      durationMs !== undefined && durationMs > 0 ? durationMs : null;

    this._stateMachine.setExpressionTarget(this._morphWeights, targetMorphs, {
      durationMs: effectiveDuration ?? undefined,
      blendMs: 180,
      onApply: (weights) => {
        const snapshot: Record<string, number> = {};
        for (const [k, v] of weights) {
          snapshot[k] = Number(v.toFixed(3));
        }
        this._onExpressionChange?.(this._activeExpressionPreset, snapshot);
      },
      onExpire: () => {
        this._activeExpressionPreset = "neutral";
        this._onExpressionChange?.("neutral", {});
      },
    });

    this._onExpressionChange?.(resolvedPresetName, targetMorphs);

    return {
      preset: resolvedPresetName,
      weight: Number(clampedWeight.toFixed(3)),
      durationMs: effectiveDuration,
      appliedMorphs: targetMorphs,
    };
  }

  public isCameraLocked(): boolean {
    return this._cameraLocked;
  }

  public setBustFraming(opts: { radiusScale?: number; targetY?: number } | null): void {
    this._bustFramingOverride = opts;
    if (this._activeCharacter) {
      this.setCameraPreset("bust", false);
    }
  }

  public setCameraLocked(locked: boolean): void {
    if (this._cameraLocked === locked) return;
    this._cameraLocked = locked;
    if (locked) {
      this._camera.detachControl();
    } else {
      const canvas = this._engine.getRenderingCanvas();
      if (canvas) {
        this._camera.attachControl(canvas, true);
      }
    }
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

  public async setCameraPresetAsync(
    preset: CameraPreset,
    animate = true
  ): Promise<CameraStateSnapshot> {
    this.setCameraPreset(preset, animate);
    if (animate) {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 265));
    }
    return this.getCameraState();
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
    this._activeExpressionPreset = "neutral";

    for (const mesh of nextHandle.meshes) {
      this._shadowGenerator.addShadowCaster(mesh, false);
    }

    nextHandle.setWireframe(this._wireframe);
    nextHandle.setOutlinesEnabled(this._outlinesEnabled);
    nextHandle.rootNode.scaling.set(
      this._characterScale,
      this._characterScale,
      this._characterScale
    );
    nextHandle.setShaderMode(this._shaderSettings.mode);
    nextHandle.setOutlineWidthScale(this._shaderSettings.outlineWidth);
    nextHandle.setEyeThroughHairAlpha(this._shaderSettings.eyeThroughHairAlpha);
    nextHandle.setPhysicsEnabled?.(this._physicsEnabled);

    this._attachActiveMmdModel();

    if (this._loadedAnimation && this._mmdModel) {
      this._bindAnimationToModel(this._loadedAnimation);
      await this._mmdRuntime.seekAnimation(0, true);
      if (!this._userPaused) {
        await this._mmdRuntime.playAnimation();
      }
    }

    const bounds = nextHandle.getBounds();
    this._characterHeight = bounds.height;
    const activeRig = this._mmdModel ?? nextHandle.getRigModel();
    const activeRoot = nextHandle.getMmdMesh() ?? nextHandle.rootNode;
    this._hitboxManager.attach(activeRig, activeRoot, bounds.height);
    this._syncGroundAndShadowToCharacter();
    this._syncHeadBoneUniforms();
    this.setCameraPreset("full", false);
    this._emitMotionState(true);
    this._emitCompanionState(true);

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
    this._canvas.removeEventListener("pointerleave", this._onCanvasPointerLeave);
    this._canvas.removeEventListener("contextmenu", this._onCanvasContextMenu);
    window.removeEventListener("keyup", this._onWindowKeyUp);
    window.removeEventListener("blur", this._onWindowBlur);
    this._scene.onBeforeAnimationsObservable.remove(this._beforeAnimObserver);
    this._scene.onBeforeRenderObservable.remove(this._renderObserver);
    this._scene.onAfterRenderingGroupObservable.remove(this._afterGroupObserver);
    this._scene.onPrePointerObservable.remove(this._pointerObserver);

    this._hitboxManager.dispose();
    this._clearActiveCharacter();
    this._engine.releaseRenderPassId(this._eyeThroughHairPassId);
    this._mmdRuntime.dispose(this._scene);
    this._camera.detachControl();
    this._pipeline.dispose();
    this._shadowGenerator.dispose();
    this._shadowMaterial.dispose(true, false);
    this._shadowGround.dispose(false, false);
    this._contactShadowMat.dispose(true, false);
    this._contactShadowTex.dispose();
    this._contactShadowDisc.dispose(false, false);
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
      if (runtime.physics) {
        runtime.physics.fixedTimeStep = 1 / 60;
        runtime.physics.maxSubSteps = 4;
        runtime.physics.setGravity(new Vector3(0, -82, 0));
      }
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
      const rigModel: CharacterRigModel | null = this._activeCharacter.getRigModel();
      if (rigModel) {
        this._headBone = findNamedBone(rigModel.runtimeBones, HEAD_BONE_CANDIDATES);
        for (const [name, weight] of this._morphWeights) {
          rigModel.morph.setMorphWeight(name, weight);
        }
        this._stateMachine.attach(
          rigModel,
          this._activeCharacter.rootNode,
          this._activeCharacter.getMorphNames()
        );
        if (this._characterHeight > 0) {
          this._hitboxManager.attach(
            rigModel,
            this._activeCharacter.rootNode,
            this._characterHeight
          );
        }
      } else {
        this._stateMachine.attach(null, null, []);
        this._hitboxManager.detach();
      }
      return;
    }

    if (this._physicsEnabled && !this._loadedAnimation) {
      mmdMesh.metadata.skeleton.returnToRest();
      mmdMesh.computeWorldMatrix(true);
    }

    const model = this._mmdRuntime.createMmdModel(mmdMesh, {
      trimMetadata: false,
      buildPhysics: this._physicsEnabled
        ? { disableOffsetForConstraintFrame: true }
        : false,
    });
    this._mmdModel = model;
    this._headBone =
      model.runtimeBones.find((b) =>
        (HEAD_BONE_CANDIDATES as readonly string[]).includes(b.name)
      ) ?? null;

    for (const [name, weight] of this._morphWeights) {
      model.morph.setMorphWeight(name, weight);
    }

    this._stateMachine.attach(
      model,
      mmdMesh,
      this._activeCharacter.getMorphNames()
    );
    if (this._characterHeight > 0) {
      this._hitboxManager.attach(model, mmdMesh, this._characterHeight);
    }
  }

  private _detachMmdModel(): void {
    this._stateMachine.attach(null, null, []);
    this._hitboxManager.detach();
    this._headBone = null;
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
    const hasCustomClip = Boolean(this._activeCharacter?.hasCustomClipActive?.());
    if (!this._loadedAnimation && !hasCustomClip) return;

    if (this._loadedAnimation) {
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
    }

    if (nowMs - this._lastMotionEmitMs >= 66) {
      this._emitMotionState(false, nowMs);
    }
  }

  private _emitMotionState(force: boolean, nowMs = performance.now()): void {
    if (!this._onMotionStateChange) return;
    if (!force && nowMs - this._lastMotionEmitMs < 66) return;
    this._lastMotionEmitMs = nowMs;

    this._onMotionStateChange(this.getMotionPlaybackState());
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

    if (preset === "bust") {
      const radiusScale = this._bustFramingOverride?.radiusScale ?? 0.4;
      const targetY = this._bustFramingOverride?.targetY ?? 0.805;
      return {
        alpha: -Math.PI / 2,
        beta: Math.PI * 0.485,
        radius: Math.max(2.6, height * radiusScale),
        target: new Vector3(center.x, min.y + height * targetY, center.z),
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

  private _syncGroundAndShadowToCharacter(): void {
    if (!this._activeCharacter) return;
    const bounds = this._activeCharacter.getBounds();
    this._shadowGround.position.y = bounds.min.y;
    const discRadius = Math.max(2.2, bounds.height * 0.22);
    this._contactShadowDisc.position.set(
      bounds.center.x,
      bounds.min.y + 0.015,
      bounds.center.z
    );
    this._contactShadowDisc.scaling.set(discRadius, discRadius, 1);
  }

  private _setCameraAttached(attached: boolean): void {
    if (this._cameraAttached === attached) return;
    this._cameraAttached = attached;
    if (attached) {
      this._camera.attachControl(this._canvas, true);
    } else {
      this._camera.detachControl();
    }
  }

  private _projectPointerToDragPlane(
    pointerX: number,
    pointerY: number,
    plane: Plane
  ): Vector3 | null {
    const ray = this._scene.createPickingRay(
      pointerX,
      pointerY,
      Matrix.Identity(),
      this._camera
    );
    const dist = ray.intersectsPlane(plane);
    if (dist === null || dist < 0) return null;
    return ray.origin.add(ray.direction.scale(dist));
  }

  private _handlePointerEvent(info: PointerInfoPre): void {
    const px = this._scene.pointerX;
    const py = this._scene.pointerY;

    if (
      info.type === PointerEventTypes.POINTERDOWN ||
      info.type === PointerEventTypes.POINTERWHEEL
    ) {
      this._cameraAnim = null;
    }

    if (info.type === PointerEventTypes.POINTERMOVE) {
      this._lookAtController.setPointer(px, py);

      if (this._isRightRotating && this._activeCharacter) {
        const dx = px - this._lastRightRotatePos.x;
        const dy = py - this._lastRightRotatePos.y;
        this._lastRightRotatePos = { x: px, y: py };

        if (dx !== 0 || dy !== 0) {
          const sens = 0.0085;
          const camForward = this._camera.getForwardRay(1).direction.normalize();
          const camUp = Vector3.Up();
          const camRight = Vector3.Cross(camUp, camForward);
          if (camRight.lengthSquared() < 1e-6) {
            camRight.set(1, 0, 0);
          } else {
            camRight.normalize();
          }

          const qYaw = Quaternion.RotationAxis(camUp, dx * sens);
          const qPitch = Quaternion.RotationAxis(camRight, -dy * sens);
          const qDelta = qYaw.multiply(qPitch);

          const root = this._activeCharacter.rootNode;
          const offset = root.position.subtract(this._rightRotatePivot);
          const rotMat = Matrix.Identity();
          qDelta.toRotationMatrix(rotMat);
          Vector3.TransformCoordinatesToRef(offset, rotMat, offset);
          root.position.copyFrom(this._rightRotatePivot).addInPlace(offset);

          if (!root.rotationQuaternion) {
            root.rotationQuaternion = Quaternion.FromEulerAngles(
              root.rotation.x,
              root.rotation.y,
              root.rotation.z
            );
          }
          root.rotationQuaternion = qDelta.multiply(root.rotationQuaternion);
          this._syncGroundAndShadowToCharacter();
          const euler = root.rotationQuaternion.toEulerAngles();
          const radToDeg = 180 / Math.PI;
          this._onCharacterRotationChange?.({
            x: Math.round(euler.x * radToDeg),
            y: Math.round(euler.y * radToDeg),
            z: Math.round(euler.z * radToDeg),
          });
        }
        return;
      }

      if (
        info.event.ctrlKey &&
        !this._isDraggingCharacter &&
        this._activeCharacter
      ) {
        if (!this._lastCtrlScalePos) {
          this._lastCtrlScalePos = { x: px, y: py };
          this._canvas.style.cursor = "nwse-resize";
          return;
        }
        const dx = px - this._lastCtrlScalePos.x;
        const dy = py - this._lastCtrlScalePos.y;
        this._lastCtrlScalePos = { x: px, y: py };
        const delta = -(dx + dy);
        if (delta !== 0) {
          const factor = Math.exp(delta * 0.0035);
          this.setCharacterScale(this._characterScale * factor);
          this._onCharacterScaleChange?.(this._characterScale);
        }
        this._canvas.style.cursor = "nwse-resize";
        return;
      }

      if (this._lastCtrlScalePos) {
        this._lastCtrlScalePos = null;
        this._canvas.style.cursor =
          this._hoveredPart === "torso"
            ? "grab"
            : this._hoveredPart !== null
              ? "pointer"
              : "default";
      }

      if (
        this._isDraggingCharacter &&
        this._dragPlane &&
        this._activeCharacter
      ) {
        const hitPt = this._projectPointerToDragPlane(px, py, this._dragPlane);
        if (hitPt) {
          this._activeCharacter.rootNode.position
            .copyFrom(hitPt)
            .addInPlace(this._dragOffset);
          this._syncGroundAndShadowToCharacter();
        }
        return;
      }

      if (this._pointerDownInfo && this._activeCharacter) {
        const dx = px - this._pointerDownInfo.x;
        const dy = py - this._pointerDownInfo.y;
        const canDrag =
          this._pointerDownInfo.part === "torso" ||
          (this._pointerDownInfo.part !== null && this._pointerDownInfo.shiftKey);

        if (canDrag && dx * dx + dy * dy >= 36) {
          const anchor =
            this._pointerDownInfo.worldPoint ??
            this._activeCharacter.getBounds().center;
          const camForward = this._camera
            .getForwardRay(1)
            .direction.normalize();
          const plane = Plane.FromPositionAndNormal(anchor, camForward);
          const planeHit = this._projectPointerToDragPlane(px, py, plane);
          if (planeHit) {
            this._dragPlane = plane;
            this._dragOffset
              .copyFrom(this._activeCharacter.rootNode.position)
              .subtractInPlace(planeHit);
            this._dragPart = this._pointerDownInfo.part;
            this._isDraggingCharacter = true;
            this._canvas.style.cursor = "grabbing";
            this._emitInteraction("on_drag_start", this._dragPart, px, py, anchor);
            this._emitCompanionState(true);
          }
          return;
        }
      }

      const hit = this._hitboxManager.pick(px, py);
      const nextHover = hit?.part ?? null;
      if (nextHover !== this._hoveredPart) {
        this._hoveredPart = nextHover;
        this._petAccumTravel = 0;
        this._lastPetDirX = 0;
        this._lastPetCheckX = px;
        this._canvas.style.cursor =
          nextHover === "torso"
            ? "grab"
            : nextHover !== null
              ? "pointer"
              : "default";
      }

      // Detect petting (back-and-forth rubbing over head/hair)
      if (hit && (hit.part === "head" || hit.part === "hair")) {
        const stepX = px - this._lastPetCheckX;
        this._lastPetCheckX = px;
        if (Math.abs(stepX) > 2) {
          const dir = Math.sign(stepX);
          if (this._lastPetDirX !== 0 && dir !== this._lastPetDirX) {
            this._petAccumTravel += 18;
          } else {
            this._petAccumTravel += Math.abs(stepX);
          }
          this._lastPetDirX = dir;

          const now = performance.now();
          if (this._petAccumTravel >= 60 && now - this._lastPetEmitMs >= 420) {
            this._petAccumTravel = 0;
            this._lastPetEmitMs = now;
            this._stateMachine.triggerPartReaction(hit.part, true);
            this._emitInteraction(
              "on_part_petted",
              hit.part,
              px,
              py,
              hit.worldPoint
            );
            this._emitCompanionState(true);
          }
        }
      }
      return;
    }

    if (info.type === PointerEventTypes.POINTERDOWN) {
      if (info.event.button === 2 && this._activeCharacter) {
        const hbHit = this._hitboxManager.pick(px, py);
        const meshHit = hbHit
          ? null
          : this._scene.pick(px, py, (m) =>
              this._activeCharacter!.meshes.includes(m)
            );
        const pivot =
          hbHit?.worldPoint ??
          meshHit?.pickedPoint ??
          this._activeCharacter.getBounds().center;
        this._rightRotatePivot.copyFrom(pivot);
        this._lastRightRotatePos = { x: px, y: py };
        this._isRightRotating = true;
        this._setCameraAttached(false);
        this._canvas.style.cursor = "grabbing";
        return;
      }
      if (info.event.button !== 0) return;
      if (info.event.ctrlKey) {
        this._setCameraAttached(false);
        return;
      }
      const hit = this._hitboxManager.pick(px, py);
      const shiftKey = Boolean(info.event.shiftKey);
      this._pointerDownInfo = {
        x: px,
        y: py,
        timeMs: performance.now(),
        part: hit?.part ?? null,
        worldPoint: hit?.worldPoint ?? null,
        shiftKey,
      };
      if (hit && (hit.part === "torso" || shiftKey)) {
        this._setCameraAttached(false);
        this._canvas.style.cursor = "grabbing";
      }
      return;
    }

    if (info.type === PointerEventTypes.POINTERUP) {
      this._setCameraAttached(true);

      if (this._isRightRotating) {
        this._isRightRotating = false;
        this._canvas.style.cursor =
          this._hoveredPart === "torso"
            ? "grab"
            : this._hoveredPart !== null
              ? "pointer"
              : "default";
        return;
      }

      if (this._isDraggingCharacter) {
        const pos = this._activeCharacter?.rootNode.position;
        this._isDraggingCharacter = false;
        this._dragPlane = null;
        this._emitInteraction(
          "on_drag_end",
          this._dragPart,
          px,
          py,
          undefined,
          pos ? { x: pos.x, y: pos.y, z: pos.z } : undefined
        );
        this._dragPart = null;
        this._pointerDownInfo = null;
        this._canvas.style.cursor =
          this._hoveredPart === "torso"
            ? "grab"
            : this._hoveredPart !== null
              ? "pointer"
              : "default";
        this._emitCompanionState(true);
        return;
      }

      const down = this._pointerDownInfo;
      this._pointerDownInfo = null;
      if (down && down.part !== null) {
        const dx = px - down.x;
        const dy = py - down.y;
        const elapsed = performance.now() - down.timeMs;
        if (dx * dx + dy * dy < 36 && elapsed < 350) {
          this._stateMachine.triggerPartReaction(down.part, false);
          this._emitInteraction(
            "on_part_clicked",
            down.part,
            px,
            py,
            down.worldPoint ?? undefined
          );
          this._emitCompanionState(true);
        }
      }
      this._canvas.style.cursor =
        this._hoveredPart === "torso"
          ? "grab"
          : this._hoveredPart !== null
            ? "pointer"
            : "default";
    }
  }

  private _emitInteraction(
    type: InteractionEventType,
    part: BodyPartId | null,
    x: number,
    y: number,
    worldPoint?: Vector3,
    characterPosition?: { x: number; y: number; z: number }
  ): void {
    if (!this._onInteraction) return;
    this._onInteraction({
      id: ++this._eventSeq,
      type,
      part,
      timestampMs: Date.now(),
      pointer: { x: Math.round(x), y: Math.round(y) },
      worldPoint: worldPoint
        ? {
            x: Number(worldPoint.x.toFixed(2)),
            y: Number(worldPoint.y.toFixed(2)),
            z: Number(worldPoint.z.toFixed(2)),
          }
        : undefined,
      characterPosition: characterPosition
        ? {
            x: Number(characterPosition.x.toFixed(2)),
            y: Number(characterPosition.y.toFixed(2)),
            z: Number(characterPosition.z.toFixed(2)),
          }
        : undefined,
    });
  }

  private _emitCompanionState(force: boolean, nowMs = performance.now()): void {
    if (!this._onCompanionStateChange) return;
    if (!force && nowMs - this._lastCompanionEmitMs < 80) return;

    const snapshot = this.getCompanionStateSnapshot();

    const sig = `${snapshot.animState}|${snapshot.standingPose ?? ""}|${snapshot.activeReaction}|${snapshot.lookAtEnabled}|${snapshot.lookAtHeadWeight?.toFixed(2) ?? ""}|${snapshot.lookAtEyeWeight?.toFixed(2) ?? ""}|${snapshot.hitboxesVisible}|${snapshot.hoveredPart}|${snapshot.isDraggingCharacter}|${snapshot.speakingSimulated}|${snapshot.lipSyncMode ?? ""}`;
    if (!force && sig === this._lastCompanionSig) return;

    this._lastCompanionEmitMs = nowMs;
    this._lastCompanionSig = sig;
    this._onCompanionStateChange(snapshot);
  }
}
