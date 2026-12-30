import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Space } from "@babylonjs/core/Maths/math.axis";
import type { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Scene } from "@babylonjs/core/scene";
import type { MmdAnimation } from "babylon-mmd/esm/Loader/Animation/mmdAnimation";
import type { MmdMesh } from "babylon-mmd/esm/Runtime/mmdMesh";

import type { CharacterCatalogEntry } from "../types/catalog";
import type { LipSyncMode } from "./lipSyncController";
import type { ShaderMode } from "./wuwaToonPlugin";

export type BackdropMode = "dark" | "light" | "transparent";
export type CameraPreset = "full" | "upper" | "bust" | "face" | "reset";

export type BodyPartId =
  | "head"
  | "face"
  | "hair"
  | "torso"
  | "hand_l"
  | "hand_r"
  | "leg_l"
  | "leg_r"
  | "foot_l"
  | "foot_r";

export type AnimationState =
  | "idle"
  | "reacting"
  | "speaking"
  | "custom_motion";

export type InteractionEventType =
  | "on_part_clicked"
  | "on_part_petted"
  | "on_drag_start"
  | "on_drag_end";

export interface InteractionEvent {
  id: number;
  type: InteractionEventType;
  part: BodyPartId | null;
  timestampMs: number;
  pointer: { x: number; y: number };
  worldPoint?: { x: number; y: number; z: number };
  characterPosition?: { x: number; y: number; z: number };
}

export type StandingPoseId =
  | "stand_neutral"
  | "arms_relaxed"
  | "arms_crossed"
  | "hand_on_hip"
  | "wave_l"
  | "wave_r"
  | "wave_overhead";

export interface CompanionStateSnapshot {
  animState: AnimationState;
  standingPose?: StandingPoseId;
  activeReaction: string | null;
  lookAtEnabled: boolean;
  lookAtHeadWeight?: number;
  lookAtEyeWeight?: number;
  hitboxesVisible: boolean;
  hoveredPart: BodyPartId | null;
  isDraggingCharacter: boolean;
  speakingSimulated: boolean;
  lipSyncMode?: LipSyncMode;
}

export type ExpressionPresetId =
  | "neutral"
  | "happy"
  | "shy"
  | "surprised"
  | "wink"
  | "angry"
  | "sad";

export interface MotionPlaybackState {
  hasMotion: boolean;
  name: string | null;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  speed: number;
  loop: boolean;
}

export interface ModelStats {
  meshCount: number;
  vertexCount: number;
  materialCount: number;
  boneCount: number;
  morphCount: number;
  format: string;
  loadMs: number;
  auxBoundCount?: number;
}

export interface CharacterBounds {
  min: Vector3;
  max: Vector3;
  center: Vector3;
  height: number;
}

export interface CharacterRigBone {
  readonly name: string;
  getWorldMatrixToRef(result: Matrix): Matrix | void;
  readonly linkedBone: {
    setRotationQuaternion(quat: Quaternion, space?: Space): void;
  };
}

export interface CharacterRigMorphController {
  setMorphWeight(morphName: string, weight: number): void;
  resetMorphWeights(): void;
  setGazeOffset?(yawNorm: number, pitchNorm: number): void;
}

export interface CharacterRigModel {
  readonly runtimeBones: readonly CharacterRigBone[];
  readonly morph: CharacterRigMorphController;
}

export interface LoadedCharacterHandle {
  readonly entry: CharacterCatalogEntry;
  readonly rootNode: TransformNode;
  readonly meshes: AbstractMesh[];
  readonly stats: ModelStats;
  getMmdMesh(): MmdMesh | null;
  getRigModel(): CharacterRigModel | null;
  getBounds(): CharacterBounds;
  getBoneNames(): string[];
  getMorphNames(): string[];
  setWireframe(enabled: boolean): void;
  setOutlinesEnabled(enabled: boolean): void;
  setShaderMode(mode: ShaderMode): void;
  setOutlineWidthScale(scale: number): void;
  setEyeThroughHairAlpha(alpha: number): void;
  setPhysicsEnabled?(enabled: boolean): void;
  renderEyeThroughHairPass(renderPassId: number): void;
  playGltfClipFromUrl?(
    url: string,
    displayName: string,
    options?: {
      loop?: boolean;
      sourceGame?: CharacterCatalogEntry["game"];
      sourceCharacterId?: string;
    }
  ): Promise<MotionPlaybackState>;
  playGltfClipFromFile?(file: File): Promise<MotionPlaybackState>;
  playRetargetedMmdAnimation?(
    animation: MmdAnimation,
    displayName: string,
    options?: { loop?: boolean }
  ): MotionPlaybackState;
  stopCustomClip?(restoreDefaultIdle?: boolean): void;
  toggleClipPlayPause?(): void;
  seekClip?(timeSeconds: number): void;
  setClipSpeed?(speed: number): void;
  setClipLoop?(loop: boolean): void;
  getClipPlaybackState?(): MotionPlaybackState;
  hasCustomClipActive?(): boolean;
  dispose(): void;
}

export interface CharacterAdapter {
  readonly supportedFormats: readonly CharacterCatalogEntry["format"][];
  load(
    scene: Scene,
    entry: CharacterCatalogEntry,
    assetBaseUrl: string,
    onProgress?: (loaded: number, total: number) => void
  ): Promise<LoadedCharacterHandle>;
}
