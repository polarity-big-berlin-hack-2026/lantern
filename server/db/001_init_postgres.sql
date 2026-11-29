-- PostgreSQL schema for Lantern (Offline Emergency Assistant)
-- Compatible with ClickHouse Managed Postgres (*.pg.clickhouse.cloud:5432) and standard PostgreSQL 15+.

CREATE SEQUENCE IF NOT EXISTS cards_sync_revision_seq START WITH 2 INCREMENT BY 1;

-- 1. Versioned emergency plan cards with globally monotonic sync_revision
CREATE TABLE IF NOT EXISTS cards (
    card_id TEXT PRIMARY KEY,
    version INTEGER NOT NULL CHECK (version >= 1),
    sync_revision BIGINT NOT NULL DEFAULT nextval('cards_sync_revision_seq'),
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    severity TEXT NOT NULL,
    summary TEXT NOT NULL,
    call_emergency_immediately BOOLEAN NOT NULL DEFAULT TRUE,
    keywords TEXT[] NOT NULL DEFAULT '{}',
    card_json JSONB NOT NULL,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cards_sync_revision ON cards (sync_revision);
CREATE INDEX IF NOT EXISTS idx_cards_category ON cards (category) WHERE NOT is_deleted;

-- 2. Distil Labs fine-tuned LoRA adapter release metadata
CREATE TABLE IF NOT EXISTS model_releases (
    adapter_version INTEGER PRIMARY KEY CHECK (adapter_version >= 1),
    distil_slm_id TEXT NOT NULL DEFAULT '',
    base_model_id TEXT NOT NULL,
    base_model_gguf_url TEXT NOT NULL,
    base_model_sha256 TEXT NOT NULL,
    adapter_download_url TEXT NOT NULL,
    adapter_sha256 CHAR(64) NOT NULL,
    adapter_size_bytes BIGINT NOT NULL CHECK (adapter_size_bytes >= 0),
    lora_rank INTEGER NOT NULL DEFAULT 64,
    eval_score DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    system_prompt TEXT NOT NULL,
    cards_version_trained_on BIGINT NOT NULL DEFAULT 1,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Fine-tuned LoRA GGUF binary artifacts (~7-15 MB) stored natively as BYTEA
CREATE TABLE IF NOT EXISTS model_artifacts (
    adapter_version INTEGER PRIMARY KEY REFERENCES model_releases(adapter_version) ON DELETE CASCADE,
    filename TEXT NOT NULL,
    sha256 CHAR(64) NOT NULL,
    size_bytes BIGINT NOT NULL CHECK (size_bytes >= 0),
    content BYTEA NOT NULL,
    uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Tavily continuous emergency knowledge & news discoveries
CREATE TABLE IF NOT EXISTS knowledge_ingest (
    ingest_id BIGSERIAL PRIMARY KEY,
    query TEXT NOT NULL,
    source_url TEXT NOT NULL,
    title TEXT NOT NULL,
    snippet TEXT NOT NULL,
    related_card_id TEXT,
    status TEXT NOT NULL DEFAULT 'new', -- new | drafted | published | ignored
    discovered_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_knowledge_ingest_status ON knowledge_ingest (discovered_at DESC, status);

-- 5. Strictly anonymized offline triage telemetry (SHA-256 query hash only; NO raw health narratives)
CREATE TABLE IF NOT EXISTS triage_telemetry (
    event_id BIGSERIAL PRIMARY KEY,
    query_sha256 CHAR(64) NOT NULL CHECK (query_sha256 ~ '^[0-9a-f]{64}$'),
    predicted_card_ids TEXT[] NOT NULL DEFAULT '{}',
    selected_card_id TEXT NOT NULL CHECK (selected_card_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    adapter_version INTEGER NOT NULL DEFAULT 0 CHECK (adapter_version >= 0),
    latency_ms INTEGER NOT NULL DEFAULT 0 CHECK (latency_ms >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_triage_telemetry_created ON triage_telemetry (created_at DESC);

-- 6. Mobile device push notification tokens
CREATE TABLE IF NOT EXISTS device_tokens (
    device_id TEXT PRIMARY KEY,
    push_token TEXT NOT NULL,
    platform TEXT NOT NULL CHECK (platform IN ('ios', 'android', 'web')),
    cards_version BIGINT NOT NULL DEFAULT 0,
    adapter_version INTEGER NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. Audit log of scheduled / triggered background update pipeline runs
CREATE TABLE IF NOT EXISTS pipeline_runs (
    run_id BIGSERIAL PRIMARY KEY,
    trigger TEXT NOT NULL,
    status TEXT NOT NULL,
    tavily_results INTEGER NOT NULL DEFAULT 0,
    cards_updated INTEGER NOT NULL DEFAULT 0,
    retrain_triggered BOOLEAN NOT NULL DEFAULT FALSE,
    devices_notified INTEGER NOT NULL DEFAULT 0,
    summary_json JSONB NOT NULL,
    started_at TIMESTAMPTZ NOT NULL,
    finished_at TIMESTAMPTZ NOT NULL
);
