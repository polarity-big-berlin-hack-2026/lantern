# Backend, Database (ClickHouse Managed Postgres / ClickHouse), Tavily & Update Worker (`server/`) — Person 3

FastAPI backend + continuous background update worker for **Lantern**. Supports **ClickHouse Managed Postgres** (`*.pg.clickhouse.cloud:5432` or any PostgreSQL 15+ via `DATABASE_URL` / `PG*` / `CLICKHOUSE_*`), ClickHouse OLAP, or zero-infra local seed fallback. Designed to deploy over **HTTPS** on **Google Cloud Run + Cloud Scheduler** with **zero API keys stored in the repository**.

## Architecture

1. **Sync & Mobile API (`server/app/main.py`)**
   - `GET /health` — Service & database connectivity check (`postgres_connected`, `clickhouse_connected`, or `fallback_memory`).
   - `GET /api/sync?cards_version=0&adapter_version=0` — Monotonic global-revision incremental card delta + tombstone deletions (`deleted_card_ids`) + latest LoRA release metadata, optionally signed with HMAC-SHA256 (`X-Lantern-Signature`).
   - `GET /api/cards`, `GET /api/cards/{card_id}` — Active emergency cards (DB rows merged over seeded catalog; soft-deleted cards excluded).
   - `GET /api/models/latest`, `GET /api/models/{version}/adapter` — Latest model metadata & binary LoRA adapter download (serves from local disk cache or Postgres `model_artifacts` `BYTEA`).
   - `POST /api/devices/register` *(requires `X-Client-Key`)* — Register mobile push token + cached versions (bounded storage).
   - `POST /api/telemetry` *(requires `X-Client-Key`)* — Ingest strictly anonymized offline triage telemetry (stores SHA-256 query hash + predicted/selected card IDs + latency; never persists raw user health narratives).

2. **Database Bootstrap & Adapter Publishing (`server/db/`)**
   - `python server/db/seed_postgres.py` — Applies `server/db/001_init_postgres.sql` (creating the target DB if needed) and seeds all 50 emergency cards idempotently at `sync_revision = 1`.
   - `python server/db/publish_adapter_postgres.py --adapter-file <path> --adapter-version 1 --distil-slm-id <id> --eval-score <score>` — Publishes a fine-tuned LoRA adapter binary + release metadata into Postgres (`model_releases` + `model_artifacts`).

3. **Continuous Update Pipeline (`server/workers/`)**
   - `tavily_scanner.py` — Scans authoritative emergency sources & news via Tavily → ClickHouse `knowledge_ingest`.
   - `card_updater.py` — Matches discoveries to cards, validates against `contracts/card.schema.json`, and bumps the global monotonic `sync_revision` + card `version` in ClickHouse `cards`.
   - `retrain_trigger.py` — Triggers Distil Labs retraining when cards change (`DISTIL_API_KEY` + `DISTIL_BASE_DATASET_ID` from env).
   - `notifier.py` — Sends Expo Push Notifications to outdated devices registered in ClickHouse `device_tokens`.
   - `pipeline.py` — Runs all 4 stages on a loop (`python -m workers.pipeline --loop`) or on demand via `POST /api/pipeline/run`.

3. **Security (Deny-by-Default, Zero Keys in Repo)**
   - Admin endpoints (`DELETE /api/cards/{card_id}`, `POST /api/tavily/scan`, `POST /api/pipeline/run`, `GET /api/pipeline/runs`, `POST /api/models/publish`) strictly require `X-Admin-Key` matching `ADMIN_API_KEY` (minimum 16 chars; fail-closed `503` when unconfigured; no unauthenticated bypass).
   - Client write endpoints (`POST /api/devices/register`, `POST /api/telemetry`) require `X-Client-Key` matching `CLIENT_API_KEY`, enforce request body size (`256 KiB`), JSON nesting depth (`16`), and batch/memory limits.
   - Production container (`server/Dockerfile`) defaults `REQUIRE_HTTPS=true` (rejecting non-HTTPS API calls with `426 Upgrade Required`; `/health` exempted for probes), emits `Strict-Transport-Security` + CSP + security headers on every response (including `404`/`405`/`422`/`429`/`500`/`OPTIONS`), and signs `/api/sync`, `/api/cards`, `/api/models/latest`, and `/api/models/{version}/adapter` with `X-Lantern-Signature` (plus `X-Lantern-SHA256` on adapter binaries) when `BUNDLE_SIGNING_SECRET` is configured.

## Local Quickstart

```bash
# 1. Copy .env.example to gitignored .env and fill in random 32-byte hex values
#    (generated via: openssl rand -hex 32) for ADMIN_API_KEY and CLIENT_API_KEY
cp .env.example .env

# 2. Standalone local API (loopback only; falls back to data/seed-cards/*.json)
cd server
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000

# Trigger a dry-run of the 4-stage pipeline
curl -X POST http://127.0.0.1:8000/api/pipeline/run \
  -H "X-Admin-Key: ${ADMIN_API_KEY}" \
  -H "Content-Type: application/json" \
  -d '{"dry_run": true}'

# Option B: Full local stack (ClickHouse + FastAPI server + scheduled worker)
# Make sure CLICKHOUSE_PASSWORD, ADMIN_API_KEY, and CLIENT_API_KEY are set in .env first.
docker compose -f infra/docker-compose.yml up --build
```

## Google Cloud Deployment Notes

- `server/Dockerfile` honors `PORT` (defaults to `8080`, non-root user) for **Google Cloud Run**, which enforces HTTPS automatically.
- Store `CLICKHOUSE_*`, `TAVILY_API_KEY`, `DISTIL_API_KEY`, `EXPO_ACCESS_TOKEN`, `ADMIN_API_KEY`, `CLIENT_API_KEY`, and `BUNDLE_SIGNING_SECRET` in **Google Secret Manager** and inject them as Cloud Run environment variables.
- Use **Google Cloud Scheduler** over HTTPS to `POST https://<cloud-run-url>/api/pipeline/run` with header `X-Admin-Key` on a schedule.
