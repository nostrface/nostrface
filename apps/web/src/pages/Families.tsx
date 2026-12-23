/**
 * Model Families & Labs Atlas (/families).
 * Visual field guide to the 8 major open-weight architectural families and
 * 8 independent quantization & fine-tuning labs, backed 100% by live Nostr
 * kind-2003 catalog and swarm health telemetry.
 */
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, BadgeCheck, GitBranch, Layers, Orbit, ShieldCheck, Sparkles } from "lucide-react";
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

export const ACCENT_TEXT: Record<AtlasAccent, string> = {
  primary: "text-primary",
  info: "text-info",
  warn: "text-warn",
};

export const ACCENT_PILL: Record<AtlasAccent, string> = {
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

        <div className="flex items-center gap-2.5 flex-wrap shrink-0">
          <Link
            to="/discover/3d?mode=night"
            className="ow-btn-primary inline-flex items-center gap-2 rounded bg-primary px-4 py-2.5 font-mono text-xs font-semibold uppercase tracking-wider text-on-primary hover:bg-primary-hover transition-colors"
          >
            <GitBranch className="w-4 h-4" aria-hidden="true" />
            <span>{t("browse.families.enterForest")}</span>
          </Link>
          <Link
            to="/swarm/3d"
            className="ow-btn-secondary inline-flex items-center gap-2 rounded border border-edge-strong bg-panel-subtle px-3.5 py-2.5 font-mono text-xs font-semibold uppercase tracking-wider text-ink hover:border-primary hover:text-primary transition-colors"
          >
            <Orbit className="w-4 h-4 text-primary" aria-hidden="true" />
            <span>{t("shell.nav.galaxy3d")}</span>
          </Link>
          <Link
            to="/models"
            className="ow-btn-secondary inline-flex items-center gap-2 rounded border border-edge-strong bg-panel-subtle px-3.5 py-2.5 font-mono text-xs font-semibold uppercase tracking-wider text-ink-dim hover:border-primary hover:text-primary transition-colors"
          >
            <Layers className="w-4 h-4" aria-hidden="true" />
            <span>{t("shell.nav.models")}</span>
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

      {/* Interactive Pandora Lineage Canopy across all 16 model families */}
      <PandoraCanopyAtlas families={summary.families} />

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
  const familyHref = `/families/${encodeURIComponent(family.id)}`;
  const forestHref = `/discover/3d?mode=night&q=${encodeURIComponent(family.forestQuery)}`;

  return (
    <Panel className="p-4 flex flex-col justify-between gap-3.5 hover:border-primary/60 transition-colors group">
      <div className="space-y-3">
        {/* Card header */}
        <Link to={familyHref} className="flex items-center gap-3">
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
        </Link>

        {/* Living Pandora Night Canopy mini-tree driven by real base/deriv/quant & seeder counts */}
        <Link
          to={forestHref}
          className="block rounded border border-edge bg-[#050914] px-2 py-1.5 hover:border-primary/60 transition-colors overflow-hidden"
          title={t("browse.families.openForestAria", { name: family.name })}
        >
          <FamilyCanopyMini item={item} />
        </Link>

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
            to={familyHref}
            className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-primary hover:underline"
          >
            <span>{t("browse.families.exploreFamily")}</span>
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

export function SurvivalBar({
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

export function FamilyLineageSchematic({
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

/** Official monochrome marks sourced from @lobehub/icons-static-svg (MIT). */
export function FamilyMonogram({ id, accent }: { id: FamilyId; accent: AtlasAccent }) {
  const cls = `w-5 h-5 ${ACCENT_TEXT[accent]}`;
  switch (id) {
    case "deepseek":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="currentColor" fillRule="evenodd" aria-hidden="true">
          <path d="M23.748 4.482c-.254-.124-.364.113-.512.234-.051.039-.094.09-.137.136-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.156-.708-.311-.955-.65-.172-.241-.219-.51-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.093.172.187.129.323-.082.28-.18.552-.266.833-.055.179-.137.217-.329.14a5.526 5.526 0 01-1.736-1.18c-.857-.828-1.631-1.742-2.597-2.458a11.365 11.365 0 00-.689-.471c-.985-.957.13-1.743.388-1.836.27-.098.093-.432-.779-.428-.872.004-1.67.295-2.687.684a3.055 3.055 0 01-.465.137 9.597 9.597 0 00-2.883-.102c-1.885.21-3.39 1.102-4.497 2.623C.082 8.606-.231 10.684.152 12.85c.403 2.284 1.569 4.175 3.36 5.653 1.858 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.133-.284 4.994-1.86.47.234.962.327 1.78.397.63.059 1.236-.03 1.705-.128.735-.156.684-.837.419-.961-2.155-1.004-1.682-.595-2.113-.926 1.096-1.296 2.746-2.642 3.392-7.003.05-.347.007-.565 0-.845-.004-.17.035-.237.23-.256a4.173 4.173 0 001.545-.475c1.396-.763 1.96-2.015 2.093-3.517.02-.23-.004-.467-.247-.588zM11.581 18c-2.089-1.642-3.102-2.183-3.52-2.16-.392.024-.321.471-.235.763.09.288.207.486.371.739.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.167-1.361-.802-2.5-1.86-3.301-3.307-.774-1.393-1.224-2.887-1.298-4.482-.02-.386.093-.522.477-.592a4.696 4.696 0 011.529-.039c2.132.312 3.946 1.265 5.468 2.774.868.86 1.525 1.887 2.202 2.891.72 1.066 1.494 2.082 2.48 2.914.348.292.625.514.891.677-.802.09-2.14.11-3.054-.614zm1-6.44a.306.306 0 01.415-.287.302.302 0 01.2.288.306.306 0 01-.31.307.303.303 0 01-.304-.308zm3.11 1.596c-.2.081-.399.151-.59.16a1.245 1.245 0 01-.798-.254c-.274-.23-.47-.358-.552-.758a1.73 1.73 0 01.016-.588c.07-.327-.008-.537-.239-.727-.187-.156-.426-.199-.688-.199a.559.559 0 01-.254-.078c-.11-.054-.2-.19-.114-.358.028-.054.16-.186.192-.21.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.391.451.462.576.685.914.176.265.336.537.445.848.067.195-.019.354-.25.452z" />
        </svg>
      );
    case "qwen":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="currentColor" fillRule="evenodd" aria-hidden="true">
          <path d="M19.713 2.825h-5.907c0-.251-.066-.503-.196-.728L12.819.728A1.46 1.46 0 0 0 11.559 0h-1.58c-.52 0-1 .275-1.26.728l-2.42 4.19a1.45 1.45 0 0 0 0 1.453l.791 1.37c.26.448.74.727 1.26.727h11.36c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451l-.79-1.37a1.46 1.46 0 0 0-1.26-.728zM.195 9.905l2.951 5.115a1.46 1.46 0 0 0-.531.531l-.791 1.37a1.45 1.45 0 0 0 0 1.452l.79 1.37c.26.448.74.727 1.26.727h4.84c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451L5.086 7.083a1.46 1.46 0 0 0-1.26-.728h-1.58c-.52 0-1 .276-1.26.728l-.79 1.37a1.45 1.45 0 0 0 0 1.452m15.888 13.367 2.951-5.115c.217.125.469.196.728.196h1.582c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451l-2.42-4.191a1.46 1.46 0 0 0-1.259-.728h-1.582c-.52 0-1 .276-1.259.728l-5.678 9.838a1.45 1.45 0 0 0 0 1.452l.79 1.37c.26.448.74.727 1.26.727h1.582c.52 0 1-.275 1.26-.728z" />
        </svg>
      );
    case "llama":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="currentColor" fillRule="evenodd" aria-hidden="true">
          <path d="M6.897 4c1.915 0 3.516.932 5.43 3.376l.282-.373c.19-.246.383-.484.58-.71l.313-.35C14.588 4.788 15.792 4 17.225 4c1.273 0 2.469.557 3.491 1.516l.218.213c1.73 1.765 2.917 4.71 3.053 8.026l.011.392.002.25c0 1.501-.28 2.759-.818 3.7l-.14.23-.108.153c-.301.42-.664.758-1.086 1.009l-.265.142-.087.04a3.493 3.493 0 01-.302.118 4.117 4.117 0 01-1.33.208c-.524 0-.996-.067-1.438-.215-.614-.204-1.163-.56-1.726-1.116l-.227-.235c-.753-.812-1.534-1.976-2.493-3.586l-1.43-2.41-.544-.895-1.766 3.13-.343.592C7.597 19.156 6.227 20 4.356 20c-1.21 0-2.205-.42-2.936-1.182l-.168-.184c-.484-.573-.837-1.311-1.043-2.189l-.067-.32a8.69 8.69 0 01-.136-1.288L0 14.468c.002-.745.06-1.49.174-2.23l.1-.573c.298-1.53.828-2.958 1.536-4.157l.209-.34c1.177-1.83 2.789-3.053 4.615-3.16L6.897 4zm-.033 2.615l-.201.01c-.83.083-1.606.673-2.252 1.577l-.138.199-.01.018c-.67 1.017-1.185 2.378-1.456 3.845l-.004.022a12.591 12.591 0 00-.207 2.254l.002.188c.004.18.017.36.04.54l.043.291c.092.503.257.908.486 1.208l.117.137c.303.323.698.492 1.17.492 1.1 0 1.796-.676 3.696-3.641l2.175-3.4.454-.701-.139-.198C9.11 7.3 8.084 6.616 6.864 6.616zm10.196-.552l-.176.007c-.635.048-1.223.359-1.82.933l-.196.198c-.439.462-.887 1.064-1.367 1.807l.266.398c.18.274.362.56.55.858l.293.475 1.396 2.335.695 1.114c.583.926 1.03 1.6 1.408 2.082l.213.262c.282.326.529.54.777.673l.102.05c.227.1.457.138.718.138.176.002.35-.023.518-.073.338-.104.61-.32.813-.637l.095-.163.077-.162c.194-.459.29-1.06.29-1.785l-.006-.449c-.08-2.871-.938-5.372-2.2-6.798l-.176-.189c-.67-.683-1.444-1.074-2.27-1.074z" />
        </svg>
      );
    case "mistral":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="currentColor" fillRule="evenodd" aria-hidden="true">
          <path clipRule="evenodd" d="M3.428 3.4h3.429v3.428h3.429v3.429h-.002 3.431V6.828h3.427V3.4h3.43v13.714H24v3.429H13.714v-3.428h-3.428v-3.429h-3.43v3.428h3.43v3.429H0v-3.429h3.428V3.4zm10.286 13.715h3.428v-3.429h-3.427v3.429z" />
        </svg>
      );
    case "gemma":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="currentColor" fillRule="evenodd" aria-hidden="true">
          <path d="M12.34 5.953a8.233 8.233 0 01-.247-1.125V3.72a8.25 8.25 0 015.562 2.232H12.34zm-.69 0c.113-.373.199-.755.257-1.145V3.72a8.25 8.25 0 00-5.562 2.232h5.304zm-5.433.187h5.373a7.98 7.98 0 01-.267.696 8.41 8.41 0 01-1.76 2.65L6.216 6.14zm-.264-.187H2.977v.187h2.915a8.436 8.436 0 00-2.357 5.767H0v.186h3.535a8.436 8.436 0 002.357 5.767H2.977v.186h2.976v2.977h.187v-2.915a8.436 8.436 0 005.767 2.357V24h.186v-3.535a8.436 8.436 0 005.767-2.357v2.915h.186v-2.977h2.977v-.186h-2.915a8.436 8.436 0 002.357-5.767H24v-.186h-3.535a8.436 8.436 0 00-2.357-5.767h2.915v-.187h-2.977V2.977h-.186v2.915a8.436 8.436 0 00-5.767-2.357V0h-.186v3.535A8.436 8.436 0 006.14 5.892V2.977h-.187v2.976zm6.14 14.326a8.25 8.25 0 005.562-2.233H12.34c-.108.367-.19.743-.247 1.126v1.107zm-.186-1.087a8.015 8.015 0 00-.258-1.146H6.345a8.25 8.25 0 005.562 2.233v-1.087zm-8.186-7.285h1.107a8.23 8.23 0 001.125-.247V6.345a8.25 8.25 0 00-2.232 5.562zm1.087.186H3.72a8.25 8.25 0 002.232 5.562v-5.304a8.012 8.012 0 00-1.145-.258zm15.47-.186a8.25 8.25 0 00-2.232-5.562v5.315c.367.108.743.19 1.126.247h1.107zm-1.086.186c-.39.058-.772.144-1.146.258v5.304a8.25 8.25 0 002.233-5.562h-1.087zm-1.332 5.69V12.41a7.97 7.97 0 00-.696.267 8.409 8.409 0 00-2.65 1.76l3.346 3.346zm0-6.18v-5.45l-.012-.013h-5.451c.076.235.162.468.26.696a8.698 8.698 0 001.819 2.688 8.698 8.698 0 002.688 1.82c.228.097.46.183.696.259zM6.14 17.848V12.41c.235.078.468.167.696.267a8.403 8.403 0 012.688 1.799 8.404 8.404 0 011.799 2.688c.1.228.19.46.267.696H6.152l-.012-.012zm0-6.245V6.326l3.29 3.29a8.716 8.716 0 01-2.594 1.728 8.14 8.14 0 01-.696.259zm6.257 6.257h5.277l-3.29-3.29a8.716 8.716 0 00-1.728 2.594 8.135 8.135 0 00-.259.696zm-2.347-7.81a9.435 9.435 0 01-2.88 1.96 9.14 9.14 0 012.88 1.94 9.14 9.14 0 011.94 2.88 9.435 9.435 0 011.96-2.88 9.14 9.14 0 012.88-1.94 9.435 9.435 0 01-2.88-1.96 9.434 9.434 0 01-1.96-2.88 9.14 9.14 0 01-1.94 2.88z" />
        </svg>
      );
    case "glm":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="currentColor" fillRule="evenodd" aria-hidden="true">
          <path d="M12.105 2L9.927 4.953H.653L2.83 2h9.276zM23.254 19.048L21.078 22h-9.242l2.174-2.952h9.244zM24 2L9.264 22H0L14.736 2H24z" />
        </svg>
      );
    case "flux":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="currentColor" fillRule="evenodd" aria-hidden="true">
          <path d="M0 20.683L12.01 2.5 24 20.683h-2.233L12.009 5.878 3.471 18.806h12.122l1.239 1.877H0z" />
          <path d="M8.069 16.724l2.073-3.115 2.074 3.115H8.069zM18.24 20.683l-5.668-8.707h2.177l5.686 8.707h-2.196zM19.74 11.676l2.13-3.19 2.13 3.19h-4.26z" />
        </svg>
      );
    case "phi":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="currentColor" fillRule="evenodd" aria-hidden="true">
          <path d="M11.49 2H2v9.492h9.492V2h-.002z" />
          <path d="M22 2h-9.492v9.492H22V2z" />
          <path d="M11.49 12.508H2V22h9.492v-9.492h-.002z" />
          <path d="M22 12.508h-9.492V22H22v-9.492z" />
        </svg>
      );
    case "muse":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3l2.2 5.2L19.5 10l-5.3 1.8L12 17l-2.2-5.2L4.5 10l5.3-1.8L12 3z" fill="currentColor" fillOpacity="0.22" />
          <circle cx="18.5" cy="17.5" r="2" fill="currentColor" />
          <circle cx="5.5" cy="18" r="1.3" fill="currentColor" />
        </svg>
      );
    case "nemotron":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 12c2.8-5 6.8-7 11-6.5 3.6.4 6.5 3 7 6.5-.5 3.5-3.4 6.1-7 6.5-4.2.5-8.2-1.5-11-6.5z" />
          <circle cx="12.5" cy="12" r="2.8" fill="currentColor" />
        </svg>
      );
    case "hunyuan":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 3a4.5 4.5 0 010 9 4.5 4.5 0 000 9" />
          <circle cx="12" cy="7.5" r="1.4" fill="currentColor" />
          <circle cx="12" cy="16.5" r="1.4" fill="currentColor" />
        </svg>
      );
    case "minimax":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 18V7l4.5 6L12 7l4.5 6L21 7v11" />
        </svg>
      );
    case "kimi":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="currentColor" aria-hidden="true">
          <path d="M14.5 3.2A8.8 8.8 0 1020.8 16a7.2 7.2 0 01-6.3-12.8z" />
          <circle cx="18.2" cy="6.2" r="1.7" />
        </svg>
      );
    case "olmo":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <circle cx="12" cy="12" r="8.5" />
          <circle cx="12" cy="12" r="3.5" fill="currentColor" fillOpacity="0.3" />
          <path d="M12 3.5v5M12 15.5v5M3.5 12h5M15.5 12h5" strokeLinecap="round" />
        </svg>
      );
    case "gpt-oss":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
          <polygon points="12,2.5 20.5,7.2 20.5,16.8 12,21.5 3.5,16.8 3.5,7.2" />
          <polygon points="12,7 16.5,9.6 16.5,14.4 12,17 7.5,14.4 7.5,9.6" fill="currentColor" fillOpacity="0.25" />
        </svg>
      );
    case "whisper":
      return (
        <svg viewBox="0 0 24 24" className={cls} fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" aria-hidden="true">
          <path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4" />
        </svg>
      );
  }
}

function deterministicHash(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Interactive Pandora Night Canopy panoramic showcase across all 16 families.
 * Tree height & canopy width scale logarithmically with live archive counts;
 * root glow & spirit tendrils scale with real live BitTorrent seeders.
 */
function PandoraCanopyAtlas({ families }: { families: readonly FamilyTelemetry[] }) {
  const t = useT();
  const [activeId, setActiveId] = useState<FamilyId | null>(null);

  // Arrange tallest canopies slightly toward center for a natural forest skyline
  const skyline = useMemo(() => {
    const bySize = [...families].sort(
      (a, b) => b.count - a.count || b.seeders - a.seeders,
    );
    const slots: FamilyTelemetry[] = new Array(bySize.length);
    let left = Math.floor((bySize.length - 1) / 2);
    let right = left + 1;
    bySize.forEach((item, idx) => {
      if (idx % 2 === 0 && left >= 0) {
        slots[left--] = item;
      } else if (right < bySize.length) {
        slots[right++] = item;
      } else if (left >= 0) {
        slots[left--] = item;
      }
    });
    return slots.filter(Boolean);
  }, [families]);

  const maxCount = useMemo(
    () => Math.max(1, ...families.map((f) => f.count)),
    [families],
  );
  const maxSeeders = useMemo(
    () => Math.max(1, ...families.map((f) => f.seeders)),
    [families],
  );

  const activeItem = useMemo(
    () =>
      (activeId ? families.find((f) => f.family.id === activeId) : null) ??
      [...families].sort((a, b) => b.count - a.count)[0] ??
      null,
    [activeId, families],
  );

  // Deterministic starfield dots
  const stars = useMemo(() => {
    const out: { x: number; y: number; r: number; o: number }[] = [];
    for (let i = 0; i < 64; i++) {
      const h = deterministicHash(`star-${i}`);
      out.push({
        x: (h % 1180) + 10,
        y: ((h >>> 10) % 135) + 8,
        r: ((h >>> 20) % 10) > 7 ? 1.4 : 0.9,
        o: 0.25 + (((h >>> 24) % 10) / 16),
      });
    }
    return out;
  }, []);

  const groundY = 248;

  return (
    <section
      aria-label={t("browse.families.canopyTitle")}
      className="rounded-lg border border-primary/30 bg-[#040712] overflow-hidden shadow-[0_0_40px_rgba(57,255,136,0.06)]"
    >
      {/* Top canopy bar */}
      <div className="px-4 sm:px-5 py-3 border-b border-white/10 flex items-center justify-between gap-3 flex-wrap">
        <div className="space-y-0.5 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <Sparkles className="w-3.5 h-3.5 text-primary shrink-0" aria-hidden="true" />
            <h2 className="font-display text-sm sm:text-base font-bold text-white">
              {t("browse.families.canopyTitle")}
            </h2>
            <span className="rounded border border-primary/40 bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-primary">
              Pandora Night
            </span>
          </div>
          <p className="font-mono text-[11px] text-slate-400">
            {t("browse.families.canopySubtitle")}
          </p>
        </div>
        <div className="flex items-center gap-3 flex-wrap font-mono text-[11px]">
          <span className="inline-flex items-center gap-1.5 text-emerald-300">
            <span className="w-2 h-2 rounded-full bg-[#39ff88]" aria-hidden="true" />
            {t("browse.families.canopyBase")}
          </span>
          <span className="inline-flex items-center gap-1.5 text-cyan-300">
            <span className="w-2 h-2 rounded-full bg-[#4dd8ff]" aria-hidden="true" />
            {t("browse.families.canopyDeriv")}
          </span>
          <span className="inline-flex items-center gap-1.5 text-fuchsia-300">
            <span className="w-2 h-2 rounded-full bg-[#e879f9]" aria-hidden="true" />
            {t("browse.families.canopyQuant")}
          </span>
          <Link
            to="/discover/3d?mode=night"
            className="inline-flex items-center gap-1 rounded border border-primary/50 bg-primary/15 px-2.5 py-1 font-semibold text-primary hover:bg-primary hover:text-on-primary transition-colors"
          >
            <span>{t("browse.families.canopyWalk")}</span>
          </Link>
        </div>
      </div>

      {/* Panoramic Pandora Night Canopy SVG */}
      <div className="relative w-full overflow-x-auto">
        <svg
          viewBox="0 0 1200 286"
          className="w-full min-w-[820px] h-auto block select-none"
          role="img"
          aria-label={t("browse.families.canopyTitle")}
        >
          <defs>
            <linearGradient id="nf-canopy-sky" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#040714" />
              <stop offset="68%" stopColor="#06101e" />
              <stop offset="100%" stopColor="#040b12" />
            </linearGradient>
            <radialGradient id="nf-root-glow" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#4dd8ff" stopOpacity="0.45" />
              <stop offset="55%" stopColor="#39ff88" stopOpacity="0.16" />
              <stop offset="100%" stopColor="#040714" stopOpacity="0" />
            </radialGradient>
            <radialGradient id="nf-canopy-halo" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#39ff88" stopOpacity="0.28" />
              <stop offset="60%" stopColor="#4dd8ff" stopOpacity="0.1" />
              <stop offset="100%" stopColor="#040714" stopOpacity="0" />
            </radialGradient>
          </defs>

          <rect width="1200" height="286" fill="url(#nf-canopy-sky)" />

          {/* Starfield */}
          {stars.map((s, idx) => (
            <circle key={idx} cx={s.x} cy={s.y} r={s.r} fill="#fef3c7" opacity={s.o} />
          ))}

          {/* Ground mycelial network connecting neighboring family trees */}
          <line x1="20" y1={groundY} x2="1180" y2={groundY} stroke="rgba(77,216,255,0.16)" strokeWidth="1" />
          <path
            d={`M 45 ${groundY} Q 320 ${groundY + 18}, 600 ${groundY} T 1155 ${groundY}`}
            fill="none"
            stroke="rgba(57,255,136,0.22)"
            strokeWidth="1.2"
          />

          {skyline.map((item, idx) => {
            const x = 44 + idx * ((1200 - 88) / Math.max(1, skyline.length - 1));
            const sizeNorm = Math.log1p(item.count) / Math.log1p(maxCount);
            const seedNorm = Math.log1p(item.seeders) / Math.log1p(maxSeeders);
            const trunkH = 44 + sizeNorm * 92;
            const canopyRx = 18 + sizeNorm * 32;
            const canopyRy = 12 + sizeNorm * 19;
            const canopyY = groundY - trunkH;
            const isActive = activeItem?.family.id === item.family.id;
            const glowOpacity = 0.25 + seedNorm * 0.75;
            const totalRoles = Math.max(1, item.baseCount + item.derivCount + item.quantCount);
            const blossomCount = Math.min(14, Math.max(4, Math.round(4 + sizeNorm * 10)));
            const baseShare = item.baseCount / totalRoles;
            const derivShare = item.derivCount / totalRoles;
            const seedHash = deterministicHash(item.family.id);

            return (
              <Link
                key={item.family.id}
                to={`/families/${encodeURIComponent(item.family.id)}`}
                onMouseEnter={() => setActiveId(item.family.id)}
                onFocus={() => setActiveId(item.family.id)}
                className="cursor-pointer outline-none"
              >
                <g opacity={activeId && !isActive ? 0.55 : 1}>
                  {/* Bioluminescent root puddle */}
                  <ellipse
                    cx={x}
                    cy={groundY}
                    rx={canopyRx * 0.95}
                    ry={9}
                    fill="url(#nf-root-glow)"
                    opacity={isActive ? 1 : glowOpacity}
                  />

                  {/* Canopy aura */}
                  <ellipse
                    cx={x}
                    cy={canopyY}
                    rx={canopyRx * 1.35}
                    ry={canopyRy * 1.45}
                    fill="url(#nf-canopy-halo)"
                    opacity={isActive ? 0.95 : glowOpacity * 0.75}
                  />

                  {/* Hanging Pandora spirit tendrils */}
                  {[-0.65, -0.25, 0.25, 0.65].map((off, ti) => {
                    const tx = x + off * canopyRx * 0.85;
                    const tLen = 14 + ((seedHash >>> (ti * 4)) % 18) + seedNorm * 14;
                    return (
                      <line
                        key={ti}
                        x1={tx}
                        y1={canopyY + canopyRy * 0.35}
                        x2={tx}
                        y2={Math.min(groundY - 6, canopyY + canopyRy * 0.35 + tLen)}
                        stroke={ti % 2 === 0 ? "#4dd8ff" : "#e879f9"}
                        strokeWidth={isActive ? 1.15 : 0.85}
                        strokeOpacity={0.28 + seedNorm * 0.45}
                      />
                    );
                  })}

                  {/* Trunk & main boughs */}
                  <path
                    d={`M ${x - 2.6} ${groundY} L ${x - 1.4} ${canopyY + 6} L ${x - canopyRx * 0.48} ${canopyY - 2} M ${x + 2.6} ${groundY} L ${x + 1.4} ${canopyY + 6} L ${x + canopyRx * 0.48} ${canopyY - 2}`}
                    stroke="#6b4b32"
                    strokeWidth={1.6 + sizeNorm * 1.4}
                    strokeLinecap="round"
                    fill="none"
                  />
                  <line
                    x1={x}
                    y1={groundY}
                    x2={x}
                    y2={canopyY + 3}
                    stroke="#855b3c"
                    strokeWidth={2.2 + sizeNorm * 2.2}
                    strokeLinecap="round"
                  />

                  {/* Layered bioluminescent foliage canopy */}
                  <ellipse
                    cx={x}
                    cy={canopyY}
                    rx={canopyRx}
                    ry={canopyRy}
                    fill="#0d3b2e"
                    fillOpacity="0.82"
                    stroke={isActive ? "#39ff88" : "#4dd8ff"}
                    strokeWidth={isActive ? 1.4 : 0.8}
                    strokeOpacity={isActive ? 0.95 : 0.42}
                  />
                  <ellipse
                    cx={x}
                    cy={canopyY - canopyRy * 0.22}
                    rx={canopyRx * 0.72}
                    ry={canopyRy * 0.62}
                    fill="#14533f"
                    fillOpacity="0.72"
                  />

                  {/* Glowing base / derivative / quant blossoms */}
                  {Array.from({ length: blossomCount }).map((_, bi) => {
                    const bh = deterministicHash(`${item.family.id}-b-${bi}`);
                    const angle = ((bi / blossomCount) * Math.PI * 2) + ((bh % 100) / 120);
                    const radFrac = 0.25 + (((bh >>> 8) % 68) / 100);
                    const bx = x + Math.cos(angle) * canopyRx * 0.85 * radFrac;
                    const by = canopyY + Math.sin(angle) * canopyRy * 0.82 * radFrac;
                    const frac = bi / blossomCount;
                    const color =
                      frac < baseShare
                        ? "#39ff88"
                        : frac < baseShare + derivShare
                          ? "#4dd8ff"
                          : "#e879f9";
                    return (
                      <circle
                        key={bi}
                        cx={bx}
                        cy={by}
                        r={isActive ? 2.4 : 1.9}
                        fill={color}
                        opacity={0.78 + seedNorm * 0.22}
                      />
                    );
                  })}

                  {/* Family label below ground */}
                  <text
                    x={x}
                    y={groundY + 18}
                    textAnchor="middle"
                    fill={isActive ? "#39ff88" : "#cbd5e1"}
                    fontSize={isActive ? "10.5" : "9.5"}
                    fontFamily="var(--font-mono)"
                    fontWeight={isActive ? "700" : "500"}
                  >
                    {item.family.name}
                  </text>
                  <text
                    x={x}
                    y={groundY + 30}
                    textAnchor="middle"
                    fill="#64748b"
                    fontSize="8.5"
                    fontFamily="var(--font-mono)"
                  >
                    {item.count}
                  </text>
                </g>
              </Link>
            );
          })}
        </svg>
      </div>

      {/* Live readout bar for hovered / highlighted family canopy */}
      {activeItem && (
        <div className="px-4 sm:px-5 py-2.5 border-t border-white/10 bg-[#060b16] flex items-center justify-between gap-3 flex-wrap font-mono text-[11px]">
          <div className="flex items-center gap-2.5 flex-wrap">
            <span className="font-bold text-white">{activeItem.family.name}</span>
            <span className="text-slate-400">·</span>
            <span className="text-primary font-semibold tabular-nums">
              {activeItem.count.toLocaleString()} models
            </span>
            <span className="text-slate-400">·</span>
            <span className="text-slate-300 tabular-nums">{humanSize(activeItem.totalBytes)}</span>
            <span className="text-slate-400">·</span>
            <span className="text-emerald-300 tabular-nums">
              {activeItem.seeders.toLocaleString()} seeders
            </span>
            <span className="hidden md:inline text-slate-500">
              ({activeItem.baseCount} base · {activeItem.derivCount} deriv · {activeItem.quantCount} quant)
            </span>
          </div>
          <div className="flex items-center gap-3">
            <span className="hidden lg:inline text-[10px] text-slate-500">
              {t("browse.families.canopyHoverHint")}
            </span>
            <Link
              to={`/families/${encodeURIComponent(activeItem.family.id)}`}
              className="text-primary font-semibold hover:underline"
            >
              {t("browse.families.exploreFamily")}
            </Link>
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * Miniature Pandora Night Canopy SVG rendered inside each FamilyCard.
 * Replaces static text boxes with a living glowing canopy scaled to real counts.
 */
function FamilyCanopyMini({ item }: { item: FamilyTelemetry }) {
  const seedHash = deterministicHash(item.family.id);
  const totalRoles = Math.max(1, item.baseCount + item.derivCount + item.quantCount);
  const baseShare = item.baseCount / totalRoles;
  const derivShare = item.derivCount / totalRoles;
  const seedGlow = Math.min(1, 0.35 + Math.log1p(item.seeders) / 6);
  const dots = Math.min(14, Math.max(5, Math.round(5 + Math.log1p(item.count) * 1.4)));

  return (
    <svg viewBox="0 0 240 66" className="w-full h-[64px] block select-none" aria-hidden="true">
      {/* Star specks */}
      {[18, 48, 86, 152, 196, 224].map((sx, i) => (
        <circle
          key={i}
          cx={sx}
          cy={8 + ((seedHash >>> (i * 3)) % 14)}
          r={0.85}
          fill="#fef3c7"
          opacity={0.35}
        />
      ))}

      {/* Bioluminescent ground puddle */}
      <ellipse cx="120" cy="57" rx="46" ry="5.5" fill="#4dd8ff" fillOpacity={0.14 * seedGlow} />
      <ellipse cx="120" cy="57" rx="26" ry="3.2" fill="#39ff88" fillOpacity={0.2 * seedGlow} />

      {/* Hanging Pandora tendrils */}
      {[-34, -18, 18, 34].map((dx, i) => (
        <line
          key={i}
          x1={120 + dx}
          y1={32}
          x2={120 + dx}
          y2={45 + ((seedHash >>> (i * 4)) % 9)}
          stroke={i % 2 === 0 ? "#4dd8ff" : "#e879f9"}
          strokeWidth="0.9"
          strokeOpacity={0.35 + seedGlow * 0.35}
        />
      ))}

      {/* Trunk & boughs */}
      <path
        d="M120 57 V31 M120 40 L101 27 M120 40 L139 27"
        stroke="#855b3c"
        strokeWidth="2.4"
        strokeLinecap="round"
        fill="none"
      />

      {/* Canopy foliage */}
      <ellipse
        cx="120"
        cy="26"
        rx="44"
        ry="15"
        fill="#0d3b2e"
        fillOpacity="0.88"
        stroke="#4dd8ff"
        strokeWidth="0.9"
        strokeOpacity="0.5"
      />
      <ellipse cx="120" cy="22" rx="31" ry="9.5" fill="#14533f" fillOpacity="0.72" />

      {/* Role-colored glowing canopy blossoms */}
      {Array.from({ length: dots }).map((_, i) => {
        const bh = deterministicHash(`${item.family.id}-m-${i}`);
        const angle = (i / dots) * Math.PI * 2 + ((bh % 50) / 80);
        const rf = 0.25 + (((bh >>> 6) % 65) / 100);
        const bx = 120 + Math.cos(angle) * 38 * rf;
        const by = 25 + Math.sin(angle) * 12 * rf;
        const frac = i / dots;
        const fill =
          frac < baseShare ? "#39ff88" : frac < baseShare + derivShare ? "#4dd8ff" : "#e879f9";
        return <circle key={i} cx={bx} cy={by} r={1.85} fill={fill} opacity={0.9} />;
      })}

      {/* Left/right subtle live badges */}
      <text x="8" y="59" fill="#94a3b8" fontSize="7.5" fontFamily="var(--font-mono)">
        {item.family.schematic.root}
      </text>
      <text x="232" y="59" textAnchor="end" fill="#39ff88" fontSize="7.5" fontFamily="var(--font-mono)" fontWeight="600">
        {item.seeders > 0 ? `${item.seeders}S` : item.family.schematic.leafTop}
      </text>
    </svg>
  );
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
