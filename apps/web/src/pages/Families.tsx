/**
 * Model Families & Labs Atlas (/families).
 * Visual field guide to the 8 major open-weight architectural families and
 * 8 independent quantization & fine-tuning labs, backed 100% by live Nostr
 * kind-2003 catalog and swarm health telemetry.
 */
import { useMemo } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, BadgeCheck, GitBranch, ShieldCheck } from "lucide-react";
import { useModelFeed, useSwarmHealth } from "../lib/feed";
import { resolveHealth } from "../lib/health";
import { shouldHideAuthor, useSocialGraph } from "../lib/socialGraph";
import {
  computeAtlasSummary,
  type AtlasAccent,
  type AtlasRow,
  type FamilyId,
  type FamilySchematic,
  type FamilyTelemetry,
  type LabId,
  type LabTelemetry,
} from "../lib/families";
import { humanSize } from "../lib/format";
import { usePageTitle, useT } from "../lib/i18n";
import { LoadingLine, Panel } from "../components/ui";

const ACCENT_STROKE: Record<AtlasAccent, string> = {
  primary: "var(--ow-primary)",
  info: "var(--ow-info)",
  warn: "var(--ow-warn)",
};

const ACCENT_TEXT: Record<AtlasAccent, string> = {
  primary: "text-primary",
  info: "text-info",
  warn: "text-warn",
};

const ACCENT_PILL: Record<AtlasAccent, string> = {
  primary: "border-primary/40 bg-primary-tint text-primary",
  info: "border-info/40 bg-info-tint text-info",
  warn: "border-warn/40 bg-warn-tint text-warn",
};

export default function Families() {
  const t = useT();
  usePageTitle(t("browse.families.title"));
  const { models, status, error } = useModelFeed();
  const { index } = useSwarmHealth();
  const sg = useSocialGraph();

  const atlasRows: AtlasRow[] = useMemo(() => {
    const out: AtlasRow[] = [];
    for (const m of models) {
      const pk = m.event.pubkey.toLowerCase();
      if (pk && shouldHideAuthor(pk)) continue;
      out.push({ m, health: resolveHealth(m, index) });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [models, index, sg.version]);

  const summary = useMemo(() => computeAtlasSummary(atlasRows), [atlasRows]);

  return (
    <main className="mx-auto max-w-[1440px] px-4 sm:px-6 py-6 sm:py-8 space-y-10">
      {/* Hero Header */}
      <Panel className="p-5 sm:p-6 flex flex-col lg:flex-row lg:items-end justify-between gap-6">
        <div className="space-y-2 max-w-3xl">
          <div className="flex items-center gap-2 flex-wrap font-mono text-[11px] uppercase tracking-wider">
            <span className="text-info font-semibold">{t("browse.families.eyebrow")}</span>
            <span className="text-ink-faint">· {t("browse.families.protocol")}</span>
          </div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-ink">
            {t("browse.families.title")}
          </h1>
          <p className="font-mono text-xs sm:text-[13px] leading-relaxed text-ink-dim">
            {t("browse.families.subtitle", {
              count: summary.totalArchives.toLocaleString(),
              size: humanSize(summary.totalBytes),
            })}
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <Link
            to="/discover/3d"
            className="ow-btn-primary inline-flex items-center gap-2 rounded bg-primary px-4 py-2.5 font-mono text-xs font-semibold uppercase tracking-wider text-on-primary hover:bg-primary-hover transition-colors"
          >
            <GitBranch className="w-4 h-4" aria-hidden="true" />
            <span>{t("browse.families.enterForest")}</span>
          </Link>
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

      {/* Section 1: Major Model Families */}
      <section aria-labelledby="major-families-heading" className="space-y-4">
        <div className="flex items-center justify-between gap-4 flex-wrap border-b border-edge pb-3">
          <div className="flex items-baseline gap-2.5 flex-wrap">
            <h2
              id="major-families-heading"
              className="font-display text-lg font-bold tracking-tight text-ink"
            >
              {t("browse.families.majorTitle")}
            </h2>
            <span className="font-mono text-[11px] text-primary font-semibold">
              {t("browse.families.majorCount")}
            </span>
          </div>
          <div className="flex items-center gap-4 font-mono text-[10px] uppercase tracking-wider text-ink-dim">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-ok" aria-hidden="true" />
              {t("browse.families.legendSeeded")}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-warn" aria-hidden="true" />
              {t("browse.families.legendPartial")}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-danger" aria-hidden="true" />
              {t("browse.families.legendAtRisk")}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-stretch">
          {summary.families.map((item) => (
            <FamilyCard key={item.family.id} item={item} />
          ))}
        </div>
      </section>

      {/* Section 2: Independent Labs & Quantizers */}
      <section aria-labelledby="independent-labs-heading" className="space-y-4">
        <div className="flex items-center justify-between gap-4 flex-wrap border-b border-edge pb-3">
          <div className="flex items-baseline gap-2.5 flex-wrap">
            <h2
              id="independent-labs-heading"
              className="font-display text-lg font-bold tracking-tight text-ink"
            >
              {t("browse.families.labsTitle")}
            </h2>
            <span className="font-mono text-[11px] text-info font-semibold">
              {t("browse.families.labsCount")}
            </span>
          </div>
          <div className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-ink-dim">
            <ShieldCheck className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
            <span>{t("browse.families.labsBadge")}</span>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-stretch">
          {summary.labs.map((item) => (
            <LabCard key={item.lab.id} item={item} />
          ))}
        </div>
      </section>
    </main>
  );
}

function FamilyCard({ item }: { item: FamilyTelemetry }) {
  const t = useT();
  const { family } = item;
  const searchHref = `/search?type=model&family=${encodeURIComponent(family.id)}`;
  const forestHref = `/discover/3d?q=${encodeURIComponent(family.forestQuery)}`;

  return (
    <Panel className="p-4 flex flex-col justify-between gap-3.5 hover:border-primary/60 transition-colors group">
      <div className="space-y-3">
        {/* Card header */}
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded border border-edge-strong bg-panel-subtle flex items-center justify-center shrink-0">
            <FamilyMonogram id={family.id} accent={family.accent} />
          </div>
          <div className="min-w-0">
            <h3 className="font-display text-base font-bold text-ink truncate group-hover:text-primary transition-colors">
              {family.name}
            </h3>
            <div className={`font-mono text-[10px] font-semibold uppercase tracking-wider ${ACCENT_TEXT[family.accent]}`}>
              {family.archBadge}
            </div>
          </div>
        </div>

        {/* Miniature SVG branching lineage schematic */}
        <div className="rounded border border-edge bg-panel-subtle px-2 py-1.5">
          <FamilyLineageSchematic schematic={family.schematic} accent={family.accent} />
        </div>

        {/* 1-line blurb */}
        <p className="text-xs leading-relaxed text-ink-dim line-clamp-2">
          {t(family.blurbKey)}
        </p>
      </div>

      {/* Live telemetry + survival bar + actions */}
      <div className="space-y-3 pt-1">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
            <span className="font-semibold text-ink">
              {t("browse.families.archivesCount", { count: item.count.toLocaleString() })}
            </span>
            <span className="text-ink-faint">
              {item.count > 0 ? humanSize(item.totalBytes) : "0 B"}
            </span>
          </div>
          <SurvivalBar
            seededPct={item.seededPct}
            partialPct={item.partialPct}
            atRiskPct={item.atRiskPct}
            label={`${family.name}: ${item.seededPct}% seeded, ${item.partialPct}% partial, ${item.atRiskPct}% at risk`}
          />
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-edge pt-2.5">
          <Link
            to={searchHref}
            className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-primary hover:underline"
          >
            <span>{t("browse.families.browseModels")}</span>
          </Link>
          <Link
            to={forestHref}
            className="inline-flex items-center justify-center w-7 h-7 rounded border border-edge bg-panel-subtle text-ink-dim hover:border-primary hover:text-primary transition-colors"
            title={t("browse.families.openForestAria", { name: family.name })}
            aria-label={t("browse.families.openForestAria", { name: family.name })}
          >
            <GitBranch className="w-3.5 h-3.5" aria-hidden="true" />
          </Link>
        </div>
      </div>
    </Panel>
  );
}

function LabCard({ item }: { item: LabTelemetry }) {
  const t = useT();
  const { lab, flagship } = item;
  const href = `/search?org=${encodeURIComponent(lab.id)}`;

  return (
    <Link
      to={href}
      className="rounded border border-edge bg-panel p-4 flex flex-col justify-between gap-3.5 hover:border-primary/60 transition-colors group"
    >
      <div className="space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded border border-edge-strong bg-panel-subtle flex items-center justify-center shrink-0">
              <LabMonogram id={lab.id} accent={lab.accent} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1 min-w-0">
                <h3 className="font-display text-sm font-bold text-ink truncate group-hover:text-primary transition-colors">
                  {lab.name}
                </h3>
                <BadgeCheck className="w-3.5 h-3.5 text-primary shrink-0" aria-hidden="true" />
              </div>
              <span
                className={`mt-0.5 inline-block rounded border px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-wider ${ACCENT_PILL[lab.accent]}`}
              >
                {lab.specialty}
              </span>
            </div>
          </div>
          <ArrowRight
            className="w-3.5 h-3.5 text-ink-faint group-hover:text-primary group-hover:translate-x-0.5 transition-all shrink-0 mt-1"
            aria-hidden="true"
          />
        </div>

        {/* Flagship model inset */}
        <div className="rounded border border-edge bg-panel-subtle px-2.5 py-2 space-y-0.5">
          <div className="font-mono text-[9px] font-semibold uppercase tracking-widest text-ink-faint">
            {t("browse.families.flagship")}
          </div>
          <div
            className={`font-mono text-[11px] truncate ${flagship ? "text-ink font-medium" : "text-ink-faint italic"}`}
            title={flagship?.title}
          >
            {flagship ? flagship.title : t("browse.families.noFlagship")}
          </div>
        </div>
      </div>

      {/* Live count + health + mini survival bar */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
          <span className="font-semibold text-ink">
            {t("browse.families.archivesCount", { count: item.count.toLocaleString() })}
          </span>
          <span
            className={
              item.healthScorePct === null
                ? "text-ink-faint"
                : item.healthScorePct >= 75
                  ? "text-ok font-semibold"
                  : item.healthScorePct >= 40
                    ? "text-warn font-semibold"
                    : "text-danger font-semibold"
            }
          >
            {item.healthScorePct !== null
              ? t("browse.families.healthPct", { pct: item.healthScorePct })
              : t("browse.families.healthUnknown")}
          </span>
        </div>
        <SurvivalBar
          seededPct={item.seededPct}
          partialPct={item.partialPct}
          atRiskPct={item.atRiskPct}
          label={`${lab.name}: ${item.seededPct}% seeded, ${item.partialPct}% partial, ${item.atRiskPct}% at risk`}
        />
      </div>
    </Link>
  );
}

function SurvivalBar({
  seededPct,
  partialPct,
  atRiskPct,
  label,
}: {
  seededPct: number;
  partialPct: number;
  atRiskPct: number;
  label: string;
}) {
  return (
    <div
      className="h-1.5 w-full rounded-full overflow-hidden bg-panel-elevated flex"
      role="img"
      aria-label={label}
    >
      {seededPct > 0 && <div className="bg-ok h-full" style={{ width: `${seededPct}%` }} />}
      {partialPct > 0 && <div className="bg-warn h-full" style={{ width: `${partialPct}%` }} />}
      {atRiskPct > 0 && <div className="bg-danger h-full" style={{ width: `${atRiskPct}%` }} />}
    </div>
  );
}

function FamilyLineageSchematic({
  schematic,
  accent,
}: {
  schematic: FamilySchematic;
  accent: AtlasAccent;
}) {
  const stroke = ACCENT_STROKE[accent];
  return (
    <svg
      viewBox="0 0 240 58"
      className="w-full h-[54px] block select-none"
      aria-hidden="true"
    >
      {/* Branch connectors */}
      <path
        d="M54 29 H72 V14 H86 M72 29 V44 H86 M146 14 H166 M146 44 H166"
        fill="none"
        stroke="var(--ow-border-strong)"
        strokeWidth="1.25"
      />
      <path
        d="M54 29 H72 V14 H86 M146 14 H166"
        fill="none"
        stroke={stroke}
        strokeWidth="1.25"
        strokeOpacity="0.7"
      />

      {/* Root node */}
      <rect
        x="2"
        y="19"
        width="52"
        height="20"
        rx="3"
        fill="var(--ow-panel)"
        stroke={stroke}
        strokeWidth="1.2"
      />
      <text
        x="28"
        y="32"
        textAnchor="middle"
        fill="var(--ow-ink)"
        fontSize="7.5"
        fontFamily="var(--font-mono)"
        fontWeight="600"
      >
        {schematic.root}
      </text>

      {/* Mid top node */}
      <rect
        x="86"
        y="4"
        width="60"
        height="20"
        rx="3"
        fill="var(--ow-panel)"
        stroke="var(--ow-border-strong)"
        strokeWidth="1"
      />
      <text
        x="116"
        y="17"
        textAnchor="middle"
        fill="var(--ow-ink-dim)"
        fontSize="7.2"
        fontFamily="var(--font-mono)"
      >
        {schematic.midTop}
      </text>

      {/* Mid bottom node */}
      <rect
        x="86"
        y="34"
        width="60"
        height="20"
        rx="3"
        fill="var(--ow-panel)"
        stroke="var(--ow-border-strong)"
        strokeWidth="1"
      />
      <text
        x="116"
        y="47"
        textAnchor="middle"
        fill="var(--ow-ink-dim)"
        fontSize="7.2"
        fontFamily="var(--font-mono)"
      >
        {schematic.midBot}
      </text>

      {/* Leaf top */}
      <rect
        x="166"
        y="4"
        width="72"
        height="20"
        rx="3"
        fill="var(--ow-panel)"
        stroke={stroke}
        strokeOpacity="0.55"
        strokeWidth="1"
      />
      <text
        x="202"
        y="17"
        textAnchor="middle"
        fill={stroke}
        fontSize="7.2"
        fontFamily="var(--font-mono)"
        fontWeight="600"
      >
        {schematic.leafTop}
      </text>

      {/* Leaf bottom */}
      <rect
        x="166"
        y="34"
        width="72"
        height="20"
        rx="3"
        fill="var(--ow-panel)"
        stroke="var(--ow-border-strong)"
        strokeWidth="1"
      />
      <text
        x="202"
        y="47"
        textAnchor="middle"
        fill="var(--ow-ink-dim)"
        fontSize="7.2"
        fontFamily="var(--font-mono)"
      >
        {schematic.leafBot}
      </text>
    </svg>
  );
}

function FamilyMonogram({ id, accent }: { id: FamilyId; accent: AtlasAccent }) {
  const stroke = ACCENT_STROKE[accent];
  switch (id) {
    case "deepseek":
      return (
        <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" aria-hidden="true">
          <path d="M4 12C4 7.5 7.5 4 12 4C16.5 4 20 7.5 20 12" stroke={stroke} strokeWidth="1.6" />
          <circle cx="12" cy="12" r="3" stroke={stroke} strokeWidth="1.6" />
          <path d="M5 17.5C8 15.5 16 15.5 19 17.5" stroke="var(--ow-ink-dim)" strokeWidth="1.4" />
        </svg>
      );
    case "qwen":
      return (
        <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" aria-hidden="true">
          <polygon points="12,3 20,7.5 20,16.5 12,21 4,16.5 4,7.5" stroke={stroke} strokeWidth="1.6" />
          <path d="M12 12L18 18" stroke={stroke} strokeWidth="1.6" />
          <circle cx="12" cy="12" r="2.2" fill={stroke} />
        </svg>
      );
    case "llama":
      return (
        <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" aria-hidden="true">
          <path d="M7 19V5L12 11L17 5V19" stroke={stroke} strokeWidth="1.6" strokeLinejoin="round" />
          <path d="M4 19H20" stroke="var(--ow-ink-dim)" strokeWidth="1.3" />
        </svg>
      );
    case "mistral":
      return (
        <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" aria-hidden="true">
          <rect x="4" y="5" width="4" height="4" fill={stroke} />
          <rect x="16" y="5" width="4" height="4" fill={stroke} />
          <rect x="8" y="10" width="8" height="4" fill={stroke} fillOpacity="0.8" />
          <rect x="4" y="15" width="4" height="4" fill="var(--ow-ink-dim)" />
          <rect x="16" y="15" width="4" height="4" fill="var(--ow-ink-dim)" />
        </svg>
      );
    case "gemma":
      return (
        <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" aria-hidden="true">
          <polygon points="12,3 21,12 12,21 3,12" stroke={stroke} strokeWidth="1.6" />
          <polygon points="12,7.5 16.5,12 12,16.5 7.5,12" fill={stroke} fillOpacity="0.35" stroke={stroke} strokeWidth="1.2" />
        </svg>
      );
    case "glm":
      return (
        <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" aria-hidden="true">
          <rect x="4" y="4" width="7" height="7" stroke={stroke} strokeWidth="1.5" />
          <rect x="13" y="13" width="7" height="7" stroke={stroke} strokeWidth="1.5" />
          <path d="M11 7.5H16.5V13M7.5 11V16.5H13" stroke="var(--ow-ink-dim)" strokeWidth="1.4" />
        </svg>
      );
    case "flux":
      return (
        <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" aria-hidden="true">
          <path d="M4 16L12 4L20 16H4Z" stroke={stroke} strokeWidth="1.6" strokeLinejoin="round" />
          <path d="M8 19H16" stroke={stroke} strokeWidth="1.6" />
        </svg>
      );
    case "phi":
      return (
        <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="6" stroke={stroke} strokeWidth="1.6" />
          <path d="M12 3V21" stroke={stroke} strokeWidth="1.6" />
        </svg>
      );
  }
}

function LabMonogram({ id, accent }: { id: LabId; accent: AtlasAccent }) {
  const stroke = ACCENT_STROKE[accent];
  const glyph: Record<LabId, string> = {
    mia: "MI",
    tensorfold: "TF",
    unsloth: "US",
    bartowski: "BK",
    "huihui-ai": "HH",
    obliteratus: "OB",
    "mlx-community": "MX",
    "ggml-org": "GG",
  };
  return (
    <svg viewBox="0 0 28 28" className="w-6 h-6" fill="none" aria-hidden="true">
      <rect
        x="2"
        y="2"
        width="24"
        height="24"
        rx="4"
        stroke={stroke}
        strokeWidth="1.25"
        strokeOpacity="0.65"
      />
      <text
        x="14"
        y="17.5"
        textAnchor="middle"
        fill={stroke}
        fontSize="10"
        fontFamily="var(--font-mono)"
        fontWeight="700"
      >
        {glyph[id]}
      </text>
    </svg>
  );
}
