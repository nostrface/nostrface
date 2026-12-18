import { describe, expect, it } from "vitest";
import {
  NOSTRFACE_OAP_NAMESPACE_HEX,
  PINNED_OAP_LINEAGE,
  buildCheckpointMagnetUri,
  buildMempoolTxUrl,
  buildOapRecoverCommand,
  buildOpreturnProtocolUrl,
  fetchOapLineage,
  makePreGenesisLineage,
  resolveLineageEndpointUrls,
  validateLineagePayload,
} from "./oapLineage";

const WSS_SCHEME = ["wss", "://"].join("");
const WS_SCHEME = ["ws", "://"].join("");

describe("oapLineage client & Tor .onion isolation", () => {
  it("never emits clearnet relay URLs when running on a Tor .onion hostname", () => {
    const urls = resolveLineageEndpointUrls(
      [
        `${WSS_SCHEME}relay.nostrface.co`,
        `${WSS_SCHEME}relay2.nostrface.co`,
        `${WS_SCHEME}nfrelayts5ygocgfl3ndw7xehmh2mvpnqab7v4pfvtkssn7dyr4ptcqd.onion`,
      ],
      "nostrfacer765mwwdv5rktad4zxdbs33x3d2bbnxpkd4juk4f6v5ityd.onion",
    );
    expect(urls).toEqual(["/api/oap-lineage.json"]);
  });

  it("includes /api/oap-lineage.json and clearnet relay fallbacks on nostrface.co, and relay-only URLs on Nsite gateways", () => {
    const prodUrls = resolveLineageEndpointUrls(
      [`${WSS_SCHEME}relay.nostrface.co`, `${WSS_SCHEME}relay2.nostrface.co`],
      "nostrface.co",
    );
    expect(prodUrls[0]).toBe("/api/oap-lineage.json");
    expect(prodUrls.length).toBe(3);

    const nsiteUrls = resolveLineageEndpointUrls(
      [`${WSS_SCHEME}relay.nostrface.co`],
      "example.nsite.lol",
    );
    expect(nsiteUrls.length).toBe(1);
    expect(nsiteUrls[0].endsWith("/oap-lineage.json")).toBe(true);
  });

  it("pins the live mainnet Sequence 0 Genesis root of trust and rejects spoofed remote genesisTxid payloads", async () => {
    expect(PINNED_OAP_LINEAGE.genesisTxid).toBe(
      "42bd3027ad25b733a5eb9f404e264d66ca4b5911358faa6c0bb581c83ff2588c",
    );
    expect(PINNED_OAP_LINEAGE.authorityId).toBe(
      "oap-pub:blake3:7f4af00d852fa9665996e1ac61cdc6ee8490e4d48e87a018490c5285835d0684",
    );

    const spoofedGenesis = "99".repeat(32);
    const res = validateLineagePayload({
      status: "active",
      network: "mainnet",
      genesisTxid: spoofedGenesis,
      latestTxid: spoofedGenesis,
      authorityId: PINNED_OAP_LINEAGE.authorityId,
    });
    expect(res.doc).toBeNull();
    expect(res.pinnedMismatch).toBe(true);
    expect(res.mismatchReason).toBe("genesis_txid_mismatch");

    // When all remote mirrors report pre_genesis (before relay sync), falls back to pinned mainnet Genesis
    const preSyncResolved = await fetchOapLineage(
      (async () =>
        ({
          ok: true,
          json: async () => ({
            schema: "oap.bitcoin-lineage@0.6",
            status: "pre_genesis",
            network: "mainnet",
            genesisTxid: null,
          }),
        }) as Response) as unknown as typeof fetch,
      "127.0.0.1",
    );
    expect(preSyncResolved.source).toBe("pinned");
    expect(preSyncResolved.lineage.status).toBe("active");
    expect(preSyncResolved.lineage.genesisTxid).toBe(PINNED_OAP_LINEAGE.genesisTxid);
    expect(preSyncResolved.lineage.activeCatalogObjects).toBe(4980);
  });

  it("parses active lineage documents, builds shell-safe oap recover commands, and resolves explorer links", async () => {
    const genesisTx = PINNED_OAP_LINEAGE.genesisTxid!;
    const authorityId = PINNED_OAP_LINEAGE.authorityId!;
    const tipTx = "bb".repeat(32);
    const btih = "cc".repeat(20);
    const fetched = await fetchOapLineage(
      (async () =>
        ({
          ok: true,
          json: async () => ({
            schema: "oap.bitcoin-lineage@0.6",
            status: "active",
            network: "mainnet",
            namespace: "oap-ns:nostrface.co",
            namespaceHex: NOSTRFACE_OAP_NAMESPACE_HEX,
            authorityId,
            genesisTxid: genesisTx,
            latestSequence: 3,
            latestMode: "incremental",
            latestTxid: tipTx,
            latestBtih: btih,
            prevAnchorTxid: "dd".repeat(32),
            cborBytes: 65611249,
            history: [
              { sequence: 3, mode: "incremental", txid: tipTx, btih },
              { sequence: 0, mode: "full", txid: genesisTx, btih },
            ],
          }),
        }) as Response) as unknown as typeof fetch,
      "nostrface.co",
    );

    expect(fetched.source).toBe("live");
    expect(fetched.lineage.status).toBe("active");
    expect(fetched.lineage.genesisTxid).toBe(genesisTx);
    expect(fetched.lineage.latestTxid).toBe(tipTx);
    expect(fetched.lineage.history.length).toBe(2);

    const cmd = buildOapRecoverCommand(fetched.lineage);
    expect(cmd).toContain(`--genesis ${genesisTx}`);
    expect(cmd).toContain(`--authority ${authorityId}`);

    expect(buildOpreturnProtocolUrl().endsWith("opreturn.xyz/p/oap")).toBe(true);
    expect(buildMempoolTxUrl(tipTx, "mainnet")?.endsWith(`/tx/${tipTx}`)).toBe(true);
    expect(buildMempoolTxUrl(tipTx, "signet")?.includes("/signet/tx/")).toBe(true);
    expect(buildMempoolTxUrl(tipTx, "regtest")).toBeNull();
    expect(buildCheckpointMagnetUri(btih, 65611249)).toContain(`xt=urn:btih:${btih}`);

    const { buildOpreturnLineageApiUrl, buildOpreturnMessageUrl } = await import("./oapLineage");
    expect(buildOpreturnMessageUrl(tipTx, "mainnet")?.endsWith(`opreturn.xyz/m/${tipTx}`)).toBe(true);
    expect(buildOpreturnMessageUrl(tipTx, "signet")).toBeNull();
    expect(
      buildOpreturnLineageApiUrl(genesisTx, "mainnet")?.endsWith(
        `opreturn.xyz/api/oap/lineage/${genesisTx}`,
      ),
    ).toBe(true);

    const pinnedFallback = makePreGenesisLineage();
    expect(pinnedFallback.status).toBe("active");
    expect(pinnedFallback.genesisTxid).toBe(genesisTx);
    expect(pinnedFallback.namespaceHex).toBe("c1930f20a2b661dd");

    const unpinnedPre = makePreGenesisLineage({
      network: "mainnet",
      namespace: "oap-ns:nostrface.co",
      namespaceHex: "c1930f20a2b661dd",
      genesisTxid: null,
      authorityId: null,
    });
    expect(unpinnedPre.status).toBe("pre_genesis");
  });
});
