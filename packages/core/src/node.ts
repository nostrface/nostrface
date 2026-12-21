/**
 * @nostrface/core/node — node-only helpers.
 *
 * node:crypto / node:fs based hashing and verification, Buffer-returning
 * metainfo, and a `ws`-backed RelayPool. Import from a Node context only
 * (CLI, relay server, e2e); browsers should use the main entry.
 */

export * from "./nip35.js";
export * from "./oap.js";
export * from "./oap-records.js";
export * from "./metainfo.js";
export * from "./verify.js";
export {
  RelayPool,
  type RelayPoolOptions,
  type RelaySubscription,
  type RelaySubscriptionHandlers,
  type PublishResult,
} from "./relay.js";
export {
  BencodeDict,
  bencode,
  type Bencodable,
} from "./bencode.js";
export {
  bdecode,
  parseTorrentInfoDict,
  parseTorrentMetainfo,
  type BencodeDecoded,
  type BdecodeResult,
  type ParsedTorrentFileEntry,
  type ParsedTorrentInfo,
  type ParsedTorrentMetainfo,
} from "./browser/bdecode.js";
export {
  setDigest,
  webCryptoDigest,
  type Digest,
  type DigestAlgorithm,
} from "./browser/crypto.js";
export * from "./hybrid.js";
export * from "./merkle.js";
export * from "./health.js";
export * from "./social.js";
export * from "./slices.js";
export * from "./patch.js";
