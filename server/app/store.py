"""Storage abstraction backed by PostgreSQL (ClickHouse Managed Postgres) or ClickHouse OLAP,
with bounded in-memory seed fallback for zero-infra local development.

Key invariants:
  - Global monotonic `sync_revision` across all card updates & soft-deletes so single-cursor
    `/api/sync?cards_version=<rev>` never skips independently updated cards.
  - Database rows are merged over the seeded catalog (never hiding untouched seed cards)
    and soft-delete tombstones (`is_deleted = TRUE`) are excluded from active reads and
    propagated via `deleted_card_ids`.
  - In-memory fallback structures are strictly bounded to prevent resource exhaustion.
  - Telemetry stores only SHA-256 query hashes (never raw free-text user health narratives).
"""

from __future__ import annotations

import base64
import json
import os
import re
import threading
from collections import OrderedDict, deque
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parents[2]
SEED_CARDS_DIR = ROOT_DIR / "data" / "seed-cards"
DEFAULT_BASE_MODEL = "HuggingFaceTB/SmolLM2-135M-Instruct"
DEFAULT_BASE_GGUF_URL = (
    "https://huggingface.co/bartowski/SmolLM2-135M-Instruct-GGUF/resolve/main/"
    "SmolLM2-135M-Instruct-Q4_K_M.gguf"
)

MAX_CARDS_IN_MEMORY = 1000
MAX_CARD_FILE_BYTES = 512 * 1024
MAX_MODEL_RELEASES_IN_MEMORY = 50
MAX_DEVICES_IN_MEMORY = 5000
MAX_TELEMETRY_IN_MEMORY = 1000
MAX_TELEMETRY_BATCH = 100
MAX_INGEST_IN_MEMORY = 500
MAX_INGEST_BATCH = 100
MAX_PIPELINE_RUNS_IN_MEMORY = 50
MAX_ADAPTER_BLOBS_IN_MEMORY = 3
MAX_ADAPTER_BYTES = 50 * 1024 * 1024
MAX_ADAPTER_BASE64_BYTES = (MAX_ADAPTER_BYTES * 4) // 3 + 16
DB_STATEMENT_TIMEOUT_MS = 10_000
_SHA256_HEX_RE = re.compile(r"^[0-9a-f]{64}$")
_CARD_ID_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
_MAX_INT32 = 2_147_483_647


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def load_seed_cards_from_disk() -> list[dict[str, Any]]:
    cards: list[dict[str, Any]] = []
    if not SEED_CARDS_DIR.exists():
        return cards
    for path in sorted(SEED_CARDS_DIR.glob("*.json"))[:MAX_CARDS_IN_MEMORY]:
        if path.stat().st_size > MAX_CARD_FILE_BYTES:
            continue
        with path.open("r", encoding="utf-8") as fh:
            cards.append(json.load(fh))
    return cards


class LanternStore:
    """Postgres / ClickHouse-backed store with bounded in-memory seed fallback."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._sync_revision: int = 1
        self._card_records: dict[str, dict[str, Any]] = {
            c["card_id"]: {"sync_revision": 1, "is_deleted": False, "card": c}
            for c in load_seed_cards_from_disk()
        }
        self._model_releases: list[dict[str, Any]] = [
            {
                "adapter_version": 0,
                "distil_slm_id": "pending-first-training",
                "base_model_id": DEFAULT_BASE_MODEL,
                "base_model_gguf_url": DEFAULT_BASE_GGUF_URL,
                "base_model_sha256": "pending-verified-sha256",
                "adapter_download_url": "/api/models/1/adapter",
                "adapter_sha256": "",
                "adapter_size_bytes": 0,
                "lora_rank": 64,
                "eval_score": 0.0,
                "system_prompt": (
                    'You are an offline first-response emergency router. Output ONLY valid JSON '
                    '{"card_ids": ["<id1>", ...]} matching contracts/taxonomy.json.'
                ),
                "cards_version_trained_on": 1,
                "created_at": utc_now_iso(),
            }
        ]
        self._devices: OrderedDict[str, dict[str, Any]] = OrderedDict()
        self._knowledge_ingest: deque[dict[str, Any]] = deque(maxlen=MAX_INGEST_IN_MEMORY)
        self._telemetry: deque[dict[str, Any]] = deque(maxlen=MAX_TELEMETRY_IN_MEMORY)
        self._pipeline_runs: deque[dict[str, Any]] = deque(maxlen=MAX_PIPELINE_RUNS_IN_MEMORY)
        self._adapter_blobs: OrderedDict[int, tuple[str, bytes]] = OrderedDict()

    def _pg_connect_kwargs(self) -> dict[str, Any] | None:
        dsn = os.getenv("DATABASE_URL", "").strip()
        if dsn:
            return {
                "conninfo": dsn,
                "connect_timeout": 10,
                "options": f"-c statement_timeout={DB_STATEMENT_TIMEOUT_MS}",
            }

        pg_host = os.getenv("PGHOST", "").strip()
        ch_host = os.getenv("CLICKHOUSE_HOST", "").strip()
        ch_port = os.getenv("CLICKHOUSE_PORT", "").strip()

        is_pg = bool(pg_host) or ch_port == "5432" or ".pg." in ch_host
        if not is_pg:
            return None

        host = (pg_host or ch_host).replace("https://", "").replace("http://", "").rstrip("/")
        port = int(os.getenv("PGPORT") or ch_port or "5432")
        if ":" in host:
            host, maybe_port = host.rsplit(":", 1)
            if maybe_port.isdigit():
                port = int(maybe_port)

        password = os.getenv("PGPASSWORD") or os.getenv("CLICKHOUSE_PASSWORD") or ""
        if not host or not password:
            return None

        kwargs: dict[str, Any] = {
            "host": host,
            "port": port,
            "user": (os.getenv("PGUSER") or os.getenv("CLICKHOUSE_USER") or "postgres").strip(),
            "password": password,
            "dbname": (os.getenv("PGDATABASE") or os.getenv("CLICKHOUSE_DATABASE") or "postgres").strip(),
            "connect_timeout": 10,
            "options": f"-c statement_timeout={DB_STATEMENT_TIMEOUT_MS}",
        }
        if os.getenv("CLICKHOUSE_SECURE", "true").lower() == "true":
            kwargs["sslmode"] = "require"
        return kwargs

    def _pg_conn(self):
        kwargs = self._pg_connect_kwargs()
        if kwargs is None:
            return None
        try:
            import psycopg  # type: ignore

            return psycopg.connect(**kwargs)
        except Exception:
            return None

    @staticmethod
    def _close_ch_client(client: Any) -> None:
        try:
            client.close()
        except Exception:
            pass

    def _ch_client(self):
        if self._pg_connect_kwargs() is not None:
            return None
        host = os.getenv("CLICKHOUSE_HOST", "").strip()
        user = os.getenv("CLICKHOUSE_USER", "").strip()
        password = os.getenv("CLICKHOUSE_PASSWORD", "").strip()
        # Fail closed: never connect to ClickHouse with empty credentials or default password
        if not host or not user or not password:
            return None
        try:
            import clickhouse_connect  # type: ignore

            return clickhouse_connect.get_client(
                host=host,
                port=int(os.getenv("CLICKHOUSE_PORT", "8123")),
                username=user,
                password=password,
                database=os.getenv("CLICKHOUSE_DATABASE", "emergency_assistant"),
                secure=os.getenv("CLICKHOUSE_SECURE", "true").lower() == "true",
                connect_timeout=10,
                send_receive_timeout=15,
                settings={"max_execution_time": max(1, DB_STATEMENT_TIMEOUT_MS // 1000)},
            )
        except Exception:
            return None

    def health_status(self) -> str:
        conn = self._pg_conn()
        if conn is not None:
            try:
                with conn:
                    with conn.cursor() as cur:
                        cur.execute("SELECT 1")
                return "postgres_connected"
            except Exception:
                return "postgres_unreachable_fallback"

        client = self._ch_client()
        if client is None:
            return "fallback_memory"
        try:
            client.command("SELECT 1")
            return "clickhouse_connected"
        except Exception:
            return "unreachable_fallback"
        finally:
            self._close_ch_client(client)

    def _merged_card_records(self) -> dict[str, dict[str, Any]]:
        """Merge DB rows over seeded records so untouched seed cards are never dropped."""
        with self._lock:
            merged = {cid: dict(rec) for cid, rec in self._card_records.items()}

        conn = self._pg_conn()
        if conn is not None:
            try:
                with conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT card_id, sync_revision, card_json, is_deleted "
                            "FROM cards ORDER BY sync_revision DESC LIMIT %s",
                            (MAX_CARDS_IN_MEMORY,),
                        )
                        for cid, sync_rev, card_json, is_del in cur.fetchall():
                            rev_int = int(sync_rev)
                            existing = merged.get(cid)
                            if existing is None or rev_int >= int(existing["sync_revision"]):
                                parsed = (
                                    None
                                    if is_del
                                    else (card_json if isinstance(card_json, dict) else json.loads(card_json))
                                )
                                merged[cid] = {
                                    "sync_revision": rev_int,
                                    "is_deleted": bool(is_del),
                                    "card": parsed,
                                }
                return merged
            except Exception:
                pass

        client = self._ch_client()
        if client is not None:
            try:
                rows = client.query(
                    "SELECT card_id, sync_revision, card_json, is_deleted "
                    "FROM cards FINAL ORDER BY sync_revision DESC LIMIT %(lim)s",
                    parameters={"lim": MAX_CARDS_IN_MEMORY},
                ).result_rows
                for cid, sync_rev, card_json, is_del in rows:
                    rev_int = int(sync_rev)
                    existing = merged.get(cid)
                    if existing is None or rev_int >= int(existing["sync_revision"]):
                        merged[cid] = {
                            "sync_revision": rev_int,
                            "is_deleted": bool(is_del),
                            "card": None if is_del else json.loads(card_json),
                        }
            except Exception:
                pass
            finally:
                self._close_ch_client(client)
        return merged

    def _next_sync_revision(self) -> int:
        merged = self._merged_card_records()
        current_max = max((int(r["sync_revision"]) for r in merged.values()), default=0)
        with self._lock:
            self._sync_revision = max(self._sync_revision, current_max) + 1
            return self._sync_revision

    def list_sync_delta(self, since_revision: int = 0) -> tuple[int, list[dict[str, Any]], list[str]]:
        """Return (latest_sync_revision, updated_active_cards, deleted_card_ids)."""
        merged = self._merged_card_records()
        latest_rev = max((int(r["sync_revision"]) for r in merged.values()), default=0)
        updated: list[dict[str, Any]] = []
        deleted: list[str] = []
        for cid, rec in sorted(merged.items()):
            if int(rec["sync_revision"]) <= since_revision:
                continue
            if rec["is_deleted"]:
                deleted.append(cid)
            elif rec["card"] is not None:
                updated.append(rec["card"])
        return latest_rev, updated, deleted

    def list_cards(self, since_version: int = 0) -> tuple[int, list[dict[str, Any]]]:
        latest_rev, updated, _ = self.list_sync_delta(since_revision=since_version)
        return latest_rev, updated

    def get_card(self, card_id: str) -> dict[str, Any] | None:
        rec = self._merged_card_records().get(card_id)
        if not rec or rec["is_deleted"]:
            return None
        return rec["card"]

    def upsert_card(self, card: dict[str, Any]) -> dict[str, Any]:
        cid = card["card_id"]
        with self._lock:
            if cid not in self._card_records and len(self._card_records) >= MAX_CARDS_IN_MEMORY:
                raise ValueError("In-memory card catalog capacity exceeded")
        next_rev = self._next_sync_revision()

        conn = self._pg_conn()
        if conn is not None:
            try:
                with conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            """
                            INSERT INTO cards (
                                card_id, version, sync_revision, title, category, severity,
                                summary, call_emergency_immediately, keywords, card_json, is_deleted, updated_at
                            )
                            VALUES (
                                %s, %s, nextval('cards_sync_revision_seq'), %s, %s, %s,
                                %s, %s, %s, %s::jsonb, FALSE, NOW()
                            )
                            ON CONFLICT (card_id) DO UPDATE SET
                                version = EXCLUDED.version,
                                sync_revision = nextval('cards_sync_revision_seq'),
                                title = EXCLUDED.title,
                                category = EXCLUDED.category,
                                severity = EXCLUDED.severity,
                                summary = EXCLUDED.summary,
                                call_emergency_immediately = EXCLUDED.call_emergency_immediately,
                                keywords = EXCLUDED.keywords,
                                card_json = EXCLUDED.card_json,
                                is_deleted = FALSE,
                                updated_at = NOW()
                            RETURNING sync_revision
                            """,
                            (
                                cid,
                                int(card["version"]),
                                card["title"],
                                card["category"],
                                card["severity"],
                                card["summary"],
                                bool(card.get("call_emergency_immediately", True)),
                                list(card.get("keywords", [])),
                                json.dumps(card),
                            ),
                        )
                        next_rev = int(cur.fetchone()[0])
            except Exception:
                pass
        else:
            client = self._ch_client()
            if client is not None:
                try:
                    client.insert(
                        "cards",
                        [
                            [
                                cid,
                                int(card["version"]),
                                next_rev,
                                card["title"],
                                card["category"],
                                card["severity"],
                                card["summary"],
                                1 if card.get("call_emergency_immediately") else 0,
                                list(card.get("keywords", [])),
                                json.dumps(card),
                                0,
                                datetime.now(timezone.utc),
                            ]
                        ],
                        column_names=[
                            "card_id",
                            "version",
                            "sync_revision",
                            "title",
                            "category",
                            "severity",
                            "summary",
                            "call_emergency_immediately",
                            "keywords",
                            "card_json",
                            "is_deleted",
                            "updated_at",
                        ],
                    )
                except Exception:
                    pass
                finally:
                    self._close_ch_client(client)

        with self._lock:
            self._sync_revision = max(self._sync_revision, next_rev)
            if cid not in self._card_records and len(self._card_records) >= MAX_CARDS_IN_MEMORY:
                raise ValueError("In-memory card catalog capacity exceeded")
            self._card_records[cid] = {
                "sync_revision": next_rev,
                "is_deleted": False,
                "card": card,
            }
        return card

    def soft_delete_card(self, card_id: str) -> int | None:
        """Mark a card as soft-deleted and bump global sync_revision so phones receive the tombstone."""
        existing = self._merged_card_records().get(card_id)
        if existing is None or existing["is_deleted"]:
            return None
        next_rev = self._next_sync_revision()
        prev_card = existing.get("card") or {}
        next_ver = int(prev_card.get("version", 1)) + 1

        conn = self._pg_conn()
        if conn is not None:
            try:
                with conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            """
                            INSERT INTO cards (
                                card_id, version, sync_revision, title, category, severity,
                                summary, call_emergency_immediately, keywords, card_json, is_deleted, updated_at
                            )
                            VALUES (
                                %s, %s, nextval('cards_sync_revision_seq'), %s, %s, %s,
                                '', FALSE, ARRAY[]::TEXT[], '{}'::jsonb, TRUE, NOW()
                            )
                            ON CONFLICT (card_id) DO UPDATE SET
                                is_deleted = TRUE,
                                version = cards.version + 1,
                                sync_revision = nextval('cards_sync_revision_seq'),
                                updated_at = NOW()
                            RETURNING sync_revision
                            """,
                            (
                                card_id,
                                next_ver,
                                str(prev_card.get("title", "")),
                                str(prev_card.get("category", "safety_crisis")),
                                str(prev_card.get("severity", "moderate")),
                            ),
                        )
                        row = cur.fetchone()
                        if row:
                            next_rev = int(row[0])
            except Exception:
                pass
        else:
            client = self._ch_client()
            if client is not None:
                try:
                    client.insert(
                        "cards",
                        [
                            [
                                card_id,
                                next_ver,
                                next_rev,
                                str(prev_card.get("title", "")),
                                str(prev_card.get("category", "safety_crisis")),
                                str(prev_card.get("severity", "moderate")),
                                "",
                                0,
                                [],
                                "{}",
                                1,
                                datetime.now(timezone.utc),
                            ]
                        ],
                        column_names=[
                            "card_id",
                            "version",
                            "sync_revision",
                            "title",
                            "category",
                            "severity",
                            "summary",
                            "call_emergency_immediately",
                            "keywords",
                            "card_json",
                            "is_deleted",
                            "updated_at",
                        ],
                    )
                except Exception:
                    pass
                finally:
                    self._close_ch_client(client)

        with self._lock:
            self._sync_revision = max(self._sync_revision, next_rev)
            if card_id in self._card_records or len(self._card_records) < MAX_CARDS_IN_MEMORY:
                self._card_records[card_id] = {
                    "sync_revision": next_rev,
                    "is_deleted": True,
                    "card": None,
                }
        return next_rev

    def get_latest_model(self) -> dict[str, Any]:
        conn = self._pg_conn()
        if conn is not None:
            try:
                with conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            """
                            SELECT adapter_version, distil_slm_id, base_model_id, base_model_gguf_url,
                                   base_model_sha256, adapter_download_url, adapter_sha256, adapter_size_bytes,
                                   lora_rank, eval_score, system_prompt, cards_version_trained_on, created_at
                            FROM model_releases
                            WHERE is_active = TRUE
                            ORDER BY adapter_version DESC
                            LIMIT 1
                            """
                        )
                        r = cur.fetchone()
                        if r:
                            return {
                                "adapter_version": int(r[0]),
                                "distil_slm_id": r[1],
                                "base_model_id": r[2],
                                "base_model_gguf_url": r[3],
                                "base_model_sha256": r[4],
                                "adapter_download_url": r[5],
                                "adapter_sha256": r[6].strip(),
                                "adapter_size_bytes": int(r[7]),
                                "lora_rank": int(r[8]),
                                "eval_score": float(r[9]),
                                "system_prompt": r[10],
                                "cards_version_trained_on": int(r[11]),
                                "created_at": r[12].isoformat() if hasattr(r[12], "isoformat") else str(r[12]),
                            }
            except Exception:
                pass

        client = self._ch_client()
        if client is not None:
            try:
                res = client.query(
                    "SELECT adapter_version, distil_slm_id, base_model_id, base_model_gguf_url, "
                    "base_model_sha256, adapter_download_url, adapter_sha256, adapter_size_bytes, "
                    "lora_rank, eval_score, system_prompt, cards_version_trained_on, created_at "
                    "FROM model_releases FINAL WHERE is_active = 1 "
                    "ORDER BY adapter_version DESC LIMIT 1"
                ).result_rows
                if res:
                    r = res[0]
                    return {
                        "adapter_version": int(r[0]),
                        "distil_slm_id": r[1],
                        "base_model_id": r[2],
                        "base_model_gguf_url": r[3],
                        "base_model_sha256": r[4],
                        "adapter_download_url": r[5],
                        "adapter_sha256": r[6],
                        "adapter_size_bytes": int(r[7]),
                        "lora_rank": int(r[8]),
                        "eval_score": float(r[9]),
                        "system_prompt": r[10],
                        "cards_version_trained_on": int(r[11]),
                        "created_at": r[12].isoformat() if hasattr(r[12], "isoformat") else str(r[12]),
                    }
            except Exception:
                pass
            finally:
                self._close_ch_client(client)
        with self._lock:
            return max(self._model_releases, key=lambda m: int(m["adapter_version"]))

    def publish_model_release(self, release: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            self._model_releases.append(release)
            self._model_releases = self._model_releases[-MAX_MODEL_RELEASES_IN_MEMORY:]

        conn = self._pg_conn()
        if conn is not None:
            try:
                with conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            """
                            INSERT INTO model_releases (
                                adapter_version, distil_slm_id, base_model_id, base_model_gguf_url,
                                base_model_sha256, adapter_download_url, adapter_sha256, adapter_size_bytes,
                                lora_rank, eval_score, system_prompt, cards_version_trained_on, is_active, created_at
                            )
                            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, TRUE, NOW())
                            ON CONFLICT (adapter_version) DO UPDATE SET
                                distil_slm_id = EXCLUDED.distil_slm_id,
                                adapter_sha256 = EXCLUDED.adapter_sha256,
                                adapter_size_bytes = EXCLUDED.adapter_size_bytes,
                                eval_score = EXCLUDED.eval_score,
                                system_prompt = EXCLUDED.system_prompt,
                                is_active = TRUE,
                                created_at = NOW()
                            """,
                            (
                                int(release["adapter_version"]),
                                release.get("distil_slm_id", ""),
                                release["base_model_id"],
                                release["base_model_gguf_url"],
                                release["base_model_sha256"],
                                release["adapter_download_url"],
                                release["adapter_sha256"],
                                int(release["adapter_size_bytes"]),
                                int(release.get("lora_rank", 64)),
                                float(release.get("eval_score", 0.0)),
                                release["system_prompt"],
                                int(release.get("cards_version_trained_on", 1)),
                            ),
                        )
                return release
            except Exception:
                pass

        client = self._ch_client()
        if client is not None:
            try:
                client.insert(
                    "model_releases",
                    [
                        [
                            int(release["adapter_version"]),
                            release.get("distil_slm_id", ""),
                            release["base_model_id"],
                            release["base_model_gguf_url"],
                            release["base_model_sha256"],
                            release["adapter_download_url"],
                            release["adapter_sha256"],
                            int(release["adapter_size_bytes"]),
                            int(release.get("lora_rank", 64)),
                            float(release.get("eval_score", 0.0)),
                            release["system_prompt"],
                            int(release.get("cards_version_trained_on", 1)),
                            1,
                            datetime.now(timezone.utc),
                        ]
                    ],
                    column_names=[
                        "adapter_version",
                        "distil_slm_id",
                        "base_model_id",
                        "base_model_gguf_url",
                        "base_model_sha256",
                        "adapter_download_url",
                        "adapter_sha256",
                        "adapter_size_bytes",
                        "lora_rank",
                        "eval_score",
                        "system_prompt",
                        "cards_version_trained_on",
                        "is_active",
                        "created_at",
                    ],
                )
            except Exception:
                pass
            finally:
                self._close_ch_client(client)
        return release

    def register_device(self, device: dict[str, Any]) -> dict[str, Any]:
        record = {**device, "updated_at": utc_now_iso()}
        with self._lock:
            did = device["device_id"]
            if did in self._devices:
                self._devices.move_to_end(did)
            self._devices[did] = record
            while len(self._devices) > MAX_DEVICES_IN_MEMORY:
                self._devices.popitem(last=False)

        conn = self._pg_conn()
        if conn is not None:
            try:
                with conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            """
                            INSERT INTO device_tokens (
                                device_id, push_token, platform, cards_version, adapter_version, is_active, updated_at
                            )
                            VALUES (%s, %s, %s, %s, %s, TRUE, NOW())
                            ON CONFLICT (device_id) DO UPDATE SET
                                push_token = EXCLUDED.push_token,
                                platform = EXCLUDED.platform,
                                cards_version = EXCLUDED.cards_version,
                                adapter_version = EXCLUDED.adapter_version,
                                is_active = TRUE,
                                updated_at = NOW()
                            """,
                            (
                                device["device_id"],
                                device["push_token"],
                                device["platform"],
                                int(device.get("cards_version", 0)),
                                int(device.get("adapter_version", 0)),
                            ),
                        )
                return record
            except Exception:
                pass

        client = self._ch_client()
        if client is not None:
            try:
                client.insert(
                    "device_tokens",
                    [
                        [
                            device["device_id"],
                            device["push_token"],
                            device["platform"],
                            int(device.get("cards_version", 0)),
                            int(device.get("adapter_version", 0)),
                            1,
                            datetime.now(timezone.utc),
                        ]
                    ],
                    column_names=[
                        "device_id",
                        "push_token",
                        "platform",
                        "cards_version",
                        "adapter_version",
                        "is_active",
                        "updated_at",
                    ],
                )
            except Exception:
                pass
            finally:
                self._close_ch_client(client)
        return record

    def list_active_devices(self) -> list[dict[str, Any]]:
        conn = self._pg_conn()
        if conn is not None:
            try:
                with conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT device_id, push_token, platform, cards_version, adapter_version "
                            "FROM device_tokens WHERE is_active = TRUE LIMIT %s",
                            (MAX_DEVICES_IN_MEMORY,),
                        )
                        return [
                            {
                                "device_id": r[0],
                                "push_token": r[1],
                                "platform": r[2],
                                "cards_version": int(r[3]),
                                "adapter_version": int(r[4]),
                            }
                            for r in cur.fetchall()
                        ]
            except Exception:
                pass

        client = self._ch_client()
        if client is not None:
            try:
                rows = client.query(
                    "SELECT device_id, push_token, platform, cards_version, adapter_version "
                    "FROM device_tokens FINAL WHERE is_active = 1 LIMIT %(lim)s",
                    parameters={"lim": MAX_DEVICES_IN_MEMORY},
                ).result_rows
                if rows:
                    return [
                        {
                            "device_id": r[0],
                            "push_token": r[1],
                            "platform": r[2],
                            "cards_version": int(r[3]),
                            "adapter_version": int(r[4]),
                        }
                        for r in rows
                    ]
            except Exception:
                pass
            finally:
                self._close_ch_client(client)
        with self._lock:
            return list(self._devices.values())

    def record_knowledge_items(self, query: str, items: list[dict[str, Any]]) -> int:
        bounded_items = items[:MAX_INGEST_BATCH]
        if not bounded_items:
            return 0
        now = datetime.now(timezone.utc)
        now_iso = now.isoformat()
        sanitized_items = [
            {
                "query": query[:200],
                "url": str(item.get("url", ""))[:512],
                "title": str(item.get("title", ""))[:300],
                "snippet": str(item.get("snippet", ""))[:2000],
                "related_card_id": item.get("related_card_id"),
                "discovered_at": now_iso,
            }
            for item in bounded_items
        ]
        with self._lock:
            self._knowledge_ingest.extend(sanitized_items)

        conn = self._pg_conn()
        if conn is not None:
            try:
                with conn:
                    with conn.cursor() as cur:
                        for item in sanitized_items:
                            cur.execute(
                                """
                                INSERT INTO knowledge_ingest (query, source_url, title, snippet, related_card_id, status, discovered_at)
                                VALUES (%s, %s, %s, %s, %s, 'new', NOW())
                                """,
                                (
                                    item["query"],
                                    item["url"],
                                    item["title"],
                                    item["snippet"],
                                    item["related_card_id"],
                                ),
                            )
                return len(sanitized_items)
            except Exception:
                pass

        client = self._ch_client()
        if client is not None:
            try:
                client.insert(
                    "knowledge_ingest",
                    [
                        [
                            item["query"],
                            item["url"],
                            item["title"],
                            item["snippet"],
                            item["related_card_id"],
                            "new",
                            now,
                        ]
                        for item in sanitized_items
                    ],
                    column_names=[
                        "query",
                        "source_url",
                        "title",
                        "snippet",
                        "related_card_id",
                        "status",
                        "discovered_at",
                    ],
                )
            except Exception:
                pass
            finally:
                self._close_ch_client(client)
        return len(sanitized_items)

    def record_telemetry(self, events: list[dict[str, Any]]) -> int:
        """Persist strictly anonymized telemetry (pre-hashed 64-hex SHA-256 only; never raw text)."""
        sanitized: list[dict[str, Any]] = []
        for ev in events[:MAX_TELEMETRY_BATCH]:
            if not isinstance(ev, dict):
                continue
            q_hash = ev.get("query_sha256")
            if not isinstance(q_hash, str) or not _SHA256_HEX_RE.fullmatch(q_hash):
                continue
            selected_card_id = ev.get("selected_card_id")
            if (
                not isinstance(selected_card_id, str)
                or len(selected_card_id) > 80
                or not _CARD_ID_RE.fullmatch(selected_card_id.strip())
            ):
                continue
            predicted_raw = ev.get("predicted_card_ids", [])
            predicted_ids = (
                [
                    cid.strip()
                    for cid in predicted_raw[:5]
                    if isinstance(cid, str)
                    and len(cid.strip()) <= 80
                    and _CARD_ID_RE.fullmatch(cid.strip())
                ]
                if isinstance(predicted_raw, list)
                else []
            )
            try:
                adapter_ver = max(0, min(int(ev.get("adapter_version", 0)), _MAX_INT32))
                latency_ms = max(0, min(int(ev.get("latency_ms", 0)), 600_000))
            except (TypeError, ValueError):
                continue
            sanitized.append(
                {
                    "query_sha256": q_hash,
                    "predicted_card_ids": predicted_ids,
                    "selected_card_id": selected_card_id.strip(),
                    "adapter_version": adapter_ver,
                    "latency_ms": latency_ms,
                    "created_at": str(ev.get("created_at") or utc_now_iso())[:64],
                }
            )

        if not sanitized:
            return 0

        with self._lock:
            self._telemetry.extend(sanitized)

        conn = self._pg_conn()
        if conn is not None:
            try:
                with conn:
                    with conn.cursor() as cur:
                        for ev in sanitized:
                            cur.execute(
                                """
                                INSERT INTO triage_telemetry (
                                    query_sha256, predicted_card_ids, selected_card_id, adapter_version, latency_ms, created_at
                                )
                                VALUES (%s, %s, %s, %s, %s, NOW())
                                """,
                                (
                                    ev["query_sha256"],
                                    ev["predicted_card_ids"],
                                    ev["selected_card_id"],
                                    ev["adapter_version"],
                                    ev["latency_ms"],
                                ),
                            )
                return len(sanitized)
            except Exception:
                pass

        client = self._ch_client()
        if client is not None:
            try:
                client.insert(
                    "triage_telemetry",
                    [
                        [
                            ev["query_sha256"],
                            ev["predicted_card_ids"],
                            ev["selected_card_id"],
                            ev["adapter_version"],
                            ev["latency_ms"],
                            datetime.now(timezone.utc),
                        ]
                        for ev in sanitized
                    ],
                    column_names=[
                        "query_sha256",
                        "predicted_card_ids",
                        "selected_card_id",
                        "adapter_version",
                        "latency_ms",
                        "created_at",
                    ],
                )
            except Exception:
                pass
            finally:
                self._close_ch_client(client)
        return len(sanitized)

    def record_pipeline_run(self, run: dict[str, Any]) -> None:
        with self._lock:
            self._pipeline_runs.appendleft(run)

        conn = self._pg_conn()
        if conn is not None:
            try:
                with conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            """
                            INSERT INTO pipeline_runs (
                                trigger, status, tavily_results, cards_updated, retrain_triggered,
                                devices_notified, summary_json, started_at, finished_at
                            )
                            VALUES (%s, %s, %s, %s, %s, %s, %s::jsonb, %s, %s)
                            """,
                            (
                                run["trigger"],
                                run["status"],
                                int(run.get("tavily_results", 0)),
                                int(run.get("cards_updated", 0)),
                                bool(run.get("retrain_triggered")),
                                int(run.get("devices_notified", 0)),
                                json.dumps(run),
                                run["started_at"],
                                run["finished_at"],
                            ),
                        )
                return
            except Exception:
                pass

        client = self._ch_client()
        if client is not None:
            try:
                client.insert(
                    "pipeline_runs",
                    [
                        [
                            run["trigger"],
                            run["status"],
                            int(run.get("tavily_results", 0)),
                            int(run.get("cards_updated", 0)),
                            1 if run.get("retrain_triggered") else 0,
                            int(run.get("devices_notified", 0)),
                            json.dumps(run),
                            datetime.fromisoformat(run["started_at"]),
                            datetime.fromisoformat(run["finished_at"]),
                        ]
                    ],
                    column_names=[
                        "trigger",
                        "status",
                        "tavily_results",
                        "cards_updated",
                        "retrain_triggered",
                        "devices_notified",
                        "summary_json",
                        "started_at",
                        "finished_at",
                    ],
                )
            except Exception:
                pass
            finally:
                self._close_ch_client(client)

    def list_pipeline_runs(self, limit: int = 20) -> list[dict[str, Any]]:
        safe_limit = max(1, min(int(limit), MAX_PIPELINE_RUNS_IN_MEMORY))
        conn = self._pg_conn()
        if conn is not None:
            try:
                with conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT summary_json FROM pipeline_runs ORDER BY started_at DESC LIMIT %s",
                            (safe_limit,),
                        )
                        return [
                            r[0] if isinstance(r[0], dict) else json.loads(r[0])
                            for r in cur.fetchall()
                        ]
            except Exception:
                pass

        client = self._ch_client()
        if client is not None:
            try:
                rows = client.query(
                    "SELECT summary_json FROM pipeline_runs ORDER BY started_at DESC LIMIT %(lim)s",
                    parameters={"lim": safe_limit},
                ).result_rows
                if rows:
                    return [json.loads(r[0]) for r in rows]
            except Exception:
                pass
            finally:
                self._close_ch_client(client)
        with self._lock:
            return list(self._pipeline_runs)[:safe_limit]

    def put_adapter_artifact(self, version: int, filename: str, data: bytes) -> None:
        """Cache a bounded LoRA binary in memory (LRU-capped to MAX_ADAPTER_BLOBS_IN_MEMORY)."""
        if len(data) > MAX_ADAPTER_BYTES:
            raise ValueError("Adapter binary exceeds MAX_ADAPTER_BYTES")
        ver = int(version)
        with self._lock:
            if ver in self._adapter_blobs:
                self._adapter_blobs.move_to_end(ver)
            self._adapter_blobs[ver] = (str(filename)[:128], data)
            while len(self._adapter_blobs) > MAX_ADAPTER_BLOBS_IN_MEMORY:
                self._adapter_blobs.popitem(last=False)

    def get_adapter_artifact(self, version: int) -> tuple[str, bytes] | None:
        """Fetch fine-tuned LoRA binary bytes with strict size caps to prevent OOM."""
        conn = self._pg_conn()
        if conn is not None:
            try:
                with conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            "SELECT filename, content FROM model_artifacts "
                            "WHERE adapter_version = %s AND octet_length(content) <= %s LIMIT 1",
                            (int(version), MAX_ADAPTER_BYTES),
                        )
                        row = cur.fetchone()
                        if row:
                            data = bytes(row[1])
                            if len(data) <= MAX_ADAPTER_BYTES:
                                return str(row[0]), data
            except Exception:
                pass

        client = self._ch_client()
        if client is not None:
            try:
                rows = client.query(
                    "SELECT filename, content_base64 FROM model_artifacts FINAL "
                    "WHERE adapter_version = %(ver)s AND length(content_base64) <= %(max_b64)s LIMIT 1",
                    parameters={"ver": int(version), "max_b64": MAX_ADAPTER_BASE64_BYTES},
                ).result_rows
                if rows and len(rows[0][1]) <= MAX_ADAPTER_BASE64_BYTES:
                    decoded = base64.b64decode(rows[0][1])
                    if len(decoded) <= MAX_ADAPTER_BYTES:
                        return str(rows[0][0]), decoded
            except Exception:
                pass
            finally:
                self._close_ch_client(client)
        with self._lock:
            return self._adapter_blobs.get(int(version))


store = LanternStore()
