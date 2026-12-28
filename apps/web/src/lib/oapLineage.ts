/**
 * OAP v0.6 Bitcoin Catalog Persistence & Rolling UTXO Baton Lineage client.
 *
 * Security invariants (`oap.bitcoin-opreturn@0.6`):
 *   1. Lineages are anchored strictly by `(network, trusted_genesis_txid)` + `authority_id`
 *      — never by the 8-byte `namespaceHex` (`c1930f20a2b661dd`) alone.
 *   2. Once `PINNED_OAP_LINEAGE.genesisTxid` is pinned after mainnet Genesis broadcast,
 *      any remote `/oap-lineage.json` payload reporting a different `genesisTxid` or
 *      `authorityId` is flagged as `pinnedMismatch: true` rather than trusted.
 *   3. Strict Tor `.onion` isolation: when `hostname.endsWith(".onion")`, only same-origin
 *      `/api/oap-lineage.json` is queried — zero clearnet HTTP requests are ever emitted.
 */
import { DEFAULT_TRACKERS } from "@nostrface/core";
import { cacheGet, cacheSet } from "./cache";
import { loadRelays } from "./store";

const HTTPS_SCHEME = ["https", "://"].join("");

export const OAP_LINEAGE_SCHEMA = "oap.bitcoin-lineage@0.6";
export const NOSTRFACE_OAP_NAMESPACE = "oap-ns:nostrface.co";
export const NOSTRFACE_OAP_NAMESPACE_HEX = "c1930f20a2b661dd";
const LINEAGE_CACHE_KEY = "oap-lineage:v1";

/**
 * Compile-time out-of-band root of trust for Nsite, Tor `.onion`, and clearnet builds.
 * Pinned to the NostrFace Bitcoin mainnet `Sequence 0` Genesis transaction broadcast
 * on 2026-12-18T15:38:40.338Z.
 */
export interface PinnedOapLineage {
  readonly network: string;
  readonly namespace: string;
  readonly namespaceHex: string;
  readonly genesisTxid: string | null;
  readonly authorityId: string | null;
  readonly genesisBtih?: string | null;
  readonly genesisCheckpointId?: string | null;
  readonly genesisAnchoredAt?: string | null;
  readonly genesisBtmh?: string | null;
  readonly genesisMagnetUri?: string | null;
  readonly genesisIpfsCarRootCid?: string | null;
  readonly genesisActiveCatalogObjects?: number | null;
  readonly genesisItemCount?: number | null;
  readonly genesisCborBytes?: number | null;
  readonly genesisCatalogSuperRootBlake3?: string | null;
  readonly genesisCatalogSuperRootSha3_256?: string | null;
  readonly genesisCommitmentDigestBlake3?: string | null;
  readonly genesisOpReturnHex?: string | null;
}

export const PINNED_OAP_LINEAGE: PinnedOapLineage = {
  network: "mainnet",
  namespace: NOSTRFACE_OAP_NAMESPACE,
  namespaceHex: NOSTRFACE_OAP_NAMESPACE_HEX,
  genesisTxid: "42bd3027ad25b733a5eb9f404e264d66ca4b5911358faa6c0bb581c83ff2588c",
  authorityId:
    "oap-pub:blake3:7f4af00d852fa9665996e1ac61cdc6ee8490e4d48e87a018490c5285835d0684",
  genesisBtih: "1a4f53f2fac3e823e41cc501efaefe76ed07ac0c",
  genesisCheckpointId:
    "oap-chk:blake3:177749f22bd4bdb360d765e2afff74853bfe62c1c7cf86acf20d0f3134203e84",
  genesisAnchoredAt: "2026-12-18T15:38:40.338Z",
  genesisBtmh: "4a1cd49ac4ddf7d33ca1e467240049e3b89f0e849d8870b2c8b87b096d88d34f",
  genesisMagnetUri:
    "magnet:?xt=urn:btih:1a4f53f2fac3e823e41cc501efaefe76ed07ac0c&xt=urn:btmh:12204a1cd49ac4ddf7d33ca1e467240049e3b89f0e849d8870b2c8b87b096d88d34f&dn=oap-checkpoint&xl=65611249",
  genesisIpfsCarRootCid: "bafybeibbxwp7ifz3vebudt6i6r3ja53xcgiwdxll3o4qi7c3rxxzshyt4e",
  genesisActiveCatalogObjects: 4980,
  genesisItemCount: 4980,
  genesisCborBytes: 65611249,
  genesisCatalogSuperRootBlake3:
    "7f5ab38dc3477d5ea0066d7b6aa4eeb656aa5224c459773a167373bc6afc088e",
  genesisCatalogSuperRootSha3_256:
    "4f6d5e783bf44519e2cb9f1f998bb2263c8cc81067fc0744b6178adc6cad67c5",
  genesisCommitmentDigestBlake3:
    "7d52c0ec78272611dedaf700795ae2d4d259e4056cedd172e055bfac23cb0454",
  genesisOpReturnHex:
    "4f4150060101c1930f20a2b661dd000000000000137401037d52c0ec78272611dedaf700795ae2d4d259e4056cedd172e055bfac23cb0454425449481a4f53f2fac3e823e41cc501efaefe76ed07ac0c",
};

export interface OapLineageStep {
  sequence: number;
  mode: "full" | "incremental" | string;
  txid: string;
  prevAnchorTxid: string | null;
  batonVout: number;
  batonReset: boolean;
  checkpointId: string | null;
  btih: string | null;
  ipfsCarRootCid: string | null;
  itemCount: number | null;
  activeCatalogObjects: number | null;
  cborBytes: number | null;
  catalogSuperRootBlake3: string | null;
  commitmentDigestBlake3: string | null;
  opReturnHex: string | null;
  anchoredAt: string | null;
}

export interface OapLineageDocument {
  schema: string;
  status: "active" | "pre_genesis";
  network: string;
  namespace: string;
  namespaceHex: string;
  authorityId: string | null;
  genesisTxid: string | null;
  genesisBtih?: string | null;
  genesisCheckpointId?: string | null;
  genesisAnchoredAt?: string | null;
  latestSequence: number | null;
  latestMode: string | null;
  latestCheckpointId: string | null;
  latestTxid: string | null;
  latestBtih: string | null;
  latestBtmh?: string | null;
  latestMagnetUri?: string | null;
  latestIpfsCarRootCid: string | null;
  prevAnchorTxid?: string | null;
  batonVout: number;
  batonReset?: boolean;
  activeCatalogObjects: number | null;
  itemCount: number | null;
  cborBytes: number | null;
  catalogSuperRootBlake3: string | null;
  catalogSuperRootSha3_256?: string | null;
  commitmentDigestBlake3: string | null;
  opReturnHex: string | null;
  updatedAt: string | null;
  history: OapLineageStep[];
}

export interface ResolvedOapLineage {
  lineage: OapLineageDocument;
  source: "live" | "cache" | "pinned" | "pre_genesis";
  pinnedMismatch: boolean;
  mismatchReason: string | null;
}

const HEX64_RE = /^[0-9a-f]{64}$/i;
const HEX40_RE = /^[0-9a-f]{40}$/i;

export function makePreGenesisLineage(
  pinned: PinnedOapLineage = PINNED_OAP_LINEAGE,
): OapLineageDocument {
  if (pinned.genesisTxid && HEX64_RE.test(pinned.genesisTxid)) {
    const pinnedGenesis = pinned.genesisTxid.toLowerCase();
    const btih = pinned.genesisBtih ?? null;
    const chkId = pinned.genesisCheckpointId ?? null;
    const anchoredAt = pinned.genesisAnchoredAt ?? null;
    const cid = pinned.genesisIpfsCarRootCid ?? null;
    const activeObjs = pinned.genesisActiveCatalogObjects ?? null;
    const items = pinned.genesisItemCount ?? null;
    const cborBytes = pinned.genesisCborBytes ?? null;
    const superRoot = pinned.genesisCatalogSuperRootBlake3 ?? null;
    const commitDigest = pinned.genesisCommitmentDigestBlake3 ?? null;
    const opHex = pinned.genesisOpReturnHex ?? null;
    return {
      schema: OAP_LINEAGE_SCHEMA,
      status: "active",
      network: pinned.network,
      namespace: pinned.namespace,
      namespaceHex: pinned.namespaceHex,
      authorityId: pinned.authorityId,
      genesisTxid: pinnedGenesis,
      genesisBtih: btih,
      genesisCheckpointId: chkId,
      genesisAnchoredAt: anchoredAt,
      latestSequence: 0,
      latestMode: "full",
      latestCheckpointId: chkId,
      latestTxid: pinnedGenesis,
      latestBtih: btih,
      latestBtmh: pinned.genesisBtmh ?? null,
      latestMagnetUri: pinned.genesisMagnetUri ?? null,
      latestIpfsCarRootCid: cid,
      prevAnchorTxid: null,
      batonVout: 1,
      batonReset: false,
      activeCatalogObjects: activeObjs,
      itemCount: items,
      cborBytes,
      catalogSuperRootBlake3: superRoot,
      catalogSuperRootSha3_256: pinned.genesisCatalogSuperRootSha3_256 ?? null,
      commitmentDigestBlake3: commitDigest,
      opReturnHex: opHex,
      updatedAt: anchoredAt,
      history: [
        {
          sequence: 0,
          mode: "full",
          txid: pinnedGenesis,
          prevAnchorTxid: null,
          batonVout: 1,
          batonReset: false,
          checkpointId: chkId,
          btih,
          ipfsCarRootCid: cid,
          itemCount: items,
          activeCatalogObjects: activeObjs,
          cborBytes,
          catalogSuperRootBlake3: superRoot,
          commitmentDigestBlake3: commitDigest,
          opReturnHex: opHex,
          anchoredAt,
        },
      ],
    };
  }
  return {
    schema: OAP_LINEAGE_SCHEMA,
    status: "pre_genesis",
    network: pinned.network,
    namespace: pinned.namespace,
    namespaceHex: pinned.namespaceHex,
    authorityId: pinned.authorityId,
    genesisTxid: null,
    latestSequence: null,
    latestMode: null,
    latestCheckpointId: null,
    latestTxid: null,
    latestBtih: null,
    latestIpfsCarRootCid: null,
    batonVout: 1,
    activeCatalogObjects: null,
    itemCount: null,
    cborBytes: null,
    catalogSuperRootBlake3: null,
    commitmentDigestBlake3: null,
    opReturnHex: null,
    updatedAt: null,
    history: [],
  };
}

function relayWsToLineageUrl(relayUrl: string, allowLoopbackHttp: boolean): string | null {
  try {
    const u = new URL(relayUrl);
    if (u.hostname.toLowerCase().endsWith(".onion")) return null;
    if (u.protocol === "wss:") {
      u.protocol = "https:";
    } else if (
      u.protocol === "ws:" &&
      allowLoopbackHttp &&
      (u.hostname === "127.0.0.1" || u.hostname === "localhost")
    ) {
      u.protocol = "http:";
    } else {
      return null;
    }
    u.pathname = "/oap-lineage.json";
    u.search = "";
    u.hash = "";
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * Compute ordered HTTP candidate URLs for fetching `oap-lineage.json`.
 * Strictly enforces Tor `.onion` isolation: `.onion` origins ONLY fetch same-origin
 * `/api/oap-lineage.json` and NEVER contact clearnet relays.
 */
export function resolveLineageEndpointUrls(
  relays: readonly string[],
  hostname = typeof window !== "undefined" ? window.location.hostname : "",
): string[] {
  const host = hostname.trim().toLowerCase();
  if (!host) return [];
  if (host.endsWith(".onion")) {
    return ["/api/oap-lineage.json"];
  }

  const urls: string[] = [];
  const isLocalDev = host === "localhost" || host === "127.0.0.1";
  if (
    host === "nostrface.co" ||
    host.endsWith(".nostrface.co") ||
    host === "nostrface.cx" ||
    host.endsWith(".nostrface.cx") ||
    isLocalDev
  ) {
    urls.push("/api/oap-lineage.json");
  }

  for (const r of relays) {
    const candidate = relayWsToLineageUrl(r, isLocalDev);
    if (candidate && !urls.includes(candidate)) {
      urls.push(candidate);
    }
  }
  return urls;
}

export function validateLineagePayload(
  raw: unknown,
  pinned: { genesisTxid: string | null; authorityId: string | null } = PINNED_OAP_LINEAGE,
): { doc: OapLineageDocument | null; pinnedMismatch: boolean; mismatchReason: string | null } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { doc: null, pinnedMismatch: false, mismatchReason: null };
  }
  const obj = raw as Record<string, unknown>;
  const genesisRaw = typeof obj.genesisTxid === "string" ? obj.genesisTxid.trim().toLowerCase() : "";
  const hasGenesis = HEX64_RE.test(genesisRaw);

  if (obj.status === "pre_genesis" || !hasGenesis) {
    return {
      doc: makePreGenesisLineage({
        network: PINNED_OAP_LINEAGE.network,
        namespace: PINNED_OAP_LINEAGE.namespace,
        namespaceHex: PINNED_OAP_LINEAGE.namespaceHex,
        genesisTxid: null,
        authorityId: null,
      }),
      pinnedMismatch: false,
      mismatchReason: null,
    };
  }

  const latestRaw =
    typeof obj.latestTxid === "string" && HEX64_RE.test(obj.latestTxid.trim())
      ? obj.latestTxid.trim().toLowerCase()
      : genesisRaw;
  const authorityId =
    typeof obj.authorityId === "string" && obj.authorityId.trim().length > 0
      ? obj.authorityId.trim()
      : null;

  if (pinned.genesisTxid && HEX64_RE.test(pinned.genesisTxid)) {
    if (genesisRaw !== pinned.genesisTxid.toLowerCase()) {
      return {
        doc: null,
        pinnedMismatch: true,
        mismatchReason: "genesis_txid_mismatch",
      };
    }
  }
  if (pinned.authorityId && authorityId && authorityId !== pinned.authorityId) {
    return {
      doc: null,
      pinnedMismatch: true,
      mismatchReason: "authority_id_mismatch",
    };
  }

  const historyRaw = Array.isArray(obj.history) ? obj.history : [];
  const history: OapLineageStep[] = historyRaw
    .filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as Record<string, unknown>).txid === "string" &&
        HEX64_RE.test(String((item as Record<string, unknown>).txid).trim()),
    )
    .slice(0, 25)
    .map((h) => ({
      sequence: typeof h.sequence === "number" && Number.isInteger(h.sequence) ? h.sequence : 0,
      mode: typeof h.mode === "string" ? h.mode : "full",
      txid: String(h.txid).trim().toLowerCase(),
      prevAnchorTxid:
        typeof h.prevAnchorTxid === "string" && HEX64_RE.test(h.prevAnchorTxid.trim())
          ? h.prevAnchorTxid.trim().toLowerCase()
          : null,
      batonVout: 1,
      batonReset: Boolean(h.batonReset),
      checkpointId: typeof h.checkpointId === "string" ? h.checkpointId : null,
      btih:
        typeof h.btih === "string" && HEX40_RE.test(h.btih.trim())
          ? h.btih.trim().toLowerCase()
          : null,
      ipfsCarRootCid: typeof h.ipfsCarRootCid === "string" ? h.ipfsCarRootCid : null,
      itemCount: typeof h.itemCount === "number" ? h.itemCount : null,
      activeCatalogObjects:
        typeof h.activeCatalogObjects === "number" ? h.activeCatalogObjects : null,
      cborBytes: typeof h.cborBytes === "number" ? h.cborBytes : null,
      catalogSuperRootBlake3:
        typeof h.catalogSuperRootBlake3 === "string" ? h.catalogSuperRootBlake3 : null,
      commitmentDigestBlake3:
        typeof h.commitmentDigestBlake3 === "string" ? h.commitmentDigestBlake3 : null,
      opReturnHex: typeof h.opReturnHex === "string" ? h.opReturnHex.toLowerCase() : null,
      anchoredAt: typeof h.anchoredAt === "string" ? h.anchoredAt : null,
    }));

  const doc: OapLineageDocument = {
    schema: typeof obj.schema === "string" ? obj.schema : OAP_LINEAGE_SCHEMA,
    status: "active",
    network: typeof obj.network === "string" && obj.network.trim() ? obj.network.trim() : "mainnet",
    namespace:
      typeof obj.namespace === "string" && obj.namespace.trim()
        ? obj.namespace.trim()
        : NOSTRFACE_OAP_NAMESPACE,
    namespaceHex:
      typeof obj.namespaceHex === "string" && /^[0-9a-f]{16}$/i.test(obj.namespaceHex.trim())
        ? obj.namespaceHex.trim().toLowerCase()
        : NOSTRFACE_OAP_NAMESPACE_HEX,
    authorityId,
    genesisTxid: genesisRaw,
    genesisBtih:
      typeof obj.genesisBtih === "string" && HEX40_RE.test(obj.genesisBtih.trim())
        ? obj.genesisBtih.trim().toLowerCase()
        : null,
    genesisCheckpointId:
      typeof obj.genesisCheckpointId === "string" ? obj.genesisCheckpointId : null,
    genesisAnchoredAt: typeof obj.genesisAnchoredAt === "string" ? obj.genesisAnchoredAt : null,
    latestSequence: typeof obj.latestSequence === "number" ? obj.latestSequence : 0,
    latestMode: typeof obj.latestMode === "string" ? obj.latestMode : "full",
    latestCheckpointId:
      typeof obj.latestCheckpointId === "string" ? obj.latestCheckpointId : null,
    latestTxid: latestRaw,
    latestBtih:
      typeof obj.latestBtih === "string" && HEX40_RE.test(obj.latestBtih.trim())
        ? obj.latestBtih.trim().toLowerCase()
        : null,
    latestBtmh: typeof obj.latestBtmh === "string" ? obj.latestBtmh : null,
    latestMagnetUri: typeof obj.latestMagnetUri === "string" ? obj.latestMagnetUri : null,
    latestIpfsCarRootCid:
      typeof obj.latestIpfsCarRootCid === "string" ? obj.latestIpfsCarRootCid : null,
    prevAnchorTxid:
      typeof obj.prevAnchorTxid === "string" && HEX64_RE.test(obj.prevAnchorTxid.trim())
        ? obj.prevAnchorTxid.trim().toLowerCase()
        : null,
    batonVout: 1,
    batonReset: Boolean(obj.batonReset),
    activeCatalogObjects:
      typeof obj.activeCatalogObjects === "number" ? obj.activeCatalogObjects : null,
    itemCount: typeof obj.itemCount === "number" ? obj.itemCount : null,
    cborBytes: typeof obj.cborBytes === "number" ? obj.cborBytes : null,
    catalogSuperRootBlake3:
      typeof obj.catalogSuperRootBlake3 === "string" ? obj.catalogSuperRootBlake3 : null,
    catalogSuperRootSha3_256:
      typeof obj.catalogSuperRootSha3_256 === "string" ? obj.catalogSuperRootSha3_256 : null,
    commitmentDigestBlake3:
      typeof obj.commitmentDigestBlake3 === "string" ? obj.commitmentDigestBlake3 : null,
    opReturnHex: typeof obj.opReturnHex === "string" ? obj.opReturnHex.toLowerCase() : null,
    updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : null,
    history,
  };

  return { doc, pinnedMismatch: false, mismatchReason: null };
}

export function getCachedOapLineage(
  pinned: PinnedOapLineage = PINNED_OAP_LINEAGE,
): ResolvedOapLineage {
  const cached = cacheGet<OapLineageDocument>(LINEAGE_CACHE_KEY);
  if (cached?.data) {
    const validated = validateLineagePayload(cached.data, pinned);
    if (validated.doc && validated.doc.status === "active") {
      return {
        lineage: validated.doc,
        source: "cache",
        pinnedMismatch: false,
        mismatchReason: null,
      };
    }
  }
  const fallback = makePreGenesisLineage(pinned);
  return {
    lineage: fallback,
    source: fallback.status === "active" ? "pinned" : "pre_genesis",
    pinnedMismatch: false,
    mismatchReason: null,
  };
}

export async function fetchOapLineage(
  fetchImpl: typeof fetch = globalThis.fetch,
  hostname?: string,
  pinned: PinnedOapLineage = PINNED_OAP_LINEAGE,
): Promise<ResolvedOapLineage> {
  const relays = loadRelays();
  const urls = resolveLineageEndpointUrls(relays, hostname);
  let sawMismatch = false;
  let mismatchReason: string | null = null;

  for (const url of urls) {
    try {
      const isAbsolute = !url.startsWith("/");
      const res = await fetchImpl(url, {
        headers: { Accept: "application/json" },
        cache: "no-store",
        ...(isAbsolute
          ? { credentials: "omit" as const, referrerPolicy: "no-referrer" as const }
          : {}),
      });
      if (!res.ok) continue;
      const raw = await res.json();
      const validated = validateLineagePayload(raw, pinned);
      if (validated.pinnedMismatch) {
        sawMismatch = true;
        mismatchReason = validated.mismatchReason;
        continue;
      }
      if (validated.doc && validated.doc.status === "active") {
        cacheSet(LINEAGE_CACHE_KEY, validated.doc);
        return {
          lineage: validated.doc,
          source: "live",
          pinnedMismatch: false,
          mismatchReason: null,
        };
      }
    } catch {
      /* try next configured origin */
    }
  }

  const fallback = getCachedOapLineage(pinned);
  return {
    ...fallback,
    pinnedMismatch: sawMismatch,
    mismatchReason,
  };
}

/** POSIX-safe shell quoting for copyable verification commands. */
export function shellQuoteArg(arg: string): string {
  const s = String(arg ?? "");
  if (s.length > 0 && /^[A-Za-z0-9._/@:+-]+$/.test(s) && !s.startsWith("-")) return s;
  return `'${s.replace(/'/g, "'\\''")}'`;
}

export function buildOapRecoverCommand(lineage: OapLineageDocument): string {
  const net = shellQuoteArg(lineage.network || "mainnet");
  const genesis =
    lineage.genesisTxid && HEX64_RE.test(lineage.genesisTxid)
      ? shellQuoteArg(lineage.genesisTxid)
      : "<trusted_genesis_txid>";
  const authority = lineage.authorityId
    ? shellQuoteArg(lineage.authorityId)
    : "<authority_id>";
  return `oap recover --network ${net} --genesis ${genesis} --authority ${authority} --bundles ./bundles --db ./recovered.sqlite`;
}

export function buildOapDecodeCommand(opReturnHex: string | null): string {
  const hex =
    opReturnHex && /^[0-9a-f]{112,160}$/i.test(opReturnHex)
      ? opReturnHex.toLowerCase()
      : "<80_byte_op_return_hex>";
  return `oap decode-opreturn ${hex}`;
}

export function buildOapEtchDryRunCommand(): string {
  return "node scripts/oap-bitcoin-etch.mjs --dry-run";
}

export function buildOapEtchBroadcastCommand(): string {
  return "OAP_BTC_PRIVKEY=<wif> node scripts/oap-bitcoin-etch.mjs --network=mainnet --signer=wif --state-dir=./data/oap-bitcoin --fee-rate=2 --broadcast";
}

export function buildOpreturnProtocolUrl(): string {
  return `${HTTPS_SCHEME}opreturn.xyz/p/oap`;
}

export function buildOpreturnMessageUrl(txid: string, network = "mainnet"): string | null {
  if (network !== "mainnet") return null;
  const clean = txid.trim().toLowerCase();
  if (!HEX64_RE.test(clean)) return null;
  return `${HTTPS_SCHEME}opreturn.xyz/m/${clean}`;
}

export function buildOpreturnLineageApiUrl(genesisTxid: string, network = "mainnet"): string | null {
  if (network !== "mainnet") return null;
  const clean = genesisTxid.trim().toLowerCase();
  if (!HEX64_RE.test(clean)) return null;
  return `${HTTPS_SCHEME}opreturn.xyz/api/oap/lineage/${clean}`;
}

export function buildMempoolTxUrl(txid: string, network = "mainnet"): string | null {
  const clean = txid.trim().toLowerCase();
  if (!HEX64_RE.test(clean)) return null;
  if (network === "regtest") return null;
  const prefix =
    network === "signet"
      ? "/signet"
      : network === "testnet4"
        ? "/testnet4"
        : "";
  return `${HTTPS_SCHEME}mempool.space${prefix}/tx/${clean}`;
}

export function buildCheckpointMagnetUri(btih: string | null, cborBytes?: number | null): string | null {
  if (!btih || !HEX40_RE.test(btih.trim())) return null;
  const clean = btih.trim().toLowerCase();
  const parts = [`xt=urn:btih:${clean}`, "dn=oap-checkpoint"];
  if (typeof cborBytes === "number" && cborBytes > 0) {
    parts.push(`xl=${Math.floor(cborBytes)}`);
  }
  for (const tr of DEFAULT_TRACKERS) {
    parts.push(`tr=${encodeURIComponent(tr)}`);
  }
  return `magnet:?${parts.join("&")}`;
}

export function shortHex(hex: string | null | undefined, head = 10, tail = 8): string {
  if (!hex) return "—";
  if (hex.length <= head + tail + 3) return hex;
  return `${hex.slice(0, head)}…${hex.slice(-tail)}`;
}
