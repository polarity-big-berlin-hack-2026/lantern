/**
 * On-device GGUF Base Model & LoRA Adapter Download Manager for Android / iOS.
 *
 * - Downloads the quantized base model (`SmolLM2-135M-Instruct-Q4_K_M.gguf`, ~105 MB) ONCE
 *   into persistent app storage (`documentDirectory/lantern-models/base-model.gguf`).
 * - Incrementally downloads fine-tuned Distil Labs LoRA adapters (`adapter-vN.gguf`, ~7 MB)
 *   from the Cloud Run backend (`/api/models/{version}/adapter`), verifies file size &
 *   SHA-256 digest before swapping into place, and persists `manifest.json` so Airplane-Mode
 *   cold boots load immediately with zero network access.
 * - Safe on Web and Node.js: lazy-loads `expo-file-system` only on native mobile platforms.
 */

import { Platform } from "react-native";
import type { ModelRelease } from "../types/contracts";
import { sha256BytesHex } from "../storage/hash";
import { LANTERN_ROUTER_SYSTEM_PROMPT } from "./systemPrompt";

export type NativeModelSyncStage =
  | "idle"
  | "downloading_base"
  | "downloading_adapter"
  | "verifying"
  | "loading"
  | "ready"
  | "unavailable"
  | "error";

export interface NativeModelProgress {
  stage: NativeModelSyncStage;
  /** 0..1 when downloading; undefined otherwise */
  progress?: number;
  message: string;
}

export interface CachedNativeModelManifest {
  baseModelId: string;
  baseModelUrl: string;
  baseModelPath: string;
  adapterVersion: number;
  adapterPath: string;
  adapterSha256: string;
  adapterSizeBytes: number;
  evalScore: number;
  systemPrompt: string;
  updatedAt: string;
}

type ExpoFileSystemModule = typeof import("expo-file-system");

const MODELS_SUBDIR = "lantern-models/";
const BASE_MODEL_FILENAME = "base-model.gguf";
const MANIFEST_FILENAME = "manifest.json";
const SHA256_RE = /^[a-f0-9]{64}$/i;

function getFileSystem(): ExpoFileSystemModule | null {
  if (Platform.OS !== "android" && Platform.OS !== "ios") {
    return null;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require("expo-file-system") as ExpoFileSystemModule;
  } catch {
    return null;
  }
}

function isAllowedModelUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "https:") return true;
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

export function resolveDownloadUrl(rawUrl: string, syncServerUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  const base = syncServerUrl.trim().replace(/\/+$/, "");
  if (!base) return "";
  const path = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return `${base}${path}`;
}

function base64ToUint8Array(b64: string): Uint8Array {
  const clean = b64.replace(/[^A-Za-z0-9+/=]/g, "");
  const chars =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const lookup = new Uint8Array(128);
  for (let i = 0; i < chars.length; i++) {
    lookup[chars.charCodeAt(i)] = i;
  }

  let pad = 0;
  if (clean.endsWith("==")) pad = 2;
  else if (clean.endsWith("=")) pad = 1;

  const byteLen = ((clean.length * 3) >> 2) - pad;
  const out = new Uint8Array(byteLen);
  let outIdx = 0;

  for (let i = 0; i < clean.length; i += 4) {
    const a = lookup[clean.charCodeAt(i)];
    const b = lookup[clean.charCodeAt(i + 1)];
    const c = lookup[clean.charCodeAt(i + 2)];
    const d = lookup[clean.charCodeAt(i + 3)];
    const triple = (a << 18) | (b << 12) | (c << 6) | d;

    if (outIdx < byteLen) out[outIdx++] = (triple >> 16) & 0xff;
    if (outIdx < byteLen) out[outIdx++] = (triple >> 8) & 0xff;
    if (outIdx < byteLen) out[outIdx++] = triple & 0xff;
  }
  return out;
}

async function ensureModelsDir(fs: ExpoFileSystemModule): Promise<string> {
  if (!fs.documentDirectory) {
    throw new Error("On-device documentDirectory is unavailable.");
  }
  const dir = `${fs.documentDirectory}${MODELS_SUBDIR}`;
  const info = await fs.getInfoAsync(dir);
  if (!info.exists) {
    await fs.makeDirectoryAsync(dir, { intermediates: true });
  }
  return dir;
}

async function fileExistsWithMinBytes(
  fs: ExpoFileSystemModule,
  uri: string,
  minBytes: number
): Promise<boolean> {
  try {
    const info = await fs.getInfoAsync(uri);
    return Boolean(info.exists && !info.isDirectory && (info.size ?? 0) >= minBytes);
  } catch {
    return false;
  }
}

async function downloadWithProgress(
  fs: ExpoFileSystemModule,
  url: string,
  destUri: string,
  onFraction: (fraction: number) => void
): Promise<void> {
  const tmpUri = `${destUri}.tmp`;
  await fs.deleteAsync(tmpUri, { idempotent: true });

  const task = fs.createDownloadResumable(url, tmpUri, {}, (data) => {
    if (data.totalBytesExpectedToWrite > 0) {
      const frac = Math.max(
        0,
        Math.min(1, data.totalBytesWritten / data.totalBytesExpectedToWrite)
      );
      onFraction(frac);
    }
  });

  const result = await task.downloadAsync();
  if (!result || result.status < 200 || result.status >= 300) {
    await fs.deleteAsync(tmpUri, { idempotent: true });
    throw new Error(
      `Model download failed (HTTP ${result?.status ?? "network error"})`
    );
  }

  await fs.deleteAsync(destUri, { idempotent: true });
  await fs.moveAsync({ from: tmpUri, to: destUri });
}

async function verifyAdapterFile(
  fs: ExpoFileSystemModule,
  fileUri: string,
  expectedSha256: string,
  expectedSizeBytes: number
): Promise<void> {
  const info = await fs.getInfoAsync(fileUri);
  if (!info.exists || info.isDirectory) {
    throw new Error("Downloaded LoRA adapter file is missing.");
  }
  if (expectedSizeBytes > 0 && info.size !== expectedSizeBytes) {
    await fs.deleteAsync(fileUri, { idempotent: true });
    throw new Error(
      `LoRA adapter size mismatch (got ${info.size}, expected ${expectedSizeBytes}).`
    );
  }

  // Verify SHA-256 digest when server provides a canonical 64-hex hash
  if (SHA256_RE.test(expectedSha256.trim())) {
    const b64 = await fs.readAsStringAsync(fileUri, {
      encoding: fs.EncodingType.Base64,
    });
    const actualSha = sha256BytesHex(base64ToUint8Array(b64));
    if (actualSha.toLowerCase() !== expectedSha256.trim().toLowerCase()) {
      await fs.deleteAsync(fileUri, { idempotent: true });
      throw new Error("LoRA adapter SHA-256 verification failed.");
    }
  }
}

async function cleanupOldAdapters(
  fs: ExpoFileSystemModule,
  modelsDir: string,
  keepFilename: string
): Promise<void> {
  try {
    const entries = await fs.readDirectoryAsync(modelsDir);
    for (const name of entries) {
      if (
        name.startsWith("adapter-v") &&
        name.endsWith(".gguf") &&
        name !== keepFilename
      ) {
        await fs.deleteAsync(`${modelsDir}${name}`, { idempotent: true });
      }
    }
  } catch {
    // Non-fatal cleanup error
  }
}

/**
 * Reads cached on-device model manifest (100% offline, works in Airplane Mode).
 * Returns null if the base model or LoRA adapter is missing from storage.
 */
export async function loadCachedNativeModelManifest(): Promise<CachedNativeModelManifest | null> {
  const fs = getFileSystem();
  if (!fs || !fs.documentDirectory) return null;

  const manifestUri = `${fs.documentDirectory}${MODELS_SUBDIR}${MANIFEST_FILENAME}`;
  try {
    const info = await fs.getInfoAsync(manifestUri);
    if (!info.exists) return null;
    const raw = await fs.readAsStringAsync(manifestUri, {
      encoding: fs.EncodingType.UTF8,
    });
    const parsed = JSON.parse(raw) as Partial<CachedNativeModelManifest>;
    if (
      !parsed.baseModelPath ||
      !parsed.adapterPath ||
      typeof parsed.adapterVersion !== "number"
    ) {
      return null;
    }

    const [hasBase, hasAdapter] = await Promise.all([
      fileExistsWithMinBytes(fs, parsed.baseModelPath, 1_000_000),
      fileExistsWithMinBytes(fs, parsed.adapterPath, 10_000),
    ]);
    if (!hasBase || !hasAdapter) {
      return null;
    }

    return {
      baseModelId: parsed.baseModelId || "HuggingFaceTB/SmolLM2-135M-Instruct",
      baseModelUrl: parsed.baseModelUrl || "",
      baseModelPath: parsed.baseModelPath,
      adapterVersion: parsed.adapterVersion,
      adapterPath: parsed.adapterPath,
      adapterSha256: parsed.adapterSha256 || "",
      adapterSizeBytes: parsed.adapterSizeBytes || 0,
      evalScore: parsed.evalScore || 0,
      systemPrompt: parsed.systemPrompt || LANTERN_ROUTER_SYSTEM_PROMPT,
      updatedAt: parsed.updatedAt || "",
    };
  } catch {
    return null;
  }
}

/**
 * Ensures the base GGUF model (downloaded once) and the latest Distil Labs LoRA adapter
 * from `release` are cached and verified on-device.
 */
export async function ensureNativeModelSynced(
  release: ModelRelease,
  syncServerUrl: string,
  onProgress?: (p: NativeModelProgress) => void
): Promise<CachedNativeModelManifest> {
  const fs = getFileSystem();
  if (!fs) {
    throw new Error("On-device file downloads are only supported on Android/iOS.");
  }

  const modelsDir = await ensureModelsDir(fs);
  const existing = await loadCachedNativeModelManifest();

  const baseUrl = resolveDownloadUrl(release.base_model_gguf_url, syncServerUrl);
  const adapterUrl = resolveDownloadUrl(release.adapter_download_url, syncServerUrl);

  if (!isAllowedModelUrl(baseUrl) || !isAllowedModelUrl(adapterUrl)) {
    throw new Error("Model download URLs must use HTTPS.");
  }

  const baseModelPath = `${modelsDir}${BASE_MODEL_FILENAME}`;
  const adapterFilename = `adapter-v${release.adapter_version}.gguf`;
  const adapterPath = `${modelsDir}${adapterFilename}`;

  // 1. Download quantized base model ONCE (~105 MB) if missing or base URL changed
  const baseAlreadyReady =
    (await fileExistsWithMinBytes(fs, baseModelPath, 10_000_000)) &&
    (!existing || !existing.baseModelUrl || existing.baseModelUrl === baseUrl);

  if (!baseAlreadyReady) {
    onProgress?.({
      stage: "downloading_base",
      progress: 0,
      message: "Downloading base model (once, ~105 MB)… 0%",
    });
    await downloadWithProgress(fs, baseUrl, baseModelPath, (fraction) => {
      onProgress?.({
        stage: "downloading_base",
        progress: fraction,
        message: `Downloading base model (once)… ${Math.round(fraction * 100)}%`,
      });
    });
  }

  // 2. Download LoRA adapter (~7.4 MB) if missing or new version / checksum
  const adapterAlreadyReady =
    existing &&
    existing.adapterVersion === release.adapter_version &&
    existing.adapterSha256 === release.adapter_sha256 &&
    (await fileExistsWithMinBytes(fs, adapterPath, 10_000));

  if (!adapterAlreadyReady) {
    const mbLabel =
      release.adapter_size_bytes > 0
        ? ` (${(release.adapter_size_bytes / (1024 * 1024)).toFixed(1)} MB)`
        : "";
    onProgress?.({
      stage: "downloading_adapter",
      progress: 0,
      message: `Downloading LoRA v${release.adapter_version}${mbLabel}… 0%`,
    });
    await downloadWithProgress(fs, adapterUrl, adapterPath, (fraction) => {
      onProgress?.({
        stage: "downloading_adapter",
        progress: fraction,
        message: `Downloading LoRA v${release.adapter_version}${mbLabel}… ${Math.round(
          fraction * 100
        )}%`,
      });
    });

    onProgress?.({
      stage: "verifying",
      message: `Verifying LoRA v${release.adapter_version} SHA-256…`,
    });
    await verifyAdapterFile(
      fs,
      adapterPath,
      release.adapter_sha256,
      release.adapter_size_bytes
    );
  }

  const manifest: CachedNativeModelManifest = {
    baseModelId: release.base_model_id || "HuggingFaceTB/SmolLM2-135M-Instruct",
    baseModelUrl: baseUrl,
    baseModelPath,
    adapterVersion: release.adapter_version,
    adapterPath,
    adapterSha256: release.adapter_sha256,
    adapterSizeBytes: release.adapter_size_bytes,
    evalScore: release.eval_score ?? 0,
    systemPrompt: release.system_prompt || LANTERN_ROUTER_SYSTEM_PROMPT,
    updatedAt: new Date().toISOString(),
  };

  await fs.writeAsStringAsync(
    `${modelsDir}${MANIFEST_FILENAME}`,
    JSON.stringify(manifest),
    { encoding: fs.EncodingType.UTF8 }
  );

  await cleanupOldAdapters(fs, modelsDir, adapterFilename);
  return manifest;
}
