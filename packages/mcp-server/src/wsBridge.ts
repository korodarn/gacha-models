import WebSocket, { WebSocketServer } from "ws";

import {
  DEFAULT_MCP_WS_HOST,
  DEFAULT_MCP_WS_PORT,
  MCP_BRIDGE_PROTOCOL,
  MCP_BRIDGE_VERSION,
  type BridgeHelloMessage,
  type BridgeInteractionEvent,
  type BridgeMessage,
  type RpcRequestMessage,
  type RpcResponseMessage,
  type ViewportRpcMethod,
  type ViewportStatusMessage,
} from "./protocol.js";

const MAX_WS_PAYLOAD_BYTES = 32 * 1024 * 1024;
const MAX_INTERACTION_QUEUE = 200;
const HEARTBEAT_INTERVAL_MS = 20_000;

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
}

interface HubRelayEntry {
  controller: WebSocket;
  originalId: string;
}

export interface ViewportBridgeOptions {
  host?: string;
  port?: number;
  defaultWaitViewportMs?: number;
}

export interface PollInteractionsResult {
  events: BridgeInteractionEvent[];
  droppedCount: number;
  remainingCount: number;
}

interface TrackedSocket extends WebSocket {
  _gachaAlive?: boolean;
}

/**
 * Bidirectional WebSocket bridge between the MCP server and the live
 * Babylon.js viewport (browser or Tauri). Automatically supports multi-client
 * MCP invocation by binding as hub on `127.0.0.1:<port>` and falling back
 * to controller-relay mode if another MCP server instance already owns the port.
 */
export class ViewportBridge {
  private readonly _host: string;
  private readonly _port: number;
  private readonly _defaultWaitViewportMs: number;

  private _mode: "unstarted" | "hub" | "controller" = "unstarted";
  private _closed = false;

  // Hub state
  private _wss: WebSocketServer | null = null;
  private _heartbeatTimer: NodeJS.Timeout | null = null;
  private _viewportSocket: WebSocket | null = null;
  private _viewportRuntime: "tauri" | "browser" | null = null;
  private _controllers = new Set<WebSocket>();
  private _hubRelayPending = new Map<string, HubRelayEntry>();
  private _relaySeq = 0;

  // Controller state
  private _controllerSocket: WebSocket | null = null;
  private _controllerViewportConnected = false;
  private _reconnectTimer: NodeJS.Timeout | null = null;

  // Shared RPC + interaction state
  private _rpcSeq = 0;
  private _localPending = new Map<string, PendingRpc>();
  private _viewportWaiters = new Set<() => void>();
  private _interactionQueue: BridgeInteractionEvent[] = [];
  private _droppedInteractionCount = 0;

  public constructor(options: ViewportBridgeOptions = {}) {
    this._host = options.host ?? DEFAULT_MCP_WS_HOST;
    this._port = options.port ?? DEFAULT_MCP_WS_PORT;
    this._defaultWaitViewportMs = options.defaultWaitViewportMs ?? 4500;
  }

  public get url(): string {
    return `ws://${this._host}:${this._port}`;
  }

  public get mode(): "unstarted" | "hub" | "controller" {
    return this._mode;
  }

  public get viewportRuntime(): "tauri" | "browser" | null {
    return this._viewportRuntime;
  }

  public isViewportConnected(): boolean {
    if (this._mode === "hub") {
      return (
        this._viewportSocket !== null &&
        this._viewportSocket.readyState === WebSocket.OPEN
      );
    }
    if (this._mode === "controller") {
      return (
        this._controllerSocket !== null &&
        this._controllerSocket.readyState === WebSocket.OPEN &&
        this._controllerViewportConnected
      );
    }
    return false;
  }

  public async start(): Promise<void> {
    if (this._closed) {
      throw new Error("ViewportBridge has already been closed.");
    }
    const bound = await this._tryStartHub();
    if (bound) {
      return;
    }
    await this._connectAsController(true);
  }

  public async waitForViewport(timeoutMs = this._defaultWaitViewportMs): Promise<boolean> {
    if (this.isViewportConnected()) return true;
    if (timeoutMs <= 0) return false;

    return new Promise<boolean>((resolve) => {
      let settled = false;
      const cleanup = () => {
        this._viewportWaiters.delete(onReady);
        clearTimeout(timer);
      };
      const onReady = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(true);
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(this.isViewportConnected());
      }, timeoutMs);
      timer.unref?.();

      this._viewportWaiters.add(onReady);
    });
  }

  public async callViewport<T>(
    method: ViewportRpcMethod,
    params: Record<string, unknown> = {},
    options?: { timeoutMs?: number; waitViewportMs?: number }
  ): Promise<T> {
    if (this._closed) {
      throw new Error("ViewportBridge is closed.");
    }

    const waitMs = options?.waitViewportMs ?? this._defaultWaitViewportMs;
    const connected = await this.waitForViewport(waitMs);
    if (!connected) {
      throw new Error(
        `No active gacha-models viewport connected on ${this.url}. Start the viewer with 'npm run dev' or 'npm run tauri:dev' and ensure the MCP Bridge is enabled.`
      );
    }

    const targetSocket =
      this._mode === "hub" ? this._viewportSocket : this._controllerSocket;
    if (!targetSocket || targetSocket.readyState !== WebSocket.OPEN) {
      throw new Error(
        `Viewport WebSocket on ${this.url} is not open (${this._mode} mode).`
      );
    }

    const id = `rpc-${++this._rpcSeq}`;
    const timeoutMs = options?.timeoutMs ?? 10_000;
    const req: RpcRequestMessage = {
      type: "rpc_request",
      id,
      method,
      params,
    };

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this._localPending.delete(id);
        reject(
          new Error(
            `Timed out waiting for viewport response to '${method}' after ${timeoutMs}ms.`
          )
        );
      }, timeoutMs);
      timer.unref?.();

      this._localPending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });

      try {
        targetSocket.send(JSON.stringify(req));
      } catch (err) {
        this._localPending.delete(id);
        clearTimeout(timer);
        reject(
          new Error(
            `Failed to send '${method}' over WebSocket bridge: ${(err as Error).message}`
          )
        );
      }
    });
  }

  public pollInteractions(options?: {
    clear?: boolean;
    limit?: number;
    sinceId?: number;
  }): PollInteractionsResult {
    const clear = options?.clear ?? true;
    const limit = Math.max(1, Math.min(200, options?.limit ?? 50));
    const sinceId = options?.sinceId;

    const matching =
      sinceId !== undefined
        ? this._interactionQueue.filter((e) => e.id > sinceId)
        : [...this._interactionQueue];

    const selected = matching.slice(0, limit);
    const droppedCount = this._droppedInteractionCount;

    if (clear) {
      if (selected.length > 0) {
        const consumed = new Set(selected);
        this._interactionQueue = this._interactionQueue.filter(
          (e) => !consumed.has(e)
        );
      }
      this._droppedInteractionCount = 0;
    }

    return {
      events: selected,
      droppedCount,
      remainingCount: this._interactionQueue.length,
    };
  }

  public async close(): Promise<void> {
    if (this._closed) return;
    this._closed = true;

    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    if (this._heartbeatTimer) {
      clearInterval(this._heartbeatTimer);
      this._heartbeatTimer = null;
    }

    this._rejectPendingMap(this._localPending, "MCP server shutting down.");
    this._failRelayPending("BRIDGE_CLOSED", "MCP bridge hub shutting down.");

    if (this._controllerSocket) {
      const s = this._controllerSocket;
      this._controllerSocket = null;
      s.removeAllListeners();
      try {
        s.terminate();
      } catch {
        // Ignore close errors
      }
    }

    if (this._viewportSocket) {
      const s = this._viewportSocket;
      this._viewportSocket = null;
      s.removeAllListeners();
      try {
        s.terminate();
      } catch {
        // Ignore close errors
      }
    }

    for (const ctrl of this._controllers) {
      ctrl.removeAllListeners();
      try {
        ctrl.terminate();
      } catch {
        // Ignore
      }
    }
    this._controllers.clear();

    if (this._wss) {
      const wss = this._wss;
      this._wss = null;
      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
    }
  }

  private _tryStartHub(): Promise<boolean> {
    return new Promise<boolean>((resolve, reject) => {
      const wss = new WebSocketServer({
        host: this._host,
        port: this._port,
        maxPayload: MAX_WS_PAYLOAD_BYTES,
      });

      const onError = (err: NodeJS.ErrnoException) => {
        wss.off("listening", onListening);
        if (err.code === "EADDRINUSE") {
          try {
            wss.close();
          } catch {
            // Ignore
          }
          resolve(false);
          return;
        }
        reject(
          new Error(
            `Failed to bind MCP WebSocket bridge on ${this.url}: ${err.message}`
          )
        );
      };

      const onListening = () => {
        wss.off("error", onError);
        this._mode = "hub";
        this._wss = wss;
        this._setupHubHandlers(wss);
        console.error(
          `[gacha-models-mcp] WebSocket bridge hub listening on ${this.url}`
        );
        resolve(true);
      };

      wss.once("error", onError);
      wss.once("listening", onListening);
    });
  }

  private _setupHubHandlers(wss: WebSocketServer): void {
    wss.on("connection", (ws: TrackedSocket, req) => {
      let role = "viewport";
      try {
        const parsed = new URL(req.url ?? "/", "http://127.0.0.1");
        role = parsed.searchParams.get("role") ?? "viewport";
      } catch {
        role = "viewport";
      }

      ws._gachaAlive = true;
      ws.on("pong", () => {
        ws._gachaAlive = true;
      });

      const hello: BridgeHelloMessage = {
        type: "bridge_hello",
        protocol: MCP_BRIDGE_PROTOCOL,
        version: MCP_BRIDGE_VERSION,
        role: "hub",
        viewportConnected: this.isViewportConnected(),
      };
      this._safeSend(ws, hello);

      if (role === "controller") {
        this._attachHubController(ws);
      } else {
        this._attachHubViewport(ws);
      }
    });

    wss.on("error", (err) => {
      console.error(`[gacha-models-mcp] WebSocket hub error: ${err.message}`);
    });

    this._heartbeatTimer = setInterval(() => {
      for (const client of wss.clients) {
        const tracked = client as TrackedSocket;
        if (tracked._gachaAlive === false) {
          tracked.terminate();
          continue;
        }
        tracked._gachaAlive = false;
        try {
          tracked.ping();
        } catch {
          // Ignore ping failure
        }
      }
    }, HEARTBEAT_INTERVAL_MS);
    this._heartbeatTimer.unref?.();
  }

  private _attachHubViewport(ws: WebSocket): void {
    const previous = this._viewportSocket;
    this._viewportSocket = ws;

    if (previous && previous !== ws) {
      previous.removeAllListeners();
      try {
        previous.close(1000, "Superseded by newer viewport connection");
      } catch {
        // Ignore
      }
    }

    this._notifyViewportWaiters();
    this._broadcastViewportStatus();

    ws.on("message", (data, isBinary) => {
      if (isBinary || ws !== this._viewportSocket) return;
      const msg = this._parseMessage(data);
      if (!msg) return;

      if (msg.type === "viewport_ready") {
        this._viewportRuntime = msg.runtime;
        this._notifyViewportWaiters();
        this._broadcastViewportStatus();
        return;
      }

      if (msg.type === "interaction_event") {
        this._enqueueInteraction(msg.event);
        for (const ctrl of this._controllers) {
          this._safeSend(ctrl, msg);
        }
        return;
      }

      if (msg.type === "rpc_response") {
        this._handleViewportRpcResponse(msg);
      }
    });

    ws.on("close", () => {
      if (this._viewportSocket !== ws) return;
      this._viewportSocket = null;
      this._viewportRuntime = null;
      this._rejectPendingMap(
        this._localPending,
        "Viewport disconnected while RPC was pending."
      );
      this._failRelayPending(
        "VIEWPORT_DISCONNECTED",
        "Viewport disconnected while RPC was pending."
      );
      this._broadcastViewportStatus();
    });

    ws.on("error", (err) => {
      console.error(`[gacha-models-mcp] Viewport socket error: ${err.message}`);
    });
  }

  private _attachHubController(ws: WebSocket): void {
    this._controllers.add(ws);
    const statusMsg: ViewportStatusMessage = {
      type: "viewport_status",
      connected: this.isViewportConnected(),
      runtime: this._viewportRuntime,
    };
    this._safeSend(ws, statusMsg);

    ws.on("message", (data, isBinary) => {
      if (isBinary) return;
      const msg = this._parseMessage(data);
      if (!msg || msg.type !== "rpc_request") return;

      if (!this._viewportSocket || this._viewportSocket.readyState !== WebSocket.OPEN) {
        const errResp: RpcResponseMessage = {
          type: "rpc_response",
          id: msg.id,
          ok: false,
          error: {
            code: "NO_VIEWPORT",
            message: `No active gacha-models viewport connected on ${this.url}.`,
          },
        };
        this._safeSend(ws, errResp);
        return;
      }

      const relayId = `relay-${++this._relaySeq}`;
      this._hubRelayPending.set(relayId, {
        controller: ws,
        originalId: msg.id,
      });

      const forwarded: RpcRequestMessage = {
        type: "rpc_request",
        id: relayId,
        method: msg.method,
        params: msg.params,
      };
      this._safeSend(this._viewportSocket, forwarded);
    });

    ws.on("close", () => {
      this._controllers.delete(ws);
      for (const [relayId, entry] of this._hubRelayPending) {
        if (entry.controller === ws) {
          this._hubRelayPending.delete(relayId);
        }
      }
    });

    ws.on("error", () => {
      // Handled on close
    });
  }

  private _handleViewportRpcResponse(msg: RpcResponseMessage): void {
    const local = this._localPending.get(msg.id);
    if (local) {
      this._localPending.delete(msg.id);
      clearTimeout(local.timer);
      if (msg.ok) {
        local.resolve(msg.result);
      } else {
        local.reject(new Error(msg.error.message));
      }
      return;
    }

    const relay = this._hubRelayPending.get(msg.id);
    if (relay) {
      this._hubRelayPending.delete(msg.id);
      const restored: RpcResponseMessage = msg.ok
        ? { type: "rpc_response", id: relay.originalId, ok: true, result: msg.result }
        : { type: "rpc_response", id: relay.originalId, ok: false, error: msg.error };
      this._safeSend(relay.controller, restored);
    }
  }

  private _connectAsController(verifyHello: boolean): Promise<void> {
    if (this._closed) return Promise.resolve();

    return new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`${this.url}?role=controller`, {
        maxPayload: MAX_WS_PAYLOAD_BYTES,
      });
      let helloVerified = false;

      const handshakeTimer = verifyHello
        ? setTimeout(() => {
            if (!helloVerified) {
              ws.removeAllListeners();
              try {
                ws.terminate();
              } catch {
                // Ignore
              }
              reject(
                new Error(
                  `Port ${this._port} on ${this._host} is already in use by another process that did not respond with ${MCP_BRIDGE_PROTOCOL}. Set GACHA_MCP_WS_PORT to use a free port.`
                )
              );
            }
          }, 2500)
        : null;
      handshakeTimer?.unref?.();

      ws.on("open", () => {
        this._mode = "controller";
        this._controllerSocket = ws;
      });

      ws.on("message", (data, isBinary) => {
        if (isBinary) return;
        const msg = this._parseMessage(data);
        if (!msg) return;

        if (msg.type === "bridge_hello") {
          if (msg.protocol !== MCP_BRIDGE_PROTOCOL) return;
          helloVerified = true;
          if (handshakeTimer) clearTimeout(handshakeTimer);
          this._controllerViewportConnected = msg.viewportConnected;
          if (msg.viewportConnected) {
            this._notifyViewportWaiters();
          }
          console.error(
            `[gacha-models-mcp] Attached to existing bridge hub on ${this.url} (controller mode)`
          );
          resolve();
          return;
        }

        if (msg.type === "viewport_status") {
          this._controllerViewportConnected = msg.connected;
          this._viewportRuntime = msg.runtime;
          if (msg.connected) {
            this._notifyViewportWaiters();
          }
          return;
        }

        if (msg.type === "interaction_event") {
          this._enqueueInteraction(msg.event);
          return;
        }

        if (msg.type === "rpc_response") {
          const pending = this._localPending.get(msg.id);
          if (pending) {
            this._localPending.delete(msg.id);
            clearTimeout(pending.timer);
            if (msg.ok) {
              pending.resolve(msg.result);
            } else {
              pending.reject(new Error(msg.error.message));
            }
          }
        }
      });

      ws.on("error", (err) => {
        if (!helloVerified && verifyHello) {
          if (handshakeTimer) clearTimeout(handshakeTimer);
          reject(
            new Error(
              `Failed to attach to existing WebSocket on ${this.url}: ${err.message}`
            )
          );
        }
      });

      ws.on("close", () => {
        if (handshakeTimer) clearTimeout(handshakeTimer);
        if (this._controllerSocket === ws) {
          this._controllerSocket = null;
          this._controllerViewportConnected = false;
          this._viewportRuntime = null;
          this._rejectPendingMap(
            this._localPending,
            "Bridge hub connection closed during RPC."
          );
        }
        if (!this._closed && (helloVerified || !verifyHello)) {
          this._scheduleControllerPromoteOrReconnect();
        }
      });
    });
  }

  private _scheduleControllerPromoteOrReconnect(): void {
    if (this._closed || this._reconnectTimer) return;
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      if (this._closed) return;
      void this._tryStartHub()
        .then((becameHub) => {
          if (!becameHub && !this._closed) {
            return this._connectAsController(false);
          }
          return undefined;
        })
        .catch(() => {
          if (!this._closed) {
            this._scheduleControllerPromoteOrReconnect();
          }
        });
    }, 350);
    this._reconnectTimer.unref?.();
  }

  private _broadcastViewportStatus(): void {
    const statusMsg: ViewportStatusMessage = {
      type: "viewport_status",
      connected: this.isViewportConnected(),
      runtime: this._viewportRuntime,
    };
    for (const ctrl of this._controllers) {
      this._safeSend(ctrl, statusMsg);
    }
  }

  private _notifyViewportWaiters(): void {
    if (!this.isViewportConnected()) return;
    for (const waiter of this._viewportWaiters) {
      waiter();
    }
  }

  private _enqueueInteraction(event: BridgeInteractionEvent): void {
    const duplicate = this._interactionQueue.some(
      (e) => e.id === event.id && e.timestampMs === event.timestampMs
    );
    if (duplicate) return;

    if (this._interactionQueue.length >= MAX_INTERACTION_QUEUE) {
      this._interactionQueue.shift();
      this._droppedInteractionCount += 1;
    }
    this._interactionQueue.push(event);
  }

  private _parseMessage(data: WebSocket.RawData): BridgeMessage | null {
    try {
      const text =
        typeof data === "string"
          ? data
          : Array.isArray(data)
            ? Buffer.concat(data).toString("utf8")
            : data.toString("utf8");
      return JSON.parse(text) as BridgeMessage;
    } catch {
      return null;
    }
  }

  private _safeSend(ws: WebSocket, msg: BridgeMessage): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // Handled by socket close/error listeners
    }
  }

  private _rejectPendingMap(map: Map<string, PendingRpc>, reason: string): void {
    for (const [id, pending] of map) {
      clearTimeout(pending.timer);
      pending.reject(new Error(reason));
      map.delete(id);
    }
  }

  private _failRelayPending(code: string, message: string): void {
    for (const entry of this._hubRelayPending.values()) {
      this._safeSend(entry.controller, {
        type: "rpc_response",
        id: entry.originalId,
        ok: false,
        error: { code, message },
      });
    }
    this._hubRelayPending.clear();
  }
}
