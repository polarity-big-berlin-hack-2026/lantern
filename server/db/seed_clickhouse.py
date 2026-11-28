#!/usr/bin/env python3
"""Apply server/db/001_init.sql and seed all 50 emergency plan cards into ClickHouse.

Reads CLICKHOUSE_* strictly from environment / local .env (never prints credentials).
Uses Python stdlib HTTPS requests against ClickHouse's HTTP interface so it runs with zero extra deps.
"""

from __future__ import annotations

import json
import os
import ssl
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SQL_PATH = ROOT / "server" / "db" / "001_init.sql"
CARDS_DIR = ROOT / "data" / "seed-cards"


def load_dotenv(env_path: Path) -> dict[str, str]:
    vals: dict[str, str] = {}
    if not env_path.exists():
        return vals
    for line in env_path.read_text(encoding="utf-8").splitlines():
        s = line.strip()
        if not s or s.startswith("#") or "=" not in s:
            continue
        k, v = s.split("=", 1)
        vals[k.strip()] = v.strip().strip('"').strip("'")
    return vals


def get_ch_config() -> tuple[str, str, str, str]:
    env = load_dotenv(ROOT / ".env")
    host = (os.getenv("CLICKHOUSE_HOST") or env.get("CLICKHOUSE_HOST") or "").strip()
    port = (os.getenv("CLICKHOUSE_PORT") or env.get("CLICKHOUSE_PORT") or "8443").strip()
    secure = (os.getenv("CLICKHOUSE_SECURE") or env.get("CLICKHOUSE_SECURE") or "true").lower() == "true"
    user = (os.getenv("CLICKHOUSE_USER") or env.get("CLICKHOUSE_USER") or "default").strip()
    password = os.getenv("CLICKHOUSE_PASSWORD") or env.get("CLICKHOUSE_PASSWORD") or ""
    database = (os.getenv("CLICKHOUSE_DATABASE") or env.get("CLICKHOUSE_DATABASE") or "emergency_assistant").strip()

    if not host or not password:
        raise SystemExit("ERROR: CLICKHOUSE_HOST and CLICKHOUSE_PASSWORD must be set in .env or environment.")

    # Strip accidental protocol prefix or embedded :port if pasted from ClickHouse Cloud UI
    host = host.replace("https://", "").replace("http://", "").rstrip("/")
    if ":" in host:
        host, embedded_port = host.rsplit(":", 1)
        if embedded_port.isdigit():
            port = embedded_port
    if port == "9440":
        print("[info] CLICKHOUSE_PORT=9440 is the native TCP port; using HTTPS port 8443 for HTTP API.")
        port = "8443"
    scheme = "https" if secure else "http"
    base_url = f"{scheme}://{host}:{port}/"
    print(f"[info] Target endpoint: {scheme}://{host}:{port} (database={database})")
    return base_url, user, password, database


def ch_exec(base_url: str, user: str, password: str, sql: str, body: bytes | None = None, database: str | None = None) -> str:
    params: dict[str, str] = {"query": sql} if body is not None else {}
    if database:
        params["database"] = database
    url = base_url + ("?" + urllib.parse.urlencode(params) if params else "")
    data = body if body is not None else sql.encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        headers={
            "X-ClickHouse-User": user,
            "X-ClickHouse-Key": password,
            "Content-Type": "text/plain; charset=utf-8",
        },
        method="POST",
    )
    ctx = None
    if base_url.startswith("https://"):
        ctx = ssl.create_default_context()
        ctx.set_alpn_protocols(["http/1.1"])
    try:
        with urllib.request.urlopen(req, timeout=30, context=ctx) as resp:
            return resp.read().decode("utf-8").strip()
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:500]
        raise RuntimeError(f"ClickHouse HTTP {exc.code}: {detail}") from exc


def main() -> int:
    base_url, user, password, database = get_ch_config()
    ping = ch_exec(base_url, user, password, "SELECT 1")
    print(f"[OK] Connected to ClickHouse (SELECT 1 -> {ping})")

    # Execute DDL statements from 001_init.sql (strip -- comments, split on ';')
    raw_sql = SQL_PATH.read_text(encoding="utf-8")
    cleaned_lines = [ln for ln in raw_sql.splitlines() if not ln.strip().startswith("--")]
    statements = [s.strip() for s in "\n".join(cleaned_lines).split(";") if s.strip()]
    for idx, stmt in enumerate(statements, start=1):
        ch_exec(base_url, user, password, stmt)
    print(f"[OK] Applied {len(statements)} DDL statements from {SQL_PATH.name}")

    # Seed all 50 emergency cards via JSONEachRow
    card_files = sorted(CARDS_DIR.glob("*.json"))
    now_str = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]
    rows_jsonl = []
    for path in card_files:
        c = json.loads(path.read_text(encoding="utf-8"))
        rows_jsonl.append(
            json.dumps(
                {
                    "card_id": c["card_id"],
                    "version": int(c.get("version", 1)),
                    "sync_revision": 1,
                    "title": c["title"],
                    "category": c["category"],
                    "severity": c["severity"],
                    "summary": c["summary"],
                    "call_emergency_immediately": 1 if c.get("call_emergency_immediately") else 0,
                    "keywords": c.get("keywords", []),
                    "card_json": json.dumps(c, separators=(",", ":")),
                    "is_deleted": 0,
                    "updated_at": now_str,
                }
            )
        )

    payload = ("\n".join(rows_jsonl) + "\n").encode("utf-8")
    ch_exec(
        base_url,
        user,
        password,
        "INSERT INTO emergency_assistant.cards FORMAT JSONEachRow",
        body=payload,
        database=database,
    )
    print(f"[OK] Upserted {len(rows_jsonl)} emergency cards into {database}.cards")

    # Verify tables and card count
    tables = ch_exec(base_url, user, password, f"SHOW TABLES FROM {database}")
    card_count = ch_exec(base_url, user, password, f"SELECT count() FROM {database}.cards FINAL WHERE is_deleted = 0")
    print(f"[OK] Tables in {database}: {', '.join(tables.splitlines())}")
    print(f"[OK] Active cards in {database}.cards FINAL: {card_count}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
