/**
 * Pluggable offline Text-to-Speech adapter for Lantern powered by Gradium Phonon 31M.
 *
 * Runtime priority:
 *   1. Native Android APK (`NativeModules.LanternPhonon` -> `gradium-ai/xn-ptts` Rust FFI)
 *   2. Web Browser (`phonon-tts` WebAssembly + Web Worker running Gradium Phonon 31M q8
 *      100% locally in the browser with Cache API offline persistence & 24 kHz streaming PCM)
 *   3. On-device OS fallback (`expo-speech`) in Expo Go or while Phonon weights are warming up.
 */

import { NativeModules, Platform } from "react-native";
import * as Speech from "expo-speech";

export interface SpeakCallbacks {
  onDone?: () => void;
  onStopped?: () => void;
  onError?: () => void;
}

export interface TtsStatusUpdate {
  label: string;
  stage: "idle" | "loading" | "ready" | "fallback" | "error";
  progress?: number;
}

export interface TtsAdapter {
  readonly name: string;
  readonly engine: "gradium-phonon" | "gradium-phonon-web" | "expo-speech";
  isReady(): boolean;
  speak(text: string, callbacks?: SpeakCallbacks): void;
  stop(): void;
  warmup?(onStatus?: (status: TtsStatusUpdate) => void): void;
  dispose?(): void;
}

interface NativeLanternPhonon {
  isModelLoaded?: () => Promise<boolean>;
  speak(text: string, lang?: string): Promise<void>;
  stop(): void;
}

interface PhononLoadProgress {
  file: string;
  loaded: number;
  total: number | null;
  cached: boolean;
}

interface PhononSpeechStream extends AsyncIterable<Float32Array> {
  readonly sampleRate: number;
  readonly done: Promise<{ firstAudioMs?: number | null; cancelled: boolean }>;
  cancel(): void;
}

interface PhononWebInstance {
  readonly sampleRate: number;
  readonly device: "webgpu" | "cpu";
  readonly voices: string[];
  stream(
    text: string,
    options?: { voice?: string; temperature?: number; signal?: AbortSignal }
  ): PhononSpeechStream;
  dispose(): void;
}

interface PhononBridgeGlobal {
  PhononTTS: {
    load(options: {
      lang: string;
      quant?: "q8" | "f32";
      cache?: boolean;
      device?: "auto" | "webgpu" | "cpu";
      onProgress?: (p: PhononLoadProgress) => void;
    }): Promise<PhononWebInstance>;
  };
  DEFAULT_MODEL?: string;
}

type BrowserWindowWithPhonon = typeof globalThis & {
  __LANTERN_PHONON_TTS__?: PhononBridgeGlobal;
  AudioContext?: new (opts?: { sampleRate?: number }) => AudioContext;
  webkitAudioContext?: new (opts?: { sampleRate?: number }) => AudioContext;
  addEventListener?: (type: string, listener: () => void, opts?: { once?: boolean }) => void;
  document?: {
    head?: { appendChild(el: unknown): void };
    querySelector?(sel: string): unknown;
    createElement?(tag: string): {
      type: string;
      src: string;
      dataset: Record<string, string>;
      onerror: ((err: unknown) => void) | null;
    };
  };
};

/**
 * Gradium Phonon native Android adapter (`ai.gradium.phonon.PhononTTS`).
 * Automatically activates when `NativeModules.LanternPhonon` is linked in the APK.
 */
export class GradiumPhononTtsAdapter implements TtsAdapter {
  readonly name = "Gradium Phonon 31M (Native)";
  readonly engine = "gradium-phonon" as const;
  private nativeMod: NativeLanternPhonon | undefined;

  constructor() {
    this.nativeMod = (
      NativeModules as { LanternPhonon?: NativeLanternPhonon } | undefined
    )?.LanternPhonon;
  }

  isReady(): boolean {
    return Boolean(this.nativeMod && typeof this.nativeMod.speak === "function");
  }

  speak(text: string, callbacks?: SpeakCallbacks): void {
    if (!this.nativeMod) {
      callbacks?.onError?.();
      return;
    }
    this.nativeMod
      .speak(text, "en")
      .then(() => callbacks?.onDone?.())
      .catch(() => callbacks?.onError?.());
  }

  stop(): void {
    try {
      this.nativeMod?.stop();
    } catch {
      // Ignore native stop errors
    }
  }
}

/**
 * On-device OS TTS fallback (works in Expo Go & Airplane Mode without native Phonon libs).
 */
export class ExpoSpeechTtsAdapter implements TtsAdapter {
  readonly name = "Device Voice (Phonon ready)";
  readonly engine = "expo-speech" as const;

  isReady(): boolean {
    return true;
  }

  speak(text: string, callbacks?: SpeakCallbacks): void {
    try {
      Speech.stop();
      Speech.speak(text, {
        language: "en-US",
        rate: 0.96,
        pitch: 1.0,
        onDone: () => callbacks?.onDone?.(),
        onStopped: () => callbacks?.onStopped?.(),
        onError: () => callbacks?.onError?.(),
      });
    } catch {
      callbacks?.onError?.();
    }
  }

  stop(): void {
    try {
      Speech.stop();
    } catch {
      // Ignore
    }
  }
}

function loadPhononBridgeScript(): Promise<PhononBridgeGlobal> {
  const g = globalThis as BrowserWindowWithPhonon;
  if (g.__LANTERN_PHONON_TTS__) {
    return Promise.resolve(g.__LANTERN_PHONON_TTS__);
  }

  return new Promise((resolve, reject) => {
    const doc = g.document;
    if (!doc?.createElement || !doc?.head || !g.addEventListener) {
      reject(new Error("Browser DOM unavailable for Phonon WASM bridge."));
      return;
    }

    const onReady = () => {
      if (g.__LANTERN_PHONON_TTS__) {
        resolve(g.__LANTERN_PHONON_TTS__);
      } else {
        reject(new Error("Phonon bridge loaded without exporting PhononTTS."));
      }
    };

    g.addEventListener("lantern:phonon-ready", onReady, { once: true });

    if (!doc.querySelector?.('script[data-lantern-phonon="1"]')) {
      const script = doc.createElement("script");
      script.type = "module";
      script.src = "/phonon/bridge.mjs";
      script.dataset.lanternPhonon = "1";
      script.onerror = () =>
        reject(new Error("Could not load /phonon/bridge.mjs"));
      doc.head.appendChild(script);
    }
  });
}

/**
 * Gradium Phonon 31M WebAssembly + Web Worker streaming adapter for Web browsers.
 *
 * - Runs 100% locally on-device with zero API key or server round trip.
 * - Caches the quantized `q8` Phonon 31M checkpoint in the browser Cache API so
 *   subsequent runs and Airplane Mode work offline.
 * - Streams 24 kHz mono Float32 PCM chunks directly to Web Audio API as they are
 *   generated, falling back smoothly to `ExpoSpeechTtsAdapter` while warming up.
 */
export class GradiumPhononWebTtsAdapter implements TtsAdapter {
  readonly engine = "gradium-phonon-web" as const;
  private _name = "Gradium Phonon 31M (Loading…)";
  private fallback = new ExpoSpeechTtsAdapter();
  private instance: PhononWebInstance | null = null;
  private loadPromise: Promise<PhononWebInstance | null> | null = null;
  private statusListener: ((status: TtsStatusUpdate) => void) | null = null;
  private runSeq = 0;
  private activeAbort: AbortController | null = null;
  private activeStream: PhononSpeechStream | null = null;
  private activeAudioCtx: AudioContext | null = null;
  private activeTimer: ReturnType<typeof setTimeout> | null = null;

  get name(): string {
    return this._name;
  }

  isReady(): boolean {
    return this.instance !== null;
  }

  private emitStatus(status: TtsStatusUpdate): void {
    this._name = status.label;
    this.statusListener?.(status);
  }

  warmup(onStatus?: (status: TtsStatusUpdate) => void): void {
    if (onStatus) {
      this.statusListener = onStatus;
    }
    if (this.instance) {
      this.emitStatus({
        stage: "ready",
        label: `Gradium Phonon 31M (Offline · q8 · ${this.instance.device})`,
      });
      return;
    }
    if (!this.loadPromise) {
      this.loadPromise = this.initPhonon();
    }
  }

  private async initPhonon(): Promise<PhononWebInstance | null> {
    this.emitStatus({
      stage: "loading",
      progress: 0,
      label: "Gradium Phonon 31M · Initializing…",
    });

    try {
      const bridge = await loadPhononBridgeScript();
      const tts = await bridge.PhononTTS.load({
        lang: "en",
        quant: "q8",
        cache: true,
        device: "auto",
        onProgress: (p) => {
          if (p.cached) {
            this.emitStatus({
              stage: "loading",
              label: "Gradium Phonon 31M · Loading cached model…",
            });
            return;
          }
          if (p.file === "weights" && p.total && p.total > 0) {
            const frac = Math.max(0, Math.min(1, p.loaded / p.total));
            this.emitStatus({
              stage: "loading",
              progress: frac,
              label: `Gradium Phonon 31M · Downloading ${Math.round(frac * 100)}%`,
            });
          }
        },
      });

      this.instance = tts;
      this.emitStatus({
        stage: "ready",
        label: `Gradium Phonon 31M (Offline · q8 · ${tts.device})`,
      });
      return tts;
    } catch {
      this.emitStatus({
        stage: "fallback",
        label: "Device Voice (Phonon fallback)",
      });
      return null;
    }
  }

  speak(text: string, callbacks?: SpeakCallbacks): void {
    const trimmed = text.trim();
    if (!trimmed) {
      callbacks?.onDone?.();
      return;
    }

    this.stop();
    const mySeq = ++this.runSeq;

    // Kick off warmup if not started yet; use instant OS voice while first download finishes
    if (!this.instance) {
      this.warmup();
      this.fallback.speak(trimmed, callbacks);
      return;
    }

    const g = globalThis as BrowserWindowWithPhonon;
    const AudioCtxCtor = g.AudioContext || g.webkitAudioContext;
    if (!AudioCtxCtor) {
      this.fallback.speak(trimmed, callbacks);
      return;
    }

    const engine = this.instance;
    const ctx = new AudioCtxCtor({ sampleRate: engine.sampleRate });
    this.activeAudioCtx = ctx;
    if (ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }

    const abort = new AbortController();
    this.activeAbort = abort;

    const stream = engine.stream(trimmed, {
      temperature: 0.3,
      signal: abort.signal,
    });
    this.activeStream = stream;

    (async () => {
      let scheduledEnd = ctx.currentTime;
      let playedChunks = 0;

      try {
        for await (const pcm of stream) {
          if (mySeq !== this.runSeq || abort.signal.aborted) {
            break;
          }
          if (!pcm || pcm.length === 0) continue;

          const buffer = ctx.createBuffer(1, pcm.length, engine.sampleRate);
          buffer.getChannelData(0).set(pcm);
          const source = ctx.createBufferSource();
          source.buffer = buffer;
          source.connect(ctx.destination);

          scheduledEnd = Math.max(scheduledEnd, ctx.currentTime + 0.015);
          source.start(scheduledEnd);
          scheduledEnd += buffer.duration;
          playedChunks++;
        }

        await stream.done.catch(() => {});

        if (mySeq !== this.runSeq || abort.signal.aborted) {
          callbacks?.onStopped?.();
          return;
        }

        if (playedChunks === 0) {
          callbacks?.onDone?.();
          return;
        }

        const remainingMs = Math.max(
          0,
          Math.ceil((scheduledEnd - ctx.currentTime) * 1000) + 60
        );
        this.activeTimer = setTimeout(() => {
          if (mySeq !== this.runSeq) return;
          this.cleanupPlayback();
          callbacks?.onDone?.();
        }, remainingMs);
      } catch {
        if (mySeq !== this.runSeq) return;
        this.cleanupPlayback();
        this.fallback.speak(trimmed, callbacks);
      }
    })();
  }

  private cleanupPlayback(): void {
    if (this.activeTimer !== null) {
      clearTimeout(this.activeTimer);
      this.activeTimer = null;
    }
    try {
      this.activeAbort?.abort();
    } catch {
      // Ignore
    }
    this.activeAbort = null;
    try {
      this.activeStream?.cancel();
    } catch {
      // Ignore
    }
    this.activeStream = null;
    try {
      void this.activeAudioCtx?.close();
    } catch {
      // Ignore
    }
    this.activeAudioCtx = null;
  }

  stop(): void {
    this.runSeq++;
    this.cleanupPlayback();
    this.fallback.stop();
  }

  dispose(): void {
    this.stop();
    try {
      this.instance?.dispose();
    } catch {
      // Ignore
    }
    this.instance = null;
    this.loadPromise = null;
  }
}

/**
 * Selects the best available Gradium Phonon offline voice engine automatically:
 *   1. Native Android APK (`LanternPhononModule` via Rust FFI)
 *   2. Web Browser (`phonon-tts` WebAssembly + Web Worker, 100% offline-cached)
 *   3. `expo-speech` fallback (Expo Go)
 */
export function createDefaultTtsAdapter(): TtsAdapter {
  const nativePhonon = new GradiumPhononTtsAdapter();
  if (nativePhonon.isReady()) {
    return nativePhonon;
  }
  if (Platform.OS === "web" && typeof globalThis.document !== "undefined") {
    return new GradiumPhononWebTtsAdapter();
  }
  return new ExpoSpeechTtsAdapter();
}
