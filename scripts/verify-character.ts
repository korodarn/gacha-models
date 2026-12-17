import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import type { RigDiagnosticsResult } from "../packages/mcp-server/src/protocol.ts";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");
const SERVER_ENTRY = path.join(PROJECT_ROOT, "packages/mcp-server/dist/index.js");

interface VerifyOptions {
  character?: string;
  angles: number[];
  camera: "full" | "upper" | "face" | "reset";
  hitboxes: boolean;
  physics: boolean;
  frames: boolean;
  outDir?: string;
}

function parseArgs(argv: string[]): VerifyOptions {
  const opts: VerifyOptions = {
    angles: [0, 90, 180, 270],
    camera: "full",
    hitboxes: false,
    physics: false,
    frames: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--char" && argv[i + 1]) {
      opts.character = argv[++i];
    } else if (arg === "--angles" && argv[i + 1]) {
      opts.angles = argv[++i]
        .split(",")
        .map((n) => Number(n.trim()))
        .filter((n) => Number.isFinite(n));
    } else if (arg === "--camera" && argv[i + 1]) {
      const cam = argv[++i];
      if (cam === "full" || cam === "upper" || cam === "face" || cam === "reset") {
        opts.camera = cam;
      }
    } else if (arg === "--hitboxes") {
      opts.hitboxes = true;
    } else if (arg === "--physics") {
      opts.physics = true;
    } else if (arg === "--no-frames") {
      opts.frames = false;
    } else if (arg === "--out" && argv[i + 1]) {
      opts.outDir = argv[++i];
    }
  }
  return opts;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function rotateYPoint(
  p: { x: number; y: number; z: number },
  origin: { x: number; y: number; z: number },
  deg: number
): { x: number; y: number; z: number } {
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const dx = p.x - origin.x;
  const dz = p.z - origin.z;
  return {
    x: origin.x + dx * c + dz * s,
    y: p.y,
    z: origin.z - dx * s + dz * c,
  };
}

function dist3(
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number }
): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

async function tryStitchContactSheet(
  framePaths: string[],
  outPath: string
): Promise<boolean> {
  if (framePaths.length === 0) return false;
  try {
    const pyScript = `
import sys
from PIL import Image, ImageDraw
paths = sys.argv[1:-1]
out_path = sys.argv[-1]
imgs = [Image.open(p).convert("RGBA") for p in paths]
cols = 2
rows = (len(imgs) + 1) // 2
w = max(im.width for im in imgs)
h = max(im.height for im in imgs)
sheet = Image.new("RGBA", (cols * w, rows * h), (18, 22, 32, 255))
for idx, im in enumerate(imgs):
    x = (idx % cols) * w
    y = (idx // cols) * h
    sheet.paste(im, (x, y), im)
sheet.save(out_path)
`;
    await execFileAsync("python3", ["-c", pyScript, ...framePaths, outPath]);
    return fs.existsSync(outPath);
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(SERVER_ENTRY)) {
    throw new Error("MCP server not built. Run 'npm run mcp:build' first.");
  }

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_ENTRY],
    cwd: PROJECT_ROOT,
  });
  const client = new Client(
    { name: "gacha-verify-cli", version: "0.1.0" },
    { capabilities: {} }
  );

  await client.connect(transport);
  try {
    // Wait up to 10s for the browser/Tauri viewport WebSocket to reconnect to this hub
    let connected = false;
    for (let attempt = 0; attempt < 20; attempt++) {
      const stateRes = await client.callTool({
        name: "get_viewer_state",
        arguments: {},
      });
      const stateText = (stateRes.content as Array<{ type: string; text?: string }>).find(
        (c) => c.type === "text"
      )?.text;
      if (stateText && stateText.trim().startsWith("{")) {
        const parsed = JSON.parse(stateText) as { connected?: boolean };
        if (parsed.connected !== false) {
          connected = true;
          break;
        }
      }
      await sleep(500);
    }
    if (!connected) {
      throw new Error(
        "Timed out waiting 10s for the viewer on ws://127.0.0.1:17890. Make sure the browser tab is open and MCP Bridge is enabled."
      );
    }

    if (opts.character) {
      console.log(`Loading character: ${opts.character}...`);
      await client.callTool({
        name: "load_character",
        arguments: { character_id: opts.character },
      });
      await sleep(300);
    }

    await client.callTool({
      name: "set_camera",
      arguments: { preset: opts.camera },
    });
    await sleep(350);

    const baseDiagRes = await client.callTool({
      name: "get_rig_diagnostics",
      arguments: {},
    });
    const baseText = (baseDiagRes.content as Array<{ type: string; text?: string }>).find(
      (c) => c.type === "text"
    )?.text;
    if (!baseText) throw new Error("No diagnostics returned.");
    if (!baseText.trim().startsWith("{")) {
      throw new Error(
        `No active viewport connected (${baseText.trim()}). Start 'npm run dev' and open the viewer in your browser first.`
      );
    }
    const baseDiag = JSON.parse(baseText) as RigDiagnosticsResult;
    if (!baseDiag.loaded || !baseDiag.characterId) {
      throw new Error("No character is currently loaded in the viewport.");
    }

    const slug = baseDiag.characterId.replace(/[^a-z0-9_-]/gi, "_");
    const outDir = path.resolve(
      PROJECT_ROOT,
      opts.outDir ?? path.join("logs", "verify", slug)
    );
    await fsp.mkdir(outDir, { recursive: true });

    const origRot = baseDiag.rootRotationDeg;
    const snapshots: Array<{ angleDeg: number; diag: RigDiagnosticsResult }> = [];
    const framePaths: string[] = [];

    for (const angle of opts.angles) {
      await client.callTool({
        name: "set_character_rotation",
        arguments: {
          x_deg: origRot.x,
          y_deg: angle,
          z_deg: origRot.z,
          hitboxes_visible: opts.hitboxes,
          physics_enabled: opts.physics,
        },
      });
      await sleep(180);

      const diagRes = await client.callTool({
        name: "get_rig_diagnostics",
        arguments: {},
      });
      const diagText = (diagRes.content as Array<{ type: string; text?: string }>).find(
        (c) => c.type === "text"
      )?.text;
      if (!diagText) continue;
      const diag = JSON.parse(diagText) as RigDiagnosticsResult;
      snapshots.push({ angleDeg: angle, diag });

      if (opts.frames) {
        const capRes = await client.callTool({
          name: "capture_frame",
          arguments: { max_width: 640, format: "png" },
        });
        const imgPart = (
          capRes.content as Array<{ type: string; data?: string }>
        ).find((c) => c.type === "image");
        if (imgPart?.data) {
          const framePath = path.join(outDir, `angle-${angle}.png`);
          await fsp.writeFile(framePath, Buffer.from(imgPart.data, "base64"));
          framePaths.push(framePath);
        }
      }
    }

    // Restore original rotation
    await client.callTool({
      name: "set_character_rotation",
      arguments: {
        x_deg: origRot.x,
        y_deg: origRot.y,
        z_deg: origRot.z,
        hitboxes_visible: false,
      },
    });

    // Analyze mesh drift relative to expected rigid rotation around rootPosition
    const refSnap = snapshots[0];
    const meshDrift: Record<string, number> = {};
    if (refSnap) {
      const origin = refSnap.diag.rootPosition;
      for (const refMesh of refSnap.diag.meshes) {
        let maxErr = 0;
        for (const snap of snapshots.slice(1)) {
          const curMesh = snap.diag.meshes.find((m) => m.name === refMesh.name);
          if (!curMesh) continue;
          const deltaAngle = snap.angleDeg - refSnap.angleDeg;
          const expected = rotateYPoint(refMesh.worldCenter, origin, deltaAngle);
          const err = dist3(curMesh.worldCenter, expected);
          if (err > maxErr) maxErr = err;
        }
        meshDrift[refMesh.name] = Number(maxErr.toFixed(4));
      }
    }

    let contactSheetPath: string | null = null;
    if (framePaths.length > 0) {
      const candidate = path.join(outDir, "contact-sheet.png");
      if (await tryStitchContactSheet(framePaths, candidate)) {
        contactSheetPath = candidate;
      }
    }

    const report = {
      characterId: baseDiag.characterId,
      name: baseDiag.name,
      format: baseDiag.format,
      boneCount: baseDiag.boneCount,
      meshCount: baseDiag.meshCount,
      headBoneName: baseDiag.headBoneName,
      boundHitboxes: baseDiag.hitboxes.bound.map((h) => ({
        part: h.part,
        boneName: h.boneName,
        worldSize: h.worldSize,
      })),
      missingHitboxes: baseDiag.hitboxes.missing,
      meshDrift,
      sampleBoneNames: baseDiag.sampleBoneNames,
      contactSheetPath,
      framePaths,
    };

    const reportPath = path.join(outDir, "diagnostics.json");
    await fsp.writeFile(reportPath, JSON.stringify(report, null, 2), "utf8");

    console.log(`\n=== Rig Diagnostics: ${baseDiag.name} (${baseDiag.characterId}) ===`);
    console.log(`Format: ${baseDiag.format} | Meshes: ${baseDiag.meshCount} | Bones: ${baseDiag.boneCount}`);
    console.log(`Bound hitboxes (${report.boundHitboxes.length}): ${report.boundHitboxes.map((h) => `${h.part}->${h.boneName}`).join(", ")}`);
    console.log(`Missing hitboxes (${report.missingHitboxes.length}): ${report.missingHitboxes.join(", ") || "none"}`);
    console.log(`Mesh rotation drift:`, meshDrift);
    console.log(`Report saved: ${reportPath}`);
    if (contactSheetPath) {
      console.log(`Contact sheet: ${contactSheetPath}`);
    }
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error(`[verify-char error] ${(err as Error).message}`);
  process.exitCode = 1;
});
