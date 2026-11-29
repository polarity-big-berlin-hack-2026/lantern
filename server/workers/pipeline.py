"""Continuous update pipeline orchestrator for Lantern.

Runs the 4 stages end-to-end:
  1. Tavily emergency guideline & breaking news scan -> Postgres `knowledge_ingest`
  2. Existing-card source updates + Gemini 2.5 Flash 'News Alert' card creation -> Postgres `cards`
  3. Distil Labs retraining trigger (with updated card_id catalog) -> `model_releases`
  4. Push notification to registered apps -> Expo Push API

Triggered via:
  - Google Cloud Scheduler -> POST /api/pipeline/run (with X-Admin-Key)
  - CLI loop: python -m workers.pipeline --loop --interval-seconds 21600
"""

from __future__ import annotations

import argparse
import json
import os
import time
from datetime import datetime, timezone
from typing import Any

from app.store import store as default_store
from workers.card_updater import (
    apply_tavily_updates,
    draft_news_cards_with_gemini,
    expire_stale_news_cards,
)
from workers.notifier import notify_devices_of_update
from workers.retrain_trigger import trigger_distil_retrain
from workers.tavily_scanner import (
    DEFAULT_NEWS_TOPICS,
    DEFAULT_TOPICS,
    run_emergency_scan,
    run_news_scan,
)


def run_update_pipeline(
    store: Any = default_store,
    topics: list[str] | None = None,
    news_topics: list[str] | None = None,
    trigger: str = "api",
    dry_run: bool = False,
    include_news: bool = True,
    max_news_cards: int = 1,
    trigger_retrain: bool = False,
) -> dict[str, Any]:
    started_at = datetime.now(timezone.utc).isoformat()
    scan_topics = topics or DEFAULT_TOPICS
    breaking_topics = news_topics or DEFAULT_NEWS_TOPICS

    all_findings: list[dict[str, Any]] = []
    news_findings: list[dict[str, Any]] = []
    scan_reports: list[dict[str, Any]] = []

    for topic in scan_topics:
        res = run_emergency_scan(topic=topic, max_results=5, store=store)
        scan_reports.append(
            {"topic": topic, "kind": "guideline", "status": res.get("status"), "count": res.get("count", 0)}
        )
        all_findings.extend(res.get("results", []))

    if include_news:
        for ntopic in breaking_topics:
            res = run_news_scan(topic=ntopic, max_results=5, days=7, store=store)
            scan_reports.append(
                {"topic": ntopic, "kind": "news", "status": res.get("status"), "count": res.get("count", 0)}
            )
            news_findings.extend(res.get("results", []))

    card_updates = apply_tavily_updates(all_findings, store=store, dry_run=dry_run)

    news_cards_report: dict[str, Any] = {"status": "skipped", "created": [], "rejected": []}
    if include_news and news_findings and max_news_cards > 0:
        news_cards_report = draft_news_cards_with_gemini(
            news_findings=news_findings,
            store=store,
            dry_run=dry_run,
            max_new_cards=max_news_cards,
        )
    news_cards_created = news_cards_report.get("created", [])
    news_cards_expired = expire_stale_news_cards(store=store, dry_run=dry_run)

    latest_cards_version, all_active_cards = store.list_cards(since_version=0)
    latest_model = store.get_latest_model()
    latest_adapter_version = int(latest_model.get("adapter_version", 0))

    retrain_report: dict[str, Any] = {"triggered": False, "status": "not_needed"}
    if card_updates or news_cards_created or trigger_retrain:
        retrain_report = trigger_distil_retrain(
            cards_version=latest_cards_version,
            reason=(
                f"{len(card_updates)} card update(s), "
                f"{len(news_cards_created)} new Gemini news card(s) from Tavily scan"
            ),
            dry_run=dry_run or not trigger_retrain,
            new_cards=news_cards_created,
            all_cards=all_active_cards,
        )

    notify_report = notify_devices_of_update(
        store=store,
        latest_cards_version=latest_cards_version,
        latest_adapter_version=latest_adapter_version,
        dry_run=dry_run,
    )

    finished_at = datetime.now(timezone.utc).isoformat()
    summary = {
        "trigger": trigger,
        "status": "ok",
        "dry_run": dry_run,
        "started_at": started_at,
        "finished_at": finished_at,
        "tavily_results": len(all_findings),
        "tavily_news_results": len(news_findings),
        "scans": scan_reports,
        "cards_updated": len(card_updates),
        "card_updates": card_updates,
        "news_cards_created": len(news_cards_created),
        "news_cards": news_cards_report,
        "news_cards_expired": len(news_cards_expired),
        "expired_news_cards": news_cards_expired,
        "latest_cards_version": latest_cards_version,
        "retrain_triggered": bool(retrain_report.get("triggered")),
        "retrain": retrain_report,
        "devices_notified": int(notify_report.get("notified", 0)),
        "notify": notify_report,
    }
    store.record_pipeline_run(summary)
    return summary


def main() -> int:
    parser = argparse.ArgumentParser(description="Lantern continuous update worker")
    parser.add_argument("--loop", action="store_true", help="Run continuously on an interval")
    parser.add_argument(
        "--interval-seconds",
        type=int,
        default=int(os.getenv("PIPELINE_INTERVAL_SECONDS", "21600")),
    )
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--max-news-cards", type=int, default=1)
    args = parser.parse_args()

    while True:
        report = run_update_pipeline(
            trigger="schedule" if args.loop else "cli",
            dry_run=args.dry_run,
            max_news_cards=args.max_news_cards,
        )
        print(json.dumps(report, indent=2), flush=True)
        if not args.loop:
            break
        time.sleep(args.interval_seconds)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
