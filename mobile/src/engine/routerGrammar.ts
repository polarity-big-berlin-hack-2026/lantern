/**
 * Pure TypeScript native LLM routing grammar, model release validation,
 * GGUF header checks, URI normalization, and zero-regex Base64 decoding.
 *
 * Intentionally free of `react-native` and `expo-*` imports so Node 22 CI
 * (`verify-offline-backend.ts`) can import and test every helper directly.
 */

import type { ModelRelease } from "../types/contracts";
import {
  CANONICAL_CARD_IDS,
  LANTERN_ROUTER_SYSTEM_PROMPT,
} from "./systemPrompt";

const CANONICAL_CARD_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MIN_SAFE_SYSTEM_PROMPT_LEN = 400;

const BASE64_LOOKUP = (() => {
  const table = new Int16Array(128);
  table.fill(-1);
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (let i = 0; i < alphabet.length; i++) {
    table[alphabet.charCodeAt(i)] = i;
  }
  return table;
})();

/**
 * Builds a compact GBNF grammar constraining `llama.cpp` output strictly to:
 *   {"card_ids": []} or {"card_ids": ["<id1>", ...]} (up to 3 catalog IDs).
 *
 * Validates and deduplicates canonical kebab-case card IDs, falling back to
 * `CANONICAL_CARD_IDS` if none are valid.
 */
export function buildLanternRouterGbnf(cardIds: readonly string[]): string {
  const seen = new Set<string>();
  const validIds: string[] = [];

  for (const raw of cardIds) {
    if (typeof raw !== "string") continue;
    const id = raw.trim();
    if (!id || !CANONICAL_CARD_ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    validIds.push(id);
  }

  const effectiveIds: readonly string[] =
    validIds.length > 0 ? validIds : CANONICAL_CARD_IDS;

  const cardAlternatives = effectiveIds
    .map((id) => `"\\"${id}\\""`)
    .join(" | ");

  return [
    'root ::= "{" ws "\\"card_ids\\"" ws ":" ws "[" ws (card (ws "," ws card){0,2})? ws "]" ws "}"',
    `card ::= ${cardAlternatives}`,
    'ws ::= " "?',
  ].join("\n");
}

/**
 * Strips a leading `file://` URI scheme (preserving the leading `/` for
 * `file:///data/...`) and safely decodes percent-encoded characters such as `%20`.
 * Raw POSIX paths without `file://` are returned trimmed as-is.
 */
export function stripFileUriScheme(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!/^file:\/\//i.test(trimmed)) {
    return trimmed;
  }
  const withoutScheme = trimmed.replace(/^file:\/\//i, "");
  try {
    return decodeURIComponent(withoutScheme);
  } catch {
    return withoutScheme;
  }
}

/**
 * Allows HTTPS URLs and local loopback HTTP URLs for Android/iOS dev testing.
 * Rejects non-loopback HTTP, `file://`, and malformed URLs.
 */
export function isAllowedModelUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) return false;
    if (parsed.protocol === "https:") {
      return parsed.hostname.length > 0;
    }
    if (parsed.protocol === "http:") {
      const host = parsed.hostname.toLowerCase();
      return (
        host === "localhost" ||
        host === "127.0.0.1" ||
        host === "10.0.2.2" ||
        host === "[::1]" ||
        host === "::1"
      );
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Resolves a model or adapter download URL against `syncServerUrl` when relative.
 * Absolute URLs (including non-HTTP schemes like `file://`) are preserved so
 * `isAllowedModelUrl` can explicitly accept or reject them.
 */
export function resolveDownloadUrl(
  rawUrl: string,
  syncServerUrl: string
): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    return trimmed;
  }
  const base = syncServerUrl.trim().replace(/\/+$/, "");
  if (!base) return "";
  const path = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return `${base}${path}`;
}

/**
 * Validates that a `ModelRelease` represents a real published adapter release
 * (`adapter_version >= 1`, non-empty URLs, and allowed schemes).
 * Guards against backend fallback responses (`adapter_version: 0`).
 */
export function isValidModelRelease(
  release: ModelRelease | null | undefined,
  syncServerUrl?: string
): boolean {
  if (!release) return false;
  if (
    typeof release.adapter_version !== "number" ||
    !Number.isSafeInteger(release.adapter_version) ||
    release.adapter_version < 1
  ) {
    return false;
  }

  const rawBase =
    typeof release.base_model_gguf_url === "string"
      ? release.base_model_gguf_url.trim()
      : "";
  const rawAdapter =
    typeof release.adapter_download_url === "string"
      ? release.adapter_download_url.trim()
      : "";

  if (!rawBase || !rawAdapter) {
    return false;
  }

  if (syncServerUrl !== undefined) {
    const resolvedBase = resolveDownloadUrl(rawBase, syncServerUrl);
    const resolvedAdapter = resolveDownloadUrl(rawAdapter, syncServerUrl);
    return (
      isAllowedModelUrl(resolvedBase) && isAllowedModelUrl(resolvedAdapter)
    );
  }

  const isRelativeOrAllowed = (candidate: string): boolean => {
    if (candidate.startsWith("/") && !candidate.startsWith("//")) {
      return true;
    }
    return isAllowedModelUrl(candidate);
  };

  return isRelativeOrAllowed(rawBase) && isRelativeOrAllowed(rawAdapter);
}

/**
 * Verifies the 4-byte ASCII `"GGUF"` magic header (`0x47, 0x47, 0x55, 0x46`).
 * Rejects truncated downloads and HTML captive-portal responses.
 */
export function isValidGgufMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x47 &&
    bytes[2] === 0x55 &&
    bytes[3] === 0x46
  );
}

/**
 * Guards against truncated or broken server fallback prompts lacking the
 * canonical `"Valid card_ids:"` catalog block.
 */
export function resolveSafeSystemPrompt(prompt?: string): string {
  if (typeof prompt === "string") {
    const trimmed = prompt.trim();
    if (
      trimmed.length >= MIN_SAFE_SYSTEM_PROMPT_LEN &&
      trimmed.includes("Valid card_ids:")
    ) {
      return trimmed;
    }
  }
  return LANTERN_ROUTER_SYSTEM_PROMPT;
}

/**
 * Fast Base64 decoder that skips whitespace inline without allocating an
 * intermediate regex-cleaned copy of the input string.
 */
export function base64ToUint8Array(b64: string): Uint8Array {
  const len = b64.length;
  if (len === 0) return new Uint8Array(0);

  let validChars = 0;
  for (let i = 0; i < len; i++) {
    const code = b64.charCodeAt(i);
    if (code === 61 /* '=' */) {
      break;
    }
    if (code < 128 && BASE64_LOOKUP[code] !== -1) {
      validChars++;
    }
  }

  const byteLen = Math.floor((validChars * 3) / 4);
  if (byteLen === 0) return new Uint8Array(0);

  const out = new Uint8Array(byteLen);
  let outIdx = 0;
  let acc = 0;
  let bits = 0;

  for (let i = 0; i < len; i++) {
    const code = b64.charCodeAt(i);
    if (code === 61 /* '=' */) {
      break;
    }
    if (code >= 128) continue;
    const val = BASE64_LOOKUP[code];
    if (val === -1) continue;

    acc = (acc << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      if (outIdx < byteLen) {
        out[outIdx++] = (acc >>> bits) & 0xff;
      }
    }
  }

  return out;
}
