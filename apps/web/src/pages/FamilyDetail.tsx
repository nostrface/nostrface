/**
 * FamilyDetail — Dedicated Model Family Dossier (/families/:familyId).
 * Curated view for each major open-weight architecture family (DeepSeek, Qwen,
 * Llama, Mistral, Gemma, GLM, FLUX, Phi) with live telemetry, survival bar,
 * sibling switcher, 3D Forest & Swarm Galaxy deep links, and filtered archive table.
 */
import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, GitBranch, Orbit, SlidersHorizontal } from "lucide-react";
import { useModelFeed, useSwarmHealth } from "../lib/feed";
import { resolveHealth, healthBucket } from "../lib/health";
import { getSocialRelation, shouldHideAuthor, useSocialGraph } from "../lib/socialGraph";
import {
  classifyFamily,
  FAMILY_BY_ID,
  MAJOR_FAMILIES,
  orgOf,
  type FamilyId,
} from "../lib/families";
import { paginate, sortRows, type Row, type SortKey } from "../lib/facets";
import { humanSize } from "../lib/format";
import { usePageTitle, useT } from "../lib/i18n";
import { LoadingLine, Panel, Segmented } from "../components/ui";
import ArchiveTable from "../components/ArchiveTable";
import Pager from "../components/Pager";
import {
  ACCENT_TEXT,
  FamilyLineageSchematic,
  FamilyMonogram,
  SurvivalBar,
} from "./Families";

type FamilyTab = "all" | "base" | "gguf" | "endangered";

const OFFICIAL_ORGS: Record<FamilyId, readonly string[]> = {
  deepseek: ["deepseek-ai"],
  qwen: ["qwen"],
  llama: ["meta-llama"],
  mistral: ["mistralai"],
  gemma: ["google", "gemma"],
  glm: ["zai-org", "thudm"],
  flux: ["black-forest-labs"],
  phi: ["microsoft"],
  muse: ["meta-models", "trymirai", "orcarouter"],
  nemotron: ["nvidia"],
  hunyuan: ["tencent"],
  minimax: ["minimaxai"],
  kimi: ["moonshotai"],
  olmo: ["allenai"],
  "gpt-oss": ["openai"],
  whisper: ["openai", "distil-whisper"],
};

const FAMILY_SORTS: { value: SortKey; labelKey: string }[] = [
  { value: "seeded", labelKey: "browse.sort.seeded" },
  { value: "liked", labelKey: "browse.sort.liked" },
  { value: "newest", labelKey: "browse.sort.newest" },
  { value: "largest", labelKey: "browse.sort.largest" },
  { value: "smallest", labelKey: "browse.sort.smallest" },
];

export default function FamilyDetail() {
  const { familyId } = useParams<{ familyId: string }>();
  const t = useT();
  const normId = (familyId ?? "").trim().toLowerCase() as FamilyId;
  const family = normId in FAMILY_BY_ID ? FAMILY_BY_ID[normId] : null;

  usePageTitle(family ? `${family.name} — ${t("browse.families.title")}` : t("browse.families.title"));

  const feed = useModelFeed();
  const { models, status, error } = feed;
  const { index } = useSwarmHealth();
  const sg = useSocialGraph();

  const [tab, setTab] = useState<FamilyTab>("all");
  const [sort, setSort] = useState<SortKey>("seeded");
  const [page, setPage] = useState(1);

  const familyRows = useMemo(() => {
    if (!family) return [];
    const seen = new Set<string>();
    const out: Row[] = [];
    for (const m of models) {
      if (m.type !== "model") continue;
      const pk = m.event.pubkey.toLowerCase();
      if (pk && shouldHideAuthor(pk)) continue;
      if (classifyFamily(m) !== family.id) continue;
      const ih = m.infoHashHex.toLowerCase();
      if (seen.has(ih)) continue;
      seen.add(ih);
      out.push({
        m,
        health: resolveHealth(m, index),
        social: pk ? getSocialRelation(pk) : undefined,
      });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [family, models, index, sg.version]);

  const stats = useMemo(() => {
    let totalBytes = 0;
    let totalSeeders = 0;
    let seeded = 0;
    let partial = 0;
    let atRisk = 0;
    for (const r of familyRows) {
      totalBytes += r.m.totalSize;
      totalSeeders += r.health.seeders;
      if (r.health.seeders >= 5) seeded += 1;
      else if (r.health.seeders >= 1) partial += 1;
      else atRisk += 1;
    }
    const n = familyRows.length;
    const seededPct = n > 0 ? Math.round((seeded / n) * 100) : 0;
    const partialPct = n > 0 ? Math.round((partial / n) * 100) : 0;
    const atRiskPct = n > 0 ? Math.max(0, 100 - seededPct - partialPct) : 0;
    return { count: n, totalBytes, totalSeeders, seeded, partial, atRisk, seededPct, partialPct, atRiskPct };
  }, [familyRows]);

  const tabCounts = useMemo(() => {
    if (!family) return { all: 0, base: 0, gguf: 0, endangered: 0 };
    const official = OFFICIAL_ORGS[family.id];
    let base = 0;
    let gguf = 0;
    let endangered = 0;
    for (const r of familyRows) {
      const org = orgOf(r.m.modelId);
      if (official.includes(org)) base += 1;
      if (r.m.formats.includes("gguf") || Boolean(r.m.quantization)) gguf += 1;
      if (healthBucket(r.health) === "endangered") endangered += 1;
    }
    return { all: familyRows.length, base, gguf, endangered };
  }, [family, familyRows]);

  const filteredRows = useMemo(() => {
    if (!family) return [];
    const official = OFFICIAL_ORGS[family.id];
    const picked = familyRows.filter((r) => {
      if (tab === "base") return official.includes(orgOf(r.m.modelId));
      if (tab === "gguf") return r.m.formats.includes("gguf") || Boolean(r.m.quantization);
      if (tab === "endangered") return healthBucket(r.health) === "endangered";
      return true;
    });
    return sortRows(picked, {
      q: "",
      type: "model",
      wot: "all",
      ipfs: false,
      format: [],
      size: [],
      license: [],
      health: [],
      arch: [],
      quant: [],
      family: [family.id],
      org: [],
      sort,
      per: 25,
      page: 1,
    });
  }, [family, familyRows, tab, sort]);

  const PER = 25;
  const paged = paginate(filteredRows, PER, page);

  if (!family) {
    return (
      <main className="mx-auto max-w-xl px-4 py-20 text-center space-y-4">
        <div className="font-mono text-xs uppercase tracking-widest text-primary">
          {t("browse.families.eyebrow")}
        </div>
        <h1 className="font-display text-2xl font-bold text-ink">
          {t("browse.families.notFound")}
        </h1>
        <Link
          to="/families"
          className="ow-btn-primary inline-flex items-center gap-2 rounded bg-primary px-4 py-2 font-mono text-xs font-semibold uppercase tracking-wider text-on-primary hover:bg-primary-hover"
        >
          <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
          {t("browse.families.backToAtlas")}
        </Link>
      </main>
    );
  }

  const forestHref = `/discover/3d?q=${encodeURIComponent(family.forestQuery)}`;
  const galaxyHref = `/swarm/3d?q=${encodeURIComponent(family.forestQuery)}`;
  const searchHref = `/search?type=model&family=${encodeURIComponent(family.id)}`;

  return (
    <main className="mx-auto max-w-[1440px] px-4 sm:px-6 py-6 sm:py-8 space-y-6">
      {/* Breadcrumb + Sibling Family Switcher */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <Link
          to="/families"
          className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-primary hover:underline"
        >
          <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
          <span>{t("browse.families.backToAtlas")}</span>
        </Link>

        <nav
          aria-label={t("browse.families.majorTitle")}
          className="flex items-center gap-1.5 flex-wrap"
        >
          {MAJOR_FAMILIES.map((f) => {
            const active = f.id === family.id;
            return (
              <Link
                key={f.id}
                to={`/families/${f.id}`}
                onClick={() => {
                  setTab("all");
                  setPage(1);
                }}
                aria-current={active ? "page" : undefined}
                className={`rounded border px-2.5 py-1 font-mono text-[11px] font-semibold transition-colors ${
                  active
                    ? "border-primary bg-primary-tint text-primary"
                    : "border-edge bg-panel-subtle text-ink-dim hover:border-edge-strong hover:text-ink"
                }`}
              >
                {f.name}
              </Link>
            );
          })}
        </nav>
      </div>

      {/* Family Hero */}
      <Panel className="p-5 sm:p-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
        <div className="lg:col-span-8 space-y-3.5">
          <div className="flex items-center gap-3.5">
            <div className="w-12 h-12 rounded border border-edge-strong bg-panel-subtle flex items-center justify-center shrink-0">
              <FamilyMonogram id={family.id} accent={family.accent} />
            </div>
            <div className="min-w-0">
              <div className={`font-mono text-[11px] font-semibold uppercase tracking-widest ${ACCENT_TEXT[family.accent]}`}>
                {family.archBadge}
              </div>
              <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-ink">
                {family.name}
              </h1>
            </div>
          </div>

          <p className="font-mono text-xs sm:text-[13px] leading-relaxed text-ink-dim max-w-2xl">
            {t(family.blurbKey)}
          </p>

          <div className="flex items-center gap-2.5 flex-wrap pt-1">
            <Link
              to={forestHref}
              className="ow-btn-primary inline-flex items-center gap-2 rounded bg-primary px-4 py-2 font-mono text-xs font-semibold uppercase tracking-wider text-on-primary hover:bg-primary-hover transition-colors"
            >
              <GitBranch className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{t("browse.families.enterForest")}</span>
            </Link>
            <Link
              to={galaxyHref}
              className="ow-btn-secondary inline-flex items-center gap-2 rounded border border-edge-strong bg-panel-subtle px-3.5 py-2 font-mono text-xs font-semibold uppercase tracking-wider text-ink hover:border-primary hover:text-primary transition-colors"
            >
              <Orbit className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
              <span>{t("shell.nav.galaxy3d")}</span>
            </Link>
            <Link
              to={searchHref}
              className="ow-btn-secondary inline-flex items-center gap-2 rounded border border-edge-strong bg-panel-subtle px-3.5 py-2 font-mono text-xs font-semibold uppercase tracking-wider text-ink-dim hover:border-primary hover:text-primary transition-colors"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{t("browse.families.facetedSearch")}</span>
            </Link>
          </div>
        </div>

        {/* Right telemetry + lineage schematic */}
        <div className="lg:col-span-4 space-y-3 rounded border border-edge bg-panel-subtle p-4">
          <FamilyLineageSchematic schematic={family.schematic} accent={family.accent} />
          <div className="grid grid-cols-3 gap-2 pt-2 border-t border-edge font-mono tabular-nums text-center">
            <div>
              <div className="text-base font-bold text-ink">{stats.count.toLocaleString()}</div>
              <div className="text-[10px] uppercase tracking-wider text-ink-faint">
                {t("browse.families.statArchives")}
              </div>
            </div>
            <div>
              <div className="text-base font-bold text-ink">
                {stats.count > 0 ? humanSize(stats.totalBytes) : "0 B"}
              </div>
              <div className="text-[10px] uppercase tracking-wider text-ink-faint">
                {t("browse.families.statVolume")}
              </div>
            </div>
            <div>
              <div className="text-base font-bold text-ok">{stats.totalSeeders.toLocaleString()}</div>
              <div className="text-[10px] uppercase tracking-wider text-ink-faint">
                {t("browse.families.statSeeders")}
              </div>
            </div>
          </div>
          <div className="space-y-1">
            <SurvivalBar
              seededPct={stats.seededPct}
              partialPct={stats.partialPct}
              atRiskPct={stats.atRiskPct}
              label={`${family.name}: ${stats.seededPct}% seeded, ${stats.partialPct}% partial, ${stats.atRiskPct}% at risk`}
            />
            <div className="flex items-center justify-between font-mono text-[10px] text-ink-faint tabular-nums">
              <span className="text-ok">{stats.seededPct}% {t("browse.families.legendSeeded")}</span>
              <span className="text-warn">{stats.partialPct}% {t("browse.families.legendPartial")}</span>
              <span className="text-danger">{stats.atRiskPct}% {t("browse.families.legendAtRisk")}</span>
            </div>
          </div>
        </div>
      </Panel>

      {(status === "connecting" || status === "degraded") && models.length === 0 && (
        <Panel className="p-4">
          <LoadingLine text={t("browse.discover.loadingEvents")} />
        </Panel>
      )}

      {error && (
        <Panel className="p-4 border-danger/50 bg-danger-tint font-mono text-xs text-danger break-all">
          {error}
        </Panel>
      )}

      {/* Filter Toolbar */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <Segmented<FamilyTab>
          ariaLabel={t("browse.families.filterTabsAria")}
          value={tab}
          onChange={(next) => {
            setTab(next);
            setPage(1);
          }}
          options={[
            { value: "all", label: `${t("browse.families.tabAll")} (${tabCounts.all})` },
            { value: "base", label: `${t("browse.families.tabBase")} (${tabCounts.base})` },
            { value: "gguf", label: `${t("browse.families.tabQuants")} (${tabCounts.gguf})` },
            { value: "endangered", label: `${t("browse.families.tabEndangered")} (${tabCounts.endangered})` },
          ]}
        />

        <label className="inline-flex items-center gap-2 font-mono text-[11px] text-ink-dim">
          <span className="uppercase tracking-wider text-[10px] text-ink-faint">
            {t("browse.sort.label")}
          </span>
          <select
            value={sort}
            onChange={(e) => {
              setSort(e.target.value as SortKey);
              setPage(1);
            }}
            className="ow-select"
            aria-label={t("browse.sort.aria")}
          >
            {FAMILY_SORTS.map((o) => (
              <option key={o.value} value={o.value}>
                {t(o.labelKey)}
              </option>
            ))}
          </select>
        </label>
      </div>

      {/* Results Table */}
      {paged.slice.length > 0 ? (
        <>
          <ArchiveTable
            rows={paged.slice}
            getRelation={(pk) => getSocialRelation(pk)}
            label={`${family.name} archives`}
          />
          <Pager
            page={paged.page}
            pages={paged.pages}
            per={PER}
            total={filteredRows.length}
            hasMore={feed.hasMore}
            loadingOlder={feed.loadingOlder}
            onPage={(p) => setPage(p)}
            onLoadOlder={() => void feed.loadOlder()}
          />
        </>
      ) : status !== "connecting" ? (
        <Panel className="p-8 text-center font-mono text-xs text-ink-dim space-y-2">
          <div>{t("browse.families.emptyTab")}</div>
          {tab !== "all" && (
            <button
              type="button"
              onClick={() => setTab("all")}
              className="text-primary font-semibold hover:underline cursor-pointer"
            >
              {t("browse.families.showAll")}
            </button>
          )}
        </Panel>
      ) : null}
    </main>
  );
}
