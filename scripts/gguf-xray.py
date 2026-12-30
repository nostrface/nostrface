#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""
Zero-disk HTTP-Range GGUF security X-Ray wrapper around `gguf_scan.py`
(xerj-team/Gemini-gguf-backdoor-finder, MIT).

Reads only the first 8 MiB (auto-widening to 32 MiB for giant 256K vocabs)
plus an optional 4 KiB tail check past the last tensor offset to detect
appended ZIP/ELF/PE/pickle/script polyglot cargo without downloading multi-GB
weights.

Emits `health_summary.json` matching the NostrFace Weight X-Ray sidecar schema.

Usage:
  python3 scripts/gguf-xray.py <hfRepoId> --out <dir> [--revision <sha>] [--max-files 2]
  python3 scripts/gguf-xray.py --local <file.gguf> --out <dir>
"""

import argparse
import json
import os
import re
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPT_DIR))
import gguf_scan  # noqa: E402

SAFE_REPO_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*/[A-Za-z0-9][A-Za-z0-9._-]*$")
USER_AGENT = "nostrface-gguf-xray/1.0 (+https://nostrface.co)"


def hf_headers(extra=None):
    h = {"User-Agent": USER_AGENT}
    tok = (os.environ.get("HF_TOKEN") or "").strip()
    if tok:
        h["Authorization"] = f"Bearer {tok}"
    if extra:
        h.update(extra)
    return h


def http_get_json(url, timeout=20):
    req = urllib.request.Request(url, headers=hf_headers({"Accept": "application/json"}))
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def http_get_range(url, start, end, timeout=30):
    req = urllib.request.Request(url, headers=hf_headers({"Range": f"bytes={start}-{end}"}))
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = resp.read()
        content_range = resp.headers.get("Content-Range", "")
        total_size = None
        m = re.search(r"/(\d+)$", content_range)
        if m:
            total_size = int(m.group(1))
        elif resp.headers.get("Content-Length"):
            total_size = int(resp.headers["Content-Length"])
        return data, total_size


def inspect_layout_and_arch(buf):
    """Parse header to extract architecture + exact `used` end offset for tail check."""
    if len(buf) < 24 or buf[:4] != b"GGUF":
        return None, None, None, False
    r = gguf_scan.Reader(buf)
    try:
        r.o = 4
        ver = r.num("I")
        if ver > 0xFFFF:
            r.e, r.o = ">", 4
            ver = r.num("I")
        if ver not in (2, 3):
            return None, None, None, False
        nt, nkv = r.num("Q"), r.num("Q")
        if nkv > 100_000 or nt > 1_000_000:
            return None, None, None, False
        align = 32
        arch = None
        for _ in range(nkv):
            key = r.raw().decode("utf-8", "replace")
            typ = r.num("I")
            val = r.value(typ)
            if key == "general.alignment" and isinstance(val, int) and val > 0 and (val & (val - 1)) == 0:
                align = val
            elif key == "general.architecture" and typ == gguf_scan.STRING:
                arch = val.decode("utf-8", "replace").strip()
        tens = []
        all_sized = True
        for _ in range(nt):
            _name = r.raw()
            ndim = r.num("I")
            if ndim > 4:
                return arch, None, align, False
            count = 1
            for _ in range(ndim):
                count *= r.num("Q")
            typ, off = r.num("I"), r.num("Q")
            per, width = gguf_scan.QSIZE.get(typ, (1, None))
            if width is None:
                all_sized = False
                tens.append((off, None))
            else:
                tens.append((off, count * width // per))
        data_start = r.o + (-r.o % align)
        end = 0
        for off, nbytes in sorted(tens, key=lambda x: x[0]):
            end = max(end, off + (nbytes or 0))
        used = data_start + end if tens else r.o
        return arch, used, align, all_sized
    except gguf_scan.Bad:
        return None, None, None, False


def select_gguf_files(tree, max_files=2):
    ggufs = []
    for entry in tree:
        if entry.get("type") != "file":
            continue
        p = str(entry.get("path") or "")
        if not p.lower().endswith(".gguf"):
            continue
        if p.startswith("/") or ".." in p.split("/"):
            continue
        size = int(entry.get("size") or 0)
        if size <= 0:
            continue
        lower = p.lower()
        # Skip secondary split shards (-00002-of-...) since metadata/chat_template lives in shard 1
        m_split = re.search(r"-(\d{5})-of-(\d{5})\.gguf$", lower)
        if m_split and int(m_split.group(1)) > 1:
            continue
        is_mmproj = "mmproj" in lower
        # Prefer standard model weights over mmproj, and smaller representative quants first
        ggufs.append((1 if is_mmproj else 0, size, p))
    ggufs.sort(key=lambda x: (x[0], x[1], x[2]))
    return [{"path": p, "size": size} for _, size, p in ggufs[:max_files]]


def classify_finding_bucket(where):
    w = str(where or "").lower()
    if "template" in w or "prompt" in w:
        return "chat_template"
    if w.startswith("tokenizer.") or "vocab" in w:
        return "tokenizer_vocab"
    if w == "tensors":
        return "tensor_layout"
    return "gguf_container"


def upgrade_status(current, severity):
    rank = {"PASS": 0, "WARN": 1, "FAIL": 2}
    nxt = "FAIL" if severity == "HIGH" else "WARN" if severity == "REVIEW" else "PASS"
    return nxt if rank[nxt] > rank[current] else current


def scan_local_file(file_path, partial=False):
    lines, finds, tpls = gguf_scan.scan(str(file_path), partial=partial)
    with open(file_path, "rb") as f:
        head = f.read(min(os.path.getsize(file_path), 32 * 1024 * 1024))
    arch, used, align, all_sized = inspect_layout_and_arch(head)
    return lines, finds, tpls, arch, used, align, all_sized


def scan_remote_gguf(hf_repo_id, revision, file_path, known_size, head_mb, max_head_mb):
    encoded_path = urllib.parse.quote(file_path, safe="/")
    url = f"https://huggingface.co/{hf_repo_id}/resolve/{urllib.parse.quote(revision, safe='')}/{encoded_path}"
    bytes_downloaded = 0
    cur_mb = head_mb

    while True:
        want_end = min(known_size - 1, cur_mb * 1024 * 1024 - 1) if known_size > 0 else cur_mb * 1024 * 1024 - 1
        data, total_size = http_get_range(url, 0, max(0, want_end))
        bytes_downloaded += len(data)
        remote_size = total_size or known_size or len(data)
        is_full = len(data) >= remote_size

        with tempfile.NamedTemporaryFile(prefix="nf-gguf-", suffix=".gguf", delete=False) as tf:
            tf.write(data)
            tmp_path = tf.name
        try:
            lines, finds, tpls = gguf_scan.scan(tmp_path, partial=not is_full)
        finally:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass

        cut_off = any(
            sev == "REVIEW" and where == "container" and "metadata is cut off" in msg
            for sev, where, msg in finds
        )
        if cut_off and not is_full and cur_mb < max_head_mb:
            cur_mb = min(max_head_mb, cur_mb * 4)
            continue

        arch, used, align, all_sized = inspect_layout_and_arch(data)

        # Remote tail check: catch appended ZIP/ELF/PE/pickle/script polyglot cargo with a single 4 KiB Range fetch
        if not is_full and all_sized and used is not None and align is not None and remote_size > used:
            pad = -used % align
            trailing = remote_size - used
            if trailing > pad:
                tail_start = used
                tail_end = min(remote_size - 1, used + pad + 4095)
                try:
                    tail_bytes, _ = http_get_range(url, tail_start, tail_end, timeout=15)
                    bytes_downloaded += len(tail_bytes)
                    stripped = tail_bytes.lstrip(b"\x00")
                    if stripped:
                        kind = next((v for k, v in gguf_scan.MAGIC.items() if stripped.startswith(k)), None)
                        sev = "HIGH" if kind else "REVIEW"
                        desc = (
                            f"content looks like: {kind}"
                            if kind
                            else f"starting with {stripped[:8].hex()}"
                        )
                        finds.append(
                            (sev, "container", f"{trailing} bytes after the last tensor, {desc}")
                        )
                except Exception:
                    pass

        return lines, finds, tpls, arch, bytes_downloaded


def build_summary(results, elapsed_sec, bytes_downloaded, mode):
    checks = {
        "gguf_container": {"status": "PASS"},
        "chat_template": {"status": "PASS"},
        "tokenizer_vocab": {"status": "PASS"},
        "tensor_layout": {"status": "PASS"},
    }
    flags = []
    files_scanned = []
    template_sha256 = None
    vocab_sha256 = None
    arch_family = None

    for item in results:
        fname = item["file"]
        files_scanned.append(fname)
        if not arch_family and item.get("arch"):
            arch_family = item["arch"]

        for ln in item["lines"][1:]:
            if not template_sha256:
                m_t = re.search(r"tokenizer\.chat_template:.*sha256\s+([0-9a-f]{16,64})", ln)
                if m_t:
                    template_sha256 = m_t.group(1)
            if not vocab_sha256:
                m_v = re.search(r"vocab:.*sha256\s+([0-9a-f]{16,64})", ln)
                if m_v:
                    vocab_sha256 = m_v.group(1)

        for sev, where, msg in item["finds"]:
            if sev not in ("HIGH", "REVIEW"):
                continue
            bucket = classify_finding_bucket(where)
            checks[bucket]["status"] = upgrade_status(checks[bucket]["status"], sev)
            prefix = f"{fname}: " if len(results) > 1 else ""
            line = f"[{sev}] {prefix}{where}: {msg}"
            if line not in flags and len(flags) < 40:
                flags.append(line)

    statuses = [c["status"] for c in checks.values()]
    if "FAIL" in statuses:
        overall = "FAIL"
        exit_code = 2
    elif "WARN" in statuses:
        overall = "WARN"
        exit_code = 1
    else:
        overall = "PASS"
        exit_code = 0

    summary = {
        "tool_version": "gguf-scan-1.0",
        "overall_status": overall,
        "format": "gguf",
        "mode": mode,
        "network_mb_downloaded": round(bytes_downloaded / (1024 * 1024), 2),
        "elapsed_sec": round(elapsed_sec, 2),
        "files_scanned": files_scanned,
        "checks": checks,
        "flags": flags,
    }
    if arch_family:
        summary["arch_family"] = arch_family
    if template_sha256:
        summary["template_sha256"] = template_sha256
    if vocab_sha256:
        summary["vocab_sha256"] = vocab_sha256

    return summary, exit_code


def main():
    ap = argparse.ArgumentParser(description="Zero-disk HTTP-Range GGUF X-Ray scanner for NostrFace.")
    ap.add_argument("hf_repo", nargs="?", help="Hugging Face repo ID (org/repo)")
    ap.add_argument("--local", help="Scan a local .gguf file instead of Hugging Face")
    ap.add_argument("--out", required=True, help="Output directory for health_summary.json")
    ap.add_argument("--revision", default="main", help="HF branch or commit SHA")
    ap.add_argument("--max-files", type=int, default=2, help="Max .gguf files to scan per repo")
    ap.add_argument("--head-mb", type=int, default=8, help="Initial HTTP Range size in MiB")
    ap.add_argument("--max-head-mb", type=int, default=32, help="Max HTTP Range retry size in MiB")
    args = ap.parse_args()

    t0 = time.monotonic()
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    results = []
    bytes_downloaded = 0

    if args.local:
        lp = Path(args.local)
        if not lp.is_file():
            print(f"gguf-xray: local file not found: {lp}", file=sys.stderr)
            sys.exit(3)
        lines, finds, tpls, arch, _used, _align, _sized = scan_local_file(lp, partial=False)
        results.append({"file": lp.name, "lines": lines, "finds": finds, "arch": arch})
        mode = "local"
    else:
        if not args.hf_repo or not SAFE_REPO_RE.match(args.hf_repo) or ".." in args.hf_repo:
            print(f"gguf-xray: invalid hf_repo: {args.hf_repo!r}", file=sys.stderr)
            sys.exit(3)
        rev = args.revision.strip() or "main"
        tree_url = f"https://huggingface.co/api/models/{args.hf_repo}/tree/{urllib.parse.quote(rev, safe='')}?recursive=true"
        try:
            tree = http_get_json(tree_url)
        except Exception as exc:
            print(f"gguf-xray: failed to list HF tree for {args.hf_repo}: {exc}", file=sys.stderr)
            sys.exit(3)
        if not isinstance(tree, list):
            print(f"gguf-xray: unexpected tree response for {args.hf_repo}", file=sys.stderr)
            sys.exit(3)
        selected = select_gguf_files(tree, max_files=max(1, min(6, args.max_files)))
        if not selected:
            print(f"gguf-xray: no .gguf files found in {args.hf_repo}", file=sys.stderr)
            sys.exit(3)
        for f in selected:
            try:
                lines, finds, tpls, arch, dl = scan_remote_gguf(
                    args.hf_repo,
                    rev,
                    f["path"],
                    f["size"],
                    max(1, args.head_mb),
                    max(args.head_mb, args.max_head_mb),
                )
                bytes_downloaded += dl
                results.append({"file": f["path"], "lines": lines, "finds": finds, "arch": arch})
            except Exception as exc:
                print(f"gguf-xray: failed scanning {f['path']}: {exc}", file=sys.stderr)
        if not results:
            sys.exit(3)
        mode = "range"

    summary, exit_code = build_summary(results, time.monotonic() - t0, bytes_downloaded, mode)
    (out_dir / "health_summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    sys.exit(exit_code)


if __name__ == "__main__":
    main()
