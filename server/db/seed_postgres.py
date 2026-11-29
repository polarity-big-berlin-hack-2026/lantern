#!/usr/bin/env python3
"""Apply server/db/001_init_postgres.sql and seed all 50 emergency plan cards into Postgres.

Works with ClickHouse Managed Postgres (*.pg.clickhouse.cloud:5432) or any PostgreSQL 15+.
Reads credentials strictly from environment or local gitignored .env (never prints secrets).
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SQL_PATH = ROOT / "server" / "db" / "001_init_postgres.sql"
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


def get_pg_kwargs() -> dict[str, object]:
    env = load_dotenv(ROOT / ".env")

    def get(key: str, fallback_key: str | None = None, default: str = "") -> str:
        for k in (key, fallback_key):
            if not k:
                continue
            v = os.getenv(k) or env.get(k)
            if v:
                return v.strip()
        return default

    dsn = get("DATABASE_URL")
    if dsn:
        return {"conninfo": dsn}

    host = get("PGHOST", "CLICKHOUSE_HOST")
    port = int(get("PGPORT", "CLICKHOUSE_PORT", "5432"))
    user = get("PGUSER", "CLICKHOUSE_USER", "postgres")
    password = get("PGPASSWORD", "CLICKHOUSE_PASSWORD")
    dbname = get("PGDATABASE", "CLICKHOUSE_DATABASE", "postgres")
    secure = get("CLICKHOUSE_SECURE", default="true").lower() == "true"

    if not host or not password:
        raise SystemExit("ERROR: Set DATABASE_URL or PGHOST/CLICKHOUSE_HOST + password in .env")

    host = host.replace("https://", "").replace("http://", "").rstrip("/")
    if ":" in host:
        host, maybe_port = host.rsplit(":", 1)
        if maybe_port.isdigit():
            port = int(maybe_port)

    kwargs: dict[str, object] = {
        "host": host,
        "port": port,
        "user": user,
        "password": password,
        "dbname": dbname,
        "connect_timeout": 15,
    }
    if secure:
        kwargs["sslmode"] = "require"
    return kwargs


def ensure_database(kwargs: dict[str, object]) -> dict[str, object]:
    """Ensure target database exists (creating it if needed, or falling back to 'postgres')."""
    import psycopg  # type: ignore
    from psycopg import sql  # type: ignore

    dbname = str(kwargs.get("dbname") or "")
    if not dbname or dbname == "postgres" or "conninfo" in kwargs:
        return kwargs

    try:
        with psycopg.connect(**kwargs) as conn:
            conn.close()
        return kwargs
    except psycopg.OperationalError as exc:
        if f'database "{dbname}" does not exist' not in str(exc):
            raise

    admin_kwargs = dict(kwargs)
    admin_kwargs["dbname"] = "postgres"
    print(f"[info] Database '{dbname}' does not exist yet; checking via 'postgres'...")
    with psycopg.connect(**admin_kwargs, autocommit=True) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT 1 FROM pg_database WHERE datname = %s", (dbname,))
            if not cur.fetchone():
                try:
                    cur.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(dbname)))
                    print(f"[OK] Created database '{dbname}'")
                except psycopg.Error as create_exc:
                    print(
                        f"[warn] Could not create database '{dbname}' ({create_exc.diag.message_primary or create_exc}); "
                        "falling back to default database 'postgres'."
                    )
                    return admin_kwargs
    return kwargs


def main() -> int:
    import psycopg  # type: ignore

    kwargs = ensure_database(get_pg_kwargs())
    host_label = kwargs.get("host", "<DATABASE_URL>")
    db_label = kwargs.get("dbname", "")
    print(f"[info] Connecting to Postgres host={host_label} dbname={db_label}...")

    with psycopg.connect(**kwargs) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT version()")
            ver = cur.fetchone()[0]
            print(f"[OK] Connected: {ver[:80]}")

            # Apply DDL
            ddl = SQL_PATH.read_text(encoding="utf-8")
            cur.execute(ddl)
            print(f"[OK] Applied schema from {SQL_PATH.name}")

            # Seed all 50 emergency cards idempotently at sync_revision = 1
            card_files = sorted(CARDS_DIR.glob("*.json"))
            for path in card_files:
                c = json.loads(path.read_text(encoding="utf-8"))
                cur.execute(
                    """
                    INSERT INTO cards (
                        card_id, version, sync_revision, title, category, severity,
                        summary, call_emergency_immediately, keywords, card_json, is_deleted, updated_at
                    )
                    VALUES (%s, %s, 1, %s, %s, %s, %s, %s, %s, %s::jsonb, FALSE, NOW())
                    ON CONFLICT (card_id) DO UPDATE SET
                        version = GREATEST(cards.version, EXCLUDED.version),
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
                    WHERE cards.card_json IS DISTINCT FROM EXCLUDED.card_json
                       OR cards.is_deleted = TRUE
                    """,
                    (
                        c["card_id"],
                        int(c.get("version", 1)),
                        c["title"],
                        c["category"],
                        c["severity"],
                        c["summary"],
                        bool(c.get("call_emergency_immediately", True)),
                        list(c.get("keywords", [])),
                        json.dumps(c),
                    ),
                )

            # Advance sequence to at least max(sync_revision)
            cur.execute(
                "SELECT setval('cards_sync_revision_seq', GREATEST(1, COALESCE((SELECT MAX(sync_revision) FROM cards), 1)))"
            )
        conn.commit()

        with conn.cursor() as cur:
            cur.execute(
                "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name"
            )
            tables = [r[0] for r in cur.fetchall()]
            cur.execute("SELECT COUNT(*), COALESCE(MAX(sync_revision), 0) FROM cards WHERE NOT is_deleted")
            count, max_rev = cur.fetchone()
            print(f"[OK] Tables: {', '.join(tables)}")
            print(f"[OK] Active cards in Postgres: {count} (max sync_revision={max_rev})")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
