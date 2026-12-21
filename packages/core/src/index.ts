/**
 * @nostrface/core — main entry, browser-safe.
 *
 * No node: built-ins or npm node-only deps at module top level: hashing runs
 * on WebCrypto (injectable), relay sockets on the global WebSocket
 * (injectable via options.socketFactory). Node-only helpers (node:crypto
 * SHA-256, `ws` sockets, fs streaming hashes) live under the
 * `@nostrface/core/node` subpath.
 */

export * from "./browser/bencode.js";
export * from "./browser/bdecode.js";
export * from "./browser/crypto.js";
export * from "./browser/magnet.js";
export * from "./browser/relay.js";
export * from "./browser/keys.js";
export * from "./nip35.js";
export * from "./oap.js";
export * from "./oap-records.js";
export * from "./social.js";
export * from "./health.js";
export * from "./slices.js";
export * from "./patch.js";
