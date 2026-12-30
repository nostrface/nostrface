/**
 * Seed (`/seed`) — Live Rescue & Seed Control Room.
 *
 * Inspired by decentralized rescue workflows and 4 OpenUI motion specs:
 *   1. Linear Logo Blur-Scale Glow (appsites/047) — ambient hero emblem
 *   2. Baristro Grind Clicks Dial (shots/2198) — scrubbable rotary disk-budget dial + digit ticker
 *   3. Apple ECG Pulse Graph (shots/0633) — live swarm heartbeat oscilloscope
 *   4. Duolingo Spring-Bounce Toast (shots/1864) — physics spring copy confirmation
 *
 * 100% real live telemetry from Nostr relays (kind:2003 / kind:2005) and
 * the zero-disk archiver queue (/api/archive/queue). Zero fabricated stats.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronRight,
  Copy,
  Database,
  Download,
  HardDrive,
  Heart,
  HeartHandshake,
  Pause,
  Play,
  Radio,
  Server,
  ShieldCheck,
  Shuffle,
  Terminal,
  Zap,
} from "lucide-react";
import { createMagnet, DEFAULT_TRACKERS } from "@nostrface/core";
import {
  allocateVolunteerSlice,
  buildVolunteerSetupZip,
  type VolunteerCandidate,
  type VolunteerScope,
} from "../lib/seedBundle";
import { useCatalogSeedingStatuses, useModelFeed, useSwarmHealth } from "../lib/feed";
import { resolveHealth } from "../lib/health";
import { getSocialRelation, shouldHideAuthor, useSocialGraph } from "../lib/socialGraph";
import { loadRelays } from "../lib/store";
import { downloadCommandFor, humanSize, relativeTime, toNpub, truncHex } from "../lib/format";
import { coolName } from "../lib/coolName";
import {
  computeGuardianLeaderboard,
  type GuardianStats,
  type LeaderboardTab,
  type LeaderboardWindow,
} from "../lib/leaderboard";
import { useProfile } from "../lib/profiles";
import UserAvatar from "../components/UserAvatar";
import SocialDistanceBadge from "../components/SocialDistanceBadge";
import { Badge, Chip, LoadingLine, Panel, Segmented } from "../components/ui";
import { TypeBadge } from "../components/HealthBadge";
import { usePageTitle } from "../lib/i18n";

interface DiskDetent {
  gb: number;
  label: string;
  cliArg: string;
  tagline: string;
}

const DISK_DETENTS: readonly DiskDetent[] = [
  { gb: 25, label: "25 GB", cliArg: "25G", tagline: "Quick laptop / spare slice" },
  { gb: 50, label: "50 GB", cliArg: "50G", tagline: "Laptop / spare SSD slice" },
  { gb: 100, label: "100 GB", cliArg: "100G", tagline: "Mini PC / home server" },
  { gb: 250, label: "250 GB", cliArg: "250G", tagline: "Dedicated NVMe partition" },
  { gb: 500, label: "500 GB", cliArg: "500G", tagline: "Workstation / NAS share" },
  { gb: 1024, label: "1 TB", cliArg: "1T", tagline: "Community rescue node" },
  { gb: 2048, label: "2 TB", cliArg: "2T", tagline: "Seedbox / lab mirror" },
  { gb: 4096, label: "4 TB", cliArg: "4T", tagline: "Heavy archival guardian" },
] as const;

type JoinMode = "pledge" | "uv" | "qbittorrent" | "cross-seed" | "docker";
type UploadCap = "2M" | "5M" | "20M" | "unlimited";
type QueueTab = "budget" | "endangered" | "webseed";

interface ArchiverJobLite {
  id: string;
  repoId: string;
  status: string;
  bytesDone?: number;
  bytesTotal?: number;
  mbPerSec?: number;
  completedAt?: number;
  infoHash?: string;
}

interface ArchiverQueueLite {
  ok?: boolean;
  jobs?: ArchiverJobLite[];
  actives?: ArchiverJobLite[];
  queued?: ArchiverJobLite[];
  history?: ArchiverJobLite[];
}

const ECG_PATH =
  "M 0 36 L 56 36 L 68 36 L 76 28 L 84 42 L 94 10 L 106 58 L 116 32 L 126 36 L 198 36 L 210 36 L 218 29 L 226 42 L 236 12 L 248 56 L 258 32 L 268 36 L 340 36 L 352 36 L 360 28 L 368 42 L 378 14 L 390 54 L 400 32 L 420 36";

const STEP_PX = 96; // Horizontal spacing per detent on the rotary dial drum

interface GuardianRowProps {
  rank: number | null;
  stat: GuardianStats;
  tab: LeaderboardTab;
  badgeLabel?: string;
}

function GuardianRow({ rank, stat, tab, badgeLabel }: GuardianRowProps) {
  const profile = useProfile(stat.pubkey);
  const relation = getSocialRelation(stat.pubkey);
  const npub = toNpub(stat.pubkey);
  const explicitName = profile?.name ?? null;
  const displayName = explicitName || coolName(stat.pubkey);
  const subtitle = profile?.nip05 || truncHex(npub, 10, 6);

  const primaryMetric =
    tab === "disk"
      ? `${humanSize(stat.liveBytes)} live`
      : tab === "publishers"
        ? `${stat.totalSeeders.toLocaleString()} swarm seeders`
        : `${Math.round(stat.rescueScore).toLocaleString()} rescue pts`;

  const secondaryMetric =
    tab === "disk"
      ? `${stat.liveSwarms.toLocaleString()} live swarms · ${stat.archives.toLocaleString()} total`
      : tab === "publishers"
        ? `${stat.archives.toLocaleString()} archives · ${humanSize(stat.totalBytes)}`
        : `${stat.endangeredSaved > 0 ? `${stat.endangeredSaved} endangered · ` : ""}${humanSize(stat.liveBytes)} live`;

  return (
    <Link
      to={`/p/${npub}`}
      className={`flex items-center justify-between gap-3 rounded border px-3 py-2.5 hover:border-primary transition-colors ${
        rank === 1
          ? "border-primary/45 bg-primary-tint/25"
          : "border-edge bg-panel-subtle"
      }`}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        {rank !== null ? (
          <span
            className={`font-mono text-xs font-bold w-6 tabular-nums shrink-0 ${
              rank === 1 ? "text-warn" : "text-primary"
            }`}
          >
            #{rank}
          </span>
        ) : (
          <span className="rounded border border-info/40 bg-info-tint px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase tracking-wider text-info shrink-0">
            {badgeLabel ?? "IDX"}
          </span>
        )}
        <UserAvatar
          pubkey={stat.pubkey}
          picture={profile?.picture}
          name={displayName}
          size={26}
        />
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className={`font-display text-sm font-semibold text-ink truncate ${
                explicitName ? "" : "italic opacity-85 font-medium"
              }`}
            >
              {displayName}
            </span>
            {relation && <SocialDistanceBadge relation={relation} size={14} />}
          </div>
          <div className="font-mono text-[10px] text-ink-faint truncate">
            {subtitle}
          </div>
        </div>
      </div>
      <div className="text-right font-mono text-[11px] tabular-nums shrink-0">
        <div className="font-semibold text-primary">{primaryMetric}</div>
        <div className="text-ink-faint">{secondaryMetric}</div>
      </div>
    </Link>
  );
}

export default function Seed() {
  usePageTitle("Rescue & Seed — NostrFace");

  const { models, status, connectedRelays } = useModelFeed();
  const { index } = useSwarmHealth();
  const seedingStatuses = useCatalogSeedingStatuses();
  const sg = useSocialGraph();

  const dialInputId = useId();
  const [detentIdx, setDetentIdx] = useState<number>(2); // Default: 100 GB
  const [scope, setScope] = useState<VolunteerScope>("endangered");
  const [sliceSeed, setSliceSeed] = useState<number>(() =>
    Math.max(1, Math.floor(Math.random() * 0x7fffffff)),
  );
  const [joinMode, setJoinMode] = useState<JoinMode>("pledge");
  const [includePartialSlices, setIncludePartialSlices] = useState<boolean>(true);
  const [uploadCap, setUploadCap] = useState<UploadCap>("5M");
  const [includeCrossSeed, setIncludeCrossSeed] = useState<boolean>(true);
  const [queueTab, setQueueTab] = useState<QueueTab>("budget");
  const [boardTab, setBoardTab] = useState<LeaderboardTab>("rescuers");
  const [boardWindow, setBoardWindow] = useState<LeaderboardWindow>("30d");
  const [motionOn, setMotionOn] = useState<boolean>(true);
  const [archiver, setArchiver] = useState<{
    running: ArchiverJobLite[];
    queued: number;
    recent: ArchiverJobLite[];
    loaded: boolean;
    offline: boolean;
  }>({ running: [], queued: 0, recent: [], loaded: false, offline: false });

  // Duolingo-inspired spring-bounce copy toast state (accessible live region)
  const [toast, setToast] = useState<{ open: boolean; text: string; key: number }>({
    open: false,
    text: "",
    key: 0,
  });
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const lastAnnouncementRef = useRef<string>("");

  const showCopyToast = useCallback((label: string, id: string) => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    // Append NBSP on repeated identical messages so VoiceOver re-announces reliably
    let msg = label;
    if (msg === lastAnnouncementRef.current) msg = `${msg}\u00A0`;
    lastAnnouncementRef.current = msg;
    setCopiedId(id);
    setToast((prev) => ({ open: true, text: msg, key: prev.key + 1 }));
    toastTimerRef.current = window.setTimeout(() => {
      setToast((prev) => ({ ...prev, open: false }));
      setCopiedId((cur) => (cur === id ? null : cur));
    }, 2200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const copyCommand = useCallback(
    async (text: string, label: string, id: string) => {
      try {
        await navigator.clipboard.writeText(text);
        showCopyToast(label, id);
      } catch {
        showCopyToast("Clipboard unavailable — select & copy manually", id);
      }
    },
    [showCopyToast],
  );

  // Poll live zero-disk archiver queue (clearnet only, graceful fallback)
  useEffect(() => {
    if (typeof window !== "undefined" && window.location.hostname.toLowerCase().endsWith(".onion")) {
      return;
    }
    let alive = true;
    const poll = async () => {
      try {
        const res = await fetch("/api/archive/queue", { signal: AbortSignal.timeout(6000) });
        if (!res.ok) {
          if (alive) setArchiver((prev) => (prev.loaded ? prev : { ...prev, offline: true }));
          return;
        }
        const data = (await res.json()) as ArchiverQueueLite;
        if (!alive) return;
        if (Array.isArray(data.jobs)) {
          const running = data.jobs.filter((j) => j.status === "running");
          const queued = data.jobs.filter((j) => j.status === "queued").length;
          const recent = data.jobs
            .filter((j) => (j.status === "done" || j.status === "completed") && j.infoHash)
            .sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0))
            .slice(0, 6);
          setArchiver({ running, queued, recent, loaded: true, offline: false });
        } else if (Array.isArray(data.actives) || Array.isArray(data.history)) {
          const running = data.actives ?? [];
          const queued = Array.isArray(data.queued) ? data.queued.length : 0;
          const recent = (data.history ?? [])
            .filter((j) => (j.status === "done" || j.status === "completed") && j.infoHash)
            .sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0))
            .slice(0, 6);
          setArchiver({ running, queued, recent, loaded: true, offline: false });
        }
      } catch {
        if (alive) setArchiver((prev) => (prev.loaded ? prev : { ...prev, offline: true }));
      }
    };
    void poll();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void poll();
    }, 15_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  // Deduplicated live catalog rows with resolved kind:2005 health
  const rows = useMemo(() => {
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

  const summary = useMemo(() => {
    let seeders = 0;
    let leechers = 0;
    let p2pLive = 0;
    let endangered = 0;
    let webseedOnly = 0;
    let endangeredBytes = 0;
    let latestScrape = 0;
    const byPubkey = new Map<string, { pubkey: string; archives: number; bytes: number; liveSwarms: number }>();

    for (const r of rows) {
      seeders += r.health.seeders;
      leechers += r.health.leechers;
      if (r.health.seeders > 0) p2pLive += 1;
      if (r.health.seeders >= 1 && r.health.seeders <= 2) {
        endangered += 1;
        endangeredBytes += r.m.totalSize;
      } else if (r.health.seeders === 0) {
        webseedOnly += 1;
      }
      if (r.health.scrapedAt && r.health.scrapedAt > latestScrape) {
        latestScrape = r.health.scrapedAt;
      }
      const pk = r.m.event.pubkey.toLowerCase();
      const cur = byPubkey.get(pk) ?? { pubkey: pk, archives: 0, bytes: 0, liveSwarms: 0 };
      cur.archives += 1;
      cur.bytes += r.m.totalSize;
      if (r.health.seeders > 0) cur.liveSwarms += 1;
      byPubkey.set(pk, cur);
    }

    const topContributors = [...byPubkey.values()]
      .sort((a, b) => b.liveSwarms - a.liveSwarms || b.archives - a.archives)
      .slice(0, 6);

    return {
      total: rows.length,
      seeders,
      leechers,
      p2pLive,
      p2pPct: rows.length > 0 ? Math.round((p2pLive / rows.length) * 100) : 0,
      endangered,
      webseedOnly,
      endangeredBytes,
      latestScrape,
      topContributors,
    };
  }, [rows]);

  const leaderboard = useMemo(
    () =>
      computeGuardianLeaderboard(rows, {
        tab: boardTab,
        window: boardWindow,
        limit: 8,
        seedingStatuses,
      }),
    [rows, boardTab, boardWindow, seedingStatuses],
  );

  // Priority rescue pool: 1-2 seeder endangered models first (closest to dying),
  // then WebSeed-only (0 seeders) models with active leechers / newest first.
  const rescuePool = useMemo(() => {
    return rows
      .filter((r) => r.health.seeders <= 2 && r.m.totalSize > 0)
      .sort((a, b) => {
        const aEnd = a.health.seeders >= 1 ? 0 : 1;
        const bEnd = b.health.seeders >= 1 ? 0 : 1;
        if (aEnd !== bEnd) return aEnd - bEnd;
        if (a.health.seeders !== b.health.seeders) return a.health.seeders - b.health.seeders;
        if (b.health.leechers !== a.health.leechers) return b.health.leechers - a.health.leechers;
        return a.m.totalSize - b.m.totalSize;
      });
  }, [rows]);

  const currentDetent = DISK_DETENTS[detentIdx] ?? DISK_DETENTS[2];

  // Weighted anti-herd slice allocator (inspired by swarm.manycopies.org, 100% client-side)
  const volunteerCandidates = useMemo(() => {
    return rows
      .filter((r) => r.m.totalSize > 0)
      .map((r) => {
        let magnetUri = `magnet:?xt=urn:btih:${r.m.infoHashHex.toLowerCase()}&dn=${encodeURIComponent(r.m.modelId)}`;
        try {
          magnetUri = createMagnet({
            infoHashHex: r.m.infoHashHex,
            infoHashV2Hex: r.m.infoHashV2,
            name: r.m.modelId,
            trackers: r.m.trackers.length > 0 ? r.m.trackers : [...DEFAULT_TRACKERS],
            webSeeds: r.m.webSeeds,
            length: r.m.totalSize,
          });
        } catch {
          /* fallback magnet above */
        }
        return {
          infoHashHex: r.m.infoHashHex,
          modelId: r.m.modelId,
          title: r.m.title,
          type: r.m.type,
          totalSize: r.m.totalSize,
          seeders: r.health.seeders,
          leechers: r.health.leechers,
          createdAt: r.m.event.created_at,
          magnetUri,
          formats: r.m.formats,
          row: r,
        } satisfies VolunteerCandidate & { row: (typeof rows)[number] };
      });
  }, [rows]);

  const plan = useMemo(() => {
    const budgetBytes =
      currentDetent.gb >= 1024
        ? (currentDetent.gb / 1024) * 1_000_000_000_000
        : currentDetent.gb * 1_000_000_000;
    const allocated = allocateVolunteerSlice(volunteerCandidates, {
      budgetBytes,
      scope,
      seed: sliceSeed,
      maxItems: 48,
      includePartialSlices: joinMode === "uv" && includePartialSlices,
    });
    return {
      ...allocated,
      selectedRows: allocated.selected.map((s) => s.row),
    };
  }, [volunteerCandidates, currentDetent, scope, sliceSeed, joinMode, includePartialSlices]);

  const downloadSetupZip = useCallback(() => {
    if (plan.selected.length === 0) return;
    const zipBytes = buildVolunteerSetupZip({
      budgetLabel: currentDetent.label,
      cliArg: currentDetent.cliArg,
      uploadCap,
      scope,
      items: plan.selected,
      assignments: plan.assignments,
      relays: loadRelays(),
    });
    const blob = new Blob([zipBytes.buffer as ArrayBuffer], { type: "application/zip" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `nostrface-volunteer-${currentDetent.cliArg.toLowerCase()}.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    showCopyToast(
      `Downloaded setup ZIP (${plan.selected.length} archives · ${humanSize(plan.used)})`,
      "download-zip",
    );
  }, [plan.selected, plan.used, currentDetent, uploadCap, scope, showCopyToast]);

  const allSliceMagnets = useMemo(
    () => plan.selected.map((s) => s.magnetUri).join("\n"),
    [plan.selected],
  );

  const generatedCmd = useMemo(() => {
    if (joinMode === "uv") {
      return "uv run volunteer.py --start";
    }
    const limitFlag = uploadCap === "unlimited" ? "" : ` --upload-limit ${uploadCap}`;
    if (joinMode === "cross-seed") {
      return `nf cross-seed --auto${limitFlag}`;
    }
    if (joinMode === "docker") {
      return `docker run -d --name nostrface-seeder -p 51413:51413/tcp -p 51413:51413/udp -v nf-data:/data ghcr.io/nostrface/nf pledge --disk ${currentDetent.cliArg}${limitFlag} --yes`;
    }
    const crossFlag = includeCrossSeed ? "" : " --no-cross-seed";
    return `nf pledge --disk ${currentDetent.cliArg}${limitFlag}${crossFlag}`;
  }, [joinMode, currentDetent, uploadCap, includeCrossSeed]);

  const visibleQueue = useMemo(() => {
    if (queueTab === "budget") return plan.selectedRows.slice(0, 16);
    if (queueTab === "endangered") {
      return rescuePool.filter((r) => r.health.seeders >= 1 && r.health.seeders <= 2).slice(0, 16);
    }
    return rescuePool.filter((r) => r.health.seeders === 0).slice(0, 16);
  }, [queueTab, plan.selected, rescuePool]);

  const newestArchived = useMemo(() => {
    return [...rows]
      .sort((a, b) => b.m.event.created_at - a.m.event.created_at)
      .slice(0, 6);
  }, [rows]);

  // Dial drum translate offset: centers the active detent under the fixed center reticle
  const drumTranslatePx = -detentIdx * STEP_PX;

  return (
    <main className="mx-auto max-w-[1440px] px-4 sm:px-6 py-6 space-y-5">
      {/* Hero Panel with Linear Logo Blur-Scale Glow (appsites/047) */}
      <Panel className="relative overflow-hidden p-5 sm:p-6">
        <div className="nf-hero-emblem-wrap hidden sm:block" data-motion={motionOn ? "on" : "off"} aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" className="w-full h-full">
            <rect x="1.5" y="1.5" width="21" height="21" rx="4" fill="#39ff88" />
            <rect x="4" y="4" width="16" height="16" rx="2" fill="#07090b" />
            <rect x="7" y="8.5" width="3" height="3" rx="0.5" fill="#39ff88" />
            <rect x="14" y="8.5" width="3" height="3" rx="0.5" fill="#39ff88" />
            <rect x="8.5" y="15" width="7" height="1.8" rx="0.4" fill="#39ff88" />
          </svg>
        </div>

        <div className="relative z-10 flex items-start justify-between gap-4 flex-wrap">
          <div className="space-y-1.5 min-w-0 max-w-2xl">
            <div className="inline-flex items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-widest text-primary">
              <HeartHandshake className="w-4 h-4" aria-hidden="true" />
              <span>RESCUE &amp; SEED // ZERO-COORDINATOR P2P FLEET</span>
            </div>
            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-ink">
              Rescue Endangered Open Weights
            </h1>
            <p className="font-mono text-xs text-ink-dim leading-relaxed">
              Pledge spare disk space to automatically keep under-seeded AI models alive over
              BitTorrent v1+v2 — no account, no central scheduler, verified via SHA-256 and signed
              Nostr <code className="text-ink">kind:2003</code> manifests.
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => setMotionOn((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded border border-edge bg-panel px-2.5 py-1.5 font-mono text-[11px] text-ink-dim hover:border-primary hover:text-primary transition-colors cursor-pointer"
              title={motionOn ? "Pause ambient motion & ECG waveform" : "Resume ambient motion & ECG waveform"}
            >
              {motionOn ? (
                <>
                  <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Pause Motion</span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                  <span>Resume Motion</span>
                </>
              )}
            </button>
            <Link
              to="/donate"
              className="inline-flex items-center gap-1.5 rounded border border-warn/45 bg-warn-tint/50 px-3 py-1.5 font-mono text-[11px] font-semibold text-warn hover:bg-warn hover:text-on-primary transition-colors"
            >
              <Heart className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Sponsor Infra</span>
            </Link>
            <Link
              to="/swarm"
              className="inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel-subtle px-3 py-1.5 font-mono text-[11px] font-semibold text-ink hover:border-primary hover:text-primary transition-colors"
            >
              <Activity className="w-3.5 h-3.5 text-ok" aria-hidden="true" />
              <span>Swarm Health</span>
            </Link>
            <Link
              to="/archive"
              className="ow-btn-secondary inline-flex items-center gap-1.5 rounded border border-primary/50 bg-primary-tint px-3 py-1.5 font-mono text-[11px] font-semibold text-primary hover:bg-primary hover:text-on-primary transition-colors"
            >
              <span>Archive Missing Repo</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </Link>
          </div>
        </div>

        {/* Live Telemetry Summary Strip */}
        <div className="relative z-10 mt-4 pt-3 border-t border-edge/60 flex items-center gap-2.5 flex-wrap font-mono text-[11px]">
          <Chip tone="primary">{summary.seeders.toLocaleString()} live seeders</Chip>
          <Chip tone="warn">{summary.endangered.toLocaleString()} endangered (1–2 seeders)</Chip>
          <Chip tone="info">{summary.webseedOnly.toLocaleString()} WebSeed-only</Chip>
          <Chip>{summary.p2pPct}% P2P live</Chip>
          <span className="text-ink-faint ml-auto">
            {connectedRelays > 0 ? `${connectedRelays} relays connected` : "Edge snapshot live"}
            {summary.latestScrape ? ` · scraped ${relativeTime(summary.latestScrape)}` : ""}
          </span>
        </div>
      </Panel>

      {status === "connecting" && rows.length === 0 && (
        <Panel className="p-4">
          <LoadingLine text="Loading live swarm telemetry from Nostr relays…" />
        </Panel>
      )}

      {/* Top Deck: Interactive Rotary Budget Dial + Live ECG Heartbeat & Archiver */}
      <div className="grid grid-cols-1 xl:grid-cols-[1.35fr_1fr] gap-5 items-stretch">
        {/* Left: Tactile Disk Budget Dial (Baristro Grind Clicks shots/2198) + One-Command Join */}
        <Panel className="p-5 flex flex-col gap-4 min-w-0">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div>
              <div className="font-mono text-[10px] font-semibold uppercase tracking-widest text-primary">
                STEP 1 // PLEDGE DISK BUDGET
              </div>
              <h2 className="font-display text-lg font-bold text-ink mt-0.5">
                Dial Your Seeding Budget
              </h2>
            </div>

            {/* Vertical Digit Ticker Readout */}
            <div className="text-right">
              <div className="font-display text-3xl sm:text-4xl font-bold tabular-nums text-primary leading-none">
                <span key={currentDetent.cliArg} className="nf-digit-roll">
                  {currentDetent.label}
                </span>
              </div>
              <div className="font-mono text-[11px] text-ink-faint mt-1">
                {currentDetent.tagline}
              </div>
            </div>
          </div>

          {/* Scrubbable Rotary Detent Dial (backed by accessible native <input type="range">) */}
          <div className="nf-dial-frame relative">
            <label htmlFor={dialInputId} className="sr-only">
              Disk budget to pledge for rescuing endangered AI models
            </label>
            <div className="nf-dial-shell h-20 flex items-center justify-center relative select-none">
              {/* Center glowing reticle needle */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute top-0 bottom-0 left-1/2 -translate-x-1/2 w-[2px] bg-primary shadow-[0_0_12px_rgba(57,255,136,0.85)] z-20"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute top-1 left-1/2 -translate-x-1/2 w-2 h-2 rotate-45 bg-primary z-20"
              />

              {/* Sliding cylindrical tick drum */}
              <div
                aria-hidden="true"
                className="nf-dial-drum absolute left-1/2 bottom-0 top-0"
                style={{ transform: `translate3d(${drumTranslatePx}px, 0, 0)` }}
              >
                {DISK_DETENTS.map((d, idx) => {
                  const active = idx === detentIdx;
                  return (
                    <div
                      key={d.cliArg}
                      className="relative flex flex-col items-center justify-end pb-2.5 shrink-0"
                      style={{
                        width: `${STEP_PX}px`,
                        marginLeft: idx === 0 ? `${-STEP_PX / 2}px` : undefined,
                      }}
                    >
                      {/* Fine sub-ticks between major detents */}
                      {idx < DISK_DETENTS.length - 1 && (
                        <div className="absolute right-0 bottom-3 translate-x-1/2 flex items-end gap-[13px] opacity-35">
                          <span className="w-[1px] h-2.5 bg-ink-faint" />
                          <span className="w-[1px] h-3.5 bg-ink-dim" />
                          <span className="w-[1px] h-2.5 bg-ink-faint" />
                        </div>
                      )}
                      <span
                        className={`font-mono text-[11px] tabular-nums transition-colors mb-1.5 ${
                          active ? "text-primary font-bold scale-105" : "text-ink-faint"
                        }`}
                      >
                        {d.cliArg}
                      </span>
                      <span
                        className={`w-[2px] rounded-full transition-all ${
                          active
                            ? "h-6 bg-primary shadow-[0_0_8px_rgba(57,255,136,0.7)]"
                            : "h-4 bg-edge-strong"
                        }`}
                      />
                    </div>
                  );
                })}
              </div>

              {/* Native accessible range slider overlay (keyboard + pointer + touch) */}
              <input
                id={dialInputId}
                type="range"
                min={0}
                max={DISK_DETENTS.length - 1}
                step={1}
                value={detentIdx}
                aria-valuetext={`${currentDetent.label} — rescues ${plan.selected.length} endangered archives`}
                onChange={(e) => setDetentIdx(Number(e.target.value))}
                className="nf-dial-range"
              />
            </div>

            {/* Tactile 1-click detent stepper pills */}
            <div className="mt-2.5 flex items-center justify-between gap-1.5 flex-wrap">
              {DISK_DETENTS.map((d, idx) => {
                const active = idx === detentIdx;
                return (
                  <button
                    key={d.cliArg}
                    type="button"
                    onClick={() => setDetentIdx(idx)}
                    className={`flex-1 min-w-[54px] rounded border px-2 py-1 font-mono text-[11px] font-semibold tabular-nums transition-colors cursor-pointer ${
                      active
                        ? "border-primary bg-primary-tint text-primary"
                        : "border-edge bg-panel-subtle text-ink-dim hover:border-edge-strong hover:text-ink"
                    }`}
                  >
                    {d.cliArg}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Volunteer Slice Allocation Card (Many Copies-inspired mix + anti-herd reshuffle) */}
          <div className="rounded border border-edge bg-panel-subtle p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="font-mono text-xs text-ink">
                Up to{" "}
                <strong className="text-primary tabular-nums">{humanSize(plan.used)}</strong> of{" "}
                <span className="tabular-nums">{currentDetent.label}</span>{" "}
                <span className="text-ink-faint">
                  ({plan.selected.length} archive{plan.selected.length === 1 ? "" : "s"} · {plan.pct}%)
                </span>
              </div>
              <button
                type="button"
                onClick={() => setSliceSeed((s) => (s + 0x9e3779b9) >>> 0)}
                className="inline-flex items-center gap-1 rounded border border-edge-strong bg-panel px-2 py-1 min-h-[26px] font-mono text-[10px] font-semibold uppercase tracking-wider text-ink-dim hover:border-primary hover:text-primary transition-colors cursor-pointer"
                title="Deal a fresh anti-herd slice weighted toward the rarest swarms"
              >
                <Shuffle className="w-3 h-3" aria-hidden="true" />
                <span>Reshuffle Slice</span>
              </button>
            </div>

            {/* Stacked Category Mix Meter */}
            <div className="h-2 w-full rounded-full bg-panel overflow-hidden border border-edge flex">
              {plan.categories.length > 0 ? (
                plan.categories.map((cat) => {
                  const widthPct =
                    plan.budgetBytes > 0
                      ? Math.max(1, (cat.bytes / plan.budgetBytes) * 100)
                      : 0;
                  return (
                    <div
                      key={cat.id}
                      className={`h-full ${cat.colorClass} transition-all duration-300`}
                      style={{ width: `${widthPct}%` }}
                      title={`${cat.label}: ${humanSize(cat.bytes)} (${cat.count})`}
                    />
                  );
                })
              ) : (
                <div
                  className="h-full bg-primary transition-all duration-300"
                  style={{ width: `${plan.pct}%` }}
                />
              )}
            </div>

            {/* Category Breakdown Grid */}
            {plan.categories.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-5 gap-y-1 font-mono text-[11px]">
                {plan.categories.map((cat) => (
                  <div key={cat.id} className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-ink-dim truncate">
                      <span
                        aria-hidden="true"
                        className={`inline-block w-2 h-2 rounded-sm shrink-0 ${cat.colorClass}`}
                      />
                      <span className="truncate">{cat.label}</span>
                    </span>
                    <span className="text-ink tabular-nums shrink-0">{humanSize(cat.bytes)}</span>
                  </div>
                ))}
              </div>
            )}

            {/* Honest Safety / Oversized Flagships Note */}
            <p className="font-mono text-[11px] text-ink-faint leading-relaxed">
              {plan.pieceSliceCount > 0 ? (
                <>
                  Includes <strong className="text-ink">{plan.pieceSliceCount}</strong> sparse
                  partial-piece slice{plan.pieceSliceCount === 1 ? "" : "s"} of oversized frontier
                  models via <code className="text-ink-dim">volunteer.py</code>.{" "}
                </>
              ) : plan.oversizedFlagships > 0 ? (
                <>
                  {plan.oversizedFlagships.toLocaleString()} larger endangered model
                  {plan.oversizedFlagships === 1 ? "" : "s"} exceed {currentDetent.label} (switch to{" "}
                  <button
                    type="button"
                    onClick={() => setJoinMode("uv")}
                    className="text-primary hover:underline cursor-pointer"
                  >
                    uv Helper
                  </button>{" "}
                  to seed sparse piece slices of 100 GB+ flagships).{" "}
                </>
              ) : null}
              Every file is SHA-256 verified against signed Nostr{" "}
              <code className="text-ink-dim">kind:2003</code> manifests. BitTorrent peers can see
              your IP address unless behind a VPN or <code className="text-ink-dim">--proxy</code>.
            </p>

            {/* Native Accessible Disclosure Drawer: Review N Assignments */}
            {plan.assignments.length > 0 && (
              <details className="group border-t border-edge/60 pt-2">
                <summary className="list-none flex items-center gap-1.5 font-mono text-[11px] font-semibold text-primary hover:underline cursor-pointer select-none">
                  <ChevronRight
                    className="w-3.5 h-3.5 transition-transform group-open:rotate-90"
                    aria-hidden="true"
                  />
                  <span>
                    Review {plan.assignments.length} assignment
                    {plan.assignments.length === 1 ? "" : "s"}
                  </span>
                </summary>
                <ul
                  role="list"
                  className="mt-2 max-h-48 overflow-y-auto space-y-1 pr-1 font-mono text-[11px]"
                >
                  {plan.assignments.map((a) => (
                    <li
                      key={a.candidate.infoHashHex}
                      className="flex items-center justify-between gap-2 rounded border border-edge/70 bg-panel px-2.5 py-1.5"
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <Link
                          to={`/model/${a.candidate.infoHashHex}`}
                          className="text-ink hover:text-primary truncate min-w-0"
                          title={a.candidate.modelId}
                        >
                          {a.candidate.modelId}
                        </Link>
                        {a.mode === "piece-slice" && (
                          <span className="rounded border border-primary/45 bg-primary-tint px-1 py-0.5 text-[9px] font-bold uppercase text-primary shrink-0">
                            SLICE
                          </span>
                        )}
                      </div>
                      <span className="text-ink-faint tabular-nums shrink-0">
                        {a.mode === "piece-slice"
                          ? `${humanSize(a.assignedBytes)} of ${humanSize(a.candidate.totalSize)}`
                          : humanSize(a.assignedBytes)}{" "}
                        · {a.candidate.seeders}s
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>

          {/* Scope + Mode + Upload Cap Controls */}
          <div className="space-y-3 pt-1">
            <div className="space-y-1.5">
              <div className="font-mono text-[10px] uppercase tracking-wider text-ink-faint">
                Archive Scope
              </div>
              <Segmented<VolunteerScope>
                ariaLabel="Volunteer archive scope"
                value={scope}
                onChange={setScope}
                options={[
                  { value: "endangered", label: "Endangered First" },
                  { value: "flagships", label: "Frontier Models" },
                  { value: "datasets", label: "Datasets" },
                  { value: "all", label: "Everything" },
                ]}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <div className="font-mono text-[10px] uppercase tracking-wider text-ink-faint">
                  Join Mode
                </div>
                <Segmented<JoinMode>
                  ariaLabel="Seeding mode"
                  value={joinMode}
                  onChange={setJoinMode}
                  options={[
                    { value: "pledge", label: "nf CLI" },
                    { value: "uv", label: "uv Helper" },
                    { value: "qbittorrent", label: "qBittorrent" },
                    { value: "cross-seed", label: "Cross-Seed" },
                    { value: "docker", label: "Docker" },
                  ]}
                />
              </div>

              <div className="space-y-1.5">
                <div className="font-mono text-[10px] uppercase tracking-wider text-ink-faint">
                  Upload Rate Cap
                </div>
                <Segmented<UploadCap>
                  ariaLabel="Upload rate cap"
                  value={uploadCap}
                  onChange={setUploadCap}
                  options={[
                    { value: "2M", label: "2 MB/s" },
                    { value: "5M", label: "5 MB/s" },
                    { value: "20M", label: "20 MB/s" },
                    { value: "unlimited", label: "Max" },
                  ]}
                />
              </div>
            </div>
          </div>

          {joinMode === "uv" && (
            <label className="inline-flex items-center gap-2 font-mono text-[11px] text-ink-dim cursor-pointer select-none">
              <input
                type="checkbox"
                checked={includePartialSlices}
                onChange={(e) => setIncludePartialSlices(e.target.checked)}
                className="accent-primary w-3.5 h-3.5"
              />
              <span>
                Include sparse partial-piece slices of 100 GB+ frontier models (stores only your
                assigned pieces on disk)
              </span>
            </label>
          )}

          {joinMode === "pledge" && (
            <label className="inline-flex items-center gap-2 font-mono text-[11px] text-ink-dim cursor-pointer select-none">
              <input
                type="checkbox"
                checked={includeCrossSeed}
                onChange={(e) => setIncludeCrossSeed(e.target.checked)}
                className="accent-primary w-3.5 h-3.5"
              />
              <span>Also auto-seed models already downloaded in my Hugging Face / Ollama cache</span>
            </label>
          )}

          {/* Setup ZIP + One-Command Join Box */}
          <div className="mt-auto space-y-2.5 pt-2 border-t border-edge/60">
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={downloadSetupZip}
                disabled={plan.selected.length === 0}
                className="ow-btn-primary inline-flex items-center gap-1.5 rounded bg-primary px-3.5 py-2 min-h-[36px] font-mono text-xs font-bold uppercase tracking-wider text-on-primary hover:bg-primary-hover disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Download Setup ZIP</span>
              </button>

              {joinMode === "qbittorrent" && (
                <button
                  type="button"
                  onClick={() =>
                    void copyCommand(
                      allSliceMagnets,
                      `Copied ${plan.selected.length} magnet links for qBittorrent`,
                      "qbt-magnets",
                    )
                  }
                  disabled={plan.selected.length === 0}
                  className="inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel-subtle px-3 py-2 min-h-[36px] font-mono text-xs font-semibold uppercase tracking-wider text-ink hover:border-primary hover:text-primary disabled:opacity-45 cursor-pointer"
                >
                  {copiedId === "qbt-magnets" ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-ok" aria-hidden="true" />
                      <span className="text-ok">Copied Magnets</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Copy All {plan.selected.length} Magnets</span>
                    </>
                  )}
                </button>
              )}

              <Link
                to="/cli"
                className="ml-auto font-mono text-[11px] text-primary hover:underline"
              >
                Install nf CLI →
              </Link>
            </div>

            {joinMode === "qbittorrent" ? (
              <div className="rounded border border-edge bg-bg px-3 py-2.5 font-mono text-[11px] text-ink-dim leading-relaxed">
                Unzip or click <strong className="text-ink">Copy All Magnets</strong>, then open{" "}
                <strong className="text-ink">qBittorrent → File → Add Torrent Link</strong> and
                paste. All {plan.selected.length} archives include BEP-52 hybrid hashes, public
                trackers, and HTTP WebSeeds.
              </div>
            ) : (
              <div className="space-y-1.5">
                {joinMode === "uv" && (
                  <p className="font-mono text-[11px] text-ink-dim">
                    Download &amp; unzip the Setup ZIP above, install{" "}
                    <a
                      href="https://docs.astral.sh/uv/"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-primary hover:underline"
                    >
                      uv
                    </a>
                    , and run inside the unzipped folder (seeds your exact reviewed slice):
                  </p>
                )}
                <div className="flex items-stretch gap-2 rounded border border-primary/45 bg-bg p-2.5">
                  <code className="flex-1 min-w-0 font-mono text-xs text-primary break-all self-center select-all">
                    {generatedCmd}
                  </code>
                  <button
                    type="button"
                    onClick={() => void copyCommand(generatedCmd, "Join command copied", "main-cmd")}
                    className="ow-btn-secondary shrink-0 inline-flex items-center gap-1.5 rounded border border-primary/50 bg-primary-tint px-3 py-1.5 font-mono text-[11px] font-bold uppercase tracking-wider text-primary hover:bg-primary hover:text-on-primary cursor-pointer"
                    aria-label="Copy join command"
                  >
                    {copiedId === "main-cmd" ? (
                      <>
                        <Check className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>
        </Panel>

        {/* Right Column: Live ECG Swarm Heartbeat (shots/0633) + Live Zero-Disk Archiver */}
        <div className="flex flex-col gap-5">
          {/* Apple ECG Pulse Graph (shots/0633) */}
          <Panel className="p-5 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Activity className="w-4 h-4 text-primary" aria-hidden="true" />
                <h2 className="font-display text-base font-bold text-ink">Live Swarm Heartbeat</h2>
              </div>
              <Badge tone="verified">
                {summary.seeders > 0 ? `${summary.seeders.toLocaleString()} SEEDERS` : "SYNCING"}
              </Badge>
            </div>

            {/* Neon-Green ECG Oscilloscope */}
            <div className="relative rounded border border-edge bg-[#07090b] px-3 py-3 overflow-hidden">
              <svg
                viewBox="0 0 420 72"
                className="w-full h-[76px] block"
                role="img"
                aria-label={`Live swarm pulse: ${summary.seeders} seeders and ${summary.leechers} leechers across ${summary.total} archives`}
                data-motion={motionOn ? "on" : "off"}
              >
                <defs>
                  <linearGradient id="nf-ecg-grad" x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0%" stopColor="#39ff88" stopOpacity="0.15" />
                    <stop offset="65%" stopColor="#39ff88" stopOpacity="0.85" />
                    <stop offset="100%" stopColor="#b8ffd6" stopOpacity="1" />
                  </linearGradient>
                  <filter id="nf-ecg-blur" x="-10%" y="-30%" width="120%" height="160%">
                    <feGaussianBlur stdDeviation="2.5" result="b" />
                    <feMerge>
                      <feMergeNode in="b" />
                      <feMergeNode in="SourceGraphic" />
                    </feMerge>
                  </filter>
                </defs>
                {/* Subtle oscilloscope grid lines */}
                <g stroke="rgba(57,255,136,0.09)" strokeWidth="1">
                  <line x1="0" y1="18" x2="420" y2="18" />
                  <line x1="0" y1="36" x2="420" y2="36" />
                  <line x1="0" y1="54" x2="420" y2="54" />
                  <line x1="70" y1="0" x2="70" y2="72" />
                  <line x1="140" y1="0" x2="140" y2="72" />
                  <line x1="210" y1="0" x2="210" y2="72" />
                  <line x1="280" y1="0" x2="280" y2="72" />
                  <line x1="350" y1="0" x2="350" y2="72" />
                </g>
                {/* Faint static baseline waveform */}
                <path
                  d={ECG_PATH}
                  fill="none"
                  stroke="rgba(57,255,136,0.18)"
                  strokeWidth="1.5"
                  strokeLinejoin="round"
                />
                {/* Sweeping active ECG trace */}
                <path
                  d={ECG_PATH}
                  fill="none"
                  stroke="url(#nf-ecg-grad)"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  filter="url(#nf-ecg-blur)"
                  className="nf-ecg-trace"
                />
                {/* Leading pulse dot */}
                <circle r="3.5" fill="#ffffff" stroke="#39ff88" strokeWidth="1.5" className="nf-ecg-dot" />
              </svg>

              <div className="mt-2 pt-2 border-t border-white/10 grid grid-cols-3 gap-2 font-mono text-[11px]">
                <div>
                  <div className="text-[10px] uppercase text-slate-400">S:L Ratio</div>
                  <div className="font-bold text-slate-100 tabular-nums">
                    {summary.leechers > 0 ? `${(summary.seeders / summary.leechers).toFixed(2)}:1` : "∞"}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] uppercase text-slate-400">P2P Swarms</div>
                  <div className="font-bold text-primary tabular-nums">
                    {summary.p2pLive.toLocaleString()} ({summary.p2pPct}%)
                  </div>
                </div>
                <div>
                  <div className="text-[10px] uppercase text-slate-400">Endangered Mass</div>
                  <div className="font-bold text-warn tabular-nums">
                    {humanSize(summary.endangeredBytes)}
                  </div>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 font-mono text-[11px] text-ink-faint">
              <span className="inline-flex items-center gap-1.5">
                <Radio className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                <span>
                  {Math.max(1, loadRelays().length)}-relay mesh + {DEFAULT_TRACKERS.length} public BitTorrent trackers
                </span>
              </span>
              <Link to="/swarm/3d" className="text-primary hover:underline">
                3D Galaxy →
              </Link>
            </div>
          </Panel>

          {/* Live Zero-Disk Archiver Queue */}
          <Panel className="p-5 space-y-3 flex-1">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Server className="w-4 h-4 text-info" aria-hidden="true" />
                <h2 className="font-display text-base font-bold text-ink">Zero-Disk Torrent Builder</h2>
              </div>
              <Badge
                tone={
                  archiver.running.length > 0
                    ? "verified"
                    : archiver.loaded
                      ? "wot"
                      : "info"
                }
              >
                {archiver.running.length > 0
                  ? `${archiver.running.length} BUILDING`
                  : archiver.loaded
                    ? "IDLE · READY (4 TiB)"
                    : archiver.offline
                      ? "ARCHIVER OFFLINE"
                      : "CHECKING QUEUE…"}
              </Badge>
            </div>

            {archiver.running.length > 0 ? (
              <div className="space-y-2.5">
                {archiver.running.map((job) => {
                  const pct =
                    job.bytesTotal && job.bytesTotal > 0
                      ? Math.min(100, Math.round(((job.bytesDone ?? 0) / job.bytesTotal) * 100))
                      : 0;
                  return (
                    <div key={job.id} className="rounded border border-primary/35 bg-panel-subtle p-3 space-y-1.5">
                      <div className="flex items-center justify-between gap-2 font-mono text-xs">
                        <span className="font-semibold text-ink truncate">{job.repoId}</span>
                        <span className="text-primary tabular-nums shrink-0">
                          {pct}%{job.mbPerSec ? ` · ${job.mbPerSec} MB/s` : ""}
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-panel overflow-hidden border border-edge">
                        <div className="h-full bg-primary transition-all" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
                {archiver.queued > 0 && (
                  <div className="font-mono text-[11px] text-ink-faint">
                    +{archiver.queued} queued behind active stream-hashers
                  </div>
                )}
              </div>
            ) : (
              <div className="rounded border border-edge bg-panel-subtle p-3.5 space-y-2 font-mono text-xs text-ink-dim">
                <p>
                  Stream-hashers are idle and ready to pack any public Hugging Face model or dataset
                  up to <strong className="text-ink">4 TiB</strong> into a BEP-52 hybrid torrent with
                  zero worker disk.
                </p>
                <Link
                  to="/archive"
                  className="inline-flex items-center gap-1.5 text-primary font-semibold hover:underline"
                >
                  <Zap className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Submit a Hugging Face URL to archive now →</span>
                </Link>
              </div>
            )}

            {/* Recently Built / Archived */}
            {newestArchived.length > 0 && (
              <div className="pt-2 border-t border-edge/60 space-y-1.5">
                <div className="font-mono text-[10px] uppercase tracking-wider text-ink-faint">
                  Latest Indexed Torrents
                </div>
                <div className="space-y-1">
                  {newestArchived.slice(0, 4).map((r) => (
                    <Link
                      key={r.m.infoHashHex}
                      to={`/model/${r.m.infoHashHex}`}
                      className="flex items-center justify-between gap-2 rounded px-2 py-1 hover:bg-panel-subtle font-mono text-[11px] transition-colors"
                    >
                      <span className="text-ink truncate">{r.m.modelId}</span>
                      <span className="text-ink-faint shrink-0 tabular-nums">
                        {humanSize(r.m.totalSize)} · {relativeTime(r.m.event.created_at)}
                      </span>
                    </Link>
                  ))}
                </div>
              </div>
            )}
          </Panel>
        </div>
      </div>

      {/* Lower Deck: Interactive Needs-Seeders Rescue Queue + Top Archival Contributors */}
      <div className="grid grid-cols-1 xl:grid-cols-[1.45fr_1fr] gap-5 items-start">
        {/* Needs Seeders Queue */}
        <Panel className="p-5 space-y-4 min-w-0">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-warn" aria-hidden="true" />
              <h2 className="font-display text-base font-bold text-ink">Needs Seeders Queue</h2>
              <Badge tone="danger">PRIORITY</Badge>
            </div>
            <Segmented<QueueTab>
              ariaLabel="Rescue queue filter"
              value={queueTab}
              onChange={setQueueTab}
              options={[
                { value: "budget", label: `In Budget (${plan.selected.length})` },
                { value: "endangered", label: `Endangered (${summary.endangered})` },
                { value: "webseed", label: `WebSeed-Only (${summary.webseedOnly})` },
              ]}
            />
          </div>

          {visibleQueue.length === 0 ? (
            <div className="font-mono text-xs text-ink-dim py-6 text-center">
              Increase your disk budget dial above to fit larger endangered models.
            </div>
          ) : (
            <div className="space-y-2">
              {visibleQueue.map((r) => {
                const hash = r.m.infoHashHex.toLowerCase();
                const inBudget = plan.selectedHashes.has(hash);
                const budgetShare =
                  plan.budgetBytes > 0
                    ? Math.max(1, Math.round((r.m.totalSize / plan.budgetBytes) * 100))
                    : 0;
                const seedCmd = downloadCommandFor(r.m, true);
                const isCopied = copiedId === hash;

                return (
                  <div
                    key={hash}
                    className={`rounded border p-3 flex items-center justify-between gap-3 flex-wrap transition-colors ${
                      inBudget
                        ? "border-primary/35 bg-primary-tint/20 hover:border-primary/60"
                        : "border-edge bg-panel-subtle hover:border-edge-strong"
                    }`}
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <Link
                          to={`/model/${r.m.infoHashHex}`}
                          className="font-display text-sm font-bold text-ink hover:text-primary transition-colors truncate max-w-[340px]"
                          title={r.m.modelId}
                        >
                          {r.m.modelId}
                        </Link>
                        <TypeBadge type={r.m.type} />
                        {inBudget && (
                          <span className="inline-flex items-center gap-1 rounded border border-primary/45 bg-primary-tint px-1.5 py-0.5 font-mono text-[10px] font-semibold text-primary">
                            <ShieldCheck className="w-2.5 h-2.5" aria-hidden="true" />
                            IN BUDGET ({budgetShare}%)
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-3 flex-wrap font-mono text-[11px] text-ink-faint tabular-nums">
                        <span className="inline-flex items-center gap-1">
                          <HardDrive className="w-3 h-3" aria-hidden="true" />
                          {humanSize(r.m.totalSize)}
                        </span>
                        <span className={r.health.seeders > 0 ? "text-warn font-semibold" : "text-info"}>
                          {r.health.seeders === 0
                            ? "0 P2P seeders · WebSeed only"
                            : `${r.health.seeders} seeder${r.health.seeders === 1 ? "" : "s"}`}
                        </span>
                        {r.health.leechers > 0 && (
                          <span className="text-ink-dim">{r.health.leechers} downloading</span>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() =>
                        void copyCommand(seedCmd, `Copied seed command for ${r.m.modelId}`, hash)
                      }
                      className="shrink-0 inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel px-2.5 py-1.5 font-mono text-[11px] font-semibold text-ink hover:border-primary hover:text-primary transition-colors cursor-pointer"
                      aria-label={`Copy seed command for ${r.m.modelId}`}
                    >
                      {isCopied ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                          <span className="text-primary">Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Seed This</span>
                        </>
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </Panel>

        {/* Community Guardians Leaderboard (Official Indexer separated so Community #1 is real!) */}
        <Panel className="p-5 space-y-4">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <Database className="w-4 h-4 text-primary" aria-hidden="true" />
              <h2 className="font-display text-base font-bold text-ink">Community Guardians</h2>
            </div>
            <div className="inline-flex rounded border border-edge bg-panel-subtle p-0.5 font-mono text-[10px]">
              {(["30d", "all"] as const).map((win) => (
                <button
                  key={win}
                  type="button"
                  onClick={() => setBoardWindow(win)}
                  className={`rounded px-2 py-0.5 uppercase tracking-wider cursor-pointer transition-colors ${
                    boardWindow === win
                      ? "bg-primary text-on-primary font-bold"
                      : "text-ink-faint hover:text-ink"
                  }`}
                >
                  {win === "30d" ? "30d" : "All-time"}
                </button>
              ))}
            </div>
          </div>

          {/* 3-Tab Mode Switcher */}
          <div className="grid grid-cols-3 gap-1 rounded border border-edge bg-panel-subtle p-1 font-mono text-[11px]">
            {(
              [
                ["rescuers", "Rescuers"],
                ["disk", "Disk Live"],
                ["publishers", "Publishers"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setBoardTab(id)}
                className={`rounded py-1.5 font-semibold transition-colors cursor-pointer ${
                  boardTab === id
                    ? "bg-panel text-primary border border-primary/40"
                    : "text-ink-dim hover:text-ink"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Pinned Official Protocol Indexer */}
          {leaderboard.indexer && (
            <div className="space-y-1">
              <div className="font-mono text-[9px] font-semibold uppercase tracking-widest text-info">
                Protocol Indexer (Pinned Separate)
              </div>
              <GuardianRow
                rank={null}
                stat={leaderboard.indexer}
                tab={boardTab}
                badgeLabel="INDEXER"
              />
            </div>
          )}

          {/* Community Rankings (#1 starts with real community labs & seeders!) */}
          <div className="space-y-2">
            <div className="flex items-center justify-between font-mono text-[9px] font-semibold uppercase tracking-widest text-ink-faint">
              <span>Community Rankings</span>
              <span>
                {boardTab === "rescuers"
                  ? "√GB × rarity (1S ×5 · 2S ×3)"
                  : boardTab === "disk"
                    ? "Live P2P bytes"
                    : "Verified swarms"}
              </span>
            </div>
            {leaderboard.community.length === 0 ? (
              <p className="font-mono text-xs text-ink-faint py-2">
                No community guardians in this window yet — switch to All-time or publish/seed via{" "}
                <code className="text-primary">nf</code>.
              </p>
            ) : (
              leaderboard.community.map((stat, idx) => (
                <GuardianRow
                  key={stat.pubkey}
                  rank={idx + 1}
                  stat={stat}
                  tab={boardTab}
                />
              ))
            )}
          </div>

          <div className="pt-2.5 border-t border-edge/60 font-mono text-[11px] text-ink-dim space-y-2">
            <div>
              <div className="font-semibold text-ink">Show your real name & receive Zaps / Xaps</div>
              <p className="leading-relaxed mt-0.5">
                Set your <code className="text-ink">kind:0</code> name, Lightning{" "}
                <code className="text-ink">lud16</code>, and Monero{" "}
                <code className="text-ink">NKIP-0002</code> address in one command:
              </p>
              <code className="mt-1.5 block rounded border border-edge bg-panel-subtle px-2.5 py-1.5 text-[10px] text-primary overflow-x-auto whitespace-nowrap">
                nf profile --name &quot;Your Lab&quot; --lud16 you@cake.cash --xmr 8...
              </code>
            </div>
            <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
              <Link to="/guides/cross-seed" className="text-primary hover:underline">
                Zero-copy cross-seeding guide →
              </Link>
              <Link to="/donate" className="text-warn hover:underline">
                Sponsor seedboxes →
              </Link>
            </div>
          </div>
        </Panel>
      </div>

      {/* Duolingo-inspired Spring-Bounce Copy Toast (shots/1864) — live region */}
      <div
        role="status"
        aria-live="polite"
        data-open={toast.open ? "true" : "false"}
        key={toast.key}
        className="nf-copy-toast rounded-full border border-primary/60 bg-[#07090b]/95 px-4 py-2 shadow-[0_12px_36px_rgba(0,0,0,0.55),0_0_20px_rgba(57,255,136,0.2)] flex items-center gap-2 font-mono text-xs text-white"
      >
        <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-primary text-on-primary">
          <Check className="w-3 h-3" aria-hidden="true" />
        </span>
        <span>{toast.text}</span>
      </div>
    </main>
  );
}
