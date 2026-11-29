/**
 * Pure TypeScript voice input helpers for Lantern's offline STT pipeline.
 *
 * Intentionally free of `react-native` and `expo-*` imports so Node 22 CI
 * verification scripts can import and test every helper directly.
 */

export type SttState = "idle" | "starting" | "listening" | "finalizing";

export type SttEngine =
  | "expo-speech-on-device"
  | "expo-speech-os"
  | "web-speech"
  | "unavailable";

export type SttErrorCode =
  | "permission_denied"
  | "no_speech"
  | "offline_unavailable"
  | "unsupported"
  | "unknown";

/**
 * Curated emergency and first-aid biasing strings passed to on-device speech
 * recognizers (Android `EXTRA_BIASING_STRINGS`, iOS `contextualStrings`) to
 * improve accuracy on critical medical and hazard vocabulary.
 */
export const EMERGENCY_CONTEXTUAL_STRINGS: readonly string[] = [
  "CPR",
  "choking",
  "anaphylaxis",
  "EpiPen",
  "naloxone",
  "Narcan",
  "seizure",
  "stroke",
  "tourniquet",
  "hypoglycemia",
  "carbon monoxide",
  "hypothermia",
  "frostbite",
  "heatstroke",
  "overdose",
  "AED",
  "asthma",
  "inhaler",
  "bleeding",
  "concussion",
  "burn",
  "poisoning",
  "drowning",
  "electrocution",
  "fracture",
  "snakebite",
  "gas leak",
  "unconscious",
  "chest pain",
  "allergic reaction",
] as const;

/**
 * Collapses repeated whitespace and trims edges while preserving natural
 * spoken phrasing, casing, and punctuation.
 */
export function normalizeVoiceTranscript(raw: string): string {
  if (typeof raw !== "string") {
    return "";
  }
  return raw.replace(/[\s\u00A0]+/g, " ").trim();
}

function normalizeLocaleTag(locale: string): string {
  return locale.trim().toLowerCase().replace(/_/g, "-");
}

/**
 * Checks whether an English (or specified target language) offline speech pack
 * is present in the device's installed locale list.
 *
 * Matching is case-insensitive and tolerant of hyphen/underscore variants
 * (e.g., `en-US`, `en_US`, `en-GB`, or `en`).
 */
export function isEnglishLocaleInstalled(
  installedLocales: readonly string[],
  targetLang = "en-US"
): boolean {
  if (!Array.isArray(installedLocales) || installedLocales.length === 0) {
    return false;
  }

  const normalizedTarget = normalizeLocaleTag(targetLang || "en-US");
  const targetPrimary = normalizedTarget.split("-")[0];
  if (!targetPrimary) {
    return false;
  }

  for (const entry of installedLocales) {
    if (typeof entry !== "string") continue;
    const normalized = normalizeLocaleTag(entry);
    if (!normalized) continue;
    if (normalized === normalizedTarget) {
      return true;
    }
    const primary = normalized.split("-")[0];
    if (primary === targetPrimary) {
      return true;
    }
  }

  return false;
}

/**
 * Maps native Android/iOS and Web Speech error codes into calm, non-alarmist
 * user guidance aligned with `mobile/DESIGN_LANGUAGE.md` (zero jargon).
 */
export function mapSpeechErrorToUserHint(
  rawCode: string,
  offlineRequired: boolean
): { code: SttErrorCode; hint: string } {
  const normalized =
    typeof rawCode === "string" ? rawCode.trim().toLowerCase() : "";

  switch (normalized) {
    case "not-allowed":
    case "permission-denied":
    case "permission_denied":
      return {
        code: "permission_denied",
        hint: "Microphone is off — type below or enable in Settings",
      };

    case "service-not-allowed":
    case "unsupported":
    case "not-supported":
      return {
        code: "unsupported",
        hint: "Use your keyboard mic or type below",
      };

    case "no-speech":
    case "speech-timeout":
    case "nomatch":
    case "no-match":
      return {
        code: "no_speech",
        hint: "Didn't catch that — tap to speak or type below",
      };

    case "language-not-supported":
      if (offlineRequired) {
        return {
          code: "offline_unavailable",
          hint: "Offline voice pack not installed — type below",
        };
      }
      return {
        code: "unsupported",
        hint: "Voice input isn't available for this language — type below",
      };

    case "network":
    case "network-timeout":
      return {
        code: "offline_unavailable",
        hint: offlineRequired
          ? "Offline voice pack not installed — type below"
          : "Offline voice unavailable — use your keyboard mic or type below",
      };

    case "audio-capture":
      return {
        code: "unknown",
        hint: "Microphone is unavailable right now — type below",
      };

    case "busy":
      return {
        code: "unknown",
        hint: "Voice input is busy — tap again or type below",
      };

    case "aborted":
      return {
        code: "no_speech",
        hint: "Tap to speak",
      };

    default:
      return {
        code: "unknown",
        hint: "Couldn't start voice input — tap to retry or type below",
      };
  }
}
