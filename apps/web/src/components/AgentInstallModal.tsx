/**
 * AgentInstallModal — "Install with an AI agent" native <dialog> modal.
 * Generates a model-specific prompt for Claude Code, Codex, or any local AI
 * coding agent to install `nf`, pull & SHA-256 verify the archive, set up
 * zero-copy `nf cross-seed`, and optionally start `nf run`.
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Bot, Check, Copy, X } from "lucide-react";
import type { ParsedModelEvent } from "@nostrface/core";
import { buildModelAgentPrompt, isRunnableModel } from "../lib/agentPrompt";
import { useT } from "../lib/i18n";

export interface AgentInstallModalProps {
  open: boolean;
  onClose: () => void;
  model: ParsedModelEvent;
  canonicalUrl: string;
  initialAutoSeed?: boolean;
  minRigLabel?: string | null;
}

let lastStatusAnnouncement = "";

function legacyCopy(text: string): boolean {
  if (typeof document === "undefined") return false;
  const previousFocus = document.activeElement as HTMLElement | null;
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.style.cssText = "position:fixed;inset-block-start:0;opacity:0;pointer-events:none";
  document.body.append(field);
  field.select();
  try {
    return typeof document.execCommand === "function" && document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
    previousFocus?.focus?.({ preventScroll: true });
  }
}

export default function AgentInstallModal({
  open,
  onClose,
  model,
  canonicalUrl,
  initialAutoSeed = true,
  minRigLabel,
}: AgentInstallModalProps) {
  const t = useT();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const titleId = useId();
  const promptId = useId();

  const runnable = useMemo(() => isRunnableModel(model), [model]);
  const [includeCrossSeed, setIncludeCrossSeed] = useState(true);
  const [autoSeed, setAutoSeed] = useState(initialAutoSeed);
  const [serveLocal, setServeLocal] = useState(runnable);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const [liveMessage, setLiveMessage] = useState("");

  useEffect(() => {
    setAutoSeed(initialAutoSeed);
  }, [initialAutoSeed, model.infoHashHex]);

  useEffect(() => {
    setServeLocal(runnable);
  }, [runnable, model.infoHashHex]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open && typeof dialog.showModal === "function") {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Light-dismiss fallback for browsers without native <dialog closedby="any"> (e.g. Safari)
  useEffect(() => {
    if (typeof HTMLDialogElement === "undefined" || "closedBy" in HTMLDialogElement.prototype) {
      return;
    }
    const dialog = dialogRef.current;
    if (!dialog) return;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e) && dialog.open) dialog.close();
      pressedOutside = false;
    };
    dialog.addEventListener("pointerdown", onDown);
    dialog.addEventListener("pointerup", onUp);
    return () => {
      dialog.removeEventListener("pointerdown", onDown);
      dialog.removeEventListener("pointerup", onUp);
    };
  }, [open]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const prompt = useMemo(
    () =>
      buildModelAgentPrompt(model, {
        canonicalUrl,
        autoSeed,
        includeCrossSeed,
        serveLocal: runnable && serveLocal,
        minRigLabel,
      }),
    [model, canonicalUrl, autoSeed, includeCrossSeed, runnable, serveLocal, minRigLabel],
  );

  const reportCopy = (ok: boolean) => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    setCopyState(ok ? "copied" : "failed");
    let msg = ok ? t("detail.agent.copied") : t("detail.agent.copyFailed");
    if (msg === lastStatusAnnouncement) msg += "\u00A0";
    lastStatusAnnouncement = msg;
    setLiveMessage(msg);
    copyTimerRef.current = setTimeout(() => {
      setCopyState("idle");
      setLiveMessage("");
    }, 2000);
  };

  const handleCopy = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(prompt);
        reportCopy(true);
        return;
      }
      reportCopy(legacyCopy(prompt));
    } catch {
      reportCopy(legacyCopy(prompt));
    }
  };

  const heading =
    model.type === "dataset"
      ? t("detail.agent.headingDataset", { name: model.title })
      : t("detail.agent.heading", { name: model.title });

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      {...({ closedby: "any" } as Record<string, string>)}
      onClose={(e) => {
        e.currentTarget.returnValue = "";
        setCopyState("idle");
        setLiveMessage("");
        onClose();
      }}
      className="ow-modal w-[calc(100vw-2rem)] max-w-xl rounded-lg border border-primary/40 bg-panel p-0 text-ink shadow-2xl overflow-y-auto"
    >
      <div className="p-5 sm:p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-widest text-primary">
              <Bot className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>{t("detail.agent.kicker")}</span>
            </div>
            <h1
              id={titleId}
              className="font-display text-xl sm:text-2xl font-bold tracking-tight text-ink leading-snug break-words"
            >
              {heading}
            </h1>
          </div>
          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            aria-label={t("detail.claim.closeAria")}
            className="inline-flex items-center justify-center rounded-full border border-edge bg-panel-subtle p-2 text-ink-dim hover:border-primary hover:text-primary transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <p className="text-xs sm:text-[13px] text-ink-dim leading-relaxed">
          {t("detail.agent.subtitle")}
        </p>

        <div className="flex items-center gap-2 flex-wrap font-mono text-[11px]">
          <label className="inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel-subtle px-2.5 py-1 text-ink-dim hover:border-primary/60 hover:text-ink transition-colors cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includeCrossSeed}
              onChange={(e) => setIncludeCrossSeed(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-edge-strong accent-primary cursor-pointer"
            />
            <span>{t("detail.agent.optCrossSeed")}</span>
          </label>
          <label className="inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel-subtle px-2.5 py-1 text-ink-dim hover:border-primary/60 hover:text-ink transition-colors cursor-pointer select-none">
            <input
              type="checkbox"
              checked={autoSeed}
              onChange={(e) => setAutoSeed(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-edge-strong accent-primary cursor-pointer"
            />
            <span>{t("detail.agent.optAutoSeed")}</span>
          </label>
          {runnable && (
            <label className="inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel-subtle px-2.5 py-1 text-ink-dim hover:border-primary/60 hover:text-ink transition-colors cursor-pointer select-none">
              <input
                type="checkbox"
                checked={serveLocal}
                onChange={(e) => setServeLocal(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-edge-strong accent-primary cursor-pointer"
              />
              <span>{t("detail.agent.optServe")}</span>
            </label>
          )}
        </div>

        <pre
          id={promptId}
          tabIndex={0}
          aria-label={t("detail.agent.promptAria")}
          className="max-h-[42vh] overflow-y-auto rounded-md border border-edge-strong bg-panel-subtle p-4 font-mono text-xs text-ink leading-relaxed whitespace-pre-wrap break-words focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          {prompt}
        </pre>

        <div className="space-y-1.5">
          <button
            type="button"
            autoFocus
            onClick={() => void handleCopy()}
            data-copied={copyState === "copied" ? "" : undefined}
            data-failed={copyState === "failed" ? "" : undefined}
            className="ow-btn-primary w-full inline-flex items-center justify-center gap-2 rounded-md bg-primary px-4 py-3 font-mono text-xs font-bold uppercase tracking-wider text-on-primary hover:bg-primary-hover ow-glow focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-panel transition-colors cursor-pointer"
          >
            {copyState === "copied" ? (
              <Check className="w-4 h-4 shrink-0" aria-hidden="true" />
            ) : (
              <Copy className="w-4 h-4 shrink-0" aria-hidden="true" />
            )}
            <span>
              {copyState === "copied"
                ? t("detail.agent.copied")
                : copyState === "failed"
                  ? t("detail.agent.copyFailed")
                  : t("detail.agent.copyPrompt")}
            </span>
          </button>
          <span className="sr-only" role="status">
            {liveMessage}
          </span>
          <div className="pt-1 text-center font-mono text-[11px] text-ink-faint">
            <a
              href="/guides/beginners"
              className="hover:text-primary hover:underline transition-colors"
            >
              {t("detail.agent.manualGuide")}
            </a>
          </div>
        </div>
      </div>
    </dialog>
  );
}
