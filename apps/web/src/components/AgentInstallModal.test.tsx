// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ParsedModelEvent } from "@nostrface/core";
import AgentInstallModal from "./AgentInstallModal";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function makeModel(overrides: Partial<ParsedModelEvent> = {}): ParsedModelEvent {
  return {
    event: {
      id: "a".repeat(64),
      pubkey: "b".repeat(64),
      created_at: 1700000000,
      kind: 2003,
      tags: [],
      content: "",
      sig: "c".repeat(128),
    },
    title: "DeepSeek V4.1 Flash",
    modelId: "deepseek-ai/DeepSeek-V4.1-Flash",
    infoHashHex: "0123456789abcdef0123456789abcdef01234567",
    type: "model",
    revision: "1234567890abcdef1234567890abcdef12345678",
    formats: ["gguf"],
    totalSize: 42_000_000_000,
    trackers: [],
    params: "35B",
    quantization: "Q4_K_M",
    files: [{ name: "model.gguf", size: 42_000_000_000, sha256: "e".repeat(64) }],
    webSeeds: [],
    webSeedEntries: [],
    ipfsCids: [],
    categories: [],
    description: "",
    ...overrides,
  };
}

let root: Root | null = null;
let showModalSpy: ReturnType<typeof vi.fn>;
let closeSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  showModalSpy = vi.fn(function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  });
  closeSpy = vi.fn(function (this: HTMLDialogElement) {
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  });
  HTMLDialogElement.prototype.showModal = showModalSpy as unknown as () => void;
  HTMLDialogElement.prototype.close = closeSpy as unknown as () => void;
});

afterEach(() => {
  root?.unmount();
  root = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function mount(node: React.ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(node);
  });
  return container;
}

describe("AgentInstallModal", () => {
  it("opens as a native modal dialog, toggles cross-seed, and copies the prompt", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const onClose = vi.fn();

    const container = mount(
      <AgentInstallModal
        open={true}
        onClose={onClose}
        model={makeModel()}
        canonicalUrl="https://nostrface.co/deepseek-ai/DeepSeek-V4.1-Flash"
        initialAutoSeed={true}
      />,
    );

    expect(showModalSpy).toHaveBeenCalledTimes(1);
    const dialog = container.querySelector("dialog");
    expect(dialog?.getAttribute("closedby")).toBe("any");
    expect(dialog?.getAttribute("role")).toBeNull();
    expect(dialog?.getAttribute("aria-modal")).toBeNull();

    const pre = container.querySelector("pre")!;
    expect(pre.textContent).toContain("curl -fsSL https://nostrface.co/install.sh | sh");
    expect(pre.textContent).toContain("https://nostrface.cx/install.sh");
    expect(pre.textContent).toContain("nf cross-seed --auto --dir ./deepseek-ai/DeepSeek-V4.1-Flash --daemon --upload-limit 5M");
    expect(pre.textContent).toContain(
      "nf pull deepseek-ai/DeepSeek-V4.1-Flash --revision 1234567890abcdef1234567890abcdef12345678 --author ",
    );

    // Uncheck cross-seed and verify prompt falls back to standalone detached nf seed
    const checkboxes = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
    expect(checkboxes.length).toBe(3);
    act(() => {
      checkboxes[0].click();
    });
    expect(pre.textContent).not.toContain("nf cross-seed");
    expect(pre.textContent).toContain("nf seed ./deepseek-ai/DeepSeek-V4.1-Flash --id deepseek-ai/DeepSeek-V4.1-Flash");

    // Click primary Copy prompt button
    const copyBtn = container.querySelector<HTMLButtonElement>("button.ow-btn-primary")!;
    await act(async () => {
      copyBtn.click();
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0][0]).toBe(pre.textContent);
    expect(container.querySelector('[role="status"]')?.textContent?.trim()).toBeTruthy();

    // Close dialog
    const closeBtn = container.querySelector<HTMLButtonElement>('button[aria-label]')!;
    act(() => {
      closeBtn.click();
    });
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
