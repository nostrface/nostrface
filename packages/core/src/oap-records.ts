/** Native OAP v0.5 records carried by the v0.6 Nostr profile. */
import { schnorr } from "@noble/curves/secp256k1.js";
import { blake3 } from "@noble/hashes/blake3.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { finalizeEvent, getPublicKey } from "nostr-tools";
import {
  compareOapPathsComponentWise, computeOapTreeSha256, shouldExcludeOapPath,
  OAP_LOCATION_EVENT_KIND, OAP_MANIFEST_EVENT_KIND, OAP_VERSION, type OapTreeFileInput,
} from "./oap.js";

// Integer-only JCS for locally constructed objects. Never parse raw input here.
function jcs(value: unknown): string {
  if (typeof value === "string" && /[\uD800-\uDFFF]/u.test(value)) throw new Error("Invalid Unicode");
  if (typeof value === "number" && !Number.isSafeInteger(value)) throw new Error("Invalid OAP integer");
  if (Array.isArray(value)) return "[" + value.map(jcs).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().map(k =>
      jcs(k) + ":" + jcs((value as Record<string, unknown>)[k]),
    ).join(",") + "}";
  }
  if (value !== null && !["string", "number", "boolean"].includes(typeof value)) {
    throw new Error("Invalid OAP field");
  }
  return JSON.stringify(value);
}

function objectId(prefix: string, domain: string, fields: object) {
  const digest = blake3(utf8ToBytes("OAP-" + domain + "-v0.5\0" + jcs(fields)));
  return prefix + ":blake3:" + bytesToHex(digest);
}

const key = { key_id: "bridge-0", alg: "secp256k1-schnorr" };

function signedRecord(record: { type: string } & Record<string, unknown>, sk: Uint8Array) {
  const domain = "OAP-" + record.type.toUpperCase() + "-v0.5\0";
  const sig = schnorr.sign(sha256(utf8ToBytes(domain + jcs(record))), sk);
  return jcs({ ...record, signatures: [{ ...key, sig: bytesToHex(sig) }] });
}

export interface OapArchiveInput {
  contentId: string;
  logicalItemId: string;
  title: string;
  files: readonly (OapTreeFileInput & { piecesRoot?: string })[];
  endpoints: readonly { transport: "bittorrent" | "https" | "ipfs" | "blossom"; [k: string]: unknown }[];
  provenance?: Record<string, string>;
  license?: string;
  domainTag?: string;
  createdAt?: number;
  treeBaseUrl?: string;
  inlineLimit?: number;
}

/** Publish the keyset before its dependents. A returned tree must be hosted
 * and verified at its signed URL before publishing the manifest. */
export function createOapArchiveEvents(input: OapArchiveInput, sk: Uint8Array) {
  if (!input.title || !/^oap-item:[a-z0-9._-]+:[a-zA-Z0-9._/-]+$/.test(input.logicalItemId)) {
    throw new Error("Invalid OAP item");
  }
  if (!input.endpoints.length || computeOapTreeSha256(input.files) !== input.contentId) {
    throw new Error("Missing endpoints or inconsistent OAP tree");
  }
  const created_at = input.createdAt ?? Math.floor(Date.now() / 1000);
  const version = { oap_version: OAP_VERSION };
  // Match oap-go SynthesizeClassicalWitnessID for the same Nostr author.
  const genesis = {
    ...version, type: "keyset", sequence: 0, policy: "classical_witness", created_at: 0,
    keys: [{ ...key, pubkey: getPublicKey(sk), usage: ["sign_manifest", "sign_event", "sign_location"] }],
  };
  const publisher_id = objectId("oap-pub", "KEYSET-ID", genesis);
  const common = [["oap", OAP_VERSION], ["p_oap", publisher_id]];
  const keysetEvent = finalizeEvent({
    kind: OAP_MANIFEST_EVENT_KIND, created_at,
    tags: [...common, ["t_oap", "keyset"], ["m", "inline"], ["x", publisher_id.slice(-64)]],
    content: signedRecord({ ...genesis, publisher_id }, sk),
  }, sk);

  const entries = input.files.filter(f => !shouldExcludeOapPath(f.name))
    .sort((a, b) => compareOapPathsComponentWise(a.name, b.name))
    .map(f => ({
      path: f.name, size: f.size, hash: "sha256:" + f.sha256!.toLowerCase(),
      ...(f.size && f.piecesRoot ? { btmh_pieces_root: f.piecesRoot } : {}),
    }));
  const counts = {
    hash_alg: "sha256", total_size: entries.reduce((n, e) => n + e.size, 0), file_count: entries.length,
  };
  const content_id = input.contentId;
  const content = { id: content_id, kind: "tree", ...counts };
  const metadata = { title: input.title, ...(input.license ? { license: input.license } : {}) };
  const base = {
    ...version, type: "manifest", publisher_id, keyset_sequence: 0, created_at,
    logical_item_id: input.logicalItemId,
    ...(input.provenance ? { provenance: input.provenance } : {}),
  };
  let detachedTree: { id: string; json: string; url: string } | undefined;
  // Account for JSON escaping in the outer Nostr event.
  if (utf8ToBytes(JSON.stringify(jcs(entries))).length > (input.inlineLimit ?? 420 * 1024)) {
    if (!input.treeBaseUrl) throw new Error("Large OAP tree needs a public tree directory");
    const baseUrl = new URL(input.treeBaseUrl);
    if (baseUrl.protocol !== "https:" || baseUrl.username || baseUrl.password || baseUrl.search || baseUrl.hash) {
      throw new Error("Expected public HTTPS tree directory");
    }
    const tree = { ...version, type: "tree", content_id, ...counts, entries };
    const id = objectId("oap-treeobj", "TREEOBJ", tree);
    const url = baseUrl.href.replace(/\/$/, "") + "/" + id + ".json";
    detachedTree = { id, url, json: jcs({ ...tree, tree_object_id: id }) };
  }
  const manifest = {
    ...base,
    content: detachedTree
      ? { ...content, tree_mode: "detached", tree_object_id: detachedTree.id }
      : { ...content, tree_mode: "inline", entries },
    metadata: detachedTree
      ? { ...metadata, extensions: { "org.nostrface.tree": { url: detachedTree.url } } }
      : metadata,
  };
  const manifest_id = objectId("oap-manifest", "MANIFEST-ID", manifest);
  const tags = [...common, ["c_oap", content_id]];
  const manifestEvent = finalizeEvent({
    kind: OAP_MANIFEST_EVENT_KIND, created_at,
    tags: [...tags, ["t_oap", "manifest"], ["m", "inline"], ["x", manifest_id.slice(-64)],
      ["i_oap", input.logicalItemId], ["t", input.domainTag ?? "ai-models"]],
    content: signedRecord({ ...manifest, manifest_id }, sk),
  }, sk);
  const expires_at = created_at + 7 * 86400;
  const location = {
    ...version, type: "location", announcer_id: publisher_id, keyset_sequence: 0,
    content_id, manifest_id, created_at, expires_at, endpoints: input.endpoints,
  };
  const location_id = objectId("oap-loc", "LOCATION-ID", location);
  const locationEvent = finalizeEvent({
    kind: OAP_LOCATION_EVENT_KIND, created_at,
    tags: [...tags, ["d", content_id + ":" + publisher_id], ["expiration", String(expires_at)]],
    content: signedRecord({ ...location, location_id }, sk),
  }, sk);
  return { keysetEvent, manifestEvent, locationEvent, detachedTree };
}
