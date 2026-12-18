import { describe, expect, it } from "vitest";
import {
  NOSTRFACE_OAP_NAMESPACE_HEX,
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

  it("rejects remote payloads that spoof a different genesisTxid when a trusted genesis is pinned", () => {
    const trustedGenesis = "11".repeat(32);
    const spoofedGenesis = "99".repeat(32);
    const res = validateLineagePayload(
      {
        status: "active",
        network: "mainnet",
        genesisTxid: spoofedGenesis,
        latestTxid: spoofedGenesis,
        authorityId: "oap-key:real",
      },
      { genesisTxid: trustedGenesis, authorityId: "oap-key:real" },
    );
    expect(res.doc).toBeNull();
    expect(res.pinnedMismatch).toBe(true);
    expect(res.mismatchReason).toBe("genesis_txid_mismatch");
  });

  it("parses active lineage documents, builds shell-safe oap recover commands, and resolves explorer links", async () => {
    const genesisTx = "aa".repeat(32);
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
            authorityId: "oap-key:blake3:demo",
            genesisTxid: genesisTx,
            latestSequence: 3,
            latestMode: "incremental",
            latestTxid: tipTx,
            latestBtih: btih,
            prevAnchorTxid: "dd".repeat(32),
            cborBytes: 65141419,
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
    expect(cmd).toContain("--authority oap-key:blake3:demo");

    expect(buildOpreturnProtocolUrl().endsWith("opreturn.xyz/p/oap")).toBe(true);
    expect(buildMempoolTxUrl(tipTx, "mainnet")?.endsWith(`/tx/${tipTx}`)).toBe(true);
    expect(buildMempoolTxUrl(tipTx, "signet")?.includes("/signet/tx/")).toBe(true);
    expect(buildMempoolTxUrl(tipTx, "regtest")).toBeNull();
    expect(buildCheckpointMagnetUri(btih, 65141419)).toContain(`xt=urn:btih:${btih}`);

    const { buildOpreturnLineageApiUrl, buildOpreturnMessageUrl } = await import("./oapLineage");
    expect(buildOpreturnMessageUrl(tipTx, "mainnet")?.endsWith(`opreturn.xyz/m/${tipTx}`)).toBe(true);
    expect(buildOpreturnMessageUrl(tipTx, "signet")).toBeNull();
    expect(
      buildOpreturnLineageApiUrl(genesisTx, "mainnet")?.endsWith(
        `opreturn.xyz/api/oap/lineage/${genesisTx}`,
      ),
    ).toBe(true);

    const pre = makePreGenesisLineage();
    expect(pre.namespaceHex).toBe("c1930f20a2b661dd");
  });
});
