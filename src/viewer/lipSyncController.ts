import type { IMmdModel } from "babylon-mmd/esm/Runtime/IMmdModel";

import { VOWEL_VISEMES } from "./expressions";

export type VowelId = "a" | "i" | "u" | "e" | "o";

export interface SpeakingKeyframe {
  time_ms: number;
  viseme?: string;
  amplitude?: number;
}

export interface SpeakingInput {
  active: boolean;
  amplitude?: number;
  viseme?: string;
  weights?: Record<string, number>;
  keyframes?: SpeakingKeyframe[];
  durationMs?: number;
}

export type LipSyncMode =
  | "idle"
  | "simulated"
  | "amplitude"
  | "viseme"
  | "keyframes";

export interface LipSyncSnapshot {
  active: boolean;
  mode: LipSyncMode;
  amplitude: number;
  vowels: Record<VowelId, number>;
  mappedMorphs: Partial<Record<VowelId, string>>;
}

const VOWEL_IDS: readonly VowelId[] = ["a", "i", "u", "e", "o"];

const FALLBACK_ORDER: Record<VowelId, readonly VowelId[]> = {
  a: ["a", "o", "e", "u", "i"],
  i: ["i", "e", "a", "o", "u"],
  u: ["u", "o", "a", "e", "i"],
  e: ["e", "a", "i", "o", "u"],
  o: ["o", "a", "u", "e", "i"],
};

const VISEME_TOKEN_MAP: Record<string, Partial<Record<VowelId, number>>> = {
  // Japanese PMX vowels
  "あ": { a: 1.0 },
  "い": { i: 1.0 },
  "う": { u: 1.0 },
  "え": { e: 1.0 },
  "お": { o: 1.0 },
  // Latin vowels
  a: { a: 1.0 },
  i: { i: 1.0 },
  u: { u: 1.0 },
  e: { e: 1.0 },
  o: { o: 1.0 },
  // ARPAbet / Oculus / Voicebox vowel aliases
  aa: { a: 1.0 },
  ah: { a: 0.92 },
  ae: { a: 0.78, e: 0.25 },
  ax: { a: 0.55, e: 0.2 },
  ay: { a: 0.65, i: 0.35 },
  aw: { a: 0.65, u: 0.35 },
  ih: { i: 0.9 },
  iy: { i: 1.0 },
  ee: { i: 1.0 },
  uw: { u: 1.0 },
  uh: { u: 0.85 },
  oo: { u: 0.95 },
  er: { u: 0.45, e: 0.25 },
  eh: { e: 0.95 },
  ey: { e: 0.8, i: 0.25 },
  oh: { o: 1.0 },
  ow: { o: 0.9, u: 0.18 },
  ao: { o: 0.92, a: 0.15 },
  oy: { o: 0.65, i: 0.35 },
  // Silence & consonant approximations
  sil: {},
  silence: {},
  closed: {},
  rest: {},
  pp: {},
  mbp: {},
  p: {},
  b: {},
  m: {},
  ff: { i: 0.22, u: 0.18 },
  fv: { i: 0.22, u: 0.18 },
  f: { i: 0.22, u: 0.18 },
  v: { i: 0.22, u: 0.18 },
  w: { u: 0.75 },
  y: { i: 0.7 },
  hh: { a: 0.35, e: 0.15 },
  sh: { i: 0.35, u: 0.25 },
  zh: { i: 0.35, u: 0.25 },
  jh: { i: 0.35, u: 0.25 },
  ss: { i: 0.32, e: 0.2 },
  ch: { i: 0.32, e: 0.2 },
  th: { i: 0.32, e: 0.2 },
  dd: { i: 0.32, e: 0.2 },
  kk: { i: 0.32, e: 0.2 },
  nn: { i: 0.32, e: 0.2 },
  rr: { i: 0.32, e: 0.2 },
  s: { i: 0.32, e: 0.2 },
  z: { i: 0.32, e: 0.2 },
  t: { i: 0.32, e: 0.2 },
  d: { i: 0.32, e: 0.2 },
  k: { i: 0.32, e: 0.2 },
  g: { i: 0.32, e: 0.2 },
  n: { i: 0.32, e: 0.2 },
  r: { i: 0.32, e: 0.2 },
  l: { i: 0.32, e: 0.2 },
};

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function emptyVowels(): Record<VowelId, number> {
  return { a: 0, i: 0, u: 0, e: 0, o: 0 };
}

/**
 * Normalizes Japanese kana vowels, Latin vowels, and common ARPAbet/Oculus
 * phoneme/viseme tokens into five-vowel weights (`a`, `i`, `u`, `e`, `o`).
 */
export function normalizeVisemeToken(
  token: string
): Partial<Record<VowelId, number>> {
  const trimmed = token.trim();
  if (!trimmed) return {};
  if (trimmed in VISEME_TOKEN_MAP) {
    return { ...VISEME_TOKEN_MAP[trimmed] };
  }
  const lower = trimmed.toLowerCase().replace(/^viseme_/, "");
  if (lower in VISEME_TOKEN_MAP) {
    return { ...VISEME_TOKEN_MAP[lower] };
  }
  return {};
}

function resolveWeightsFromMap(
  weights: Record<string, number>,
  amplitudeScale = 1
): Record<VowelId, number> {
  const out = emptyVowels();
  for (const [key, rawVal] of Object.entries(weights)) {
    const val = clamp01(rawVal) * clamp01(amplitudeScale);
    if (val <= 0) continue;
    const mapped = normalizeVisemeToken(key);
    for (const vowel of VOWEL_IDS) {
      const w = mapped[vowel];
      if (w !== undefined) {
        out[vowel] = Math.min(1, out[vowel] + w * val);
      }
    }
  }
  return out;
}

function resolveAmplitudeCoarticulation(amplitude: number): Record<VowelId, number> {
  const amp = clamp01(amplitude);
  return {
    a: clamp01(amp * 0.88),
    i: clamp01(amp * 0.06),
    u: 0,
    e: clamp01(amp * 0.1),
    o: clamp01(amp * 0.14),
  };
}

function resolveKeyframeVowels(kf: SpeakingKeyframe): Record<VowelId, number> {
  const hasAmp = kf.amplitude !== undefined;
  const amp = hasAmp ? clamp01(kf.amplitude!) : 1.0;

  if (kf.viseme && kf.viseme.trim().length > 0) {
    const out = emptyVowels();
    const mapped = normalizeVisemeToken(kf.viseme);
    for (const vowel of VOWEL_IDS) {
      const w = mapped[vowel];
      if (w !== undefined) {
        out[vowel] = clamp01(w * amp);
      }
    }
    return out;
  }

  return resolveAmplitudeCoarticulation(hasAmp ? amp : 0);
}

/**
 * Smooth five-vowel viseme lip-sync controller driving PMX mouth morphs
 * (`あ`/`い`/`う`/`え`/`お`) from simulated speech, scalar amplitude, live
 * viseme tokens/weights, or timed `voicebox` keyframe envelopes.
 */
export class LipSyncController {
  private _model: IMmdModel | null = null;
  private _vowelMorphMap: Partial<Record<VowelId, string>> = {};
  private _ownedMorphs = new Set<string>();

  private _active = false;
  private _mode: LipSyncMode = "idle";
  private _timeSec = 0;
  private _remainingDurationSec: number | null = null;

  private _currentVowels: Record<VowelId, number> = emptyVowels();
  private _liveAmplitude = 0;
  private _ownershipBlend = 0;

  // Input-mode payloads
  private _staticTargets: Record<VowelId, number> = emptyVowels();
  private _keyframes: SpeakingKeyframe[] = [];
  private _keyframeElapsedMs = 0;

  public get isActive(): boolean {
    return this._active;
  }

  public get mode(): LipSyncMode {
    return this._mode;
  }

  public attach(
    model: IMmdModel | null,
    availableMorphs: readonly string[]
  ): void {
    this._clearOwnedMorphs();
    this._model = model;
    this._vowelMorphMap = {};
    this._currentVowels = emptyVowels();
    this._liveAmplitude = 0;
    this._ownershipBlend = 0;

    if (!model) return;

    const morphSet = new Set(availableMorphs);
    const directMap: Partial<Record<VowelId, string>> = {};

    for (const viseme of VOWEL_VISEMES) {
      const vowelId = viseme.id as VowelId;
      for (const candidate of viseme.candidates) {
        if (morphSet.has(candidate)) {
          directMap[vowelId] = candidate;
          break;
        }
      }
    }

    for (const vowel of VOWEL_IDS) {
      for (const fallback of FALLBACK_ORDER[vowel]) {
        const match = directMap[fallback];
        if (match) {
          this._vowelMorphMap[vowel] = match;
          break;
        }
      }
    }
  }

  public setSpeakingState(input: SpeakingInput): LipSyncSnapshot {
    if (!input.active) {
      this._active = false;
      this._mode = "idle";
      this._remainingDurationSec = null;
      this._keyframes = [];
      this._keyframeElapsedMs = 0;
      this._staticTargets = emptyVowels();
      return this.getSnapshot();
    }

    this._active = true;
    this._timeSec = 0;
    this._remainingDurationSec =
      input.durationMs !== undefined && input.durationMs > 0
        ? input.durationMs / 1000
        : null;

    if (input.keyframes && input.keyframes.length > 0) {
      this._mode = "keyframes";
      this._keyframes = [...input.keyframes]
        .filter((kf) => Number.isFinite(kf.time_ms))
        .sort((a, b) => a.time_ms - b.time_ms);
      this._keyframeElapsedMs = 0;
      this._staticTargets = emptyVowels();
      return this.getSnapshot();
    }

    this._keyframes = [];
    this._keyframeElapsedMs = 0;

    if (input.weights && Object.keys(input.weights).length > 0) {
      this._mode = "viseme";
      this._staticTargets = resolveWeightsFromMap(
        input.weights,
        input.amplitude ?? 1.0
      );
      return this.getSnapshot();
    }

    if (input.viseme && input.viseme.trim().length > 0) {
      this._mode = "viseme";
      const mapped = normalizeVisemeToken(input.viseme);
      const scale = input.amplitude !== undefined ? clamp01(input.amplitude) : 1.0;
      const next = emptyVowels();
      for (const vowel of VOWEL_IDS) {
        const w = mapped[vowel];
        if (w !== undefined) {
          next[vowel] = clamp01(w * scale);
        }
      }
      this._staticTargets = next;
      return this.getSnapshot();
    }

    if (input.amplitude !== undefined) {
      this._mode = "amplitude";
      this._staticTargets = resolveAmplitudeCoarticulation(input.amplitude);
      return this.getSnapshot();
    }

    this._mode = "simulated";
    this._staticTargets = emptyVowels();
    return this.getSnapshot();
  }

  /**
   * Advances lip-sync envelope smoothing and writes five-vowel morph weights.
   * Returns current max mouth openness in `[0, 1]`.
   */
  public update(
    dtSeconds: number,
    hasCustomMotion: boolean,
    baseMorphWeights: ReadonlyMap<string, number>
  ): number {
    if (!this._model) {
      this._liveAmplitude = 0;
      return 0;
    }

    if (hasCustomMotion) {
      this._clearOwnedMorphs(baseMorphWeights);
      this._currentVowels = emptyVowels();
      this._ownershipBlend = 0;
      this._liveAmplitude = 0;
      return 0;
    }

    const dt = Math.min(Math.max(dtSeconds, 0), 0.1);
    this._timeSec += dt;

    if (this._active && this._remainingDurationSec !== null) {
      this._remainingDurationSec -= dt;
      if (this._remainingDurationSec <= 0) {
        this._active = false;
        this._mode = "idle";
        this._remainingDurationSec = null;
      }
    }

    const desired = this._computeDesiredVowels(dt);
    // Prevent jaw over-opening when multiple vowel shapes are blended together.
    const sum = VOWEL_IDS.reduce((acc, v) => acc + desired[v], 0);
    if (sum > 1.05) {
      const inv = 1.05 / sum;
      for (const v of VOWEL_IDS) {
        desired[v] *= inv;
      }
    }

    // Fast attack (~36ms) for crisp articulation, gentler release (~77ms) to avoid chatter.
    const attackAlpha = 1 - Math.exp(-28 * dt);
    const releaseAlpha = 1 - Math.exp(-13 * dt);

    let maxOpen = 0;
    for (const v of VOWEL_IDS) {
      const cur = this._currentVowels[v];
      const tgt = desired[v];
      const alpha = tgt > cur ? attackAlpha : releaseAlpha;
      const next = cur + (tgt - cur) * alpha;
      const cleaned = next < 0.002 && tgt === 0 ? 0 : clamp01(next);
      this._currentVowels[v] = cleaned;
      if (cleaned > maxOpen) maxOpen = cleaned;
    }
    this._liveAmplitude = maxOpen;

    const targetOwnership = this._active ? 1 : 0;
    const ownAlpha = this._active ? attackAlpha : releaseAlpha;
    this._ownershipBlend += (targetOwnership - this._ownershipBlend) * ownAlpha;
    if (this._ownershipBlend < 0.004 && !this._active) {
      this._ownershipBlend = 0;
    }

    if (this._ownershipBlend <= 0.004 && !this._active) {
      this._clearOwnedMorphs(baseMorphWeights);
      return 0;
    }

    const morphTargets = new Map<string, number>();
    for (const v of VOWEL_IDS) {
      const morphName = this._vowelMorphMap[v];
      if (!morphName) continue;
      const prev = morphTargets.get(morphName) ?? 0;
      morphTargets.set(morphName, Math.min(1, prev + this._currentVowels[v]));
    }

    for (const [morphName, lipWeight] of morphTargets) {
      const base = baseMorphWeights.get(morphName) ?? 0;
      const blended =
        base * (1 - this._ownershipBlend) + lipWeight * this._ownershipBlend;
      this._model.morph.setMorphWeight(morphName, clamp01(blended));
      this._ownedMorphs.add(morphName);
    }

    return maxOpen;
  }

  public getSnapshot(): LipSyncSnapshot {
    return {
      active: this._active,
      mode: this._mode,
      amplitude: Number(this._liveAmplitude.toFixed(3)),
      vowels: {
        a: Number(this._currentVowels.a.toFixed(3)),
        i: Number(this._currentVowels.i.toFixed(3)),
        u: Number(this._currentVowels.u.toFixed(3)),
        e: Number(this._currentVowels.e.toFixed(3)),
        o: Number(this._currentVowels.o.toFixed(3)),
      },
      mappedMorphs: { ...this._vowelMorphMap },
    };
  }

  private _computeDesiredVowels(dtSeconds: number): Record<VowelId, number> {
    if (!this._active || this._mode === "idle") {
      return emptyVowels();
    }

    if (this._mode === "viseme" || this._mode === "amplitude") {
      return { ...this._staticTargets };
    }

    if (this._mode === "keyframes") {
      return this._sampleKeyframes(dtSeconds);
    }

    // Simulated multi-syllable vowel cycling with subtle breathing pauses
    const t = this._timeSec;
    const phrase = t % 2.9;
    if (phrase > 2.45) {
      return emptyVowels();
    }

    const syllableEnv = Math.max(
      0,
      0.52 + 0.34 * Math.sin(t * 11.2) + 0.22 * Math.sin(t * 17.7 + 0.9)
    );
    const open = clamp01(syllableEnv * 0.82);
    const phase = (t * 2.35) % 5;
    const idx = Math.floor(phase);
    const frac = phase - idx;
    const nextIdx = (idx + 1) % 5;

    const cycleOrder: readonly VowelId[] = ["a", "e", "i", "o", "u"];
    const out = emptyVowels();
    const smoothFrac = frac * frac * (3 - 2 * frac);
    out[cycleOrder[idx]] = clamp01(open * (1 - smoothFrac * 0.72));
    out[cycleOrder[nextIdx]] = clamp01(open * (smoothFrac * 0.72));
    return out;
  }

  private _sampleKeyframes(dtSeconds: number): Record<VowelId, number> {
    const kfs = this._keyframes;
    if (kfs.length === 0) {
      this._active = false;
      this._mode = "idle";
      return emptyVowels();
    }

    this._keyframeElapsedMs += dtSeconds * 1000;
    const t = this._keyframeElapsedMs;
    const first = kfs[0];
    const last = kfs[kfs.length - 1];

    if (t <= first.time_ms) {
      if (first.time_ms <= 0) {
        return resolveKeyframeVowels(first);
      }
      const alpha = clamp01(t / first.time_ms);
      const target = resolveKeyframeVowels(first);
      const out = emptyVowels();
      for (const v of VOWEL_IDS) {
        out[v] = target[v] * alpha;
      }
      return out;
    }

    if (t >= last.time_ms) {
      const tailMs = t - last.time_ms;
      const tailDuration = 120;
      if (tailMs >= tailDuration) {
        this._active = false;
        this._mode = "idle";
        this._keyframes = [];
        return emptyVowels();
      }
      const fade = clamp01(1 - tailMs / tailDuration);
      const lastWeights = resolveKeyframeVowels(last);
      const out = emptyVowels();
      for (const v of VOWEL_IDS) {
        out[v] = lastWeights[v] * fade;
      }
      return out;
    }

    // Locate surrounding keyframes
    let rightIdx = 1;
    while (rightIdx < kfs.length - 1 && kfs[rightIdx].time_ms < t) {
      rightIdx += 1;
    }
    const leftKf = kfs[rightIdx - 1];
    const rightKf = kfs[rightIdx];
    const span = Math.max(1, rightKf.time_ms - leftKf.time_ms);
    const alpha = clamp01((t - leftKf.time_ms) / span);

    const leftW = resolveKeyframeVowels(leftKf);
    const rightW = resolveKeyframeVowels(rightKf);
    const out = emptyVowels();
    for (const v of VOWEL_IDS) {
      out[v] = leftW[v] + (rightW[v] - leftW[v]) * alpha;
    }
    return out;
  }

  private _clearOwnedMorphs(baseMorphWeights?: ReadonlyMap<string, number>): void {
    if (this._ownedMorphs.size === 0) return;
    if (this._model) {
      for (const morphName of this._ownedMorphs) {
        const base = baseMorphWeights?.get(morphName) ?? 0;
        this._model.morph.setMorphWeight(morphName, base);
      }
    }
    this._ownedMorphs.clear();
  }
}
