import {
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

export interface FloatingHudWindowProps {
  id: string;
  title: string;
  className?: string;
  defaultPos: { x: number; y: number };
  defaultSize: { width: number; height?: number };
  minWidth?: number;
  minHeight?: number;
  collapsed: boolean;
  onToggleCollapse: () => void;
  headerExtra?: ReactNode;
  children: ReactNode;
}

type ResizeDir = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

interface DragOp {
  kind: "move" | "resize";
  dir?: ResizeDir;
  startX: number;
  startY: number;
  origX: number;
  origY: number;
  origW: number;
  origH: number;
}

function clampRect(
  x: number,
  y: number,
  width: number,
  height: number | undefined,
  minWidth: number,
  minHeight: number
): { x: number; y: number; width: number; height: number | undefined } {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;

  const w = Math.max(minWidth, Math.min(vw - 16, width));
  const h =
    height !== undefined
      ? Math.max(minHeight, Math.min(vh - 16, height))
      : undefined;

  const cx = Math.max(8, Math.min(vw - Math.min(w, vw - 16) - 8, x));
  const cy = Math.max(8, Math.min(vh - 44, y));

  return { x: cx, y: cy, width: w, height: h };
}

const STORAGE_PREFIX = "gacha-hud-rect-v1:";

interface HudRect {
  x: number;
  y: number;
  width: number;
  height: number | undefined;
}

function loadSavedRect(
  id: string,
  defaultPos: { x: number; y: number },
  defaultSize: { width: number; height?: number },
  minWidth: number,
  minHeight: number
): HudRect {
  if (typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${id}`);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<HudRect>;
        if (
          typeof parsed.x === "number" &&
          Number.isFinite(parsed.x) &&
          typeof parsed.y === "number" &&
          Number.isFinite(parsed.y) &&
          typeof parsed.width === "number" &&
          Number.isFinite(parsed.width)
        ) {
          const savedHeight =
            typeof parsed.height === "number" && Number.isFinite(parsed.height)
              ? parsed.height
              : undefined;
          return clampRect(
            parsed.x,
            parsed.y,
            parsed.width,
            savedHeight,
            minWidth,
            minHeight
          );
        }
      }
    } catch {
      // Ignore storage read errors
    }
  }
  return clampRect(
    defaultPos.x,
    defaultPos.y,
    defaultSize.width,
    defaultSize.height,
    minWidth,
    minHeight
  );
}

function saveRect(id: string, rect: HudRect): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}${id}`, JSON.stringify(rect));
  } catch {
    // Ignore storage write errors
  }
}

export function FloatingHudWindow({
  id,
  title,
  className = "",
  defaultPos,
  defaultSize,
  minWidth = 220,
  minHeight = 120,
  collapsed,
  onToggleCollapse,
  headerExtra,
  children,
}: FloatingHudWindowProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [rect, setRect] = useState<HudRect>(() =>
    loadSavedRect(id, defaultPos, defaultSize, minWidth, minHeight)
  );
  const dragOpRef = useRef<DragOp | null>(null);
  const [isMoving, setIsMoving] = useState(false);

  useEffect(() => {
    if (!dragOpRef.current) {
      saveRect(id, rect);
    }
  }, [id, rect]);

  useEffect(() => {
    const onWindowResize = () => {
      setRect((prev) =>
        clampRect(prev.x, prev.y, prev.width, prev.height, minWidth, minHeight)
      );
    };
    window.addEventListener("resize", onWindowResize);
    return () => window.removeEventListener("resize", onWindowResize);
  }, [minWidth, minHeight]);

  const handleMoveStart = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("button, input, select, a")) return;

      e.preventDefault();
      e.stopPropagation();

      const measuredH =
        rect.height ??
        containerRef.current?.getBoundingClientRect().height ??
        minHeight;

      dragOpRef.current = {
        kind: "move",
        startX: e.clientX,
        startY: e.clientY,
        origX: rect.x,
        origY: rect.y,
        origW: rect.width,
        origH: measuredH,
      };
      setIsMoving(true);
    },
    [rect.x, rect.y, rect.width, rect.height, minHeight]
  );

  const handleResizeStart = useCallback(
    (dir: ResizeDir) => (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      const measuredH =
        rect.height ??
        containerRef.current?.getBoundingClientRect().height ??
        minHeight;

      dragOpRef.current = {
        kind: "resize",
        dir,
        startX: e.clientX,
        startY: e.clientY,
        origX: rect.x,
        origY: rect.y,
        origW: rect.width,
        origH: measuredH,
      };
    },
    [rect.x, rect.y, rect.width, rect.height, minHeight]
  );

  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const op = dragOpRef.current;
      if (!op) return;

      const dx = e.clientX - op.startX;
      const dy = e.clientY - op.startY;
      const vw = window.innerWidth;
      const vh = window.innerHeight;

      if (op.kind === "move") {
        setRect((prev) =>
          clampRect(
            op.origX + dx,
            op.origY + dy,
            prev.width,
            prev.height,
            minWidth,
            minHeight
          )
        );
        return;
      }

      const dir = op.dir!;
      let nextX = op.origX;
      let nextY = op.origY;
      let nextW = op.origW;
      let nextH = op.origH;

      if (dir.includes("e")) {
        nextW = Math.max(minWidth, Math.min(vw - op.origX - 8, op.origW + dx));
      }
      if (dir.includes("s")) {
        nextH = Math.max(minHeight, Math.min(vh - op.origY - 8, op.origH + dy));
      }
      if (dir.includes("w")) {
        const clampedDx = Math.min(dx, op.origW - minWidth);
        const targetX = Math.max(8, op.origX + clampedDx);
        nextW = op.origW + (op.origX - targetX);
        nextX = targetX;
      }
      if (dir.includes("n")) {
        const clampedDy = Math.min(dy, op.origH - minHeight);
        const targetY = Math.max(8, op.origY + clampedDy);
        nextH = op.origH + (op.origY - targetY);
        nextY = targetY;
      }

      setRect((prev) => ({
        x: nextX,
        y: nextY,
        width: nextW,
        height: collapsed ? prev.height : nextH,
      }));
    };

    const onPointerUp = () => {
      if (!dragOpRef.current) return;
      dragOpRef.current = null;
      setIsMoving(false);
      setRect((prev) => {
        saveRect(id, prev);
        return prev;
      });
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
    };
  }, [id, collapsed, minWidth, minHeight]);

  return (
    <section
      ref={containerRef}
      data-window-id={id}
      data-overlay-interactive="true"
      className={`hud-panel floating-window ${collapsed ? "is-collapsed" : ""} ${isMoving ? "is-moving" : ""} ${className}`}
      style={{
        left: `${rect.x}px`,
        top: `${rect.y}px`,
        width: `${rect.width}px`,
        height: collapsed
          ? "auto"
          : rect.height !== undefined
            ? `${rect.height}px`
            : "auto",
      }}
    >
      <div
        className="floating-window-bar"
        onPointerDown={handleMoveStart}
        title="Drag top bar to move window"
      >
        <div className="floating-window-title">{title}</div>
        <div className="floating-window-grip" aria-hidden="true">
          <span className="grip-bar" />
        </div>
        <div className="floating-window-actions">
          {headerExtra}
          <button
            type="button"
            className="icon-btn collapse-btn"
            title={collapsed ? `Expand ${title}` : `Collapse ${title}`}
            aria-label={collapsed ? `Expand ${title}` : `Collapse ${title}`}
            onClick={onToggleCollapse}
          >
            {collapsed ? "▾" : "−"}
          </button>
        </div>
      </div>

      {!collapsed && <div className="floating-window-body">{children}</div>}

      {/* Edge & corner resize handles */}
      <div
        className="resize-handle resize-e"
        onPointerDown={handleResizeStart("e")}
      />
      <div
        className="resize-handle resize-w"
        onPointerDown={handleResizeStart("w")}
      />
      {!collapsed && (
        <>
          <div
            className="resize-handle resize-n"
            onPointerDown={handleResizeStart("n")}
          />
          <div
            className="resize-handle resize-s"
            onPointerDown={handleResizeStart("s")}
          />
          <div
            className="resize-handle resize-ne"
            onPointerDown={handleResizeStart("ne")}
          />
          <div
            className="resize-handle resize-nw"
            onPointerDown={handleResizeStart("nw")}
          />
          <div
            className="resize-handle resize-se"
            onPointerDown={handleResizeStart("se")}
          />
          <div
            className="resize-handle resize-sw"
            onPointerDown={handleResizeStart("sw")}
          />
        </>
      )}
    </section>
  );
}
