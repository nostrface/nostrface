// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import {
  __resetPublicChatUiForTest,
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

describe("PublicChatWidget UI & 3D HUD non-collision", () => {
  it("renders floating launcher on standard routes and opens contextual model room", () => {
    const el = mountAt("/models/Qwen/Qwen3-8B-GGUF", false);
    const launcher = el.querySelector(
      '[data-testid="public-chat-launcher"]',
    ) as HTMLButtonElement | null;
    expect(launcher).toBeTruthy();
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
