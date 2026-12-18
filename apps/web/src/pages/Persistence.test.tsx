// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { LOCALE_IDS, __resetLocaleCacheForTests, setLocale } from "../lib/i18n";
import { PINNED_OAP_LINEAGE } from "../lib/oapLineage";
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
  it("renders pinned mainnet Sequence 0 Genesis inside the full App shell even when relays still serve pre_genesis", async () => {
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
    expect(el.textContent).toContain("Live On-Chain Lineage");
    expect(el.textContent).toContain("SEQ #0");
    expect(el.textContent).toContain("4,980");
    expect(el.textContent).toContain(PINNED_OAP_LINEAGE.genesisTxid!);
    expect(el.textContent).toContain(PINNED_OAP_LINEAGE.authorityId!);
    expect(el.textContent).toContain("c1930f20a2b661dd");
    expect(el.textContent).toContain(
      `oap recover --network mainnet --genesis ${PINNED_OAP_LINEAGE.genesisTxid} --authority ${PINNED_OAP_LINEAGE.authorityId} --bundles ./bundles --db ./recovered.sqlite`,
    );

    // Verify footer link & sticky chat launcher rail coexist cleanly on /persistence
    const footerLink = el.querySelector('footer a[href="/persistence"]');
    expect(footerLink).toBeTruthy();
    expect(footerLink?.textContent).toBe("Bitcoin Anchor");
    const chatRail = el.querySelector('[data-testid="public-chat-launcher-rail"]');
    expect(chatRail).toBeTruthy();
    expect(chatRail?.className).toContain("sticky");
  });

  it("renders live Genesis TXID, advanced UTXO Baton Tip, wrapped commands, opreturn.xyz links, and all 4 locales cleanly", async () => {
    const genesisTxid = PINNED_OAP_LINEAGE.genesisTxid!;
    const authorityId = PINNED_OAP_LINEAGE.authorityId!;
    const tipTxid = "22".repeat(32);
    const btih0 = PINNED_OAP_LINEAGE.genesisBtih!;
    const btih1 = "33".repeat(20);
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        schema: "oap.bitcoin-lineage@0.6",
        status: "active",
        network: "mainnet",
        namespace: "oap-ns:nostrface.co",
        namespaceHex: "c1930f20a2b661dd",
        authorityId,
        genesisTxid,
        genesisBtih: btih0,
        latestSequence: 1,
        latestMode: "incremental",
        latestTxid: tipTxid,
        latestBtih: btih1,
        prevAnchorTxid: genesisTxid,
        activeCatalogObjects: 5012,
        cborBytes: 65900000,
        catalogSuperRootBlake3: "44".repeat(32),
        commitmentDigestBlake3: "55".repeat(32),
        opReturnHex: "4f415006" + "66".repeat(76),
        updatedAt: "2026-12-25T12:00:00.000Z",
        history: [
          {
            sequence: 1,
            mode: "incremental",
            txid: tipTxid,
            prevAnchorTxid: genesisTxid,
            btih: btih1,
            activeCatalogObjects: 5012,
            anchoredAt: "2026-12-25T12:00:00.000Z",
          },
          {
            sequence: 0,
            mode: "full",
            txid: genesisTxid,
            prevAnchorTxid: null,
            btih: btih0,
            activeCatalogObjects: 4980,
            anchoredAt: "2026-12-18T15:38:40.338Z",
          },
        ],
      }),
    })) as unknown as typeof fetch;

    const el = await mountPersistence(false);
    expect(el.textContent).toContain("Live On-Chain Lineage");
    expect(el.textContent).toContain("SEQ #1");
    expect(el.textContent).toContain("5,012");
    expect(el.textContent).toContain(genesisTxid);
    expect(el.textContent).toContain(tipTxid);
    expect(el.textContent).toContain(`${genesisTxid}:1`);
    expect(el.textContent).toContain(`--genesis ${genesisTxid}`);
    expect(el.textContent).toContain(`--authority ${authorityId}`);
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

  it("renders accurate no-JS / Tor Safest SSR HTML via renderPersistenceSsr (including pinned mainnet Genesis fallback)", () => {
    const wsOnion = ["ws", "://"].join("") + "test.onion/relay";
    const ssrFallback = renderPersistenceSsr(null, {
      isOnion: true,
      onionHost: "test.onion",
      relayUrl: wsOnion,
    });
    expect(ssrFallback).toContain("Bitcoin Catalog Persistence");
    expect(ssrFallback).toContain(PINNED_OAP_LINEAGE.genesisTxid!);
    expect(ssrFallback).toContain("4980");
    expect(ssrFallback).toContain("oap recover --network mainnet");
    expect(ssrFallback).not.toContain("opreturn.xyz");
  });
});
