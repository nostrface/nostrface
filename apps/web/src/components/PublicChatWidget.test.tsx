// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import {
  __resetPublicChatUiForTest,
  loadChatIdentityMode,
  openPublicChat,
  togglePublicChat,
} from "../lib/publicChat";
import PublicChatWidget from "./PublicChatWidget";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  root = null;
  document.body.innerHTML = "";
  __resetPublicChatUiForTest();
});

function mountAt(initialPath: string, isFullBleed = false) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  root = createRoot(el);
  act(() => {
    root!.render(
      <MemoryRouter initialEntries={[initialPath]}>
        <PublicChatWidget isFullBleed={isFullBleed} relaysOverride={[]} />
      </MemoryRouter>,
    );
  });
  return el;
}

describe("PublicChatWidget UI, Anonymous npub Switcher & 3D HUD non-collision", () => {
  it("renders sticky pre-footer launcher rail on standard routes and opens contextual model room", () => {
    const el = mountAt("/models/Qwen/Qwen3-8B-GGUF", false);
    const rail = el.querySelector(
      '[data-testid="public-chat-launcher-rail"]',
    ) as HTMLDivElement | null;
    const launcher = el.querySelector(
      '[data-testid="public-chat-launcher"]',
    ) as HTMLButtonElement | null;
    expect(rail).toBeTruthy();
    expect(rail?.className).toContain("sticky");
    expect(rail?.className).toContain("pointer-events-none");
    expect(launcher).toBeTruthy();
    expect(launcher?.className).not.toContain("fixed");
    expect(launcher?.className).toContain("pointer-events-auto");
    expect(launcher?.textContent).toContain("Qwen/Qwen3-8B-GGUF");

    act(() => {
      launcher!.click();
    });

    const panel = el.querySelector('[data-testid="public-chat-panel"]');
    expect(panel).toBeTruthy();
    expect(panel?.textContent).toContain("NIP-28 · kind:42");
    expect(panel?.textContent).toContain("#general");
    expect(panel?.textContent).toContain("#models");
    expect(panel?.textContent).toContain("#swarm");
    expect(panel?.textContent).toContain("Qwen/Qwen3-8B-GGUF");
  });

  it("switches between primary identity and an isolated rotatable anonymous npub", () => {
    const el = mountAt("/", false);
    act(() => {
      openPublicChat();
    });

    const switchBtn = el.querySelector(
      '[data-testid="chat-identity-switch"]',
    ) as HTMLButtonElement | null;
    const personaBtn = el.querySelector(
      '[data-testid="chat-active-persona"]',
    ) as HTMLButtonElement | null;
    expect(switchBtn).toBeTruthy();
    expect(personaBtn).toBeTruthy();
    expect(loadChatIdentityMode()).toBe("primary");
    expect(el.querySelector('[data-testid="chat-anon-rotate"]')).toBeNull();

    const primaryTitle = personaBtn!.getAttribute("title");

    // Switch to anonymous npub
    act(() => {
      switchBtn!.click();
    });
    expect(loadChatIdentityMode()).toBe("anon");
    expect(switchBtn!.getAttribute("aria-pressed")).toBe("true");
    const anon1Title = personaBtn!.getAttribute("title");
    expect(anon1Title).not.toBe(primaryTitle);

    const rotateBtn = el.querySelector(
      '[data-testid="chat-anon-rotate"]',
    ) as HTMLButtonElement | null;
    expect(rotateBtn).toBeTruthy();

    // Rotate to a fresh unlinkable anonymous npub
    act(() => {
      rotateBtn!.click();
    });
    const anon2Title = personaBtn!.getAttribute("title");
    expect(anon2Title).not.toBe(anon1Title);
    expect(anon2Title).not.toBe(primaryTitle);

    // Switch back to primary identity
    act(() => {
      switchBtn!.click();
    });
    expect(loadChatIdentityMode()).toBe("primary");
    expect(switchBtn!.getAttribute("aria-pressed")).toBe("false");
    expect(personaBtn!.getAttribute("title")).toBe(primaryTitle);
  });

  it("hides bottom-right floating launcher on full-bleed 3D routes until toggled open", () => {
    const el = mountAt("/swarm/3d", true);
    expect(el.querySelector('[data-testid="public-chat-launcher"]')).toBeNull();
    expect(el.querySelector('[data-testid="public-chat-panel"]')).toBeNull();

    act(() => {
      openPublicChat();
    });
    expect(el.querySelector('[data-testid="public-chat-panel"]')).toBeTruthy();

    act(() => {
      togglePublicChat();
    });
    expect(el.querySelector('[data-testid="public-chat-panel"]')).toBeNull();
  });
});
