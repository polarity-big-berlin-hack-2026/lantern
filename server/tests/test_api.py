"""Automated smoke & security tests for Lantern FastAPI backend (zero extra deps).

Runs against the in-memory seed store (no live DB credentials needed in CI).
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


class LanternBackendTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        # Ensure CI tests never talk to external DBs
        for key in ("DATABASE_URL", "PGHOST", "CLICKHOUSE_HOST", "CLICKHOUSE_PASSWORD"):
            os.environ.pop(key, None)
        os.environ["ADMIN_API_KEY"] = secrets.token_hex(16)
        os.environ["CLIENT_API_KEY"] = secrets.token_hex(16)
        os.environ["BUNDLE_SIGNING_SECRET"] = secrets.token_hex(16)

        from app import auth, main  # noqa: PLC0415
        from app.store import LanternStore  # noqa: PLC0415

        cls.auth = auth
        cls.main = main
        cls.store = LanternStore()
        main.store = cls.store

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

    def test_03_monotonic_revision_and_soft_delete_tombstone(self) -> None:
        card = self.store.get_card("nosebleed-severe")
        self.assertIsNotNone(card)
        updated = dict(card)
        updated["version"] = 2
        self.store.upsert_card(updated)
        rev_after_update, delta_cards, deleted = self.store.list_sync_delta(since_revision=1)
        self.assertGreaterEqual(rev_after_update, 2)
        self.assertEqual([c["card_id"] for c in delta_cards], ["nosebleed-severe"])
        self.assertEqual(deleted, [])

        del_rev = self.store.soft_delete_card("nosebleed-severe")
        self.assertIsNotNone(del_rev)
        self.assertIsNone(self.store.get_card("nosebleed-severe"))
        _, _, deleted_after = self.store.list_sync_delta(since_revision=rev_after_update)
        self.assertEqual(deleted_after, ["nosebleed-severe"])

    def test_04_deny_by_default_auth(self) -> None:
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

    def test_05_telemetry_accepts_sha256_hash_only(self) -> None:
        from app.main import TelemetryBatch, TelemetryEvent  # noqa: PLC0415

        digest = hashlib.sha256(b"my friend is choking").hexdigest()
        batch = TelemetryBatch(
            events=[
                TelemetryEvent(
                    query_sha256=digest,
                    predicted_card_ids=["choking-adult-child"],
                    selected_card_id="choking-adult-child",
                    adapter_version=1,
                    latency_ms=120,
                    created_at="2026-11-28T19:00:00Z",
                )
            ]
        )
        res = self.main.ingest_telemetry(batch)
        self.assertEqual(res["accepted"], 1)


if __name__ == "__main__":
    unittest.main()
