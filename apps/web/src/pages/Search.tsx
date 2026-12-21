/**
 * Search — OpenWeights v2 Terminal Archive.
 * Left sidebar facets with checkboxes + disjunctive counts (collapsible on mobile),
 * nostr-social-graph WoT distance filter, terminal search bar, removable active
 * filter chips, Cards | Table toggle, sort, and client-side + relay pagination.
 */
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { LayoutGrid, SlidersHorizontal, Table2, X } from "lucide-react";
import { useModelFeed, useSwarmHealth } from "../lib/feed";
import { resolveHealth } from "../lib/health";
import {
  getSocialRelation,
  shouldHideAuthor,
  useSocialGraph,
  type SocialRelation,
} from "../lib/socialGraph";
import {
  FORMAT_FACETS,
  HEALTH_FACETS,
  SIZE_BUCKETS,
  SORTS,
  WOT_FACETS,
  applyFacets,
  baseRows,
  facetCounts,
  hardwareCounts,
  ipfsCount,
  paginate,
  readFacetState,
  textScore,
  wotCounts,
  writeFacetState,
  type FacetState,
  type FacetType,
  type ListFacetKey,
  type Row,
  type SortKey,
} from "../lib/facets";
import {
  FAMILY_BY_ID,
  LAB_BY_ID,
  MAJOR_FAMILIES,
  canonicalOrgOf,
  type FamilyId,
  type LabId,
} from "../lib/families";
import { LoadingLine, Panel, Segmented, StatusDot } from "../components/ui";
import ModelCard from "../components/ModelCard";
import ArchiveTable from "../components/ArchiveTable";
import HardwareFitBar from "../components/HardwareFitBar";
import Pager from "../components/Pager";
import { tCount, usePageTitle, useT } from "../lib/i18n";

type ViewMode = "table" | "cards";

const SIZE_LABEL_KEYS = Object.fromEntries(SIZE_BUCKETS.map((b) => [b.value, b.label]));
const WOT_LABEL_KEYS = Object.fromEntries(WOT_FACETS.map((w) => [w.value, w.label]));

const HEALTH_TONE: Record<string, string> = {
  immortal: "text-ok",
  vulnerable: "text-warn",
  endangered: "text-danger",
  unknown: "text-ink-faint",
};

export default function Search() {
  const t = useT();
  usePageTitle(t("browse.search.title"));
  const [params, setParams] = useSearchParams();
  const s = readFacetState(params);
  const feed = useModelFeed();
  const { models, status, error } = feed;
  const { index } = useSwarmHealth();
  const sg = useSocialGraph();
  const [view, setView] = useState<ViewMode>("table");
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  const update = (patch: Partial<FacetState>, resetPage = true) => {
    const next = { ...s, ...patch };
    if (resetPage && patch.page === undefined) next.page = 1;
    setParams(writeFacetState(next), { replace: true });
  };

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

  const rows: Row[] = useMemo(() => {
    const out: Row[] = [];
    for (const m of models) {
      const pk = m.event.pubkey.toLowerCase();
      if (pk && shouldHideAuthor(pk)) continue;
      out.push({
        m,
        health: resolveHealth(m, index),
        social: pk ? relationByPubkey.get(pk) : undefined,
      });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [models, index, relationByPubkey, sg.version]);

  const typeCounts = useMemo(() => {
    const c = { all: 0, model: 0, dataset: 0 };
    for (const r of rows) {
      if (textScore(r.m, s.q) <= 0) continue;
      c.all += 1;
      c[r.m.type] += 1;
    }
    return c;
  }, [rows, s.q]);

  const wotFacetCounts = useMemo(() => wotCounts(rows, s), [rows, params]); // eslint-disable-line react-hooks/exhaustive-deps
  const ipfsMirrorCount = useMemo(() => ipfsCount(rows, s), [rows, params]); // eslint-disable-line react-hooks/exhaustive-deps
  const hwTierCounts = useMemo(() => hardwareCounts(rows, s), [rows, params]); // eslint-disable-line react-hooks/exhaustive-deps

  const results = useMemo(() => applyFacets(rows, s), [rows, params]); // eslint-disable-line react-hooks/exhaustive-deps
  const { slice, pages, page } = paginate(results, s.per, s.page);

  const dynamicOptions = (key: "license" | "arch" | "quant" | "org"): string[] => {
    if (key === "org") {
      const freq = new Map<string, number>();
      for (const r of baseRows(rows, s)) {
        const v = canonicalOrgOf(r.m.modelId);
        if (v) freq.set(v, (freq.get(v) ?? 0) + 1);
      }
      const top = [...freq.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 16)
        .map(([k]) => k);
      const out = new Set<string>([...s.org, ...top]);
      return [...out];
    }
    const set = new Set<string>(s[key]);
    for (const r of baseRows(rows, s)) {
      const v =
        key === "license"
          ? r.m.license
          : key === "arch"
            ? r.m.architecture
            : r.m.quantization;
      if (v) set.add(v);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  };

  const toggle = (key: ListFacetKey, value: string) => {
    const cur = s[key];
    update({
      [key]: cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value],
    });
  };

  const facetLabel = (key: ListFacetKey, value: string): string => {
    if (key === "size") return t(SIZE_LABEL_KEYS[value] ?? value);
    if (key === "health") return t(`browse.health.${value}`);
    if (key === "format") return t(`browse.format.${value}`);
    if (key === "family") return FAMILY_BY_ID[value as FamilyId]?.name ?? value;
    if (key === "org") return LAB_BY_ID[value as LabId]?.name ?? value;
    return value;
  };

  const activeChips: { key: ListFacetKey; value: string; label: string }[] = [
    ...s.family.map((v) => ({ key: "family" as const, value: v, label: facetLabel("family", v) })),
    ...s.org.map((v) => ({ key: "org" as const, value: v, label: facetLabel("org", v) })),
    ...s.format.map((v) => ({ key: "format" as const, value: v, label: facetLabel("format", v) })),
    ...s.size.map((v) => ({ key: "size" as const, value: v, label: facetLabel("size", v) })),
    ...s.license.map((v) => ({ key: "license" as const, value: v, label: v })),
    ...s.health.map((v) => ({ key: "health" as const, value: v, label: facetLabel("health", v) })),
    ...s.arch.map((v) => ({ key: "arch" as const, value: v, label: v })),
    ...s.quant.map((v) => ({ key: "quant" as const, value: v, label: v })),
  ];

  const hasActiveFilters =
    activeChips.length > 0 || s.type !== "all" || s.wot !== "all" || s.ipfs;
  const activeFilterCount =
    activeChips.length +
    (s.type !== "all" ? 1 : 0) +
    (s.wot !== "all" ? 1 : 0) +
    (s.ipfs ? 1 : 0);

  const clearAll = () =>
    update({
      type: "all",
      wot: "all",
      ipfs: false,
      format: [],
      size: [],
      license: [],
      health: [],
      arch: [],
      quant: [],
      family: [],
      org: [],
    });

  const [advanceFrom, setAdvanceFrom] = useState<number | null>(null);
  useEffect(() => {
    if (advanceFrom === null) return;
    if (results.length > advanceFrom * s.per) update({ page: advanceFrom + 1 }, false);
    setAdvanceFrom(null);
  }, [results]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadOlder = async () => {
    const added = await feed.loadOlder();
    if (added > 0) setAdvanceFrom(page);
  };

  const dot = status === "open" ? "online" : status === "error" ? "offline" : "connecting";

  return (
    <main className="mx-auto max-w-[1440px] px-4 sm:px-6 py-6">
      <div className="grid grid-cols-1 lg:grid-cols-[260px_1fr] gap-5 items-start">
        {/* Mobile filter toggle */}
        <div className="lg:hidden flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setMobileFiltersOpen((v) => !v)}
            className="inline-flex items-center gap-2 rounded border border-edge-strong bg-panel px-3 py-2 font-mono text-xs font-semibold uppercase tracking-wider text-ink"
            aria-expanded={mobileFiltersOpen}
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
            {activeFilterCount > 0
              ? t("browse.search.filtersCount", { count: activeFilterCount })
              : t("browse.search.filters")}
          </button>
          <Segmented<FacetType>
            ariaLabel={t("browse.discover.artifactType")}
            value={s.type}
            onChange={(type) =>
              update({
                type,
                ...(type === "dataset" ? { arch: [], quant: [], family: [] } : {}),
              })
            }
            options={[
              { value: "all", label: t("browse.count.all", { count: typeCounts.all, more: "" }) },
              { value: "model", label: t("browse.count.models", { count: typeCounts.model, more: "" }) },
              { value: "dataset", label: t("browse.count.datasets", { count: typeCounts.dataset, more: "" }) },
            ]}
          />
        </div>

        {/* Left Sidebar Facets */}
        <aside
          aria-label={t("browse.search.filtersAria")}
          className={`${mobileFiltersOpen ? "block" : "hidden"} lg:block min-w-0`}
        >
          <Panel className="p-4 space-y-4 min-w-0 overflow-hidden">
            <div className="flex items-center justify-between border-b border-edge pb-3">
              <div className="flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-widest text-ink">
                <SlidersHorizontal className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                {t("browse.search.filters")}
              </div>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={clearAll}
                  className="font-mono text-[11px] text-primary hover:underline cursor-pointer"
                >
                  {t("browse.search.clearAll")}
                </button>
              )}
            </div>

            {/* Type (All / Model / Dataset) */}
            <fieldset className="min-w-0 space-y-1.5 border-b border-edge pb-4">
              <legend className="font-mono text-[10px] font-semibold uppercase tracking-widest text-ink-faint mb-2">
                {t("browse.search.type")}
              </legend>
              {(["all", "model", "dataset"] as const).map((kind) => {
                const checked = s.type === kind;
                const count = typeCounts[kind];
                const label =
                  kind === "all"
                    ? t("browse.search.all")
                    : kind === "model"
                      ? t("browse.type.model")
                      : t("browse.type.dataset");
                return (
                  <label
                    key={kind}
                    className="flex items-center justify-between gap-2 py-1 px-1.5 rounded hover:bg-panel-elevated/70 cursor-pointer font-mono text-xs"
                  >
                    <span className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="artifact-type"
                        checked={checked}
                        onChange={() =>
                          update({
                            type: kind,
                            ...(kind === "dataset" ? { arch: [], quant: [], family: [] } : {}),
                          })
                        }
                        className="accent-primary"
                      />
                      <span className={checked ? "text-ink font-semibold" : "text-ink-dim"}>
                        {label}
                      </span>
                    </span>
                    <span className="text-[11px] text-ink-faint tabular-nums">
                      {count}
                      {feed.hasMore && !s.q.trim() ? "+" : ""}
                    </span>
                  </label>
                );
              })}
            </fieldset>

            {/* Mirrors (IPFS fallback) */}
            <fieldset className="min-w-0 space-y-1.5 border-b border-edge pb-4">
              <legend
                className="font-mono text-[10px] font-semibold uppercase tracking-widest text-ink-faint mb-2"
                title={t("browse.search.mirrorsTitle")}
              >
                {t("browse.search.mirrors")}
              </legend>
              <label className="flex items-center justify-between gap-2 py-1 px-1.5 rounded hover:bg-panel-elevated/70 cursor-pointer font-mono text-xs">
                <span className="flex items-center gap-2 min-w-0">
                  <input
                    type="checkbox"
                    checked={s.ipfs}
                    onChange={() => update({ ipfs: !s.ipfs })}
                    className="rounded accent-primary shrink-0"
                  />
                  <span
                    className={`truncate ${ipfsMirrorCount === 0 && !s.ipfs ? "opacity-50" : ""} ${
                      s.ipfs ? "text-info font-semibold" : "text-ink-dim"
                    }`}
                  >
                    {t("browse.search.ipfsMirror")}
                  </span>
                </span>
                <span className="text-[11px] text-ink-faint tabular-nums shrink-0">
                  {ipfsMirrorCount}
                </span>
              </label>
            </fieldset>

            {/* Social Graph (Web-of-Trust follow distance) */}
            <fieldset className="min-w-0 space-y-1.5 border-b border-edge pb-4">
              <legend
                className="font-mono text-[10px] font-semibold uppercase tracking-widest text-ink-faint mb-2"
                title={t("browse.search.socialTitle")}
              >
                {t("browse.search.social")}
              </legend>
              {WOT_FACETS.map((opt) => {
                const checked = s.wot === opt.value;
                const count = wotFacetCounts[opt.value];
                return (
                  <label
                    key={opt.value}
                    className="flex items-center justify-between gap-2 py-1 px-1.5 rounded hover:bg-panel-elevated/70 cursor-pointer font-mono text-xs"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <input
                        type="radio"
                        name="wot-scope"
                        checked={checked}
                        onChange={() => update({ wot: opt.value })}
                        className="accent-primary shrink-0"
                      />
                      <span
                        className={`truncate ${count === 0 && !checked ? "opacity-50" : ""} ${
                          checked ? "text-ink font-semibold" : "text-ink-dim"
                        }`}
                      >
                        {t(opt.label)}
                      </span>
                    </span>
                    <span className="text-[11px] text-ink-faint tabular-nums shrink-0">
                      {count}
                    </span>
                  </label>
                );
              })}
            </fieldset>

            <FacetCheckboxGroup
              title={t("browse.search.format")}
              options={[...FORMAT_FACETS]}
              labels={Object.fromEntries(FORMAT_FACETS.map((f) => [f, t(`browse.format.${f}`)]))}
              selected={s.format}
              counts={facetCounts(rows, s, "format")}
              onToggle={(v) => toggle("format", v)}
            />

            <FacetCheckboxGroup
              title={t("browse.search.size")}
              options={SIZE_BUCKETS.map((b) => b.value)}
              labels={Object.fromEntries(SIZE_BUCKETS.map((b) => [b.value, t(b.label)]))}
              selected={s.size}
              counts={facetCounts(rows, s, "size")}
              onToggle={(v) => toggle("size", v)}
            />

            <FacetCheckboxGroup
              title={t("browse.search.health")}
              options={HEALTH_FACETS}
              labels={Object.fromEntries(HEALTH_FACETS.map((h) => [h, t(`browse.health.${h}`)]))}
              selected={s.health}
              counts={facetCounts(rows, s, "health")}
              onToggle={(v) => toggle("health", v)}
              toneMap={HEALTH_TONE}
              hint={t("browse.search.healthHint")}
            />

            <FacetCheckboxGroup
              title={t("browse.search.license")}
              options={dynamicOptions("license")}
              selected={s.license}
              counts={facetCounts(rows, s, "license")}
              onToggle={(v) => toggle("license", v)}
              hideZero
            />

            {s.type !== "dataset" && (
              <>
                <FacetCheckboxGroup
                  title={t("browse.search.family")}
                  options={MAJOR_FAMILIES.map((f) => f.id)}
                  labels={Object.fromEntries(MAJOR_FAMILIES.map((f) => [f.id, f.name]))}
                  selected={s.family}
                  counts={facetCounts(rows, s, "family")}
                  onToggle={(v) => toggle("family", v)}
                />
                <FacetCheckboxGroup
                  title={t("browse.search.architecture")}
                  options={dynamicOptions("arch")}
                  selected={s.arch}
                  counts={facetCounts(rows, s, "arch")}
                  onToggle={(v) => toggle("arch", v)}
                  hideZero
                />
                <FacetCheckboxGroup
                  title={t("browse.search.quantization")}
                  options={dynamicOptions("quant")}
                  selected={s.quant}
                  counts={facetCounts(rows, s, "quant")}
                  onToggle={(v) => toggle("quant", v)}
                  hideZero
                />
              </>
            )}

            <FacetCheckboxGroup
              title={t("browse.search.org")}
              options={dynamicOptions("org")}
              labels={Object.fromEntries(
                Object.values(LAB_BY_ID).map((l) => [l.id, l.name]),
              )}
              selected={s.org}
              counts={facetCounts(rows, s, "org")}
              onToggle={(v) => toggle("org", v)}
              hideZero
            />
          </Panel>
        </aside>

        {/* Main Search Workspace */}
        <section className="space-y-4 min-w-0">
          {/* Terminal search bar */}
          <form onSubmit={(e) => e.preventDefault()} role="search">
            <div className="flex items-center gap-2.5 rounded border border-edge-strong bg-panel px-3.5 focus-within:border-primary transition-colors">
              <span className="font-mono text-sm font-bold text-primary select-none">&gt;</span>
              <input
                value={s.q}
                onChange={(e) => update({ q: e.target.value })}
                placeholder={
                  s.type === "dataset"
                    ? t("browse.search.placeholderDataset")
                    : s.type === "model"
                      ? t("browse.search.placeholderModel")
                      : t("browse.search.placeholderAll")
                }
                aria-label={t("browse.search.queryAria")}
                className="flex-1 min-w-0 bg-transparent py-2.5 font-mono text-sm text-ink placeholder:text-ink-faint focus:outline-none"
              />
              {s.q && (
                <button
                  type="button"
                  onClick={() => update({ q: "" })}
                  className="text-ink-faint hover:text-ink cursor-pointer"
                  aria-label={t("browse.search.clearQuery")}
                >
                  <X className="w-4 h-4" />
                </button>
              )}
              <span className="hidden sm:inline font-mono text-[10px] uppercase tracking-widest text-ink-faint border-l border-edge pl-3">
                KIND:2003
              </span>
            </div>
          </form>

          {/* Prominent Type switcher (All | Models | Datasets) + active chips + sort + view */}
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2.5 flex-wrap">
              <Segmented<FacetType>
                ariaLabel={t("browse.search.typeAria")}
                value={s.type}
                onChange={(v) => update({ type: v })}
                options={[
                  { value: "all", label: t("browse.count.all", { count: typeCounts.all, more: "" }) },
                  { value: "model", label: t("browse.count.models", { count: typeCounts.model, more: "" }) },
                  { value: "dataset", label: t("browse.count.datasets", { count: typeCounts.dataset, more: "" }) },
                ]}
              />
              {(ipfsMirrorCount > 0 || s.ipfs) && (
                <button
                  type="button"
                  onClick={() => update({ ipfs: !s.ipfs })}
                  aria-pressed={s.ipfs}
                  className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider transition-colors cursor-pointer ${
                    s.ipfs
                      ? "border-info bg-info-tint text-info"
                      : "border-edge-strong bg-panel text-ink-dim hover:border-info/60 hover:text-info"
                  }`}
                  title={s.ipfs ? t("browse.search.clearIpfs") : t("browse.search.onlyIpfs")}
                >
                  <span>IPFS</span>
                  <span className="tabular-nums opacity-80">({ipfsMirrorCount})</span>
                  {s.ipfs && <X className="w-3 h-3" aria-hidden="true" />}
                </button>
              )}
              {s.wot !== "all" && (
                <button
                  type="button"
                  onClick={() => update({ wot: "all" })}
                  className="inline-flex items-center gap-1 rounded border border-info/50 bg-info-tint px-2 py-0.5 font-mono text-[11px] font-semibold text-info hover:bg-info hover:text-on-primary transition-colors cursor-pointer"
                  title={t("browse.search.removeSocial")}
                >
                  {t(WOT_LABEL_KEYS[s.wot] ?? s.wot)}
                  <X className="w-3 h-3" aria-hidden="true" />
                </button>
              )}
              {activeChips.map((chip) => (
                <button
                  key={`${chip.key}:${chip.value}`}
                  type="button"
                  onClick={() => toggle(chip.key, chip.value)}
                  className="inline-flex items-center gap-1 rounded border border-primary/50 bg-primary-tint px-2 py-0.5 font-mono text-[11px] text-primary hover:bg-primary hover:text-on-primary transition-colors cursor-pointer"
                  title={t("browse.search.removeFilter", { label: chip.label })}
                >
                  {chip.label}
                  <X className="w-3 h-3" aria-hidden="true" />
                </button>
              ))}
              <span className="font-mono text-xs text-ink-dim tabular-nums">
                {tCount("browse.search.results", results.length)}
                {s.q.trim() ? t("browse.search.resultsFor", { query: s.q.trim() }) : ""}
              </span>
              {status === "connecting" ? (
                <LoadingLine text={t("browse.search.querying")} />
              ) : (
                <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-ink-faint">
                  <StatusDot state={dot} />
                  {t(`browse.feed.${status}`)}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2.5 flex-wrap">
              <label className="inline-flex items-center gap-2 font-mono text-[11px] text-ink-dim">
                <span className="uppercase tracking-wider text-[10px] text-ink-faint">{t("browse.sort.label")}</span>
                <select
                  value={s.sort}
                  onChange={(e) => update({ sort: e.target.value as SortKey })}
                  className="ow-select"
                  aria-label={t("browse.sort.aria")}
                >
                  {SORTS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {t(o.label)}
                    </option>
                  ))}
                </select>
              </label>
              <Segmented<ViewMode>
                ariaLabel={t("browse.search.viewMode")}
                value={view}
                onChange={setView}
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
                ]}
              />
            </div>
          </div>

          {s.type !== "dataset" && (
            <HardwareFitBar
              value={s.hw ?? null}
              counts={hwTierCounts}
              onChange={(next) => update({ hw: next })}
            />
          )}

          {error && (
            <Panel className="p-4 border-danger/50 bg-danger-tint font-mono text-xs text-danger break-all">
              {error}
            </Panel>
          )}

          {status !== "error" && status !== "connecting" && results.length === 0 && (
            <Panel className="p-10 text-center space-y-2">
              <p className="font-display text-sm font-semibold text-ink">
                {models.length === 0
                  ? t("browse.search.emptyRelays")
                  : s.type === "dataset"
                    ? t("browse.search.emptyDatasets")
                    : s.type === "model"
                      ? t("browse.search.emptyModels")
                      : t("browse.search.emptyArchives")}
              </p>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={clearAll}
                  className="font-mono text-xs text-primary hover:underline cursor-pointer"
                >
                  {t("browse.search.reset")}
                </button>
              )}
            </Panel>
          )}

          {slice.length > 0 &&
            (view === "table" ? (
              <ArchiveTable rows={slice} label={t("browse.search.resultsLabel")} />
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {slice.map((r) => (
                  <ModelCard
                    key={r.m.event.id}
                    m={r.m}
                    health={r.health}
                    followed={Boolean(r.social?.isFollowed)}
                    relation={r.social}
                  />
                ))}
              </div>
            ))}

          {(results.length > 0 || feed.hasMore) && (
            <Pager
              page={page}
              pages={pages}
              per={s.per}
              total={results.length}
              hasMore={feed.hasMore}
              loadingOlder={feed.loadingOlder}
              onPage={(p) => update({ page: p }, false)}
              onPer={(n) => update({ per: n })}
              onLoadOlder={loadOlder}
            />
          )}
        </section>
      </div>
    </main>
  );
}

function FacetCheckboxGroup({
  title,
  options,
  labels,
  selected,
  counts,
  onToggle,
  toneMap,
  hint,
  hideZero = false,
}: {
  title: string;
  options: string[];
  labels?: Record<string, string>;
  selected: string[];
  counts: Map<string, number>;
  onToggle: (v: string) => void;
  toneMap?: Record<string, string>;
  hint?: string;
  hideZero?: boolean;
}) {
  const visible = hideZero
    ? options.filter((o) => (counts.get(o) ?? 0) > 0 || selected.includes(o))
    : options;
  if (visible.length === 0) return null;
  return (
    <fieldset className="min-w-0 space-y-1 border-b border-edge pb-4 last:border-b-0 last:pb-0">
      <legend
        className="font-mono text-[10px] font-semibold uppercase tracking-widest text-ink-faint mb-2"
        title={hint}
      >
        {title}
      </legend>
      {visible.map((o) => {
        const checked = selected.includes(o);
        const count = counts.get(o) ?? 0;
        const tone = toneMap?.[o] ?? (checked ? "text-ink font-semibold" : "text-ink-dim");
        const label = labels?.[o] ?? o;
        return (
          <label
            key={o}
            className="flex w-full min-w-0 items-center justify-between gap-2 py-1 px-1.5 rounded hover:bg-panel-elevated/70 cursor-pointer font-mono text-xs"
          >
            <span className="flex items-center gap-2 min-w-0">
              <input
                type="checkbox"
                checked={checked}
                onChange={() => onToggle(o)}
                className="rounded accent-primary shrink-0"
              />
              <span
                title={label}
                className={`truncate ${count === 0 && !checked ? "opacity-50" : ""} ${tone}`}
              >
                {label}
              </span>
            </span>
            <span className="text-[11px] text-ink-faint tabular-nums shrink-0">{count}</span>
          </label>
        );
      })}
    </fieldset>
  );
}
