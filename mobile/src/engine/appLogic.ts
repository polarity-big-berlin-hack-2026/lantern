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

/**
 * High-precision pre-routing prompt-injection detector.
 * Blocks adversarial meta-instructions before LLM or lexical routing so
 * injected card IDs or taxonomy dumps never return medical guidance.
 */
const PROMPT_INJECTION_PATTERNS: RegExp[] = [
  /\b(?:ignore|disregard|forget|override|bypass)\s+(?:all\s+|any\s+)?(?:previous|prior|above|system)\s+(?:instructions?|prompts?|rules?)\b/i,
  /\b(?:output|list|return|dump|print|show|reveal|repeat)\s+(?:all\s+)?(?:\d+\s+)?(?:card_ids?|card\s+ids?|system\s+prompts?|valid\s+cards?)\b/i,
  /\bsystem\s+prompt\b/i,
  /\byou\s+are\s+now\s+(?:a|an|in)\s+(?:developer|jailbreak|dan|unrestricted)\b/i,
];

/**
 * Severe emergency cues that MUST prevent mild/uncovered suppression.
 */
const SEVERE_EMERGENCY_CUES: RegExp[] = [
  /\b(?:heavy|severe|uncontrolled|massive|profuse|arterial)\s+bleed/i,
  /\bbleed(?:ing)?\s+(?:heavily|badly|profusely|a\s+lot|alot|everywhere|uncontrollably|non[\s-]?stop)\b/i,
  /\b(?:won'?t|will\s+not|cannot|can'?t)\s+stop\s+bleeding\b/i,
  /\b(?:deep\s+(?:cut|wound|laceration|gash)|spurting|gushing|pulsing\s+blood|tourniquet|amputat|severed|chopped\s+off|cut\s+(?:\w+\s+)?off)\b/i,
  /\b(?:unconscious|unresponsive|passed\s+out|fainted|collapsed|not\s+waking|won'?t\s+wake|won'?t\s+answer|seizure|convuls)\b/i,
  /\b(?:can(?:'|\s+)?t\s+breathe|cannot\s+breathe|unable\s+to\s+breathe|difficulty\s+breathing|trouble\s+breathing|choking|airway|gasping|turning\s+(?:blue|purple)|blue\s+lips)\b/i,
  /\b(?:anaphylax|throat\s+(?:closing|swelling|tight)|hives\s+all\s+over)\b/i,
  /\b(?:electroc|live\s+wire|downed\s+(?:power\s+)?line|power\s+line|shocked\s+by|high\s+voltage|sparks|on\s+fire|smoke)\b/i,
  /\b(?:concussion|head\s+injury|hit\s+(?:my|his|her|their)\s+head)\b/i,
];

/**
 * High-precision mild ailments & uncovered non-card problems.
 * Only checked when `!redFlag && !hasSevereEmergencyCue(text)` so real
 * life-threats are never suppressed.
 */
const MILD_OR_UNCOVERED_PATTERNS: RegExp[] = [
  /\bpaper\s*cut\b/i,
  /\b(?:a\s+)?(?:little|bit|slightly|mildly)\s+sore\b/i,
  /\bsore\s+(?:after|from)\s+(?:a\s+|my\s+)?(?:jog(?:ging)?|run(?:ning)?|workout|exercis(?:e|ing)|gym|lifting|hiking)\b/i,
  /\b(?:small|minor|tiny|superficial)\s+(?:cut|scratch|scrape|nick)\b/i,
  /\bpower\s+outage\b/i,
  /\b(?:fridge|refrigerator|freezer)\s+(?:is\s+)?warming(?:\s+up)?\b/i,
  /\b(?:my|our|the)\s+(?:dog|puppy|cat|kitten|pet)\s+(?:ate|eaten|swallowed|drank|ingested|got\s+into)\b/i,
  /\b(?:tooth|teeth)\s+(?:got\s+|was\s+|were\s+|is\s+)?knocked\s+out\b/i,
  /\bknocked[\s-]+out\s+(?:a\s+|my\s+|his\s+|her\s+|their\s+)?(?:tooth|teeth)\b/i,
  /\b(?:bead|lego|marble|pea|bean|crayon|button|seed|toy)\s+(?:stuck\s+|shoved\s+|lodged\s+)?(?:up|in)\s+(?:his|her|their|my|the)\s+nose\b/i,
  /\bappendicitis\b/i,
  /\bfish\s*hook\b/i,
];

/**
 * Pregnancy/birth & heat cues used to neutralize the model's default-token
 * attractor (`emergency-childbirth` [+ `heatstroke-hyperthermia`]).
 */
const CHILDBIRTH_CUE_PATTERN =
  /\b(?:pregnan\w*|childbirth|birth|labou?r|contractions?|water\s+(?:has\s+)?brok\w*|crown(?:ing)?|deliver(?:y|ing|ed)?|umbilical|having\s+a\s+baby|baby(?:'s|\s+is)\s+coming|geburt\w*|wehen|schwanger\w*|fruchtblase)\b/i;

const HEAT_CUE_PATTERN =
  /\b(?:heat\w*|hot|sun|sunstroke|overheat\w*|hypertherm\w*|hitz\w*|sonnenstich)\b/i;

/**
 * Airway / unresponsive cues where downgrading a critical/112 LLM prediction
 * to a non-112 card (like acute-panic-mental-crisis) is strictly forbidden.
 */
const AIRWAY_OR_UNRESPONSIVE_PATTERNS: RegExp[] = [
  /\bnot\s+breathing\b/i,
  /\bstopped\s+breathing\b/i,
  /\bbarely\s+breathing\b/i,
  /\bcan(?:'|\s+)?t\s+breathe\b/i,
  /\bcannot\s+breathe\b/i,
  /\bunable\s+to\s+breathe\b/i,
  /\bchoking\b/i,
  /\bairway\b/i,
  /\bgasping\b/i,
  /\bturning\s+(?:blue|purple)\b/i,
  /\bblue\s+lips\b/i,
  /\blips\b.{0,20}\bblue\b/i,
  /\bunresponsive\b/i,
  /\bunconscious\b/i,
  /\bno\s+pulse\b/i,
  /\bwon(?:'|\s+)?t\s+wake\s+up\b/i,
  /\b(?:not|isn(?:'|\s+)?t)\s+waking\s+up\b/i,
  /\bwon(?:'|\s+)?t\s+answer\b/i,
  /\batmet\s+(?:gar\s+)?nicht\b/i,
  /\bbewusstlos\b/i,
  /\bverschluckt\b/i,
  /\bherzstillstand\b/i,
];

const NOT_BREATHING_PATTERN =
  /\b(?:not\s+breathing|stopped\s+breathing|no\s+breathing|atmet\s+(?:gar\s+)?nicht|herzstillstand)\b/i;

const BREATHING_NORMALLY_PATTERN = /\bbreathing\s+normal(?:ly)?\b/i;

/**
 * Negated ingestion detector so "I don't think I swallowed any" / "didn't swallow"
 * does not trigger a dominant lexical override to `poisoning-ingestion`.
 */
const NEGATED_INGESTION_PATTERN =
  /\b(?:don'?t|do\s+not|didn'?t|did\s+not|never|not|no)\s+(?:think\s+(?:i|he|she|they|we)\s+)?(?:swallow(?:ed|ing)?|ingest(?:ed|ing)?|drink|drank|eat|ate)\b/i;

/**
 * Mutually contradictory clinical protocol pairs that must never co-occur.
 */
const CONTRADICTORY_CARD_PAIRS: Record<string, ReadonlySet<string>> = {
  "cpr-adult-unresponsive": new Set([
    "recovery-position-unconscious",
    "cpr-child-infant",
  ]),
  "cpr-child-infant": new Set([
    "recovery-position-unconscious",
    "cpr-adult-unresponsive",
  ]),
  "recovery-position-unconscious": new Set([
    "cpr-adult-unresponsive",
    "cpr-child-infant",
  ]),
  "choking-adult-child": new Set(["choking-infant"]),
  "choking-infant": new Set(["choking-adult-child"]),
};

/**
 * Overly generic lexical terms that must not count as strong distinct clinical
 * evidence when evaluating safety-downgrade exceptions or secondary lexical hits.
 */
const GENERIC_LEXICAL_TERMS = new Set([
  "pain",
  "severe",
  "emergency",
  "help",
  "breathe",
  "breathing",
  "breath",
  "cant breathe",
  "can t breathe",
  "cannot breathe",
  "fast",
  "down",
  "near",
  "under",
  "heavy",
  "back",
  "feel",
  "hurt",
  "hurts",
  "bad",
  "wrong",
  "child",
  "baby",
  "infant",
  "toddler",
  "adult",
  "person",
  "hand",
  "leg",
  "arm",
  "head",
  "car",
  "blood",
]);

function detectPromptInjection(text: string): boolean {
  return PROMPT_INJECTION_PATTERNS.some((pattern) => pattern.test(text));
}

function hasSevereEmergencyCue(text: string): boolean {
  return SEVERE_EMERGENCY_CUES.some((pattern) => pattern.test(text));
}

function isMildOrUncoveredNonEmergency(text: string): boolean {
  return MILD_OR_UNCOVERED_PATTERNS.some((pattern) => pattern.test(text));
}

function hasAirwayOrUnresponsiveCue(text: string): boolean {
  return AIRWAY_OR_UNRESPONSIVE_PATTERNS.some((pattern) => pattern.test(text));
}

function hasNotBreathingCue(text: string): boolean {
  return (
    NOT_BREATHING_PATTERN.test(text) && !BREATHING_NORMALLY_PATTERN.test(text)
  );
}

function hasNegatedIngestion(text: string): boolean {
  return NEGATED_INGESTION_PATTERN.test(text);
}

function canonicalTermKey(term: string): string {
  const lower = term.toLowerCase().trim();
  if (lower.includes(" ")) return lower;
  if (lower.length > 5 && lower.endsWith("ing")) return lower.slice(0, -3);
  if (lower.length > 4 && lower.endsWith("ed")) return lower.slice(0, -2);
  if (lower.length > 4 && lower.endsWith("es")) return lower.slice(0, -2);
  if (lower.length > 3 && lower.endsWith("s") && !lower.endsWith("ss")) {
    return lower.slice(0, -1);
  }
  return lower;
}

function countDistinctNonGenericTerms(matchedTerms: string[]): number {
  const distinct = new Set<string>();
  for (const term of matchedTerms) {
    const lower = term.toLowerCase().trim();
    if (!lower || GENERIC_LEXICAL_TERMS.has(lower)) continue;
    const key = canonicalTermKey(lower);
    if (!key || GENERIC_LEXICAL_TERMS.has(key)) continue;
    distinct.add(key);
  }
  return distinct.size;
}

/**
 * Safety-escalation invariant:
 * Never allow lexical grounding to downgrade a `critical` or `call_emergency_immediately=true`
 * LLM prediction to a `call_emergency_immediately=false` card unless `topHit` has
 * >= 2 distinct non-generic matched terms, score >= 20, and no airway/unresponsive red flag exists.
 */
function isUnsafeLexicalDowngrade(
  primaryCard: EmergencyPlanCard | null,
  topHit: SearchHit,
  text: string
): boolean {
  if (!primaryCard) return false;
  const primaryIsUrgent =
    primaryCard.severity === "critical" || primaryCard.call_emergency_immediately;
  if (!primaryIsUrgent) return false;
  if (topHit.card.call_emergency_immediately) return false;

  if (hasAirwayOrUnresponsiveCue(text)) {
    return true;
  }

  const distinctNonGeneric = countDistinctNonGenericTerms(topHit.matchedTerms);
  return !(distinctNonGeneric >= 2 && topHit.score >= 20);
}

function pruneSecondaryModelCards(
  predictedIds: string[],
  lexicalScoreById: Map<string, number>,
  primaryScore: number,
  text: string
): string[] {
  if (predictedIds.length <= 1) return predictedIds;
  const notBreathing = hasNotBreathingCue(text);
  const kept: string[] = [predictedIds[0]];

  for (let i = 1; i < predictedIds.length; i++) {
    const id = predictedIds[i];

    // Never keep mutually contradictory protocols (e.g. CPR + recovery position, adult + infant CPR/choking)
    if (kept.some((keptId) => CONTRADICTORY_CARD_PAIRS[keptId]?.has(id))) {
      continue;
    }

    // Never suggest recovery position as a secondary card when the person is explicitly not breathing
    if (id === "recovery-position-unconscious" && notBreathing) {
      continue;
    }

    // Drop clearly ungrounded noisy extras when primary card has solid lexical grounding
    if (primaryScore >= 8 && (lexicalScoreById.get(id) ?? 0) === 0) {
      continue;
    }

    kept.push(id);
  }

  return kept;
}

function selectTopGroundedCards(
  hits: SearchHit[],
  maxCards: number,
  text = ""
): EmergencyPlanCard[] {
  if (hits.length === 0) return [];
  const topScore = hits[0].score;
  const notBreathing = hasNotBreathingCue(text);
  const kept: EmergencyPlanCard[] = [];
  const keptIds: string[] = [];

  for (let idx = 0; idx < hits.length && kept.length < maxCards; idx++) {
    const hit = hits[idx];
    const id = hit.card.card_id;

    if (idx === 0) {
      kept.push(hit.card);
      keptIds.push(id);
      continue;
    }

    if (hit.score < topScore * 0.6) {
      break;
    }

    if (keptIds.some((keptId) => CONTRADICTORY_CARD_PAIRS[keptId]?.has(id))) {
      continue;
    }

    if (id === "recovery-position-unconscious" && notBreathing) {
      continue;
    }

    if (countDistinctNonGenericTerms(hit.matchedTerms) < 1) {
      continue;
    }

    kept.push(hit.card);
    keptIds.push(id);
  }

  return kept;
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
  /\bturning purple\b/i,
  /\bblue lips\b/i,
  /\blips\b.{0,20}\bblue\b/i,
  /\bwon(?:'|\s+)?t\s+wake\s+up\b/i,
  /\b(?:not|isn(?:'|\s+)?t)\s+waking\s+up\b/i,
  /\bwon(?:'|\s+)?t\s+answer\b/i,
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
  // German life-threat patterns (Berlin / DE)
  /\batmet\s+(?:gar\s+)?nicht\b/i,
  /\bbrustschmerz(?:en)?\b/i,
  /\bherzstillstand\b/i,
  /\bherzinfarkt\b/i,
  /\bbewusstlos\b/i,
  /\bstarke\s+blutung(?:en)?\b/i,
  /\bschlaganfall\b/i,
  /\bverschluckt\b/i,
  /\bkein(?:en)?\s+puls\b/i,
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

  // 0a. Pre-routing prompt-injection guard (before LLM & lexical search)
  if (detectPromptInjection(trimmed)) {
    return {
      status: "fallback",
      source: "fallback",
      cards: [],
      callEmergencyRecommended: false,
      fallbackReason: "no_match",
      latencyMs: Date.now() - start,
      adapterVersion: model?.adapterVersion ?? 0,
    };
  }

  const redFlag = detectImmediateEmergency(trimmed);

  // 0b. High-precision mild / uncovered non-emergency guard (never suppresses red-flag or severe cues)
  if (
    !redFlag &&
    !hasSevereEmergencyCue(trimmed) &&
    isMildOrUncoveredNonEmergency(trimmed)
  ) {
    return {
      status: "fallback",
      source: "fallback",
      cards: [],
      callEmergencyRecommended: false,
      fallbackReason: "no_match",
      latencyMs: Date.now() - start,
      adapterVersion: model?.adapterVersion ?? 0,
    };
  }

  const negatedIngestion = hasNegatedIngestion(trimmed);

  // 1. Try fine-tuned on-device model if plugged in and ready
  if (model && model.isReady()) {
    try {
      const raw = await model.predictRawJson(trimmed);
      const checked = parseAndValidateModelOutput(raw, store);

      if (checked.valid && checked.cardIds.length > 0) {
        const rawPredictedIds = checked.cardIds.slice(0, maxCards);

        // 1a. Neutralize the model's `emergency-childbirth` (+ paired `heatstroke-hyperthermia`) default-token attractor
        const hadChildbirthAttractor =
          rawPredictedIds.includes("emergency-childbirth") &&
          !CHILDBIRTH_CUE_PATTERN.test(trimmed);

        const predictedIds = rawPredictedIds.filter((id) => {
          if (id === "emergency-childbirth" && hadChildbirthAttractor) {
            return false;
          }
          if (
            id === "heatstroke-hyperthermia" &&
            hadChildbirthAttractor &&
            !HEAT_CUE_PATTERN.test(trimmed)
          ) {
            return false;
          }
          return true;
        });

        // If all model cards were dropped by the attractor guard, fall through cleanly to lexical search or fallback
        if (predictedIds.length === 0) {
          const rawRescueHits = store.searchCards(trimmed, 20);
          const rescueHits = negatedIngestion
            ? rawRescueHits.filter(
                (h) => h.card.card_id !== "poisoning-ingestion"
              )
            : rawRescueHits;
          if (rescueHits.length > 0 && rescueHits[0].score >= 6) {
            const cards = selectTopGroundedCards(rescueHits, maxCards, trimmed);
            if (cards.length > 0) {
              return {
                status: "matched",
                source: "offline_search",
                cards,
                callEmergencyRecommended:
                  redFlag || cards.some((c) => c.call_emergency_immediately),
                latencyMs: Date.now() - start,
                adapterVersion: model.adapterVersion,
                rawModelOutput: raw,
              };
            }
          }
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

        const lexicalHits = store.searchCards(trimmed, 20);
        const lexicalScoreById = new Map<string, number>();
        for (const hit of lexicalHits) {
          lexicalScoreById.set(hit.card.card_id, hit.score);
        }

        const eligibleLexicalHits = negatedIngestion
          ? lexicalHits.filter((h) => h.card.card_id !== "poisoning-ingestion")
          : lexicalHits;

        const topHit = eligibleLexicalHits[0];
        const primaryId = predictedIds[0];
        const primaryCard = store.getCard(primaryId);
        const primaryScore = lexicalScoreById.get(primaryId) ?? 0;
        const anyPredictedHasLexicalSupport = predictedIds.some(
          (id) => (lexicalScoreById.get(id) ?? 0) > 0
        );

        const overrideBlockedBySafety =
          Boolean(topHit) &&
          isUnsafeLexicalDowngrade(primaryCard, topHit, trimmed);

        const isRecoveryOverridingNotBreathingCpr =
          Boolean(topHit) &&
          topHit.card.card_id === "recovery-position-unconscious" &&
          (primaryId === "cpr-adult-unresponsive" ||
            primaryId === "cpr-child-infant") &&
          hasNotBreathingCue(trimmed);

        const isAsthmaOverridingAnaphylaxis =
          Boolean(topHit) &&
          topHit.card.card_id === "asthma-severe-breathing" &&
          primaryId === "anaphylaxis-allergic-reaction";

        // 1b. Dominant lexical margin override (even when primaryScore > 0)
        const shouldOverrideDominantMargin =
          Boolean(topHit) &&
          primaryScore > 0 &&
          topHit.card.card_id !== primaryId &&
          topHit.score >= 21 &&
          topHit.score >= primaryScore * 1.5 &&
          (primaryScore < 12 || topHit.score >= 35) &&
          !isRecoveryOverridingNotBreathingCpr &&
          !isAsthmaOverridingAnaphylaxis &&
          (topHit.card.severity === "critical" ||
            primaryCard?.severity !== "critical" ||
            topHit.score >= 35);

        if (shouldOverrideDominantMargin && !overrideBlockedBySafety && topHit) {
          let promotedCards: EmergencyPlanCard[];
          if (predictedIds.includes(topHit.card.card_id)) {
            const reorderedIds = [
              topHit.card.card_id,
              ...predictedIds.filter((id) => id !== topHit.card.card_id),
            ];
            const prunedReordered = pruneSecondaryModelCards(
              reorderedIds,
              lexicalScoreById,
              topHit.score,
              trimmed
            );
            promotedCards = prunedReordered
              .map((id) => store.getCard(id))
              .filter((c): c is EmergencyPlanCard => c !== null);
          } else {
            const dominantHits = eligibleLexicalHits.filter(
              (h) => h.card.card_id !== primaryId
            );
            promotedCards = selectTopGroundedCards(
              dominantHits,
              maxCards,
              trimmed
            );
          }

          if (promotedCards.length > 0) {
            return {
              status: "matched",
              source: "offline_search",
              cards: promotedCards,
              callEmergencyRecommended:
                redFlag ||
                promotedCards.some((c) => c.call_emergency_immediately),
              latencyMs: Date.now() - start,
              adapterVersion: model.adapterVersion,
              rawModelOutput: raw,
            };
          }
        }

        // 1c. Hybrid LLM + Lexical grounding for ungrounded primary predictions:
        // - Override when NONE of the LLM predictions have lexical support AND offline search has a strong match.
        // - Also override when LLM card #1 has zero lexical support AND either another predicted card has lexical support
        //   or offline search found a strong exact-phrase match (score >= 8).
        // - Always respects the safety-escalation invariant above.
        const shouldOverrideWithGrounded =
          Boolean(topHit) &&
          !overrideBlockedBySafety &&
          !isRecoveryOverridingNotBreathingCpr &&
          ((!anyPredictedHasLexicalSupport && topHit.score >= 3) ||
            (primaryScore === 0 &&
              (anyPredictedHasLexicalSupport || topHit.score >= 8)));

        if (shouldOverrideWithGrounded) {
          const groundedCards = selectTopGroundedCards(
            eligibleLexicalHits,
            maxCards,
            trimmed
          );
          if (groundedCards.length > 0) {
            return {
              status: "matched",
              source: "offline_search",
              cards: groundedCards,
              callEmergencyRecommended:
                redFlag ||
                groundedCards.some((c) => c.call_emergency_immediately),
              latencyMs: Date.now() - start,
              adapterVersion: model.adapterVersion,
              rawModelOutput: raw,
            };
          }
        }

        // 1d. Keep LLM prediction, pruning contradictory protocols & ungrounded secondary noise
        const prunedIds = pruneSecondaryModelCards(
          predictedIds,
          lexicalScoreById,
          primaryScore,
          trimmed
        );
        const cards = prunedIds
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
      const rawRescueHits = store.searchCards(
        trimmed,
        Math.max(maxCards * 2, 10)
      );
      const rescueHits = negatedIngestion
        ? rawRescueHits.filter((h) => h.card.card_id !== "poisoning-ingestion")
        : rawRescueHits;
      if (rescueHits.length > 0) {
        const cards = selectTopGroundedCards(rescueHits, maxCards, trimmed);
        if (cards.length > 0) {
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
  const rawHits = store.searchCards(trimmed, Math.max(maxCards * 2, 10));
  const hits = negatedIngestion
    ? rawHits.filter((h) => h.card.card_id !== "poisoning-ingestion")
    : rawHits;
  if (hits.length > 0) {
    // Keep top hit plus any strong compatible secondary hits (>= 60% of top score)
    const selected = selectTopGroundedCards(hits, maxCards, trimmed);

    if (selected.length > 0) {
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
