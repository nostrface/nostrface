/**
 * Donate (`/donate` and `/donation`) — Zero-KYC sovereign support for NostrFace
 * relay, Tor .onion, zero-disk archiver, and endangered-weight seedbox infrastructure.
 */
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { encode as encodeQr } from "uqr";
import {
  Activity,
  Bitcoin,
  Check,
  Copy,
  ExternalLink,
  HardDrive,
  Heart,
  Loader2,
  RefreshCw,
  Server,
  Shield,
  ShieldCheck,
  Zap,
} from "lucide-react";
import { Button, Panel } from "../components/ui";
import { usePageTitle, useT } from "../lib/i18n";

const DONATION_BASE_URL = "https://pwa.cash/s/xbtoshi";
const LIGHTNING_ADDRESS = "nostrface@cake.cash";
const BTC_ADDRESS = "bc1qrrtm2cdalya9tkc0r7zvtzv9f8nzt8qx55k0ag";
const XMR_ADDRESS =
  "89BX1B9o17G1FD2SGD4U184YP6E22dtSvMjUnDrq9mDwaiqHd8egJKhXdcXuek2N6fCr4k7NsWdD5jFnGmY1G783UbPE1ou";
const X_URL = "https://x.com/nostrface";

type RailId = "lightning" | "monero" | "bitcoin";

interface SponsorTier {
  id: string;
  usd: number;
  sats: number;
  title: string;
  desc: string;
  badge: string;
}

const SPONSOR_TIERS: readonly SponsorTier[] = [
  {
    id: "relay",
    usd: 10,
    sats: 10_000,
    title: "Relay + .onion Node",
    desc: "Keeps a geographic Nostr relay & Tor v3 hidden service online for the swarm.",
    badge: "INFRA",
  },
  {
    id: "seedbox",
    usd: 25,
    sats: 25_000,
    title: "Seedbox Hashing Lane",
    desc: "Funds 1 TB of 600 Mbit/s SSD storage & zero-disk hashing bandwidth.",
    badge: "POPULAR",
  },
  {
    id: "priority",
    usd: 50,
    sats: 50_000,
    title: "1.4 TB 1 Gbit/s Box + Priority Queue",
    desc: "Funds a full 1 Gbit/s seedbox node — add any HF model ID in the memo to priority-queue it.",
    badge: "PRIORITY",
  },
];

const MONTHLY_FUNDED_USD = 0;
const MONTHLY_CORE_USD = 45;
const MONTHLY_TARGET_USD = 140;

const INFRA_BILL_ITEMS = [
  {
    label: "3× Nostr Relays + Tor .onion (UK · US · DE)",
    detail: "Primary relay, 15m swarm tracker scraper, Tor v3 mirror & Nsite publisher",
    cost: 18,
    tone: "info" as const,
  },
  {
    label: "4-Lane Zero-Disk Archiver + Weight X-Ray (FR)",
    detail: "3 vCPU · 8 GB RAM · 400 GB SSD · 32 TB egress hashing 780 GB GLM-5.4 & 4,000+ repos",
    cost: 10,
    tone: "ok" as const,
  },
  {
    label: "Edge Workers + Domain + Weekly Bitcoin Anchoring",
    detail: "Cloudflare Edge, WebSeed bridge & Bitcoin mainnet OP_RETURN genesis checkpoints",
    cost: 17,
    tone: "warn" as const,
  },
  {
    label: "Expansion: 2× 1.4 TB 1 Gbit/s Endangered Seedboxes",
    detail: "Dedicated SSD boxes (~$48/mo ea) pinning <3 seeder 70B–671B open weights 24/7",
    cost: 95,
    tone: "primary" as const,
  },
];

const LN_PRESETS = [5_000, 10_000, 25_000, 50_000, 100_000];

/** Inline SVG QR code rendered locally via uqr (zero external QR image requests). */
function PaymentQr({ value, label }: { value: string; label: string }) {
  const { path, size } = useMemo(() => {
    const { data } = encodeQr(value, { ecc: "L", border: 2 });
    let d = "";
    data.forEach((row, y) =>
      row.forEach((dark, x) => {
        if (dark) d += `M${x} ${y}h1v1h-1z`;
      }),
    );
    return { path: d, size: data.length };
  }, [value]);

  return (
    <div className="inline-flex p-2.5 rounded-lg bg-white border border-edge-strong shadow-sm shrink-0">
      <svg
        viewBox={`0 0 ${size} ${size}`}
        shapeRendering="crispEdges"
        role="img"
        aria-label={label}
        className="w-44 h-44 sm:w-48 sm:h-48 block"
      >
        <path d={path} fill="#000000" />
      </svg>
    </div>
  );
}

function isOnionHost(): boolean {
  return typeof window !== "undefined" && window.location.hostname.toLowerCase().endsWith(".onion");
}

export default function Donate() {
  const t = useT();
  usePageTitle(t("home.donate.metaTitle"));
  const [searchParams] = useSearchParams();
  const [rail, setRail] = useState<RailId>("lightning");
  const [selectedTier, setSelectedTier] = useState<string>("seedbox");
  const [sats, setSats] = useState<number>(25_000);
  const [memo, setMemo] = useState(() => (searchParams.get("memo") ?? "").slice(0, 200));
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Live LNURL-pay BOLT11 invoice state
  const [invoice, setInvoice] = useState<string | null>(null);
  const [invoiceSats, setInvoiceSats] = useState<number | null>(null);
  const [invoiceLoading, setInvoiceLoading] = useState(false);
  const [invoiceError, setInvoiceError] = useState<string | null>(null);

  // Clear stale invoice when amount or memo changes
  useEffect(() => {
    setInvoice(null);
    setInvoiceSats(null);
    setInvoiceError(null);
  }, [sats, memo]);

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1600);
    } catch {
      /* clipboard denied */
    }
  };

  const mintLightningInvoice = async (targetSats = sats) => {
    const cleanSats = Math.max(1, Math.min(100_000_000, Math.floor(targetSats)));
    if (isOnionHost()) {
      setInvoiceError("Direct LNURL fetch is paused on .onion — scan or copy nostrface@cake.cash directly.");
      return;
    }
    setInvoiceLoading(true);
    setInvoiceError(null);
    try {
      const metaRes = await fetch("https://cake.cash/.well-known/lnurlp/nostrface", {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(8000),
      });
      if (!metaRes.ok) throw new Error(`LNURL lookup HTTP ${metaRes.status}`);
      const meta = (await metaRes.json()) as {
        callback?: string;
        minSendable?: number;
        maxSendable?: number;
        commentAllowed?: number;
      };
      if (!meta?.callback) throw new Error("Missing LNURL callback");
      const msat = cleanSats * 1000;
      const cb = new URL(meta.callback);
      cb.searchParams.set("amount", String(msat));
      const trimmedMemo = memo.trim();
      if (trimmedMemo && (meta.commentAllowed ?? 0) > 0) {
        cb.searchParams.set("comment", trimmedMemo.slice(0, meta.commentAllowed));
      }
      const invRes = await fetch(cb.toString(), {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(8000),
      });
      if (!invRes.ok) throw new Error(`Invoice request HTTP ${invRes.status}`);
      const invJson = (await invRes.json()) as { pr?: string; reason?: string };
      if (!invJson?.pr) throw new Error(invJson?.reason || "Wallet did not return a BOLT11 invoice");
      setInvoice(invJson.pr);
      setInvoiceSats(cleanSats);
    } catch (err) {
      setInvoiceError(
        err instanceof Error
          ? `${err.message} — you can still pay nostrface@cake.cash directly.`
          : "Could not mint live invoice — pay nostrface@cake.cash directly.",
      );
    } finally {
      setInvoiceLoading(false);
    }
  };

  const selectTier = (tier: SponsorTier) => {
    setSelectedTier(tier.id);
    setSats(tier.sats);
    if (rail === "lightning") {
      void mintLightningInvoice(tier.sats);
    }
  };

  const donationUrl = useMemo(() => {
    const params = new URLSearchParams({ r: "nostrface" });
    const trimmed = memo.trim().slice(0, 200);
    if (trimmed) params.set("memo", trimmed);
    return `${DONATION_BASE_URL}?${params.toString()}`;
  }, [memo]);

  const xmrUri = useMemo(() => {
    const trimmed = memo.trim();
    if (!trimmed) return `monero:${XMR_ADDRESS}`;
    return `monero:${XMR_ADDRESS}?tx_description=${encodeURIComponent(`NostrFace: ${trimmed}`)}`;
  }, [memo]);

  const btcUri = useMemo(() => {
    const params = new URLSearchParams({ label: "NostrFace" });
    const trimmed = memo.trim();
    if (trimmed) params.set("message", trimmed);
    return `bitcoin:${BTC_ADDRESS}?${params.toString()}`;
  }, [memo]);

  const lnQrValue = invoice ? `lightning:${invoice}`.toUpperCase() : `lightning:${LIGHTNING_ADDRESS}`;
  const fundedPct = Math.min(100, Math.round((MONTHLY_FUNDED_USD / MONTHLY_TARGET_USD) * 100));
  const coreMarkerPct = Math.round((MONTHLY_CORE_USD / MONTHLY_TARGET_USD) * 100);

  return (
    <main className="mx-auto max-w-[960px] px-4 sm:px-6 py-8 sm:py-10 space-y-6">
      {/* Hero */}
      <div className="space-y-2.5">
        <div className="inline-flex items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-widest text-primary">
          <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
          <span>0 VC · 0 TOKEN · 0 KYC · JUST SERVER BILLS</span>
        </div>
        <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-ink">
          {t("home.donate.title")}
        </h1>
        <p className="text-sm sm:text-base text-ink-dim leading-relaxed max-w-2xl">
          NostrFace is independent, MIT-licensed, and runs with zero ads, zero paywalls, and zero
          fiat KYC rails. Every satoshi and piconero goes directly to keeping our 4 cloud servers,
          Tor <code className="text-ink">.onion</code> mirror, 4-lane zero-disk archiver, and
          endangered-weight seedboxes online.
        </p>
      </div>

      {/* Transparent Monthly Server Bill Bar */}
      <Panel className="p-5 sm:p-6 space-y-4">
        <div className="flex items-end justify-between gap-4 flex-wrap">
          <div className="space-y-1">
            <div className="font-mono text-[10px] font-semibold uppercase tracking-widest text-info">
              TRANSPARENT MONTHLY INFRASTRUCTURE BILL
            </div>
            <h2 className="font-display text-xl font-bold text-ink">
              <span className="text-primary tabular-nums">${MONTHLY_FUNDED_USD}</span>
              <span className="text-ink-faint font-normal"> / </span>
              <span className="tabular-nums">${MONTHLY_TARGET_USD}</span>
              <span className="font-mono text-xs font-normal text-ink-dim ml-2">per month</span>
            </h2>
          </div>
          <div className="flex items-center gap-3 font-mono text-[11px] text-ink-dim">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-ok" aria-hidden="true" />
              Core baseline: <strong className="text-ink">${MONTHLY_CORE_USD}/mo</strong>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-primary" aria-hidden="true" />
              +2× 1.4 TB seedboxes: <strong className="text-ink">$95/mo</strong>
            </span>
          </div>
        </div>

        {/* Segmented progress bar with core baseline tick */}
        <div className="relative">
          <div className="h-3 w-full rounded-full bg-panel-elevated border border-edge overflow-hidden">
            <div
              className="h-full bg-primary transition-all duration-500"
              style={{ width: `${Math.max(fundedPct, 1.5)}%` }}
            />
          </div>
          <div
            className="absolute top-0 bottom-0 w-[2px] bg-warn/85"
            style={{ left: `${coreMarkerPct}%` }}
            title={`Core 4-server baseline: $${MONTHLY_CORE_USD}/mo`}
          />
          <div className="mt-1.5 flex items-center justify-between font-mono text-[10px] text-ink-faint">
            <span>$0 (100% self-funded today)</span>
            <span className="text-warn">↑ ${MONTHLY_CORE_USD}/mo core fleet</span>
            <span>${MONTHLY_TARGET_USD}/mo w/ 2.8 TB 1 Gbit/s seedboxes</span>
          </div>
        </div>

        {/* Line-item breakdown */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
          {INFRA_BILL_ITEMS.map((row) => (
            <div
              key={row.label}
              className="rounded border border-edge bg-panel-subtle px-3.5 py-2.5 flex items-start justify-between gap-3"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="font-mono text-xs font-semibold text-ink">{row.label}</div>
                <div className="font-mono text-[10px] text-ink-dim leading-snug">{row.detail}</div>
              </div>
              <span className="font-mono text-xs font-bold text-primary tabular-nums shrink-0">
                ${row.cost}/mo
              </span>
            </div>
          ))}
        </div>
        <p className="font-mono text-[10px] text-ink-faint">
          Plus local DGX Spark homelab power & NVMe donated by maintainer for seeding 400B–780B checkpoints.
        </p>
      </Panel>

      {/* Preset Sponsorship Claim Tiers */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {SPONSOR_TIERS.map((tier) => {
          const active = selectedTier === tier.id;
          return (
            <button
              key={tier.id}
              type="button"
              onClick={() => selectTier(tier)}
              className={`text-left rounded-lg border p-4 transition-all cursor-pointer space-y-2 ${
                active
                  ? "border-primary bg-primary-tint/50 shadow-[0_0_24px_rgba(57,255,136,0.08)]"
                  : "border-edge bg-panel hover:border-primary/60"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-display text-2xl font-bold text-ink tabular-nums">
                  ${tier.usd}
                </span>
                <span
                  className={`rounded border px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase tracking-wider ${
                    active
                      ? "border-primary/50 bg-primary/20 text-primary"
                      : "border-edge-strong bg-panel-subtle text-ink-faint"
                  }`}
                >
                  {tier.badge}
                </span>
              </div>
              <div className="font-mono text-xs font-semibold text-ink">{tier.title}</div>
              <p className="font-mono text-[11px] text-ink-dim leading-relaxed">{tier.desc}</p>
              <div className="font-mono text-[10px] text-primary tabular-nums pt-0.5">
                ≈ {tier.sats.toLocaleString()} sats · Click to load QR →
              </div>
            </button>
          );
        })}
      </div>

      {/* Hero Zero-KYC 3-Rail Direct QR Console */}
      <Panel className="p-5 sm:p-7 border-primary/45 space-y-5">
        <div className="flex items-center justify-between gap-3 flex-wrap border-b border-edge pb-4">
          <div className="space-y-0.5">
            <div className="font-mono text-[10px] font-semibold uppercase tracking-widest text-primary">
              DIRECT NON-CUSTODIAL RAILS — SCAN OR COPY INSTANTLY
            </div>
            <h2 className="font-display text-xl font-bold text-ink">
              Zero-KYC Crypto Support
            </h2>
          </div>

          {/* 3-Rail Switcher */}
          <div
            role="tablist"
            aria-label="Cryptocurrency donation rails"
            className="inline-flex rounded-md border border-edge-strong bg-panel-subtle p-1 gap-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={rail === "lightning"}
              onClick={() => setRail("lightning")}
              className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 font-mono text-xs font-semibold transition-colors cursor-pointer ${
                rail === "lightning"
                  ? "bg-warn text-on-primary"
                  : "text-ink-dim hover:text-ink"
              }`}
            >
              <Zap className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Lightning</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={rail === "monero"}
              onClick={() => setRail("monero")}
              className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 font-mono text-xs font-semibold transition-colors cursor-pointer ${
                rail === "monero"
                  ? "bg-primary text-on-primary"
                  : "text-ink-dim hover:text-ink"
              }`}
            >
              <Shield className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Monero (XMR)</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={rail === "bitcoin"}
              onClick={() => setRail("bitcoin")}
              className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 font-mono text-xs font-semibold transition-colors cursor-pointer ${
                rail === "bitcoin"
                  ? "bg-info text-on-primary"
                  : "text-ink-dim hover:text-ink"
              }`}
            >
              <Bitcoin className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Bitcoin (BTC)</span>
            </button>
          </div>
        </div>

        {/* Shared optional priority-model memo */}
        <div className="space-y-1.5">
          <label
            htmlFor="donate-memo"
            className="block font-mono text-[10px] font-semibold uppercase tracking-widest text-ink-faint"
          >
            {t("home.donate.memoLabel")}
          </label>
          <input
            id="donate-memo"
            type="text"
            maxLength={200}
            value={memo}
            onChange={(e) => setMemo(e.target.value)}
            placeholder="e.g. zai-org/GLM-5.4 or 40-char infohash (attached to LN comment / URI / pwa.cash)"
            className="w-full rounded border border-edge-strong bg-panel-subtle px-3 py-2 font-mono text-xs text-ink placeholder:text-ink-faint focus:outline-none focus:border-primary"
          />
        </div>

        {/* TAB 1: LIGHTNING / NIP-57 */}
        {rail === "lightning" && (
          <div className="flex flex-col md:flex-row items-center md:items-start gap-6 pt-1">
            <div className="flex flex-col items-center gap-2 shrink-0">
              <PaymentQr
                value={lnQrValue}
                label={
                  invoice
                    ? `Lightning BOLT11 invoice QR for ${invoiceSats?.toLocaleString()} sats`
                    : `Lightning address QR for ${LIGHTNING_ADDRESS}`
                }
              />
              <span className="font-mono text-[10px] uppercase tracking-wider text-ink-faint">
                {invoice && invoiceSats
                  ? `BOLT11 · ${invoiceSats.toLocaleString()} SATS`
                  : "STATIC LNURL · ANY AMOUNT"}
              </span>
            </div>

            <div className="flex-1 min-w-0 w-full space-y-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono text-xs font-semibold uppercase tracking-wider text-warn">
                    Lightning & NIP-57 Zaps
                  </span>
                  <span className="font-mono text-[10px] text-ink-faint">
                    · instant, near-zero fee · works with Phoenix, Zeus, Alby, Damus, Primal
                  </span>
                </div>
                <div className="flex items-center gap-2 flex-wrap font-mono text-xs sm:text-sm pt-1">
                  <code className="flex-1 min-w-0 truncate rounded border border-edge-strong bg-panel-subtle px-3 py-2 text-ink">
                    {invoice ?? LIGHTNING_ADDRESS}
                  </code>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => copyText("ln", invoice ?? LIGHTNING_ADDRESS)}
                  >
                    {copiedKey === "ln" ? (
                      <Check className="w-3.5 h-3.5 text-ok" aria-hidden="true" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    {copiedKey === "ln" ? t("home.copied") : invoice ? "Copy BOLT11" : t("home.donate.copyLn")}
                  </Button>
                </div>
              </div>

              {/* Preset sats chips + live invoice mint button */}
              <div className="space-y-2">
                <div className="font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                  Mint an amount-locked BOLT11 QR invoice (sats)
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {LN_PRESETS.map((amt) => (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => {
                        setSats(amt);
                        void mintLightningInvoice(amt);
                      }}
                      className={`rounded border px-2.5 py-1 font-mono text-xs font-semibold tabular-nums transition-colors cursor-pointer ${
                        sats === amt
                          ? "border-warn bg-warn-tint text-warn"
                          : "border-edge bg-panel-subtle text-ink-dim hover:border-warn/60 hover:text-ink"
                      }`}
                    >
                      {amt.toLocaleString()}
                    </button>
                  ))}
                  <input
                    type="number"
                    min={100}
                    max={100_000_000}
                    step={1000}
                    value={sats}
                    onChange={(e) => setSats(Math.max(100, Number(e.target.value) || 0))}
                    aria-label="Custom satoshi amount"
                    className="w-24 rounded border border-edge-strong bg-panel-subtle px-2 py-1 font-mono text-xs text-ink tabular-nums focus:outline-none focus:border-warn"
                  />
                </div>
              </div>

              <div className="flex items-center gap-2.5 flex-wrap">
                <button
                  type="button"
                  disabled={invoiceLoading}
                  onClick={() => void mintLightningInvoice(sats)}
                  className="inline-flex items-center gap-1.5 rounded bg-warn px-4 py-2 font-mono text-xs font-bold uppercase tracking-wider text-on-primary hover:opacity-90 transition-opacity cursor-pointer disabled:opacity-60"
                >
                  {invoiceLoading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Zap className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>
                    {invoiceLoading
                      ? "Minting invoice…"
                      : `Generate ${sats.toLocaleString()} sat QR`}
                  </span>
                </button>
                <a
                  href={invoice ? `lightning:${invoice}` : `lightning:${LIGHTNING_ADDRESS}`}
                  className="inline-flex items-center gap-1.5 rounded border border-warn/50 bg-warn-tint px-3.5 py-2 font-mono text-xs font-semibold uppercase tracking-wider text-warn hover:bg-warn hover:text-on-primary transition-colors"
                >
                  <Zap className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Open Wallet</span>
                </a>
                {invoice && (
                  <button
                    type="button"
                    onClick={() => {
                      setInvoice(null);
                      setInvoiceSats(null);
                    }}
                    className="inline-flex items-center gap-1 font-mono text-[11px] text-ink-faint hover:text-ink cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" aria-hidden="true" />
                    <span>Static address</span>
                  </button>
                )}
              </div>

              {invoiceError && (
                <div className="rounded border border-warn/40 bg-warn-tint/25 px-3 py-2 font-mono text-[11px] text-warn">
                  {invoiceError}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: MONERO (XMR) */}
        {rail === "monero" && (
          <div className="flex flex-col md:flex-row items-center md:items-start gap-6 pt-1">
            <div className="flex flex-col items-center gap-2 shrink-0">
              <PaymentQr value={xmrUri} label="Monero (XMR) donation QR code" />
              <span className="font-mono text-[10px] uppercase tracking-wider text-primary">
                MONERO SUBADDRESS · PRIVATE
              </span>
            </div>

            <div className="flex-1 min-w-0 w-full space-y-4">
              <div className="space-y-1">
                <div className="font-mono text-xs font-semibold uppercase tracking-wider text-primary">
                  Monero (XMR) — Private RingCT Subaddress
                </div>
                <p className="font-mono text-xs text-ink-dim leading-relaxed">
                  Private by default with zero on-chain surveillance or KYC. Works with Cake Wallet,
                  Feather, Monero GUI, and Ripley Terminal.
                </p>
              </div>

              <div className="rounded border border-edge-strong bg-panel-subtle p-3 font-mono text-xs text-ink break-all select-all leading-relaxed">
                {XMR_ADDRESS}
              </div>

              <div className="flex items-center gap-2.5 flex-wrap">
                <Button variant="primary" size="sm" onClick={() => copyText("xmr", XMR_ADDRESS)}>
                  {copiedKey === "xmr" ? (
                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  {copiedKey === "xmr" ? t("home.copied") : "Copy XMR Address"}
                </Button>
                <a
                  href={xmrUri}
                  className="inline-flex items-center gap-1.5 rounded border border-primary/50 bg-primary-tint px-3.5 py-1.5 font-mono text-xs font-semibold uppercase tracking-wider text-primary hover:bg-primary hover:text-on-primary transition-colors"
                >
                  <Shield className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Open Monero Wallet</span>
                </a>
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: BITCOIN (BTC) */}
        {rail === "bitcoin" && (
          <div className="flex flex-col md:flex-row items-center md:items-start gap-6 pt-1">
            <div className="flex flex-col items-center gap-2 shrink-0">
              <PaymentQr value={btcUri} label="Bitcoin (BTC) on-chain donation QR code" />
              <span className="font-mono text-[10px] uppercase tracking-wider text-info">
                BITCOIN BECH32 · ON-CHAIN
              </span>
            </div>

            <div className="flex-1 min-w-0 w-full space-y-4">
              <div className="space-y-1">
                <div className="font-mono text-xs font-semibold uppercase tracking-wider text-info">
                  Bitcoin (BTC) — Native SegWit On-Chain
                </div>
                <p className="font-mono text-xs text-ink-dim leading-relaxed">
                  Best for larger hardware/seedbox sponsorships or multi-month infrastructure grants.
                  Zero intermediaries.
                </p>
              </div>

              <div className="rounded border border-edge-strong bg-panel-subtle p-3 font-mono text-xs sm:text-sm text-ink break-all select-all">
                {BTC_ADDRESS}
              </div>

              <div className="flex items-center gap-2.5 flex-wrap">
                <Button variant="primary" size="sm" onClick={() => copyText("btc", BTC_ADDRESS)}>
                  {copiedKey === "btc" ? (
                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  {copiedKey === "btc" ? t("home.copied") : "Copy BTC Address"}
                </Button>
                <a
                  href={btcUri}
                  className="inline-flex items-center gap-1.5 rounded border border-info/50 bg-info-tint px-3.5 py-1.5 font-mono text-xs font-semibold uppercase tracking-wider text-info hover:bg-info hover:text-on-primary transition-colors"
                >
                  <Bitcoin className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Open BTC Wallet</span>
                </a>
              </div>
            </div>
          </div>
        )}

        {/* Compact Secondary Multi-Coin Rail (pwa.cash) */}
        <div className="pt-4 border-t border-edge flex items-center justify-between gap-3 flex-wrap">
          <div className="space-y-0.5 font-mono text-[11px]">
            <div className="text-ink font-semibold">
              Need another coin or hosted crypto checkout?
            </div>
            <div className="text-ink-faint">
              Secondary no-KYC checkout via <code className="text-ink">pwa.cash/s/xbtoshi</code> (memo pre-filled).
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <Button variant="secondary" size="sm" onClick={() => copyText("pwa", donationUrl)}>
              {copiedKey === "pwa" ? (
                <Check className="w-3.5 h-3.5 text-ok" aria-hidden="true" />
              ) : (
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              {copiedKey === "pwa" ? t("home.copied") : t("home.donate.copyUrl")}
            </Button>
            <a
              href={donationUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel-subtle px-3 py-1.5 font-mono text-xs font-semibold text-ink hover:border-primary hover:text-primary transition-colors"
            >
              <span>pwa.cash</span>
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
            </a>
          </div>
        </div>

        <p className="font-mono text-[11px] text-ink-faint leading-relaxed">
          {t("home.donate.priorityBefore")}{" "}
          <a
            href={X_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary hover:underline"
          >
            @nostrface
          </a>
          {t("home.donate.priorityAfter")}
        </p>
      </Panel>

      {/* Non-monetary ways to support */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Panel className="p-5 flex flex-col justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 font-display text-base font-bold text-ink">
              <HardDrive className="w-4 h-4 text-ok" aria-hidden="true" />
              {t("home.donate.weightsTitle")}
            </div>
            <p className="font-mono text-xs text-ink-dim leading-relaxed">
              {t("home.donate.weightsBefore")}{" "}
              <code className="text-ink">nf cross-seed --auto</code>{" "}
              {t("home.donate.weightsAfter")}
            </p>
          </div>
          <Link to="/seed" className="font-mono text-xs text-primary hover:underline">
            Open Rescue & Seed Console →
          </Link>
        </Panel>

        <Panel className="p-5 flex flex-col justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 font-display text-base font-bold text-ink">
              <Server className="w-4 h-4 text-info" aria-hidden="true" />
              {t("home.donate.mirrorTitle")}
            </div>
            <p className="font-mono text-xs text-ink-dim leading-relaxed">
              {t("home.donate.mirrorBefore")}{" "}
              <code className="text-ink">nf-relay</code>{" "}
              {t("home.donate.mirrorAfter")}
            </p>
          </div>
          <Link to="/cli" className="font-mono text-xs text-primary hover:underline">
            {t("home.donate.relaySetup")}
          </Link>
        </Panel>

        <Panel className="p-5 flex flex-col justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 font-display text-base font-bold text-ink">
              <Heart className="w-4 h-4 text-warn" aria-hidden="true" />
              {t("home.donate.followTitle")}
            </div>
            <p className="font-mono text-xs text-ink-dim leading-relaxed">
              {t("home.donate.followBody")}
            </p>
          </div>
          <div className="flex items-center gap-4">
            <a
              href={X_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-mono text-xs text-primary hover:underline"
            >
              {t("home.donate.followLink")}
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
            </a>
            <Link to="/swarm" className="inline-flex items-center gap-1 font-mono text-xs text-ink-dim hover:text-primary">
              <Activity className="w-3 h-3" aria-hidden="true" />
              <span>Swarm</span>
            </Link>
          </div>
        </Panel>
      </div>
    </main>
  );
}
