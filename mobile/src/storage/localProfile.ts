/**
 * On-device local profile & offline telemetry queue.
 * Keeps all personal settings (emergency number, Dark/Light preference, medical notes)
 * and offline triage logs strictly on the phone until optional reconnect sync.
 */

export type ThemePreference = "dark" | "light";

export interface LocalUserProfile {
  emergencyNumber: string;
  theme: ThemePreference;
  medicalNotes: string;
  allergies: string;
  iceContactName: string;
  iceContactPhone: string;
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
const TELEMETRY_KEY = "lantern:telemetry_queue:v1";

export const DEFAULT_LOCAL_PROFILE: LocalUserProfile = {
  emergencyNumber: "112",
  theme: "dark",
  medicalNotes: "",
  allergies: "",
  iceContactName: "",
  iceContactPhone: "",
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
        if (Array.isArray(parsed)) this.telemetryQueue = parsed;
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
