/**
 * Bundles the validated offline Berlin blackout map dataset from
 * ../../data/berlin-map/points.json into mobile/src/data/berlinMap.json
 * for 100% offline startup on the phone.
 *
 * Run whenever data/berlin-map/points.json changes:
 *   node mobile/scripts/bundle-berlin-map.mjs
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const repoRoot = path.resolve(__dirname, "..", "..");
const sourceFile = path.join(repoRoot, "data", "berlin-map", "points.json");
const outputDir = path.join(__dirname, "..", "src", "data");
const outputFile = path.join(outputDir, "berlinMap.json");

const ALLOWED_CATEGORIES = new Set(["water", "hub", "shelter", "medical", "power"]);
const SAFE_LAT_MIN = 52.4;
const SAFE_LAT_MAX = 52.6;
const SAFE_LNG_MIN = 13.175;
const SAFE_LNG_MAX = 13.625;

if (!fs.existsSync(sourceFile)) {
  console.error(`Berlin map dataset not found: ${sourceFile}`);
  process.exit(1);
}

const raw = JSON.parse(fs.readFileSync(sourceFile, "utf8"));

if (raw.version !== 1 || raw.city !== "Berlin") {
  throw new Error("Invalid Berlin map header: expected version=1 and city='Berlin'");
}

if (
  !raw.bounds ||
  raw.bounds.minLat !== 52.39 ||
  raw.bounds.maxLat !== 52.61 ||
  raw.bounds.minLng !== 13.159 ||
  raw.bounds.maxLng !== 13.641 ||
  raw.bounds.imageWidth !== 2400 ||
  raw.bounds.imageHeight !== 1800
) {
  throw new Error("Invalid Berlin map bounds: must match exact shared basemap contract");
}

if (!Array.isArray(raw.emergency_radio) || raw.emergency_radio.length < 3) {
  throw new Error("Invalid emergency_radio list in Berlin map dataset");
}

if (!Array.isArray(raw.reference_areas) || raw.reference_areas.length < 12) {
  throw new Error("Invalid reference_areas list in Berlin map dataset");
}

if (!Array.isArray(raw.points) || raw.points.length < 60) {
  throw new Error("Invalid points list in Berlin map dataset");
}

const seenIds = new Set();
const categoryCounts = new Map([
  ["water", 0],
  ["hub", 0],
  ["shelter", 0],
  ["medical", 0],
  ["power", 0],
]);

for (const area of raw.reference_areas) {
  if (!area.id || !area.name || !area.district) {
    throw new Error(`Invalid reference area entry: ${JSON.stringify(area)}`);
  }
  if (
    area.lat < SAFE_LAT_MIN ||
    area.lat > SAFE_LAT_MAX ||
    area.lng < SAFE_LNG_MIN ||
    area.lng > SAFE_LNG_MAX
  ) {
    throw new Error(`Reference area '${area.id}' coordinates out of safe bounds`);
  }
}

for (const point of raw.points) {
  if (!point.id || !point.name || !point.german_type || !point.address || !point.blackout_notes) {
    throw new Error(`Missing required fields in point '${point.id ?? "unknown"}'`);
  }
  if (seenIds.has(point.id)) {
    throw new Error(`Duplicate point id '${point.id}'`);
  }
  seenIds.add(point.id);

  if (!ALLOWED_CATEGORIES.has(point.category)) {
    throw new Error(`Invalid category '${point.category}' on point '${point.id}'`);
  }
  if (
    point.lat < SAFE_LAT_MIN ||
    point.lat > SAFE_LAT_MAX ||
    point.lng < SAFE_LNG_MIN ||
    point.lng > SAFE_LNG_MAX
  ) {
    throw new Error(`Point '${point.id}' coordinates (${point.lat}, ${point.lng}) out of safe bounds`);
  }
  if (!Array.isArray(point.services) || point.services.length === 0) {
    throw new Error(`Point '${point.id}' must include at least one service`);
  }
  categoryCounts.set(point.category, (categoryCounts.get(point.category) ?? 0) + 1);
}

for (const [cat, count] of categoryCounts.entries()) {
  if (count === 0) {
    throw new Error(`Category '${cat}' has zero points`);
  }
}

// Deterministic, compact JSON payload for small offline mobile bundle footprint
const bundled = {
  version: raw.version,
  city: raw.city,
  updated_at: raw.updated_at,
  bounds: raw.bounds,
  emergency_radio: raw.emergency_radio,
  reference_areas: raw.reference_areas,
  points: raw.points,
};

const serialized = JSON.stringify(bundled) + "\n";

fs.mkdirSync(outputDir, { recursive: true });
fs.writeFileSync(outputFile, serialized, "utf8");

const sizeKb = (Buffer.byteLength(serialized, "utf8") / 1024).toFixed(1);
const breakdown = [...categoryCounts.entries()]
  .map(([cat, count]) => `${cat}=${count}`)
  .join(", ");

console.log(
  `Bundled ${bundled.points.length} offline Berlin POIs (${breakdown}; ${bundled.reference_areas.length} areas; ${sizeKb} KB) -> ${outputFile}`
);
