import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type {
  PullerGameId,
  PullerListItem,
  PullerListResponse,
  PullStreamEvent,
} from "../types/puller";

interface PullModelsModalProps {
  open: boolean;
  assetsBaseUrl: string;
  pulledIds: ReadonlySet<string>;
  onClose: () => void;
  onCatalogRefresh: () => Promise<void> | void;
  onError: (message: string, details?: string) => void;
}

const GAME_TABS: Array<{ id: PullerGameId; label: string }> = [
  { id: "wuwa", label: "WuWa" },
  { id: "nte", label: "NTE" },
  { id: "ake", label: "AKE" },
  { id: "mongil", label: "Mongil" },
];

export function PullModelsModal({
  open,
  assetsBaseUrl,
  pulledIds,
  onClose,
  onCatalogRefresh,
  onError,
}: PullModelsModalProps) {
  const [game, setGame] = useState<PullerGameId>("wuwa");
  const [itemsByGame, setItemsByGame] = useState<
    Partial<Record<PullerGameId, PullerListItem[]>>
  >({});
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [hidePulled, setHidePulled] = useState(false);
  const [forceRepull, setForceRepull] = useState(false);
  const [selectedQueries, setSelectedQueries] = useState<Set<string>>(new Set());

  const [isPulling, setIsPulling] = useState(false);
  const [pullProgress, setPullProgress] = useState<{
    done: number;
    total: number;
    currentTarget: string | null;
  }>({ done: 0, total: 0, currentTarget: null });
  const [logs, setLogs] = useState<
    Array<{ id: number; line: string; stream: "stdout" | "stderr" }>
  >([]);

  const abortRef = useRef<AbortController | null>(null);
  const logSeqRef = useRef(0);
  const logEndRef = useRef<HTMLDivElement | null>(null);

  const fetchGameList = useCallback(
    async (targetGame: PullerGameId, forceReload = false) => {
      if (!forceReload && itemsByGame[targetGame]) {
        setListError(null);
        return;
      }
      setListLoading(true);
      setListError(null);
      try {
        const res = await fetch(
          `${assetsBaseUrl}/__pull/list?game=${encodeURIComponent(targetGame)}`,
          { cache: "no-store" }
        );
        if (!res.ok) {
          throw new Error(`List request failed (${res.status} ${res.statusText})`);
        }
        const data = (await res.json()) as PullerListResponse;
        if (!data.ok) {
          const msg = data.error || `Failed to list ${targetGame.toUpperCase()} models.`;
          setListError(msg);
          onError(`Puller list failed (${targetGame}): ${msg}`);
          return;
        }
        setItemsByGame((prev) => ({ ...prev, [targetGame]: data.items }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setListError(msg);
        onError(`Puller list error (${targetGame}): ${msg}`);
      } finally {
        setListLoading(false);
      }
    },
    [assetsBaseUrl, itemsByGame, onError]
  );

  useEffect(() => {
    if (!open) return;
    void fetchGameList(game);
  }, [open, game, fetchGameList]);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ block: "end" });
  }, [logs]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const currentItems = itemsByGame[game] ?? [];

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return currentItems.filter((item) => {
      if (hidePulled && pulledIds.has(item.id)) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.slug.toLowerCase().includes(q) ||
        item.meta.toLowerCase().includes(q)
      );
    });
  }, [currentItems, hidePulled, pulledIds, search]);

  const appendLog = useCallback((line: string, stream: "stdout" | "stderr") => {
    const id = ++logSeqRef.current;
    setLogs((prev) => [...prev.slice(-240), { id, line, stream }]);
  }, []);

  const handleToggleItem = (query: string) => {
    setSelectedQueries((prev) => {
      const next = new Set(prev);
      if (next.has(query)) next.delete(query);
      else next.add(query);
      return next;
    });
  };

  const handleSelectUnpulled = () => {
    const next = new Set<string>();
    for (const item of filteredItems) {
      if (!pulledIds.has(item.id)) {
        next.add(item.query);
      }
    }
    setSelectedQueries(next);
  };

  const startPull = async (mode: "selected" | "all") => {
    if (isPulling) return;
    const targets =
      mode === "all"
        ? currentItems.map((item) => item.query)
        : Array.from(selectedQueries);

    if (mode === "selected" && targets.length === 0) return;

    const controller = new AbortController();
    abortRef.current = controller;
    setIsPulling(true);
    setLogs([]);
    setPullProgress({ done: 0, total: targets.length, currentTarget: null });

    try {
      const res = await fetch(`${assetsBaseUrl}/__pull/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          game,
          targets,
          importAll: mode === "all",
          force: forceRepull,
        }),
        signal: controller.signal,
      });

      if (!res.ok || !res.body) {
        throw new Error(`Pull request failed (${res.status} ${res.statusText})`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";

        for (const frame of frames) {
          const dataLine = frame
            .split("\n")
            .find((l) => l.startsWith("data: "));
          if (!dataLine) continue;
          const evt = JSON.parse(dataLine.slice(6)) as PullStreamEvent;
          if (evt.type === "start") {
            setPullProgress({
              done: 0,
              total: evt.total,
              currentTarget: evt.targets[0] ?? null,
            });
          } else if (evt.type === "progress") {
            appendLog(evt.line, evt.stream);
            if (evt.target) {
              setPullProgress((prev) => ({
                ...prev,
                currentTarget: evt.target ?? prev.currentTarget,
              }));
            }
          } else if (evt.type === "item_done") {
            setPullProgress({
              done: evt.index,
              total: evt.total,
              currentTarget: evt.target,
            });
            void onCatalogRefresh();
          } else if (evt.type === "done") {
            if (!evt.ok) {
              const errMsg = evt.error || "Pull failed.";
              appendLog(`[error] ${errMsg}`, "stderr");
              onError(`Pull failed (${game}): ${errMsg}`);
            } else {
              appendLog(
                `Completed: pulled ${evt.pulled}/${evt.total} ${game.toUpperCase()} model(s).`,
                "stdout"
              );
            }
            await onCatalogRefresh();
          }
        }
      }
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        appendLog("Pull cancelled by user.", "stderr");
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        appendLog(`[error] ${msg}`, "stderr");
        onError(`Pull failed (${game}): ${msg}`);
      }
    } finally {
      abortRef.current = null;
      setIsPulling(false);
    }
  };

  if (!open) return null;

  const progressPct =
    pullProgress.total > 0
      ? Math.min(100, Math.round((pullProgress.done / pullProgress.total) * 100))
      : 0;

  return (
    <div
      className="pull-modal-backdrop"
      data-overlay-interactive="true"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isPulling) {
          onClose();
        }
      }}
    >
      <div className="hud-panel pull-modal" role="dialog" aria-label="Pull and Import Models">
        <div className="pull-modal-header">
          <div>
            <div className="pull-modal-title">Pull / Import Models</div>
            <div className="pull-modal-sub">
              Browse upstream catalogs, pull selected characters, or import all into your local catalog.
            </div>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close puller modal"
            disabled={isPulling}
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        <div className="pull-game-tabs">
          {GAME_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={`pill-btn ${game === tab.id ? "active" : ""}`}
              disabled={isPulling}
              onClick={() => {
                setGame(tab.id);
                setSelectedQueries(new Set());
              }}
            >
              {tab.label}
            </button>
          ))}
          <button
            type="button"
            className="text-btn"
            style={{ marginLeft: "auto" }}
            disabled={listLoading || isPulling}
            onClick={() => void fetchGameList(game, true)}
          >
            {listLoading ? "Refreshing…" : "Refresh List"}
          </button>
        </div>

        <div className="pull-controls-row">
          <input
            type="search"
            className="text-input"
            placeholder={`Search ${game.toUpperCase()} characters or skins…`}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <label className="pull-check-inline">
            <input
              type="checkbox"
              checked={hidePulled}
              onChange={(e) => setHidePulled(e.target.checked)}
            />
            Hide pulled
          </label>
          <label className="pull-check-inline">
            <input
              type="checkbox"
              checked={forceRepull}
              onChange={(e) => setForceRepull(e.target.checked)}
            />
            Force re-pull
          </label>
        </div>

        <div className="pull-selection-bar">
          <span className="muted-note">
            {filteredItems.length} shown · {selectedQueries.size} selected
          </span>
          <div className="pull-selection-actions">
            <button
              type="button"
              className="text-btn"
              disabled={isPulling || filteredItems.length === 0}
              onClick={handleSelectUnpulled}
            >
              Select Unpulled
            </button>
            <button
              type="button"
              className="text-btn"
              disabled={isPulling || selectedQueries.size === 0}
              onClick={() => setSelectedQueries(new Set())}
            >
              Clear
            </button>
          </div>
        </div>

        <div className="pull-list-scroll">
          {listLoading && currentItems.length === 0 && (
            <div className="pull-empty">Loading {game.toUpperCase()} catalog…</div>
          )}
          {listError && (
            <div className="pull-list-error">{listError}</div>
          )}
          {!listLoading && !listError && filteredItems.length === 0 && (
            <div className="pull-empty">No matching characters found.</div>
          )}
          {filteredItems.map((item) => {
            const isPulled = pulledIds.has(item.id);
            const checked = selectedQueries.has(item.query);
            return (
              <label key={item.id} className="pull-item-row">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={isPulling}
                  onChange={() => handleToggleItem(item.query)}
                />
                <span className="pull-item-name">{item.name}</span>
                {item.isSkin && <span className="pull-badge skin">SKIN</span>}
                {isPulled && <span className="pull-badge pulled">Already Pulled</span>}
                <span className="pull-item-meta">{item.meta}</span>
              </label>
            );
          })}
        </div>

        {(isPulling || logs.length > 0) && (
          <div className="pull-progress-box">
            <div className="pull-progress-header">
              <span>
                {isPulling
                  ? `Pulling ${pullProgress.done}/${pullProgress.total}${
                      pullProgress.currentTarget ? ` (${pullProgress.currentTarget})` : ""
                    }`
                  : `Finished (${pullProgress.done}/${pullProgress.total})`}
              </span>
              <span>{progressPct}%</span>
            </div>
            <div className="pull-progress-track">
              <div
                className="pull-progress-fill"
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <div className="pull-log-console">
              {logs.map((entry) => (
                <div
                  key={entry.id}
                  className={entry.stream === "stderr" ? "pull-log-err" : "pull-log-line"}
                >
                  {entry.line}
                </div>
              ))}
              <div ref={logEndRef} />
            </div>
          </div>
        )}

        <div className="pull-modal-footer">
          {isPulling ? (
            <button
              type="button"
              className="pill-btn"
              onClick={() => abortRef.current?.abort()}
            >
              Cancel Pull
            </button>
          ) : (
            <>
              <button
                type="button"
                className="pill-btn active"
                disabled={selectedQueries.size === 0}
                onClick={() => void startPull("selected")}
              >
                Pull Selected ({selectedQueries.size})
              </button>
              <button
                type="button"
                className="pill-btn"
                disabled={currentItems.length === 0}
                onClick={() => void startPull("all")}
              >
                Import All ({currentItems.length})
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
