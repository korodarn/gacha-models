import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";

import type {
  PullerGameId,
  PullerListItem,
  PullerListResponse,
  PullStreamEvent,
} from "../../src/types/puller";

const SCRIPT_BY_GAME: Record<PullerGameId, string> = {
  wuwa: "scripts/pull-wuwa.ts",
  nte: "scripts/pull-nte.ts",
  ake: "scripts/pull-ake.ts",
  mongil: "scripts/pull-mongil.ts",
};

export function isPullerGameId(value: string | null): value is PullerGameId {
  return value === "wuwa" || value === "nte" || value === "ake" || value === "mongil";
}

function appendPullerErrorLog(projectRoot: string, message: string, details?: string): void {
  try {
    const logDir = path.join(projectRoot, "logs");
    fs.mkdirSync(logDir, { recursive: true });
    const ts = new Date().toISOString();
    const cleanMsg = message.replace(/\r?\n/g, " ").trim();
    const cleanDetails = details ? ` | ${details.replace(/\r?\n/g, " ").trim()}` : "";
    fs.appendFileSync(
      path.join(logDir, "viewer-errors.log"),
      `[${ts}] [ERROR] [puller] ${cleanMsg}${cleanDetails}\n`,
      "utf8"
    );
  } catch {
    // Ignore logging failures
  }
}

export function parsePullListOutput(game: PullerGameId, stdout: string): PullerListItem[] {
  const items: PullerListItem[] = [];
  const lines = stdout.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("Total:")) continue;

    if (game === "ake") {
      // Example: Ardelia                slug=ardelia                  key=chr_0001_ardelia (Fire/Arts)
      const match = /^(.+?)\s+slug=([^\s]+)\s+key=([^\s]+)\s+\(([^)]+)\)$/.exec(line);
      if (!match) continue;
      const name = match[1].trim();
      const slug = match[2].trim();
      const key = match[3].trim();
      const meta = `${key} (${match[4].trim()})`;
      items.push({
        id: `${game}:${slug}`,
        slug,
        name,
        isSkin: false,
        meta,
        query: slug,
      });
      continue;
    }

    // WuWa, NTE, Mongil:
    // [BASE] Yangyang               slug=yangyang                   Aero/Sword (.pmx)
    const match = /^\[(BASE|SKIN)\]\s+(.+?)\s+slug=([^\s]+)\s+(.+)$/.exec(line);
    if (!match) continue;
    const isSkin = match[1] === "SKIN";
    const name = match[2].trim();
    const slug = match[3].trim();
    const meta = match[4].trim();
    items.push({
      id: `${game}:${slug}`,
      slug,
      name,
      isSkin,
      meta,
      query: slug,
    });
  }

  return items;
}

function runScriptCapture(
  scriptPath: string,
  args: string[],
  projectRoot: string,
  assetsRoot: string
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: projectRoot,
      env: {
        ...process.env,
        GACHA_ASSETS_ROOT: assetsRoot,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ code, stdout, stderr });
    });
  });
}

export async function handlePullListRequest(
  game: PullerGameId,
  projectRoot: string,
  assetsRoot: string,
  res: ServerResponse
): Promise<void> {
  const scriptRel = SCRIPT_BY_GAME[game];
  const scriptPath = path.join(projectRoot, scriptRel);

  try {
    const result = await runScriptCapture(scriptPath, ["--list"], projectRoot, assetsRoot);
    if (result.code !== 0) {
      const errText = (result.stderr || result.stdout || `Exited with code ${result.code}`).trim();
      appendPullerErrorLog(projectRoot, `Pull list failed (${game})`, errText);
      const payload: PullerListResponse = {
        ok: false,
        game,
        items: [],
        error: errText,
      };
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify(payload));
      return;
    }

    const items = parsePullListOutput(game, result.stdout);
    const payload: PullerListResponse = {
      ok: true,
      game,
      items,
    };
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify(payload));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    appendPullerErrorLog(projectRoot, `Pull list error (${game}): ${msg}`);
    const payload: PullerListResponse = {
      ok: false,
      game,
      items: [],
      error: msg,
    };
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify(payload));
  }
}

function sendSseEvent(res: ServerResponse, event: PullStreamEvent): void {
  if (res.writableEnded) return;
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    req.on("data", (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes <= 1024 * 1024) {
        chunks.push(chunk);
      }
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function runScriptStreaming(
  scriptPath: string,
  args: string[],
  projectRoot: string,
  assetsRoot: string,
  onLine: (line: string, stream: "stdout" | "stderr") => void,
  onChild: (child: ChildProcess | null) => void
): Promise<{ code: number | null; lastErrorLine: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: projectRoot,
      env: {
        ...process.env,
        GACHA_ASSETS_ROOT: assetsRoot,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    onChild(child);

    let lastErrorLine = "";
    const wireStream = (streamName: "stdout" | "stderr", readable: NodeJS.ReadableStream) => {
      let buffer = "";
      readable.on("data", (chunk: Buffer) => {
        buffer += chunk.toString("utf8");
        const parts = buffer.split(/\r?\n/);
        buffer = parts.pop() ?? "";
        for (const part of parts) {
          const trimmed = part.trimEnd();
          if (trimmed) {
            if (streamName === "stderr") {
              lastErrorLine = trimmed;
            }
            onLine(trimmed, streamName);
          }
        }
      });
      readable.on("end", () => {
        const trimmed = buffer.trimEnd();
        if (trimmed) {
          if (streamName === "stderr") {
            lastErrorLine = trimmed;
          }
          onLine(trimmed, streamName);
        }
      });
    };

    wireStream("stdout", child.stdout);
    wireStream("stderr", child.stderr);

    child.on("error", (err) => {
      onChild(null);
      reject(err);
    });
    child.on("close", (code) => {
      onChild(null);
      resolve({ code, lastErrorLine });
    });
  });
}

export async function handlePullRunRequest(
  req: IncomingMessage,
  res: ServerResponse,
  projectRoot: string,
  assetsRoot: string
): Promise<void> {
  let body: {
    game?: string;
    targets?: string[];
    importAll?: boolean;
    force?: boolean;
  };
  try {
    body = (await readJsonBody(req)) as typeof body;
  } catch {
    res.statusCode = 400;
    res.end("Invalid pull request JSON");
    return;
  }

  const game = body.game ?? null;
  if (!isPullerGameId(game)) {
    res.statusCode = 400;
    res.end("Invalid or missing game");
    return;
  }

  const scriptPath = path.join(projectRoot, SCRIPT_BY_GAME[game]);
  const force = Boolean(body.force);

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
  });

  let aborted = false;
  let activeChild: ChildProcess | null = null;
  req.on("close", () => {
    aborted = true;
    if (activeChild && !activeChild.killed) {
      activeChild.kill("SIGTERM");
    }
  });

  try {
    let targets = Array.isArray(body.targets)
      ? body.targets.map((t) => String(t).trim()).filter(Boolean)
      : [];

    if (body.importAll && targets.length === 0) {
      sendSseEvent(res, {
        type: "progress",
        line: `Listing ${game.toUpperCase()} catalog for Import All...`,
        stream: "stdout",
      });
      const listRes = await runScriptCapture(scriptPath, ["--list"], projectRoot, assetsRoot);
      if (listRes.code !== 0) {
        const errMsg = (listRes.stderr || listRes.stdout || "Failed to list catalog").trim();
        appendPullerErrorLog(projectRoot, `Import All list failed (${game})`, errMsg);
        sendSseEvent(res, {
          type: "done",
          ok: false,
          pulled: 0,
          total: 0,
          error: errMsg,
        });
        res.end();
        return;
      }
      targets = parsePullListOutput(game, listRes.stdout).map((item) => item.query);
    }

    if (targets.length === 0) {
      sendSseEvent(res, {
        type: "done",
        ok: false,
        pulled: 0,
        total: 0,
        error: "No characters selected to pull.",
      });
      res.end();
      return;
    }

    sendSseEvent(res, {
      type: "start",
      game,
      total: targets.length,
      targets,
    });

    let pulled = 0;
    for (let i = 0; i < targets.length; i++) {
      if (aborted) break;
      const target = targets[i];
      const args = [target];
      if (force && (game === "wuwa" || game === "nte" || game === "ake")) {
        args.push("--force");
      }

      sendSseEvent(res, {
        type: "progress",
        line: `[${i + 1}/${targets.length}] Pulling ${game}:${target}...`,
        stream: "stdout",
        target,
      });

      const runRes = await runScriptStreaming(
        scriptPath,
        args,
        projectRoot,
        assetsRoot,
        (line, stream) => {
          sendSseEvent(res, { type: "progress", line, stream, target });
        },
        (child) => {
          activeChild = child;
        }
      );

      if (aborted) break;

      if (runRes.code !== 0) {
        const errMsg =
          runRes.lastErrorLine || `Pull failed for ${game}:${target} (exit ${runRes.code})`;
        appendPullerErrorLog(projectRoot, `Pull failed (${game}:${target})`, errMsg);
        sendSseEvent(res, {
          type: "done",
          ok: false,
          pulled,
          total: targets.length,
          error: errMsg,
        });
        res.end();
        return;
      }

      pulled += 1;
      sendSseEvent(res, {
        type: "item_done",
        index: i + 1,
        total: targets.length,
        target,
      });
    }

    if (!aborted) {
      sendSseEvent(res, {
        type: "done",
        ok: true,
        pulled,
        total: targets.length,
      });
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    appendPullerErrorLog(projectRoot, `Pull run error (${game}): ${msg}`);
    sendSseEvent(res, {
      type: "done",
      ok: false,
      pulled: 0,
      total: 0,
      error: msg,
    });
  } finally {
    if (!res.writableEnded) {
      res.end();
    }
  }
}
