#!/usr/bin/env python3
"""Reproducible quantitative benchmark comparing two OpenAI-compatible llama-server endpoints:
untuned base SmolLM2-135M-Instruct GGUF vs. Distil Labs fine-tuned LoRA GGUF.

Uses the exact canonical system prompt (`ml/scripts/build_prompt.py`), deterministic decoding
(`temperature=0`, `max_tokens=96`), and deterministic metrics (`ml/scripts/score_predictions.py`).
"""

from __future__ import annotations

import argparse
import json
import statistics
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from build_prompt import ROOT, TAXONOMY_PATH, build_system_prompt  # noqa: E402
from score_predictions import parse_card_ids, set_f1  # noqa: E402

DEFAULT_EVAL_FILE = ROOT / "contracts" / "examples" / "routing-io.examples.jsonl"
DEFAULT_OUT_FILE = ROOT / "ml" / "eval_results.json"


def _validate_http_url(url: str) -> str:
    cleaned = url.strip().rstrip("/")
    parsed = urllib.parse.urlparse(cleaned)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValueError(f"Unsupported or invalid endpoint URL: {url!r}")
    return cleaned


def _http_json(
    url: str,
    payload: dict[str, Any] | None = None,
    timeout: float = 30.0,
) -> tuple[int, Any]:
    validated = _validate_http_url(url)
    data = None
    headers = {"Accept": "application/json"}
    method = "GET"
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
        method = "POST"

    req = urllib.request.Request(validated, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:  # nosec B310 - scheme validated above
        body = resp.read().decode("utf-8", errors="replace")
        return resp.status, json.loads(body) if body.strip() else {}


def inspect_endpoint(base_url: str, timeout: float) -> dict[str, Any]:
    """Verify server health and collect model + active LoRA adapter metadata."""
    status, health = _http_json(f"{base_url}/health", timeout=timeout)
    if status != 200 or health.get("status") != "ok":
        raise RuntimeError(f"Endpoint {base_url}/health not healthy: HTTP {status} {health}")

    model_id = "local-model"
    model_meta: dict[str, Any] = {}
    try:
        _, models_resp = _http_json(f"{base_url}/v1/models", timeout=timeout)
        data_items = models_resp.get("data") or []
        if data_items and isinstance(data_items[0], dict):
            model_id = str(data_items[0].get("id") or model_id)
            raw_meta = data_items[0].get("meta")
            if isinstance(raw_meta, dict):
                model_meta = {
                    k: raw_meta[k]
                    for k in ("n_params", "n_ctx", "n_vocab", "n_embd", "size", "ftype")
                    if k in raw_meta
                }
    except (urllib.error.URLError, json.JSONDecodeError, KeyError):
        pass

    lora_adapters: list[dict[str, Any]] = []
    try:
        _, lora_resp = _http_json(f"{base_url}/lora-adapters", timeout=timeout)
        if isinstance(lora_resp, list):
            for entry in lora_resp:
                if isinstance(entry, dict):
                    raw_path = str(entry.get("path", ""))
                    lora_adapters.append(
                        {
                            "id": entry.get("id"),
                            "file": Path(raw_path).name if raw_path else "",
                            "scale": entry.get("scale"),
                        }
                    )
    except (urllib.error.URLError, json.JSONDecodeError):
        pass

    return {
        "model_id": model_id,
        "meta": model_meta,
        "lora_adapters": lora_adapters,
    }


def query_completion(
    base_url: str,
    model_id: str,
    system_prompt: str,
    user_text: str,
    temperature: float,
    max_tokens: int,
    timeout: float,
) -> tuple[str, float, dict[str, Any]]:
    payload = {
        "model": model_id,
        "temperature": temperature,
        "max_tokens": max_tokens,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_text},
        ],
    }
    t0 = time.perf_counter()
    _, resp = _http_json(f"{base_url}/v1/chat/completions", payload=payload, timeout=timeout)
    latency_ms = (time.perf_counter() - t0) * 1000.0

    choices = resp.get("choices") or []
    content = ""
    if choices and isinstance(choices[0], dict):
        msg = choices[0].get("message") or {}
        content = str(msg.get("content") or "").strip()

    usage = resp.get("usage") if isinstance(resp.get("usage"), dict) else {}
    return content, latency_ms, usage


def percentile(values: list[float], pct: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    idx = (len(ordered) - 1) * (pct / 100.0)
    lo = int(idx)
    hi = min(lo + 1, len(ordered) - 1)
    frac = idx - lo
    return ordered[lo] + (ordered[hi] - ordered[lo]) * frac


def evaluate_endpoint(
    label: str,
    base_url: str,
    rows: list[dict[str, Any]],
    system_prompt: str,
    valid_ids: set[str],
    temperature: float,
    max_tokens: int,
    timeout: float,
    warmup: int,
) -> dict[str, Any]:
    server_info = inspect_endpoint(base_url, timeout=timeout)
    model_id = server_info["model_id"]

    # Optional unmeasured warmup so both endpoints are benchmarked at steady state.
    for _ in range(max(0, warmup)):
        if rows:
            query_completion(
                base_url=base_url,
                model_id=model_id,
                system_prompt=system_prompt,
                user_text=rows[0]["input"],
                temperature=temperature,
                max_tokens=max_tokens,
                timeout=timeout,
            )

    valid_json_count = 0
    strict_raw_json_count = 0
    valid_tax_only_count = 0
    primary_hit_count = 0
    top1_exact_count = 0
    set_exact_count = 0
    hallucinated_id_count = 0
    f1s: list[float] = []
    latencies_ms: list[float] = []
    per_example: list[dict[str, Any]] = []

    for idx, row in enumerate(rows, start=1):
        user_text = str(row["input"])
        gold_ids: list[str] = list(row["output"]["card_ids"])

        raw_pred, latency_ms, usage = query_completion(
            base_url=base_url,
            model_id=model_id,
            system_prompt=system_prompt,
            user_text=user_text,
            temperature=temperature,
            max_tokens=max_tokens,
            timeout=timeout,
        )
        latencies_ms.append(latency_ms)

        pred_ok, pred_ids = parse_card_ids(raw_pred)
        strict_ok = False
        if pred_ok and not raw_pred.lstrip().startswith("```"):
            try:
                obj = json.loads(raw_pred.strip())
                strict_ok = isinstance(obj, dict) and list(obj.keys()) == ["card_ids"]
            except json.JSONDecodeError:
                strict_ok = False

        invalid_pred_ids = [cid for cid in pred_ids if cid not in valid_ids] if pred_ok else []
        all_valid_taxonomy = pred_ok and len(invalid_pred_ids) == 0
        hallucinated_id_count += len(invalid_pred_ids)

        if pred_ok:
            valid_json_count += 1
        if strict_ok:
            strict_raw_json_count += 1
        if all_valid_taxonomy:
            valid_tax_only_count += 1

        f1 = set_f1(pred_ids, gold_ids) if pred_ok else 0.0
        f1s.append(f1)

        is_primary_hit = pred_ok and (
            (not gold_ids and not pred_ids) or (bool(gold_ids) and gold_ids[0] in pred_ids)
        )
        is_top1_exact = pred_ok and (
            (not gold_ids and not pred_ids)
            or (bool(gold_ids) and bool(pred_ids) and pred_ids[0] == gold_ids[0])
        )
        is_set_exact = pred_ok and (set(pred_ids) == set(gold_ids))

        if is_primary_hit:
            primary_hit_count += 1
        if is_top1_exact:
            top1_exact_count += 1
        if is_set_exact:
            set_exact_count += 1

        per_example.append(
            {
                "idx": idx,
                "input": user_text,
                "gold_card_ids": gold_ids,
                "raw_output": raw_pred,
                "valid_json": pred_ok,
                "strict_raw_json": strict_ok,
                "valid_taxonomy_only": all_valid_taxonomy,
                "predicted_card_ids": pred_ids if pred_ok else None,
                "invalid_card_ids": invalid_pred_ids,
                "primary_hit": is_primary_hit,
                "top1_exact": is_top1_exact,
                "set_exact": is_set_exact,
                "set_f1": round(f1, 4),
                "latency_ms": round(latency_ms, 1),
                "completion_tokens": usage.get("completion_tokens"),
            }
        )

    n = len(rows)
    metrics = {
        "num_examples": n,
        "valid_json_count": valid_json_count,
        "valid_json_rate": round(valid_json_count / n, 4),
        "strict_raw_json_count": strict_raw_json_count,
        "strict_raw_json_rate": round(strict_raw_json_count / n, 4),
        "valid_taxonomy_ids_only_count": valid_tax_only_count,
        "valid_taxonomy_ids_only_rate": round(valid_tax_only_count / n, 4),
        "primary_card_hit_count": primary_hit_count,
        "primary_card_hit_rate": round(primary_hit_count / n, 4),
        "top1_exact_count": top1_exact_count,
        "top1_exact_rate": round(top1_exact_count / n, 4),
        "set_exact_count": set_exact_count,
        "set_exact_rate": round(set_exact_count / n, 4),
        "macro_set_f1": round(sum(f1s) / n, 4),
        "hallucinated_id_count": hallucinated_id_count,
        "mean_latency_ms": round(statistics.fmean(latencies_ms), 1),
        "median_latency_ms": round(statistics.median(latencies_ms), 1),
        "p95_latency_ms": round(percentile(latencies_ms, 95.0), 1),
    }

    return {
        "label": label,
        "server": server_info,
        "metrics": metrics,
        "examples": per_example,
    }


def _relative_repo_path(path: Path) -> str:
    try:
        return path.resolve().relative_to(ROOT.resolve()).as_posix()
    except ValueError:
        return path.name


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Compare untuned base vs. Distil Labs LoRA llama-server GGUF endpoints."
    )
    parser.add_argument("--base-url", default="http://127.0.0.1:8091")
    parser.add_argument("--tuned-url", default="http://127.0.0.1:8089")
    parser.add_argument("--eval-file", type=Path, default=DEFAULT_EVAL_FILE)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT_FILE)
    parser.add_argument("--temperature", type=float, default=0.0)
    parser.add_argument("--max-tokens", type=int, default=96)
    parser.add_argument("--timeout", type=float, default=30.0)
    parser.add_argument("--warmup", type=int, default=1)
    parser.add_argument(
        "--base-label",
        default="Untuned Base (SmolLM2-135M-Instruct-Q4_K_M.gguf)",
    )
    parser.add_argument(
        "--tuned-label",
        default="Distil Labs LoRA v1 (SmolLM2-135M-Instruct-Q4_K_M.gguf + adapter-v1.gguf)",
    )
    args = parser.parse_args()

    base_url = _validate_http_url(args.base_url)
    tuned_url = _validate_http_url(args.tuned_url)

    system_prompt, card_ids = build_system_prompt(taxonomy_path=TAXONOMY_PATH, compact=True)
    valid_ids = set(card_ids)

    rows: list[dict[str, Any]] = []
    with args.eval_file.open("r", encoding="utf-8") as fh:
        for line in fh:
            if line.strip():
                rows.append(json.loads(line))
    if not rows:
        print(f"No evaluation examples found in {args.eval_file}", file=sys.stderr)
        return 1

    print(f"Loaded {len(rows)} evaluation examples from {_relative_repo_path(args.eval_file)}")
    print(f"Canonical system prompt: {len(card_ids)} cards, {len(system_prompt)} chars")

    print(f"\nEvaluating BASE endpoint ({base_url})...")
    base_res = evaluate_endpoint(
        label=args.base_label,
        base_url=base_url,
        rows=rows,
        system_prompt=system_prompt,
        valid_ids=valid_ids,
        temperature=args.temperature,
        max_tokens=args.max_tokens,
        timeout=args.timeout,
        warmup=args.warmup,
    )

    print(f"Evaluating TUNED endpoint ({tuned_url})...")
    tuned_res = evaluate_endpoint(
        label=args.tuned_label,
        base_url=tuned_url,
        rows=rows,
        system_prompt=system_prompt,
        valid_ids=valid_ids,
        temperature=args.temperature,
        max_tokens=args.max_tokens,
        timeout=args.timeout,
        warmup=args.warmup,
    )

    bm = base_res["metrics"]
    tm = tuned_res["metrics"]

    delta = {
        "valid_json_rate_pp": round((tm["valid_json_rate"] - bm["valid_json_rate"]) * 100, 2),
        "valid_taxonomy_ids_only_rate_pp": round(
            (tm["valid_taxonomy_ids_only_rate"] - bm["valid_taxonomy_ids_only_rate"]) * 100, 2
        ),
        "primary_card_hit_rate_pp": round(
            (tm["primary_card_hit_rate"] - bm["primary_card_hit_rate"]) * 100, 2
        ),
        "top1_exact_rate_pp": round((tm["top1_exact_rate"] - bm["top1_exact_rate"]) * 100, 2),
        "set_exact_rate_pp": round((tm["set_exact_rate"] - bm["set_exact_rate"]) * 100, 2),
        "macro_set_f1_pp": round((tm["macro_set_f1"] - bm["macro_set_f1"]) * 100, 2),
        "mean_latency_ms": round(tm["mean_latency_ms"] - bm["mean_latency_ms"], 1),
        "median_latency_ms": round(tm["median_latency_ms"] - bm["median_latency_ms"], 1),
    }

    report = {
        "generated_at_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "benchmark": {
            "eval_file": _relative_repo_path(args.eval_file),
            "num_examples": len(rows),
            "emergency_examples": sum(1 for r in rows if r["output"]["card_ids"]),
            "out_of_scope_examples": sum(1 for r in rows if not r["output"]["card_ids"]),
            "taxonomy_card_count": len(card_ids),
            "system_prompt_chars": len(system_prompt),
            "temperature": args.temperature,
            "max_tokens": args.max_tokens,
            "warmup_requests": args.warmup,
            "distil_platform_heldout_eval_score": 0.9418,
        },
        "base": base_res,
        "tuned": tuned_res,
        "delta_tuned_minus_base": delta,
    }

    args.out.parent.mkdir(parents=True, exist_ok=True)
    with args.out.open("w", encoding="utf-8") as fh:
        json.dump(report, fh, indent=2)
        fh.write("\n")

    print("\n================ COMPARISON SUMMARY ================")
    header = f"{'Metric':<30} {'Base':>12} {'LoRA v1':>12} {'Delta':>12}"
    print(header)
    print("-" * len(header))
    rows_table = [
        ("Valid JSON %", bm["valid_json_rate"] * 100, tm["valid_json_rate"] * 100, delta["valid_json_rate_pp"], "%"),
        (
            "Valid Taxonomy IDs Only %",
            bm["valid_taxonomy_ids_only_rate"] * 100,
            tm["valid_taxonomy_ids_only_rate"] * 100,
            delta["valid_taxonomy_ids_only_rate_pp"],
            "%",
        ),
        (
            "Primary Card Hit %",
            bm["primary_card_hit_rate"] * 100,
            tm["primary_card_hit_rate"] * 100,
            delta["primary_card_hit_rate_pp"],
            "%",
        ),
        (
            "Top-1 Exact %",
            bm["top1_exact_rate"] * 100,
            tm["top1_exact_rate"] * 100,
            delta["top1_exact_rate_pp"],
            "%",
        ),
        (
            "Exact Set Match %",
            bm["set_exact_rate"] * 100,
            tm["set_exact_rate"] * 100,
            delta["set_exact_rate_pp"],
            "%",
        ),
        ("Macro Set F1 %", bm["macro_set_f1"] * 100, tm["macro_set_f1"] * 100, delta["macro_set_f1_pp"], "%"),
        ("Mean Latency (ms)", bm["mean_latency_ms"], tm["mean_latency_ms"], delta["mean_latency_ms"], "ms"),
        ("Median Latency (ms)", bm["median_latency_ms"], tm["median_latency_ms"], delta["median_latency_ms"], "ms"),
    ]
    for name, bv, tv, dv, unit in rows_table:
        if unit == "%":
            print(f"{name:<30} {bv:>11.1f}% {tv:>11.1f}% {dv:>+10.1f}pp")
        else:
            print(f"{name:<30} {bv:>10.1f}ms {tv:>10.1f}ms {dv:>+10.1f}ms")

    print(f"\nWrote detailed results to {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
