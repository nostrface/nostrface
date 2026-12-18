import assert from "node:assert/strict";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createLineageReader,
  sanitizePublicLineageJson,
  startRelay,
} from "../dist/index.js";

const HTTP_SCHEME = ["http", "://"].join("");

test("createLineageReader serves pre_genesis before broadcast and hot-reloads sanitized active state on mtime change", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "nf-relay-lineage-reader-"));
  const lineagePath = path.join(tmp, "lineage-state.json");
  const readLineage = createLineageReader(lineagePath);

  try {
    // 1. Pre-genesis state when lineage-state.json does not exist yet
    const preBody = JSON.parse(readLineage());
    assert.equal(preBody.schema, "oap.bitcoin-lineage@0.6");
    assert.equal(preBody.status, "pre_genesis");
    assert.equal(preBody.namespace, "oap-ns:nostrface.co");
    assert.equal(preBody.namespaceHex, "c1930f20a2b661dd");
    assert.equal(preBody.genesisTxid, null);

    // 2. Write Genesis lineage-state.json (+ verify extraneous secret fields are stripped)
    const genesisTxid = "11".repeat(32);
    const btih0 = "aa".repeat(20);
    writeFileSync(
      lineagePath,
      JSON.stringify({
        schema: "oap.bitcoin-lineage@0.6",
        network: "mainnet",
        namespace: "oap-ns:nostrface.co",
        namespaceHex: "c1930f20a2b661dd",
        authorityId: "oap-key:authority-demo",
        genesisTxid,
        genesisBtih: btih0,
        latestSequence: 0,
        latestMode: "full",
        latestTxid: genesisTxid,
        latestBtih: btih0,
        activeCatalogObjects: 4911,
        itemCount: 4911,
        cborBytes: 65141419,
        catalogSuperRootBlake3: "22".repeat(32),
        commitmentDigestBlake3: "33".repeat(32),
        opReturnHex: "4f415006" + "44".repeat(76),
        updatedAt: "2026-12-18T10:00:00.000Z",
        privKey: "never-expose-me",
        history: [
          {
            sequence: 0,
            mode: "full",
            txid: genesisTxid,
            prevAnchorTxid: null,
            btih: btih0,
            itemCount: 4911,
            anchoredAt: "2026-12-18T10:00:00.000Z",
            secretPath: "/var/secret",
          },
        ],
      }),
    );

    const activeText = readLineage();
    assert.equal(activeText.includes("never-expose-me"), false);
    assert.equal(activeText.includes("/var/secret"), false);
    const activeBody = JSON.parse(activeText);
    assert.equal(activeBody.status, "active");
    assert.equal(activeBody.genesisTxid, genesisTxid);
    assert.equal(activeBody.latestSequence, 0);
    assert.equal(activeBody.history.length, 1);

    // 3. Advance Baton Tip to Sequence 1 and touch mtime -> hot-reloads immediately
    const tipTxid = "55".repeat(32);
    writeFileSync(
      lineagePath,
      JSON.stringify({
        ...activeBody,
        latestSequence: 1,
        latestMode: "incremental",
        latestTxid: tipTxid,
        prevAnchorTxid: genesisTxid,
        updatedAt: "2026-12-25T10:00:00.000Z",
      }),
    );
    const future = new Date(Date.now() + 5000);
    utimesSync(lineagePath, future, future);

    const tipBody = JSON.parse(readLineage());
    assert.equal(tipBody.latestSequence, 1);
    assert.equal(tipBody.latestMode, "incremental");
    assert.equal(tipBody.latestTxid, tipTxid);
    assert.equal(tipBody.prevAnchorTxid, genesisTxid);

    // 4. Reject malformed genesisTxid cleanly
    assert.equal(sanitizePublicLineageJson({ genesisTxid: "not-hex" }), null);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("GET /oap-lineage.json serves CORS-enabled JSON over HTTP when socket bind is permitted", async (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "nf-relay-lineage-http-"));
  const lineagePath = path.join(tmp, "lineage-state.json");
  let relay;
  try {
    relay = await startRelay(0, "127.0.0.1", { lineagePath });
  } catch (err) {
    rmSync(tmp, { recursive: true, force: true });
    if (err && err.code === "EPERM") {
      t.skip("loopback socket bind blocked in restricted sandbox");
      return;
    }
    throw err;
  }

  try {
    const res = await fetch(`${HTTP_SCHEME}127.0.0.1:${relay.port}/oap-lineage.json`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    const body = await res.json();
    assert.equal(body.status, "pre_genesis");
  } finally {
    await relay.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
