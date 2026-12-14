import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { AssetCatalog, AuxTextureSlot, CharacterCatalogEntry } from "./types/catalog";
import type { BackdropMode, CameraPreset } from "./viewer/types";
import { type LoadedCharacterInfo, ViewerEngine } from "./viewer/viewerEngine";

const ASSETS_BASE_URL = "/assets-store";

const AUX_SLOT_LABELS: Record<AuxTextureSlot, string> = {
  normal: "Normal (_N)",
  id: "Material ID (_ID)",
  hairMask: "Hair Mask (_HM)",
  het: "Face/Eye SDF (_HET)",
  lightDetail: "Light Detail (_LD)",
  skinLut: "Skin LUT (_Skin)",
  other: "Extra Maps",
};

const AUX_SLOT_ORDER: AuxTextureSlot[] = [
  "normal",
  "id",
  "hairMask",
  "het",
  "lightDetail",
  "skinLut",
  "other",
];

function encodeStorePath(relPath: string): string {
  return (
    ASSETS_BASE_URL +
    "/" +
    relPath
      .split("/")
      .filter(Boolean)
      .map((seg) => encodeURIComponent(seg))
      .join("/")
  );
}

export function App() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<ViewerEngine | null>(null);

  const [catalog, setCatalog] = useState<CharacterCatalogEntry[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeInfo, setActiveInfo] = useState<LoadedCharacterInfo | null>(null);

  const [railOpen, setRailOpen] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [backdrop, setBackdrop] = useState<BackdropMode>("dark");
  const [outlinesEnabled, setOutlinesEnabled] = useState(true);
  const [wireframe, setWireframe] = useState(false);

  const [loadingLabel, setLoadingLabel] = useState<string | null>(null);
  const [loadPercent, setLoadPercent] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const fetchCatalog = useCallback(async () => {
    setCatalogLoading(true);
    try {
      const res = await fetch(`${ASSETS_BASE_URL}/catalog.json`, {
        cache: "no-store",
      });
      if (res.status === 404) {
        setCatalog([]);
        setSelectedId(null);
        return;
      }
      if (!res.ok) {
        throw new Error(`Catalog fetch failed (${res.status} ${res.statusText})`);
      }
      const data = (await res.json()) as AssetCatalog;
      const entries = Array.isArray(data.characters) ? data.characters : [];
      setCatalog(entries);
      setSelectedId((prev) => {
        if (prev && entries.some((entry) => entry.id === prev)) return prev;
        return entries[0]?.id ?? null;
      });
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setCatalogLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchCatalog();
  }, [fetchCatalog]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const engine = new ViewerEngine(canvas);
    engineRef.current = engine;
    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    engineRef.current?.setBackdrop(backdrop);
  }, [backdrop]);

  useEffect(() => {
    engineRef.current?.setOutlinesEnabled(outlinesEnabled);
  }, [outlinesEnabled]);

  useEffect(() => {
    engineRef.current?.setWireframe(wireframe);
  }, [wireframe]);

  const selectedEntry = useMemo(
    () => catalog.find((entry) => entry.id === selectedId) ?? null,
    [catalog, selectedId]
  );

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !selectedEntry) return;

    let cancelled = false;
    setLoadingLabel(`Loading ${selectedEntry.name}…`);
    setLoadPercent(null);
    setErrorMsg(null);

    engine
      .loadCharacter(selectedEntry, ASSETS_BASE_URL, (loaded, total) => {
        if (cancelled) return;
        if (total > 0) {
          setLoadPercent(Math.min(100, Math.round((loaded / total) * 100)));
        }
      })
      .then((info) => {
        if (cancelled || !info) return;
        setActiveInfo(info);
        setLoadingLabel(null);
        setLoadPercent(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadingLabel(null);
        setLoadPercent(null);
        setErrorMsg(`Failed to load ${selectedEntry.name}: ${(err as Error).message}`);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedEntry]);

  const handleCameraPreset = (preset: CameraPreset) => {
    engineRef.current?.setCameraPreset(preset, true);
  };

  const groupedAux = useMemo(() => {
    const map = new Map<AuxTextureSlot, string[]>();
    if (!activeInfo) return map;
    for (const tex of activeInfo.entry.auxTextures) {
      const list = map.get(tex.slot) ?? [];
      list.push(tex.filename);
      map.set(tex.slot, list);
    }
    return map;
  }, [activeInfo]);

  return (
    <div className={`viewport-shell backdrop-${backdrop}`}>
      <canvas ref={canvasRef} className="viewer-canvas" />

      {/* Left Character Rail */}
      <aside className={`hud-panel char-rail ${railOpen ? "open" : "collapsed"}`}>
        <div className="rail-header">
          <div className="brand-title">
            <span className="brand-dot" />
            <span>Gacha Models</span>
          </div>
          <div className="rail-actions">
            <button
              type="button"
              className="icon-btn"
              title="Refresh catalog.json"
              onClick={() => void fetchCatalog()}
            >
              ↻
            </button>
            <button
              type="button"
              className="icon-btn"
              title={railOpen ? "Collapse character list" : "Expand character list"}
              onClick={() => setRailOpen((v) => !v)}
            >
              {railOpen ? "‹" : "›"}
            </button>
          </div>
        </div>

        {railOpen && (
          <div className="rail-body">
            {catalogLoading ? (
              <div className="empty-state">Loading local catalog…</div>
            ) : catalog.length === 0 ? (
              <div className="empty-state">
                <p>No local models found yet.</p>
                <code>npm run pull:wuwa -- --starter</code>
                <button
                  type="button"
                  className="pill-btn active"
                  onClick={() => void fetchCatalog()}
                >
                  Check Again
                </button>
              </div>
            ) : (
              <ul className="char-list">
                {catalog.map((entry) => {
                  const isActive = entry.id === selectedId;
                  return (
                    <li key={entry.id}>
                      <button
                        type="button"
                        className={`char-card ${isActive ? "active" : ""}`}
                        onClick={() => setSelectedId(entry.id)}
                      >
                        <div className="char-thumb">
                          {entry.portraitPath ? (
                            <img
                              src={encodeStorePath(entry.portraitPath)}
                              alt={entry.name}
                              loading="lazy"
                            />
                          ) : (
                            <span>{entry.name.slice(0, 2).toUpperCase()}</span>
                          )}
                        </div>
                        <div className="char-meta">
                          <div className="char-name-row">
                            <span className="char-name">{entry.name}</span>
                            {entry.isSkin && <span className="badge badge-skin">Skin</span>}
                          </div>
                          <div className="char-pills">
                            <span className="badge">{entry.element}</span>
                            <span className="badge">{entry.weaponType}</span>
                            <span className="badge">.{entry.format}</span>
                            {entry.auxTextures.length > 0 && (
                              <span className="badge badge-aux">
                                {entry.auxTextures.length} aux
                              </span>
                            )}
                          </div>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </aside>

      {/* Top-Right Controls Bar */}
      <header className="hud-panel toolbar">
        <div className="tool-group" role="group" aria-label="Camera Presets">
          <span className="group-label">Cam</span>
          <button type="button" className="pill-btn" onClick={() => handleCameraPreset("full")}>
            Full
          </button>
          <button type="button" className="pill-btn" onClick={() => handleCameraPreset("upper")}>
            Upper
          </button>
          <button type="button" className="pill-btn" onClick={() => handleCameraPreset("face")}>
            Face
          </button>
          <button type="button" className="pill-btn" onClick={() => handleCameraPreset("reset")}>
            Reset
          </button>
        </div>

        <div className="divider" />

        <div className="tool-group" role="group" aria-label="Backdrop Mode">
          <span className="group-label">Bg</span>
          {(["dark", "light", "transparent"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              className={`pill-btn ${backdrop === mode ? "active" : ""}`}
              onClick={() => setBackdrop(mode)}
            >
              {mode === "dark" ? "Dark" : mode === "light" ? "Light" : "Transparent"}
            </button>
          ))}
        </div>

        <div className="divider" />

        <div className="tool-group" role="group" aria-label="Render Toggles">
          <button
            type="button"
            className={`pill-btn ${outlinesEnabled ? "active" : ""}`}
            onClick={() => setOutlinesEnabled((v) => !v)}
          >
            Outlines
          </button>
          <button
            type="button"
            className={`pill-btn ${wireframe ? "active" : ""}`}
            onClick={() => setWireframe((v) => !v)}
          >
            Wireframe
          </button>
          <button
            type="button"
            className={`pill-btn ${inspectorOpen ? "active" : ""}`}
            onClick={() => setInspectorOpen((v) => !v)}
          >
            Model Info
          </button>
        </div>
      </header>

      {/* Bottom-Right Inspector & Aux Texture Comparison Card */}
      {inspectorOpen && activeInfo && (
        <section className="hud-panel inspector-card">
          <div className="inspector-head">
            <div>
              <h2>{activeInfo.entry.name}</h2>
              <p className="inspector-sub">
                {activeInfo.entry.source.repo} · {activeInfo.stats.format} ·{" "}
                {activeInfo.stats.loadMs} ms
              </p>
            </div>
            <span className="badge badge-rarity">{"★".repeat(activeInfo.entry.rarity)}</span>
          </div>

          <div className="stats-grid">
            <div className="stat-cell">
              <span className="stat-val">{activeInfo.stats.meshCount}</span>
              <span className="stat-lbl">Meshes</span>
            </div>
            <div className="stat-cell">
              <span className="stat-val">
                {activeInfo.stats.vertexCount.toLocaleString()}
              </span>
              <span className="stat-lbl">Vertices</span>
            </div>
            <div className="stat-cell">
              <span className="stat-val">{activeInfo.stats.materialCount}</span>
              <span className="stat-lbl">Materials</span>
            </div>
            <div className="stat-cell">
              <span className="stat-val">{activeInfo.stats.boneCount}</span>
              <span className="stat-lbl">Bones</span>
            </div>
            <div className="stat-cell">
              <span className="stat-val">{activeInfo.stats.morphCount}</span>
              <span className="stat-lbl">Morphs</span>
            </div>
          </div>

          <div className="aux-section">
            <div className="aux-title">
              <span>Phase 2 Shading Aux Maps</span>
              <span>{activeInfo.entry.auxTextures.length}</span>
            </div>
            {activeInfo.entry.auxTextures.length === 0 ? (
              <div className="aux-empty">No AONMPB / extra maps indexed</div>
            ) : (
              <div className="aux-groups">
                {AUX_SLOT_ORDER.map((slot) => {
                  const files = groupedAux.get(slot);
                  if (!files || files.length === 0) return null;
                  return (
                    <details key={slot} className="aux-group">
                      <summary>
                        <span>{AUX_SLOT_LABELS[slot]}</span>
                        <span className="badge">{files.length}</span>
                      </summary>
                      <ul>
                        {files.map((file) => (
                          <li key={file} title={file}>
                            {file}
                          </li>
                        ))}
                      </ul>
                    </details>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Loading Overlay */}
      {loadingLabel && (
        <div className="loading-overlay">
          <div className="hud-panel loading-card">
            <div className="spinner" />
            <span>
              {loadingLabel}
              {loadPercent !== null ? ` (${loadPercent}%)` : ""}
            </span>
          </div>
        </div>
      )}

      {/* Error Toast */}
      {errorMsg && (
        <div className="hud-panel error-banner" role="alert">
          <span>{errorMsg}</span>
          <button
            type="button"
            className="icon-btn"
            aria-label="Dismiss error"
            onClick={() => setErrorMsg(null)}
          >
            ✕
          </button>
        </div>
      )}
    </div>
  );
}
