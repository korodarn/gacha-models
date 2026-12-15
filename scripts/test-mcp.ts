import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import WebSocket from "ws";

import type {
  BridgeMessage,
  RpcRequestMessage,
} from "../packages/mcp-server/src/protocol.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");
const SERVER_ENTRY = path.join(
  PROJECT_ROOT,
  "packages/mcp-server/dist/index.js"
);

// Valid 1x1 transparent PNG
const ONE_BY_ONE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVQI12NgAAIAAAUAAeImBZsAAAAASUVORK5CYII=";

const EXPECTED_TOOLS = [
  "list_characters",
  "list_variants",
  "list_animations",
  "load_character",
  "play_animation",
  "set_expression",
  "set_speaking_state",
  "move_character",
  "set_camera",
  "get_viewer_state",
  "poll_interactions",
  "capture_frame",
] as const;

interface CliOptions {
  mock: boolean;
  outPath: string;
  waitInteractionsSec: number;
  port?: number;
  character?: string;
}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    mock: false,
    outPath: "/tmp/gacha-mcp-capture.png",
    waitInteractionsSec: 5,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--mock") {
      opts.mock = true;
    } else if (arg === "--out" && i + 1 < argv.length) {
      opts.outPath = path.resolve(argv[++i]);
    } else if (arg === "--wait-interactions" && i + 1 < argv.length) {
      const sec = Number(argv[++i]);
      if (Number.isFinite(sec) && sec >= 0) {
        opts.waitInteractionsSec = sec;
      }
    } else if (arg === "--port" && i + 1 < argv.length) {
      const p = Number.parseInt(argv[++i], 10);
      if (Number.isFinite(p) && p > 0 && p <= 65535) {
        opts.port = p;
      }
    } else if (arg === "--character" && i + 1 < argv.length) {
      opts.character = argv[++i];
    }
  }

  return opts;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("Failed to resolve ephemeral port")));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function spawnMcpClient(envOverrides: Record<string, string>): Promise<{
  client: Client;
  transport: StdioClientTransport;
  stderrLogs: string[];
}> {
  if (!fs.existsSync(SERVER_ENTRY)) {
    throw new Error(
      `Compiled MCP server not found at ${SERVER_ENTRY}. Run 'npm run mcp:build' first.`
    );
  }

  const mergedEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) mergedEnv[k] = v;
  }
  Object.assign(mergedEnv, envOverrides);

  const stderrLogs: string[] = [];
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_ENTRY],
    env: mergedEnv,
    stderr: "pipe",
  });

  if (transport.stderr) {
    transport.stderr.on("data", (chunk: Buffer | string) => {
      stderrLogs.push(String(chunk));
    });
  }

  const client = new Client({
    name: "gacha-models-mcp-test",
    version: "0.1.0",
  });

  await client.connect(transport);
  return { client, transport, stderrLogs };
}

type ToolResultContent = Array<
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string }
  | { type: string; [key: string]: unknown }
>;

async function callToolRaw(
  client: Client,
  name: string,
  args: Record<string, unknown>
): Promise<{ isError: boolean; content: ToolResultContent }> {
  const res = await client.callTool({ name, arguments: args });
  if (!("content" in res) || !Array.isArray(res.content)) {
    throw new Error(`Unexpected tool response shape for ${name}`);
  }
  return {
    isError: Boolean(res.isError),
    content: res.content as ToolResultContent,
  };
}

async function callToolJson<T = Record<string, unknown>>(
  client: Client,
  name: string,
  args: Record<string, unknown> = {}
): Promise<T> {
  const res = await callToolRaw(client, name, args);
  const firstText = res.content.find(
    (c): c is { type: "text"; text: string } => c.type === "text"
  );
  if (res.isError) {
    throw new Error(
      `MCP tool '${name}' failed: ${firstText?.text ?? "(no error text)"}`
    );
  }
  assert.ok(firstText, `Expected text content from tool '${name}'`);
  return JSON.parse(firstText.text) as T;
}

async function createTempAssetsSandbox(): Promise<string> {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "gacha-mcp-test-"));
  const realCatalogPath = path.join(PROJECT_ROOT, "assets", "catalog.json");

  if (fs.existsSync(realCatalogPath)) {
    await fsp.copyFile(realCatalogPath, path.join(tmpRoot, "catalog.json"));
  } else {
    const fallbackCatalog = {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      characters: [
        {
          id: "wuwa:yangyang",
          upstreamId: 40000009,
          game: "wuwa",
          slug: "yangyang",
          name: "Yangyang",
          isSkin: false,
          element: "Aero",
          weaponType: "Sword",
          gender: "Female",
          rarity: 4,
          format: "pmx",
          modelPath: "originals/wuwa/yangyang/model/Yangyang.pmx",
          auxTextures: [],
          source: {
            repo: "Phoshco/ww",
            directory: "ww/chars/Yangyang",
            pulledAt: new Date().toISOString(),
          },
        },
        {
          id: "wuwa:changli",
          upstreamId: 40000019,
          game: "wuwa",
          slug: "changli",
          name: "Changli",
          isSkin: false,
          element: "Fusion",
          weaponType: "Sword",
          gender: "Female",
          rarity: 5,
          format: "pmx",
          modelPath: "originals/wuwa/changli/model/Changli.pmx",
          auxTextures: [],
          source: {
            repo: "Phoshco/ww",
            directory: "ww/chars/Changli/Changli",
            pulledAt: new Date().toISOString(),
          },
        },
        {
          id: "wuwa:changli-skin",
          upstreamId: 40000019,
          game: "wuwa",
          slug: "changli-skin",
          name: "Changli",
          isSkin: true,
          baseCharacterName: "Changli",
          element: "Fusion",
          weaponType: "Sword",
          gender: "Female",
          rarity: 5,
          format: "pmx",
          modelPath: "originals/wuwa/changli-skin/model/Changli.pmx",
          auxTextures: [],
          source: {
            repo: "Phoshco/ww",
            directory: "ww/chars/Changli/Changli_skin",
            pulledAt: new Date().toISOString(),
          },
        },
      ],
    };
    await fsp.writeFile(
      path.join(tmpRoot, "catalog.json"),
      JSON.stringify(fallbackCatalog, null, 2),
      "utf8"
    );
  }

  // Create a mock derived variant under variants/wuwa/yangyang/test-outfit/
  const variantModelDir = path.join(
    tmpRoot,
    "variants",
    "wuwa",
    "yangyang",
    "test-outfit",
    "model"
  );
  await fsp.mkdir(variantModelDir, { recursive: true });
  await fsp.writeFile(
    path.join(variantModelDir, "..", "variant.json"),
    JSON.stringify({
      name: "Test Outfit",
      parent_id: "wuwa:yangyang",
      request_id: "req-mock-001",
      created_at: new Date().toISOString(),
      status: "approved",
      notes: "Temporary mock variant for MCP verification",
    }),
    "utf8"
  );
  await fsp.writeFile(
    path.join(variantModelDir, "YangyangTest.pmx"),
    Buffer.from("PMX MOCK")
  );
  await fsp.writeFile(
    path.join(variantModelDir, "T_Test_N.png"),
    Buffer.from(ONE_BY_ONE_PNG_BASE64, "base64")
  );

  // Create a mock shared BVMD motion under motions/shared/
  const sharedMotionsDir = path.join(tmpRoot, "motions", "shared");
  await fsp.mkdir(sharedMotionsDir, { recursive: true });
  await fsp.writeFile(
    path.join(sharedMotionsDir, "mock_wave.bvmd"),
    Buffer.from("BVMD MOCK")
  );

  return tmpRoot;
}

async function connectMockViewport(port: number): Promise<{
  ws: WebSocket;
  receivedRpcs: RpcRequestMessage[];
  close: () => Promise<void>;
}> {
  const receivedRpcs: RpcRequestMessage[] = [];
  let activeCharacterId: string | null = "wuwa:yangyang";
  let activeVariantId: string | null = null;
  let lastScale = 1;
  let lastPos = { x: 0, y: 0, z: 0 };

  const ws = new WebSocket(`ws://127.0.0.1:${port}?role=viewport`);

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Mock viewport WS open timeout")),
      3000
    );
    let sawHello = false;

    ws.on("open", () => {
      ws.send(
        JSON.stringify({
          type: "viewport_ready",
          runtime: "browser",
          viewport: { width: 1280, height: 800 },
          activeCharacterId,
          activeVariantId,
        } satisfies BridgeMessage)
      );
    });

    ws.on("message", (raw) => {
      const msg = JSON.parse(String(raw)) as BridgeMessage;
      if (msg.type === "bridge_hello") {
        assert.equal(msg.protocol, "gacha-models-mcp-bridge");
        assert.equal(msg.role, "hub");
        sawHello = true;
        clearTimeout(timer);
        resolve();
        return;
      }

      if (msg.type !== "rpc_request") return;
      receivedRpcs.push(msg);

      let result: unknown = {};
      const params = msg.params ?? {};

      switch (msg.method) {
        case "load_character": {
          activeCharacterId = String(params.characterId ?? "wuwa:yangyang");
          activeVariantId = params.variantId ? String(params.variantId) : null;
          const entry = params.entry as { name?: string; format?: string };
          result = {
            loaded: true,
            characterId: activeCharacterId,
            variantId: activeVariantId,
            name: entry?.name ?? "Yangyang",
            format: entry?.format ?? "pmx",
            stats: {
              meshCount: 12,
              vertexCount: 42000,
              materialCount: 18,
              boneCount: 180,
              morphCount: 64,
              loadMs: 42,
              auxBoundCount: 10,
            },
            morphCount: 64,
            availableVisemes: ["あ", "い", "う", "え", "お"],
          };
          break;
        }
        case "play_animation": {
          result = {
            clipId: String(params.clipId ?? "idle"),
            kind: params.kind === "motion_file" ? "motion_file" : "builtin",
            animState:
              params.kind === "motion_file"
                ? "custom_motion"
                : params.clipId === "idle"
                  ? "idle"
                  : "reacting",
            loop: Boolean(params.loop),
            blendMs: Number(params.blendMs ?? 180),
          };
          break;
        }
        case "set_expression": {
          result = {
            preset: String(params.preset ?? "neutral"),
            weight: Number(params.weight ?? 1),
            durationMs:
              params.durationMs !== undefined ? Number(params.durationMs) : null,
            appliedMorphs:
              params.preset === "neutral" ? {} : { "笑い": Number(params.weight ?? 1) },
          };
          break;
        }
        case "set_speaking_state": {
          const active = Boolean(params.active);
          result = {
            active,
            mode: !active
              ? "idle"
              : Array.isArray(params.keyframes)
                ? "keyframes"
                : params.weights || params.viseme
                  ? "viseme"
                  : params.amplitude !== undefined
                    ? "amplitude"
                    : "simulated",
            amplitude: active ? Number(params.amplitude ?? 0.65) : 0,
            vowels: { a: active ? 0.6 : 0, i: 0, u: 0, e: 0, o: 0 },
            mappedMorphs: { a: "あ", i: "い", u: "う", e: "え", o: "お" },
          };
          break;
        }
        case "move_character": {
          if (typeof params.scale === "number") {
            lastScale = params.scale;
          }
          lastPos = {
            x: Number(params.x ?? 0.5) * 10 - 5,
            y: Number(params.y ?? 0.5) * -10 + 5,
            z: 0,
          };
          result = {
            position: lastPos,
            normalizedPosition: {
              x: Number(params.x ?? 0.5),
              y: Number(params.y ?? 0.5),
            },
            scale: lastScale,
            screenRect: { x: 480, y: 120, width: 320, height: 560 },
          };
          break;
        }
        case "set_camera": {
          result = {
            preset: String(params.preset ?? "full"),
            camera: {
              alpha: -1.5708,
              beta: 1.47,
              radius: params.preset === "face" ? 5.2 : 22.0,
              target: { x: 0, y: params.preset === "face" ? 14 : 8, z: 0 },
            },
          };
          break;
        }
        case "get_viewer_state": {
          result = {
            connected: true,
            runtime: "browser",
            viewport: { width: 1280, height: 800 },
            activeCharacter: activeCharacterId
              ? {
                  id: activeCharacterId,
                  name: "Yangyang",
                  variantId: activeVariantId,
                  format: "pmx",
                  boneCount: 180,
                  morphCount: 64,
                }
              : null,
            transform: {
              position: lastPos,
              normalizedPosition: { x: 0.5, y: 0.5 },
              rotationDeg: { x: 0, y: 0, z: 0 },
              scale: lastScale,
              screenRect: { x: 480, y: 120, width: 320, height: 560 },
            },
            camera: {
              alpha: -1.5708,
              beta: 1.47,
              radius: 22,
              target: { x: 0, y: 8, z: 0 },
            },
            companion: {
              animState: "idle",
              activeReaction: null,
              lookAtEnabled: true,
              hitboxesVisible: false,
              hoveredPart: null,
              isDraggingCharacter: false,
              speakingSimulated: false,
            },
            lipSync: {
              active: false,
              mode: "idle",
              amplitude: 0,
              vowels: { a: 0, i: 0, u: 0, e: 0, o: 0 },
              mappedMorphs: { a: "あ", i: "い", u: "う", e: "え", o: "お" },
            },
            expression: { activePreset: "neutral", morphValues: {} },
            motion: {
              hasMotion: false,
              name: null,
              isPlaying: false,
              currentTime: 0,
              duration: 0,
              speed: 1,
              loop: true,
            },
            render: {
              backdrop: "dark",
              shaderMode: "toon",
              lightingPreset: "daylight",
              physicsEnabled: false,
              idleEnabled: true,
              outlinesEnabled: true,
              wireframe: false,
              controlsVisible: true,
            },
          };
          break;
        }
        case "capture_frame": {
          const fmt = params.format === "jpeg" ? "image/jpeg" : "image/png";
          result = {
            dataBase64: ONE_BY_ONE_PNG_BASE64,
            mimeType: fmt,
            width: Number(params.maxWidth ?? 1280) || 1,
            height: 1,
          };
          break;
        }
      }

      ws.send(
        JSON.stringify({
          type: "rpc_response",
          id: msg.id,
          ok: true,
          result,
        } satisfies BridgeMessage)
      );
    });

    ws.on("error", (err) => {
      if (!sawHello) {
        clearTimeout(timer);
        reject(err);
      }
    });
  });

  return {
    ws,
    receivedRpcs,
    close: async () => {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
    },
  };
}

async function runMockSuite(): Promise<void> {
  console.log("[mcp:test] Starting automated --mock verification suite...");
  const tmpAssets = await createTempAssetsSandbox();
  const port = await findFreePort();

  let primary: Awaited<ReturnType<typeof spawnMcpClient>> | null = null;
  let secondary: Awaited<ReturnType<typeof spawnMcpClient>> | null = null;
  let mockViewport: Awaited<ReturnType<typeof connectMockViewport>> | null = null;

  try {
    primary = await spawnMcpClient({
      GACHA_ASSETS_ROOT: tmpAssets,
      GACHA_MCP_WS_PORT: String(port),
      GACHA_MCP_WAIT_VIEWPORT_MS: "350",
    });

    // 1. Verify tool registry
    const { tools } = await primary.client.listTools();
    const names = new Set(tools.map((t) => t.name));
    for (const expected of EXPECTED_TOOLS) {
      assert.ok(names.has(expected), `Missing registered MCP tool: ${expected}`);
    }
    console.log(`[mock] Verified all ${EXPECTED_TOOLS.length} MCP tools registered.`);

    // 2. Verify disconnected state behavior
    const disconnectedState = await callToolJson<{ connected: boolean }>(
      primary.client,
      "get_viewer_state"
    );
    assert.equal(disconnectedState.connected, false);

    const disconnectedCap = await callToolRaw(primary.client, "capture_frame", {});
    assert.equal(disconnectedCap.isError, true);
    console.log("[mock] Verified clean disconnected error handling.");

    // 3. Connect mock viewport
    mockViewport = await connectMockViewport(port);
    await sleep(60);

    const connectedState = await callToolJson<{ connected: boolean }>(
      primary.client,
      "get_viewer_state"
    );
    assert.equal(connectedState.connected, true);

    // 4. list_characters, list_variants, list_animations
    const chars = await callToolJson<{
      count: number;
      characters: Array<{ id: string; isSkin: boolean }>;
    }>(primary.client, "list_characters", {});
    assert.ok(chars.count >= 2, "Expected at least 2 characters in catalog");

    const yyVariants = await callToolJson<{
      variants: Array<{ variantId: string; kind: string }>;
    }>(primary.client, "list_variants", { character_id: "wuwa:yangyang" });
    assert.ok(
      yyVariants.variants.some((v) => v.variantId === "test-outfit"),
      "Expected filesystem test-outfit variant for wuwa:yangyang"
    );

    if (chars.characters.some((c) => c.id === "wuwa:changli")) {
      const changliVariants = await callToolJson<{
        variants: Array<{ variantId: string; kind: string }>;
      }>(primary.client, "list_variants", { character_id: "wuwa:changli" });
      assert.ok(
        changliVariants.variants.some((v) => v.variantId === "wuwa:changli-skin"),
        "Expected wuwa:changli-skin variant for wuwa:changli"
      );
    }

    const anims = await callToolJson<{
      builtinClips: Array<{ id: string }>;
      motionFiles: Array<{ clipId: string }>;
    }>(primary.client, "list_animations", {});
    assert.ok(anims.builtinClips.some((c) => c.id === "nod"));
    assert.ok(anims.builtinClips.some((c) => c.id === "shake_head"));
    assert.ok(
      anims.motionFiles.some((m) => m.clipId === "shared/mock_wave.bvmd"),
      "Expected mock_wave.bvmd in motions/shared/"
    );
    console.log("[mock] Verified catalog, variant, skin, and motion discovery.");

    // 5. load_character (with variant)
    const loadRes = await callToolJson<{
      loaded: boolean;
      variantId: string | null;
    }>(primary.client, "load_character", {
      character_id: "wuwa:yangyang",
      variant_id: "test-outfit",
    });
    assert.equal(loadRes.loaded, true);
    assert.equal(loadRes.variantId, "test-outfit");
    const lastLoadRpc = [...mockViewport.receivedRpcs]
      .reverse()
      .find((r) => r.method === "load_character");
    assert.ok(lastLoadRpc);
    assert.match(
      String((lastLoadRpc.params.entry as { modelPath: string }).modelPath),
      /variants\/wuwa\/yangyang\/test-outfit\/model\/YangyangTest\.pmx$/
    );

    // 6. play_animation (built-in & motion_file)
    const waveAnim = await callToolJson<{ kind: string; loop: boolean }>(
      primary.client,
      "play_animation",
      { clip_id: "wave_r", loop: true, blend_ms: 240 }
    );
    assert.equal(waveAnim.kind, "builtin");
    assert.equal(waveAnim.loop, true);

    const fileAnim = await callToolJson<{ kind: string; clipId: string }>(
      primary.client,
      "play_animation",
      { clip_id: "shared/mock_wave.bvmd", loop: false, blend_ms: 150 }
    );
    assert.equal(fileAnim.kind, "motion_file");
    assert.equal(fileAnim.clipId, "shared/mock_wave.bvmd");

    // 7. set_expression
    const exprRes = await callToolJson<{ preset: string; durationMs: number }>(
      primary.client,
      "set_expression",
      { preset: "happy", weight: 0.85, duration_ms: 1500 }
    );
    assert.equal(exprRes.preset, "happy");
    assert.equal(exprRes.durationMs, 1500);

    // 8. set_speaking_state (all modes)
    await callToolJson(primary.client, "set_speaking_state", {
      active: true,
      amplitude_or_viseme: 0.72,
    });
    await callToolJson(primary.client, "set_speaking_state", {
      active: true,
      amplitude_or_viseme: "あ",
    });
    await callToolJson(primary.client, "set_speaking_state", {
      active: true,
      amplitude_or_viseme: { a: 0.7, o: 0.3 },
    });
    const kfRes = await callToolJson<{ mode: string }>(
      primary.client,
      "set_speaking_state",
      {
        active: true,
        keyframes: [
          { time_ms: 0, viseme: "a", amplitude: 0.8 },
          { time_ms: 180, viseme: "i", amplitude: 0.7 },
          { time_ms: 360, viseme: "sil", amplitude: 0 },
        ],
      }
    );
    assert.equal(kfRes.mode, "keyframes");
    const stopSpeakRes = await callToolJson<{ active: boolean }>(
      primary.client,
      "set_speaking_state",
      { active: false }
    );
    assert.equal(stopSpeakRes.active, false);

    // 9. move_character & set_camera
    const moveRes = await callToolJson<{ scale: number }>(
      primary.client,
      "move_character",
      { x: 0.7, y: 0.6, scale: 1.15 }
    );
    assert.equal(moveRes.scale, 1.15);

    const camRes = await callToolJson<{ preset: string }>(
      primary.client,
      "set_camera",
      { preset: "face", animate: true }
    );
    assert.equal(camRes.preset, "face");

    // 10. capture_frame (PNG image block + magic bytes check)
    const capRes = await callToolRaw(primary.client, "capture_frame", {
      max_width: 800,
      format: "png",
    });
    assert.equal(capRes.isError, false);
    const imgBlock = capRes.content.find(
      (c): c is { type: "image"; data: string; mimeType: string } =>
        c.type === "image"
    );
    assert.ok(imgBlock, "Expected MCP image content block from capture_frame");
    assert.equal(imgBlock.mimeType, "image/png");
    const pngBytes = Buffer.from(imgBlock.data, "base64");
    assert.deepEqual(
      [...pngBytes.subarray(0, 4)],
      [0x89, 0x50, 0x4e, 0x47],
      "Decoded capture_frame data must be valid PNG"
    );
    console.log("[mock] Verified RPC round-trips, lip-sync payloads, and PNG capture.");

    // 11. poll_interactions FIFO queue + clear
    mockViewport.ws.send(
      JSON.stringify({
        type: "interaction_event",
        event: {
          id: 101,
          type: "on_part_petted",
          part: "head",
          timestampMs: Date.now(),
          pointer: { x: 640, y: 210 },
        },
      } satisfies BridgeMessage)
    );
    mockViewport.ws.send(
      JSON.stringify({
        type: "interaction_event",
        event: {
          id: 102,
          type: "on_part_clicked",
          part: "face",
          timestampMs: Date.now(),
          pointer: { x: 645, y: 240 },
        },
      } satisfies BridgeMessage)
    );
    await sleep(80);

    const poll1 = await callToolJson<{
      count: number;
      events: Array<{ id: number; type: string; part: string | null }>;
    }>(primary.client, "poll_interactions", { clear: true });
    assert.equal(poll1.count, 2);
    assert.equal(poll1.events[0].type, "on_part_petted");
    assert.equal(poll1.events[1].type, "on_part_clicked");

    const poll2 = await callToolJson<{ count: number }>(
      primary.client,
      "poll_interactions",
      { clear: true }
    );
    assert.equal(poll2.count, 0);
    console.log("[mock] Verified poll_interactions FIFO ordering and clear semantics.");

    // 12. Multi-client EADDRINUSE controller-relay failover
    secondary = await spawnMcpClient({
      GACHA_ASSETS_ROOT: tmpAssets,
      GACHA_MCP_WS_PORT: String(port),
      GACHA_MCP_WAIT_VIEWPORT_MS: "500",
    });

    const secState = await callToolJson<{ connected: boolean }>(
      secondary.client,
      "get_viewer_state"
    );
    assert.equal(secState.connected, true);

    const secExpr = await callToolJson<{ preset: string }>(
      secondary.client,
      "set_expression",
      { preset: "wink", weight: 1 }
    );
    assert.equal(secExpr.preset, "wink");

    mockViewport.ws.send(
      JSON.stringify({
        type: "interaction_event",
        event: {
          id: 103,
          type: "on_part_clicked",
          part: "hand_r",
          timestampMs: Date.now(),
          pointer: { x: 520, y: 420 },
        },
      } satisfies BridgeMessage)
    );
    await sleep(80);

    const secPoll = await callToolJson<{
      events: Array<{ id: number; part: string | null }>;
    }>(secondary.client, "poll_interactions", { clear: true });
    assert.ok(
      secPoll.events.some((e) => e.id === 103 && e.part === "hand_r"),
      "Secondary MCP controller must receive relayed interaction events"
    );
    console.log("[mock] Verified multi-client EADDRINUSE controller relay.");
    console.log("[mcp:test] ALL MOCK ASSERTIONS PASSED.");
  } finally {
    await secondary?.client.close().catch(() => {});
    await primary?.client.close().catch(() => {});
    await mockViewport?.close().catch(() => {});
    await fsp.rm(tmpAssets, { recursive: true, force: true }).catch(() => {});
  }
}

async function runLivePlaytest(opts: CliOptions): Promise<void> {
  const port = opts.port ?? 17890;
  console.log(
    `[mcp:test] Starting live MCP playtest choreography (ws://127.0.0.1:${port})...`
  );

  const spawned = await spawnMcpClient({
    GACHA_MCP_WS_PORT: String(port),
    GACHA_MCP_WAIT_VIEWPORT_MS: "4500",
  });

  try {
    // Wait up to 15s for the browser or Tauri viewport to connect
    let connected = false;
    for (let attempt = 0; attempt < 30; attempt++) {
      const state = await callToolJson<{ connected: boolean }>(
        spawned.client,
        "get_viewer_state"
      );
      if (state.connected) {
        connected = true;
        break;
      }
      if (attempt === 0) {
        console.log(
          `Waiting for live viewer on ws://127.0.0.1:${port} (launch 'npm run dev' or 'npm run tauri:dev')...`
        );
      }
      await sleep(500);
    }

    if (!connected) {
      throw new Error(
        `No live viewport connected on ws://127.0.0.1:${port} after 15s. Start 'npm run dev' or 'npm run tauri:dev' first (or pass '--mock' for offline automated verification).`
      );
    }

    const catalogRes = await callToolJson<{
      characters: Array<{ id: string; name: string; isSkin: boolean }>;
    }>(spawned.client, "list_characters", {});
    console.log(
      `Catalog characters (${catalogRes.characters.length}): ${catalogRes.characters.map((c) => c.id).join(", ")}`
    );

    const initialState = await callToolJson<{
      activeCharacter: { id: string; name: string } | null;
    }>(spawned.client, "get_viewer_state");

    let targetChar = opts.character;
    if (!targetChar && catalogRes.characters.length > 1) {
      const alt = catalogRes.characters.find(
        (c) => c.id !== initialState.activeCharacter?.id
      );
      targetChar = alt?.id;
    }

    if (targetChar) {
      console.log(`Switching character -> ${targetChar}...`);
      const loaded = await callToolJson<{ name: string; availableVisemes: string[] }>(
        spawned.client,
        "load_character",
        { character_id: targetChar }
      );
      console.log(
        `Loaded ${loaded.name} (visemes: ${loaded.availableVisemes.join(", ") || "none"})`
      );
      await sleep(400);
    }

    console.log("Framing face...");
    await callToolJson(spawned.client, "set_camera", {
      preset: "face",
      animate: true,
    });

    console.log("Cycling expressions (happy -> surprised -> wink -> neutral)...");
    for (const preset of ["happy", "surprised", "wink", "neutral"] as const) {
      await callToolJson(spawned.client, "set_expression", {
        preset,
        weight: 0.95,
      });
      await sleep(600);
    }

    console.log("Running simulated voicebox lip-sync keyframes...");
    await callToolJson(spawned.client, "set_speaking_state", {
      active: true,
      keyframes: [
        { time_ms: 0, viseme: "あ", amplitude: 0.85 },
        { time_ms: 220, viseme: "い", amplitude: 0.72 },
        { time_ms: 440, viseme: "う", amplitude: 0.78 },
        { time_ms: 660, viseme: "え", amplitude: 0.8 },
        { time_ms: 880, viseme: "お", amplitude: 0.88 },
        { time_ms: 1120, viseme: "あ", amplitude: 0.75 },
        { time_ms: 1380, viseme: "sil", amplitude: 0 },
      ],
    });
    await sleep(1550);

    console.log("Streaming scalar speaking amplitudes...");
    for (const amp of [0.4, 0.88, 0.55, 0.92, 0.3]) {
      await callToolJson(spawned.client, "set_speaking_state", {
        active: true,
        amplitude_or_viseme: amp,
      });
      await sleep(170);
    }
    await callToolJson(spawned.client, "set_speaking_state", { active: false });

    console.log("Framing full body + wave animation...");
    await callToolJson(spawned.client, "set_camera", {
      preset: "full",
      animate: true,
    });
    await callToolJson(spawned.client, "move_character", {
      x: 0.68,
      y: 0.54,
      scale: 1.0,
    });
    await callToolJson(spawned.client, "play_animation", {
      clip_id: "wave_r",
      loop: false,
      blend_ms: 220,
    });
    await sleep(1400);
    await callToolJson(spawned.client, "move_character", {
      x: 0.5,
      y: 0.52,
      scale: 1.0,
    });

    if (opts.waitInteractionsSec > 0) {
      console.log(
        `Waiting ${opts.waitInteractionsSec}s — click/headpat/drag the character in the viewport now to test poll_interactions()...`
      );
      await sleep(opts.waitInteractionsSec * 1000);
    }

    const interactions = await callToolJson<{
      count: number;
      events: unknown[];
    }>(spawned.client, "poll_interactions", { clear: true });
    console.log(
      `Captured ${interactions.count} interaction event(s):`,
      JSON.stringify(interactions.events)
    );

    console.log(`Capturing live frame -> ${opts.outPath}...`);
    const capRes = await callToolRaw(spawned.client, "capture_frame", {
      max_width: 1280,
      format: "png",
    });
    assert.equal(capRes.isError, false, "capture_frame returned an error");
    const img = capRes.content.find(
      (c): c is { type: "image"; data: string; mimeType: string } =>
        c.type === "image"
    );
    assert.ok(img, "Missing image content block from capture_frame");
    const buf = Buffer.from(img.data, "base64");
    await fsp.writeFile(opts.outPath, buf);
    console.log(
      `Saved ${buf.length.toLocaleString()} bytes (${img.mimeType}) to ${opts.outPath}`
    );
  } finally {
    await spawned.client.close().catch(() => {});
  }
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.mock) {
    await runMockSuite();
  } else {
    await runLivePlaytest(opts);
  }
}

main().catch((err) => {
  console.error(
    `[mcp:test] FAILED: ${err instanceof Error ? err.stack ?? err.message : String(err)}`
  );
  process.exit(1);
});
