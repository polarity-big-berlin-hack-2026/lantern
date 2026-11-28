/**
 * Knowledge Pack & Telemetry Sync Client for Lantern.
 *
 * Connects the offline mobile app (OfflineCardStore + LocalProfileStore) to the
 * FastAPI backend (`server/app/main.py` / `contracts/sync.openapi.yaml`):
 *   - GET  /api/sync?cards_version=<sync_revision>&adapter_version=<adapter_version>
 *   - POST /api/telemetry  (strictly anonymized SHA-256 query hashes + X-Client-Key)
 *
 * Strictly optional and non-blocking: when offline or in Airplane Mode, returns
 * a calm `{ ok: false, offline: true }` status without disrupting emergency flows.
 */

import type {
  EmergencyPlanCard,
  ModelRelease,
  SyncResponse,
} from "../types/contracts";
import type { CardStore } from "../storage/cardStore";
import type { LocalProfileStore } from "../storage/localProfile";

export interface SyncOptions {
  baseUrl: string;
  clientApiKey?: string;
  adapterVersion?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface SyncRunResult {
  ok: boolean;
  offline?: boolean;
  cardsUpdated: number;
  cardsDeleted: number;
  latestCardsRevision: number;
  adapterUpdateAvailable: boolean;
  latestModel: ModelRelease | null;
  telemetryFlushed: number;
  message: string;
}

function isValidCardPayload(card: unknown): card is EmergencyPlanCard {
  if (!card || typeof card !== "object") return false;
  const c = card as Partial<EmergencyPlanCard>;
  return Boolean(
    typeof c.card_id === "string" &&
      c.card_id.length > 0 &&
      typeof c.title === "string" &&
      c.decision_tree &&
      typeof c.decision_tree.root_node_id === "string" &&
      c.decision_tree.nodes &&
      c.decision_tree.nodes[c.decision_tree.root_node_id]
  );
}

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

export async function syncKnowledgePack(
  cards: CardStore,
  profile: LocalProfileStore,
  options: SyncOptions
): Promise<SyncRunResult> {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const currentProfile = profile.getProfile();
  const currentRevision = Math.max(
    currentProfile.syncRevision,
    cards.getLatestVersion()
  );
  const adapterVersion = options.adapterVersion ?? 0;

  if (!baseUrl) {
    return {
      ok: false,
      offline: true,
      cardsUpdated: 0,
      cardsDeleted: 0,
      latestCardsRevision: currentRevision,
      adapterUpdateAvailable: false,
      latestModel: null,
      telemetryFlushed: 0,
      message: "No sync server configured — using saved offline pack.",
    };
  }

  const doFetch = options.fetchImpl ?? fetch;
  const controller =
    typeof AbortController !== "undefined" ? new AbortController() : undefined;
  const timeout = setTimeout(
    () => controller?.abort(),
    options.timeoutMs ?? 8000
  );

  try {
    const syncUrl = `${baseUrl}/api/sync?cards_version=${encodeURIComponent(
      String(currentRevision)
    )}&adapter_version=${encodeURIComponent(String(adapterVersion))}`;

    const res = await doFetch(syncUrl, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller?.signal,
    });

    if (!res.ok) {
      return {
        ok: false,
        offline: false,
        cardsUpdated: 0,
        cardsDeleted: 0,
        latestCardsRevision: currentRevision,
        adapterUpdateAvailable: false,
        latestModel: null,
        telemetryFlushed: 0,
        message: `Sync server unavailable (${res.status}) — using saved pack.`,
      };
    }

    const payload = (await res.json()) as SyncResponse;
    const validUpdates = Array.isArray(payload.updated_cards)
      ? payload.updated_cards.filter(isValidCardPayload)
      : [];
    const deletedIds = Array.isArray(payload.deleted_card_ids)
      ? payload.deleted_card_ids.filter((id): id is string => typeof id === "string")
      : [];

    const delta = await cards.applyDeltaSync(
      validUpdates,
      deletedIds,
      typeof payload.latest_cards_version === "number"
        ? payload.latest_cards_version
        : undefined
    );
    const nextRevision = Math.max(
      currentRevision,
      Number(payload.latest_cards_version || 0),
      delta.latestVersion
    );

    await profile.updateProfile({
      syncRevision: nextRevision,
      lastSyncedAt: payload.server_time || new Date().toISOString(),
    });

    // Optional: flush queued anonymized telemetry (SHA-256 hashes only)
    let telemetryFlushed = 0;
    const pending = profile.getPendingTelemetry();
    const clientKey = (
      options.clientApiKey ?? currentProfile.syncClientKey
    ).trim();

    if (pending.length > 0 && clientKey) {
      const batch = pending.slice(0, 100);
      try {
        const telRes = await doFetch(`${baseUrl}/api/telemetry`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Client-Key": clientKey,
          },
          body: JSON.stringify({ events: batch }),
          signal: controller?.signal,
        });
        if (telRes.ok) {
          await profile.clearTelemetry(batch.length);
          telemetryFlushed = batch.length;
        }
      } catch {
        // Keep telemetry queued for next reconnect
      }
    }

    const totalNow = cards.listCards().length;
    const changeSummary =
      delta.applied > 0 || delta.deleted > 0
        ? `Updated ${delta.applied}${delta.deleted ? `, removed ${delta.deleted}` : ""} · ${totalNow} guides saved`
        : `Up to date · ${totalNow} guides saved`;

    return {
      ok: true,
      offline: false,
      cardsUpdated: delta.applied,
      cardsDeleted: delta.deleted,
      latestCardsRevision: nextRevision,
      adapterUpdateAvailable: Boolean(payload.adapter_update_available),
      latestModel: payload.latest_model ?? null,
      telemetryFlushed,
      message: changeSummary,
    };
  } catch {
    return {
      ok: false,
      offline: true,
      cardsUpdated: 0,
      cardsDeleted: 0,
      latestCardsRevision: currentRevision,
      adapterUpdateAvailable: false,
      latestModel: null,
      telemetryFlushed: 0,
      message: "Offline — using saved emergency guides.",
    };
  } finally {
    clearTimeout(timeout);
  }
}
