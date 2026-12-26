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
  title: string;
  desc: string;
  badge: string;
}

const SPONSOR_TIERS: readonly SponsorTier[] = [
  {
    id: "relay",
    usd: 10,
    title: "Relay + .onion Node",
    desc: "Keeps a geographic Nostr relay & Tor v3 hidden service online for the swarm.",
    badge: "INFRA",
  },
  {
    id: "seedbox",
    usd: 25,
    title: "Seedbox Hashing Lane",
    desc: "Funds 1 TB of 600 Mbit/s SSD storage & zero-disk hashing bandwidth.",
    badge: "POPULAR",
  },
  {
    id: "priority",
    usd: 50,
    title: "1.4 TB 1 Gbit/s Box + Priority Queue",
    desc: "Funds a full 1 Gbit/s seedbox node — add any HF model ID in the memo to priority-queue it.",
    badge: "PRIORITY",
  },
];

interface SpotRates {
  btcUsd: number;
  xmrUsd: number;
  live: boolean;
}

const FALLBACK_RATES: SpotRates = {
  btcUsd: 47_122,
  xmrUsd: 371.55,
  live: false,
};

function usdToSats(usd: number, btcUsd: number): number {
  return Math.max(100, Math.round((usd / btcUsd) * 1e8));
}

function usdToXmr(usd: number, xmrUsd: number): string {
  return (usd / xmrUsd).toFixed(4);
}

function usdToBtc(usd: number, btcUsd: number): string {
  return (usd / btcUsd).toFixed(6);
}

const INFRA_PILLARS = [
  {
    label: "3× Global Nostr Relays + Tor .onion",
    detail: "Geographically distributed relays (EU · US · DE), 15m swarm tracker scraper, vanity Tor v3 mirror & Nsite gateway",
    tag: "RELAY FLEET",
  },
  {
    label: "4-Lane Zero-Disk Archiver + Weight X-Ray",
    detail: "Continuous streaming SHA-256 hashing of 70B–780B checkpoints (including GLM-5.4) + automated tensor forensic scans",
    tag: "ARCHIVER",
  },
  {
    label: "Dedicated 1 Gbit/s Endangered Seedboxes",
    detail: "High-bandwidth SSD storage pinning endangered (<3 seeder), uncensored, and massive open-weight swarms 24/7",
    tag: "SEEDING",
  },
  {
    label: "Edge Workers + Weekly Bitcoin Anchoring",
    detail: "Zero-tracking edge delivery, BEP-19 WebSeed bridge & mainnet Bitcoin OP_RETURN genesis checkpoints",
    tag: "IMMUTABILITY",
  },
];

const LN_PRESETS = [5_000, 21_000, 50_000, 100_000, 210_000];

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
  const [rates, setRates] = useState<SpotRates>(FALLBACK_RATES);
  const [selectedTier, setSelectedTier] = useState<string | null>("seedbox");
  const [sats, setSats] = useState<number>(() => usdToSats(25, FALLBACK_RATES.btcUsd));
  const [xmrAmount, setXmrAmount] = useState<string>(() => usdToXmr(25, FALLBACK_RATES.xmrUsd));
  const [btcAmount, setBtcAmount] = useState<string>(() => usdToBtc(25, FALLBACK_RATES.btcUsd));
  const [memo, setMemo] = useState(() => (searchParams.get("memo") ?? "").slice(0, 200));
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Live LNURL-pay BOLT11 invoice state
  const [invoice, setInvoice] = useState<string | null>(null);
  const [invoiceSats, setInvoiceSats] = useState<number | null>(null);
  const [invoiceLoading, setInvoiceLoading] = useState(false);
  const [invoiceError, setInvoiceError] = useState<string | null>(null);

  // Fetch edge-cached live BTC/XMR spot rates from our own Worker (zero 3rd-party browser requests)
  useEffect(() => {
    if (isOnionHost()) return;
    let cancelled = false;
    fetch("/api/rates.json", { signal: AbortSignal.timeout(5000) })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { ok?: boolean; btcUsd?: number; xmrUsd?: number } | null) => {
        if (cancelled || !d?.ok || !(d.btcUsd && d.btcUsd > 1000) || !(d.xmrUsd && d.xmrUsd > 1)) {
          return;
        }
        const liveRates: SpotRates = { btcUsd: d.btcUsd, xmrUsd: d.xmrUsd, live: true };
        setRates(liveRates);
        const curTier = SPONSOR_TIERS.find((ti) => ti.id === selectedTier);
        if (curTier) {
          setSats(usdToSats(curTier.usd, liveRates.btcUsd));
          setXmrAmount(usdToXmr(curTier.usd, liveRates.xmrUsd));
          setBtcAmount(usdToBtc(curTier.usd, liveRates.btcUsd));
        }
      })
      .catch(() => {
        /* non-fatal: keep fallback rates */
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
    const nextSats = usdToSats(tier.usd, rates.btcUsd);
    setSats(nextSats);
    setXmrAmount(usdToXmr(tier.usd, rates.xmrUsd));
    setBtcAmount(usdToBtc(tier.usd, rates.btcUsd));
    if (rail === "lightning") {
      void mintLightningInvoice(nextSats);
    }
  };

  const donationUrl = useMemo(() => {
    const params = new URLSearchParams({ r: "nostrface" });
    const trimmed = memo.trim().slice(0, 200);
    if (trimmed) params.set("memo", trimmed);
    return `${DONATION_BASE_URL}?${params.toString()}`;
  }, [memo]);

  const xmrUri = useMemo(() => {
    const params = new URLSearchParams();
    const num = Number(xmrAmount);
    if (xmrAmount.trim() && Number.isFinite(num) && num > 0) {
      params.set("tx_amount", xmrAmount.trim());
    }
    const trimmed = memo.trim();
    if (trimmed) params.set("tx_description", `NostrFace: ${trimmed}`);
    const qs = params.toString().replace(/\+/g, "%20");
    return qs ? `monero:${XMR_ADDRESS}?${qs}` : `monero:${XMR_ADDRESS}`;
  }, [xmrAmount, memo]);

  const btcUri = useMemo(() => {
    const params = new URLSearchParams({ label: "NostrFace" });
    const num = Number(btcAmount);
    if (btcAmount.trim() && Number.isFinite(num) && num > 0) {
      params.set("amount", btcAmount.trim());
    }
    const trimmed = memo.trim();
    if (trimmed) params.set("message", trimmed);
    return `bitcoin:${BTC_ADDRESS}?${params.toString().replace(/\+/g, "%20")}`;
  }, [btcAmount, memo]);

  const lnQrValue = invoice ? `lightning:${invoice}`.toUpperCase() : `lightning:${LIGHTNING_ADDRESS}`;

  return (
    <main className="mx-auto max-w-[960px] px-4 sm:px-6 py-8 sm:py-10 space-y-6">
      {/* Hero */}
      <div className="space-y-2.5">
        <div className="inline-flex items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-widest text-primary">
          <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
          <span>0 VC · 0 TOKEN · 0 KYC · 100% COMMUNITY INFRASTRUCTURE</span>
        </div>
        <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-ink">
          {t("home.donate.title")}
        </h1>
        <p className="text-sm sm:text-base text-ink-dim leading-relaxed max-w-2xl">
          NostrFace is independent, MIT-licensed, and runs with zero ads, zero paywalls, and zero
          fiat KYC rails. Every satoshi and piconero goes directly to keeping our global relays,
          Tor <code className="text-ink">.onion</code> mirror, 4-lane zero-disk archiver, and
          endangered-weight seedboxes online.
        </p>
      </div>

      {/* Live Infrastructure Fleet Breakdown (no awkward $0 counter) */}
      <Panel className="p-5 sm:p-6 space-y-4">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="space-y-0.5">
            <div className="font-mono text-[10px] font-semibold uppercase tracking-widest text-info">
              WHAT YOUR SUPPORT KEEPS ONLINE
            </div>
            <h2 className="font-display text-lg sm:text-xl font-bold text-ink">
              Independent Swarm Infrastructure
            </h2>
          </div>
          <span className="rounded border border-primary/35 bg-primary-tint px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-primary">
            100% Infra & Open-Source
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {INFRA_PILLARS.map((row) => (
            <div
              key={row.label}
              className="rounded border border-edge bg-panel-subtle px-3.5 py-3 space-y-1"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="font-mono text-xs font-semibold text-ink">{row.label}</div>
                <span className="font-mono text-[9px] font-bold uppercase tracking-wider text-primary shrink-0">
                  {row.tag}
                </span>
              </div>
              <div className="font-mono text-[11px] text-ink-dim leading-relaxed">{row.detail}</div>
            </div>
          ))}
        </div>
      </Panel>

      {/* Preset Sponsorship Claim Tiers */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {SPONSOR_TIERS.map((tier) => {
          const active = selectedTier === tier.id;
          const tierCoinText =
            rail === "monero"
              ? `${usdToXmr(tier.usd, rates.xmrUsd)} XMR`
              : rail === "bitcoin"
                ? `${usdToBtc(tier.usd, rates.btcUsd)} BTC`
                : `${usdToSats(tier.usd, rates.btcUsd).toLocaleString()} sats`;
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
                ≈ {tierCoinText} · Click to set QR →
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
            onKeyDown={(e) => {
              const order: RailId[] = ["lightning", "monero", "bitcoin"];
              const idx = order.indexOf(rail);
              if (e.key === "ArrowRight") {
                e.preventDefault();
                setRail(order[(idx + 1) % order.length]);
              } else if (e.key === "ArrowLeft") {
                e.preventDefault();
                setRail(order[(idx - 1 + order.length) % order.length]);
              }
            }}
            className="inline-flex rounded-md border border-edge-strong bg-panel-subtle p-1 gap-1"
          >
            <button
              id="donate-tab-lightning"
              type="button"
              role="tab"
              aria-selected={rail === "lightning"}
              aria-controls="donate-panel-active"
              tabIndex={rail === "lightning" ? 0 : -1}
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
              id="donate-tab-monero"
              type="button"
              role="tab"
              aria-selected={rail === "monero"}
              aria-controls="donate-panel-active"
              tabIndex={rail === "monero" ? 0 : -1}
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
              id="donate-tab-bitcoin"
              type="button"
              role="tab"
              aria-selected={rail === "bitcoin"}
              aria-controls="donate-panel-active"
              tabIndex={rail === "bitcoin" ? 0 : -1}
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
          <div
            id="donate-panel-active"
            role="tabpanel"
            aria-labelledby="donate-tab-lightning"
            className="flex flex-col md:flex-row items-center md:items-start gap-6 pt-1"
          >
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
          <div
            id="donate-panel-active"
            role="tabpanel"
            aria-labelledby="donate-tab-monero"
            className="flex flex-col md:flex-row items-center md:items-start gap-6 pt-1"
          >
            <div className="flex flex-col items-center gap-2 shrink-0">
              <PaymentQr value={xmrUri} label="Monero (XMR) donation QR code" />
              <span className="font-mono text-[10px] uppercase tracking-wider text-primary tabular-nums">
                {xmrAmount.trim() && Number(xmrAmount) > 0
                  ? `${xmrAmount.trim()} XMR · PRIVATE`
                  : "MONERO SUBADDRESS · ANY AMOUNT"}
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

              {/* XMR amount linked to QR tx_amount */}
              <div className="space-y-1.5">
                <div className="font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                  QR prefilled amount (XMR · encoded in monero: URI)
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {SPONSOR_TIERS.map((tier) => {
                    const val = usdToXmr(tier.usd, rates.xmrUsd);
                    return (
                      <button
                        key={tier.id}
                        type="button"
                        onClick={() => {
                          setSelectedTier(tier.id);
                          setXmrAmount(val);
                        }}
                        className={`rounded border px-2.5 py-1 font-mono text-xs font-semibold tabular-nums transition-colors cursor-pointer ${
                          xmrAmount === val
                            ? "border-primary bg-primary-tint text-primary"
                            : "border-edge bg-panel-subtle text-ink-dim hover:border-primary/60 hover:text-ink"
                        }`}
                      >
                        ${tier.usd} ({val} XMR)
                      </button>
                    );
                  })}
                  <input
                    type="text"
                    inputMode="decimal"
                    value={xmrAmount}
                    onChange={(e) => {
                      setSelectedTier(null);
                      setXmrAmount(e.target.value.replace(/[^0-9.]/g, "").slice(0, 12));
                    }}
                    placeholder="Any"
                    aria-label="Custom XMR amount"
                    className="w-24 rounded border border-edge-strong bg-panel-subtle px-2 py-1 font-mono text-xs text-ink tabular-nums focus:outline-none focus:border-primary"
                  />
                  {xmrAmount && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedTier(null);
                        setXmrAmount("");
                      }}
                      className="font-mono text-[11px] text-ink-faint hover:text-ink cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>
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
          <div
            id="donate-panel-active"
            role="tabpanel"
            aria-labelledby="donate-tab-bitcoin"
            className="flex flex-col md:flex-row items-center md:items-start gap-6 pt-1"
          >
            <div className="flex flex-col items-center gap-2 shrink-0">
              <PaymentQr value={btcUri} label="Bitcoin (BTC) on-chain donation QR code" />
              <span className="font-mono text-[10px] uppercase tracking-wider text-info tabular-nums">
                {btcAmount.trim() && Number(btcAmount) > 0
                  ? `${btcAmount.trim()} BTC · ON-CHAIN`
                  : "BITCOIN BECH32 · ANY AMOUNT"}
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

              {/* BTC amount linked to BIP-21 QR amount */}
              <div className="space-y-1.5">
                <div className="font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                  QR prefilled amount (BTC · encoded in BIP-21 bitcoin: URI)
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {SPONSOR_TIERS.map((tier) => {
                    const val = usdToBtc(tier.usd, rates.btcUsd);
                    return (
                      <button
                        key={tier.id}
                        type="button"
                        onClick={() => {
                          setSelectedTier(tier.id);
                          setBtcAmount(val);
                        }}
                        className={`rounded border px-2.5 py-1 font-mono text-xs font-semibold tabular-nums transition-colors cursor-pointer ${
                          btcAmount === val
                            ? "border-info bg-info-tint text-info"
                            : "border-edge bg-panel-subtle text-ink-dim hover:border-info/60 hover:text-ink"
                        }`}
                      >
                        ${tier.usd} ({val} BTC)
                      </button>
                    );
                  })}
                  <input
                    type="text"
                    inputMode="decimal"
                    value={btcAmount}
                    onChange={(e) => {
                      setSelectedTier(null);
                      setBtcAmount(e.target.value.replace(/[^0-9.]/g, "").slice(0, 12));
                    }}
                    placeholder="Any"
                    aria-label="Custom BTC amount"
                    className="w-28 rounded border border-edge-strong bg-panel-subtle px-2 py-1 font-mono text-xs text-ink tabular-nums focus:outline-none focus:border-info"
                  />
                  {btcAmount && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedTier(null);
                        setBtcAmount("");
                      }}
                      className="font-mono text-[11px] text-ink-faint hover:text-ink cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>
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

        {/* Live spot conversion reference + Compact Secondary Multi-Coin Rail (pwa.cash) */}
        <div className="pt-4 border-t border-edge space-y-3">
          <div className="font-mono text-[10px] text-ink-faint tabular-nums">
            {rates.live ? (
              <>
                Live edge spot rate: 1 BTC = ${Math.round(rates.btcUsd).toLocaleString()} · 1 XMR = $
                {rates.xmrUsd.toFixed(2)} (via first-party <code>/api/rates.json</code>, zero third-party
                client tracking)
              </>
            ) : (
              <span className="text-warn">
                Offline fallback estimate (<code>/api/rates.json</code> unreachable): 1 BTC ≈ $
                {Math.round(rates.btcUsd).toLocaleString()} · 1 XMR ≈ ${rates.xmrUsd.toFixed(2)} — verify
                exact crypto amount in your wallet before sending
              </span>
            )}
          </div>
          <div className="flex items-center justify-between gap-3 flex-wrap">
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
