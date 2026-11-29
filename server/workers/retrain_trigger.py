"""Stage 3: Trigger Distil Labs synthetic-data expansion + SLM retraining when cards change.

Builds an updated job_description including any newly created 'news-*' cards so the
next fine-tuned SmolLM2-135M LoRA routes panicked prompts directly to them.
Reads DISTIL_API_KEY / DISTIL_BASE_DATASET_ID strictly from environment variables.
"""

from __future__ import annotations

import os
from typing import Any

import httpx


def build_updated_job_description(all_cards: list[dict[str, Any]]) -> dict[str, str]:
    """Build the canonical Distil Labs job_description JSON covering all active cards."""
    card_ids = [c["card_id"] for c in all_cards if c.get("card_id")]
    catalog_block = "Valid card_ids:\n" + "\n".join(f"- {cid}" for cid in card_ids)
    task_description = (
        "You are an offline first-response emergency router. "
        'Given a user\'s description of a situation, output ONLY a valid JSON object of the exact form '
        '{"card_ids": ["<id1>", ...]} containing 1 to 3 matching card_ids from the list below, '
        "ordered from most urgent/relevant to least. "
        "Return only 1 card when a single card covers the situation; add a 2nd or 3rd card ONLY when "
        "the user explicitly describes an additional distinct emergency. "
        "Use ONLY exact card_ids from this list. "
        'If the input is clearly not an emergency, return {"card_ids": []}.\n\n'
        + catalog_block
    )
    return {
        "task_description": task_description,
        "llm_as_a_judge_instructions": (
            "Output <score>good</score> if the prediction is valid JSON of the form "
            '{"card_ids": [...]} using only exact card_ids from the catalog and including the most '
            "urgent applicable emergency card (or [] for non-emergencies). Otherwise output <score>bad</score>."
        ),
    }


def trigger_distil_retrain(
    cards_version: int,
    reason: str,
    dry_run: bool = True,
    new_cards: list[dict[str, Any]] | None = None,
    all_cards: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Submit a Distil Labs synthetic-data expansion job for newly added/updated cards."""
    api_key = os.getenv("DISTIL_API_KEY", "").strip()
    dataset_id = os.getenv("DISTIL_BASE_DATASET_ID", "").strip()
    api_base = os.getenv("DISTIL_API_BASE_URL", "https://api.distillabs.ai").rstrip("/")

    new_card_ids = [c["card_id"] for c in (new_cards or []) if c.get("card_id")]
    job_desc = build_updated_job_description(all_cards) if all_cards else None

    if not api_key or not dataset_id:
        return {
            "triggered": False,
            "status": "skipped",
            "reason": "DISTIL_API_KEY or DISTIL_BASE_DATASET_ID not set in environment",
            "cards_version": cards_version,
            "new_card_ids": new_card_ids,
            "catalog_size": len(all_cards) if all_cards else 0,
        }

    if dry_run:
        return {
            "triggered": False,
            "status": "dry_run",
            "reason": reason,
            "dataset_id": dataset_id,
            "cards_version": cards_version,
            "new_card_ids": new_card_ids,
            "catalog_size": len(all_cards) if all_cards else 0,
        }

    # Build targeted synthgen override focusing on the newly created news cards
    expand_body: dict[str, Any] = {
        "from": dataset_id,
        "operation": "generate_synthetic_data_train",
    }
    if job_desc is not None:
        expand_body["job_description"] = job_desc
    if new_cards:
        expand_body["config"] = {
            "synthgen": {
                "train_generation_target": min(256, max(64, len(new_cards) * 64)),
                "mutators": [
                    {
                        "name": "new_news_cards",
                        "description": "Newly created breaking emergency news cards to route prompts to",
                        "values": [
                            f"an urgent user query matching {c['card_id']} ({c.get('title', '')})"
                            for c in new_cards
                        ],
                    }
                ],
            }
        }

    try:
        resp = httpx.post(
            f"{api_base}/datasets/from-datasets",
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            },
            json=expand_body,
            timeout=30.0,
        )
        payload = resp.json() if resp.headers.get("content-type", "").startswith("application/json") else {}
        return {
            "triggered": resp.is_success,
            "status": "submitted" if resp.is_success else "error",
            "http_status": resp.status_code,
            "expanded_dataset_id": payload.get("id"),
            "cards_version": cards_version,
            "new_card_ids": new_card_ids,
        }
    except Exception as exc:
        return {
            "triggered": False,
            "status": "error",
            "error": str(exc)[:240],
            "cards_version": cards_version,
            "new_card_ids": new_card_ids,
        }
