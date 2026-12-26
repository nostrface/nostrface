import { describe, expect, it } from "vitest";
import {
  buildNipA3Tags,
  isValidLud16,
  isValidMoneroAddress,
  isValidMoneroAddressShape,
  mergeKind0Metadata,
} from "../src/profile.js";

const VALID_XMR =
  "89BX1B9o17G1FD2SGD4U184YP6E22dtSvMjUnDrq9mDwaiqHd8egJKhXdcXuek2N6fCr4k7NsWdD5jFnGmY1G783UbPE1ou";
const VALID_STD_95 =
  "43inkCWJ83EAmHxX8AxdozHUs8J3p9VnLQCSJ4rwHWtkWv1TLuRsscpddYRdxcioic1MtiqRqdP8x85TtcMWHtuiAGgCKKu";
const VALID_INT_106 =
  "4DTfjsYiHyFAw2qWoDNok1Hec1HirZfiMQNBB4XyhgpmX5kLLaUJ3YqddadcpqeNP71Xdbq6t3Z4y8FCmc2Yi4qjExmwNxBtvp5EvFVSon";

describe("nf profile helpers", () => {
  it("validates Lightning addresses (lud16)", () => {
    expect(isValidLud16("nostrface@cake.cash")).toBe(true);
    expect(isValidLud16("bad-address")).toBe(false);
    expect(isValidLud16("foo@bar")).toBe(false);
  });

  it("validates Monero mainnet address shape and Keccak-256 checksum", () => {
    expect(isValidMoneroAddressShape(VALID_XMR)).toBe(true);
    expect(isValidMoneroAddress(VALID_XMR)).toBe(true);
    expect(isValidMoneroAddress(VALID_STD_95)).toBe(true);
    expect(isValidMoneroAddress(VALID_INT_106)).toBe(true);

    // 1-char typo passes shape check but MUST fail Keccak-256 checksum validation
    const corrupted = `${VALID_XMR.slice(0, -1)}v`;
    expect(isValidMoneroAddressShape(corrupted)).toBe(true);
    expect(isValidMoneroAddress(corrupted)).toBe(false);

    expect(isValidMoneroAddress("bc1qrrtm2cdalya9tkc0r7zvtzv9f8nzt8qx55k0ag")).toBe(false);
    expect(isValidMoneroAddress("8short")).toBe(false);
  });

  it("merges kind:0 metadata while preserving untouched fields", () => {
    const existing = JSON.stringify({
      name: "Old Name",
      nip05: "_@lab.example",
      banner: "https://lab.example/banner.png",
    });
    const merged = mergeKind0Metadata(existing, {
      name: "Teske's Lab",
      lud16: "lab@cake.cash",
      xmr: VALID_XMR,
    });
    expect(merged.name).toBe("Teske's Lab");
    expect(merged.display_name).toBe("Teske's Lab");
    expect(merged.nip05).toBe("_@lab.example");
    expect(merged.banner).toBe("https://lab.example/banner.png");
    expect(merged.lud16).toBe("lab@cake.cash");
    expect(merged.monero).toBe(VALID_XMR);
  });

  it("builds NIP-A3 kind:10133 payto tags preserving non-monero entries", () => {
    const existing = [
      ["payto", "bitcoin", "bc1qrrtm2cdalya9tkc0r7zvtzv9f8nzt8qx55k0ag"],
      ["payto", "xmr", "4oldaddress"],
    ];
    const next = buildNipA3Tags(existing, VALID_XMR);
    expect(next).toEqual([
      ["payto", "monero", VALID_XMR],
      ["payto", "bitcoin", "bc1qrrtm2cdalya9tkc0r7zvtzv9f8nzt8qx55k0ag"],
    ]);
  });
});
