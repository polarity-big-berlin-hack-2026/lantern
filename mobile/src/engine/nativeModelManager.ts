/**
 * On-device GGUF Base Model & LoRA Adapter Download Manager for Android / iOS.
 *
 * - Downloads the quantized base model (`SmolLM2-135M-Instruct-Q4_K_M.gguf`, ~105 MB) ONCE
 *   into persistent app storage (`documentDirectory/lantern-models/base-model.gguf`).
 * - Incrementally downloads fine-tuned Distil Labs LoRA adapters (`adapter-vN.gguf`, ~7 MB)
 *   from the Cloud Run backend (`/api/models/{version}/adapter`), verifies content-length,
 *   GGUF magic header, and chunked streaming SHA-256 digest before swapping into place,
 *   and persists `manifest.json` with relative filenames so Airplane-Mode cold boots
 *   survive app container relocations with zero network access.
 * - Safe on Web and Node.js: lazy-loads `expo-file-system` only on native mobile platforms.
 */

import { Platform } from "react-native";
import type { ModelRelease } from "../types/contracts";
import { Sha256Hasher, timingSafeEqual } from "../storage/hash";
import {
  base64ToUint8Array,
  isAllowedModelUrl,
  isValidGgufMagic,
  isValidModelRelease,
  resolveDownloadUrl,
  resolveSafeSystemPrompt,
} from "./routerGrammar";

export { resolveDownloadUrl } from "./routerGrammar";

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
  baseModelSha256?: string;
  baseModelFilename?: string;
  baseModelPath: string;
  adapterVersion: number;
  adapterFilename?: string;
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
const MIN_FREE_DISK_BYTES_FOR_BASE = 160 * 1024 * 1024; // 160 MiB
const HASH_CHUNK_BYTES = 256 * 1024; // 262,144 B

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

function isSafeFilename(name: unknown): name is string {
  return (
    typeof name === "string" &&
    name.length > 0 &&
    !name.includes("/") &&
    !name.includes("\\") &&
    !name.includes("..")
  );
}

function isContainedModelPath(modelsDir: string, candidate: string): boolean {
  if (!candidate.startsWith(modelsDir)) return false;
  return isSafeFilename(candidate.slice(modelsDir.length));
}

function parseContentLengthHeader(
  headers?: Record<string, string>
): number | null {
  if (!headers) return null;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === "content-length") {
      const parsed = Number.parseInt(String(value).trim(), 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        return parsed;
      }
    }
  }
  return null;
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
    return Boolean(
      info.exists && !info.isDirectory && (info.size ?? 0) >= minBytes
    );
  } catch {
    return false;
  }
}

async function verifyGgufHeader(
  fs: ExpoFileSystemModule,
  fileUri: string
): Promise<boolean> {
  try {
    const headB64 = await fs.readAsStringAsync(fileUri, {
      encoding: fs.EncodingType.Base64,
      position: 0,
      length: 4,
    });
    const headBytes = base64ToUint8Array(headB64);
    return isValidGgufMagic(headBytes);
  } catch {
    return false;
  }
}

async function computeFileSha256Chunked(
  fs: ExpoFileSystemModule,
  fileUri: string,
  fileSize: number
): Promise<string> {
  const hasher = new Sha256Hasher();
  let position = 0;

  while (position < fileSize) {
    const length = Math.min(HASH_CHUNK_BYTES, fileSize - position);
    const chunkB64 = await fs.readAsStringAsync(fileUri, {
      encoding: fs.EncodingType.Base64,
      position,
      length,
    });
    const chunkBytes = base64ToUint8Array(chunkB64);
    if (chunkBytes.length === 0) {
      break;
    }
    hasher.update(chunkBytes);
    position += chunkBytes.length;

    if (position < fileSize) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  if (position !== fileSize) {
    throw new Error(
      `Unexpected EOF while verifying file (read ${position} of ${fileSize} bytes).`
    );
  }

  return hasher.digestHex();
}

async function cleanupStaleTempFiles(
  fs: ExpoFileSystemModule,
  modelsDir: string
): Promise<void> {
  try {
    const entries = await fs.readDirectoryAsync(modelsDir);
    for (const name of entries) {
      if (name.endsWith(".tmp")) {
        await fs.deleteAsync(`${modelsDir}${name}`, { idempotent: true });
      }
    }
  } catch {
    // Non-fatal cleanup error
  }
}

async function ensureFreeDiskSpaceForBase(
  fs: ExpoFileSystemModule
): Promise<void> {
  if (typeof fs.getFreeDiskStorageAsync !== "function") {
    return;
  }
  let freeBytes: number;
  try {
    freeBytes = await fs.getFreeDiskStorageAsync();
  } catch {
    return;
  }
  if (
    typeof freeBytes === "number" &&
    Number.isFinite(freeBytes) &&
    freeBytes < MIN_FREE_DISK_BYTES_FOR_BASE
  ) {
    const freeMb = Math.max(0, Math.floor(freeBytes / (1024 * 1024)));
    throw new Error(
      `Not enough free storage to download the offline AI model (~112 MB needed, ${freeMb} MB free). Free up space and try again.`
    );
  }
}

async function downloadWithProgress(
  fs: ExpoFileSystemModule,
  url: string,
  destUri: string,
  onFraction: (fraction: number) => void,
  verifyTmpFile?: (tmpUri: string) => Promise<void>
): Promise<void> {
  const tmpUri = `${destUri}.tmp`;
  await fs.deleteAsync(tmpUri, { idempotent: true });

  let expectedBytesFromProgress: number | null = null;
  const task = fs.createDownloadResumable(url, tmpUri, {}, (data) => {
    if (data.totalBytesExpectedToWrite > 0) {
      expectedBytesFromProgress = data.totalBytesExpectedToWrite;
      const frac = Math.max(
        0,
        Math.min(1, data.totalBytesWritten / data.totalBytesExpectedToWrite)
      );
      onFraction(frac);
    }
  });

  let result: import("expo-file-system").FileSystemDownloadResult | undefined;
  try {
    result = await task.downloadAsync();
  } catch (err) {
    await fs.deleteAsync(tmpUri, { idempotent: true });
    throw err;
  }

  if (!result || result.status < 200 || result.status >= 300) {
    await fs.deleteAsync(tmpUri, { idempotent: true });
    throw new Error(
      `Model download failed (HTTP ${result?.status ?? "network error"}).`
    );
  }

  const tmpInfo = await fs.getInfoAsync(tmpUri);
  if (!tmpInfo.exists || tmpInfo.isDirectory || tmpInfo.size < 4) {
    await fs.deleteAsync(tmpUri, { idempotent: true });
    throw new Error("Downloaded model file is incomplete or empty.");
  }

  const expectedBytes =
    parseContentLengthHeader(result.headers) ?? expectedBytesFromProgress;
  if (
    expectedBytes !== null &&
    expectedBytes > 0 &&
    tmpInfo.size !== expectedBytes
  ) {
    await fs.deleteAsync(tmpUri, { idempotent: true });
    throw new Error(
      `Model download was truncated (${tmpInfo.size} of ${expectedBytes} bytes received).`
    );
  }

  const validMagic = await verifyGgufHeader(fs, tmpUri);
  if (!validMagic) {
    await fs.deleteAsync(tmpUri, { idempotent: true });
    throw new Error(
      "Downloaded file is not a valid GGUF model (check Wi-Fi captive portal or server URL)."
    );
  }

  // Verify size & SHA-256 on the temporary file BEFORE replacing any working offline artifact
  if (verifyTmpFile) {
    try {
      await verifyTmpFile(tmpUri);
    } catch (err) {
      await fs.deleteAsync(tmpUri, { idempotent: true });
      throw err;
    }
  }

  await fs.deleteAsync(destUri, { idempotent: true });
  await fs.moveAsync({ from: tmpUri, to: destUri });
}

async function verifyModelFile(
  fs: ExpoFileSystemModule,
  fileUri: string,
  label: string,
  expectedSha256: string,
  expectedSizeBytes?: number,
  requireSha256 = false
): Promise<void> {
  const info = await fs.getInfoAsync(fileUri);
  if (!info.exists || info.isDirectory) {
    throw new Error(`Downloaded ${label} file is missing.`);
  }
  if (
    expectedSizeBytes !== undefined &&
    expectedSizeBytes > 0 &&
    info.size !== expectedSizeBytes
  ) {
    await fs.deleteAsync(fileUri, { idempotent: true });
    throw new Error(
      `${label} size mismatch (got ${info.size}, expected ${expectedSizeBytes}).`
    );
  }

  const validMagic = await verifyGgufHeader(fs, fileUri);
  if (!validMagic) {
    await fs.deleteAsync(fileUri, { idempotent: true });
    throw new Error(`${label} failed GGUF header verification.`);
  }

  // Verify SHA-256 digest via streaming 256 KB chunks; fail closed when requireSha256 is true.
  const trimmedExpected = (expectedSha256 || "").trim().toLowerCase();
  if (!SHA256_RE.test(trimmedExpected)) {
    if (requireSha256) {
      await fs.deleteAsync(fileUri, { idempotent: true });
      throw new Error(`${label} release is missing a valid SHA-256 digest.`);
    }
    return;
  }

  const actualSha = await computeFileSha256Chunked(fs, fileUri, info.size);
  if (!timingSafeEqual(actualSha.toLowerCase(), trimmedExpected)) {
    await fs.deleteAsync(fileUri, { idempotent: true });
    throw new Error(`${label} SHA-256 verification failed.`);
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
 * Deletes the cached on-device model directory (`lantern-models/`) cleanly
 * so users can recover from corrupted weights or free ~112 MB of storage.
 */
export async function clearCachedNativeModel(): Promise<void> {
  const fs = getFileSystem();
  if (!fs || !fs.documentDirectory) return;
  const modelsDir = `${fs.documentDirectory}${MODELS_SUBDIR}`;
  await fs.deleteAsync(modelsDir, { idempotent: true });
}

/**
 * Reads cached on-device model manifest (100% offline, works in Airplane Mode).
 * Reconstructs file paths from relative filenames against `documentDirectory`
 * when present so iOS/Android container relocations never break cold boots.
 * Returns null if the base model or LoRA adapter is missing or invalid.
 */
export async function loadCachedNativeModelManifest(): Promise<CachedNativeModelManifest | null> {
  const fs = getFileSystem();
  if (!fs || !fs.documentDirectory) return null;

  const modelsDir = `${fs.documentDirectory}${MODELS_SUBDIR}`;
  const manifestUri = `${modelsDir}${MANIFEST_FILENAME}`;
  try {
    const info = await fs.getInfoAsync(manifestUri);
    if (!info.exists) return null;
    const raw = await fs.readAsStringAsync(manifestUri, {
      encoding: fs.EncodingType.UTF8,
    });
    const parsed = JSON.parse(raw) as Partial<CachedNativeModelManifest>;

    const baseModelFilename = isSafeFilename(parsed.baseModelFilename)
      ? parsed.baseModelFilename
      : undefined;
    const adapterFilename = isSafeFilename(parsed.adapterFilename)
      ? parsed.adapterFilename
      : undefined;

    const baseModelPath = baseModelFilename
      ? `${modelsDir}${baseModelFilename}`
      : parsed.baseModelPath;
    const adapterPath = adapterFilename
      ? `${modelsDir}${adapterFilename}`
      : parsed.adapterPath;

    if (
      !baseModelPath ||
      !adapterPath ||
      !isContainedModelPath(modelsDir, baseModelPath) ||
      !isContainedModelPath(modelsDir, adapterPath) ||
      typeof parsed.adapterVersion !== "number" ||
      !Number.isSafeInteger(parsed.adapterVersion) ||
      parsed.adapterVersion < 1
    ) {
      return null;
    }

    const [hasBase, hasAdapter, baseMagicOk, adapterMagicOk] =
      await Promise.all([
        fileExistsWithMinBytes(fs, baseModelPath, 1_000_000),
        fileExistsWithMinBytes(fs, adapterPath, 10_000),
        verifyGgufHeader(fs, baseModelPath),
        verifyGgufHeader(fs, adapterPath),
      ]);
    if (!hasBase || !hasAdapter || !baseMagicOk || !adapterMagicOk) {
      return null;
    }

    return {
      baseModelId: parsed.baseModelId || "HuggingFaceTB/SmolLM2-135M-Instruct",
      baseModelUrl: parsed.baseModelUrl || "",
      baseModelSha256: parsed.baseModelSha256 || "",
      baseModelFilename,
      baseModelPath,
      adapterVersion: parsed.adapterVersion,
      adapterFilename,
      adapterPath,
      adapterSha256: parsed.adapterSha256 || "",
      adapterSizeBytes: parsed.adapterSizeBytes || 0,
      evalScore: parsed.evalScore || 0,
      systemPrompt: resolveSafeSystemPrompt(parsed.systemPrompt),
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
  if (!isValidModelRelease(release, syncServerUrl)) {
    throw new Error(
      "No valid published on-device AI release is available from the sync server yet."
    );
  }

  const fs = getFileSystem();
  if (!fs) {
    throw new Error(
      "On-device file downloads are only supported on Android/iOS."
    );
  }

  const baseUrl = resolveDownloadUrl(release.base_model_gguf_url, syncServerUrl);
  const adapterUrl = resolveDownloadUrl(
    release.adapter_download_url,
    syncServerUrl
  );

  if (!isAllowedModelUrl(baseUrl) || !isAllowedModelUrl(adapterUrl)) {
    throw new Error("Model download URLs must use HTTPS.");
  }

  const modelsDir = await ensureModelsDir(fs);
  await cleanupStaleTempFiles(fs, modelsDir);
  const existing = await loadCachedNativeModelManifest();

  const baseModelFilename = BASE_MODEL_FILENAME;
  const baseModelPath = `${modelsDir}${baseModelFilename}`;
  const adapterFilename = `adapter-v${release.adapter_version}.gguf`;
  const adapterPath = `${modelsDir}${adapterFilename}`;

  const releaseBaseSha = (release.base_model_sha256 || "").trim();
  const hasCanonicalBaseSha = SHA256_RE.test(releaseBaseSha);
  const existingBaseSha = (existing?.baseModelSha256 || "").trim();
  const existingBaseShaMatches =
    !hasCanonicalBaseSha ||
    (SHA256_RE.test(existingBaseSha) &&
      existingBaseSha.toLowerCase() === releaseBaseSha.toLowerCase());

  // 1. Download quantized base model ONCE (~105 MB) if missing, corrupted, or changed
  let baseAlreadyReady =
    (await fileExistsWithMinBytes(fs, baseModelPath, 10_000_000)) &&
    (await verifyGgufHeader(fs, baseModelPath)) &&
    (!existing || !existing.baseModelUrl || existing.baseModelUrl === baseUrl);

  // If the server now publishes a canonical base SHA-256 that wasn't recorded in manifest.json yet,
  // verify the cached base file on disk instead of trusting it blindly.
  if (baseAlreadyReady && !existingBaseShaMatches) {
    onProgress?.({
      stage: "verifying",
      message: "Verifying cached base model SHA-256…",
    });
    try {
      await verifyModelFile(
        fs,
        baseModelPath,
        "Base model",
        releaseBaseSha,
        undefined,
        false
      );
    } catch {
      baseAlreadyReady = false;
    }
  }

  if (!baseAlreadyReady) {
    await ensureFreeDiskSpaceForBase(fs);

    onProgress?.({
      stage: "downloading_base",
      progress: 0,
      message: "Downloading base model (once, ~105 MB)… 0%",
    });
    await downloadWithProgress(
      fs,
      baseUrl,
      baseModelPath,
      (fraction) => {
        onProgress?.({
          stage: "downloading_base",
          progress: fraction,
          message: `Downloading base model (once)… ${Math.round(
            fraction * 100
          )}%`,
        });
      },
      async (tmpUri) => {
        if (hasCanonicalBaseSha) {
          onProgress?.({
            stage: "verifying",
            message: "Verifying base model SHA-256…",
          });
        }
        await verifyModelFile(
          fs,
          tmpUri,
          "Base model",
          release.base_model_sha256,
          undefined,
          false
        );
      }
    );
  }

  // 2. Download LoRA adapter (~7.4 MB) if missing or new version / checksum
  const normalizedAdapterSha = (release.adapter_sha256 || "").trim().toLowerCase();
  if (!SHA256_RE.test(normalizedAdapterSha)) {
    throw new Error("LoRA adapter release is missing a valid SHA-256 digest.");
  }

  const adapterAlreadyReady =
    existing &&
    existing.adapterVersion === release.adapter_version &&
    existing.adapterSha256.trim().toLowerCase() === normalizedAdapterSha &&
    (await fileExistsWithMinBytes(fs, adapterPath, 10_000)) &&
    (await verifyGgufHeader(fs, adapterPath));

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
    await downloadWithProgress(
      fs,
      adapterUrl,
      adapterPath,
      (fraction) => {
        onProgress?.({
          stage: "downloading_adapter",
          progress: fraction,
          message: `Downloading LoRA v${
            release.adapter_version
          }${mbLabel}… ${Math.round(fraction * 100)}%`,
        });
      },
      async (tmpUri) => {
        onProgress?.({
          stage: "verifying",
          message: `Verifying LoRA v${release.adapter_version} SHA-256…`,
        });
        await verifyModelFile(
          fs,
          tmpUri,
          "LoRA adapter",
          normalizedAdapterSha,
          release.adapter_size_bytes,
          true
        );
      }
    );
  }

  const manifest: CachedNativeModelManifest = {
    baseModelId: release.base_model_id || "HuggingFaceTB/SmolLM2-135M-Instruct",
    baseModelUrl: baseUrl,
    baseModelSha256: releaseBaseSha,
    baseModelFilename,
    baseModelPath,
    adapterVersion: release.adapter_version,
    adapterFilename,
    adapterPath,
    adapterSha256: (release.adapter_sha256 || "").trim(),
    adapterSizeBytes: release.adapter_size_bytes,
    evalScore: release.eval_score ?? 0,
    systemPrompt: resolveSafeSystemPrompt(release.system_prompt),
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
