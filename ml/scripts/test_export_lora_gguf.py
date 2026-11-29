#!/usr/bin/env python3
"""Security tests for ml/scripts/export_lora_gguf.sh archive extraction and path containment.

Extracts and executes the exact embedded Python validation/extraction and output-installation
blocks verbatim from ml/scripts/export_lora_gguf.sh (and also runs the full bash script end-to-end
when bash is available in the current environment).
"""

from __future__ import annotations

import hashlib
import io
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
EXPORT_SCRIPT = REPO_ROOT / "ml" / "scripts" / "export_lora_gguf.sh"


def extract_python_heredocs(script_path: Path) -> list[str]:
    """Extract the verbatim <<'PY' ... PY blocks from export_lora_gguf.sh."""
    text = script_path.read_text(encoding="utf-8")
    blocks = re.findall(r"<<'PY'\n(.*?)\nPY(?:\n|$)", text, flags=re.DOTALL)
    if len(blocks) != 2:
        raise RuntimeError(f"Expected 2 Python heredoc blocks in {script_path}, found {len(blocks)}")
    return blocks


def find_working_bash() -> str | None:
    candidates = [
        shutil.which("bash"),
        r"C:\Program Files\Git\bin\bash.exe",
        r"C:\Program Files\Git\usr\bin\bash.exe",
    ]
    for cand in candidates:
        if not cand or not Path(cand).is_file():
            continue
        try:
            probe = subprocess.run([cand, "-c", "true"], capture_output=True, text=True, timeout=5)
            if probe.returncode == 0:
                return cand
        except OSError:
            continue
    return None


def to_bash_path(path: Path) -> str:
    s = str(path.resolve())
    if os.name == "nt" and len(s) >= 2 and s[1] == ":":
        drive = s[0].lower()
        rest = s[2:].replace("\\", "/")
        return f"/{drive}{rest}"
    return s


def add_bytes(tf: tarfile.TarFile, name: str, data: bytes, pax_headers: dict[str, str] | None = None) -> None:
    info = tarfile.TarInfo(name=name)
    info.size = len(data)
    info.mode = 0o644
    if pax_headers:
        info.pax_headers = pax_headers
    tf.addfile(info, io.BytesIO(data))


class TestExportLoraGgufSecurity(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.extract_py, cls.install_py = extract_python_heredocs(EXPORT_SCRIPT)
        cls.bash = find_working_bash()

    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="lantern_tar_sec_"))
        self.outside_dir = self.tmp / "outside"
        self.outside_dir.mkdir()
        self.sentinel_file = self.outside_dir / "secret.txt"
        self.sentinel_file.write_text("DO_NOT_TOUCH", encoding="utf-8")

        self.llama_dir = self.tmp / "mock_llama_cpp"
        self.llama_dir.mkdir()
        self.converter = self.llama_dir / "convert_lora_to_gguf.py"
        self.converter.write_text(
            "import argparse, pathlib, sys\n"
            "p = argparse.ArgumentParser()\n"
            "p.add_argument('adapter_dir')\n"
            "p.add_argument('--base-model-id', required=True)\n"
            "p.add_argument('--outfile', required=True)\n"
            "p.add_argument('--outtype', required=True)\n"
            "args = p.parse_args()\n"
            "cfg = pathlib.Path(args.adapter_dir) / 'adapter_config.json'\n"
            "if not cfg.is_file():\n"
            "    sys.exit('missing adapter_config.json')\n"
            "pathlib.Path(args.outfile).write_bytes(b'GGUF_MOCK:' + cfg.read_bytes())\n",
            encoding="utf-8",
        )

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _run_pipeline(
        self,
        tar_path: Path,
        out_path: Path,
        base_model: str = "HuggingFaceTB/SmolLM2-135M-Instruct",
        llama_dir: Path | None = None,
    ) -> subprocess.CompletedProcess[str]:
        """Run full bash script if available, otherwise execute the exact embedded Python steps."""
        use_llama = llama_dir or self.llama_dir
        if self.bash is not None:
            cmd = [
                self.bash,
                to_bash_path(EXPORT_SCRIPT),
                "--tar",
                to_bash_path(tar_path),
                "--base-model",
                base_model,
                "--llama-cpp-dir",
                to_bash_path(use_llama),
                "--out",
                to_bash_path(out_path),
            ]
            return subprocess.run(cmd, capture_output=True, text=True, timeout=30)

        work_dir = Path(tempfile.mkdtemp(prefix="lantern_work_"))
        try:
            step1 = subprocess.run(
                [sys.executable, "-c", self.extract_py, str(tar_path), str(work_dir), str(use_llama), str(out_path), base_model],
                capture_output=True,
                text=True,
                timeout=30,
            )
            if step1.returncode != 0:
                return step1

            staged_out = work_dir / "adapter-output.gguf"
            step2 = subprocess.run(
                [
                    sys.executable,
                    str(use_llama / "convert_lora_to_gguf.py"),
                    str(work_dir / "model-adapter"),
                    f"--base-model-id={base_model}",
                    f"--outfile={staged_out}",
                    "--outtype",
                    "f16",
                ],
                capture_output=True,
                text=True,
                timeout=30,
            )
            if step2.returncode != 0:
                return step2

            step3 = subprocess.run(
                [sys.executable, "-c", self.install_py, str(staged_out), str(out_path)],
                capture_output=True,
                text=True,
                timeout=30,
            )
            return step3
        finally:
            shutil.rmtree(work_dir, ignore_errors=True)

    def _assert_rejected(self, tar_path: Path, expected_substring: str = "Security error") -> None:
        out_path = self.tmp / "out" / "adapter.gguf"
        res = self._run_pipeline(tar_path, out_path)
        self.assertNotEqual(
            res.returncode,
            0,
            f"Expected malicious archive {tar_path.name} to be REJECTED, but succeeded!\n"
            f"stdout:\n{res.stdout}\nstderr:\n{res.stderr}",
        )
        combined = res.stdout + "\n" + res.stderr
        self.assertIn(expected_substring, combined, f"Expected '{expected_substring}' in output:\n{combined}")
        self.assertFalse(out_path.exists(), "Output file must not be created for rejected archive")
        self.assertEqual(self.sentinel_file.read_text(encoding="utf-8"), "DO_NOT_TOUCH")
        self.assertFalse((self.outside_dir / "pwned.txt").exists(), "Outside file must not be written!")

    def test_script_hardening_invariants(self) -> None:
        raw = EXPORT_SCRIPT.read_bytes()
        self.assertNotIn(b"\r\n", raw, "export_lora_gguf.sh must use LF line endings")
        text = raw.decode("utf-8")
        self.assertIn("set -euo pipefail", text)
        self.assertIn("umask 077", text)
        self.assertIn('chmod 700 "$WORK_DIR"', text)
        self.assertNotIn("tf.extractall(", text, "Must never call tarfile.extractall()")
        self.assertIn("O_NOFOLLOW", text)
        self.assertIn("O_EXCL", text)
        self.assertIn("st_nlink != 1", text)
        self.assertIn("os.path.commonpath", text)

    def test_valid_clean_archive_succeeds(self) -> None:
        tar_path = self.tmp / "valid.tar.gz"
        cfg_bytes = b'{"peft_type": "LORA", "r": 8}'
        with tarfile.open(tar_path, "w:gz") as tf:
            d = tarfile.TarInfo(name="./model-adapter/")
            d.type = tarfile.DIRTYPE
            d.mode = 0o755
            tf.addfile(d)
            add_bytes(tf, "./model-adapter/adapter_config.json", cfg_bytes)
            add_bytes(tf, "model-adapter/adapter_model.safetensors", b"\x00\x01\x02\x03")

        out_path = self.tmp / "out" / "adapter-v1.gguf"
        res = self._run_pipeline(tar_path, out_path)
        self.assertEqual(res.returncode, 0, f"Valid archive failed!\nstdout:\n{res.stdout}\nstderr:\n{res.stderr}")
        self.assertTrue(out_path.is_file())
        expected_bytes = b"GGUF_MOCK:" + cfg_bytes
        self.assertEqual(out_path.read_bytes(), expected_bytes)
        expected_sha = hashlib.sha256(expected_bytes).hexdigest()
        self.assertIn(expected_sha, res.stdout)

    def test_rejects_dir_symlink_escape_tar_slip(self) -> None:
        """Exact MED 41 vector: archive creates symlink dir to outside, then writes file through it."""
        tar_path = self.tmp / "symlink_dir_escape.tar"
        with tarfile.open(tar_path, "w") as tf:
            sym = tarfile.TarInfo(name="model-adapter")
            sym.type = tarfile.SYMTYPE
            sym.linkname = str(self.outside_dir)
            tf.addfile(sym)
            add_bytes(tf, "model-adapter/pwned.txt", b"ESCAPED")
        self._assert_rejected(tar_path)

    def test_rejects_file_symlink_escape(self) -> None:
        tar_path = self.tmp / "symlink_file_escape.tar"
        with tarfile.open(tar_path, "w") as tf:
            add_bytes(tf, "model-adapter/adapter_config.json", b"{}")
            sym = tarfile.TarInfo(name="model-adapter/leak")
            sym.type = tarfile.SYMTYPE
            sym.linkname = str(self.sentinel_file)
            tf.addfile(sym)
        self._assert_rejected(tar_path)

    def test_rejects_intra_workspace_symlink(self) -> None:
        tar_path = self.tmp / "symlink_internal.tar"
        with tarfile.open(tar_path, "w") as tf:
            add_bytes(tf, "model-adapter/adapter_config.json", b"{}")
            sym = tarfile.TarInfo(name="model-adapter/alias.json")
            sym.type = tarfile.SYMTYPE
            sym.linkname = "adapter_config.json"
            tf.addfile(sym)
        self._assert_rejected(tar_path)

    def test_rejects_hardlink_escape(self) -> None:
        tar_path = self.tmp / "hardlink_escape.tar"
        with tarfile.open(tar_path, "w") as tf:
            add_bytes(tf, "model-adapter/adapter_config.json", b"{}")
            lnk = tarfile.TarInfo(name="model-adapter/hard_secret")
            lnk.type = tarfile.LNKTYPE
            lnk.linkname = str(self.sentinel_file)
            tf.addfile(lnk)
        self._assert_rejected(tar_path)

    def test_rejects_parent_dotdot_traversal(self) -> None:
        tar_path = self.tmp / "dotdot_traversal.tar"
        with tarfile.open(tar_path, "w") as tf:
            add_bytes(tf, "model-adapter/../../outside/pwned.txt", b"ESCAPED")
        self._assert_rejected(tar_path)

    def test_rejects_absolute_path_entry(self) -> None:
        tar_path = self.tmp / "abs_path.tar"
        with tarfile.open(tar_path, "w") as tf:
            add_bytes(tf, "/tmp/lantern_pwned.txt", b"ESCAPED")
        self._assert_rejected(tar_path)

    def test_rejects_backslash_and_drive_path(self) -> None:
        tar_path = self.tmp / "backslash.tar"
        with tarfile.open(tar_path, "w") as tf:
            add_bytes(tf, r"model-adapter\..\pwned.txt", b"ESCAPED")
        self._assert_rejected(tar_path)

        tar_drive = self.tmp / "drive.tar"
        with tarfile.open(tar_drive, "w") as tf:
            add_bytes(tf, "C:/Windows/pwned.txt", b"ESCAPED")
        self._assert_rejected(tar_drive)

    def test_rejects_fifo_and_device_entries(self) -> None:
        tar_fifo = self.tmp / "fifo.tar"
        with tarfile.open(tar_fifo, "w") as tf:
            add_bytes(tf, "model-adapter/adapter_config.json", b"{}")
            fifo = tarfile.TarInfo(name="model-adapter/pipe")
            fifo.type = tarfile.FIFOTYPE
            tf.addfile(fifo)
        self._assert_rejected(tar_fifo)

        tar_chr = self.tmp / "chr.tar"
        with tarfile.open(tar_chr, "w") as tf:
            add_bytes(tf, "model-adapter/adapter_config.json", b"{}")
            dev = tarfile.TarInfo(name="model-adapter/null")
            dev.type = tarfile.CHRTYPE
            tf.addfile(dev)
        self._assert_rejected(tar_chr)

    def test_rejects_duplicate_and_case_colliding_entries(self) -> None:
        tar_dup = self.tmp / "dup.tar"
        with tarfile.open(tar_dup, "w") as tf:
            add_bytes(tf, "model-adapter/adapter_config.json", b'{"a":1}')
            add_bytes(tf, "model-adapter/Adapter_Config.json", b'{"a":2}')
        self._assert_rejected(tar_dup)

    def test_rejects_pax_linkpath_and_sparse_headers(self) -> None:
        tar_pax = self.tmp / "pax_link.tar"
        with tarfile.open(tar_pax, "w", format=tarfile.PAX_FORMAT) as tf:
            add_bytes(
                tf,
                "model-adapter/adapter_config.json",
                b"{}",
                pax_headers={"linkpath": str(self.sentinel_file)},
            )
        self._assert_rejected(tar_pax)

        tar_sparse = self.tmp / "pax_sparse.tar"
        with tarfile.open(tar_sparse, "w", format=tarfile.PAX_FORMAT) as tf:
            add_bytes(
                tf,
                "model-adapter/adapter_config.json",
                b"{}",
                pax_headers={"GNU.sparse.realsize": "999999999999"},
            )
        self._assert_rejected(tar_sparse)

    def test_rejects_regular_file_trailing_slash_and_control_chars(self) -> None:
        tar_slash = self.tmp / "trailing_slash.tar"
        with tarfile.open(tar_slash, "w") as tf:
            add_bytes(tf, "model-adapter/evil/", b"data")
        self._assert_rejected(tar_slash)

        tar_ctrl = self.tmp / "ctrl_char.tar"
        with tarfile.open(tar_ctrl, "w") as tf:
            add_bytes(tf, "model-adapter/bad\nname.json", b"data")
        self._assert_rejected(tar_ctrl)

    def test_rejects_option_injection_in_base_model_and_out_filename(self) -> None:
        tar_path = self.tmp / "valid_for_arg.tar"
        with tarfile.open(tar_path, "w") as tf:
            add_bytes(tf, "model-adapter/adapter_config.json", b"{}")
        out_path = self.tmp / "out" / "adapter.gguf"
        res = self._run_pipeline(tar_path, out_path, base_model="--malicious-flag")
        self.assertNotEqual(res.returncode, 0)
        self.assertIn("Security error", res.stdout + res.stderr)

        bad_out = self.tmp / "out" / "-flag.gguf"
        res2 = self._run_pipeline(tar_path, bad_out)
        self.assertNotEqual(res2.returncode, 0)
        self.assertIn("Security error", res2.stdout + res2.stderr)


if __name__ == "__main__":
    unittest.main(verbosity=2)
