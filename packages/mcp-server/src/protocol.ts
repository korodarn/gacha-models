export const DEFAULT_MCP_WS_HOST = "127.0.0.1";
export const DEFAULT_MCP_WS_PORT = 17890;
export const MCP_BRIDGE_PROTOCOL = "gacha-models-mcp-bridge";
export const MCP_BRIDGE_VERSION = 1;

export const EXPRESSION_PRESET_IDS = [
  "neutral",
  "happy",
  "shy",
  "surprised",
  "wink",
  "angry",
  "sad",
] as const;

export type BridgeExpressionPresetId = (typeof EXPRESSION_PRESET_IDS)[number];

export const CAMERA_PRESET_IDS = ["full", "upper", "bust", "face", "reset"] as const;

export type BridgeCameraPreset = (typeof CAMERA_PRESET_IDS)[number];

export interface BuiltinAnimationClipDef {
  id: string;
  label: string;
  description: string;
  defaultLoop: boolean;
}

export const BUILTIN_ANIMATION_CLIPS: readonly BuiltinAnimationClipDef[] = [
  {
    id: "idle",
    label: "Procedural Idle",
    description: "Clears active motion/reaction and returns smoothly to breathing + blink idle.",
    defaultLoop: true,
  },
  {
    id: "headpat",
    label: "Headpat Reaction",
    description: "Gentle happy head-tilt & nod response.",
    defaultLoop: false,
  },
  {
    id: "face_poke",
    label: "Face Poke Reaction",
    description: "Surprised head recoil & blink response.",
    defaultLoop: false,
  },
  {
    id: "torso_poke",
    label: "Torso Poke Reaction",
    description: "Shy slight lean-back & head-tilt response.",
    defaultLoop: false,
  },
  {
    id: "wave_l",
    label: "Wave Left",
    description: "Friendly left-arm wave greeting.",
    defaultLoop: false,
  },
  {
    id: "wave_r",
    label: "Wave Right",
    description: "Friendly right-arm wave greeting.",
    defaultLoop: false,
  },
  {
    id: "nod",
    label: "Nod",
    description: "Affirmative double head nod.",
    defaultLoop: false,
  },
  {
    id: "shake_head",
    label: "Shake Head",
    description: "Gentle side-to-side head shake.",
    defaultLoop: false,
  },
  {
    id: "ponder",
    label: "Ponder",
    description: "Head sway with wandering eye gaze and hand raised thoughtfully.",
    defaultLoop: false,
  },
  {
    id: "laugh_forward",
    label: "Laugh Forward",
    description: "Happy laugh with gentle forward lean and hand gesture.",
    defaultLoop: false,
  },
  {
    id: "laugh_back",
    label: "Laugh Back",
    description: "Happy laugh leaning back with shoulder shake.",
    defaultLoop: false,
  },
] as const;

export type BridgeAuxTextureSlot =
  | "normal"
  | "id"
  | "hairMask"
  | "het"
  | "lightDetail"
  | "skinLut"
  | "other";

export interface BridgeAuxTextureEntry {
  slot: BridgeAuxTextureSlot;
  relativePath: string;
  filename: string;
}

export type BridgeClipCategory =
  | "idle"
  | "walk"
  | "run"
  | "emote"
  | "combat"
  | "other";

export interface BridgeCharacterClipEntry {
  id: string;
  name: string;
  category: BridgeClipCategory;
  path: string;
  format: "glb" | "vmd" | "bvmd";
  loop?: boolean;
  durationSec?: number;
  sourceGame?: "wuwa" | "nte" | "ake" | "mongil";
}

export interface BridgeCatalogEntry {
  id: string;
  upstreamId: number;
  game: "wuwa" | "nte" | "ake" | "mongil";
  slug: string;
  name: string;
  isSkin: boolean;
  baseCharacterName?: string;
  element: string;
  weaponType: string;
  gender: string;
  rarity: number;
  format: "pmx" | "bpmx" | "glb" | "gltf";
  modelPath: string;
  portraitPath?: string;
  faceMeshPath?: string;
  faceRigPath?: string;
  idleClipPath?: string;
  clips?: BridgeCharacterClipEntry[];
  auxTextures: BridgeAuxTextureEntry[];
  exception?: boolean;
  source: {
    repo: string;
    directory: string;
    pulledAt: string;
  };
}

export interface CharacterVariantInfo {
  variantId: string;
  kind: "variant" | "skin";
  characterId: string;
  name: string;
  status: string;
  modelPath: string;
  format: "pmx" | "bpmx" | "glb" | "gltf";
  parentId?: string;
  requestId?: string;
  createdAt?: string;
  notes?: string;
  catalogEntryId?: string;
}

export interface MotionClipInfo {
  clipId: string;
  name: string;
  format: "vmd" | "bvmd" | "glb";
  scope: "shared" | "character";
  relativePath: string;
  sizeBytes: number;
  category?: BridgeClipCategory;
  characterId?: string;
  sourceGame?: "wuwa" | "nte" | "ake" | "mongil";
}

export interface SpeakingKeyframe {
  time_ms: number;
  viseme?: string;
  amplitude?: number;
}

export type BridgeBodyPartId =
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

export type BridgeInteractionEventType =
  | "on_part_clicked"
  | "on_part_petted"
  | "on_drag_start"
  | "on_drag_end";

export interface BridgeInteractionEvent {
  id: number;
  type: BridgeInteractionEventType;
  part: BridgeBodyPartId | null;
  timestampMs: number;
  pointer: { x: number; y: number };
  worldPoint?: { x: number; y: number; z: number };
  characterPosition?: { x: number; y: number; z: number };
}

export type ViewportRpcMethod =
  | "load_character"
  | "play_animation"
  | "set_expression"
  | "set_speaking_state"
  | "move_character"
  | "set_camera"
  | "get_viewer_state"
  | "capture_frame"
  | "get_rig_diagnostics"
  | "set_character_rotation"
  | "avatar_perform"
  | "set_avatar_mode";

export interface LoadCharacterParams {
  characterId: string;
  variantId?: string;
  entry: BridgeCatalogEntry;
}

export interface LoadCharacterResult {
  loaded: boolean;
  characterId: string;
  variantId: string | null;
  name: string;
  format: string;
  stats: {
    meshCount: number;
    vertexCount: number;
    materialCount: number;
    boneCount: number;
    morphCount: number;
    loadMs: number;
    auxBoundCount?: number;
  };
  morphCount: number;
  availableVisemes: string[];
}

export interface PlayAnimationParams {
  kind: "builtin" | "motion_file";
  clipId: string;
  loop?: boolean;
  blendMs?: number;
  motionUrl?: string;
  format?: "vmd" | "bvmd" | "glb";
  displayName?: string;
  sourceGame?: "wuwa" | "nte" | "ake" | "mongil";
  sourceCharacterId?: string;
}

export interface PlayAnimationResult {
  clipId: string;
  kind: "builtin" | "motion_file";
  animState: "idle" | "reacting" | "speaking" | "custom_motion";
  loop: boolean;
  blendMs: number;
  durationSec?: number;
}

export interface SetExpressionParams {
  preset: string;
  weight?: number;
  durationMs?: number;
}

export interface SetExpressionResult {
  preset: string;
  weight: number;
  durationMs: number | null;
  appliedMorphs: Record<string, number>;
}

export interface SetSpeakingStateParams {
  active: boolean;
  amplitude?: number;
  viseme?: string;
  weights?: Record<string, number>;
  keyframes?: SpeakingKeyframe[];
  durationMs?: number;
}

export interface SetSpeakingStateResult {
  active: boolean;
  mode: "idle" | "simulated" | "amplitude" | "viseme" | "keyframes";
  amplitude: number;
  vowels: Record<"a" | "i" | "u" | "e" | "o", number>;
  mappedMorphs: Partial<Record<"a" | "i" | "u" | "e" | "o", string>>;
}

export interface MoveCharacterParams {
  x: number;
  y: number;
  scale?: number;
  coordinateSpace?: "normalized" | "pixels" | "world";
}

export interface ScreenRectInfo {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MoveCharacterResult {
  position: { x: number; y: number; z: number };
  normalizedPosition: { x: number; y: number } | null;
  scale: number;
  screenRect: ScreenRectInfo | null;
}

export interface SetCameraParams {
  preset: BridgeCameraPreset;
  animate?: boolean;
}

export interface CameraStateInfo {
  alpha: number;
  beta: number;
  radius: number;
  target: { x: number; y: number; z: number };
}

export interface SetCameraResult {
  preset: BridgeCameraPreset;
  camera: CameraStateInfo;
}

export interface CaptureFrameParams {
  maxWidth?: number;
  format?: "png" | "jpeg";
  quality?: number;
}

export interface CaptureFrameResult {
  dataBase64: string;
  mimeType: string;
  width: number;
  height: number;
}

export interface ViewerStateResult {
  connected: true;
  runtime: "tauri" | "browser";
  viewport: { width: number; height: number };
  activeCharacter: {
    id: string;
    name: string;
    variantId: string | null;
    format: string;
    boneCount: number;
    morphCount: number;
  } | null;
  transform: {
    position: { x: number; y: number; z: number };
    normalizedPosition: { x: number; y: number } | null;
    rotationDeg: { x: number; y: number; z: number };
    scale: number;
    screenRect: ScreenRectInfo | null;
  } | null;
  camera: CameraStateInfo;
  companion: {
    animState: "idle" | "reacting" | "speaking" | "custom_motion";
    activeReaction: string | null;
    lookAtEnabled: boolean;
    hitboxesVisible: boolean;
    hoveredPart: BridgeBodyPartId | null;
    isDraggingCharacter: boolean;
    speakingSimulated: boolean;
  };
  lipSync: SetSpeakingStateResult;
  expression: {
    activePreset: string;
    morphValues: Record<string, number>;
  };
  motion: {
    hasMotion: boolean;
    name: string | null;
    isPlaying: boolean;
    currentTime: number;
    duration: number;
    speed: number;
    loop: boolean;
  };
  render: {
    backdrop: "dark" | "light" | "transparent";
    shaderMode: "toon" | "raw";
    lightingPreset: string | null;
    physicsEnabled: boolean;
    idleEnabled: boolean;
    outlinesEnabled: boolean;
    wireframe: boolean;
    controlsVisible: boolean;
  };
}

export interface SetCharacterRotationParams {
  xDeg?: number;
  yDeg?: number;
  zDeg?: number;
  hitboxesVisible?: boolean;
  physicsEnabled?: boolean;
}

export interface SetCharacterRotationResult {
  rotationDeg: { x: number; y: number; z: number };
  hitboxesVisible: boolean;
}

export interface AvatarPerformParams {
  expression?: BridgeExpressionPresetId | string;
  expressionWeight?: number;
  gesture?: string;
  gestureLoop?: boolean;
  audioUrl?: string;
  audioBase64?: string;
  audioMimeType?: string;
  keyframes?: SpeakingKeyframe[];
  speaking?: boolean;
  amplitude?: number;
  durationMs?: number;
  caption?: string;
}

export interface AvatarPerformResult {
  ok: boolean;
  characterId: string | null;
  expression: string | null;
  gesture: string | null;
  audioStarted: boolean;
  lipSyncMode: "idle" | "simulated" | "amplitude" | "viseme" | "keyframes";
  durationMs: number | null;
}

export interface SetAvatarModeParams {
  enabled: boolean;
  transparent?: boolean;
  lockCamera?: boolean;
  preset?: BridgeCameraPreset;
  demo?: boolean;
}

export interface SetAvatarModeResult {
  enabled: boolean;
  cameraLocked: boolean;
  preset: BridgeCameraPreset;
  demo: boolean;
}

export interface RigHitboxDiagnostic {
  part: BridgeBodyPartId;
  boneName: string;
  worldCenter: { x: number; y: number; z: number };
  worldSize: { x: number; y: number; z: number };
}

export interface RigMeshDiagnostic {
  name: string;
  vertexCount: number;
  worldCenter: { x: number; y: number; z: number };
  worldExtent: { x: number; y: number; z: number };
  parentName: string | null;
  skeletonName: string | null;
  hasMorphTargets: boolean;
}

export interface RigDiagnosticsResult {
  loaded: boolean;
  characterId: string | null;
  name: string | null;
  format: string | null;
  boneCount: number;
  meshCount: number;
  rootPosition: { x: number; y: number; z: number };
  rootRotationDeg: { x: number; y: number; z: number };
  scale: number;
  bounds: {
    min: { x: number; y: number; z: number };
    max: { x: number; y: number; z: number };
    center: { x: number; y: number; z: number };
    height: number;
  } | null;
  headBoneName: string | null;
  headBoneWorldPos: { x: number; y: number; z: number } | null;
  hitboxes: {
    bound: RigHitboxDiagnostic[];
    missing: BridgeBodyPartId[];
  };
  meshes: RigMeshDiagnostic[];
  sampleBoneNames: string[];
}

export interface BridgeHelloMessage {
  type: "bridge_hello";
  protocol: typeof MCP_BRIDGE_PROTOCOL;
  version: typeof MCP_BRIDGE_VERSION;
  role: "hub";
  viewportConnected: boolean;
}

export interface ViewportReadyMessage {
  type: "viewport_ready";
  runtime: "tauri" | "browser";
  viewport: { width: number; height: number };
  activeCharacterId: string | null;
  activeVariantId: string | null;
}

export interface ViewportStatusMessage {
  type: "viewport_status";
  connected: boolean;
  runtime: "tauri" | "browser" | null;
}

export interface RpcRequestMessage {
  type: "rpc_request";
  id: string;
  method: ViewportRpcMethod;
  params: Record<string, unknown>;
}

export type RpcResponseMessage =
  | {
      type: "rpc_response";
      id: string;
      ok: true;
      result: unknown;
    }
  | {
      type: "rpc_response";
      id: string;
      ok: false;
      error: {
        code: string;
        message: string;
      };
    };

export interface InteractionEventMessage {
  type: "interaction_event";
  event: BridgeInteractionEvent;
}

export type BridgeMessage =
  | BridgeHelloMessage
  | ViewportReadyMessage
  | ViewportStatusMessage
  | RpcRequestMessage
  | RpcResponseMessage
  | InteractionEventMessage;
