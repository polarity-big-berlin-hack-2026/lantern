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
import tempfile
import unittest
from pathlib import Path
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


async def _inline_threadpool(func: Any, *args: Any, **kwargs: Any) -> Any:
    return func(*args, **kwargs)


def _asgi_request(
    app: Any,
    method: str,
    path: str,
    *,
    query_string: str = "",
    scheme: str = "http",
    headers: dict[str, str] | None = None,
    body: bytes = b"",
    body_chunks: list[bytes] | None = None,
    client_host: str = "127.0.0.1",
) -> SimpleNamespace:
    """Invoke the full FastAPI ASGI stack synchronously with zero sockets."""
    import fastapi.concurrency as fa_conc  # noqa: PLC0415
    import fastapi.dependencies.utils as fa_deps  # noqa: PLC0415
    import fastapi.routing as fa_routing  # noqa: PLC0415
    import starlette.concurrency as st_conc  # noqa: PLC0415

    raw_headers = [
        (k.lower().encode("latin-1"), v.encode("latin-1"))
        for k, v in (headers or {}).items()
    ]
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method.upper(),
        "scheme": scheme,
        "path": path,
        "raw_path": path.encode("ascii"),
        "query_string": query_string.encode("latin-1"),
        "headers": raw_headers,
        "client": (client_host, 12345),
        "server": ("testserver", 443 if scheme == "https" else 80),
    }

    chunks = list(body_chunks) if body_chunks is not None else [body]
    chunk_idx = 0

    async def receive() -> dict[str, Any]:
        nonlocal chunk_idx
        if chunk_idx < len(chunks):
            data = chunks[chunk_idx]
            chunk_idx += 1
            return {
                "type": "http.request",
                "body": data,
                "more_body": chunk_idx < len(chunks),
            }
        return {"type": "http.request", "body": b"", "more_body": False}

    status_code = 500
    resp_headers: dict[str, str] = {}
    resp_body = bytearray()

    async def send(message: dict[str, Any]) -> None:
        nonlocal status_code
        if message["type"] == "http.response.start":
            status_code = int(message["status"])
            for k, v in message.get("headers", []):
                resp_headers[k.decode("latin-1").lower()] = v.decode("latin-1")
        elif message["type"] == "http.response.body":
            resp_body.extend(message.get("body", b"") or b"")

    with (
        patch.object(st_conc, "run_in_threadpool", _inline_threadpool),
        patch.object(fa_conc, "run_in_threadpool", _inline_threadpool),
        patch.object(fa_routing, "run_in_threadpool", _inline_threadpool),
        patch.object(fa_deps, "run_in_threadpool", _inline_threadpool),
    ):
        _run_coro_sync(app(scope, receive, send))

    return SimpleNamespace(
        status_code=status_code,
        headers=resp_headers,
        body=bytes(resp_body),
    )


class _FakeClickHouseClient:
    """ClickHouse stub that tracks close() calls and can persist/return card rows."""

    def __init__(
        self,
        *,
        raise_on_call: bool = False,
        cards_rows: dict[str, tuple[str, int, str, int]] | None = None,
    ) -> None:
        self.raise_on_call = raise_on_call
        self.closed = False
        self.queries: list[str] = []
        self.inserts: list[tuple[str, list[Any]]] = []
        # card_id -> (card_id, sync_revision, card_json, is_deleted)
        self.cards_rows: dict[str, tuple[str, int, str, int]] = (
            cards_rows if cards_rows is not None else {}
        )

    def command(self, _sql: str) -> None:
        if self.raise_on_call:
            raise RuntimeError("boom")

    def query(self, sql: str, parameters: dict | None = None):  # noqa: ANN201
        self.queries.append(sql)
        if self.raise_on_call:
            raise RuntimeError("boom")
        if "FROM cards FINAL" in sql:
            rows = sorted(self.cards_rows.values(), key=lambda r: r[1], reverse=True)
            return SimpleNamespace(result_rows=rows)
        return SimpleNamespace(result_rows=[])

    def insert(self, table: str, rows: list, column_names: list[str] | None = None) -> None:
        self.inserts.append((table, rows))
        if self.raise_on_call:
            raise RuntimeError("boom")
        if table == "cards" and column_names:
            idx = {name: i for i, name in enumerate(column_names)}
            for row in rows:
                cid = row[idx["card_id"]]
                rev = int(row[idx["sync_revision"]])
                cjson = row[idx["card_json"]]
                is_del = int(row[idx["is_deleted"]])
                prev = self.cards_rows.get(cid)
                if prev is None or rev >= prev[1]:
                    self.cards_rows[cid] = (cid, rev, cjson, is_del)

    def close(self) -> None:
        self.closed = True


class _FakePgState:
    """In-memory fake PostgreSQL state modeling cards_sync_revision_seq + cards table."""

    def __init__(self) -> None:
        self.seq = 1
        # card_id -> (card_id, sync_revision, card_json_str, is_deleted)
        self.cards: dict[str, tuple[str, int, str, bool]] = {}
        self.executed_sql: list[str] = []

    def make_conn(self) -> Any:
        state = self

        class _Cursor:
            def __init__(self) -> None:
                self._rows: list[Any] = []

            def __enter__(self) -> "_Cursor":
                return self

            def __exit__(self, *_args: Any) -> None:
                return None

            def execute(self, sql: str, params: Any = None) -> None:
                state.executed_sql.append(sql)
                if "SELECT card_id, sync_revision, card_json, is_deleted" in sql:
                    self._rows = sorted(
                        state.cards.values(), key=lambda r: r[1], reverse=True
                    )
                elif "INSERT INTO cards" in sql and "TRUE, NOW()" in sql:
                    state.seq += 1
                    cid = params[0]
                    state.cards[cid] = (cid, state.seq, "{}", True)
                    self._rows = [(state.seq,)]
                elif "INSERT INTO cards" in sql:
                    state.seq += 1
                    cid = params[0]
                    cjson = params[8]
                    state.cards[cid] = (cid, state.seq, cjson, False)
                    self._rows = [(state.seq,)]
                else:
                    self._rows = [(1,)]

            def fetchall(self) -> list[Any]:
                return list(self._rows)

            def fetchone(self) -> Any:
                return self._rows[0] if self._rows else None

        class _Conn:
            def __enter__(self) -> "_Conn":
                return self

            def __exit__(self, *_args: Any) -> None:
                return None

            def cursor(self) -> _Cursor:
                return _Cursor()

        return _Conn()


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

    def _assert_security_headers(self, resp: Any, label: str) -> None:
        h = resp.headers
        self.assertEqual(
            h.get("strict-transport-security"),
            "max-age=63072000; includeSubDomains; preload",
            f"Missing/invalid HSTS header on {label}",
        )
        csp = h.get("content-security-policy", "")
        for directive in ("default-src 'none'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'"):
            self.assertIn(directive, csp, f"Missing CSP directive '{directive}' on {label}")
        self.assertEqual(h.get("x-content-type-options"), "nosniff", f"Missing nosniff on {label}")
        self.assertEqual(h.get("x-frame-options"), "DENY", f"Missing X-Frame-Options on {label}")
        self.assertEqual(h.get("referrer-policy"), "no-referrer", f"Missing Referrer-Policy on {label}")
        self.assertIn("camera=()", h.get("permissions-policy", ""), f"Missing Permissions-Policy on {label}")

    def test_06_security_headers_all_status_codes_and_https_enforcement(self) -> None:
        app = self.main.app
        client_key = os.environ["CLIENT_API_KEY"]
        admin_key = os.environ["ADMIN_API_KEY"]

        # 200 OK
        r_200 = _asgi_request(app, "GET", "/health")
        self.assertEqual(r_200.status_code, 200)
        self._assert_security_headers(r_200, "200 /health")

        # 201 Created
        reg_body = json.dumps(
            {
                "device_id": "dev-hdr-01",
                "push_token": "ExponentPushToken[hdr-token-001]",
                "platform": "android",
            }
        ).encode("utf-8")
        r_201 = _asgi_request(
            app,
            "POST",
            "/api/devices/register",
            headers={
                "Content-Type": "application/json",
                "Content-Length": str(len(reg_body)),
                "X-Client-Key": client_key,
            },
            body=reg_body,
        )
        self.assertEqual(r_201.status_code, 201)
        self._assert_security_headers(r_201, "201 /api/devices/register")

        # 202 Accepted
        tel_body = json.dumps(
            {
                "events": [
                    {
                        "query_sha256": hashlib.sha256(b"choking help").hexdigest(),
                        "predicted_card_ids": ["choking-adult-child"],
                        "selected_card_id": "choking-adult-child",
                        "adapter_version": 1,
                        "latency_ms": 55,
                        "created_at": "2026-11-29T09:00:00Z",
                    }
                ]
            }
        ).encode("utf-8")
        r_202 = _asgi_request(
            app,
            "POST",
            "/api/telemetry",
            headers={
                "Content-Type": "application/json",
                "Content-Length": str(len(tel_body)),
                "X-Client-Key": client_key,
            },
            body=tel_body,
        )
        self.assertEqual(r_202.status_code, 202)
        self._assert_security_headers(r_202, "202 /api/telemetry")

        # 401 Unauthorized
        r_401 = _asgi_request(app, "GET", "/api/pipeline/runs")
        self.assertEqual(r_401.status_code, 401)
        self._assert_security_headers(r_401, "401 /api/pipeline/runs")

        # 404 Not Found (root, nonexistent path, missing card, disabled openapi/docs)
        for path in ("/", "/nonexistent-404", "/api/cards/does-not-exist", "/openapi.json", "/docs", "/redoc"):
            r_404 = _asgi_request(app, "GET", path)
            self.assertEqual(r_404.status_code, 404, f"Expected 404 for {path}")
            self._assert_security_headers(r_404, f"404 {path}")

        # 405 Method Not Allowed (POST /health, HEAD /health)
        for method in ("POST", "HEAD"):
            r_405 = _asgi_request(app, method, "/health")
            self.assertEqual(r_405.status_code, 405)
            self._assert_security_headers(r_405, f"405 {method} /health")

        # OPTIONS preflight (CORS)
        r_opt = _asgi_request(
            app,
            "OPTIONS",
            "/api/sync",
            headers={
                "Origin": "http://localhost:8081",
                "Access-Control-Request-Method": "GET",
            },
        )
        self.assertEqual(r_opt.status_code, 200)
        self._assert_security_headers(r_opt, "OPTIONS /api/sync")

        # 422 Unprocessable Entity
        r_422 = _asgi_request(app, "GET", "/api/sync", query_string="cards_version=-1")
        self.assertEqual(r_422.status_code, 422)
        self._assert_security_headers(r_422, "422 /api/sync?cards_version=-1")

        # 500 Internal Server Error (unhandled exception must still include HSTS & never leak traceback)
        with patch.object(self.store, "list_sync_delta", side_effect=RuntimeError("db_secret_crash")):
            r_500 = _asgi_request(app, "GET", "/api/sync")
        self.assertEqual(r_500.status_code, 500)
        self._assert_security_headers(r_500, "500 /api/sync")
        self.assertNotIn(b"db_secret_crash", r_500.body)

        # 503 Service Unavailable (missing server auth key)
        with patch.dict(os.environ, {"ADMIN_API_KEY": ""}):
            r_503 = _asgi_request(
                app, "GET", "/api/pipeline/runs", headers={"X-Admin-Key": admin_key}
            )
        self.assertEqual(r_503.status_code, 503)
        self._assert_security_headers(r_503, "503 /api/pipeline/runs")

        # HTTPS enforcement (426) including spoofed multi-hop X-Forwarded-Proto
        os.environ["REQUIRE_HTTPS"] = "true"
        try:
            health_http = _asgi_request(app, "GET", "/health", headers={"X-Forwarded-Proto": "http"})
            self.assertEqual(health_http.status_code, 200)
            self._assert_security_headers(health_http, "200 /health under REQUIRE_HTTPS")

            for label, scheme, hdrs in [
                ("proxy http", "http", {"X-Forwarded-Proto": "http"}),
                ("direct http", "http", {}),
                ("spoofed leading https", "http", {"X-Forwarded-Proto": "https, http"}),
            ]:
                r_426 = _asgi_request(app, "GET", "/api/sync", scheme=scheme, headers=hdrs)
                self.assertEqual(r_426.status_code, 426, f"Expected 426 for {label}")
                self._assert_security_headers(r_426, f"426 {label}")

            for label, scheme, hdrs in [
                ("proxy https", "http", {"X-Forwarded-Proto": "https"}),
                ("proxy rightmost https", "http", {"X-Forwarded-Proto": "http, https"}),
                ("direct https", "https", {}),
            ]:
                r_ok = _asgi_request(app, "GET", "/api/sync", scheme=scheme, headers=hdrs)
                self.assertEqual(r_ok.status_code, 200, f"Expected 200 for {label}")
                self._assert_security_headers(r_ok, f"200 {label}")
        finally:
            os.environ.pop("REQUIRE_HTTPS", None)

        # 429 Too Many Requests
        with patch.object(self.main, "_RATE_LIMIT_MAX_REQUESTS", 1):
            with self.main._rate_limit_lock:
                self.main._rate_limit_buckets.clear()
            self.assertEqual(_asgi_request(app, "GET", "/api/sync").status_code, 200)
            r_429 = _asgi_request(app, "GET", "/api/sync")
            self.assertEqual(r_429.status_code, 429)
            self.assertEqual(r_429.headers.get("retry-after"), "60")
            self._assert_security_headers(r_429, "429 /api/sync")

        # 413 Payload Too Large (Content-Length header AND streaming chunked body) + 400 JSON depth bomb
        oversized_len = self.main.MAX_REQUEST_BODY_BYTES + 1
        r_413_cl = _asgi_request(
            app,
            "POST",
            "/api/telemetry",
            headers={
                "Content-Type": "application/json",
                "Content-Length": str(oversized_len),
                "X-Client-Key": client_key,
            },
            body=b"{}",
        )
        self.assertEqual(r_413_cl.status_code, 413)
        self._assert_security_headers(r_413_cl, "413 Content-Length")

        chunk = b"a" * 32768
        chunk_count = (self.main.MAX_REQUEST_BODY_BYTES // len(chunk)) + 2
        r_413_stream = _asgi_request(
            app,
            "POST",
            "/api/telemetry",
            headers={"Content-Type": "application/json", "X-Client-Key": client_key},
            body_chunks=[chunk] * chunk_count,
        )
        self.assertEqual(r_413_stream.status_code, 413)
        self._assert_security_headers(r_413_stream, "413 chunked stream")

        r_400_cl = _asgi_request(
            app,
            "POST",
            "/api/telemetry",
            headers={"Content-Type": "application/json", "Content-Length": "not-an-int"},
            body=b"{}",
        )
        self.assertEqual(r_400_cl.status_code, 400)
        self._assert_security_headers(r_400_cl, "400 bad Content-Length")

        deep_json = (b'{"a":' * 40) + b"1" + (b"}" * 40)
        r_400_depth = _asgi_request(
            app,
            "POST",
            "/api/telemetry",
            headers={
                "Content-Type": "application/json",
                "Content-Length": str(len(deep_json)),
                "X-Client-Key": client_key,
            },
            body=deep_json,
        )
        self.assertEqual(r_400_depth.status_code, 400)
        self.assertIn(b"JSON nesting depth", r_400_depth.body)
        self._assert_security_headers(r_400_depth, "400 JSON depth bomb")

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

    def test_09_complete_endpoint_auth_inventory_and_asgi_enforcement(self) -> None:
        app = self.main.app
        public_get_allowlist = {
            "/health",
            "/api/cards",
            "/api/cards/{card_id}",
            "/api/models/latest",
            "/api/models/{version}/adapter",
            "/api/sync",
        }
        admin_routes = {
            ("DELETE", "/api/cards/{card_id}"),
            ("POST", "/api/tavily/scan"),
            ("POST", "/api/pipeline/run"),
            ("GET", "/api/pipeline/runs"),
            ("POST", "/api/models/publish"),
        }
        client_routes = {
            ("POST", "/api/devices/register"),
            ("POST", "/api/telemetry"),
        }

        discovered: dict[tuple[str, str], set[Any]] = {}
        for route in app.routes:
            path = getattr(route, "path", None)
            methods = getattr(route, "methods", None) or set()
            dependant = getattr(route, "dependant", None)
            deps = {d.call for d in (dependant.dependencies if dependant else [])}
            for method in methods:
                if method in ("HEAD", "OPTIONS"):
                    continue
                discovered[(method, path)] = deps
                if method in ("POST", "PUT", "PATCH", "DELETE"):
                    self.assertTrue(
                        self.auth.require_admin_key in deps or self.auth.require_client_key in deps,
                        f"Unauthenticated mutating route detected: {method} {path}",
                    )
                elif self.auth.require_admin_key not in deps and self.auth.require_client_key not in deps:
                    self.assertIn(
                        path,
                        public_get_allowlist,
                        f"Unexpected unauthenticated GET route: {path}",
                    )

        for key in admin_routes:
            self.assertIn(self.auth.require_admin_key, discovered[key])
        for key in client_routes:
            self.assertIn(self.auth.require_client_key, discovered[key])

        # Live ASGI cross-scope and oversized key rejection
        client_key = os.environ["CLIENT_API_KEY"]
        admin_key = os.environ["ADMIN_API_KEY"]
        r_cross = _asgi_request(
            app,
            "DELETE",
            "/api/cards/nosebleed-severe",
            headers={"X-Admin-Key": client_key, "X-Client-Key": client_key},
        )
        self.assertEqual(r_cross.status_code, 401)

        r_oversized_key = _asgi_request(
            app,
            "GET",
            "/api/pipeline/runs",
            headers={"X-Admin-Key": "a" * 600},
        )
        self.assertEqual(r_oversized_key.status_code, 401)

        r_admin_ok = _asgi_request(
            app, "GET", "/api/pipeline/runs", headers={"X-Admin-Key": admin_key}
        )
        self.assertEqual(r_admin_ok.status_code, 200)

    def test_10_independent_card_v2_sync_cursor_in_memory_clickhouse_postgres(self) -> None:
        # 1. In-memory: Card A -> v2, client syncs cursor A, Card B -> v2, client MUST receive Card B
        card_a = dict(self.store.get_card("cpr-adult-unresponsive"))
        card_a["version"] = 2
        self.store.upsert_card(card_a)

        rev_a, delta_a, del_a = self.store.list_sync_delta(since_revision=1)
        self.assertEqual([c["card_id"] for c in delta_a], ["cpr-adult-unresponsive"])
        self.assertEqual(del_a, [])
        self.assertEqual(rev_a, 2)

        card_b = dict(self.store.get_card("burns-thermal"))
        card_b["version"] = 2
        self.store.upsert_card(card_b)

        rev_b, delta_b, del_b = self.store.list_sync_delta(since_revision=rev_a)
        self.assertEqual([c["card_id"] for c in delta_b], ["burns-thermal"])
        self.assertEqual(del_b, [])
        self.assertGreater(rev_b, rev_a)

        # 2. ClickHouse-backed: untouched 49 seed cards never dropped after first update, AND Card B v2 delivered
        ch_rows: dict[str, tuple[str, int, str, int]] = {}
        ch_queries: list[str] = []

        def _make_ch() -> _FakeClickHouseClient:
            c = _FakeClickHouseClient(cards_rows=ch_rows)
            ch_queries.append("created")
            return c

        ch_store_writer = self.LanternStore()
        with patch.object(ch_store_writer, "_pg_conn", return_value=None), patch.object(
            ch_store_writer, "_ch_client", side_effect=_make_ch
        ):
            ch_card_a = dict(ch_store_writer.get_card("cpr-adult-unresponsive"))
            ch_card_a["version"] = 2
            ch_card_a["summary"] = "Updated CPR guidance v2 via ClickHouse"
            ch_store_writer.upsert_card(ch_card_a)

        # Fresh store process reads ClickHouse with ONLY 1 row — must STILL return all 50 cards!
        ch_store_reader = self.LanternStore()
        with patch.object(ch_store_reader, "_pg_conn", return_value=None), patch.object(
            ch_store_reader, "_ch_client", side_effect=_make_ch
        ):
            all_rev, all_cards = ch_store_reader.list_cards(since_version=0)
            self.assertEqual(len(all_cards), 50)
            self.assertEqual(all_rev, 2)
            self.assertEqual(
                ch_store_reader.get_card("cpr-adult-unresponsive")["summary"],
                "Updated CPR guidance v2 via ClickHouse",
            )

            # Client acknowledges rev 2; now Card B independently reaches v2 -> rev 3
            ch_card_b = dict(ch_store_reader.get_card("burns-thermal"))
            ch_card_b["version"] = 2
            ch_store_reader.upsert_card(ch_card_b)

            rev_b_ch, delta_b_ch, _ = ch_store_reader.list_sync_delta(since_revision=all_rev)
            self.assertEqual([c["card_id"] for c in delta_b_ch], ["burns-thermal"])
            self.assertEqual(rev_b_ch, 3)

        # 3. Postgres-backed: sequence-driven monotonic sync_revision + seed merge
        pg_state = _FakePgState()
        pg_store_writer = self.LanternStore()
        with patch.object(pg_store_writer, "_pg_conn", side_effect=pg_state.make_conn), patch.object(
            pg_store_writer, "_ch_client", return_value=None
        ):
            pg_card_a = dict(pg_store_writer.get_card("cpr-adult-unresponsive"))
            pg_card_a["version"] = 2
            pg_store_writer.upsert_card(pg_card_a)

        pg_store_reader = self.LanternStore()
        with patch.object(pg_store_reader, "_pg_conn", side_effect=pg_state.make_conn), patch.object(
            pg_store_reader, "_ch_client", return_value=None
        ):
            rev_pg_a, all_pg_cards = pg_store_reader.list_cards(since_version=0)
            self.assertEqual(len(all_pg_cards), 50)
            self.assertEqual(rev_pg_a, 2)

            pg_card_b = dict(pg_store_reader.get_card("burns-thermal"))
            pg_card_b["version"] = 2
            pg_store_reader.upsert_card(pg_card_b)

            rev_pg_b, delta_pg_b, _ = pg_store_reader.list_sync_delta(since_revision=rev_pg_a)
            self.assertEqual([c["card_id"] for c in delta_pg_b], ["burns-thermal"])
            self.assertEqual(rev_pg_b, 3)
        self.assertTrue(any("nextval('cards_sync_revision_seq')" in s for s in pg_state.executed_sql))

        # 4. Card updater worker: rejects http://, accumulates two HTTPS findings on same card
        from workers.card_updater import apply_tavily_updates  # noqa: PLC0415

        worker_store = self.LanternStore()
        findings = [
            {
                "title": "Cleartext CPR update",
                "snippet": "cardiac arrest chest compressions cpr adult resuscitation",
                "url": "http://insecure.example.org/cpr",
            },
            {
                "title": "AHA CPR Update 1",
                "snippet": "cardiac arrest chest compressions cpr adult resuscitation",
                "url": "https://cpr.heart.org/update-1",
            },
            {
                "title": "AHA CPR Update 2",
                "snippet": "cardiac arrest chest compressions cpr adult resuscitation",
                "url": "https://redcross.org/update-2",
            },
        ]
        updates = apply_tavily_updates(findings, store=worker_store, dry_run=False)
        self.assertEqual(len(updates), 2)
        self.assertEqual(updates[0]["new_version"], 2)
        self.assertEqual(updates[1]["new_version"], 3)
        updated_card = worker_store.get_card(updates[0]["card_id"])
        urls = {s["url"] for s in updated_card["sources"]}
        self.assertIn("https://cpr.heart.org/update-1", urls)
        self.assertIn("https://redcross.org/update-2", urls)
        self.assertNotIn("http://insecure.example.org/cpr", urls)

    def test_11_tombstone_propagation_clickhouse_postgres_and_idempotency(self) -> None:
        from fastapi import HTTPException  # noqa: PLC0415

        # In-memory tombstone propagation for BOTH fresh (rev=0) and synced (rev=1) phones + idempotent 404
        res = self.main.delete_card("nosebleed-severe")
        self.assertTrue(res["deleted"])
        rev_del = res["sync_revision"]

        # Second delete returns 404
        with self.assertRaises(HTTPException) as ctx:
            self.main.delete_card("nosebleed-severe")
        self.assertEqual(ctx.exception.status_code, 404)

        # Fresh phone (cards_version=0) receives tombstone to purge APK-bundled seed card
        _, _, del_from_0 = self.store.list_sync_delta(since_revision=0)
        self.assertEqual(del_from_0, ["nosebleed-severe"])

        # Up-to-date phone (cards_version=rev_del) receives empty delta
        _, upd_at_rev, del_at_rev = self.store.list_sync_delta(since_revision=rev_del)
        self.assertEqual(upd_at_rev, [])
        self.assertEqual(del_at_rev, [])

        # ClickHouse tombstone propagation across fresh process restart
        ch_rows: dict[str, tuple[str, int, str, int]] = {}
        ch_writer = self.LanternStore()
        with patch.object(ch_writer, "_pg_conn", return_value=None), patch.object(
            ch_writer, "_ch_client", side_effect=lambda: _FakeClickHouseClient(cards_rows=ch_rows)
        ):
            del_rev_ch = ch_writer.soft_delete_card("nosebleed-severe")
            self.assertEqual(del_rev_ch, 2)

        ch_reader = self.LanternStore()
        with patch.object(ch_reader, "_pg_conn", return_value=None), patch.object(
            ch_reader, "_ch_client", side_effect=lambda: _FakeClickHouseClient(cards_rows=ch_rows)
        ):
            self.assertIsNone(ch_reader.get_card("nosebleed-severe"))
            _, active_cards = ch_reader.list_cards(since_version=0)
            self.assertEqual(len(active_cards), 49)
            _, _, ch_deleted = ch_reader.list_sync_delta(since_revision=1)
            self.assertEqual(ch_deleted, ["nosebleed-severe"])

        # Postgres tombstone propagation across fresh process restart
        pg_state = _FakePgState()
        pg_writer = self.LanternStore()
        with patch.object(pg_writer, "_pg_conn", side_effect=pg_state.make_conn), patch.object(
            pg_writer, "_ch_client", return_value=None
        ):
            del_rev_pg = pg_writer.soft_delete_card("nosebleed-severe")
            self.assertEqual(del_rev_pg, 2)

        pg_reader = self.LanternStore()
        with patch.object(pg_reader, "_pg_conn", side_effect=pg_state.make_conn), patch.object(
            pg_reader, "_ch_client", return_value=None
        ):
            self.assertIsNone(pg_reader.get_card("nosebleed-severe"))
            _, pg_active = pg_reader.list_cards(since_version=0)
            self.assertEqual(len(pg_active), 49)
            _, _, pg_deleted = pg_reader.list_sync_delta(since_revision=1)
            self.assertEqual(pg_deleted, ["nosebleed-severe"])

    def test_12_data_authenticity_signatures_and_cleartext_rejection(self) -> None:
        from pydantic import ValidationError  # noqa: PLC0415

        app = self.main.app
        secret = os.environ["BUNDLE_SIGNING_SECRET"].encode("utf-8")

        # Critical JSON reads carry valid X-Lantern-Signature HMAC-SHA256
        for path in ("/api/sync", "/api/cards", "/api/cards/nosebleed-severe", "/api/models/latest"):
            resp = _asgi_request(app, "GET", path)
            self.assertEqual(resp.status_code, 200)
            expected_sig = "sha256=" + hmac.new(secret, resp.body, hashlib.sha256).hexdigest()
            self.assertEqual(resp.headers.get("x-lantern-signature"), expected_sig, f"Bad signature on {path}")

        # Adapter binary download carries X-Lantern-SHA256 + X-Lantern-Signature (both DB blob & disk file)
        blob = b"GGUF-LORA-TEST-PAYLOAD"
        self.store.put_adapter_artifact(7, "adapter-v7.gguf", blob)
        resp_blob = _asgi_request(app, "GET", "/api/models/7/adapter")
        self.assertEqual(resp_blob.status_code, 200)
        self.assertEqual(resp_blob.headers.get("x-lantern-sha256"), hashlib.sha256(blob).hexdigest())
        self.assertEqual(
            resp_blob.headers.get("x-lantern-signature"),
            "sha256=" + hmac.new(secret, blob, hashlib.sha256).hexdigest(),
        )

        with tempfile.TemporaryDirectory() as tmpdir:
            adapter_path = Path(tmpdir) / "adapter-v8.gguf"
            disk_bytes = b"GGUF-DISK-PAYLOAD-V8"
            adapter_path.write_bytes(disk_bytes)
            with patch.object(self.main, "ADAPTERS_DIR", Path(tmpdir).resolve()):
                file_resp = self.main.download_adapter(8)
            self.assertEqual(file_resp.headers.get("X-Lantern-SHA256"), hashlib.sha256(disk_bytes).hexdigest())
            self.assertEqual(
                file_resp.headers.get("X-Lantern-Signature"),
                "sha256=" + hmac.new(secret, disk_bytes, hashlib.sha256).hexdigest(),
            )

        # ModelReleasePublish rejects cleartext HTTP URLs and non-SHA256 digests
        valid_release = {
            "adapter_version": 2,
            "distil_slm_id": "slm-2",
            "base_model_id": "HuggingFaceTB/SmolLM2-135M-Instruct",
            "base_model_gguf_url": "https://huggingface.co/model.gguf",
            "base_model_sha256": "a" * 64,
            "adapter_download_url": "/api/models/2/adapter",
            "adapter_sha256": "b" * 64,
            "adapter_size_bytes": 1024,
            "lora_rank": 32,
            "eval_score": 0.95,
            "system_prompt": "route",
            "cards_version_trained_on": 1,
        }
        self.assertEqual(self.main.ModelReleasePublish.model_validate(valid_release).adapter_version, 2)

        for field, bad_val in [
            ("base_model_gguf_url", "http://evil.example/model.gguf"),
            ("adapter_download_url", "http://evil.example/adapter.gguf"),
            ("adapter_sha256", "not-a-sha256"),
            ("base_model_sha256", ""),
        ]:
            bad = dict(valid_release, **{field: bad_val})
            with self.assertRaises(ValidationError, msg=f"Should reject {field}={bad_val!r}"):
                self.main.ModelReleasePublish.model_validate(bad)

        # Production Dockerfile enforces REQUIRE_HTTPS=true by default
        dockerfile_text = (self.store_mod.ROOT_DIR / "server" / "Dockerfile").read_text(encoding="utf-8")
        self.assertIn("REQUIRE_HTTPS=true", dockerfile_text)

    def test_13_clickhouse_fail_closed_credentials_and_compose_hardening(self) -> None:
        # _ch_client refuses connection when CLICKHOUSE_PASSWORD or CLICKHOUSE_USER is missing/empty
        with patch.dict(
            os.environ,
            {"CLICKHOUSE_HOST": "127.0.0.1", "CLICKHOUSE_PORT": "8123", "CLICKHOUSE_USER": "lantern", "CLICKHOUSE_PASSWORD": ""},
            clear=False,
        ):
            self.assertIsNone(self.store._ch_client())

        with patch.dict(
            os.environ,
            {"CLICKHOUSE_HOST": "127.0.0.1", "CLICKHOUSE_PORT": "8123", "CLICKHOUSE_USER": "", "CLICKHOUSE_PASSWORD": "a" * 24},
            clear=False,
        ):
            self.assertIsNone(self.store._ch_client())

        # docker-compose.yml has no repository-known fallback credential and fails closed on empty/default creds
        compose_text = (self.store_mod.ROOT_DIR / "infra" / "docker-compose.yml").read_text(encoding="utf-8")
        self.assertNotIn("hackathon_dev_password", compose_text)
        self.assertNotIn(":-", compose_text)
        self.assertIn("127.0.0.1:8123:8123", compose_text)
        self.assertIn("CLICKHOUSE_PASSWORD", compose_text)
        self.assertIn("CLICKHOUSE_USER", compose_text)

        # server/README.md contains no leaked hardcoded secret literal
        readme_text = (self.store_mod.ROOT_DIR / "server" / "README.md").read_text(encoding="utf-8")
        self.assertNotIn("dev-secret", readme_text)

    def test_14_telemetry_strict_anonymization_and_narrative_blocking(self) -> None:
        from pydantic import ValidationError  # noqa: PLC0415

        digest = hashlib.sha256(b"chest pain").hexdigest()

        # API schema blocks free-text smuggling in selected_card_id, predicted_card_ids, and created_at
        for bad_event in [
            {
                "query_sha256": digest,
                "predicted_card_ids": ["heart-attack"],
                "selected_card_id": "patient has chest pain and sweating",
                "adapter_version": 1,
                "latency_ms": 50,
                "created_at": "2026-11-29T09:00:00Z",
            },
            {
                "query_sha256": digest,
                "predicted_card_ids": ["raw narrative here"],
                "selected_card_id": "heart-attack",
                "adapter_version": 1,
                "latency_ms": 50,
                "created_at": "2026-11-29T09:00:00Z",
            },
            {
                "query_sha256": digest,
                "predicted_card_ids": ["heart-attack"],
                "selected_card_id": "heart-attack",
                "adapter_version": 1,
                "latency_ms": 50,
                "created_at": "my grandmother fainted",
            },
        ]:
            with self.assertRaises(ValidationError):
                self.main.TelemetryBatch.model_validate({"events": [bad_event]})

        # Store-level record_telemetry also blocks free-text in selected_card_id & predicted_card_ids
        accepted = self.store.record_telemetry(
            [
                {
                    "query_sha256": digest,
                    "predicted_card_ids": ["valid-card", "raw narrative smuggled"],
                    "selected_card_id": "patient has chest pain",
                    "adapter_version": 1,
                }
            ]
        )
        self.assertEqual(accepted, 0)

        accepted_ok = self.store.record_telemetry(
            [
                {
                    "query_sha256": digest,
                    "predicted_card_ids": ["heart-attack", "raw narrative smuggled"],
                    "selected_card_id": "heart-attack",
                    "adapter_version": 1,
                }
            ]
        )
        self.assertEqual(accepted_ok, 1)
        self.assertEqual(self.store._telemetry[-1]["predicted_card_ids"], ["heart-attack"])

        # SQL schemas contain NO query_text column and enforce SHA-256 format checks
        for sql_name in ("001_init.sql", "001_init_postgres.sql"):
            sql_text = (self.store_mod.ROOT_DIR / "server" / "db" / sql_name).read_text(encoding="utf-8")
            self.assertNotIn("query_text", sql_text)
            self.assertIn("query_sha256", sql_text)
            self.assertIn("^[0-9a-f]{64}$", sql_text)


if __name__ == "__main__":
    unittest.main()
