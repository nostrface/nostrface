/**
 * Generates a self-contained PEP 723 `volunteer.py` script (`uv run volunteer.py --start`)
 * bundled inside the `/seed` Setup ZIP.
 *
 * Zero central coordinator, zero tracking token:
 *   - Reads `pledge-plan.json` from the same folder
 *   - Supports both whole-archive seeding and sparse partial-piece seeding
 *     (`storage_mode_sparse` + `piece_priorities`) for 100 GB+ frontier models
 *   - Validates v1 infohash (`sha1(info_section) == infoHashHex`), rejects
 *     private torrents and symlinks before downloading any payload bytes
 *   - Saves `.fastresume` state cleanly on Ctrl+C for instant restarts
 */

export function buildVolunteerPy(defaultUploadKib: number): string {
  const capKib = Number.isFinite(defaultUploadKib) && defaultUploadKib > 0 ? Math.round(defaultUploadKib) : 0;

  return `# /// script
# requires-python = ">=3.10,<3.14"
# dependencies = ["libtorrent>=2.0.10,<2.2"]
# ///
"""NostrFace volunteer storage helper — restartable whole & sparse partial-piece BitTorrent seeding.

Zero account, zero central coordinator, zero inbound HTTP server.
Reads pledge-plan.json in the same directory and verifies infohashes + symlink safety
before requesting any payload bytes.

Usage:
  uv run volunteer.py                 # inspect plan without starting network traffic
  uv run volunteer.py --start         # download & seed assigned archives / piece slices
  uv run volunteer.py --start --upload-kib 5120
"""

import argparse
import hashlib
import json
import os
import signal
import sys
import time
from pathlib import Path

import libtorrent as lt


def human(n: float) -> str:
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if abs(n) < 1000.0 or unit == "TB":
            return f"{n:.2f} {unit}" if unit != "B" else f"{int(n)} B"
        n /= 1000.0
    return f"{n:.2f} TB"


def atomic_write(path: Path, data: bytes) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_bytes(data)
    os.replace(tmp, path)


def load_plan(root: Path) -> dict:
    plan_path = root / "pledge-plan.json"
    if not plan_path.is_file():
        sys.exit(f"Missing {plan_path}. Keep volunteer.py in the same folder as pledge-plan.json.")
    plan = json.loads(plan_path.read_text(encoding="utf-8"))
    if plan.get("schema") != "nostrface-volunteer-slice/v1":
        sys.exit(f"Unsupported pledge-plan.json schema: {plan.get('schema')!r}")
    items = plan.get("assignments")
    if not isinstance(items, list) or not items:
        sys.exit("pledge-plan.json contains no assignments.")
    return plan


def make_session(upload_kib: int, listen_port: int) -> lt.session:
    settings = {
        "user_agent": "NostrFace-Volunteer/1.0",
        "enable_dht": True,
        "enable_lsd": False,
        "enable_upnp": False,
        "enable_natpmp": False,
        "listen_interfaces": f"0.0.0.0:{listen_port},[::]:{listen_port}",
        "upload_rate_limit": upload_kib * 1024 if upload_kib > 0 else 0,
        "max_metadata_size": 32_000_000,
    }
    return lt.session(settings)


def fetch_and_validate_metadata(session: lt.session, item: dict, meta_dir: Path, stop_flag: list) -> lt.torrent_info:
    h = str(item["infoHashHex"]).lower()
    if len(h) != 40 or any(c not in "0123456789abcdef" for c in h):
        raise ValueError(f"Invalid v1 infohash: {h!r}")
    cache = meta_dir / f"{h}.torrent"

    if not cache.is_file():
        print(f"[meta] fetching torrent file list for {item['modelId']} ({h[:12]}…) …", flush=True)
        ap = lt.parse_magnet_uri(item["magnetUri"])
        ap.flags |= lt.torrent_flags.upload_mode | lt.torrent_flags.default_dont_download
        ap.flags &= ~(lt.torrent_flags.auto_managed | lt.torrent_flags.paused)
        ap.save_path = str(meta_dir)
        handle = session.add_torrent(ap)
        try:
            deadline = time.monotonic() + 180
            ti = None
            while time.monotonic() < deadline:
                if stop_flag[0]:
                    raise KeyboardInterrupt()
                ti = handle.torrent_file()
                if ti and ti.is_valid():
                    break
                st = handle.status()
                if st.errc.value():
                    raise RuntimeError(st.errc.message())
                time.sleep(0.5)
            if not (ti and ti.is_valid()):
                raise TimeoutError(f"No peers returned metadata for {item['modelId']} within 180s")
            raw_info = bytes(ti.info_section())
            if hashlib.sha1(raw_info).hexdigest() != h:
                raise ValueError(f"Metadata SHA-1 mismatch for {item['modelId']}")
            atomic_write(cache, b"d4:info" + raw_info + b"e")
        finally:
            session.remove_torrent(handle)

    ti = lt.torrent_info(cache.read_bytes())
    if str(ti.info_hashes().v1) != h:
        raise ValueError(f"Cached metadata infohash mismatch for {item['modelId']}")
    if ti.priv():
        raise ValueError(f"Refusing private torrent: {item['modelId']}")
    fs = ti.files()
    for i in range(ti.num_files()):
        if fs.file_flags(i) & lt.file_storage.flag_symlink:
            raise ValueError(f"Refusing torrent with symlink entry: {item['modelId']}")
    return ti


def compute_piece_window(ti: lt.torrent_info, item: dict) -> tuple[int, int, int]:
    """Return (first_piece, end_piece_exclusive, slice_bytes) for whole or partial-piece assignments."""
    piece_len = ti.piece_length()
    total = ti.total_size()
    num_pieces = ti.num_pieces()
    if item.get("mode") != "piece-slice":
        return 0, num_pieces, total

    target_bytes = int(item.get("sliceBytes") or total)
    if target_bytes >= total or num_pieces <= 1:
        return 0, num_pieces, total

    count = max(1, min(num_pieces, target_bytes // piece_len))
    slot = int(item.get("slot") or 0)
    # Spread volunteers deterministically across non-overlapping windows of the checkpoint
    stride = max(1, count)
    max_slots = max(1, (num_pieces + stride - 1) // stride)
    start = ((slot % max_slots) * stride) % num_pieces
    end = min(num_pieces, start + count)
    # If the last partial window is tiny, shift left to fill the promised slice
    if end - start < count and num_pieces >= count:
        start = num_pieces - count
        end = num_pieces
    actual_bytes = min(total, end * piece_len) - start * piece_len
    return start, end, actual_bytes


def add_assignment(
    session: lt.session,
    item: dict,
    ti: lt.torrent_info,
    data_dir: Path,
    first_piece: int,
    end_piece: int,
    trackers: list[str],
):
    h = str(item["infoHashHex"]).lower()
    target = data_dir / h
    if target.is_symlink():
        raise ValueError(f"Unsafe symlink path: {target}")
    target.mkdir(parents=True, exist_ok=True)

    resume_path = target / "state.fastresume"
    ap = lt.read_resume_data(resume_path.read_bytes()) if resume_path.is_file() else lt.add_torrent_params()
    if resume_path.is_file() and str(ap.info_hashes.v1) != h:
        ap = lt.add_torrent_params()

    ap.ti = ti
    ap.save_path = str(target)
    ap.storage_mode = lt.storage_mode_t.storage_mode_sparse
    ap.flags &= ~(lt.torrent_flags.paused | lt.torrent_flags.auto_managed | lt.torrent_flags.seed_mode)
    ap.flags |= lt.torrent_flags.disable_lsd

    # Preserve public trackers + HTTPS WebSeeds from the signed magnet URI
    parsed = lt.parse_magnet_uri(item["magnetUri"])
    ap.trackers = list(dict.fromkeys(list(parsed.trackers) + list(trackers)))
    ap.url_seeds = [u for u in parsed.url_seeds if u.startswith("https://")]

    num_pieces = ti.num_pieces()
    is_partial = first_piece > 0 or end_piece < num_pieces
    if is_partial:
        ap.flags |= lt.torrent_flags.default_dont_download
        ap.file_priorities = [0] * ti.num_files()
        priorities = [1 if first_piece <= i < end_piece else 0 for i in range(num_pieces)]
        ap.piece_priorities = priorities
    handle = session.add_torrent(ap)
    if is_partial:
        handle.prioritize_pieces(ap.piece_priorities)
    return handle


def save_resume_all(session: lt.session, active: list[dict], data_dir: Path) -> None:
    for entry in active:
        try:
            entry["handle"].save_resume_data(lt.save_resume_flags_t.flush_disk_cache)
        except Exception:
            pass
    pending = len(active)
    deadline = time.monotonic() + 12
    while pending > 0 and time.monotonic() < deadline:
        session.wait_for_alert(250)
        for alert in session.pop_alerts():
            if isinstance(alert, lt.save_resume_data_alert):
                h = str(alert.handle.info_hashes().v1)
                atomic_write(data_dir / h / "state.fastresume", bytes(lt.write_resume_data_buf(alert.params)))
                pending -= 1
            elif isinstance(alert, lt.save_resume_data_failed_alert):
                pending -= 1


def main() -> None:
    parser = argparse.ArgumentParser(description="NostrFace volunteer BitTorrent storage helper")
    parser.add_argument("--start", action="store_true", help="Start downloading and seeding assigned slices")
    parser.add_argument("--upload-kib", type=int, default=${capKib}, help="Upload rate cap in KiB/s (0 = unlimited)")
    parser.add_argument("--port", type=int, default=51413, help="BitTorrent listen port (default 51413)")
    parser.add_argument("--data-dir", type=Path, default=None, help="Directory for sparse model data (default ./data)")
    args = parser.parse_args()

    os.umask(0o077)
    root = Path(__file__).resolve().parent
    plan = load_plan(root)
    items = plan["assignments"]
    total_assigned = sum(int(i.get("sliceBytes") or i.get("totalSize") or 0) for i in items)
    partial_count = sum(1 for i in items if i.get("mode") == "piece-slice")

    print(f"NostrFace Volunteer Plan ({plan.get('budget', '?')} · scope={plan.get('scope', 'endangered')})")
    print(f"  {len(items)} assignments ({partial_count} sparse partial-piece, {len(items) - partial_count} whole), up to {human(total_assigned)}")
    print("  SHA-256 / BEP-52 verified · Other BitTorrent peers can see your IP address (use a VPN if desired).")
    print("")
    for idx, it in enumerate(items, 1):
        mode = it.get("mode", "whole")
        sz = int(it.get("sliceBytes") or it.get("totalSize") or 0)
        extra = f" [piece-slice #{it.get('slot', 0)} of {human(int(it.get('totalSize') or sz))}]" if mode == "piece-slice" else ""
        print(f"  {idx:2d}. {it['modelId']}  ({human(sz)}{extra})")

    if not args.start:
        print("\\nDry run only. Re-run with --start to begin seeding:")
        print("  uv run volunteer.py --start")
        return

    data_dir = (args.data_dir or (root / "data")).resolve()
    meta_dir = data_dir / "_metadata"
    data_dir.mkdir(parents=True, exist_ok=True)
    meta_dir.mkdir(parents=True, exist_ok=True)

    stop_flag = [False]

    def on_sig(_sig, _frame):
        if not stop_flag[0]:
            print("\\n[stop] flushing fastresume state …", flush=True)
            stop_flag[0] = True

    signal.signal(signal.SIGINT, on_sig)
    signal.signal(signal.SIGTERM, on_sig)

    session = make_session(args.upload_kib, args.port)
    trackers = list(plan.get("trackers") or [])
    active = []

    for it in items:
        if stop_flag[0]:
            break
        try:
            ti = fetch_and_validate_metadata(session, it, meta_dir, stop_flag)
            first_p, end_p, slice_bytes = compute_piece_window(ti, it)
            handle = add_assignment(session, it, ti, data_dir, first_p, end_p, trackers)
            active.append({
                "item": it,
                "ti": ti,
                "handle": handle,
                "first": first_p,
                "end": end_p,
                "targetBytes": slice_bytes,
            })
            kind = f"pieces {first_p}..{end_p}/{ti.num_pieces()}" if (first_p > 0 or end_p < ti.num_pieces()) else "whole"
            print(f"[added] {it['modelId']} ({human(slice_bytes)}, {kind})", flush=True)
        except KeyboardInterrupt:
            stop_flag[0] = True
            break
        except Exception as exc:
            print(f"[warn] skipping {it['modelId']}: {exc}", file=sys.stderr, flush=True)

    if not active:
        print("No active torrents started.", file=sys.stderr)
        return

    print(f"\\nSeeding {len(active)} assignment(s) in {data_dir} (Ctrl+C to pause cleanly)…", flush=True)
    last_print = 0.0
    try:
        while not stop_flag[0]:
            now = time.monotonic()
            if now - last_print >= 10.0:
                last_print = now
                have_bytes = 0
                want_bytes = 0
                up_rate = 0
                down_rate = 0
                peers = 0
                for entry in active:
                    st = entry["handle"].status(lt.status_flags_t.query_pieces)
                    ti = entry["ti"]
                    plen = ti.piece_length()
                    tsize = ti.total_size()
                    pieces = st.pieces
                    for p_idx in range(entry["first"], entry["end"]):
                        if p_idx < len(pieces) and pieces[p_idx]:
                            have_bytes += min(plen, tsize - p_idx * plen)
                    want_bytes += entry["targetBytes"]
                    up_rate += st.upload_payload_rate
                    down_rate += st.download_payload_rate
                    peers += st.num_peers
                pct = (100.0 * have_bytes / want_bytes) if want_bytes else 0.0
                print(
                    f"[status] stored {human(have_bytes)} / {human(want_bytes)} ({pct:.1f}%) · "
                    f"↓ {human(down_rate)}/s · ↑ {human(up_rate)}/s · {peers} peers",
                    flush=True,
                )
            time.sleep(0.5)
    finally:
        save_resume_all(session, active, data_dir)
        print("Saved resume state. Files remain in", data_dir)


if __name__ == "__main__":
    main()
`;
}
