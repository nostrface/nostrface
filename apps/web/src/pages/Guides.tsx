/**
 * NostrFace Operator Field Manual (`/guides` & `/guides/:slug`).
 * Built from the NostrFace v2 Stitch designs (`docs/design/v2/guides-hub.png` &
 * `docs/design/v2/guides-reader.png`): Split Mission Control Hero + live terminal
 * command preview, sticky Mission Tracks & 3-Layer Stack rail, asymmetric Bento
 * Dossier Grid (DOC-01..DOC-12), and 2-column Playbook Reader with On-This-Page
 * outline and Blueprint Schematics.
 */
import { Fragment, useEffect, useMemo, useState, type MouseEvent } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  ExternalLink,
  HardDrive,
  Info,
  Link2,
  Network,
  Radio,
  ShieldCheck,
  Terminal,
  X,
} from "lucide-react";
import {
  findGuide,
  GUIDE_CATEGORIES,
  GUIDES,
  HERO_MISSION_GOALS,
  type GuideCategory,
  type GuideCommand,
  type GuideItem,
  type GuideStep,
  type GuideTab,
} from "../lib/guides";
import GuideDiagram from "../components/GuideDiagram";
import BeginnerToolkit from "../components/BeginnerToolkit";
import { Button, Panel } from "../components/ui";
import { localizeCategoryLabel, localizeGuide, localizeHeroGoal } from "../lib/guideI18n";
import { usePageTitle, useT } from "../lib/i18n";

/** Safely render inline `code`, **bold**, and allowlisted `[label](https://...)` links without raw HTML injection. */
function RichInline({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\((?:https:\/\/[^\s)]+|\/[^\s)]*)\))/g);
  return (
    <>
      {parts.map((part, i) => {
        if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
          return (
            <code
              key={i}
              className="rounded border border-edge bg-panel-subtle px-1.5 py-0.5 font-mono text-[0.9em] text-ink"
            >
              {part.slice(1, -1)}
            </code>
          );
        }
        if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
          return (
            <strong key={i} className="font-semibold text-ink">
              {part.slice(2, -2)}
            </strong>
          );
        }
        const linkMatch = part.match(/^\[([^\]]+)\]\((https:\/\/[^\s)]+|\/[^\s)]*)\)$/);
        if (linkMatch) {
          const [, label, href] = linkMatch;
          if (href.startsWith("/")) {
            return (
              <Link key={i} to={href} className="font-medium text-primary hover:underline">
                {label}
              </Link>
            );
          }
          return (
            <a
              key={i}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-primary hover:underline"
            >
              {label}
            </a>
          );
        }
        return <Fragment key={i}>{part}</Fragment>;
      })}
    </>
  );
}

function CommandBlock({ label, cmd, note }: GuideCommand) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const trimmed = cmd.trim();
  const isUrl =
    /^https?:\/\/|^ws:\/\/|^wss:\/\//.test(trimmed) &&
    !trimmed.includes("\n") &&
    !trimmed.includes(" ");

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard denied */
    }
  };

  return (
    <div className="space-y-1.5">
      {label && (
        <div className="font-mono text-[10px] font-semibold uppercase tracking-widest text-ink-faint">
          {label}
        </div>
      )}
      <div className="rounded border border-edge-strong bg-bg/90 overflow-hidden">
        <div className="flex items-start justify-between gap-2 px-3.5 py-2.5">
          <pre className="flex-1 min-w-0 overflow-x-auto font-mono text-xs text-ink leading-relaxed whitespace-pre-wrap break-all">
            <code>
              {!isUrl && <span className="text-primary select-none mr-2">$</span>}
              {isUrl && trimmed.startsWith("http") ? (
                <a
                  href={trimmed}
                  target={trimmed.startsWith("https://nostrface.co/") ? undefined : "_blank"}
                  rel={trimmed.startsWith("https://nostrface.co/") ? undefined : "noopener noreferrer"}
                  className="text-primary hover:underline"
                >
                  {trimmed}
                </a>
              ) : (
                cmd
              )}
            </code>
          </pre>
          <button
            type="button"
            onClick={onCopy}
            className="shrink-0 inline-flex items-center gap-1 rounded border border-edge bg-panel px-2.5 py-1 font-mono text-[11px] font-semibold text-ink-dim hover:border-primary hover:text-primary transition-colors cursor-pointer"
            title={t("guide.ui.copyCommand")}
          >
            {copied ? (
              <Check className="w-3 h-3 text-ok" aria-hidden="true" />
            ) : (
              <Copy className="w-3 h-3" aria-hidden="true" />
            )}
            {copied ? t("guide.ui.copied") : t("guide.ui.copy")}
          </button>
        </div>
        {note && (
          <div className="border-t border-edge/80 bg-panel-subtle px-3.5 py-1.5 font-mono text-[11px] text-ink-faint">
            {note}
          </div>
        )}
      </div>
    </div>
  );
}

function InlineCopyBar({ cmd }: { cmd: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);

  const onCopy = async (e: MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(cmd);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      /* clipboard denied */
    }
  };

  return (
    <div className="flex items-center justify-between gap-2 rounded border border-edge bg-bg/90 px-3 py-2 font-mono text-[11px]">
      <div className="flex items-center gap-1.5 min-w-0 truncate text-ink-dim">
        <span className="text-primary select-none shrink-0">$</span>
        <code className="truncate text-ink">{cmd}</code>
      </div>
      <button
        type="button"
        onClick={onCopy}
        className="shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-ink-faint hover:text-primary transition-colors cursor-pointer"
        title={t("guide.ui.copyCommand")}
      >
        {copied ? t("guide.ui.copiedUpper") : t("guide.ui.copyUpper")}
      </button>
    </div>
  );
}

function StepPanel({ step, index }: { step: GuideStep; index: number }) {
  const t = useT();
  const tabs: GuideTab[] = step.tabs ?? [];
  const [activeTabId, setActiveTabId] = useState(tabs[0]?.id ?? "");

  useEffect(() => {
    if (tabs.length > 0 && !tabs.some((t) => t.id === activeTabId)) {
      setActiveTabId(tabs[0].id);
    }
  }, [tabs, activeTabId]);

  const currentTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
  const stepNum = String(index + 1).padStart(2, "0");

  return (
    <section id={`step-${stepNum}`} className="scroll-mt-20">
      <Panel className="p-5 sm:p-6 space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5 flex-wrap">
          <span className="rounded border border-primary/50 bg-primary-tint px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-widest text-primary">
            {t("guide.ui.step", { n: stepNum })}
          </span>
          <h2 className="font-display text-lg sm:text-xl font-bold text-ink">
            {step.title}
          </h2>
        </div>

        {/* Inline segmented runtime switcher inside step header (Stitch Reader layout) */}
        {tabs.length > 0 && (
          <div
            className="inline-flex items-center gap-1 rounded border border-edge-strong bg-bg/90 p-0.5 flex-wrap"
            role="tablist"
          >
            {tabs.map((tab) => {
              const active = tab.id === currentTab?.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTabId(tab.id)}
                  className={`rounded px-2.5 py-1 font-mono text-[11px] font-semibold transition-colors cursor-pointer ${
                    active
                      ? "bg-primary text-on-primary"
                      : "text-ink-dim hover:text-ink"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <p className="text-sm text-ink-dim leading-relaxed">
        <RichInline text={step.body} />
      </p>

      {currentTab && (
        <div className="space-y-2.5">
          {currentTab.description && (
            <p className="font-mono text-xs text-ink-dim leading-relaxed">
              <RichInline text={currentTab.description} />
            </p>
          )}
          {currentTab.commands.map((c, idx) => (
            <CommandBlock key={`${currentTab.id}-${idx}`} label={c.label} cmd={c.cmd} note={c.note} />
          ))}
        </div>
      )}

      {step.commands && step.commands.length > 0 && (
        <div className="space-y-3">
          {step.commands.map((c, idx) => (
            <CommandBlock key={idx} label={c.label} cmd={c.cmd} note={c.note} />
          ))}
        </div>
      )}

      {step.callout && (
        <div
          className={`rounded border px-4 py-3 flex items-start gap-2.5 text-xs leading-relaxed ${
            step.callout.tone === "ok"
              ? "border-ok/45 bg-ok-tint/45 text-ink"
              : step.callout.tone === "warn"
                ? "border-warn/45 bg-warn-tint/50 text-ink"
                : "border-info/45 bg-info-tint/45 text-ink"
          }`}
        >
          {step.callout.tone === "ok" ? (
            <ShieldCheck className="w-4 h-4 text-ok shrink-0 mt-0.5" aria-hidden="true" />
          ) : step.callout.tone === "warn" ? (
            <AlertTriangle className="w-4 h-4 text-warn shrink-0 mt-0.5" aria-hidden="true" />
          ) : (
            <Info className="w-4 h-4 text-info shrink-0 mt-0.5" aria-hidden="true" />
          )}
          <div className="space-y-0.5">
            <div className="font-mono text-[11px] font-semibold uppercase tracking-wider text-ink">
              {step.callout.title}
            </div>
            <p className="text-ink-dim">
              <RichInline text={step.callout.body} />
            </p>
          </div>
        </div>
      )}
      </Panel>
    </section>
  );
}

function GuideDetailView({ guide: source }: { guide: GuideItem }) {
  const t = useT();
  const [copiedLink, setCopiedLink] = useState(false);
  const guide = useMemo(() => localizeGuide(source), [source, t]);
  const guides = useMemo(() => GUIDES.map(localizeGuide), [t]);

  const idx = guides.findIndex((g) => g.slug === guide.slug);
  const prev = idx > 0 ? guides[idx - 1] : null;
  const next = idx >= 0 && idx < guides.length - 1 ? guides[idx + 1] : null;
  const flagsStepNum = String(guide.steps.length + 1).padStart(2, "0");

  usePageTitle(t("guide.ui.pageTitle.dossier", { doc: guide.docCode, title: guide.title }));

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
  }, [guide.slug]);

  const copyShareUrl = async () => {
    try {
      const url = `${window.location.origin}/guides/${guide.slug}`;
      await navigator.clipboard.writeText(url);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1500);
    } catch {
      /* denied */
    }
  };

  return (
    <main className="mx-auto max-w-[1440px] px-4 sm:px-6 py-6 space-y-6">
      <div className="flex flex-col lg:flex-row gap-6 items-start">
        {/* Left Sticky Rail (260px — matches Hub & Search sidebar) */}
        <aside className="w-full lg:w-[260px] shrink-0 lg:sticky lg:top-20 space-y-5">
          <Link
            to="/guides"
            className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold uppercase tracking-wider text-ink-dim hover:text-primary transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
            {t("guide.ui.fieldManual")}
          </Link>

          {/* On This Page */}
          <Panel className="p-4 space-y-3">
            <div className="font-mono text-[10px] font-semibold uppercase tracking-widest text-ink-faint">
              {t("guide.ui.onThisPage")}
            </div>
            <nav aria-label={t("guide.ui.playbookSteps")} className="space-y-1">
              {guide.steps.map((s, i) => {
                const num = String(i + 1).padStart(2, "0");
                return (
                  <a
                    key={num}
                    href={`#step-${num}`}
                    className={`flex items-center justify-between gap-2 rounded px-2.5 py-1.5 font-mono text-xs transition-colors ${
                      i === 0
                        ? "border-l-2 border-primary bg-panel-subtle text-primary font-semibold"
                        : "border-l-2 border-transparent text-ink-dim hover:bg-panel-subtle hover:text-ink"
                    }`}
                  >
                    <span className="truncate">{s.shortLabel}</span>
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        i === 0 ? "bg-primary" : "bg-edge-strong"
                      }`}
                      aria-hidden="true"
                    />
                  </a>
                );
              })}
              {guide.quickRef && guide.quickRef.length > 0 && (
                <a
                  href={`#step-${flagsStepNum}`}
                  className="flex items-center justify-between gap-2 rounded border-l-2 border-transparent px-2.5 py-1.5 font-mono text-xs text-ink-dim hover:bg-panel-subtle hover:text-ink transition-colors"
                >
                  <span className="truncate">
                    {flagsStepNum} {guide.quickRefTitle ?? t("guide.ui.quickReference")}
                  </span>
                  <span className="w-1.5 h-1.5 rounded-full bg-edge-strong shrink-0" aria-hidden="true" />
                </a>
              )}
            </nav>

            <div className="pt-2 border-t border-edge">
              <Button variant="secondary" size="sm" onClick={copyShareUrl} className="w-full justify-center">
                {copiedLink ? (
                  <Check className="w-3.5 h-3.5 text-ok" aria-hidden="true" />
                ) : (
                  <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                {copiedLink ? t("guide.ui.linkCopied") : t("guide.ui.shareDossier")}
              </Button>
            </div>
          </Panel>

          {/* Sibling Playbook Index */}
          <Panel className="p-4 space-y-2.5 hidden lg:block">
            <div className="font-mono text-[10px] font-semibold uppercase tracking-widest text-ink-faint">
              {t("guide.ui.playbookIndex", { n: guides.length })}
            </div>
            <ul className="space-y-1 font-mono text-[11px]">
              {guides.map((item) => {
                const active = item.slug === guide.slug;
                return (
                  <li key={item.slug}>
                    <Link
                      to={`/guides/${item.slug}`}
                      className={`flex items-center gap-2 rounded px-2 py-1.5 transition-colors ${
                        active
                          ? "border border-primary/50 bg-primary-tint/50 text-primary font-semibold"
                          : "text-ink-dim hover:bg-panel-subtle hover:text-ink"
                      }`}
                    >
                      <span
                        className={`text-[10px] shrink-0 ${
                          active
                            ? "text-primary"
                            : item.opsec
                              ? "text-warn"
                              : "text-ink-faint"
                        }`}
                      >
                        {item.docCode}
                      </span>
                      <span className="truncate">{item.shortTitle}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </Panel>
        </aside>

        {/* Right Main Reader Column */}
        <article className="flex-1 min-w-0 w-full space-y-6">
          {/* Dossier Header */}
          <Panel className="p-5 sm:p-6 space-y-4">
            <div className="inline-flex items-center gap-2 rounded border border-edge-strong bg-bg/90 px-2.5 py-1 font-mono text-[11px]">
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  guide.opsec ? "bg-warn" : "bg-primary"
                }`}
                aria-hidden="true"
              />
              <span className={guide.opsec ? "text-warn font-semibold" : "text-primary font-semibold"}>
                {guide.docCode} // {guide.badge.toUpperCase()} · {guide.readTime}
              </span>
            </div>

            <h1 className="font-display text-2xl sm:text-4xl font-bold tracking-tight text-ink">
              {guide.title}
            </h1>

            <p className="text-sm sm:text-base text-ink-dim leading-relaxed max-w-2xl">
              {guide.summary}
            </p>

            <div className="flex flex-wrap gap-1.5 pt-1">
              {guide.highlights.map((chip, i) => (
                <span
                  key={chip}
                  className={`rounded border border-edge-strong bg-bg/90 px-2.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider ${
                    i === 0
                      ? "text-primary"
                      : i === guide.highlights.length - 1
                        ? "text-warn"
                        : "text-info"
                  }`}
                >
                  {chip}
                </span>
              ))}
            </div>
          </Panel>

          {/* Blueprint Schematic */}
          <GuideDiagram
            slug={guide.slug}
            title={guide.schematicTitle}
            figure={guide.schematicFigure}
            transport={guide.schematicTransport}
            caption={guide.diagramCaption}
          />

          {/* Interactive Starter Pack & Windows/Mac/Linux Offline Client Matrix for Beginners */}
          {guide.slug === "beginners" && <BeginnerToolkit />}

          {/* Execution Steps */}
          <div className="space-y-5">
            {guide.steps.map((step, i) => (
              <StepPanel key={`${guide.slug}-${i}`} step={step} index={i} />
            ))}
          </div>

          {/* Quick Reference Grid */}
          {guide.quickRef && guide.quickRef.length > 0 && (
            <section id={`step-${flagsStepNum}`} className="scroll-mt-20">
              <Panel className="p-5 sm:p-6 space-y-4">
              <div className="flex items-center gap-2.5">
                <span className="rounded border border-primary/50 bg-primary-tint px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-widest text-primary">
                  {t("guide.ui.step", { n: flagsStepNum })}
                </span>
                <h2 className="font-display text-lg sm:text-xl font-bold text-ink">
                  {guide.quickRefTitle ?? t("guide.ui.quickReference")}
                </h2>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {guide.quickRef.map((row) => (
                  <div
                    key={row.flag}
                    className="rounded border border-edge bg-bg/90 p-3.5 space-y-1"
                  >
                    <code className="font-mono text-xs font-semibold text-primary break-all">
                      {row.flag}
                    </code>
                    <p className="font-mono text-[11px] text-ink-dim leading-relaxed">
                      {row.description}
                    </p>
                  </div>
                ))}
              </div>
              </Panel>
            </section>
          )}

          {/* Action CTA Strip */}
          <Panel className="p-5 border-primary/40 flex items-center justify-between gap-4 flex-wrap">
            <div className="space-y-1">
              <div className="font-mono text-[10px] font-semibold uppercase tracking-widest text-primary">
                {t("guide.ui.executeLive")}
              </div>
              <div className="font-display text-base sm:text-lg font-bold text-ink">
                {t("guide.ui.readyToRun", { doc: guide.docCode })}
              </div>
            </div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <Link
                to={guide.cta.to}
                className="ow-btn-primary inline-flex items-center gap-1.5 rounded bg-primary px-4 py-2 font-mono text-xs font-semibold uppercase tracking-wider text-on-primary hover:bg-primary-hover"
              >
                {guide.cta.label}
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </Link>
              <Link
                to="/cli"
                className="ow-btn-secondary inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel-subtle px-3.5 py-2 font-mono text-xs font-semibold text-ink hover:border-primary hover:text-primary"
              >
                <Terminal className="w-3.5 h-3.5" aria-hidden="true" />
                {t("guide.ui.cliNode")}
              </Link>
            </div>
          </Panel>

          {/* Prev / Next Dossier Footer */}
          <nav aria-label={t("guide.ui.adjacentDossiers")} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {prev ? (
              <Link
                to={`/guides/${prev.slug}`}
                className="group rounded border border-edge bg-panel p-4 hover:border-primary transition-colors space-y-1"
              >
                <div className="font-mono text-[10px] uppercase tracking-widest text-ink-faint group-hover:text-primary">
                  {t("guide.ui.previous")}
                </div>
                <div className="font-display text-sm font-bold text-ink group-hover:text-primary">
                  {prev.docCode} // {prev.shortTitle}
                </div>
              </Link>
            ) : (
              <Link
                to="/guides"
                className="group rounded border border-edge bg-panel p-4 hover:border-primary transition-colors space-y-1"
              >
                <div className="font-mono text-[10px] uppercase tracking-widest text-ink-faint group-hover:text-primary">
                  {t("guide.ui.previous")}
                </div>
                <div className="font-display text-sm font-bold text-ink group-hover:text-primary">
                  {t("guide.ui.fieldManualIndex")}
                </div>
              </Link>
            )}
            {next ? (
              <Link
                to={`/guides/${next.slug}`}
                className="group rounded border border-edge bg-panel p-4 hover:border-primary transition-colors space-y-1 sm:text-right"
              >
                <div className="font-mono text-[10px] uppercase tracking-widest text-ink-faint group-hover:text-primary">
                  {t("guide.ui.nextDossier")}
                </div>
                <div className="font-display text-sm font-bold text-ink group-hover:text-primary">
                  {next.docCode} // {next.shortTitle}
                </div>
              </Link>
            ) : (
              <Link
                to="/guides"
                className="group rounded border border-edge bg-panel p-4 hover:border-primary transition-colors space-y-1 sm:text-right"
              >
                <div className="font-mono text-[10px] uppercase tracking-widest text-ink-faint group-hover:text-primary">
                  {t("guide.ui.complete")}
                </div>
                <div className="font-display text-sm font-bold text-ink group-hover:text-primary">
                  {t("guide.ui.backToAll", { n: guides.length })}
                </div>
              </Link>
            )}
          </nav>
        </article>
      </div>
    </main>
  );
}

function GuidesHubView() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const catRaw = (params.get("cat") ?? "all") as GuideCategory;
  const activeCat: GuideCategory = GUIDE_CATEGORIES.some((c) => c.id === catRaw)
    ? catRaw
    : "all";
  const query = params.get("q") ?? "";

  const guides = useMemo(() => GUIDES.map(localizeGuide), [t]);
  const categories = useMemo(
    () =>
      GUIDE_CATEGORIES.map((c) => ({
        ...c,
        label: localizeCategoryLabel(c.id, c.label),
      })),
    [t],
  );
  const goals = useMemo(() => HERO_MISSION_GOALS.map(localizeHeroGoal), [t]);

  const [goalId, setGoalId] = useState(HERO_MISSION_GOALS[0].id);
  const [copiedHero, setCopiedHero] = useState(false);

  const activeGoal = goals.find((g) => g.id === goalId) ?? goals[0];

  usePageTitle(t("guide.ui.pageTitle.manual"));

  const setFilter = (patch: { cat?: GuideCategory; q?: string }) => {
    const next = new URLSearchParams(params);
    const nextCat = patch.cat !== undefined ? patch.cat : activeCat;
    const nextQ = patch.q !== undefined ? patch.q : query;
    if (nextCat !== "all") next.set("cat", nextCat);
    else next.delete("cat");
    if (nextQ.trim()) next.set("q", nextQ);
    else next.delete("q");
    setParams(next, { replace: true });
  };

  const copyHeroCommand = async () => {
    try {
      await navigator.clipboard.writeText(activeGoal.command);
      setCopiedHero(true);
      setTimeout(() => setCopiedHero(false), 1500);
    } catch {
      /* denied */
    }
  };

  const visibleGuides = useMemo(() => {
    const q = query.trim().toLowerCase();
    return guides.filter((g) => {
      if (activeCat !== "all" && g.category !== activeCat) return false;
      if (!q) return true;
      const source = GUIDES.find((item) => item.slug === g.slug);
      const haystack = [
        g.docCode,
        g.title,
        g.shortTitle,
        g.summary,
        g.badge,
        g.slug,
        g.oneLiner,
        ...g.highlights,
        ...g.steps.map((s) => `${s.title} ${s.body}`),
        source?.title,
        source?.shortTitle,
        source?.summary,
        source?.badge,
        ...(source?.highlights ?? []),
      ]
        .join(" ")
        .toLowerCase();
      return q.split(/\s+/).every((tok) => haystack.includes(tok));
    });
  }, [activeCat, guides, query]);

  return (
    <main className="mx-auto max-w-[1440px] px-4 sm:px-6 py-6 space-y-6">
      {/* Top Split Mission Control Hero (Stitch Field Manual Hub) */}
      <Panel className="p-4 sm:p-5 border-primary/45 bg-primary-tint/20 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="font-mono text-[10px] font-semibold uppercase tracking-widest text-primary">
            {t("guide.ui.newToLocalAi")}
          </div>
          <p className="text-sm text-ink leading-snug">
            <RichInline text={t("guide.ui.beginnerBlurb")} />
          </p>
        </div>
        <Link
          to="/guides/beginners"
          className="inline-flex items-center gap-1.5 shrink-0 rounded border border-primary bg-primary px-3.5 py-2 font-mono text-xs font-semibold text-on-primary hover:opacity-90 transition-opacity"
        >
          {t("guide.ui.openBeginnerGuide")}
        </Link>
      </Panel>

      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* Left: Mission Title & Goal Selector */}
        <Panel className="lg:col-span-6 p-5 sm:p-6 flex flex-col justify-between gap-5">
          <div className="space-y-3">
            <div className="inline-flex items-center gap-2 rounded border border-edge-strong bg-bg/90 px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-widest text-primary">
              <span className="w-1.5 h-1.5 rounded-full bg-primary" aria-hidden="true" />
              {t("guide.ui.zeroCentralStorage")}
            </div>
            <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-ink">
              {t("guide.ui.operatorFieldManual")}
            </h1>
            <p className="text-sm text-ink-dim leading-relaxed max-w-xl">
              {t("guide.ui.manualSubtitle")}
            </p>
          </div>

          <div className="space-y-2">
            <div className="font-mono text-[10px] font-semibold uppercase tracking-widest text-ink-faint">
              {t("guide.ui.selectMissionGoal")}
            </div>
            <div className="flex flex-wrap gap-1.5" role="tablist" aria-label={t("guide.ui.missionGoalSelector")}>
              {goals.map((goal) => {
                const active = goal.id === activeGoal.id;
                return (
                  <button
                    key={goal.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setGoalId(goal.id)}
                    className={`rounded border px-2.5 py-1.5 font-mono text-xs font-semibold transition-colors cursor-pointer ${
                      active
                        ? "border-primary bg-primary text-on-primary ow-glow"
                        : "border-edge-strong bg-bg/90 text-ink-dim hover:border-primary hover:text-primary"
                    }`}
                  >
                    {goal.label}
                  </button>
                );
              })}
            </div>
          </div>
        </Panel>

        {/* Right: Live Interactive Terminal Preview */}
        <div className="lg:col-span-6 rounded border border-edge-strong bg-bg/95 flex flex-col justify-between overflow-hidden">
          <div className="flex items-center justify-between gap-2 px-4 py-2.5 bg-panel-subtle border-b border-edge">
            <div className="flex items-center gap-2.5">
              <div className="flex items-center gap-1.5" aria-hidden="true">
                <span className="w-2.5 h-2.5 rounded-full bg-danger/85" />
                <span className="w-2.5 h-2.5 rounded-full bg-warn/90" />
                <span className="w-2.5 h-2.5 rounded-full bg-primary" />
              </div>
              <span className="font-mono text-[11px] text-ink-dim">{t("guide.ui.terminalTitle")}</span>
            </div>
            <div className="flex items-center gap-2">
              <Link
                to={`/guides/${activeGoal.slug}`}
                className="font-mono text-[10px] font-semibold uppercase tracking-wider text-primary hover:underline"
              >
                {t("guide.ui.openDoc", { doc: activeGoal.docCode })}
              </Link>
              <button
                type="button"
                onClick={copyHeroCommand}
                className="inline-flex items-center gap-1 rounded border border-edge-strong bg-panel px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-ink hover:border-primary hover:text-primary transition-colors cursor-pointer"
              >
                {copiedHero ? (
                  <Check className="w-3 h-3 text-ok" aria-hidden="true" />
                ) : (
                  <Copy className="w-3 h-3" aria-hidden="true" />
                )}
                {copiedHero ? t("guide.ui.copiedUpper") : t("guide.ui.copyUpper")}
              </button>
            </div>
          </div>

          <div className="p-4 sm:p-5 font-mono text-xs space-y-2.5 flex-1">
            <div className="flex items-start gap-2 text-ink font-semibold">
              <span className="text-primary select-none">$</span>
              <code className="break-all leading-relaxed">{activeGoal.command}</code>
            </div>
            <div className="space-y-1 text-[11px] leading-relaxed pt-1">
              {activeGoal.outputLines.map((line, i) => (
                <div
                  key={i}
                  className={
                    line.tone === "ok"
                      ? "text-primary"
                      : line.tone === "info"
                        ? "text-info"
                        : line.tone === "warn"
                          ? "text-warn"
                          : "text-ink-dim"
                  }
                >
                  {line.text}
                </div>
              ))}
            </div>
          </div>

          <div className="px-4 py-2.5 bg-panel border-t border-edge flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 flex-wrap">
              {activeGoal.badges.map((b) => (
                <span
                  key={b.label}
                  className={`rounded border border-edge bg-bg/90 px-2 py-0.5 font-mono text-[10px] font-semibold ${
                    b.tone === "ok"
                      ? "text-primary"
                      : b.tone === "warn"
                        ? "text-warn"
                        : "text-info"
                  }`}
                >
                  {b.label}
                </span>
              ))}
            </div>
            <span className="font-mono text-[10px] uppercase tracking-widest text-ink-faint">
              {activeGoal.statusTag}
            </span>
          </div>
        </div>
      </section>

      {/* 2-Column Editorial Field Manual Layout */}
      <section className="flex flex-col lg:flex-row gap-5 items-start">
        {/* Left Sticky Rail (260px) */}
        <aside className="w-full lg:w-[260px] shrink-0 lg:sticky lg:top-20 space-y-4">
          {/* Live Dossier Filter */}
          <Panel className="p-3.5 space-y-2">
            <label
              htmlFor="dossier-filter"
              className="block font-mono text-[10px] font-semibold uppercase tracking-widest text-ink-faint"
            >
              {t("guide.ui.filterDossiers")}
            </label>
            <div className="relative flex items-center">
              <span
                className="pointer-events-none absolute left-2.5 font-mono text-xs text-primary font-bold"
                aria-hidden="true"
              >
                &gt;
              </span>
              <input
                id="dossier-filter"
                type="search"
                value={query}
                onChange={(e) => setFilter({ q: e.target.value })}
                placeholder={t("guide.ui.filterPlaceholder")}
                className="w-full rounded border border-edge-strong bg-bg/90 pl-6 pr-7 py-1.5 font-mono text-xs text-ink placeholder:text-ink-faint focus:outline-none focus:border-primary"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setFilter({ q: "" })}
                  aria-label={t("guide.ui.clearFilter")}
                  className="absolute right-2 rounded p-0.5 text-ink-faint hover:text-ink cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          </Panel>

          {/* Numbered Mission Tracks */}
          <Panel className="p-3.5 space-y-2">
            <div className="font-mono text-[10px] font-semibold uppercase tracking-widest text-ink-faint">
              {t("guide.ui.missionTracks")}
            </div>
            <ul className="space-y-1" role="tablist" aria-label={t("guide.ui.missionTracksAria")}>
              {categories.map((cat) => {
                const active = activeCat === cat.id;
                const count =
                  cat.id === "all"
                    ? guides.length
                    : guides.filter((g) => g.category === cat.id).length;
                return (
                  <li key={cat.id}>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setFilter({ cat: cat.id })}
                      className={`w-full flex items-center justify-between gap-2 rounded px-2.5 py-1.5 font-mono text-xs transition-colors cursor-pointer ${
                        active
                          ? "border-l-2 border-primary bg-panel-subtle text-primary font-semibold"
                          : "border-l-2 border-transparent text-ink-dim hover:bg-panel-subtle hover:text-ink"
                      }`}
                    >
                      <span className="truncate">
                        {cat.code} {cat.label}
                      </span>
                      <span className="text-[10px] opacity-70 tabular-nums">{count}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </Panel>

          {/* 3-Layer Cryptographic Stack Status Card */}
          <Panel className="p-3.5 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[10px] font-semibold uppercase tracking-widest text-ink-faint">
                {t("guide.ui.threeLayerStack")}
              </span>
              <span className="w-2 h-2 rounded-full bg-primary" aria-hidden="true" />
            </div>
            <div className="space-y-2">
              <div className="rounded border border-edge bg-bg/90 p-2.5">
                <div className="font-mono text-[10px] font-semibold uppercase tracking-wider text-primary">
                  {t("guide.ui.layer1")}
                </div>
                <div className="font-mono text-xs text-ink mt-0.5">{t("guide.ui.layer1Value")}</div>
              </div>
              <div className="rounded border border-edge bg-bg/90 p-2.5">
                <div className="font-mono text-[10px] font-semibold uppercase tracking-wider text-info">
                  {t("guide.ui.layer2")}
                </div>
                <div className="font-mono text-xs text-ink mt-0.5">{t("guide.ui.layer2Value")}</div>
              </div>
              <div className="rounded border border-edge bg-bg/90 p-2.5">
                <div className="font-mono text-[10px] font-semibold uppercase tracking-wider text-warn">
                  {t("guide.ui.layer3")}
                </div>
                <div className="font-mono text-xs text-ink mt-0.5">{t("guide.ui.layer3Value")}</div>
              </div>
            </div>
          </Panel>
        </aside>

        {/* Right Main Area: Asymmetric Bento Dossier Grid */}
        <div className="flex-1 min-w-0 space-y-4">
          {visibleGuides.length === 0 ? (
            <Panel className="p-8 text-center font-mono text-xs text-ink-dim space-y-3">
              <p>{t("guide.ui.noMatch", { query })}</p>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setFilter({ cat: "all", q: "" })}
              >
                {t("guide.ui.showAll", { n: guides.length })}
              </Button>
            </Panel>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {visibleGuides.map((g) => {
                // Featured wide DOC-01 dossier
                if (g.featured && activeCat === "all" && !query.trim()) {
                  return (
                    <Link
                      key={g.slug}
                      to={`/guides/${g.slug}`}
                      className="group md:col-span-2 rounded border border-edge-strong bg-panel p-5 sm:p-6 hover:border-primary hover:border-l-2 transition-all space-y-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5">
                          <span className="rounded bg-primary px-2 py-0.5 font-mono text-[10px] font-bold text-on-primary">
                            {g.docCode}
                          </span>
                          <span className="font-mono text-[10px] font-semibold uppercase tracking-widest text-ink-faint">
                            {t("guide.ui.startHereFundamentals")}
                          </span>
                        </div>
                        <span className="rounded border border-edge bg-bg/90 px-2 py-0.5 font-mono text-[10px] text-ink-dim">
                          {g.readTime}
                        </span>
                      </div>

                      <div className="space-y-1.5">
                        <h2 className="font-display text-xl sm:text-2xl font-bold text-ink group-hover:text-primary transition-colors">
                          {g.docCode} // {g.title}
                        </h2>
                        <p className="text-xs sm:text-sm text-ink-dim leading-relaxed max-w-3xl">
                          {g.summary}
                        </p>
                      </div>

                      {/* Inline 3-Stage Mini Schematic */}
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 rounded border border-edge bg-bg/90 p-3.5">
                        <div className="flex items-center gap-2.5">
                          <HardDrive className="w-4 h-4 text-primary shrink-0" aria-hidden="true" />
                          <div>
                            <div className="font-mono text-[10px] font-bold uppercase tracking-wider text-primary">
                              {t("guide.ui.mini.openWeights")}
                            </div>
                            <div className="font-mono text-[11px] text-ink-dim">{t("guide.ui.mini.openWeightsSub")}</div>
                          </div>
                        </div>
                        <div className="flex items-center gap-2.5">
                          <Radio className="w-4 h-4 text-info shrink-0" aria-hidden="true" />
                          <div>
                            <div className="font-mono text-[10px] font-bold uppercase tracking-wider text-info">
                              {t("guide.ui.mini.nostrNative")}
                            </div>
                            <div className="font-mono text-[11px] text-ink-dim">{t("guide.ui.mini.nostrNativeSub")}</div>
                          </div>
                        </div>
                        <div className="flex items-center gap-2.5">
                          <Network className="w-4 h-4 text-warn shrink-0" aria-hidden="true" />
                          <div>
                            <div className="font-mono text-[10px] font-bold uppercase tracking-wider text-warn">
                              {t("guide.ui.mini.zeroChokepoints")}
                            </div>
                            <div className="font-mono text-[11px] text-ink-dim">{t("guide.ui.mini.zeroChokepointsSub")}</div>
                          </div>
                        </div>
                      </div>

                      <InlineCopyBar cmd={g.oneLiner} />
                    </Link>
                  );
                }

                // Wide Amber OPSEC Footer Dossier (DOC-12)
                if (g.opsec && visibleGuides.length > 1) {
                  return (
                    <Link
                      key={g.slug}
                      to={`/guides/${g.slug}`}
                      className="group md:col-span-2 rounded border border-warn/45 bg-panel p-5 hover:border-warn transition-colors flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                    >
                      <div className="space-y-1.5 max-w-2xl">
                        <div className="font-mono text-[10px] font-bold uppercase tracking-widest text-warn">
                          {g.docCode} · {g.readTime} // {t("guide.ui.opsecTag")}
                        </div>
                        <h2 className="font-display text-lg sm:text-xl font-bold text-ink group-hover:text-warn transition-colors">
                          {g.title}
                        </h2>
                        <p className="text-xs text-ink-dim leading-relaxed">{g.summary}</p>
                      </div>
                      <div className="w-full lg:w-[360px] shrink-0">
                        <InlineCopyBar cmd={g.oneLiner} />
                      </div>
                    </Link>
                  );
                }

                // Standard Numbered Technical Dossier Card (DOC-02 .. DOC-11)
                return (
                  <Link
                    key={g.slug}
                    to={`/guides/${g.slug}`}
                    className="group rounded border border-edge bg-panel p-5 hover:border-primary transition-colors flex flex-col justify-between gap-4"
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2 font-mono text-[10px] uppercase tracking-widest">
                        <span className="font-bold text-primary">
                          {g.docCode} · {g.badge}
                        </span>
                        <span className="text-ink-faint">{g.readTime}</span>
                      </div>
                      <h2 className="font-display text-lg font-bold text-ink group-hover:text-primary transition-colors leading-snug">
                        {g.title}
                      </h2>
                      <p className="text-xs text-ink-dim leading-relaxed">{g.summary}</p>
                    </div>
                    <InlineCopyBar cmd={g.oneLiner} />
                  </Link>
                );
              })}
            </div>
          )}

          {/* Reference Docs Strip */}
          <Panel className="p-4 sm:p-5 bg-panel-subtle flex items-center justify-between gap-4 flex-wrap">
            <div className="space-y-0.5">
              <div className="font-display text-sm sm:text-base font-bold text-ink">
                {t("guide.ui.docsTitle")}
              </div>
              <p className="font-mono text-[11px] text-ink-dim">
                {t("guide.ui.docsSubtitle")}
              </p>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <a
                href="https://github.com/nostrface/nostrface/blob/main/docs/node-setup.md"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel px-3 py-1.5 font-mono text-xs font-semibold text-ink hover:border-primary hover:text-primary transition-colors"
              >
                {t("guide.ui.nodeSetup")}
                <ExternalLink className="w-3 h-3" aria-hidden="true" />
              </a>
              <Link
                to="/cli"
                className="inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel px-3 py-1.5 font-mono text-xs font-semibold text-ink hover:border-primary hover:text-primary transition-colors"
              >
                {t("guide.ui.cliNodeHub")}
              </Link>
              <Link
                to="/discover/3d"
                className="inline-flex items-center gap-1.5 rounded border border-primary/50 bg-primary-tint/50 px-3 py-1.5 font-mono text-xs font-semibold text-primary hover:bg-primary hover:text-on-primary transition-colors"
              >
                {t("guide.ui.forest")}
              </Link>
            </div>
          </Panel>
        </div>
      </section>
    </main>
  );
}

function GuideNotFound({ slug }: { slug: string }) {
  const t = useT();
  const last = String(GUIDES.length).padStart(2, "0");
  return (
    <main className="mx-auto max-w-xl px-4 py-16 text-center space-y-4">
      <div className="font-mono text-xs uppercase tracking-widest text-primary">
        {t("guide.ui.notFoundKicker")}
      </div>
      <h1 className="font-display text-2xl font-bold text-ink">
        {t("guide.ui.notFoundTitle", { slug })}
      </h1>
      <p className="font-mono text-xs text-ink-dim">
        {t("guide.ui.notFoundBody", { n: GUIDES.length, last })}
      </p>
      <Link
        to="/guides"
        className="ow-btn-primary inline-flex items-center gap-1.5 rounded bg-primary px-4 py-2 font-mono text-xs font-semibold uppercase tracking-wider text-on-primary hover:bg-primary-hover"
      >
        <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
        {t("guide.ui.backToManual")}
      </Link>
    </main>
  );
}

export default function Guides() {
  const { slug } = useParams();
  if (!slug) {
    return <GuidesHubView />;
  }
  const guide = findGuide(slug);
  if (!guide) {
    return <GuideNotFound slug={slug} />;
  }
  return <GuideDetailView guide={guide} />;
}
