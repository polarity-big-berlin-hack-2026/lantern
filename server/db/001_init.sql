-- ClickHouse schema for Lantern (Offline Emergency Assistant)
-- Works with both ClickHouse Cloud and local Docker (infra/docker-compose.yml).

CREATE DATABASE IF NOT EXISTS emergency_assistant;

-- 1. Versioned emergency plan cards with a globally monotonic sync_revision
--    ReplacingMergeTree(sync_revision) guarantees incremental /api/sync cursors
--    never skip independently updated cards and properly propagate deletions.
CREATE TABLE IF NOT EXISTS emergency_assistant.cards (
    card_id String,
    version UInt32,
    sync_revision UInt64,
    title String,
    category LowCardinality(String),
    severity LowCardinality(String),
    summary String,
    call_emergency_immediately UInt8,
    keywords Array(String),
    card_json String,
    is_deleted UInt8 DEFAULT 0,
    updated_at DateTime64(3, 'UTC')
)
ENGINE = ReplacingMergeTree(sync_revision)
ORDER BY (card_id);

-- 2. Distil Labs fine-tuned LoRA adapter releases
CREATE TABLE IF NOT EXISTS emergency_assistant.model_releases (
    adapter_version UInt32,
    distil_slm_id String,
    base_model_id String,
    base_model_gguf_url String,
    base_model_sha256 String,
    adapter_download_url String,
    adapter_sha256 String,
    adapter_size_bytes UInt64,
    lora_rank UInt16,
    eval_score Float32,
    system_prompt String,
    cards_version_trained_on UInt32,
    is_active UInt8 DEFAULT 1,
    created_at DateTime64(3, 'UTC')
)
ENGINE = ReplacingMergeTree(created_at)
ORDER BY (adapter_version);

-- 3. Tavily continuous emergency knowledge & news discoveries
CREATE TABLE IF NOT EXISTS emergency_assistant.knowledge_ingest (
    ingest_id UUID DEFAULT generateUUIDv4(),
    query String,
    source_url String,
    title String,
    snippet String,
    related_card_id Nullable(String),
    status LowCardinality(String) DEFAULT 'new', -- new | drafted | published | ignored
    discovered_at DateTime64(3, 'UTC') DEFAULT now64(3)
)
ENGINE = MergeTree()
ORDER BY (discovered_at, status);

-- 4. Strictly anonymized offline triage telemetry (SHA-256 query hash only; NO raw health narratives)
CREATE TABLE IF NOT EXISTS emergency_assistant.triage_telemetry (
    event_id UUID DEFAULT generateUUIDv4(),
    query_sha256 FixedString(64),
    predicted_card_ids Array(String),
    selected_card_id String,
    adapter_version UInt32,
    latency_ms UInt32,
    created_at DateTime64(3, 'UTC'),
    CONSTRAINT chk_query_sha256 CHECK match(query_sha256, '^[0-9a-f]{64}$')
)
ENGINE = MergeTree()
ORDER BY (created_at, adapter_version);

-- 5. Mobile device push notification tokens (for notifying apps of new card/model versions)
CREATE TABLE IF NOT EXISTS emergency_assistant.device_tokens (
    device_id String,
    push_token String,
    platform LowCardinality(String), -- ios | android | web
    cards_version UInt64 DEFAULT 0,
    adapter_version UInt32 DEFAULT 0,
    is_active UInt8 DEFAULT 1,
    updated_at DateTime64(3, 'UTC') DEFAULT now64(3)
)
ENGINE = ReplacingMergeTree(updated_at)
ORDER BY (device_id);

-- 6. Audit log of scheduled / triggered background update pipeline runs
CREATE TABLE IF NOT EXISTS emergency_assistant.pipeline_runs (
    run_id UUID DEFAULT generateUUIDv4(),
    trigger LowCardinality(String), -- schedule | api | cli
    status LowCardinality(String),  -- ok | partial | failed
    tavily_results UInt32 DEFAULT 0,
    cards_updated UInt32 DEFAULT 0,
    retrain_triggered UInt8 DEFAULT 0,
    devices_notified UInt32 DEFAULT 0,
    summary_json String,
    started_at DateTime64(3, 'UTC'),
    finished_at DateTime64(3, 'UTC')
)
ENGINE = MergeTree()
ORDER BY (started_at);

-- 7. Fine-tuned LoRA GGUF binary artifacts (~7-15 MB) stored in ClickHouse
--    so ClickHouse serves as the single database for both emergency cards and trained adapters.
CREATE TABLE IF NOT EXISTS emergency_assistant.model_artifacts (
    adapter_version UInt32,
    filename String,
    sha256 FixedString(64),
    size_bytes UInt64,
    content_base64 String,
    uploaded_at DateTime64(3, 'UTC') DEFAULT now64(3)
)
ENGINE = ReplacingMergeTree(uploaded_at)
ORDER BY (adapter_version);
