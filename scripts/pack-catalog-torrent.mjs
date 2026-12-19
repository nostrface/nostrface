#!/usr/bin/env node
/**
 * Pack a NostrFace catalog snapshot directory (stats.json, snapshot.json, and/or
 * signed release tarballs) into a canonical BEP-52 hybrid v1+v2 .torrent file
 * and Magnet URI so seedboxes and community nodes can auto-seed the catalog.
 *
 * Usage:
 *   node scripts/pack-catalog-torrent.mjs \
 *     --input ./catalog-dir \
 *     --out ./nostrface-catalog.torrent \
 *     [--name nostrface-catalog]
 */

import { readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dir = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dir, "..");
const CORE_DIR = process.env.CORE_DIR || path.join(REPO_ROOT, "packages/core/dist");

if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log(`Usage: node scripts/pack-catalog-torrent.mjs --input <dir> --out <file.torrent> [--name <name>]`);
  process.exit(0);
}

function arg(name, fallback) {
  const idx = process.argv.indexOf(name);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

const INPUT_DIR = arg("--input", "");
const OUT_FILE = arg("--out", "");
const NAME = arg("--name", "nostrface-catalog");

if (!INPUT_DIR || !OUT_FILE) {
  console.error("Both --input <dir> and --out <file.torrent> are required.");
  process.exit(2);
}

const { createHybridTorrent, suggestPieceLength } = await import(
  pathToFileURL(path.join(CORE_DIR, "hybrid.js")).href
);
const { DEFAULT_TRACKERS } = await import(
  pathToFileURL(path.join(CORE_DIR, "trackers.js")).href
);

async function collectFiles(rootDir, relPrefix = "") {
  const entries = await readdir(rootDir, { withFileTypes: true });
  const files = [];
  for (const ent of entries) {
    if (ent.name.startsWith(".")) continue;
    const full = path.join(rootDir, ent.name);
    const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
    if (ent.isDirectory()) {
      files.push(...(await collectFiles(full, rel)));
    } else if (ent.isFile()) {
      const st = await stat(full);
      if (st.size > 0) {
        files.push({ path: rel, source: full, length: st.size });
      }
    }
  }
  return files;
}

async function main() {
  const files = await collectFiles(path.resolve(INPUT_DIR));
  if (files.length === 0) {
    throw new Error(`No non-empty files found under ${INPUT_DIR}`);
  }
  const totalBytes = files.reduce((acc, f) => acc + f.length, 0);
  const built = await createHybridTorrent({
    name: NAME,
    files,
    pieceLength: suggestPieceLength(totalBytes),
    trackers: [...DEFAULT_TRACKERS],
    comment: "NostrFace canonical catalog & release snapshot (BEP-52 hybrid v1+v2)",
    createdBy: "nostrface-pack-catalog/0.4",
    sha256: true,
  });

  await writeFile(path.resolve(OUT_FILE), built.torrent);

  console.log(
    JSON.stringify({
      ok: true,
      outFile: path.resolve(OUT_FILE),
      files: built.files.length,
      totalBytes: built.totalLength,
      infoHashV1: built.infoHashV1,
      infoHashV2: built.infoHashV2,
      magnet: built.magnet,
    }),
  );
}

main().catch((err) => {
  console.error("[pack-catalog-torrent] ERROR:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
