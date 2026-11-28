/**
 * Pluggable offline Text-to-Speech adapter for Lantern.
 *
 * Primary target: Gradium Phonon 31M (`gradium-ai/xn-ptts`, Apache 2.0, ~64.5 MB,
 * ~7 ms TTFA, 24 kHz mono PCM) running 100% offline via the Android native module
 * `NativeModules.LanternPhonon` (see `mobile/native-phonon/LanternPhononModule.kt`).
 *
 * Fallback: `expo-speech` (on-device OS TTS) so Listen / Auto-voice work
 * immediately in Expo Go or before the native Phonon APK is compiled.
 */

import { NativeModules } from "react-native";
import * as Speech from "expo-speech";

export interface SpeakCallbacks {
  onDone?: () => void;
  onStopped?: () => void;
  onError?: () => void;
}

export interface TtsAdapter {
  readonly name: string;
  readonly engine: "gradium-phonon" | "expo-speech";
  isReady(): boolean;
  speak(text: string, callbacks?: SpeakCallbacks): void;
  stop(): void;
}

interface NativeLanternPhonon {
  isModelLoaded?: () => Promise<boolean>;
  speak(text: string, lang?: string): Promise<void>;
  stop(): void;
}

/**
 * Gradium Phonon native Android adapter (`ai.gradium.phonon.PhononTTS`).
 * Automatically activates when `NativeModules.LanternPhonon` is linked in the APK.
 */
export class GradiumPhononTtsAdapter implements TtsAdapter {
  readonly name = "Gradium Phonon 31M";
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

/**
 * Selects Gradium Phonon automatically inside a compiled Android APK that bundles
 * `LanternPhononModule`, falling back seamlessly to on-device `expo-speech` in Expo Go.
 */
export function createDefaultTtsAdapter(): TtsAdapter {
  const phonon = new GradiumPhononTtsAdapter();
  if (phonon.isReady()) {
    return phonon;
  }
  return new ExpoSpeechTtsAdapter();
}
