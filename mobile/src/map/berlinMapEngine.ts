/**
 * Pure-TypeScript 100% offline geospatial & bilingual search engine for
 * Lantern's bundled Berlin Blackout Map.
 *
 * CRITICAL: ZERO React Native / Expo runtime imports so this module executes
 * identically in Node (`npm run verify:backend`), Expo Web, iOS, and Android.
 */

import type {
  BerlinCategoryMeta,
  BerlinMapBounds,
  BerlinMapCategory,
  BerlinMapDataset,
  BerlinMapPoint,
  BerlinMapQueryOptions,
  BerlinPointWithDistance,
  BerlinRadioStation,
  BerlinReferenceArea,
  CompassDirection,
  GeoCoordinate,
  ProjectedMapPoint,
} from "../types/berlinMap";

const EARTH_RADIUS_METERS = 6_371_000;
const URBAN_WALKING_DETOUR_FACTOR = 1.3;
const WALKING_SPEED_METERS_PER_MIN = 75; // 4.5 km/h

const COMPASS_SECTORS: readonly CompassDirection[] = [
  "N",
  "NE",
  "E",
  "SE",
  "S",
  "SW",
  "W",
  "NW",
];

export const BERLIN_CATEGORY_ORDER: readonly BerlinMapCategory[] = [
  "water",
  "hub",
  "shelter",
  "medical",
  "power",
];

interface CategoryDefinition {
  id: BerlinMapCategory;
  label: string;
  shortLabel: string;
  germanLabel: string;
  description: string;
  icon: string;
}

export const BERLIN_CATEGORY_DEFINITIONS: Readonly<
  Record<BerlinMapCategory, CategoryDefinition>
> = {
  water: {
    id: "water",
    label: "Emergency Water",
    shortLabel: "Water",
    germanLabel: "Straßenbrunnen",
    description:
      "Manual street hand pumps requiring no grid power (boil rolling 3 min before drinking).",
    icon: "water",
  },
  hub: {
    id: "hub",
    label: "Emergency Hubs",
    shortLabel: "Hubs",
    germanLabel: "Leuchttürme",
    description:
      "Katastrophenschutz-Leuchttürme, district town halls & fire stations with backup radio.",
    icon: "radio",
  },
  shelter: {
    id: "shelter",
    label: "Warming & Shelters",
    shortLabel: "Shelters",
    germanLabel: "Notunterkünfte",
    description:
      "Warming rooms, cold-weather shelters & civil-defense assembly hubs.",
    icon: "home",
  },
  medical: {
    id: "medical",
    label: "24/7 Hospitals",
    shortLabel: "Medical",
    germanLabel: "Notaufnahmen",
    description:
      "24/7 hospital emergency departments operating on backup diesel generators.",
    icon: "medkit",
  },
  power: {
    id: "power",
    label: "Power & Pharmacies",
    shortLabel: "Power",
    germanLabel: "Notstrom & Apotheken",
    description:
      "24h station pharmacies for insulin/cold-chain aid and emergency device charging.",
    icon: "flash",
  },
};

/**
 * Bilingual German + English synonym groups per map category.
 * All tokens are stored in `normalizeMapQuery()` form (umlauts folded to ae/oe/ue, ß -> ss).
 */
export const BERLIN_CATEGORY_SYNONYMS: Readonly<
  Record<BerlinMapCategory, readonly string[]>
> = {
  water: [
    "water",
    "wasser",
    "trinkwasser",
    "notwasser",
    "notwasserbrunnen",
    "brunnen",
    "strassenbrunnen",
    "notbrunnen",
    "pump",
    "pumps",
    "pumpe",
    "handpumpe",
    "trinken",
    "drink",
    "drinking",
    "groundwater",
    "grundwasser",
    "boil",
  ],
  hub: [
    "hub",
    "hubs",
    "leuchtturm",
    "leuchttuerme",
    "katastrophenschutz",
    "infopunkt",
    "info",
    "information",
    "rathaus",
    "bezirksamt",
    "feuerwehr",
    "feuerwache",
    "fire",
    "radio",
    "funk",
    "notruf",
    "112",
    "bbk",
    "help",
    "hilfe",
    "blackout",
  ],
  shelter: [
    "shelter",
    "shelters",
    "unterkunft",
    "notunterkunft",
    "notunterkuenfte",
    "waerme",
    "waermestube",
    "waermestuben",
    "warm",
    "warming",
    "heat",
    "heizung",
    "kaelte",
    "kaeltehilfe",
    "cold",
    "freeze",
    "freezing",
    "sleep",
    "schlafen",
    "assembly",
    "sammelstelle",
    "stadtmission",
    "drk",
    "malteser",
  ],
  medical: [
    "medical",
    "hospital",
    "hospitals",
    "krankenhaus",
    "krankenhaeuser",
    "klinik",
    "klinikum",
    "notaufnahme",
    "rettungsstelle",
    "arzt",
    "aerzte",
    "doctor",
    "er",
    "emergency",
    "trauma",
    "charite",
    "vivantes",
    "ambulance",
    "krankenwagen",
    "medizin",
  ],
  power: [
    "power",
    "strom",
    "notstrom",
    "charging",
    "charge",
    "laden",
    "ladestation",
    "akku",
    "battery",
    "batterie",
    "generator",
    "pharmacy",
    "pharmacies",
    "apotheke",
    "apotheken",
    "notapotheke",
    "notdienst",
    "insulin",
    "meds",
    "medicine",
    "medikamente",
    "kuehlung",
    "coldchain",
    "oxygen",
    "sauerstoff",
    "cpap",
    "dialysis",
  ],
};

/**
 * Pure category-intent tokens: when the user searches one of these generic
 * category terms, every point in that category is considered an equally strong
 * match so results order strictly by walking distance.
 */
const GENERIC_CATEGORY_INTENT_TOKENS: Readonly<
  Record<BerlinMapCategory, ReadonlySet<string>>
> = {
  water: new Set([
    "water",
    "wasser",
    "trinkwasser",
    "notwasser",
    "notwasserbrunnen",
    "brunnen",
    "strassenbrunnen",
    "notbrunnen",
    "pump",
    "pumps",
    "pumpe",
    "handpumpe",
    "trinken",
    "drink",
    "drinking",
  ]),
  hub: new Set([
    "hub",
    "hubs",
    "leuchtturm",
    "leuchttuerme",
    "infopunkt",
    "katastrophenschutz",
    "info",
    "radio",
    "funk",
    "blackout",
  ]),
  shelter: new Set([
    "shelter",
    "shelters",
    "unterkunft",
    "notunterkunft",
    "notunterkuenfte",
    "waerme",
    "waermestube",
    "waermestuben",
    "warm",
    "warming",
    "kaelte",
    "kaeltehilfe",
    "cold",
    "sleep",
    "schlafen",
  ]),
  medical: new Set([
    "medical",
    "hospital",
    "hospitals",
    "krankenhaus",
    "krankenhaeuser",
    "klinik",
    "klinikum",
    "notaufnahme",
    "rettungsstelle",
    "arzt",
    "aerzte",
    "doctor",
    "er",
  ]),
  power: new Set([
    "power",
    "strom",
    "notstrom",
    "charging",
    "charge",
    "laden",
    "akku",
    "battery",
  ]),
};

/**
 * Bilingual filler stop-words stripped when accompanied by meaningful query tokens.
 */
const MAP_QUERY_STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "at",
  "berlin",
  "can",
  "find",
  "for",
  "get",
  "i",
  "in",
  "is",
  "me",
  "my",
  "near",
  "nearby",
  "nearest",
  "need",
  "of",
  "on",
  "or",
  "the",
  "to",
  "where",
  // German fillers
  "am",
  "bei",
  "das",
  "dem",
  "den",
  "der",
  "die",
  "ein",
  "eine",
  "es",
  "fuer",
  "gibt",
  "ich",
  "im",
  "mit",
  "naechste",
  "naechster",
  "naechstes",
  "naehe",
  "suche",
  "und",
  "wo",
]);

const DEFAULT_FALLBACK_AREA: BerlinReferenceArea = {
  id: "berlin-mitte-fallback",
  name: "Mitte · Alexanderplatz",
  district: "Mitte",
  lat: 52.5219,
  lng: 13.4132,
};

/**
 * Exact Web Mercator Y projection used by the bundled Berlin basemaps.
 */
export function mercatorY(lat: number): number {
  const clamped = Math.max(-85.05112878, Math.min(85.05112878, lat));
  return Math.log(Math.tan(Math.PI / 4 + (clamped * Math.PI) / 360));
}

/**
 * Projects WGS84 `(lat, lng)` to normalized `[0, 1] x [0, 1]` UV coordinates
 * and pixel `(x, y)` coordinates matching the `2400 x 1800` Berlin basemaps.
 */
export function projectToMap(
  lat: number,
  lng: number,
  bounds: BerlinMapBounds
): ProjectedMapPoint {
  const lngSpan = bounds.maxLng - bounds.minLng;
  const yMax = mercatorY(bounds.maxLat);
  const yMin = mercatorY(bounds.minLat);
  const ySpan = yMax - yMin;

  const u = lngSpan !== 0 ? (lng - bounds.minLng) / lngSpan : 0.5;
  const v = ySpan !== 0 ? (yMax - mercatorY(lat)) / ySpan : 0.5;

  return {
    u,
    v,
    x: u * bounds.imageWidth,
    y: v * bounds.imageHeight,
  };
}

/**
 * Checks whether a coordinate falls inside the bundled map bounds.
 */
export function isWithinBounds(
  coord: GeoCoordinate,
  bounds: BerlinMapBounds
): boolean {
  if (!Number.isFinite(coord.lat) || !Number.isFinite(coord.lng)) {
    return false;
  }
  return (
    coord.lat >= bounds.minLat &&
    coord.lat <= bounds.maxLat &&
    coord.lng >= bounds.minLng &&
    coord.lng <= bounds.maxLng
  );
}

/**
 * Great-circle Haversine distance in meters between two WGS84 coordinates.
 */
export function haversineMeters(a: GeoCoordinate, b: GeoCoordinate): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const sinHalfLat = Math.sin(dLat / 2);
  const sinHalfLng = Math.sin(dLng / 2);
  const h =
    sinHalfLat * sinHalfLat +
    Math.cos(lat1) * Math.cos(lat2) * sinHalfLng * sinHalfLng;
  const clampedH = Math.min(1, Math.max(0, h));

  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.sqrt(clampedH));
}

/**
 * Estimates urban walking time in minutes from straight-line distance:
 * applies a 1.3x street-grid detour factor at 4.5 km/h (75 m/min), min 1 min.
 */
export function estimateWalkingMinutes(straightLineMeters: number): number {
  if (!Number.isFinite(straightLineMeters) || straightLineMeters <= 0) {
    return 1;
  }
  const streetMeters = straightLineMeters * URBAN_WALKING_DETOUR_FACTOR;
  return Math.max(1, Math.round(streetMeters / WALKING_SPEED_METERS_PER_MIN));
}

/**
 * Computes initial compass bearing (0..359 deg, clockwise from true North)
 * and 8-point cardinal/intercardinal compass direction.
 */
export function computeCompassBearing(
  from: GeoCoordinate,
  to: GeoCoordinate
): { degrees: number; compass: CompassDirection } {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const lat1 = toRad(from.lat);
  const lat2 = toRad(to.lat);
  const dLng = toRad(to.lng - from.lng);

  const y = Math.sin(dLng) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);

  if (y === 0 && x === 0) {
    return { degrees: 0, compass: "N" };
  }

  const rawDegrees = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  const degrees = Math.round(rawDegrees) % 360;
  const sectorIndex = Math.round(rawDegrees / 45) % 8;

  return {
    degrees,
    compass: COMPASS_SECTORS[sectorIndex],
  };
}

/**
 * Formats distances cleanly for scannable mobile cards:
 * `< 100 m`, `420 m`, `1.3 km`, `12 km`.
 */
export function formatDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters < 100) {
    return "< 100 m";
  }
  if (meters < 1000) {
    const rounded = Math.round(meters / 10) * 10;
    if (rounded >= 1000) {
      return "1.0 km";
    }
    return `${rounded} m`;
  }
  const km = meters / 1000;
  return km >= 10 ? `${Math.round(km)} km` : `${km.toFixed(1)} km`;
}

/**
 * Computes horizontal meters represented by 1 unscaled basemap image pixel
 * at the map's midpoint latitude (helpful for accurate dynamic scale bars).
 */
export function metersPerImagePixel(bounds: BerlinMapBounds): number {
  if (!bounds.imageWidth || bounds.imageWidth <= 0) {
    return 1;
  }
  const midLat = (bounds.minLat + bounds.maxLat) / 2;
  const totalWidthMeters = haversineMeters(
    { lat: midLat, lng: bounds.minLng },
    { lat: midLat, lng: bounds.maxLng }
  );
  return totalWidthMeters / bounds.imageWidth;
}

/**
 * Normalizes German & English map search text:
 * - lowercases
 * - folds German umlauts `ä -> ae`, `ö -> oe`, `ü -> ue` and `ß -> ss`
 *   (handling both precomposed NFC and decomposed NFD combining diaeresis)
 * - strips remaining diacritics (`é -> e`, etc.)
 * - collapses punctuation/whitespace into single spaces
 */
export function normalizeMapQuery(text: string): string {
  return text
    .toLowerCase()
    .replace(/ä|a\u0308/g, "ae")
    .replace(/ö|o\u0308/g, "oe")
    .replace(/ü|u\u0308/g, "ue")
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Secondary diacritic-stripped form without umlaut `e` expansion so English-keyboard
 * spellings like `"neukolln"`, `"schoneberg"`, `"kopenick"`, `"warme"`, `"kaltehilfe"`
 * match `"Neukölln"`, `"Schöneberg"`, `"Köpenick"`, `"Wärme"`, `"Kältehilfe"`.
 */
function normalizePlainAscii(text: string): string {
  return text
    .toLowerCase()
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Collapses German `ae/oe/ue` digraphs back to `a/o/u` for loose ASCII cross-matching.
 */
function collapseUmlautDigraphs(normalized: string): string {
  return normalized
    .replace(/ae/g, "a")
    .replace(/oe/g, "o")
    .replace(/ue/g, "u");
}

export interface ExpandedMapQuery {
  normalizedQuery: string;
  tokens: string[];
  expandedTerms: string[];
  matchedCategories: BerlinMapCategory[];
}

// Build reverse lookup from normalized synonym (both folded and plain-ASCII) -> categories
const SYNONYM_TO_CATEGORIES = new Map<string, BerlinMapCategory[]>();
const SYNONYM_TO_SIBLINGS = new Map<string, string[]>();

for (const category of BERLIN_CATEGORY_ORDER) {
  const group = BERLIN_CATEGORY_SYNONYMS[category];
  for (const term of group) {
    const variants = new Set<string>([term, collapseUmlautDigraphs(term)]);
    for (const variant of variants) {
      const existingCats = SYNONYM_TO_CATEGORIES.get(variant) ?? [];
      if (!existingCats.includes(category)) {
        existingCats.push(category);
        SYNONYM_TO_CATEGORIES.set(variant, existingCats);
      }
      const existingSiblings = SYNONYM_TO_SIBLINGS.get(variant) ?? [];
      for (const sibling of group) {
        if (!existingSiblings.includes(sibling)) {
          existingSiblings.push(sibling);
        }
      }
      SYNONYM_TO_SIBLINGS.set(variant, existingSiblings);
    }
  }
}

/**
 * Expands a German or English map query with bilingual emergency synonyms
 * and inferred Berlin map categories.
 */
export function expandMapQuery(query: string): ExpandedMapQuery {
  const normalizedQuery = normalizeMapQuery(query);
  if (!normalizedQuery) {
    return {
      normalizedQuery: "",
      tokens: [],
      expandedTerms: [],
      matchedCategories: [],
    };
  }

  const rawTokens = normalizedQuery.split(" ").filter(Boolean);
  const meaningfulTokens = rawTokens.filter(
    (t) => !MAP_QUERY_STOP_WORDS.has(t)
  );
  const tokens = meaningfulTokens.length > 0 ? meaningfulTokens : rawTokens;

  const expandedSet = new Set<string>();
  const categorySet = new Set<BerlinMapCategory>();

  for (const token of tokens) {
    expandedSet.add(token);
    const plain = collapseUmlautDigraphs(token);
    expandedSet.add(plain);

    const exactCats =
      SYNONYM_TO_CATEGORIES.get(token) ?? SYNONYM_TO_CATEGORIES.get(plain);
    if (exactCats) {
      for (const cat of exactCats) {
        categorySet.add(cat);
      }
    }

    const siblings =
      SYNONYM_TO_SIBLINGS.get(token) ?? SYNONYM_TO_SIBLINGS.get(plain);
    if (siblings) {
      for (const s of siblings) {
        expandedSet.add(s);
      }
    }

    // Prefix matching for longer German compound terms (e.g. "strassenbrunnen", "notunterk", "krankenh")
    if (token.length >= 4) {
      for (const [synonym, cats] of SYNONYM_TO_CATEGORIES.entries()) {
        if (
          synonym.length >= 4 &&
          (synonym.startsWith(token) || token.startsWith(synonym))
        ) {
          for (const cat of cats) {
            categorySet.add(cat);
          }
          expandedSet.add(synonym);
        }
      }
    }
  }

  return {
    normalizedQuery,
    tokens,
    expandedTerms: Array.from(expandedSet),
    matchedCategories: BERLIN_CATEGORY_ORDER.filter((c) => categorySet.has(c)),
  };
}

interface IndexedBerlinPoint {
  point: BerlinMapPoint;
  nameFolded: string;
  namePlain: string;
  germanTypeFolded: string;
  germanTypePlain: string;
  districtFolded: string;
  districtPlain: string;
  addressFolded: string;
  addressPlain: string;
  servicesFolded: string;
  servicesPlain: string;
  notesFolded: string;
  notesPlain: string;
  hoursFolded: string;
  categoryLabelFolded: string;
  allFolded: string;
  allPlain: string;
}

function buildPointIndex(point: BerlinMapPoint): IndexedBerlinPoint {
  const catDef = BERLIN_CATEGORY_DEFINITIONS[point.category];
  const servicesJoined = point.services.join(" ");

  const nameFolded = normalizeMapQuery(point.name);
  const namePlain = normalizePlainAscii(point.name);
  const germanTypeFolded = normalizeMapQuery(point.german_type);
  const germanTypePlain = normalizePlainAscii(point.german_type);
  const districtFolded = normalizeMapQuery(point.district);
  const districtPlain = normalizePlainAscii(point.district);
  const addressFolded = normalizeMapQuery(point.address);
  const addressPlain = normalizePlainAscii(point.address);
  const servicesFolded = normalizeMapQuery(servicesJoined);
  const servicesPlain = normalizePlainAscii(servicesJoined);
  const notesFolded = normalizeMapQuery(point.blackout_notes);
  const notesPlain = normalizePlainAscii(point.blackout_notes);
  const hoursFolded = normalizeMapQuery(point.hours);
  const categoryLabelFolded = normalizeMapQuery(
    `${point.category} ${catDef.label} ${catDef.shortLabel} ${catDef.germanLabel}`
  );
  const categoryLabelPlain = normalizePlainAscii(
    `${point.category} ${catDef.label} ${catDef.shortLabel} ${catDef.germanLabel}`
  );

  const allFolded = [
    nameFolded,
    germanTypeFolded,
    districtFolded,
    addressFolded,
    servicesFolded,
    notesFolded,
    hoursFolded,
    categoryLabelFolded,
  ]
    .filter(Boolean)
    .join(" ");

  const allPlain = [
    namePlain,
    germanTypePlain,
    districtPlain,
    addressPlain,
    servicesPlain,
    notesPlain,
    hoursFolded,
    categoryLabelPlain,
  ]
    .filter(Boolean)
    .join(" ");

  return {
    point,
    nameFolded,
    namePlain,
    germanTypeFolded,
    germanTypePlain,
    districtFolded,
    districtPlain,
    addressFolded,
    addressPlain,
    servicesFolded,
    servicesPlain,
    notesFolded,
    notesPlain,
    hoursFolded,
    categoryLabelFolded,
    allFolded,
    allPlain,
  };
}

function fieldMatchesToken(
  foldedField: string,
  plainField: string,
  token: string,
  plainToken: string
): boolean {
  if (!token) return false;
  if (foldedField.includes(token)) return true;
  if (plainField.includes(token) || plainField.includes(plainToken)) return true;
  return false;
}

function getTokenCategories(token: string): BerlinMapCategory[] {
  const plain = collapseUmlautDigraphs(token);
  const direct =
    SYNONYM_TO_CATEGORIES.get(token) ?? SYNONYM_TO_CATEGORIES.get(plain);
  if (direct) return direct;

  if (token.length >= 4) {
    const matched = new Set<BerlinMapCategory>();
    for (const [synonym, cats] of SYNONYM_TO_CATEGORIES.entries()) {
      if (
        synonym.length >= 4 &&
        (synonym.startsWith(token) || token.startsWith(synonym))
      ) {
        for (const cat of cats) {
          matched.add(cat);
        }
      }
    }
    return Array.from(matched);
  }
  return [];
}

function isGenericCategoryIntent(
  token: string,
  category: BerlinMapCategory
): boolean {
  const set = GENERIC_CATEGORY_INTENT_TOKENS[category];
  if (set.has(token)) return true;
  const plain = collapseUmlautDigraphs(token);
  for (const intentToken of set) {
    if (collapseUmlautDigraphs(intentToken) === plain) {
      return true;
    }
  }
  return false;
}

interface QueryMatchScore {
  matchedTokenCount: number;
  /**
   * 3 = strong direct name/district/address/service/note match (non-generic),
   * 2 = generic category-intent match (sorts purely by distance within tier!),
   * 1 = secondary category/synonym fallback match,
   * 0 = no match.
   */
  tier: number;
  score: number;
}

function scoreIndexedPoint(
  idx: IndexedBerlinPoint,
  expanded: ExpandedMapQuery
): QueryMatchScore {
  const { tokens, normalizedQuery } = expanded;
  if (tokens.length === 0) {
    return { matchedTokenCount: 0, tier: 0, score: 0 };
  }

  let matchedTokenCount = 0;
  let hasSpecificDirectMatch = false;
  let hasGenericCategoryMatch = false;
  let hasSynonymFallbackMatch = false;
  let score = 0;

  for (const token of tokens) {
    const plainToken = collapseUmlautDigraphs(token);
    const genericForPointCat = isGenericCategoryIntent(
      token,
      idx.point.category
    );

    let tokenDirectScore = 0;
    if (fieldMatchesToken(idx.nameFolded, idx.namePlain, token, plainToken)) {
      tokenDirectScore = Math.max(tokenDirectScore, 40);
    }
    if (
      fieldMatchesToken(idx.districtFolded, idx.districtPlain, token, plainToken)
    ) {
      tokenDirectScore = Math.max(tokenDirectScore, 36);
    }
    if (
      fieldMatchesToken(
        idx.germanTypeFolded,
        idx.germanTypePlain,
        token,
        plainToken
      )
    ) {
      tokenDirectScore = Math.max(tokenDirectScore, 30);
    }
    if (
      fieldMatchesToken(idx.addressFolded, idx.addressPlain, token, plainToken)
    ) {
      tokenDirectScore = Math.max(tokenDirectScore, 28);
    }
    if (
      fieldMatchesToken(idx.servicesFolded, idx.servicesPlain, token, plainToken)
    ) {
      tokenDirectScore = Math.max(tokenDirectScore, 26);
    }
    if (fieldMatchesToken(idx.notesFolded, idx.notesPlain, token, plainToken)) {
      tokenDirectScore = Math.max(tokenDirectScore, 20);
    }
    if (idx.hoursFolded.includes(token)) {
      tokenDirectScore = Math.max(tokenDirectScore, 14);
    }

    const tokenCats = getTokenCategories(token);
    const matchesPointCategory = tokenCats.includes(idx.point.category);

    if (genericForPointCat) {
      // Pure category intent (e.g. "hospital", "water", "waerme", "leuchtturm"):
      // Give every point in that category equal priority so walking distance orders results!
      matchedTokenCount++;
      hasGenericCategoryMatch = true;
      score += 24;
    } else if (tokenDirectScore > 0) {
      matchedTokenCount++;
      hasSpecificDirectMatch = true;
      score += tokenDirectScore;
    } else if (matchesPointCategory) {
      matchedTokenCount++;
      hasSynonymFallbackMatch = true;
      score += 12;
    } else if (
      idx.categoryLabelFolded.includes(token) ||
      idx.allPlain.includes(plainToken)
    ) {
      matchedTokenCount++;
      hasSynonymFallbackMatch = true;
      score += 12;
    }
  }

  if (matchedTokenCount === 0) {
    return { matchedTokenCount: 0, tier: 0, score: 0 };
  }

  // Phrase bonus for multi-word specific searches (e.g. "rotes rathaus", "kottbusser tor")
  if (tokens.length > 1 && normalizedQuery.length >= 4) {
    const plainQuery = collapseUmlautDigraphs(normalizedQuery);
    if (
      idx.nameFolded.includes(normalizedQuery) ||
      idx.namePlain.includes(plainQuery) ||
      idx.addressFolded.includes(normalizedQuery) ||
      idx.addressPlain.includes(plainQuery)
    ) {
      score += 30;
      hasSpecificDirectMatch = true;
    }
  }

  let tier = 1;
  if (hasSpecificDirectMatch) {
    tier = 3;
  } else if (hasGenericCategoryMatch) {
    tier = 2;
  } else if (hasSynonymFallbackMatch) {
    tier = 1;
  }

  return { matchedTokenCount, tier, score };
}

/**
 * In-memory offline store for Lantern's bundled Berlin Blackout Map dataset.
 */
export class OfflineBerlinMapStore {
  private readonly dataset: BerlinMapDataset;
  private readonly pointsById: Map<string, BerlinMapPoint>;
  private readonly indexedPoints: IndexedBerlinPoint[];

  constructor(dataset: BerlinMapDataset) {
    this.dataset = dataset;
    this.pointsById = new Map<string, BerlinMapPoint>();
    this.indexedPoints = [];

    for (const point of dataset.points) {
      this.pointsById.set(point.id, point);
      this.indexedPoints.push(buildPointIndex(point));
    }
  }

  getDataset(): BerlinMapDataset {
    return this.dataset;
  }

  getBounds(): BerlinMapBounds {
    return this.dataset.bounds;
  }

  getEmergencyRadio(): BerlinRadioStation[] {
    return [...this.dataset.emergency_radio];
  }

  getReferenceAreas(): BerlinReferenceArea[] {
    return [...this.dataset.reference_areas];
  }

  getDefaultReferenceArea(): BerlinReferenceArea {
    const delta = this.dataset.reference_areas.find(
      (area) => area.id === "neukoelln-delta"
    );
    if (delta) {
      return delta;
    }
    return this.dataset.reference_areas[0] ?? DEFAULT_FALLBACK_AREA;
  }

  getPoint(id: string): BerlinMapPoint | null {
    return this.pointsById.get(id) ?? null;
  }

  listPoints(): BerlinMapPoint[] {
    return [...this.dataset.points];
  }

  getCategories(): BerlinCategoryMeta[] {
    const counts: Record<BerlinMapCategory, number> = {
      water: 0,
      hub: 0,
      shelter: 0,
      medical: 0,
      power: 0,
    };

    for (const point of this.dataset.points) {
      if (point.category in counts) {
        counts[point.category]++;
      }
    }

    return BERLIN_CATEGORY_ORDER.map((categoryId) => {
      const def = BERLIN_CATEGORY_DEFINITIONS[categoryId];
      return {
        ...def,
        count: counts[categoryId],
      };
    });
  }

  /**
   * Enriches a single point with distance, walking minutes, and compass bearing
   * relative to the provided origin (defaults to `getDefaultReferenceArea()`).
   */
  annotatePoint(
    point: BerlinMapPoint,
    origin?: GeoCoordinate
  ): BerlinPointWithDistance {
    const refOrigin = origin ?? this.getDefaultReferenceArea();
    const distanceMeters = Math.round(
      haversineMeters(refOrigin, { lat: point.lat, lng: point.lng })
    );
    const walkingMinutes = estimateWalkingMinutes(distanceMeters);
    const bearing = computeCompassBearing(refOrigin, {
      lat: point.lat,
      lng: point.lng,
    });

    return {
      point,
      distanceMeters,
      walkingMinutes,
      bearingDegrees: bearing.degrees,
      compass: bearing.compass,
      formattedDistance: formatDistance(distanceMeters),
    };
  }

  getPointWithDistance(
    id: string,
    origin?: GeoCoordinate
  ): BerlinPointWithDistance | null {
    const point = this.getPoint(id);
    if (!point) return null;
    return this.annotatePoint(point, origin);
  }

  /**
   * Filters Berlin points by category, district, and bilingual query, attaches
   * distance/walking/compass info relative to `origin ?? defaultArea`, and
   * returns sorted results.
   */
  queryPoints(options?: BerlinMapQueryOptions): BerlinPointWithDistance[] {
    const category = options?.category ?? "all";
    const origin = options?.origin ?? this.getDefaultReferenceArea();
    const districtFilter = options?.district
      ? normalizeMapQuery(options.district)
      : "";
    const districtPlain = options?.district
      ? normalizePlainAscii(options.district)
      : "";
    const expanded = options?.query ? expandMapQuery(options.query) : null;
    const hasQuery = Boolean(expanded && expanded.tokens.length > 0);

    const candidates: Array<{
      annotated: BerlinPointWithDistance;
      match: QueryMatchScore;
    }> = [];

    for (const idx of this.indexedPoints) {
      if (category !== "all" && idx.point.category !== category) {
        continue;
      }

      if (districtFilter) {
        const matchesDistrict =
          idx.districtFolded.includes(districtFilter) ||
          idx.districtPlain.includes(districtPlain) ||
          districtFilter.includes(idx.districtFolded);
        if (!matchesDistrict) {
          continue;
        }
      }

      if (hasQuery && expanded) {
        const match = scoreIndexedPoint(idx, expanded);
        if (match.matchedTokenCount === 0) {
          continue;
        }
        candidates.push({
          annotated: this.annotatePoint(idx.point, origin),
          match,
        });
      } else {
        candidates.push({
          annotated: this.annotatePoint(idx.point, origin),
          match: { matchedTokenCount: 0, tier: 0, score: 0 },
        });
      }
    }

    let filtered = candidates;
    if (hasQuery && expanded && expanded.tokens.length > 1) {
      // Prefer points matching ALL meaningful query tokens (e.g. "water kreuzberg")
      const fullTokenMatches = candidates.filter(
        (c) => c.match.matchedTokenCount === expanded.tokens.length
      );
      if (fullTokenMatches.length > 0) {
        filtered = fullTokenMatches;
      }
    }

    if (hasQuery) {
      filtered.sort((a, b) => {
        if (b.match.matchedTokenCount !== a.match.matchedTokenCount) {
          return b.match.matchedTokenCount - a.match.matchedTokenCount;
        }
        if (b.match.tier !== a.match.tier) {
          return b.match.tier - a.match.tier;
        }
        // Within generic category intent (tier 2), sort purely by walking distance.
        // Within specific text matches (tier 3), break large relevance gaps first, then distance.
        if (a.match.tier === 3 && Math.abs(b.match.score - a.match.score) >= 10) {
          return b.match.score - a.match.score;
        }
        if (a.annotated.distanceMeters !== b.annotated.distanceMeters) {
          return a.annotated.distanceMeters - b.annotated.distanceMeters;
        }
        return a.annotated.point.id.localeCompare(b.annotated.point.id);
      });
    } else {
      filtered.sort((a, b) => {
        if (a.annotated.distanceMeters !== b.annotated.distanceMeters) {
          return a.annotated.distanceMeters - b.annotated.distanceMeters;
        }
        return a.annotated.point.id.localeCompare(b.annotated.point.id);
      });
    }

    const results = filtered.map((item) => item.annotated);
    if (typeof options?.limit === "number" && options.limit >= 0) {
      return results.slice(0, options.limit);
    }
    return results;
  }

  /**
   * Returns the single nearest Berlin point for each populated category.
   */
  getNearestByCategory(
    origin: GeoCoordinate
  ): Partial<Record<BerlinMapCategory, BerlinPointWithDistance>> {
    const nearest: Partial<Record<BerlinMapCategory, BerlinPointWithDistance>> =
      {};

    for (const point of this.dataset.points) {
      const candidate = this.annotatePoint(point, origin);
      const current = nearest[point.category];
      if (!current || candidate.distanceMeters < current.distanceMeters) {
        nearest[point.category] = candidate;
      }
    }

    return nearest;
  }
}
