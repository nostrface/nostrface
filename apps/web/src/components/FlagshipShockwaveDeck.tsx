/**
 * FlagshipShockwaveDeck — Interactive frontier drops showcase + 3-ring ecosystem
 * shockwave explorer.
 *
 * Modes:
 *   - `variant="home"` (`/`): Compact interactive deck with the `01..26` Drop
 *     Cadence heatmap strip, 12-flagship pill switcher, `3D EoY Time-Lapse` CTA,
 *     and active 3-Ring Shockwave card (Official Base · Fits Your Rig · Uncensored Fork).
 *   - `variant="full"` (`/trending?mode=flagships`): Full Month of Open Weights
 *     scoreboard with 4 KPI cards, license/quant/uncensored filters, chronological
 *     toggle, and all flagship 3-Ring Shockwave cards.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Link } from "react-router-dom";
import {
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Cpu,
  Film,
  Flame,
  GitBranch,
  Pause,
  Play,
  ShieldCheck,
  Sparkles,
  Terminal,
} from "lucide-react";
import {
  DECEMBER_DROP_DAYS,
  resolveFlagshipShockwaves,
  type FlagshipShockwave,
} from "../lib/flagshipDrops";
import type { Row } from "../lib/facets";
import { downloadCommandFor, humanSize } from "../lib/format";
import { useT } from "../lib/i18n";
import { useTabActive } from "../lib/tabActivity";
import { AsciiHealthBar, Badge, Chip, Panel } from "./ui";

const DROP_DAY_SET = new Set<number>(DECEMBER_DROP_DAYS);
const MAX_SCALE_PARAMS_B = 2660; // 2.66T River-1-Base reference bar ceiling
const AUTO_SLIDE_MS = 5200;

type DeckFilter = "all" | "open" | "quant" | "uncensored";

interface FlagshipShockwaveDeckProps {
  rows: readonly Row[];
  variant: "home" | "full";
}

function ShockwaveCard({
  sw,
  copiedKey,
  onCopy,
  checkXray = false,
  slideDir,
}: {
  sw: FlagshipShockwave;
  copiedKey: string | null;
  onCopy: (key: string, cmd: string) => void;
  checkXray?: boolean;
  slideDir?: "next" | "prev";
}) {
  const t = useT();
  const { spec, baseRow, runnableQuant, uncensoredFork } = sw;
  const baseHash = baseRow?.m.infoHashHex ?? null;
  const [xrayHealthy, setXrayHealthy] = useState(false);

  useEffect(() => {
    setXrayHealthy(false);
    if (!checkXray || !baseHash) return;
    let cancelled = false;
    fetch(`/api/archive/xray/${baseHash}`, { signal: AbortSignal.timeout(4000) })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { ok?: boolean; xray?: { status?: string } } | null) => {
        if (!cancelled && data?.ok && data.xray?.status === "healthy") {
          setXrayHealthy(true);
        }
      })
      .catch(() => {
        /* optional forensic sidecar */
      });
    return () => {
      cancelled = true;
    };
  }, [checkXray, baseHash]);

  const forestHref = baseHash
    ? `/discover/3d?focus=${baseHash}`
    : `/discover/3d?q=${encodeURIComponent(spec.displayName)}`;

  const totalPct = Math.max(
    8,
    Math.min(100, (spec.totalParamsB / MAX_SCALE_PARAMS_B) * 100),
  );
  const activePct = Math.max(
    4,
    Math.min(100, (spec.activeParamsB / MAX_SCALE_PARAMS_B) * 100),
  );

  return (
    <div
      id={`flagship-${spec.id}`}
      className={slideDir ? "ow-shockwave-slide" : undefined}
      data-dir={slideDir}
    >
    <Panel className="p-4 sm:p-5 border-edge-strong bg-gradient-to-br from-panel via-panel to-primary-tint/15 space-y-4">
      {/* Top Identity & MoE Scale Row */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <span className="shrink-0 rounded border border-primary/45 bg-primary-tint px-2.5 py-1.5 font-mono text-xs font-bold uppercase tracking-wider text-primary">
            {spec.dateLabel}
          </span>
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              {baseRow ? (
                <Link
                  to={`/model/${baseRow.m.infoHashHex}`}
                  className="font-display text-lg sm:text-xl font-bold text-ink hover:text-primary transition-colors break-words"
                >
                  {spec.displayName}
                </Link>
              ) : (
                <span className="font-display text-lg sm:text-xl font-bold text-ink">
                  {spec.displayName}
                </span>
              )}
              {spec.isNew && (
                <span className="rounded-full bg-primary px-2 py-0.5 font-mono text-[9.5px] font-bold uppercase tracking-wider text-on-primary">
                  {t("flagship.newBadge")}
                </span>
              )}
              <span
                className={`rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider ${
                  spec.isOpenLicense
                    ? "border-ok/50 bg-ok-tint text-ok"
                    : "border-warn/50 bg-warn-tint text-warn"
                }`}
              >
                {spec.licenseLabel}
              </span>
              {xrayHealthy ? (
                <Badge tone="verified">
                  <ShieldCheck className="w-3 h-3" aria-hidden="true" />
                  {t("flagship.xrayHealthy")}
                </Badge>
              ) : (
                sw.pickleSafe &&
                baseRow && (
                  <Chip>
                    <ShieldCheck className="w-3 h-3 text-ok inline mr-1" aria-hidden="true" />
                    {t("flagship.pickleClean")}
                  </Chip>
                )
              )}
              {sw.forkCount > 0 && (
                <Chip tone="primary">{t("flagship.forksBloom", { count: sw.forkCount })}</Chip>
              )}
            </div>

            <div className="font-mono text-xs text-ink-dim flex items-center gap-1.5 flex-wrap">
              <span className="font-semibold text-ink">{spec.lab}</span>
              <span className="text-ink-faint">·</span>
              <span>{spec.archSummary}</span>
              <span className="text-ink-faint">·</span>
              <span className="text-primary font-semibold">{spec.contextLabel} ctx</span>
            </div>
          </div>
        </div>

        {/* Right: Active-vs-Total MoE Efficiency Bar + 3D Tree Fly-To */}
        <div className="flex items-center justify-between lg:justify-end gap-3 shrink-0 flex-wrap">
          <div className="flex items-center gap-2.5 font-mono text-xs tabular-nums">
            <span className="font-bold text-ink">{spec.scaleLabel}</span>
            <div
              className="relative h-2.5 w-28 sm:w-36 overflow-hidden rounded-full border border-edge bg-panel-subtle"
              title={`${spec.archSummary}`}
              aria-label={t("flagship.moeBarAria", {
                active: `${spec.activeParamsB}B`,
                total: spec.scaleLabel,
              })}
            >
              <div
                className={`ow-moe-bar-fill h-full rounded-full ${
                  spec.isOpenLicense ? "bg-ok/75" : "bg-warn/75"
                }`}
                style={{ width: `${totalPct}%` }}
              />
              {spec.isMoe && (
                <div
                  className="ow-moe-bar-fill absolute inset-y-0 left-0 rounded-full bg-ink"
                  style={{ width: `${activePct}%` }}
                />
              )}
            </div>
          </div>

          <Link
            to={forestHref}
            className="inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel-subtle px-2.5 py-1.5 font-mono text-[11px] font-semibold text-ink hover:border-primary hover:text-primary transition-colors"
          >
            <GitBranch className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
            <span>{t("flagship.viewIn3d")}</span>
          </Link>
        </div>
      </div>

      {/* 3-Ring Ecosystem Shockwave Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-1">
        {/* Ring 1 — Official Base Checkpoint */}
        <div
          className="ow-shockwave-ring rounded-md border border-edge bg-panel-subtle/75 p-3.5 flex flex-col justify-between gap-3"
          style={{ "--ring-delay": "0ms" } as CSSProperties}
        >
          <div className="space-y-1.5 min-w-0">
            <div className="flex items-center justify-between gap-2 font-mono text-[10px] uppercase tracking-wider">
              <span className="font-bold text-primary">{t("flagship.ring1.label")}</span>
              {baseRow && baseRow.m.totalSize > 0 && (
                <span className="text-ink-faint tabular-nums">
                  {humanSize(baseRow.m.totalSize)}
                </span>
              )}
            </div>
            {baseRow ? (
              <>
                <Link
                  to={`/model/${baseRow.m.infoHashHex}`}
                  className="font-mono text-xs font-semibold text-ink hover:text-primary block truncate transition-colors"
                  title={baseRow.m.modelId}
                >
                  {baseRow.m.modelId}
                </Link>
                <AsciiHealthBar
                  seeders={baseRow.health.seeders}
                  health={baseRow.health.health}
                  unknown={baseRow.health.source === "none"}
                  mode="seeders"
                />
              </>
            ) : (
              <div className="font-mono text-xs text-ink-faint py-2">
                {spec.canonicalRepos[0] ?? t("flagship.ring1.pending")}
              </div>
            )}
          </div>

          {baseRow && (
            <button
              type="button"
              onClick={() =>
                onCopy(`base-${spec.id}`, downloadCommandFor(baseRow.m, true))
              }
              title={downloadCommandFor(baseRow.m, true)}
              className="w-full flex items-center justify-between gap-2 rounded border border-edge bg-panel px-2.5 py-1.5 font-mono text-[11px] text-ink hover:border-primary hover:text-primary transition-colors cursor-pointer"
            >
              <span className="truncate">
                <span className="text-primary mr-1">$</span>
                {downloadCommandFor(baseRow.m, true)}
              </span>
              {copiedKey === `base-${spec.id}` ? (
                <Check className="w-3.5 h-3.5 text-ok shrink-0" aria-hidden="true" />
              ) : (
                <Copy className="w-3.5 h-3.5 text-ink-faint shrink-0" aria-hidden="true" />
              )}
            </button>
          )}
        </div>

        {/* Ring 2 — Best Runnable Local Quant ("Fits Your Rig") */}
        <div
          className="ow-shockwave-ring rounded-md border border-edge bg-panel-subtle/75 p-3.5 flex flex-col justify-between gap-3"
          style={{ "--ring-delay": "55ms" } as CSSProperties}
        >
          <div className="space-y-1.5 min-w-0">
            <div className="flex items-center justify-between gap-2 font-mono text-[10px] uppercase tracking-wider">
              <span className="font-bold text-info inline-flex items-center gap-1">
                <Cpu className="w-3 h-3" aria-hidden="true" />
                {t("flagship.ring2.label")}
              </span>
              {runnableQuant?.tier && (
                <span className="rounded border border-info/40 bg-info-tint px-1.5 py-0.5 text-[9.5px] font-semibold text-info">
                  {t("flagship.fitsRig", { ram: runnableQuant.tier.ramLabel })}
                </span>
              )}
            </div>

            {runnableQuant ? (
              <>
                <Link
                  to={`/model/${runnableQuant.row.m.infoHashHex}`}
                  className="font-mono text-xs font-semibold text-ink hover:text-info block truncate transition-colors"
                  title={runnableQuant.row.m.modelId}
                >
                  {runnableQuant.row.m.modelId}
                </Link>
                <div className="flex items-center justify-between gap-2">
                  <AsciiHealthBar
                    seeders={runnableQuant.row.health.seeders}
                    health={runnableQuant.row.health.health}
                    unknown={runnableQuant.row.health.source === "none"}
                    mode="seeders"
                  />
                  {runnableQuant.row.m.totalSize > 0 && (
                    <span className="font-mono text-[10px] text-ink-faint tabular-nums shrink-0">
                      {humanSize(runnableQuant.row.m.totalSize)}
                    </span>
                  )}
                </div>
              </>
            ) : (
              <div className="font-mono text-xs text-ink-dim pt-1">
                {t("flagship.ring2.emptyTitle")}
              </div>
            )}
          </div>

          {runnableQuant ? (
            <button
              type="button"
              onClick={() => onCopy(`quant-${spec.id}`, runnableQuant.command)}
              title={runnableQuant.command}
              className="w-full flex items-center justify-between gap-2 rounded border border-edge bg-panel px-2.5 py-1.5 font-mono text-[11px] text-ink hover:border-info hover:text-info transition-colors cursor-pointer"
            >
              <span className="truncate">
                <Terminal className="w-3 h-3 text-info inline mr-1.5" aria-hidden="true" />
                {runnableQuant.command}
              </span>
              {copiedKey === `quant-${spec.id}` ? (
                <Check className="w-3.5 h-3.5 text-ok shrink-0" aria-hidden="true" />
              ) : (
                <Copy className="w-3.5 h-3.5 text-ink-faint shrink-0" aria-hidden="true" />
              )}
            </button>
          ) : (
            <Link
              to="/publish"
              className="inline-flex items-center justify-between rounded border border-dashed border-edge-strong px-2.5 py-1.5 font-mono text-[11px] text-ink-dim hover:border-info hover:text-info transition-colors"
            >
              <span>{t("flagship.ring2.emptyCta")}</span>
            </Link>
          )}
        </div>

        {/* Ring 3 — Uncensored / Abliterated Community Fork */}
        <div
          className="ow-shockwave-ring rounded-md border border-edge bg-panel-subtle/75 p-3.5 flex flex-col justify-between gap-3"
          style={{ "--ring-delay": "110ms" } as CSSProperties}
        >
          <div className="space-y-1.5 min-w-0">
            <div className="flex items-center justify-between gap-2 font-mono text-[10px] uppercase tracking-wider">
              <span className="font-bold text-warn inline-flex items-center gap-1">
                <Flame className="w-3 h-3" aria-hidden="true" />
                {t("flagship.ring3.label")}
              </span>
              {uncensoredFork && uncensoredFork.m.totalSize > 0 && (
                <span className="text-ink-faint tabular-nums">
                  {humanSize(uncensoredFork.m.totalSize)}
                </span>
              )}
            </div>

            {uncensoredFork ? (
              <>
                <Link
                  to={`/model/${uncensoredFork.m.infoHashHex}`}
                  className="font-mono text-xs font-semibold text-ink hover:text-warn block truncate transition-colors"
                  title={uncensoredFork.m.modelId}
                >
                  {uncensoredFork.m.modelId}
                </Link>
                <AsciiHealthBar
                  seeders={uncensoredFork.health.seeders}
                  health={uncensoredFork.health.health}
                  unknown={uncensoredFork.health.source === "none"}
                  mode="seeders"
                />
              </>
            ) : (
              <div className="font-mono text-xs text-ink-dim pt-1">
                {t("flagship.ring3.emptyTitle")}
              </div>
            )}
          </div>

          {uncensoredFork ? (
            <button
              type="button"
              onClick={() =>
                onCopy(
                  `uncensored-${spec.id}`,
                  downloadCommandFor(uncensoredFork.m, true),
                )
              }
              title={downloadCommandFor(uncensoredFork.m, true)}
              className="w-full flex items-center justify-between gap-2 rounded border border-edge bg-panel px-2.5 py-1.5 font-mono text-[11px] text-ink hover:border-warn hover:text-warn transition-colors cursor-pointer"
            >
              <span className="truncate">
                <span className="text-warn mr-1">$</span>
                {downloadCommandFor(uncensoredFork.m, true)}
              </span>
              {copiedKey === `uncensored-${spec.id}` ? (
                <Check className="w-3.5 h-3.5 text-ok shrink-0" aria-hidden="true" />
              ) : (
                <Copy className="w-3.5 h-3.5 text-ink-faint shrink-0" aria-hidden="true" />
              )}
            </button>
          ) : (
            <Link
              to="/trending?uncensored=1"
              className="inline-flex items-center justify-between rounded border border-dashed border-edge-strong px-2.5 py-1.5 font-mono text-[11px] text-ink-dim hover:border-warn hover:text-warn transition-colors"
            >
              <span>{t("flagship.ring3.emptyCta")}</span>
            </Link>
          )}
        </div>
      </div>
    </Panel>
    </div>
  );
}

export default function FlagshipShockwaveDeck({
  rows,
  variant,
}: FlagshipShockwaveDeckProps) {
  const t = useT();
  const tabActive = useTabActive();
  const shockwavesChrono = useMemo(() => resolveFlagshipShockwaves(rows), [rows]);
  const [selectedId, setSelectedId] = useState<string>(() => "ling-3.3-flash");
  const [slideDir, setSlideDir] = useState<"next" | "prev">("next");
  const [prefersReducedMotion, setPrefersReducedMotion] = useState<boolean>(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : false,
  );
  const [autoPlay, setAutoPlay] = useState<boolean>(() => !prefersReducedMotion);
  const [hovered, setHovered] = useState(false);
  const [focusedWithin, setFocusedWithin] = useState(false);
  const [cycleNonce, setCycleNonce] = useState(0);
  const pillRailRef = useRef<HTMLDivElement>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [filter, setFilter] = useState<DeckFilter>("all");
  const [newestFirst, setNewestFirst] = useState(true);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = (ev: MediaQueryListEvent) => {
      setPrefersReducedMotion(ev.matches);
      if (ev.matches) setAutoPlay(false);
    };
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);

  // Under prefers-reduced-motion, CSS progress animation is disabled; if the user explicitly
  // clicks Play, advance cleanly on a gentle JS interval so the button is never a dead control.
  useEffect(() => {
    if (
      variant !== "home" ||
      !prefersReducedMotion ||
      !autoPlay ||
      hovered ||
      focusedWithin ||
      !tabActive ||
      copiedKey !== null ||
      shockwavesChrono.length < 2
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      const orderedIds = [...shockwavesChrono].reverse().map((s) => s.spec.id);
      setSlideDir("next");
      setSelectedId((cur) => {
        const idx = orderedIds.indexOf(cur);
        return orderedIds[((idx < 0 ? 0 : idx) + 1) % orderedIds.length];
      });
    }, AUTO_SLIDE_MS);
    return () => window.clearInterval(timer);
  }, [
    variant,
    prefersReducedMotion,
    autoPlay,
    hovered,
    focusedWithin,
    tabActive,
    copiedKey,
    shockwavesChrono,
  ]);

  // Horizontally center the active flagship pill inside the rail without scrolling the page
  useEffect(() => {
    if (variant !== "home") return;
    const rail = pillRailRef.current;
    if (!rail) return;
    const activePill = rail.querySelector<HTMLElement>('[data-active-pill="true"]');
    if (!activePill) return;
    const targetLeft =
      activePill.offsetLeft - rail.clientWidth / 2 + activePill.offsetWidth / 2;
    const reduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    rail.scrollTo({
      left: Math.max(0, targetLeft),
      behavior: reduced ? "auto" : "smooth",
    });
  }, [selectedId, variant]);

  const openCount = useMemo(
    () => shockwavesChrono.filter((s) => s.spec.isOpenLicense).length,
    [shockwavesChrono],
  );
  const quantReadyCount = useMemo(
    () => shockwavesChrono.filter((s) => Boolean(s.runnableQuant)).length,
    [shockwavesChrono],
  );
  const uncensoredReadyCount = useMemo(
    () => shockwavesChrono.filter((s) => Boolean(s.uncensoredFork)).length,
    [shockwavesChrono],
  );
  const uniqueLabCount = useMemo(
    () => new Set(shockwavesChrono.map((s) => s.spec.lab)).size,
    [shockwavesChrono],
  );

  const copyCmd = async (key: string, cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1600);
    } catch {
      /* clipboard denied */
    }
  };

  if (shockwavesChrono.length === 0) return null;

  /* =========================================================================
   * HOMEPAGE COMPACT INTERACTIVE DECK (`variant="home"`)
   * ========================================================================= */
  if (variant === "home") {
    const ordered = [...shockwavesChrono].reverse(); // newest drop first on `/`
    const activeIdx = Math.max(
      0,
      ordered.findIndex((s) => s.spec.id === selectedId),
    );
    const active = ordered[activeIdx] ?? ordered[0];
    const activeDay = active.spec.dayOfMonth;
    const isTemporarilyPaused = hovered || focusedWithin || !tabActive || copiedKey !== null;

    const goToIndex = (nextIdx: number, dir: "next" | "prev") => {
      const wrapped = (nextIdx + ordered.length) % ordered.length;
      setSlideDir(dir);
      setSelectedId(ordered[wrapped].spec.id);
      setCycleNonce((n) => n + 1);
    };

    const selectDay = (day: number) => {
      const hitIdx = ordered.findIndex((s) => s.spec.dayOfMonth === day);
      if (hitIdx >= 0 && hitIdx !== activeIdx) {
        goToIndex(hitIdx, hitIdx > activeIdx ? "next" : "prev");
      }
    };

    const step = (delta: number) => {
      goToIndex(activeIdx + delta, delta >= 0 ? "next" : "prev");
    };

    return (
      <div
        className="space-y-3"
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        onFocusCapture={() => setFocusedWithin(true)}
        onBlurCapture={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setFocusedWithin(false);
          }
        }}
      >
        {/* Top Banner: Eyebrow + Cadence Strip + 3D EoY Time-Lapse CTA */}
        <Panel className="p-4 sm:p-5 space-y-3.5 border-primary/40">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2 flex-wrap font-mono text-[10.5px] uppercase tracking-widest">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/45 bg-primary-tint px-2.5 py-0.5 font-semibold text-primary">
                  <span className="h-1.5 w-1.5 rounded-full bg-primary" aria-hidden="true" />
                  {t("flagship.eyebrow")}
                </span>
                <span className="text-ink-faint">
                  {shockwavesChrono.length} {t("flagship.kpi.flagships")} · {openCount}/
                  {shockwavesChrono.length} {t("flagship.kpi.openLic")} · 100%{" "}
                  {t("flagship.kpi.context")}
                </span>
              </div>
              <p className="font-mono text-xs text-ink-dim">
                {t("flagship.deckSubtitle")}
              </p>
            </div>

            <div className="flex items-center gap-2 flex-wrap shrink-0">
              <Link
                to="/discover/3d?timelapse=1&cinema=1"
                title={t("flagship.watchTimelapseTitle")}
                className="ow-btn-primary inline-flex items-center gap-1.5 rounded bg-primary px-3.5 py-2 font-mono text-xs font-semibold uppercase tracking-wider text-on-primary hover:bg-primary-hover transition-colors"
              >
                <Film className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{t("flagship.watchTimelapse")}</span>
              </Link>
              <Link
                to="/trending?mode=flagships"
                className="inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel-subtle px-3 py-2 font-mono text-xs font-semibold text-ink hover:border-primary hover:text-primary transition-colors"
              >
                <span>{t("flagship.allDrops")}</span>
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </Link>
            </div>
          </div>

          {/* 01..26 Drop Cadence Strip */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-widest text-ink-faint">
              <span>{t("flagship.cadenceLabel")}</span>
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setAutoPlay((p) => !p);
                    setCycleNonce((n) => n + 1);
                  }}
                  aria-label={autoPlay ? t("flagship.autoPause") : t("flagship.autoPlay")}
                  title={autoPlay ? t("flagship.autoPause") : t("flagship.autoPlay")}
                  className="rounded border border-edge bg-panel-subtle p-1 text-ink-dim hover:border-primary hover:text-primary transition-colors cursor-pointer"
                >
                  {autoPlay ? (
                    <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    <Play className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => step(-1)}
                  aria-label={t("flagship.prevDrop")}
                  className="rounded border border-edge bg-panel-subtle p-1 text-ink-dim hover:border-primary hover:text-primary transition-colors cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <span className="px-1.5 tabular-nums text-ink">
                  {activeIdx + 1} / {ordered.length}
                </span>
                <button
                  type="button"
                  onClick={() => step(1)}
                  aria-label={t("flagship.nextDrop")}
                  className="rounded border border-edge bg-panel-subtle p-1 text-ink-dim hover:border-primary hover:text-primary transition-colors cursor-pointer"
                >
                  <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>

            <div className="hidden sm:flex items-center gap-1">
              {Array.from({ length: 31 }, (_, i) => i + 1).map((day) => {
                const isDrop = DROP_DAY_SET.has(day);
                const isCur = isDrop && day === activeDay;
                if (!isDrop) {
                  return (
                    <span
                      key={day}
                      className="h-4 flex-1 rounded-[3px] border border-edge/60 bg-panel-subtle/40"
                      aria-hidden="true"
                    />
                  );
                }
                return (
                  <button
                    key={day}
                    type="button"
                    onClick={() => selectDay(day)}
                    className={`h-4 flex-1 rounded-[3px] font-mono text-[9.5px] font-bold tabular-nums transition-all duration-200 cursor-pointer ${
                      isCur
                        ? "bg-primary text-on-primary ring-1 ring-ink scale-105"
                        : "border border-primary/40 bg-primary-tint text-primary hover:bg-primary hover:text-on-primary"
                    }`}
                    title={`DEC ${String(day).padStart(2, "0")}`}
                  >
                    {day}
                  </button>
                );
              })}
            </div>

            {/* Horizontal 12-Flagship Auto-Sliding Selector Rail */}
            <div
              ref={pillRailRef}
              className="ow-no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-1 pt-0.5 scroll-smooth"
            >
              {ordered.map((sw, pillIdx) => {
                const isActive = sw.spec.id === active.spec.id;
                return (
                  <button
                    key={sw.spec.id}
                    type="button"
                    data-active-pill={isActive ? "true" : undefined}
                    aria-pressed={isActive}
                    onClick={() => {
                      if (pillIdx !== activeIdx) {
                        goToIndex(pillIdx, pillIdx > activeIdx ? "next" : "prev");
                      }
                    }}
                    className={`relative overflow-hidden shrink-0 inline-flex items-center gap-1.5 rounded border px-2.5 py-1.5 font-mono text-[11px] transition-colors cursor-pointer ${
                      isActive
                        ? "border-primary bg-primary-tint text-primary font-bold"
                        : "border-edge bg-panel-subtle text-ink-dim hover:border-edge-strong hover:text-ink"
                    }`}
                  >
                    <span className="opacity-75 text-[10px]">{sw.spec.dateLabel}</span>
                    <span>{sw.spec.displayName}</span>
                    {sw.spec.isNew && (
                      <span className="rounded bg-primary px-1 py-0.2 text-[9px] font-bold text-on-primary">
                        {t("flagship.newBadge")}
                      </span>
                    )}
                    {isActive && autoPlay && (
                      <span
                        key={`${sw.spec.id}-${cycleNonce}`}
                        data-running="true"
                        data-paused={isTemporarilyPaused ? "true" : "false"}
                        style={{ "--ow-cycle-ms": `${AUTO_SLIDE_MS}ms` } as CSSProperties}
                        onAnimationEnd={(e) => {
                          if (e.target === e.currentTarget) step(1);
                        }}
                        className="ow-pill-progress pointer-events-none absolute inset-x-0 bottom-0 h-[2px] bg-primary"
                        aria-hidden="true"
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </Panel>

        <ShockwaveCard
          key={active.spec.id}
          sw={active}
          copiedKey={copiedKey}
          onCopy={copyCmd}
          checkXray
          slideDir={slideDir}
        />
      </div>
    );
  }

  /* =========================================================================
   * FULL FLAGSHIP DROPS VIEW (`variant="full"` on `/trending?mode=flagships`)
   * ========================================================================= */
  const filtered = shockwavesChrono.filter((sw) => {
    if (filter === "open") return sw.spec.isOpenLicense;
    if (filter === "quant") return Boolean(sw.runnableQuant);
    if (filter === "uncensored") return Boolean(sw.uncensoredFork);
    return true;
  });
  const displayList = newestFirst ? [...filtered].reverse() : filtered;

  const scrollToDay = (day: number) => {
    const match = shockwavesChrono.find((s) => s.spec.dayOfMonth === day);
    if (!match) return;
    if (filter !== "all") setFilter("all");
    requestAnimationFrame(() => {
      document
        .getElementById(`flagship-${match.spec.id}`)
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  };

  return (
    <section className="space-y-4">
      {/* Month of Open Weights Poster Header Panel */}
      <Panel className="p-5 sm:p-6 border-primary/45 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1.5 max-w-2xl">
            <div className="inline-flex items-center gap-2 rounded-full border border-primary/45 bg-primary-tint px-3 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-widest text-primary">
              <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
              {t("flagship.eyebrow")}
            </div>
            <h2 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-ink">
              {t("flagship.deckTitle")}
            </h2>
            <p className="font-mono text-xs text-ink-dim leading-relaxed">
              {t("flagship.deckSubtitle")}
            </p>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 shrink-0 font-mono">
            <div className="rounded-md border border-edge bg-panel-subtle px-3.5 py-2.5 text-center">
              <div className="text-xl font-extrabold text-ink tabular-nums">
                {shockwavesChrono.length}
              </div>
              <div className="text-[9.5px] uppercase tracking-wider text-ink-faint">
                {t("flagship.kpi.flagships")}
              </div>
            </div>
            <div className="rounded-md border border-ok/40 bg-ok-tint px-3.5 py-2.5 text-center">
              <div className="text-xl font-extrabold text-ok tabular-nums">
                {openCount}/{shockwavesChrono.length}
              </div>
              <div className="text-[10px] font-semibold uppercase tracking-wider text-ink">
                {t("flagship.kpi.openLic")}
              </div>
            </div>
            <div className="rounded-md border border-primary/40 bg-primary-tint px-3.5 py-2.5 text-center">
              <div className="text-xl font-extrabold text-primary tabular-nums">
                100%
              </div>
              <div className="text-[10px] font-semibold uppercase tracking-wider text-ink">
                {t("flagship.kpi.context")}
              </div>
            </div>
            <div className="rounded-md border border-edge bg-panel-subtle px-3.5 py-2.5 text-center">
              <div className="text-xl font-extrabold text-ink tabular-nums">
                {uniqueLabCount}
              </div>
              <div className="text-[9.5px] uppercase tracking-wider text-ink-faint">
                {t("flagship.kpi.labs")}
              </div>
            </div>
          </div>
        </div>

        {/* 01..26 Cadence Heatmap + 3D Time-Lapse CTA */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 pt-2 border-t border-edge/80">
          <div className="flex-1 space-y-1.5 min-w-0">
            <div className="font-mono text-[10px] uppercase tracking-widest text-ink-faint">
              {t("flagship.cadenceLabel")}
            </div>
            <div className="grid grid-cols-[repeat(16,minmax(0,1fr))] sm:flex sm:items-center gap-1">
              {Array.from({ length: 31 }, (_, i) => i + 1).map((day) => {
                const isDrop = DROP_DAY_SET.has(day);
                if (!isDrop) {
                  return (
                    <span
                      key={day}
                      className="h-5 sm:flex-1 rounded-[3px] border border-edge/60 bg-panel-subtle/45"
                      aria-hidden="true"
                    />
                  );
                }
                return (
                  <button
                    key={day}
                    type="button"
                    onClick={() => scrollToDay(day)}
                    className="h-5 sm:flex-1 min-w-[20px] rounded-[3px] border border-primary/50 bg-primary-tint font-mono text-[10px] font-bold text-primary hover:bg-primary hover:text-on-primary tabular-nums transition-colors cursor-pointer"
                    title={`Jump to DEC ${String(day).padStart(2, "0")}`}
                  >
                    {day}
                  </button>
                );
              })}
            </div>
          </div>

          <Link
            to="/discover/3d?timelapse=1&cinema=1"
            title={t("flagship.watchTimelapseTitle")}
            className="ow-btn-primary shrink-0 inline-flex items-center gap-2 rounded bg-primary px-4 py-2.5 font-mono text-xs font-semibold uppercase tracking-wider text-on-primary hover:bg-primary-hover transition-colors"
          >
            <Film className="w-4 h-4" aria-hidden="true" />
            <span>{t("flagship.watchTimelapse")}</span>
          </Link>
        </div>
      </Panel>

      {/* Filter & Chronological Sort Bar */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-1.5 flex-wrap font-mono text-xs">
          {(
            [
              ["all", t("flagship.filter.all", { count: shockwavesChrono.length })],
              ["open", t("flagship.filter.open", { count: openCount })],
              ["quant", t("flagship.filter.quant", { count: quantReadyCount })],
              [
                "uncensored",
                t("flagship.filter.uncensored", { count: uncensoredReadyCount }),
              ],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={filter === id}
              onClick={() => setFilter(id)}
              className={`rounded border px-3 py-1.5 font-semibold transition-colors cursor-pointer ${
                filter === id
                  ? "border-primary bg-primary-tint text-primary"
                  : "border-edge bg-panel text-ink-dim hover:border-edge-strong hover:text-ink"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => setNewestFirst((v) => !v)}
          className="rounded border border-edge bg-panel px-3 py-1.5 font-mono text-xs text-ink-dim hover:border-primary hover:text-primary transition-colors cursor-pointer"
        >
          {newestFirst ? t("flagship.order.newest") : t("flagship.order.chrono")}
        </button>
      </div>

      {/* Stacked 3-Ring Shockwave Cards */}
      <div className="space-y-4">
        {displayList.map((sw, idx) => (
          <ShockwaveCard
            key={sw.spec.id}
            sw={sw}
            copiedKey={copiedKey}
            onCopy={copyCmd}
            checkXray={idx < 3}
          />
        ))}
      </div>
    </section>
  );
}
