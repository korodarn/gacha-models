import {
  type ChangeEvent,
  type DragEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import type {
  AssetCatalog,
  AuxTextureSlot,
  CharacterCatalogEntry,
  ClipCategory,
  MotionIndexEntry,
  MotionsIndex,
  VariantCatalogEntry,
  VariantsIndex,
} from "./types/catalog";
import {
  buildBaseCharacterGroups,
  filterCharacterGroups,
} from "./viewer/catalogFilter";
import { FloatingHudWindow } from "./components/FloatingHudWindow";
import { PullModelsModal } from "./components/PullModelsModal";
import {
  type AppErrorNotice,
  classifyErrorArea,
  DEFAULT_VIEWER_LOG_PATH,
  formatCopyableLogRef,
  type LogArea,
  postErrorLog,
} from "./utils/errorLog";
import {
  type McpBridgeStatus,
  McpViewportBridge,
} from "./platform/mcpBridge";
import {
  BROWSER_CAPABILITIES,
  getAssetsBaseUrl,
  getOverlayCapabilities,
  isTauriRuntime,
  type OverlayCapabilities,
  quitOverlayApp,
  type ScreenRect,
  setAlwaysOnTop as setNativeAlwaysOnTop,
  setClickThroughEnabled as setNativeClickThrough,
  setInteractiveRegions,
  subscribeOverlayTrayEvents,
} from "./platform/overlayBridge";
import { EXPRESSION_PRESETS, VOWEL_VISEMES } from "./viewer/expressions";
import {
  LIGHTING_PRESETS,
  type LightingPresetId,
} from "./viewer/lightingPresets";
import type {
  BackdropMode,
  BodyPartId,
  CameraPreset,
  CompanionStateSnapshot,
  ExpressionPresetId,
  InteractionEvent,
  MotionPlaybackState,
  StandingPoseId,
} from "./viewer/types";
import { type LoadedCharacterInfo, ViewerEngine } from "./viewer/viewerEngine";
import {
  DEFAULT_WUWA_SHADER_SETTINGS,
  type WuWaShaderSettings,
} from "./viewer/wuwaToonPlugin";
import { SyncedAudioLipSync } from "./viewer/audioLipSync";
import {
  AVATAR_DEMO_PHASES,
  ZHUANG_FANGYI_ID,
} from "./viewer/avatarDemo";

const INITIAL_URL_PARAMS =
  typeof window !== "undefined"
    ? new URLSearchParams(window.location.search)
    : null;
const INITIAL_AVATAR_MODE = INITIAL_URL_PARAMS?.get("mode") === "avatar";
const INITIAL_AVATAR_DEMO =
  INITIAL_AVATAR_MODE &&
  (INITIAL_URL_PARAMS?.get("demo") === "1" ||
    INITIAL_URL_PARAMS?.get("demo") === "true");
const INITIAL_URL_BG = INITIAL_URL_PARAMS?.get("bg");
const INITIAL_URL_BG_COLOR = INITIAL_URL_PARAMS?.get("bgColor")?.trim() || null;
const INITIAL_URL_CHARACTER = INITIAL_URL_PARAMS?.get("character");
const INITIAL_URL_RADIUS_SCALE = (() => {
  const raw = INITIAL_URL_PARAMS?.get("radiusScale");
  if (!raw) return undefined;
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) && n > 0.15 && n < 2.5 ? n : undefined;
})();
const INITIAL_URL_TARGET_Y = (() => {
  const raw = INITIAL_URL_PARAMS?.get("targetY");
  if (!raw) return undefined;
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) && n > 0.1 && n < 1.2 ? n : undefined;
})();

const IS_TAURI = isTauriRuntime();
const ASSETS_BASE_URL = getAssetsBaseUrl();

const AUX_SLOT_LABELS: Record<AuxTextureSlot, string> = {
  normal: "Normal (_N)",
  id: "Material ID (_ID)",
  hairMask: "Hair Mask (_HM)",
  het: "Face/Eye SDF (_HET)",
  lightDetail: "Light Detail (_LD)",
  skinLut: "Skin LUT (_Skin)",
  other: "Extra Maps",
};

const AUX_SLOT_ORDER: AuxTextureSlot[] = [
  "normal",
  "id",
  "hairMask",
  "het",
  "lightDetail",
  "skinLut",
  "other",
];

const INITIAL_MOTION_STATE: MotionPlaybackState = {
  hasMotion: false,
  name: null,
  isPlaying: false,
  currentTime: 0,
  duration: 0,
  speed: 1,
  loop: true,
};

const INITIAL_COMPANION_STATE: CompanionStateSnapshot = {
  animState: "idle",
  activeReaction: null,
  lookAtEnabled: true,
  lookAtHeadWeight: 1.0,
  lookAtEyeWeight: 1.0,
  hitboxesVisible: false,
  hoveredPart: null,
  isDraggingCharacter: false,
  speakingSimulated: false,
};

function encodeStorePath(relPath: string): string {
  return (
    ASSETS_BASE_URL +
    "/" +
    relPath
      .split("/")
      .filter(Boolean)
      .map((seg) => encodeURIComponent(seg))
      .join("/")
  );
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function App() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<ViewerEngine | null>(null);
  const mcpBridgeRef = useRef<McpViewportBridge | null>(null);
  const audioLipSyncRef = useRef<SyncedAudioLipSync | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const hasAutoLoadedRef = useRef(false);
  const loadSeqRef = useRef(0);

  const [catalog, setCatalog] = useState<CharacterCatalogEntry[]>([]);
  const [variantsIndex, setVariantsIndex] = useState<VariantCatalogEntry[]>([]);
  const [motionsIndex, setMotionsIndex] = useState<MotionsIndex>({
    generatedAt: "",
    shared: [],
    byCharacter: {},
    retargetableGlb: [],
  });
  const [clipCategoryFilter, setClipCategoryFilter] = useState<
    "all" | ClipCategory
  >("all");
  const [clipSearch, setClipSearch] = useState("");
  const [activeClipId, setActiveClipId] = useState<string | null>(null);
  const [catalogFilter, setCatalogFilter] = useState("");
  const [cardVariantByCharId, setCardVariantByCharId] = useState<Record<string, string>>({});
  const [hotReloadNotice, setHotReloadNotice] = useState<string | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeVariantId, setActiveVariantId] = useState<string | null>(null);
  const [activeInfo, setActiveInfo] = useState<LoadedCharacterInfo | null>(null);
  const [mcpEnabled, setMcpEnabled] = useState(() => {
    if (typeof window === "undefined") return true;
    return new URLSearchParams(window.location.search).get("mcp") !== "off";
  });
  const [mcpStatus, setMcpStatus] = useState<McpBridgeStatus>({
    state: "connecting",
    url: "ws://127.0.0.1:17890",
    lastCommand: null,
    lastCommandAtMs: null,
  });

  const [railOpen, setRailOpen] = useState(true);
  const [toolbarCollapsed, setToolbarCollapsed] = useState(false);
  const [motionCollapsed, setMotionCollapsed] = useState(false);
  const [inspectorCollapsed, setInspectorCollapsed] = useState(false);
  const [panelOpen, setPanelOpen] = useState(true);
  const [panelTab, setPanelTab] = useState<
    "companion" | "clips" | "expressions" | "shader" | "info"
  >("companion");
  const [companionState, setCompanionState] = useState<CompanionStateSnapshot>(
    INITIAL_COMPANION_STATE
  );
  const [interactionLog, setInteractionLog] = useState<InteractionEvent[]>([]);

  const [backdrop, setBackdrop] = useState<BackdropMode>(() => {
    if (
      INITIAL_URL_BG === "dark" ||
      INITIAL_URL_BG === "light" ||
      INITIAL_URL_BG === "transparent"
    ) {
      return INITIAL_URL_BG;
    }
    if (INITIAL_AVATAR_MODE) return "transparent";
    return IS_TAURI ? "transparent" : "dark";
  });
  const [avatarMode, setAvatarMode] = useState(INITIAL_AVATAR_MODE);
  const [avatarDemo, setAvatarDemo] = useState(INITIAL_AVATAR_DEMO);
  const [avatarDemoPaused, setAvatarDemoPaused] = useState(false);
  const [avatarDemoIndex, setAvatarDemoIndex] = useState(0);
  const [avatarDemoProgress, setAvatarDemoProgress] = useState(0);
  const [avatarMcpCaption, setAvatarMcpCaption] = useState<string | null>(null);
  const prevBackdropBeforeAvatarRef = useRef<BackdropMode | null>(null);
  const [overlayCaps, setOverlayCaps] =
    useState<OverlayCapabilities>(BROWSER_CAPABILITIES);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [clickThroughEnabled, setClickThroughEnabled] = useState(true);
  const [alwaysOnTop, setAlwaysOnTop] = useState(true);
  const [characterScale, setCharacterScale] = useState(1.0);
  const [characterRotation, setCharacterRotation] = useState({
    x: 0,
    y: 0,
    z: 0,
  });
  const [outlinesEnabled, setOutlinesEnabled] = useState(true);
  const [wireframe, setWireframe] = useState(false);
  const [physicsEnabled, setPhysicsEnabled] = useState(false);
  const [physicsBusy, setPhysicsBusy] = useState(false);
  const [idleEnabled, setIdleEnabled] = useState(true);
  const [shaderSettings, setShaderSettings] = useState<WuWaShaderSettings>(
    () => ({ ...DEFAULT_WUWA_SHADER_SETTINGS })
  );
  const [activeLightingPreset, setActiveLightingPreset] =
    useState<LightingPresetId | null>("daylight");

  const [motionState, setMotionState] =
    useState<MotionPlaybackState>(INITIAL_MOTION_STATE);
  const [isDragOver, setIsDragOver] = useState(false);

  const [activePreset, setActivePreset] = useState<string>("neutral");
  const [morphValues, setMorphValues] = useState<Record<string, number>>({});
  const [morphFilter, setMorphFilter] = useState("");

  const [loadingLabel, setLoadingLabel] = useState<string | null>(null);
  const [loadPercent, setLoadPercent] = useState<number | null>(null);
  const [pullModalOpen, setPullModalOpen] = useState(false);
  const [errorNotice, setErrorNotice] = useState<AppErrorNotice | null>(null);
  const [copiedLogRef, setCopiedLogRef] = useState(false);

  const pulledIds = useMemo(
    () => new Set(catalog.map((entry) => entry.id)),
    [catalog]
  );

  const clearErrorNotice = useCallback(() => {
    setErrorNotice(null);
    setCopiedLogRef(false);
  }, []);

  const reportError = useCallback(
    (area: LogArea, message: string, details?: string) => {
      const timestamp = new Date().toISOString();
      const id = `${timestamp}-${Math.random().toString(36).slice(2, 8)}`;
      setCopiedLogRef(false);
      setErrorNotice({
        id,
        area,
        timestamp,
        message,
        details,
        logPath: DEFAULT_VIEWER_LOG_PATH,
      });
      void postErrorLog(ASSETS_BASE_URL, {
        area,
        level: "error",
        timestamp,
        message,
        details,
      }).then((resolvedPath) => {
        if (!resolvedPath) return;
        setErrorNotice((prev) =>
          prev && prev.id === id ? { ...prev, logPath: resolvedPath } : prev
        );
      });
    },
    []
  );

  const latestStateRef = useRef({
    catalog,
    selectedId,
    activeVariantId,
    activeInfo,
    backdrop,
    shaderSettings,
    activeLightingPreset,
    physicsEnabled,
    idleEnabled,
    outlinesEnabled,
    wireframe,
    controlsVisible,
  });
  latestStateRef.current = {
    catalog,
    selectedId,
    activeVariantId,
    activeInfo,
    backdrop,
    shaderSettings,
    activeLightingPreset,
    physicsEnabled,
    idleEnabled,
    outlinesEnabled,
    wireframe,
    controlsVisible,
  };
  const avatarModeRef = useRef(avatarMode);
  avatarModeRef.current = avatarMode;

  const loadCharacterEntry = useCallback(
    async (
      entry: CharacterCatalogEntry,
      variantId: string | null = null,
      options?: { selectId?: string }
    ): Promise<LoadedCharacterInfo | null> => {
      const engine = engineRef.current;
      if (!engine) return null;

      const seq = ++loadSeqRef.current;
      setSelectedId(options?.selectId ?? entry.id);
      setActiveVariantId(variantId);
      setLoadingLabel(`Loading ${entry.name}…`);
      setLoadPercent(null);
      clearErrorNotice();
      setActiveClipId(null);
      setActivePreset("neutral");
      setMorphValues({});

      try {
        const info = await engine.loadCharacter(
          entry,
          ASSETS_BASE_URL,
          (loaded, total) => {
            if (seq !== loadSeqRef.current) return;
            if (total > 0) {
              setLoadPercent(Math.min(100, Math.round((loaded / total) * 100)));
            }
          }
        );

        if (seq !== loadSeqRef.current) {
          return info;
        }

        if (info) {
          setActiveInfo(info);
          latestStateRef.current.activeInfo = info;
        }
        latestStateRef.current.activeVariantId = variantId;
        setLoadingLabel(null);
        setLoadPercent(null);
        mcpBridgeRef.current?.sendReadyUpdate();
        if (
          info &&
          avatarModeRef.current &&
          typeof window !== "undefined" &&
          window.parent !== window
        ) {
          window.parent.postMessage(
            { type: "avatar.ready", characterId: info.entry.id },
            "*"
          );
        }
        return info;
      } catch (err) {
        if (seq === loadSeqRef.current) {
          setLoadingLabel(null);
          setLoadPercent(null);
          const msg = `Failed to load ${entry.name}: ${(err as Error).message}`;
          reportError(
            classifyErrorArea(msg, "adapter"),
            msg,
            err instanceof Error ? err.stack : undefined
          );
        }
        throw err;
      }
    },
    []
  );

  const fetchCatalog = useCallback(async (silent = false) => {
    if (!silent) {
      setCatalogLoading(true);
    }
    try {
      const [catRes, varRes, motRes] = await Promise.all([
        fetch(`${ASSETS_BASE_URL}/catalog.json`, { cache: "no-store" }),
        fetch(`${ASSETS_BASE_URL}/variants-index.json`, { cache: "no-store" }).catch(
          () => null
        ),
        fetch(`${ASSETS_BASE_URL}/motions-index.json`, { cache: "no-store" }).catch(
          () => null
        ),
      ]);

      if (catRes.status === 404) {
        setCatalog([]);
        setSelectedId(null);
      } else if (!catRes.ok) {
        throw new Error(`Catalog fetch failed (${catRes.status} ${catRes.statusText})`);
      } else {
        const data = (await catRes.json()) as AssetCatalog;
        const entries = Array.isArray(data.characters) ? data.characters : [];
        setCatalog(entries);
        setSelectedId((prev) => {
          if (prev && entries.some((entry) => entry.id === prev)) return prev;
          return entries[0]?.id ?? null;
        });
      }

      if (varRes && varRes.ok) {
        const vData = (await varRes.json()) as VariantsIndex;
        const nextVariants = Array.isArray(vData.variants) ? vData.variants : [];
        setVariantsIndex((prev) => {
          if (silent && nextVariants.length > prev.length) {
            const added = nextVariants.find(
              (nv) =>
                !prev.some(
                  (pv) =>
                    pv.characterId === nv.characterId &&
                    pv.variantId === nv.variantId
                )
            );
            if (added) {
              setHotReloadNotice(`New variant: ${added.name} (${added.characterId})`);
            }
          }
          return nextVariants;
        });
      }

      if (motRes && motRes.ok) {
        const mData = (await motRes.json()) as MotionsIndex;
        setMotionsIndex({
          generatedAt: mData.generatedAt ?? "",
          shared: Array.isArray(mData.shared) ? mData.shared : [],
          byCharacter:
            mData.byCharacter && typeof mData.byCharacter === "object"
              ? mData.byCharacter
              : {},
          retargetableGlb: Array.isArray(mData.retargetableGlb)
            ? mData.retargetableGlb
            : [],
        });
      }

      if (!silent) {
        clearErrorNotice();
      }
    } catch (err) {
      if (!silent) {
        const msg = (err as Error).message;
        reportError(
          classifyErrorArea(msg, "puller"),
          msg,
          err instanceof Error ? err.stack : undefined
        );
      }
    } finally {
      if (!silent) {
        setCatalogLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void fetchCatalog(false);
  }, [fetchCatalog]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    let es: EventSource | null = null;
    let sseConnected = false;

    if (!IS_TAURI && typeof EventSource !== "undefined") {
      es = new EventSource(`${ASSETS_BASE_URL}/__watch`);
      es.addEventListener("connected", () => {
        sseConnected = true;
      });
      es.addEventListener("catalog-changed", () => {
        void fetchCatalog(true);
      });
      es.onerror = () => {
        sseConnected = false;
      };
    }

    const pollTimer = window.setInterval(() => {
      if (sseConnected) return;
      if (document.visibilityState !== "visible") return;
      void fetchCatalog(true);
    }, 5000);

    return () => {
      window.clearInterval(pollTimer);
      es?.close();
    };
  }, [fetchCatalog]);

  useEffect(() => {
    if (!hotReloadNotice) return;
    const t = window.setTimeout(() => setHotReloadNotice(null), 5000);
    return () => window.clearTimeout(t);
  }, [hotReloadNotice]);

  useEffect(() => {
    const onWinError = (event: ErrorEvent) => {
      const msg = event.message || "Uncaught window error";
      const details = event.error instanceof Error ? event.error.stack : undefined;
      void postErrorLog(ASSETS_BASE_URL, {
        area: classifyErrorArea(msg, "viewer"),
        level: "error",
        timestamp: new Date().toISOString(),
        message: msg,
        details,
      });
    };
    const onUnhandled = (event: PromiseRejectionEvent) => {
      const reason =
        event.reason instanceof Error
          ? event.reason.stack || event.reason.message
          : String(event.reason);
      void postErrorLog(ASSETS_BASE_URL, {
        area: classifyErrorArea(reason, "viewer"),
        level: "unhandledrejection",
        timestamp: new Date().toISOString(),
        message: reason,
      });
    };
    window.addEventListener("error", onWinError);
    window.addEventListener("unhandledrejection", onUnhandled);
    return () => {
      window.removeEventListener("error", onWinError);
      window.removeEventListener("unhandledrejection", onUnhandled);
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const engine = new ViewerEngine(canvas);
    engine.setMotionStateListener(setMotionState);
    engine.setCompanionStateListener(setCompanionState);
    engine.setInteractionListener((evt) => {
      setInteractionLog((prev) => [evt, ...prev].slice(0, 12));
      mcpBridgeRef.current?.pushInteraction(evt);
    });
    engine.setCharacterScaleListener((scale) => {
      setCharacterScale(scale);
    });
    engine.setCharacterRotationListener((rot) => {
      setCharacterRotation(rot);
    });
    engine.setExpressionChangeListener((preset, morphs) => {
      setActivePreset(preset);
      setMorphValues(morphs);
    });
    engineRef.current = engine;
    hasAutoLoadedRef.current = false;

    const bridge = new McpViewportBridge({
      enabled: mcpEnabled,
      getReadyPayload: () => {
        const snap = latestStateRef.current;
        return {
          runtime: IS_TAURI ? "tauri" : "browser",
          viewport: engine.getViewportDimensions(),
          activeCharacterId: snap.activeInfo?.entry.id ?? null,
          activeVariantId: snap.activeVariantId,
        };
      },
      onStatusChange: (status) => {
        setMcpStatus(status);
      },
      onError: (message, details) => {
        reportError("mcp", message, details);
      },
      handlers: {
        load_character: async (params) => {
          hasAutoLoadedRef.current = true;
          const variantId = params.variantId ?? null;
          const selectId = latestStateRef.current.catalog.some(
            (c) => c.id === params.entry.id
          )
            ? params.entry.id
            : params.characterId;
          const info = await loadCharacterEntry(
            params.entry as CharacterCatalogEntry,
            variantId,
            { selectId }
          );
          if (!info) {
            throw new Error("Character load was superseded or aborted.");
          }
          const morphSet = new Set(info.morphNames);
          const availableVisemes = VOWEL_VISEMES.flatMap((v) => {
            const match = v.candidates.find((c) => morphSet.has(c));
            return match ? [match] : [];
          });
          return {
            loaded: true,
            characterId: params.characterId,
            variantId,
            name: info.entry.name,
            format: info.stats.format,
            stats: {
              meshCount: info.stats.meshCount,
              vertexCount: info.stats.vertexCount,
              materialCount: info.stats.materialCount,
              boneCount: info.stats.boneCount,
              morphCount: info.stats.morphCount,
              loadMs: info.stats.loadMs,
              auxBoundCount: info.stats.auxBoundCount,
            },
            morphCount: info.morphNames.length,
            availableVisemes,
          };
        },
        play_animation: async (params) => {
          if (params.kind === "motion_file") {
            if (!params.motionUrl || !params.format) {
              throw new Error(
                "Missing motionUrl or format for motion_file animation."
              );
            }
            const state = await engine.loadMotionFromUrl(
              encodeStorePath(params.motionUrl),
              params.displayName ?? params.clipId,
              params.format,
              {
                loop: params.loop,
                blendMs: params.blendMs,
                sourceGame: params.sourceGame,
                sourceCharacterId: params.sourceCharacterId,
              }
            );
            return {
              clipId: params.clipId,
              kind: "motion_file",
              animState: engine.getCompanionStateSnapshot().animState,
              loop: state.loop,
              blendMs: params.blendMs ?? 180,
              durationSec: Number(state.duration.toFixed(3)),
            };
          }

          const res = engine.playBuiltinAnimation(params.clipId, {
            loop: params.loop,
            blendMs: params.blendMs,
          });
          return {
            clipId: params.clipId,
            kind: "builtin",
            animState: res.animState,
            loop: res.loop,
            blendMs: res.blendMs,
          };
        },
        set_expression: async (params) => {
          return engine.setExpression(
            params.preset,
            params.weight ?? 1.0,
            params.durationMs
          );
        },
        set_speaking_state: async (params) => {
          return engine.setSpeakingState({
            active: params.active,
            amplitude: params.amplitude,
            viseme: params.viseme,
            weights: params.weights,
            keyframes: params.keyframes,
            durationMs: params.durationMs,
          });
        },
        move_character: async (params) => {
          return engine.moveCharacter(
            params.x,
            params.y,
            params.scale,
            params.coordinateSpace ?? "normalized"
          );
        },
        set_camera: async (params) => {
          const camera = await engine.setCameraPresetAsync(
            params.preset,
            params.animate ?? true
          );
          return {
            preset: params.preset,
            camera,
          };
        },
        get_viewer_state: async () => {
          const snap = latestStateRef.current;
          return {
            connected: true,
            runtime: IS_TAURI ? "tauri" : "browser",
            viewport: engine.getViewportDimensions(),
            activeCharacter: snap.activeInfo
              ? {
                  id: snap.activeInfo.entry.id,
                  name: snap.activeInfo.entry.name,
                  variantId: snap.activeVariantId,
                  format: snap.activeInfo.stats.format,
                  boneCount: snap.activeInfo.stats.boneCount,
                  morphCount: snap.activeInfo.stats.morphCount,
                }
              : null,
            transform: engine.getCharacterTransform(),
            camera: engine.getCameraState(),
            companion: engine.getCompanionStateSnapshot(),
            lipSync: engine.getLipSyncSnapshot(),
            expression: engine.getExpressionState(),
            motion: engine.getMotionPlaybackState(),
            render: {
              backdrop: snap.backdrop,
              shaderMode: snap.shaderSettings.mode,
              lightingPreset: snap.activeLightingPreset,
              physicsEnabled: snap.physicsEnabled,
              idleEnabled: snap.idleEnabled,
              outlinesEnabled: snap.outlinesEnabled,
              wireframe: snap.wireframe,
              controlsVisible: snap.controlsVisible,
            },
          };
        },
        capture_frame: async (params) => {
          return engine.captureFrame({
            maxWidth: params.maxWidth,
            format: params.format,
            quality: params.quality,
          });
        },
        get_rig_diagnostics: async () => {
          return engine.getRigDiagnostics();
        },
        set_character_rotation: async (params) => {
          const cur = engine.getCharacterRotationDeg();
          const x = params.xDeg ?? cur.x;
          const y = params.yDeg ?? cur.y;
          const z = params.zDeg ?? cur.z;
          engine.setCharacterRotationDeg(x, y, z);
          setCharacterRotation({ x, y, z });
          if (typeof params.hitboxesVisible === "boolean") {
            engine.setHitboxesVisible(params.hitboxesVisible);
          }
          if (typeof params.physicsEnabled === "boolean") {
            await engine.setPhysicsEnabled(params.physicsEnabled);
            setPhysicsEnabled(params.physicsEnabled);
          }
          return {
            rotationDeg: engine.getCharacterRotationDeg(),
            hitboxesVisible: engine.getCompanionStateSnapshot().hitboxesVisible,
          };
        },
        avatar_perform: async (params) => {
          let appliedExpression: string | null = null;
          let appliedGesture: string | null = null;
          let audioStarted = false;

          if (typeof params.caption === "string") {
            setAvatarMcpCaption(params.caption.trim() || null);
          }

          if (params.expression) {
            const exprRes = engine.setExpression(
              params.expression,
              params.expressionWeight ?? 0.9,
              params.durationMs
            );
            appliedExpression = exprRes.preset;
          }

          if (params.gesture) {
            engine.playBuiltinAnimation(params.gesture, {
              loop: params.gestureLoop ?? false,
            });
            appliedGesture = params.gesture;
          }

          if (!audioLipSyncRef.current) {
            audioLipSyncRef.current = new SyncedAudioLipSync();
          }
          const lipAudio = audioLipSyncRef.current;

          if (params.audioUrl || params.audioBase64) {
            const kfs = params.keyframes;
            audioStarted = await lipAudio.play({
              url: params.audioUrl,
              base64: params.audioBase64,
              mimeType: params.audioMimeType,
              keyframes: kfs,
              onAmplitude: (active, amp, elapsedMs) => {
                if (!active) {
                  engine.setSpeakingState({ active: false });
                  return;
                }
                if (kfs && kfs.length > 0) {
                  let chosen = kfs[0];
                  for (let i = 0; i < kfs.length; i++) {
                    if (kfs[i].time_ms <= elapsedMs) chosen = kfs[i];
                    else break;
                  }
                  engine.setSpeakingState({
                    active: true,
                    amplitude: chosen.amplitude ?? amp,
                    viseme: chosen.viseme,
                  });
                } else {
                  engine.setSpeakingState({
                    active: true,
                    amplitude: amp,
                  });
                }
              },
              onEnded: () => {
                engine.setSpeakingState({ active: false });
              },
            });
          } else if (params.keyframes && params.keyframes.length > 0) {
            lipAudio.stop();
            engine.setSpeakingState({
              active: params.speaking ?? true,
              keyframes: params.keyframes,
              durationMs: params.durationMs,
            });
          } else if (typeof params.speaking === "boolean") {
            lipAudio.stop();
            engine.setSpeakingState({
              active: params.speaking,
              amplitude: params.amplitude,
              durationMs: params.durationMs,
            });
          }

          const snap = engine.getLipSyncSnapshot();
          return {
            ok: true,
            characterId: engine.getRigDiagnostics().characterId,
            expression: appliedExpression,
            gesture: appliedGesture,
            audioStarted,
            lipSyncMode: snap.mode,
            durationMs: params.durationMs ?? null,
          };
        },
        set_avatar_mode: async (params) => {
          const enabled = Boolean(params.enabled);
          const preset: CameraPreset = params.preset ?? "bust";
          const lockCamera = params.lockCamera ?? true;
          const demo = Boolean(params.demo);
          setAvatarMode(enabled);
          setAvatarDemo(enabled && demo);
          setAvatarDemoPaused(false);
          if (enabled) {
            if (params.transparent !== false) {
              setBackdrop("transparent");
            }
            engine.setCameraPreset(preset, false);
            engine.setCameraLocked(lockCamera);
          } else {
            audioLipSyncRef.current?.stop();
            engine.setSpeakingState({ active: false });
            engine.setCameraLocked(false);
            setAvatarMcpCaption(null);
          }
          return {
            enabled,
            cameraLocked: engine.isCameraLocked(),
            preset,
            demo: enabled && demo,
          };
        },
      },
    });
    mcpBridgeRef.current = bridge;

    return () => {
      hasAutoLoadedRef.current = false;
      audioLipSyncRef.current?.dispose();
      audioLipSyncRef.current = null;
      bridge.dispose();
      mcpBridgeRef.current = null;
      engine.setMotionStateListener(null);
      engine.setCompanionStateListener(null);
      engine.setInteractionListener(null);
      engine.setCharacterScaleListener(null);
      engine.setCharacterRotationListener(null);
      engine.setExpressionChangeListener(null);
      engine.dispose();
      engineRef.current = null;
    };
  }, [loadCharacterEntry]);

  useEffect(() => {
    mcpBridgeRef.current?.setEnabled(mcpEnabled);
  }, [mcpEnabled]);

  useEffect(() => {
    engineRef.current?.setBackdrop(backdrop);
  }, [backdrop]);

  useEffect(() => {
    engineRef.current?.setOutlinesEnabled(outlinesEnabled);
  }, [outlinesEnabled]);

  useEffect(() => {
    engineRef.current?.setWireframe(wireframe);
  }, [wireframe]);

  useEffect(() => {
    engineRef.current?.setProceduralIdleEnabled(idleEnabled);
  }, [idleEnabled]);

  useEffect(() => {
    engineRef.current?.setCharacterScale(characterScale);
  }, [characterScale]);

  useEffect(() => {
    if (!IS_TAURI) return;
    let active = true;
    void getOverlayCapabilities().then((caps) => {
      if (active) setOverlayCaps(caps);
    });

    let unlisten: (() => void) | null = null;
    void subscribeOverlayTrayEvents({
      onToggleControls: () => setControlsVisible((v) => !v),
      onSetClickThrough: (enabled) => setClickThroughEnabled(enabled),
      onSetAlwaysOnTop: (enabled) => setAlwaysOnTop(enabled),
    }).then((fn) => {
      if (active) {
        unlisten = fn;
      } else {
        fn();
      }
    });

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!IS_TAURI) return;
    let lastSig = "";

    const syncRegions = () => {
      const regions: ScreenRect[] = [];
      const charRect = engineRef.current?.getCharacterScreenRect(20);
      if (charRect && charRect.width > 0 && charRect.height > 0) {
        regions.push(charRect);
      }

      const interactiveEls = document.querySelectorAll<HTMLElement>(
        '[data-overlay-interactive="true"]'
      );
      interactiveEls.forEach((el) => {
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          regions.push({
            x: Math.floor(rect.left),
            y: Math.floor(rect.top),
            width: Math.ceil(rect.width),
            height: Math.ceil(rect.height),
          });
        }
      });

      const sig = regions
        .map((r) => `${r.x},${r.y},${r.width},${r.height}`)
        .join("|");
      if (sig === lastSig) return;
      lastSig = sig;
      void setInteractiveRegions(regions);
    };

    syncRegions();
    const timer = window.setInterval(syncRegions, 100);
    window.addEventListener("resize", syncRegions);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("resize", syncRegions);
    };
  }, [controlsVisible, railOpen, panelOpen, panelTab, errorNotice, activeInfo, pullModalOpen]);

  useEffect(() => {
    engineRef.current?.setShaderSettings(shaderSettings);
  }, [shaderSettings]);

  useEffect(() => {
    if (hasAutoLoadedRef.current || !engineRef.current || catalog.length === 0) {
      return;
    }
    hasAutoLoadedRef.current = true;
    const requestedId =
      INITIAL_URL_CHARACTER ||
      (INITIAL_AVATAR_MODE ? ZHUANG_FANGYI_ID : null);
    const target =
      (requestedId && catalog.find((entry) => entry.id === requestedId)) ||
      (selectedId && catalog.find((entry) => entry.id === selectedId)) ||
      catalog[0];
    if (target) {
      void loadCharacterEntry(target, null)
        .then(() => {
          if (INITIAL_AVATAR_MODE && engineRef.current) {
            if (
              INITIAL_URL_RADIUS_SCALE !== undefined ||
              INITIAL_URL_TARGET_Y !== undefined
            ) {
              engineRef.current.setBustFraming({
                radiusScale: INITIAL_URL_RADIUS_SCALE,
                targetY: INITIAL_URL_TARGET_Y,
              });
            }
            const applyAvatarFraming = () => {
              if (!engineRef.current) return;
              engineRef.current.setCameraPreset("bust", false);
              engineRef.current.setCameraLocked(true);
            };
            applyAvatarFraming();
            window.requestAnimationFrame(applyAvatarFraming);
          }
        })
        .catch(() => {});
    }
  }, [catalog, selectedId, loadCharacterEntry]);

  // Keep camera locked on torso-and-up and clear root background while avatarMode is active.
  useEffect(() => {
    const engine = engineRef.current;
    if (avatarMode) {
      const bg =
        INITIAL_URL_BG_COLOR || (backdrop === "transparent" ? "transparent" : "");
      document.documentElement.style.background = bg;
      document.body.style.background = bg;
    } else {
      document.documentElement.style.background = "";
      document.body.style.background = "";
    }
    if (!engine) return;
    if (avatarMode) {
      engine.setCameraPreset("bust", false);
      engine.setCameraLocked(true);
    } else {
      audioLipSyncRef.current?.stop();
      engine.setSpeakingState({ active: false });
      engine.setCameraLocked(false);
    }
  }, [avatarMode, backdrop]);

  // Loopback postMessage embed bridge while avatarMode is active.
  useEffect(() => {
    if (!avatarMode) return;

    const isAllowedOrigin = (origin: string): boolean => {
      if (origin === "null") return true;
      try {
        const parsed = new URL(origin);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          return false;
        }
        return (
          parsed.hostname === "127.0.0.1" ||
          parsed.hostname === "localhost" ||
          parsed.hostname === "[::1]"
        );
      } catch {
        return false;
      }
    };

    const handler = (event: MessageEvent) => {
      if (!isAllowedOrigin(event.origin)) return;
      const payload = event.data;
      if (!payload || typeof payload !== "object") return;
      const data = payload as Record<string, unknown>;
      if (typeof data.type !== "string") return;

      const engine = engineRef.current;
      if (!engine) return;

      switch (data.type) {
        case "avatar.speaking": {
          audioLipSyncRef.current?.stop();
          engine.setSpeakingState({
            active: Boolean(data.active),
            amplitude:
              typeof data.amplitude === "number" ? data.amplitude : undefined,
            viseme: typeof data.viseme === "string" ? data.viseme : undefined,
          });
          break;
        }
        case "avatar.perform": {
          if (typeof data.expression === "string") {
            engine.setExpression(
              data.expression,
              typeof data.expressionWeight === "number"
                ? data.expressionWeight
                : 0.9,
              typeof data.durationMs === "number" ? data.durationMs : undefined
            );
          }
          if (typeof data.gesture === "string") {
            engine.playBuiltinAnimation(data.gesture, {
              loop: data.gestureLoop === true,
            });
          }
          break;
        }
        case "avatar.character": {
          if (typeof data.characterId !== "string") break;
          const entry = latestStateRef.current.catalog.find(
            (item) => item.id === data.characterId
          );
          if (!entry) break;
          void loadCharacterEntry(entry, null)
            .then(() => {
              if (engineRef.current) {
                engineRef.current.setCameraPreset("bust", false);
                engineRef.current.setCameraLocked(true);
              }
            })
            .catch(() => {});
          break;
        }
        case "avatar.reset": {
          audioLipSyncRef.current?.stop();
          engine.setSpeakingState({ active: false });
          engine.setExpression("neutral", 0.9);
          engine.playBuiltinAnimation("idle", { loop: true });
          break;
        }
        default:
          break;
      }
    };

    window.addEventListener("message", handler);
    return () => {
      window.removeEventListener("message", handler);
    };
  }, [avatarMode, loadCharacterEntry]);

  // Run scripted avatar showcase loop when avatarDemo is active.
  useEffect(() => {
    if (!avatarMode || !avatarDemo || avatarDemoPaused) {
      return;
    }
    const engine = engineRef.current;
    if (!engine || !activeInfo) return;

    const phase = AVATAR_DEMO_PHASES[avatarDemoIndex % AVATAR_DEMO_PHASES.length];
    if (!audioLipSyncRef.current) {
      audioLipSyncRef.current = new SyncedAudioLipSync();
    }
    const lipAudio = audioLipSyncRef.current;

    lipAudio.stop();
    engine.setSpeakingState({ active: false });

    if (phase.expression) {
      engine.setExpression(
        phase.expression,
        phase.expressionWeight ?? 0.9,
        phase.durationMs + 200
      );
    }
    if (phase.gesture) {
      engine.playBuiltinAnimation(phase.gesture, { loop: false });
    }
    if (phase.audioUrl) {
      void lipAudio.play({
        url: phase.audioUrl,
        onAmplitude: (active, amp) => {
          engine.setSpeakingState(
            active ? { active: true, amplitude: amp } : { active: false }
          );
        },
        onEnded: () => {
          engine.setSpeakingState({ active: false });
        },
      });
    }

    const startedAt = performance.now();
    setAvatarDemoProgress(0);
    const progressTimer = window.setInterval(() => {
      const pct = Math.min(100, ((performance.now() - startedAt) / phase.durationMs) * 100);
      setAvatarDemoProgress(pct);
    }, 80);

    const nextTimer = window.setTimeout(() => {
      setAvatarDemoIndex((idx) => (idx + 1) % AVATAR_DEMO_PHASES.length);
    }, phase.durationMs);

    return () => {
      window.clearInterval(progressTimer);
      window.clearTimeout(nextTimer);
      lipAudio.stop();
      engine.setSpeakingState({ active: false });
    };
  }, [avatarMode, avatarDemo, avatarDemoPaused, avatarDemoIndex, activeInfo]);

  const enterAvatarDemo = useCallback(() => {
    const engine = engineRef.current;
    prevBackdropBeforeAvatarRef.current = backdrop;
    setAvatarDemoIndex(0);
    setAvatarDemoPaused(false);
    setAvatarMcpCaption(null);
    setAvatarMode(true);
    setAvatarDemo(true);
    if (engine) {
      const zf = catalog.find((entry) => entry.id === ZHUANG_FANGYI_ID);
      if (zf && activeInfo?.entry.id !== ZHUANG_FANGYI_ID) {
        void loadCharacterEntry(zf, null)
          .then(() => {
            engineRef.current?.setCameraPreset("bust", false);
            engineRef.current?.setCameraLocked(true);
          })
          .catch(() => {});
      } else {
        engine.setCameraPreset("bust", false);
        engine.setCameraLocked(true);
      }
    }
  }, [backdrop, catalog, activeInfo, loadCharacterEntry]);

  const exitAvatarMode = useCallback(() => {
    audioLipSyncRef.current?.stop();
    engineRef.current?.setSpeakingState({ active: false });
    engineRef.current?.setCameraLocked(false);
    engineRef.current?.playBuiltinAnimation("idle");
    engineRef.current?.setExpression("neutral", 0.9);
    setAvatarDemo(false);
    setAvatarMode(false);
    setAvatarDemoPaused(false);
    setAvatarMcpCaption(null);
    if (prevBackdropBeforeAvatarRef.current) {
      setBackdrop(prevBackdropBeforeAvatarRef.current);
      prevBackdropBeforeAvatarRef.current = null;
    }
  }, []);

  const handleTogglePhysics = async () => {
    const engine = engineRef.current;
    if (!engine || physicsBusy) return;
    const next = !physicsEnabled;
    setPhysicsBusy(true);
    try {
      await engine.setPhysicsEnabled(next);
      setPhysicsEnabled(next);
    } catch (err) {
      reportError(
        "viewer",
        `Physics toggle failed: ${(err as Error).message}`,
        err instanceof Error ? err.stack : undefined
      );
    } finally {
      setPhysicsBusy(false);
    }
  };

  const handleMotionFiles = async (files: FileList | File[]) => {
    const engine = engineRef.current;
    if (!engine) return;
    const list = Array.from(files).filter((f) => {
      const lower = f.name.toLowerCase();
      return (
        lower.endsWith(".vmd") ||
        lower.endsWith(".bvmd") ||
        lower.endsWith(".glb")
      );
    });
    if (list.length === 0) {
      reportError("viewer", "Please select or drop a .vmd, .bvmd, or .glb motion file.");
      return;
    }
    try {
      await engine.loadMotionFiles(list);
      setActiveClipId(null);
      clearErrorNotice();
    } catch (err) {
      reportError(
        "viewer",
        `Motion load failed: ${(err as Error).message}`,
        err instanceof Error ? err.stack : undefined
      );
    }
  };

  const handlePlayCatalogClip = async (clip: MotionIndexEntry) => {
    const engine = engineRef.current;
    if (!engine) return;
    try {
      await engine.loadMotionFromUrl(
        encodeStorePath(clip.path),
        clip.name,
        clip.format,
        {
          loop: clip.loop ?? true,
          sourceGame: clip.sourceGame,
          sourceCharacterId: clip.characterId,
        }
      );
      setActiveClipId(clip.clipId);
      clearErrorNotice();
    } catch (err) {
      reportError(
        "viewer",
        `Clip load failed (${clip.name}): ${(err as Error).message}`,
        err instanceof Error ? err.stack : undefined
      );
    }
  };

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      void handleMotionFiles(e.target.files);
    }
    e.target.value = "";
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!isDragOver) setIsDragOver(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (e.currentTarget === e.target) {
      setIsDragOver(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      void handleMotionFiles(e.dataTransfer.files);
    }
  };

  const handleApplyLightingPreset = (presetId: LightingPresetId) => {
    const preset = LIGHTING_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setActiveLightingPreset(presetId);
    setShaderSettings((prev) => ({
      ...prev,
      ...preset.settings,
    }));
    if (preset.recommendedBackdrop) {
      setBackdrop(preset.recommendedBackdrop);
    }
  };

  const updateShaderSetting = <K extends keyof WuWaShaderSettings>(
    key: K,
    value: WuWaShaderSettings[K]
  ) => {
    setActiveLightingPreset(null);
    setShaderSettings((prev) => ({ ...prev, [key]: value }));
  };

  const handleCameraPreset = (preset: CameraPreset) => {
    engineRef.current?.setCameraPreset(preset, true);
  };

  const handlePresetClick = (presetId: ExpressionPresetId) => {
    const engine = engineRef.current;
    if (!engine) return;
    const applied = engine.applyExpressionPreset(presetId);
    setActivePreset(presetId);
    setMorphValues(applied);
  };

  const handleMorphChange = (morphName: string, weight: number) => {
    engineRef.current?.setMorphWeight(morphName, weight);
    setMorphValues((prev) => {
      if (weight <= 0.001) {
        const next = { ...prev };
        delete next[morphName];
        return next;
      }
      return { ...prev, [morphName]: weight };
    });
  };

  const handleResetMorphs = () => {
    engineRef.current?.resetMorphs();
    setActivePreset("neutral");
    setMorphValues({});
  };

  const groupedAux = useMemo(() => {
    const map = new Map<AuxTextureSlot, string[]>();
    if (!activeInfo) return map;
    for (const tex of activeInfo.entry.auxTextures) {
      const list = map.get(tex.slot) ?? [];
      list.push(tex.filename);
      map.set(tex.slot, list);
    }
    return map;
  }, [activeInfo]);

  const availableVisemes = useMemo(() => {
    if (!activeInfo) return [];
    const morphSet = new Set(activeInfo.morphNames);
    return VOWEL_VISEMES.flatMap((v) => {
      const match = v.candidates.find((c) => morphSet.has(c));
      return match ? [{ id: v.id, label: v.label, morphName: match }] : [];
    });
  }, [activeInfo]);

  const filteredMorphs = useMemo(() => {
    if (!activeInfo) return [];
    const q = morphFilter.trim().toLowerCase();
    const list = q
      ? activeInfo.morphNames.filter((name) => name.toLowerCase().includes(q))
      : activeInfo.morphNames;
    return list;
  }, [activeInfo, morphFilter]);

  const characterGroups = useMemo(
    () => buildBaseCharacterGroups(catalog, variantsIndex),
    [catalog, variantsIndex]
  );

  const filteredCharacterGroups = useMemo(
    () => filterCharacterGroups(characterGroups, catalogFilter),
    [characterGroups, catalogFilter]
  );

  return (
    <div
      className={`viewport-shell backdrop-${backdrop}${IS_TAURI ? " tauri-overlay" : ""}${avatarMode ? " avatar-embed" : ""}`}
      style={
        avatarMode && INITIAL_URL_BG_COLOR
          ? { background: INITIAL_URL_BG_COLOR }
          : undefined
      }
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <canvas ref={canvasRef} className="viewer-canvas" />

      <input
        ref={fileInputRef}
        type="file"
        accept=".vmd,.bvmd,.glb"
        multiple
        hidden
        onChange={handleFileInputChange}
      />

      {/* Left Character Rail */}
      {controlsVisible && !avatarMode && (
        <FloatingHudWindow
          id="characters"
          title="Gacha Models"
          className="char-rail"
          defaultPos={{ x: 16, y: 16 }}
          defaultSize={{ width: 316, height: 460 }}
          minWidth={250}
          minHeight={140}
          collapsed={!railOpen}
          onToggleCollapse={() => setRailOpen((v) => !v)}
          headerExtra={
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <button
                type="button"
                className="pill-btn"
                title="Enter torso-up Avatar Demo mode (Zhuang Fangyi showcase loop)"
                onClick={enterAvatarDemo}
              >
                Avatar Demo
              </button>
              <button
                type="button"
                className="pill-btn"
                title="Pull or import characters from WuWa, NTE, AKE, or Mongil"
                onClick={() => setPullModalOpen(true)}
              >
                Pull / Import
              </button>
              <button
                type="button"
                className="icon-btn"
                title="Refresh catalog.json & variants"
                onClick={() => void fetchCatalog(false)}
              >
                ↻
              </button>
            </div>
          }
        >
          <div className="rail-body">
            {hotReloadNotice && (
              <div className="compare-notice" role="status">
                <span>{hotReloadNotice}</span>
              </div>
            )}
            <div className="loaded-status-bar" title={activeInfo?.entry.name ?? "No model loaded"}>
              <span className="loaded-status-label">Loaded</span>
              <span className="loaded-status-value">
                {activeInfo ? activeInfo.entry.name : "None"}
              </span>
              {activeInfo && (activeVariantId !== null || activeInfo.entry.isSkin) && (
                <span className="badge badge-skin">
                  {activeInfo.entry.isSkin ? "Skin" : "Variant"}
                </span>
              )}
            </div>
            <div className="rail-filter-row">
              <input
                type="search"
                className="rail-filter-input"
                aria-label="Filter characters by game, name, element, or weapon"
                placeholder="Filter (e.g. wuwa cha, fusion, sword)"
                value={catalogFilter}
                onChange={(e) => setCatalogFilter(e.target.value)}
              />
              {catalogFilter && (
                <button
                  type="button"
                  className="icon-btn rail-filter-clear"
                  title="Clear filter"
                  aria-label="Clear filter"
                  onClick={() => setCatalogFilter("")}
                >
                  ×
                </button>
              )}
            </div>
            {catalogLoading ? (
              <div className="empty-state">Loading local catalog…</div>
            ) : catalog.length === 0 ? (
              <div className="empty-state">
                <p>No local models found yet.</p>
                <code>npm run pull:wuwa -- --starter</code>
                <button
                  type="button"
                  className="pill-btn active"
                  onClick={() => void fetchCatalog(false)}
                >
                  Check Again
                </button>
              </div>
            ) : filteredCharacterGroups.length === 0 ? (
              <div className="empty-state">
                <p>No models match “{catalogFilter.trim()}”.</p>
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => setCatalogFilter("")}
                >
                  Clear Filter
                </button>
              </div>
            ) : (
              <ul className="char-list">
                {filteredCharacterGroups.map(({ base, variants }) => {
                  const activeSkinOrVariant = variants.find(
                    (v) =>
                      (selectedId === base.id && v.variantId === activeVariantId) ||
                      (v.kind === "skin" && v.entry.id === selectedId)
                  );
                  const isActive =
                    base.id === selectedId || Boolean(activeSkinOrVariant);
                  const selectedKey =
                    activeSkinOrVariant?.key ?? cardVariantByCharId[base.id] ?? "";
                  const selectedOption =
                    variants.find((v) => v.key === selectedKey) ?? null;

                  return (
                    <li key={base.id} className={`char-card-row ${isActive ? "active" : ""}`}>
                      <button
                        type="button"
                        className={`char-card ${isActive ? "active" : ""}`}
                        onClick={() => {
                          hasAutoLoadedRef.current = true;
                          if (selectedOption) {
                            void loadCharacterEntry(
                              selectedOption.entry,
                              selectedOption.kind === "variant"
                                ? selectedOption.variantId
                                : null,
                              {
                                selectId:
                                  selectedOption.kind === "skin"
                                    ? selectedOption.entry.id
                                    : base.id,
                              }
                            ).catch(() => {});
                          } else {
                            void loadCharacterEntry(base, null, {
                              selectId: base.id,
                            }).catch(() => {});
                          }
                        }}
                      >
                        <div className="char-thumb">
                          {base.portraitPath ? (
                            <img
                              src={encodeStorePath(base.portraitPath)}
                              alt={base.name}
                              loading="lazy"
                            />
                          ) : (
                            <span>{base.name.slice(0, 2).toUpperCase()}</span>
                          )}
                        </div>
                        <div className="char-meta">
                          <div className="char-name-row">
                            <span className="char-name">{base.name}</span>
                          </div>
                          <div className="char-pills">
                            <span className="badge">{base.game}</span>
                            <span className="badge">{base.element}</span>
                            <span className="badge">{base.weaponType}</span>
                            <span className="badge">.{base.format}</span>
                            {base.auxTextures.length > 0 && (
                              <span className="badge badge-aux">
                                {base.auxTextures.length} aux
                              </span>
                            )}
                          </div>
                        </div>
                      </button>
                      {variants.length > 0 && (
                        <select
                          className="card-variant-select"
                          aria-label={`Select skin or variant for ${base.name}`}
                          value={selectedKey}
                          onClick={(e) => e.stopPropagation()}
                          onPointerDown={(e) => e.stopPropagation()}
                          onChange={(e) => {
                            const nextKey = e.target.value;
                            setCardVariantByCharId((prev) => ({
                              ...prev,
                              [base.id]: nextKey,
                            }));
                            hasAutoLoadedRef.current = true;
                            const nextOpt = variants.find((v) => v.key === nextKey);
                            if (!nextOpt) {
                              void loadCharacterEntry(base, null, {
                                selectId: base.id,
                              }).catch(() => {});
                            } else {
                              void loadCharacterEntry(
                                nextOpt.entry,
                                nextOpt.kind === "variant"
                                  ? nextOpt.variantId
                                  : null,
                                {
                                  selectId:
                                    nextOpt.kind === "skin"
                                      ? nextOpt.entry.id
                                      : base.id,
                                }
                              ).catch(() => {});
                            }
                          }}
                        >
                          <option value="">Original</option>
                          {variants.map((v) => (
                            <option key={v.key} value={v.key}>
                              {v.label}
                            </option>
                          ))}
                        </select>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </FloatingHudWindow>
      )}

      {/* Top-Right Controls Bar */}
      {controlsVisible && !avatarMode && (
        <FloatingHudWindow
          id="toolbar"
          title="Controls"
          className="toolbar-window"
          defaultPos={{
            x: typeof window !== "undefined" ? Math.max(308, window.innerWidth - 780) : 320,
            y: 16,
          }}
          defaultSize={{ width: 760 }}
          minWidth={280}
          minHeight={88}
          collapsed={toolbarCollapsed}
          onToggleCollapse={() => setToolbarCollapsed((v) => !v)}
        >
          <div className="toolbar">
        <div className="tool-group" role="group" aria-label="Camera Presets">
          <span className="group-label">Cam</span>
          <button type="button" className="pill-btn" onClick={() => handleCameraPreset("full")}>
            Full
          </button>
          <button type="button" className="pill-btn" onClick={() => handleCameraPreset("upper")}>
            Upper
          </button>
          <button type="button" className="pill-btn" onClick={() => handleCameraPreset("face")}>
            Face
          </button>
          <button type="button" className="pill-btn" onClick={() => handleCameraPreset("reset")}>
            Reset
          </button>
        </div>

        <div className="divider" />

        <div className="tool-group" role="group" aria-label="Backdrop Mode">
          <span className="group-label">Bg</span>
          {(["dark", "light", "transparent"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              className={`pill-btn ${backdrop === mode ? "active" : ""}`}
              onClick={() => setBackdrop(mode)}
            >
              {mode === "dark" ? "Dark" : mode === "light" ? "Light" : "Transparent"}
            </button>
          ))}
        </div>

        <div className="divider" />

        <div className="tool-group" role="group" aria-label="Shader Mode">
          <span className="group-label">Shader</span>
          <button
            type="button"
            className={`pill-btn ${shaderSettings.mode === "toon" ? "active" : ""}`}
            onClick={() =>
              setShaderSettings((prev) => ({ ...prev, mode: "toon" }))
            }
          >
            WuWa Toon
          </button>
          <button
            type="button"
            className={`pill-btn ${shaderSettings.mode === "raw" ? "active" : ""}`}
            onClick={() =>
              setShaderSettings((prev) => ({ ...prev, mode: "raw" }))
            }
          >
            Raw MMD
          </button>
        </div>

        <div className="divider" />

        <div className="tool-group" role="group" aria-label="Simulation & Render">
          <button
            type="button"
            className={`pill-btn ${physicsEnabled ? "active" : ""}`}
            disabled={physicsBusy}
            onClick={() => void handleTogglePhysics()}
          >
            {physicsBusy ? "Physics…" : "Physics"}
          </button>
          <button
            type="button"
            className={`pill-btn ${idleEnabled ? "active" : ""}`}
            onClick={() => setIdleEnabled((v) => !v)}
          >
            Idle
          </button>
          <button
            type="button"
            className={`pill-btn ${outlinesEnabled ? "active" : ""}`}
            onClick={() => setOutlinesEnabled((v) => !v)}
          >
            Outlines
          </button>
          <button
            type="button"
            className={`pill-btn ${wireframe ? "active" : ""}`}
            onClick={() => setWireframe((v) => !v)}
          >
            Wireframe
          </button>
          <button
            type="button"
            className={`pill-btn ${panelOpen ? "active" : ""}`}
            onClick={() => setPanelOpen((v) => !v)}
          >
            Inspector
          </button>
          {IS_TAURI && (
            <button
              type="button"
              className="pill-btn"
              title="Collapse HUD to minimal overlay pill"
              onClick={() => setControlsVisible(false)}
            >
              Hide HUD
            </button>
          )}
        </div>
        </div>
        </FloatingHudWindow>
      )}

      {/* Bottom-Center Motion Bar */}
      {controlsVisible && !avatarMode && (
        <FloatingHudWindow
          id="motion"
          title="Motion"
          className="motion-window"
          defaultPos={{
            x: 16,
            y: typeof window !== "undefined" ? Math.max(16, window.innerHeight - 96) : 680,
          }}
          defaultSize={{ width: 420 }}
          minWidth={240}
          minHeight={82}
          collapsed={motionCollapsed}
          onToggleCollapse={() => setMotionCollapsed((v) => !v)}
        >
          <div className="motion-bar">
        <button
          type="button"
          className="pill-btn"
          onClick={() => fileInputRef.current?.click()}
          title="Load .vmd, .bvmd, or .glb motion file"
        >
          Load Motion
        </button>
        <button
          type="button"
          className="pill-btn"
          onClick={() => {
            setPanelOpen(true);
            setPanelTab("clips");
          }}
          title="Open Animation & Clip Picker"
        >
          Clips
        </button>

        {motionState.hasMotion ? (
          <>
            <button
              type="button"
              className="icon-btn"
              title={motionState.isPlaying ? "Pause" : "Play"}
              onClick={() => void engineRef.current?.togglePlayPause()}
            >
              {motionState.isPlaying ? "❚❚" : "▶"}
            </button>
            <span className="motion-name" title={motionState.name ?? undefined}>
              {motionState.name}
            </span>
            <input
              type="range"
              className="motion-scrubber"
              min={0}
              max={Math.max(0.01, motionState.duration)}
              step={0.01}
              value={Math.min(motionState.currentTime, motionState.duration)}
              onChange={(e) =>
                void engineRef.current?.seekMotion(Number(e.target.value))
              }
            />
            <span className="motion-time">
              {formatTime(motionState.currentTime)} / {formatTime(motionState.duration)}
            </span>
            <select
              className="speed-select"
              aria-label="Playback speed"
              value={motionState.speed}
              onChange={(e) =>
                engineRef.current?.setMotionSpeed(Number(e.target.value))
              }
            >
              <option value={0.25}>0.25x</option>
              <option value={0.5}>0.5x</option>
              <option value={1}>1.0x</option>
              <option value={1.5}>1.5x</option>
              <option value={2}>2.0x</option>
            </select>
            <button
              type="button"
              className={`pill-btn ${motionState.loop ? "active" : ""}`}
              onClick={() => engineRef.current?.setMotionLoop(!motionState.loop)}
            >
              Loop
            </button>
            <button
              type="button"
              className="icon-btn"
              title="Clear motion and return to idle"
              onClick={() => {
                engineRef.current?.clearMotion();
                setActiveClipId(null);
              }}
            >
              ✕
            </button>
          </>
        ) : (
          <span className="motion-hint">
            {idleEnabled ? "Procedural Idle active" : "Idle paused"} · Drop .vmd / .bvmd / .glb anywhere
          </span>
        )}
          </div>
        </FloatingHudWindow>
      )}

      {/* Bottom-Right Expressions & Model Info Panel */}
      {controlsVisible && !avatarMode && panelOpen && activeInfo && (
        <FloatingHudWindow
          id="inspector"
          title={activeInfo.entry.name}
          className="inspector-card"
          defaultPos={{
            x: typeof window !== "undefined" ? Math.max(16, window.innerWidth - 416) : 860,
            y: typeof window !== "undefined" ? Math.max(108, window.innerHeight - 656) : 120,
          }}
          defaultSize={{ width: 400, height: 640 }}
          minWidth={320}
          minHeight={220}
          collapsed={inspectorCollapsed}
          onToggleCollapse={() => setInspectorCollapsed((v) => !v)}
        >
          <div className="inspector-head">
            <div>
              <h2>{activeInfo.entry.name}</h2>
              <p className="inspector-sub">
                {activeInfo.stats.format} · {activeInfo.stats.loadMs} ms ·{" "}
                {physicsEnabled ? "Physics ON" : "Physics OFF"}
              </p>
            </div>
            <div className="tab-switch">
              <button
                type="button"
                className={`pill-btn ${panelTab === "companion" ? "active" : ""}`}
                onClick={() => setPanelTab("companion")}
              >
                Interact
              </button>
              <button
                type="button"
                className={`pill-btn ${panelTab === "clips" ? "active" : ""}`}
                onClick={() => setPanelTab("clips")}
              >
                Clips
              </button>
              <button
                type="button"
                className={`pill-btn ${panelTab === "shader" ? "active" : ""}`}
                onClick={() => setPanelTab("shader")}
              >
                Shader
              </button>
              <button
                type="button"
                className={`pill-btn ${panelTab === "expressions" ? "active" : ""}`}
                onClick={() => setPanelTab("expressions")}
              >
                Morphs
              </button>
              <button
                type="button"
                className={`pill-btn ${panelTab === "info" ? "active" : ""}`}
                onClick={() => setPanelTab("info")}
              >
                Info
              </button>
            </div>
          </div>

          {panelTab === "companion" ? (
            <div className="morph-panel">
              <div className="companion-status-row">
                <span className="companion-badge state">
                  State: <strong>{companionState.animState}</strong>
                  {companionState.activeReaction
                    ? ` (${companionState.activeReaction})`
                    : ""}
                </span>
                <span className="companion-badge">
                  Hover:{" "}
                  <strong>{companionState.hoveredPart ?? "none"}</strong>
                </span>
              </div>

              <div className="mcp-status-row">
                <span
                  className={`companion-badge mcp-badge ${mcpStatus.state}`}
                  title={mcpStatus.url}
                >
                  MCP:{" "}
                  <strong>
                    {mcpStatus.state === "connected"
                      ? "Connected"
                      : mcpStatus.state === "connecting"
                        ? "Connecting"
                        : mcpStatus.state === "disabled"
                          ? "Off"
                          : "Waiting"}
                  </strong>
                </span>
                {mcpStatus.lastCommand && (
                  <span className="companion-badge" title={mcpStatus.url}>
                    Last: <strong>{mcpStatus.lastCommand}</strong>
                  </span>
                )}
                <button
                  type="button"
                  className={`pill-btn ${mcpEnabled ? "active" : ""}`}
                  onClick={() => setMcpEnabled((v) => !v)}
                >
                  {mcpEnabled ? "Bridge ON" : "Bridge OFF"}
                </button>
                {mcpEnabled && mcpStatus.state !== "connected" && (
                  <button
                    type="button"
                    className="pill-btn"
                    onClick={() => mcpBridgeRef.current?.reconnectNow()}
                  >
                    Reconnect
                  </button>
                )}
              </div>

              <div className="companion-toggles">
                <button
                  type="button"
                  className={`pill-btn ${companionState.lookAtEnabled ? "active" : ""}`}
                  onClick={() =>
                    engineRef.current?.setLookAtEnabled(
                      !companionState.lookAtEnabled
                    )
                  }
                >
                  Look-At {companionState.lookAtEnabled ? "ON" : "OFF"}
                </button>
                <button
                  type="button"
                  className={`pill-btn ${companionState.hitboxesVisible ? "active" : ""}`}
                  onClick={() =>
                    engineRef.current?.setHitboxesVisible(
                      !companionState.hitboxesVisible
                    )
                  }
                >
                  Hitboxes {companionState.hitboxesVisible ? "ON" : "OFF"}
                </button>
                <button
                  type="button"
                  className={`pill-btn ${companionState.speakingSimulated ? "active" : ""}`}
                  onClick={() =>
                    engineRef.current?.setSpeakingSimulated(
                      !companionState.speakingSimulated
                    )
                  }
                >
                  Speak {companionState.speakingSimulated ? "ON" : "OFF"}
                </button>
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => engineRef.current?.resetCharacterPosition()}
                >
                  Reset Pos
                </button>
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => engineRef.current?.resetCharacterRotation()}
                >
                  Reset Rot
                </button>
              </div>

              <div className="morph-slider-list" style={{ marginTop: 6 }}>
                <label className="morph-row">
                  <span className="morph-name">Head Weight</span>
                  <input
                    type="range"
                    min={0}
                    max={2}
                    step={0.05}
                    value={companionState.lookAtHeadWeight ?? 1.0}
                    onChange={(e) =>
                      engineRef.current?.setLookAtWeights(
                        parseFloat(e.target.value),
                        companionState.lookAtEyeWeight ?? 1.0
                      )
                    }
                  />
                  <span className="morph-val">
                    {(companionState.lookAtHeadWeight ?? 1.0).toFixed(2)}
                  </span>
                </label>
                <label className="morph-row">
                  <span className="morph-name">Eye Weight</span>
                  <input
                    type="range"
                    min={0}
                    max={2}
                    step={0.05}
                    value={companionState.lookAtEyeWeight ?? 1.0}
                    onChange={(e) =>
                      engineRef.current?.setLookAtWeights(
                        companionState.lookAtHeadWeight ?? 1.0,
                        parseFloat(e.target.value)
                      )
                    }
                  />
                  <span className="morph-val">
                    {(companionState.lookAtEyeWeight ?? 1.0).toFixed(2)}
                  </span>
                </label>
              </div>

              <div className="slider-row" style={{ marginTop: "8px" }}>
                <div className="slider-head">
                  <span title="Uniform character scale (or hold Ctrl + move mouse)">
                    Character Scale
                  </span>
                  <span className="slider-val">{characterScale.toFixed(2)}×</span>
                </div>
                <input
                  type="range"
                  min={0.35}
                  max={2.5}
                  step={0.05}
                  value={characterScale}
                  onChange={(e) => setCharacterScale(Number(e.target.value))}
                />
              </div>

              <div className="shader-subhead">Rotation</div>
              {(
                [
                  { axis: "x", label: "Rotate X (Pitch)" },
                  { axis: "y", label: "Rotate Y (Yaw)" },
                  { axis: "z", label: "Rotate Z (Roll)" },
                ] as const
              ).map(({ axis, label }) => (
                <div key={axis} className="slider-row">
                  <div className="slider-head">
                    <span>{label}</span>
                    <span className="slider-val">{characterRotation[axis]}°</span>
                  </div>
                  <input
                    type="range"
                    min={-180}
                    max={180}
                    step={1}
                    value={characterRotation[axis]}
                    onChange={(e) => {
                      const next = {
                        ...characterRotation,
                        [axis]: Number(e.target.value),
                      };
                      setCharacterRotation(next);
                      engineRef.current?.setCharacterRotationDeg(
                        next.x,
                        next.y,
                        next.z
                      );
                    }}
                  />
                </div>
              ))}

              {IS_TAURI && (
                <>
                  <div className="shader-subhead">
                    Desktop Overlay ({overlayCaps.backend})
                  </div>
                  <div className="companion-toggles">
                    <button
                      type="button"
                      className={`pill-btn ${clickThroughEnabled ? "active" : ""}`}
                      disabled={!overlayCaps.supportsClickThrough}
                      onClick={() => {
                        const next = !clickThroughEnabled;
                        setClickThroughEnabled(next);
                        void setNativeClickThrough(next);
                      }}
                    >
                      Click-Through {clickThroughEnabled ? "ON" : "OFF"}
                    </button>
                    <button
                      type="button"
                      className={`pill-btn ${alwaysOnTop ? "active" : ""}`}
                      disabled={!overlayCaps.supportsAlwaysOnTop}
                      onClick={() => {
                        const next = !alwaysOnTop;
                        setAlwaysOnTop(next);
                        void setNativeAlwaysOnTop(next);
                      }}
                    >
                      Always on Top {alwaysOnTop ? "ON" : "OFF"}
                    </button>
                    <button
                      type="button"
                      className="pill-btn"
                      onClick={() => setControlsVisible(false)}
                    >
                      Hide HUD
                    </button>
                    <button
                      type="button"
                      className="pill-btn"
                      onClick={() => void quitOverlayApp()}
                    >
                      Quit
                    </button>
                  </div>
                </>
              )}

              <div className="shader-subhead">Standing &amp; Arm Pose</div>
              <div className="preset-grid">
                {(
                  [
                    { id: "stand_neutral", label: "Neutral" },
                    { id: "arms_relaxed", label: "Relaxed" },
                    { id: "arms_crossed", label: "Crossed" },
                    { id: "hand_on_hip", label: "Hand on Hip" },
                    { id: "wave_l", label: "Wave L" },
                    { id: "wave_r", label: "Wave R" },
                    { id: "wave_overhead", label: "Wave High" },
                  ] as Array<{ id: StandingPoseId; label: string }>
                ).map((pose) => {
                  const active =
                    (companionState.standingPose ?? "stand_neutral") === pose.id;
                  return (
                    <button
                      key={pose.id}
                      type="button"
                      className={`pill-btn ${active ? "active" : ""}`}
                      onClick={() => engineRef.current?.setStandingPose(pose.id)}
                    >
                      {pose.label}
                    </button>
                  );
                })}
              </div>

              <div className="shader-subhead">Test Part Reactions</div>
              <div className="preset-grid">
                {(
                  [
                    { part: "head", label: "Headpat" },
                    { part: "face", label: "Face" },
                    { part: "hair", label: "Hair" },
                    { part: "torso", label: "Torso" },
                    { part: "hand_l", label: "Wave L" },
                    { part: "hand_r", label: "Wave R" },
                    { part: "foot_l", label: "Kick L" },
                    { part: "foot_r", label: "Kick R" },
                  ] as Array<{ part: BodyPartId; label: string }>
                ).map((item) => (
                  <button
                    key={item.part}
                    type="button"
                    className="pill-btn"
                    onClick={() =>
                      engineRef.current?.triggerPartReaction(item.part, false)
                    }
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <div className="section-row">
                <span className="section-label">
                  Interaction Events ({interactionLog.length})
                </span>
                <button
                  type="button"
                  className="text-btn"
                  onClick={() => setInteractionLog([])}
                  disabled={interactionLog.length === 0}
                >
                  Clear
                </button>
              </div>

              <div className="interaction-log">
                {interactionLog.length === 0 ? (
                  <p className="hint-text">
                    Click head/face/hands, rub head to pet, or drag torso to move.
                  </p>
                ) : (
                  interactionLog.map((evt) => (
                    <div key={evt.id} className="interaction-row">
                      <span className="interaction-type">{evt.type}</span>
                      <span className="interaction-meta">
                        {evt.part ?? "body"} · ({evt.pointer.x}, {evt.pointer.y})
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : panelTab === "shader" ? (
            <div className="morph-panel">
              <div className="section-row">
                <span className="section-label">
                  WuWa Toon v2 ({activeInfo.stats.auxBoundCount ?? 0}/
                  {activeInfo.stats.materialCount} mats)
                </span>
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => {
                    setActiveLightingPreset("daylight");
                    setShaderSettings({
                      ...DEFAULT_WUWA_SHADER_SETTINGS,
                      mode: shaderSettings.mode,
                    });
                  }}
                >
                  Reset
                </button>
              </div>

              <div className="preset-grid">
                {LIGHTING_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className={`pill-btn ${activeLightingPreset === preset.id ? "active" : ""}`}
                    title={preset.description}
                    onClick={() => handleApplyLightingPreset(preset.id)}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              <div className="shader-sliders">
                <div className="shader-subhead">Face &amp; Eyes</div>

                <label className="morph-row">
                  <span className="morph-label">Face SDF</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.02}
                    value={shaderSettings.faceSdfStrength}
                    onChange={(e) =>
                      updateShaderSetting(
                        "faceSdfStrength",
                        Number(e.target.value)
                      )
                    }
                  />
                  <span className="morph-val">
                    {Math.round(shaderSettings.faceSdfStrength * 100)}%
                  </span>
                </label>

                <label className="morph-row">
                  <span className="morph-label">Eye Thru Hair</span>
                  <input
                    type="range"
                    min={0}
                    max={0.85}
                    step={0.02}
                    value={shaderSettings.eyeThroughHairAlpha}
                    onChange={(e) =>
                      updateShaderSetting(
                        "eyeThroughHairAlpha",
                        Number(e.target.value)
                      )
                    }
                  />
                  <span className="morph-val">
                    {Math.round(shaderSettings.eyeThroughHairAlpha * 100)}%
                  </span>
                </label>

                <div className="shader-subhead">Lighting &amp; Cel Ramp</div>

                <label className="morph-row">
                  <span className="morph-label">Light Azimuth</span>
                  <input
                    type="range"
                    min={-180}
                    max={180}
                    step={1}
                    value={shaderSettings.lightAzimuthDeg}
                    onChange={(e) =>
                      updateShaderSetting(
                        "lightAzimuthDeg",
                        Number(e.target.value)
                      )
                    }
                  />
                  <span className="morph-val">
                    {shaderSettings.lightAzimuthDeg}°
                  </span>
                </label>

                <label className="morph-row">
                  <span className="morph-label">Light Elevation</span>
                  <input
                    type="range"
                    min={-45}
                    max={85}
                    step={1}
                    value={shaderSettings.lightElevationDeg}
                    onChange={(e) =>
                      updateShaderSetting(
                        "lightElevationDeg",
                        Number(e.target.value)
                      )
                    }
                  />
                  <span className="morph-val">
                    {shaderSettings.lightElevationDeg}°
                  </span>
                </label>

                <label className="morph-row">
                  <span className="morph-label">Shadow Softness</span>
                  <input
                    type="range"
                    min={0.005}
                    max={0.35}
                    step={0.005}
                    value={shaderSettings.shadowSoftness}
                    onChange={(e) =>
                      updateShaderSetting(
                        "shadowSoftness",
                        Number(e.target.value)
                      )
                    }
                  />
                  <span className="morph-val">
                    {shaderSettings.shadowSoftness.toFixed(2)}
                  </span>
                </label>

                <label className="morph-row">
                  <span className="morph-label">Shadow Warmth</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.02}
                    value={shaderSettings.shadowWarmth}
                    onChange={(e) =>
                      updateShaderSetting("shadowWarmth", Number(e.target.value))
                    }
                  />
                  <span className="morph-val">
                    {shaderSettings.shadowWarmth.toFixed(2)}
                  </span>
                </label>

                <label className="morph-row">
                  <span className="morph-label">Back Fill</span>
                  <input
                    type="range"
                    min={0}
                    max={1.2}
                    step={0.02}
                    value={shaderSettings.backFillIntensity}
                    onChange={(e) =>
                      updateShaderSetting(
                        "backFillIntensity",
                        Number(e.target.value)
                      )
                    }
                  />
                  <span className="morph-val">
                    {shaderSettings.backFillIntensity.toFixed(2)}
                  </span>
                </label>

                <label className="morph-row">
                  <span className="morph-label">Rim Intensity</span>
                  <input
                    type="range"
                    min={0}
                    max={1.5}
                    step={0.02}
                    value={shaderSettings.rimIntensity}
                    onChange={(e) =>
                      updateShaderSetting("rimIntensity", Number(e.target.value))
                    }
                  />
                  <span className="morph-val">
                    {shaderSettings.rimIntensity.toFixed(2)}
                  </span>
                </label>

                <label className="morph-row">
                  <span className="morph-label">Hair Angel-Ring</span>
                  <input
                    type="range"
                    min={0}
                    max={1.5}
                    step={0.02}
                    value={shaderSettings.hairSpecIntensity}
                    onChange={(e) =>
                      updateShaderSetting(
                        "hairSpecIntensity",
                        Number(e.target.value)
                      )
                    }
                  />
                  <span className="morph-val">
                    {shaderSettings.hairSpecIntensity.toFixed(2)}
                  </span>
                </label>

                <label className="morph-row">
                  <span className="morph-label">Normal Strength</span>
                  <input
                    type="range"
                    min={0}
                    max={1.5}
                    step={0.02}
                    value={shaderSettings.normalStrength}
                    onChange={(e) =>
                      updateShaderSetting(
                        "normalStrength",
                        Number(e.target.value)
                      )
                    }
                  />
                  <span className="morph-val">
                    {shaderSettings.normalStrength.toFixed(2)}
                  </span>
                </label>

                <label className="morph-row">
                  <span className="morph-label">Outline Width</span>
                  <input
                    type="range"
                    min={0}
                    max={2.5}
                    step={0.05}
                    value={shaderSettings.outlineWidth}
                    onChange={(e) =>
                      updateShaderSetting("outlineWidth", Number(e.target.value))
                    }
                  />
                  <span className="morph-val">
                    {shaderSettings.outlineWidth.toFixed(2)}x
                  </span>
                </label>

                <div className="shader-subhead">Studio Post &amp; Grounding</div>

                <div className="shader-toggles">
                  <button
                    type="button"
                    className={`pill-btn ${shaderSettings.toneMappingEnabled ? "active" : ""}`}
                    onClick={() =>
                      updateShaderSetting(
                        "toneMappingEnabled",
                        !shaderSettings.toneMappingEnabled
                      )
                    }
                  >
                    ACES Tone
                  </button>
                  <button
                    type="button"
                    className={`pill-btn ${shaderSettings.fxaaEnabled ? "active" : ""}`}
                    onClick={() =>
                      updateShaderSetting(
                        "fxaaEnabled",
                        !shaderSettings.fxaaEnabled
                      )
                    }
                  >
                    FXAA
                  </button>
                </div>

                <label className="morph-row">
                  <span className="morph-label">Bloom</span>
                  <input
                    type="range"
                    min={0}
                    max={0.6}
                    step={0.02}
                    value={shaderSettings.bloomIntensity}
                    onChange={(e) =>
                      updateShaderSetting(
                        "bloomIntensity",
                        Number(e.target.value)
                      )
                    }
                  />
                  <span className="morph-val">
                    {shaderSettings.bloomIntensity.toFixed(2)}
                  </span>
                </label>

                <label className="morph-row">
                  <span className="morph-label">Exposure</span>
                  <input
                    type="range"
                    min={0.75}
                    max={1.4}
                    step={0.02}
                    value={shaderSettings.exposure}
                    onChange={(e) =>
                      updateShaderSetting("exposure", Number(e.target.value))
                    }
                  />
                  <span className="morph-val">
                    {shaderSettings.exposure.toFixed(2)}
                  </span>
                </label>

                <label className="morph-row">
                  <span className="morph-label">Contact Shadow</span>
                  <input
                    type="range"
                    min={0}
                    max={0.75}
                    step={0.02}
                    value={shaderSettings.contactShadowAlpha}
                    onChange={(e) =>
                      updateShaderSetting(
                        "contactShadowAlpha",
                        Number(e.target.value)
                      )
                    }
                  />
                  <span className="morph-val">
                    {Math.round(shaderSettings.contactShadowAlpha * 100)}%
                  </span>
                </label>
              </div>
            </div>
          ) : panelTab === "clips" ? (
            (() => {
              const charId = activeInfo.entry.id;
              const isGltf =
                activeInfo.entry.format === "glb" ||
                activeInfo.entry.format === "gltf";
              const charClips = motionsIndex.byCharacter[charId] ?? [];
              const q = clipSearch.trim().toLowerCase();
              const matchesFilter = (c: MotionIndexEntry) => {
                if (
                  clipCategoryFilter !== "all" &&
                  c.category !== clipCategoryFilter
                ) {
                  return false;
                }
                if (!q) return true;
                return (
                  c.name.toLowerCase().includes(q) ||
                  c.clipId.toLowerCase().includes(q) ||
                  (c.characterName ?? "").toLowerCase().includes(q)
                );
              };

              const filteredCharClips = charClips.filter(matchesFilter);
              const filteredShared = motionsIndex.shared.filter(matchesFilter);
              const filteredCross = motionsIndex.retargetableGlb
                .filter((c) => c.characterId !== charId)
                .filter(matchesFilter);

              return (
                <div className="morph-panel">
                  <div className="section-row">
                    <span className="section-label">Animation &amp; Clip Picker</span>
                    <button
                      type="button"
                      className="pill-btn"
                      onClick={() => {
                        engineRef.current?.clearMotion();
                        setActiveClipId(null);
                      }}
                    >
                      Default Idle
                    </button>
                  </div>

                  <div className="preset-grid">
                    {(
                      [
                        { id: "all", label: "All" },
                        { id: "idle", label: "Idle" },
                        { id: "walk", label: "Walk" },
                        { id: "run", label: "Run" },
                        { id: "emote", label: "Emote" },
                        { id: "combat", label: "Combat" },
                      ] as Array<{ id: "all" | ClipCategory; label: string }>
                    ).map((cat) => (
                      <button
                        key={cat.id}
                        type="button"
                        className={`pill-btn ${clipCategoryFilter === cat.id ? "active" : ""}`}
                        onClick={() => setClipCategoryFilter(cat.id)}
                      >
                        {cat.label}
                      </button>
                    ))}
                  </div>

                  <input
                    type="search"
                    className="morph-search"
                    placeholder="Filter clips by name or character…"
                    value={clipSearch}
                    onChange={(e) => setClipSearch(e.target.value)}
                  />

                  <div className="shader-subhead">
                    Character Clips ({filteredCharClips.length})
                  </div>
                  {filteredCharClips.length === 0 ? (
                    <div className="aux-empty">
                      {!isGltf
                        ? "WuWa & NTE upstream repos ship models only (no bundled clips). Play retargeted AKE/Mongil .glb clips below, or drop .vmd / .bvmd / .glb files onto the viewport."
                        : `No pulled clips for ${activeInfo.entry.name} match the filter.`}
                    </div>
                  ) : (
                    <div className="clip-list">
                      {filteredCharClips.map((clip) => (
                        <button
                          key={clip.clipId}
                          type="button"
                          className={`clip-row ${activeClipId === clip.clipId ? "active" : ""}`}
                          onClick={() => void handlePlayCatalogClip(clip)}
                        >
                          <span className="clip-name">{clip.name}</span>
                          <span className={`clip-badge cat-${clip.category}`}>
                            {clip.category}
                          </span>
                          <span className="clip-badge fmt">{clip.format}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="shader-subhead">
                    Shared Motions ({filteredShared.length})
                  </div>
                  {filteredShared.length === 0 ? (
                    <div className="aux-empty">
                      Place shared .vmd / .bvmd / .glb files in assets/motions/shared/ or drop one onto the viewport.
                    </div>
                  ) : (
                    <div className="clip-list">
                      {filteredShared.map((clip) => (
                        <button
                          key={clip.clipId}
                          type="button"
                          className={`clip-row ${activeClipId === clip.clipId ? "active" : ""}`}
                          onClick={() => void handlePlayCatalogClip(clip)}
                        >
                          <span className="clip-name">{clip.name}</span>
                          <span className={`clip-badge cat-${clip.category}`}>
                            {clip.category}
                          </span>
                          <span className="clip-badge fmt">{clip.format}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="shader-subhead">
                    Cross-Model Retarget Clips ({filteredCross.length})
                  </div>
                  {filteredCross.length === 0 ? (
                    <div className="aux-empty">
                      No other pulled .glb character clips match.
                    </div>
                  ) : (
                    <div className="clip-list">
                      {filteredCross.map((clip) => (
                        <button
                          key={clip.clipId}
                          type="button"
                          className={`clip-row ${activeClipId === clip.clipId ? "active" : ""}`}
                          onClick={() => void handlePlayCatalogClip(clip)}
                        >
                          <span className="clip-name">
                            {clip.name}
                            <span className="clip-source-sub">
                              {" "}
                              · {clip.sourceGame?.toUpperCase()}{" "}
                              {clip.characterName ?? ""}
                            </span>
                          </span>
                          <span className={`clip-badge cat-${clip.category}`}>
                            {clip.category}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })()
          ) : panelTab === "expressions" ? (
            <div className="morph-panel">
              <div className="section-row">
                <span className="section-label">Expressions</span>
                <button
                  type="button"
                  className="pill-btn"
                  onClick={handleResetMorphs}
                >
                  Reset All
                </button>
              </div>

              <div className="preset-grid">
                {EXPRESSION_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className={`pill-btn ${activePreset === preset.id ? "active" : ""}`}
                    onClick={() => handlePresetClick(preset.id)}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              {availableVisemes.length > 0 && (
                <>
                  <div className="section-row">
                    <span className="section-label">Vowel Visemes</span>
                  </div>
                  <div className="viseme-grid">
                    {availableVisemes.map((v) => {
                      const val = morphValues[v.morphName] ?? 0;
                      return (
                        <div key={v.id} className="viseme-cell">
                          <div className="viseme-top">
                            <span>{v.label}</span>
                            <span>{val.toFixed(1)}</span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.05}
                            value={val}
                            onChange={(e) =>
                              handleMorphChange(v.morphName, Number(e.target.value))
                            }
                          />
                        </div>
                      );
                    })}
                  </div>
                </>
              )}

              <div className="section-row">
                <span className="section-label">
                  All Morphs ({activeInfo.morphNames.length})
                </span>
              </div>
              <input
                type="search"
                className="morph-search"
                placeholder="Filter morphs…"
                value={morphFilter}
                onChange={(e) => setMorphFilter(e.target.value)}
              />

              <div className="morph-list">
                {filteredMorphs.length === 0 ? (
                  <div className="aux-empty">No matching morphs</div>
                ) : (
                  filteredMorphs.map((name) => {
                    const val = morphValues[name] ?? 0;
                    return (
                      <label key={name} className="morph-row">
                        <span className="morph-label" title={name}>
                          {name}
                        </span>
                        <input
                          type="range"
                          min={0}
                          max={1}
                          step={0.02}
                          value={val}
                          onChange={(e) =>
                            handleMorphChange(name, Number(e.target.value))
                          }
                        />
                        <span className="morph-val">{val.toFixed(2)}</span>
                      </label>
                    );
                  })
                )}
              </div>
            </div>
          ) : (
            <>
              <div className="stats-grid">
                <div className="stat-cell">
                  <span className="stat-val">{activeInfo.stats.meshCount}</span>
                  <span className="stat-lbl">Meshes</span>
                </div>
                <div className="stat-cell">
                  <span className="stat-val">
                    {activeInfo.stats.vertexCount.toLocaleString()}
                  </span>
                  <span className="stat-lbl">Vertices</span>
                </div>
                <div className="stat-cell">
                  <span className="stat-val">{activeInfo.stats.materialCount}</span>
                  <span className="stat-lbl">Materials</span>
                </div>
                <div className="stat-cell">
                  <span className="stat-val">{activeInfo.stats.boneCount}</span>
                  <span className="stat-lbl">Bones</span>
                </div>
                <div className="stat-cell">
                  <span className="stat-val">{activeInfo.stats.morphCount}</span>
                  <span className="stat-lbl">Morphs</span>
                </div>
              </div>

              <div className="aux-section">
                <div className="aux-title">
                  <span>Phase 2 Shading Aux Maps</span>
                  <span>{activeInfo.entry.auxTextures.length}</span>
                </div>
                {activeInfo.entry.auxTextures.length === 0 ? (
                  <div className="aux-empty">No AONMPB / extra maps indexed</div>
                ) : (
                  <div className="aux-groups">
                    {AUX_SLOT_ORDER.map((slot) => {
                      const files = groupedAux.get(slot);
                      if (!files || files.length === 0) return null;
                      return (
                        <details key={slot} className="aux-group">
                          <summary>
                            <span>{AUX_SLOT_LABELS[slot]}</span>
                            <span className="badge">{files.length}</span>
                          </summary>
                          <ul>
                            {files.map((file) => (
                              <li key={file} title={file}>
                                {file}
                              </li>
                            ))}
                          </ul>
                        </details>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </FloatingHudWindow>
      )}

      {/* Drag & Drop Motion Overlay */}
      {isDragOver && (
        <div className="drop-overlay">
          <div className="hud-panel drop-card">
            Drop .vmd or .bvmd motion file to play
          </div>
        </div>
      )}

      {/* Loading Overlay */}
      {loadingLabel && (
        <div className="loading-overlay">
          <div className="hud-panel loading-card">
            <div className="spinner" />
            <span>
              {loadingLabel}
              {loadPercent !== null
                ? loadPercent >= 100
                  ? " (decoding textures…)"
                  : ` (${loadPercent}%)`
                : ""}
            </span>
          </div>
        </div>
      )}

      {/* Minimal Overlay Pill when HUD is hidden in Tauri mode */}
      {IS_TAURI && !controlsVisible && (
        <div data-overlay-interactive="true" className="hud-panel overlay-pill">
          <button
            type="button"
            className="pill-btn active"
            onClick={() => setControlsVisible(true)}
          >
            Show Controls
          </button>
          {overlayCaps.supportsClickThrough && (
            <button
              type="button"
              className={`pill-btn ${clickThroughEnabled ? "active" : ""}`}
              onClick={() => {
                const next = !clickThroughEnabled;
                setClickThroughEnabled(next);
                void setNativeClickThrough(next);
              }}
            >
              {clickThroughEnabled ? "Click-Through ON" : "Click-Through OFF"}
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            title="Quit companion"
            onClick={() => void quitOverlayApp()}
          >
            ✕
          </button>
        </div>
      )}

      <PullModelsModal
        open={pullModalOpen && !avatarMode}
        assetsBaseUrl={ASSETS_BASE_URL}
        pulledIds={pulledIds}
        onClose={() => setPullModalOpen(false)}
        onCatalogRefresh={() => fetchCatalog(true)}
        onError={(message, details) => reportError("puller", message, details)}
      />

      {/* Avatar Demo Overlay (hidden in clean embed ?mode=avatar without &demo=1) */}
      {avatarMode && avatarDemo && (() => {
        const phase = AVATAR_DEMO_PHASES[avatarDemoIndex % AVATAR_DEMO_PHASES.length];
        return (
          <>
            <div className="avatar-demo-topbar" data-overlay-interactive="true">
              <button
                type="button"
                className="pill-btn"
                onClick={() =>
                  setBackdrop((b) => (b === "transparent" ? "dark" : "transparent"))
                }
              >
                BG: {backdrop === "transparent" ? "Transparent" : "Dark"}
              </button>
              <button
                type="button"
                className="pill-btn"
                onClick={() => setAvatarDemoPaused((p) => !p)}
              >
                {avatarDemoPaused ? "Resume" : "Pause"}
              </button>
              <button
                type="button"
                className="pill-btn"
                onClick={() =>
                  setAvatarDemoIndex((i) => (i + 1) % AVATAR_DEMO_PHASES.length)
                }
              >
                Next ▸
              </button>
              <button
                type="button"
                className="pill-btn active"
                onClick={exitAvatarMode}
              >
                Exit Demo
              </button>
            </div>
            <div className="avatar-demo-caption">
              <div className="avatar-demo-caption-head">
                <span className="avatar-demo-phase-badge">{phase.label}</span>
                <span className="avatar-demo-step">
                  {avatarDemoIndex + 1} / {AVATAR_DEMO_PHASES.length}
                </span>
              </div>
              <div className="avatar-demo-text">
                {avatarMcpCaption ?? phase.caption}
              </div>
              <div className="avatar-demo-progress">
                <div
                  className="avatar-demo-progress-bar"
                  style={{ width: `${avatarDemoProgress.toFixed(1)}%` }}
                />
              </div>
            </div>
          </>
        );
      })()}

      {/* Error Toast */}
      {errorNotice && !avatarMode && (
        <div
          data-overlay-interactive="true"
          className="hud-panel error-banner"
          role="alert"
        >
          <span className="error-area-tag">[{errorNotice.area}]</span>
          <span className="error-message" style={{ userSelect: "text" }}>
            {errorNotice.message}
          </span>
          <button
            type="button"
            className="pill-btn"
            title="Copy log file path, area tag, timestamp, and summary"
            onClick={() => {
              const ref = formatCopyableLogRef(errorNotice);
              void navigator.clipboard
                ?.writeText(ref)
                .then(() => {
                  setCopiedLogRef(true);
                  window.setTimeout(() => setCopiedLogRef(false), 1500);
                })
                .catch(() => {});
            }}
          >
            {copiedLogRef ? "Copied!" : "Copy Log Ref"}
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="Dismiss error"
            onClick={clearErrorNotice}
          >
            ✕
          </button>
        </div>
      )}
    </div>
  );
}
