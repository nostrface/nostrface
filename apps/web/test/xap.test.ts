import { describe, expect, it } from "vitest";
import { finalizeEvent, generateSecretKey, getPublicKey, type Event } from "nostr-tools";
import {
  buildXapReceiptTemplate,
  extractMoneroFromKind0,
  extractMoneroFromNipA3,
  formatXmrCompact,
  isValidMoneroMainnetAddress,
  makeUniqueXmrAmount,
  parseXmrToPiconero,
  tallyXapReceipts,
  XAP_CONFIRM_KIND,
  XAP_PAYTO_KIND,
  XAP_RECEIPT_KIND,
  XAP_VERSION,
} from "../src/lib/xap";

// Real NostrFace Monero mainnet subaddress
const VALID_SUBADDR =
  "89BX1B9o17G1FD2SGD4U184YP6E22dtSvMjUnDrq9mDwaiqHd8egJKhXdcXuek2N6fCr4k7NsWdD5jFnGmY1G783UbPE1ou";

describe("NKIP-0002 Monero address & Keccak-256 checksum validation", () => {
  it("accepts a real Monero mainnet subaddress and rejects corrupted checksums", () => {
    expect(isValidMoneroMainnetAddress(VALID_SUBADDR)).toBe(true);
    // Flip last character -> invalid Keccak-256 checksum
    expect(isValidMoneroMainnetAddress(`${VALID_SUBADDR.slice(0, -1)}v`)).toBe(false);
    // Wrong length / invalid prefix
    expect(isValidMoneroMainnetAddress("bc1qrrtm2cdalya9tkc0r7zvtzv9f8nzt8qx55k0ag")).toBe(false);
    expect(isValidMoneroMainnetAddress("")).toBe(false);
  });

  it("extracts valid Monero addresses from NIP-A3 (kind:10133) and kind:0", () => {
    const sk = generateSecretKey();
    const a3 = finalizeEvent(
      {
        kind: XAP_PAYTO_KIND,
        created_at: 1_790_000_000,
        tags: [
          ["payto", "bitcoin", "bc1qrrtm2cdalya9tkc0r7zvtzv9f8nzt8qx55k0ag"],
          ["payto", "monero", VALID_SUBADDR],
        ],
        content: "",
      },
      sk,
    );
    expect(extractMoneroFromNipA3(a3)).toBe(VALID_SUBADDR);

    const k0 = finalizeEvent(
      {
        kind: 0,
        created_at: 1_790_000_000,
        tags: [],
        content: JSON.stringify({ name: "Teske's Lab", monero: VALID_SUBADDR }),
      },
      sk,
    );
    expect(extractMoneroFromKind0(k0)).toBe(VALID_SUBADDR);
  });
});

describe("NKIP-0002 R13 unique piconero jitter & receipt formatting", () => {
  it("adds 1..999,999 piconero to the chosen amount and formats 12 decimals", () => {
    const exact = makeUniqueXmrAmount(0.05, 482_917);
    expect(exact).toBe("0.050000482917");
    expect(parseXmrToPiconero(exact)).toBe(50_000_482_917n);
    expect(formatXmrCompact(50_000_482_917n)).toBe("0.05");
  });
});

describe("NKIP-0002 receipt counting & confirmation verification", () => {
  const recipientSk = generateSecretKey();
  const recipientPk = getPublicKey(recipientSk);
  const tipper1Sk = generateSecretKey();
  const tipper2Sk = generateSecretKey();
  const noteId = "a".repeat(64);
  const transferTag = "f".repeat(64);

  function makeReceipt(
    sk: Uint8Array,
    amount: string,
    opts: { note?: string; v?: boolean; addr?: string; leakTxid?: boolean } = {},
  ): Event {
    const tpl = buildXapReceiptTemplate({
      recipientPubkey: recipientPk,
      noteId: opts.note,
      exactAmountXmr: amount,
      address: opts.addr ?? VALID_SUBADDR,
    });
    if (opts.v === false) {
      tpl.tags = tpl.tags.filter((t) => t[0] !== "v");
    }
    if (opts.leakTxid) {
      tpl.tags.push(["txid", "1".repeat(64)]);
    }
    return finalizeEvent(tpl, sk);
  }

  function makeConfirm(
    sk: Uint8Array,
    receipt: Event,
    amount: string,
    method: "tx-proof" | "wallet-match" = "tx-proof",
    tag = transferTag,
  ): Event {
    return finalizeEvent(
      {
        kind: XAP_CONFIRM_KIND,
        created_at: receipt.created_at + 60,
        tags: [
          ["e", receipt.id],
          ["p", receipt.pubkey],
          ["amount", amount],
          ["method", method],
          ["t", tag],
          ["v", XAP_VERSION],
        ],
        content: "",
      },
      sk,
    );
  }

  it("separates verified vs claimed, caps claimed to smallest per tipper, and rejects R1 txid leaks", () => {
    const rVerified = makeReceipt(tipper1Sk, "0.100000123456", { note: noteId });
    const conf = makeConfirm(recipientSk, rVerified, "0.090000000000", "tx-proof");

    // Tipper 2 spams two claimed receipts -> only smallest counts!
    const rClaimBig = makeReceipt(tipper2Sk, "5.000000111111", { note: noteId });
    const rClaimSmall = makeReceipt(tipper2Sk, "0.020000222222", { note: noteId });
    // Leaked txid must be dropped (R1)
    const rLeak = makeReceipt(tipper2Sk, "0.001000000001", { note: noteId, leakTxid: true });

    const tally = tallyXapReceipts({
      receipts: [rVerified, rClaimBig, rClaimSmall, rLeak],
      confirmations: [conf],
      recipientPubkey: recipientPk,
      noteId,
      currentAddress: VALID_SUBADDR,
    });

    // Verified takes lower of receipt (0.10) and confirmed (0.09)
    expect(tally.verifiedCount).toBe(1);
    expect(tally.verifiedPico).toBe(parseXmrToPiconero("0.09"));
    // Claimed counts 1 smallest from tipper2
    expect(tally.claimedCount).toBe(1);
    expect(tally.claimedPico).toBe(parseXmrToPiconero("0.020000222222"));
  });

  it("dedupes two confirmations sharing one transfer tag (R6) keeping lowest receipt id", () => {
    const r1 = makeReceipt(tipper1Sk, "0.100000000001", { note: noteId });
    const r2 = makeReceipt(tipper2Sk, "0.200000000002", { note: noteId });
    const [lower, higher] = r1.id < r2.id ? [r1, r2] : [r2, r1];
    const lowerAmt = lower.tags.find((t) => t[0] === "amount")![1];
    const higherAmt = higher.tags.find((t) => t[0] === "amount")![1];
    const c1 = makeConfirm(recipientSk, lower, lowerAmt, "tx-proof", transferTag);
    const c2 = makeConfirm(recipientSk, higher, higherAmt, "tx-proof", transferTag);

    const tally = tallyXapReceipts({
      receipts: [r1, r2],
      confirmations: [c1, c2],
      recipientPubkey: recipientPk,
      noteId,
      currentAddress: VALID_SUBADDR,
    });

    expect(tally.verifiedCount).toBe(1);
    expect(tally.claimedCount).toBe(1);
    expect(tally.verifiedPico).toBe(
      parseXmrToPiconero(lower.tags.find((t) => t[0] === "amount")![1]),
    );
  });

  it("blocks wallet-match on legacy receipts without v tag (R13) and respects NIP-09 deletion", () => {
    const legacy = makeReceipt(tipper1Sk, "0.05", { note: noteId, v: false });
    const badWalletMatch = makeConfirm(recipientSk, legacy, "0.05", "wallet-match");
    const tally1 = tallyXapReceipts({
      receipts: [legacy],
      confirmations: [badWalletMatch],
      recipientPubkey: recipientPk,
      noteId,
      currentAddress: VALID_SUBADDR,
    });
    expect(tally1.verifiedCount).toBe(0);
    expect(tally1.claimedCount).toBe(1);

    // Valid tx-proof confirmation later withdrawn by NIP-09 kind:5 deletion
    const goodTxProof = makeConfirm(recipientSk, legacy, "0.05", "tx-proof");
    const deletion = finalizeEvent(
      {
        kind: 5,
        created_at: goodTxProof.created_at + 10,
        tags: [["e", goodTxProof.id]],
        content: "",
      },
      recipientSk,
    );
    const tally2 = tallyXapReceipts({
      receipts: [legacy],
      confirmations: [goodTxProof],
      deletions: [deletion],
      recipientPubkey: recipientPk,
      noteId,
      currentAddress: VALID_SUBADDR,
    });
    expect(tally2.verifiedCount).toBe(0);
    expect(tally2.claimedCount).toBe(1);
  });
});
