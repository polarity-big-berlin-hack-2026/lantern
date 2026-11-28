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
}

const PROFILE_KEY = "lantern:local_profile:v1";
const TELEMETRY_KEY = "lantern:telemetry_queue:v2";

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
        this.profile = { ...DEFAULT_LOCAL_PROFILE, ...JSON.parse(rawProfile) };
      } catch {
        this.profile = { ...DEFAULT_LOCAL_PROFILE };
      }
    }

    const rawQueue = await this.storage.getItem(TELEMETRY_KEY);
    if (rawQueue) {
      try {
        const parsed = JSON.parse(rawQueue);
        if (Array.isArray(parsed)) {
          this.telemetryQueue = parsed.filter(
            (e): e is QueuedTelemetryEvent =>
              Boolean(
                e &&
                  typeof e.query_sha256 === "string" &&
                  /^[a-f0-9]{64}$/.test(e.query_sha256)
              )
          );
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
    this.profile = { ...this.profile, ...patch };
    await this.storage.setItem(PROFILE_KEY, JSON.stringify(this.profile));
    return this.getProfile();
  }

  async enqueueTelemetry(event: QueuedTelemetryEvent): Promise<void> {
    this.telemetryQueue.push(event);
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
