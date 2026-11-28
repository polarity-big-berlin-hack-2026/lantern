/**
 * Core Offline App Logic for Lantern.
 *
 * Responsibilities:
 * 1. Validate raw model JSON strictly against the local card database (never allow hallucinated IDs).
 * 2. Route free-text / voice transcripts to verified EmergencyPlanCards — using the plugged-in
 *    ModelAdapter when available, or deterministic offline keyword/FTS search when running without a model.
 * 3. Trigger a safe, clean Fallback (Quick Select + 112) on invalid JSON or unmatched input.
 * 4. Provide DB-driven Quick Situations directly from the loaded card catalog.
 */

import type { EmergencyPlanCard } from "../types/contracts";
import type { CardStore, SearchHit } from "../storage/cardStore";
import { normalizeText } from "../storage/cardStore";
import type { ModelAdapter } from "./modelAdapter";

function selectTopGroundedCards(
  hits: SearchHit[],
  maxCards: number
): EmergencyPlanCard[] {
  if (hits.length === 0) return [];
  const topScore = hits[0].score;
  return hits
    .slice(0, maxCards)
    .filter((h, idx) => idx === 0 || h.score >= topScore * 0.6)
    .map((h) => h.card);
}

export interface JsonValidationResult {
  valid: boolean;
  reason?:
    | "invalid_json"
    | "invalid_shape"
    | "unknown_card_ids"
    | "empty_result";
  cardIds: string[];
  droppedIds: string[];
}

export interface RouteResult {
  status: "matched" | "fallback";
  source: "model" | "offline_search" | "fallback";
  cards: EmergencyPlanCard[];
  callEmergencyRecommended: boolean;
  fallbackReason?: "empty_input" | "invalid_json" | "no_match";
  latencyMs: number;
  adapterVersion: number;
  rawModelOutput?: string;
}

/**
 * Zero-latency life-threat phrase detector so 112 prominence never waits on an LLM.
 */
const RED_FLAG_PATTERNS: RegExp[] = [
  /\bnot breathing\b/i,
  /\bstopped breathing\b/i,
  /\bunresponsive\b/i,
  /\bgasping\b/i,
  /\bno pulse\b/i,
  /\bchoking\b/i,
  /\bturning blue\b/i,
  /\bblue lips\b/i,
  /\bspurting\b/i,
  /\bgushing\b/i,
  /\bchest pain\b/i,
  /\bheart attack\b/i,
  /\bstroke\b/i,
  /\bface.*droop/i,
  /\bthroat.*tight/i,
  /\bco alarm\b/i,
  /\bcarbon monoxide\b/i,
  /\boverdose\b/i,
  /\bsuicid/i,
  /\bactive shooter\b/i,
  /\bbuilding fire\b/i,
  /\btrapped\b/i,
  /\bdrowning\b/i,
];

export function detectImmediateEmergency(text: string): boolean {
  return RED_FLAG_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * Strips optional markdown code fences (e.g. ```json ... ```) and validates
 * strict RoutingModelOutput shape: { "card_ids": string[] }.
 */
export function parseAndValidateModelOutput(
  rawText: string,
  store: CardStore
): JsonValidationResult {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return {
      valid: false,
      reason: "invalid_json",
      cardIds: [],
      droppedIds: [],
    };
  }

  if (
    !parsed ||
    typeof parsed !== "object" ||
    !Array.isArray((parsed as { card_ids?: unknown }).card_ids)
  ) {
    return {
      valid: false,
      reason: "invalid_shape",
      cardIds: [],
      droppedIds: [],
    };
  }

  const rawIds = (parsed as { card_ids: unknown[] }).card_ids;
  const validIds: string[] = [];
  const droppedIds: string[] = [];
  const seen = new Set<string>();

  for (const item of rawIds) {
    if (typeof item !== "string") {
      droppedIds.push(String(item));
      continue;
    }
    if (seen.has(item)) continue;
    seen.add(item);

    if (store.getCard(item)) {
      validIds.push(item);
    } else {
      droppedIds.push(item);
    }
  }

  if (rawIds.length > 0 && validIds.length === 0) {
    return {
      valid: false,
      reason: "unknown_card_ids",
      cardIds: [],
      droppedIds,
    };
  }

  if (validIds.length === 0) {
    return {
      valid: true,
      reason: "empty_result",
      cardIds: [],
      droppedIds,
    };
  }

  return {
    valid: true,
    cardIds: validIds,
    droppedIds,
  };
}

/**
 * Main offline router called by the Lantern UI when the user submits text or voice.
 */
export async function routeUserMessage(
  message: string,
  store: CardStore,
  model?: ModelAdapter,
  maxCards = 3
): Promise<RouteResult> {
  const start = Date.now();
  const trimmed = message.trim();
  const redFlag = detectImmediateEmergency(trimmed);

  if (!trimmed || !normalizeText(trimmed)) {
    return {
      status: "fallback",
      source: "fallback",
      cards: [],
      callEmergencyRecommended: false,
      fallbackReason: "empty_input",
      latencyMs: Date.now() - start,
      adapterVersion: model?.adapterVersion ?? 0,
    };
  }

  // 1. Try fine-tuned on-device model if plugged in and ready
  if (model && model.isReady()) {
    try {
      const raw = await model.predictRawJson(trimmed);
      const checked = parseAndValidateModelOutput(raw, store);

      if (checked.valid && checked.cardIds.length > 0) {
        const predictedIds = checked.cardIds.slice(0, maxCards);
        const lexicalHits = store.searchCards(trimmed, 5);
        const lexicalScoreById = new Map<string, number>();
        for (const hit of lexicalHits) {
          lexicalScoreById.set(hit.card.card_id, hit.score);
        }

        const topHit = lexicalHits[0];
        const primaryScore = lexicalScoreById.get(predictedIds[0]) ?? 0;
        const anyPredictedHasLexicalSupport = predictedIds.some(
          (id) => (lexicalScoreById.get(id) ?? 0) > 0
        );

        // Hybrid LLM + Lexical grounding:
        // - Override when NONE of the LLM predictions have lexical support AND offline search has a strong match.
        // - Also override when LLM card #1 has zero lexical support AND either another predicted card has lexical support
        //   or offline search found a strong exact-phrase match (score >= 8).
        // - Otherwise let the LLM stand (preserving source: "model" for semantic paraphrases).
        const shouldOverrideWithGrounded =
          Boolean(topHit) &&
          ((!anyPredictedHasLexicalSupport && topHit.score >= 3) ||
            (primaryScore === 0 &&
              (anyPredictedHasLexicalSupport || topHit.score >= 8)));

        if (shouldOverrideWithGrounded) {
          const groundedCards = selectTopGroundedCards(lexicalHits, maxCards);
          return {
            status: "matched",
            source: "offline_search",
            cards: groundedCards,
            callEmergencyRecommended:
              redFlag || groundedCards.some((c) => c.call_emergency_immediately),
            latencyMs: Date.now() - start,
            adapterVersion: model.adapterVersion,
            rawModelOutput: raw,
          };
        }

        const cards = predictedIds
          .map((id) => store.getCard(id))
          .filter((c): c is EmergencyPlanCard => c !== null);

        return {
          status: "matched",
          source: "model",
          cards,
          callEmergencyRecommended:
            redFlag || cards.some((c) => c.call_emergency_immediately),
          latencyMs: Date.now() - start,
          adapterVersion: model.adapterVersion,
          rawModelOutput: raw,
        };
      }

      // Valid JSON with empty card_ids (explicit out-of-domain from model) -> Fallback
      if (checked.valid && checked.reason === "empty_result") {
        return {
          status: "fallback",
          source: "fallback",
          cards: [],
          callEmergencyRecommended: redFlag,
          fallbackReason: "no_match",
          latencyMs: Date.now() - start,
          adapterVersion: model.adapterVersion,
          rawModelOutput: raw,
        };
      }

      // Invalid JSON or hallucinated IDs -> try deterministic offline search before pure fallback
      const rescueHits = store.searchCards(trimmed, maxCards);
      if (rescueHits.length > 0) {
        const cards = selectTopGroundedCards(rescueHits, maxCards);
        return {
          status: "matched",
          source: "offline_search",
          cards,
          callEmergencyRecommended:
            redFlag || cards.some((c) => c.call_emergency_immediately),
          fallbackReason: "invalid_json",
          latencyMs: Date.now() - start,
          adapterVersion: model.adapterVersion,
          rawModelOutput: raw,
        };
      }

      return {
        status: "fallback",
        source: "fallback",
        cards: [],
        callEmergencyRecommended: redFlag,
        fallbackReason: "invalid_json",
        latencyMs: Date.now() - start,
        adapterVersion: model.adapterVersion,
        rawModelOutput: raw,
      };
    } catch {
      // Model runtime error -> fall through cleanly to offline search
    }
  }

  // 2. Model-less offline mode: deterministic keyword/phrase router over local CardStore
  const hits = store.searchCards(trimmed, maxCards);
  if (hits.length > 0) {
    // Keep top hit plus any strong secondary hits (>= 60% of top score)
    const selected = selectTopGroundedCards(hits, maxCards);

    return {
      status: "matched",
      source: "offline_search",
      cards: selected,
      callEmergencyRecommended:
        redFlag || selected.some((c) => c.call_emergency_immediately),
      latencyMs: Date.now() - start,
      adapterVersion: 0,
    };
  }

  // 3. Clean Fallback (Quick Select + 112)
  return {
    status: "fallback",
    source: "fallback",
    cards: [],
    callEmergencyRecommended: redFlag,
    fallbackReason: "no_match",
    latencyMs: Date.now() - start,
    adapterVersion: model?.adapterVersion ?? 0,
  };
}

/**
 * Returns DB-driven Quick Situation cards dynamically from whatever cards
 * are currently loaded in the local CardStore (zero hardcoded card IDs).
 * Picks one top-severity card per category first for broad coverage.
 */
export function getQuickSituations(
  store: CardStore,
  limit = 4
): EmergencyPlanCard[] {
  const all = store.listCards();
  const picked: EmergencyPlanCard[] = [];
  const usedCategories = new Set<string>();
  const usedIds = new Set<string>();

  // Pass 1: highest-severity cards across distinct categories
  for (const card of all) {
    if (picked.length >= limit) return picked;
    if (!usedCategories.has(card.category)) {
      picked.push(card);
      usedCategories.add(card.category);
      usedIds.add(card.card_id);
    }
  }

  // Pass 2: fill any remaining slots if fewer categories than limit
  for (const card of all) {
    if (picked.length >= limit) break;
    if (!usedIds.has(card.card_id)) {
      picked.push(card);
      usedIds.add(card.card_id);
    }
  }

  return picked;
}
