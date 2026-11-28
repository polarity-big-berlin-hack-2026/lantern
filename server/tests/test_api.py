"""Automated smoke & security tests for Lantern FastAPI backend (zero extra deps).

Runs against the in-memory seed store (no live DB credentials or sockets needed in CI).
Run:
    PYTHONPATH=server python3 -m unittest discover -s server/tests -v
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import unittest
from types import SimpleNamespace
from typing import Any
from unittest.mock import patch


def _run_coro_sync(coro: Any) -> Any:
    """Drive a non-blocking coroutine synchronously without opening event-loop sockets."""
    try:
        coro.send(None)
    except StopIteration as exc:
        return exc.value
    raise RuntimeError("Coroutine unexpectedly yielded waiting on I/O")


def _make_request(
    path: str,
    *,
    method: str = "GET",
    scheme: str = "http",
    headers: dict[str, str] | None = None,
    client_host: str = "127.0.0.1",
) -> Any:
    from starlette.requests import Request  # noqa: PLC0415

    raw_headers = [
        (k.lower().encode("latin-1"), v.encode("latin-1"))
        for k, v in (headers or {}).items()
    ]
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method,
        "scheme": scheme,
        "path": path,
        "raw_path": path.encode("ascii"),
        "query_string": b"",
        "headers": raw_headers,
        "client": (client_host, 12345),
        "server": ("testserver", 443 if scheme == "https" else 80),
    }
    return Request(scope)


class _FakeClickHouseClient:
    """Minimal ClickHouse stub that records every close() call."""

    def __init__(self, *, raise_on_call: bool = False) -> None:
        self.raise_on_call = raise_on_call
        self.closed = False

    def command(self, _sql: str) -> None:
        if self.raise_on_call:
            raise RuntimeError("boom")

    def query(self, _sql: str, parameters: dict | None = None):  # noqa: ANN201
        if self.raise_on_call:
            raise RuntimeError("boom")
        return SimpleNamespace(result_rows=[])

    def insert(self, _table: str, _rows: list, column_names: list[str] | None = None) -> None:
        if self.raise_on_call:
            raise RuntimeError("boom")

    def close(self) -> None:
        self.closed = True


class LanternBackendTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        # Ensure CI tests never talk to external DBs
        for key in ("DATABASE_URL", "PGHOST", "CLICKHOUSE_HOST", "CLICKHOUSE_PASSWORD", "REQUIRE_HTTPS"):
            os.environ.pop(key, None)
        os.environ["ADMIN_API_KEY"] = secrets.token_hex(16)
        os.environ["CLIENT_API_KEY"] = secrets.token_hex(16)
        os.environ["BUNDLE_SIGNING_SECRET"] = secrets.token_hex(16)

        from app import auth, main, store as store_mod  # noqa: PLC0415
        from app.store import LanternStore  # noqa: PLC0415

        cls.auth = auth
        cls.main = main
        cls.store_mod = store_mod
        cls.LanternStore = LanternStore

    def setUp(self) -> None:
        self.store = self.LanternStore()
        self.main.store = self.store
        with self.main._rate_limit_lock:
            self.main._rate_limit_buckets.clear()
        os.environ.pop("REQUIRE_HTTPS", None)

    def test_01_health_and_seed_cards(self) -> None:
        res = self.main.health()
        self.assertEqual(res["status"], "ok")
        cards_res = self.main.list_cards()
        self.assertEqual(cards_res["latest_version"], 1)
        self.assertEqual(len(cards_res["cards"]), 50)

    def test_02_sync_bundle_and_hmac_signature(self) -> None:
        resp = self.main.sync_bundle(cards_version=0, adapter_version=0)
        body = resp.body
        sig = resp.headers.get("X-Lantern-Signature", "")
        expected = (
            "sha256="
            + hmac.new(
                os.environ["BUNDLE_SIGNING_SECRET"].encode("utf-8"),
                body,
                hashlib.sha256,
            ).hexdigest()
        )
        self.assertEqual(sig, expected)
        payload = json.loads(body)
        self.assertEqual(len(payload["updated_cards"]), 50)
        self.assertEqual(payload["latest_cards_version"], 1)
        self.assertEqual(payload["deleted_card_ids"], [])

    def test_03_monotonic_revision_and_soft_delete_tombstone_end_to_end(self) -> None:
        from fastapi import HTTPException  # noqa: PLC0415

        card = self.store.get_card("nosebleed-severe")
        self.assertIsNotNone(card)
        updated = dict(card)
        updated["version"] = 2
        self.store.upsert_card(updated)
        rev_after_update, delta_cards, deleted = self.store.list_sync_delta(since_revision=1)
        self.assertGreaterEqual(rev_after_update, 2)
        self.assertEqual([c["card_id"] for c in delta_cards], ["nosebleed-severe"])
        self.assertEqual(deleted, [])

        del_body = self.main.delete_card("nosebleed-severe")
        self.assertTrue(del_body["deleted"])
        self.assertGreater(del_body["sync_revision"], rev_after_update)

        # Card is no longer returned by GET /api/cards/{id}
        with self.assertRaises(HTTPException) as ctx:
            self.main.get_card("nosebleed-severe")
        self.assertEqual(ctx.exception.status_code, 404)

        # /api/sync propagates the tombstone to phones behind rev_after_update
        sync_resp = self.main.sync_bundle(cards_version=rev_after_update, adapter_version=0)
        sync_payload = json.loads(sync_resp.body)
        self.assertEqual(sync_payload["deleted_card_ids"], ["nosebleed-severe"])
        self.assertEqual(sync_payload["updated_cards"], [])
        self.assertEqual(sync_payload["latest_cards_version"], del_body["sync_revision"])

    def test_04_deny_by_default_auth_missing_wrong_and_weak_keys(self) -> None:
        from fastapi import HTTPException  # noqa: PLC0415

        with self.assertRaises(HTTPException) as ctx:
            self.auth.require_admin_key(None)
        self.assertEqual(ctx.exception.status_code, 401)

        with self.assertRaises(HTTPException) as ctx2:
            self.auth.require_client_key("wrong-key")
        self.assertEqual(ctx2.exception.status_code, 401)

        # Correct keys succeed without raising
        self.auth.require_admin_key(os.environ["ADMIN_API_KEY"])
        self.auth.require_client_key(os.environ["CLIENT_API_KEY"])

        # Verify FastAPI route table binds Security guards on every admin and write route
        route_guards: dict[tuple[str, str], set[Any]] = {}
        for route in self.main.app.routes:
            path = getattr(route, "path", None)
            methods = getattr(route, "methods", None) or set()
            dependant = getattr(route, "dependant", None)
            deps = {d.call for d in (dependant.dependencies if dependant else [])}
            for method in methods:
                route_guards[(method, path)] = deps

        for key in [
            ("DELETE", "/api/cards/{card_id}"),
            ("POST", "/api/tavily/scan"),
            ("POST", "/api/pipeline/run"),
            ("GET", "/api/pipeline/runs"),
            ("POST", "/api/models/publish"),
        ]:
            self.assertIn(self.auth.require_admin_key, route_guards[key], f"Missing admin guard on {key}")

        for key in [
            ("POST", "/api/devices/register"),
            ("POST", "/api/telemetry"),
        ]:
            self.assertIn(self.auth.require_client_key, route_guards[key], f"Missing client guard on {key}")

        # Weak (< 16 chars) or missing env key denies by default with 503
        prev_admin = os.environ["ADMIN_API_KEY"]
        prev_client = os.environ["CLIENT_API_KEY"]
        try:
            os.environ["ADMIN_API_KEY"] = "too-short"
            with self.assertRaises(HTTPException) as ctx3:
                self.auth.require_admin_key("too-short")
            self.assertEqual(ctx3.exception.status_code, 503)

            os.environ.pop("ADMIN_API_KEY", None)
            with self.assertRaises(HTTPException) as ctx4:
                self.auth.require_admin_key("anything-at-all-1234")
            self.assertEqual(ctx4.exception.status_code, 503)

            os.environ["CLIENT_API_KEY"] = "short"
            with self.assertRaises(HTTPException) as ctx5:
                self.auth.require_client_key("short")
            self.assertEqual(ctx5.exception.status_code, 503)
        finally:
            os.environ["ADMIN_API_KEY"] = prev_admin
            os.environ["CLIENT_API_KEY"] = prev_client

    def test_05_telemetry_rejects_query_text_and_accepts_sha256_only(self) -> None:
        from pydantic import ValidationError  # noqa: PLC0415

        digest = hashlib.sha256(b"my friend is choking").hexdigest()

        # Store rejects query_text-only events and malformed hashes completely
        rejected = self.store.record_telemetry(
            [
                {
                    "query_text": "chest pain and shortness of breath",
                    "predicted_card_ids": ["heart-attack"],
                    "selected_card_id": "heart-attack",
                    "adapter_version": 1,
                    "latency_ms": 80,
                },
                {
                    "query_sha256": "not-a-valid-sha256",
                    "selected_card_id": "heart-attack",
                },
                {
                    "query_sha256": digest.upper(),  # must be lowercase 64-hex
                    "selected_card_id": "choking-adult-child",
                },
            ]
        )
        self.assertEqual(rejected, 0)
        self.assertEqual(len(self.store._telemetry), 0)

        # Store accepts valid 64-hex query_sha256 and strips any unexpected query_text key
        accepted = self.store.record_telemetry(
            [
                {
                    "query_sha256": digest,
                    "query_text": "must never be stored",
                    "predicted_card_ids": ["choking-adult-child"],
                    "selected_card_id": "choking-adult-child",
                    "adapter_version": 1,
                    "latency_ms": 120,
                    "created_at": "2026-11-28T19:00:00Z",
                }
            ]
        )
        self.assertEqual(accepted, 1)
        stored = self.store._telemetry[-1]
        self.assertEqual(stored["query_sha256"], digest)
        self.assertNotIn("query_text", stored)
        self.assertNotIn("must never be stored", json.dumps(stored))

        # API schema rejects query_text-only AND extra query_text smuggling
        with self.assertRaises(ValidationError):
            self.main.TelemetryBatch.model_validate(
                {
                    "events": [
                        {
                            "query_text": "raw narrative",
                            "predicted_card_ids": ["choking-adult-child"],
                            "selected_card_id": "choking-adult-child",
                            "adapter_version": 1,
                            "latency_ms": 120,
                            "created_at": "2026-11-28T19:00:00Z",
                        }
                    ]
                }
            )

        with self.assertRaises(ValidationError):
            self.main.TelemetryBatch.model_validate(
                {
                    "events": [
                        {
                            "query_sha256": digest,
                            "query_text": "raw narrative smuggling",
                            "predicted_card_ids": ["choking-adult-child"],
                            "selected_card_id": "choking-adult-child",
                            "adapter_version": 1,
                            "latency_ms": 120,
                            "created_at": "2026-11-28T19:00:00Z",
                        }
                    ]
                }
            )

        batch = self.main.TelemetryBatch.model_validate(
            {
                "events": [
                    {
                        "query_sha256": digest,
                        "predicted_card_ids": ["choking-adult-child"],
                        "selected_card_id": "choking-adult-child",
                        "adapter_version": 1,
                        "latency_ms": 120,
                        "created_at": "2026-11-28T19:00:00Z",
                    }
                ]
            }
        )
        res = self.main.ingest_telemetry(batch)
        self.assertEqual(res["accepted"], 1)

    def test_06_security_headers_and_https_enforcement(self) -> None:
        from fastapi.responses import JSONResponse  # noqa: PLC0415

        async def _ok_next(_req: Any) -> JSONResponse:
            return JSONResponse({"status": "ok"})

        def _invoke(path: str, *, scheme: str = "http", headers: dict[str, str] | None = None) -> Any:
            req = _make_request(path, scheme=scheme, headers=headers)
            return _run_coro_sync(self.main.security_and_rate_limit_middleware(req, _ok_next))

        resp = _invoke("/health")
        self.assertEqual(resp.status_code, 200)
        csp = resp.headers.get("content-security-policy", "")
        self.assertIn("default-src 'none'", csp)
        self.assertIn("frame-ancestors 'none'", csp)
        self.assertIn("base-uri 'none'", csp)
        self.assertIn("form-action 'none'", csp)
        self.assertIn("max-age=", resp.headers.get("strict-transport-security", ""))
        self.assertEqual(resp.headers.get("x-content-type-options"), "nosniff")
        self.assertEqual(resp.headers.get("x-frame-options"), "DENY")
        self.assertEqual(resp.headers.get("referrer-policy"), "no-referrer")
        self.assertIn("camera=()", resp.headers.get("permissions-policy", ""))

        # Optional HTTPS enforcement rejects cleartext except /health
        os.environ["REQUIRE_HTTPS"] = "true"
        try:
            health_http = _invoke("/health", headers={"X-Forwarded-Proto": "http"})
            self.assertEqual(health_http.status_code, 200)

            sync_http = _invoke("/api/sync", headers={"X-Forwarded-Proto": "http"})
            self.assertEqual(sync_http.status_code, 426)
            self.assertIn("default-src 'none'", sync_http.headers.get("content-security-policy", ""))
            self.assertIn("max-age=", sync_http.headers.get("strict-transport-security", ""))

            sync_no_proto = _invoke("/api/sync", scheme="http")
            self.assertEqual(sync_no_proto.status_code, 426)

            sync_https_proxy = _invoke("/api/sync", headers={"X-Forwarded-Proto": "https"})
            self.assertEqual(sync_https_proxy.status_code, 200)

            sync_https_direct = _invoke("/api/sync", scheme="https")
            self.assertEqual(sync_https_direct.status_code, 200)
        finally:
            os.environ.pop("REQUIRE_HTTPS", None)

        # Rate-limited 429 responses also include security headers
        with patch.object(self.main, "_RATE_LIMIT_MAX_REQUESTS", 1):
            with self.main._rate_limit_lock:
                self.main._rate_limit_buckets.clear()
            self.assertEqual(_invoke("/api/sync").status_code, 200)
            limited = _invoke("/api/sync")
            self.assertEqual(limited.status_code, 429)
            self.assertIn("default-src 'none'", limited.headers.get("content-security-policy", ""))
            self.assertIn("max-age=", limited.headers.get("strict-transport-security", ""))

    def test_07_bounded_store_capacities_and_rate_limiter(self) -> None:
        # 1. Devices LRU cap
        with patch.object(self.store_mod, "MAX_DEVICES_IN_MEMORY", 5):
            for i in range(8):
                self.store.register_device(
                    {
                        "device_id": f"dev-{i}",
                        "push_token": f"ExponentPushToken[token-{i:04d}]",
                        "platform": "ios",
                    }
                )
            self.assertEqual(len(self.store._devices), 5)
            self.assertNotIn("dev-0", self.store._devices)
            self.assertIn("dev-7", self.store._devices)

        # 2. Telemetry deque cap & batch cap
        digest = hashlib.sha256(b"burn first aid").hexdigest()
        batch = [
            {
                "query_sha256": digest,
                "predicted_card_ids": ["burns-thermal"],
                "selected_card_id": "burns-thermal",
                "adapter_version": 1,
                "latency_ms": 50,
            }
            for _ in range(self.store_mod.MAX_TELEMETRY_BATCH + 25)
        ]
        accepted = self.store.record_telemetry(batch)
        self.assertEqual(accepted, self.store_mod.MAX_TELEMETRY_BATCH)
        self.assertEqual(self.store._telemetry.maxlen, self.store_mod.MAX_TELEMETRY_IN_MEMORY)

        # 3. Knowledge ingest cap & field truncation
        self.assertEqual(self.store._knowledge_ingest.maxlen, self.store_mod.MAX_INGEST_IN_MEMORY)
        count = self.store.record_knowledge_items(
            "x" * 500,
            [{"url": "https://example.org/" + "a" * 1000, "title": "t" * 500, "snippet": "s" * 5000}],
        )
        self.assertEqual(count, 1)
        ingested = self.store._knowledge_ingest[-1]
        self.assertLessEqual(len(ingested["query"]), 200)
        self.assertLessEqual(len(ingested["url"]), 512)
        self.assertLessEqual(len(ingested["title"]), 300)
        self.assertLessEqual(len(ingested["snippet"]), 2000)

        # 4. Pipeline runs cap
        self.assertEqual(self.store._pipeline_runs.maxlen, self.store_mod.MAX_PIPELINE_RUNS_IN_MEMORY)
        for i in range(self.store_mod.MAX_PIPELINE_RUNS_IN_MEMORY + 10):
            self.store.record_pipeline_run(
                {
                    "trigger": "api",
                    "status": "ok",
                    "started_at": "2026-11-28T19:00:00+00:00",
                    "finished_at": "2026-11-28T19:00:01+00:00",
                    "seq": i,
                }
            )
        self.assertEqual(len(self.store._pipeline_runs), self.store_mod.MAX_PIPELINE_RUNS_IN_MEMORY)

        # 5. Adapter blobs LRU cap & size cap
        for v in range(1, self.store_mod.MAX_ADAPTER_BLOBS_IN_MEMORY + 3):
            self.store.put_adapter_artifact(v, f"adapter-v{v}.gguf", b"gguf-bytes")
        self.assertEqual(len(self.store._adapter_blobs), self.store_mod.MAX_ADAPTER_BLOBS_IN_MEMORY)
        with patch.object(self.store_mod, "MAX_ADAPTER_BYTES", 8):
            with self.assertRaises(ValueError):
                self.store.put_adapter_artifact(99, "oversized.gguf", b"0123456789")

        # 6. Card catalog capacity cap
        sample_card = dict(self.store.get_card("nosebleed-severe"))
        with patch.object(self.store_mod, "MAX_CARDS_IN_MEMORY", len(self.store._card_records)):
            new_card = dict(sample_card, card_id="overflow-card-test")
            with self.assertRaises(ValueError):
                self.store.upsert_card(new_card)

        # 7. Rate limiter caps requests & client buckets
        with patch.object(self.main, "_RATE_LIMIT_MAX_REQUESTS", 2), patch.object(
            self.main, "_RATE_LIMIT_MAX_CLIENTS", 3
        ):
            self.assertTrue(self.main._check_rate_limit("10.0.0.1"))
            self.assertTrue(self.main._check_rate_limit("10.0.0.1"))
            self.assertFalse(self.main._check_rate_limit("10.0.0.1"))
            for ip in ("10.0.0.2", "10.0.0.3", "10.0.0.4"):
                self.assertTrue(self.main._check_rate_limit(ip))
            self.assertLessEqual(len(self.main._rate_limit_buckets), 3)

    def test_08_clickhouse_clients_always_closed(self) -> None:
        digest = hashlib.sha256(b"allergic reaction").hexdigest()
        sample_card = dict(self.store.get_card("nosebleed-severe"))
        sample_release = {
            "adapter_version": 2,
            "distil_slm_id": "slm-test",
            "base_model_id": "HuggingFaceTB/SmolLM2-135M-Instruct",
            "base_model_gguf_url": "https://example.org/model.gguf",
            "base_model_sha256": "0" * 64,
            "adapter_download_url": "/api/models/2/adapter",
            "adapter_sha256": "1" * 64,
            "adapter_size_bytes": 1024,
            "lora_rank": 32,
            "eval_score": 0.95,
            "system_prompt": "route",
            "cards_version_trained_on": 1,
        }
        sample_run = {
            "trigger": "api",
            "status": "ok",
            "started_at": "2026-11-28T19:00:00+00:00",
            "finished_at": "2026-11-28T19:00:01+00:00",
        }

        for raise_on_call in (False, True):
            created: list[_FakeClickHouseClient] = []

            def _make_client() -> _FakeClickHouseClient:
                c = _FakeClickHouseClient(raise_on_call=raise_on_call)
                created.append(c)
                return c

            test_store = self.LanternStore()
            with patch.object(test_store, "_pg_conn", return_value=None), patch.object(
                test_store, "_ch_client", side_effect=_make_client
            ):
                test_store.health_status()
                test_store._merged_card_records()
                test_store.upsert_card(sample_card)
                test_store.soft_delete_card("nosebleed-severe")
                test_store.get_latest_model()
                test_store.publish_model_release(sample_release)
                test_store.register_device(
                    {"device_id": "dev-ch", "push_token": "ExponentPushToken[abc12345]", "platform": "android"}
                )
                test_store.list_active_devices()
                test_store.record_knowledge_items(
                    "cpr", [{"url": "https://redcross.org", "title": "CPR", "snippet": "ok"}]
                )
                test_store.record_telemetry(
                    [{"query_sha256": digest, "predicted_card_ids": ["cpr-adult"], "selected_card_id": "cpr-adult"}]
                )
                test_store.record_pipeline_run(sample_run)
                test_store.list_pipeline_runs(limit=5)
                test_store.get_adapter_artifact(2)

            self.assertGreaterEqual(len(created), 13)
            self.assertTrue(
                all(c.closed for c in created),
                f"Found unclosed ClickHouse client(s) when raise_on_call={raise_on_call}",
            )


if __name__ == "__main__":
    unittest.main()
