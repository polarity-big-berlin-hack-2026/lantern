/**
 * Single entry point for Lantern's 100% offline mobile app backend.
 * Runs completely offline without a model today, syncs Knowledge Pack deltas
 * from `server/` when online, and accepts a hot-swappable ModelAdapter (e.g. llama.rn).
 */

import type { EmergencyPlanCard } from "./types/contracts";
import {
  OfflineCardStore,
  type CardPersistenceAdapter,
} from "./storage/cardStore";
import {
  LocalProfileStore,
  type KeyValueStorage,
} from "./storage/localProfile";
import { sha256Hex } from "./storage/hash";
import { NoModelAdapter, type ModelAdapter } from "./engine/modelAdapter";
import {
  getQuickSituations,
  routeUserMessage,
  type RouteResult,
} from "./engine/appLogic";
import {
  syncKnowledgePack,
  type SyncOptions,
  type SyncRunResult,
} from "./sync/syncClient";

export * from "./types/contracts";
export * from "./types/berlinMap";
export * from "./storage/cardStore";
export * from "./storage/localProfile";
export * from "./storage/hash";
export * from "./engine/modelAdapter";
export * from "./engine/systemPrompt";
export * from "./engine/appLogic";
export * from "./engine/decisionTree";
export * from "./map/berlinMapEngine";
export * from "./map/locationHelper";
export * from "./sync/syncClient";

export interface OfflineBackendOptions {
  seedCards: EmergencyPlanCard[];
  cardPersistence?: CardPersistenceAdapter;
  profileStorage?: KeyValueStorage;
  modelAdapter?: ModelAdapter;
}

export class LanternOfflineBackend {
  readonly cards: OfflineCardStore;
  readonly profile: LocalProfileStore;
  private model: ModelAdapter;

  constructor(options: OfflineBackendOptions) {
    this.cards = new OfflineCardStore(
      options.seedCards,
      options.cardPersistence
    );
    this.profile = new LocalProfileStore(options.profileStorage);
    this.model = options.modelAdapter ?? new NoModelAdapter();
  }

  async init(): Promise<void> {
    await Promise.all([
      this.cards.hydrateFromPersistence(),
      this.profile.hydrate(),
    ]);
    this.cards.setSyncRevision(this.profile.getProfile().syncRevision);
  }

  setModelAdapter(adapter: ModelAdapter): void {
    this.model = adapter;
  }

  getModelAdapter(): ModelAdapter {
    return this.model;
  }

  async handleUserMessage(message: string): Promise<RouteResult> {
    return routeUserMessage(message, this.cards, this.model);
  }

  getQuickSituations(limit = 4): EmergencyPlanCard[] {
    return getQuickSituations(this.cards, limit);
  }

  async syncNow(overrides?: Partial<SyncOptions>): Promise<SyncRunResult> {
    const p = this.profile.getProfile();
    return syncKnowledgePack(this.cards, this.profile, {
      baseUrl: overrides?.baseUrl ?? p.syncServerUrl,
      clientApiKey: overrides?.clientApiKey ?? p.syncClientKey,
      bundleSigningSecret:
        overrides?.bundleSigningSecret ?? p.bundleSigningSecret,
      adapterVersion: overrides?.adapterVersion ?? this.model.adapterVersion,
      timeoutMs: overrides?.timeoutMs,
      fetchImpl: overrides?.fetchImpl,
    });
  }

  async logCardSelection(params: {
    queryText: string;
    predictedCardIds: string[];
    selectedCardId: string;
    latencyMs: number;
  }): Promise<void> {
    await this.profile.enqueueTelemetry({
      query_sha256: sha256Hex(params.queryText.trim()),
      predicted_card_ids: params.predictedCardIds.slice(0, 5),
      selected_card_id: params.selectedCardId,
      adapter_version: this.model.adapterVersion,
      latency_ms: Math.max(0, Math.round(params.latencyMs)),
      created_at: new Date().toISOString(),
    });
  }
}
