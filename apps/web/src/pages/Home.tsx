/**
 * Home (`/`) — Minimal Manifesto & Comparison (Concept E) + Featured Models.
 * Low-density, high-whitespace landing page highlighting NostrFace's key differentiator
 * (signed Nostr kind:2003 catalog + BitTorrent v1+v2 + SHA-256) with the signature
 * pixelated `[██████░░░░]` swarm health bar. Full catalog lives at `/discover`.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  ArrowRight,
  Check,
  Clock,
  Copy,
  Flame,
  HeartHandshake,
  Layers,
  QrCode,
  Search as SearchIcon,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { verifyEvent } from "nostr-tools/pure";
import type { ParsedModelEvent } from "@nostrface/core";
import { archiveFileCount, useModelFeed, useSwarmHealth } from "../lib/feed";
import { resolveHealth } from "../lib/health";
import { canonicalOrgOf, classifyFamily, MAJOR_FAMILIES } from "../lib/families";
import { loadRelays } from "../lib/store";
import { getSocialRelation, shouldHideAuthor, useSocialGraph } from "../lib/socialGraph";
import { downloadCommandFor, humanSize, relativeTime, truncHex } from "../lib/format";
import { tCount, usePageTitle, useT } from "../lib/i18n";
import {
  AsciiHealthBar,
  Badge,
  Button,
  Chip,
  LoadingLine,
  Panel,
  StatusDot,
} from "../components/ui";
import HeroSwarmBackdrop from "../components/HeroSwarmBackdrop";
import CatalogStatsStrip, { computeCatalogKpi } from "../components/CatalogStatsStrip";
import PublisherBadge from "../components/PublisherBadge";
import ForestPreviewCard from "../components/ForestPreviewCard";
import Swarm3DPreviewCard from "../components/Swarm3DPreviewCard";
import pkg from "../../package.json";

type HeroTab = "search" | "seed" | "install";

const INSTALL_CMD = "curl -fsSL https://nostrface.co/install.sh | sh";
const INSTALL_WIN_CMD = "irm https://nostrface.co/install.ps1 | iex";
const AUTO_SEED_CMD = "nf pledge";
const DOCKER_PLEDGE_CMD =
  "docker run -d --name nostrface-seeder -p 51413:51413/tcp -p 51413:51413/udp -v nf-data:/data ghcr.io/nostrface/nf pledge --disk 50G --upload-limit 5M --yes";

const FLAGSHIP_MIN_BYTES = 10 * 1000 ** 3; // 10 GB minimum for flagship spotlight when available

function archivePath(m: ParsedModelEvent): string {
  return `/model/${m.infoHashHex}`;
}

const COMPARISON_ROWS = [
  {
    feature: "home.diff.indexOwner",
    hub: "home.diff.company",
    mirror: "home.diff.singleServer",
    nostrface: "home.diff.nostrRelays",
  },
  {
    feature: "home.diff.takedown",
    hub: "home.diff.no",
    mirror: "home.diff.partial",
    nostrface: "home.diff.yes",
  },
  {
    feature: "home.diff.verification",
    hub: "home.diff.trustHost",
    mirror: "home.diff.manifest",
    nostrface: "home.diff.schnorr",
  },
  {
    feature: "home.diff.accounts",
    hub: "home.diff.required",
    mirror: "home.diff.optional",
    nostrface: "home.diff.none",
  },
];

export default function Home() {
  const t = useT();
  usePageTitle(t("home.metaTitle"));
  const { models, status, error } = useModelFeed();
  const { index } = useSwarmHealth();
  const navigate = useNavigate();
  const searchRef = useRef<HTMLInputElement>(null);

  const [heroTab, setHeroTab] = useState<HeroTab>("search");
  const [installOs, setInstallOs] = useState<"unix" | "windows">(() =>
    typeof navigator !== "undefined" &&
    /Win/i.test(navigator.userAgent || navigator.platform || "")
      ? "windows"
      : "unix",
  );
  const [queryText, setQueryText] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [typedPlaceholder, setTypedPlaceholder] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const sg = useSocialGraph();
  const [primaryRelay] = useState<string>(() => loadRelays()[0] ?? "wss://relay.nostrface.co");

  // Deduplicated-by-infohash catalog rows
  const catalog = useMemo(() => {
    const seen = new Set<string>();
    const out = [];
    for (const m of models) {
      if (shouldHideAuthor(m.event.pubkey)) continue;
      const k = m.infoHashHex.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ m, health: resolveHealth(m, index) });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [models, index, sg.version]);

  const kpi = useMemo(() => computeCatalogKpi(catalog), [catalog]);

  // Flagship spotlight: top actively-seeded model (>= 10 GB preferred), dynamically ranked live
  const flagshipModel = useMemo(() => {
    const onlyModels = catalog.filter((r) => r.m.type === "model");
    if (onlyModels.length === 0) return null;
    const rank = (a: (typeof catalog)[number], b: (typeof catalog)[number]) => {
      const aV2 = a.m.infoHashV2 ? 1 : 0;
      const bV2 = b.m.infoHashV2 ? 1 : 0;
      return (
        b.health.seeders - a.health.seeders ||
        bV2 - aV2 ||
        b.m.totalSize - a.m.totalSize ||
        b.m.event.created_at - a.m.event.created_at
      );
    };
    const major = onlyModels.filter((r) => r.m.totalSize >= FLAGSHIP_MIN_BYTES && r.health.seeders > 0);
    const pool = major.length > 0 ? major : onlyModels;
    return [...pool].sort(rank)[0] ?? null;
  }, [catalog]);

  // Featured Models: top 3 live P2P model swarms diversified across distinct orgs & families
  const featuredModels = useMemo(() => {
    const onlyModels = catalog.filter((r) => r.m.type === "model");
    const pool = onlyModels.length >= 3 ? onlyModels : catalog;
    const seenIds = new Set<string>();
    const seenOrgs = new Set<string>();
    const seenFamilies = new Set<string>();
    if (flagshipModel) {
      seenIds.add(flagshipModel.m.modelId.toLowerCase());
      const fOrg = canonicalOrgOf(flagshipModel.m.modelId);
      if (fOrg) seenOrgs.add(fOrg);
      const fFam = classifyFamily(flagshipModel.m);
      if (fFam) seenFamilies.add(fFam);
    }

    const sorted = [...pool].sort((a, b) => {
      const aHash = a.m.files.length > 0 && a.m.files.every((f) => Boolean(f.sha256)) ? 1 : 0;
      const bHash = b.m.files.length > 0 && b.m.files.every((f) => Boolean(f.sha256)) ? 1 : 0;
      return (
        b.health.seeders - a.health.seeders ||
        bHash - aHash ||
        b.m.totalSize - a.m.totalSize ||
        b.m.event.created_at - a.m.event.created_at
      );
    });

    const out: typeof catalog = [];
    // Pass 1: diversify across distinct labs and model families
    for (const row of sorted) {
      if (out.length >= 3) break;
      const mid = row.m.modelId.toLowerCase();
      if (seenIds.has(mid)) continue;
      const org = canonicalOrgOf(row.m.modelId);
      const fam = classifyFamily(row.m);
      if ((org && seenOrgs.has(org)) || (fam && seenFamilies.has(fam))) continue;
      seenIds.add(mid);
      if (org) seenOrgs.add(org);
      if (fam) seenFamilies.add(fam);
      out.push(row);
    }
    // Pass 2: fill any remaining slots with highest-seeded distinct models
    for (const row of sorted) {
      if (out.length >= 3) break;
      const mid = row.m.modelId.toLowerCase();
      if (seenIds.has(mid)) continue;
      seenIds.add(mid);
      out.push(row);
    }
    return out;
  }, [catalog, flagshipModel]);

  // Latest Archived: 6 newest distinct models/datasets (updates live as archiver + users publish)
  const latestModels = useMemo(() => {
    const seenIds = new Set<string>();
    if (flagshipModel) seenIds.add(flagshipModel.m.modelId.toLowerCase());
    const sorted = [...catalog].sort(
      (a, b) => b.m.event.created_at - a.m.event.created_at,
    );
    const out: typeof catalog = [];
    for (const row of sorted) {
      if (out.length >= 6) break;
      const mid = row.m.modelId.toLowerCase();
      if (seenIds.has(mid)) continue;
      seenIds.add(mid);
      out.push(row);
    }
    return out;
  }, [catalog, flagshipModel]);

  // Signed kind:2003 showcase event (prefer flagship or hybrid v1+v2 with active seeders)
  const sampleEvent = useMemo(() => {
    if (flagshipModel) return flagshipModel;
    if (catalog.length === 0) return null;
    const withV2 = catalog.filter((r) => Boolean(r.m.infoHashV2));
    const pool = withV2.length > 0 ? withV2 : catalog;
    return [...pool].sort(
      (a, b) =>
        b.health.seeders - a.health.seeders || b.m.event.created_at - a.m.event.created_at,
    )[0];
  }, [catalog, flagshipModel]);

  const sampleSigVerified = useMemo(() => {
    const ev = sampleEvent?.m.event;
    if (!ev || !ev.sig || ev.sig.length !== 128) return false;
    try {
      return verifyEvent(ev);
    } catch {
      return false;
    }
  }, [sampleEvent]);

  // Swarming Now: 4 active swarms (include datasets too, avoid repeating all 3 featured when possible)
  const swarmingRows = useMemo(() => {
    const featuredIds = new Set(featuredModels.map((r) => r.m.infoHashHex.toLowerCase()));
    const sorted = [...catalog].sort(
      (a, b) =>
        b.health.seeders - a.health.seeders || b.m.event.created_at - a.m.event.created_at,
    );
    const others = sorted.filter((r) => !featuredIds.has(r.m.infoHashHex.toLowerCase()));
    return (others.length >= 4 ? others : sorted).slice(0, 4);
  }, [catalog, featuredModels]);

  // Rotating featured & latest model names for the Hero search input typewriter
  const typewriterKey = useMemo(() => {
    const names = [
      ...(flagshipModel ? [flagshipModel] : []),
      ...featuredModels,
      ...latestModels.slice(0, 3),
    ]
      .map((r) => r.m.modelId)
      .filter(Boolean);
    const unique = [...new Set(names)].slice(0, 6);
    return unique.length > 0
      ? unique.join("\n")
      : `deepseek-ai/DeepSeek-V4.1-Flash-1214\nRadixArk/Qwen4-35B-A3B-NVFP4\n${t("home.hero.searchPlaceholder")}`;
  }, [flagshipModel, featuredModels, latestModels, t]);

  useEffect(() => {
    if (heroTab !== "search" || queryText.length > 0 || searchFocused) return;
    if (
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    const items = typewriterKey.split("\n").filter(Boolean);
    if (items.length === 0) return;

    let itemIdx = 0;
    let charIdx = 0;
    let deleting = false;
    let timer = 0;

    const step = () => {
      const current = items[itemIdx % items.length];
      if (!deleting) {
        charIdx += 1;
        setTypedPlaceholder(current.slice(0, charIdx));
        if (charIdx >= current.length) {
          deleting = true;
          timer = window.setTimeout(step, 2000);
        } else {
          timer = window.setTimeout(step, 52);
        }
      } else {
        charIdx -= 1;
        setTypedPlaceholder(current.slice(0, Math.max(0, charIdx)));
        if (charIdx <= 0) {
          deleting = false;
          itemIdx = (itemIdx + 1) % items.length;
          timer = window.setTimeout(step, 300);
        } else {
          timer = window.setTimeout(step, 24);
        }
      }
    };

    timer = window.setTimeout(step, 350);
    return () => window.clearTimeout(timer);
  }, [typewriterKey, heroTab, queryText, searchFocused]);

  const submitSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const q = queryText.trim();
    navigate(q ? `/search?q=${encodeURIComponent(q)}` : "/search");
  };

  const copyText = async (id: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1500);
    } catch {
      /* clipboard denied */
    }
  };

  const copyPull = (m: ParsedModelEvent) =>
    copyText(m.infoHashHex, downloadCommandFor(m, true));

  const dot =
    status === "open"
      ? "online"
      : status === "degraded"
        ? "connecting"
        : status === "error"
          ? "offline"
          : "connecting";

  return (
    <main className="pb-16">
      {/* Section 1 — Full-bleed Hero with P2P Swarm Backdrop & Crisp Reading Spotlight */}
      <section className="relative overflow-hidden border-b border-edge/80">
        <HeroSwarmBackdrop />
        <div className="relative z-10 mx-auto max-w-[1080px] px-4 sm:px-6 pt-14 sm:pt-20 pb-14 sm:pb-18 space-y-8 text-center">
          <div className="space-y-4 max-w-2xl mx-auto">
            <a
              href="https://github.com/nostrface/nostrface/blob/main/CHANGELOG.md"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 rounded-full border border-edge-strong bg-panel-subtle/90 px-3 py-1 font-mono text-[10px] font-semibold uppercase tracking-widest text-ink-dim hover:border-primary hover:text-primary transition-colors"
              title={t("home.hero.releaseTitle", { version: pkg.version })}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-primary" aria-hidden="true" />
              <span className="text-primary">NostrFace v{pkg.version}</span>
              <span className="text-edge-strong">·</span>
              <span>Nostr · Tor .onion · Nsite</span>
            </a>
            <h1 className="font-display text-4xl sm:text-5xl font-bold tracking-tight text-ink leading-[1.08]">
              {t("home.hero.title")}
              <span className="text-primary">{t("home.hero.titleAccent")}</span>
            </h1>
            <p className="text-sm sm:text-base text-ink-dim leading-relaxed max-w-xl mx-auto">
              {t("home.hero.subtitle")}
            </p>
          </div>

          {/* Single centered terminal widget: Search Catalog | Install nf CLI */}
          <Panel className="max-w-[660px] mx-auto text-left overflow-hidden shadow-sm">
            <div className="flex items-center justify-between gap-2 px-4 border-b border-edge bg-panel-subtle/60">
              <div role="tablist" aria-label={t("home.hero.tablist")} className="flex items-center gap-3 sm:gap-4 overflow-x-auto min-w-0">
                <button
                  type="button"
                  role="tab"
                  aria-selected={heroTab === "search"}
                  onClick={() => setHeroTab("search")}
                  className={`ow-tab py-2.5 font-mono text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    heroTab === "search" ? "text-primary" : "text-ink-dim hover:text-ink"
                  }`}
                >
                  {t("home.hero.tab.search")}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={heroTab === "seed"}
                  onClick={() => setHeroTab("seed")}
                  className={`ow-tab py-2.5 font-mono text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    heroTab === "seed" ? "text-primary" : "text-ink-dim hover:text-ink"
                  }`}
                >
                  {t("home.hero.tab.seed")}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={heroTab === "install"}
                  onClick={() => setHeroTab("install")}
                  className={`ow-tab py-2.5 font-mono text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    heroTab === "install" ? "text-primary" : "text-ink-dim hover:text-ink"
                  }`}
                >
                  {t("home.hero.tab.install")}
                </button>
              </div>
              <span
                className="font-mono text-[11px] text-ink-faint whitespace-nowrap shrink-0"
                title="NIP-35 signed Nostr torrent manifest event (SHA-256 + BitTorrent infohash)"
              >
                kind:2003
              </span>
            </div>

            <div className="p-4">
              {heroTab === "search" ? (
                <form onSubmit={submitSearch} className="flex items-stretch gap-2" role="search">
                  <div className="flex-1 flex items-center gap-2.5 rounded border border-edge-strong bg-panel-subtle px-3 focus-within:border-primary transition-colors min-w-0">
                    <span className="font-mono text-sm font-bold text-primary select-none">&gt;</span>
                    <div className="relative flex-1 min-w-0 flex items-center">
                      <input
                        ref={searchRef}
                        value={queryText}
                        onChange={(e) => setQueryText(e.target.value)}
                        onFocus={() => setSearchFocused(true)}
                        onBlur={() => setSearchFocused(false)}
                        placeholder={
                          searchFocused || !typedPlaceholder
                            ? t("home.hero.searchPlaceholder")
                            : ""
                        }
                        aria-label={t("home.hero.searchAria")}
                        className="w-full min-w-0 bg-transparent py-2.5 font-mono text-xs sm:text-sm text-ink placeholder:text-ink-faint focus:outline-none"
                      />
                      {!queryText && !searchFocused && typedPlaceholder && (
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-0 flex items-center font-mono text-xs sm:text-sm text-ink-faint truncate select-none"
                        >
                          <span className="truncate">{typedPlaceholder}</span>
                          <span className="inline-block w-[7px] h-[1.05em] ml-0.5 bg-primary/80 animate-pulse shrink-0" />
                        </span>
                      )}
                    </div>
                    <kbd className="hidden sm:inline-flex items-center justify-center rounded border border-edge-strong bg-panel px-1.5 py-0.5 font-mono text-[10px] text-ink-faint">
                      /
                    </kbd>
                  </div>
                  <Button type="submit" variant="primary" className="px-4">
                    <SearchIcon className="w-3.5 h-3.5" aria-hidden="true" />
                    {t("home.hero.search")}
                  </Button>
                </form>
              ) : heroTab === "seed" ? (
                <div className="space-y-2.5">
                  <div
                    className={`ow-copy-box flex items-center gap-2 rounded border border-edge-strong bg-panel-subtle px-3 py-2.5 font-mono text-xs sm:text-sm ${
                      copiedId === "cross-seed" ? "ow-copied-flash" : ""
                    }`}
                  >
                    <span className="text-primary select-none shrink-0">$</span>
                    <code className="flex-1 min-w-0 overflow-x-auto whitespace-nowrap text-ink">
                      {AUTO_SEED_CMD}
                    </code>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => copyText("cross-seed", AUTO_SEED_CMD)}
                      aria-label={t("home.hero.copySeedAria")}
                    >
                      {copiedId === "cross-seed" ? (
                        <Check className="w-3.5 h-3.5 text-ok" aria-hidden="true" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      {copiedId === "cross-seed" ? t("home.copied") : t("home.copy")}
                    </Button>
                  </div>
                  <div className="flex items-center justify-between gap-2 flex-wrap font-mono text-[11px] text-ink-faint">
                    <span>{t("home.hero.seedHint")}</span>
                    <div className="inline-flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => copyText("docker-seed", DOCKER_PLEDGE_CMD)}
                        className="text-info hover:underline cursor-pointer"
                        title={DOCKER_PLEDGE_CMD}
                      >
                        {copiedId === "docker-seed" ? t("home.hero.copiedDocker") : t("home.hero.copyDocker")}
                      </button>
                      <Link to="/seed" className="text-primary font-semibold hover:underline">
                        {t("home.hero.seedConsole")}
                      </Link>
                      <Link to="/cli" className="text-ink-dim hover:text-primary hover:underline">
                        {t("home.hero.dockerDocs")}
                      </Link>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="space-y-2.5">
                  <div
                    role="tablist"
                    aria-label="Operating system"
                    className="flex items-center gap-4 border-b border-edge font-mono text-[11px]"
                  >
                    <button
                      type="button"
                      role="tab"
                      id="home-install-tab-unix"
                      aria-selected={installOs === "unix"}
                      onClick={() => setInstallOs("unix")}
                      className={`pb-1.5 border-b-2 transition-colors cursor-pointer ${
                        installOs === "unix"
                          ? "border-primary text-ink font-semibold"
                          : "border-transparent text-ink-faint hover:text-ink-dim"
                      }`}
                    >
                      macOS / Linux
                    </button>
                    <button
                      type="button"
                      role="tab"
                      id="home-install-tab-win"
                      aria-selected={installOs === "windows"}
                      onClick={() => setInstallOs("windows")}
                      className={`pb-1.5 border-b-2 transition-colors cursor-pointer ${
                        installOs === "windows"
                          ? "border-primary text-ink font-semibold"
                          : "border-transparent text-ink-faint hover:text-ink-dim"
                      }`}
                    >
                      Windows (PowerShell)
                    </button>
                  </div>
                  <div
                    role="tabpanel"
                    aria-labelledby={
                      installOs === "windows" ? "home-install-tab-win" : "home-install-tab-unix"
                    }
                  >
                    <div
                      className={`ow-copy-box flex items-center gap-2 rounded border border-edge-strong bg-panel-subtle px-3 py-2.5 font-mono text-xs sm:text-sm ${
                        copiedId === "install" ? "ow-copied-flash" : ""
                      }`}
                    >
                      <span className="text-primary select-none shrink-0">
                        {installOs === "windows" ? "PS>" : "$"}
                      </span>
                      <code className="flex-1 min-w-0 overflow-x-auto whitespace-nowrap text-ink">
                        {installOs === "windows" ? INSTALL_WIN_CMD : INSTALL_CMD}
                      </code>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() =>
                          copyText(
                            "install",
                            installOs === "windows" ? INSTALL_WIN_CMD : INSTALL_CMD,
                          )
                        }
                        aria-label={t("home.hero.copyInstallAria")}
                      >
                        {copiedId === "install" ? (
                          <Check className="w-3.5 h-3.5 text-ok" aria-hidden="true" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        {copiedId === "install" ? t("home.copied") : t("home.copy")}
                      </Button>
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-2 font-mono text-[11px] text-ink-faint">
                    <span>{t("home.hero.installHint")}</span>
                    <Link to="/cli" className="text-primary hover:underline">
                      {t("home.hero.cliDocs")}
                    </Link>
                  </div>
                </div>
              )}
            </div>

            <div className="px-4 py-2.5 border-t border-edge bg-panel-subtle/40 flex items-center justify-between gap-3 flex-wrap font-mono text-[11px] text-ink-faint tabular-nums">
              <span className="inline-flex items-center gap-2">
                <StatusDot state={dot} />
                <span>
                  {tCount("home.hero.archives", kpi.total, { n: kpi.total.toLocaleString() })}
                  {" · "}
                  {humanSize(kpi.bytes)}
                  {" · "}
                  {tCount("home.hero.seeders", kpi.seeders, { n: kpi.seeders.toLocaleString() })}
                </span>
              </span>
              <span className="truncate">{primaryRelay}</span>
            </div>
          </Panel>

          {error && (
            <p className="font-mono text-xs text-danger max-w-xl mx-auto">{error}</p>
          )}
        </div>
      </section>

      <div className="mx-auto max-w-[1200px] px-4 sm:px-6 pt-10 sm:pt-12 space-y-14 sm:space-y-16">

      {/* Catalog numbers, then the two 3D doors: galaxy and forest */}
      <div className="space-y-5">
        <CatalogStatsStrip kpi={kpi} />
        <div className="grid grid-cols-1 items-stretch gap-4 lg:grid-cols-2">
          <Swarm3DPreviewCard
            total={kpi.total}
            bytes={kpi.bytes}
            seeders={kpi.seeders}
            leechers={kpi.leechers}
            p2pLive={kpi.p2pLive}
          />
          <ForestPreviewCard planted={kpi.total} />
        </div>
        <div className="rounded border border-edge bg-panel/90 px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2 font-mono text-xs">
            <Layers className="w-3.5 h-3.5 text-info shrink-0" aria-hidden="true" />
            <Link to="/families" className="font-semibold text-ink hover:text-primary transition-colors">
              {t("browse.families.title")}
            </Link>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {MAJOR_FAMILIES.slice(0, 10).map((f) => (
              <Link
                key={f.id}
                to={`/families/${f.id}`}
                className="rounded border border-edge bg-panel-subtle px-2 py-0.5 font-mono text-[11px] text-ink-dim hover:border-primary hover:text-primary transition-colors"
              >
                {f.name}
              </Link>
            ))}
            <Link
              to="/families"
              className="inline-flex items-center gap-1 pl-1.5 font-mono text-[11px] font-semibold text-primary hover:underline"
            >
              <span>{t("browse.families.viewAtlas")}</span>
              <ArrowRight className="w-3 h-3" aria-hidden="true" />
            </Link>
          </div>
        </div>

        {/* Compact 3-Card Protocol Doors: /seed, /spaces, /patches */}
        <section aria-label={t("home.doors.aria")} className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <Link
            to="/seed"
            className="group rounded-lg border border-edge bg-panel/90 p-4 flex flex-col justify-between gap-3 hover:border-primary/70 hover:bg-panel transition-colors"
          >
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 font-mono text-[10px]">
                <span className="inline-flex items-center gap-1.5 rounded border border-primary/40 bg-primary-tint px-1.5 py-0.5 font-semibold uppercase tracking-wider text-primary">
                  <HeartHandshake className="w-3 h-3" aria-hidden="true" />
                  {t("home.doors.seed.badge")}
                </span>
                {kpi.endangeredP2p > 0 && (
                  <span className="text-warn font-semibold tabular-nums">
                    {kpi.endangeredP2p.toLocaleString()} endangered
                  </span>
                )}
              </div>
              <div className="font-display text-base font-bold text-ink group-hover:text-primary transition-colors">
                {t("home.doors.seed.title")}
              </div>
              <p className="font-mono text-xs text-ink-dim leading-relaxed">
                {t("home.doors.seed.body")}
              </p>
            </div>
            <div className="font-mono text-xs font-semibold text-primary group-hover:underline">
              {t("home.doors.seed.cta")}
            </div>
          </Link>

          <Link
            to="/spaces"
            className="group rounded-lg border border-edge bg-panel/90 p-4 flex flex-col justify-between gap-3 hover:border-info/70 hover:bg-panel transition-colors"
          >
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 font-mono text-[10px]">
                <span className="inline-flex items-center gap-1.5 rounded border border-info/40 bg-info-tint px-1.5 py-0.5 font-semibold uppercase tracking-wider text-info">
                  <Sparkles className="w-3 h-3" aria-hidden="true" />
                  {t("home.doors.spaces.badge")}
                </span>
                <span className="text-ink-faint">*.nsite.lol</span>
              </div>
              <div className="font-display text-base font-bold text-ink group-hover:text-info transition-colors">
                {t("home.doors.spaces.title")}
              </div>
              <p className="font-mono text-xs text-ink-dim leading-relaxed">
                {t("home.doors.spaces.body")}
              </p>
            </div>
            <div className="font-mono text-xs font-semibold text-info group-hover:underline">
              {t("home.doors.spaces.cta")}
            </div>
          </Link>

          <Link
            to="/patches"
            className="group rounded-lg border border-edge bg-panel/90 p-4 flex flex-col justify-between gap-3 hover:border-ok/70 hover:bg-panel transition-colors"
          >
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 font-mono text-[10px]">
                <span className="inline-flex items-center gap-1.5 rounded border border-ok/40 bg-ok-tint px-1.5 py-0.5 font-semibold uppercase tracking-wider text-ok">
                  <QrCode className="w-3 h-3" aria-hidden="true" />
                  {t("home.doors.patches.badge")}
                </span>
                <span className="text-ink-faint">QR · Nostr</span>
              </div>
              <div className="font-display text-base font-bold text-ink group-hover:text-ok transition-colors">
                {t("home.doors.patches.title")}
              </div>
              <p className="font-mono text-xs text-ink-dim leading-relaxed">
                {t("home.doors.patches.body")}
              </p>
            </div>
            <div className="font-mono text-xs font-semibold text-ok group-hover:underline">
              {t("home.doors.patches.cta")}
            </div>
          </Link>
        </section>
      </div>

      {/* Section 2 — Flagship Drop + Featured Models */}
      <section aria-label={t("home.featured.aria")} className="space-y-6">
        <div className="flex items-end justify-between gap-4 flex-wrap">
          <div className="space-y-1">
            <h2 className="font-display text-2xl font-bold tracking-tight text-ink">
              {t("home.featured.title")}
            </h2>
            <p className="text-sm text-ink-dim">
              {t("home.featured.subtitle")}
            </p>
          </div>
          <Link
            to="/discover"
            className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-primary hover:underline"
          >
            {tCount("home.featured.explore", kpi.total)}
            <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
          </Link>
        </div>

        {/* Dynamic Flagship Spotlight (top actively-seeded archive) */}
        {flagshipModel && (() => {
          const { m, health } = flagshipModel;
          const isCopied = copiedId === m.infoHashHex;
          const path = archivePath(m);
          const fileCount = archiveFileCount(m);
          const hasV2 = Boolean(m.infoHashV2);
          return (
            <Panel className="ow-bar-host p-5 sm:p-6 border-primary/50 bg-gradient-to-br from-panel via-panel to-primary-tint/20 space-y-4">
              <div className="flex items-start justify-between gap-4 flex-wrap">
                <div className="space-y-1.5 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap font-mono text-[10px] uppercase tracking-widest">
                    <Badge tone="verified">
                      <Flame className="w-3 h-3" aria-hidden="true" />
                      {t("home.flagship.badge")}
                    </Badge>
                    {m.params && <Chip>{m.params}</Chip>}
                    {m.totalSize > 0 && <Chip>{humanSize(m.totalSize)}</Chip>}
                    {m.license && <Chip>{m.license}</Chip>}
                    {hasV2 && <span className="text-ink-faint">{t("home.flagship.sliceReady")}</span>}
                  </div>
                  <Link
                    to={path}
                    className="font-display text-xl sm:text-2xl font-bold text-ink hover:text-primary block break-words transition-colors"
                  >
                    {m.modelId}
                  </Link>
                  <p className="font-mono text-xs text-ink-dim max-w-2xl">
                    {fileCount > 0 && hasV2
                      ? tCount("home.flagship.summary", fileCount)
                      : t("home.flagship.summaryLive")}
                  </p>
                </div>
                <div className="flex items-center gap-2 flex-wrap shrink-0">
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => copyPull(m)}
                    title={t("home.copyCommand", { command: downloadCommandFor(m, true) })}
                  >
                    {isCopied ? (
                      <Check className="w-3.5 h-3.5" aria-hidden="true" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    {isCopied ? t("home.copied") : t("home.copyPull")}
                  </Button>
                  {hasV2 && (
                    <Link
                      to={`${path}#slices`}
                      className="inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel-subtle px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-ink hover:border-primary hover:text-primary transition-colors"
                    >
                      <Layers className="w-3.5 h-3.5" aria-hidden="true" />
                      {t("home.flagship.seedSlice")}
                    </Link>
                  )}
                </div>
              </div>
              <div className="flex items-center justify-between gap-4 flex-wrap pt-3 border-t border-edge/80">
                <AsciiHealthBar
                  seeders={health.seeders}
                  health={health.health}
                  unknown={health.source === "none"}
                  mode="seeders"
                />
                <div className="flex items-center gap-4 font-mono text-[11px] text-ink-faint">
                  {fileCount > 0 && <span>{tCount("home.flagship.files", fileCount)}</span>}
                  <Link to={path} className="text-primary font-semibold hover:underline">
                    {t("home.flagship.open")}
                  </Link>
                </div>
              </div>
            </Panel>
          );
        })()}

        {status === "connecting" && featuredModels.length === 0 ? (
          <Panel className="p-6">
            <LoadingLine text={t("home.featured.loading")} />
          </Panel>
        ) : featuredModels.length === 0 ? (
          <Panel className="p-8 text-center font-mono text-xs text-ink-dim">
            {t("home.featured.empty")}
          </Panel>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            {featuredModels.map(({ m, health }) => {
              const primaryFmt = m.formats[0] ?? (m.type === "dataset" ? t("home.format.dataset") : t("home.format.weights"));
              const isCopied = copiedId === m.infoHashHex;
              const path = archivePath(m);
              return (
                <Panel
                  key={m.event.id}
                  className="ow-bar-host p-5 flex flex-col justify-between gap-5 hover:border-edge-strong transition-colors"
                >
                  <div className="space-y-2.5 min-w-0">
                    <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                      <Chip>{primaryFmt}</Chip>
                      <span className="text-ink-faint tabular-nums">
                        {m.totalSize > 0 ? humanSize(m.totalSize) : "—"}
                      </span>
                    </div>
                    <div className="min-w-0">
                      <Link
                        to={path}
                        className="font-display text-base font-bold text-ink hover:text-primary block truncate transition-colors"
                        title={m.title}
                      >
                        {m.title}
                      </Link>
                      <div className="font-mono text-[11px] text-ink-faint truncate mt-0.5">
                        {m.modelId}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-4">
                    <AsciiHealthBar
                      seeders={health.seeders}
                      health={health.health}
                      unknown={health.source === "none"}
                      mode="seeders"
                    />
                    <div className="flex items-center justify-between gap-2 pt-3 border-t border-edge/80">
                      <span className="font-mono text-[11px] text-ink-faint truncate">
                        {m.license ?? (m.infoHashV2 ? "BEP-52 v1+v2" : "BitTorrent")}
                      </span>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => copyPull(m)}
                        title={t("home.copyCommand", { command: downloadCommandFor(m, true) })}
                      >
                        {isCopied ? (
                          <Check className="w-3 h-3 text-ok" aria-hidden="true" />
                        ) : (
                          <Copy className="w-3 h-3" aria-hidden="true" />
                        )}
                        {isCopied ? t("home.copied") : t("home.copyPull")}
                      </Button>
                    </div>
                  </div>
                </Panel>
              );
            })}
          </div>
        )}
      </section>

      {/* Section 2.5 — Latest Archived (live newest kind:2003 drops from archiver & community) */}
      {latestModels.length > 0 && (
        <section aria-label={t("home.latest.aria")} className="space-y-6">
          <div className="flex items-end justify-between gap-4 flex-wrap">
            <div className="space-y-1">
              <h2 className="font-display text-2xl font-bold tracking-tight text-ink">
                {t("home.latest.title")}
              </h2>
              <p className="text-sm text-ink-dim">
                {t("home.latest.subtitle")}
              </p>
            </div>
            <div className="flex items-center gap-4 font-mono text-xs">
              <Link
                to="/archive"
                className="inline-flex items-center gap-1.5 font-semibold text-primary hover:underline"
              >
                {t("home.latest.archiveHf")}
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </Link>
              <Link
                to="/discover"
                className="text-ink-dim hover:text-primary transition-colors"
              >
                {t("home.latest.allNewest")}
              </Link>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {latestModels.map(({ m, health }) => {
              const primaryFmt = m.formats[0] ?? (m.type === "dataset" ? t("home.format.dataset") : t("home.format.weights"));
              const isCopied = copiedId === m.infoHashHex;
              const path = archivePath(m);
              return (
                <Panel
                  key={`latest:${m.event.id}`}
                  className="p-4 flex flex-col justify-between gap-3.5 hover:border-edge-strong transition-colors"
                >
                  <div className="space-y-2 min-w-0">
                    <div className="flex items-center justify-between gap-2 font-mono text-[10px]">
                      <div className="flex items-center gap-1.5">
                        <Chip>{m.type === "dataset" ? t("home.format.dataset") : primaryFmt}</Chip>
                        {m.quantization && <Chip>{m.quantization}</Chip>}
                      </div>
                      <span className="inline-flex items-center gap-1 text-ink-faint tabular-nums shrink-0">
                        <Clock className="w-2.5 h-2.5" aria-hidden="true" />
                        {relativeTime(m.event.created_at)}
                      </span>
                    </div>
                    <div className="min-w-0">
                      <Link
                        to={path}
                        className="font-display text-sm font-bold text-ink hover:text-primary block truncate transition-colors"
                        title={m.modelId}
                      >
                        {m.title}
                      </Link>
                      <div className="font-mono text-[11px] text-ink-faint truncate mt-0.5">
                        {m.modelId}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2.5 border-t border-edge/70 font-mono text-[11px]">
                    <span className="text-ink-dim tabular-nums truncate">
                      {m.totalSize > 0 ? humanSize(m.totalSize) : "—"}
                      {health.seeders > 0 ? ` · ${health.seeders}S` : " · WebSeed"}
                    </span>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => copyPull(m)}
                      title={t("home.copyCommand", { command: downloadCommandFor(m, true) })}
                    >
                      {isCopied ? (
                        <Check className="w-3 h-3 text-ok" aria-hidden="true" />
                      ) : (
                        <Copy className="w-3 h-3" aria-hidden="true" />
                      )}
                      {isCopied ? t("home.copied") : t("home.copyPullShort")}
                    </Button>
                  </div>
                </Panel>
              );
            })}
          </div>
        </section>
      )}

      <hr className="border-edge" />

      {/* Section 3 — The Key Difference + Live Signed kind:2003 Event */}
      <section aria-label={t("home.diff.aria")} className="grid grid-cols-1 lg:grid-cols-2 gap-10 items-center">
        <div className="space-y-6">
          <div className="space-y-2">
            <h2 className="font-display text-2xl font-bold tracking-tight text-ink">
              {t("home.diff.title")}
            </h2>
            <p className="text-sm text-ink-dim leading-relaxed max-w-md">
              {t("home.diff.subtitle")}
            </p>
          </div>

          <div className="table-wrapper">
            <table className="w-full text-left border-collapse font-mono text-xs">
              <thead>
                <tr className="border-b border-edge text-[11px] text-ink-faint">
                  <th scope="col" className="py-2.5 pr-3 font-normal" />
                  <th scope="col" className="py-2.5 px-3 font-medium">
                    {t("home.diff.col.hub")}
                  </th>
                  <th scope="col" className="py-2.5 px-3 font-medium">
                    {t("home.diff.col.mirror")}
                  </th>
                  <th scope="col" className="py-2.5 pl-3 font-semibold text-primary">
                    {t("home.diff.col.nostrface")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-edge/70">
                {COMPARISON_ROWS.map((row) => (
                  <tr key={row.feature}>
                    <th scope="row" className="py-3.5 pr-3 font-normal text-ink-dim">
                      {t(row.feature)}
                    </th>
                    <td className="py-3.5 px-3 text-ink-faint">{t(row.hub)}</td>
                    <td className="py-3.5 px-3 text-ink-faint">{t(row.mirror)}</td>
                    <td className="py-3.5 pl-3 font-semibold text-primary">{t(row.nostrface)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Live Signed kind:2003 Event anatomy card */}
        <Panel className="p-6 space-y-5">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-edge">
            <span className="font-mono text-xs text-ink-faint">{t("home.event.title")}</span>
            {sampleSigVerified ? (
              <Badge tone="verified">
                <ShieldCheck className="w-3 h-3" aria-hidden="true" />
                {t("home.event.sigValid")}
              </Badge>
            ) : sampleEvent ? (
              <Badge tone="info" title="Edge catalog summary; open model page to verify full Schnorr event signature">
                EDGE SNAPSHOT
              </Badge>
            ) : (
              <Badge tone="info">AWAITING RELAY</Badge>
            )}
          </div>

          {sampleEvent ? (
            <>
              <div className="space-y-1 min-w-0">
                <Link
                  to={`/model/${sampleEvent.m.infoHashHex}`}
                  className="font-display text-lg font-bold text-ink hover:text-primary block truncate transition-colors"
                >
                  {sampleEvent.m.title}
                </Link>
                <div className="pt-0.5">
                  <PublisherBadge
                    pubkey={sampleEvent.m.event.pubkey}
                    relation={getSocialRelation(sampleEvent.m.event.pubkey)}
                    compact
                  />
                </div>
              </div>

              <div className="ow-bar-host rounded border border-edge bg-panel-subtle p-3.5 font-mono text-xs space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-ink-faint shrink-0">btih</span>
                  <span className="text-ink truncate">{sampleEvent.m.infoHashHex}</span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-ink-faint shrink-0">
                    {sampleEvent.m.infoHashV2 ? "btmh" : "event"}
                  </span>
                  <span className="text-ink-dim truncate">
                    {sampleEvent.m.infoHashV2
                      ? `1220${sampleEvent.m.infoHashV2}`
                      : truncHex(sampleEvent.m.event.id, 18, 12)}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 flex-wrap pt-1">
                <AsciiHealthBar
                  seeders={sampleEvent.health.seeders}
                  health={sampleEvent.health.health}
                  unknown={sampleEvent.health.source === "none"}
                  mode="seeders"
                />
                <Link
                  to={`/model/${sampleEvent.m.infoHashHex}`}
                  className="font-mono text-xs text-primary hover:underline"
                >
                  {t("home.event.inspect")}
                </Link>
              </div>
            </>
          ) : (
            <LoadingLine text={t("home.event.loading")} />
          )}
        </Panel>
      </section>

      <hr className="border-edge" />

      {/* Section 4 — Swarming Now (spacious 4-row minimalist table) */}
      <section aria-label={t("home.swarm.aria")} className="space-y-6">
        <div className="flex items-baseline justify-between gap-3 flex-wrap">
          <h2 className="font-display text-2xl font-bold tracking-tight text-ink">
            {t("home.swarm.title")}
          </h2>
          <span className="font-mono text-xs text-ink-faint">{t("home.swarm.live")}</span>
        </div>

        {swarmingRows.length > 0 ? (
          <div tabIndex={0} role="region" aria-label={t("home.swarm.tableAria")} className="table-wrapper">
            <table className="w-full text-left border-collapse min-w-[640px]">
              <thead>
                <tr className="border-b border-edge font-mono text-[11px] text-ink-faint">
                  <th scope="col" className="py-3 pr-4 font-normal">
                    {t("home.swarm.col.archive")}
                  </th>
                  <th scope="col" className="py-3 px-4 font-normal whitespace-nowrap">
                    {t("home.swarm.col.size")}
                  </th>
                  <th scope="col" className="py-3 px-4 font-normal">
                    {t("home.swarm.col.swarm")}
                  </th>
                  <th scope="col" className="py-3 pl-4 font-normal text-right">
                    {t("home.swarm.col.pull")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-edge/70 font-mono text-xs">
                {swarmingRows.map(({ m, health }) => {
                  const isCopied = copiedId === m.infoHashHex;
                  return (
                    <tr
                      key={m.event.id}
                      className="hover:bg-panel/60 transition-colors"
                    >
                      <th scope="row" className="py-4 pr-4 font-medium text-ink">
                        <Link
                          to={`/model/${m.infoHashHex}`}
                          className="hover:text-primary transition-colors block truncate max-w-[340px]"
                          title={m.title}
                        >
                          {m.title}
                        </Link>
                      </th>
                      <td className="py-4 px-4 text-ink-dim whitespace-nowrap tabular-nums">
                        {m.totalSize > 0 ? humanSize(m.totalSize) : "—"}
                      </td>
                      <td className="py-4 px-4 whitespace-nowrap">
                        <AsciiHealthBar
                          seeders={health.seeders}
                          health={health.health}
                          unknown={health.source === "none"}
                          mode="seeders"
                        />
                      </td>
                      <td className="py-4 pl-4 text-right whitespace-nowrap">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => copyPull(m)}
                          title={t("home.copyCommand", { command: downloadCommandFor(m, true) })}
                        >
                          {isCopied ? (
                            <Check className="w-3 h-3 text-ok" aria-hidden="true" />
                          ) : (
                            <Copy className="w-3 h-3" aria-hidden="true" />
                          )}
                          {isCopied ? t("home.copied") : t("home.copyPull")}
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <LoadingLine text={t("home.swarm.loading")} />
        )}

        <div className="flex items-center justify-between gap-4 flex-wrap pt-2 font-mono text-xs">
          <Link
            to="/discover"
            className="inline-flex items-center gap-1.5 font-semibold text-primary hover:underline"
          >
            {t("home.swarm.openCatalog")}
            <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
          </Link>
          {kpi.endangeredP2p > 0 ? (
            <Link
              to="/seed"
              className="inline-flex items-center gap-1.5 text-danger hover:underline"
            >
              {tCount("home.swarm.endangered", kpi.endangeredP2p)}
            </Link>
          ) : kpi.webseedReady > 0 ? (
            <Link
              to="/seed"
              className="inline-flex items-center gap-1.5 text-info hover:underline"
            >
              {tCount("home.swarm.webseed", kpi.webseedReady)}
            </Link>
          ) : null}
        </div>
      </section>
      </div>
    </main>
  );
}
