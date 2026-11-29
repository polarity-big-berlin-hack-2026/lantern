#!/usr/bin/env bash
set -euo pipefail
umask 077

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

require_arg_value() {
  if [[ $# -lt 2 || -z "$2" ]]; then
    echo "Missing value for argument: $1" >&2
    exit 1
  fi
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --tar) require_arg_value "$@"; TAR_PATH="$2"; shift 2 ;;
    --base-model) require_arg_value "$@"; BASE_MODEL="$2"; shift 2 ;;
    --llama-cpp-dir) require_arg_value "$@"; LLAMA_CPP_DIR="$2"; shift 2 ;;
    --out) require_arg_value "$@"; OUT_FILE="$2"; shift 2 ;;
    *) echo "Unknown argument: $1" >&2; exit 1 ;;
  esac
done

if [[ -z "$TAR_PATH" || -z "$LLAMA_CPP_DIR" || -z "$OUT_FILE" ]]; then
  echo "Required flags: --tar <model.tar> --llama-cpp-dir <path/to/llama.cpp> --out <adapter-vN.gguf>" >&2
  exit 1
fi

PYTHON_BIN=""
if command -v python3 >/dev/null 2>&1; then
  PYTHON_BIN="python3"
elif command -v python >/dev/null 2>&1; then
  PYTHON_BIN="python"
else
  echo "Error: python3 (or python) is required on PATH." >&2
  exit 1
fi

WORK_DIR="$(mktemp -d)"
chmod 700 "$WORK_DIR"
trap 'rm -rf "$WORK_DIR"' EXIT

echo "[1/3] Validating CLI paths and safely extracting $TAR_PATH -> $WORK_DIR"
"$PYTHON_BIN" - "$TAR_PATH" "$WORK_DIR" "$LLAMA_CPP_DIR" "$OUT_FILE" "$BASE_MODEL" <<'PY'
from __future__ import annotations

import os
import posixpath
import re
import stat
import sys
import tarfile

MAX_TOTAL_BYTES = 512 * 1024 * 1024  # 512 MiB uncompressed cap
MAX_MEMBERS = 2000
MAX_DEPTH = 32
MAX_PATH_LEN = 4096
COPY_CHUNK_BYTES = 64 * 1024
ALLOWED_TYPES = (tarfile.REGTYPE, tarfile.AREGTYPE, tarfile.DIRTYPE)
BASE_MODEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/-]*$")


def reject_control_chars(value: str, label: str) -> None:
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in value):
        raise SystemExit(f"Security error: {label} contains disallowed control characters")


raw_tar_arg, work_dir_arg, raw_llama_dir, raw_out_file, raw_base_model = sys.argv[1:6]

for label, val in (
    ("--tar", raw_tar_arg),
    ("work_dir", work_dir_arg),
    ("--llama-cpp-dir", raw_llama_dir),
    ("--out", raw_out_file),
    ("--base-model", raw_base_model),
):
    if not val:
        raise SystemExit(f"Security error: empty {label}")
    reject_control_chars(val, label)

if not BASE_MODEL_RE.match(raw_base_model) or ".." in raw_base_model.split("/"):
    raise SystemExit(f"Security error: invalid --base-model identifier: {raw_base_model!r}")

if raw_out_file.endswith(("/", "\\")):
    raise SystemExit(f"Security error: --out must be a file path, not a directory: {raw_out_file!r}")
out_basename = os.path.basename(raw_out_file)
if not out_basename or out_basename in (".", "..") or out_basename.startswith("-"):
    raise SystemExit(f"Security error: unsafe --out filename: {raw_out_file!r}")
if os.path.islink(raw_out_file):
    raise SystemExit(f"Security error: --out must not be an existing symlink: {raw_out_file}")
if os.path.isdir(raw_out_file):
    raise SystemExit(f"Security error: --out must not be an existing directory: {raw_out_file}")

llama_dir_real = os.path.realpath(raw_llama_dir)
if not os.path.isdir(llama_dir_real):
    raise SystemExit(f"Error: --llama-cpp-dir is not a directory: {raw_llama_dir}")
converter_path = os.path.join(llama_dir_real, "convert_lora_to_gguf.py")
if not os.path.lexists(converter_path):
    raise SystemExit(f"Error: convert_lora_to_gguf.py not found in {llama_dir_real}")
converter_lstat = os.lstat(converter_path)
if stat.S_ISLNK(converter_lstat.st_mode):
    raise SystemExit("Security error: convert_lora_to_gguf.py must not be a symlink")
converter_real = os.path.realpath(converter_path)
if os.path.commonpath([llama_dir_real, converter_real]) != llama_dir_real or not stat.S_ISREG(
    converter_lstat.st_mode
):
    raise SystemExit("Security error: convert_lora_to_gguf.py must be a regular file inside --llama-cpp-dir")

tar_path = os.path.realpath(raw_tar_arg)
if not os.path.exists(tar_path):
    raise SystemExit(f"Error: archive not found: {raw_tar_arg}")
tar_stat = os.stat(tar_path)
if not stat.S_ISREG(tar_stat.st_mode):
    raise SystemExit(f"Security error: --tar must be a regular file: {raw_tar_arg}")

if os.path.islink(work_dir_arg):
    raise SystemExit("Security error: extraction workspace must not be a symlink")
work_dir = os.path.realpath(work_dir_arg)
if not os.path.isdir(work_dir):
    raise SystemExit(f"Security error: extraction workspace is not a directory: {work_dir}")
try:
    os.chmod(work_dir, 0o700)
except OSError:
    pass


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
    reject_control_chars(raw_name, f"archive entry {raw_name!r}")
    if "\\" in raw_name:
        raise SystemExit(f"Security error: archive entry contains disallowed backslash: {raw_name!r}")
    if not is_dir and raw_name.endswith("/"):
        raise SystemExit(f"Security error: non-directory archive entry ends with '/': {raw_name!r}")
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


USE_DIR_FD = (
    os.open in os.supports_dir_fd
    and os.mkdir in os.supports_dir_fd
    and os.lstat in os.supports_dir_fd
    and hasattr(os, "O_DIRECTORY")
    and hasattr(os, "O_NOFOLLOW")
)


def open_safe_dir_fd(root_fd: int, parts: list[str]) -> int:
    """Create/traverse directories component-by-component using O_DIRECTORY | O_NOFOLLOW to prevent symlink TOCTOU."""
    dir_flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    cur_fd = os.dup(root_fd)
    try:
        for part in parts:
            try:
                os.mkdir(part, 0o700, dir_fd=cur_fd)
            except FileExistsError:
                st = os.lstat(part, dir_fd=cur_fd)
                if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode):
                    raise SystemExit(f"Security error: symlink or non-directory conflict on component: {part}")
            nxt_fd = os.open(part, dir_flags, dir_fd=cur_fd)
            os.close(cur_fd)
            cur_fd = nxt_fd
        return cur_fd
    except BaseException:
        os.close(cur_fd)
        raise


def ensure_safe_dir_path(parts: list[str]) -> str:
    current = work_dir
    for part in parts:
        current = os.path.join(current, part)
        if os.path.lexists(current):
            st = os.lstat(current)
            if stat.S_ISLNK(st.st_mode) or not stat.S_ISDIR(st.st_mode):
                raise SystemExit(f"Security error: symlink or non-directory conflict during extraction: {current}")
        else:
            os.mkdir(current, 0o700)
        assert_within_work_dir(current, current, allow_root=False)
    return current


def extract_members_manually(tf: tarfile.TarFile, validated: list[tuple[tarfile.TarInfo, list[str]]]) -> None:
    """Always extract via streaming O_CREAT|O_EXCL|O_NOFOLLOW writes with least-privilege modes (never tarfile.extractall)."""
    extracted_bytes = 0
    file_flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
    if hasattr(os, "O_BINARY"):
        file_flags |= os.O_BINARY

    root_fd: int | None = None
    if USE_DIR_FD:
        root_fd = os.open(work_dir, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)

    try:
        for member, parts in validated:
            if member.isdir():
                if parts:
                    if USE_DIR_FD and root_fd is not None:
                        d_fd = open_safe_dir_fd(root_fd, parts)
                        os.close(d_fd)
                    else:
                        ensure_safe_dir_path(parts)
                continue

            src = tf.extractfile(member)
            if src is None:
                raise SystemExit(f"Security error: unreadable archive file entry: {member.name}")

            parent_fd: int | None = None
            target_path = os.path.join(work_dir, *parts)
            try:
                if USE_DIR_FD and root_fd is not None:
                    parent_fd = open_safe_dir_fd(root_fd, parts[:-1])
                    fd = os.open(parts[-1], file_flags, 0o600, dir_fd=parent_fd)
                else:
                    parent_dir = ensure_safe_dir_path(parts[:-1])
                    target_path = os.path.join(parent_dir, parts[-1])
                    if os.path.lexists(target_path):
                        raise SystemExit(f"Security error: refusing to overwrite existing path: {member.name}")
                    assert_within_work_dir(target_path, member.name, allow_root=False)
                    fd = os.open(target_path, file_flags, 0o600)

                fd_stat = os.fstat(fd)
                if not stat.S_ISREG(fd_stat.st_mode) or fd_stat.st_nlink != 1:
                    os.close(fd)
                    raise SystemExit(f"Security error: target descriptor is not an unlinked regular file: {member.name}")

                written_for_member = 0
                with src, os.fdopen(fd, "wb") as dst:
                    while True:
                        chunk = src.read(COPY_CHUNK_BYTES)
                        if not chunk:
                            break
                        written_for_member += len(chunk)
                        extracted_bytes += len(chunk)
                        if extracted_bytes > MAX_TOTAL_BYTES:
                            raise SystemExit(
                                f"Security error: extracted payload exceeds limit ({MAX_TOTAL_BYTES} bytes)"
                            )
                        dst.write(chunk)

                if written_for_member != member.size:
                    raise SystemExit(
                        f"Security error: archive entry size mismatch for {member.name}: "
                        f"header={member.size}, extracted={written_for_member}"
                    )
            except BaseException:
                if USE_DIR_FD and parent_fd is not None:
                    try:
                        os.unlink(parts[-1], dir_fd=parent_fd)
                    except OSError:
                        pass
                elif os.path.lexists(target_path) and not os.path.isdir(target_path):
                    try:
                        os.unlink(target_path)
                    except OSError:
                        pass
                raise
            finally:
                if parent_fd is not None:
                    os.close(parent_fd)
    finally:
        if root_fd is not None:
            os.close(root_fd)


with tarfile.open(tar_path, "r:*") as tf:
    validated: list[tuple[tarfile.TarInfo, list[str]]] = []
    seen_files_folded: set[str] = set()
    seen_dirs_folded: set[str] = set()
    total_bytes = 0

    for m in tf:
        if len(validated) >= MAX_MEMBERS:
            raise SystemExit(f"Security error: archive exceeds maximum member count ({MAX_MEMBERS})")
        if m.issym() or m.islnk() or m.isfifo() or m.ischr() or m.isblk() or m.isdev() or m.issparse():
            raise SystemExit(f"Security error: archive contains disallowed special/link/sparse entry: {m.name}")
        if m.type not in ALLOWED_TYPES or not (m.isreg() or m.isdir()):
            raise SystemExit(f"Security error: archive contains unsupported entry type: {m.name}")
        if m.linkname:
            raise SystemExit(f"Security error: archive entry unexpectedly specifies a link target: {m.name}")

        pax = m.pax_headers or {}
        if "linkpath" in pax or any(str(k).startswith("GNU.sparse") for k in pax):
            raise SystemExit(f"Security error: archive entry contains disallowed PAX link/sparse header: {m.name}")
        if "path" in pax and pax["path"] != m.name:
            validate_member_relpath(str(pax["path"]), is_dir=m.isdir())

        if m.size < 0 or (m.isdir() and m.size != 0):
            raise SystemExit(f"Security error: archive entry has invalid size ({m.size}): {m.name}")

        total_bytes += m.size
        if total_bytes > MAX_TOTAL_BYTES:
            raise SystemExit(
                f"Security error: archive uncompressed size exceeds limit ({MAX_TOTAL_BYTES} bytes)"
            )

        parts = validate_member_relpath(m.name, is_dir=m.isdir())
        folded = "/".join(p.casefold() for p in parts)
        if m.isdir():
            if folded and folded in seen_files_folded:
                raise SystemExit(f"Security error: directory entry collides with file entry: {m.name}")
            if folded:
                seen_dirs_folded.add(folded)
        else:
            if not parts:
                raise SystemExit(f"Security error: regular file entry has empty relative path: {m.name}")
            if folded in seen_files_folded or folded in seen_dirs_folded:
                raise SystemExit(f"Security error: duplicate or colliding archive entry path: {m.name}")
            # Reject any file whose parent prefix was previously seen as a regular file
            for idx in range(1, len(parts)):
                parent_folded = "/".join(p.casefold() for p in parts[:idx])
                if parent_folded in seen_files_folded:
                    raise SystemExit(f"Security error: archive entry traverses through regular file: {m.name}")
                seen_dirs_folded.add(parent_folded)
            seen_files_folded.add(folded)

        dest_candidate = os.path.join(work_dir, *parts) if parts else work_dir
        assert_within_work_dir(dest_candidate, m.name, allow_root=m.isdir())

        validated.append((m, parts))

    extract_members_manually(tf, validated)

# Post-extraction containment, symlink, hardlink, and quota audit
actual_bytes = 0
actual_files = 0
for dirpath, dirnames, filenames in os.walk(work_dir, followlinks=False):
    st_dir = os.lstat(dirpath)
    if stat.S_ISLNK(st_dir.st_mode) or not stat.S_ISDIR(st_dir.st_mode):
        raise SystemExit(f"Security error: symlink or non-directory detected after extraction: {dirpath}")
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
        if st.st_nlink != 1:
            raise SystemExit(f"Security error: hardlinked file detected after extraction: {full_f}")
        assert_within_work_dir(full_f, full_f, allow_root=False)
        actual_files += 1
        actual_bytes += st.st_size
        if actual_files > MAX_MEMBERS or actual_bytes > MAX_TOTAL_BYTES:
            raise SystemExit("Security error: extracted tree exceeds allowed file count or size limits")

adapter_candidate = os.path.join(work_dir, "model-adapter")
if not os.path.lexists(adapter_candidate):
    raise SystemExit(f"Error: model-adapter/ not found inside {tar_path}")
adapter_lstat = os.lstat(adapter_candidate)
if stat.S_ISLNK(adapter_lstat.st_mode) or not stat.S_ISDIR(adapter_lstat.st_mode):
    raise SystemExit("Security error: model-adapter must be a real directory (not a symlink)")
adapter_real = assert_within_work_dir(adapter_candidate, "model-adapter", allow_root=False)
if not any(os.scandir(adapter_real)):
    raise SystemExit(f"Error: model-adapter/ inside {tar_path} is empty")
PY

if [[ -L "$WORK_DIR/model-adapter" || ! -d "$WORK_DIR/model-adapter" ]]; then
  echo "Error: model-adapter/ not found inside $TAR_PATH" >&2
  exit 1
fi

STAGED_OUT="$WORK_DIR/adapter-output.gguf"

echo "[2/3] Converting HuggingFace PEFT LoRA adapter to GGUF..."
"$PYTHON_BIN" "$LLAMA_CPP_DIR/convert_lora_to_gguf.py" \
  "$WORK_DIR/model-adapter" \
  --base-model-id="$BASE_MODEL" \
  --outfile="$STAGED_OUT" \
  --outtype f16

echo "[3/3] Safely installing output & computing integrity checksum..."
"$PYTHON_BIN" - "$STAGED_OUT" "$OUT_FILE" <<'PY'
from __future__ import annotations

import hashlib
import os
import stat
import sys

staged_out, final_out = sys.argv[1:3]

st_staged = os.lstat(staged_out)
if stat.S_ISLNK(st_staged.st_mode) or not stat.S_ISREG(st_staged.st_mode):
    raise SystemExit(f"Security error: converter did not produce a regular output file: {staged_out}")

if os.path.islink(final_out):
    raise SystemExit(f"Security error: refusing to overwrite symlink at --out: {final_out}")
if os.path.isdir(final_out):
    raise SystemExit(f"Security error: --out points to a directory: {final_out}")

out_dir = os.path.dirname(os.path.abspath(final_out))
os.makedirs(out_dir, mode=0o755, exist_ok=True)
if os.path.islink(final_out):
    raise SystemExit(f"Security error: refusing to overwrite symlink at --out: {final_out}")

tmp_dest = os.path.join(out_dir, f".{os.path.basename(final_out)}.{os.getpid()}.tmp")
open_flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
if hasattr(os, "O_BINARY"):
    open_flags |= os.O_BINARY

h = hashlib.sha256()
size_bytes = 0
try:
    fd = os.open(tmp_dest, open_flags, 0o600)
    with open(staged_out, "rb") as src, os.fdopen(fd, "wb") as dst:
        while True:
            chunk = src.read(64 * 1024)
            if not chunk:
                break
            h.update(chunk)
            size_bytes += len(chunk)
            dst.write(chunk)
    os.replace(tmp_dest, final_out)
except BaseException:
    if os.path.lexists(tmp_dest):
        try:
            os.unlink(tmp_dest)
        except OSError:
            pass
    raise

print("Done!")
print(f"  File:       {final_out}")
print(f"  Size bytes: {size_bytes}")
print(f"  SHA-256:    {h.hexdigest()}")
PY
