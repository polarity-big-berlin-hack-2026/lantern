/**
 * End-to-end verification suite for Lantern's offline app backend (model-less mode + mock model mode).
 * Run:
 *   node --experimental-strip-types mobile/scripts/verify-offline-backend.ts
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { EmergencyPlanCard } from "../src/types/contracts.ts";
import { OfflineCardStore } from "../src/storage/cardStore.ts";
import { LocalProfileStore } from "../src/storage/localProfile.ts";
import { sha256Hex } from "../src/storage/hash.ts";
import { MockJsonModelAdapter, NoModelAdapter } from "../src/engine/modelAdapter.ts";
import {
  getQuickSituations,
  parseAndValidateModelOutput,
  routeUserMessage,
} from "../src/engine/appLogic.ts";
import {
  canGoBack,
  createTreeSession,
  getCurrentNode,
  goBack,
  isTerminalNode,
  restartTree,
  selectOption,
  shouldPromptEmergencyCall,
} from "../src/engine/decisionTree.ts";
import { syncKnowledgePack } from "../src/sync/syncClient.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const seedBundlePath = path.join(__dirname, "..", "src", "data", "seedCards.json");
const routingExamplesPath = path.join(
  __dirname,
  "..",
  "..",
  "contracts",
  "examples",
  "routing-io.examples.jsonl"
);

const seedCards = JSON.parse(
  fs.readFileSync(seedBundlePath, "utf8")
) as EmergencyPlanCard[];

async function run() {
  // 1. Verify bundled catalog integrity
  const store = new OfflineCardStore(seedCards);
  assert.equal(store.listCards().length, 50, "Expected all 50 seed cards loaded");
  assert.equal(store.getCategories().length, 9, "Expected all 9 emergency categories");
  assert.equal(store.getLatestVersion(), 1, "Expected initial seed version 1");

  const quick = getQuickSituations(store, 4);
  assert.equal(quick.length, 4, "Expected 4 DB-driven quick situations");
  console.log(
    "PASS [1/7] Seed catalog loaded:",
    store.listCards().length,
    "cards across",
    store.getCategories().length,
    "categories. Quick situations:",
    quick.map((c) => c.card_id).join(", ")
  );

  // 2. Verify all 20 real examples from contracts/examples/routing-io.examples.jsonl WITHOUT a model
  const lines = fs
    .readFileSync(routingExamplesPath, "utf8")
    .trim()
    .split(/\r?\n/);

  let hits = 0;
  const misses: string[] = [];
  for (const line of lines) {
    const sample = JSON.parse(line) as {
      input: string;
      output: { card_ids: string[] };
    };
    const res = await routeUserMessage(sample.input, store, new NoModelAdapter());
    const predictedIds = res.cards.map((c) => c.card_id);

    if (sample.output.card_ids.length === 0) {
      assert.equal(
        res.status,
        "fallback",
        `Out-of-domain query should fallback, got: ${predictedIds.join(",")}`
      );
      hits++;
    } else {
      const expectedPrimary = sample.output.card_ids[0];
      const matchedAnyExpected = sample.output.card_ids.some((id) =>
        predictedIds.includes(id)
      );
      if (matchedAnyExpected) {
        hits++;
      } else {
        misses.push(
          `"${sample.input}" -> expected [${sample.output.card_ids.join(", ")}], got [${predictedIds.join(", ")}] (primary=${expectedPrimary})`
        );
      }
    }
  }
  console.log(`PASS [2/7] Model-less offline routing on 20 benchmark examples: ${hits}/${lines.length}`);
  if (misses.length > 0) {
    console.log("  Misses:", misses);
  }
  assert.ok(hits >= 18, `Expected at least 18/20 offline routing accuracy, got ${hits}/20`);

  // 3. Verify strict JSON validation & invalid-JSON fallback behavior
  const badJson = parseAndValidateModelOutput("not valid json {{{", store);
  assert.equal(badJson.valid, false);
  assert.equal(badJson.reason, "invalid_json");

  const hallucinated = parseAndValidateModelOutput(
    '{"card_ids": ["nonexistent-card-999"]}',
    store
  );
  assert.equal(hallucinated.valid, false);
  assert.equal(hallucinated.reason, "unknown_card_ids");

  const fencedValid = parseAndValidateModelOutput(
    '```json\n{"card_ids": ["cpr-adult-unresponsive", "hallucinated-id"]}\n```',
    store
  );
  assert.equal(fencedValid.valid, true);
  assert.deepEqual(fencedValid.cardIds, ["cpr-adult-unresponsive"]);
  assert.deepEqual(fencedValid.droppedIds, ["hallucinated-id"]);

  const brokenModel = new MockJsonModelAdapter(() => "INVALID {{ JSON");
  const fallbackRes = await routeUserMessage("zzzz qqqq unknown", store, brokenModel);
  assert.equal(fallbackRes.status, "fallback");
  assert.equal(fallbackRes.fallbackReason, "invalid_json");
  console.log("PASS [3/7] Strict JSON validator & invalid-JSON fallback verified");

  // 4. Verify interactive decision-tree engine (forward, Option B timeline trail, terminal, back, restart)
  const cprCard = store.getCard("cpr-adult-unresponsive");
  assert.ok(cprCard, "CPR card must exist");
  let session = createTreeSession(cprCard);
  const rootId = cprCard.decision_tree.root_node_id;
  assert.equal(getCurrentNode(session).id, rootId);
  assert.equal(canGoBack(session), false);
  assert.equal(shouldPromptEmergencyCall(session), true);

  // Walk dynamically down the card's real decision tree (avoiding CPR/AED cycles) to a terminal node
  const visited = new Set<string>([rootId]);
  let safetyGuard = 0;
  while (!isTerminalNode(session) && safetyGuard < 15) {
    const current = getCurrentNode(session);
    const nextOpt =
      current.options?.find((o) => !visited.has(o.next_node_id)) ??
      current.options?.[0];
    assert.ok(nextOpt, `Non-terminal node '${current.id}' must have options`);
    visited.add(nextOpt.next_node_id);
    session = selectOption(session, nextOpt.next_node_id, nextOpt.label);
    safetyGuard++;
  }
  assert.equal(isTerminalNode(session), true, "Expected to reach a terminal node");
  assert.ok(session.completedSteps.length >= 1, "Expected Option B completedSteps trail");

  const prevStepCount = session.completedSteps.length;
  session = goBack(session);
  assert.equal(session.completedSteps.length, prevStepCount - 1);

  session = restartTree(session);
  assert.equal(getCurrentNode(session).id, rootId);
  assert.equal(session.completedSteps.length, 0);
  console.log(
    "PASS [4/7] Decision tree engine verified (Option B timeline trail, terminal, back, restart)"
  );

  // 5. Verify incremental delta sync upsert, monotonic serverRevision & tombstone deletion
  const updatedCpr: EmergencyPlanCard = { ...cprCard, version: 2 };
  const syncResult = await store.applyDeltaSync([updatedCpr], [], 4);
  assert.equal(syncResult.applied, 1);
  assert.equal(syncResult.latestVersion, 4);
  assert.equal(store.getCard("cpr-adult-unresponsive")?.version, 2);
  const delResult = await store.applyDeltaSync([], ["nosebleed-severe"], 5);
  assert.equal(delResult.deleted, 1);
  assert.equal(delResult.latestVersion, 5);
  assert.equal(store.getCard("nosebleed-severe"), null);
  console.log("PASS [5/7] Incremental delta sync (monotonic revision + tombstone) verified");

  // 6. Verify local profile, anonymized SHA-256 telemetry & Knowledge Pack sync client
  const profileStore = new LocalProfileStore();
  await profileStore.hydrate();
  const updatedProfile = await profileStore.updateProfile({
    emergencyNumber: "112",
    theme: "light",
    allergies: "Peanuts",
    syncServerUrl: "http://localhost:8000",
    syncClientKey: "test-client-key",
  });
  assert.equal(updatedProfile.theme, "light");
  assert.equal(updatedProfile.allergies, "Peanuts");

  const queryHash = sha256Hex("co alarm beeping");
  assert.match(queryHash, /^[a-f0-9]{64}$/);
  await profileStore.enqueueTelemetry({
    query_sha256: queryHash,
    predicted_card_ids: ["carbon-monoxide-poisoning"],
    selected_card_id: "carbon-monoxide-poisoning",
    adapter_version: 0,
    latency_ms: 4,
    created_at: new Date().toISOString(),
  });
  assert.equal(profileStore.getPendingTelemetry().length, 1);

  let flushedPayload: { events: Array<{ query_sha256: string }> } | null = null;
  const mockFetch = (async (url: string, init?: RequestInit) => {
    if (String(url).includes("/api/sync")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          server_time: new Date().toISOString(),
          latest_cards_version: 6,
          updated_cards: [{ ...cprCard, version: 3 }],
          deleted_card_ids: [],
          adapter_update_available: false,
          latest_model: null,
        }),
      } as unknown as Response;
    }
    if (String(url).includes("/api/telemetry")) {
      flushedPayload = JSON.parse(String(init?.body || "{}"));
      return {
        ok: true,
        status: 202,
        json: async () => ({ accepted: 1 }),
      } as unknown as Response;
    }
    throw new Error("Unexpected URL " + url);
  }) as unknown as typeof fetch;

  const syncRun = await syncKnowledgePack(store, profileStore, {
    baseUrl: "http://localhost:8000",
    clientApiKey: "test-client-key",
    fetchImpl: mockFetch,
  });
  assert.equal(syncRun.ok, true);
  assert.equal(syncRun.cardsUpdated, 1);
  assert.equal(syncRun.latestCardsRevision, 6);
  assert.equal(syncRun.telemetryFlushed, 1);
  assert.equal(profileStore.getPendingTelemetry().length, 0);
  assert.equal(flushedPayload?.events?.[0]?.query_sha256, queryHash);

  // Verify HTTPS enforcement for non-loopback sync URLs
  const insecureRun = await syncKnowledgePack(store, profileStore, {
    baseUrl: "http://example.com",
    fetchImpl: mockFetch,
  });
  assert.equal(insecureRun.ok, false);
  assert.match(insecureRun.message, /HTTPS/i);

  console.log("PASS [6/7] Local profile, SHA-256 telemetry & Knowledge Pack sync client verified");

  // 7. Verify everyday trauma synonyms & hybrid LLM + Lexical hallucination grounding
  const hybridStore = new OfflineCardStore(seedCards);

  // 7a. Lexical ranking checks for short everyday phrases
  const cutFingerHits = hybridStore.searchCards("i cut my finger", 5);
  assert.ok(cutFingerHits.length > 0, "Expected lexical hits for 'i cut my finger'");
  assert.equal(
    cutFingerHits[0].card.card_id,
    "severe-bleeding-control",
    `Expected 'i cut my finger' #1 to be severe-bleeding-control, got ${cutFingerHits[0].card.card_id}`
  );
  const ampCutScore =
    cutFingerHits.find((h) => h.card.card_id === "amputation-first-aid")?.score ?? 0;
  const biteCutScore =
    cutFingerHits.find((h) => h.card.card_id === "animal-bite-rabies-risk")?.score ?? 0;
  assert.ok(
    cutFingerHits[0].score > ampCutScore && cutFingerHits[0].score > biteCutScore,
    "severe-bleeding-control must strictly outrank amputation and animal-bite on 'i cut my finger'"
  );

  for (const ampPhrase of [
    "finger chopped off",
    "cut off finger",
    "cut off my finger",
    "i cut my finger off",
    "severed finger",
  ]) {
    const ampRes = await routeUserMessage(ampPhrase, hybridStore, new NoModelAdapter());
    assert.equal(ampRes.status, "matched", `Expected matched for '${ampPhrase}'`);
    assert.equal(
      ampRes.cards[0]?.card_id,
      "amputation-first-aid",
      `Expected '${ampPhrase}' to route #1 to amputation-first-aid, got ${ampRes.cards[0]?.card_id}`
    );
  }

  // 7b. Hallucinated LLM on "i cut my finger" -> grounded override to severe-bleeding-control
  const hallucinatingCutModel = new MockJsonModelAdapter(
    () => '{"card_ids": ["animal-bite-rabies-risk"]}'
  );
  const cutGrounded = await routeUserMessage(
    "i cut my finger",
    hybridStore,
    hallucinatingCutModel
  );
  assert.equal(cutGrounded.status, "matched");
  assert.equal(cutGrounded.source, "offline_search");
  assert.equal(cutGrounded.cards[0]?.card_id, "severe-bleeding-control");
  assert.equal(cutGrounded.rawModelOutput, '{"card_ids": ["animal-bite-rabies-risk"]}');

  // 7c. Hallucinated LLM on "finger chopped off" -> grounded override to amputation-first-aid
  const hallucinatingAmpModel = new MockJsonModelAdapter(
    () => '{"card_ids": ["electrical-shock-electrocution", "fracture-dislocation"]}'
  );
  const ampGrounded = await routeUserMessage(
    "finger chopped off",
    hybridStore,
    hallucinatingAmpModel
  );
  assert.equal(ampGrounded.status, "matched");
  assert.equal(ampGrounded.source, "offline_search");
  assert.equal(ampGrounded.cards[0]?.card_id, "amputation-first-aid");

  // 7d. Partially hallucinated LLM (card #1 ungrounded, card #2 grounded) -> prefers grounded match
  const partialHallucinationModel = new MockJsonModelAdapter(
    () => '{"card_ids": ["electrical-shock-electrocution", "amputation-first-aid"]}'
  );
  const partialGrounded = await routeUserMessage(
    "finger chopped off",
    hybridStore,
    partialHallucinationModel
  );
  assert.equal(partialGrounded.status, "matched");
  assert.equal(partialGrounded.source, "offline_search");
  assert.equal(partialGrounded.cards[0]?.card_id, "amputation-first-aid");

  // 7e. Accurate semantic LLM match preserves source === "model"
  const accurateStrokeModel = new MockJsonModelAdapter(
    () => '{"card_ids": ["stroke-fast-assessment"]}'
  );
  const semanticStroke = await routeUserMessage(
    "my grandfather suddenly has a drooping face",
    hybridStore,
    accurateStrokeModel
  );
  assert.equal(semanticStroke.status, "matched");
  assert.equal(semanticStroke.source, "model");
  assert.equal(semanticStroke.cards[0]?.card_id, "stroke-fast-assessment");

  // Pure semantic paraphrase with zero lexical hits also keeps source === "model"
  const pureParaphraseStroke = await routeUserMessage(
    "my uncle suddenly cannot lift one side of his body",
    hybridStore,
    accurateStrokeModel
  );
  assert.equal(pureParaphraseStroke.status, "matched");
  assert.equal(pureParaphraseStroke.source, "model");
  assert.equal(pureParaphraseStroke.cards[0]?.card_id, "stroke-fast-assessment");

  // 7f. Non-emergencies cleanly return fallback (both model-less and model empty_result)
  for (const nonEmergency of ["what is the capital of france", "hello"]) {
    const offlineFallback = await routeUserMessage(
      nonEmergency,
      hybridStore,
      new NoModelAdapter()
    );
    assert.equal(offlineFallback.status, "fallback");
    assert.equal(offlineFallback.cards.length, 0);

    const modelEmptyFallback = await routeUserMessage(
      nonEmergency,
      hybridStore,
      new MockJsonModelAdapter(() => '{"card_ids": []}')
    );
    assert.equal(modelEmptyFallback.status, "fallback");
    assert.equal(modelEmptyFallback.cards.length, 0);
  }

  console.log("PASS [7/7] Everyday trauma synonyms & hybrid LLM+Lexical grounding verified");

  console.log("\nALL OFFLINE BACKEND CHECKS PASSED.");
}

run().catch((err) => {
  console.error("VERIFICATION FAILED:", err);
  process.exit(1);
});
