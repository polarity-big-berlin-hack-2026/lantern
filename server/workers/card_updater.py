"""Stage 2: Match Tavily findings to existing cards AND synthesize breaking 'News Alert' cards via Gemini.

Validates every proposed card against contracts/card.schema.json and decision-tree graph
invariants before writing to storage.
"""

from __future__ import annotations

import json
import os
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import httpx

ROOT_DIR = Path(__file__).resolve().parents[2]
SCHEMA_PATH = ROOT_DIR / "contracts" / "card.schema.json"

ALLOWED_CATEGORIES = {
    "cardiac_respiratory",
    "trauma_bleeding",
    "medical_acute",
    "environmental_exposure",
    "toxicology_bites",
    "fire_hazmat_electrical",
    "natural_disaster",
    "water_rescue",
    "safety_crisis",
}

GEMINI_MODEL = os.getenv("GEMINI_CARD_MODEL", "gemini-4-neon")
GEMINI_API_URL = (
    f"https://generativelanguage.googleapis.com/v1beta/models/{GEMINI_MODEL}:generateContent"
)


def _validate_card(card: dict[str, Any]) -> None:
    import jsonschema  # type: ignore

    with SCHEMA_PATH.open("r", encoding="utf-8") as fh:
        schema = json.load(fh)
    jsonschema.Draft202012Validator(schema).validate(card)

    # Verify decision-tree graph integrity (root exists, all next_node_ids exist, >=1 terminal)
    dt = card["decision_tree"]
    nodes = dt["nodes"]
    root_id = dt["root_node_id"]
    if root_id not in nodes:
        raise ValueError(f"root_node_id '{root_id}' missing from decision_tree.nodes")
    has_terminal = False
    for nid, node in nodes.items():
        if node.get("id") != nid:
            raise ValueError(f"Node key '{nid}' != node.id '{node.get('id')}'")
        if node.get("type") == "terminal":
            has_terminal = True
        for opt in node.get("options") or []:
            nxt = opt.get("next_node_id")
            if nxt not in nodes:
                raise ValueError(f"Node '{nid}' references unknown next_node_id '{nxt}'")
    if not has_terminal:
        raise ValueError("Decision tree must have at least one terminal node")
    for src in card.get("sources", []):
        if not str(src.get("url", "")).startswith("https://"):
            raise ValueError("All card sources must use HTTPS URLs")


def match_finding_to_card(
    finding: dict[str, Any], cards: list[dict[str, Any]]
) -> dict[str, Any] | None:
    """Lightweight keyword overlap matcher for attaching authoritative sources to existing cards."""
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


def _sanitize_news_slug(raw_id: str) -> str:
    slug = re.sub(r"[^a-z0-9-]+", "-", raw_id.lower()).strip("-")
    slug = re.sub(r"-{2,}", "-", slug)
    if not slug.startswith("news-"):
        slug = f"news-{slug}" if slug else "news-emergency-alert"
    return slug[:60].rstrip("-")


def _call_gemini_for_news_cards(
    news_findings: list[dict[str, Any]],
    existing_ids: list[str],
    max_new_cards: int,
    api_key: str,
) -> list[dict[str, Any]]:
    """Invoke Gemini 2.5 Flash (JSON mode) to draft actionable EmergencyPlanCard objects from news."""
    now_iso = datetime.now(timezone.utc).isoformat()
    compact_articles = [
        {
            "title": str(f.get("title", ""))[:160],
            "url": str(f.get("url", "")),
            "published_date": str(f.get("published_date", ""))[:32],
            "snippet": str(f.get("snippet", ""))[:500],
        }
        for f in news_findings[:8]
        if str(f.get("url", "")).startswith("https://")
    ]
    if not compact_articles:
        return []

    prompt = (
        "You are an emergency preparedness editor for Lantern, an offline first-response mobile app.\n"
        f"Given the recent emergency news articles below, create up to {max_new_cards} concise, "
        "clinically safe, actionable EmergencyPlanCard JSON object(s) ONLY if the news describes a real "
        "ongoing hazard, severe weather alert, evacuation advisory, outbreak, or public safety threat "
        "where civilians benefit from step-by-step guidance.\n"
        "Return ONLY a JSON object of shape {\"cards\": [ ... ]}. If no article is a real actionable "
        "civilian emergency alert, return {\"cards\": []}.\n\n"
        "Strict schema rules for each card:\n"
        "- card_id: kebab-case starting with 'news-' (e.g. 'news-storm-flood-advisory'), lowercase [a-z0-9-]\n"
        "- version: 1\n"
        "- title: starts with 'News Alert: ' (max 95 chars)\n"
        f"- category: MUST be one of {sorted(ALLOWED_CATEGORIES)}\n"
        "- severity: 'critical' | 'high' | 'moderate'\n"
        "- summary: 1-2 crisp sentences (20-240 chars)\n"
        "- call_emergency_immediately: boolean\n"
        "- keywords: 6 to 12 lowercase search keywords including event, hazard, and region terms\n"
        "- do_not: 2 to 4 short safety warnings\n"
        "- decision_tree: {\"root_node_id\": \"scene_safety\", \"nodes\": { ... }} with 4 to 5 nodes:\n"
        "    - Every node id uses snake_case [a-z0-9_] and matches its key in nodes\n"
        "    - Root node MUST be 'scene_safety' (type 'question') confirming immediate danger first\n"
        "    - Each node has id, type ('question'|'action'|'terminal'), headline (<=90 chars), "
        "instruction (<=220 chars, crisp & calm), optional warning (<=200 chars), "
        "call_emergency_prompt (bool), and options ([{\"label\": <=70 chars, \"next_node_id\": ..., "
        "\"style\": 'primary'|'danger'|'secondary'}]; empty list [] for terminal nodes)\n"
        "    - At least 1 terminal node; every next_node_id MUST exist in nodes\n"
        "- sources: 1 to 3 objects {\"name\": ..., \"url\": ..., \"retrieved_at\": \"" + now_iso + "\"}; "
        "use ONLY exact HTTPS URLs from the provided articles\n"
        f"- updated_at: \"{now_iso}\"\n"
        f"- Avoid duplicating existing card_ids: {existing_ids[:60]}\n\n"
        f"Recent news articles:\n{json.dumps(compact_articles, ensure_ascii=False)}"
    )

    resp = httpx.post(
        GEMINI_API_URL,
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": api_key,
        },
        json={
            "contents": [{"role": "user", "parts": [{"text": prompt}]}],
            "generationConfig": {
                "responseMimeType": "application/json",
                "temperature": 0.2,
                "maxOutputTokens": 4096,
            },
        },
        timeout=90.0,
    )
    resp.raise_for_status()
    data = resp.json()
    text = (
        data.get("candidates", [{}])[0]
        .get("content", {})
        .get("parts", [{}])[0]
        .get("text", "")
        .strip()
    )
    if not text:
        return []
    parsed = json.loads(text)
    cards = parsed.get("cards", []) if isinstance(parsed, dict) else []
    return cards if isinstance(cards, list) else []


def draft_news_cards_with_gemini(
    news_findings: list[dict[str, Any]],
    store: Any,
    dry_run: bool = False,
    max_new_cards: int = 1,
) -> dict[str, Any]:
    """Draft, validate, and upsert breaking 'News Alert' emergency cards using Gemini 2.5 Flash."""
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not api_key:
        return {
            "status": "skipped",
            "reason": "GEMINI_API_KEY is not set in environment",
            "created": [],
            "rejected": [],
        }
    if not news_findings or max_new_cards <= 0:
        return {"status": "skipped", "reason": "no news findings to draft", "created": [], "rejected": []}

    _, existing_cards = store.list_cards(since_version=0)
    existing_map = {c["card_id"]: c for c in existing_cards}
    allowed_urls = {
        str(f.get("url", "")).strip()
        for f in news_findings
        if str(f.get("url", "")).startswith("https://")
    }
    now_iso = datetime.now(timezone.utc).isoformat()

    try:
        drafted = _call_gemini_for_news_cards(
            news_findings=news_findings,
            existing_ids=sorted(existing_map.keys()),
            max_new_cards=max_new_cards,
            api_key=api_key,
        )
    except Exception as exc:
        return {"status": "error", "reason": str(exc)[:300], "created": [], "rejected": []}

    created: list[dict[str, Any]] = []
    rejected: list[dict[str, str]] = []

    for raw_card in drafted[:max_new_cards]:
        if not isinstance(raw_card, dict):
            continue
        card = json.loads(json.dumps(raw_card))
        card["card_id"] = _sanitize_news_slug(str(card.get("card_id", "")))
        if card["card_id"] in existing_map:
            card["version"] = int(existing_map[card["card_id"]].get("version", 1)) + 1
        else:
            card["version"] = 1
        card["updated_at"] = now_iso
        if not str(card.get("title", "")).startswith("News Alert:"):
            card["title"] = f"News Alert: {str(card.get('title', 'Emergency Advisory')).strip()}"[:100]

        # Enforce source URLs strictly come from the Tavily news batch (no hallucinated URLs)
        verified_sources = [
            {
                "name": str(s.get("name", "News Source"))[:120],
                "url": str(s.get("url", "")).strip(),
                "retrieved_at": now_iso,
            }
            for s in (card.get("sources") or [])
            if isinstance(s, dict) and str(s.get("url", "")).strip() in allowed_urls
        ]
        if not verified_sources and news_findings:
            first = news_findings[0]
            verified_sources = [
                {
                    "name": str(first.get("title", "Emergency News"))[:120],
                    "url": str(first.get("url", "")).strip(),
                    "retrieved_at": now_iso,
                }
            ]
        card["sources"] = verified_sources

        # Strip any disallowed top-level properties before schema validation
        allowed_top_keys = {
            "card_id", "version", "title", "category", "severity", "summary",
            "call_emergency_immediately", "keywords", "do_not", "decision_tree",
            "sources", "updated_at",
        }
        card = {k: v for k, v in card.items() if k in allowed_top_keys}

        try:
            _validate_card(card)
        except Exception as exc:
            rejected.append({"card_id": card.get("card_id", "?"), "error": str(exc)[:240]})
            continue

        if not dry_run:
            store.upsert_card(card)
        created.append(
            {
                "card_id": card["card_id"],
                "title": card["title"],
                "category": card["category"],
                "severity": card["severity"],
                "version": card["version"],
                "sources": [s["url"] for s in card["sources"]],
                "dry_run": dry_run,
            }
        )

    return {
        "status": "ok",
        "model": GEMINI_MODEL,
        "created": created,
        "rejected": rejected,
    }


def expire_stale_news_cards(
    store: Any,
    ttl_days: int | None = None,
    max_active: int | None = None,
    dry_run: bool = False,
) -> list[dict[str, Any]]:
    """Soft-delete expired 'news-*' cards older than ttl_days or exceeding max_active.

    Core evergreen emergency cards (non-'news-*') are never expired. Tombstones are
    propagated to mobile clients via `/api/sync` `deleted_card_ids`.
    """
    days = ttl_days if ttl_days is not None else int(os.getenv("NEWS_CARD_TTL_DAYS", "7"))
    cap = max_active if max_active is not None else int(os.getenv("MAX_ACTIVE_NEWS_CARDS", "5"))
    cutoff = datetime.now(timezone.utc) - timedelta(days=max(1, days))

    _, active_cards = store.list_cards(since_version=0)
    news_cards: list[tuple[datetime, dict[str, Any]]] = []
    for card in active_cards:
        cid = str(card.get("card_id", ""))
        if not cid.startswith("news-"):
            continue
        raw_ts = str(card.get("updated_at", "")).replace("Z", "+00:00")
        try:
            ts = datetime.fromisoformat(raw_ts)
            if ts.tzinfo is None:
                ts = ts.replace(tzinfo=timezone.utc)
        except Exception:
            ts = datetime.min.replace(tzinfo=timezone.utc)
        news_cards.append((ts, card))

    # Sort newest first so overflow cap retires the oldest news cards
    news_cards.sort(key=lambda pair: pair[0], reverse=True)
    expired: list[dict[str, Any]] = []
    for idx, (ts, card) in enumerate(news_cards):
        cid = card["card_id"]
        reason = None
        if ts < cutoff:
            reason = f"older_than_{days}d"
        elif cap > 0 and idx >= cap:
            reason = f"exceeds_max_active_{cap}"
        if reason is None:
            continue
        if not dry_run:
            store.soft_delete_card(cid)
        expired.append({"card_id": cid, "reason": reason, "dry_run": dry_run})

    return expired
