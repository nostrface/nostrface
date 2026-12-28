/**
 * /patches — Nostr-Native Weight Patches & QR Micro-Adapters (kind: 2006).
 *
 * - Drag & drop any Version-40 QR code image (PNG/JPG/WebP) or `.safetensors` / `.zlib`
 *   micro-adapter (<= 64 KiB compressed) to decode, inspect tensors/scales/SHA-256
 *   100% locally in the browser, generate a scannable binary QR PNG, and publish
 *   signed kind:2006 events directly to NostrFace relays (no hosting or seeders needed).
 * - Browse & verify community weight patches across all open-weight models.
 */
import { useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import {
  CheckCircle2,
  ChevronDown,
  Download,
  FileCode2,
  QrCode,
  Search,
  ShieldCheck,
  Sparkles,
  Upload,
} from "lucide-react";
import {
  MAX_GLP_PATCH_ZLIB_BYTES,
  MAX_PATCH_ZLIB_BYTES,
  MAX_QR_BINARY_BYTES,
  inspectWeightPatchBytes,
  type ParsedSafetensorsHeader,
  type ParsedWeightPatchEvent,
  type WeightPatchFormat,
} from "@nostrface/core";
import {
  decodeQrImageFile,
  downloadBinaryFile,
  downloadBinaryQrPng,
  fetchAllPatches,
  publishWeightPatch,
  renderBinaryQrToCanvas,
} from "../lib/patches";
import { loadRelays } from "../lib/store";
import { useModelFeed } from "../lib/feed";
import { shouldHideAuthor, useSocialGraph } from "../lib/socialGraph";
import { humanSize, truncHex } from "../lib/format";
import PatchCard from "../components/PatchCard";

interface InspectedDraft {
  sourceName: string;
  sourceKind: "qr-image" | "file";
  safetensorsBytes: Uint8Array;
  zlibBytes: Uint8Array;
  header: ParsedSafetensorsHeader;
  sha256: string;
  zlibSha256: string;
  qrReady: boolean;
}

export default function Patches() {
  const [searchParams] = useSearchParams();
  useSocialGraph();
  const { models: catalogModels } = useModelFeed();

  const [patches, setPatches] = useState<ParsedWeightPatchEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState(searchParams.get("q") ?? "");
  const [formatFilter, setFormatFilter] = useState<"all" | WeightPatchFormat | "qr">("all");

  // Drop-zone & publisher state (collapsed by default for content-first browsing; auto-opens on ?base=)
  const [studioOpen, setStudioOpen] = useState(() => Boolean(searchParams.get("base")));
  const [dragging, setDragging] = useState(false);
  const [decoding, setDecoding] = useState(false);
  const [decodeError, setDecodeError] = useState<string | null>(null);
  const [draft, setDraft] = useState<InspectedDraft | null>(null);

  const [baseModelId, setBaseModelId] = useState(searchParams.get("base") ?? "");
  const [baseInfoHash, setBaseInfoHash] = useState(searchParams.get("x") ?? "");
  const [baseDropdownOpen, setBaseDropdownOpen] = useState(false);
  const [baseHighlightIdx, setBaseHighlightIdx] = useState(0);
  const baseComboRef = useRef<HTMLDivElement | null>(null);
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [publishing, setPublishing] = useState(false);
  const [publishErr, setPublishErr] = useState<string | null>(null);
  const [publishOk, setPublishOk] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const previewQrCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (baseComboRef.current && !baseComboRef.current.contains(e.target as Node)) {
        setBaseDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", onOutside);
    return () => document.removeEventListener("mousedown", onOutside);
  }, []);

  // Deduplicated model list for instant org/repo autocomplete
  const uniqueCatalogModels = useMemo(() => {
    const byId = new Map<
      string,
      { modelId: string; title: string; infoHashHex: string; params?: string; totalSize: number }
    >();
    for (const m of catalogModels) {
      if (m.type !== "model" || !m.modelId) continue;
      const key = m.modelId.toLowerCase();
      if (!byId.has(key)) {
        byId.set(key, {
          modelId: m.modelId,
          title: m.title,
          infoHashHex: m.infoHashHex,
          params: m.params,
          totalSize: m.totalSize,
        });
      }
    }
    return [...byId.values()];
  }, [catalogModels]);

  const baseSuggestions = useMemo(() => {
    const raw = baseModelId.trim().toLowerCase();
    const tokens = raw.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return uniqueCatalogModels.slice(0, 8);
    const scored: { item: (typeof uniqueCatalogModels)[number]; score: number }[] = [];
    for (const item of uniqueCatalogModels) {
      const hay = `${item.modelId} ${item.title} ${item.params ?? ""}`.toLowerCase();
      if (!tokens.every((tok) => hay.includes(tok))) continue;
      const idLow = item.modelId.toLowerCase();
      const score =
        idLow === raw ? 100 : idLow.startsWith(raw) ? 80 : idLow.includes(raw) ? 60 : 40;
      scored.push({ item, score });
    }
    scored.sort((a, b) => b.score - a.score || a.item.modelId.length - b.item.modelId.length);
    return scored.slice(0, 8).map((s) => s.item);
  }, [baseModelId, uniqueCatalogModels]);

  function selectBaseSuggestion(item: (typeof uniqueCatalogModels)[number]) {
    setBaseModelId(item.modelId);
    setBaseInfoHash(item.infoHashHex);
    setBaseDropdownOpen(false);
    setBaseHighlightIdx(0);
  }

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetchAllPatches(loadRelays())
      .then((list) => {
        if (active) setPatches(list);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!draft?.qrReady || !previewQrCanvasRef.current) return;
    try {
      renderBinaryQrToCanvas(previewQrCanvasRef.current, draft.zlibBytes);
    } catch {
      /* ignore */
    }
  }, [draft]);

  async function processFile(file: File) {
    setDecoding(true);
    setDecodeError(null);
    setPublishOk(null);
    setPublishErr(null);
    try {
      const isImage =
        file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name);
      const rawBytes = isImage
        ? await decodeQrImageFile(file)
        : new Uint8Array(await file.arrayBuffer());
      const inspected = await inspectWeightPatchBytes(rawBytes);

      const nextDraft: InspectedDraft = {
        sourceName: file.name,
        sourceKind: isImage ? "qr-image" : "file",
        ...inspected,
      };
      setDraft(nextDraft);

      // Auto-populate base model, title, and summary from Weightless GLP GGUF metadata when present
      const glp = inspected.header.glp;
      if (glp?.baseModel && !baseModelId.trim()) {
        setBaseModelId(glp.baseModel);
        const match = uniqueCatalogModels.find(
          (m) => m.modelId.toLowerCase() === glp.baseModel!.toLowerCase(),
        );
        if (match && !baseInfoHash.trim()) setBaseInfoHash(match.infoHashHex);
      }
      if (!title.trim()) {
        if (glp?.name) {
          setTitle(glp.name);
        } else {
          const firstLayer = inspected.header.layers[0] ?? "weight";
          setTitle(`${inspected.header.format.toUpperCase()} patch (${firstLayer})`);
        }
      }
      if (glp?.description && !summary.trim()) {
        setSummary(glp.description.slice(0, 500));
      }
    } catch (err) {
      setDraft(null);
      setDecodeError(err instanceof Error ? err.message : String(err));
    } finally {
      setDecoding(false);
    }
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    const f = e.dataTransfer.files?.[0];
    if (f) void processFile(f);
  }

  async function handlePublish(e: FormEvent) {
    e.preventDefault();
    if (!draft) return;
    setPublishing(true);
    setPublishErr(null);
    setPublishOk(null);
    try {
      const res = await publishWeightPatch(
        {
          title: title.trim() || `${baseModelId.trim()} ${draft.header.format} patch`,
          baseModelId: baseModelId.trim(),
          baseInfoHashHex: baseInfoHash.trim() || undefined,
          summary: summary.trim() || undefined,
          zlibBytes: draft.zlibBytes,
        },
        loadRelays(),
      );
      setPatches((prev) => [res.parsed, ...prev.filter((p) => p.id !== res.parsed.id)]);
      setPublishOk(`Published signed kind:2006 (${truncHex(res.event.id, 10, 6)}) to ${res.acceptedRelays} relay(s).`);
    } catch (err) {
      setPublishErr(err instanceof Error ? err.message : String(err));
    } finally {
      setPublishing(false);
    }
  }

  const unhiddenPatches = useMemo(
    () => patches.filter((p) => !shouldHideAuthor(p.pubkey)),
    [patches],
  );

  const formatCounts = useMemo(() => {
    const counts = {
      all: unhiddenPatches.length,
      "glp-gguf": 0,
      qr: 0,
      "rank1-q4": 0,
      lora: 0,
      steering: 0,
    };
    for (const p of unhiddenPatches) {
      if (p.qrReady) counts.qr += 1;
      if (p.format in counts) {
        counts[p.format as keyof typeof counts] += 1;
      }
    }
    return counts;
  }, [unhiddenPatches]);

  const visiblePatches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return unhiddenPatches.filter((p) => {
      if (formatFilter === "qr" && !p.qrReady) return false;
      if (formatFilter !== "all" && formatFilter !== "qr" && p.format !== formatFilter) return false;
      if (!q) return true;
      return (
        p.title.toLowerCase().includes(q) ||
        p.baseModelId.toLowerCase().includes(q) ||
        p.layers.some((l) => l.toLowerCase().includes(q)) ||
        (p.summary ?? "").toLowerCase().includes(q) ||
        p.sha256.includes(q)
      );
    });
  }, [unhiddenPatches, query, formatFilter]);

  return (
    <main className="mx-auto max-w-6xl px-4 py-7 space-y-6">
      {/* Header */}
      <section className="space-y-2">
        <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-widest text-primary">
          <QrCode className="w-3.5 h-3.5" aria-hidden="true" />
          <span>kind:2006 · Inline Nostr Weight Patches</span>
        </div>
        <h1 className="font-display text-2xl sm:text-3xl font-bold text-ink">
          Weight Patches &amp; QR Micro-Adapters
        </h1>
        <p className="font-mono text-xs text-ink-dim max-w-3xl leading-relaxed">
          Compact safetensors deltas (≤ {humanSize(MAX_PATCH_ZLIB_BYTES)} zlib) and{" "}
          <strong className="text-ink">Weightless GLP GGUF v3 steering vectors</strong> (≤{" "}
          {humanSize(MAX_GLP_PATCH_ZLIB_BYTES)} zlib, 0 B extra weight RAM, dual-model serving)
          stored directly inside signed Nostr events. Patches ≤{" "}
          {MAX_QR_BINARY_BYTES.toLocaleString()} B fit inside a single scannable Version-40 binary
          QR code with zero hosting or seeders required.
        </p>
      </section>

      {/* Compact Comparison Strip: Re-download Uncensored Fork vs Weightless GLP Patch */}
      <section
        aria-label="Weightless GLP Patch vs Full Uncensored Checkpoint"
        className="grid grid-cols-1 md:grid-cols-2 gap-3 font-mono"
      >
        <div className="rounded-lg border border-danger/30 bg-danger-tint/20 px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
          <div className="space-y-0.5">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-danger">
              ✕ Re-download Uncensored Fork
            </div>
            <div className="text-xs text-ink-dim">
              DeepSeek-V4.1-Flash full repacked checkpoint
            </div>
          </div>
          <div className="flex items-center gap-3 text-[11px] tabular-nums">
            <span className="font-bold text-danger">475 GiB</span>
            <span className="text-ink-faint">·</span>
            <span className="text-ink-dim">+475 GiB disk</span>
            <span className="text-ink-faint">·</span>
            <span className="text-ink-dim">2× VRAM</span>
          </div>
        </div>

        <div className="rounded-lg border border-ok/40 bg-ok-tint/25 px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
          <div className="space-y-0.5">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-ok">
              ✓ NostrFace Weightless GLP Patch · 826,000× Smaller
            </div>
            <div className="text-xs text-ink-dim">
              Signed kind:2006 vector · untouched base weights
            </div>
          </div>
          <div className="flex items-center gap-3 text-[11px] tabular-nums">
            <span className="font-bold text-ok">603 KiB</span>
            <span className="text-ink-faint">·</span>
            <span className="text-ink">0 B extra RAM</span>
            <span className="text-ink-faint">·</span>
            <span className="text-ink">1× VRAM dual-model</span>
          </div>
        </div>
      </section>

      {/* Safety, Verification & Open-Source Disclosure (native <details>) */}
      <details className="group rounded-lg border border-edge bg-panel-subtle/60 overflow-hidden">
        <summary className="flex items-center justify-between gap-3 px-4 py-2.5 cursor-pointer list-none select-none hover:bg-panel-subtle transition-colors [&::-webkit-details-marker]:hidden font-mono text-[11px]">
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <ShieldCheck className="w-3.5 h-3.5 text-ok shrink-0" aria-hidden="true" />
            <span className="font-semibold text-ink">Are patches safe to use?</span>
            <span className="text-ink-dim">
              Zero code execution (pure F32/Q4 tensors · no pickle/Python) · 4-layer local crypto check · 100% open source
            </span>
          </div>
          <span className="inline-flex items-center gap-1 text-primary shrink-0">
            <span>How to verify</span>
            <ChevronDown
              className="w-3.5 h-3.5 transition-transform group-open:rotate-180"
              aria-hidden="true"
            />
          </span>
        </summary>
        <div className="px-4 pb-3.5 pt-2.5 border-t border-edge/70 grid grid-cols-1 md:grid-cols-3 gap-3 font-mono text-[11px] text-ink-dim leading-relaxed">
          <div className="space-y-1">
            <div className="font-semibold text-ink">1. Pure Data, Zero Code Execution</div>
            <p>
              Weightless GLP patches are raw GGUF v3 <code className="text-primary">F32</code> unit
              vectors (and safetensors deltas are raw tensor bytes). No pickle, no Python, no{" "}
              <code className="text-ink">trust_remote_code</code> — base model weights remain 100%
              untouched.
            </p>
          </div>
          <div className="space-y-1">
            <div className="font-semibold text-ink">2. 4-Layer Local Verification</div>
            <p>
              Click <strong className="text-ink">Verify &amp; Inspect</strong> on any card or run{" "}
              <code className="text-primary">nf patch inspect &lt;event-id&gt;</code> to check
              Schnorr signature, file &amp; zlib SHA-256, inner{" "}
              <code className="text-ink">glp.content_sha256</code>, tensor shapes, finite values,
              and unit norms locally.
            </p>
          </div>
          <div className="space-y-1">
            <div className="font-semibold text-ink">3. 100% Open Source &amp; Reversible</div>
            <p>
              Vectors are permissively licensed (Apache-2.0 / MIT) using the open{" "}
              <a
                href="https://github.com/msuiche/weightless"
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary hover:underline"
              >
                Weightless GLP spec
              </a>
              , and all NostrFace verifiers &amp; CLIs are open source at{" "}
              <a
                href="https://github.com/nostrface"
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary hover:underline"
              >
                github.com/nostrface
              </a>
              . A/B test stock vs steered live with{" "}
              <code className="text-ink">--glp-dual-model</code>.
            </p>
          </div>
        </div>
      </details>

      {/* Collapsible QR / Safetensors / GLP GGUF Inspector & Publisher (native <details>) */}
      <details
        open={studioOpen}
        onToggle={(e) => setStudioOpen(e.currentTarget.open)}
        className="group rounded-lg border border-edge-strong bg-panel overflow-hidden"
      >
        <summary className="flex items-center justify-between gap-3 px-4 py-3 cursor-pointer list-none select-none hover:bg-panel-subtle/70 transition-colors [&::-webkit-details-marker]:hidden">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="inline-flex items-center justify-center rounded border border-primary/40 bg-primary-tint p-1 text-primary shrink-0">
              <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <span className="font-display text-sm font-bold text-ink">
                Publish or Inspect a Patch
              </span>
              <span className="hidden sm:inline font-mono text-[11px] text-ink-faint ml-2.5">
                Drop a Weightless GLP .gguf, .safetensors / .zlib, or Version-40 QR · 100% local decode
              </span>
            </div>
          </div>
          <span className="inline-flex items-center gap-1 font-mono text-[11px] text-primary shrink-0">
            <span>{studioOpen ? "Hide Studio" : "Open Studio"}</span>
            <ChevronDown
              className="w-3.5 h-3.5 transition-transform group-open:rotate-180"
              aria-hidden="true"
            />
          </span>
        </summary>

        <div className="px-5 pb-5 pt-2 border-t border-edge space-y-5">

        {/* Dropzone */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          onClick={() => fileInputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") fileInputRef.current?.click();
          }}
          className={`rounded-md border-2 border-dashed p-6 text-center transition-colors cursor-pointer ${
            dragging
              ? "border-primary bg-primary-tint/50"
              : "border-edge-strong bg-panel-subtle/70 hover:border-primary/70"
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".safetensors,.gguf,.zlib,.bin,image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void processFile(f);
            }}
          />
          <div className="flex flex-col items-center gap-2">
            <div className="flex items-center gap-2 text-primary">
              <QrCode className="w-6 h-6" aria-hidden="true" />
              <FileCode2 className="w-6 h-6" aria-hidden="true" />
            </div>
            <p className="font-mono text-xs font-semibold text-ink">
              {decoding
                ? "Decoding QR / decompressing & verifying tensors…"
                : "Drop a Weightless GLP .gguf vector, .safetensors / .zlib patch, or Version-40 QR image here"}
            </p>
            <p className="font-mono text-[11px] text-ink-faint">
              Inspects tensors, unit norms, hook points &amp; SHA-256 locally — then download,
              generate QR, or publish signed kind:2006 to Nostr relays.
            </p>
          </div>
        </div>

        {decodeError && (
          <div className="rounded border border-danger/40 bg-danger-tint/40 px-3 py-2 font-mono text-xs text-danger">
            {decodeError}
          </div>
        )}

        {/* Inspected Draft Panel */}
        {draft && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 pt-2 border-t border-edge">
            {/* Left 2 cols: Tensor details + Publish form */}
            <div className="lg:col-span-2 space-y-4">
              <div className="rounded border border-ok/35 bg-ok-tint/30 p-3 space-y-2 font-mono text-xs">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-ok">
                    <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                    Decoded{" "}
                    {draft.sourceKind === "qr-image"
                      ? "QR Image"
                      : draft.header.format === "glp-gguf"
                        ? "Weightless GLP GGUF v3"
                        : "Safetensors"}
                    : {draft.sourceName}
                  </span>
                  <span className="text-[11px] text-ink-dim tabular-nums">
                    {draft.zlibBytes.byteLength.toLocaleString()} B zlib ·{" "}
                    {draft.safetensorsBytes.byteLength.toLocaleString()} B raw
                  </span>
                </div>
                <div className="flex items-center gap-2 flex-wrap text-[11px]">
                  <span className="rounded border border-primary/40 bg-primary-tint px-1.5 py-0.5 text-primary font-semibold uppercase">
                    {draft.header.format}
                  </span>
                  {draft.qrReady && (
                    <span className="rounded border border-ok/40 bg-ok-tint px-1.5 py-0.5 text-ok font-semibold">
                      SINGLE-QR READY ({draft.zlibBytes.byteLength} / {MAX_QR_BINARY_BYTES} B)
                    </span>
                  )}
                  <span className="text-ink-faint break-all">sha256:{draft.sha256.slice(0, 16)}…</span>
                </div>
                {draft.header.glp && (
                  <div className="rounded border border-edge bg-panel px-2.5 py-1.5 text-[11px] flex items-center justify-between gap-2 flex-wrap">
                    <code className="text-ink font-semibold">
                      GLP v{draft.header.glp.specVersion} · {draft.header.glp.hookPoint ?? draft.header.glp.mode}
                    </code>
                    <span className="text-ok tabular-nums">
                      {draft.header.glp.layerRange} · H={draft.header.glp.hiddenSize}
                      {draft.header.glp.alphaDefault !== undefined
                        ? ` · α=${draft.header.glp.alphaDefault}`
                        : ""}
                    </span>
                  </div>
                )}
                {draft.header.rank1Layers.map((r1) => (
                  <div
                    key={r1.layer}
                    className="rounded border border-edge bg-panel px-2.5 py-1.5 text-[11px] flex items-center justify-between gap-2 flex-wrap"
                  >
                    <code className="text-ink font-semibold">{r1.layer}</code>
                    <span className="text-ink-dim tabular-nums">
                      [{r1.outDim} × {r1.inDim}] Q4
                      {r1.scales ? ` · scales=[${r1.scales.map((s) => s.toFixed(4)).join(", ")}]` : ""}
                    </span>
                  </div>
                ))}
                <div className="flex items-center gap-2 pt-1 flex-wrap">
                  <button
                    type="button"
                    onClick={() =>
                      downloadBinaryFile(
                        draft.safetensorsBytes,
                        `${draft.sha256.slice(0, 12)}.${draft.header.format === "glp-gguf" ? "gguf" : "safetensors"}`,
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel px-2.5 py-1 text-[11px] font-semibold text-ink hover:border-primary hover:text-primary cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    Download .{draft.header.format === "glp-gguf" ? "gguf" : "safetensors"}
                  </button>
                  {draft.qrReady && (
                    <button
                      type="button"
                      onClick={() =>
                        downloadBinaryQrPng(
                          draft.zlibBytes,
                          `${draft.sha256.slice(0, 12)}-qr-v40.png`,
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded border border-primary/45 bg-primary-tint px-2.5 py-1 text-[11px] font-semibold text-primary hover:bg-primary/20 cursor-pointer"
                    >
                      <QrCode className="w-3.5 h-3.5" aria-hidden="true" />
                      Download QR PNG
                    </button>
                  )}
                </div>
              </div>

              {/* Publish to Nostr form */}
              <form onSubmit={handlePublish} className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div ref={baseComboRef} className="relative space-y-1 font-mono text-[11px]">
                    <label htmlFor="patch-base-model" className="block text-ink-dim uppercase">
                      Base Model (org/repo) *
                    </label>
                    <input
                      id="patch-base-model"
                      type="text"
                      required
                      autoComplete="off"
                      role="combobox"
                      aria-expanded={baseDropdownOpen && baseSuggestions.length > 0}
                      aria-controls="patch-base-listbox"
                      value={baseModelId}
                      onFocus={() => setBaseDropdownOpen(true)}
                      onChange={(e) => {
                        setBaseModelId(e.target.value);
                        setBaseDropdownOpen(true);
                        setBaseHighlightIdx(0);
                      }}
                      onKeyDown={(e) => {
                        if (!baseDropdownOpen || baseSuggestions.length === 0) return;
                        if (e.key === "ArrowDown") {
                          e.preventDefault();
                          setBaseHighlightIdx((i) => (i + 1) % baseSuggestions.length);
                        } else if (e.key === "ArrowUp") {
                          e.preventDefault();
                          setBaseHighlightIdx((i) => (i - 1 + baseSuggestions.length) % baseSuggestions.length);
                        } else if (e.key === "Enter" && baseSuggestions[baseHighlightIdx]) {
                          e.preventDefault();
                          selectBaseSuggestion(baseSuggestions[baseHighlightIdx]);
                        } else if (e.key === "Escape") {
                          setBaseDropdownOpen(false);
                        }
                      }}
                      placeholder="Search catalog (e.g. NemoChonk, Qwen3.8, Kimi)…"
                      className="w-full rounded border border-edge-strong bg-panel-subtle px-2.5 py-1.5 text-xs text-ink focus:border-primary focus:outline-none"
                    />
                    {baseDropdownOpen && baseSuggestions.length > 0 && (
                      <ul
                        id="patch-base-listbox"
                        role="listbox"
                        className="absolute left-0 right-0 top-full z-40 mt-1 max-h-60 overflow-y-auto rounded border border-edge-strong bg-panel shadow-xl divide-y divide-edge/50"
                      >
                        {baseSuggestions.map((item, idx) => (
                          <li key={item.modelId} role="option" aria-selected={idx === baseHighlightIdx}>
                            <button
                              type="button"
                              onMouseDown={(e) => {
                                e.preventDefault();
                                selectBaseSuggestion(item);
                              }}
                              onMouseEnter={() => setBaseHighlightIdx(idx)}
                              className={`w-full px-2.5 py-1.5 text-left transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                                idx === baseHighlightIdx
                                  ? "bg-primary-tint text-primary"
                                  : "text-ink hover:bg-panel-subtle"
                              }`}
                            >
                              <span className="truncate font-semibold">{item.modelId}</span>
                              <span className="shrink-0 text-[10px] text-ink-faint tabular-nums">
                                {[item.params, item.totalSize > 0 ? humanSize(item.totalSize) : null]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <label className="block space-y-1 font-mono text-[11px]">
                    <span className="text-ink-dim uppercase">Patch Title *</span>
                    <input
                      type="text"
                      required
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="Layer 42 Rank-1 Q4 Adapter"
                      className="w-full rounded border border-edge-strong bg-panel-subtle px-2.5 py-1.5 text-xs text-ink focus:border-primary focus:outline-none"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="block space-y-1 font-mono text-[11px]">
                    <span className="text-ink-dim uppercase">Summary (optional)</span>
                    <input
                      type="text"
                      value={summary}
                      onChange={(e) => setSummary(e.target.value)}
                      placeholder="What does this weight delta tune or modify?"
                      className="w-full rounded border border-edge-strong bg-panel-subtle px-2.5 py-1.5 text-xs text-ink focus:border-primary focus:outline-none"
                    />
                  </label>
                  <label className="block space-y-1 font-mono text-[11px]">
                    <span className="text-ink-dim uppercase">Base InfoHash (optional)</span>
                    <input
                      type="text"
                      value={baseInfoHash}
                      onChange={(e) => setBaseInfoHash(e.target.value)}
                      placeholder="40-char v1 or 64-char v2 hex"
                      className="w-full rounded border border-edge-strong bg-panel-subtle px-2.5 py-1.5 text-xs text-ink focus:border-primary focus:outline-none"
                    />
                  </label>
                </div>

                <div className="flex items-center gap-3 flex-wrap">
                  <button
                    type="submit"
                    disabled={publishing || !baseModelId.trim() || !title.trim()}
                    className="ow-btn-primary inline-flex items-center gap-1.5 rounded bg-primary px-4 py-2 font-mono text-xs font-semibold uppercase tracking-wider text-on-primary hover:bg-primary-hover disabled:opacity-50 cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                    {publishing ? "Signing & Publishing…" : "Publish Signed kind:2006"}
                  </button>
                  {publishOk && (
                    <span className="inline-flex items-center gap-1 font-mono text-xs text-ok">
                      <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                      {publishOk}
                    </span>
                  )}
                  {publishErr && <span className="font-mono text-xs text-danger">{publishErr}</span>}
                </div>
              </form>
            </div>

            {/* Right col: Live Version-40 binary QR preview */}
            <div className="flex flex-col items-center justify-center rounded border border-edge bg-panel-subtle p-4 space-y-2">
              {draft.qrReady ? (
                <>
                  <div className="rounded bg-white p-2.5 border border-edge">
                    <canvas
                      ref={previewQrCanvasRef}
                      className="w-48 h-48 sm:w-56 sm:h-56"
                      style={{ imageRendering: "pixelated" }}
                    />
                  </div>
                  <span className="font-mono text-[10px] text-ink-faint text-center">
                    Scannable binary QR · {draft.zlibBytes.byteLength.toLocaleString()} B zlib
                  </span>
                </>
              ) : (
                <div className="text-center font-mono text-xs text-ink-faint space-y-1 p-4">
                  <QrCode className="w-8 h-8 mx-auto opacity-40" aria-hidden="true" />
                  <p>
                    {humanSize(draft.zlibBytes.byteLength)} zlib exceeds single-QR limit (2,953 B),
                    but still publishes directly inline in a Nostr kind:2006 event!
                  </p>
                </div>
              )}
            </div>
          </div>
        )}
        </div>
      </details>

      {/* Community Patches Feed */}
      <section className="space-y-4">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="relative flex-1 min-w-[220px] max-w-md">
            <Search
              className="w-3.5 h-3.5 text-ink-faint absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter patches by model, layer, or SHA-256…"
              className="w-full rounded border border-edge-strong bg-panel pl-8 pr-3 py-1.5 font-mono text-xs text-ink placeholder:text-ink-faint focus:border-primary focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-1.5 flex-wrap font-mono text-[11px]">
            {(
              [
                ["all", "All"],
                ["glp-gguf", "GLP GGUF"],
                ["qr", "QR-Ready"],
                ["rank1-q4", "Rank-1 Q4"],
                ["lora", "LoRA"],
                ["steering", "Steering"],
              ] as const
            ).map(([id, label]) => {
              const count = formatCounts[id];
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setFormatFilter(id)}
                  className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 transition-colors cursor-pointer ${
                    formatFilter === id
                      ? "border-primary bg-primary-tint text-primary font-semibold"
                      : "border-edge bg-panel text-ink-dim hover:border-edge-strong hover:text-ink"
                  }`}
                >
                  <span>{label}</span>
                  <span
                    className={`tabular-nums text-[10px] ${
                      formatFilter === id ? "text-primary/80" : "text-ink-faint"
                    }`}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {loading ? (
          <div className="rounded border border-edge bg-panel p-8 text-center font-mono text-xs text-ink-faint">
            Loading signed kind:2006 patches from Nostr relays…
          </div>
        ) : visiblePatches.length === 0 ? (
          <div className="rounded border border-edge bg-panel p-8 text-center space-y-2">
            <p className="font-mono text-xs text-ink-dim">
              No matching weight patches indexed yet.
            </p>
            <p className="font-mono text-[11px] text-ink-faint">
              Open Patch Studio above to drop a GLP .gguf or .safetensors micro-adapter — or run{" "}
              <code className="text-primary">nf patch publish vector.gguf --base org/model</code>.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
            {visiblePatches.map((patch) => (
              <PatchCard key={patch.id} patch={patch} />
            ))}
          </div>
        )}
      </section>
    </main>
  );
}
