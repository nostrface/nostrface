/**
 * Volunteer storage slice allocator + zero-dependency client-side ZIP bundle
 * builder for `/seed` (inspired by swarm.manycopies.org, 100% decentralized:
 * no coordinator server, no tracking token, works offline/Tor/Nsite).
 */
import { DEFAULT_TRACKERS } from "@nostrface/core";
import { buildVolunteerPy } from "./volunteerScript";

export type VolunteerScope = "endangered" | "flagships" | "datasets" | "all";

export interface VolunteerCandidate {
  infoHashHex: string;
  modelId: string;
  title: string;
  type: "model" | "dataset";
  totalSize: number;
  seeders: number;
  leechers: number;
  createdAt: number;
  magnetUri: string;
  formats?: string[];
}

export interface AllocatedAssignment<T extends VolunteerCandidate = VolunteerCandidate> {
  candidate: T;
  mode: "whole" | "piece-slice";
  /** Bytes assigned to this volunteer (equals totalSize for whole, subset for piece-slice). */
  assignedBytes: number;
  /** Deterministic slot index for non-overlapping sparse piece windows. */
  slot?: number;
}

export interface CategorySlice {
  id: "piece-slices" | "endangered-models" | "webseed-models" | "flagships" | "datasets";
  label: string;
  bytes: number;
  count: number;
  colorClass: string;
}

export interface VolunteerPlan<T extends VolunteerCandidate = VolunteerCandidate> {
  selected: T[];
  assignments: AllocatedAssignment<T>[];
  selectedHashes: Set<string>;
  used: number;
  budgetBytes: number;
  pct: number;
  categories: CategorySlice[];
  oversizedFlagships: number;
  pieceSliceCount: number;
}

/** Fast deterministic PRNG (Mulberry32) for reproducible per-slice anti-herd shuffles. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FLAGSHIP_THRESHOLD_BYTES = 50_000_000_000; // 50 GB

/**
 * Allocate a volunteer storage slice using weighted anti-herd sampling
 * (`weight ∝ 1 / (seeders + 1)^2`) so independent volunteers naturally spread
 * across all endangered archives rather than piling onto the exact same top 10.
 */
export function allocateVolunteerSlice<T extends VolunteerCandidate>(
  allRows: readonly T[],
  opts: {
    budgetBytes: number;
    scope: VolunteerScope;
    seed: number;
    maxItems?: number;
    includePartialSlices?: boolean;
  },
): VolunteerPlan<T> {
  const { budgetBytes, scope, seed, maxItems = 48, includePartialSlices = false } = opts;

  const eligible = allRows.filter((r) => {
    if (r.totalSize <= 0) return false;
    if (scope === "endangered") return r.seeders <= 2;
    if (scope === "datasets") return r.type === "dataset" && r.seeders <= 5;
    if (scope === "flagships") return r.type === "model" && r.totalSize >= 15_000_000_000 && r.seeders <= 5;
    return r.seeders <= 5;
  });

  const oversizedCandidates = eligible.filter(
    (r) => r.type === "model" && r.totalSize > budgetBytes && r.seeders <= 2,
  );
  const oversizedFlagships = oversizedCandidates.length;

  // Compute weighted random priority (Efraimidis-Spirakis exponential key: -ln(u) / weight)
  // Higher weight = lower key = picked earlier. Endangered 1-2 seeder swarms get highest priority.
  const rand = mulberry32(seed || 1);
  const scoreItem = (item: T) => {
    const seederWeight = 1 / Math.pow(Math.max(0, item.seeders) + 1, 2);
    const urgencyBoost =
      item.seeders >= 1 && item.seeders <= 2
        ? 3.0 // 1-2 seeders: closest to dying -> rescue first
        : item.seeders === 0
          ? 1.5
          : 0.6;
    const scopeBoost =
      scope === "flagships" && item.totalSize >= FLAGSHIP_THRESHOLD_BYTES
        ? 2.5
        : scope === "datasets" && item.type === "dataset"
          ? 2.0
          : 1.0;
    const leecherBoost = item.leechers > 0 ? 1 + Math.min(2, item.leechers * 0.25) : 1;
    const weight = Math.max(1e-6, seederWeight * urgencyBoost * scopeBoost * leecherBoost);
    const u = Math.max(1e-9, rand());
    return -Math.log(u) / weight;
  };

  let used = 0;
  const selected: T[] = [];
  const assignments: AllocatedAssignment<T>[] = [];
  const selectedHashes = new Set<string>();
  let pieceSliceCount = 0;

  // Optional sparse partial-piece slices for giant frontier models that exceed the user's whole-file budget
  if (includePartialSlices && oversizedCandidates.length > 0 && budgetBytes >= 10_000_000_000) {
    const sliceCapBytes = Math.floor(budgetBytes * (scope === "flagships" ? 0.85 : 0.45));
    const maxSlices = scope === "flagships" ? 3 : 2;
    const perSliceBytes = Math.max(
      4_000_000_000,
      Math.min(50_000_000_000, Math.floor(sliceCapBytes / maxSlices)),
    );
    const rankedBig = oversizedCandidates
      .map((item) => ({ item, key: scoreItem(item) }))
      .sort((a, b) => a.key - b.key);

    for (const { item } of rankedBig) {
      if (pieceSliceCount >= maxSlices || selected.length >= maxItems) break;
      const sliceBytes = Math.min(perSliceBytes, budgetBytes - used);
      if (sliceBytes < 4_000_000_000) break;
      const slot = Math.floor(rand() * 1024);
      selected.push(item);
      selectedHashes.add(item.infoHashHex.toLowerCase());
      assignments.push({ candidate: item, mode: "piece-slice", assignedBytes: sliceBytes, slot });
      used += sliceBytes;
      pieceSliceCount += 1;
    }
  }

  const scored = eligible
    .filter((r) => r.totalSize <= budgetBytes && !selectedHashes.has(r.infoHashHex.toLowerCase()))
    .map((item) => ({ item, key: scoreItem(item) }))
    .sort((a, b) => a.key - b.key);

  for (const { item } of scored) {
    if (selected.length >= maxItems) break;
    if (used + item.totalSize <= budgetBytes) {
      selected.push(item);
      selectedHashes.add(item.infoHashHex.toLowerCase());
      assignments.push({ candidate: item, mode: "whole", assignedBytes: item.totalSize });
      used += item.totalSize;
    }
  }

  // Category mix breakdown
  const buckets: Record<CategorySlice["id"], CategorySlice> = {
    "piece-slices": {
      id: "piece-slices",
      label: "Frontier piece slices (sparse)",
      bytes: 0,
      count: 0,
      colorClass: "bg-primary",
    },
    flagships: {
      id: "flagships",
      label: "Frontier models (≥50 GB)",
      bytes: 0,
      count: 0,
      colorClass: "bg-primary",
    },
    "endangered-models": {
      id: "endangered-models",
      label: "Endangered models (1–2 seeders)",
      bytes: 0,
      count: 0,
      colorClass: "bg-warn",
    },
    "webseed-models": {
      id: "webseed-models",
      label: "WebSeed-only / other models",
      bytes: 0,
      count: 0,
      colorClass: "bg-info",
    },
    datasets: {
      id: "datasets",
      label: "Open datasets",
      bytes: 0,
      count: 0,
      colorClass: "bg-ok",
    },
  };

  for (const a of assignments) {
    const s = a.candidate;
    if (a.mode === "piece-slice") {
      buckets["piece-slices"].bytes += a.assignedBytes;
      buckets["piece-slices"].count += 1;
    } else if (s.type === "dataset") {
      buckets.datasets.bytes += a.assignedBytes;
      buckets.datasets.count += 1;
    } else if (s.totalSize >= FLAGSHIP_THRESHOLD_BYTES) {
      buckets.flagships.bytes += a.assignedBytes;
      buckets.flagships.count += 1;
    } else if (s.seeders >= 1 && s.seeders <= 2) {
      buckets["endangered-models"].bytes += a.assignedBytes;
      buckets["endangered-models"].count += 1;
    } else {
      buckets["webseed-models"].bytes += a.assignedBytes;
      buckets["webseed-models"].count += 1;
    }
  }

  const categories = Object.values(buckets)
    .filter((b) => b.count > 0)
    .sort((a, b) => b.bytes - a.bytes);

  const pct = budgetBytes > 0 ? Math.min(100, Math.round((used / budgetBytes) * 100)) : 0;

  return {
    selected,
    assignments,
    selectedHashes,
    used,
    budgetBytes,
    pct,
    categories,
    oversizedFlagships,
    pieceSliceCount,
  };
}

// ---------------------------------------------------------------------------
// Zero-dependency PKZIP (store mode + IEEE CRC-32) builder for browser download
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export interface ZipEntryInput {
  name: string;
  content: string | Uint8Array;
  executable?: boolean;
}

/** Build a standard PKZIP archive in store mode (zero deps, works in all browsers & OSes). */
export function buildZipArchive(entries: readonly ZipEntryInput[]): Uint8Array {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const dataBytes =
      typeof entry.content === "string" ? enc.encode(entry.content) : entry.content;
    const crc = crc32(dataBytes);
    const size = dataBytes.byteLength;

    // Local file header (30 bytes + filename)
    const lh = new Uint8Array(30 + nameBytes.length);
    const lhv = new DataView(lh.buffer);
    lhv.setUint32(0, 0x04034b50, true); // signature
    lhv.setUint16(4, 20, true); // version needed
    lhv.setUint16(6, 0x0800, true); // UTF-8 flag
    lhv.setUint16(8, 0, true); // store (no compression)
    lhv.setUint16(10, 0, true); // mod time
    lhv.setUint16(12, 0x5421, true); // mod date
    lhv.setUint32(14, crc, true);
    lhv.setUint32(18, size, true);
    lhv.setUint32(22, size, true);
    lhv.setUint16(26, nameBytes.length, true);
    lhv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);

    localParts.push(lh, dataBytes);

    // Central directory header (46 bytes + filename)
    const cd = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(cd.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 0x0314, true); // Unix + version 2.0
    cdv.setUint16(6, 20, true);
    cdv.setUint16(8, 0x0800, true);
    cdv.setUint16(10, 0, true);
    cdv.setUint16(12, 0, true);
    cdv.setUint16(14, 0x5421, true);
    cdv.setUint32(16, crc, true);
    cdv.setUint32(20, size, true);
    cdv.setUint32(24, size, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint16(30, 0, true);
    cdv.setUint16(32, 0, true);
    cdv.setUint16(34, 0, true);
    cdv.setUint16(36, 0, true);
    // Unix external file attrs: 0755 for scripts, 0644 for normal files
    cdv.setUint32(38, (entry.executable ? 0o100755 : 0o100644) << 16, true);
    cdv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);

    centralParts.push(cd);
    offset += lh.byteLength + dataBytes.byteLength;
  }

  const centralSize = centralParts.reduce((sum, p) => sum + p.byteLength, 0);
  const eocd = new Uint8Array(22);
  const eocdv = new DataView(eocd.buffer);
  eocdv.setUint32(0, 0x06054b50, true);
  eocdv.setUint16(4, 0, true);
  eocdv.setUint16(6, 0, true);
  eocdv.setUint16(8, entries.length, true);
  eocdv.setUint16(10, entries.length, true);
  eocdv.setUint32(12, centralSize, true);
  eocdv.setUint32(16, offset, true);
  eocdv.setUint16(20, 0, true);

  const totalSize = offset + centralSize + eocd.byteLength;
  const out = new Uint8Array(totalSize);
  let pos = 0;
  for (const p of localParts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  for (const p of centralParts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  out.set(eocd, pos);
  return out;
}

function uploadCapToKib(uploadCap: string): number {
  const m = uploadCap.trim().toUpperCase().match(/^(\d+(?:\.\d+)?)\s*([KMGT])?$/);
  if (!m) return 0;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const u = m[2] || "K";
  if (u === "M") return Math.round(n * 1024);
  if (u === "G") return Math.round(n * 1024 * 1024);
  return Math.round(n);
}

export function buildVolunteerSetupZip(opts: {
  budgetLabel: string;
  cliArg: string;
  uploadCap: string;
  scope: VolunteerScope;
  items: readonly VolunteerCandidate[];
  assignments?: readonly AllocatedAssignment[];
  relays: readonly string[];
}): Uint8Array {
  const { budgetLabel, cliArg, uploadCap, scope, items, relays } = opts;
  const resolvedAssignments: readonly AllocatedAssignment[] =
    opts.assignments && opts.assignments.length > 0
      ? opts.assignments
      : items.map((candidate) => ({
          candidate,
          mode: "whole" as const,
          assignedBytes: candidate.totalSize,
        }));

  const limitFlag = uploadCap === "unlimited" ? "" : ` --upload-limit ${uploadCap}`;
  const wholeOnly = resolvedAssignments.filter((a) => a.mode === "whole");
  const magnetsTxt =
    (wholeOnly.length > 0 ? wholeOnly : resolvedAssignments)
      .map((a) => a.candidate.magnetUri)
      .join("\n") + "\n";

  const planJson = JSON.stringify(
    {
      schema: "nostrface-volunteer-slice/v1",
      generatedAt: new Date().toISOString(),
      budget: budgetLabel,
      scope,
      relays,
      trackers: DEFAULT_TRACKERS,
      count: resolvedAssignments.length,
      totalBytes: resolvedAssignments.reduce((s, a) => s + a.assignedBytes, 0),
      assignments: resolvedAssignments.map((a) => ({
        modelId: a.candidate.modelId,
        type: a.candidate.type,
        mode: a.mode,
        infoHashHex: a.candidate.infoHashHex,
        totalSize: a.candidate.totalSize,
        sliceBytes: a.assignedBytes,
        ...(a.slot !== undefined ? { slot: a.slot } : {}),
        seedersAtGeneration: a.candidate.seeders,
        magnetUri: a.candidate.magnetUri,
      })),
    },
    null,
    2,
  );

  const volunteerPy = buildVolunteerPy(uploadCapToKib(uploadCap));

  const shLines = [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    "# NostrFace Volunteer Storage Runner (zero account, zero central tracker)",
    "if ! command -v nf >/dev/null 2>&1; then",
    "  echo 'Installing nf CLI...'",
    "  curl -fsSL https://nostrface.co/install.sh | sh",
    '  export PATH="$HOME/.local/bin:$PATH"',
    "fi",
    `echo "Starting NostrFace volunteer rescue (${resolvedAssignments.length} archives, budget ${budgetLabel})..."`,
    `exec nf pledge --disk ${cliArg}${limitFlag}`,
    "",
  ].join("\n");

  const ps1Lines = [
    "$ErrorActionPreference = 'Stop'",
    `Write-Host "Starting NostrFace volunteer rescue (${resolvedAssignments.length} archives, budget ${budgetLabel})..."`,
    `nf pledge --disk ${cliArg}${limitFlag}`,
    "",
  ].join("\r\n");

  const partialNote = resolvedAssignments.some((a) => a.mode === "piece-slice")
    ? "  (Includes sparse partial-piece slices of 100 GB+ frontier models — use Option A!)"
    : "";

  const readme = [
    `NostrFace Volunteer Storage Bundle (${budgetLabel} · ${resolvedAssignments.length} assignments)`,
    "================================================================",
    "",
    "Option A — Zero-install Python helper (supports exact slice + sparse partial pieces):",
    partialNote,
    "  1. Install uv (https://docs.astral.sh/uv/) if not installed.",
    "  2. Inspect your slice:  uv run volunteer.py",
    "  3. Start seeding:       uv run volunteer.py --start",
    "",
    "Option B — Automated nf CLI (auto-installs nf + auto-replaces healthy swarms):",
    "  macOS / Linux:  bash start-seeding.sh",
    "  Windows:        .\\start-seeding.ps1",
    "",
    "Option C — qBittorrent / Transmission (whole archives, zero CLI):",
    "  1. Open magnets.txt and copy all lines.",
    "  2. In qBittorrent: File -> Add Torrent Link -> paste -> Download & Seed.",
    "",
    "Privacy & Safety Notes:",
    "  - Every archive/piece is SHA-256 / BEP-52 verified against signed Nostr kind:2003 manifests.",
    "  - volunteer.py rejects private torrents and symlinks before downloading payload bytes.",
    "  - BitTorrent peers can see your IP address; use a VPN or `nf --proxy` if you want IP privacy.",
    "  - No tracking token or account is embedded in this ZIP.",
    "",
    "Mirrors: https://nostrface.co/mirrors  |  https://nostrface.cx/mirrors",
    "",
  ]
    .filter((l, idx) => !(idx === 4 && !l))
    .join("\n");

  return buildZipArchive([
    { name: "README.txt", content: readme },
    { name: "volunteer.py", content: volunteerPy, executable: true },
    { name: "pledge-plan.json", content: planJson + "\n" },
    { name: "magnets.txt", content: magnetsTxt },
    { name: "start-seeding.sh", content: shLines, executable: true },
    { name: "start-seeding.ps1", content: ps1Lines },
  ]);
}
