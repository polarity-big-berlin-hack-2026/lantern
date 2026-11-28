"""FastAPI backend for Lantern (Offline Emergency Assistant).

Public read routes:
  - GET  /health
  - GET  /api/sync   (monotonic global sync_revision delta + tombstones + optional HMAC signature)
  - GET  /api/cards, /api/cards/{card_id}
  - GET  /api/models/latest, /api/models/{version}/adapter

Client-authenticated write routes (require X-Client-Key header):
  - POST /api/devices/register
  - POST /api/telemetry   (strictly anonymized: SHA-256 query hash only, never raw narratives)

Admin-authenticated routes (require X-Admin-Key header; deny-by-default):
  - DELETE /api/cards/{card_id}
  - POST   /api/tavily/scan
  - POST   /api/pipeline/run
  - GET    /api/pipeline/runs
  - POST   /api/models/publish
"""

from __future__ import annotations

import json
import os
import re
import threading
import time
from collections import OrderedDict, deque
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Query, Request, Response, Security
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from app.auth import compute_bundle_signature, require_admin_key, require_client_key
from app.store import ROOT_DIR, store
from workers.notifier import notify_devices_of_update
from workers.pipeline import run_update_pipeline
from workers.tavily_scanner import run_emergency_scan

ADAPTERS_DIR = Path(os.getenv("ADAPTERS_DIR", str(ROOT_DIR / "ml" / "artifacts"))).resolve()

_enable_docs = os.getenv("ENABLE_OPENAPI_DOCS", "false").lower() == "true"

app = FastAPI(
    title="Lantern API",
    version="0.3.0",
    docs_url="/docs" if _enable_docs else None,
    redoc_url="/redoc" if _enable_docs else None,
)

_default_cors_origins = (
    "http://localhost:8081,http://127.0.0.1:8081,"
    "http://localhost:19006,http://127.0.0.1:19006"
)
_cors_origins = [
    o.strip()
    for o in os.getenv("CORS_ALLOW_ORIGINS", _default_cors_origins).split(",")
    if o.strip() and o.strip() != "*"
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["Accept", "Content-Type", "X-Client-Key", "X-Admin-Key"],
)

# Bounded sliding-window rate limiter to mitigate uncontrolled resource consumption
_RATE_LIMIT_WINDOW_SEC = 60.0
_RATE_LIMIT_MAX_REQUESTS = max(1, min(int(os.getenv("RATE_LIMIT_PER_MINUTE", "180")), 10000))
_RATE_LIMIT_MAX_CLIENTS = 2048
_rate_limit_lock = threading.Lock()
_rate_limit_buckets: OrderedDict[str, deque[float]] = OrderedDict()

SECURITY_HEADERS = {
    "Content-Security-Policy": (
        "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
    ),
    "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "geolocation=(), microphone=(), camera=()",
}


def _require_https_enabled() -> bool:
    return os.getenv("REQUIRE_HTTPS", "false").strip().lower() == "true"


def _is_https_request(request: Request) -> bool:
    forwarded_proto = request.headers.get("x-forwarded-proto", "").strip()
    if forwarded_proto:
        client_proto = forwarded_proto.split(",")[0].strip().lower()
        return client_proto == "https"
    return request.url.scheme.lower() == "https"


def _check_rate_limit(client_key: str) -> bool:
    now = time.monotonic()
    cutoff = now - _RATE_LIMIT_WINDOW_SEC
    with _rate_limit_lock:
        bucket = _rate_limit_buckets.get(client_key)
        if bucket is None:
            bucket = deque()
            _rate_limit_buckets[client_key] = bucket
        else:
            _rate_limit_buckets.move_to_end(client_key)
        while bucket and bucket[0] < cutoff:
            bucket.popleft()
        if len(bucket) >= _RATE_LIMIT_MAX_REQUESTS:
            return False
        bucket.append(now)
        while len(_rate_limit_buckets) > _RATE_LIMIT_MAX_CLIENTS:
            _rate_limit_buckets.popitem(last=False)
        return True


@app.middleware("http")
async def security_and_rate_limit_middleware(request: Request, call_next: Any) -> Response:
    if (
        _require_https_enabled()
        and request.url.path != "/health"
        and not _is_https_request(request)
    ):
        resp: Response = JSONResponse(
            status_code=426,
            content={"detail": "HTTPS is required for all API requests."},
            headers={"Upgrade": "TLS/1.2", "Connection": "Upgrade"},
        )
    else:
        client_ip = request.client.host if request.client else "unknown"
        if not _check_rate_limit(client_ip):
            resp = JSONResponse(
                status_code=429,
                content={"detail": "Rate limit exceeded. Please retry shortly."},
            )
        else:
            resp = await call_next(request)
    for header_name, header_value in SECURITY_HEADERS.items():
        resp.headers.setdefault(header_name, header_value)
    return resp


class ScanRequest(BaseModel):
    topic: str | None = Field(default=None, max_length=200)


class PipelineRunRequest(BaseModel):
    topics: list[str] | None = Field(default=None, max_length=10)
    dry_run: bool = False
    trigger_retrain: bool = False


class DeviceRegistration(BaseModel):
    device_id: str = Field(min_length=3, max_length=128)
    push_token: str = Field(min_length=8, max_length=256)
    platform: str = Field(pattern="^(ios|android|web)$")
    cards_version: int = Field(default=0, ge=0)
    adapter_version: int = Field(default=0, ge=0)


class ModelReleasePublish(BaseModel):
    adapter_version: int = Field(ge=1)
    distil_slm_id: str = Field(default="", max_length=128)
    base_model_id: str = Field(max_length=160)
    base_model_gguf_url: str = Field(max_length=512)
    base_model_sha256: str = Field(max_length=128)
    adapter_download_url: str = Field(max_length=512)
    adapter_sha256: str = Field(max_length=128)
    adapter_size_bytes: int = Field(ge=0)
    lora_rank: int = Field(default=32, ge=8, le=512)
    eval_score: float = Field(default=0.0, ge=0.0, le=1.0)
    system_prompt: str = Field(max_length=16000)
    cards_version_trained_on: int = Field(ge=1)
    notify_devices: bool = True


class TelemetryEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")

    query_sha256: str = Field(pattern="^[a-f0-9]{64}$")
    predicted_card_ids: list[str] = Field(default_factory=list, max_length=5)
    selected_card_id: str = Field(min_length=1, max_length=80)
    adapter_version: int = Field(ge=0)
    latency_ms: int = Field(default=0, ge=0, le=600000)
    created_at: str = Field(max_length=64)


class TelemetryBatch(BaseModel):
    events: list[TelemetryEvent] = Field(min_length=1, max_length=100)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok", "clickhouse": store.health_status()}


@app.get("/api/cards")
def list_cards() -> dict[str, Any]:
    latest_version, cards = store.list_cards(since_version=0)
    return {"latest_version": latest_version, "cards": cards}


@app.get("/api/cards/{card_id}")
def get_card(card_id: str) -> dict[str, Any]:
    card = store.get_card(card_id)
    if card is None:
        raise HTTPException(status_code=404, detail=f"Card '{card_id}' not found")
    return card


@app.delete("/api/cards/{card_id}", dependencies=[Security(require_admin_key)])
def delete_card(card_id: str) -> dict[str, Any]:
    new_rev = store.soft_delete_card(card_id)
    if new_rev is None:
        raise HTTPException(status_code=404, detail=f"Card '{card_id}' not found")
    return {"card_id": card_id, "deleted": True, "sync_revision": new_rev}


@app.get("/api/models/latest")
def get_latest_model() -> dict[str, Any]:
    return store.get_latest_model()


@app.get("/api/models/{version}/adapter")
def download_adapter(version: int) -> Response:
    if version < 1 or version > 100000:
        raise HTTPException(status_code=400, detail="Invalid adapter version")
    adapter_file = (ADAPTERS_DIR / f"adapter-v{version}.gguf").resolve()
    if adapter_file.parent == ADAPTERS_DIR and adapter_file.is_file():
        return FileResponse(
            path=adapter_file,
            media_type="application/octet-stream",
            filename=adapter_file.name,
        )
    artifact = store.get_adapter_artifact(version)
    if artifact is not None:
        filename, data = artifact
        safe_name = re.sub(r"[^A-Za-z0-9._-]", "_", Path(filename).name) or f"adapter-v{version}.gguf"
        return Response(
            content=data,
            media_type="application/octet-stream",
            headers={"Content-Disposition": f'attachment; filename="{safe_name}"'},
        )
    raise HTTPException(status_code=404, detail=f"Adapter v{version} not found")


@app.get("/api/sync")
def sync_bundle(
    cards_version: int = Query(default=0, ge=0),
    adapter_version: int = Query(default=0, ge=0),
) -> Response:
    latest_cards_version, updated_cards, deleted_card_ids = store.list_sync_delta(
        since_revision=cards_version
    )
    latest_model = store.get_latest_model()
    adapter_update_available = int(latest_model["adapter_version"]) > adapter_version

    payload = {
        "server_time": datetime.now(timezone.utc).isoformat(),
        "latest_cards_version": latest_cards_version,
        "updated_cards": updated_cards,
        "deleted_card_ids": deleted_card_ids,
        "adapter_update_available": adapter_update_available,
        "latest_model": latest_model if adapter_update_available else None,
    }
    body = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    headers: dict[str, str] = {}
    sig = compute_bundle_signature(body)
    if sig:
        headers["X-Lantern-Signature"] = sig
    return Response(content=body, media_type="application/json", headers=headers)


@app.post(
    "/api/devices/register",
    status_code=201,
    dependencies=[Security(require_client_key)],
)
def register_device(body: DeviceRegistration) -> dict[str, Any]:
    return store.register_device(body.model_dump())


@app.post(
    "/api/telemetry",
    status_code=202,
    dependencies=[Security(require_client_key)],
)
def ingest_telemetry(batch: TelemetryBatch) -> dict[str, Any]:
    accepted = store.record_telemetry([e.model_dump() for e in batch.events])
    return {"accepted": accepted}


@app.post("/api/tavily/scan", dependencies=[Security(require_admin_key)])
def trigger_tavily_scan(body: ScanRequest | None = None) -> dict[str, Any]:
    topic = body.topic if body and body.topic else "updated first aid CPR emergency guidelines"
    return run_emergency_scan(topic=topic, store=store)


@app.post("/api/pipeline/run", dependencies=[Security(require_admin_key)])
def trigger_pipeline_run(body: PipelineRunRequest | None = None) -> dict[str, Any]:
    req = body or PipelineRunRequest()
    return run_update_pipeline(
        store=store,
        topics=req.topics,
        trigger="api",
        dry_run=req.dry_run,
        trigger_retrain=req.trigger_retrain,
    )


@app.get("/api/pipeline/runs", dependencies=[Security(require_admin_key)])
def list_pipeline_runs(limit: int = Query(default=20, ge=1, le=50)) -> dict[str, Any]:
    return {"runs": store.list_pipeline_runs(limit=limit)}


@app.post("/api/models/publish", status_code=201, dependencies=[Security(require_admin_key)])
def publish_model(body: ModelReleasePublish) -> dict[str, Any]:
    payload = body.model_dump(exclude={"notify_devices"})
    payload["created_at"] = datetime.now(timezone.utc).isoformat()
    release = store.publish_model_release(payload)

    notify_result: dict[str, Any] = {"notified": 0, "status": "skipped"}
    if body.notify_devices:
        latest_cards_version, _ = store.list_cards(since_version=0)
        notify_result = notify_devices_of_update(
            store=store,
            latest_cards_version=latest_cards_version,
            latest_adapter_version=body.adapter_version,
        )
    return {"release": release, "notify": notify_result}
