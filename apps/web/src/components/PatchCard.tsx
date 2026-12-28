/**
 * PatchCard — displays a verified kind:2006 Nostr Weight Patch / QR Micro-Adapter
 * with live SHA-256 tensor inspection, scannable Version-40 binary QR modal,
 * direct .safetensors download, and copyable `nf patch apply` CLI command.
 */
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  QrCode,
  ShieldCheck,
  Sparkles,
  Terminal,
  X,
} from "lucide-react";
import {
  base64ToBytes,
  decodeAndVerifyWeightPatch,
  type ParsedSafetensorsHeader,
  type ParsedWeightPatchEvent,
} from "@nostrface/core";
import {
  downloadBinaryFile,
  downloadBinaryQrPng,
  ensurePatchPayload,
  renderBinaryQrToCanvas,
} from "../lib/patches";
import { loadRelays } from "../lib/store";
import { coolName } from "../lib/coolName";
import { humanSize, relativeTime, toNpub, truncHex } from "../lib/format";
import { getSocialRelation } from "../lib/socialGraph";
import SocialDistanceBadge from "./SocialDistanceBadge";
import UserAvatar from "./UserAvatar";

interface PatchCardProps {
  patch: ParsedWeightPatchEvent;
  /** Hide base model link when already rendered inside that model's detail page. */
  compactBase?: boolean;
}

const FORMAT_LABELS: Record<ParsedWeightPatchEvent["format"], string> = {
  "rank1-q4": "RANK-1 Q4",
  lora: "MICRO-LORA",
  steering: "STEERING",
  "glp-gguf": "GLP GGUF",
  safetensors: "SAFETENSORS",
};

export default function PatchCard({ patch, compactBase = false }: PatchCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [inspectErr, setInspectErr] = useState<string | null>(null);
  const [verifiedHeader, setVerifiedHeader] = useState<ParsedSafetensorsHeader | null>(null);
  const [verifiedRaw, setVerifiedRaw] = useState<Uint8Array | null>(null);
  const [qrOpen, setQrOpen] = useState(false);
  const [qrInfo, setQrInfo] = useState<{ version: number; size: number } | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const qrCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const npub = toNpub(patch.pubkey);
  const rel = getSocialRelation(patch.pubkey);
  const isGlp = patch.format === "glp-gguf";
  const fileSlug =
    patch.title.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-|-$/g, "") ||
    patch.id.slice(0, 12);
  const fileExt = isGlp ? "gguf" : "safetensors";
  const glpAlpha = verifiedHeader?.glp?.alphaDefault ?? patch.glpAlpha ?? 1;
  const applyCmd = isGlp
    ? `nf patch export ${patch.id} --out ${fileSlug}.gguf`
    : `nf patch apply ${patch.id} --model ./${patch.baseModelId.split("/").pop() ?? "model"}`;
  const ds41Cmd = `ds41-serve ... --glp ${fileSlug}.gguf --glp-alpha ${glpAlpha} --glp-dual-model`;

  useEffect(() => {
    if (!qrOpen || !qrCanvasRef.current || !patch.qrReady) return;
    try {
      const zlibBytes = base64ToBytes(patch.payloadBase64);
      const info = renderBinaryQrToCanvas(qrCanvasRef.current, zlibBytes);
      setQrInfo(info);
    } catch {
      setQrInfo(null);
    }
  }, [qrOpen, patch.payloadBase64, patch.qrReady]);

  async function ensureVerified(): Promise<{ raw: Uint8Array; header: ParsedSafetensorsHeader } | null> {
    if (verifiedRaw && verifiedHeader) return { raw: verifiedRaw, header: verifiedHeader };
    setInspecting(true);
    setInspectErr(null);
    try {
      const fullPatch = await ensurePatchPayload(patch, loadRelays());
      const res = await decodeAndVerifyWeightPatch(fullPatch);
      setVerifiedHeader(res.header);
      setVerifiedRaw(res.safetensorsBytes);
      return { raw: res.safetensorsBytes, header: res.header };
    } catch (err) {
      setInspectErr(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      setInspecting(false);
    }
  }

  async function toggleInspect() {
    if (!expanded) {
      setExpanded(true);
      await ensureVerified();
    } else {
      setExpanded(false);
    }
  }

  async function handleDownloadRaw() {
    const res = await ensureVerified();
    if (!res) return;
    downloadBinaryFile(res.raw, `${fileSlug}.${fileExt}`);
  }

  function handleDownloadQrPng() {
    const zlibBytes = base64ToBytes(patch.payloadBase64);
    const slug = patch.title.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-|-$/g, "") || patch.id.slice(0, 12);
    downloadBinaryQrPng(zlibBytes, `${slug}-qr-v40.png`);
  }

  async function copyApplyCmd() {
    try {
      await navigator.clipboard.writeText(applyCmd);
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 1800);
    } catch {
      /* clipboard unavailable */
    }
  }

  const baseLink = patch.baseInfoHashHex
    ? `/model/${patch.baseInfoHashHex}`
    : `/search?q=${encodeURIComponent(patch.baseModelId)}`;

  return (
    <article className="flex flex-col h-full rounded-lg border border-edge bg-panel p-4 gap-3 hover:border-edge-strong transition-colors">
      {/* Header region */}
      <header className="space-y-1.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="inline-flex items-center gap-1 rounded border border-primary/40 bg-primary-tint px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-primary">
              <Sparkles className="w-2.5 h-2.5" aria-hidden="true" />
              {FORMAT_LABELS[patch.format]}
              {isGlp && patch.glpVersion ? ` v${patch.glpVersion}` : ""}
            </span>
            {isGlp && (
              <span className="inline-flex items-center gap-1 rounded border border-ok/40 bg-ok-tint px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-ok">
                0 B RAM · DUAL-MODEL
              </span>
            )}
            {patch.qrReady && (
              <span className="inline-flex items-center gap-1 rounded border border-ok/40 bg-ok-tint px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-ok">
                <QrCode className="w-2.5 h-2.5" aria-hidden="true" />
                QR-READY
              </span>
            )}
          </div>
          <span className="font-mono text-[11px] text-ink-faint tabular-nums">
            {humanSize(patch.zlibSize)} zlib
            {patch.rawSize > 0 ? ` · ${humanSize(patch.rawSize)} raw` : ""}
          </span>
        </div>

        <h3 className="font-display text-base font-bold text-ink leading-snug break-words">
          {patch.title}
        </h3>

        <div className="flex items-center justify-between gap-2 flex-wrap font-mono text-[11px] text-ink-dim">
          {!compactBase ? (
            <span className="min-w-0 truncate">
              Base:{" "}
              <Link to={baseLink} className="text-primary hover:underline">
                {patch.baseModelId}
              </Link>
            </span>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-1.5 shrink-0">
            <Link to={`/p/${npub}`} className="inline-flex items-center gap-1 hover:text-primary">
              <UserAvatar pubkey={patch.pubkey} size={18} />
              <span>{coolName(patch.pubkey)}</span>
            </Link>
            <SocialDistanceBadge relation={rel} />
            <span className="text-ink-faint">· {relativeTime(patch.createdAt)}</span>
          </div>
        </div>
      </header>

      {/* Content region */}
      <div className="space-y-2.5 flex-1">
        {patch.summary && (
          <p
            className={`font-mono text-xs text-ink-dim leading-relaxed ${
              expanded ? "" : "line-clamp-2"
            }`}
            title={expanded ? undefined : patch.summary}
          >
            {patch.summary}
          </p>
        )}

        {/* Target layers / GLP metadata & SHA-256 */}
        <div className="flex items-center gap-1.5 flex-wrap font-mono text-[11px]">
          {isGlp && (
            <>
              {patch.glpHook && (
                <code className="rounded border border-primary/30 bg-primary-tint/50 px-1.5 py-0.5 text-[10px] text-primary">
                  {patch.glpHook}
                </code>
              )}
              {patch.glpLayers && (
                <code className="rounded border border-edge bg-panel-subtle px-1.5 py-0.5 text-[10px] text-ink">
                  {patch.glpLayers}
                </code>
              )}
              {patch.glpHidden && (
                <code className="rounded border border-edge bg-panel-subtle px-1.5 py-0.5 text-[10px] text-ink-dim">
                  H={patch.glpHidden}
                </code>
              )}
              {patch.glpAlpha !== undefined && (
                <code className="rounded border border-edge bg-panel-subtle px-1.5 py-0.5 text-[10px] text-ink-dim">
                  α={patch.glpAlpha}
                </code>
              )}
            </>
          )}
          {!isGlp &&
            patch.layers.slice(0, 4).map((layer) => (
              <code
                key={layer}
                className="rounded border border-edge bg-panel-subtle px-1.5 py-0.5 text-[10px] text-ink-dim"
              >
                {layer}
              </code>
            ))}
          {!isGlp && patch.layers.length > 4 && (
            <span className="text-[10px] text-ink-faint">+{patch.layers.length - 4} more</span>
          )}
          <span className="ml-auto text-[10px] text-ink-faint tabular-nums" title={`SHA-256: ${patch.sha256}`}>
            sha256:{truncHex(patch.sha256, 8, 4)}
          </span>
        </div>
      </div>

      {/* Footer action bar */}
      <footer className="mt-auto flex items-center gap-2 flex-wrap pt-2.5 border-t border-edge/60">
        <button
          type="button"
          onClick={toggleInspect}
          className="inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel-subtle px-2.5 py-1 font-mono text-[11px] font-semibold text-ink hover:border-primary hover:text-primary transition-colors cursor-pointer"
        >
          <ShieldCheck className="w-3.5 h-3.5 text-ok" aria-hidden="true" />
          <span>{expanded ? "Hide Tensors" : "Verify & Inspect"}</span>
          {expanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
        </button>

        {patch.qrReady && (
          <button
            type="button"
            onClick={() => setQrOpen(true)}
            className="inline-flex items-center gap-1.5 rounded border border-primary/45 bg-primary-tint px-2.5 py-1 font-mono text-[11px] font-semibold text-primary hover:bg-primary/20 transition-colors cursor-pointer"
          >
            <QrCode className="w-3.5 h-3.5" aria-hidden="true" />
            <span>QR Code</span>
          </button>
        )}

        <button
          type="button"
          onClick={handleDownloadRaw}
          className="inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel-subtle px-2.5 py-1 font-mono text-[11px] font-semibold text-ink-dim hover:border-primary hover:text-primary transition-colors cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" aria-hidden="true" />
          <span>.{fileExt}</span>
        </button>

        <button
          type="button"
          onClick={copyApplyCmd}
          className="inline-flex items-center gap-1.5 rounded border border-edge bg-panel-subtle px-2.5 py-1 font-mono text-[11px] text-ink-dim hover:border-primary hover:text-primary transition-colors cursor-pointer ml-auto"
          title={applyCmd}
        >
          {copiedCmd ? (
            <Check className="w-3.5 h-3.5 text-ok" aria-hidden="true" />
          ) : (
            <Terminal className="w-3.5 h-3.5" aria-hidden="true" />
          )}
          <span>
            {copiedCmd
              ? isGlp
                ? "Copied nf patch export"
                : "Copied nf patch apply"
              : isGlp
                ? "Copy CLI export"
                : "Copy CLI apply"}
          </span>
          {!copiedCmd && <Copy className="w-3 h-3 opacity-60" aria-hidden="true" />}
        </button>
      </footer>

      {/* Expanded tensor verification drawer */}
      {expanded && (
        <div className="rounded border border-edge bg-panel-subtle p-3 space-y-2.5 font-mono text-[11px]">
          {inspecting && <p className="text-ink-faint">Decompressing & verifying SHA-256…</p>}
          {inspectErr && <p className="text-danger">Verification failed: {inspectErr}</p>}
          {verifiedHeader && (
            <>
              <div className="flex items-center justify-between gap-2 flex-wrap text-[10px]">
                <span className="inline-flex items-center gap-1 font-semibold text-ok">
                  <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                  Signature + SHA-256 Verified ({verifiedHeader.tensors.length} tensors)
                </span>
                <span className="text-ink-faint break-all">event:{truncHex(patch.id, 10, 6)}</span>
              </div>

              {verifiedHeader.glp && (
                <div className="rounded border border-ok/35 bg-ok-tint/30 p-2.5 space-y-1.5 text-[10px]">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="font-semibold text-ink">
                      Weightless GLP v{verifiedHeader.glp.specVersion} ({verifiedHeader.glp.mode})
                      {verifiedHeader.glp.hookPoint ? ` · ${verifiedHeader.glp.hookPoint}` : ""}
                    </span>
                    <span className="text-ok font-semibold tabular-nums">
                      {verifiedHeader.glp.layerRange} · H={verifiedHeader.glp.hiddenSize}
                      {verifiedHeader.glp.alphaDefault !== undefined
                        ? ` · α=${verifiedHeader.glp.alphaDefault}`
                        : ""}
                    </span>
                  </div>
                  <div className="text-ink-dim">
                    0 B extra weight RAM · serve stock + steered simultaneously via{" "}
                    <code className="text-primary break-all">{ds41Cmd}</code>
                  </div>
                  {verifiedHeader.glp.computedContentSha256 && (
                    <div className="text-ink-faint break-all">
                      glp.content_sha256 verified: {verifiedHeader.glp.computedContentSha256}
                    </div>
                  )}
                </div>
              )}

              {verifiedHeader.rank1Layers.length > 0 && (
                <div className="space-y-1">
                  {verifiedHeader.rank1Layers.map((r1) => (
                    <div
                      key={r1.layer}
                      className="rounded border border-ok/30 bg-ok-tint/40 px-2.5 py-1.5 flex items-center justify-between gap-2 flex-wrap"
                    >
                      <span className="font-semibold text-ink">{r1.layer}</span>
                      <span className="text-ink-dim tabular-nums">
                        rank-1 Q4 [{r1.outDim} × {r1.inDim}]
                        {r1.scales ? ` · α=${r1.scales[2].toFixed(4)}` : ""}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-[10px]">
                  <thead>
                    <tr className="border-b border-edge text-ink-faint uppercase">
                      <th className="py-1 pr-3">Tensor</th>
                      <th className="py-1 pr-3">DType</th>
                      <th className="py-1 pr-3">Shape</th>
                      <th className="py-1 text-right">Bytes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {verifiedHeader.tensors.map((tensor) => (
                      <tr key={tensor.name} className="border-b border-edge/40 last:border-0">
                        <td className="py-1 pr-3 text-ink break-all">{tensor.name}</td>
                        <td className="py-1 pr-3 text-primary">{tensor.dtype}</td>
                        <td className="py-1 pr-3 text-ink-dim tabular-nums">
                          [{tensor.shape.join(", ")}]
                        </td>
                        <td className="py-1 text-right text-ink-faint tabular-nums">
                          {tensor.byteLength.toLocaleString()} B
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {/* Version-40 binary QR modal */}
      {qrOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          onClick={() => setQrOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label={`${patch.title} QR code`}
        >
          <div
            className="w-full max-w-md rounded-lg border border-edge-strong bg-panel p-5 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="font-mono text-[10px] uppercase tracking-widest text-primary">
                  Binary Safetensors QR · kind:2006
                </div>
                <h4 className="font-display text-base font-bold text-ink">{patch.title}</h4>
              </div>
              <button
                type="button"
                onClick={() => setQrOpen(false)}
                className="rounded border border-edge p-1 text-ink-dim hover:text-ink cursor-pointer"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex justify-center rounded bg-white p-3 border border-edge">
              <canvas
                ref={qrCanvasRef}
                className="max-w-full h-auto"
                style={{ imageRendering: "pixelated" }}
              />
            </div>

            <div className="font-mono text-[11px] text-ink-dim flex items-center justify-between gap-2 flex-wrap">
              <span>
                {qrInfo ? `QR v${qrInfo.version} (${qrInfo.size}×${qrInfo.size})` : "Binary QR"} ·{" "}
                {patch.zlibSize.toLocaleString()} B zlib
              </span>
              <span className="text-ink-faint">ECC-L · air-gap ready</span>
            </div>

            <div className="flex items-center gap-2 justify-end">
              <button
                type="button"
                onClick={handleDownloadQrPng}
                className="ow-btn-primary inline-flex items-center gap-1.5 rounded bg-primary px-3 py-1.5 font-mono text-xs font-semibold text-on-primary hover:bg-primary-hover cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                Download QR PNG
              </button>
            </div>
          </div>
        </div>
      )}
    </article>
  );
}
