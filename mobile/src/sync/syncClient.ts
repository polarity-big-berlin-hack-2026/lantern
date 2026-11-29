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
import {
  sanitizeTelemetryEvent,
  type LocalProfileStore,
  type QueuedTelemetryEvent,
} from "../storage/localProfile";
import { hmacSha256Hex, timingSafeEqual } from "../storage/hash";

export interface SyncOptions {
  baseUrl: string;
  clientApiKey?: string;
  /** Optional shared HMAC-SHA256 secret matching server BUNDLE_SIGNING_SECRET. */
  bundleSigningSecret?: string;
  adapterVersion?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface SyncRunResult {
  ok: boolean;
  offline?: boolean;
  signatureVerified?: boolean;
  cardsUpdated: number;
  cardsDeleted: number;
  latestCardsRevision: number;
  adapterUpdateAvailable: boolean;
  latestModel: ModelRelease | null;
  backendHealthStatus: string;
  telemetryFlushed: number;
  message: string;
}

const SIGNATURE_HEADER_RE = /^sha256=[a-f0-9]{64}$/i;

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

function isAllowedSyncUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) return false;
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

export async function syncKnowledgePack(
  cards: CardStore,
  profile: LocalProfileStore,
  options: SyncOptions
): Promise<SyncRunResult> {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const currentProfile = profile.getProfile();
  const profileRev =
    Number.isSafeInteger(currentProfile.syncRevision) &&
    currentProfile.syncRevision >= 0
      ? currentProfile.syncRevision
      : 0;
  const currentRevision = Math.max(profileRev, cards.getLatestVersion());
  const adapterVersion = options.adapterVersion ?? 0;
  const signingSecret = (
    options.bundleSigningSecret ?? currentProfile.bundleSigningSecret ?? ""
  ).trim();

  if (!baseUrl) {
    return {
      ok: false,
      offline: true,
      cardsUpdated: 0,
      cardsDeleted: 0,
      latestCardsRevision: currentRevision,
      adapterUpdateAvailable: false,
      latestModel: null,
      backendHealthStatus: "",
      telemetryFlushed: 0,
      message: "No sync server configured — using saved offline pack.",
    };
  }

  if (!isAllowedSyncUrl(baseUrl)) {
    return {
      ok: false,
      offline: false,
      cardsUpdated: 0,
      cardsDeleted: 0,
      latestCardsRevision: currentRevision,
      adapterUpdateAvailable: false,
      latestModel: null,
      backendHealthStatus: "",
      telemetryFlushed: 0,
      message: "Sync server must use HTTPS — using saved offline pack.",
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

    const [res, modelRes, healthRes] = await Promise.all([
      doFetch(syncUrl, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: controller?.signal,
      }),
      signingSecret
        ? Promise.resolve(null)
        : doFetch(`${baseUrl}/api/models/latest`, {
            method: "GET",
            headers: { Accept: "application/json" },
            signal: controller?.signal,
          }).catch(() => null),
      doFetch(`${baseUrl}/health`, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: controller?.signal,
      }).catch(() => null),
    ]);

    if (!res.ok) {
      return {
        ok: false,
        offline: false,
        cardsUpdated: 0,
        cardsDeleted: 0,
        latestCardsRevision: currentRevision,
        adapterUpdateAvailable: false,
        latestModel: null,
        backendHealthStatus: "",
        telemetryFlushed: 0,
        message: `Sync server unavailable (${res.status}) — using saved pack.`,
      };
    }

    // Read raw response bytes/text when available so X-Lantern-Signature can be
    // verified over the exact payload serialized by the server.
    const rawBody =
      typeof res.text === "function" ? await res.text() : null;
    const sigHeader = res.headers?.get?.("x-lantern-signature")?.trim() ?? "";

    if (sigHeader && !SIGNATURE_HEADER_RE.test(sigHeader)) {
      return {
        ok: false,
        offline: false,
        signatureVerified: false,
        cardsUpdated: 0,
        cardsDeleted: 0,
        latestCardsRevision: currentRevision,
        adapterUpdateAvailable: false,
        latestModel: null,
        backendHealthStatus: "",
        telemetryFlushed: 0,
        message:
          "Sync bundle signature is malformed — keeping saved offline pack.",
      };
    }

    let signatureVerified = false;
    if (signingSecret) {
      if (!sigHeader || rawBody === null) {
        return {
          ok: false,
          offline: false,
          signatureVerified: false,
          cardsUpdated: 0,
          cardsDeleted: 0,
          latestCardsRevision: currentRevision,
          adapterUpdateAvailable: false,
          latestModel: null,
          backendHealthStatus: "",
          telemetryFlushed: 0,
          message:
            "Sync bundle signature missing — keeping saved offline pack.",
        };
      }
      const expectedSig = `sha256=${hmacSha256Hex(signingSecret, rawBody)}`;
      if (!timingSafeEqual(sigHeader.toLowerCase(), expectedSig)) {
        return {
          ok: false,
          offline: false,
          signatureVerified: false,
          cardsUpdated: 0,
          cardsDeleted: 0,
          latestCardsRevision: currentRevision,
          adapterUpdateAvailable: false,
          latestModel: null,
          backendHealthStatus: "",
          telemetryFlushed: 0,
          message:
            "Sync bundle signature verification failed — keeping saved offline pack.",
        };
      }
      signatureVerified = true;
    }

    const payload = (
      rawBody !== null ? JSON.parse(rawBody) : await res.json()
    ) as SyncResponse;
    let latestModel: ModelRelease | null = payload.latest_model ?? null;
    if (!latestModel && !signingSecret && modelRes && modelRes.ok) {
      try {
        latestModel = (await modelRes.json()) as ModelRelease;
      } catch {
        // Ignore malformed model payload
      }
    }

    let backendHealthStatus = "connected";
    if (healthRes && healthRes.ok) {
      try {
        const h = (await healthRes.json()) as {
          status?: string;
          clickhouse?: string;
        };
        backendHealthStatus = h.clickhouse || h.status || "connected";
      } catch {
        // Keep default connected label
      }
    }

    const validUpdates = Array.isArray(payload.updated_cards)
      ? payload.updated_cards.filter(isValidCardPayload)
      : [];
    const deletedIds = Array.isArray(payload.deleted_card_ids)
      ? payload.deleted_card_ids.filter(
          (id): id is string => typeof id === "string" && id.trim().length > 0
        )
      : [];

    const serverLatestRev =
      typeof payload.latest_cards_version === "number" &&
      Number.isSafeInteger(payload.latest_cards_version) &&
      payload.latest_cards_version >= 0
        ? payload.latest_cards_version
        : undefined;

    const delta = await cards.applyDeltaSync(
      validUpdates,
      deletedIds,
      serverLatestRev
    );
    const nextRevision = Math.max(
      currentRevision,
      serverLatestRev ?? 0,
      delta.latestVersion
    );

    await profile.updateProfile({
      syncRevision: nextRevision,
      lastSyncedAt: payload.server_time || new Date().toISOString(),
      backendHealthStatus,
      ...(latestModel
        ? {
            backendModelId: latestModel.base_model_id || "",
            backendAdapterVersion: Number(latestModel.adapter_version || 0),
            backendEvalScore: Number(latestModel.eval_score || 0),
            backendAdapterSizeBytes: Number(latestModel.adapter_size_bytes || 0),
          }
        : {}),
    });

    // Optional: flush queued anonymized telemetry (strictly SHA-256 hashes only)
    let telemetryFlushed = 0;
    const pending = profile.getPendingTelemetry();
    const clientKey = (
      options.clientApiKey ?? currentProfile.syncClientKey
    ).trim();

    if (pending.length > 0 && clientKey) {
      const rawBatch = pending.slice(0, 100);
      const sanitizedBatch = rawBatch
        .map((e) => sanitizeTelemetryEvent(e))
        .filter((e): e is QueuedTelemetryEvent => e !== null);

      if (sanitizedBatch.length > 0) {
        try {
          const telRes = await doFetch(`${baseUrl}/api/telemetry`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Client-Key": clientKey,
            },
            body: JSON.stringify({ events: sanitizedBatch }),
            signal: controller?.signal,
          });
          if (telRes.ok) {
            await profile.clearTelemetry(rawBatch.length);
            telemetryFlushed = sanitizedBatch.length;
          }
        } catch {
          // Keep telemetry queued for next reconnect
        }
      } else {
        // Drop malformed entries that failed SHA-256 anonymization validation
        await profile.clearTelemetry(rawBatch.length);
      }
    }

    const totalNow = cards.listCards().length;
    const baseSummary =
      delta.applied > 0 || delta.deleted > 0
        ? `Updated ${delta.applied}${delta.deleted ? `, removed ${delta.deleted}` : ""} · ${totalNow} guides saved`
        : `Up to date · ${totalNow} guides saved`;
    const adapterAvailable = Boolean(payload.adapter_update_available);
    const modelNote =
      adapterAvailable && latestModel
        ? ` · AI router v${latestModel.adapter_version}${
            latestModel.adapter_size_bytes > 0
              ? ` (${(latestModel.adapter_size_bytes / (1024 * 1024)).toFixed(1)} MB)`
              : ""
          } available`
        : "";

    return {
      ok: true,
      offline: false,
      signatureVerified,
      cardsUpdated: delta.applied,
      cardsDeleted: delta.deleted,
      latestCardsRevision: nextRevision,
      adapterUpdateAvailable: adapterAvailable,
      latestModel,
      backendHealthStatus,
      telemetryFlushed,
      message: `${baseSummary}${modelNote}`,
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
      backendHealthStatus: "offline",
      telemetryFlushed: 0,
      message: "Offline — using saved emergency guides.",
    };
  } finally {
    clearTimeout(timeout);
  }
}
