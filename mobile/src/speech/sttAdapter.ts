/**
 * Pluggable offline Speech-to-Text (STT) adapter for Lantern.
 *
 * Runtime priority:
 *   1. Native Android/iOS APK (`expo-speech-recognition`, lazy-loaded inside
 *      `try/catch` so Expo Go never crashes on boot). Prefers on-device offline
 *      recognition (`requiresOnDeviceRecognition: true`) whenever installed.
 *   2. Web Browser (`window.SpeechRecognition || window.webkitSpeechRecognition`)
 *      with streaming interim results in Chrome/Edge/Safari.
 *   3. Calm keyboard dictation fallback in Expo Go, unsupported browsers, or Node.
 *
 * Intentionally NOT re-exported from `src/index.ts` (mirroring `ttsAdapter.ts`)
 * so Node 22 CI scripts stay free of React Native module dependencies.
 */

import { Platform } from "react-native";
import {
  EMERGENCY_CONTEXTUAL_STRINGS,
  isEnglishLocaleInstalled,
  mapSpeechErrorToUserHint,
  normalizeVoiceTranscript,
  type SttEngine,
  type SttErrorCode,
  type SttState,
} from "./voiceHelpers";

export type { SttEngine, SttErrorCode, SttState };

export interface SttCapabilities {
  available: boolean;
  onDeviceSupported: boolean;
  offlineModelInstalled: boolean;
  engine: SttEngine;
  label: string;
}

export interface SttCallbacks {
  onStateChange?: (state: SttState) => void;
  onPartialResult?: (transcript: string) => void;
  onFinalResult?: (transcript: string) => void;
  onError?: (code: SttErrorCode, hint: string) => void;
}

export interface SttAdapter {
  getCapabilities(): Promise<SttCapabilities>;
  start(callbacks: SttCallbacks, lang?: string): Promise<void>;
  stop(): void;
  abort(): void;
  prepareOfflineModel?(
    lang?: string
  ): Promise<"downloaded" | "opened_settings" | "ready" | "unsupported">;
  dispose?(): void;
}

type ExpoSpeechRecognitionPkg = typeof import("expo-speech-recognition");
type ExpoEventSubscription = { remove: () => void };

interface WebSpeechRecognitionAlternativeLike {
  transcript?: string;
  confidence?: number;
}

interface WebSpeechRecognitionResultLike {
  readonly isFinal?: boolean;
  readonly length: number;
  [index: number]: WebSpeechRecognitionAlternativeLike | undefined;
}

interface WebSpeechRecognitionResultListLike {
  readonly length: number;
  [index: number]: WebSpeechRecognitionResultLike | undefined;
}

interface WebSpeechRecognitionEventLike {
  readonly resultIndex?: number;
  readonly results?: WebSpeechRecognitionResultListLike;
}

interface WebSpeechRecognitionErrorEventLike {
  readonly error?: string;
  readonly message?: string;
}

interface WebSpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((event: WebSpeechRecognitionEventLike) => void) | null;
  onerror: ((event: WebSpeechRecognitionErrorEventLike) => void) | null;
  onnomatch: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type WebSpeechRecognitionCtor = new () => WebSpeechRecognitionInstance;

type BrowserGlobalWithSpeech = typeof globalThis & {
  window?: {
    SpeechRecognition?: WebSpeechRecognitionCtor;
    webkitSpeechRecognition?: WebSpeechRecognitionCtor;
  };
  SpeechRecognition?: WebSpeechRecognitionCtor;
  webkitSpeechRecognition?: WebSpeechRecognitionCtor;
};

let cachedExpoSpeechPkg: ExpoSpeechRecognitionPkg | null | undefined;

/**
 * Lazily loads `expo-speech-recognition` ONLY on native Android/iOS.
 * `expo-speech-recognition` calls `requireNativeModule("ExpoSpeechRecognition")`
 * at module evaluation time, which throws in Expo Go — catching here keeps
 * Expo Go and Web boot 100% crash-free.
 */
function loadExpoSpeechRecognition(): ExpoSpeechRecognitionPkg | null {
  if (Platform.OS !== "android" && Platform.OS !== "ios") {
    return null;
  }
  if (cachedExpoSpeechPkg !== undefined) {
    return cachedExpoSpeechPkg;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require("expo-speech-recognition") as ExpoSpeechRecognitionPkg;
    if (
      mod &&
      mod.ExpoSpeechRecognitionModule &&
      typeof mod.ExpoSpeechRecognitionModule.start === "function" &&
      typeof mod.ExpoSpeechRecognitionModule.stop === "function" &&
      typeof mod.ExpoSpeechRecognitionModule.abort === "function"
    ) {
      cachedExpoSpeechPkg = mod;
      return mod;
    }
    cachedExpoSpeechPkg = null;
    return null;
  } catch {
    cachedExpoSpeechPkg = null;
    return null;
  }
}

function getWebSpeechCtor(): WebSpeechRecognitionCtor | null {
  const g = globalThis as BrowserGlobalWithSpeech;
  const ctor =
    g.window?.SpeechRecognition ||
    g.window?.webkitSpeechRecognition ||
    g.SpeechRecognition ||
    g.webkitSpeechRecognition;
  return typeof ctor === "function" ? ctor : null;
}

/**
 * Native Android/iOS speech recognition adapter powered by `expo-speech-recognition`.
 * Uses imperative event subscriptions and never persists audio recordings to disk.
 */
export class ExpoSpeechSttAdapter implements SttAdapter {
  private readonly mod: ExpoSpeechRecognitionPkg | null;
  private cachedCapabilities: SttCapabilities | null = null;
  private cachedCapabilitiesLang = "en-US";
  private onDevicePackage: string | undefined;
  private runSeq = 0;
  private listeners: ExpoEventSubscription[] = [];
  private activeCallbacks: SttCallbacks | null = null;
  private lastTranscript = "";
  private finalEmitted = false;
  private isSessionActive = false;
  private nativeStarted = false;

  constructor(mod?: ExpoSpeechRecognitionPkg | null) {
    this.mod = mod === undefined ? loadExpoSpeechRecognition() : mod;
  }

  private cleanupListeners(): void {
    const active = this.listeners;
    this.listeners = [];
    for (const sub of active) {
      try {
        sub.remove();
      } catch {
        // Ignore native subscription removal errors
      }
    }
  }

  private async probeCapabilities(lang = "en-US"): Promise<SttCapabilities> {
    const nativeMod = this.mod?.ExpoSpeechRecognitionModule;
    if (!nativeMod) {
      const unavailable: SttCapabilities = {
        available: false,
        onDeviceSupported: false,
        offlineModelInstalled: false,
        engine: "unavailable",
        label: "Keyboard dictation",
      };
      this.cachedCapabilities = unavailable;
      this.cachedCapabilitiesLang = lang;
      this.onDevicePackage = undefined;
      return unavailable;
    }

    let available = false;
    let onDeviceSupported = false;

    try {
      available =
        typeof nativeMod.isRecognitionAvailable === "function"
          ? Boolean(nativeMod.isRecognitionAvailable())
          : false;
    } catch {
      available = false;
    }

    try {
      onDeviceSupported =
        typeof nativeMod.supportsOnDeviceRecognition === "function"
          ? Boolean(nativeMod.supportsOnDeviceRecognition())
          : false;
    } catch {
      onDeviceSupported = false;
    }

    let offlineModelInstalled = false;
    let resolvedOnDevicePackage: string | undefined;

    if (Platform.OS === "android") {
      let services: string[] = [];
      try {
        if (typeof nativeMod.getSpeechRecognitionServices === "function") {
          const found = nativeMod.getSpeechRecognitionServices();
          if (Array.isArray(found)) {
            services = found;
          }
        }
      } catch {
        services = [];
      }

      const candidates: Array<string | undefined> = [];
      if (services.includes("com.google.android.as")) {
        candidates.push("com.google.android.as");
      }
      candidates.push(undefined);

      for (const pkg of candidates) {
        try {
          const supported = await nativeMod.getSupportedLocales(
            pkg ? { androidRecognitionServicePackage: pkg } : {}
          );
          const installed = Array.isArray(supported?.installedLocales)
            ? supported.installedLocales
            : [];
          if (isEnglishLocaleInstalled(installed, lang)) {
            offlineModelInstalled = true;
            resolvedOnDevicePackage = pkg;
            break;
          }
        } catch {
          // Some OEM recognition packages throw on getSupportedLocales; try next
        }
      }
    } else if (Platform.OS === "ios") {
      try {
        const supported = await nativeMod.getSupportedLocales({});
        const installed = Array.isArray(supported?.installedLocales)
          ? supported.installedLocales
          : [];
        const locales = Array.isArray(supported?.locales)
          ? supported.locales
          : [];
        if (isEnglishLocaleInstalled(installed, lang)) {
          offlineModelInstalled = true;
        } else if (
          onDeviceSupported &&
          installed.length === 0 &&
          isEnglishLocaleInstalled(locales, lang)
        ) {
          offlineModelInstalled = true;
        }
      } catch {
        offlineModelInstalled = onDeviceSupported;
      }
    }

    this.onDevicePackage = resolvedOnDevicePackage;

    let caps: SttCapabilities;
    if (onDeviceSupported && offlineModelInstalled) {
      caps = {
        available: true,
        onDeviceSupported: true,
        offlineModelInstalled: true,
        engine: "expo-speech-on-device",
        label:
          Platform.OS === "android"
            ? "On-Device Offline (Android)"
            : "On-Device Offline (iOS)",
      };
    } else if (available) {
      caps = {
        available: true,
        onDeviceSupported,
        offlineModelInstalled,
        engine: "expo-speech-os",
        label:
          Platform.OS === "android"
            ? "Android Speech (offline pack needed)"
            : "iOS Speech",
      };
    } else {
      caps = {
        available: false,
        onDeviceSupported: false,
        offlineModelInstalled: false,
        engine: "unavailable",
        label: "Keyboard dictation",
      };
    }

    this.cachedCapabilities = caps;
    this.cachedCapabilitiesLang = lang;
    return caps;
  }

  async getCapabilities(): Promise<SttCapabilities> {
    return this.probeCapabilities("en-US");
  }

  async start(callbacks: SttCallbacks, lang = "en-US"): Promise<void> {
    const nativeMod = this.mod?.ExpoSpeechRecognitionModule;
    if (!nativeMod) {
      const mapped = mapSpeechErrorToUserHint("service-not-allowed", false);
      callbacks.onStateChange?.("idle");
      callbacks.onError?.(mapped.code, mapped.hint);
      return;
    }

    // Cancel any previous in-flight session cleanly before starting anew
    const mySeq = ++this.runSeq;
    this.cleanupListeners();
    if (this.isSessionActive) {
      try {
        nativeMod.abort();
      } catch {
        // Ignore stale abort error
      }
    }

    this.activeCallbacks = callbacks;
    this.lastTranscript = "";
    this.finalEmitted = false;
    this.isSessionActive = true;
    this.nativeStarted = false;
    callbacks.onStateChange?.("starting");

    // Lazily request microphone / speech recognition permissions on tap
    let granted = false;
    try {
      const perm = await nativeMod.requestPermissionsAsync();
      granted = Boolean(perm?.granted);
    } catch {
      granted = false;
    }

    if (mySeq !== this.runSeq) return;

    if (!granted) {
      this.isSessionActive = false;
      this.activeCallbacks = null;
      const mapped = mapSpeechErrorToUserHint("not-allowed", false);
      callbacks.onStateChange?.("idle");
      callbacks.onError?.(mapped.code, mapped.hint);
      return;
    }

    // Refresh cached capabilities if not probed yet, locale changed, or an Android
    // on-device voice pack may have finished installing since last check
    const shouldRefreshCaps =
      !this.cachedCapabilities ||
      this.cachedCapabilitiesLang !== lang ||
      (this.cachedCapabilities.onDeviceSupported &&
        !this.cachedCapabilities.offlineModelInstalled);
    const caps = shouldRefreshCaps
      ? await this.probeCapabilities(lang)
      : this.cachedCapabilities!;

    if (mySeq !== this.runSeq) return;

    if (!caps.available) {
      this.isSessionActive = false;
      this.activeCallbacks = null;
      const mapped = mapSpeechErrorToUserHint("service-not-allowed", false);
      callbacks.onStateChange?.("idle");
      callbacks.onError?.(mapped.code, mapped.hint);
      return;
    }

    const useOnDevice = caps.onDeviceSupported && caps.offlineModelInstalled;

    const pushSub = (sub: ExpoEventSubscription | undefined) => {
      if (sub && typeof sub.remove === "function") {
        this.listeners.push(sub);
      }
    };

    try {
      pushSub(
        nativeMod.addListener("start", () => {
          if (mySeq !== this.runSeq) return;
          callbacks.onStateChange?.("listening");
        })
      );

      pushSub(
        nativeMod.addListener("result", (event) => {
          if (mySeq !== this.runSeq || this.finalEmitted) return;
          const rawTranscript = event?.results?.[0]?.transcript ?? "";
          const normalized = normalizeVoiceTranscript(rawTranscript);
          if (normalized) {
            this.lastTranscript = normalized;
            callbacks.onPartialResult?.(normalized);
          }
          if (event?.isFinal && normalized && !this.finalEmitted) {
            this.finalEmitted = true;
            this.isSessionActive = false;
            this.nativeStarted = false;
            this.cleanupListeners();
            this.activeCallbacks = null;
            callbacks.onStateChange?.("idle");
            callbacks.onFinalResult?.(normalized);
          }
        })
      );

      pushSub(
        nativeMod.addListener("end", () => {
          if (mySeq !== this.runSeq) return;
          const pending =
            !this.finalEmitted && this.lastTranscript ? this.lastTranscript : "";
          if (pending) {
            this.finalEmitted = true;
          }
          this.isSessionActive = false;
          this.nativeStarted = false;
          this.cleanupListeners();
          this.activeCallbacks = null;
          callbacks.onStateChange?.("idle");
          if (pending) {
            callbacks.onFinalResult?.(pending);
          }
        })
      );

      pushSub(
        nativeMod.addListener("nomatch", () => {
          if (mySeq !== this.runSeq || this.finalEmitted) return;
          // Preserve already-captured partial speech for the impending `end` event
          if (this.lastTranscript) return;
          this.isSessionActive = false;
          this.nativeStarted = false;
          this.cleanupListeners();
          this.activeCallbacks = null;
          const mapped = mapSpeechErrorToUserHint("no-speech", useOnDevice);
          callbacks.onStateChange?.("idle");
          callbacks.onError?.(mapped.code, mapped.hint);
        })
      );

      pushSub(
        nativeMod.addListener("error", (event) => {
          if (mySeq !== this.runSeq) return;
          const rawCode =
            typeof event?.error === "string" ? event.error : "unknown";
          if (rawCode === "aborted") {
            this.isSessionActive = false;
            this.nativeStarted = false;
            this.cleanupListeners();
            this.activeCallbacks = null;
            callbacks.onStateChange?.("idle");
            return;
          }

          // If the user already spoke words before a silence timeout, rescue them
          if (
            (rawCode === "no-speech" || rawCode === "speech-timeout") &&
            !this.finalEmitted &&
            this.lastTranscript
          ) {
            const rescued = this.lastTranscript;
            this.finalEmitted = true;
            this.isSessionActive = false;
            this.nativeStarted = false;
            this.cleanupListeners();
            this.activeCallbacks = null;
            callbacks.onStateChange?.("idle");
            callbacks.onFinalResult?.(rescued);
            return;
          }

          this.isSessionActive = false;
          this.nativeStarted = false;
          this.cleanupListeners();
          this.activeCallbacks = null;
          const mapped = mapSpeechErrorToUserHint(rawCode, useOnDevice);
          callbacks.onStateChange?.("idle");
          callbacks.onError?.(mapped.code, mapped.hint);
        })
      );

      this.nativeStarted = true;
      nativeMod.start({
        lang,
        interimResults: true,
        continuous: false,
        maxAlternatives: 1,
        requiresOnDeviceRecognition: useOnDevice,
        addsPunctuation: useOnDevice,
        contextualStrings: [...EMERGENCY_CONTEXTUAL_STRINGS],
        androidIntentOptions: {
          EXTRA_PREFER_OFFLINE: true,
        },
        ...(Platform.OS === "android" && useOnDevice && this.onDevicePackage
          ? { androidRecognitionServicePackage: this.onDevicePackage }
          : {}),
      });
    } catch {
      if (mySeq !== this.runSeq) return;
      this.isSessionActive = false;
      this.nativeStarted = false;
      this.cleanupListeners();
      this.activeCallbacks = null;
      const mapped = mapSpeechErrorToUserHint("unknown", useOnDevice);
      callbacks.onStateChange?.("idle");
      callbacks.onError?.(mapped.code, mapped.hint);
    }
  }

  stop(): void {
    if (!this.isSessionActive) return;
    if (!this.nativeStarted) {
      this.abort();
      return;
    }
    this.activeCallbacks?.onStateChange?.("finalizing");
    try {
      this.mod?.ExpoSpeechRecognitionModule?.stop();
    } catch {
      const cb = this.activeCallbacks;
      const pending =
        !this.finalEmitted && this.lastTranscript ? this.lastTranscript : "";
      if (pending) {
        this.finalEmitted = true;
      }
      this.isSessionActive = false;
      this.nativeStarted = false;
      this.cleanupListeners();
      this.activeCallbacks = null;
      cb?.onStateChange?.("idle");
      if (pending) {
        cb?.onFinalResult?.(pending);
      }
    }
  }

  abort(): void {
    this.runSeq++;
    const cb = this.activeCallbacks;
    const wasStarted = this.nativeStarted;
    this.isSessionActive = false;
    this.nativeStarted = false;
    this.lastTranscript = "";
    this.finalEmitted = false;
    this.cleanupListeners();
    this.activeCallbacks = null;
    if (wasStarted) {
      try {
        this.mod?.ExpoSpeechRecognitionModule?.abort();
      } catch {
        // Ignore native abort errors
      }
    }
    cb?.onStateChange?.("idle");
  }

  async prepareOfflineModel(
    lang = "en-US"
  ): Promise<"downloaded" | "opened_settings" | "ready" | "unsupported"> {
    if (Platform.OS !== "android") {
      return "unsupported";
    }
    const nativeMod = this.mod?.ExpoSpeechRecognitionModule;
    if (
      !nativeMod ||
      typeof nativeMod.androidTriggerOfflineModelDownload !== "function"
    ) {
      return "unsupported";
    }

    const currentCaps = await this.probeCapabilities(lang);
    if (currentCaps.onDeviceSupported && currentCaps.offlineModelInstalled) {
      return "ready";
    }
    if (!currentCaps.onDeviceSupported) {
      return "unsupported";
    }

    try {
      const result = await nativeMod.androidTriggerOfflineModelDownload({
        locale: lang,
      });
      const updatedCaps = await this.probeCapabilities(lang);
      if (result?.status === "download_success") {
        return "downloaded";
      }
      if (updatedCaps.offlineModelInstalled) {
        return "ready";
      }
      if (result?.status === "opened_dialog") {
        return "opened_settings";
      }
      return "opened_settings";
    } catch {
      await this.probeCapabilities(lang);
      return "unsupported";
    }
  }

  dispose(): void {
    this.abort();
  }
}

/**
 * Web Browser Speech Recognition adapter using `window.SpeechRecognition` /
 * `window.webkitSpeechRecognition` (Chrome, Edge, Safari).
 */
export class WebSpeechSttAdapter implements SttAdapter {
  private recognition: WebSpeechRecognitionInstance | null = null;
  private activeCallbacks: SttCallbacks | null = null;
  private runSeq = 0;
  private lastTranscript = "";
  private finalEmitted = false;
  private isSessionActive = false;

  private detachRecognition(): WebSpeechRecognitionInstance | null {
    const rec = this.recognition;
    this.recognition = null;
    if (rec) {
      rec.onstart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onnomatch = null;
      rec.onend = null;
    }
    return rec;
  }

  async getCapabilities(): Promise<SttCapabilities> {
    if (getWebSpeechCtor()) {
      return {
        available: true,
        onDeviceSupported: false,
        offlineModelInstalled: false,
        engine: "web-speech",
        label: "Web Speech (Browser)",
      };
    }
    return {
      available: false,
      onDeviceSupported: false,
      offlineModelInstalled: false,
      engine: "unavailable",
      label: "Type below (Browser unsupported)",
    };
  }

  async start(callbacks: SttCallbacks, lang = "en-US"): Promise<void> {
    const Ctor = getWebSpeechCtor();
    if (!Ctor) {
      const mapped = mapSpeechErrorToUserHint("service-not-allowed", false);
      callbacks.onStateChange?.("idle");
      callbacks.onError?.(mapped.code, mapped.hint);
      return;
    }

    const mySeq = ++this.runSeq;
    const prev = this.detachRecognition();
    if (prev) {
      try {
        prev.abort();
      } catch {
        // Ignore stale abort error
      }
    }

    this.activeCallbacks = callbacks;
    this.lastTranscript = "";
    this.finalEmitted = false;
    this.isSessionActive = true;
    callbacks.onStateChange?.("starting");

    try {
      const rec = new Ctor();
      this.recognition = rec;
      rec.lang = lang;
      rec.interimResults = true;
      rec.continuous = false;
      rec.maxAlternatives = 1;

      rec.onstart = () => {
        if (mySeq !== this.runSeq) return;
        callbacks.onStateChange?.("listening");
      };

      rec.onresult = (event) => {
        if (mySeq !== this.runSeq || this.finalEmitted) return;
        const results = event?.results;
        if (!results || results.length === 0) return;

        let combined = "";
        let hasFinal = false;
        for (let i = 0; i < results.length; i++) {
          const segment = results[i];
          const transcript = segment?.[0]?.transcript;
          if (typeof transcript === "string") {
            combined += transcript;
          }
          if (segment?.isFinal) {
            hasFinal = true;
          }
        }

        const normalized = normalizeVoiceTranscript(combined);
        if (normalized) {
          this.lastTranscript = normalized;
          callbacks.onPartialResult?.(normalized);
        }

        if (hasFinal && normalized && !this.finalEmitted) {
          this.finalEmitted = true;
          this.isSessionActive = false;
          this.detachRecognition();
          this.activeCallbacks = null;
          callbacks.onStateChange?.("idle");
          callbacks.onFinalResult?.(normalized);
        }
      };

      rec.onnomatch = () => {
        if (mySeq !== this.runSeq || this.finalEmitted) return;
        if (this.lastTranscript) return;
        this.isSessionActive = false;
        this.detachRecognition();
        this.activeCallbacks = null;
        const mapped = mapSpeechErrorToUserHint("no-speech", false);
        callbacks.onStateChange?.("idle");
        callbacks.onError?.(mapped.code, mapped.hint);
      };

      rec.onerror = (event) => {
        if (mySeq !== this.runSeq) return;
        const rawCode =
          typeof event?.error === "string" ? event.error : "unknown";
        if (rawCode === "aborted") {
          this.isSessionActive = false;
          this.detachRecognition();
          this.activeCallbacks = null;
          callbacks.onStateChange?.("idle");
          return;
        }

        if (
          (rawCode === "no-speech" || rawCode === "speech-timeout") &&
          !this.finalEmitted &&
          this.lastTranscript
        ) {
          const rescued = this.lastTranscript;
          this.finalEmitted = true;
          this.isSessionActive = false;
          this.detachRecognition();
          this.activeCallbacks = null;
          callbacks.onStateChange?.("idle");
          callbacks.onFinalResult?.(rescued);
          return;
        }

        this.isSessionActive = false;
        this.detachRecognition();
        this.activeCallbacks = null;
        const mapped = mapSpeechErrorToUserHint(rawCode, false);
        callbacks.onStateChange?.("idle");
        callbacks.onError?.(mapped.code, mapped.hint);
      };

      rec.onend = () => {
        if (mySeq !== this.runSeq) return;
        const pending =
          !this.finalEmitted && this.lastTranscript ? this.lastTranscript : "";
        if (pending) {
          this.finalEmitted = true;
        }
        this.isSessionActive = false;
        this.detachRecognition();
        this.activeCallbacks = null;
        callbacks.onStateChange?.("idle");
        if (pending) {
          callbacks.onFinalResult?.(pending);
        }
      };

      rec.start();
    } catch {
      if (mySeq !== this.runSeq) return;
      this.isSessionActive = false;
      this.detachRecognition();
      this.activeCallbacks = null;
      const mapped = mapSpeechErrorToUserHint("unknown", false);
      callbacks.onStateChange?.("idle");
      callbacks.onError?.(mapped.code, mapped.hint);
    }
  }

  stop(): void {
    if (!this.isSessionActive) return;
    this.activeCallbacks?.onStateChange?.("finalizing");
    try {
      this.recognition?.stop();
    } catch {
      const cb = this.activeCallbacks;
      const pending =
        !this.finalEmitted && this.lastTranscript ? this.lastTranscript : "";
      if (pending) {
        this.finalEmitted = true;
      }
      this.isSessionActive = false;
      this.detachRecognition();
      this.activeCallbacks = null;
      cb?.onStateChange?.("idle");
      if (pending) {
        cb?.onFinalResult?.(pending);
      }
    }
  }

  abort(): void {
    this.runSeq++;
    const cb = this.activeCallbacks;
    this.isSessionActive = false;
    this.lastTranscript = "";
    this.finalEmitted = false;
    const rec = this.detachRecognition();
    this.activeCallbacks = null;
    if (rec) {
      try {
        rec.abort();
      } catch {
        // Ignore browser abort errors
      }
    }
    cb?.onStateChange?.("idle");
  }

  dispose(): void {
    this.abort();
  }
}

/**
 * Calm keyboard-dictation fallback for Expo Go, unsupported browsers, and Node.
 */
export class KeyboardFallbackSttAdapter implements SttAdapter {
  async getCapabilities(): Promise<SttCapabilities> {
    return {
      available: false,
      onDeviceSupported: false,
      offlineModelInstalled: false,
      engine: "unavailable",
      label:
        Platform.OS === "web"
          ? "Type below (Browser unsupported)"
          : "Keyboard dictation (Expo Go)",
    };
  }

  async start(callbacks: SttCallbacks): Promise<void> {
    callbacks.onStateChange?.("idle");
    callbacks.onError?.("unsupported", "Use your keyboard mic or type below");
  }

  stop(): void {
    // No-op
  }

  abort(): void {
    // No-op
  }

  dispose(): void {
    // No-op
  }
}

/**
 * Selects the best available Speech-to-Text engine automatically:
 *   1. Native Android/iOS APK (`ExpoSpeechSttAdapter`)
 *   2. Web Browser (`WebSpeechSttAdapter` when SpeechRecognition exists)
 *   3. `KeyboardFallbackSttAdapter` (Expo Go, Firefox, Node)
 */
export function createDefaultSttAdapter(): SttAdapter {
  if (Platform.OS === "android" || Platform.OS === "ios") {
    const nativeMod = loadExpoSpeechRecognition();
    if (nativeMod) {
      return new ExpoSpeechSttAdapter(nativeMod);
    }
  }
  if (Platform.OS === "web" && getWebSpeechCtor() !== null) {
    return new WebSpeechSttAdapter();
  }
  return new KeyboardFallbackSttAdapter();
}
