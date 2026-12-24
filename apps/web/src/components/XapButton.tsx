/**
 * NKIP-0002 ("Xap") Verifiable Monero Tip UI — `useXap`, `XapButton`, `SeederXap`.
 *
 * Follows every NKIP-0002 client requirement:
 *  - R1: never asks for or publishes txid, tx key, or proof on public relays
 *  - R5: shows `Verified` (recipient `kind:9044` confirmed) and `Claimed` separately
 *  - R8: never publishes a `kind:9042` receipt until user explicitly confirms the send
 *  - R13: adds 1–999,999 random piconero to the chosen amount and puts that exact
 *    12-decimal XMR amount in both the `monero:` QR handoff and the receipt
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Event } from "nostr-tools";
import { encode as encodeQr } from "uqr";
import { Check, CheckCircle2, Copy, Shield, ShieldCheck, X } from "lucide-react";
import {
  buildMoneroUri,
  fetchXapAddress,
  fetchXapTally,
  formatXmrCompact,
  makeUniqueXmrAmount,
  publishXapReceipt,
  type XapAddressResult,
  type XapTally,
} from "../lib/xap";

const EMPTY_TALLY: XapTally = {
  verifiedPico: 0n,
  verifiedCount: 0,
  claimedPico: 0n,
  claimedCount: 0,
};

const PRESET_XMR = [0.01, 0.03, 0.05, 0.1, 0.25];

export function useXap(recipientPubkey: string | null | undefined, noteId?: string) {
  const [addrInfo, setAddrInfo] = useState<XapAddressResult | null>(null);
  const [tally, setTally] = useState<XapTally>(EMPTY_TALLY);
  const [round, setRound] = useState(0);

  useEffect(() => {
    setAddrInfo(null);
    if (!recipientPubkey) return;
    let cancelled = false;
    fetchXapAddress(recipientPubkey).then((res) => {
      if (!cancelled) setAddrInfo(res);
    });
    return () => {
      cancelled = true;
    };
  }, [recipientPubkey]);

  useEffect(() => {
    setTally(EMPTY_TALLY);
    if (!recipientPubkey || !addrInfo?.address) return;
    let cancelled = false;
    fetchXapTally({
      recipientPubkey,
      noteId,
      currentAddress: addrInfo.address,
    }).then((res) => {
      if (!cancelled) setTally(res);
    });
    return () => {
      cancelled = true;
    };
  }, [recipientPubkey, noteId, addrInfo?.address, round]);

  const refreshTally = useCallback(() => setRound((r) => r + 1), []);

  return {
    address: addrInfo?.address ?? null,
    addressSource: addrInfo?.source ?? null,
    tally,
    refreshTally,
  };
}

function MoneroQr({ uri, label }: { uri: string; label: string }) {
  const { path, size } = useMemo(() => {
    const { data } = encodeQr(uri, { ecc: "L", border: 2 });
    let d = "";
    data.forEach((row, y) =>
      row.forEach((dark, x) => {
        if (dark) d += `M${x} ${y}h1v1h-1z`;
      }),
    );
    return { path: d, size: data.length };
  }, [uri]);
  return (
    <div className="inline-flex p-2 rounded-lg bg-white border border-edge-strong shrink-0">
      <svg
        viewBox={`0 0 ${size} ${size}`}
        shapeRendering="crispEdges"
        role="img"
        aria-label={label}
        className="w-48 h-48 block"
      >
        <path d={path} fill="#000" />
      </svg>
    </div>
  );
}

export function XapButton({
  recipientPubkey,
  noteId,
  address,
  tally,
  onXapped,
  size = "md",
  recipientLabel,
}: {
  recipientPubkey: string;
  noteId?: string;
  address: string;
  tally: XapTally;
  onXapped?: () => void;
  size?: "sm" | "md";
  recipientLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [baseXmr, setBaseXmr] = useState<string>("0.03");
  const [exactAmount, setExactAmount] = useState<string>(() => makeUniqueXmrAmount(0.03));
  const [copied, setCopied] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [publishedMsg, setPublishedMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open) {
      if (!el.open && typeof el.showModal === "function") el.showModal();
    } else if (el.open) {
      el.close();
    }
  }, [open]);

  const regenerateAmount = (nextBase: string) => {
    setBaseXmr(nextBase);
    setPublishedMsg(null);
    setErrorMsg(null);
    const num = Number(nextBase);
    if (Number.isFinite(num) && num > 0) {
      try {
        setExactAmount(makeUniqueXmrAmount(nextBase));
      } catch {
        /* wait for valid input */
      }
    }
  };

  const uri = useMemo(
    () =>
      buildMoneroUri(
        address,
        exactAmount,
        recipientLabel ? `NostrFace Xap to ${recipientLabel}` : "NostrFace Xap",
      ),
    [address, exactAmount, recipientLabel],
  );

  const copyField = async (key: string, val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      setCopied(key);
      window.setTimeout(() => setCopied((prev) => (prev === key ? null : prev)), 1500);
    } catch {
      /* clipboard denied */
    }
  };

  const handleConfirmSent = async () => {
    setPublishing(true);
    setErrorMsg(null);
    try {
      const { publishedTo } = await publishXapReceipt({
        recipientPubkey,
        noteId,
        exactAmountXmr: exactAmount,
        address,
      });
      setPublishedMsg(
        `Signed NKIP-0002 kind:9042 receipt published to ${publishedTo} relay${publishedTo === 1 ? "" : "s"}. It will show as Claimed until the recipient confirms it (kind:9044).`,
      );
      onXapped?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to publish kind:9042 receipt");
    } finally {
      setPublishing(false);
    }
  };

  const hasVerified = tally.verifiedPico > 0n;
  const hasClaimed = tally.claimedPico > 0n;

  return (
    <>
      <button
        type="button"
        onClick={() => {
          setPublishedMsg(null);
          setErrorMsg(null);
          setOpen(true);
        }}
        className={
          size === "sm"
            ? "inline-flex items-center gap-1 rounded border border-primary/45 bg-primary-tint/50 px-2 py-0.5 font-mono text-[10px] font-semibold text-primary hover:bg-primary hover:text-on-primary transition-colors cursor-pointer"
            : "inline-flex items-center gap-1.5 rounded border border-primary/50 bg-primary-tint px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-primary hover:bg-primary hover:text-on-primary transition-colors cursor-pointer"
        }
        title="Send a private Monero tip (NKIP-0002 Xap)"
      >
        <Shield className={size === "sm" ? "w-3 h-3" : "w-3.5 h-3.5"} aria-hidden="true" />
        <span>Xap</span>
        {hasVerified && (
          <span className="inline-flex items-center gap-0.5 text-ok tabular-nums">
            <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
            {formatXmrCompact(tally.verifiedPico)} XMR
          </span>
        )}
        {!hasVerified && hasClaimed && (
          <span className="opacity-80 tabular-nums">
            ~{formatXmrCompact(tally.claimedPico)} XMR
          </span>
        )}
      </button>

      <dialog
        ref={dialogRef}
        onClose={() => setOpen(false)}
        onClick={(e) => {
          if (e.target === dialogRef.current) setOpen(false);
        }}
        aria-labelledby="xap-dialog-title"
        className="m-auto w-[min(560px,calc(100vw-2rem))] max-h-[88vh] overflow-y-auto rounded-lg border border-edge-strong bg-panel p-0 text-ink shadow-2xl backdrop:bg-black/70 backdrop:backdrop-blur-[2px]"
      >
        <div className="p-5 sm:p-6 space-y-4">
          <div className="flex items-start justify-between gap-3 border-b border-edge pb-3">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2 flex-wrap">
                <ShieldCheck className="w-4 h-4 text-primary shrink-0" aria-hidden="true" />
                <h2 id="xap-dialog-title" className="font-display text-base font-bold text-ink">
                  Xap via Monero (NKIP-0002)
                </h2>
                <span className="rounded border border-primary/40 bg-primary-tint px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase tracking-wider text-primary">
                  PRIVATE · ZERO TXID LEAK
                </span>
              </div>
              <p className="font-mono text-[11px] text-ink-dim">
                {recipientLabel ? `Recipient: ${recipientLabel}` : "Direct non-custodial Monero tip"}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close"
              className="rounded border border-edge bg-panel-subtle p-1 text-ink-faint hover:border-primary hover:text-ink cursor-pointer"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          {/* Separate Verified vs Claimed tallies per NKIP-0002 R5 */}
          {(hasVerified || hasClaimed) && (
            <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
              <div className="rounded border border-ok/35 bg-ok-tint/20 px-3 py-2">
                <div className="text-[9px] uppercase tracking-widest text-ok">
                  Verified (kind:9044)
                </div>
                <div className="font-bold text-ink tabular-nums mt-0.5">
                  {formatXmrCompact(tally.verifiedPico)} XMR ({tally.verifiedCount})
                </div>
              </div>
              <div className="rounded border border-edge bg-panel-subtle px-3 py-2">
                <div className="text-[9px] uppercase tracking-widest text-ink-faint">
                  Claimed (kind:9042)
                </div>
                <div className="font-bold text-ink-dim tabular-nums mt-0.5">
                  {formatXmrCompact(tally.claimedPico)} XMR ({tally.claimedCount})
                </div>
              </div>
            </div>
          )}

          {/* Preset XMR buttons + custom input */}
          <div className="space-y-1.5">
            <div className="font-mono text-[10px] uppercase tracking-widest text-ink-faint">
              1. Pick XMR amount (unique piconero tag added per NKIP-0002 R13)
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              {PRESET_XMR.map((amt) => (
                <button
                  key={amt}
                  type="button"
                  onClick={() => regenerateAmount(String(amt))}
                  className={`rounded border px-2.5 py-1 font-mono text-xs font-semibold tabular-nums cursor-pointer transition-colors ${
                    baseXmr === String(amt)
                      ? "border-primary bg-primary-tint text-primary"
                      : "border-edge bg-panel-subtle text-ink-dim hover:border-primary/60 hover:text-ink"
                  }`}
                >
                  {amt} XMR
                </button>
              ))}
              <input
                type="text"
                inputMode="decimal"
                value={baseXmr}
                onChange={(e) => regenerateAmount(e.target.value.replace(/[^0-9.]/g, "").slice(0, 10))}
                aria-label="Custom XMR amount"
                className="w-24 rounded border border-edge-strong bg-panel-subtle px-2 py-1 font-mono text-xs text-ink tabular-nums focus:outline-none focus:border-primary"
              />
            </div>
          </div>

          {/* QR + exact transfer instructions */}
          <div className="flex flex-col sm:flex-row items-center sm:items-start gap-4">
            <MoneroQr uri={uri} label="Monero Xap QR code" />
            <div className="flex-1 min-w-0 w-full space-y-2.5 font-mono text-xs">
              <div>
                <div className="text-[10px] uppercase tracking-widest text-ink-faint">
                  Exact unique amount (send this exact value)
                </div>
                <div className="mt-1 flex items-center gap-1.5">
                  <code className="flex-1 min-w-0 truncate rounded border border-edge-strong bg-panel-subtle px-2.5 py-1.5 text-primary font-bold tabular-nums">
                    {exactAmount} XMR
                  </code>
                  <button
                    type="button"
                    onClick={() => copyField("amt", exactAmount)}
                    className="rounded border border-edge bg-panel-subtle px-2 py-1.5 text-[11px] text-ink-dim hover:border-primary hover:text-primary cursor-pointer"
                  >
                    {copied === "amt" ? <Check className="w-3.5 h-3.5 text-ok" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>

              <div>
                <div className="text-[10px] uppercase tracking-widest text-ink-faint">
                  Recipient Monero Address
                </div>
                <div className="mt-1 flex items-center gap-1.5">
                  <code className="flex-1 min-w-0 truncate rounded border border-edge bg-panel-subtle px-2.5 py-1.5 text-[11px] text-ink">
                    {address}
                  </code>
                  <button
                    type="button"
                    onClick={() => copyField("addr", address)}
                    className="rounded border border-edge bg-panel-subtle px-2 py-1.5 text-[11px] text-ink-dim hover:border-primary hover:text-primary cursor-pointer"
                  >
                    {copied === "addr" ? <Check className="w-3.5 h-3.5 text-ok" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>

              <a
                href={uri}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded bg-primary px-3.5 py-2 font-mono text-xs font-bold uppercase tracking-wider text-on-primary hover:bg-primary-hover transition-colors"
              >
                <Shield className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Open Monero Wallet</span>
              </a>
            </div>
          </div>

          {/* NKIP-0002 R8 explicit confirmation step before publishing kind:9042 receipt */}
          <div className="rounded border border-edge bg-panel-subtle p-3.5 space-y-2.5">
            <div className="font-mono text-[10px] font-semibold uppercase tracking-widest text-ink-faint">
              2. After sending from your wallet (NKIP-0002 R8)
            </div>
            <p className="font-mono text-[11px] text-ink-dim leading-relaxed">
              Publishing a <code className="text-ink">kind:9042</code> Xap receipt announces your Nostr
              pubkey, the recipient, and the exact XMR amount — <strong>never</strong> your txid or
              tx key. The recipient's wallet can then confirm it publicly via{" "}
              <code className="text-ink">kind:9044</code>.
            </p>
            <button
              type="button"
              disabled={publishing}
              onClick={() => void handleConfirmSent()}
              className="inline-flex items-center gap-1.5 rounded border border-primary/60 bg-primary-tint px-3.5 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-primary hover:bg-primary hover:text-on-primary transition-colors cursor-pointer disabled:opacity-60"
            >
              <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>
                {publishing ? "Signing & publishing…" : "I sent it — Publish Xap Receipt (kind:9042)"}
              </span>
            </button>
            {publishedMsg && (
              <div className="rounded border border-ok/40 bg-ok-tint/25 px-3 py-2 font-mono text-[11px] text-ok">
                {publishedMsg}
              </div>
            )}
            {errorMsg && (
              <div className="rounded border border-danger/40 bg-danger-tint/25 px-3 py-2 font-mono text-[11px] text-danger">
                {errorMsg}
              </div>
            )}
          </div>
        </div>
      </dialog>
    </>
  );
}

/**
 * Direct NKIP-0002 Xap button for a single kind:2005 seeder row on /model/:hash.
 * Renders silently as null when the seeder hasn't published a NIP-A3 / kind:0 Monero address.
 */
export function SeederXap({ status }: { status: Event }) {
  const xap = useXap(status.pubkey, status.id);
  if (!xap.address) return null;
  return (
    <XapButton
      recipientPubkey={status.pubkey}
      noteId={status.id}
      address={xap.address}
      tally={xap.tally}
      onXapped={xap.refreshTally}
      size="sm"
      recipientLabel="Swarm Seeder"
    />
  );
}
