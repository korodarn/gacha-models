import type { SpeakingKeyframe } from "./lipSyncController";

export interface SyncedAudioOptions {
  url?: string;
  base64?: string;
  mimeType?: string;
  keyframes?: SpeakingKeyframe[];
  onAmplitude: (active: boolean, amplitude: number, elapsedMs: number) => void;
  onEnded?: () => void;
  onError?: (error: Error) => void;
}

/**
 * Plays an audio clip via HTMLAudioElement + Web Audio AnalyserNode and reports
 * live RMS speech amplitude on every animation frame so mouth movement stays
 * locked to audible playback.
 */
export class SyncedAudioLipSync {
  private _audioCtx: AudioContext | null = null;
  private _audioEl: HTMLAudioElement | null = null;
  private _sourceNode: MediaElementAudioSourceNode | null = null;
  private _analyser: AnalyserNode | null = null;
  private _dataArray: Float32Array<ArrayBuffer> | null = null;
  private _rafId: number | null = null;
  private _objectUrl: string | null = null;
  private _active = false;
  private _smoothedAmp = 0;
  private _onAmplitude: SyncedAudioOptions["onAmplitude"] | null = null;
  private _onEnded: SyncedAudioOptions["onEnded"] | null = null;
  private _startTimeMs = 0;

  public get isPlaying(): boolean {
    return this._active;
  }

  public async play(options: SyncedAudioOptions): Promise<boolean> {
    this.stop();

    const src = this._resolveSource(options);
    if (!src) return false;

    this._onAmplitude = options.onAmplitude;
    this._onEnded = options.onEnded ?? null;

    const audio = new Audio();
    audio.crossOrigin = "anonymous";
    audio.preload = "auto";
    audio.src = src;
    this._audioEl = audio;

    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (AudioCtx) {
        if (!this._audioCtx) {
          this._audioCtx = new AudioCtx();
        }
        if (this._audioCtx.state === "suspended") {
          await this._audioCtx.resume().catch(() => undefined);
        }
        const analyser = this._audioCtx.createAnalyser();
        analyser.fftSize = 512;
        analyser.smoothingTimeConstant = 0.55;
        const source = this._audioCtx.createMediaElementSource(audio);
        source.connect(analyser);
        analyser.connect(this._audioCtx.destination);
        this._sourceNode = source;
        this._analyser = analyser;
        this._dataArray = new Float32Array(
          new ArrayBuffer(analyser.fftSize * 4)
        );
      }
    } catch {
      // Fallback: still play audio even if Web Audio graph creation fails
      this._analyser = null;
      this._dataArray = null;
    }

    audio.addEventListener("ended", () => {
      if (this._audioEl !== audio) return;
      const endedCb = this._onEnded;
      this.stop();
      endedCb?.();
    });

    audio.addEventListener("error", () => {
      if (this._audioEl !== audio) return;
      options.onError?.(new Error("Failed to load or play avatar audio."));
      this.stop();
    });

    try {
      await audio.play();
    } catch (err) {
      // Autoplay might be blocked by browser policy until user interacts
      options.onError?.(
        err instanceof Error ? err : new Error(String(err))
      );
      this.stop();
      return false;
    }

    this._active = true;
    this._smoothedAmp = 0;
    this._startTimeMs = performance.now();
    this._tick();
    return true;
  }

  public stop(): void {
    const wasActive = this._active;
    this._active = false;
    if (this._rafId !== null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    if (this._audioEl) {
      try {
        this._audioEl.pause();
        this._audioEl.src = "";
      } catch {
        // Ignore teardown errors
      }
      this._audioEl = null;
    }
    if (this._sourceNode) {
      try {
        this._sourceNode.disconnect();
      } catch {
        // Ignore teardown errors
      }
      this._sourceNode = null;
    }
    if (this._analyser) {
      try {
        this._analyser.disconnect();
      } catch {
        // Ignore teardown errors
      }
      this._analyser = null;
    }
    this._dataArray = null;
    if (this._objectUrl) {
      URL.revokeObjectURL(this._objectUrl);
      this._objectUrl = null;
    }
    this._smoothedAmp = 0;
    const cb = this._onAmplitude;
    this._onAmplitude = null;
    this._onEnded = null;
    if (wasActive && cb) {
      cb(false, 0, 0);
    }
  }

  public dispose(): void {
    this.stop();
    if (this._audioCtx) {
      void this._audioCtx.close().catch(() => undefined);
      this._audioCtx = null;
    }
  }

  private _resolveSource(options: SyncedAudioOptions): string | null {
    if (options.url && options.url.trim()) {
      return options.url.trim();
    }
    if (options.base64 && options.base64.trim()) {
      const raw = options.base64.trim();
      if (raw.startsWith("data:")) return raw;
      const mime = options.mimeType?.trim() || "audio/wav";
      const binary = atob(raw);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const blob = new Blob([bytes], { type: mime });
      this._objectUrl = URL.createObjectURL(blob);
      return this._objectUrl;
    }
    return null;
  }

  private _tick = (): void => {
    if (!this._active || !this._audioEl) return;

    let rawAmp = 0;
    if (this._analyser && this._dataArray) {
      this._analyser.getFloatTimeDomainData(this._dataArray);
      let sumSq = 0;
      for (let i = 0; i < this._dataArray.length; i++) {
        const s = this._dataArray[i];
        sumSq += s * s;
      }
      const rms = Math.sqrt(sumSq / this._dataArray.length);
      // Scale typical speech RMS (~0.02..0.22) cleanly into 0..1
      rawAmp = Math.max(0, Math.min(1, (rms - 0.012) * 5.2));
    } else if (!this._audioEl.paused) {
      rawAmp = 0.45 + 0.35 * Math.abs(Math.sin(performance.now() * 0.012));
    }

    const attack = rawAmp > this._smoothedAmp ? 0.55 : 0.28;
    this._smoothedAmp += (rawAmp - this._smoothedAmp) * attack;
    const elapsedMs = this._audioEl.currentTime
      ? this._audioEl.currentTime * 1000
      : performance.now() - this._startTimeMs;

    this._onAmplitude?.(true, this._smoothedAmp, elapsedMs);
    this._rafId = requestAnimationFrame(this._tick);
  };
}
