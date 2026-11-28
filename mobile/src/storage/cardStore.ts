/**
 * Local offline emergency card store with fast full-text keyword/phrase search.
 *
 * Works 100% offline out of the box using bundled seed cards, and accepts an
 * optional SQLite persistence adapter (e.g. expo-sqlite) so synced card deltas
 * persist across app restarts on Android.
 */

import type {
  EmergencyCategory,
  EmergencyPlanCard,
  EmergencySeverity,
} from "../types/contracts";

export interface CategoryMeta {
  id: EmergencyCategory;
  label: string;
  count: number;
}

export interface SearchHit {
  card: EmergencyPlanCard;
  score: number;
  matchedTerms: string[];
}

export interface CardPersistenceAdapter {
  loadAll(): Promise<EmergencyPlanCard[]>;
  upsertMany(cards: EmergencyPlanCard[]): Promise<void>;
  deleteMany(cardIds: string[]): Promise<void>;
}

export interface CardStore {
  getCard(cardId: string): EmergencyPlanCard | null;
  listCards(): EmergencyPlanCard[];
  listByCategory(category: EmergencyCategory | "all"): EmergencyPlanCard[];
  getCategories(): CategoryMeta[];
  searchCards(query: string, limit?: number): SearchHit[];
  applyDeltaSync(
    updatedCards: EmergencyPlanCard[],
    deletedCardIds?: string[],
    serverSyncRevision?: number
  ): Promise<{ applied: number; deleted: number; latestVersion: number }>;
  getLatestVersion(): number;
}

export const CATEGORY_LABELS: Record<EmergencyCategory, string> = {
  cardiac_respiratory: "Cardiac & Breathing",
  trauma_bleeding: "Trauma & Bleeding",
  medical_acute: "Medical Emergencies",
  environmental_exposure: "Heat & Cold",
  toxicology_bites: "Poison & Bites",
  fire_hazmat_electrical: "Fire, Gas & Electrical",
  natural_disaster: "Natural Disasters",
  water_rescue: "Water Rescue",
  safety_crisis: "Safety & Crisis",
};

const SEVERITY_RANK: Record<EmergencySeverity, number> = {
  critical: 3,
  high: 2,
  moderate: 1,
};

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "been", "being", "but", "by",
  "can", "cant", "could", "did", "do", "does", "for", "from", "get", "got",
  "had", "has", "have", "he", "her", "here", "hes", "him", "his", "how",
  "i", "if", "im", "in", "into", "is", "isnt", "it", "its", "just", "like",
  "me", "my", "no", "not", "now", "of", "off", "on", "one", "only", "or",
  "our", "out", "over", "she", "shes", "so", "some", "someone", "something",
  "that", "the", "their", "them", "there", "they", "this", "to", "too",
  "up", "us", "very", "was", "we", "were", "what", "when", "where", "who",
  "with", "would", "you", "your",
]);

/**
 * Lightweight domain synonym expansion so panicked everyday phrasing
 * ("passed out", "spurting", "can't breathe", "rotten eggs") reliably hits
 * the right offline card even without the fine-tuned LLM loaded.
 */
const SYNONYM_MAP: Record<string, string[]> = {
  // Cardiac & respiratory
  collapsed: ["unresponsive", "cpr", "fainting"],
  gasping: ["cpr", "cardiac", "unresponsive", "not breathing"],
  passed: ["unconscious", "unresponsive", "fainting", "overdose"],
  blue: ["choking", "overdose", "not breathing", "hypoxia"],
  apple: ["choking", "airway"],
  choke: ["choking", "airway"],
  choked: ["choking", "airway"],
  baby: ["infant", "child", "pediatric"],
  toddler: ["child", "infant"],
  wheezing: ["asthma", "anaphylaxis"],
  inhaler: ["asthma"],
  heart: ["heart attack", "chest pain", "cpr"],
  // Trauma & bleeding
  cut: ["bleeding", "laceration", "wound"],
  cuts: ["bleeding", "laceration"],
  knife: ["bleeding", "cut", "wound"],
  sliced: ["bleeding", "cut", "wound"],
  glass: ["bleeding", "cut", "wound"],
  bleed: ["bleeding"],
  bleeding: ["bleeding", "hemorrhage"],
  // Bare "finger" maps to bleeding/cut; amputation is triggered by chopped/severed/detachment phrases
  finger: ["bleeding", "cut"],
  chopped: ["amputation", "severed", "cut off"],
  severed: ["amputation", "cut off"],
  stabbed: ["penetrating", "chest", "bleeding", "stab wound"],
  spurting: ["bleeding", "arterial", "hemorrhage", "tourniquet"],
  gushing: ["bleeding", "arterial", "hemorrhage"],
  saw: ["bleeding", "cut", "amputation"],
  forearm: ["bleeding", "cut", "fracture"],
  burned: ["burns", "thermal", "scald"],
  burnt: ["burns", "thermal", "scald"],
  boiling: ["burns", "scald", "thermal"],
  blistering: ["burns", "thermal"],
  broken: ["fracture", "dislocation"],
  sprained: ["fracture", "dislocation"],
  pinned: ["crush", "trapped"],
  concrete: ["crush", "trapped", "earthquake"],
  beam: ["crush", "trapped"],
  flipped: ["crash", "vehicle", "spinal"],
  highway: ["crash", "vehicle"],
  fuel: ["crash", "fire"],
  neck: ["spinal", "neck"],
  bleach: ["chemical", "eye", "poisoning"],
  splashed: ["chemical", "eye", "burn"],
  // Medical acute
  peanut: ["anaphylaxis", "allergic"],
  peanuts: ["anaphylaxis", "allergic"],
  allergy: ["anaphylaxis", "allergic"],
  allergic: ["anaphylaxis", "allergic"],
  wasp: ["anaphylaxis", "allergic", "sting"],
  bee: ["anaphylaxis", "allergic", "sting"],
  hives: ["anaphylaxis", "allergic"],
  throat: ["anaphylaxis", "choking"],
  drooping: ["stroke", "fast"],
  slurred: ["stroke", "hypothermia"],
  shaking: ["seizure", "electrical", "hypothermia"],
  foaming: ["seizure", "convulsions"],
  fainted: ["fainting", "syncope", "unconscious"],
  dizzy: ["fainting", "shock", "dehydration"],
  swallowed: ["poisoning", "choking"],
  needle: ["opioid", "overdose", "naloxone"],
  pupils: ["opioid", "overdose", "concussion"],
  // Environmental & toxicology
  freezing: ["hypothermia", "frostbite", "cold"],
  shivering: ["hypothermia", "cold"],
  river: ["hypothermia", "drowning", "flood"],
  pool: ["drowning", "water"],
  hot: ["heatstroke", "burns"],
  gibberish: ["heatstroke", "stroke", "hypoglycemia"],
  headaches: ["carbon monoxide", "co"],
  nausea: ["carbon monoxide", "heatstroke", "poisoning"],
  beeping: ["carbon monoxide", "co alarm"],
  eggs: ["gas leak", "natural gas", "propane"],
  rotten: ["gas leak", "natural gas"],
  hissing: ["gas leak", "propane"],
  furnace: ["gas leak", "carbon monoxide"],
  bitten: ["bite", "animal", "snakebite"],
  bit: ["bite", "animal", "snakebite"],
  dog: ["animal bite", "rabies"],
  rattlesnake: ["snakebite", "venomous"],
  puncture: ["snakebite", "bite", "wound"],
  cable: ["electrical", "electrocution", "shock"],
  wire: ["electrical", "electrocution"],
  shelves: ["earthquake", "shaking"],
};

/**
 * Multi-word emergency intent patterns where stop words (like "off") carry
 * critical medical meaning ("cut off my finger" / "i cut my finger off" vs "i cut my finger").
 */
const PHRASE_INTENT_RULES: Array<{
  pattern: RegExp;
  targetKeywords: string[];
  bonus: number;
  label: string;
}> = [
  {
    pattern:
      /\b(?:cut|chop(?:ped)?|slic(?:ed|ing)?|saw(?:ed)?|rip(?:ped)?|tor(?:e|n)|sever(?:ed|ing)?)\b(?:\s+\w+){0,3}\s+\boff\b|\b(?:finger|thumb|toe|hand|foot|arm|leg|limb)\b(?:\s+\w+){0,2}\s+\b(?:chopped|cut|sliced|ripped|torn|sawed|came)\s+off\b/,
    targetKeywords: ["amputation", "cut off", "cut off finger", "severed limb"],
    bonus: 16,
    label: "detachment",
  },
];

function hasWholePhrase(paddedNormQuery: string, phrase: string): boolean {
  return paddedNormQuery.includes(` ${phrase} `);
}

interface IndexedCard {
  card: EmergencyPlanCard;
  normalizedTitle: string;
  normalizedSummary: string;
  normalizedKeywords: string[];
  normalizedKeywordSet: Set<string>;
  titleTokens: Set<string>;
  keywordTokens: Set<string>;
  summaryTokens: Set<string>;
}

export function normalizeText(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stemToken(token: string): string {
  if (token.length <= 3) return token;
  if (token.endsWith("ing") && token.length > 5) return token.slice(0, -3);
  if (token.endsWith("ed") && token.length > 4) return token.slice(0, -2);
  if (token.endsWith("es") && token.length > 4) return token.slice(0, -2);
  if (token.endsWith("s") && !token.endsWith("ss") && token.length > 3) {
    return token.slice(0, -1);
  }
  return token;
}

function tokenize(input: string): string[] {
  const norm = normalizeText(input);
  if (!norm) return [];
  return norm
    .split(" ")
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

function indexCard(card: EmergencyPlanCard): IndexedCard {
  const normalizedTitle = normalizeText(card.title);
  const normalizedSummary = normalizeText(card.summary);
  const normalizedKeywords = card.keywords.map(normalizeText).filter(Boolean);

  const titleTokens = new Set(tokenize(card.title).map(stemToken));
  const summaryTokens = new Set(tokenize(card.summary).map(stemToken));
  const keywordTokens = new Set(
    card.keywords.flatMap((k) => tokenize(k)).map(stemToken)
  );

  return {
    card,
    normalizedTitle,
    normalizedSummary,
    normalizedKeywords,
    normalizedKeywordSet: new Set(normalizedKeywords),
    titleTokens,
    keywordTokens,
    summaryTokens,
  };
}

export class OfflineCardStore implements CardStore {
  private cardsById = new Map<string, IndexedCard>();
  private persistence?: CardPersistenceAdapter;
  private syncRevision = 0;

  constructor(
    initialCards: EmergencyPlanCard[] = [],
    persistence?: CardPersistenceAdapter,
    initialSyncRevision?: number
  ) {
    this.persistence = persistence;
    let maxCardVersion = 0;
    for (const card of initialCards) {
      this.cardsById.set(card.card_id, indexCard(card));
      if (card.version > maxCardVersion) maxCardVersion = card.version;
    }
    this.syncRevision = initialSyncRevision ?? maxCardVersion;
  }

  /**
   * Hydrates cards from persistent storage (e.g. SQLite) if newer than bundled seeds.
   */
  async hydrateFromPersistence(): Promise<void> {
    if (!this.persistence) return;
    const saved = await this.persistence.loadAll();
    for (const card of saved) {
      const existing = this.cardsById.get(card.card_id);
      if (!existing || card.version >= existing.card.version) {
        this.cardsById.set(card.card_id, indexCard(card));
      }
    }
  }

  getCard(cardId: string): EmergencyPlanCard | null {
    return this.cardsById.get(cardId)?.card ?? null;
  }

  listCards(): EmergencyPlanCard[] {
    return Array.from(this.cardsById.values())
      .map((entry) => entry.card)
      .sort((a, b) => {
        const sevDiff = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
        if (sevDiff !== 0) return sevDiff;
        return a.title.localeCompare(b.title);
      });
  }

  listByCategory(category: EmergencyCategory | "all"): EmergencyPlanCard[] {
    const all = this.listCards();
    if (category === "all") return all;
    return all.filter((c) => c.category === category);
  }

  getCategories(): CategoryMeta[] {
    const counts = new Map<EmergencyCategory, number>();
    for (const { card } of this.cardsById.values()) {
      counts.set(card.category, (counts.get(card.category) ?? 0) + 1);
    }

    return (Object.keys(CATEGORY_LABELS) as EmergencyCategory[])
      .filter((cat) => (counts.get(cat) ?? 0) > 0)
      .map((cat) => ({
        id: cat,
        label: CATEGORY_LABELS[cat],
        count: counts.get(cat) ?? 0,
      }));
  }

  /**
   * Deterministic offline search over keywords, title, summary, and emergency synonyms.
   * Returns only hits above a minimum relevance threshold so non-emergency queries
   * cleanly trigger Fallback instead of showing wrong medical instructions.
   */
  searchCards(query: string, limit = 5): SearchHit[] {
    const normQuery = normalizeText(query);
    const rawTokens = tokenize(query);
    if (!normQuery || rawTokens.length === 0) return [];

    const paddedQuery = ` ${normQuery} `;
    const directStems = new Set(rawTokens.map(stemToken));

    // Pre-expand per-token synonyms so one query word with multiple synonyms
    // cannot stack unbounded bonus points and overwhelm direct matches.
    const tokenSynonymGroups: Array<{
      sourceToken: string;
      entries: Array<{ normPhrase: string; stems: string[] }>;
    }> = [];
    const seenSourceTokens = new Set<string>();

    for (const token of rawTokens) {
      const stem = stemToken(token);
      const lookupKey = SYNONYM_MAP[token]
        ? token
        : SYNONYM_MAP[stem]
        ? stem
        : null;
      if (!lookupKey || seenSourceTokens.has(lookupKey)) continue;
      seenSourceTokens.add(lookupKey);

      const syns = SYNONYM_MAP[lookupKey];
      tokenSynonymGroups.push({
        sourceToken: lookupKey,
        entries: syns.map((s) => ({
          normPhrase: normalizeText(s),
          stems: tokenize(s).map(stemToken),
        })),
      });
    }

    const activeIntentRules = PHRASE_INTENT_RULES.filter((rule) =>
      rule.pattern.test(normQuery)
    );

    const hits: SearchHit[] = [];

    for (const entry of this.cardsById.values()) {
      let score = 0;
      const matchedTerms = new Set<string>();
      const matchedDirectKeywords = new Set<string>();

      // 1. Direct whole-word/phrase matches against card keywords (strongest signal)
      for (const kw of entry.normalizedKeywords) {
        if (kw.length >= 3 && hasWholePhrase(paddedQuery, kw)) {
          score += kw.includes(" ") ? 10 : 6;
          matchedTerms.add(kw);
          matchedDirectKeywords.add(kw);
        }
      }

      // 1b. Multi-word emergency intent rules (e.g. "cut ... off" detachment -> amputation)
      for (const rule of activeIntentRules) {
        if (rule.targetKeywords.some((kw) => entry.normalizedKeywordSet.has(kw))) {
          score += rule.bonus;
          matchedTerms.add(rule.label);
        }
      }

      // 2. Direct token matches across title, keywords, and summary
      for (const stem of directStems) {
        if (entry.titleTokens.has(stem)) {
          score += 4.5;
          matchedTerms.add(stem);
        }
        if (entry.keywordTokens.has(stem)) {
          score += 3.0;
          matchedTerms.add(stem);
        }
        if (entry.summaryTokens.has(stem)) {
          score += 1.25;
          matchedTerms.add(stem);
        }
      }

      // 3. Per-token synonym expansion with diminishing returns per query word
      for (const group of tokenSynonymGroups) {
        const synScores: Array<{ pts: number; term: string }> = [];

        for (const syn of group.entries) {
          if (matchedDirectKeywords.has(syn.normPhrase)) continue;

          if (entry.normalizedKeywordSet.has(syn.normPhrase)) {
            synScores.push({ pts: 5.0, term: syn.normPhrase });
            continue;
          }

          let bestStemPts = 0;
          let bestStemTerm = "";
          for (const st of syn.stems) {
            if (directStems.has(st)) continue;
            if (entry.titleTokens.has(st) && bestStemPts < 2.5) {
              bestStemPts = 2.5;
              bestStemTerm = st;
            } else if (entry.keywordTokens.has(st) && bestStemPts < 2.0) {
              bestStemPts = 2.0;
              bestStemTerm = st;
            }
          }

          if (bestStemPts > 0) {
            synScores.push({ pts: bestStemPts, term: bestStemTerm });
          }
        }

        if (synScores.length > 0) {
          synScores.sort((a, b) => b.pts - a.pts);
          score += synScores[0].pts;
          matchedTerms.add(synScores[0].term);
          if (synScores.length > 1) {
            score += synScores[1].pts * 0.25;
            matchedTerms.add(synScores[1].term);
          }
          if (synScores.length > 2) {
            score += synScores[2].pts * 0.15;
            matchedTerms.add(synScores[2].term);
          }
        }
      }

      // Minimum threshold prevents unrelated queries (e.g. "tomato soup recipe") from matching
      if (score >= 4.5) {
        // Tiny severity tie-breaker so life-threatening matches rank slightly ahead on ties
        score += SEVERITY_RANK[entry.card.severity] * 0.15;
        hits.push({
          card: entry.card,
          score: Number(score.toFixed(2)),
          matchedTerms: Array.from(matchedTerms),
        });
      }
    }

    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, limit);
  }

  async applyDeltaSync(
    updatedCards: EmergencyPlanCard[],
    deletedCardIds: string[] = [],
    serverSyncRevision?: number
  ): Promise<{ applied: number; deleted: number; latestVersion: number }> {
    const validCards: EmergencyPlanCard[] = [];
    for (const card of updatedCards) {
      if (
        !card?.card_id ||
        !card?.decision_tree?.root_node_id ||
        !card.decision_tree.nodes?.[card.decision_tree.root_node_id]
      ) {
        continue;
      }
      this.cardsById.set(card.card_id, indexCard(card));
      validCards.push(card);
    }

    let deleted = 0;
    const validDeletedIds: string[] = [];
    for (const id of deletedCardIds) {
      if (typeof id === "string" && id.length > 0) {
        validDeletedIds.push(id);
        if (this.cardsById.delete(id)) deleted++;
      }
    }

    if (typeof serverSyncRevision === "number" && serverSyncRevision > this.syncRevision) {
      this.syncRevision = serverSyncRevision;
    } else {
      for (const card of validCards) {
        if (card.version > this.syncRevision) this.syncRevision = card.version;
      }
    }

    if (this.persistence) {
      if (validCards.length > 0) {
        await this.persistence.upsertMany(validCards);
      }
      if (validDeletedIds.length > 0) {
        await this.persistence.deleteMany(validDeletedIds);
      }
    }

    return {
      applied: validCards.length,
      deleted,
      latestVersion: this.getLatestVersion(),
    };
  }

  getLatestVersion(): number {
    return this.syncRevision;
  }
}
