import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import {
  findCharacterInCatalog,
  listMotionClips,
  listVariantsForCharacter,
  readCatalog,
  resolveAnimationClip,
  resolveCharacterAndVariant,
} from "./assetsCatalog.js";
import {
  BUILTIN_ANIMATION_CLIPS,
  CAMERA_PRESET_IDS,
  EXPRESSION_PRESET_IDS,
  type AvatarPerformResult,
  type CaptureFrameResult,
  type LoadCharacterResult,
  type MoveCharacterResult,
  type PlayAnimationResult,
  type RigDiagnosticsResult,
  type SetAvatarModeResult,
  type SetCameraResult,
  type SetCharacterRotationResult,
  type SetExpressionResult,
  type SetSpeakingStateParams,
  type SetSpeakingStateResult,
  type ViewerStateResult,
} from "./protocol.js";
import type { ViewportBridge } from "./wsBridge.js";

function jsonResult(data: unknown): CallToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

function errorResult(err: unknown): CallToolResult {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: message,
      },
    ],
  };
}

export function createGachaMcpServer(options: {
  assetsRoot: string;
  bridge: ViewportBridge;
}): McpServer {
  const { assetsRoot, bridge } = options;

  const server = new McpServer({
    name: "gacha-models",
    version: "0.1.0",
  });

  server.registerTool(
    "list_characters",
    {
      title: "List Characters",
      description:
        "List characters (and optionally skins) indexed in the local gacha-models catalog.json.",
      inputSchema: {
        game: z
          .enum(["wuwa", "nte", "ake", "mongil"])
          .optional()
          .describe("Optional game filter (e.g. 'wuwa')."),
        include_skins: z
          .boolean()
          .optional()
          .describe("Include alternate skin entries (default: true)."),
      },
    },
    async (args) => {
      try {
        const catalog = await readCatalog(assetsRoot);
        const includeSkins = args.include_skins ?? true;
        const filtered = catalog.characters.filter((c) => {
          if (args.game && c.game !== args.game) return false;
          if (!includeSkins && c.isSkin) return false;
          return true;
        });

        return jsonResult({
          assetsRoot,
          count: filtered.length,
          characters: filtered.map((c) => ({
            id: c.id,
            game: c.game,
            slug: c.slug,
            name: c.name,
            isSkin: c.isSkin,
            baseCharacterName: c.baseCharacterName ?? null,
            element: c.element,
            weaponType: c.weaponType,
            rarity: c.rarity,
            format: c.format,
            auxTextureCount: c.auxTextures.length,
          })),
        });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "list_variants",
    {
      title: "List Character Variants",
      description:
        "List derived variants (from $GACHA_ASSETS_ROOT/variants/) and official skins available for a character.",
      inputSchema: {
        character_id: z
          .string()
          .min(1)
          .describe("Character ID, slug, or name (e.g. 'wuwa:changli' or 'changli')."),
      },
    },
    async (args) => {
      try {
        const catalog = await readCatalog(assetsRoot);
        const character = findCharacterInCatalog(catalog, args.character_id);
        if (!character) {
          throw new Error(
            `Character "${args.character_id}" not found in catalog.`
          );
        }
        const variants = await listVariantsForCharacter(
          assetsRoot,
          catalog,
          character
        );
        return jsonResult({
          characterId: character.id,
          name: character.name,
          count: variants.length,
          variants,
        });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "list_animations",
    {
      title: "List Animations",
      description:
        "List built-in companion animation clips and local .vmd/.bvmd motion files under $GACHA_ASSETS_ROOT/motions/.",
      inputSchema: {
        character_id: z
          .string()
          .optional()
          .describe("Optional character ID/slug/name to scope character-specific motions."),
      },
    },
    async (args) => {
      try {
        const catalog = await readCatalog(assetsRoot);
        const character = args.character_id
          ? findCharacterInCatalog(catalog, args.character_id)
          : null;
        if (args.character_id && !character) {
          throw new Error(
            `Character "${args.character_id}" not found in catalog.`
          );
        }
        const motionFiles = await listMotionClips(assetsRoot, character);
        return jsonResult({
          builtinClips: BUILTIN_ANIMATION_CLIPS,
          motionFiles,
        });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "load_character",
    {
      title: "Load Character",
      description:
        "Load a character (and optional skin/variant) into the live 3D viewport.",
      inputSchema: {
        character_id: z
          .string()
          .min(1)
          .describe("Character ID, slug, or name (e.g. 'wuwa:yangyang')."),
        variant_id: z
          .string()
          .optional()
          .describe("Optional variant ID or skin catalog ID."),
      },
    },
    async (args) => {
      try {
        const resolved = await resolveCharacterAndVariant(
          assetsRoot,
          args.character_id,
          args.variant_id
        );
        const result = await bridge.callViewport<LoadCharacterResult>(
          "load_character",
          {
            characterId: resolved.character.id,
            variantId: resolved.variantId ?? undefined,
            entry: resolved.entry,
          },
          { timeoutMs: 45_000 }
        );
        return jsonResult(result);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "play_animation",
    {
      title: "Play Animation",
      description:
        "Play a built-in companion clip ('idle', 'headpat', 'face_poke', 'torso_poke', 'wave_l', 'wave_r', 'nod', 'shake_head', 'ponder', 'laugh_forward', 'laugh_back') or a local .vmd/.bvmd file from motions/.",
      inputSchema: {
        clip_id: z
          .string()
          .min(1)
          .describe("Built-in clip ID or motion file path/name from list_animations."),
        loop: z
          .boolean()
          .optional()
          .describe("Whether to loop the animation or reaction."),
        blend_ms: z
          .number()
          .min(0)
          .max(5000)
          .optional()
          .describe("Cross-fade blend duration in milliseconds (default ~180ms)."),
      },
    },
    async (args) => {
      try {
        const resolved = await resolveAnimationClip(assetsRoot, args.clip_id);
        if (resolved.kind === "builtin") {
          const result = await bridge.callViewport<PlayAnimationResult>(
            "play_animation",
            {
              kind: "builtin",
              clipId: resolved.clipId,
              loop: args.loop,
              blendMs: args.blend_ms,
            }
          );
          return jsonResult(result);
        }

        const result = await bridge.callViewport<PlayAnimationResult>(
          "play_animation",
          {
            kind: "motion_file",
            clipId: resolved.clip.clipId,
            motionUrl: resolved.clip.relativePath,
            format: resolved.clip.format,
            displayName: resolved.clip.name,
            loop: args.loop ?? true,
            blendMs: args.blend_ms,
            sourceGame: resolved.clip.sourceGame,
            sourceCharacterId: resolved.clip.characterId,
          },
          { timeoutMs: 45_000 }
        );
        return jsonResult(result);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "set_expression",
    {
      title: "Set Expression",
      description:
        `Smoothly apply a facial expression preset (${EXPRESSION_PRESET_IDS.join(", ")}) or an exact PMX morph name, with optional auto-revert duration.`,
      inputSchema: {
        preset: z
          .string()
          .min(1)
          .describe(
            `Expression preset (${EXPRESSION_PRESET_IDS.join(", ")}) or PMX morph name.`
          ),
        weight: z
          .number()
          .min(0)
          .max(1)
          .optional()
          .describe("Target expression intensity 0..1 (default 1.0)."),
        duration_ms: z
          .number()
          .min(0)
          .max(120_000)
          .optional()
          .describe("Optional hold duration in ms before reverting smoothly to neutral."),
      },
    },
    async (args) => {
      try {
        const result = await bridge.callViewport<SetExpressionResult>(
          "set_expression",
          {
            preset: args.preset,
            weight: args.weight ?? 1.0,
            durationMs: args.duration_ms,
          }
        );
        return jsonResult(result);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "set_speaking_state",
    {
      title: "Set Speaking State & Lip-Sync",
      description:
        "Drive five-vowel PMX lip-sync morphs (あ/い/う/え/お) for voicebox speech using amplitude, a viseme token, per-vowel weights, timed keyframes, or simulated speech.",
      inputSchema: {
        active: z
          .boolean()
          .describe("Whether speaking / lip-sync is active. False smoothly closes the mouth."),
        amplitude_or_viseme: z
          .union([
            z.number().min(0).max(1),
            z.string(),
            z.record(z.string(), z.number().min(0).max(1)),
          ])
          .optional()
          .describe(
            "Scalar amplitude (0..1), viseme/phoneme token ('あ', 'i', 'aa', 'oh', 'sil'), or vowel weight map ({ a: 0.7, o: 0.3 })."
          ),
        keyframes: z
          .array(
            z.object({
              time_ms: z.number().min(0),
              viseme: z.string().optional(),
              amplitude: z.number().min(0).max(1).optional(),
            })
          )
          .optional()
          .describe("Optional timed lip-sync keyframe envelope for voicebox speech."),
        duration_ms: z
          .number()
          .min(0)
          .max(120_000)
          .optional()
          .describe("Optional auto-stop duration in milliseconds."),
      },
    },
    async (args) => {
      try {
        const params: SetSpeakingStateParams = {
          active: args.active,
          keyframes: args.keyframes,
          durationMs: args.duration_ms,
        };

        const av = args.amplitude_or_viseme;
        if (typeof av === "number") {
          params.amplitude = av;
        } else if (typeof av === "string") {
          params.viseme = av;
        } else if (av && typeof av === "object") {
          params.weights = av;
        }

        const result = await bridge.callViewport<SetSpeakingStateResult>(
          "set_speaking_state",
          params as unknown as Record<string, unknown>
        );
        return jsonResult(result);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "move_character",
    {
      title: "Move Character",
      description:
        "Move the active character on the viewport/overlay and optionally adjust uniform scale.",
      inputSchema: {
        x: z
          .number()
          .describe("Horizontal coordinate (0..1 normalized by default, pixels, or world X)."),
        y: z
          .number()
          .describe("Vertical coordinate (0..1 normalized by default, pixels, or world Y)."),
        scale: z
          .number()
          .min(0.35)
          .max(2.5)
          .optional()
          .describe("Optional uniform scale factor (0.35..2.5)."),
        coordinate_space: z
          .enum(["normalized", "pixels", "world"])
          .optional()
          .describe("Coordinate space for x/y (default: 'normalized')."),
      },
    },
    async (args) => {
      try {
        const result = await bridge.callViewport<MoveCharacterResult>(
          "move_character",
          {
            x: args.x,
            y: args.y,
            scale: args.scale,
            coordinateSpace: args.coordinate_space ?? "normalized",
          }
        );
        return jsonResult(result);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "set_camera",
    {
      title: "Set Camera Preset",
      description:
        `Frame the active character using a camera preset (${CAMERA_PRESET_IDS.join(", ")}).`,
      inputSchema: {
        preset: z
          .enum(CAMERA_PRESET_IDS)
          .describe("Camera preset: 'full', 'upper', 'face', or 'reset'."),
        animate: z
          .boolean()
          .optional()
          .describe("Smoothly animate camera transition (default: true)."),
      },
    },
    async (args) => {
      try {
        const result = await bridge.callViewport<SetCameraResult>(
          "set_camera",
          {
            preset: args.preset,
            animate: args.animate ?? true,
          }
        );
        return jsonResult(result);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "get_viewer_state",
    {
      title: "Get Viewer State",
      description:
        "Inspect current viewport connection status, active character, transform, camera, lip-sync, expression, motion playback, and render flags.",
      inputSchema: {},
    },
    async () => {
      try {
        const isReady = await bridge.waitForViewport(250);
        if (!isReady) {
          const catalog = await readCatalog(assetsRoot);
          return jsonResult({
            connected: false,
            bridgeUrl: bridge.url,
            bridgeMode: bridge.mode,
            catalogCharacterCount: catalog.characters.length,
            message:
              "No active gacha-models viewport connected. Run 'npm run dev' or 'npm run tauri:dev'.",
          });
        }
        const state = await bridge.callViewport<ViewerStateResult>(
          "get_viewer_state",
          {}
        );
        return jsonResult(state);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "poll_interactions",
    {
      title: "Poll User Interactions",
      description:
        "Return queued user click, headpat/pet, and drag events emitted by the live companion viewport.",
      inputSchema: {
        clear: z
          .boolean()
          .optional()
          .describe("Clear returned events from the queue (default: true)."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(200)
          .optional()
          .describe("Maximum number of events to return (default: 50)."),
        since_id: z
          .number()
          .int()
          .optional()
          .describe("Only return events with id strictly greater than since_id."),
      },
    },
    async (args) => {
      try {
        const polled = bridge.pollInteractions({
          clear: args.clear ?? true,
          limit: args.limit ?? 50,
          sinceId: args.since_id,
        });
        return jsonResult({
          connected: bridge.isViewportConnected(),
          count: polled.events.length,
          events: polled.events,
          droppedCount: polled.droppedCount,
          remainingCount: polled.remainingCount,
        });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "capture_frame",
    {
      title: "Capture Live Frame",
      description:
        "Capture a PNG or JPEG screenshot directly from the active WebGL viewport canvas.",
      inputSchema: {
        max_width: z
          .number()
          .int()
          .min(0)
          .max(4096)
          .optional()
          .describe("Max output width in pixels (default 1280; 0 keeps native size)."),
        format: z
          .enum(["png", "jpeg"])
          .optional()
          .describe("Image format (default 'png', preserves alpha transparency)."),
        quality: z
          .number()
          .min(0.1)
          .max(1)
          .optional()
          .describe("Compression quality for JPEG (default 0.92)."),
      },
    },
    async (args) => {
      try {
        const frame = await bridge.callViewport<CaptureFrameResult>(
          "capture_frame",
          {
            maxWidth: args.max_width,
            format: args.format,
            quality: args.quality,
          },
          { timeoutMs: 15_000 }
        );
        return {
          content: [
            {
              type: "image",
              data: frame.dataBase64,
              mimeType: frame.mimeType,
            },
            {
              type: "text",
              text: JSON.stringify({
                width: frame.width,
                height: frame.height,
                mimeType: frame.mimeType,
              }),
            },
          ],
        };
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "get_rig_diagnostics",
    {
      title: "Get Rig & Hitbox Diagnostics",
      description:
        "Inspect bound/missing hitboxes, bone names, head bone world position, and per-mesh bounding centers/extents for the active character.",
      inputSchema: {},
    },
    async () => {
      try {
        await bridge.waitForViewport(5000);
        const diag = await bridge.callViewport<RigDiagnosticsResult>(
          "get_rig_diagnostics",
          {}
        );
        return jsonResult(diag);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "set_character_rotation",
    {
      title: "Set Character Rotation",
      description:
        "Set the active character's root Euler rotation in degrees and optionally toggle debug hitboxes or physics.",
      inputSchema: {
        x_deg: z.number().optional().describe("X rotation in degrees."),
        y_deg: z.number().optional().describe("Y rotation in degrees."),
        z_deg: z.number().optional().describe("Z rotation in degrees."),
        hitboxes_visible: z
          .boolean()
          .optional()
          .describe("Optionally show or hide debug hitbox wireframes."),
        physics_enabled: z
          .boolean()
          .optional()
          .describe("Optionally enable or disable physics."),
      },
    },
    async (args) => {
      try {
        await bridge.waitForViewport(5000);
        const res = await bridge.callViewport<SetCharacterRotationResult>(
          "set_character_rotation",
          {
            xDeg: args.x_deg,
            yDeg: args.y_deg,
            zDeg: args.z_deg,
            hitboxesVisible: args.hitboxes_visible,
            physicsEnabled: args.physics_enabled,
          }
        );
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "avatar_perform",
    {
      title: "Avatar Perform (Chat Turn)",
      description:
        "Simplified single-call endpoint for chat avatars. Optionally sets an expression, triggers a gesture ('idle', 'nod', 'shake_head', 'ponder', 'laugh_forward', 'laugh_back', 'wave_l', 'wave_r'), and drives lip-sync from audio_url / audio_base64 (live Web Audio amplitude) or timed keyframes.",
      inputSchema: {
        expression: z
          .string()
          .optional()
          .describe("Expression preset ('neutral', 'happy', 'shy', 'surprised', 'wink', 'angry', 'sad')."),
        expression_weight: z
          .number()
          .min(0)
          .max(1)
          .optional()
          .describe("Optional expression strength (0..1, default: 0.9)."),
        gesture: z
          .string()
          .optional()
          .describe("Optional gesture clip id ('idle', 'nod', 'shake_head', 'ponder', 'laugh_forward', 'laugh_back', 'wave_l', 'wave_r')."),
        gesture_loop: z
          .boolean()
          .optional()
          .describe("Whether the gesture should loop (default: false)."),
        audio_url: z
          .string()
          .optional()
          .describe("Optional URL to an audio file to play with synced lip-sync."),
        audio_base64: z
          .string()
          .optional()
          .describe("Optional base64-encoded audio payload (or data URL) to play with synced lip-sync."),
        audio_mime_type: z
          .string()
          .optional()
          .describe("MIME type for audio_base64 (default: 'audio/wav')."),
        keyframes: z
          .array(
            z.object({
              time_ms: z.number(),
              viseme: z.string().optional(),
              amplitude: z.number().min(0).max(1).optional(),
            })
          )
          .optional()
          .describe("Optional timed viseme/amplitude keyframes for mouth shapes."),
        speaking: z
          .boolean()
          .optional()
          .describe("Explicitly toggle speaking state when no audio is provided."),
        amplitude: z
          .number()
          .min(0)
          .max(1)
          .optional()
          .describe("Optional speaking amplitude (0..1) when speaking=true without audio."),
        duration_ms: z
          .number()
          .optional()
          .describe("Optional duration in ms for expression/speaking hold."),
        caption: z
          .string()
          .optional()
          .describe("Optional caption text (shown only if demo overlay is active)."),
      },
    },
    async (args) => {
      try {
        await bridge.waitForViewport(5000);
        const res = await bridge.callViewport<AvatarPerformResult>(
          "avatar_perform",
          {
            expression: args.expression,
            expressionWeight: args.expression_weight,
            gesture: args.gesture,
            gestureLoop: args.gesture_loop,
            audioUrl: args.audio_url,
            audioBase64: args.audio_base64,
            audioMimeType: args.audio_mime_type,
            keyframes: args.keyframes,
            speaking: args.speaking,
            amplitude: args.amplitude,
            durationMs: args.duration_ms,
            caption: args.caption,
          }
        );
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.registerTool(
    "set_avatar_mode",
    {
      title: "Set Avatar Mode",
      description:
        "Toggle the clean chat-embed avatar mode (hides HUD chrome, locks camera to torso-and-up preset, optionally enables transparent backdrop or demo caption loop).",
      inputSchema: {
        enabled: z.boolean().describe("Enable or disable avatar mode."),
        transparent: z
          .boolean()
          .optional()
          .describe("Use transparent backdrop when avatar mode is enabled (default: true)."),
        lock_camera: z
          .boolean()
          .optional()
          .describe("Lock orbit/zoom camera controls in avatar mode (default: true)."),
        preset: z
          .enum(CAMERA_PRESET_IDS)
          .optional()
          .describe("Camera framing preset (default: 'bust')."),
        demo: z
          .boolean()
          .optional()
          .describe("Show the scripted demo showcase loop and captions (default: false)."),
      },
    },
    async (args) => {
      try {
        await bridge.waitForViewport(5000);
        const res = await bridge.callViewport<SetAvatarModeResult>(
          "set_avatar_mode",
          {
            enabled: args.enabled,
            transparent: args.transparent,
            lockCamera: args.lock_camera,
            preset: args.preset,
            demo: args.demo,
          }
        );
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  return server;
}
