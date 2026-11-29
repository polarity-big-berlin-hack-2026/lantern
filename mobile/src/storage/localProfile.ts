/**
 * On-device local profile & anonymized offline telemetry queue.
 * Keeps all personal settings (emergency number, Dark/Light preference, medical notes,
 * knowledge-pack sync cursor) strictly on the phone. Telemetry stores ONLY SHA-256
 * query hashes (`query_sha256`), never raw free-text user health narratives.
 */

export type ThemePreference = "dark" | "light";

export interface LocalUserProfile {
  emergencyNumber: string;
  theme: ThemePreference;
  autoSpeakSteps: boolean;
  medicalNotes: string;
  allergies: string;
  iceContactName: string;
  iceContactPhone: string;
  syncServerUrl: string;
  syncClientKey: string;
  bundleSigningSecret: string;
  syncRevision: number;
  lastSyncedAt: string;
  backendHealthStatus: string;
  backendModelId: string;
  backendAdapterVersion: number;
  backendEvalScore: number;
  backendAdapterSizeBytes: number;
}

export interface QueuedTelemetryEvent {
  query_sha256: string;
  predicted_card_ids: string[];
  selected_card_id: string;
  adapter_version: number;
  latency_ms: number;
  created_at: string;
}

export interface KeyValueStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem?(key: string): Promise<void>;
}

const PROFILE_KEY = "lantern:local_profile:v1";
const TELEMETRY_KEY = "lantern:telemetry_queue:v2";
const LEGACY_TELEMETRY_KEY = "lantern:telemetry_queue:v1";
const SHA256_LOWER_RE = /^[a-f0-9]{64}$/;
const CANONICAL_CARD_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ISO_DATETIME_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * Strictly validates and projects a telemetry event onto the 6 allowlisted
 * anonymous schema fields (matching backend `TelemetryEvent` canonical ID,
 * SHA-256 hash, and ISO-8601 timestamp rules) so raw health narratives or
 * unexpected fields can never be stored locally or transmitted to `/api/telemetry`.
 */
export function sanitizeTelemetryEvent(
  raw: unknown
): QueuedTelemetryEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Record<string, unknown>;
  const rawHash =
    typeof candidate.query_sha256 === "string"
      ? candidate.query_sha256.trim().toLowerCase()
      : "";
  if (!SHA256_LOWER_RE.test(rawHash)) return null;

  const selectedCardId =
    typeof candidate.selected_card_id === "string"
      ? candidate.selected_card_id.trim()
      : "";
  if (
    !selectedCardId ||
    selectedCardId.length > 80 ||
    !CANONICAL_CARD_ID_RE.test(selectedCardId)
  ) {
    return null;
  }

  const predictedCardIds = Array.isArray(candidate.predicted_card_ids)
    ? candidate.predicted_card_ids
        .filter(
          (id): id is string =>
            typeof id === "string" &&
            id.trim().length > 0 &&
            id.trim().length <= 80 &&
            CANONICAL_CARD_ID_RE.test(id.trim())
        )
        .map((id) => id.trim())
        .slice(0, 5)
    : [];

  const rawAdapterVersion = Number(candidate.adapter_version);
  const adapterVersion =
    Number.isFinite(rawAdapterVersion) && rawAdapterVersion >= 0
      ? Math.floor(rawAdapterVersion)
      : 0;

  const rawLatency = Number(candidate.latency_ms);
  const latencyMs = Number.isFinite(rawLatency)
    ? Math.max(0, Math.min(600000, Math.round(rawLatency)))
    : 0;

  const rawCreatedAt =
    typeof candidate.created_at === "string" ? candidate.created_at.trim() : "";
  const createdAt =
    rawCreatedAt.length <= 64 && ISO_DATETIME_RE.test(rawCreatedAt)
      ? rawCreatedAt
      : new Date().toISOString();

  return {
    query_sha256: rawHash,
    predicted_card_ids: predictedCardIds,
    selected_card_id: selectedCardId,
    adapter_version: adapterVersion,
    latency_ms: latencyMs,
    created_at: createdAt,
  };
}

export const DEFAULT_SYNC_SERVER_URL =
  "https://lantern-api-373656533660.europe-west3.run.app";

export const DEFAULT_LOCAL_PROFILE: LocalUserProfile = {
  emergencyNumber: "112",
  theme: "dark",
  autoSpeakSteps: false,
  medicalNotes: "",
  allergies: "",
  iceContactName: "",
  iceContactPhone: "",
  syncServerUrl: process.env.EXPO_PUBLIC_API_BASE_URL || DEFAULT_SYNC_SERVER_URL,
  syncClientKey: "",
  bundleSigningSecret: process.env.EXPO_PUBLIC_BUNDLE_SIGNING_SECRET || "",
  syncRevision: 1,
  lastSyncedAt: "",
  backendHealthStatus: "",
  backendModelId: "",
  backendAdapterVersion: 0,
  backendEvalScore: 0,
  backendAdapterSizeBytes: 0,
};

class MemoryKeyValueStorage implements KeyValueStorage {
  private map = new Map<string, string>();
  async getItem(key: string): Promise<string | null> {
    return this.map.get(key) ?? null;
  }
  async setItem(key: string, value: string): Promise<void> {
    this.map.set(key, value);
  }
  async removeItem(key: string): Promise<void> {
    this.map.delete(key);
  }
}

export class LocalProfileStore {
  private storage: KeyValueStorage;
  private profile: LocalUserProfile = { ...DEFAULT_LOCAL_PROFILE };
  private telemetryQueue: QueuedTelemetryEvent[] = [];

  constructor(storage?: KeyValueStorage) {
    this.storage = storage ?? new MemoryKeyValueStorage();
  }

  async hydrate(): Promise<void> {
    const rawProfile = await this.storage.getItem(PROFILE_KEY);
    if (rawProfile) {
      try {
        const merged = { ...DEFAULT_LOCAL_PROFILE, ...JSON.parse(rawProfile) };
        if (
          typeof merged.syncRevision !== "number" ||
          !Number.isSafeInteger(merged.syncRevision) ||
          merged.syncRevision < 0
        ) {
          merged.syncRevision = DEFAULT_LOCAL_PROFILE.syncRevision;
        }
        this.profile = merged;
      } catch {
        this.profile = { ...DEFAULT_LOCAL_PROFILE };
      }
    }

    // Purge any legacy v1 telemetry queue that may predate SHA-256-only anonymization
    try {
      await this.storage.removeItem?.(LEGACY_TELEMETRY_KEY);
    } catch {
      // Ignore cleanup errors on legacy storage adapters
    }

    const rawQueue = await this.storage.getItem(TELEMETRY_KEY);
    if (rawQueue) {
      try {
        const parsed = JSON.parse(rawQueue);
        if (Array.isArray(parsed)) {
          this.telemetryQueue = parsed
            .map((e) => sanitizeTelemetryEvent(e))
            .filter((e): e is QueuedTelemetryEvent => e !== null)
            .slice(-100);
        }
      } catch {
        this.telemetryQueue = [];
      }
    }
  }

  getProfile(): LocalUserProfile {
    return { ...this.profile };
  }

  async updateProfile(
    patch: Partial<LocalUserProfile>
  ): Promise<LocalUserProfile> {
    const next: LocalUserProfile = { ...this.profile, ...patch };
    if (
      typeof next.syncRevision !== "number" ||
      !Number.isSafeInteger(next.syncRevision) ||
      next.syncRevision < 0
    ) {
      next.syncRevision = this.profile.syncRevision;
    }
    this.profile = next;
    await this.storage.setItem(PROFILE_KEY, JSON.stringify(this.profile));
    return this.getProfile();
  }

  async enqueueTelemetry(event: QueuedTelemetryEvent): Promise<void> {
    const sanitized = sanitizeTelemetryEvent(event);
    if (!sanitized) return;
    this.telemetryQueue.push(sanitized);
    // Keep queue bounded on-device to match server batch cap (100)
    if (this.telemetryQueue.length > 100) {
      this.telemetryQueue = this.telemetryQueue.slice(-100);
    }
    await this.storage.setItem(
      TELEMETRY_KEY,
      JSON.stringify(this.telemetryQueue)
    );
  }

  getPendingTelemetry(): QueuedTelemetryEvent[] {
    return [...this.telemetryQueue];
  }

  async clearTelemetry(count: number): Promise<void> {
    this.telemetryQueue = this.telemetryQueue.slice(count);
    await this.storage.setItem(
      TELEMETRY_KEY,
      JSON.stringify(this.telemetryQueue)
    );
  }
}
