#!/usr/bin/env python3
"""Validate the offline Berlin blackout POI dataset against shared schema, bounds, and taxonomy contracts."""

from __future__ import annotations

import json
import math
import re
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
POINTS_PATH = ROOT / "data" / "berlin-map" / "points.json"
TAXONOMY_PATH = ROOT / "contracts" / "taxonomy.json"

EXPECTED_BOUNDS = {
    "minLat": 52.39,
    "maxLat": 52.61,
    "minLng": 13.159,
    "maxLng": 13.641,
    "imageWidth": 2400,
    "imageHeight": 1800,
}

SAFE_LAT_MIN = 52.400
SAFE_LAT_MAX = 52.600
SAFE_LNG_MIN = 13.175
SAFE_LNG_MAX = 13.625

ALLOWED_CATEGORIES = ("water", "hub", "shelter", "medical", "power")
SLUG_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")

OFFICIAL_BEZIRKE = {
    "Mitte",
    "Friedrichshain-Kreuzberg",
    "Pankow",
    "Charlottenburg-Wilmersdorf",
    "Spandau",
    "Steglitz-Zehlendorf",
    "Tempelhof-Schöneberg",
    "Neukölln",
    "Treptow-Köpenick",
    "Marzahn-Hellersdorf",
    "Lichtenberg",
    "Reinickendorf",
}


def is_number(value: object) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value))


def is_non_empty_str(value: object) -> bool:
    return isinstance(value, str) and len(value.strip()) > 0


def load_taxonomy_ids(path: Path) -> set[str]:
    if not path.exists():
        raise FileNotFoundError(f"Taxonomy file not found: {path}")
    data = json.loads(path.read_text(encoding="utf-8"))
    cards = data.get("cards", [])
    return {c["card_id"] for c in cards if isinstance(c, dict) and isinstance(c.get("card_id"), str)}


def validate_dataset(points_path: Path = POINTS_PATH, taxonomy_path: Path = TAXONOMY_PATH) -> int:
    errors: list[str] = []

    if not points_path.exists():
        print(f"ERROR: Dataset not found: {points_path}", file=sys.stderr)
        return 1

    try:
        dataset = json.loads(points_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        print(f"ERROR: Invalid JSON in {points_path}: {exc}", file=sys.stderr)
        return 1

    if not isinstance(dataset, dict):
        print("ERROR: Root JSON value must be an object.", file=sys.stderr)
        return 1

    valid_card_ids = load_taxonomy_ids(taxonomy_path)

    # Top-level metadata
    if dataset.get("version") != 1:
        errors.append(f"Top-level 'version' must be 1, got {dataset.get('version')!r}")
    if dataset.get("city") != "Berlin":
        errors.append(f"Top-level 'city' must be 'Berlin', got {dataset.get('city')!r}")
    if not is_non_empty_str(dataset.get("updated_at")):
        errors.append("Top-level 'updated_at' must be a non-empty ISO timestamp string.")

    # Exact shared bounds contract
    bounds = dataset.get("bounds")
    if not isinstance(bounds, dict):
        errors.append("Top-level 'bounds' must be an object.")
    else:
        for key, expected in EXPECTED_BOUNDS.items():
            actual = bounds.get(key)
            if not is_number(actual) or abs(float(actual) - float(expected)) > 1e-9:
                errors.append(f"bounds.{key} must equal {expected}, got {actual!r}")

    # Emergency radio stations
    radio = dataset.get("emergency_radio")
    if not isinstance(radio, list) or len(radio) < 3:
        errors.append("Top-level 'emergency_radio' must contain at least 3 stations.")
    else:
        for idx, station in enumerate(radio):
            if not isinstance(station, dict):
                errors.append(f"emergency_radio[{idx}] must be an object.")
                continue
            for field in ("station", "frequency_fm", "notes"):
                if not is_non_empty_str(station.get(field)):
                    errors.append(f"emergency_radio[{idx}].{field} must be a non-empty string.")

    # Reference areas
    ref_areas = dataset.get("reference_areas")
    ref_ids: set[str] = set()
    ref_districts: set[str] = set()
    if not isinstance(ref_areas, list) or len(ref_areas) < 12:
        errors.append("Top-level 'reference_areas' must contain at least 12 Berlin areas.")
    else:
        for idx, area in enumerate(ref_areas):
            if not isinstance(area, dict):
                errors.append(f"reference_areas[{idx}] must be an object.")
                continue
            aid = area.get("id")
            if not is_non_empty_str(aid) or not SLUG_RE.match(aid):
                errors.append(f"reference_areas[{idx}].id must be a lowercase kebab-case slug, got {aid!r}")
            elif aid in ref_ids:
                errors.append(f"Duplicate reference area id: {aid!r}")
            else:
                ref_ids.add(aid)

            if not is_non_empty_str(area.get("name")):
                errors.append(f"reference_areas[{idx}].name must be non-empty.")

            district = area.get("district")
            if district not in OFFICIAL_BEZIRKE:
                errors.append(f"reference_areas[{idx}].district {district!r} is not one of Berlin's 12 official Bezirke.")
            else:
                ref_districts.add(district)

            lat = area.get("lat")
            lng = area.get("lng")
            if not is_number(lat) or not (SAFE_LAT_MIN <= float(lat) <= SAFE_LAT_MAX):
                errors.append(
                    f"reference_areas[{idx}] ({aid}) lat={lat!r} outside safe map bounds [{SAFE_LAT_MIN}, {SAFE_LAT_MAX}]."
                )
            if not is_number(lng) or not (SAFE_LNG_MIN <= float(lng) <= SAFE_LNG_MAX):
                errors.append(
                    f"reference_areas[{idx}] ({aid}) lng={lng!r} outside safe map bounds [{SAFE_LNG_MIN}, {SAFE_LNG_MAX}]."
                )

        if "neukoelln-delta" not in ref_ids:
            errors.append("reference_areas must include default area id 'neukoelln-delta'.")
        missing_ref_bezirke = OFFICIAL_BEZIRKE - ref_districts
        if missing_ref_bezirke:
            errors.append(f"reference_areas missing Berlin Bezirke: {sorted(missing_ref_bezirke)}")

    # Points validation
    points = dataset.get("points")
    point_ids: set[str] = set()
    coords_seen: dict[tuple[float, float], str] = {}
    category_counts: Counter[str] = Counter()
    district_counts: Counter[str] = Counter()
    linked_cards = 0

    if not isinstance(points, list) or len(points) < 60:
        errors.append("Top-level 'points' must contain at least 60 Berlin POIs.")
    else:
        for idx, pt in enumerate(points):
            if not isinstance(pt, dict):
                errors.append(f"points[{idx}] must be an object.")
                continue

            pid = pt.get("id")
            if not is_non_empty_str(pid) or not SLUG_RE.match(pid):
                errors.append(f"points[{idx}].id must be a lowercase kebab-case slug, got {pid!r}")
            elif pid in point_ids:
                errors.append(f"Duplicate point id: {pid!r}")
            else:
                point_ids.add(pid)

            for req_str in ("name", "german_type", "address", "blackout_notes", "hours", "verified_source"):
                if not is_non_empty_str(pt.get(req_str)):
                    errors.append(f"points[{idx}] ({pid}).{req_str} must be a non-empty string.")

            cat = pt.get("category")
            if cat not in ALLOWED_CATEGORIES:
                errors.append(f"points[{idx}] ({pid}).category must be one of {ALLOWED_CATEGORIES}, got {cat!r}")
            else:
                category_counts[cat] += 1

            district = pt.get("district")
            if district not in OFFICIAL_BEZIRKE:
                errors.append(f"points[{idx}] ({pid}).district {district!r} is not one of Berlin's 12 official Bezirke.")
            else:
                district_counts[district] += 1

            lat = pt.get("lat")
            lng = pt.get("lng")
            if not is_number(lat) or not (SAFE_LAT_MIN <= float(lat) <= SAFE_LAT_MAX):
                errors.append(
                    f"points[{idx}] ({pid}) lat={lat!r} outside safe map bounds [{SAFE_LAT_MIN}, {SAFE_LAT_MAX}]."
                )
            if not is_number(lng) or not (SAFE_LNG_MIN <= float(lng) <= SAFE_LNG_MAX):
                errors.append(
                    f"points[{idx}] ({pid}) lng={lng!r} outside safe map bounds [{SAFE_LNG_MIN}, {SAFE_LNG_MAX}]."
                )
            if is_number(lat) and is_number(lng):
                coord_key = (round(float(lat), 5), round(float(lng), 5))
                if coord_key in coords_seen:
                    errors.append(
                        f"Exact duplicate coordinates {coord_key} shared by {coords_seen[coord_key]!r} and {pid!r}."
                    )
                else:
                    coords_seen[coord_key] = str(pid)

            services = pt.get("services")
            if not isinstance(services, list) or len(services) == 0 or not all(is_non_empty_str(s) for s in services):
                errors.append(f"points[{idx}] ({pid}).services must be a non-empty list of strings.")

            related_card_id = pt.get("related_card_id")
            if related_card_id is not None:
                if not is_non_empty_str(related_card_id) or related_card_id not in valid_card_ids:
                    errors.append(
                        f"points[{idx}] ({pid}).related_card_id {related_card_id!r} not found in contracts/taxonomy.json."
                    )
                else:
                    linked_cards += 1

        for cat in ALLOWED_CATEGORIES:
            if category_counts[cat] == 0:
                errors.append(f"Category {cat!r} has 0 points; all 5 categories must be non-empty.")

        missing_point_bezirke = OFFICIAL_BEZIRKE - set(district_counts.keys())
        if missing_point_bezirke:
            errors.append(f"POIs missing coverage for Berlin Bezirke: {sorted(missing_point_bezirke)}")

    if errors:
        print(f"VALIDATION FAILED ({len(errors)} error(s)):", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    # Clean summary breakdown table
    print("Berlin Offline Blackout Map Validation: PASS (0 errors)")
    print(f"  Dataset:         {points_path.relative_to(ROOT)}")
    print(f"  Total POIs:      {len(points)} ({linked_cards} linked to taxonomy cards)")
    print(f"  Reference areas: {len(ref_areas)} (covering {len(ref_districts)}/12 Bezirke)")
    print(f"  FM radio list:   {len(radio)} stations")
    print()
    print("  Category Breakdown:")
    print(f"  {'Category':<12} {'Count':>5}")
    print(f"  {'-' * 12} {'-' * 5}")
    for cat in ALLOWED_CATEGORIES:
        print(f"  {cat:<12} {category_counts[cat]:>5}")
    print(f"  {'-' * 12} {'-' * 5}")
    print(f"  {'TOTAL':<12} {sum(category_counts.values()):>5}")
    print()
    print("  District Breakdown (12/12 Bezirke):")
    for district in sorted(district_counts.keys()):
        print(f"  {district:<28} {district_counts[district]:>3}")

    return 0


if __name__ == "__main__":
    sys.exit(validate_dataset())
