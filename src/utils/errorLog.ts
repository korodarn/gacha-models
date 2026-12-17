export type LogArea = "viewer" | "puller" | "adapter" | "shader" | "mcp";

export const DEFAULT_VIEWER_LOG_PATH = "logs/viewer-errors.log";

export interface AppErrorNotice {
  id: string;
  area: LogArea;
  timestamp: string;
  message: string;
  details?: string;
  logPath: string;
}

export function classifyErrorArea(
  message: string,
  fallback: LogArea = "viewer"
): LogArea {
  const lower = message.toLowerCase();
  if (
    lower.includes("shader") ||
    lower.includes("glsl") ||
    lower.includes("compile") ||
    lower.includes("materialplugin") ||
    lower.includes("wuwatoon") ||
    lower.includes("glftoon")
  ) {
    return "shader";
  }
  if (
    lower.includes("mcp") ||
    lower.includes("websocket") ||
    lower.includes("rpc") ||
    lower.includes("bridge")
  ) {
    return "mcp";
  }
  if (
    lower.includes("pull") ||
    lower.includes("catalog") ||
    lower.includes("manifest")
  ) {
    return "puller";
  }
  if (
    lower.includes("adapter") ||
    lower.includes("unable to load") ||
    lower.includes(".pmx") ||
    lower.includes(".bpmx") ||
    lower.includes(".glb") ||
    lower.includes(".gltf") ||
    lower.includes("/buffers/")
  ) {
    return "adapter";
  }
  return fallback;
}

export async function postErrorLog(
  assetsBaseUrl: string,
  entry: {
    area: LogArea;
    level?: string;
    timestamp: string;
    message: string;
    details?: string;
  }
): Promise<string | null> {
  try {
    const res = await fetch(`${assetsBaseUrl}/__log`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(entry),
    });
    if (!res.ok) return null;
    const contentType = res.headers.get("content-type") || "";
    if (!contentType.includes("application/json")) return null;
    const data = (await res.json()) as { logPath?: string };
    return typeof data.logPath === "string" && data.logPath.trim()
      ? data.logPath.trim()
      : null;
  } catch {
    return null;
  }
}

export function formatCopyableLogRef(notice: AppErrorNotice): string {
  const summary = notice.message.replace(/\s+/g, " ").trim().slice(0, 180);
  return `${notice.logPath} [${notice.area}] [${notice.timestamp}] ${summary}`;
}
