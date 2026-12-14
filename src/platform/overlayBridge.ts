import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export interface ScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OverlayCapabilities {
  backend: string;
  os: string;
  supportsLayerShell: boolean;
  supportsClickThrough: boolean;
  supportsAlwaysOnTop: boolean;
  isWayland: boolean;
}

export const BROWSER_CAPABILITIES: OverlayCapabilities = {
  backend: "browser",
  os: "web",
  supportsLayerShell: false,
  supportsClickThrough: false,
  supportsAlwaysOnTop: false,
  isWayland: false,
};

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function getAssetsBaseUrl(): string {
  if (!isTauriRuntime()) {
    return "/assets-store";
  }

  // In `tauri dev`, the page is served from Vite (`http://127.0.0.1:5173`),
  // so Vite's `/assets-store` middleware is active.
  if (
    typeof window !== "undefined" &&
    (window.location.hostname === "127.0.0.1" ||
      window.location.hostname === "localhost") &&
    window.location.port !== ""
  ) {
    return "/assets-store";
  }

  // In bundled Tauri builds (`tauri build`), use the custom `gacha-assets`
  // URI scheme handler in `src-tauri` (handles Linux `gacha-assets://localhost/...`
  // and Windows `http://gacha-assets.localhost/...` automatically).
  return convertFileSrc("", "gacha-assets").replace(/\/+$/, "");
}

export async function getOverlayCapabilities(): Promise<OverlayCapabilities> {
  if (!isTauriRuntime()) {
    return BROWSER_CAPABILITIES;
  }
  try {
    return await invoke<OverlayCapabilities>("get_overlay_capabilities");
  } catch {
    return BROWSER_CAPABILITIES;
  }
}

export async function setInteractiveRegions(regions: ScreenRect[]): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("set_interactive_regions", { regions });
}

export async function setClickThroughEnabled(enabled: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("set_click_through_enabled", { enabled });
}

export async function setAlwaysOnTop(enabled: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("set_always_on_top", { enabled });
}

export async function quitOverlayApp(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("quit_app");
}

export interface OverlayTrayHandlers {
  onToggleControls?: () => void;
  onSetClickThrough?: (enabled: boolean) => void;
  onSetAlwaysOnTop?: (enabled: boolean) => void;
}

export async function subscribeOverlayTrayEvents(
  handlers: OverlayTrayHandlers
): Promise<() => void> {
  if (!isTauriRuntime()) {
    return () => {};
  }

  const unlisteners: UnlistenFn[] = [];
  if (handlers.onToggleControls) {
    unlisteners.push(
      await listen("overlay://toggle-controls", () => {
        handlers.onToggleControls?.();
      })
    );
  }
  if (handlers.onSetClickThrough) {
    unlisteners.push(
      await listen<boolean>("overlay://set-click-through", (event) => {
        handlers.onSetClickThrough?.(Boolean(event.payload));
      })
    );
  }
  if (handlers.onSetAlwaysOnTop) {
    unlisteners.push(
      await listen<boolean>("overlay://set-always-on-top", (event) => {
        handlers.onSetAlwaysOnTop?.(Boolean(event.payload));
      })
    );
  }

  return () => {
    for (const unlisten of unlisteners) {
      unlisten();
    }
  };
}
