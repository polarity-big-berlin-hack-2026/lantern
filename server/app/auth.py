"""Deny-by-default API key guards and HMAC bundle signing for Lantern.

All secrets are read strictly from environment variables (never stored in git)
and enforced via FastAPI Security schemes with constant-time comparison.
"""

from __future__ import annotations

import hashlib
import hmac
import os

from fastapi import HTTPException, Security
from fastapi.security import APIKeyHeader

MIN_API_KEY_LENGTH = 16
MAX_API_KEY_LENGTH = 512

ADMIN_KEY_SCHEME = APIKeyHeader(name="X-Admin-Key", auto_error=False)
CLIENT_KEY_SCHEME = APIKeyHeader(name="X-Client-Key", auto_error=False)


def _verify_key(provided: str | None, env_var: str, header_name: str) -> None:
    expected = os.getenv(env_var, "").strip()
    if len(expected) < MIN_API_KEY_LENGTH:
        raise HTTPException(
            status_code=503,
            detail="Endpoint disabled: server authentication key is not configured.",
        )
    if not isinstance(provided, str):
        raise HTTPException(
            status_code=401,
            detail=f"Invalid or missing {header_name} header",
            headers={"WWW-Authenticate": "ApiKey"},
        )
    candidate = provided.strip()
    if (
        not candidate
        or len(candidate) > MAX_API_KEY_LENGTH
        or not hmac.compare_digest(candidate.encode("utf-8"), expected.encode("utf-8"))
    ):
        raise HTTPException(
            status_code=401,
            detail=f"Invalid or missing {header_name} header",
            headers={"WWW-Authenticate": "ApiKey"},
        )


def require_admin_key(
    x_admin_key: str | None = Security(ADMIN_KEY_SCHEME),
) -> str:
    """Strictly require a strong X-Admin-Key on all administrative/pipeline endpoints."""
    _verify_key(x_admin_key, "ADMIN_API_KEY", "X-Admin-Key")
    return "admin"


def require_client_key(
    x_client_key: str | None = Security(CLIENT_KEY_SCHEME),
) -> str:
    """Strictly require a strong X-Client-Key on mobile write endpoints."""
    _verify_key(x_client_key, "CLIENT_API_KEY", "X-Client-Key")
    return "client"


def compute_sha256_hex(payload_bytes: bytes) -> str:
    """Return lowercase 64-hex SHA-256 digest of payload_bytes."""
    return hashlib.sha256(payload_bytes).hexdigest()


def compute_bundle_signature(payload_bytes: bytes) -> str | None:
    """Return 'sha256=<hex>' HMAC signature when BUNDLE_SIGNING_SECRET is configured."""
    secret = os.getenv("BUNDLE_SIGNING_SECRET", "").strip()
    if len(secret) < MIN_API_KEY_LENGTH:
        return None
    digest = hmac.new(secret.encode("utf-8"), payload_bytes, hashlib.sha256).hexdigest()
    return f"sha256={digest}"
