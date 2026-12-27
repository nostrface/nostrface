/**
 * NIP-35 (kind 2003) model/dataset publish events for OpenWeights.
 *
 * Tag layout (PRD §5.1 + P2P slice extensions; all additive):
 *   ["title", title]                 human title (NIP-35)
 *   ["t", title]                     legacy title, emitted alongside `title`
 *                                    for one release; parsers prefer `title`
 *   ["d", modelId]                   org/name identifier (HuggingFace-style)
 *   ["x", infoHashHex]               BitTorrent v1 infohash
 *   ["i", "btmh:1220<v2hex>"]        BitTorrent v2 infohash (multihash)
 *   ["tracker", url]                 repeatable, NIP-35 trackers
 *   ["type", "model" | "dataset"]    missing ⇒ model
 *   ["revision", commitSha]          upstream pin (e.g. HF commit)
 *   ["upstream", url]                e.g. https://huggingface.co/<id>
 *   ["format", fmt]                  repeatable: gguf, safetensors, parquet…
 *   ["size", totalBytes]             total payload size
 *   ["license", license]             e.g. apache-2.0, mit
 *   ["architecture", arch]           e.g. llama
 *   ["quantization", quant]          e.g. Q4_K_M, fp16
 *   ["params", paramCount]           e.g. 70B
 *   ["file", name, size, piecesRoot?] repeatable; 4th = v2 pieces root hex
 *   ["sha256", name, hex]            repeatable, official SHA-256 per file
 *   ["webseed", url, "flat"?]        repeatable web seeds; "flat" ⇒ file URL
 *                                    is base + path (HF resolve layout)
 *                                    instead of BEP-19 base + name/path
 *   ["ipfs", cid]                    optional repeatable IPFS root directory CID
 *                                    (e.g. 6529-ai pins) for SHA-256-verified fallback
 *   ["category", cat]                repeatable
 *   ["seeders", n] ["leechers", n]   optional self-reported swarm stats
 */

import { finalizeEvent, verifyEvent, type Event, type EventTemplate } from "nostr-tools";
import { computeOapTreeSha256, isValidOapContentId } from "./oap.js";

export const MODEL_EVENT_KIND = 2003;

/** Public IPFS HTTP gateways used as SHA-256-verified fallbacks when P2P + HF are unreachable. */
export const DEFAULT_IPFS_GATEWAYS: readonly string[] = [
  "https://ipfs.orbitor.dev/ipfs/",
  "https://ipfs.filebase.io/ipfs/",
  "https://dweb.link/ipfs/",
];

const IPFS_CID_V0_RE = /^Qm[1-9A-HJ-NP-Za-km-z]{44}$/;
const IPFS_CID_V1_RE = /^(?:bafy|bafk|k51)[a-z0-9]{20,}$/i;

export function isValidIpfsCid(raw: string): boolean {
  const s = raw.trim();
  return IPFS_CID_V0_RE.test(s) || IPFS_CID_V1_RE.test(s);
}

/** Build flat HTTP gateway URLs for an IPFS directory CID (and optional relative path). */
export function ipfsGatewayUrls(
  cid: string,
  relPath?: string,
  gateways: readonly string[] = DEFAULT_IPFS_GATEWAYS,
): string[] {
  const clean = cid.trim();
  if (!isValidIpfsCid(clean)) return [];
  const suffix = relPath
    ? relPath
        .split("/")
        .filter(Boolean)
        .map(encodeURIComponent)
        .join("/")
    : "";
  return gateways.map((gw) => {
    const base = gw.endsWith("/") ? gw : `${gw}/`;
    return suffix ? `${base}${clean}/${suffix}` : `${base}${clean}/`;
  });
}

export type ModelType = "model" | "dataset";
export const MODEL_TYPES: readonly ModelType[] = ["model", "dataset"];

export interface ModelFile {
  name: string;
  size: number;
  /** official SHA-256 (hex), when published */
  sha256?: string;
  /** BEP-52 v2 pieces root (hex), when the torrent is v2/hybrid */
  piecesRoot?: string;
}

export interface WebSeed {
  url: string;
  /** true ⇒ `base + path` (HF resolve layout); false ⇒ BEP-19 semantics */
  flat: boolean;
}

export interface ModelPublishInput {
  title: string;
  /** org/model, e.g. "meta-llama/Llama-3-70B" */
  modelId: string;
  infoHashHex: string;
  /** v2 infohash (64 hex) for hybrid/v2 torrents */
  infoHashV2Hex?: string;
  /** default "model"; always emitted explicitly */
  type?: ModelType;
  /** upstream commit (e.g. HF `sha`) the bytes are pinned to */
  revision?: string;
  /** upstream page, e.g. https://huggingface.co/<id> */
  upstream?: string;
  /** file formats (see detectFormats) */
  formats?: string[];
  /** total payload bytes */
  totalSize?: number;
  trackers?: string[];
  license?: string;
  architecture?: string;
  quantization?: string;
  /** parameter count label, e.g. "70B" */
  params?: string;
  /** upstream base model id, e.g. "deepseek-ai/DeepSeek-V4.1-Flash-1214" */
  baseModel?: string;
  files: ModelFile[];
  /** BEP-19 web seeds (`["webseed", url]`) */
  webSeeds?: string[];
  /** flat web seeds (`["webseed", url, "flat"]`), e.g. HF resolve bases */
  flatWebSeeds?: string[];
  /** optional IPFS root directory CIDs (`["ipfs", cid]`) for censorship-resistant fallback */
  ipfsCids?: string[];
  categories?: string[];
  description?: string;
  /** explicit OAP v0.5 content ID override (e.g. precomputed before >440 KiB compaction), or null to omit */
  oapContentId?: string | null;
  /** reported swarm stats (PRD §5.2), optional */
  seeders?: number;
  leechers?: number;
  /** override created_at (seconds) for deterministic tests */
  createdAt?: number;
}

const HEX64 = /^[0-9a-f]{64}$/;

function completeTree(files: ParsedModelFile[], size: number | undefined, description = "") {
  if (size !== undefined && files.reduce((n, f) => n + f.size, 0) !== size) return null;
  if (/\b\d+\s+total\s+files;\s+\d+\s+inline\s+entries\b/i.test(description)) return null;
  return computeOapTreeSha256(files);
}

export function buildModelTags(input: ModelPublishInput): string[][] {
  const infoHashHex = input.infoHashHex.toLowerCase();
  if (!/^[0-9a-f]{40,64}$/.test(infoHashHex)) {
    throw new Error(`buildModelTags: invalid infohash "${input.infoHashHex}"`);
  }
  if (input.type !== undefined && !MODEL_TYPES.includes(input.type)) {
    throw new Error(`buildModelTags: invalid type "${input.type}" (model|dataset)`);
  }
  const tags: string[][] = [
    ["title", input.title],
    ["t", input.title], // legacy title (one release), see header
    ["d", input.modelId],
    ["x", infoHashHex],
  ];
  if (input.infoHashV2Hex) {
    const v2 = input.infoHashV2Hex.toLowerCase();
    if (!HEX64.test(v2)) {
      throw new Error(`buildModelTags: invalid v2 infohash "${input.infoHashV2Hex}"`);
    }
    tags.push(["i", `btmh:1220${v2}`]);
  }
  const computed = completeTree(input.files, input.totalSize, input.description);
  const oapContentId =
    input.oapContentId === null
      ? null
      : input.oapContentId !== undefined
        ? input.oapContentId.trim().toLowerCase()
        : computed;
  if (computed && oapContentId && computed !== oapContentId) {
    throw new Error("buildModelTags: OAP ID does not match the file tree");
  }
  if (oapContentId) {
    if (!isValidOapContentId(oapContentId)) {
      throw new Error(`buildModelTags: invalid OAP content ID "${input.oapContentId}"`);
    }
    tags.push(["i", oapContentId]);
  }
  tags.push(["type", input.type ?? "model"]);
  if (input.revision) tags.push(["revision", input.revision]);
  if (input.upstream) tags.push(["upstream", input.upstream]);
  for (const f of input.formats ?? []) tags.push(["format", f]);
  if (input.totalSize !== undefined) {
    if (!Number.isSafeInteger(input.totalSize) || input.totalSize < 0) {
      throw new Error("buildModelTags: totalSize must be a non-negative integer");
    }
    tags.push(["size", String(input.totalSize)]);
  }
  for (const tr of input.trackers ?? []) tags.push(["tracker", tr]);
  if (input.license) tags.push(["license", input.license]);
  if (input.architecture) tags.push(["architecture", input.architecture]);
  if (input.quantization) tags.push(["quantization", input.quantization]);
  if (input.params) tags.push(["params", input.params]);
  if (input.baseModel) tags.push(["base_model", input.baseModel]);
  for (const f of input.files) {
    const ft = ["file", f.name, String(f.size)];
    if (f.piecesRoot) {
      const pr = f.piecesRoot.toLowerCase();
      if (!HEX64.test(pr)) throw new Error(`buildModelTags: invalid pieces root for "${f.name}"`);
      ft.push(pr);
    }
    tags.push(ft);
    if (f.sha256) tags.push(["sha256", f.name, f.sha256.toLowerCase()]);
  }
  for (const ws of input.webSeeds ?? []) tags.push(["webseed", ws]);
  for (const ws of input.flatWebSeeds ?? []) tags.push(["webseed", ws, "flat"]);
  const seenIpfs = new Set<string>();
  for (const rawCid of input.ipfsCids ?? []) {
    const cid = rawCid.trim();
    if (!cid || !isValidIpfsCid(cid)) {
      throw new Error(`buildModelTags: invalid IPFS CID "${rawCid}"`);
    }
    if (!seenIpfs.has(cid)) {
      seenIpfs.add(cid);
      tags.push(["ipfs", cid]);
    }
  }
  for (const c of input.categories ?? []) tags.push(["category", c]);
  if (Number.isInteger(input.seeders)) tags.push(["seeders", String(input.seeders)]);
  if (Number.isInteger(input.leechers)) tags.push(["leechers", String(input.leechers)]);
  return tags;
}

/** Create and sign a kind-2003 event. */
export function createModelEvent(
  input: ModelPublishInput,
  secretKey: Uint8Array,
): Event {
  const template: EventTemplate = {
    kind: MODEL_EVENT_KIND,
    created_at: input.createdAt ?? Math.floor(Date.now() / 1000),
    tags: buildModelTags(input),
    content: input.description ?? "",
  };
  return finalizeEvent(template, secretKey);
}

export interface ParsedModelFile {
  name: string;
  size: number;
  sha256?: string;
  piecesRoot?: string;
}

export interface ParsedModelEvent {
  event: Event;
  title: string;
  modelId: string;
  infoHashHex: string;
  /** v2 infohash (64 hex) from `["i", "btmh:1220…"]` */
  infoHashV2?: string;
  /** Publisher claim only, never used for matching. */
  claimedOapContentId?: string;
  /** Computed from complete signed file metadata. File bytes still need verification. */
  oapContentId?: string;
  /** "model" unless the event says `["type", "dataset"]` */
  type: ModelType;
  revision?: string;
  upstream?: string;
  /** de-duplicated, lowercase */
  formats: string[];
  /** `size` tag when valid, else the sum of file sizes */
  totalSize: number;
  trackers: string[];
  license?: string;
  architecture?: string;
  quantization?: string;
  params?: string;
  /** base model lineage from `["base_model", "<org/repo>"]` */
  baseModel?: string;
  files: ParsedModelFile[];
  /** every web seed URL (flat and BEP-19), in tag order */
  webSeeds: string[];
  /** web seeds with their URL semantics */
  webSeedEntries: WebSeed[];
  /** optional IPFS root directory CIDs from `["ipfs", "<cid>"]` tags */
  ipfsCids: string[];
  categories: string[];
  description: string;
}

const MAX_FUTURE_SKEW_SEC = 600;
const HEX_INFOHASH = /^[0-9a-f]{40}([0-9a-f]{24})?$/i;
const SAFE_REVISION = /^(?:[0-9a-f]{40}|[A-Za-z0-9._-]{1,64})$/i;

/**
 * Validate a kind:2003 `d` / modelId against path traversal and control chars.
 * Allows standard `org/repo`, `org/repo--subset`, and single-segment names while
 * rejecting `../etc`, `a/../b`, `/abs`, backslashes, and control characters.
 */
export function isSafeModelId(raw: string): boolean {
  if (!raw || raw.length > 256 || raw.trim().length === 0) return false;
  if (raw.startsWith("/") || raw.endsWith("/") || raw.includes("\\")) return false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return false;
  }
  const segs = raw.split("/");
  for (const seg of segs) {
    if (!seg || seg === "." || seg === "..") return false;
  }
  return true;
}

/**
 * Sanitize an optional `upstream` URL tag: require http(s) without credentials
 * or raw path-traversal segments (`/.` or `/..`, literal or percent-encoded).
 */
export function sanitizeUpstreamUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || trimmed.includes("\\")) return undefined;
  for (let i = 0; i < trimmed.length; i++) {
    const c = trimmed.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return undefined;
  }
  if (!/^https?:\/\//i.test(trimmed)) return undefined;
  // Check raw path before URL normalization collapses `/../`
  const afterScheme = trimmed.replace(/^https?:\/\//i, "");
  const slashIdx = afterScheme.indexOf("/");
  if (slashIdx !== -1) {
    const rawPath = afterScheme.slice(slashIdx).split(/[?#]/, 1)[0] ?? "";
    for (const seg of rawPath.split("/")) {
      let decoded = seg;
      try {
        decoded = decodeURIComponent(seg);
      } catch {
        return undefined;
      }
      if (decoded === "." || decoded === ".." || decoded.includes("/") || decoded.includes("\\")) {
        return undefined;
      }
    }
  }
  try {
    const u = new URL(trimmed);
    if (u.protocol !== "http:" && u.protocol !== "https:") return undefined;
    if (u.username || u.password) return undefined;
    return trimmed;
  } catch {
    return undefined;
  }
}

/**
 * Verify the signature (strict, PRD §6) and extract structured fields.
 * Returns null for wrong kind, bad signature, far-future timestamp,
 * malformed infohash/file sizes, or missing required tags.
 */
export function parseModelEvent(
  event: Event,
  options?: { skipSignatureVerification?: boolean },
): ParsedModelEvent | null {
  if (!event || event.kind !== MODEL_EVENT_KIND) return null;
  if (!Number.isFinite(event.created_at) || event.created_at > Math.floor(Date.now() / 1000) + MAX_FUTURE_SKEW_SEC) {
    return null;
  }
  if (!options?.skipSignatureVerification && !verifyEvent(event)) return null;

  const byTag = (name: string): string[][] =>
    event.tags.filter((t) => Array.isArray(t) && t[0] === name);
  const first = (name: string): string | undefined => byTag(name)[0]?.[1] || undefined;

  // NIP-35 `title` wins; legacy events carry the title in `t`
  const title = first("title") ?? first("t");
  const openfaceRepo = byTag("openface_repo")[0];
  const ofType = openfaceRepo?.[1]?.trim().toLowerCase();
  const ofRepoId = openfaceRepo?.[2]?.trim();
  const ofSubset = openfaceRepo?.[3]?.trim();
  const ofRevision = openfaceRepo?.[4]?.trim();
  const modelId = ofRepoId
    ? ofSubset
      ? `${ofRepoId}--${ofSubset}`
      : ofRepoId
    : first("d");

  let infoHashV2: string | undefined;
  let explicitOapContentId: string | undefined;
  for (const t of byTag("i")) {
    const v = t[1]?.toLowerCase();
    if (!infoHashV2 && v?.startsWith("btmh:1220") && HEX64.test(v.slice(9))) {
      infoHashV2 = v.slice(9);
    } else if (!explicitOapContentId && v && isValidOapContentId(v)) {
      explicitOapContentId = v;
    }
  }
  if (!infoHashV2) {
    // OpenFace v0.4.3 NIP-35 syndication emits ["btmh", "1220<64-hex>"]
    for (const t of byTag("btmh")) {
      const v = t[1]?.toLowerCase();
      if (v?.startsWith("1220") && HEX64.test(v.slice(4))) {
        infoHashV2 = v.slice(4);
        break;
      }
    }
  }

  const infoHashHex = first("x") ?? infoHashV2;
  if (!title || !modelId || !infoHashHex) return null;
  if (!isSafeModelId(modelId)) return null;
  if (!HEX_INFOHASH.test(infoHashHex)) return null;

  const sha256ByName = new Map<string, string>();
  for (const t of byTag("sha256")) {
    const h = t[2]?.toLowerCase();
    if (t[1] && h && HEX64.test(h)) sha256ByName.set(t[1], h);
  }
  const files: ParsedModelFile[] = [];
  for (const t of byTag("file")) {
    const name = t[1] ?? "";
    const rawSize = t[2] ?? "0";
    if (!/^\d+$/.test(rawSize)) return null;
    const size = Number(rawSize);
    if (!Number.isSafeInteger(size) || size < 0) return null;
    const f: ParsedModelFile = { name, size };
    // OpenFace NIP-35 embeds sha256 as file[4] alongside separate ["sha256", name, hex] tags
    const inlineSha = t[4]?.toLowerCase();
    const sha256 =
      sha256ByName.get(name) ?? (inlineSha && HEX64.test(inlineSha) ? inlineSha : undefined);
    if (sha256) f.sha256 = sha256;
    const pr = t[3]?.toLowerCase();
    if (pr && HEX64.test(pr)) f.piecesRoot = pr;
    files.push(f);
  }

  const type: ModelType =
    first("type") === "dataset" || (!first("type") && ofType === "dataset")
      ? "dataset"
      : "model";

  const filesTotalSize = files.reduce((s, f) => s + f.size, 0);
  const sizeTag = first("size");
  const hasExplicitSize = sizeTag !== undefined && /^\d+$/.test(sizeTag);
  const rawTotal = hasExplicitSize ? Number(sizeTag) : filesTotalSize;
  if (!Number.isSafeInteger(rawTotal) || rawTotal < 0) return null;
  const totalSize = rawTotal;

  const FLAT_HF_RESOLVE_RE =
    /^https:\/\/huggingface\.co\/(?:datasets\/)?[^/]+\/[^/]+\/resolve\/[^/]+\/?$/i;
  const webSeedEntries: WebSeed[] = byTag("webseed")
    .filter((t) => Boolean(t[1]))
    .map((t) => ({
      url: t[1],
      flat: t[2] === "flat" || FLAT_HF_RESOLVE_RE.test(t[1]),
    }));

  const ipfsCids = [
    ...new Set(
      byTag("ipfs")
        .map((t) => t[1]?.trim())
        .filter((cid): cid is string => Boolean(cid && isValidIpfsCid(cid))),
    ),
  ];

  const explicitFormats = [
    ...new Set(
      byTag("format")
        .map((t) => t[1]?.toLowerCase())
        .filter((s): s is string => Boolean(s)),
    ),
  ];
  const formats =
    explicitFormats.length > 0 ? explicitFormats : detectFormats(files.map((f) => f.name));

  const out: ParsedModelEvent = {
    event,
    title,
    modelId,
    infoHashHex: infoHashHex.toLowerCase(),
    type,
    formats,
    totalSize,
    trackers: [...new Set(byTag("tracker").map((t) => t[1]).filter(Boolean))],
    license: first("license"),
    architecture: first("architecture"),
    quantization: first("quantization"),
    params: first("params"),
    baseModel: first("base_model"),
    files,
    webSeeds: webSeedEntries.map((w) => w.url),
    webSeedEntries,
    ipfsCids,
    categories: byTag("category").map((t) => t[1]).filter(Boolean),
    description: event.content,
  };
  if (infoHashV2) out.infoHashV2 = infoHashV2;
  const derivedOapId = completeTree(files, totalSize, event.content);
  if (explicitOapContentId && explicitOapContentId !== derivedOapId) {
    out.claimedOapContentId = explicitOapContentId;
  }
  if (derivedOapId) out.oapContentId = derivedOapId;
  const revision = first("revision") ?? (ofRevision || undefined);
  if (revision && SAFE_REVISION.test(revision) && !revision.includes("..")) {
    out.revision = revision;
  }
  const upstream = sanitizeUpstreamUrl(
    first("upstream") ??
      (ofRepoId
        ? `https://huggingface.co/${type === "dataset" ? "datasets/" : ""}${ofRepoId}`
        : undefined),
  );
  if (upstream) out.upstream = upstream;
  return out;
}

// ---------------------------------------------------------------------------
// Format detection (file extensions → `format` tags / search facets)
// ---------------------------------------------------------------------------

const FORMAT_BY_EXT: Record<string, string> = {
  gguf: "gguf",
  ggml: "ggml",
  safetensors: "safetensors",
  bin: "bin",
  pt: "pytorch",
  pth: "pytorch",
  ckpt: "ckpt",
  onnx: "onnx",
  h5: "h5",
  keras: "keras",
  tflite: "tflite",
  msgpack: "msgpack",
  mlmodel: "coreml",
  npz: "numpy",
  npy: "numpy",
  parquet: "parquet",
  arrow: "arrow",
  jsonl: "jsonl",
  ndjson: "jsonl",
  csv: "csv",
  tsv: "tsv",
  tar: "tar",
  zip: "zip",
  zst: "zstd",
  txt: "text",
  json: "json",
};

/** Formats that only count as payload in datasets (configs/docs in models). */
const DATASET_ONLY = new Set(["json", "text", "tar", "zip", "zstd", "csv", "tsv", "jsonl"]);
const COMPRESSION = new Set(["gz", "bz2", "xz", "zst", "lz4"]);

/**
 * Derive format tags from file names (lowercase, de-duplicated, sorted).
 * For models, metadata-ish formats (json/txt/archives/tables) are ignored so
 * a `config.json` doesn't make a GGUF repo look like a JSON dataset.
 */
export function detectFormats(fileNames: string[], type: ModelType = "model"): string[] {
  const out = new Set<string>();
  for (const full of fileNames) {
    const base = (full.split("/").pop() ?? "").toLowerCase();
    if (base.startsWith(".") || base === "readme.md") continue;
    const parts = base.split(".");
    if (parts.length < 2) continue;
    let ext = parts[parts.length - 1];
    if (COMPRESSION.has(ext) && parts.length >= 3 && FORMAT_BY_EXT[parts[parts.length - 2]]) {
      ext = parts[parts.length - 2];
    }
    const fmt = FORMAT_BY_EXT[ext];
    if (!fmt) continue;
    if (type === "model" && DATASET_ONLY.has(fmt)) continue;
    out.add(fmt);
  }
  return [...out].sort();
}
