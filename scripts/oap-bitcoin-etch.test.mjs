import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import {
  addressToScriptPubKey,
  assertBroadcastNetwork,
  assertWifBatonSpendable,
  btcToSats,
  buildAndSignSegwitAnchorTx,
  buildCostEstimates,
  buildPublicLineageState,
  bytesToHex,
  classifyInputWeight,
  decodeBitcoinPrivateKey,
  decodeSegwitAddress,
  dsha256,
  encodeOpReturnScript,
   encodeSegwitAddress,
  estimateAnchorTxVBytes,
  evaluateMaxFeeGuard,
  hexToBytes,
  loadPendingUnanchoredCheckpoint,
  outputScriptLenForAddress,
  paginateRelayQuery,
  parseEventsFileText,
  planRollingBatonTx,
  preflightBroadcastSigner,
  resolveBtcUsd,
  reverseBytes,
  satsToBtcString,
  selectAnchorInputs,
} from "./oap-bitcoin-etch.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const requireFromCore = createRequire(
  path.join(REPO_ROOT, "packages/core/package.json"),
);
const { secp256k1 } = requireFromCore("@noble/curves/secp256k1.js");

test("BIP-173 / WIF / P2WPKH canonical generator vector", () => {
  const wif = "KwDiBf89QgGbjEhKnhXJuH7LrciVrZi3qYjgd9M7rFU73sVHnoWn";
  const fromWif = decodeBitcoinPrivateKey(wif, "mainnet");
  const fromHex = decodeBitcoinPrivateKey(
    "0000000000000000000000000000000000000000000000000000000000000001",
    "mainnet",
  );
  assert.equal(
    fromWif.address,
    "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
  );
  assert.equal(fromHex.address, fromWif.address);
  assert.equal(
    bytesToHex(fromWif.scriptPubKey),
    "0014751e76e8199196d454941c45d1b3a323f1433bd6",
  );

  const decoded = decodeSegwitAddress(fromWif.address);
  assert.equal(decoded.hrp, "bc");
  assert.equal(decoded.witnessVersion, 0);
  assert.equal(
    bytesToHex(addressToScriptPubKey(fromWif.address, "mainnet")),
    "0014751e76e8199196d454941c45d1b3a323f1433bd6",
  );
});

test("encodeOpReturnScript uses OP_PUSHDATA1 (0x4c 0x50) for 80-byte OAP v0.6 payloads and direct push for 56-byte payloads", () => {
  const p80 = new Uint8Array(80).fill(0xab);
  p80.set([0x4f, 0x41, 0x50, 0x06], 0);
  const s80 = encodeOpReturnScript(p80);
  assert.equal(s80.length, 83);
  assert.equal(s80[0], 0x6a); // OP_RETURN
  assert.equal(s80[1], 0x4c); // OP_PUSHDATA1
  assert.equal(s80[2], 0x50); // 80 bytes

  const p56 = new Uint8Array(56).fill(0xcd);
  const s56 = encodeOpReturnScript(p56);
  assert.equal(s56.length, 58);
  assert.equal(s56[0], 0x6a);
  assert.equal(s56[1], 0x38); // 56 bytes direct push
});

test("buildAndSignSegwitAnchorTx builds valid BIP-143 P2WPKH rolling-baton transaction (~202 vB)", () => {
  const walletKey = decodeBitcoinPrivateKey(
    "0000000000000000000000000000000000000000000000000000000000000001",
    "mainnet",
  );
  const opPayload = new Uint8Array(80);
  opPayload.set([0x4f, 0x41, 0x50, 0x06, 0x01, 0x01], 0);
  opPayload.set([0x42, 0x54, 0x49, 0x48], 56); // "BTIH"

  const prevTxid =
    "11223344556677889900aabbccddeeff00112233445566778899aabbccddeeff";
  const tx = buildAndSignSegwitAnchorTx({
    inputs: [{ txid: prevTxid, vout: 1, valueSats: 50_000n }],
    opReturnPayload: opPayload,
    batonScriptPubKey: walletKey.scriptPubKey,
    feeRateSatPerVb: 2,
    rollingBaton: true,
    walletKey,
  });

  const est = estimateAnchorTxVBytes({
    inputCount: 1,
    opReturnPayloadLen: 80,
    hasChangeOutput: false,
  });
  assert.equal(est.vsize, 202);
  assert.ok(tx.vsize <= 202 && tx.vsize >= 201);
  assert.equal(tx.feeSats, 404);
  assert.equal(tx.batonOutSats, 50_000 - 404);
  assert.equal(tx.changeOutSats, 0);
  assert.match(tx.txid, /^[0-9a-f]{64}$/);
  assert.notEqual(tx.txid, tx.wtxid);

  // Verify raw SegWit framing contains reversed vin[0] outpoint + 6a4c50 OP_RETURN
  const expectedLePrev = bytesToHex(reverseBytes(hexToBytes(prevTxid)));
  assert.ok(tx.rawTxHex.includes(expectedLePrev + "01000000"));
  assert.ok(tx.rawTxHex.includes("6a4c504f415006"));

  // Recompute BIP-143 sighash & cryptographically verify witness DER signature
  const raw = hexToBytes(tx.rawTxHex);
  // Extract witness DER sig after non-witness vout section:
  // version(4) + marker/flag(2) + vinCount(1) + vin0(41) + voutCount(1) + vout0(92) + vout1(31) = offset 172
  const witOffset = 4 + 2 + 1 + 41 + 1 + 92 + 31;
  assert.equal(raw[witOffset], 0x02); // 2 witness stack items
  const sigWithTypeLen = raw[witOffset + 1];
  const derSig = raw.slice(witOffset + 2, witOffset + 2 + sigWithTypeLen - 1);
  const hashType = raw[witOffset + 2 + sigWithTypeLen - 1];
  assert.equal(hashType, 0x01);

  const outpoint = new Uint8Array(36);
  outpoint.set(reverseBytes(hexToBytes(prevTxid)), 0);
  outpoint[32] = 1;
  const hashPrevouts = dsha256(outpoint);
  const seqBytes = Uint8Array.of(0xfd, 0xff, 0xff, 0xff);
  const hashSequence = dsha256(seqBytes);
  const outputsSlice = raw.slice(4 + 2 + 1 + 41 + 1, witOffset);
  const hashOutputs = dsha256(outputsSlice);
  const scriptCode = new Uint8Array(26);
  scriptCode.set([0x19, 0x76, 0xa9, 0x14], 0);
  scriptCode.set(walletKey.pubKeyHash, 4);
  scriptCode.set([0x88, 0xac], 24);
  const amtBuf = Buffer.alloc(8);
  amtBuf.writeBigUInt64LE(50_000n, 0);

  const preimage = Buffer.concat([
    Buffer.from([2, 0, 0, 0]),
    Buffer.from(hashPrevouts),
    Buffer.from(hashSequence),
    Buffer.from(outpoint),
    Buffer.from(scriptCode),
    amtBuf,
    Buffer.from(seqBytes),
    Buffer.from(hashOutputs),
    Buffer.from([0, 0, 0, 0]),
    Buffer.from([1, 0, 0, 0]),
  ]);
  const sighash = dsha256(new Uint8Array(preimage));
  const parsedSig = secp256k1.Signature.fromBytes(derSig, "der");
  assert.equal(parsedSig.hasHighS(), false);
  assert.equal(
    secp256k1.verify(parsedSig.toBytes("compact"), sighash, walletKey.pubKey, {
      prehash: false,
    }),
    true,
  );
});

test("regtest end-to-end anchor, .torrent SHA-1 match, and autonomous OAP recovery", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "oap-etch-e2e-"));
  try {
    const { finalizeEvent, generateSecretKey } = requireFromCore("nostr-tools");
    const sk = generateSecretKey();
    const makeKind2003 = (slug, btih, shaHex, createdAt) =>
      finalizeEvent(
        {
          kind: 2003,
          created_at: createdAt,
          tags: [
            ["d", slug],
            ["title", slug],
            ["x", btih],
            ["file", "model.safetensors", "4096"],
            ["sha256", "model.safetensors", shaHex],
            ["size", "4096"],
          ],
          content: `Signed manifest for ${slug}`,
        },
        sk,
      );

    const kind2003 = [
      makeKind2003(
        "test-org/model-alpha",
        "1111111111111111111111111111111111111111",
        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        1767225600,
      ),
      makeKind2003(
        "test-org/model-beta",
        "2222222222222222222222222222222222222222",
        "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        1767225700,
      ),
    ];

    const evFile1 = path.join(tmp, "ev1.json");
    writeFileSync(evFile1, JSON.stringify([kind2003[0]]));
    const stateDir = path.join(tmp, "state");

    const out1 = JSON.parse(
      execFileSync(
        process.execPath,
        [
          path.join(REPO_ROOT, "scripts/oap-bitcoin-etch.mjs"),
          `--events-file=${evFile1}`,
          `--state-dir=${stateDir}`,
          "--network=regtest",
          "--broadcast",
          "--verify-recovery",
        ],
        { encoding: "utf8" },
      ),
    );

    assert.equal(out1.dryRun, false);
    assert.equal(out1.checkpoint.sequence, 0);
    assert.equal(out1.checkpoint.mode, "full");
    assert.equal(out1.bitcoinOpReturn.opReturnBytes, 80);
    assert.equal(out1.bitcoinOpReturn.scriptPubKeyBytes, 83);
    assert.equal(
      out1.bitcoinOpReturn.opReturnHex,
      out1.broadcastResult.op_return_hex,
    );
    assert.equal(
      out1.broadcastResult.recoveryVerification.catalog_super_root_blake3,
      out1.checkpoint.catalogSuperRootBlake3,
    );

    // Verify generated <btih>.torrent wraps exact info dictionary hashing to btih
    const infoBytes = readFileSync(
      path.join(stateDir, "bundles", `${out1.checkpoint.btih}.info.bencode`),
    );
    const torrentBytes = readFileSync(
      path.join(stateDir, "bundles", `${out1.checkpoint.btih}.torrent`),
    );
    assert.equal(
      createHash("sha1").update(infoBytes).digest("hex"),
      out1.checkpoint.btih,
    );
    assert.ok(torrentBytes.includes(infoBytes));

    // Sequence 1 incremental checkpoint chaining Baton UTXO (vin[0] -> seq0_txid:1)
    const evFile2 = path.join(tmp, "ev2.json");
    writeFileSync(evFile2, JSON.stringify(kind2003.slice(0, 2)));
    const out2 = JSON.parse(
      execFileSync(
        process.execPath,
        [
          path.join(REPO_ROOT, "scripts/oap-bitcoin-etch.mjs"),
          `--events-file=${evFile2}`,
          `--state-dir=${stateDir}`,
          "--network=regtest",
          "--broadcast",
          "--verify-recovery",
        ],
        { encoding: "utf8" },
      ),
    );
    assert.equal(out2.checkpoint.sequence, 1);
    assert.equal(out2.checkpoint.mode, "incremental");
    assert.equal(out2.bitcoinOpReturn.prevAnchorTxid, out1.broadcastResult.txid);
    assert.equal(
      out2.bitcoinOpReturn.opReturnHex,
      out2.broadcastResult.op_return_hex,
    );
    assert.equal(
      out2.broadcastResult.recoveryVerification.catalog_super_root_blake3,
      out2.checkpoint.catalogSuperRootBlake3,
    );

    const est = buildCostEstimates({
      cborBytes: 10_000_000,
      gzipBytes: 2_500_000,
      brotliBytes: 2_000_000,
      compactIndexBytes: 130_000,
      btcUsd: 44800,
    });
    assert.equal(est.oapAnchorTxGeometry.vsize, 202);
    assert.equal(est.tiers[0].oapV06SingleAnchor.sats, 202);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("broadcast requires an explicit network and WIF baton must match the signing key", () => {
  assert.throws(
    () => assertBroadcastNetwork(["node", "etch", "--broadcast"], "mainnet"),
    /explicit --network/,
  );
  assert.doesNotThrow(() =>
    assertBroadcastNetwork(
      ["node", "etch", "--network=regtest", "--broadcast"],
      "regtest",
    ),
  );
  assert.throws(
    () => assertBroadcastNetwork(["node", "etch", "--network=potato"], "potato"),
    /Unknown --network/,
  );

  const wallet = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
  assert.equal(assertWifBatonSpendable(wallet, wallet), wallet);
  assert.throws(
    () => assertWifBatonSpendable(wallet, "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq"),
    /Refusing --baton-address/,
  );
});

test("events file accepts a JSON array and NDJSON", () => {
  const event = { id: "a".repeat(64), kind: 2003, content: "one" };
  assert.deepEqual(parseEventsFileText(JSON.stringify([event])), [event]);
  assert.deepEqual(parseEventsFileText(JSON.stringify({ models: [event] })), [event]);
  assert.deepEqual(parseEventsFileText(`${JSON.stringify(event)}\n`), [event]);
  const second = { id: "b".repeat(64), kind: 2003, content: "two" };
  assert.equal(
    parseEventsFileText(`${JSON.stringify(event)}\n${JSON.stringify(second)}\n`).length,
    2,
  );
  assert.throws(() => parseEventsFileText("{not json\n"), /neither JSON nor NDJSON/);
});

test("rolling baton plan spends the full remainder into vout[1]", () => {
  const prev = "ab".repeat(32);
  const filler = "cd".repeat(32);
  const selected = selectAnchorInputs({
    utxos: [
      { txid: filler, vout: 0, value: 800 },
      { txid: prev, vout: 1, value: 50_000 },
    ],
    prevAnchorTxid: prev,
    feeRateSatPerVb: 2,
  });
  assert.equal(selected.length, 1);
  assert.equal(selected[0].txid, prev);
  assert.equal(selected[0].vout, 1);

  const plan = planRollingBatonTx({
    inputs: selected,
    opReturnHex: "ab".repeat(80),
    batonAddress: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
    feeRateSatPerVb: 2,
  });
  assert.equal(plan.vsize, 202);
  assert.equal(plan.feeSats, 404n);
  assert.equal(plan.batonOutSats, 50_000n - 404n);
  assert.equal(plan.outputs.length, 2);
  assert.equal(plan.outputs[1][Object.keys(plan.outputs[1])[0]], "0.00049596");
  assert.equal(satsToBtcString(1000n), "0.00001000");
  assert.equal(btcToSats("0.00049596"), 49596n);

  assert.throws(
    () =>
      selectAnchorInputs({
        utxos: [{ txid: filler, vout: 0, valueSats: 50_000n }],
        prevAnchorTxid: prev,
        feeRateSatPerVb: 2,
        walletHint: "bc1qtest",
      }),
    /Baton UTXO/,
  );
});

test("BTC price uses an explicit flag, then mempool, then the labeled fallback", async () => {
  const fromCli = await resolveBtcUsd({ explicit: "65000.5", esploraBase: "" });
  assert.equal(fromCli.btcUsd, 65000.5);
  assert.equal(fromCli.btcUsdSource, "cli");

  const fromMempool = await resolveBtcUsd({
    esploraBase: "https://mempool.space/api",
    fetchImpl: async (url) => {
      assert.equal(url, "https://mempool.space/api/v1/prices");
      return { ok: true, json: async () => ({ USD: 98123 }) };
    },
  });
  assert.equal(fromMempool.btcUsd, 98123);
  assert.equal(fromMempool.btcUsdSource, "mempool");

  const fallback = await resolveBtcUsd({
    esploraBase: "https://mempool.space/api",
    fetchImpl: async () => {
      throw new Error("offline");
    },
  });
  assert.equal(fallback.btcUsdSource, "fallback");
  assert.equal(fallback.btcUsd, 44797.08);
  await assert.rejects(() => resolveBtcUsd({ explicit: "0" }), /Invalid --btc-usd/);
});

test("preflight rejects missing WIF key before mutating stateDir and resumes unanchored checkpoint cleanly", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "oap-etch-resume-"));
  try {
    assert.throws(
      () =>
        preflightBroadcastSigner({
          broadcast: true,
          network: "mainnet",
          signerMode: "wif",
          rawPriv: "",
        }),
      /Missing OAP_BTC_PRIVKEY/,
    );
    assert.throws(
      () =>
        preflightBroadcastSigner({
          broadcast: true,
          network: "mainnet",
          signerMode: "hardware-unknown",
        }),
      /Unknown --signer/,
    );

    const { finalizeEvent, generateSecretKey } = requireFromCore("nostr-tools");
    const sk = generateSecretKey();
    const ev1 = finalizeEvent(
      {
        kind: 2003,
        created_at: 1767226000,
        tags: [
          ["d", "resume-org/alpha"],
          ["title", "resume-org/alpha"],
          ["x", "3333333333333333333333333333333333333333"],
          ["file", "weights.safetensors", "2048"],
          [
            "sha256",
            "weights.safetensors",
            "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
          ],
          ["size", "2048"],
        ],
        content: "Alpha",
      },
      sk,
    );
    const ev2 = finalizeEvent(
      {
        kind: 2003,
        created_at: 1767226100,
        tags: [
          ["d", "resume-org/beta"],
          ["title", "resume-org/beta"],
          ["x", "4444444444444444444444444444444444444444"],
          ["file", "weights.safetensors", "2048"],
          [
            "sha256",
            "weights.safetensors",
            "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
          ],
          ["size", "2048"],
        ],
        content: "Beta",
      },
      sk,
    );

    const evFile = path.join(tmp, "events.json");
    writeFileSync(evFile, JSON.stringify([ev1]));
    const stateDir = path.join(tmp, "state");

    // 1. CLI preflight failure on missing OAP_BTC_PRIVKEY must NOT create oap.sqlite in stateDir
    assert.throws(() => {
      execFileSync(
        process.execPath,
        [
          path.join(REPO_ROOT, "scripts/oap-bitcoin-etch.mjs"),
          `--events-file=${evFile}`,
          `--state-dir=${stateDir}`,
          "--network=signet",
          "--signer=wif",
          "--broadcast",
        ],
        {
          encoding: "utf8",
          env: { ...process.env, OAP_BTC_PRIVKEY: "" },
          stdio: "pipe",
        },
      );
    }, /Missing OAP_BTC_PRIVKEY/);
    assert.equal(
      loadPendingUnanchoredCheckpoint(
        path.join(stateDir, "oap.sqlite"),
        path.join(stateDir, "bundles"),
      ),
      null,
    );

    // 2. Simulate an interrupted broadcast where oap checkpoint create succeeded (anchor_txid = '')
    const oapBin = path.resolve(
      REPO_ROOT,
      "../open-archive-protocol/oap-go/bin/oap",
    );
    const dbPath = path.join(stateDir, "oap.sqlite");
    const keyPath = path.join(stateDir, "oap-authority.key.json");
    const bundlesDir = path.join(stateDir, "bundles");
    mkdirSync(stateDir, { recursive: true });
    execFileSync(oapBin, ["import", "nostrface", "--db", dbPath, evFile], {
      encoding: "utf8",
    });
    const created = JSON.parse(
      execFileSync(
        oapBin,
        [
          "checkpoint",
          "create",
          "--db",
          dbPath,
          "--key",
          keyPath,
          "--out-dir",
          bundlesDir,
        ],
        { encoding: "utf8" },
      ),
    );
    assert.equal(created.sequence, 0);

    // Re-running oap-bitcoin-etch --broadcast (even with ev2 added to eventsFile) must resume seq 0 cleanly!
    writeFileSync(evFile, JSON.stringify([ev1, ev2]));
    const resumed = JSON.parse(
      execFileSync(
        process.execPath,
        [
          path.join(REPO_ROOT, "scripts/oap-bitcoin-etch.mjs"),
          `--events-file=${evFile}`,
          `--state-dir=${stateDir}`,
          "--network=regtest",
          "--broadcast",
          "--verify-recovery",
        ],
        { encoding: "utf8" },
      ),
    );
    assert.equal(resumed.checkpoint.resumedPending, true);
    assert.equal(resumed.checkpoint.sequence, 0);
    assert.equal(resumed.checkpoint.btih, created.btih);
    assert.equal(
      resumed.broadcastResult.recoveryVerification.catalog_super_root_blake3,
      created.catalog_super_root_blake3,
    );

    // And the next run advances cleanly to sequence 1 incremental for ev2!
    const nextSeq = JSON.parse(
      execFileSync(
        process.execPath,
        [
          path.join(REPO_ROOT, "scripts/oap-bitcoin-etch.mjs"),
          `--events-file=${evFile}`,
          `--state-dir=${stateDir}`,
          "--network=regtest",
          "--broadcast",
          "--verify-recovery",
        ],
        { encoding: "utf8" },
      ),
    );
    assert.equal(nextSeq.checkpoint.resumedPending, false);
    assert.equal(nextSeq.checkpoint.sequence, 1);
    assert.equal(nextSeq.checkpoint.mode, "incremental");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("script-aware vsize estimation accounts for Taproot bc1p batons, P2SH-P2WPKH, legacy P2PKH, and confirmed-first UTXOs", () => {
  const taprootProgram = new Uint8Array(32).fill(0x22);
  const bc1pAddr = encodeSegwitAddress("bc", 1, taprootProgram);
  assert.ok(bc1pAddr.startsWith("bc1p"));
  assert.equal(outputScriptLenForAddress(bc1pAddr, "mainnet"), 34);

  // 1 P2WPKH input + 34-byte Taproot bc1p baton output adds +12 base bytes (+12 vB -> 214 vB)
  const taprootBatonPlan = planRollingBatonTx({
    inputs: [
      {
        txid: "aa".repeat(32),
        vout: 1,
        valueSats: 10_000n,
        scriptPubKey: "0014" + "11".repeat(20),
      },
    ],
    opReturnHex: "ab".repeat(80),
    batonAddress: bc1pAddr,
    network: "mainnet",
    feeRateSatPerVb: 1,
  });
  assert.equal(taprootBatonPlan.vsize, 214);
  assert.equal(taprootBatonPlan.feeSats, 214n);

  // Nested P2SH-P2WPKH input (64 base + 108 witness) + P2WPKH baton = 225 vB
  assert.equal(classifyInputWeight("a914" + "11".repeat(20) + "87").kind, "p2sh-p2wpkh");
  const p2shEst = estimateAnchorTxVBytes({
    inputs: [{ scriptPubKey: "a914" + "11".repeat(20) + "87" }],
    opReturnPayloadLen: 80,
    batonScriptLen: 22,
  });
  assert.equal(p2shEst.vsize, 225);

  // Legacy P2PKH input (148 base, 0 witness, no 2-byte SegWit marker/flag) = 281 vB
  assert.equal(classifyInputWeight("76a914" + "11".repeat(20) + "88ac").kind, "p2pkh");
  const p2pkhEst = estimateAnchorTxVBytes({
    inputs: [{ scriptPubKey: "76a914" + "11".repeat(20) + "88ac" }],
    opReturnPayloadLen: 80,
    batonScriptLen: 22,
  });
  assert.equal(p2pkhEst.witnessBytes, 0);
  assert.equal(p2pkhEst.vsize, 281);

  // Confirmed UTXOs are preferred ahead of larger unconfirmed UTXOs for top-ups
  const picked = selectAnchorInputs({
    utxos: [
      { txid: "11".repeat(32), vout: 0, value: 90_000, status: { confirmed: false } },
      { txid: "22".repeat(32), vout: 0, value: 20_000, status: { confirmed: true } },
    ],
    feeRateSatPerVb: 2,
  });
  assert.equal(picked.length, 1);
  assert.equal(picked[0].txid, "22".repeat(32));
});

test("paginateRelayQuery doubles limit across a saturated created_at second without dropping older events", async () => {
  // 250 events sharing created_at = 1700000500 + 50 older events at 1700000100
  const all = [];
  for (let i = 0; i < 250; i++) {
    all.push({
      id: `sat-${String(i).padStart(4, "0")}`,
      kind: 2003,
      created_at: 1700000500,
    });
  }
  for (let i = 0; i < 50; i++) {
    all.push({
      id: `old-${String(i).padStart(4, "0")}`,
      kind: 2003,
      created_at: 1700000100,
    });
  }
  all.sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id));

  const seenLimits = [];
  const fakeQuery = async (filter) => {
    seenLimits.push(filter.limit);
    const eligible =
      filter.until === undefined
        ? all
        : all.filter((e) => e.created_at <= filter.until);
    return eligible.slice(0, filter.limit);
  };

  const result = await paginateRelayQuery(fakeQuery, [2003], 100, 5000);
  assert.equal(result.length, 300);
  assert.ok(seenLimits.includes(200) && seenLimits.includes(400));

  // With `since`, pagination forwards `filter.since` and only collects recent events
  const seenSinces = [];
  const fakeDeltaQuery = async (filter) => {
    seenSinces.push(filter.since);
    let eligible = all;
    if (filter.since !== undefined) {
      eligible = eligible.filter((e) => e.created_at >= filter.since);
    }
    if (filter.until !== undefined) {
      eligible = eligible.filter((e) => e.created_at <= filter.until);
    }
    return eligible.slice(0, filter.limit);
  };
  const deltaRes = await paginateRelayQuery(fakeDeltaQuery, [2003], 100, 5000, 1700000400);
  assert.equal(deltaRes.length, 250);
  assert.ok(seenSinces.every((s) => s === 1700000400));
});

test("buildPublicLineageState emits secret-free oap.bitcoin-lineage@0.6 and preserves sequence 0 Genesis across 30+ anchors", () => {
  let state = null;
  const genesisTx = "10".repeat(32);
  for (let seq = 0; seq <= 30; seq++) {
    const txid = seq === 0 ? genesisTx : seq.toString(16).padStart(2, "0").repeat(32);
    const prev = seq === 0 ? "" : (seq - 1 === 0 ? genesisTx : (seq - 1).toString(16).padStart(2, "0").repeat(32));
    state = buildPublicLineageState({
      prevLineage: state,
      network: "mainnet",
      namespace: "oap-ns:nostrface.co",
      checkpoint: {
        sequence: seq,
        mode: seq % 12 === 0 ? "full" : "incremental",
        checkpointId: `oap-checkpoint:${seq}`,
        authorityId: "oap-key:authority-pq",
        btih: seq.toString(16).padStart(2, "0").repeat(20),
        magnetUri: `magnet:?xt=urn:btih:${seq.toString(16).padStart(2, "0").repeat(20)}`,
        ipfsCarRootCid: `bafyseq${seq}`,
        itemCountField: seq === 0 ? 4911 : 12,
        activeCatalogObjects: 4911 + seq * 12,
        cborBytes: 1024 * (seq + 1),
        catalogSuperRootBlake3: "aa".repeat(32),
        catalogSuperRootSha3_256: "bb".repeat(32),
        commitmentDigestBlake3: "cc".repeat(32),
      },
      opReturnHex: "4f415006" + "dd".repeat(76),
      prevAnchorTxid: prev,
      batonReset: false,
      broadcastResult: { txid, walletKey: "must-never-leak", privKey: "secret" },
      updatedAt: `2026-12-18T00:${String(seq).padStart(2, "0")}:00.000Z`,
    });
  }

  assert.equal(state.schema, "oap.bitcoin-lineage@0.6");
  assert.equal(state.status, "active");
  assert.equal(state.namespaceHex, "c1930f20a2b661dd");
  assert.equal(state.genesisTxid, genesisTx);
  assert.equal(state.latestSequence, 30);
  assert.equal(state.history.length, 25);
  assert.equal(state.history[0].sequence, 30);
  assert.equal(state.history[state.history.length - 1].sequence, 0);
  assert.equal(state.history[state.history.length - 1].txid, genesisTx);
  assert.equal(JSON.stringify(state).includes("must-never-leak"), false);
  assert.equal(JSON.stringify(state).includes("privKey"), false);
});

test("evaluateMaxFeeGuard & CLI --max-fee-rate defer high-fee broadcasts cleanly without mutating stateDir", () => {
  assert.deepEqual(evaluateMaxFeeGuard({ feeRate: 25, maxFeeRate: "" }), {
    deferred: false,
    maxFeeRateSatPerVb: null,
    message: null,
  });
  assert.deepEqual(evaluateMaxFeeGuard({ feeRate: 15, maxFeeRate: "15" }), {
    deferred: false,
    maxFeeRateSatPerVb: 15,
    message: null,
  });
  const deferred = evaluateMaxFeeGuard({ feeRate: 28, maxFeeRate: "15" });
  assert.equal(deferred.deferred, true);
  assert.equal(deferred.maxFeeRateSatPerVb, 15);
  assert.match(deferred.message, /exceeds --max-fee-rate=15/);
  assert.throws(
    () => evaluateMaxFeeGuard({ feeRate: 5, maxFeeRate: "0" }),
    /Invalid --max-fee-rate/,
  );

  const tmp = mkdtempSync(path.join(os.tmpdir(), "oap-etch-maxfee-"));
  try {
    const stateDir = path.join(tmp, "state");
    const dummyWif = "cVt4o7BGAig1UXywgGSmARhxMdzP5qvQsxKkSsc1XEkw3tDTQFpy";
    const out = JSON.parse(
      execFileSync(
        process.execPath,
        [
          path.join(REPO_ROOT, "scripts/oap-bitcoin-etch.mjs"),
          `--state-dir=${stateDir}`,
          "--network=signet",
          "--signer=wif",
          "--fee-rate=28",
          "--max-fee-rate=15",
          "--broadcast",
        ],
        {
          encoding: "utf8",
          env: { ...process.env, OAP_BTC_PRIVKEY: dummyWif },
        },
      ),
    );
    assert.equal(out.status, "deferred_high_fee_rate");
    assert.equal(out.selectedFeeRateSatPerVb, 28);
    assert.equal(out.maxFeeRateSatPerVb, 15);
    assert.equal(
      loadPendingUnanchoredCheckpoint(
        path.join(stateDir, "oap.sqlite"),
        path.join(stateDir, "bundles"),
      ),
      null,
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
