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
  loadDeletedIds?(): Promise<string[]>;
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
  "can", "cant", "could", "did", "do", "does", "down", "emergency", "for",
  "from", "get", "got", "had", "has", "have", "he", "her", "here", "hes",
  "him", "his", "how", "i", "if", "im", "in", "into", "is", "isnt", "it",
  "its", "just", "like", "me", "my", "near", "no", "not", "now", "of", "off",
  "old", "on", "one", "only", "or", "our", "out", "over", "severe", "she",
  "shes", "so", "some", "someone", "something", "that", "the", "their",
  "them", "there", "they", "this", "to", "too", "under", "up", "us", "very",
  "was", "we", "were", "what", "when", "where", "who", "with", "would",
  "year", "years", "you", "your",
  // Common German function words (kept out of English collision space)
  "auf", "bitte", "das", "dem", "den", "der", "des", "ein", "eine", "er",
  "haben", "hat", "hilfe", "ich", "ist", "mehr", "mein", "meine", "mit",
  "sehr", "sich", "sie", "sind", "und",
]);

/**
 * Overly generic single words that cause false matches across unrelated cards
 * (e.g. "belly pain" -> heart-attack, "came back screaming" -> spinal-neck).
 * Multi-word phrases containing them (e.g. "chest pain", "back pain") still
 * match at full weight in step 1.
 */
const LOW_SIGNAL_SINGLE_TOKENS = new Set([
  "pain",
  "feel",
  "back",
  "loss",
  "bad",
  "super",
  "really",
  "weird",
  "little",
  "mild",
  "small",
]);

/**
 * Age-group modifiers disambiguate pediatric vs. adult cards when an actual
 * emergency symptom is present, but must NEVER trigger CPR/choking cards alone
 * (e.g. "my toddler shoved a bead up his nose" or "baby shaking" -> choking).
 */
const AGE_MODIFIER_TOKENS = new Set([
  "baby",
  "infant",
  "newborn",
  "toddler",
  "child",
  "children",
  "pediatric",
  "adult",
  "saeugling",
  "kleinkind",
]);

/**
 * Lightweight domain synonym expansion so panicked everyday phrasing
 * ("passed out", "spurting", "can't breathe", "rotten eggs") and German
 * Berlin emergency vocabulary reliably hit the right offline card even
 * without the fine-tuned LLM loaded.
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
  stung: ["anaphylaxis", "allergic", "sting"],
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
  rattlesnake: ["snakebite", "venomous"],
  fang: ["snakebite", "venomous"],
  puncture: ["snakebite", "bite", "wound"],
  punctures: ["snakebite", "bite", "wound"],
  cable: ["electrical", "electrocution", "shock"],
  wire: ["electrical", "electrocution"],
  shelves: ["earthquake", "shaking"],
  // German (Berlin) emergency vocabulary (normalized with ä->ae, ö->oe, ü->ue, ß->ss)
  brustschmerzen: ["chest pain", "heart attack"],
  brustschmerz: ["chest pain", "heart attack"],
  brustdruck: ["chest pressure", "heart attack"],
  brustenge: ["tight chest", "heart attack"],
  herzinfarkt: ["heart attack", "chest pain"],
  herzschmerzen: ["heart attack", "chest pain"],
  herzstillstand: ["cardiac arrest", "cpr", "not breathing"],
  reanimation: ["cpr", "cardiac arrest", "defibrillator"],
  wiederbelebung: ["cpr", "cardiac arrest"],
  herzdruckmassage: ["cpr", "cardiac arrest"],
  verschluckt: ["choking", "airway blocked"],
  erstickt: ["choking", "cannot breathe", "airway blocked"],
  ersticken: ["choking", "cannot breathe", "airway blocked"],
  saeugling: ["infant", "baby"],
  kleinkind: ["toddler", "child"],
  blutung: ["bleeding", "heavy bleeding", "hemorrhage"],
  blutungen: ["bleeding", "heavy bleeding", "hemorrhage"],
  blutet: ["bleeding", "heavy bleeding", "blood"],
  bluten: ["bleeding", "blood"],
  blutverlust: ["blood loss", "bleeding", "shock"],
  schnittwunde: ["bleeding", "laceration", "wound"],
  stichwunde: ["stab wound", "bleeding"],
  nasenbluten: ["nosebleed", "bloody nose"],
  schlaganfall: ["stroke", "face drooping", "slurred speech"],
  hirnschlag: ["stroke", "face drooping"],
  lallen: ["slurred speech", "stroke"],
  lallt: ["slurred speech", "stroke"],
  sprachstoerung: ["slurred speech", "stroke"],
  krampfanfall: ["seizure", "convulsions", "epilepsy"],
  kraempfe: ["seizure", "convulsions"],
  krampft: ["seizure", "convulsions"],
  krampfen: ["seizure", "convulsions"],
  epilepsie: ["epilepsy", "seizure", "convulsions"],
  epileptisch: ["epilepsy", "seizure"],
  epileptischer: ["epilepsy", "seizure"],
  zuckungen: ["seizure", "convulsions"],
  verbrennung: ["burn", "scald", "burned skin"],
  verbrennungen: ["burn", "scald", "burned skin"],
  verbruehung: ["scald", "boiling water", "burn"],
  verbrueht: ["scald", "burn"],
  verbrannt: ["burn", "burned skin"],
  brandblase: ["blister burn", "burn"],
  brandwunde: ["burn", "burned skin"],
  veraetzung: ["chemical burn", "acid burn"],
  vergiftung: ["poisoning", "swallowed poison", "toxic ingestion"],
  vergiftet: ["poisoning", "swallowed poison"],
  putzmittel: ["poisoning", "child drank cleaner", "drank chemical"],
  reinigungsmittel: ["poisoning", "child drank cleaner", "drank chemical"],
  reiniger: ["poisoning", "child drank cleaner"],
  bleiche: ["bleach", "poisoning", "ate bleach"],
  spuelmittel: ["poisoning", "detergent pod"],
  waschmittel: ["poisoning", "detergent pod"],
  ueberdosis: ["overdose", "pill overdose", "poisoning"],
  giftnotruf: ["poison control", "poisoning"],
  bewusstlos: ["unconscious", "unresponsive", "recovery position", "cpr"],
  bewusstlosigkeit: ["unconscious", "unresponsive", "recovery position"],
  ohnmaechtig: ["fainted", "unconscious", "passed out"],
  ohnmacht: ["fainting", "syncope"],
  gasgeruch: ["gas leak", "gas odor", "natural gas"],
  gasleck: ["gas leak", "natural gas", "propane leak"],
  erdgas: ["natural gas", "gas leak"],
  propangas: ["propane", "propane leak", "gas leak"],
  feuer: ["house fire", "building fire", "fire"],
  wohnungsbrand: ["apartment fire", "building fire", "house fire"],
  hausbrand: ["house fire", "building fire"],
  zimmerbrand: ["apartment fire", "building fire"],
  brennt: ["building fire", "house fire", "fire"],
  rauch: ["smoke inhalation", "heavy smoke", "building fire"],
  rauchvergiftung: ["smoke inhalation", "building fire"],
  rauchmelder: ["smoke alarm", "building fire"],
  flammen: ["flames", "building fire"],
  waldbrand: ["wildfire", "forest fire", "wildfire smoke"],
  stromschlag: ["electric shock", "electrical shock", "electrocution"],
  stromunfall: ["electrical shock", "electrocution"],
  hochspannung: ["high voltage", "electrical shock"],
  stromkabel: ["power line", "live wire", "electrical shock"],
  steckdose: ["outlet", "electric shock"],
  blitzschlag: ["lightning strike", "struck by lightning"],
  ertrinken: ["drowning", "water rescue"],
  ertrinkt: ["drowning", "water rescue"],
  ertrunken: ["drowning", "near drowning"],
  wasserrettung: ["water rescue", "drowning"],
  allergie: ["allergy", "allergic reaction", "anaphylaxis"],
  allergisch: ["allergic reaction", "anaphylaxis"],
  allergische: ["allergic reaction", "anaphylaxis"],
  allergischer: ["allergic reaction", "anaphylaxis"],
  anaphylaxie: ["anaphylaxis", "allergic reaction", "epipen"],
  anaphylaktisch: ["anaphylaxis", "allergic reaction"],
  anaphylaktischer: ["anaphylaxis", "allergic reaction"],
  wespenstich: ["bee sting", "anaphylaxis", "allergic reaction"],
  bienenstich: ["bee sting", "anaphylaxis", "allergic reaction"],
  erdnuss: ["peanut", "anaphylaxis", "allergic reaction"],
  erdnuesse: ["peanut", "anaphylaxis", "allergic reaction"],
  nesselsucht: ["hives", "anaphylaxis", "allergic reaction"],
  atemnot: ["shortness of breath", "respiratory distress", "asthma attack"],
  luftnot: ["shortness of breath", "respiratory distress", "asthma attack"],
  asthmaanfall: ["asthma attack", "wheezing", "inhaler"],
  kurzatmig: ["shortness of breath", "breathlessness"],
  kurzatmigkeit: ["shortness of breath", "breathlessness"],
  inhalator: ["inhaler", "asthma attack"],
  asthmaspray: ["inhaler", "asthma attack"],
  keuchen: ["wheezing", "asthma attack"],
  keucht: ["wheezing", "asthma attack"],
  knochenbruch: ["broken bone", "fracture"],
  gebrochen: ["broken bone", "fracture"],
  fraktur: ["fracture", "broken bone"],
  ausgekugelt: ["dislocation", "dislocated shoulder"],
  verrenkt: ["dislocation", "fracture"],
  unterkuehlung: ["hypothermia", "cold exposure"],
  unterkuehlt: ["hypothermia", "cold exposure"],
  erfrierung: ["frostbite", "cold injury"],
  erfrierungen: ["frostbite", "cold injury"],
  erfroren: ["frostbite", "hypothermia"],
  hitzschlag: ["heatstroke", "heat stroke", "hyperthermia"],
  sonnenstich: ["sunstroke", "heatstroke"],
  hitzeerschoepfung: ["heat exhaustion", "heatstroke"],
  ueberhitzt: ["overheating", "heatstroke"],
  ueberhitzung: ["overheating", "heatstroke"],
  kohlenmonoxid: ["carbon monoxide", "co alarm", "toxic gas"],
  kohlenmonoxidvergiftung: ["carbon monoxide", "gas poisoning"],
  erdbeben: ["earthquake", "drop cover hold"],
  hochwasser: ["flood", "flash flood"],
  ueberschwemmung: ["flood", "flash flood"],
  sturzflut: ["flash flood", "rising water"],
  hundebiss: ["dog bite", "animal bite", "rabies"],
  tierbiss: ["animal bite", "rabies"],
  katzenbiss: ["cat bite", "animal bite"],
  tollwut: ["rabies", "animal bite"],
  schlangenbiss: ["snakebite", "venomous snake"],
  gehirnerschuetterung: ["concussion", "head injury"],
  kopfverletzung: ["head injury", "head trauma"],
  wirbelsaeule: ["spinal injury", "spine trauma"],
  genickbruch: ["broken neck", "spinal injury"],
  nackenverletzung: ["neck injury", "spinal injury"],
  panikattacke: ["panic attack", "anxiety", "hyperventilating"],
  suizid: ["suicide", "suicidal", "mental crisis"],
  selbstmord: ["suicide", "suicidal", "mental crisis"],
  selbstverletzung: ["self harm", "mental crisis"],
  unterzuckerung: ["hypoglycemia", "low blood sugar", "diabetic emergency"],
  unterzuckert: ["hypoglycemia", "low blood sugar"],
  blutzucker: ["low blood sugar", "hypoglycemia"],
  geburt: ["giving birth", "emergency childbirth", "labor"],
  wehen: ["contractions", "labor", "emergency childbirth"],
  fruchtblase: ["water broke", "emergency childbirth"],
  autounfall: ["car crash", "car accident", "road collision"],
  verkehrsunfall: ["traffic accident", "car crash", "road collision"],
  amoklauf: ["active shooter", "violent threat"],
  schuesse: ["gunshots", "active shooter"],
  eingeklemmt: ["trapped limb", "crush injury", "pinned under"],
  verschuettet: ["trapped under debris", "crush injury"],
};

interface PhraseIntentRule {
  pattern: RegExp;
  excludePattern?: RegExp;
  targetKeywords?: string[];
  targetCardIds?: string[];
  bonus: number;
  label: string;
}

const BODY_PART_RE =
  "(?:finger|fingers|thumb|thumbs|toe|toes|hand|hands|foot|feet|arm|arms|leg|legs|limb|limbs|ear|nose|digit|digits)";

const INFANT_CUE_RE = /\b(?:baby|infant|newborn|month\s+old|saeugling)\b/;
const PEDIATRIC_CUE_RE = /\b(?:baby|infant|newborn|toddler|child|month\s+old|saeugling|kleinkind)\b/;
const TOXIC_SUBSTANCE_RE =
  /\b(?:bleach|poison|cleaner|detergent|chemical|chemicals|lye|acid|antifreeze|pesticide|pill|pills|medication|medicine|putzmittel|reiniger|reinigungsmittel|bleiche|spuelmittel|waschmittel|tabletten|medikamente)\b/;

/**
 * Multi-word emergency intent patterns where stop words (like "off", "not", "can't")
 * or multilingual / panicked phrasing carry critical clinical meaning.
 */
const PHRASE_INTENT_RULES: PhraseIntentRule[] = [
  // 1. Traumatic amputation — requires a body-part noun so "fire cut off highway" never triggers it
  {
    pattern: new RegExp(
      `\\b(?:cut|chop(?:ped)?|slic(?:ed|ing)?|saw(?:ed)?|rip(?:ped)?|tor(?:e|n)|sever(?:ed|ing)?)\\b(?:\\s+\\w+){0,2}\\s+\\boff\\b(?:\\s+\\w+){0,2}\\s+\\b${BODY_PART_RE}\\b|` +
        `\\b(?:cut|chop(?:ped)?|slic(?:ed|ing)?|saw(?:ed)?|rip(?:ped)?|tor(?:e|n)|sever(?:ed|ing)?)\\b(?:\\s+\\w+){0,2}\\s+\\b${BODY_PART_RE}\\b(?:\\s+\\w+){0,1}\\s+\\boff\\b|` +
        `\\b${BODY_PART_RE}\\b(?:\\s+\\w+){0,2}\\s+\\b(?:chopped|cut|sliced|ripped|torn|sawed|severed|came)\\s+off\\b`
    ),
    targetKeywords: ["amputation", "cut off finger", "severed limb"],
    bonus: 16,
    label: "detachment",
  },
  // 2. Airway / breathing distress ("cant breathe", "cannot breathe", "can't breathe", "unable to breathe")
  {
    pattern:
      /\b(?:cant|can t|cannot|unable\s+to|struggling\s+to|hard\s+to|difficulty)\s+breath(?:e|ing)\b|\b(?:cant|can t|cannot)\s+catch\b(?:\s+\w+){0,2}\s+\bbreath\b/,
    targetCardIds: ["asthma-severe-breathing"],
    bonus: 19,
    label: "airway_breathing_distress",
  },
  {
    pattern:
      /\b(?:cant|can t|cannot|unable\s+to|struggling\s+to|hard\s+to|difficulty)\s+breath(?:e|ing)\b|\b(?:cant|can t|cannot)\s+catch\b(?:\s+\w+){0,2}\s+\bbreath\b/,
    excludePattern: INFANT_CUE_RE,
    targetCardIds: ["choking-adult-child"],
    bonus: 15,
    label: "airway_choking_risk",
  },
  {
    pattern:
      /\b(?:cant|can t|cannot|unable\s+to|struggling\s+to|hard\s+to|difficulty)\s+breath(?:e|ing)\b|\b(?:cant|can t|cannot)\s+catch\b(?:\s+\w+){0,2}\s+\bbreath\b/,
    excludePattern: PEDIATRIC_CUE_RE,
    targetCardIds: ["cpr-adult-unresponsive"],
    bonus: 15,
    label: "airway_cardiac_risk",
  },
  // 3. Explicit airway obstruction / choking cues
  {
    pattern:
      /\b(?:airway\s+(?:obstruct\w*|block\w*)|block\w*\s+airway|unable\s+to\s+(?:breathe\s+)?cough|cannot\s+cough\s+or\s+speak|cant\s+cough\s+or\s+speak|clutch(?:ing)?\s+(?:\w+\s+)?throat|food\s+stuck\s+in\s+(?:\w+\s+)?throat)\b/,
    excludePattern: INFANT_CUE_RE,
    targetCardIds: ["choking-adult-child"],
    bonus: 16,
    label: "airway_obstruction",
  },
  {
    pattern:
      /\b(?:airway\s+(?:obstruct\w*|block\w*)|block\w*\s+airway|chok(?:e|ed|ing)|silent\s+cry)\b/,
    targetCardIds: ["choking-infant"],
    // Only applies when infant cue is also present — handled via combined regex below
    excludePattern: /^(?!.*\b(?:baby|infant|newborn|month\s+old|saeugling)\b).*$/,
    bonus: 16,
    label: "infant_airway_obstruction",
  },
  // 4. Panicked cyanosis ("turning purple", "lips look blue") -> CPR (or pediatric/infant choking/CPR)
  {
    pattern:
      /\b(?:turning\s+purple|turned\s+purple|face\s+(?:is\s+)?purple|lips\s+(?:are|look|looking|turned|turning)\s+(?:blue|purple)|turning\s+blue|turned\s+blue|blue\s+lips)\b/,
    excludePattern:
      /\b(?:baby|infant|newborn|month\s+old|saeugling|opioid|needle|narcan|naloxone|fentanyl|heroin|pinpoint\s+pupils|tiny\s+pupils)\b/,
    targetCardIds: ["cpr-adult-unresponsive"],
    bonus: 14,
    label: "cyanosis_unresponsive",
  },
  // 5. Panicked unresponsiveness ("won't wake up", "not waking up", "won't answer")
  {
    pattern:
      /\b(?:wont|won t|will\s+not|not|isnt|isn t|cant|can t|cannot)\s+(?:wake|waking|respond|responding|answer|answering)\b/,
    excludePattern:
      /\b(?:breathing\s+(?:normally|steadily|fine|ok|okay)|baby|infant|newborn|toddler|child|saeugling|kleinkind)\b/,
    targetCardIds: ["cpr-adult-unresponsive"],
    bonus: 14,
    label: "unresponsive_wont_wake",
  },
  {
    pattern:
      /\b(?:wont|won t|will\s+not|not|isnt|isn t|cant|can t|cannot)\s+(?:wake|waking|respond|responding|answer|answering)\b/,
    excludePattern:
      /^(?!.*\b(?:baby|infant|newborn|toddler|child|saeugling|kleinkind)\b).*$/,
    targetCardIds: ["cpr-child-infant"],
    bonus: 14,
    label: "pediatric_unresponsive_wont_wake",
  },
  {
    pattern:
      /\b(?:wont|won t|will\s+not|not|isnt|isn t)\s+(?:wake|waking|respond|responding)\b.*\bbreathing\s+(?:normally|steadily)\b/,
    targetCardIds: ["recovery-position-unconscious"],
    bonus: 12,
    label: "unconscious_breathing_normally",
  },
  // 6. Vague floor collapse ("lying on the floor" / "collapsed on the floor")
  {
    pattern:
      /\b(?:lying|laying|collapsed|unconscious|unresponsive|motionless|still)\s+(?:still\s+)?on\s+the\s+(?:floor|ground)\b/,
    excludePattern: /\b(?:shaking|seizure|convuls\w*|foaming|baby|infant|toddler|child)\b/,
    targetCardIds: ["cpr-adult-unresponsive"],
    bonus: 10,
    label: "floor_collapse",
  },
  // 7. Systemic rash -> anaphylaxis ("weird rash spreading everywhere and I feel dizzy")
  {
    pattern:
      /\brash\b.*\b(?:spreading|spread|everywhere|dizzy|dizziness|swelling|swollen|hives|throat|lips|tongue|breath|breathe|breathing|wheezing|allergic)\b|\b(?:spreading|spread|everywhere|dizzy|dizziness|swelling|swollen|hives|throat|lips|tongue|breath|breathe|breathing|wheezing|allergic)\b.*\brash\b/,
    targetCardIds: ["anaphylaxis-allergic-reaction"],
    bonus: 24,
    label: "systemic_rash_anaphylaxis",
  },
  // 8. Bee / wasp sting -> anaphylaxis
  {
    pattern: /\bstung\s+by\s+(?:a\s+)?(?:bee|wasp|hornet|yellow\s*jacket)\b/,
    excludePattern: /\b(?:swarm|multiple\s+stings|dozens)\b/,
    targetCardIds: ["anaphylaxis-allergic-reaction"],
    bonus: 16,
    label: "insect_sting_anaphylaxis",
  },
  // 9. Indoor / apartment / hallway smoke -> building-fire-evacuation (beats wildfire)
  {
    pattern:
      /\b(?:apartment|hallway|corridor|stairwell|staircase|treppenhaus|wohnung|kitchen|bedroom|basement|door)\b.*\bsmoke\b|\bsmoke\b.*\b(?:apartment|hallway|corridor|stairwell|staircase|treppenhaus|wohnung|kitchen|bedroom|basement|door)\b/,
    excludePattern: /\b(?:wildfire|forest\s+fire|brush\s+fire|bushfire|waldbrand)\b/,
    targetCardIds: ["building-fire-evacuation"],
    bonus: 14,
    label: "indoor_smoke_fire",
  },
  // 10. Toxic substance ingestion -> poisoning-ingestion (guarded against negation & pet chocolate)
  {
    pattern:
      /\b(?:swallow(?:ed|ing)?|drank|drink(?:ing)?|ate|eat(?:ing)?|ingest(?:ed|ing)?|getrunken|geschluckt|verschluckt)\b.*\b(?:bleach|poison|cleaner|detergent|chemical|chemicals|lye|acid|antifreeze|pesticide|pill|pills|medication|medicine|putzmittel|reiniger|reinigungsmittel|bleiche|spuelmittel|waschmittel|tabletten|medikamente|gift)\b|\b(?:bleach|poison|cleaner|detergent|chemical|chemicals|lye|acid|antifreeze|pesticide|pill|pills|medication|medicine|putzmittel|reiniger|reinigungsmittel|bleiche|spuelmittel|waschmittel|tabletten|medikamente|gift)\b.*\b(?:swallow(?:ed|ing)?|drank|drink(?:ing)?|ate|eat(?:ing)?|ingest(?:ed|ing)?|getrunken|geschluckt|verschluckt)\b/,
    excludePattern:
      /\b(?:dont|don t|do\s+not|didnt|didn t|did\s+not|never|not)\s+(?:think\s+\w+\s+)?swallow(?:ed|ing)?\b|\b(?:my|our|the)\s+(?:dog|cat|pet|puppy|kitten)\s+ate\b|\b(?:pinpoint\s+pupils|tiny\s+pupils|naloxone|narcan|fentanyl|heroin|needle)\b/,
    targetCardIds: ["poisoning-ingestion"],
    bonus: 18,
    label: "toxic_ingestion",
  },
  // 11. Animal bite context (replaces bare SYNONYM_MAP["dog"] trap)
  {
    pattern:
      /\b(?:dog|cat|animal|stray|bat|raccoon|fox|monkey|human)\s+(?:bit|bite|bites|bitten|mauled|attacked)\b|\b(?:bit|bitten)\s+by\s+(?:a\s+|an\s+|the\s+|my\s+|stray\s+)?(?:dog|cat|animal|bat|raccoon|fox)\b|\b(?:hundebiss|tierbiss|katzenbiss|tollwut)\b/,
    targetCardIds: ["animal-bite-rabies-risk"],
    bonus: 14,
    label: "animal_bite_context",
  },
  // 12. Venomous snakebite fang punctures
  {
    pattern:
      /\bfang\s+(?:mark|marks|puncture|punctures|wound|wounds)\b|\b(?:snake|viper|rattlesnake|cobra|copperhead|adder|kreuzotter)\s*(?:bit|bite|bitten|biss)\b|\bschlangenbiss\b/,
    targetCardIds: ["snakebite-venomous"],
    bonus: 14,
    label: "venomous_snakebite",
  },
  // 13. Head impact -> concussion (excluding active seizure)
  {
    pattern:
      /\bhit\s+(?:his|her|their|my|the)?\s*head\b|\bhead\s+injury\b|\bconcussion\b|\bgehirnerschuetterung\b|\bkopfverletzung\b/,
    excludePattern: /\b(?:seizure|foaming|shaking\s+violently|convuls\w*)\b/,
    targetCardIds: ["head-injury-concussion"],
    bonus: 10,
    label: "head_impact",
  },
  // 14. Ultra-short bare fall ("fell" / "i fell")
  {
    pattern:
      /^(?:i|he|she|they|someone|mom|dad|grandma|grandpa)?\s*(?:just\s+)?fell(?:\s+down)?$/,
    targetCardIds: ["spinal-neck-injury", "head-injury-concussion"],
    bonus: 10,
    label: "bare_fall",
  },

  // === German (Berlin) emergency phrase intent rules ===
  {
    pattern:
      /\b(?:brustschmerz\w*|herzinfarkt\w*|brustdruck|brustenge|herzschmerz\w*|schmerzen\s+in\s+der\s+brust|druck\s+auf\s+der\s+brust|stechen\s+in\s+der\s+brust)\b/,
    targetCardIds: ["heart-attack-chest-pain"],
    bonus: 16,
    label: "de_heart_attack",
  },
  {
    pattern:
      /\b(?:atmet\s+nicht|keine\s+atmung|kein\s+puls|herzstillstand|reanimation|wiederbelebung|herzdruckmassage|herz\s+steht)\b/,
    excludePattern: /\b(?:baby|saeugling|kleinkind|kind)\b/,
    targetCardIds: ["cpr-adult-unresponsive"],
    bonus: 21,
    label: "de_cpr_adult",
  },
  {
    pattern:
      /\b(?:atmet\s+nicht|keine\s+atmung|kein\s+puls|herzstillstand|reanimation|wiederbelebung)\b/,
    excludePattern: /^(?!.*\b(?:baby|saeugling|kleinkind|kind)\b).*$/,
    targetCardIds: ["cpr-child-infant"],
    bonus: 21,
    label: "de_cpr_pediatric",
  },
  {
    pattern: /\b(?:verschluckt\w*|erstick\w*)\b/,
    excludePattern:
      /^(?!.*\b(?:baby|saeugling|neugeboren\w*)\b).*$|\b(?:putzmittel|reiniger|reinigungsmittel|bleiche|spuelmittel|waschmittel|tabletten|medikamente|gift)\b/,
    targetCardIds: ["choking-infant"],
    bonus: 18,
    label: "de_choking_infant",
  },
  {
    pattern: /\b(?:verschluckt\w*|erstick\w*|luftweg\w*\s+blockiert|etwas\s+im\s+hals)\b/,
    excludePattern:
      /\b(?:baby|saeugling|neugeboren\w*|putzmittel|reiniger|reinigungsmittel|bleiche|spuelmittel|waschmittel|tabletten|medikamente|gift)\b/,
    targetCardIds: ["choking-adult-child"],
    bonus: 18,
    label: "de_choking_adult_child",
  },
  {
    pattern:
      /\b(?:starke\s+blutung\w*|blutet\s+stark|blutung\w*|blutet|blutverlust|schnittwunde|stichwunde|hoert\s+nicht\s+auf\s+zu\s+bluten)\b/,
    excludePattern: /\bnasenbluten\b/,
    targetCardIds: ["severe-bleeding-control"],
    bonus: 16,
    label: "de_bleeding",
  },
  {
    pattern: /\bnasenbluten\b/,
    targetCardIds: ["nosebleed-severe"],
    bonus: 16,
    label: "de_nosebleed",
  },
  {
    pattern:
      /\b(?:schlaganfall\w*|hirnschlag|gesicht\s+haengt|mundwinkel\s+haengt|lallen|lallt|sprachstoerung\w*|spricht\s+undeutlich|arm\s+haengt)\b/,
    targetCardIds: ["stroke-fast-assessment"],
    bonus: 16,
    label: "de_stroke",
  },
  {
    pattern:
      /\b(?:krampfanfall\w*|kraempf\w*|krampft|krampfen|epilepsi\w*|epileptisch\w*|zuckungen|schaum\s+vor\s+dem\s+mund)\b/,
    targetCardIds: ["seizure-first-aid"],
    bonus: 16,
    label: "de_seizure",
  },
  {
    pattern:
      /\b(?:verbrennung\w*|verbruehung\w*|verbrueht\w*|verbrannt\w*|brandblase\w*|brandwunde\w*|kochendes\s+wasser|heisses\s+oel)\b/,
    targetCardIds: ["burns-thermal"],
    bonus: 16,
    label: "de_burns",
  },
  {
    pattern:
      /\b(?:saeure|lauge|bleiche|putzmittel|chemikalie\w*|reiniger)\b.*\b(?:auge|augen)\b|\b(?:auge|augen)\b.*\b(?:saeure|lauge|bleiche|putzmittel|chemikalie\w*|reiniger)\b/,
    targetCardIds: ["eye-injury-chemical-foreign"],
    bonus: 16,
    label: "de_eye_chemical",
  },
  {
    pattern: /\b(?:veraetzung\w*|saeure\s+auf\s+(?:der\s+)?haut|lauge\s+auf\s+(?:der\s+)?haut)\b/,
    targetCardIds: ["chemical-skin-burn"],
    bonus: 16,
    label: "de_chemical_burn",
  },
  {
    pattern:
      /\b(?:vergiftung\w*|vergiftet\w*|giftnotruf|putzmittel|reinigungsmittel|spuelmittel|waschmittel|ueberdosis|tabletten\s+geschluckt)\b/,
    excludePattern: /\b(?:auge|augen)\b/,
    targetCardIds: ["poisoning-ingestion"],
    bonus: 16,
    label: "de_poisoning",
  },
  {
    pattern: /\b(?:bewusstlos\w*|ohnmaechtig|stabile\s+seitenlage|nicht\s+ansprechbar|reagiert\s+nicht)\b/,
    excludePattern: /\b(?:atmet\s+nicht|keine\s+atmung|kein\s+puls|herzstillstand)\b/,
    targetCardIds: ["recovery-position-unconscious"],
    bonus: 13,
    label: "de_unconscious_recovery",
  },
  {
    pattern: /\b(?:bewusstlos\w*|nicht\s+ansprechbar|reagiert\s+nicht)\b/,
    excludePattern: /\b(?:stabile\s+seitenlage|atmet\s+normal)\b/,
    targetCardIds: ["cpr-adult-unresponsive"],
    bonus: 11,
    label: "de_unconscious_cpr",
  },
  {
    pattern:
      /\b(?:gasgeruch|gasleck|rieche\s+gas|riecht\s+nach\s+gas|gas\s+in\s+der\s+wohnung|erdgas|propangas|faule\s+eier)\b/,
    targetCardIds: ["gas-leak-explosion-risk"],
    bonus: 18,
    label: "de_gas_leak",
  },
  {
    pattern: /\b(?:waldbrand|flaechenbrand|buschbrand)\b/,
    targetCardIds: ["wildfire-evacuation-smoke"],
    bonus: 16,
    label: "de_wildfire",
  },
  {
    pattern:
      /\b(?:wohnungsbrand|hausbrand|zimmerbrand|feuer|brennt|rauch|rauchvergiftung|rauchmelder|flammen)\b/,
    excludePattern: /\b(?:waldbrand|flaechenbrand|buschbrand)\b/,
    targetCardIds: ["building-fire-evacuation"],
    bonus: 16,
    label: "de_building_fire",
  },
  {
    pattern: /\b(?:stromschlag\w*|stromunfall\w*|hochspannung|stromkabel|steckdose)\b/,
    targetCardIds: ["electrical-shock-electrocution"],
    bonus: 16,
    label: "de_electrical_shock",
  },
  {
    pattern: /\bblitzschlag\w*\b/,
    targetCardIds: ["lightning-strike-injury"],
    bonus: 16,
    label: "de_lightning",
  },
  {
    pattern: /\b(?:ertrinken|ertrinkt|ertrunken|untergegangen|wasserrettung)\b/,
    targetCardIds: ["drowning-water-rescue"],
    bonus: 16,
    label: "de_drowning",
  },
  {
    pattern:
      /\b(?:allergi\w*|anaphylax\w*|anaphylaktisch\w*|wespenstich\w*|bienenstich\w*|hornissenstich\w*|erdnuss\w*|erdnuesse\w*|nesselsucht|hals\s+schwillt|zunge\s+geschwollen)\b/,
    targetCardIds: ["anaphylaxis-allergic-reaction"],
    bonus: 16,
    label: "de_anaphylaxis",
  },
  {
    pattern:
      /\b(?:atemnot|luftnot|asthmaanfall\w*|kurzatmig\w*|inhalator|asthmaspray|keuchen|keucht|bekomme\s+keine\s+luft|kriegt\s+keine\s+luft)\b/,
    targetCardIds: ["asthma-severe-breathing"],
    bonus: 16,
    label: "de_asthma_breathing",
  },
  {
    pattern: /\b(?:knochenbruch\w*|gebrochen\w*|fraktur\w*|ausgekugelt\w*|verrenkt\w*)\b/,
    targetCardIds: ["fracture-dislocation"],
    bonus: 16,
    label: "de_fracture",
  },
  {
    pattern: /\b(?:erfrierung\w*|erfroren\w*)\b/,
    targetCardIds: ["frostbite-cold-injury"],
    bonus: 16,
    label: "de_frostbite",
  },
  {
    pattern: /\b(?:unterkuehl\w*|starkes\s+zittern|zittert\s+stark)\b/,
    targetCardIds: ["hypothermia-cold-exposure"],
    bonus: 16,
    label: "de_hypothermia",
  },
  {
    pattern: /\b(?:hitzschlag\w*|sonnenstich\w*|hitzeerschoepfung\w*|ueberhitzt\w*|ueberhitzung\w*)\b/,
    targetCardIds: ["heatstroke-hyperthermia"],
    bonus: 16,
    label: "de_heatstroke",
  },
  {
    pattern: /\b(?:kohlenmonoxid\w*|co\s+melder|co\s+warnmelder|abgase\s+eingeatmet)\b/,
    targetCardIds: ["carbon-monoxide-poisoning"],
    bonus: 16,
    label: "de_carbon_monoxide",
  },
  {
    pattern: /\berdbeben\b/,
    targetCardIds: ["earthquake-drop-cover-hold"],
    bonus: 16,
    label: "de_earthquake",
  },
  {
    pattern: /\b(?:hochwasser|ueberschwemmung\w*|sturzflut)\b/,
    targetCardIds: ["flash-flood-rising-water"],
    bonus: 16,
    label: "de_flood",
  },
  {
    pattern: /\b(?:autounfall|verkehrsunfall)\b/,
    targetCardIds: ["vehicle-crash-scene-safety"],
    bonus: 16,
    label: "de_vehicle_crash",
  },
  {
    pattern: /\b(?:panikattacke\w*|suizid\w*|selbstmord\w*|selbstverletzung\w*)\b/,
    targetCardIds: ["acute-panic-mental-crisis"],
    bonus: 16,
    label: "de_mental_crisis",
  },
  {
    pattern: /\b(?:unterzucker\w*|blutzucker\w*)\b/,
    targetCardIds: ["diabetic-hypoglycemia"],
    bonus: 16,
    label: "de_hypoglycemia",
  },
  {
    pattern: /\b(?:geburt|wehen|fruchtblase)\b/,
    targetCardIds: ["emergency-childbirth"],
    bonus: 16,
    label: "de_childbirth",
  },
  {
    pattern: /\b(?:amoklauf|schuesse|angreifer)\b/,
    targetCardIds: ["active-threat-run-hide-fight"],
    bonus: 16,
    label: "de_active_threat",
  },
  {
    pattern: /\b(?:eingeklemmt|verschuettet)\b/,
    targetCardIds: ["crush-injury-trapped-limb"],
    bonus: 16,
    label: "de_crush",
  },
  {
    pattern: /\b(?:wirbelsaeule|genickbruch|nackenverletzung)\b/,
    targetCardIds: ["spinal-neck-injury"],
    bonus: 16,
    label: "de_spinal",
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
    .normalize("NFC")
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stemToken(token: string): string {
  if (token === "downed") return "downed";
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
   * Hydrates cards from persistent storage (e.g. SQLite) if newer than bundled seeds,
   * and reapplies any persisted tombstone deletions.
   */
  async hydrateFromPersistence(): Promise<void> {
    if (!this.persistence) return;
    const saved = await this.persistence.loadAll();
    for (const card of saved) {
      const existing = this.cardsById.get(card.card_id);
      if (!existing || card.version >= existing.card.version) {
        this.cardsById.set(card.card_id, indexCard(card));
      }
      if (card.version > this.syncRevision) {
        this.syncRevision = card.version;
      }
    }
    if (this.persistence.loadDeletedIds) {
      const deletedIds = await this.persistence.loadDeletedIds();
      for (const id of deletedIds) {
        if (typeof id === "string" && id.length > 0) {
          this.cardsById.delete(id);
        }
      }
    }
  }

  setSyncRevision(revision: number): void {
    if (
      typeof revision === "number" &&
      Number.isSafeInteger(revision) &&
      revision > this.syncRevision
    ) {
      this.syncRevision = revision;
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
    if (!normQuery) return [];

    const rawTokens = tokenize(query);
    const activeIntentRules = PHRASE_INTENT_RULES.filter(
      (rule) =>
        rule.pattern.test(normQuery) &&
        (!rule.excludePattern || !rule.excludePattern.test(normQuery))
    );

    if (rawTokens.length === 0 && activeIntentRules.length === 0) return [];

    const paddedQuery = ` ${normQuery} `;

    // Context gates eliminating overly broad single-word lexical traps
    const hasStrokeFastContext =
      /\b(?:fast\s+test|stroke|face|facial|droop\w*|slur\w*|speech|smile|arm\s+weak|weakness|numb\w*|schlaganfall|gesicht)\b/.test(
        normQuery
      );
    const hasElectricalContext =
      /\b(?:line|lines|wire|wires|cable|cables|shock\w*|electr\w*|outlet|socket|voltage|zapped|spark\w*|downed|pole|transformer|strom\w*)\b/.test(
        normQuery
      );
    const hasBodyPart = new RegExp(`\\b${BODY_PART_RE}\\b`).test(normQuery);
    const hasNegatedSwallow =
      /\b(?:dont|don t|do\s+not|didnt|didn t|did\s+not|never|not)\s+(?:think\s+\w+\s+)?swallow(?:ed|ing)?\b/.test(
        normQuery
      );
    const hasAnimalBiteContext =
      /\b(?:bit|bite|bites|bitten|rabies|stray|maul\w*|scratch\w*|attack\w*|wound|bleed\w*|puncture\w*|hundebiss|tierbiss|katzenbiss|tollwut|gebissen)\b/.test(
        normQuery
      );
    const hasToxicSubstance = TOXIC_SUBSTANCE_RE.test(normQuery);
    const hasExplicitChokingCue =
      /\b(?:chok\w*|airway|cannot\s+breathe|cant\s+breathe|can t\s+breathe|turning\s+blue|turned\s+blue|blue\s+lips|silent\s+cry|heimlich|verschluckt|erstick\w*)\b/.test(
        normQuery
      );

    const directStems = new Set<string>();
    for (const token of rawTokens) {
      const stem = stemToken(token);
      if (stem === "fast" && !hasStrokeFastContext) continue;
      if (stem === "power" && !hasElectricalContext) continue;
      if (stem === "dog" && !hasAnimalBiteContext) continue;
      if (stem === "swallow" && hasNegatedSwallow) continue;
      directStems.add(stem);
    }

    // Pre-expand per-token synonyms so one query word with multiple synonyms
    // cannot stack unbounded bonus points and overwhelm direct matches.
    const tokenSynonymGroups: Array<{
      sourceToken: string;
      isAgeModifier: boolean;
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
      if (lookupKey === "swallowed" && hasNegatedSwallow) continue;
      seenSourceTokens.add(lookupKey);

      let syns = SYNONYM_MAP[lookupKey];
      // When a toxic chemical/bleach is swallowed without explicit choking cues,
      // do not let "swallowed" expand into "choking" and inflate choking-infant.
      if (
        lookupKey === "swallowed" &&
        hasToxicSubstance &&
        !hasExplicitChokingCue
      ) {
        syns = syns.filter((s) => s !== "choking");
      }

      if (syns.length === 0) continue;

      tokenSynonymGroups.push({
        sourceToken: lookupKey,
        isAgeModifier: AGE_MODIFIER_TOKENS.has(lookupKey),
        entries: syns.map((s) => ({
          normPhrase: normalizeText(s),
          stems: tokenize(s).map(stemToken),
        })),
      });
    }

    const hits: SearchHit[] = [];

    for (const entry of this.cardsById.values()) {
      let symptomScore = 0;
      let ageModifierScore = 0;
      const matchedTerms = new Set<string>();
      const matchedDirectKeywords = new Set<string>();
      const isChokingCard =
        entry.card.card_id === "choking-infant" ||
        entry.card.card_id === "choking-adult-child";

      // 1. Direct whole-word/phrase matches against card keywords (strongest signal)
      for (const kw of entry.normalizedKeywords) {
        if (kw.length < 3) continue;
        if (kw === "fast" && !hasStrokeFastContext) continue;
        if (kw === "cut off" && !hasBodyPart) continue;
        if (kw === "swallowed" && hasNegatedSwallow) continue;
        if (!hasWholePhrase(paddedQuery, kw)) continue;

        const pts = kw.includes(" ") ? 10 : 6;
        if (!kw.includes(" ") && AGE_MODIFIER_TOKENS.has(kw)) {
          ageModifierScore += pts;
        } else {
          symptomScore += pts;
        }
        matchedTerms.add(kw);
        matchedDirectKeywords.add(kw);
      }

      // 1b. Multi-word / multilingual / panicked emergency intent rules
      for (const rule of activeIntentRules) {
        const matchesCard = rule.targetCardIds
          ? rule.targetCardIds.includes(entry.card.card_id)
          : Boolean(
              rule.targetKeywords?.some((kw) => entry.normalizedKeywordSet.has(kw))
            );
        if (matchesCard) {
          symptomScore += rule.bonus;
          matchedTerms.add(rule.label);
        }
      }

      // 2. Direct token matches across title, keywords, and summary
      for (const stem of directStems) {
        if (
          isChokingCard &&
          stem === "swallow" &&
          hasToxicSubstance &&
          !hasExplicitChokingCue
        ) {
          continue;
        }

        const isAge = AGE_MODIFIER_TOKENS.has(stem);
        const weight = LOW_SIGNAL_SINGLE_TOKENS.has(stem) ? 0.2 : 1.0;
        let tokenPts = 0;

        if (entry.titleTokens.has(stem)) {
          tokenPts += 4.5 * weight;
          matchedTerms.add(stem);
        }
        if (entry.keywordTokens.has(stem)) {
          tokenPts += 3.0 * weight;
          matchedTerms.add(stem);
        }
        if (entry.summaryTokens.has(stem)) {
          tokenPts += 1.25 * weight;
          matchedTerms.add(stem);
        }

        if (tokenPts > 0) {
          if (isAge) {
            ageModifierScore += tokenPts;
          } else {
            symptomScore += tokenPts;
          }
        }
      }

      // 3. Per-token synonym expansion with diminishing returns per query word
      for (const group of tokenSynonymGroups) {
        const synScores: Array<{ pts: number; term: string }> = [];

        for (const syn of group.entries) {
          if (matchedDirectKeywords.has(syn.normPhrase)) continue;
          if (syn.normPhrase === "cut off" && !hasBodyPart) continue;
          if (syn.normPhrase === "fast" && !hasStrokeFastContext) continue;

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
          let groupPts = synScores[0].pts;
          matchedTerms.add(synScores[0].term);
          if (synScores.length > 1) {
            groupPts += synScores[1].pts * 0.25;
            matchedTerms.add(synScores[1].term);
          }
          if (synScores.length > 2) {
            groupPts += synScores[2].pts * 0.15;
            matchedTerms.add(synScores[2].term);
          }
          if (group.isAgeModifier) {
            ageModifierScore += groupPts;
          } else {
            symptomScore += groupPts;
          }
        }
      }

      // Age-group modifiers (baby/toddler/child/infant) only contribute when an
      // actual non-age symptom or intent matched this card.
      let score = symptomScore > 0 ? symptomScore + ageModifierScore : 0;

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
    const validDeletedSet = new Set<string>();
    for (const id of deletedCardIds) {
      if (typeof id === "string" && id.trim().length > 0) {
        validDeletedSet.add(id.trim());
      }
    }

    const validCards: EmergencyPlanCard[] = [];
    for (const card of updatedCards) {
      if (
        !card?.card_id ||
        validDeletedSet.has(card.card_id) ||
        !card?.decision_tree?.root_node_id ||
        !card.decision_tree.nodes?.[card.decision_tree.root_node_id]
      ) {
        continue;
      }
      this.cardsById.set(card.card_id, indexCard(card));
      validCards.push(card);
    }

    let deleted = 0;
    const validDeletedIds = Array.from(validDeletedSet);
    for (const id of validDeletedIds) {
      if (this.cardsById.delete(id)) deleted++;
    }

    if (
      typeof serverSyncRevision === "number" &&
      Number.isSafeInteger(serverSyncRevision) &&
      serverSyncRevision > this.syncRevision
    ) {
      this.syncRevision = serverSyncRevision;
    } else {
      for (const card of validCards) {
        if (Number.isSafeInteger(card.version) && card.version > this.syncRevision) {
          this.syncRevision = card.version;
        }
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
