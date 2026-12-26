/**
 * Chunk store for webtorrent (abstract-chunk-store interface) that maps a
 * torrent's payload straight onto the OpenWeights directory layout:
 *
 *   multi-file torrent "<name>/<a/b.bin>"  →  <dir>/a/b.bin
 *   single-file torrent "<name>"           →  <dir>/<name>
 *
 * BEP-47 pad files (hybrid v1/v2 torrents) are virtual: reads return
 * zeros, writes are discarded, nothing touches disk. That lets a plain
 * directory of model files seed a hybrid torrent in place (`ow seed`) and
 * keeps `.pad/N` litter out of downloads.
 *
 * Reads of missing/short files fail, which webtorrent treats as "piece not
 * present" during verification.
 */

import { open, mkdir, type FileHandle } from "node:fs/promises";
import { constants as FS } from "node:fs";
import path from "node:path";

type Cb<T = void> = (err: Error | null, value?: T) => void;

export interface StoreFile {
  /** absolute destination, or null for a pad file */
  dest: string | null;
  /** torrent-relative path (without torrent name) */
  rel: string;
  offset: number;
  length: number;
}

/** webtorrent File-like objects passed in store opts.files */
interface TorrentFileLike {
  path: string;
  length: number;
  offset: number;
}

/** v1 path components after the torrent name (pads live under ".pad/"). */
export function isPadPath(rel: string): boolean {
  return rel === ".pad" || rel.startsWith(".pad/") || rel.startsWith(".pad\\");
}

const WIN_RESERVED_DEVICE_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const WIN_FORBIDDEN_CHAR_RE = /[<>:"|?*\x00-\x1f]/;

/**
 * Resolve POSIX-relative `rel` under `dir`, refusing paths that escape `dir`,
 * cross Windows drives (`C:evil.dll`), address NTFS Alternate Data Streams
 * (`file.gguf:stream`), target Windows reserved device names (`CON`, `NUL`,
 * `COM1`, `LPT1`, ...), or end segments with trailing dots/spaces.
 */
export function safeJoin(dir: string, rel: string): string | null {
  if (
    !rel ||
    typeof rel !== "string" ||
    rel.includes("\0") ||
    rel.includes("\\") ||
    rel.includes(":") ||
    rel.startsWith("/") ||
    rel.endsWith("/")
  ) {
    return null;
  }
  const segs = rel.split("/");
  for (const seg of segs) {
    if (
      seg === "" ||
      seg === "." ||
      seg === ".." ||
      seg.endsWith(".") ||
      seg.endsWith(" ") ||
      WIN_FORBIDDEN_CHAR_RE.test(seg) ||
      WIN_RESERVED_DEVICE_RE.test(seg)
    ) {
      return null;
    }
  }
  const root = path.resolve(dir);
  const abs = path.resolve(root, ...segs);
  const r = path.relative(root, abs);
  if (!r || r.startsWith("..") || path.isAbsolute(r)) return null;
  return abs;
}

/** Map webtorrent file entries (path = "<name>/<rel>" or "<name>") to StoreFiles. */
export function mapTorrentFiles(
  dir: string,
  name: string,
  files: TorrentFileLike[],
): StoreFile[] {
  const single = files.length === 1 && files[0].path === name;
  return files.map((f) => {
    const p = f.path.split(path.sep).join("/");
    const rel = single ? p : p.startsWith(name + "/") ? p.slice(name.length + 1) : p;
    const pad = !single && isPadPath(rel);
    const dest = pad ? null : safeJoin(dir, rel);
    if (!pad && !dest) throw new Error(`unsafe path in torrent: ${f.path}`);
    return { dest, rel, offset: f.offset, length: f.length };
  });
}

export interface OwStoreOptions {
  /** target directory (files land at <dir>/<rel>) */
  dir: string;
  /** torrent name + files (webtorrent passes `torrent` and `files`) */
  name: string;
  files: TorrentFileLike[];
  length: number;
}

export class OwChunkStore {
  readonly chunkLength: number;
  readonly length: number;
  readonly files: StoreFile[];
  private readonly lastChunkLength: number;
  private readonly lastChunkIndex: number;
  private handles = new Map<string, Promise<FileHandle>>();
  private closed = false;

  constructor(chunkLength: number, opts: OwStoreOptions) {
    this.chunkLength = Number(chunkLength);
    if (!this.chunkLength) throw new Error("OwChunkStore: chunk length required");
    this.length = opts.length;
    this.files = mapTorrentFiles(opts.dir, opts.name, opts.files);
    this.lastChunkLength = this.length % this.chunkLength || this.chunkLength;
    this.lastChunkIndex = Math.ceil(this.length / this.chunkLength) - 1;
  }

  private handle(dest: string, write: boolean): Promise<FileHandle> {
    const key = dest + (write ? "#w" : "#r");
    let h = this.handles.get(key);
    if (!h) {
      h = (async () => {
        if (write) {
          await mkdir(path.dirname(dest), { recursive: true });
          return open(dest, FS.O_RDWR | FS.O_CREAT);
        }
        return open(dest, "r");
      })();
      // don't cache failed opens (file may appear later)
      h.catch(() => this.handles.delete(key));
      this.handles.set(key, h);
    }
    return h;
  }

  /** files overlapping [start, end) */
  private spans(start: number, end: number): { f: StoreFile; from: number; to: number }[] {
    const out: { f: StoreFile; from: number; to: number }[] = [];
    for (const f of this.files) {
      const fs = f.offset;
      const fe = f.offset + f.length;
      if (fe <= start || fs >= end || f.length === 0) continue;
      out.push({ f, from: Math.max(start, fs), to: Math.min(end, fe) });
    }
    return out;
  }

  private chunkLen(index: number): number {
    return index === this.lastChunkIndex ? this.lastChunkLength : this.chunkLength;
  }

  put(index: number, buf: Uint8Array, cb: Cb = () => {}): void {
    if (this.closed) return queueMicrotask(() => cb(new Error("Storage is closed")));
    const len = this.chunkLen(index);
    if (buf.length !== len) {
      return queueMicrotask(() => cb(new Error(`Chunk length must be ${len}`)));
    }
    const start = index * this.chunkLength;
    const work = this.spans(start, start + len).map(async ({ f, from, to }) => {
      if (!f.dest) return; // pad: discard
      const h = await this.handle(f.dest, true);
      await h.write(buf, from - start, to - from, from - f.offset);
    });
    Promise.all(work).then(
      () => cb(null),
      (err: Error) => cb(err),
    );
  }

  get(
    index: number,
    opts: { offset?: number; length?: number } | null | Cb<Uint8Array>,
    cb?: Cb<Uint8Array>,
  ): void {
    if (typeof opts === "function") {
      cb = opts;
      opts = null;
    }
    const done = cb ?? (() => {});
    if (this.closed) return queueMicrotask(() => done(new Error("Storage is closed")));
    const clen = this.chunkLen(index);
    const rangeFrom = opts?.offset ?? 0;
    const rangeTo = opts?.length ? rangeFrom + opts.length : clen;
    if (rangeFrom < 0 || rangeTo > clen) {
      return queueMicrotask(() => done(new Error("Invalid offset and/or length")));
    }
    const start = index * this.chunkLength + rangeFrom;
    const end = index * this.chunkLength + rangeTo;
    const out = Buffer.alloc(end - start); // zero-filled: pads need no work
    const work = this.spans(start, end).map(async ({ f, from, to }) => {
      if (!f.dest) return;
      const h = await this.handle(f.dest, false);
      const want = to - from;
      const { bytesRead } = await h.read(out, from - start, want, from - f.offset);
      if (bytesRead !== want) throw new Error(`short read: ${f.rel}`);
    });
    Promise.all(work).then(
      () => done(null, out),
      (err: Error) => done(err),
    );
  }

  private async closeHandles(): Promise<void> {
    const hs = [...this.handles.values()];
    this.handles.clear();
    await Promise.all(
      hs.map(async (p) => {
        try {
          await (await p).close();
        } catch {
          /* failed open or already closed */
        }
      }),
    );
  }

  close(cb: Cb = () => {}): void {
    this.closed = true;
    this.closeHandles().then(
      () => cb(null),
      (err: Error) => cb(err),
    );
  }

  /** Never deletes user data: same as close(). */
  destroy(cb: Cb = () => {}): void {
    this.close(cb);
  }
}

export type OwStoreCtor = new (
  chunkLength: number,
  opts: { torrent: { name: string }; files: TorrentFileLike[]; length: number },
) => OwChunkStore;

/** Store constructor factory bound to a target directory. */
export function owStoreFor(dir: string): OwStoreCtor {
  return class BoundOwChunkStore extends OwChunkStore {
    constructor(
      chunkLength: number,
      opts: { torrent: { name: string }; files: TorrentFileLike[]; length: number },
    ) {
      super(chunkLength, { dir, name: opts.torrent.name, files: opts.files, length: opts.length });
    }
  };
}
