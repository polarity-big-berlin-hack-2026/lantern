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

import hashlib
import hmac
import json
import os
import re
import threading
import time
from collections import OrderedDict, deque
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated, Any

from fastapi import FastAPI, HTTPException, Query, Request, Response, Security
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.auth import (
    MIN_API_KEY_LENGTH,
    compute_bundle_signature,
    compute_sha256_hex,
    require_admin_key,
    require_client_key,
)
from app.store import MAX_ADAPTER_BYTES, ROOT_DIR, store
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
    openapi_url="/openapi.json" if _enable_docs else None,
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

# Bounded sliding-window rate limiter & per-request resource limits
_RATE_LIMIT_WINDOW_SEC = 60.0
_RATE_LIMIT_MAX_REQUESTS = max(1, min(int(os.getenv("RATE_LIMIT_PER_MINUTE", "180")), 10000))
_RATE_LIMIT_MAX_CLIENTS = 2048
_rate_limit_lock = threading.Lock()
_rate_limit_buckets: OrderedDict[str, deque[float]] = OrderedDict()

MAX_REQUEST_BODY_BYTES = max(
    4096, min(int(os.getenv("MAX_REQUEST_BODY_BYTES", str(256 * 1024))), 1024 * 1024)
)
MAX_JSON_DEPTH = 16
MAX_SIGNED_JSON_RESPONSE_BYTES = 4 * 1024 * 1024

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

_CARD_ID_PATTERN = r"^[a-z0-9]+(-[a-z0-9]+)*$"
_ISO_TIMESTAMP_PATTERN = (
    r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$"
)
_SHA256_PATTERN = r"^[a-f0-9]{64}$"
_MAX_INT32 = 2_147_483_647
_MAX_INT64 = 9_223_372_036_854_775_807


class _PayloadTooLargeError(Exception):
    """Raised when an incoming streaming request body exceeds MAX_REQUEST_BODY_BYTES."""


class _JsonDepthExceededError(Exception):
    """Raised when an incoming JSON payload exceeds MAX_JSON_DEPTH nesting."""


class _JsonDepthTracker:
    """Streaming O(n) JSON nesting-depth guard to block deeply nested JSON bombs before parsing."""

    __slots__ = ("max_depth", "depth", "in_string", "escaped")

    def __init__(self, max_depth: int = MAX_JSON_DEPTH) -> None:
        self.max_depth = max_depth
        self.depth = 0
        self.in_string = False
        self.escaped = False

    def feed(self, chunk: bytes) -> None:
        for b in chunk:
            if self.in_string:
                if self.escaped:
                    self.escaped = False
                elif b == 0x5C:  # '\\'
                    self.escaped = True
                elif b == 0x22:  # '"'
                    self.in_string = False
                continue
            if b == 0x22:  # '"'
                self.in_string = True
            elif b in (0x7B, 0x5B):  # '{' or '['
                self.depth += 1
                if self.depth > self.max_depth:
                    raise _JsonDepthExceededError("JSON nesting depth exceeds maximum allowed limit")
            elif b in (0x7D, 0x5D):  # '}' or ']'
                if self.depth > 0:
                    self.depth -= 1


def _require_https_enabled() -> bool:
    return os.getenv("REQUIRE_HTTPS", "false").strip().lower() == "true"


def _is_https_scope(scope: Scope, headers: Headers) -> bool:
    forwarded_proto = headers.get("x-forwarded-proto", "").strip()
    if forwarded_proto:
        # Use rightmost entry appended by the closest trusted proxy hop so a client
        # cannot bypass HTTPS enforcement by sending a spoofed leading "https" header.
        proxy_proto = forwarded_proto.split(",")[-1].strip().lower()
        return proxy_proto == "https"
    return str(scope.get("scheme", "http")).lower() == "https"


def _is_https_request(request: Request) -> bool:
    return _is_https_scope(request.scope, request.headers)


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


def _apply_security_headers(headers: MutableHeaders) -> None:
    for header_name, header_value in SECURITY_HEADERS.items():
        if header_name not in headers:
            headers[header_name] = header_value


def _should_sign_json_read(method: str, path: str) -> bool:
    if method != "GET":
        return False
    return path == "/api/models/latest" or path == "/api/cards" or path.startswith("/api/cards/")


class SecurityAndRateLimitMiddleware:
    """Outermost pure-ASGI security middleware enforcing HTTPS, body/depth limits,
    rate limits, authenticity signatures on critical reads, and mandatory security
    headers (including HSTS/CSP) on EVERY response — including 404/405/422/429/500/OPTIONS.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        headers = Headers(scope=scope)
        path = scope.get("path", "")
        method = str(scope.get("method", "GET")).upper()
        response_started = False

        async def send_with_security_headers(message: Message) -> None:
            nonlocal response_started
            if message["type"] == "http.response.start":
                response_started = True
                _apply_security_headers(MutableHeaders(scope=message))
            await send(message)

        if _require_https_enabled() and path != "/health" and not _is_https_scope(scope, headers):
            resp = JSONResponse(
                status_code=426,
                content={"detail": "HTTPS is required for all API requests."},
                headers={"Upgrade": "TLS/1.2", "Connection": "Upgrade"},
            )
            await resp(scope, receive, send_with_security_headers)
            return

        client = scope.get("client")
        client_ip = client[0] if client else "unknown"
        if not _check_rate_limit(client_ip):
            resp = JSONResponse(
                status_code=429,
                content={"detail": "Rate limit exceeded. Please retry shortly."},
                headers={"Retry-After": str(int(_RATE_LIMIT_WINDOW_SEC))},
            )
            await resp(scope, receive, send_with_security_headers)
            return

        # Fail closed on oversized or malformed Content-Length before buffering any bytes
        content_length_raw = headers.get("content-length")
        if content_length_raw is not None:
            try:
                content_length = int(content_length_raw.strip())
            except ValueError:
                resp = JSONResponse(
                    status_code=400,
                    content={"detail": "Invalid Content-Length header."},
                )
                await resp(scope, receive, send_with_security_headers)
                return
            if content_length < 0:
                resp = JSONResponse(
                    status_code=400,
                    content={"detail": "Invalid Content-Length header."},
                )
                await resp(scope, receive, send_with_security_headers)
                return
            if content_length > MAX_REQUEST_BODY_BYTES:
                resp = JSONResponse(
                    status_code=413,
                    content={"detail": "Request payload exceeds maximum allowed size."},
                )
                await resp(scope, receive, send_with_security_headers)
                return

        # Bound streaming/chunked bodies and JSON nesting depth incrementally before parsing
        content_type = headers.get("content-type", "").lower()
        track_json_depth = method in ("POST", "PUT", "PATCH") and (
            "json" in content_type or not content_type
        )
        depth_tracker = _JsonDepthTracker(MAX_JSON_DEPTH) if track_json_depth else None
        bytes_received = 0
        body_error: tuple[int, str] | None = None

        async def bounded_receive() -> Message:
            nonlocal bytes_received, body_error
            message = await receive()
            if message["type"] == "http.request":
                chunk = message.get("body", b"") or b""
                bytes_received += len(chunk)
                if bytes_received > MAX_REQUEST_BODY_BYTES:
                    body_error = (413, "Request payload exceeds maximum allowed size.")
                    raise _PayloadTooLargeError(body_error[1])
                if depth_tracker is not None and chunk:
                    try:
                        depth_tracker.feed(chunk)
                    except _JsonDepthExceededError as exc:
                        body_error = (400, str(exc))
                        raise
            return message

        # Optionally attach X-Lantern-Signature to critical JSON read routes when signing is configured
        sign_read = _should_sign_json_read(method, path) and (
            len(os.getenv("BUNDLE_SIGNING_SECRET", "").strip()) >= MIN_API_KEY_LENGTH
        )
        buffered_start: Message | None = None
        buffered_chunks: list[bytes] = []
        buffered_size = 0
        passthrough = not sign_read

        async def signing_send(message: Message) -> None:
            nonlocal buffered_start, buffered_size, passthrough
            # Suppress any downstream error response (e.g. FastAPI converting body errors to 400)
            # when our streaming receive guard already rejected the body with 413/400.
            if body_error is not None and not response_started:
                return
            if passthrough:
                await send_with_security_headers(message)
                return

            if message["type"] == "http.response.start":
                status_code = int(message.get("status", 200))
                resp_headers = Headers(raw=message.get("headers", []))
                is_json = "application/json" in resp_headers.get("content-type", "").lower()
                already_signed = "x-lantern-signature" in resp_headers
                if status_code != 200 or not is_json or already_signed:
                    passthrough = True
                    await send_with_security_headers(message)
                    return
                buffered_start = message
                return

            if message["type"] == "http.response.body":
                chunk = message.get("body", b"") or b""
                more_body = bool(message.get("more_body", False))
                buffered_size += len(chunk)
                if buffered_size > MAX_SIGNED_JSON_RESPONSE_BYTES:
                    passthrough = True
                    if buffered_start is not None:
                        await send_with_security_headers(buffered_start)
                        buffered_start = None
                    for prev in buffered_chunks:
                        await send({"type": "http.response.body", "body": prev, "more_body": True})
                    buffered_chunks.clear()
                    await send(message)
                    return
                buffered_chunks.append(chunk)
                if not more_body:
                    full_body = b"".join(buffered_chunks)
                    buffered_chunks.clear()
                    if buffered_start is not None:
                        sig = compute_bundle_signature(full_body)
                        if sig:
                            MutableHeaders(scope=buffered_start)["X-Lantern-Signature"] = sig
                        await send_with_security_headers(buffered_start)
                        buffered_start = None
                    await send({"type": "http.response.body", "body": full_body, "more_body": False})
                return

            await send(message)

        try:
            await self.app(scope, bounded_receive, signing_send)
        except (_PayloadTooLargeError, _JsonDepthExceededError):
            pass
        except Exception:
            if response_started:
                return
            resp = JSONResponse(
                status_code=500,
                content={"detail": "Internal server error."},
            )
            await resp(scope, receive, send_with_security_headers)
            return

        if body_error is not None and not response_started:
            err_status, err_detail = body_error
            resp = JSONResponse(status_code=err_status, content={"detail": err_detail})
            await resp(scope, receive, send_with_security_headers)


app.add_middleware(SecurityAndRateLimitMiddleware)


@app.exception_handler(Exception)
async def unhandled_exception_handler(_request: Request, _exc: Exception) -> JSONResponse:
    """Defense-in-depth handler ensuring ServerErrorMiddleware 500s always carry security headers."""
    return JSONResponse(
        status_code=500,
        content={"detail": "Internal server error."},
        headers=dict(SECURITY_HEADERS),
    )


class ScanRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    topic: str | None = Field(default=None, min_length=1, max_length=200)


class PipelineRunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    topics: list[Annotated[str, Field(min_length=1, max_length=200)]] | None = Field(
        default=None, max_length=10
    )
    news_topics: list[Annotated[str, Field(min_length=1, max_length=200)]] | None = Field(
        default=None, max_length=5
    )
    dry_run: bool = False
    include_news: bool = True
    max_news_cards: int = Field(default=1, ge=0, le=3)
    trigger_retrain: bool = False


class DeviceRegistration(BaseModel):
    model_config = ConfigDict(extra="forbid")

    device_id: str = Field(min_length=3, max_length=128, pattern=r"^[A-Za-z0-9._:@-]+$")
    push_token: str = Field(min_length=8, max_length=256, pattern=r"^[^\r\n\x00-\x1f]+$")
    platform: str = Field(pattern="^(ios|android|web)$")
    cards_version: int = Field(default=0, ge=0, le=_MAX_INT64)
    adapter_version: int = Field(default=0, ge=0, le=_MAX_INT32)


class ModelReleasePublish(BaseModel):
    model_config = ConfigDict(extra="forbid")

    adapter_version: int = Field(ge=1, le=_MAX_INT32)
    distil_slm_id: str = Field(default="", max_length=128)
    base_model_id: str = Field(min_length=1, max_length=160)
    base_model_gguf_url: str = Field(max_length=512, pattern=r"^https://[^\s]+$")
    base_model_sha256: str = Field(pattern=_SHA256_PATTERN)
    adapter_download_url: str = Field(
        max_length=512,
        pattern=r"^(https://[^\s]+|/api/models/[1-9][0-9]*/adapter)$",
    )
    adapter_sha256: str = Field(pattern=_SHA256_PATTERN)
    adapter_size_bytes: int = Field(ge=0, le=MAX_ADAPTER_BYTES)
    lora_rank: int = Field(default=32, ge=8, le=512)
    eval_score: float = Field(default=0.0, ge=0.0, le=1.0)
    system_prompt: str = Field(max_length=16000)
    cards_version_trained_on: int = Field(ge=1, le=_MAX_INT64)
    notify_devices: bool = True


class TelemetryEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")

    query_sha256: str = Field(pattern=_SHA256_PATTERN)
    predicted_card_ids: list[
        Annotated[str, Field(pattern=_CARD_ID_PATTERN, max_length=80)]
    ] = Field(default_factory=list, max_length=5)
    selected_card_id: str = Field(pattern=_CARD_ID_PATTERN, max_length=80)
    adapter_version: int = Field(ge=0, le=_MAX_INT32)
    latency_ms: int = Field(default=0, ge=0, le=600000)
    created_at: str = Field(max_length=64, pattern=_ISO_TIMESTAMP_PATTERN)


class TelemetryBatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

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


def _adapter_integrity_headers_for_file(path: Path) -> dict[str, str]:
    sha = hashlib.sha256()
    secret = os.getenv("BUNDLE_SIGNING_SECRET", "").strip()
    mac = (
        hmac.new(secret.encode("utf-8"), digestmod=hashlib.sha256)
        if len(secret) >= MIN_API_KEY_LENGTH
        else None
    )
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(65536)
            if not chunk:
                break
            sha.update(chunk)
            if mac is not None:
                mac.update(chunk)
    headers = {"X-Lantern-SHA256": sha.hexdigest()}
    if mac is not None:
        headers["X-Lantern-Signature"] = f"sha256={mac.hexdigest()}"
    return headers


@app.get("/api/models/{version}/adapter")
def download_adapter(version: int) -> Response:
    if version < 1 or version > 100000:
        raise HTTPException(status_code=400, detail="Invalid adapter version")
    adapter_file = (ADAPTERS_DIR / f"adapter-v{version}.gguf").resolve()
    if adapter_file.parent == ADAPTERS_DIR and adapter_file.is_file():
        if adapter_file.stat().st_size > MAX_ADAPTER_BYTES:
            raise HTTPException(status_code=413, detail="Adapter artifact exceeds maximum size")
        return FileResponse(
            path=adapter_file,
            media_type="application/octet-stream",
            filename=adapter_file.name,
            headers=_adapter_integrity_headers_for_file(adapter_file),
        )
    artifact = store.get_adapter_artifact(version)
    if artifact is not None:
        filename, data = artifact
        safe_name = re.sub(r"[^A-Za-z0-9._-]", "_", Path(filename).name) or f"adapter-v{version}.gguf"
        headers = {
            "Content-Disposition": f'attachment; filename="{safe_name}"',
            "X-Lantern-SHA256": compute_sha256_hex(data),
        }
        sig = compute_bundle_signature(data)
        if sig:
            headers["X-Lantern-Signature"] = sig
        return Response(
            content=data,
            media_type="application/octet-stream",
            headers=headers,
        )
    raise HTTPException(status_code=404, detail=f"Adapter v{version} not found")


@app.get("/api/sync")
def sync_bundle(
    cards_version: int = Query(default=0, ge=0, le=_MAX_INT64),
    adapter_version: int = Query(default=0, ge=0, le=_MAX_INT32),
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
        news_topics=req.news_topics,
        trigger="api",
        dry_run=req.dry_run,
        include_news=req.include_news,
        max_news_cards=req.max_news_cards,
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
