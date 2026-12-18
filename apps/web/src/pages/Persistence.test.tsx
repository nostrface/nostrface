// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { LOCALE_IDS, __resetLocaleCacheForTests, setLocale } from "../lib/i18n";
import Persistence from "./Persistence";
// @ts-expect-error plain ESM zero-JS SSR module
import { renderPersistenceSsr } from "../../ssr-html.mjs";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
  window.matchMedia = ((query: string) => ({
    matches: true,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
}

let root: Root | null = null;
const origFetch = globalThis.fetch;

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  root = null;
  document.body.innerHTML = "";
  globalThis.localStorage?.clear();
  __resetLocaleCacheForTests();
  globalThis.fetch = origFetch;
});

async function mountPersistence(fullApp = false) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  root = createRoot(el);
  await act(async () => {
    root!.render(
      <MemoryRouter initialEntries={["/persistence"]}>
        {fullApp ? <App /> : <Persistence />}
      </MemoryRouter>,
    );
  });
  return el;
}

describe("Persistence page (/persistence) & no-JS SSR", () => {
  it("renders pre-genesis staged guidance inside the full App shell with footer link and non-overlapping chat rail", async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("oap-lineage.json")) {
        return {
          ok: true,
          json: async () => ({
            schema: "oap.bitcoin-lineage@0.6",
            status: "pre_genesis",
            network: "mainnet",
            namespace: "oap-ns:nostrface.co",
            namespaceHex: "c1930f20a2b661dd",
            genesisTxid: null,
          }),
        } as Response;
      }
      return {
        ok: true,
        json: async () => ({ generatedAt: 1797580000, archives: [] }),
      } as Response;
    }) as unknown as typeof fetch;

    const el = await mountPersistence(true);
    expect(el.textContent).toContain("Bitcoin Catalog Persistence & Baton Lineage");
    expect(el.textContent).toContain("Staged · Awaiting Mainnet Genesis");
    expect(el.textContent).toContain("c1930f20a2b661dd");
    expect(el.textContent).toContain(
      "oap recover --network mainnet --genesis <trusted_genesis_txid> --authority <authority_id> --bundles ./bundles --db ./recovered.sqlite",
    );

    // Verify footer link & sticky chat launcher rail coexist cleanly on /persistence
    const footerLink = el.querySelector('footer a[href="/persistence"]');
    expect(footerLink).toBeTruthy();
    expect(footerLink?.textContent).toBe("Bitcoin Anchor");
    const chatRail = el.querySelector('[data-testid="public-chat-launcher-rail"]');
    expect(chatRail).toBeTruthy();
    expect(chatRail?.className).toContain("sticky");
  });

  it("renders live Genesis TXID, UTXO Baton Tip, wrapped commands, opreturn.xyz links, and all 4 locales cleanly", async () => {
    const genesisTxid = "11".repeat(32);
    const tipTxid = "22".repeat(32);
    const btih0 = "00".repeat(20);
    const btih1 = "33".repeat(20);
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        schema: "oap.bitcoin-lineage@0.6",
        status: "active",
        network: "mainnet",
        namespace: "oap-ns:nostrface.co",
        namespaceHex: "c1930f20a2b661dd",
        authorityId: "oap-key:blake3:authority123",
        genesisTxid,
        genesisBtih: btih0,
        latestSequence: 1,
        latestMode: "incremental",
        latestTxid: tipTxid,
        latestBtih: btih1,
        prevAnchorTxid: genesisTxid,
        activeCatalogObjects: 4911,
        cborBytes: 65141419,
        catalogSuperRootBlake3: "44".repeat(32),
        commitmentDigestBlake3: "55".repeat(32),
        opReturnHex: "4f415006" + "66".repeat(76),
        updatedAt: "2026-12-18T12:00:00.000Z",
        history: [
          {
            sequence: 1,
            mode: "incremental",
            txid: tipTxid,
            prevAnchorTxid: genesisTxid,
            btih: btih1,
            activeCatalogObjects: 4911,
            anchoredAt: "2026-12-18T12:00:00.000Z",
          },
          {
            sequence: 0,
            mode: "full",
            txid: genesisTxid,
            prevAnchorTxid: null,
            btih: btih0,
            activeCatalogObjects: 4900,
            anchoredAt: "2026-12-18T10:00:00.000Z",
          },
        ],
      }),
    })) as unknown as typeof fetch;

    const el = await mountPersistence(false);
    expect(el.textContent).toContain("Live On-Chain Lineage");
    expect(el.textContent).toContain("SEQ #1");
    expect(el.textContent).toContain("4,911");
    expect(el.textContent).toContain(genesisTxid);
    expect(el.textContent).toContain(tipTxid);
    expect(el.textContent).toContain(`${genesisTxid}:1`);
    expect(el.textContent).toContain(`--genesis ${genesisTxid}`);
    expect(el.textContent).toContain("--authority oap-key:blake3:authority123");
    expect(el.textContent).toContain("GENESIS");

    // Verify CopyCommand uses wrap (break-all whitespace-pre-wrap, not truncate) so long commands are never clipped
    const copyCodes = Array.from(el.querySelectorAll(".ow-copy-box code"));
    expect(copyCodes.length).toBe(3);
    for (const c of copyCodes) {
      expect(c.className).toContain("break-all");
      expect(c.className).not.toContain("truncate");
    }

    const anchors = Array.from(el.querySelectorAll("a")).map((a) => a.getAttribute("href") ?? "");
    expect(anchors.some((h) => h.endsWith(`opreturn.xyz/m/${tipTxid}`))).toBe(true);
    expect(anchors.some((h) => h.endsWith(`opreturn.xyz/api/oap/lineage/${genesisTxid}`))).toBe(true);
    expect(anchors.some((h) => h.startsWith(`magnet:?xt=urn:btih:${btih1}`))).toBe(true);

    // Switch through all 4 locales and verify zero untranslated keys leak
    for (const loc of LOCALE_IDS) {
      act(() => {
        setLocale(loc);
      });
      expect(el.textContent).not.toMatch(/persistence\.[a-zA-Z0-9_.]+/);
    }
  });

  it("renders accurate no-JS / Tor Safest SSR HTML via renderPersistenceSsr", () => {
    const genesisTxid = "aa".repeat(32);
    const ssrOnion = renderPersistenceSsr(
      {
        status: "active",
        network: "mainnet",
        namespace: "oap-ns:nostrface.co",
        namespaceHex: "c1930f20a2b661dd",
        authorityId: "oap-key:pq",
        genesisTxid,
        latestSequence: 0,
        latestTxid: genesisTxid,
        latestBtih: "bb".repeat(20),
      },
      { isOnion: true, onionHost: "test.onion", relayUrl: "ws://test.onion/relay" },
    );
    expect(ssrOnion).toContain("Bitcoin Catalog Persistence");
    expect(ssrOnion).toContain(genesisTxid);
    expect(ssrOnion).toContain("oap recover --network mainnet");
    expect(ssrOnion).not.toContain("opreturn.xyz");
  });
});
