/**
 * Trending — Live leaderboard of open-weight AI models & datasets on NostrFace.
 *
 * Modes:
 *   - "now"    Trending Now (HF live trendingScore + NostrFace likes + active P2P demand)
 *   - "liked"  Most Liked (NostrFace NIP-25 likes + Hugging Face likes)
 *   - "swarms" Hot Swarms (highest live BitTorrent seeders + leechers)
 *
 * Supports All / Models / Datasets filtering plus cumulative Hardware Fit ("Fits Your Rig")
 * filtering, deduplicated by modelId (preferring the healthiest live swarm).
 */
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowRight, Cpu, Flame, Globe, Heart, Magnet, Radio } from "lucide-react";
import {
  archiveHfLikes,
  archiveLikes,
  archiveTotalLikes,
  archiveTrendingScore,
  trendingRankScore,
  useModelFeed,
  useSwarmHealth,
} from "../lib/feed";
import { resolveHealth } from "../lib/health";
import { shouldHideAuthor, useSocialGraph } from "../lib/socialGraph";
import { paginate, type FacetType, type Row } from "../lib/facets";
import {
  HARDWARE_TIERS,
  HARDWARE_TIER_BY_ID,
  fitsHardwareTier,
  isHardwareTierId,
  minHardwareTierFor,
  type HardwareTierId,
} from "../lib/hardware";
import { downloadCommandFor, formatCompactCount, humanSize } from "../lib/format";
import { magnetFor } from "../components/ModelCard";
import { TypeBadge } from "../components/HealthBadge";
import FlagshipShockwaveDeck from "../components/FlagshipShockwaveDeck";
import HardwareFitBar from "../components/HardwareFitBar";
import Pager from "../components/Pager";
import { AsciiHealthBar, Chip, CopyCommand, LoadingLine, Panel, Segmented } from "../components/ui";
import { usePageTitle, useT } from "../lib/i18n";
import {
  bestEvalVariantForBudget,
  formatLocalIndexTooltip,
  loadLocalLeaderboardIndex,
  matchLocalIndexScore,
  type LocalIndexEntry,
} from "../lib/spaces";

type TrendingMode = "now" | "flagships" | "evals" | "liked" | "swarms";
const PER_PAGE = 30;
const UNCENSORED_RE = /\b(uncensored|abliterated|obliterated|obliteratus|heretic|lorablated)\b/i;

function isUncensoredModel(m: { modelId: string; title: string; tags?: string[] }): boolean {
  const hay = `${m.modelId} ${m.title} ${(m.tags ?? []).join(" ")}`;
  return UNCENSORED_RE.test(hay);
}

export default function Trending() {
  const t = useT();
  usePageTitle(t("browse.trending.metaTitle"));
  const [params, setParams] = useSearchParams();

  const modeRaw = params.get("mode");
  const mode: TrendingMode =
    modeRaw === "flagships" ||
    modeRaw === "evals" ||
    modeRaw === "liked" ||
    modeRaw === "swarms"
      ? modeRaw
      : "now";
  const typeRaw = params.get("type");
  const type: FacetType =
    typeRaw === "model" || typeRaw === "dataset" ? typeRaw : "all";
  const hwRaw = params.get("hw")?.trim().toLowerCase() ?? null;
  const hw: HardwareTierId | null =
    type === "dataset" ? null : isHardwareTierId(hwRaw) ? hwRaw : null;
  const uncensored = type === "dataset" ? false : params.get("uncensored") === "1";
  const pageParam = Math.max(1, Number(params.get("page")) || 1);

  const update = (patch: {
    mode?: TrendingMode;
    type?: FacetType;
    hw?: HardwareTierId | null;
    uncensored?: boolean;
    page?: number;
  }) => {
    const nextMode = patch.mode ?? mode;
    const nextType = patch.type ?? type;
    let nextHw = patch.hw !== undefined ? patch.hw : hw;
    let nextUncensored = patch.uncensored !== undefined ? patch.uncensored : uncensored;
    if (nextType === "dataset") {
      nextHw = null;
      nextUncensored = false;
    }
    const nextPage = patch.page ?? 1;
    const p = new URLSearchParams();
    if (nextMode !== "now") p.set("mode", nextMode);
    if (nextType !== "all") p.set("type", nextType);
    if (nextHw) p.set("hw", nextHw);
    if (nextUncensored) p.set("uncensored", "1");
    if (nextPage > 1) p.set("page", String(nextPage));
    setParams(p, { replace: true });
  };

  const feed = useModelFeed();
  const { models, status } = feed;
  const { index } = useSwarmHealth();
  const sg = useSocialGraph();
  const [localIndexMap, setLocalIndexMap] = useState<Map<string, LocalIndexEntry>>(() => new Map());

  useEffect(() => {
    let alive = true;
    void loadLocalLeaderboardIndex().then((m) => {
      if (alive && m.size > 0) setLocalIndexMap(m);
    });
    return () => {
      alive = false;
    };
  }, []);

  // Deduplicate by lowercase modelId, preferring the healthiest live swarm for each repo
  const dedupedRows = useMemo<Row[]>(() => {
    const byId = new Map<string, Row>();
    for (const m of models) {
      const pk = m.event.pubkey.toLowerCase();
      if (pk && shouldHideAuthor(pk)) continue;
      const health = resolveHealth(m, index);
      const key = `${m.type}:${m.modelId.toLowerCase()}`;
      const prev = byId.get(key);
      if (!prev) {
        byId.set(key, { m, health });
        continue;
      }
      const prevScore = prev.health.seeders * 100 + prev.health.leechers;
      const curScore = health.seeders * 100 + health.leechers;
      if (
        curScore > prevScore ||
        (curScore === prevScore && m.event.created_at > prev.m.event.created_at)
      ) {
        byId.set(key, { m, health });
      }
    }
    return Array.from(byId.values());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [models, index, sg.version]);

  const typeCounts = useMemo(() => {
    let all = 0;
    let model = 0;
    let dataset = 0;
    for (const r of dedupedRows) {
      all += 1;
      if (r.m.type === "dataset") dataset += 1;
      else model += 1;
    }
    return { all, model, dataset };
  }, [dedupedRows]);

  const evalByHash = useMemo(() => {
    const map = new Map<string, LocalIndexEntry>();
    if (localIndexMap.size === 0) return map;
    for (const r of dedupedRows) {
      if (r.m.type !== "model") continue;
      const hit = matchLocalIndexScore(r.m.modelId, localIndexMap, r.m.quantization);
      if (hit) map.set(r.m.infoHashHex.toLowerCase(), hit);
    }
    return map;
  }, [dedupedRows, localIndexMap]);

  const hwCounts = useMemo(() => {
    const counts: Record<HardwareTierId, number> = {
      "16g": 0,
      "32g": 0,
      "96g": 0,
      "128g": 0,
      "256g": 0,
      datacenter: 0,
    };
    for (const r of dedupedRows) {
      if (r.m.type !== "model") continue;
      const evalEntry = evalByHash.get(r.m.infoHashHex.toLowerCase()) ?? null;
      if (mode === "evals" && !evalEntry) continue;
      for (const tier of HARDWARE_TIERS) {
        if (fitsHardwareTier(r.m, tier.id, evalEntry)) counts[tier.id] += 1;
      }
    }
    return counts;
  }, [dedupedRows, evalByHash, mode]);

  const uncensoredCount = useMemo(() => {
    let n = 0;
    for (const r of dedupedRows) {
      if (r.m.type !== "model") continue;
      if (mode === "evals" && !evalByHash.has(r.m.infoHashHex.toLowerCase())) continue;
      if (isUncensoredModel(r.m)) n += 1;
    }
    return n;
  }, [dedupedRows, evalByHash, mode]);

  const ranked = useMemo(() => {
    const nowSec = Math.floor(Date.now() / 1000);
    const maxRamGb = hw ? HARDWARE_TIER_BY_ID[hw].ramGb : null;
    const filtered = dedupedRows.filter((r) => {
      if (mode === "evals" && r.m.type !== "model") return false;
      if (type !== "all" && r.m.type !== type) return false;
      const evalEntry = evalByHash.get(r.m.infoHashHex.toLowerCase()) ?? null;
      if (mode === "evals" && !evalEntry) return false;
      if (uncensored && (r.m.type !== "model" || !isUncensoredModel(r.m))) return false;
      if (hw && !fitsHardwareTier(r.m, hw, evalEntry)) return false;
      return true;
    });
    const out = [...filtered];
    if (mode === "evals") {
      const scoreOf = (r: Row): number => {
        const ev = evalByHash.get(r.m.infoHashHex.toLowerCase());
        if (!ev) return -1;
        if (maxRamGb !== null && !ev.exactQuant) {
          const fitVar = bestEvalVariantForBudget(ev, maxRamGb);
          if (fitVar) return fitVar.localIndex;
        }
        return ev.localIndex;
      };
      out.sort(
        (a, b) =>
          scoreOf(b) - scoreOf(a) ||
          b.health.seeders - a.health.seeders ||
          archiveTotalLikes(b.m) - archiveTotalLikes(a.m),
      );
    } else if (mode === "liked") {
      out.sort(
        (a, b) =>
          archiveTotalLikes(b.m) - archiveTotalLikes(a.m) ||
          b.health.seeders - a.health.seeders ||
          b.m.event.created_at - a.m.event.created_at,
      );
    } else if (mode === "swarms") {
      out.sort(
        (a, b) =>
          b.health.seeders + b.health.leechers - (a.health.seeders + a.health.leechers) ||
          b.health.seeders - a.health.seeders ||
          archiveTotalLikes(b.m) - archiveTotalLikes(a.m),
      );
    } else {
      out.sort(
        (a, b) =>
          trendingRankScore(b.m, b.health.seeders, b.health.leechers, nowSec) -
            trendingRankScore(a.m, a.health.seeders, a.health.leechers, nowSec) ||
          archiveTotalLikes(b.m) - archiveTotalLikes(a.m),
      );
    }
    return out;
  }, [dedupedRows, evalByHash, type, hw, uncensored, mode]);

  const paged = paginate(ranked, PER_PAGE, pageParam);
  const rankOffset = (paged.page - 1) * PER_PAGE;

  return (
    <main className="mx-auto max-w-[1440px] px-4 sm:px-6 py-6 space-y-5">
      {/* Header */}
      <Panel className="p-5 sm:p-6">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div className="space-y-1.5 min-w-0">
            <div className="inline-flex items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-widest text-warn">
              <Flame className="w-4 h-4" aria-hidden="true" />
              <span>{t("browse.trending.kicker")}</span>
            </div>
            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-ink">
              {t("browse.trending.heading")}
            </h1>
            <p className="font-mono text-xs text-ink-dim max-w-2xl">
              {t("browse.trending.subtitle")}
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <Link
              to="/archive"
              className="ow-btn-secondary inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel-subtle px-3 py-1.5 font-mono text-[11px] font-semibold text-ink hover:border-primary hover:text-primary transition-colors"
            >
              <span>{t("browse.trending.archiveMissing")}</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </Link>
            <Link
              to="/spaces"
              className="inline-flex items-center gap-1.5 rounded border border-edge bg-panel px-3 py-1.5 font-mono text-[11px] text-ink-dim hover:border-primary hover:text-primary transition-colors"
              title="OpenEvals Local LLM Leaderboard & decentralized static Spaces"
            >
              <Globe className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
              <span>Spaces</span>
            </Link>
            <Link
              to="/search?sort=liked"
              className="inline-flex items-center gap-1.5 rounded border border-edge bg-panel px-3 py-1.5 font-mono text-[11px] text-ink-dim hover:border-primary hover:text-primary transition-colors"
            >
              {t("browse.trending.fullSearch")}
            </Link>
          </div>
        </div>
      </Panel>

      {/* Controls: Mode + Type + Hardware Fit */}
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <Segmented<TrendingMode>
            ariaLabel={t("browse.trending.modeAria")}
            value={mode}
            onChange={(v) => update({ mode: v })}
            options={[
              { value: "now", label: t("browse.trending.mode.now") },
              { value: "flagships", label: t("flagship.trendingMode") },
              { value: "evals", label: t("browse.trending.mode.evals") },
              { value: "liked", label: t("browse.trending.mode.liked") },
              { value: "swarms", label: t("browse.trending.mode.swarms") },
            ]}
          />

          {mode !== "flagships" && (
          <div className="flex items-center gap-2 flex-wrap">
            {type !== "dataset" && (uncensoredCount > 0 || uncensored) && (
              <button
                type="button"
                aria-pressed={uncensored}
                onClick={() => update({ uncensored: !uncensored })}
                className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1.5 font-mono text-[11px] font-semibold transition-colors cursor-pointer ${
                  uncensored
                    ? "border-warn/60 bg-warn-tint text-warn"
                    : "border-edge bg-panel text-ink-dim hover:border-edge-strong hover:text-ink"
                }`}
                title="Filter uncensored / abliterated / heretic / obliteratus models"
              >
                <span>Uncensored / Abliterated</span>
                <span className="tabular-nums opacity-80">({uncensoredCount})</span>
              </button>
            )}
            <Segmented<FacetType>
              ariaLabel={t("browse.search.typeAria")}
              value={type}
              onChange={(v) => update({ type: v })}
              options={[
                { value: "all", label: t("browse.count.all", { count: typeCounts.all, more: "" }) },
                { value: "model", label: t("browse.count.models", { count: typeCounts.model, more: "" }) },
                { value: "dataset", label: t("browse.count.datasets", { count: typeCounts.dataset, more: "" }) },
              ]}
            />
          </div>
          )}
        </div>

        {mode !== "flagships" && type !== "dataset" && (
          <HardwareFitBar
            value={hw}
            counts={hwCounts}
            onChange={(next) => update({ hw: next, ...(next && type === "all" ? {} : {}) })}
          />
        )}
      </div>

      {mode === "flagships" ? (
        status === "connecting" && dedupedRows.length === 0 ? (
          <LoadingLine text={t("browse.discover.loadingEvents")} />
        ) : (
          <FlagshipShockwaveDeck rows={dedupedRows} variant="full" />
        )
      ) : status === "connecting" && ranked.length === 0 ? (
        <LoadingLine text={t("browse.discover.loadingEvents")} />
      ) : ranked.length === 0 ? (
        <Panel className="p-8 text-center font-mono text-xs text-ink-dim space-y-2">
          <div>{t("browse.trending.empty")}</div>
          {(hw || uncensored) && (
            <div className="flex items-center justify-center gap-2 flex-wrap">
              {hw && (
                <button
                  type="button"
                  onClick={() => update({ hw: null })}
                  className="inline-flex items-center rounded border border-edge-strong px-3 py-1 text-[11px] text-primary hover:border-primary cursor-pointer"
                >
                  {t("browse.hw.clear")}
                </button>
              )}
              {uncensored && (
                <button
                  type="button"
                  onClick={() => update({ uncensored: false })}
                  className="inline-flex items-center rounded border border-edge-strong px-3 py-1 text-[11px] text-primary hover:border-primary cursor-pointer"
                >
                  Clear Uncensored Filter
                </button>
              )}
            </div>
          )}
        </Panel>
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {paged.slice.map((row, i) => {
              const { m, health } = row;
              const rank = rankOffset + i + 1;
              const nfLikes = archiveLikes(m);
              const hfLikes = archiveHfLikes(m);
              const hfTrend = archiveTrendingScore(m);
              const localEval = evalByHash.get(m.infoHashHex.toLowerCase()) ?? null;
              const minRig = minHardwareTierFor(m, localEval);
              const activeRamGb = hw ? HARDWARE_TIER_BY_ID[hw].ramGb : null;
              const fittedVar =
                localEval && activeRamGb !== null && !localEval.exactQuant
                  ? bestEvalVariantForBudget(localEval, activeRamGb)
                  : null;
              const displayEval: LocalIndexEntry | null = fittedVar && localEval
                ? {
                    ...localEval,
                    localIndex: fittedVar.localIndex,
                    deepSwe: fittedVar.deepSwe ?? localEval.deepSwe,
                    terminalBench: fittedVar.terminalBench ?? localEval.terminalBench,
                    vramGb: fittedVar.vramGb,
                    unifiedGb: fittedVar.unifiedGb,
                    displayName: fittedVar.modelId,
                  }
                : localEval;
              const magnet = magnetFor(m);
              const cmd = downloadCommandFor(m, true);

              const rankStyle =
                rank === 1
                  ? "border-warn/60 bg-warn-tint text-warn"
                  : rank === 2
                    ? "border-primary/50 bg-primary-tint text-primary"
                    : rank === 3
                      ? "border-info/50 bg-info-tint text-info"
                      : "border-edge bg-panel-subtle text-ink-faint";

              return (
                <Panel
                  key={m.infoHashHex}
                  className="ow-bar-host p-4 flex flex-col gap-3 hover:border-edge-strong transition-colors min-w-0"
                >
                  {/* Top row: Rank + Type + Likes */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={`inline-flex items-center justify-center rounded border px-1.5 py-0.5 font-mono text-[11px] font-bold tabular-nums ${rankStyle}`}
                      >
                        #{rank}
                      </span>
                      <TypeBadge type={m.type} />
                      {mode === "now" && hfTrend > 0 && (
                        <span
                          className="inline-flex items-center gap-0.5 font-mono text-[10px] font-semibold text-warn"
                          title={t("browse.trending.hotBadgeTitle")}
                        >
                          <Flame className="w-3 h-3" aria-hidden="true" />
                          {t("browse.trending.hot")}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 font-mono text-[11px] tabular-nums">
                      {nfLikes > 0 && (
                        <span
                          className="inline-flex items-center gap-0.5 text-primary font-semibold"
                          title={t("browse.likes.nfTitle", { count: nfLikes.toLocaleString() })}
                        >
                          <Heart className="w-3 h-3 fill-current" aria-hidden="true" />
                          {formatCompactCount(nfLikes)}
                        </span>
                      )}
                      {hfLikes > 0 && (
                        <span
                          className="inline-flex items-center gap-0.5 text-ink-faint"
                          title={t("browse.likes.hfTitle", { count: hfLikes.toLocaleString() })}
                        >
                          <Heart className="w-3 h-3" aria-hidden="true" />
                          HF {formatCompactCount(hfLikes)}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Title + ID */}
                  <div className="min-w-0">
                    <Link
                      to={`/model/${m.infoHashHex}`}
                      className="font-display text-base font-bold text-ink hover:text-primary transition-colors block truncate"
                      title={m.title}
                    >
                      {m.title}
                    </Link>
                    <div className="font-mono text-[11px] text-ink-faint mt-0.5 truncate" title={m.modelId}>
                      {m.modelId}
                    </div>
                  </div>

                  {/* Specs + Hardware Fit chips */}
                  <div className="flex flex-wrap gap-1.5">
                    {minRig && (
                      <Chip tone="info" title={t("browse.hw.minRigTitle", { rig: t(minRig.labelKey) })}>
                        <Cpu className="w-2.5 h-2.5" aria-hidden="true" />
                        {minRig.ramLabel}
                      </Chip>
                    )}
                    {displayEval && (
                      <Link to="/spaces" title={formatLocalIndexTooltip(displayEval)}>
                        <Chip tone="primary">
                          Local Index {displayEval.localIndex}
                          {fittedVar?.quant ? ` · ${fittedVar.quant}` : ""}
                        </Chip>
                      </Link>
                    )}
                    {m.quantization && <Chip tone="primary">{m.quantization}</Chip>}
                    {m.formats.map((f) => (
                      <Chip key={f}>{f}</Chip>
                    ))}
                    {m.totalSize > 0 && <Chip>{humanSize(m.totalSize)}</Chip>}
                    {m.params && <Chip>{m.params}</Chip>}
                  </div>

                  {/* Live Swarm Health */}
                  <div className="space-y-1.5 pt-1 border-t border-edge/60">
                    <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                      <span className="inline-flex items-center gap-1 text-ink-dim">
                        <Radio className="w-3 h-3 text-ok" aria-hidden="true" />
                        <span className="text-ok font-semibold tabular-nums">{health.seeders}</span>{" "}
                        {t("browse.card.seeders")}
                      </span>
                      <span className="text-ink-faint tabular-nums">
                        {health.leechers > 0 ? `${health.leechers} ${t("browse.card.leechers")}` : m.license ?? "—"}
                      </span>
                    </div>
                    <AsciiHealthBar
                      seeders={health.seeders}
                      health={health.health}
                      unknown={health.source === "none"}
                    />
                  </div>

                  {/* Actions */}
                  <div className="flex items-center gap-2 mt-auto pt-1">
                    <a
                      href={magnet}
                      className="ow-btn-primary inline-flex items-center gap-1.5 rounded bg-primary px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-on-primary hover:bg-primary-hover ow-glow shrink-0"
                      title={t("browse.card.magnetTitle")}
                    >
                      <Magnet className="w-3.5 h-3.5" aria-hidden="true" />
                      Magnet
                    </a>
                    <CopyCommand command={cmd} compact className="flex-1 min-w-0" />
                  </div>
                </Panel>
              );
            })}
          </div>

          <Pager
            page={paged.page}
            pages={paged.pages}
            total={ranked.length}
            per={PER_PAGE}
            hasMore={feed.hasMore}
            loadingOlder={feed.loadingOlder}
            onPage={(p) => update({ page: p })}
            onLoadOlder={() => void feed.loadOlder()}
          />
        </>
      )}
    </main>
  );
}
