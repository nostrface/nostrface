/**
 * ow seed <dir> --id <org/model> [--torrent f.torrent] [--name N]
 *        [--piece-length N] [--revision sha] [--author npub]...
 *        [--tracker url]... [--seed-ratio N | --seed-time 1h]
 *
 * Seeds already-downloaded files. The metainfo comes from (in order):
 *   1. --torrent, or any top-level *.torrent in <dir> (ow publish writes
 *      <dir>/<name>.torrent), accepted only if its v1 infohash equals the
 *      event's `x`;
 *   2. a rebuild of the hybrid v1/v2 torrent from the event's file list.
 *      Events don't carry the torrent name or piece length, so the rebuild
 *      tries --piece-length (default: the size-based suggestion `ow publish`
 *      uses) and a handful of name candidates (--name, dir basename, model
 *      id tail, title...). The data is hashed once per piece length; names
 *      are swapped byte-exactly in the info dict.
 * Files are also checked against the event's sha256 tags (trust boundary):
 * nothing tampered is ever seeded.
 */

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import {
  createHybridTorrent,
  pirateFacePieceLength,
  suggestPieceLength,
  type ParsedModelEvent,
} from "@nostrface/core/node";

import {
  resolveModelEvent,
  seedUntil,
  type SeedPolicy,
} from "./download.js";
import { loadEngine, type EngineFactory, type EngineOptions } from "./engine/index.js";
import { safeJoin } from "./engine/store.js";
import { infoHashesOf, withIndexedPads, withTorrentName } from "./engine/torrent-file.js";
import type { CliSocialGraph, CliSocialGraphOptions } from "./social-graph.js";

export interface SeedInput {
  dir: string;
  modelId: string;
  relays: string[];
  revision?: string;
  authors?: string[];
  wot?: CliSocialGraphOptions;
  socialGraph?: CliSocialGraph | null;
  torrentPath?: string;
  name?: string;
  pieceLength?: number;
  /** extra announce URLs (besides the event's trackers) */
  trackers?: string[];
  policy: SeedPolicy;
  engineOptions?: EngineOptions;
  engineFactory?: EngineFactory;
  log?: (s: string) => void;
  /** test hook: resolves when seeding should stop */
  seedStop?: Promise<void>;
}

export interface MatchedTorrent {
  torrent: Buffer;
  matchedBy: "torrent-file" | "rebuild";
  name?: string;
  pieceLength?: number;
  source?: string;
}

/** OpenFace deterministic BEP-52 piece-length schedule (64MiB / 512MiB / 4GiB / 32GiB). */
function openFacePieceLength(totalBytes: number): number {
  const MiB = 1024 * 1024;
  const GiB = 1024 * MiB;
  if (totalBytes <= 64 * MiB) return 256 * 1024;
  if (totalBytes <= 512 * MiB) return 1 * MiB;
  if (totalBytes <= 4 * GiB) return 4 * MiB;
  if (totalBytes <= 32 * GiB) return 8 * MiB;
  return 16 * MiB;
}

/** Name candidates for a rebuild (deduped, order = likelihood). */
export function nameCandidates(dir: string, p: ParsedModelEvent, explicit?: string): string[] {
  if (explicit) return [explicit];
  const tail = p.modelId.split("/").pop() ?? p.modelId;
  const dbl = p.modelId.replace(/\//g, "--");
  const revNames = p.revision
    ? [
        `${dbl}@${p.revision.slice(0, 12)}`,
        `${dbl}@${p.revision.slice(0, 8)}`,
        `${dbl}@${p.revision.slice(0, 7)}`,
        `${dbl}@${p.revision}`,
      ]
    : [];
  const raw = [
    ...revNames,
    path.basename(path.resolve(dir)),
    tail,
    p.title,
    p.modelId.replace(/\//g, "-"),
    dbl,
    p.modelId.replace(/\//g, "_"),
    p.modelId,
  ];
  return [
    ...new Set(
      raw.filter(
        (s): s is string =>
          !!s && s.length > 0 && s !== "." && s !== ".." && !/[/\\:\0]/.test(s),
      ),
    ),
  ];
}

async function torrentFileCandidates(dir: string, explicit?: string): Promise<string[]> {
  if (explicit) return [path.resolve(explicit)];
  try {
    const ents = await readdir(dir, { withFileTypes: true });
    return ents.filter((e) => e.isFile() && e.name.endsWith(".torrent")).map((e) => path.join(dir, e.name));
  } catch {
    return [];
  }
}

/**
 * Find metainfo whose v1 infohash equals the event's `x`.
 * Throws on sha256 mismatch against the event (tampered local data).
 */
export async function matchTorrent(
  dir: string,
  p: ParsedModelEvent,
  opts: { torrentPath?: string; name?: string; pieceLength?: number } = {},
): Promise<{ match: MatchedTorrent | null; tried: string[] }> {
  const want = p.infoHashHex.toLowerCase();
  const tried: string[] = [];

  for (const f of await torrentFileCandidates(dir, opts.torrentPath)) {
    try {
      const buf = await readFile(f);
      const { v1 } = infoHashesOf(buf);
      tried.push(`torrent-file ${path.basename(f)} → ${v1}`);
      if (v1 === want) return { match: { torrent: buf, matchedBy: "torrent-file", source: f }, tried };
    } catch (err) {
      if (opts.torrentPath) throw new Error(`seed: cannot read --torrent ${f}: ${(err as Error).message}`);
    }
  }

  const files = p.files.map((f) => {
    const abs = safeJoin(dir, f.name);
    if (!abs) throw new Error(`seed: unsafe path in event: ${f.name}`);
    return { path: f.name, source: abs, length: f.size };
  });
  if (files.length === 0) throw new Error("seed: event lists no files");
  const total = files.reduce((s, f) => s + f.length, 0);
  const isPirateFace =
    p.trackers.some((t) => t.toLowerCase().includes("pirateface")) ||
    p.categories.some((c) => c.toLowerCase() === "pirateface");
  const isOpenFace =
    !isPirateFace &&
    (p.categories.some((c) => c.toLowerCase() === "openface") || Boolean(p.infoHashV2 && p.revision));
  const attempts: { pieceLength: number; padLastFile: boolean }[] = [];
  const seenAttempt = new Set<string>();
  const addAttempt = (pieceLength: number, padLastFile: boolean) => {
    const key = `${pieceLength}:${padLastFile ? 1 : 0}`;
    if (seenAttempt.has(key)) return;
    seenAttempt.add(key);
    attempts.push({ pieceLength, padLastFile });
  };
  if (opts.pieceLength) {
    addAttempt(opts.pieceLength, !isOpenFace);
    addAttempt(opts.pieceLength, isOpenFace);
  } else if (isPirateFace) {
    addAttempt(pirateFacePieceLength(total), files.length > 1);
    addAttempt(suggestPieceLength(total), true);
    addAttempt(openFacePieceLength(total), false);
  } else if (isOpenFace) {
    addAttempt(openFacePieceLength(total), false);
    addAttempt(pirateFacePieceLength(total), files.length > 1);
    addAttempt(suggestPieceLength(total), true);
    addAttempt(openFacePieceLength(total), true);
    addAttempt(suggestPieceLength(total), false);
  } else {
    addAttempt(pirateFacePieceLength(total), files.length > 1);
    addAttempt(suggestPieceLength(total), true);
    addAttempt(openFacePieceLength(total), false);
  }
  const names = nameCandidates(dir, p, opts.name);

  for (const { pieceLength, padLastFile } of attempts) {
    // multi-file layout: hash once, swap pad paths & names byte-exactly
    const base = await createHybridTorrent({
      name: names[0],
      pieceLength,
      files,
      sha256: true,
      padLastFile,
    });
    const bad = base.files.filter((bf) => {
      const ev = p.files.find((f) => f.name === bf.path);
      return ev?.sha256 && bf.sha256 && ev.sha256.toLowerCase() !== bf.sha256;
    });
    if (bad.length > 0) {
      throw new Error(
        `seed: local files differ from the event's sha256: ${bad.map((b) => b.path).join(", ")} — refusing to seed`,
      );
    }
    if (!base.singleFile) {
      const variants: { label: string; buf: Buffer }[] = [];
      const bare = { label: "bare", buf: base.torrent };
      const indexedBuf = padLastFile && files.length > 1 ? withIndexedPads(base.torrent) : null;
      const indexed =
        indexedBuf && indexedBuf !== base.torrent ? { label: "indexed", buf: indexedBuf } : null;
      if (isPirateFace) {
        if (indexed) variants.push(indexed);
        variants.push(bare);
      } else {
        variants.push(bare);
        if (indexed) variants.push(indexed);
      }
      for (const variant of variants) {
        for (const name of names) {
          const t = name === names[0] ? variant.buf : withTorrentName(variant.buf, name);
          const { v1 } = infoHashesOf(t);
          tried.push(
            `rebuild name="${name}" pieceLength=${pieceLength} padLast=${padLastFile} padStyle=${variant.label} → ${v1}`,
          );
          if (v1 === want) return { match: { torrent: t, matchedBy: "rebuild", name, pieceLength }, tried };
        }
      }
    } else {
      tried.push(`rebuild single-file "${base.name}" pieceLength=${pieceLength} → ${base.infoHashV1}`);
      if (base.infoHashV1 === want) {
        return { match: { torrent: base.torrent, matchedBy: "rebuild", name: base.name, pieceLength }, tried };
      }
    }
    // Single-file edge cases:
    //  - libtorrent single-file layout (info.length) when name === file path
    //  - PirateFace PACKING_SPEC v1 1-file multi-file layout (info.files, no pad)
    if (files.length === 1) {
      if (!base.singleFile) {
        const single = await createHybridTorrent({ name: files[0].path, pieceLength, files, padLastFile });
        tried.push(`rebuild single-file "${files[0].path}" pieceLength=${pieceLength} → ${single.infoHashV1}`);
        if (single.infoHashV1 === want) {
          return {
            match: { torrent: single.torrent, matchedBy: "rebuild", name: files[0].path, pieceLength },
            tried,
          };
        }
      }
      if (base.singleFile || padLastFile) {
        const multiUnpadded = await createHybridTorrent({
          name: names[0],
          pieceLength,
          files,
          forceMultiFile: true,
        });
        for (const name of names) {
          const t = name === names[0] ? multiUnpadded.torrent : withTorrentName(multiUnpadded.torrent, name);
          const { v1 } = infoHashesOf(t);
          tried.push(`rebuild multi-1file "${name}" pieceLength=${pieceLength} → ${v1}`);
          if (v1 === want) return { match: { torrent: t, matchedBy: "rebuild", name, pieceLength }, tried };
        }
      }
    }
  }
  return { match: null, tried };
}

export async function runSeed(
  input: SeedInput,
  write: (s: string) => void = (s) => process.stdout.write(s),
): Promise<number> {
  const { selected: p } = await resolveModelEvent(input);
  if (!p) {
    write(JSON.stringify({ ok: false, error: "no kind-2003 event found for " + input.modelId }) + "\n");
    return 1;
  }
  if (!/^[0-9a-f]{40}$/i.test(p.infoHashHex)) {
    write(JSON.stringify({ ok: false, error: "event has no v1 infohash (x); cannot seed with the v1 engine" }) + "\n");
    return 1;
  }
  const dir = path.resolve(input.dir);
  input.log?.(`seed: matching ${input.modelId} (${p.infoHashHex}) against ${dir}\n`);
  const { match, tried } = await matchTorrent(dir, p, input);
  if (!match) {
    write(
      JSON.stringify(
        {
          ok: false,
          error:
            "no metainfo matches the event infohash; pass --torrent <file>, --name <torrent name> or --piece-length <n>",
          infoHash: p.infoHashHex,
          tried,
        },
        null,
        2,
      ) + "\n",
    );
    return 1;
  }

  const loaded = await loadEngine(input.engineOptions, input.engineFactory);
  if (!loaded.engine) {
    write(JSON.stringify({ ok: false, error: `torrent engine unavailable: ${loaded.error}` }) + "\n");
    return 1;
  }
  const engine = loaded.engine;
  try {
    const trackers = [...new Set([...(p.trackers ?? []), ...(input.trackers ?? [])])];
    const session = await engine.seed({ torrent: match.torrent, dir, announce: trackers });
    if (!session.complete) {
      await session.stop();
      write(
        JSON.stringify({
          ok: false,
          error: `${session.missingPieces} piece(s) missing or corrupt in ${dir}; refusing to seed partial data`,
          infoHash: p.infoHashHex,
        }) + "\n",
      );
      return 1;
    }
    write(
      JSON.stringify(
        {
          ok: true,
          seeding: true,
          modelId: input.modelId,
          infoHash: p.infoHashHex,
          infoHashV2: p.infoHashV2,
          matchedBy: match.matchedBy,
          ...(match.name ? { name: match.name } : {}),
          ...(match.pieceLength ? { pieceLength: match.pieceLength } : {}),
          ...(match.source ? { torrentFile: match.source } : {}),
          engine: engine.name,
          transports: engine.transports,
          trackers,
        },
        null,
        2,
      ) + "\n",
    );
    const total = p.files.reduce((s, f) => s + f.size, 0);
    const r = await seedUntil(session, total, input.policy, input.seedStop, input.log);
    write(JSON.stringify({ ok: true, seeded: true, infoHash: p.infoHashHex, ...r }) + "\n");
    return 0;
  } finally {
    await engine.destroy();
  }
}
