#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { resolveAssetsRoot } from "./assetsCatalog.js";
import { DEFAULT_MCP_WS_HOST, DEFAULT_MCP_WS_PORT } from "./protocol.js";
import { createGachaMcpServer } from "./server.js";
import { ViewportBridge } from "./wsBridge.js";

function parsePort(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 65535) {
    return fallback;
  }
  return parsed;
}

function parseNonNegativeInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return parsed;
}

async function main(): Promise<void> {
  const assetsRoot = resolveAssetsRoot();
  const host = process.env.GACHA_MCP_WS_HOST?.trim() || DEFAULT_MCP_WS_HOST;
  const port = parsePort(process.env.GACHA_MCP_WS_PORT, DEFAULT_MCP_WS_PORT);
  const waitViewportMs = parseNonNegativeInt(
    process.env.GACHA_MCP_WAIT_VIEWPORT_MS,
    4500
  );

  const bridge = new ViewportBridge({
    host,
    port,
    defaultWaitViewportMs: waitViewportMs,
  });

  await bridge.start();

  const server = createGachaMcpServer({ assetsRoot, bridge });
  const transport = new StdioServerTransport();

  let shuttingDown = false;
  const shutdown = async (reason: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.error(`[gacha-models-mcp] Shutting down (${reason})...`);
    try {
      await server.close();
    } catch {
      // Ignore close error
    }
    try {
      await bridge.close();
    } catch {
      // Ignore close error
    }
    process.exit(0);
  };

  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
  process.stdin.on("close", () => {
    void shutdown("stdin closed");
  });

  await server.connect(transport);
  console.error(
    `[gacha-models-mcp] Ready on stdio (assetsRoot=${assetsRoot}, bridge=${bridge.url}, mode=${bridge.mode})`
  );
}

main().catch((err) => {
  console.error(
    `[gacha-models-mcp] Fatal startup error: ${err instanceof Error ? err.stack ?? err.message : String(err)}`
  );
  process.exit(1);
});
