import {
  DEFAULT_MCP_WS_HOST,
  DEFAULT_MCP_WS_PORT,
  type AvatarPerformParams,
  type AvatarPerformResult,
  type BridgeInteractionEvent,
  type BridgeMessage,
  type CaptureFrameParams,
  type CaptureFrameResult,
  type LoadCharacterParams,
  type LoadCharacterResult,
  type MoveCharacterParams,
  type MoveCharacterResult,
  type PlayAnimationParams,
  type PlayAnimationResult,
  type RigDiagnosticsResult,
  type RpcRequestMessage,
  type RpcResponseMessage,
  type SetAvatarModeParams,
  type SetAvatarModeResult,
  type SetCameraParams,
  type SetCameraResult,
  type SetCharacterRotationParams,
  type SetCharacterRotationResult,
  type SetExpressionParams,
  type SetExpressionResult,
  type SetSpeakingStateParams,
  type SetSpeakingStateResult,
  type ViewerStateResult,
  type ViewportReadyMessage,
  type ViewportRpcMethod,
} from "../../packages/mcp-server/src/protocol";

export type McpConnectionState =
  | "connected"
  | "connecting"
  | "disconnected"
  | "disabled";

export interface McpBridgeStatus {
  state: McpConnectionState;
  url: string;
  lastCommand: string | null;
  lastCommandAtMs: number | null;
}

export interface ViewportRpcHandlers {
  load_character: (params: LoadCharacterParams) => Promise<LoadCharacterResult>;
  play_animation: (params: PlayAnimationParams) => Promise<PlayAnimationResult>;
  set_expression: (params: SetExpressionParams) => Promise<SetExpressionResult>;
  set_speaking_state: (
    params: SetSpeakingStateParams
  ) => Promise<SetSpeakingStateResult>;
  move_character: (params: MoveCharacterParams) => Promise<MoveCharacterResult>;
  set_camera: (params: SetCameraParams) => Promise<SetCameraResult>;
  get_viewer_state: (params: Record<string, never>) => Promise<ViewerStateResult>;
  capture_frame: (params: CaptureFrameParams) => Promise<CaptureFrameResult>;
  get_rig_diagnostics: (params: Record<string, never>) => Promise<RigDiagnosticsResult>;
  set_character_rotation: (
    params: SetCharacterRotationParams
  ) => Promise<SetCharacterRotationResult>;
  avatar_perform: (params: AvatarPerformParams) => Promise<AvatarPerformResult>;
  set_avatar_mode: (params: SetAvatarModeParams) => Promise<SetAvatarModeResult>;
}

const RECONNECT_DELAYS_MS = [1200, 2000, 3000, 4000] as const;
const MAX_BUFFERED_INTERACTIONS = 50;

export function resolveMcpWebSocketUrl(): string {
  let raw = `ws://${DEFAULT_MCP_WS_HOST}:${DEFAULT_MCP_WS_PORT}`;

  if (typeof window !== "undefined") {
    const search = new URLSearchParams(window.location.search);
    const mcpWs = search.get("mcpWs");
    const mcpPort = search.get("mcpPort");
    if (mcpWs && mcpWs.trim()) {
      raw = mcpWs.trim();
    } else if (mcpPort && /^\d+$/.test(mcpPort.trim())) {
      raw = `ws://${DEFAULT_MCP_WS_HOST}:${mcpPort.trim()}`;
    } else if (import.meta.env.VITE_MCP_WS_URL) {
      raw = String(import.meta.env.VITE_MCP_WS_URL).trim();
    }
  }

  try {
    const parsed = new URL(raw);
    if (!parsed.searchParams.has("role")) {
      parsed.searchParams.set("role", "viewport");
    }
    return parsed.toString();
  } catch {
    return `ws://${DEFAULT_MCP_WS_HOST}:${DEFAULT_MCP_WS_PORT}?role=viewport`;
  }
}

/**
 * Browser / Tauri WebView WebSocket bridge client connecting the live
 * Babylon.js viewport to the standalone MCP server hub.
 */
export class McpViewportBridge {
  private readonly _url: string;
  private readonly _handlers: ViewportRpcHandlers;
  private readonly _getReadyPayload: () => Omit<ViewportReadyMessage, "type">;
  private readonly _onStatusChange: (status: McpBridgeStatus) => void;
  private readonly _onError?: (message: string, details?: string) => void;

  private _socket: WebSocket | null = null;
  private _reconnectTimer: number | null = null;
  private _reconnectAttempt = 0;
  private _enabled = true;
  private _disposed = false;
  private _pendingInteractions: BridgeInteractionEvent[] = [];

  private _status: McpBridgeStatus;

  public constructor(options: {
    handlers: ViewportRpcHandlers;
    getReadyPayload: () => Omit<ViewportReadyMessage, "type">;
    onStatusChange: (status: McpBridgeStatus) => void;
    onError?: (message: string, details?: string) => void;
    enabled?: boolean;
  }) {
    this._url = resolveMcpWebSocketUrl();
    this._handlers = options.handlers;
    this._getReadyPayload = options.getReadyPayload;
    this._onStatusChange = options.onStatusChange;
    this._onError = options.onError;
    this._enabled = options.enabled ?? true;
    this._status = {
      state: this._enabled ? "connecting" : "disabled",
      url: this._url,
      lastCommand: null,
      lastCommandAtMs: null,
    };

    this._emitStatus();
    if (this._enabled) {
      this._connect();
    }
  }

  public get url(): string {
    return this._url;
  }

  public setEnabled(enabled: boolean): void {
    if (this._disposed || this._enabled === enabled) return;
    this._enabled = enabled;
    if (!enabled) {
      this._clearReconnectTimer();
      this._closeCurrentSocket();
      this._updateState("disabled");
      return;
    }
    this._reconnectAttempt = 0;
    this._connect();
  }

  public reconnectNow(): void {
    if (this._disposed || !this._enabled) return;
    this._clearReconnectTimer();
    this._closeCurrentSocket();
    this._reconnectAttempt = 0;
    this._connect();
  }

  public sendReadyUpdate(): void {
    if (this._disposed || !this._socket || this._socket.readyState !== WebSocket.OPEN) {
      return;
    }
    const payload: ViewportReadyMessage = {
      type: "viewport_ready",
      ...this._getReadyPayload(),
    };
    this._send(payload);
  }

  public pushInteraction(event: BridgeInteractionEvent): void {
    if (this._disposed) return;
    if (this._socket && this._socket.readyState === WebSocket.OPEN) {
      this._send({ type: "interaction_event", event });
      return;
    }
    this._pendingInteractions.push(event);
    if (this._pendingInteractions.length > MAX_BUFFERED_INTERACTIONS) {
      this._pendingInteractions.shift();
    }
  }

  public dispose(): void {
    if (this._disposed) return;
    this._disposed = true;
    this._clearReconnectTimer();
    this._closeCurrentSocket();
  }

  private _connect(): void {
    if (this._disposed || !this._enabled) return;
    this._clearReconnectTimer();
    this._closeCurrentSocket();

    this._updateState("connecting");

    let ws: WebSocket;
    try {
      ws = new WebSocket(this._url);
    } catch {
      this._updateState("disconnected");
      this._scheduleReconnect();
      return;
    }

    this._socket = ws;

    ws.onopen = () => {
      if (this._disposed || ws !== this._socket) return;
      this._reconnectAttempt = 0;
      this._updateState("connected");
      this.sendReadyUpdate();
      this._flushPendingInteractions();
    };

    ws.onmessage = (event) => {
      if (this._disposed || ws !== this._socket) return;
      if (typeof event.data !== "string") return;
      let parsed: BridgeMessage;
      try {
        parsed = JSON.parse(event.data) as BridgeMessage;
      } catch {
        return;
      }
      if (parsed.type === "rpc_request") {
        void this._handleRpcRequest(ws, parsed);
      }
    };

    ws.onerror = () => {
      // `onclose` will fire immediately after `onerror` and handle scheduling.
    };

    ws.onclose = () => {
      if (this._disposed || ws !== this._socket) return;
      this._socket = null;
      if (!this._enabled) {
        this._updateState("disabled");
        return;
      }
      this._updateState("disconnected");
      this._scheduleReconnect();
    };
  }

  private async _handleRpcRequest(
    ws: WebSocket,
    req: RpcRequestMessage
  ): Promise<void> {
    this._status = {
      ...this._status,
      lastCommand: req.method,
      lastCommandAtMs: Date.now(),
    };
    this._emitStatus();

    const method = req.method as ViewportRpcMethod;
    const handler = this._handlers[method] as
      | ((params: Record<string, unknown>) => Promise<unknown>)
      | undefined;

    let response: RpcResponseMessage;
    if (!handler) {
      const msg = `Unsupported viewport RPC method: ${req.method}`;
      this._onError?.(msg);
      response = {
        type: "rpc_response",
        id: req.id,
        ok: false,
        error: {
          code: "METHOD_NOT_FOUND",
          message: msg,
        },
      };
    } else {
      try {
        const result = await handler(req.params ?? {});
        response = {
          type: "rpc_response",
          id: req.id,
          ok: true,
          result,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const stack = err instanceof Error ? err.stack : undefined;
        this._onError?.(`MCP RPC ${req.method} failed: ${msg}`, stack);
        response = {
          type: "rpc_response",
          id: req.id,
          ok: false,
          error: {
            code: "RPC_EXECUTION_ERROR",
            message: msg,
          },
        };
      }
    }

    if (!this._disposed && ws === this._socket && ws.readyState === WebSocket.OPEN) {
      this._send(response);
    }
  }

  private _flushPendingInteractions(): void {
    if (
      this._disposed ||
      !this._socket ||
      this._socket.readyState !== WebSocket.OPEN ||
      this._pendingInteractions.length === 0
    ) {
      return;
    }
    const items = this._pendingInteractions.splice(0, this._pendingInteractions.length);
    for (const event of items) {
      this._send({ type: "interaction_event", event });
    }
  }

  private _send(msg: BridgeMessage): void {
    if (!this._socket || this._socket.readyState !== WebSocket.OPEN) return;
    try {
      this._socket.send(JSON.stringify(msg));
    } catch {
      // Socket close/error handler will clean up and reconnect.
    }
  }

  private _scheduleReconnect(): void {
    if (this._disposed || !this._enabled || this._reconnectTimer !== null) return;
    const delay =
      RECONNECT_DELAYS_MS[
        Math.min(this._reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)
      ];
    this._reconnectAttempt += 1;
    this._reconnectTimer = window.setTimeout(() => {
      this._reconnectTimer = null;
      this._connect();
    }, delay);
  }

  private _clearReconnectTimer(): void {
    if (this._reconnectTimer !== null) {
      window.clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
  }

  private _closeCurrentSocket(): void {
    const ws = this._socket;
    this._socket = null;
    if (!ws) return;
    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
    try {
      ws.close();
    } catch {
      // Ignore already-closed sockets
    }
  }

  private _updateState(state: McpConnectionState): void {
    if (this._status.state === state) return;
    this._status = {
      ...this._status,
      state,
    };
    this._emitStatus();
  }

  private _emitStatus(): void {
    this._onStatusChange({ ...this._status });
  }
}
