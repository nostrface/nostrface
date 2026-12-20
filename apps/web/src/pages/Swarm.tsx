/**
 * Swarm — OpenWeights v2 Terminal Archive.
 * Real-time catalog survival from signed kind-2005 tracker-scrape events.
 * Includes: Trusted+claimed / Trusted only toggle, 5 real KPI tiles,
 * survival breakdown stacked bar + 4 clickable bucket tiles, most-endangered table,
 * catalog-by-format breakdown (real data), and interactive Pledge Disk calculator.
 */
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  ArrowDownToLine,
  Box,
  Check,
  Copy,
  Database,
  GitBranch,
  HardDrive,
  Layers,
  Radio,
  ShieldCheck,
} from "lucide-react";
import { HEALTH_THRESHOLDS } from "@nostrface/core";
import { useModelFeed, useSwarmHealth } from "../lib/feed";
import { shouldHideAuthor, useSocialGraph } from "../lib/socialGraph";
import { resolveHealth } from "../lib/health";
import { GIB } from "../lib/facets";
import {
  Badge,
  CopyCommand,
  LoadingLine,
  Panel,
  Segmented,
  StatTile,
} from "../components/ui";
import { TypeBadge } from "../components/HealthBadge";
import { downloadCommandFor, humanSize, relativeTime } from "../lib/format";
import { tCount, usePageTitle, useT } from "../lib/i18n";

type Scope = "all" | "trusted";

const PLEDGE_PRESETS_GB = [50, 100, 500, 1024, 2048];

type SwarmBucket = "immortal" | "vulnerable" | "endangered" | "webseed";

function classifySwarmBucket(seeders: number): SwarmBucket {
  if (seeders >= HEALTH_THRESHOLDS.immortal) return "immortal";
  if (seeders >= HEALTH_THRESHOLDS.vulnerable) return "vulnerable";
  if (seeders >= 1) return "endangered";
  return "webseed";
}

const BUCKET_META: Record<
  SwarmBucket,
  { dot: string; bar: string; text: string; filter: string }
> = {
  immortal: {
    dot: "bg-ok",
    bar: "bg-ok",
    text: "text-ok",
    filter: "immortal",
  },
  vulnerable: {
    dot: "bg-warn",
    bar: "bg-warn",
    text: "text-warn",
    filter: "vulnerable",
  },
  endangered: {
    dot: "bg-danger",
    bar: "bg-danger",
    text: "text-danger",
    filter: "endangered",
  },
  webseed: {
    dot: "bg-info",
    bar: "bg-info/80",
    text: "text-info",
    filter: "endangered",
  },
};

const BUCKETS: SwarmBucket[] = ["immortal", "vulnerable", "endangered", "webseed"];

export default function Swarm() {
  const t = useT();
  usePageTitle(t("account.swarm.title"));
  const { models, status, error } = useModelFeed();
  const { index, status: healthStatus } = useSwarmHealth();
  const [scope, setScope] = useState<Scope>("all");
  const [pledgeGb, setPledgeGb] = useState<number>(500);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const sg = useSocialGraph();
  const followSet = sg.trustedAuthorities;

  const rows = useMemo(() => {
    const seen = new Set<string>();
    const out = [];
    for (const m of models) {
      if (shouldHideAuthor(m.event.pubkey)) continue;
      const k = m.infoHashHex.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      let health = resolveHealth(m, index);
      if (scope === "trusted" && health.source !== "trusted") {
        health = {
          ...health,
          source: "none",
          health: null,
          seeders: 0,
          leechers: 0,
        };
      }
      out.push({ m, health, bucket: classifySwarmBucket(health.seeders) });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [models, index, sg.version, scope]);

  const stats = useMemo(() => {
    const counts: Record<SwarmBucket, number> = {
      immortal: 0,
      vulnerable: 0,
      endangered: 0,
      webseed: 0,
    };
    const formats = new Map<string, { count: number; bytes: number }>();
    const reporters = new Set<string>();
    let bytes = 0;
    let seeders = 0;
    let leechers = 0;
    let trusted = 0;
    let claimed = 0;
    let modelsCount = 0;
    let datasetsCount = 0;
    let latestScrape = 0;

    for (const r of rows) {
      counts[r.bucket] += 1;
      bytes += r.m.totalSize;
      seeders += r.health.seeders;
      leechers += r.health.leechers;
      if (r.health.source === "trusted") trusted += 1;
      if (r.health.source === "claimed") claimed += 1;
      if (r.health.reporter && r.health.scrapedAt) reporters.add(r.health.reporter);
      if (r.health.scrapedAt && r.health.scrapedAt > latestScrape) {
        latestScrape = r.health.scrapedAt;
      }
      if (r.m.type === "dataset") datasetsCount += 1;
      else modelsCount += 1;
      const fmts = r.m.formats.length > 0 ? r.m.formats : ["other"];
      for (const f of fmts) {
        const cur = formats.get(f) ?? { count: 0, bytes: 0 };
        cur.count += 1;
        cur.bytes += r.m.totalSize;
        formats.set(f, cur);
      }
    }

    const formatList = [...formats.entries()]
      .map(([name, v]) => ({ name, ...v }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);

    return {
      counts,
      bytes,
      seeders,
      leechers,
      trusted,
      claimed,
      modelsCount,
      datasetsCount,
      scrapers: reporters.size,
      latestScrape,
      formatList,
    };
  }, [rows]);

  // Most endangered: active 1-2 seeder swarms first (closest to dying), then WebSeed-only archives
  const endangeredAll = useMemo(
    () =>
      rows
        .filter((r) => r.bucket === "endangered" || r.bucket === "webseed")
        .sort(
          (a, b) =>
            Number(a.bucket === "webseed") - Number(b.bucket === "webseed") ||
            a.health.seeders - b.health.seeders ||
            b.m.totalSize - a.m.totalSize,
        ),
    [rows],
  );

  const endangeredTop = endangeredAll.slice(0, 10);

  // Client-side Pledge Disk simulator: greedily selects endangered/unknown items that fit budget
  const pledged = useMemo(() => {
    const budgetBytes = pledgeGb * GIB;
    let used = 0;
    const picked: typeof endangeredAll = [];
    for (const r of endangeredAll) {
      const sz = Math.max(0, r.m.totalSize);
      if (used + sz <= budgetBytes) {
        picked.push(r);
        used += sz;
      }
    }
    return { picked, used, budgetBytes };
  }, [endangeredAll, pledgeGb]);

  const pledgeCmd = useMemo(() => {
    const budget =
      pledgeGb >= 1024
        ? `${(pledgeGb / 1024).toFixed(pledgeGb % 1024 === 0 ? 0 : 1)}T`
        : `${pledgeGb}G`;
    return `nf pledge --disk ${budget} --upload-limit 5M`;
  }, [pledgeGb]);

  const copySeed = async (id: string, cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1500);
    } catch {
      /* denied */
    }
  };

  const total = rows.length;
  const bucketLabel = (b: SwarmBucket) => t(`account.swarm.bucket.${b}`);
  const bucketRule = (b: SwarmBucket) => {
    if (b === "immortal") return t("account.swarm.rule.immortal", { count: HEALTH_THRESHOLDS.immortal });
    if (b === "vulnerable") {
      return t("account.swarm.rule.vulnerable", {
        min: HEALTH_THRESHOLDS.vulnerable,
        max: HEALTH_THRESHOLDS.immortal - 1,
      });
    }
    if (b === "endangered") return t("account.swarm.rule.endangered");
    return t("account.swarm.rule.webseed");
  };
  const ratioLabel =
    stats.leechers > 0
      ? t("account.swarm.ratio", { ratio: (stats.seeders / stats.leechers).toFixed(2) })
      : stats.seeders > 0
        ? t("account.swarm.allSeeding")
        : t("account.swarm.noPeers");

  return (
    <main className="mx-auto max-w-[1440px] px-4 sm:px-6 py-6 space-y-5">
      {/* Header */}
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-ink">
              {t("account.swarm.title")}
            </h1>
            <Badge tone="verified">{t("account.swarm.live")}</Badge>
          </div>
          <p className="font-mono text-xs text-ink-dim">
            {t("account.swarm.intro")}
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <Link
            to="/swarm/3d"
            className="ow-btn-secondary inline-flex items-center gap-1.5 rounded border border-primary/50 bg-primary/10 px-3 py-1.5 font-mono text-xs font-semibold text-primary hover:bg-primary hover:text-on-primary transition-colors"
            title={t("account.swarm.galaxyTitle")}
          >
            <Box className="w-3.5 h-3.5" aria-hidden="true" />
            {t("account.swarm.galaxy")}
          </Link>
          <Link
            to="/discover/3d"
            className="inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel-subtle px-2.5 py-1.5 font-mono text-xs font-semibold text-ink-dim hover:border-primary hover:text-primary transition-colors"
          >
            <GitBranch className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
            {t("shell.nav.forest3d")}
          </Link>
          <Link
            to="/families"
            className="inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel-subtle px-2.5 py-1.5 font-mono text-xs font-semibold text-ink-dim hover:border-primary hover:text-primary transition-colors"
          >
            <Layers className="w-3.5 h-3.5 text-info" aria-hidden="true" />
            {t("shell.nav.families")}
          </Link>
          <Segmented<Scope>
            ariaLabel={t("account.swarm.trustAria")}
            value={scope}
            onChange={setScope}
            options={[
              { value: "all", label: t("account.swarm.scopeAll") },
              { value: "trusted", label: t("account.swarm.scopeTrusted") },
            ]}
          />
        </div>
      </div>

      {(status === "connecting" || healthStatus === "connecting") && models.length === 0 && (
        <Panel className="p-4">
          <LoadingLine text={t("account.swarm.loading")} />
        </Panel>
      )}
      {error && (
        <Panel className="p-4 border-danger/50 bg-danger-tint font-mono text-xs text-danger break-all">
          {error}
        </Panel>
      )}

      {/* 5 KPI tiles */}
      <section aria-label={t("account.swarm.kpiAria")} className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
        <StatTile
          label={t("account.swarm.kpi.items")}
          value={total.toLocaleString()}
          icon={<Database className="w-3.5 h-3.5 text-ink-dim" aria-hidden="true" />}
          sub={t("account.swarm.kpi.itemsSub", { models: stats.modelsCount, datasets: stats.datasetsCount })}
        />
        <StatTile
          label={t("account.swarm.kpi.bytes")}
          value={humanSize(stats.bytes)}
          icon={<HardDrive className="w-3.5 h-3.5 text-ink-dim" aria-hidden="true" />}
          sub={t("account.swarm.kpi.bytesSub")}
        />
        <StatTile
          label={t("account.swarm.kpi.seeders")}
          value={stats.seeders.toLocaleString()}
          tone="text-ok"
          icon={<Activity className="w-3.5 h-3.5 text-ok" aria-hidden="true" />}
          sub={t("account.swarm.kpi.seedersSub", { trusted: stats.trusted, claimed: stats.claimed })}
        />
        <StatTile
          label={t("account.swarm.kpi.leechers")}
          value={stats.leechers.toLocaleString()}
          tone="text-warn"
          icon={<ArrowDownToLine className="w-3.5 h-3.5 text-warn" aria-hidden="true" />}
          sub={ratioLabel}
        />
        <StatTile
          label={t("account.swarm.kpi.scrapers")}
          value={String(stats.scrapers)}
          icon={<Radio className="w-3.5 h-3.5 text-primary" aria-hidden="true" />}
          sub={tCount("account.swarm.scrapeEvents", index.reports)}
        />
      </section>

      {/* Survival Breakdown */}
      <Panel className="p-5 space-y-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-baseline gap-2.5">
            <h2 className="font-display text-base font-bold text-ink">{t("account.swarm.survival")}</h2>
            <span className="font-mono text-[11px] uppercase tracking-wider text-ink-faint">
              {tCount("account.swarm.archives", total)}
            </span>
          </div>
          <span className="font-mono text-[11px] text-ink-faint">
            {stats.latestScrape
              ? t("account.swarm.latestScrape", { time: relativeTime(stats.latestScrape) })
              : t("account.swarm.noScrape")}
          </span>
        </div>

        <div
          className="h-3 w-full rounded-full overflow-hidden flex border border-edge bg-panel-subtle"
          role="img"
          aria-label={BUCKETS.map((b) => `${stats.counts[b]} ${bucketLabel(b)}`).join(", ")}
        >
          {total > 0 &&
            BUCKETS.map((b) =>
              stats.counts[b] > 0 ? (
                <div
                  key={b}
                  className={`h-full ${BUCKET_META[b].bar}`}
                  style={{ width: `${(stats.counts[b] / total) * 100}%` }}
                  title={t("account.swarm.barTitle", {
                    label: bucketLabel(b),
                    count: stats.counts[b],
                    pct: ((stats.counts[b] / total) * 100).toFixed(1),
                  })}
                />
              ) : null,
            )}
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {BUCKETS.map((b) => {
            const meta = BUCKET_META[b];
            const pct = total > 0 ? ((stats.counts[b] / total) * 100).toFixed(1) : "0.0";
            return (
              <Link
                key={b}
                to={`/search?health=${meta.filter}`}
                className="rounded border border-edge bg-panel-subtle p-4 hover:border-primary transition-colors block space-y-2"
              >
                <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-ink">
                    <span className={`w-2 h-2 rounded-[1px] ${meta.dot}`} aria-hidden="true" />
                    {bucketLabel(b)}
                  </span>
                  <span className="text-ink-faint text-[10px]">{bucketRule(b)}</span>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <span className={`font-display text-3xl font-bold tabular-nums ${meta.text}`}>
                    {stats.counts[b]}
                  </span>
                  <span className="font-mono text-xs text-ink-faint tabular-nums">{pct}%</span>
                </div>
                <div className={`font-mono text-[11px] ${meta.text}`}>{t("account.swarm.viewAll")}</div>
              </Link>
            );
          })}
        </div>
      </Panel>

      {/* Lower Grid: Most Endangered table + Format distribution & Pledge Disk */}
      <div className="grid grid-cols-1 xl:grid-cols-[1fr_380px] gap-5 items-start">
        {/* Most endangered */}
        <Panel className="p-4 sm:p-5 space-y-3 min-w-0">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-danger" aria-hidden="true" />
              <h2 className="font-display text-base font-bold text-ink">{t("account.swarm.endangeredTitle")}</h2>
              <Badge tone="danger">{t("account.swarm.priority")}</Badge>
            </div>
            <span className="font-mono text-[10px] uppercase tracking-widest text-ink-faint">
              {t("account.swarm.sorted")}
            </span>
          </div>

          {endangeredTop.length === 0 ? (
            <p className="font-mono text-xs text-ink-dim py-6 text-center">
              {total === 0
                ? t("account.swarm.emptyRelays")
                : t("account.swarm.noneEndangered")}
            </p>
          ) : (
            <div
              tabIndex={0}
              role="region"
              aria-label={t("account.swarm.tableAria")}
              className="table-wrapper rounded border border-edge"
            >
              <table className="w-full text-left border-collapse min-w-[640px]">
                <thead>
                  <tr className="border-b border-edge bg-panel-subtle font-mono text-[10px] font-semibold uppercase tracking-widest text-ink-faint">
                    <th scope="col" className="py-2 px-3">{t("account.swarm.col.name")}</th>
                    <th scope="col" className="py-2 px-2">{t("account.swarm.col.type")}</th>
                    <th scope="col" className="py-2 px-2 text-right">{t("account.swarm.col.size")}</th>
                    <th scope="col" className="py-2 px-2 text-right">{t("account.swarm.col.seeders")}</th>
                    <th scope="col" className="py-2 px-2 text-right">{t("account.swarm.col.leechers")}</th>
                    <th scope="col" className="py-2 px-2">{t("account.swarm.col.scraped")}</th>
                    <th scope="col" className="py-2 px-2">{t("account.swarm.col.trust")}</th>
                    <th scope="col" className="py-2 px-3 text-right">{t("account.swarm.col.action")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-edge/70 text-xs">
                  {endangeredTop.map((r) => {
                    const cmd = downloadCommandFor(r.m, true);
                    const isFollowed = r.health.reporter ? followSet.has(r.health.reporter) : false;
                    return (
                      <tr key={r.m.infoHashHex} className="hover:bg-panel-elevated/60">
                        <th scope="row" className="py-2.5 px-3 font-normal max-w-[230px]">
                          <Link
                            to={`/model/${r.m.infoHashHex}`}
                            className="font-display font-semibold text-ink hover:text-primary block truncate"
                            title={r.m.title}
                          >
                            {r.m.title}
                          </Link>
                          <div className="font-mono text-[10px] text-ink-faint truncate" title={r.m.modelId}>
                            {r.m.modelId}
                          </div>
                        </th>
                        <td className="py-2.5 px-2 whitespace-nowrap">
                          <TypeBadge type={r.m.type} />
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono text-[11px] tabular-nums whitespace-nowrap">
                          {humanSize(r.m.totalSize)}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono text-[11px] font-semibold text-danger tabular-nums">
                          {r.health.source === "none" ? "—" : r.health.seeders}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono text-[11px] text-warn tabular-nums">
                          {r.health.source === "none" ? "—" : r.health.leechers}
                        </td>
                        <td className="py-2.5 px-2 font-mono text-[11px] text-ink-faint whitespace-nowrap">
                          {r.health.scrapedAt ? relativeTime(r.health.scrapedAt) : "—"}
                        </td>
                        <td className="py-2.5 px-2 whitespace-nowrap">
                          {r.health.source === "trusted" || isFollowed ? (
                            <Badge tone="verified">{t("account.swarm.trusted")}</Badge>
                          ) : r.health.source === "claimed" ? (
                            <Badge tone="claimed">{t("account.swarm.claimed")}</Badge>
                          ) : (
                            <Badge tone="info">{t("account.swarm.none")}</Badge>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => copySeed(r.m.infoHashHex, cmd)}
                            className="ow-btn-primary inline-flex items-center gap-1 rounded bg-primary px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-on-primary hover:bg-primary-hover cursor-pointer"
                            title={t("account.swarm.copyTitle", { command: cmd })}
                          >
                            {copiedId === r.m.infoHashHex ? (
                              <Check className="w-3 h-3" aria-hidden="true" />
                            ) : (
                              <Copy className="w-3 h-3" aria-hidden="true" />
                            )}
                            {copiedId === r.m.infoHashHex ? t("account.action.copied") : t("account.swarm.seed")}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Panel>

        {/* Right column: Zero-disk Cross-seed + Pledge disk + Format breakdown */}
        <div className="space-y-4 min-w-0">
          {/* Zero-disk cross-seeding across HF / Ollama / LM Studio / ModelScope / NAS */}
          <Panel className="p-4 sm:p-5 border-primary/40 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <HardDrive className="w-4 h-4 text-primary" aria-hidden="true" />
                <h2 className="font-display text-base font-bold text-ink">
                  {t("account.swarm.crossTitle")}
                </h2>
              </div>
              <Badge tone="verified">{t("account.swarm.crossBadge")}</Badge>
            </div>
            <p className="font-mono text-[11px] text-ink-dim leading-relaxed">
              {t("account.swarm.crossBefore")} <code className="text-ink">Hugging Face</code>,{" "}
              <code className="text-ink">Ollama</code>, <code className="text-ink">LM Studio</code>,{" "}
              {t("account.swarm.crossOr")}{" "}
              <code className="text-ink">NAS</code>
              {t("account.swarm.crossAfter")}
            </p>
            <div className="space-y-1.5">
              <div className="font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                {t("account.swarm.crossNative")}
              </div>
              <CopyCommand command="nf cross-seed --auto --daemon --upload-limit 5M" compact />
              <div className="font-mono text-[10px] uppercase tracking-widest text-ink-faint pt-1">
                {t("account.swarm.crossDocker")}
              </div>
              <CopyCommand
                command="docker run -d --name nostrface-seeder -p 51413:51413/tcp -p 51413:51413/udp -v ~/.cache/huggingface:/models/hf:ro ghcr.io/nostrface/nf"
                compact
              />
            </div>
          </Panel>

          {/* Pledge disk simulator */}
          <Panel className="p-4 sm:p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-base font-bold text-ink">{t("account.swarm.pledge")}</h2>
              <Badge tone="verified">{pledgeGb >= 1024 ? `${(pledgeGb / 1024).toFixed(1)} TB` : `${pledgeGb} GB`}</Badge>
            </div>

            <div className="space-y-2">
              <input
                type="range"
                min={50}
                max={2048}
                step={50}
                value={pledgeGb}
                onChange={(e) => setPledgeGb(Number(e.target.value))}
                aria-label={t("account.swarm.pledgeAria")}
                className="w-full accent-primary cursor-pointer"
              />
              <div className="flex items-center justify-between gap-1 font-mono text-[10px] text-ink-faint">
                {PLEDGE_PRESETS_GB.map((gb) => (
                  <button
                    key={gb}
                    type="button"
                    onClick={() => setPledgeGb(gb)}
                    className={`rounded px-1.5 py-0.5 cursor-pointer transition-colors ${
                      pledgeGb === gb
                        ? "bg-primary-tint text-primary font-semibold"
                        : "hover:text-ink"
                    }`}
                  >
                    {gb >= 1024 ? `${gb / 1024} TB` : `${gb} GB`}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                <span>{t("account.swarm.adopted")}</span>
                <span className="text-ink-dim">
                  {pledged.picked.length} · {humanSize(pledged.used)}
                </span>
              </div>
              {pledged.picked.length === 0 ? (
                <p className="font-mono text-[11px] text-ink-faint py-3">
                  {t("account.swarm.adoptedEmpty", { gb: pledgeGb })}
                </p>
              ) : (
                <ul className="divide-y divide-edge/70 rounded border border-edge bg-panel-subtle px-3">
                  {pledged.picked.slice(0, 5).map((r) => (
                    <li
                      key={r.m.infoHashHex}
                      className="py-2 flex items-center justify-between gap-2 font-mono text-[11px]"
                    >
                      <Link
                        to={`/model/${r.m.infoHashHex}`}
                        className="text-ink hover:text-primary truncate"
                      >
                        {r.m.modelId}
                      </Link>
                      <span className="shrink-0 tabular-nums text-ink-dim">
                        {humanSize(r.m.totalSize)}{" "}
                        <span className="text-danger font-semibold ml-1">
                          {r.health.source === "none" ? "?" : t("account.swarm.seederShort", { count: r.health.seeders })}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <CopyCommand command={pledgeCmd} compact />
          </Panel>

          {/* Real format distribution (replaces static mock chart with live data) */}
          <Panel className="p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-primary" aria-hidden="true" />
                <h2 className="font-display text-sm font-bold text-ink">{t("account.swarm.formatTitle")}</h2>
              </div>
              <span className="font-mono text-[10px] uppercase tracking-wider text-ink-faint">
                {t("account.swarm.formatTotal", { count: total })}
              </span>
            </div>
            {stats.formatList.length === 0 ? (
              <p className="font-mono text-xs text-ink-faint">{t("account.swarm.formatEmpty")}</p>
            ) : (
              <div className="space-y-2.5">
                {stats.formatList.map((f) => {
                  const pct = Math.round((f.count / Math.max(1, total)) * 100);
                  return (
                    <div key={f.name} className="space-y-1 font-mono text-[11px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="uppercase text-ink font-semibold">{f.name}</span>
                        <span className="text-ink-faint tabular-nums">
                          {f.count} · {humanSize(f.bytes)}
                        </span>
                      </div>
                      <div className="h-1.5 rounded-[1px] bg-panel-elevated overflow-hidden border border-edge">
                        <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Panel>
        </div>
      </div>
    </main>
  );
}
