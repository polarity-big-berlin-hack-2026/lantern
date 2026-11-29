# Hardened, minimal, non-root Dockerfile (Aikido-friendly & Google Cloud Run ready).
# TLS REQUIREMENT: Production MUST terminate TLS/HTTPS upstream (e.g. Cloud Run managed
# TLS or a trusted HTTPS reverse proxy), set REQUIRE_HTTPS=true (and FORWARDED_ALLOW_IPS
# for the trusted proxy), and NEVER expose this container directly over cleartext HTTP.
# Inject ADMIN_API_KEY, CLIENT_API_KEY, and BUNDLE_SIGNING_SECRET via Secret Manager.
FROM python:3.12-slim AS base

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PORT=8080 \
    REQUIRE_HTTPS=true

WORKDIR /workspace

# Create dedicated non-root user
RUN addgroup --system appgroup && adduser --system --ingroup appgroup appuser

COPY server/requirements.txt /workspace/server/requirements.txt
RUN pip install --upgrade pip && pip install -r /workspace/server/requirements.txt

COPY --chown=appuser:appgroup contracts /workspace/contracts
COPY --chown=appuser:appgroup data/seed-cards /workspace/data/seed-cards
COPY --chown=appuser:appgroup server /workspace/server

USER appuser

WORKDIR /workspace/server
EXPOSE 8080

# Loopback-only non-root healthcheck (never exposes or queries plaintext remote HTTP)
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python3 -c "import http.client, os, sys; c = http.client.HTTPConnection('127.0.0.1', int(os.getenv('PORT', '8080')), timeout=3); c.request('GET', '/health'); r = c.getresponse(); sys.exit(0 if r.status == 200 else 1)"

CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8080} --proxy-headers"]
