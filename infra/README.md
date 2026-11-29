# Infrastructure (`infra/`)

Local development orchestration for ClickHouse and the FastAPI server.

## Local ClickHouse + Server

```bash
cp .env.example .env
# Set a non-default CLICKHOUSE_USER and strong (>=16-char) CLICKHOUSE_PASSWORD,
# ADMIN_API_KEY, and CLIENT_API_KEY in .env (e.g. `openssl rand -hex 32`)
docker compose -f infra/docker-compose.yml up --build
```

ClickHouse auto-applies `server/db/001_init.sql` on first startup.

## ClickHouse Cloud (Recommended for Shared Demo)

For the hackathon demo, spinning up a ClickHouse Cloud free-tier instance lets all 4 teammates (and demo phones) share one database without tunneling local Docker. Run `server/db/001_init.sql` in the ClickHouse Cloud SQL Console, then set `CLICKHOUSE_HOST`, `CLICKHOUSE_PORT=8443`, `CLICKHOUSE_SECURE=true`, `CLICKHOUSE_USER`, and `CLICKHOUSE_PASSWORD` in `.env`.
