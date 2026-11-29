#!/usr/bin/env python3
"""Validate Lantern routing datasets (ml/data/*.jsonl) against contracts/taxonomy.json."""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TAXONOMY_PATH = ROOT / "contracts" / "taxonomy.json"
DATA_DIR = ROOT / "ml" / "data"


def load_valid_ids() -> set[str]:
    data = json.loads(TAXONOMY_PATH.read_text(encoding="utf-8"))
    return {c["card_id"] for c in data["cards"]}


def validate_card_ids(card_ids: object, valid_ids: set[str], label: str) -> list[str]:
    errors: list[str] = []
    if not isinstance(card_ids, list):
        return [f"{label}: card_ids must be a list"]
    if len(card_ids) > 3:
        errors.append(f"{label}: expected 0..3 card_ids, got {len(card_ids)}")
    seen: set[str] = set()
    for cid in card_ids:
        if not isinstance(cid, str) or cid not in valid_ids:
            errors.append(f"{label}: unknown card_id {cid!r}")
        elif cid in seen:
            errors.append(f"{label}: duplicate card_id {cid!r}")
        else:
            seen.add(cid)
    return errors


def validate_chat_jsonl(path: Path, valid_ids: set[str]) -> tuple[int, set[str], list[str]]:
    errors: list[str] = []
    inputs: set[str] = set()
    count = 0
    for lineno, raw in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        line = raw.strip()
        if not line:
            continue
        count += 1
        label = f"{path.name}:{lineno}"
        try:
            row = json.loads(line)
        except json.JSONDecodeError as exc:
            errors.append(f"{label}: invalid JSON ({exc})")
            continue
        msgs = row.get("messages")
        if not isinstance(msgs, list) or len(msgs) < 2:
            errors.append(f"{label}: expected messages list with user + assistant")
            continue
        user_msg = msgs[-2].get("content", "")
        asst_msg = msgs[-1].get("content", "")
        if not isinstance(user_msg, str) or not user_msg.strip():
            errors.append(f"{label}: empty user message")
        else:
            inputs.add(user_msg.strip().lower())
        try:
            parsed = json.loads(asst_msg)
        except Exception as exc:
            errors.append(f"{label}: assistant content is not valid JSON ({exc})")
            continue
        if not isinstance(parsed, dict) or set(parsed.keys()) != {"card_ids"}:
            errors.append(f"{label}: assistant JSON must have exact key 'card_ids'")
            continue
        errors.extend(validate_card_ids(parsed["card_ids"], valid_ids, label))
    return count, inputs, errors


def validate_team_feedback(path: Path, valid_ids: set[str], test_inputs: set[str]) -> tuple[int, list[str]]:
    errors: list[str] = []
    count = 0
    for lineno, raw in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        count += 1
        label = f"{path.name}:{lineno}"
        try:
            row = json.loads(line)
        except json.JSONDecodeError as exc:
            errors.append(f"{label}: invalid JSON ({exc})")
            continue
        if not isinstance(row, dict):
            errors.append(f"{label}: expected JSON object")
            continue
        inp = row.get("input")
        if not isinstance(inp, str) or not inp.strip():
            errors.append(f"{label}: 'input' must be a non-empty string")
        elif inp.strip().lower() in test_inputs:
            print(f"[warn] {label}: input matches an existing test.jsonl row (keep out of train split)")
        errors.extend(validate_card_ids(row.get("card_ids"), valid_ids, label))
        if "got" in row and row["got"] is not None:
            if not isinstance(row["got"], list) or not all(isinstance(x, str) for x in row["got"]):
                errors.append(f"{label}: optional 'got' must be a list of strings")
    return count, errors


def main() -> int:
    valid_ids = load_valid_ids()
    all_errors: list[str] = []

    test_path = DATA_DIR / "test.jsonl"
    train_path = DATA_DIR / "train.jsonl"
    feedback_path = DATA_DIR / "team-feedback.jsonl"

    test_inputs: set[str] = set()
    if test_path.exists():
        n_test, test_inputs, errs = validate_chat_jsonl(test_path, valid_ids)
        all_errors.extend(errs)
        print(f"[OK] {test_path.name}: {n_test} rows checked ({len(errs)} errors)")
    if train_path.exists():
        n_train, _, errs = validate_chat_jsonl(train_path, valid_ids)
        all_errors.extend(errs)
        print(f"[OK] {train_path.name}: {n_train} rows checked ({len(errs)} errors)")
    if feedback_path.exists():
        n_fb, errs = validate_team_feedback(feedback_path, valid_ids, test_inputs)
        all_errors.extend(errs)
        print(f"[OK] {feedback_path.name}: {n_fb} rows checked ({len(errs)} errors)")

    if all_errors:
        print("\nValidation failed:")
        for e in all_errors[:30]:
            print(f"  - {e}")
        if len(all_errors) > 30:
            print(f"  ... and {len(all_errors) - 30} more errors")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
