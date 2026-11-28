#!/usr/bin/env bash
set -euo pipefail

# Safely convert a Distil Labs model.tar (containing model-adapter/) into a mobile-ready GGUF LoRA adapter.
# Usage:
#   ./ml/scripts/export_lora_gguf.sh \
#     --tar ./artifacts/model.tar \
#     --base-model HuggingFaceTB/SmolLM2-135M-Instruct \
#     --llama-cpp-dir ~/git/llama.cpp \
#     --out ./artifacts/adapter-v1.gguf

TAR_PATH=""
BASE_MODEL="HuggingFaceTB/SmolLM2-135M-Instruct"
LLAMA_CPP_DIR=""
OUT_FILE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --tar) TAR_PATH="$2"; shift 2 ;;
    --base-model) BASE_MODEL="$2"; shift 2 ;;
    --llama-cpp-dir) LLAMA_CPP_DIR="$2"; shift 2 ;;
    --out) OUT_FILE="$2"; shift 2 ;;
    *) echo "Unknown argument: $1" >&2; exit 1 ;;
  esac
done

if [[ -z "$TAR_PATH" || -z "$LLAMA_CPP_DIR" || -z "$OUT_FILE" ]]; then
  echo "Required flags: --tar <model.tar> --llama-cpp-dir <path/to/llama.cpp> --out <adapter-vN.gguf>" >&2
  exit 1
fi

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

echo "[1/3] Validating and safely extracting $TAR_PATH -> $WORK_DIR"
python3 - "$TAR_PATH" "$WORK_DIR" <<'PY'
from __future__ import annotations

import inspect
import os
import posixpath
import stat
import sys
import tarfile

MAX_TOTAL_BYTES = 512 * 1024 * 1024  # 512 MiB uncompressed cap
MAX_MEMBERS = 2000
MAX_DEPTH = 32
MAX_PATH_LEN = 4096
COPY_CHUNK_BYTES = 64 * 1024
ALLOWED_TYPES = (tarfile.REGTYPE, tarfile.AREGTYPE, tarfile.DIRTYPE)

tar_path = os.path.realpath(sys.argv[1])
work_dir_arg = sys.argv[2]
if os.path.islink(work_dir_arg):
    raise SystemExit("Security error: extraction workspace must not be a symlink")
work_dir = os.path.realpath(work_dir_arg)
if not os.path.isdir(work_dir):
    raise SystemExit(f"Security error: extraction workspace is not a directory: {work_dir}")


def assert_within_work_dir(candidate_path: str, label: str, allow_root: bool = False) -> str:
    real_dest = os.path.realpath(candidate_path)
    try:
        common = os.path.commonpath([work_dir, real_dest])
    except ValueError as exc:
        raise SystemExit(f"Security error: path escapes extraction workspace: {label}") from exc
    if common != work_dir or (not allow_root and real_dest == work_dir):
        raise SystemExit(f"Security error: resolved path outside workspace: {label}")
    return real_dest


def validate_member_relpath(raw_name: str, is_dir: bool) -> list[str]:
    if not raw_name or len(raw_name) > MAX_PATH_LEN:
        raise SystemExit(f"Security error: invalid or overly long archive entry path: {raw_name!r}")
    if "\x00" in raw_name or "\\" in raw_name:
        raise SystemExit(f"Security error: archive entry contains disallowed characters: {raw_name!r}")
    if raw_name.startswith("/") or posixpath.isabs(raw_name) or os.path.isabs(raw_name):
        raise SystemExit(f"Security error: archive entry uses an absolute path: {raw_name}")
    if os.path.splitdrive(raw_name)[0]:
        raise SystemExit(f"Security error: archive entry contains a drive prefix: {raw_name}")
    if ".." in raw_name.split("/"):
        raise SystemExit(f"Security error: archive entry contains parent traversal: {raw_name}")

    norm_rel = posixpath.normpath(raw_name)
    if norm_rel == ".." or norm_rel.startswith("../") or posixpath.isabs(norm_rel):
        raise SystemExit(f"Security error: archive entry escapes extraction directory: {raw_name}")
    if norm_rel == ".":
        if not is_dir:
            raise SystemExit(f"Security error: non-directory entry targets workspace root: {raw_name}")
        return []

    parts = norm_rel.split("/")
    if len(parts) > MAX_DEPTH:
        raise SystemExit(f"Security error: archive entry exceeds maximum depth ({MAX_DEPTH}): {raw_name}")
    for part in parts:
        if part in ("", ".", "..") or ":" in part:
            raise SystemExit(f"Security error: unsafe path component in archive entry: {raw_name}")
    return parts


def ensure_safe_dir(parts: list[str]) -> str:
    current = work_dir
    for part in parts:
        current = os.path.join(current, part)
        if os.path.islink(current):
            raise SystemExit(f"Security error: symlink encountered during directory creation: {current}")
        assert_within_work_dir(current, current, allow_root=False)
        if os.path.exists(current):
            if not os.path.isdir(current):
                raise SystemExit(f"Security error: non-directory conflicts with directory path: {current}")
        else:
            os.mkdir(current, 0o755)
    return current


def extract_members_manually(tf: tarfile.TarFile, validated: list[tuple[tarfile.TarInfo, list[str]]]) -> None:
    extracted_bytes = 0
    open_flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0)
    if hasattr(os, "O_BINARY"):
        open_flags |= os.O_BINARY

    for member, parts in validated:
        if member.isdir():
            if parts:
                ensure_safe_dir(parts)
            continue

        parent_dir = ensure_safe_dir(parts[:-1])
        target_path = os.path.join(parent_dir, parts[-1])
        if os.path.islink(target_path):
            raise SystemExit(f"Security error: refusing to write through symlink: {member.name}")
        if os.path.isdir(target_path):
            raise SystemExit(f"Security error: directory conflicts with regular file: {member.name}")
        assert_within_work_dir(target_path, member.name, allow_root=False)

        src = tf.extractfile(member)
        if src is None:
            raise SystemExit(f"Security error: unreadable archive file entry: {member.name}")
        with src:
            fd = os.open(target_path, open_flags, 0o644)
            try:
                with os.fdopen(fd, "wb") as dst:
                    while True:
                        chunk = src.read(COPY_CHUNK_BYTES)
                        if not chunk:
                            break
                        extracted_bytes += len(chunk)
                        if extracted_bytes > MAX_TOTAL_BYTES:
                            raise SystemExit(
                                f"Security error: extracted payload exceeds limit ({MAX_TOTAL_BYTES} bytes)"
                            )
                        dst.write(chunk)
            except BaseException:
                if os.path.lexists(target_path) and not os.path.isdir(target_path):
                    os.unlink(target_path)
                raise


with tarfile.open(tar_path, "r:*") as tf:
    validated: list[tuple[tarfile.TarInfo, list[str]]] = []
    members: list[tarfile.TarInfo] = []
    total_bytes = 0

    for m in tf:
        if len(members) >= MAX_MEMBERS:
            raise SystemExit(f"Security error: archive exceeds maximum member count ({MAX_MEMBERS})")
        if m.issym() or m.islnk() or m.isfifo() or m.ischr() or m.isblk() or m.isdev():
            raise SystemExit(f"Security error: archive contains disallowed special/link entry: {m.name}")
        if m.type not in ALLOWED_TYPES or not (m.isreg() or m.isdir()):
            raise SystemExit(f"Security error: archive contains unsupported entry type: {m.name}")
        if m.linkname:
            raise SystemExit(f"Security error: archive entry unexpectedly specifies a link target: {m.name}")
        if m.size < 0:
            raise SystemExit(f"Security error: archive entry has negative size: {m.name}")

        total_bytes += m.size
        if total_bytes > MAX_TOTAL_BYTES:
            raise SystemExit(
                f"Security error: archive uncompressed size exceeds limit ({MAX_TOTAL_BYTES} bytes)"
            )

        parts = validate_member_relpath(m.name, is_dir=m.isdir())
        dest_candidate = os.path.join(work_dir, *parts) if parts else work_dir
        assert_within_work_dir(dest_candidate, m.name, allow_root=m.isdir())

        validated.append((m, parts))
        members.append(m)

    supports_data_filter = (
        hasattr(tarfile, "data_filter")
        and "filter" in inspect.signature(tf.extractall).parameters
    )
    if supports_data_filter:
        tf.extractall(path=work_dir, members=members, filter="data")
    else:
        extract_members_manually(tf, validated)

# Post-extraction containment and symlink audit
actual_bytes = 0
actual_files = 0
for dirpath, dirnames, filenames in os.walk(work_dir, followlinks=False):
    if os.path.islink(dirpath):
        raise SystemExit(f"Security error: symlink directory detected after extraction: {dirpath}")
    assert_within_work_dir(dirpath, dirpath, allow_root=True)

    for d in dirnames:
        full_d = os.path.join(dirpath, d)
        st = os.lstat(full_d)
        if stat.S_ISLNK(st.st_mode) or os.path.islink(full_d) or not stat.S_ISDIR(st.st_mode):
            raise SystemExit(f"Security error: symlink or non-directory found after extraction: {full_d}")
        assert_within_work_dir(full_d, full_d, allow_root=False)

    for f in filenames:
        full_f = os.path.join(dirpath, f)
        st = os.lstat(full_f)
        if stat.S_ISLNK(st.st_mode) or os.path.islink(full_f) or not stat.S_ISREG(st.st_mode):
            raise SystemExit(f"Security error: symlink or non-regular file found after extraction: {full_f}")
        assert_within_work_dir(full_f, full_f, allow_root=False)
        actual_files += 1
        actual_bytes += st.st_size
        if actual_files > MAX_MEMBERS or actual_bytes > MAX_TOTAL_BYTES:
            raise SystemExit("Security error: extracted tree exceeds allowed file count or size limits")

adapter_candidate = os.path.join(work_dir, "model-adapter")
if os.path.islink(adapter_candidate):
    raise SystemExit("Security error: model-adapter must not be a symlink")
adapter_real = assert_within_work_dir(adapter_candidate, "model-adapter", allow_root=False)
if not os.path.isdir(adapter_real):
    raise SystemExit(f"Error: model-adapter/ not found inside {tar_path}")
PY

if [[ -L "$WORK_DIR/model-adapter" || ! -d "$WORK_DIR/model-adapter" ]]; then
  echo "Error: model-adapter/ not found inside $TAR_PATH" >&2
  exit 1
fi

mkdir -p "$(dirname "$OUT_FILE")"

echo "[2/3] Converting HuggingFace PEFT LoRA adapter to GGUF..."
python3 "$LLAMA_CPP_DIR/convert_lora_to_gguf.py" \
  "$WORK_DIR/model-adapter" \
  --base-model-id "$BASE_MODEL" \
  --outfile "$OUT_FILE" \
  --outtype f16

echo "[3/3] Computing integrity checksum & file size..."
SHA256="$(shasum -a 256 "$OUT_FILE" | awk '{print $1}')"
SIZE_BYTES="$(wc -c < "$OUT_FILE" | tr -d ' ')"

cat <<EOF
Done!
  File:       $OUT_FILE
  Size bytes: $SIZE_BYTES
  SHA-256:    $SHA256
EOF
