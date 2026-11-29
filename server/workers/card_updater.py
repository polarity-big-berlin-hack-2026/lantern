"""Stage 2: Match Tavily findings to existing cards (or draft new cards) and bump versions.

Validates every proposed card update against contracts/card.schema.json before writing to storage.
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parents[2]
SCHEMA_PATH = ROOT_DIR / "contracts" / "card.schema.json"


def _validate_card(card: dict[str, Any]) -> None:
    import jsonschema  # type: ignore

    with SCHEMA_PATH.open("r", encoding="utf-8") as fh:
        schema = json.load(fh)
    jsonschema.Draft202012Validator(schema).validate(card)


def match_finding_to_card(
    finding: dict[str, Any], cards: list[dict[str, Any]]
) -> dict[str, Any] | None:
    """Lightweight keyword overlap matcher; Person 3 can upgrade with an LLM card drafter."""
    haystack = f"{finding.get('title', '')} {finding.get('snippet', '')}".lower()
    best_card = None
    best_hits = 0
    for card in cards:
        hits = sum(1 for kw in card.get("keywords", []) if kw.lower() in haystack)
        if hits > best_hits:
            best_hits = hits
            best_card = card
    return best_card if best_hits >= 2 else None


def apply_tavily_updates(
    findings: list[dict[str, Any]],
    store: Any,
    dry_run: bool = False,
) -> list[dict[str, Any]]:
    """Attach newly discovered authoritative HTTPS sources to matching cards and bump versions."""
    _, current_cards = store.list_cards(since_version=0)
    updated: list[dict[str, Any]] = []
    now_iso = datetime.now(timezone.utc).isoformat()

    for finding in findings:
        url = str(finding.get("url", "")).strip()
        if not url or not url.startswith("https://"):
            continue
        card = match_finding_to_card(finding, current_cards)
        if card is None:
            continue

        existing_urls = {s.get("url") for s in card.get("sources", [])}
        if url in existing_urls:
            continue

        new_card = json.loads(json.dumps(card))
        new_card["version"] = int(card.get("version", 1)) + 1
        new_card["updated_at"] = now_iso
        new_card["sources"].append(
            {
                "name": (finding.get("title") or "Tavily Discovery")[:120],
                "url": url,
                "retrieved_at": now_iso,
            }
        )

        _validate_card(new_card)
        if not dry_run:
            store.upsert_card(new_card)
        # Keep in-batch card list fresh so multiple findings for the same card accumulate cleanly
        for idx, existing in enumerate(current_cards):
            if existing.get("card_id") == new_card["card_id"]:
                current_cards[idx] = new_card
                break
        updated.append(
            {
                "card_id": new_card["card_id"],
                "new_version": new_card["version"],
                "source_url": url,
                "dry_run": dry_run,
            }
        )

    return updated
