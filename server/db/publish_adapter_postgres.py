#!/usr/bin/env python3
"""Upload a fine-tuned LoRA adapter binary (.gguf or .safetensors) and release metadata to Postgres."""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

from seed_postgres import get_pg_kwargs

ROOT = Path(__file__).resolve().parents[2]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--adapter-file", type=Path, required=True, help="Path to adapter-vN.gguf or adapter_model.safetensors")
    parser.add_argument("--adapter-version", type=int, required=True)
    parser.add_argument("--distil-slm-id", required=True)
    parser.add_argument("--base-model-id", default="HuggingFaceTB/SmolLM2-135M-Instruct")
    parser.add_argument(
        "--base-model-gguf-url",
        default="https://huggingface.co/bartowski/SmolLM2-135M-Instruct-GGUF/resolve/main/SmolLM2-135M-Instruct-Q4_K_M.gguf",
    )
    parser.add_argument("--base-model-sha256", default="verified-on-download")
    parser.add_argument("--lora-rank", type=int, default=64)
    parser.add_argument("--eval-score", type=float, default=0.0)
    parser.add_argument("--cards-version", type=int, default=1)
    parser.add_argument(
        "--job-description",
        type=Path,
        default=ROOT / "ml" / "distil" / "job_description.json",
    )
    args = parser.parse_args()

    import psycopg  # type: ignore

    data = args.adapter_file.read_bytes()
    sha256 = hashlib.sha256(data).hexdigest()
    size_bytes = len(data)
    system_prompt = json.loads(args.job_description.read_text(encoding="utf-8"))["task_description"]
    download_url = f"/api/models/{args.adapter_version}/adapter"

    kwargs = get_pg_kwargs()
    with psycopg.connect(**kwargs) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO model_releases (
                    adapter_version, distil_slm_id, base_model_id, base_model_gguf_url,
                    base_model_sha256, adapter_download_url, adapter_sha256, adapter_size_bytes,
                    lora_rank, eval_score, system_prompt, cards_version_trained_on, is_active, created_at
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, TRUE, NOW())
                ON CONFLICT (adapter_version) DO UPDATE SET
                    distil_slm_id = EXCLUDED.distil_slm_id,
                    adapter_sha256 = EXCLUDED.adapter_sha256,
                    adapter_size_bytes = EXCLUDED.adapter_size_bytes,
                    lora_rank = EXCLUDED.lora_rank,
                    eval_score = EXCLUDED.eval_score,
                    system_prompt = EXCLUDED.system_prompt,
                    cards_version_trained_on = EXCLUDED.cards_version_trained_on,
                    is_active = TRUE,
                    created_at = NOW()
                """,
                (
                    args.adapter_version,
                    args.distil_slm_id,
                    args.base_model_id,
                    args.base_model_gguf_url,
                    args.base_model_sha256,
                    download_url,
                    sha256,
                    size_bytes,
                    args.lora_rank,
                    args.eval_score,
                    system_prompt,
                    args.cards_version,
                ),
            )
            cur.execute(
                """
                INSERT INTO model_artifacts (adapter_version, filename, sha256, size_bytes, content, uploaded_at)
                VALUES (%s, %s, %s, %s, %s, NOW())
                ON CONFLICT (adapter_version) DO UPDATE SET
                    filename = EXCLUDED.filename,
                    sha256 = EXCLUDED.sha256,
                    size_bytes = EXCLUDED.size_bytes,
                    content = EXCLUDED.content,
                    uploaded_at = NOW()
                """,
                (
                    args.adapter_version,
                    args.adapter_file.name,
                    sha256,
                    size_bytes,
                    data,
                ),
            )
        conn.commit()

    print(
        f"[OK] Published adapter v{args.adapter_version} ({args.adapter_file.name}, "
        f"{size_bytes:,} bytes, sha256={sha256[:16]}...) to Postgres."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
