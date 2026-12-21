/**
 * Discover — OpenWeights v2 Terminal Archive.
 * Hero terminal query bar + quick filters, 6 real-data KPI tiles + survival bar,
 * Models | Datasets tabs, nostr-social-graph WoT scope, Cards | Table toggle, sort,
 * right rail (Endangered + Recently published), and dense Archive Index table.
 */
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import {
  AlertTriangle,
  Check,
  Copy,
  Layers,
  LayoutGrid,
  Network,
  Orbit,
  Radio,
  Search as SearchIcon,
  ShieldCheck,
  Table2,
} from "lucide-react";
import type { ModelType, ParsedModelEvent } from "@nostrface/core";
import { useModelFeed, useSwarmHealth } from "../lib/feed";
import { healthBucket, resolveHealth } from "../lib/health";
import { paginate, sortRows, type Row, type SortKey } from "../lib/facets";
import {
  HARDWARE_TIERS,
  fitsHardwareTier,
  isHardwareTierId,
  type HardwareTierId,
} from "../lib/hardware";
import {
  getSocialRelation,
  shouldHideAuthor,
  useSocialGraph,
  type SocialRelation,
} from "../lib/socialGraph";
import {
  downloadCommandFor,
  humanSize,
  relativeTime,
} from "../lib/format";
import { tCount, usePageTitle, useT } from "../lib/i18n";
import {
  Button,
  LoadingLine,
  Panel,
  Segmented,
  StatusDot,
} from "../components/ui";
import CatalogStatsStrip, { computeCatalogKpi } from "../components/CatalogStatsStrip";
import ModelCard from "../components/ModelCard";
import ArchiveTable from "../components/ArchiveTable";
import HardwareFitBar from "../components/HardwareFitBar";
import PublisherBadge from "../components/PublisherBadge";
import Pager from "../components/Pager";

type WotScope = "all" | "network" | "follows";
type ViewMode = "cards" | "table" | "tree";
const CatalogTree = lazy(() => import("../components/CatalogTree"));

const DISCOVER_SORTS: { value: SortKey; label: string }[] = [
  { value: "newest", label: "browse.sort.newest" },
  { value: "trust", label: "browse.sort.trust" },
  { value: "seeded", label: "browse.sort.seededCap" },
  { value: "liked", label: "browse.sort.likedCap" },
  { value: "largest", label: "browse.sort.largest" },
  { value: "smallest", label: "browse.sort.smallest" },
  { value: "name", label: "browse.sort.name" },
];

export default function Discover({
  forceTree = false,
  defaultType = "model",
}: {
  forceTree?: boolean;
  defaultType?: ModelType;
} = {}) {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const { pathname } = useLocation();
  const previewPublicCatalog =
    import.meta.env.DEV &&
    (forceTree || params.get("view") === "tree") &&
    params.get("catalog") === "public";
  const feed = useModelFeed({ previewPublicCatalog });
  const { models, status, connectedRelays, error } = feed;
  const { index } = useSwarmHealth();
  const sg = useSocialGraph();
  const navigate = useNavigate();
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Redirect legacy /discover?view=tree cleanly to /discover/3d
  useEffect(() => {
    if (!forceTree && params.get("view") === "tree") {
      const next = new URLSearchParams(params);
      next.delete("view");
      const qs = next.toString();
      navigate(`/discover/3d${qs ? `?${qs}` : ""}`, { replace: true });
    }
  }, [forceTree, params, navigate]);

  const type: ModelType =
    params.get("type") === "dataset"
      ? "dataset"
      : params.get("type") === "model"
        ? "model"
        : defaultType;
  const pageParam = Math.max(1, Number(params.get("page")) || 1);
  const sortParam = (params.get("sort") as SortKey) || "newest";
  const sort: SortKey = DISCOVER_SORTS.some((s) => s.value === sortParam) ? sortParam : "newest";
  const hwRaw = params.get("hw")?.trim().toLowerCase() ?? null;
  const hw: HardwareTierId | null =
    type === "model" && isHardwareTierId(hwRaw) ? hwRaw : null;

  const setHw = (nextHw: HardwareTierId | null) => {
    const next = new URLSearchParams(params);
    if (nextHw) next.set("hw", nextHw);
    else next.delete("hw");
    next.delete("page");
    setParams(next, { replace: true });
  };

  const [queryText, setQueryText] = useState("");
  const [scope, setScope] = useState<WotScope>("all");
  const view: ViewMode =
    forceTree || params.get("view") === "tree"
      ? "tree"
      : params.get("view") === "table"
        ? "table"
        : "cards";
  usePageTitle(
    view === "tree"
      ? type === "model"
        ? t("browse.discover.modelForest")
        : t("browse.discover.datasetForest")
      : t("browse.discover.title"),
  );
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const setNav = (nextType: ModelType, p: number, s: SortKey = sort, v: ViewMode = view) => {
    const next = new URLSearchParams();
    if (v === "tree") {
      if (nextType !== "model") next.set("type", nextType);
      if (params.get("q")) next.set("q", params.get("q")!);
      if (params.get("catalog")) next.set("catalog", params.get("catalog")!);
      if (params.get("mode")) next.set("mode", params.get("mode")!);
      const qs = next.toString();
      navigate(`/discover/3d${qs ? `?${qs}` : ""}`);
      return;
    }
    if (v !== "cards") next.set("view", v);
    if (p > 1) next.set("page", String(p));
    if (s !== "newest") next.set("sort", s);
    const qs = next.toString();
    const targetPath = nextType === "dataset" ? "/datasets" : pathname === "/discover" ? "/discover" : "/models";
    if (forceTree || pathname !== targetPath) {
      navigate(`${targetPath}${qs ? `?${qs}` : ""}`);
    } else {
      setParams(next, { replace: true });
    }
  };

  // Memoize SocialRelation lookups per unique publisher pubkey for this graph revision
  const relationByPubkey = useMemo(() => {
    const map = new Map<string, SocialRelation>();
    for (const m of models) {
      const pk = m.event.pubkey.toLowerCase();
      if (!pk || map.has(pk)) continue;
      map.set(pk, getSocialRelation(pk));
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [models, sg.version]);

  const unhiddenRows: Row[] = useMemo(() => {
    const out: Row[] = [];
    for (const m of models) {
      const pk = m.event.pubkey.toLowerCase();
      if (pk && shouldHideAuthor(pk)) continue;
      const social = pk ? relationByPubkey.get(pk) : undefined;
      out.push({ m, health: resolveHealth(m, index), social });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [models, index, relationByPubkey, sg.version]);

  const scopeCounts = useMemo(() => {
    let network = 0;
    let follows = 0;
    for (const r of unhiddenRows) {
      const d = r.social?.distance;
      if (d !== null && d !== undefined) {
        if (d <= 2) network += 1;
        if (d <= 1) follows += 1;
      }
    }
    return { all: unhiddenRows.length, network, follows };
  }, [unhiddenRows]);

  const rows: Row[] = useMemo(() => {
    if (scope === "follows") {
      return unhiddenRows.filter((r) => r.social?.distance !== null && (r.social?.distance ?? 1000) <= 1);
    }
    if (scope === "network") {
      return unhiddenRows.filter((r) => r.social?.distance !== null && (r.social?.distance ?? 1000) <= 2);
    }
    return unhiddenRows;
  }, [unhiddenRows, scope]);

  // Deduplicated-by-infohash catalog metrics (real data only)
  const kpi = useMemo(() => computeCatalogKpi(rows), [rows]);

  const typeCounts = useMemo(() => {
    const c = { model: 0, dataset: 0 };
    for (const r of rows) c[r.m.type] += 1;
    return c;
  }, [rows]);

  const hwCounts = useMemo(() => {
    const counts: Record<HardwareTierId, number> = {
      "16g": 0,
      "32g": 0,
      "96g": 0,
      "128g": 0,
      "256g": 0,
      datacenter: 0,
    };
    for (const r of rows) {
      if (r.m.type !== "model") continue;
      for (const tier of HARDWARE_TIERS) {
        if (fitsHardwareTier(r.m, tier.id)) counts[tier.id] += 1;
      }
    }
    return counts;
  }, [rows]);

  const sortedOfType = useMemo(() => {
    const filtered = rows.filter(
      (r) => r.m.type === type && (!hw || fitsHardwareTier(r.m, hw)),
    );
    return sortRows(filtered, {
      q: "",
      type,
      wot: "all",
      ipfs: false,
      hw,
      format: [],
      size: [],
      license: [],
      health: [],
      arch: [],
      quant: [],
      family: [],
      org: [],
      sort,
      per: 25,
      page: 1,
    });
  }, [rows, type, hw, sort]);

  const PER = 25;
  const { slice, pages, page } = paginate(sortedOfType, PER, pageParam);

  const [advanceFrom, setAdvanceFrom] = useState<number | null>(null);
  useEffect(() => {
    if (advanceFrom === null) return;
    if (sortedOfType.length > advanceFrom * PER) setNav(type, advanceFrom + 1);
    setAdvanceFrom(null);
  }, [sortedOfType]); // eslint-disable-line react-hooks/exhaustive-deps

  // Right rail: endangered items (active 1-2 P2P seeder swarms first, then WebSeed-only)
  const endangeredRail = useMemo(() => {
    const seen = new Set<string>();
    return rows
      .filter((r) => {
        const k = r.m.infoHashHex.toLowerCase();
        if (seen.has(k)) return false;
        seen.add(k);
        return healthBucket(r.health) === "endangered";
      })
      .sort((a, b) => {
        const aP2p = a.health.seeders >= 1 ? 0 : 1;
        const bP2p = b.health.seeders >= 1 ? 0 : 1;
        return aP2p - bP2p || a.health.seeders - b.health.seeders || b.m.totalSize - a.m.totalSize;
      })
      .slice(0, 4);
  }, [rows]);

  // Right rail: recently published (in-network ≤2 publishers when present, else latest relay events)
  const recentRail = useMemo(() => {
    const inNetwork = rows.filter(
      (r) => r.social?.distance !== null && (r.social?.distance ?? 1000) <= 2,
    );
    const source = inNetwork.length > 0 ? inNetwork : rows;
    return {
      isNetworkOnly: inNetwork.length > 0,
      items: source.slice(0, 4),
    };
  }, [rows]);

  const submitHeroSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const q = queryText.trim();
    navigate(q ? `/search?q=${encodeURIComponent(q)}` : "/search");
  };

  const copySeedCmd = async (id: string, m: ParsedModelEvent) => {
    try {
      await navigator.clipboard.writeText(downloadCommandFor(m, true));
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1500);
    } catch {
      /* clipboard denied */
    }
  };

  const dot =
    status === "open"
      ? "online"
      : status === "degraded"
        ? "connecting"
        : status === "error"
          ? "offline"
          : "connecting";

  if (view === "tree") {
    return (
      <main className="flex h-[calc(100dvh-56px)] min-h-[500px] flex-col bg-[#05131b] font-mono text-xs text-slate-200">
        <div className="flex items-center gap-3 flex-wrap border-b border-white/10 px-4 py-2.5">
          <button className="text-emerald-300 hover:underline cursor-pointer" onClick={() => setNav(type, pageParam, sort, "cards")}>
            {t("browse.discover.back")}
          </button>
          <h1 className="font-semibold tracking-widest uppercase">{type === "model" ? t("browse.discover.modelForest") : t("browse.discover.datasetForest")}</h1>
          <span className="text-slate-400">{t("browse.discover.treeMeta", {
            count: sortedOfType.length,
            scope: previewPublicCatalog
              ? t("browse.discover.publicPreview")
              : scope === "all"
                ? t("browse.wot.all")
                : scope === "network"
                  ? t("browse.discover.scopeNetwork")
                  : t("browse.discover.scopeFollows"),
          })}</span>
          <div className="inline-flex items-center gap-1.5 ml-auto flex-wrap">
            <Link
              to="/families"
              className="inline-flex items-center gap-1 rounded border border-white/15 bg-white/5 px-2 py-1 text-[11px] text-slate-200 hover:border-emerald-400/60 hover:text-emerald-300 transition-colors"
            >
              <Layers className="w-3 h-3" aria-hidden="true" />
              <span>{t("shell.nav.families")}</span>
            </Link>
            <Link
              to="/swarm/3d"
              className="inline-flex items-center gap-1 rounded border border-white/15 bg-white/5 px-2 py-1 text-[11px] text-slate-200 hover:border-emerald-400/60 hover:text-emerald-300 transition-colors"
            >
              <Orbit className="w-3 h-3" aria-hidden="true" />
              <span>{t("shell.nav.galaxy3d")}</span>
            </Link>
            {import.meta.env.DEV && <button className="underline px-1 cursor-pointer" onClick={() => {
              const next = new URLSearchParams(params);
              if (previewPublicCatalog) next.delete("catalog");
              else next.set("catalog", "public");
              setParams(next);
            }}>{previewPublicCatalog ? t("browse.discover.useConfiguredRelays") : t("browse.discover.previewPublicCatalog")}</button>}
            {feed.hasMore && <button className="underline px-1 cursor-pointer" disabled={feed.loadingOlder} onClick={() => void feed.loadOlder()}>
              {feed.loadingOlder ? t("browse.discover.loading") : t("browse.discover.loadOlder")}
            </button>}
          </div>
        </div>
        {sortedOfType.length ? (
          <Suspense fallback={<LoadingLine text={t("browse.discover.loadingForest")} />}>
            <CatalogTree rows={sortedOfType} />
          </Suspense>
        ) : (
          <div className="m-auto">{error || (status === "connecting" ? t("browse.discover.loadingArchives") : t("browse.discover.noMatchingArchives"))}</div>
        )}
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-[1440px] px-4 sm:px-6 py-6 space-y-5">
      {/* Hero Terminal Panel */}
      <Panel className="p-5 sm:p-6 space-y-4">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div className="space-y-1.5">
            <div className="font-mono text-[11px] font-semibold uppercase tracking-widest text-primary">
              {t("browse.discover.kicker")}
            </div>
            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-ink">
              {t("browse.discover.title")}
            </h1>
            <p className="font-mono text-xs text-ink-dim">
              {t("browse.discover.subtitle")}
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {sg.stats.loaded && sg.stats.users > 0 && (
              <Link
                to="/settings#wot"
                className="inline-flex items-center gap-1.5 rounded border border-edge bg-panel-subtle px-2.5 py-1.5 font-mono text-[11px] text-ink-dim hover:border-primary hover:text-primary transition-colors"
                title={t("browse.discover.socialTitle", {
                  profiles: sg.stats.users.toLocaleString(),
                  follows: sg.stats.follows.toLocaleString(),
                })}
              >
                <span className="h-1.5 w-1.5 rounded-full bg-info" aria-hidden="true" />
                <span>
                  {sg.stats.rootMode === "none" ? t("browse.discover.knownProfiles") : t("browse.discover.socialGraph")} ·{" "}
                  {t("browse.discover.users", { count: sg.stats.users.toLocaleString() })}
                </span>
              </Link>
            )}
            <div className="inline-flex items-center gap-2 rounded border border-edge bg-panel-subtle px-3 py-1.5 font-mono text-[11px] text-ink-dim">
              <StatusDot state={dot} />
              <span>
                {status === "open"
                  ? tCount("browse.discover.relaysLive", connectedRelays)
                  : status === "connecting"
                    ? t("browse.discover.queryingRelays")
                    : status === "degraded"
                      ? t("browse.discover.cachedSnapshot")
                      : t("browse.discover.offline")}
              </span>
            </div>
          </div>
        </div>

        {/* Terminal query bar */}
        <form onSubmit={submitHeroSearch} className="flex items-stretch gap-2" role="search">
          <div className="flex-1 flex items-center gap-2.5 rounded border border-edge-strong bg-panel-subtle px-3.5 focus-within:border-primary transition-colors min-w-0">
            <span className="font-mono text-sm font-bold text-primary select-none">&gt;</span>
            <input
              ref={searchInputRef}
              value={queryText}
              onChange={(e) => setQueryText(e.target.value)}
              placeholder={t("browse.discover.searchPlaceholder")}
              aria-label={t("browse.discover.searchAria")}
              className="flex-1 min-w-0 bg-transparent py-2.5 font-mono text-xs sm:text-sm text-ink placeholder:text-ink-faint focus:outline-none"
            />
            <kbd className="hidden sm:inline-flex items-center justify-center rounded border border-edge-strong bg-panel px-1.5 py-0.5 font-mono text-[10px] text-ink-faint">
              /
            </kbd>
          </div>
          <Button type="submit" variant="primary" className="px-4 sm:px-5">
            <SearchIcon className="w-3.5 h-3.5" aria-hidden="true" />
            {t("browse.discover.query")}
          </Button>
        </form>

        {/* Quick filter chips */}
        <div className="flex items-center gap-2 flex-wrap font-mono text-[11px]">
          <span className="text-ink-faint uppercase tracking-wider text-[10px]">
            {t("browse.discover.quickFilters")}
          </span>
          <Link
            to="/search?format=gguf"
            className="rounded border border-edge-strong bg-panel-subtle px-2.5 py-1 text-ink-dim hover:border-primary hover:text-primary transition-colors"
          >
            GGUF
          </Link>
          <Link
            to="/search?format=safetensors"
            className="rounded border border-edge-strong bg-panel-subtle px-2.5 py-1 text-ink-dim hover:border-primary hover:text-primary transition-colors"
          >
            Safetensors
          </Link>
          <Link
            to="/search?type=dataset"
            className="rounded border border-edge-strong bg-panel-subtle px-2.5 py-1 text-ink-dim hover:border-info hover:text-info transition-colors"
          >
            {t("browse.discover.datasets")}
          </Link>
          <Link
            to="/search?health=endangered"
            className="rounded border border-danger/50 bg-danger-tint px-2.5 py-1 text-danger hover:bg-danger hover:text-on-primary transition-colors"
          >
            {t("browse.discover.endangered")}
          </Link>
        </div>
      </Panel>

      {/* 6 KPI Tiles (100% real catalog data) */}
      <CatalogStatsStrip kpi={kpi} />

      {/* Toolbar: Models|Datasets, Scope, Cards|Table, Sort */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5 flex-wrap">
          <Segmented<ModelType>
            ariaLabel={t("browse.discover.artifactType")}
            value={type}
            onChange={(nextType) => setNav(nextType, 1)}
            options={[
              {
                value: "model",
                label: t("browse.count.models", {
                  count: typeCounts.model,
                  more: feed.hasMore ? "+" : "",
                }),
              },
              {
                value: "dataset",
                label: t("browse.count.datasets", {
                  count: typeCounts.dataset,
                  more: feed.hasMore ? "+" : "",
                }),
              },
            ]}
          />
          <Segmented<WotScope>
            ariaLabel={t("browse.discover.socialScope")}
            value={scope}
            onChange={setScope}
            options={[
              { value: "all", label: t("browse.discover.allRelays") },
              { value: "network", label: t("browse.discover.networkCount", { count: scopeCounts.network }) },
              { value: "follows", label: t("browse.discover.followingCount", { count: scopeCounts.follows }) },
            ]}
          />
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <Link
            to="/families"
            className="inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel-subtle px-2.5 py-1.5 font-mono text-[11px] font-semibold text-ink-dim hover:border-primary hover:text-primary transition-colors"
          >
            <Layers className="w-3 h-3 text-info" aria-hidden="true" />
            <span>{t("shell.nav.families")}</span>
          </Link>
          <Segmented<ViewMode>
            ariaLabel={t("browse.discover.viewMode")}
            value={view}
            onChange={v => setNav(type, pageParam, sort, v)}
            options={[
              {
                value: "cards",
                label: (
                  <>
                    <LayoutGrid className="w-3 h-3" aria-hidden="true" />
                    {t("browse.view.cards")}
                  </>
                ),
              },
              {
                value: "table",
                label: (
                  <>
                    <Table2 className="w-3 h-3" aria-hidden="true" />
                    {t("browse.view.table")}
                  </>
                ),
              },
              {
                value: "tree",
                label: <><Network className="w-3 h-3" aria-hidden="true" />{t("browse.discover.tree")}</>,
              },
            ]}
          />
          <label className="inline-flex items-center gap-2 font-mono text-[11px] text-ink-dim">
            <span className="uppercase tracking-wider text-[10px] text-ink-faint">{t("browse.sort.label")}</span>
            <select
              value={sort}
              onChange={(e) => setNav(type, 1, e.target.value as SortKey)}
              className="ow-select"
              aria-label={t("browse.sort.aria")}
            >
              {DISCOVER_SORTS.map((o) => (
                <option key={o.value} value={o.value}>
                  {t(o.label)}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {type === "model" && (
        <HardwareFitBar value={hw} counts={hwCounts} onChange={setHw} />
      )}

      {/* Notices & states */}
      {scope === "follows" && sg.trustedAuthorities.size === 0 && (
        <Panel className="p-4 border-warn/50 bg-warn-tint font-mono text-xs text-warn flex items-center justify-between gap-3 flex-wrap">
          <span>
            {t("browse.discover.noFollows")}
          </span>
          <Link to="/settings#wot" className="underline font-semibold">
            {t("browse.discover.openSocialSettings")}
          </Link>
        </Panel>
      )}

      {(status === "connecting" || status === "degraded") && models.length === 0 && (
        <Panel className="p-5">
          <LoadingLine text={t("browse.discover.loadingEvents")} />
        </Panel>
      )}

      {error && (
        <Panel className="p-4 border-danger/50 bg-danger-tint font-mono text-xs text-danger break-all">
          {error}
        </Panel>
      )}

      {/* Main 2-column workspace + right rail */}
      <div className="grid grid-cols-1 xl:grid-cols-[1fr_320px] gap-5 items-start">
        <div className="space-y-4 min-w-0">
          {status !== "error" && status !== "connecting" && models.length === 0 && !error && (
            <Panel className="p-10 text-center space-y-3">
              <p className="font-display text-base font-semibold text-ink">
                {t("browse.discover.emptyTitle")}
              </p>
              <p className="font-mono text-xs text-ink-dim max-w-md mx-auto">
                {t("browse.discover.emptyBody")}
              </p>
              <div className="flex items-center justify-center gap-2 pt-2">
                <Link
                  to="/publish"
                  className="ow-btn-primary inline-flex items-center rounded bg-primary px-4 py-2 font-mono text-xs font-semibold uppercase tracking-wider text-on-primary hover:bg-primary-hover"
                >
                  {t("browse.discover.publish")}
                </Link>
                <Link
                  to="/settings#relays"
                  className="inline-flex items-center rounded border border-edge-strong px-4 py-2 font-mono text-xs font-semibold uppercase tracking-wider text-ink hover:border-primary hover:text-primary"
                >
                  {t("browse.discover.configureRelays")}
                </Link>
              </div>
            </Panel>
          )}

          {scope !== "all" && unhiddenRows.length > 0 && rows.length === 0 && (
            <Panel className="p-8 text-center font-mono text-xs text-ink-dim space-y-2">
              <p>
                {scope === "follows" ? t("browse.discover.noScopeFollows") : t("browse.discover.noScopeNetwork")}
              </p>
              <Link to="/settings#wot" className="text-primary hover:underline inline-block">
                {t("browse.discover.configureSocial")}
              </Link>
            </Panel>
          )}

          {rows.length > 0 && sortedOfType.length === 0 && (
            <Panel className="p-8 text-center font-mono text-xs text-ink-dim">
              {type === "dataset" ? t("browse.discover.noDatasets") : t("browse.discover.noModels")}
            </Panel>
          )}

          {slice.length > 0 &&
            (view === "cards" ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {slice.map(({ m, health, social }) => (
                  <ModelCard
                    key={m.event.id}
                    m={m}
                    health={health}
                    followed={Boolean(social?.isFollowed)}
                    relation={social}
                  />
                ))}
              </div>
            ) : (
              <ArchiveTable
                rows={slice}
                label={type === "dataset" ? t("browse.discover.datasetsTable") : t("browse.discover.modelsTable")}
              />
            ))}

          {(sortedOfType.length > PER || feed.hasMore) && (
            <Pager
              page={page}
              pages={pages}
              per={PER}
              total={sortedOfType.length}
              hasMore={feed.hasMore}
              loadingOlder={feed.loadingOlder}
              onPage={(p) => setNav(type, p)}
              onLoadOlder={async () => {
                if ((await feed.loadOlder()) > 0) setAdvanceFrom(page);
              }}
            />
          )}
        </div>

        {/* Right Rail: Endangered + Recently Published */}
        <aside className="space-y-4 min-w-0" aria-label={t("browse.discover.railAria")}>
          {/* Endangered panel */}
          <Panel className="p-4 border-danger/35 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-danger">
                <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                {t("browse.discover.endangeredNeeds")}
              </div>
              <span className="font-mono text-[10px] text-ink-faint">
                {t("browse.discover.lowSeeder", { count: kpi.endangeredP2p })}
              </span>
            </div>
            {endangeredRail.length === 0 ? (
              <p className="font-mono text-[11px] text-ink-faint py-2">
                {t("browse.discover.noEndangered")}
              </p>
            ) : (
              <div className="space-y-2">
                {endangeredRail.map(({ m, health }) => (
                  <div
                    key={m.infoHashHex}
                    className="rounded border border-edge bg-panel-subtle p-2.5 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <Link
                        to={`/model/${m.infoHashHex}`}
                        className="font-display text-xs font-semibold text-ink hover:text-primary block truncate"
                        title={m.title}
                      >
                        {m.title}
                      </Link>
                      <div className="font-mono text-[10px] text-ink-faint mt-0.5 tabular-nums">
                        <span className="text-danger font-semibold">
                          {tCount("browse.seeders", health.seeders)}
                        </span>{" "}
                        · {humanSize(m.totalSize)}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => copySeedCmd(m.infoHashHex, m)}
                      className="inline-flex items-center gap-1 rounded border border-danger/50 bg-danger-tint px-2 py-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-danger hover:bg-danger hover:text-on-primary transition-colors shrink-0 cursor-pointer"
                      title={t("browse.discover.copySeed", { command: downloadCommandFor(m, true) })}
                    >
                      {copiedId === m.infoHashHex ? (
                        <Check className="w-3 h-3" aria-hidden="true" />
                      ) : (
                        <Copy className="w-3 h-3" aria-hidden="true" />
                      )}
                      {copiedId === m.infoHashHex ? t("browse.discover.copied") : t("browse.discover.seed")}
                    </button>
                  </div>
                ))}
              </div>
            )}
            <Link
              to="/swarm"
              className="block font-mono text-[11px] text-primary hover:underline pt-1"
            >
              {t("browse.discover.openSwarm")}
            </Link>
          </Panel>

          {/* Recently published */}
          <Panel className="p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-ink">
                <Radio className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                {t("browse.discover.recent")}
              </div>
              <span className="font-mono text-[10px] text-primary">
                {recentRail.isNetworkOnly ? t("browse.discover.socialLe2") : t("browse.discover.relayStream")}
              </span>
            </div>
            {recentRail.items.length === 0 ? (
              <p className="font-mono text-[11px] text-ink-faint py-2">
                {t("browse.discover.waiting")}
              </p>
            ) : (
              <ul className="divide-y divide-edge/70">
                {recentRail.items.map(({ m, social }) => (
                  <li key={m.event.id} className="py-2.5 first:pt-0 last:pb-0 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 font-mono text-[10px] min-w-0">
                        <PublisherBadge pubkey={m.event.pubkey} relation={social} compact />
                        <span className="text-ink-faint shrink-0">
                          · {relativeTime(m.event.created_at)}
                        </span>
                      </div>
                      <Link
                        to={`/model/${m.infoHashHex}`}
                        className="font-mono text-xs text-ink hover:text-primary block truncate mt-0.5"
                        title={m.title}
                      >
                        {m.title}
                      </Link>
                    </div>
                    {m.totalSize > 0 && (
                      <span className="rounded border border-edge bg-panel-subtle px-1.5 py-0.5 font-mono text-[10px] text-ink-dim shrink-0 tabular-nums">
                        {humanSize(m.totalSize)}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </aside>
      </div>

      {/* Archive Index dense table below cards view */}
      {view === "cards" && slice.length > 0 && (
        <section className="space-y-2.5 pt-2">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-primary" aria-hidden="true" />
              <h2 className="font-display text-base font-bold text-ink">{t("browse.discover.archiveIndex")}</h2>
            </div>
            <div className="flex items-center gap-3 font-mono text-[11px] text-ink-faint">
              <span>
                {t("browse.discover.showingPrefix")} {slice.length} {t("browse.discover.showingOf")} {sortedOfType.length}
                {feed.hasMore ? "+" : ""} {type === "dataset" ? t("browse.discover.kindDatasets") : t("browse.discover.kindModels")}
              </span>
              <Link to="/search" className="text-primary hover:underline">
                {t("browse.discover.fullSearch")}
              </Link>
            </div>
          </div>
          <ArchiveTable rows={slice} label={t("browse.discover.archiveIndex")} />
        </section>
      )}
    </main>
  );
}
