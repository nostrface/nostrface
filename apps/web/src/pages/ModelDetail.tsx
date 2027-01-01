/**
 * ModelDetail — OpenWeights v2 Terminal Archive.
 * Breadcrumbs, title + type/trust/WoT badges, publisher npub, metadata chip bar,
 * CLI download/seed + MAGNET/SEED/ZAP action bar, 2-col Swarm Health & Hybrid Torrent cards,
 * accessible tabs (Files | Comments | Seeding | Reports & Event), plus README + comments.
 */
import { Fragment, Suspense, lazy, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { nip19 } from "nostr-tools";
import {
  Activity,
  Award,
  Bot,
  Check,
  Code2,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  Flag,
  GitBranch,
  Heart,
  Link2,
  Magnet,
  MoreHorizontal,
  Network,
  QrCode,
  Radio,
  RefreshCw,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Table2,
  Terminal,
  Upload,
  UserCheck,
  UserPlus,
  VolumeX,
  X,
} from "lucide-react";
import {
  isValidOapContentId,
  classifyHealth,
  classifyTrust,
  computeSliceCoverage,
  DEFAULT_IPFS_GATEWAYS,
  ipfsGatewayUrls,
  partitionModelSlices,
  REPORT_TYPES,
  type ParsedModelEvent,
  type ParsedWeightPatchEvent,
} from "@nostrface/core";
import {
  getCachedModel,
  modelLookupTag,
  matchesModelKey,
  useCatalogIndex,
  useModelFeed,
  useModelLikes,
  useModelPublishers,
  useComments,
  useSeedingStatus,
  useSwarmHealth,
  postComment,
  publishSeedingStatus,
  publishReport,
  fetchPublisherLightning,
  type PublisherLightning,
} from "../lib/feed";
import {
  fetchUpstreamLabClaim,
  rankModelPublishers,
  upstreamHfRepoOf,
  type UpstreamLabClaimResult,
} from "../lib/publishers";
import {
  getSocialRelation,
  shouldHideAuthor,
  toggleLocalFollow,
  toggleLocalMute,
  useSocialGraph,
} from "../lib/socialGraph";
import { fetchAllPatches, filterPatchesForModel } from "../lib/patches";
import { loadRelays } from "../lib/store";
import PatchCard from "../components/PatchCard";
import { magnetFor } from "../components/ModelCard";
import {
  AsciiHealthBar,
  Badge,
  Button,
  Chip,
  CopyCommand,
  LoadingLine,
  MonoInput,
  Panel,
  Segmented,
  Tabs,
} from "../components/ui";
import { HealthBadge, TypeBadge } from "../components/HealthBadge";
import PublisherBadge from "../components/PublisherBadge";
import SocialDistanceBadge from "../components/SocialDistanceBadge";
import UserAvatar from "../components/UserAvatar";
import { useProfile } from "../lib/profiles";
import { coolName } from "../lib/coolName";
import {
  CodeFileViewer,
  ModelCardViewer,
  findPreviewablePythonFiles,
  isOnionBrowser,
  isPreviewableFile,
  resolvePreviewUrl,
} from "../components/FilePreview";
import ArchivePendingCard from "../components/ArchivePendingCard";
import AgentInstallModal from "../components/AgentInstallModal";
import ModelLineageGraph from "../components/ModelLineageGraph";
import { SeederZap, useZap, ZapButton } from "../components/ZapButton";
import { SeederXap, useXap, XapButton } from "../components/XapButton";
import { rankSeeders } from "../lib/seeders";
import { resolveHealth } from "../lib/health";
import { buildModelLineage } from "../lib/lineage";
import { inspectManifestSecurity } from "../lib/manifestSecurity";
import { isParquetFile } from "../lib/parquetPreview";

const ParquetViewer = lazy(() => import("../components/ParquetViewer"));
import { buildRevisionHistory, findRevision } from "../lib/revisions";
import { isRunnableModel } from "../lib/agentPrompt";
import { minHardwareTierFor } from "../lib/hardware";
import {
  formatLocalIndexTooltip,
  loadLocalLeaderboardIndex,
  matchLocalIndexScore,
  type LocalIndexEntry,
} from "../lib/spaces";
import { displayWebSeedsFor } from "../lib/webseed";
import {
  downloadCommandFor,
  formatCompactCount,
  humanSize,
  relativeTime,
  runCommandFor,
  sliceCommandFor,
  toNpub,
  truncHex,
} from "../lib/format";
import { tCount, usePageTitle, useT } from "../lib/i18n";

type UiNotice = null | { key: string; vars?: Record<string, string | number> } | { text: string };

function fill(template: string, slots: Record<string, ReactNode>): ReactNode {
  return template.split(/(\{[a-zA-Z0-9_]+\})/g).map((part, i) => {
    const slot = /^\{([a-zA-Z0-9_]+)\}$/.exec(part);
    if (slot && Object.prototype.hasOwnProperty.call(slots, slot[1])) {
      return <Fragment key={i}>{slots[slot[1]]}</Fragment>;
    }
    return <Fragment key={i}>{part}</Fragment>;
  });
}

function noticeText(
  notice: UiNotice,
  translate: (key: string, vars?: Record<string, string | number>) => string,
): string | null {
  if (!notice) return null;
  if ("text" in notice) return notice.text;
  return translate(notice.key, notice.vars);
}

type DetailTab = "card" | "parquet" | "files" | "lineage" | "slices" | "patches" | "comments" | "seeding" | "reports";
type DownloadTab = "cli" | "bittorrent" | "webseeds" | "ipfs";

const DETAIL_TABS = new Set<DetailTab>(["card", "parquet", "files", "lineage", "slices", "patches", "comments", "seeding", "reports"]);
function detailTabFromHash(hash: string): DetailTab {
  const clean = hash.replace(/^#/, "").trim().toLowerCase();
  if (clean === "overview") return "card";
  if (clean === "preview" || clean === "dataset" || clean === "rows") return "parquet";
  if (clean === "graph" || clean === "family") return "lineage";
  if (clean === "swarm") return "slices";
  if (DETAIL_TABS.has(clean as DetailTab)) return clean as DetailTab;
  return "card";
}

function resolveFromCache(infoHash: string): ParsedModelEvent | null {
  if (!infoHash) return null;
  const cached = getCachedModel(infoHash);
  return cached && cached.event.sig ? cached : null;
}

interface WeightXrayReport {
  version: number;
  tool: string;
  repoId: string;
  hfRepoId: string;
  commitSha?: string;
  infoHash: string;
  exitCode: number;
  status: "healthy" | "warning" | "critical" | "error";
  checkedAt: string;
  summary?: {
    tool_version?: string;
    overall_status?: string;
    flags?: string[];
    format?: string;
    arch_family?: string;
    mode?: string;
    network_mb_downloaded?: number;
    elapsed_sec?: number;
    template_sha256?: string;
    vocab_sha256?: string;
    files_scanned?: string[];
    checks?: Record<string, { status?: string; metrics?: Record<string, unknown> }>;
  } | null;
}

const XRAY_CHECK_LABELS: Record<string, string> = {
  outliers: "Outlier Channels",
  moe_routers: "MoE Routers",
  quant_corruption: "Quant Corruption",
  norm_gammas: "Norm Gammas",
  effective_rank: "Effective Rank",
  aux_modules: "Aux Modules",
  vram_fit: "VRAM Fit",
  gguf_container: "GGUF Container",
  chat_template: "Chat Template (Jinja)",
  tokenizer_vocab: "Tokenizer & Vocab",
  tensor_layout: "Tensor Layout & Tail",
};

export default function ModelDetail({ routeType }: { routeType?: "model" | "dataset" } = {}) {
  const t = useT();
  const { infohash = "", org = "", repo = "" } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const targetModelId = org && repo ? `${org}/${repo}` : "";
  const routeKey = infohash ? `h:${infohash.toLowerCase()}` : `d:${routeType ?? "any"}:${targetModelId.toLowerCase()}`;

  const [copied, setCopied] = useState<string | null>(null);
  const [tab, setTabState] = useState<DetailTab>(() => detailTabFromHash(location.hash));
  const setTab = (next: DetailTab) => {
    setTabState(next);
    const nextHash = next === "card" ? "" : `#${next}`;
    if (location.hash !== nextHash) {
      navigate({ pathname: location.pathname, search: location.search, hash: nextHash }, { replace: true });
    }
  };
  useEffect(() => {
    setTabState(detailTabFromHash(location.hash));
  }, [location.hash]);
  const [downloadTab, setDownloadTab] = useState<DownloadTab>("cli");
  const [autoSeed, setAutoSeed] = useState(true);
  const [resolved, setResolved] = useState<ParsedModelEvent | null>(() =>
    resolveFromCache(infohash),
  );
  const [modelPatches, setModelPatches] = useState<ParsedWeightPatchEvent[]>([]);
  const [patchesLoading, setPatchesLoading] = useState(false);
  const [previewFile, setPreviewFile] = useState<{ name: string; size: number; sha256?: string } | null>(null);
  const [selectedParquetFile, setSelectedParquetFile] = useState<string | null>(null);
  const [expandedSliceId, setExpandedSliceId] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const shareDialogRef = useRef<HTMLDialogElement | null>(null);
  const shareTitleId = useId();
  const [agentOpen, setAgentOpen] = useState(false);
  const [badgeOpen, setBadgeOpen] = useState(false);
  const badgeDialogRef = useRef<HTMLDialogElement | null>(null);
  const badgeTitleId = useId();
  const [moreOpen, setMoreOpen] = useState(false);
  const [localIndexMap, setLocalIndexMap] = useState<Map<string, LocalIndexEntry>>(() => new Map());
  useEffect(() => {
    let alive = true;
    void loadLocalLeaderboardIndex().then((map) => {
      if (alive && map.size > 0) setLocalIndexMap(map);
    });
    return () => {
      alive = false;
    };
  }, []);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const [claimOpen, setClaimOpen] = useState(false);
  const claimDialogRef = useRef<HTMLDialogElement | null>(null);
  const claimTitleId = useId();
  const [selectedPublisherKey, setSelectedPublisherKey] = useState<string | null>(null);
  const [labClaim, setLabClaim] = useState<UpstreamLabClaimResult | null>(null);
  const [hfCheck, setHfCheck] = useState<
    | { status: "idle" }
    | { status: "checking" }
    | { status: "up-to-date"; sha: string }
    | { status: "archived-elsewhere"; sha: string; revKey: string }
    | { status: "update-available"; sha: string; lastModified?: string }
    | { status: "rescued"; code: number }
    | { status: "error"; messageKey: string; vars?: Record<string, string | number> }
  >({ status: "idle" });
  const previewAnchorRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const sync = (dialog: HTMLDialogElement | null, open: boolean) => {
      if (!dialog) return;
      if (open) {
        if (!dialog.open) dialog.showModal();
      } else if (dialog.open) {
        dialog.close();
      }
    };
    sync(claimDialogRef.current, claimOpen);
    sync(badgeDialogRef.current, badgeOpen);
    sync(shareDialogRef.current, shareOpen);
  }, [claimOpen, badgeOpen, shareOpen]);

  useEffect(() => {
    if (!moreOpen) return;
    const onDown = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMoreOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [moreOpen]);

  useEffect(() => {
    if (typeof HTMLDialogElement === "undefined" || "closedBy" in HTMLDialogElement.prototype) {
      return;
    }
    const dialogs = [claimDialogRef.current, badgeDialogRef.current, shareDialogRef.current].filter(
      (d): d is HTMLDialogElement => Boolean(d),
    );
    const cleanups = dialogs.map((dialog) => {
      const isOutside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      let pressedOutside = false;
      const onDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
      };
      const onUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e) && dialog.open) dialog.close();
        pressedOutside = false;
      };
      dialog.addEventListener("pointerdown", onDown);
      dialog.addEventListener("pointerup", onUp);
      return () => {
        dialog.removeEventListener("pointerdown", onDown);
        dialog.removeEventListener("pointerup", onUp);
      };
    });
    return () => {
      for (const fn of cleanups) fn();
    };
  }, [claimOpen, badgeOpen, shareOpen]);

  useEffect(() => {
    setHfCheck({ status: "idle" });
    setShareOpen(false);
    setAgentOpen(false);
    setClaimOpen(false);
    setSelectedPublisherKey(null);
    setLabClaim(null);
  }, [routeKey]);

  useEffect(() => {
    if (!previewFile || tab !== "files") return;
    const raf = requestAnimationFrame(() => {
      const el = previewAnchorRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.top < 68 || rect.top > window.innerHeight * 0.55) {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [previewFile, tab]);

  const routePinned = Boolean(infohash);
  const catalog = useCatalogIndex();
  const catalogMatch = targetModelId
    ? catalog.byModelId.get(targetModelId.toLowerCase())
    : undefined;
  const effectiveHash = infohash
    ? infohash.toLowerCase()
    : catalogMatch && (!routeType || catalogMatch.type === routeType)
      ? catalogMatch.infoHashHex.toLowerCase()
      : "";

  useEffect(() => {
    setResolved(resolveFromCache(effectiveHash));
  }, [effectiveHash]);

  useEffect(() => {
    setPreviewFile(null);
    setExpandedSliceId(null);
    setTabState(detailTabFromHash(location.hash));
    window.scrollTo({ top: 0, behavior: "instant" });
  }, [routeKey]);

  const hasQueryTarget = Boolean(effectiveHash || targetModelId);
  const tagFilter: Record<string, string[]> | undefined = effectiveHash
    ? { [modelLookupTag(effectiveHash)]: [effectiveHash] }
    : targetModelId
      ? { d: [targetModelId] }
      : undefined;
  const feedOptions = {
    enabled: !resolved && hasQueryTarget,
    tagFilter,
  };

  const { index: healthIndex } = useSwarmHealth();
  const { models, status } = useModelFeed(feedOptions);
  useEffect(() => {
    if (resolved || models.length === 0) return;
    // Never accept unsigned /api/stats.json summaries or mismatched events on ModelDetail
    const signedMatches = models.filter((x) => {
      if (!x.event.sig) return false;
      if (effectiveHash) return matchesModelKey(x, effectiveHash);
      if (targetModelId) {
        return x.modelId.toLowerCase() === targetModelId.toLowerCase();
      }
      return true;
    });
    if (signedMatches.length === 0) return;
    const matching = routeType ? signedMatches.filter((x) => x.type === routeType) : signedMatches;
    const pool = matching.length > 0 ? matching : signedMatches;
    const ranked = rankModelPublishers(pool, {
      isTrusted: (pk) => getSocialRelation(pk).isTrustedAuthority,
      ...(!routePinned ? { seedersOf: (item) => resolveHealth(item, healthIndex).seeders } : {}),
    });
    if (ranked?.primary.model) setResolved(ranked.primary.model);
  }, [models, resolved, routeType, effectiveHash, targetModelId, healthIndex, routePinned]);

  const sg = useSocialGraph();
  const [showHiddenComments, setShowHiddenComments] = useState(false);

  const relayedPublishers = useModelPublishers(
    resolved?.infoHashHex ?? effectiveHash,
    resolved?.modelId ?? targetModelId,
  );

  const labClaimRepoKey = resolved ? `${resolved.type}:${resolved.modelId}` : "";
  useEffect(() => {
    if (!resolved) return;
    let cancelled = false;
    void fetchUpstreamLabClaim(resolved).then((res) => {
      if (!cancelled) setLabClaim(res);
    });
    return () => {
      cancelled = true;
    };
  }, [labClaimRepoKey]);

  const publisherResolution = useMemo(() => {
    const candidates: ParsedModelEvent[] = [];
    const pinned = routePinned;
    if (resolved && (!pinned || matchesModelKey(resolved, effectiveHash))) candidates.push(resolved);
    for (const rp of relayedPublishers) {
      if (pinned && !matchesModelKey(rp, effectiveHash)) continue;
      if (routeType && rp.type !== routeType) continue;
      candidates.push(rp);
    }
    return rankModelPublishers(candidates, {
      labPubkeys: labClaim?.pubkeys ?? [],
      isTrusted: (pk) => getSocialRelation(pk).isTrustedAuthority,
      ...(!pinned ? { seedersOf: (item) => resolveHealth(item, healthIndex).seeders } : {}),
    });
  }, [resolved, relayedPublishers, routeType, labClaim, sg.version, effectiveHash, healthIndex, routePinned]);

  const revisions = useMemo(() => {
    const all: ParsedModelEvent[] = [];
    if (resolved) all.push(resolved);
    for (const rp of relayedPublishers) {
      if (routeType && rp.type !== routeType) continue;
      all.push(rp);
    }
    return buildRevisionHistory(all, {
      labPubkeys: labClaim?.pubkeys ?? [],
      isTrusted: (pk) => getSocialRelation(pk).isTrustedAuthority,
    });
  }, [resolved, relayedPublishers, routeType, labClaim, sg.version]);

  const revParam = useMemo(
    () => new URLSearchParams(location.search).get("rev"),
    [location.search],
  );
  const selectedRevision = useMemo(
    () => findRevision(revisions, revParam),
    [revisions, revParam],
  );

  const selectRevision = (revKey: string | null) => {
    const params = new URLSearchParams(location.search);
    if (!revKey || (revisions[0] && revisions[0].key === revKey)) {
      params.delete("rev");
    } else {
      params.set("rev", revKey.slice(0, 12));
    }
    const qs = params.toString();
    navigate(`${location.pathname}${qs ? `?${qs}` : ""}${location.hash}`, { replace: true });
  };

  const activePublisherEntry = useMemo(() => {
    if (!publisherResolution) return null;
    if (selectedPublisherKey) {
      const hit = publisherResolution.publishers.find(
        (p) => p.model.event.pubkey.toLowerCase() === selectedPublisherKey,
      );
      if (hit) return hit;
    }
    return publisherResolution.primary;
  }, [publisherResolution, selectedPublisherKey]);

  const activeModel = selectedRevision?.model ??
    activePublisherEntry?.model ??
    (isValidOapContentId(effectiveHash) ? null : resolved);

  const publisherRelation = activeModel ? getSocialRelation(activeModel.event.pubkey) : null;
  const followed = Boolean(publisherRelation?.isFollowed);
  const hashesPublished = activeModel
    ? activeModel.files.length > 0 && activeModel.files.every((f) => Boolean(f.sha256))
    : false;
  const trust = activeModel
    ? classifyTrust({
        event: activeModel.event,
        followed,
        followDistance: publisherRelation?.distance,
        overmuted: publisherRelation?.isOvermuted,
        hashesPublished,
      })
    : null;
  void sg.version;

  const { comments } = useComments(activeModel?.event.id ?? "");
  const { statuses } = useSeedingStatus(activeModel?.infoHashHex ?? "");
  const modelLikes = useModelLikes(activeModel);
  const cachedPublisherProfile = useProfile(activeModel?.event.pubkey);

  const lineage = useMemo(() => {
    if (!activeModel) return null;
    return buildModelLineage(activeModel, catalog.byModelId.values());
  }, [activeModel, catalog]);

  const pyFiles = useMemo(
    () => (activeModel ? findPreviewablePythonFiles(activeModel.files) : []),
    [activeModel],
  );

  const manifestSecurity = useMemo(
    () => (activeModel ? inspectManifestSecurity(activeModel.files) : null),
    [activeModel],
  );

  const parquetFiles = useMemo(
    () => (activeModel ? activeModel.files.filter((f) => isParquetFile(f.name) && f.size > 0) : []),
    [activeModel],
  );

  const [fileFilter, setFileFilter] = useState("");
  const [filesShownCount, setFilesShownCount] = useState(100);

  useEffect(() => {
    setSelectedParquetFile(null);
    setFileFilter("");
    setFilesShownCount(100);
  }, [routeKey]);

  const neventStr = useMemo(() => {
    if (!activeModel) return "";
    try {
      return nip19.neventEncode({
        id: activeModel.event.id,
        author: activeModel.event.pubkey,
        relays: [
          "wss://relay.nostrface.co",
          "wss://relay2.nostrface.co",
          "wss://relay3.nostrface.co",
        ],
      });
    } catch {
      return activeModel.event.id;
    }
  }, [activeModel]);

  const variantSiblings = useMemo(() => {
    if (!lineage || lineage.totalNodes < 2) return [];
    const seen = new Set<string>();
    const all = [...lineage.base, ...lineage.derivatives, ...lineage.quants];
    return all.filter((n) => {
      const k = n.model.infoHashHex.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }, [lineage]);

  const [lightning, setLightning] = useState<PublisherLightning | null>(null);
  useEffect(() => {
    if (!activeModel) return;
    let cancelled = false;
    fetchPublisherLightning(activeModel.event.pubkey).then((l) => {
      if (!cancelled) setLightning(l);
    });
    return () => {
      cancelled = true;
    };
  }, [activeModel]);
  const zap = useZap(activeModel?.event, lightning?.lud16);
  const xap = useXap(activeModel?.event.pubkey, activeModel?.event.id);

  // Optional async weight-xray forensic sidecar report (hidden silently if unscanned)
  const [xrayReport, setXrayReport] = useState<WeightXrayReport | null>(null);
  const [xrayOpen, setXrayOpen] = useState(false);
  const xrayDialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    setXrayReport(null);
    setXrayOpen(false);
    if (!activeModel || activeModel.type !== "model") return;
    if (typeof window !== "undefined" && window.location.hostname.toLowerCase().endsWith(".onion")) {
      return;
    }
    const hash = activeModel.infoHashHex.toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(hash)) return;
    let cancelled = false;
    fetch(`/api/archive/xray/${hash}`, { signal: AbortSignal.timeout(5000) })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { ok?: boolean; xray?: WeightXrayReport } | null) => {
        const checks = data?.xray?.summary?.checks;
        if (!cancelled && data?.ok && data.xray && checks && Object.keys(checks).length > 0) {
          setXrayReport(data.xray);
        }
      })
      .catch(() => {
        /* non-fatal: model simply not X-Ray scanned yet */
      });
    return () => {
      cancelled = true;
    };
  }, [activeModel?.infoHashHex, activeModel?.type]);

  useEffect(() => {
    const el = xrayDialogRef.current;
    if (!el) return;
    if (xrayOpen) {
      if (!el.open && typeof el.showModal === "function") el.showModal();
    } else if (el.open) {
      el.close();
    }
  }, [xrayOpen]);

  const [commentText, setCommentText] = useState("");
  const [posting, setPosting] = useState(false);
  const [postMsg, setPostMsg] = useState<UiNotice>(null);
  const submitComment = async () => {
    if (!activeModel || !commentText.trim()) return;
    setPosting(true);
    setPostMsg(null);
    try {
      const res = await postComment({
        rootEventId: activeModel.event.id,
        modelAddress: activeModel.modelId,
        publisherPubkey: activeModel.event.pubkey,
        content: commentText.trim(),
      });
      setPostMsg(
        res.accepted
          ? { key: "detail.comment.published" }
          : { key: "detail.comment.partial" },
      );
      setCommentText("");
    } catch (err) {
      setPostMsg({ text: err instanceof Error ? err.message : String(err) });
    } finally {
      setPosting(false);
    }
  };

  const [seedingMsg, setSeedingMsg] = useState<UiNotice>(null);
  const [scrapingSwarm, setScrapingSwarm] = useState(false);
  const [swarmRefreshMsg, setSwarmRefreshMsg] = useState<string | null>(null);
  const [liveSwarm, setLiveSwarm] = useState<{
    infoHashHex: string;
    seeders: number;
    leechers: number;
    trackers: string[];
    scrapedAt: number;
  } | null>(null);

  const refreshSwarm = async () => {
    if (!activeModel || scrapingSwarm) return;
    setScrapingSwarm(true);
    setSwarmRefreshMsg(null);
    try {
      const res = await fetch("/api/archive/scrape", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          infoHashHex: activeModel.infoHashHex,
          infoHashV2Hex: activeModel.infoHashV2,
          modelId: activeModel.modelId,
          trackers: activeModel.trackers,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        seeders?: number;
        leechers?: number;
        trackers?: string[];
        scrapedAt?: number;
        published?: boolean;
      };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      const trackers = Array.isArray(data.trackers) ? data.trackers : [];
      if (trackers.length > 0) {
        setLiveSwarm({
          infoHashHex: activeModel.infoHashHex.toLowerCase(),
          seeders: Number(data.seeders || 0),
          leechers: Number(data.leechers || 0),
          trackers,
          scrapedAt: Number(data.scrapedAt || Math.floor(Date.now() / 1000)),
        });
        setSwarmRefreshMsg(
          `${data.seeders ?? 0} seeders · ${data.leechers ?? 0} leechers (${trackers.length} tracker${trackers.length === 1 ? "" : "s"})`,
        );
      } else {
        setSwarmRefreshMsg("No trackers answered within timeout.");
      }
    } catch (err) {
      setSwarmRefreshMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setScrapingSwarm(false);
    }
  };

  useEffect(() => {
    if (!activeModel || activeModel.type !== "model") {
      setModelPatches([]);
      return;
    }
    let active = true;
    setPatchesLoading(true);
    fetchAllPatches(loadRelays())
      .then((all) => {
        if (!active) return;
        setModelPatches(filterPatchesForModel(all, activeModel.modelId, activeModel.infoHashHex));
      })
      .catch(() => {
        if (active) setModelPatches([]);
      })
      .finally(() => {
        if (active) setPatchesLoading(false);
      });
    return () => {
      active = false;
    };
  }, [activeModel?.modelId, activeModel?.infoHashHex, activeModel?.type]);

  const seedThis = async () => {
    if (!activeModel) return;
    setSeedingMsg(null);
    try {
      const res = await publishSeedingStatus({
        infoHashHex: activeModel.infoHashHex,
        modelId: activeModel.modelId,
        note: "I'm seeding this",
      });
      setSeedingMsg(
        res.accepted
          ? { key: "detail.seed.published" }
          : { key: "detail.seed.partial" },
      );
    } catch (err) {
      setSeedingMsg({ text: err instanceof Error ? err.message : String(err) });
    }
  };

  const [actionMsg, setActionMsg] = useState<UiNotice>(null);
  const report = async (reportType: string) => {
    if (!activeModel) return;
    setActionMsg(null);
    try {
      const res = await publishReport({
        reportType,
        eventId: activeModel.event.id,
        targetPubkey: activeModel.event.pubkey,
        infoHashHex: activeModel.infoHashHex,
      });
      setActionMsg(
        res.accepted
          ? { key: "detail.report.published", vars: { type: reportType } }
          : { key: "detail.report.partial" },
      );
    } catch (err) {
      setActionMsg({ text: err instanceof Error ? err.message : String(err) });
    }
  };
  const mutePublisher = () => {
    if (!activeModel) return;
    const pk = activeModel.event.pubkey;
    const nowMuted = toggleLocalMute(pk);
    setActionMsg(nowMuted ? { key: "detail.mute.muted" } : { key: "detail.mute.unmuted" });
  };
  const followPublisher = () => {
    if (!activeModel) return;
    toggleLocalFollow(activeModel.event.pubkey);
  };

  const copy = async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
      setTimeout(() => setCopied((cur) => (cur === label ? null : cur)), 1500);
    } catch {
      /* clipboard denied */
    }
  };

  const pageName =
    activeModel?.title || activeModel?.modelId || targetModelId || infohash || "NostrFace";
  usePageTitle(t("detail.metaTitle", { name: pageName }));

  if (!activeModel) {
    if (targetModelId && status !== "connecting" && status !== "error") {
      return (
        <main className="mx-auto max-w-[1440px] px-4 sm:px-6 py-10">
          <ArchivePendingCard modelId={targetModelId} routeType={routeType} />
        </main>
      );
    }
    return (
      <main className="mx-auto max-w-[1440px] px-4 sm:px-6 py-10 space-y-4">
        <Panel className="p-8 text-center font-mono text-xs text-ink-dim">
          {status === "connecting"
            ? t("detail.loading.querying", { target: targetModelId || infohash })
            : status === "error"
              ? t("detail.loading.noRelay")
              : t("detail.loading.notFound", { target: targetModelId || infohash })}
        </Panel>
        <Link to="/discover" className="font-mono text-xs text-primary hover:underline inline-block">
          {t("detail.loading.back")}
        </Link>
      </main>
    );
  }

  const m = activeModel;
  const upstreamClaimRepo = upstreamHfRepoOf(m);
  const magnet = magnetFor(m);
  const shaCount = m.files.filter((f) => f.sha256).length;
  const baseHealth = resolveHealth(m, healthIndex);
  const health =
    liveSwarm && liveSwarm.infoHashHex === m.infoHashHex.toLowerCase() &&
    (baseHealth.source === "none" || (baseHealth.scrapedAt ?? 0) < liveSwarm.scrapedAt)
      ? {
          ...baseHealth,
          source: "claimed" as const,
          health: classifyHealth(liveSwarm.seeders),
          seeders: liveSwarm.seeders,
          leechers: liveSwarm.leechers,
          scrapedAt: liveSwarm.scrapedAt,
          trackers: liveSwarm.trackers,
        }
      : baseHealth;
  const slices = partitionModelSlices(m.files);
  const sliceCoverage = computeSliceCoverage(slices, health.seeders, statuses);
  const webSeedList = displayWebSeedsFor(m);
  const flatSeeds = webSeedList.filter((w) => w.flat);
  const bep19Seeds = webSeedList.filter((w) => !w.flat);
  const downloadCmd = downloadCommandFor(m, autoSeed);
  const httpsOnlyCmd = `${downloadCommandFor(m, false)} --no-p2p`;
  const upstreamRevUrl =
    m.upstream && m.revision && /huggingface\.co\//.test(m.upstream)
      ? `${m.upstream.replace(/\/+$/, "")}/tree/${m.revision}`
      : null;
  const publisherNpub = toNpub(m.event.pubkey);
  const explicitPublisherName =
    lightning?.displayName || lightning?.name || cachedPublisherProfile?.name || null;
  const publisherName = explicitPublisherName || coolName(m.event.pubkey);
  const publisherPicture = lightning?.picture || cachedPublisherProfile?.picture || null;
  const [orgPart, namePart] = m.modelId.includes("/")
    ? m.modelId.split("/", 2)
    : ["", m.modelId];

  const isMagnetArchive = m.modelId.toLowerCase().startsWith("magnet/");
  const hasUpstreamUrl = Boolean(m.upstream && /^https?:\/\//.test(m.upstream));
  const isBitTorrentNative = isMagnetArchive || !hasUpstreamUrl;
  const localEval = m.type === "model" ? matchLocalIndexScore(m.modelId, localIndexMap, m.quantization) : null;
  const minRig = minHardwareTierFor(m, localEval);
  const hasCanonicalSlug = Boolean(orgPart && namePart && !orgPart.includes(" ") && !namePart.includes(" "));
  const hasHfRepoId = Boolean(
    !isBitTorrentNative &&
      hasCanonicalSlug &&
      /^https?:\/\/(?:huggingface\.co|hf\.co)\//i.test(m.upstream ?? ""),
  );
  const supportsSlices =
    Boolean(m.infoHashV2) ||
    m.files.some((f) => f.name.includes("/.pad/") || f.name.startsWith(".pad/"));
  const activeTab: DetailTab =
    tab === "parquet" && parquetFiles.length === 0
      ? "files"
      : tab === "slices" && !supportsSlices
        ? "files"
        : tab === "patches" && m.type !== "model"
          ? "files"
          : tab;
  const canonicalUrl = hasCanonicalSlug
    ? `https://nostrface.co/${m.type === "dataset" ? "datasets/" : ""}${orgPart}/${namePart}`
    : `https://nostrface.co/model/${m.infoHashHex.toLowerCase()}`;
  const badgePath = hasHfRepoId
    ? `/badge/${m.type === "dataset" ? "datasets" : "models"}/${encodeURIComponent(orgPart)}/${encodeURIComponent(namePart)}.svg`
    : `/badge/${encodeURIComponent(m.infoHashHex.toLowerCase())}.svg`;
  const badgeFullUrl = `https://nostrface.co${badgePath}`;
  const isNostrFaceHost =
    typeof window !== "undefined" &&
    (window.location.hostname === "nostrface.co" ||
      window.location.hostname.endsWith(".nostrface.co"));
  const badgeFallbackSvg = (() => {
    const rightText =
      health.seeders > 0
        ? `archived · ${health.seeders} ${health.seeders === 1 ? "seeder" : "seeders"}`
        : hashesPublished
          ? "archived · sha-256"
          : "archived";
    const rightColor = health.seeders >= 3 ? "#087a3e" : health.seeders >= 1 ? "#9a5b00" : "#096d90";
    const lw = 76;
    const rw = Math.max(84, rightText.length * 6.5 + 16);
    const tw = lw + rw;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${tw}" height="20" role="img" aria-label="NostrFace: ${rightText}"><linearGradient id="s" x2="0" y2="100%"><stop offset="0" stop-color="#fff" stop-opacity=".08"/><stop offset="1" stop-opacity=".12"/></linearGradient><clipPath id="r"><rect width="${tw}" height="20" rx="3" fill="#fff"/></clipPath><g clip-path="url(#r)"><rect width="${lw}" height="20" fill="#111915"/><rect x="${lw}" width="${rw}" height="20" fill="${rightColor}"/><rect width="${tw}" height="20" fill="url(#s)"/></g><g fill="#fff" text-anchor="middle" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="11"><text x="${lw / 2}" y="14" fill="#39ff88" font-weight="700">NostrFace</text><text x="${lw + rw / 2}" y="14">${rightText}</text></g></svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  })();
  const badgePreviewSrc = isOnionBrowser()
    ? badgeFallbackSvg
    : isNostrFaceHost
      ? badgePath
      : badgeFullUrl;
  const badgeMarkdown = `[![Archived on NostrFace](${badgeFullUrl})](${canonicalUrl})`;
  const badgeHtml = `<a href="${canonicalUrl}"><img src="${badgeFullUrl}" alt="Archived on NostrFace" height="20" /></a>`;

  const checkHfUpstream = async () => {
    if (!hasHfRepoId || isOnionBrowser()) return;
    setHfCheck({ status: "checking" });
    try {
      const prefix = m.type === "dataset" ? "datasets" : "models";
      const res = await fetch(
        `https://huggingface.co/api/${prefix}/${encodeURIComponent(orgPart)}/${encodeURIComponent(namePart)}`,
        { headers: { Accept: "application/json" } },
      );
      if (res.status === 404 || res.status === 401 || res.status === 403) {
        setHfCheck({ status: "rescued", code: res.status });
        return;
      }
      if (!res.ok) {
        setHfCheck({ status: "error", messageKey: "detail.hf.http", vars: { status: res.status } });
        return;
      }
      const data = (await res.json()) as { sha?: string; lastModified?: string };
      const latestSha = typeof data.sha === "string" ? data.sha.trim() : "";
      if (!latestSha) {
        setHfCheck({ status: "error", messageKey: "detail.hf.shaUnavailable" });
        return;
      }
      const latestLower = latestSha.toLowerCase();
      const matchesRevision = (rev?: string | null) => {
        const clean = rev?.trim().toLowerCase();
        return Boolean(clean && clean !== "main" && clean !== "master" && latestLower.startsWith(clean.slice(0, 12)));
      };
      if (matchesRevision(m.revision)) {
        setHfCheck({ status: "up-to-date", sha: latestSha });
      } else {
        const archivedMatch = revisions.find(
          (rev) => rev.hasPinnedRevision && matchesRevision(rev.model.revision),
        );
        if (archivedMatch) {
          setHfCheck({ status: "archived-elsewhere", sha: latestSha, revKey: archivedMatch.key });
        } else {
          setHfCheck({ status: "update-available", sha: latestSha, lastModified: data.lastModified });
        }
      }
    } catch {
      setHfCheck({ status: "error", messageKey: "detail.hf.unreachable" });
    }
  };

  const openPythonAudit = () => {
    if (pyFiles.length === 0) return;
    setPreviewFile(pyFiles[0]);
    setTab("files");
  };

  return (
    <main className="mx-auto max-w-[1440px] px-4 sm:px-6 py-6 space-y-5">
      {/* Header Panel */}
      <Panel className="p-5 sm:p-6 space-y-4">
        <div className="flex items-center justify-between gap-3 flex-wrap font-mono text-[11px] text-ink-faint">
          <nav aria-label={t("detail.breadcrumb.aria")} className="flex items-center gap-1.5 flex-wrap">
            <Link to="/discover" className="hover:text-primary">
              {t("detail.breadcrumb.discover")}
            </Link>
            <span>/</span>
            <Link to={`/search?type=${m.type}`} className="hover:text-primary">
              {m.type === "dataset" ? t("detail.breadcrumb.datasets") : t("detail.breadcrumb.models")}
            </Link>
            {orgPart && (
              <>
                <span>/</span>
                <Link
                  to={`/search?q=${encodeURIComponent(isMagnetArchive ? "magnet/" : orgPart)}`}
                  className="hover:text-primary"
                >
                  {orgPart}
                </Link>
              </>
            )}
            <span>/</span>
            <span className="text-ink-dim">{namePart}</span>
          </nav>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => setShareOpen((v) => !v)}
              className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider transition-colors cursor-pointer ${
                shareOpen
                  ? "border-primary bg-primary-tint text-primary"
                  : "border-edge-strong bg-panel-subtle text-ink-dim hover:border-primary hover:text-primary"
              }`}
              title={t("detail.share.title")}
            >
              <Share2 className="w-3 h-3" aria-hidden="true" />
              {t("detail.share.button")}
            </button>

            <div className="relative" ref={moreMenuRef}>
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={moreOpen}
                onClick={() => setMoreOpen((v) => !v)}
                className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider transition-colors cursor-pointer ${
                  moreOpen || badgeOpen
                    ? "border-primary bg-primary-tint text-primary"
                    : "border-edge-strong bg-panel-subtle text-ink-dim hover:border-primary hover:text-primary"
                }`}
                title={t("detail.more.title")}
              >
                <MoreHorizontal className="w-3 h-3" aria-hidden="true" />
                {t("detail.more.button")}
              </button>

              {moreOpen && (
                <div
                  role="menu"
                  aria-label={t("detail.more.title")}
                  className="absolute right-0 top-[calc(100%+4px)] z-40 min-w-[210px] rounded border border-edge-strong bg-panel/98 backdrop-blur-md shadow-xl p-1 space-y-0.5 font-mono text-[11px]"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setBadgeOpen((v) => !v);
                      setMoreOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-ink hover:bg-panel-elevated cursor-pointer"
                  >
                    <Award className="w-3.5 h-3.5 text-primary shrink-0" aria-hidden="true" />
                    <span>{t("detail.badge.button")}</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      copy("pub", publisherNpub);
                      setMoreOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-ink hover:bg-panel-elevated cursor-pointer"
                    title={t("detail.publisher.copyNpubTitle", { npub: publisherNpub })}
                  >
                    {copied === "pub" ? (
                      <Check className="w-3.5 h-3.5 text-ok shrink-0" aria-hidden="true" />
                    ) : (
                      <Copy className="w-3.5 h-3.5 text-ink-dim shrink-0" aria-hidden="true" />
                    )}
                    <span>{copied === "pub" ? t("detail.copied") : t("detail.more.copyNpub")}</span>
                  </button>

                  {hasHfRepoId && !isOnionBrowser() && (
                    <button
                      type="button"
                      role="menuitem"
                      disabled={hfCheck.status === "checking"}
                      onClick={() => {
                        setMoreOpen(false);
                        void checkHfUpstream();
                      }}
                      className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-ink hover:bg-panel-elevated disabled:opacity-50 cursor-pointer"
                      title={t("detail.hf.checkTitle")}
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 text-info shrink-0 ${hfCheck.status === "checking" ? "animate-spin" : ""}`}
                        aria-hidden="true"
                      />
                      <span>{hfCheck.status === "checking" ? t("detail.hf.checking") : t("detail.hf.check")}</span>
                    </button>
                  )}

                  {!activePublisherEntry?.labVerified && upstreamClaimRepo && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setClaimOpen(true);
                        setMoreOpen(false);
                      }}
                      className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-ink hover:bg-panel-elevated cursor-pointer"
                      title={t("detail.claim.titleFor", { repo: orgPart || upstreamClaimRepo })}
                    >
                      <ShieldCheck className="w-3.5 h-3.5 text-primary shrink-0" aria-hidden="true" />
                      <span className="truncate">
                        {orgPart ? t("detail.claim.asOrg", { org: orgPart }) : t("detail.claim.model")}
                      </span>
                    </button>
                  )}

                  <div className="border-t border-edge/80 mt-1 pt-1">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setTab("reports");
                        setMoreOpen(false);
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded px-2.5 py-1 text-[10px] text-ink-faint hover:bg-panel-elevated hover:text-ink cursor-pointer"
                    >
                      <span>{t("detail.header.kindEvent", { kind: m.event.kind, id: truncHex(m.event.id, 6, 4) })}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Title + concise status + likes */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2.5 flex-wrap min-w-0">
              <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-ink">
                {m.title}
              </h1>
              <TypeBadge type={m.type} />
              {!trust?.signatureValid ? (
                <Badge tone="danger">
                  <ShieldAlert className="w-3 h-3" aria-hidden="true" />
                  {t("detail.badge.sigInvalid")}
                </Badge>
              ) : publisherRelation?.isOvermuted ? (
                <Badge tone="danger">
                  <ShieldAlert className="w-3 h-3" aria-hidden="true" />
                  {t("detail.badge.overmuted")}
                </Badge>
              ) : !hashesPublished ? (
                <Badge tone="unverified">
                  <ShieldAlert className="w-3 h-3" aria-hidden="true" />
                  {t("detail.badge.noSha")}
                </Badge>
              ) : (
                <Badge tone="verified">
                  <ShieldCheck className="w-3 h-3" aria-hidden="true" />
                  {t("detail.badge.sigValid")}
                </Badge>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0 font-mono">
              <button
                type="button"
                disabled={modelLikes.busy}
                aria-pressed={modelLikes.liked}
                data-liked={modelLikes.liked ? "true" : "false"}
                onClick={() => void modelLikes.toggleLike()}
                className={`ow-like-btn inline-flex items-center gap-1.5 rounded border px-3 py-1.5 text-xs font-semibold tracking-wide cursor-pointer tabular-nums ${
                  modelLikes.liked
                    ? "border-primary bg-primary-tint text-primary shadow-xs"
                    : "border-edge-strong bg-panel-subtle text-ink hover:border-primary hover:text-primary"
                }`}
                title={
                  modelLikes.error
                    ? modelLikes.error
                    : modelLikes.followedLikers > 0
                      ? `${modelLikes.liked ? t("detail.like.unlikeTitle") : t("detail.like.title")} · ${t("detail.like.followedHint", { count: modelLikes.followedLikers })}`
                      : modelLikes.liked
                        ? t("detail.like.unlikeTitle")
                        : t("detail.like.title")
                }
              >
                <span className="ow-like-heart-wrap w-3.5 h-3.5" aria-hidden="true">
                  <Heart className="w-3.5 h-3.5" />
                  <Heart className="ow-like-heart-fill w-3.5 h-3.5 fill-current" />
                </span>
                {modelLikes.nativeCount > 0 ? (
                  <span key={modelLikes.nativeCount} className="ow-like-count">
                    {formatCompactCount(modelLikes.nativeCount)}
                  </span>
                ) : (
                  <span>{t("detail.like.button")}</span>
                )}
              </button>

              {modelLikes.hfLikes > 0 && (
                <span
                  className="inline-flex items-center gap-1.5 rounded border border-edge bg-panel-subtle/70 px-2.5 py-1.5 text-xs font-medium text-ink-dim tabular-nums"
                  title={t("detail.like.hfTitle", { count: modelLikes.hfLikes.toLocaleString() })}
                >
                  <Heart className="w-3 h-3 text-ink-faint" aria-hidden="true" />
                  <span>HF {formatCompactCount(modelLikes.hfLikes)}</span>
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap font-mono text-xs">
            <span className="text-ink-faint">{t("detail.publisher.label")}</span>
            <Link
              to={`/p/${publisherNpub}`}
              className="inline-flex items-center gap-1.5 font-sans text-xs font-semibold text-ink hover:text-primary transition-colors"
              title={`${publisherName} (${publisherNpub})`}
            >
              <UserAvatar
                pubkey={m.event.pubkey}
                picture={publisherPicture}
                name={publisherName}
                size={20}
              />
              <span className={explicitPublisherName ? "" : "italic opacity-80 font-medium"}>
                {publisherName}
              </span>
              {publisherRelation && <SocialDistanceBadge relation={publisherRelation} size={15} />}
            </Link>
            {activePublisherEntry?.labVerified ? (
              <Badge
                tone="verified"
                className="border-primary/60 bg-primary-tint text-primary font-semibold"
              >
                <ShieldCheck className="w-3 h-3" aria-hidden="true" />
                {t("detail.publisher.officialLab")}
              </Badge>
            ) : lightning?.nip05Verified && lightning.nip05Display ? (
              <Link
                to={`/p/${publisherNpub}`}
                className="inline-flex items-center gap-1 text-[11px] text-ok hover:underline"
              >
                <Check className="w-3 h-3" aria-hidden="true" />
                <span>{lightning.nip05Display}</span>
              </Link>
            ) : null}
            {publisherResolution && publisherResolution.coSigners.length > 0 && (
              <span
                className="inline-flex items-center gap-1 rounded border border-ok/35 bg-ok-tint/60 px-1.5 py-0.5 text-[10px] font-semibold text-ok"
                title={t("detail.publisher.coSignedTitle")}
              >
                <Check className="w-3 h-3" aria-hidden="true" />
                {t("detail.publisher.coSigned", { count: publisherResolution.coSigners.length })}
              </span>
            )}
            <button
              type="button"
              onClick={followPublisher}
              className="inline-flex items-center gap-1 rounded border border-edge-strong bg-panel-subtle px-2 py-0.5 text-[11px] text-ink-dim hover:border-primary hover:text-primary transition-colors cursor-pointer"
              title={
                publisherRelation?.isLocalFollow
                  ? t("detail.follow.removeTitle")
                  : t("detail.follow.addTitle")
              }
            >
              {publisherRelation?.isLocalFollow || publisherRelation?.isGraphFollow ? (
                <UserCheck className="w-3 h-3 text-ok" aria-hidden="true" />
              ) : (
                <UserPlus className="w-3 h-3" aria-hidden="true" />
              )}
              {publisherRelation?.isLocalFollow
                ? t("detail.follow.following")
                : publisherRelation?.isGraphFollow
                  ? t("detail.follow.followingNostr")
                  : t("detail.follow.follow")}
            </button>
          </div>

          {/* Multi-Publisher / Co-Signer Switcher */}
          {publisherResolution && publisherResolution.publishers.length > 1 && (
            <div className="flex items-center gap-1.5 flex-wrap pt-1 font-mono text-[11px]">
              <span className="text-[10px] uppercase tracking-widest text-ink-faint mr-0.5">
                {t("detail.publishers.label", { count: publisherResolution.publishers.length })}
              </span>
              {publisherResolution.publishers.map((entry) => {
                const pk = entry.model.event.pubkey.toLowerCase();
                const isActive = entry.model.event.id === m.event.id;
                const label = coolName(pk);
                const tierLabel = entry.labVerified
                  ? t("detail.tier.official")
                  : entry.wotTrusted
                    ? t("detail.tier.trusted")
                    : t("detail.tier.selfClaimed");
                return (
                  <button
                    key={entry.model.event.id}
                    type="button"
                    onClick={() => setSelectedPublisherKey(pk)}
                    className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-[10px] transition-colors cursor-pointer ${
                      isActive
                        ? "border-primary bg-primary-tint text-primary font-semibold"
                        : "border-edge bg-panel-subtle text-ink-dim hover:border-primary hover:text-ink"
                    }`}
                    title={t("detail.publishers.viewTitle", {
                      npub: toNpub(pk),
                      tier: tierLabel,
                      suffix: entry.sameInfoHash ? t("detail.publishers.coSignerSuffix") : "",
                    })}
                  >
                    <span>{label}</span>
                    <span className="opacity-70">· {tierLabel}</span>
                    {entry.sameInfoHash && !isActive && (
                      <span className="text-ok">{t("detail.publishers.sameHash")}</span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Clean Key-Specs & Source Bar */}
        <div className="flex items-center justify-between gap-3 flex-wrap pt-2 border-t border-edge/70">
          <div className="flex items-center gap-x-2.5 gap-y-1 flex-wrap font-mono text-xs text-ink-dim tabular-nums">
            {m.totalSize > 0 && (
              <span className="font-semibold text-ink">{humanSize(m.totalSize)}</span>
            )}
            {m.params && (
              <>
                <span className="text-edge-strong">·</span>
                <span className="font-semibold text-ink">{m.params}</span>
              </>
            )}
            {m.formats.length > 0 && (
              <>
                <span className="text-edge-strong">·</span>
                <span className="uppercase">{m.formats.slice(0, 2).join(" / ")}</span>
              </>
            )}
            {m.quantization && (
              <>
                <span className="text-edge-strong">·</span>
                <span className="font-semibold text-primary">{m.quantization}</span>
              </>
            )}
            {m.license && (
              <>
                <span className="text-edge-strong">·</span>
                <span>{m.license}</span>
              </>
            )}
            {minRig && (
              <>
                <span className="text-edge-strong">·</span>
                <Link
                  to={`/search?type=model&hw=${minRig.id}&sort=liked`}
                  className="inline-flex items-center gap-1 rounded border border-info/35 bg-info-tint/70 px-1.5 py-0.5 text-[10px] font-semibold text-info hover:border-info transition-colors"
                  title={t("browse.hw.minRigTitle", { rig: t(minRig.labelKey) })}
                >
                  <Cpu className="w-2.5 h-2.5" aria-hidden="true" />
                  <span>{t("detail.chip.fits", { rig: t(minRig.shortKey) })}</span>
                </Link>
              </>
            )}
            {localEval && (
              <>
                <span className="text-edge-strong">·</span>
                <Link
                  to="/spaces"
                  className="inline-flex items-center gap-1 rounded border border-primary/40 bg-primary-tint/70 px-1.5 py-0.5 text-[10px] font-semibold text-primary hover:border-primary transition-colors"
                  title={formatLocalIndexTooltip(localEval)}
                >
                  <span>Local Index {localEval.localIndex}</span>
                </Link>
              </>
            )}
            {xrayReport && (
              <>
                <span className="text-edge-strong">·</span>
                <button
                  type="button"
                  onClick={() => setXrayOpen(true)}
                  className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold transition-colors cursor-pointer ${
                    xrayReport.status === "healthy"
                      ? "border-ok/45 bg-ok-tint/70 text-ok hover:border-ok"
                      : xrayReport.status === "warning"
                        ? "border-warn/50 bg-warn-tint/70 text-warn hover:border-warn"
                        : "border-danger/50 bg-danger-tint/70 text-danger hover:border-danger"
                  }`}
                  title="Inspect Weight X-Ray 7-check forensic tensor report"
                >
                  <Activity className="w-2.5 h-2.5" aria-hidden="true" />
                  <span>
                    {xrayReport.status === "healthy"
                      ? "X-Ray: Healthy"
                      : xrayReport.status === "warning"
                        ? `X-Ray: Warning${(xrayReport.summary?.flags?.length ?? 0) > 0 ? ` (${xrayReport.summary!.flags!.length})` : ""}`
                        : `X-Ray: Critical${(xrayReport.summary?.flags?.length ?? 0) > 0 ? ` (${xrayReport.summary!.flags!.length})` : ""}`}
                  </span>
                </button>
              </>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {isBitTorrentNative ? (
              <span
                className="inline-flex items-center gap-1 rounded border border-info/45 bg-info-tint px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-info"
                title={t("detail.chip.btNativeTitle")}
              >
                <Magnet className="w-2.5 h-2.5" aria-hidden="true" />
                {t("detail.chip.btNative")}
              </span>
            ) : (
              <a
                href={m.upstream}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded border border-edge-strong bg-panel-subtle px-2 py-0.5 font-mono text-[10px] font-medium text-ink-dim hover:border-primary hover:text-primary transition-colors"
              >
                {t("detail.chip.upstream")}
                <ExternalLink className="w-2.5 h-2.5" aria-hidden="true" />
              </a>
            )}
            {lineage && (lineage.totalNodes >= 2 || lineage.externalBaseModel) && (
              <button
                type="button"
                onClick={() => setTab("lineage")}
                className="inline-flex items-center gap-1 rounded border border-primary/40 bg-primary-tint px-2 py-0.5 font-mono text-[10px] font-medium text-primary hover:border-primary transition-colors cursor-pointer"
                title={t("detail.chip.lineageTitle")}
              >
                <GitBranch className="w-2.5 h-2.5" aria-hidden="true" />
                {t("detail.chip.lineage", { count: lineage.totalMatched })}
              </button>
            )}
            {parquetFiles.length > 0 && (
              <button
                type="button"
                onClick={() => setTab("parquet")}
                className="inline-flex items-center gap-1 rounded border border-primary/45 bg-primary-tint px-2 py-0.5 font-mono text-[10px] font-semibold text-primary hover:bg-primary hover:text-on-primary transition-colors cursor-pointer"
                title={`Browse ${parquetFiles.length} Parquet shard${parquetFiles.length === 1 ? "" : "s"} inline via HTTP Range (zero full download)`}
              >
                <Table2 className="w-2.5 h-2.5" aria-hidden="true" />
                <span>
                  Preview Parquet{parquetFiles.length > 1 ? ` (${parquetFiles.length})` : ""}
                </span>
              </button>
            )}
            {manifestSecurity && manifestSecurity.pickleFiles.length > 0 && (
              <button
                type="button"
                onClick={() => setTab("files")}
                className="inline-flex items-center gap-1 rounded border border-danger/55 bg-danger-tint px-2 py-0.5 font-mono text-[10px] font-semibold text-danger hover:bg-danger hover:text-on-primary transition-colors cursor-pointer"
                title={`Legacy pickle weights detected (${manifestSecurity.pickleFiles.slice(0, 4).join(", ")}${manifestSecurity.pickleFiles.length > 4 ? "…" : ""}). Pickle files can execute arbitrary Python code on load — prefer .safetensors / .gguf or pass weights_only=True.`}
              >
                <ShieldAlert className="w-2.5 h-2.5" aria-hidden="true" />
                <span>Pickle Risk ({manifestSecurity.pickleFiles.length})</span>
              </button>
            )}
            {pyFiles.length > 0 && (
              <button
                type="button"
                onClick={openPythonAudit}
                className="inline-flex items-center gap-1 rounded border border-warn/50 bg-warn-tint px-2 py-0.5 font-mono text-[10px] font-semibold text-warn hover:bg-warn hover:text-on-primary transition-colors cursor-pointer"
                title={t("detail.audit.pyTitle")}
              >
                <ShieldAlert className="w-2.5 h-2.5" aria-hidden="true" />
                {tCount("detail.audit.py", pyFiles.length)}
              </button>
            )}
          </div>
        </div>

        {/* Immutable Revisions Switcher (when 2+ distinct revisions are archived) */}
        {revisions.length > 1 && (
          <div className="flex items-center gap-1.5 flex-wrap font-mono text-[10px]">
            <span className="uppercase tracking-widest text-ink-faint mr-1">
              {t("detail.revisions.label", { count: revisions.length })}
            </span>
            {revisions.slice(0, 8).map((rev) => {
              const isActive = rev.model.infoHashHex.toLowerCase() === m.infoHashHex.toLowerCase();
              return (
                <button
                  key={rev.key}
                  type="button"
                  onClick={() => selectRevision(rev.key)}
                  className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 transition-colors cursor-pointer ${
                    isActive
                      ? "border-primary bg-primary-tint text-primary font-semibold"
                      : "border-edge bg-panel-subtle text-ink-dim hover:border-primary/50 hover:text-ink"
                  }`}
                  title={`${rev.key} · ${relativeTime(rev.firstSeenAt)}`}
                >
                  <span>{rev.shortLabel}</span>
                  {rev.isLatest && (
                    <span className="text-[9px] uppercase text-ok">{t("detail.revisions.latest")}</span>
                  )}
                  {rev.isGenesis && (
                    <span className="text-[9px] uppercase text-info">{t("detail.revisions.genesis")}</span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        {/* Upstream HF Update Check Result */}
        {hfCheck.status !== "idle" && hfCheck.status !== "checking" && (
          <div
            className={`rounded border px-3 py-2 flex items-center justify-between gap-3 flex-wrap font-mono text-xs ${
              hfCheck.status === "up-to-date" || hfCheck.status === "archived-elsewhere"
                ? "border-ok/40 bg-ok-tint/50 text-ok"
                : hfCheck.status === "rescued"
                  ? "border-primary/45 bg-primary-tint/50 text-primary"
                  : hfCheck.status === "update-available"
                    ? "border-warn/45 bg-warn-tint/50 text-warn"
                    : "border-edge-strong bg-panel-subtle text-ink-dim"
            }`}
          >
            <span>
              {hfCheck.status === "up-to-date" &&
                fill(t("detail.hf.upToDate"), {
                  sha: <code>{hfCheck.sha.slice(0, 12)}</code>,
                })}
              {hfCheck.status === "archived-elsewhere" &&
                fill(t("detail.hf.archivedElsewhere"), {
                  sha: <code>{hfCheck.sha.slice(0, 12)}</code>,
                })}
              {hfCheck.status === "rescued" && t("detail.hf.rescued", { code: hfCheck.code })}
              {hfCheck.status === "update-available" &&
                fill(t("detail.hf.newer"), {
                  sha: <code>{hfCheck.sha.slice(0, 12)}</code>,
                  versus: m.revision
                    ? t("detail.hf.versus", { rev: m.revision.slice(0, 12) })
                    : "",
                })}
              {hfCheck.status === "error" && t(hfCheck.messageKey, hfCheck.vars)}
            </span>
            {hfCheck.status === "archived-elsewhere" && (
              <button
                type="button"
                onClick={() => {
                  selectRevision(hfCheck.revKey);
                  setHfCheck({ status: "up-to-date", sha: hfCheck.sha });
                }}
                className="inline-flex items-center gap-1 rounded bg-ok px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-on-primary hover:opacity-90 shrink-0 cursor-pointer"
              >
                {t("detail.hf.switchToLatest")}
              </button>
            )}
            {hfCheck.status === "update-available" && (
              <Link
                to={`/archive?repo=${encodeURIComponent(m.modelId)}&type=${m.type}`}
                className="inline-flex items-center gap-1 rounded bg-primary px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-on-primary hover:bg-primary-hover shrink-0"
              >
                {t("detail.hf.archiveLatest")}
              </Link>
            )}
          </div>
        )}

        {/* Format & Family Variant Switcher (surfaced from lineage graph) */}
        {variantSiblings.length >= 2 && (
          <div className="pt-2 border-t border-edge/70 flex items-center gap-1.5 flex-wrap font-mono text-[11px]">
            <span className="text-[10px] uppercase tracking-widest text-ink-faint mr-1">
              {t("detail.variants.label", { count: variantSiblings.length })}
            </span>
            {variantSiblings.slice(0, 8).map((node) => {
              const nm = node.model;
              const shortLabel = nm.modelId.includes("/")
                ? nm.modelId.split("/")[1]
                : nm.title;
              const tagHint =
                node.role === "base"
                  ? nm.formats[0] ?? t("detail.tree.role.base")
                  : nm.quantization ?? nm.formats[0] ?? t(`detail.tree.role.${node.role}`);
              const dest = nm.modelId.includes("/")
                ? `/${nm.type === "dataset" ? "datasets/" : ""}${nm.modelId}`
                : `/model/${nm.infoHashHex}`;
              if (node.isCurrent) {
                return (
                  <span
                    key={nm.infoHashHex}
                    className="inline-flex items-center gap-1 rounded border border-primary bg-primary-tint px-2 py-0.5 text-primary font-semibold"
                  >
                    <span className="truncate max-w-[180px]">{shortLabel}</span>
                    <span className="text-[9px] uppercase opacity-80">· {tagHint}</span>
                  </span>
                );
              }
              return (
                <Link
                  key={nm.infoHashHex}
                  to={dest}
                  className="inline-flex items-center gap-1 rounded border border-edge bg-panel-subtle px-2 py-0.5 text-ink-dim hover:border-primary hover:text-primary transition-colors"
                  title={`${nm.modelId} (${humanSize(nm.totalSize)})`}
                >
                  <span className="truncate max-w-[180px]">{shortLabel}</span>
                  <span className="text-[9px] uppercase text-ink-faint">· {tagHint}</span>
                </Link>
              );
            })}
            {variantSiblings.length > 8 && (
              <button
                type="button"
                onClick={() => setTab("lineage")}
                className="text-[10px] text-primary hover:underline cursor-pointer px-1"
              >
                {t("detail.variants.more", { count: variantSiblings.length - 8 })}
              </button>
            )}
          </div>
        )}
      </Panel>

      {/* Primary 12-Col Layout: Left (8 cols) Compact Download & Use + Model Card/Tabs · Right (4 cols) Swarm Health & Torrent Sidebar */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-8 min-w-0 space-y-4">
          {/* Compact Download & Use Card (CLI Pull | BitTorrent | WebSeeds | IPFS) */}
          {(() => {
            const activeDownloadTab: DownloadTab =
              downloadTab === "ipfs" && m.ipfsCids.length === 0 ? "cli" : downloadTab;
            const downloadOptions: { value: DownloadTab; label: string }[] = [
              { value: "cli", label: t("detail.download.cli") },
              { value: "bittorrent", label: t("detail.download.bittorrent") },
              {
                value: "webseeds",
                label:
                  webSeedList.length > 0
                    ? t("detail.download.webseedsCount", { count: webSeedList.length })
                    : t("detail.download.webseeds"),
              },
              ...(m.ipfsCids.length > 0
                ? [
                    {
                      value: "ipfs" as const,
                      label:
                        m.ipfsCids.length > 1
                          ? t("detail.download.ipfsCount", { count: m.ipfsCids.length })
                          : t("detail.download.ipfs"),
                    },
                  ]
                : []),
            ];
            return (
          <Panel className="p-4 space-y-3">
            <div className="flex items-center justify-between gap-2.5 flex-wrap">
              <div className="flex items-center gap-2">
                <Terminal className="w-4 h-4 text-primary" aria-hidden="true" />
                <h2 className="font-display text-base font-bold tracking-tight text-ink">
                  {t("detail.download.heading")}
                </h2>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <Segmented<DownloadTab>
                  ariaLabel={t("detail.download.methodAria")}
                  value={activeDownloadTab}
                  onChange={setDownloadTab}
                  options={downloadOptions}
                />
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => setAgentOpen(true)}
                  title={t("detail.agent.buttonTitle")}
                >
                  <Bot className="w-3.5 h-3.5" aria-hidden="true" />
                  {m.type === "dataset" ? t("detail.agent.buttonDataset") : t("detail.agent.button")}
                </Button>
              </div>
            </div>

            {activeDownloadTab === "cli" && (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 rounded border border-edge-strong bg-panel-subtle px-3 py-2">
                  <div className="flex items-center min-w-0 flex-1 overflow-x-auto font-mono text-xs text-ink">
                    <span className="text-primary select-none mr-2 shrink-0">$</span>
                    <code className="whitespace-nowrap">{downloadCmd}</code>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <label
                      className="hidden sm:inline-flex items-center gap-1.5 font-mono text-[11px] text-ink-dim hover:text-ink cursor-pointer select-none"
                      title={t("detail.download.seedTitle")}
                    >
                      <input
                        type="checkbox"
                        checked={autoSeed}
                        onChange={(e) => setAutoSeed(e.target.checked)}
                        className="h-3.5 w-3.5 rounded border-edge-strong accent-primary cursor-pointer"
                      />
                      <span>--seed</span>
                    </label>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => copy("cli-cmd", downloadCmd)}
                      aria-label={t("detail.download.copyCommandAria", { command: downloadCmd })}
                    >
                      {copied === "cli-cmd" ? (
                        <Check className="w-3.5 h-3.5 text-ok" aria-hidden="true" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      {copied === "cli-cmd" ? t("detail.copied") : t("detail.copy")}
                    </Button>
                  </div>
                </div>

                {isRunnableModel(m) && <CopyCommand command={runCommandFor(m)} />}

                <div className="flex items-center justify-between gap-2 flex-wrap pt-0.5 font-mono text-[11px] text-ink-faint">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span>
                      {fill(t("detail.download.needNf"), {
                        cli: <code className="text-ink-dim">nf</code>,
                      })}
                    </span>
                    <Link to="/cli" className="text-primary hover:underline font-semibold">
                      {t("detail.download.installCli")}
                    </Link>
                    <span className="text-edge-strong">·</span>
                    <Link to="/guides/quickstart" className="hover:text-primary hover:underline">
                      {t("detail.download.quickstart")}
                    </Link>
                    <span className="text-edge-strong">·</span>
                    <Link
                      to="/guides/beginners"
                      className="text-info hover:text-primary hover:underline font-medium"
                    >
                      {t("detail.download.desktopGuide")}
                    </Link>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <Button variant="secondary" size="sm" onClick={seedThis}>
                      <Upload className="w-3 h-3" aria-hidden="true" />
                      {t("detail.download.imSeeding")}
                    </Button>
                    {lightning?.lud16 && (
                      <ZapButton
                        size="sm"
                        target={m.event}
                        lud16={lightning.lud16}
                        endpoint={zap.endpoint}
                        tally={zap.tally}
                        onZapped={zap.refreshTally}
                      />
                    )}
                    {xap.address && (
                      <XapButton
                        size="sm"
                        recipientPubkey={m.event.pubkey}
                        noteId={m.event.id}
                        address={xap.address}
                        tally={xap.tally}
                        onXapped={xap.refreshTally}
                        recipientLabel={lightning?.displayName || lightning?.name || undefined}
                      />
                    )}
                  </div>
                </div>
              </div>
            )}

        {activeDownloadTab === "bittorrent" && (
          <div className="space-y-3">
            <div className="rounded border border-edge-strong bg-panel-subtle overflow-hidden">
              <div className="flex items-center justify-between gap-3 flex-wrap px-4 py-2.5 border-b border-edge bg-panel/60">
                <span className="font-mono text-xs text-ink-dim">
                  {m.infoHashV2 ? t("detail.download.magnetHybrid") : t("detail.download.magnetV1")}
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => copy("magnet", magnet)}
                >
                  {copied === "magnet" ? (
                    <Check className="w-3.5 h-3.5 text-ok" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  {copied === "magnet" ? t("detail.copied") : t("detail.download.copyUri")}
                </Button>
              </div>
              <div className="px-4 py-3 font-mono text-xs text-ink-dim break-all max-h-24 overflow-y-auto">
                {magnet}
              </div>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <a
                href={magnet}
                className="ow-btn-primary inline-flex items-center gap-1.5 rounded bg-primary px-4 py-2 font-mono text-xs font-semibold uppercase tracking-wider text-on-primary hover:bg-primary-hover ow-glow"
              >
                <Magnet className="w-3.5 h-3.5" aria-hidden="true" />
                {t("detail.download.openMagnet")}
              </a>
              <Button variant="secondary" onClick={seedThis}>
                <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                {t("detail.download.announceSeeding")}
              </Button>
              {lightning?.lud16 && (
                <ZapButton
                  target={m.event}
                  lud16={lightning.lud16}
                  endpoint={zap.endpoint}
                  tally={zap.tally}
                  onZapped={zap.refreshTally}
                />
              )}
              {xap.address && (
                <XapButton
                  recipientPubkey={m.event.pubkey}
                  noteId={m.event.id}
                  address={xap.address}
                  tally={xap.tally}
                  onXapped={xap.refreshTally}
                  recipientLabel={lightning?.displayName || lightning?.name || undefined}
                />
              )}
            </div>
          </div>
        )}

        {activeDownloadTab === "webseeds" && (
          <div className="space-y-3">
            <div className="rounded border border-edge-strong bg-panel-subtle overflow-hidden">
              <div className="flex items-center justify-between gap-3 flex-wrap px-4 py-2.5 border-b border-edge bg-panel/60">
                <span className="font-mono text-xs text-ink-dim">
                  {t("detail.download.httpsOnly")}
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => copy("https-cmd", httpsOnlyCmd)}
                >
                  {copied === "https-cmd" ? (
                    <Check className="w-3.5 h-3.5 text-ok" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  {copied === "https-cmd" ? t("detail.copied") : t("detail.copy")}
                </Button>
              </div>
              <div className="px-4 py-3.5 font-mono text-xs sm:text-sm text-ink overflow-x-auto">
                <span className="text-primary select-none mr-2">$</span>
                <code className="whitespace-nowrap">{httpsOnlyCmd}</code>
              </div>
            </div>

            {webSeedList.length === 0 ? (
              <p className="font-mono text-xs text-ink-faint">
                {t("detail.download.noWebseeds")}
              </p>
            ) : (
              <div className="space-y-1.5">
                {webSeedList.map((w) => (
                  <div
                    key={w.url}
                    className="flex items-center justify-between gap-2 rounded border border-edge bg-panel-subtle px-3 py-2 font-mono text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Badge tone={w.flat ? "info" : "verified"}>
                        {w.flat ? t("detail.download.flatHf") : t("detail.download.bep19")}
                      </Badge>
                      <span className="truncate text-ink-dim" title={w.url}>
                        {w.url}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => copy(`ws:${w.url}`, w.url)}
                      className="text-ink-faint hover:text-primary shrink-0 cursor-pointer"
                      aria-label={t("detail.download.copyWebseedAria", { url: w.url })}
                    >
                      {copied === `ws:${w.url}` ? (
                        <Check className="w-3.5 h-3.5 text-ok" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {activeDownloadTab === "ipfs" && m.ipfsCids.length > 0 && (
          <div className="space-y-3">
            <div className="rounded border border-edge-strong bg-panel-subtle overflow-hidden">
              <div className="flex items-center justify-between gap-3 flex-wrap px-4 py-2.5 border-b border-edge bg-panel/60">
                <span className="font-mono text-xs text-ink-dim">
                  {t("detail.download.ipfsKubo")}
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => copy("ipfs-cmd", `ipfs get ${m.ipfsCids[0]}`)}
                >
                  {copied === "ipfs-cmd" ? (
                    <Check className="w-3.5 h-3.5 text-ok" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  {copied === "ipfs-cmd" ? t("detail.copied") : t("detail.copy")}
                </Button>
              </div>
              <div className="px-4 py-3.5 font-mono text-xs sm:text-sm text-ink overflow-x-auto">
                <span className="text-primary select-none mr-2">$</span>
                <code className="whitespace-nowrap">ipfs get {m.ipfsCids[0]}</code>
              </div>
            </div>

            <div className="space-y-1.5">
              {m.ipfsCids.map((cid) => {
                const gateways = ipfsGatewayUrls(cid, undefined, DEFAULT_IPFS_GATEWAYS);
                return (
                  <div
                    key={cid}
                    className="rounded border border-edge bg-panel-subtle px-3 py-2 font-mono text-xs space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <Badge tone="wot">{t("detail.download.ipfs")}</Badge>
                        <span className="truncate text-ink-dim" title={`ipfs://${cid}`}>
                          ipfs://{cid}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => copy(`ipfs:${cid}`, cid)}
                        className="text-ink-faint hover:text-primary shrink-0 cursor-pointer"
                        aria-label={t("detail.download.copyIpfsAria", { cid })}
                      >
                        {copied === `ipfs:${cid}` ? (
                          <Check className="w-3.5 h-3.5 text-ok" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                    {!isOnionBrowser() && (
                      <div className="flex items-center gap-2 flex-wrap text-[11px]">
                        <span className="text-ink-faint">{t("detail.download.publicGateways")}</span>
                        {gateways.map((gwUrl) => {
                          const host = gwUrl.replace(/^https?:\/\//, "").split("/")[0];
                          return (
                            <a
                              key={gwUrl}
                              href={gwUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 rounded border border-edge-strong bg-panel px-2 py-0.5 text-ink-dim hover:border-primary hover:text-primary transition-colors"
                            >
                              {host}
                              <ExternalLink className="w-2.5 h-2.5" aria-hidden="true" />
                            </a>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
              <p className="font-mono text-[11px] text-ink-faint">
                {fill(t("detail.download.ipfsFallback"), {
                  cli: <code className="text-ink-dim">nf pull</code>,
                })}
              </p>
            </div>
          </div>
        )}

        {seedingMsg && (
          <div className="font-mono text-[11px] text-ok">{noticeText(seedingMsg, t)}</div>
        )}
          </Panel>
            );
          })()}

          {/* Left main tabs panel: Model Card | Files | Comments | Seeding | Reports & Event */}
          <Panel className="min-w-0 overflow-hidden">
        <div className="px-4 sm:px-5 pt-2">
          <Tabs<DetailTab>
            ariaLabel={t("detail.tabs.aria")}
            value={activeTab}
            onChange={setTab}
            options={[
              { value: "card", label: t("detail.tabs.card") },
              ...(parquetFiles.length > 0
                ? [
                    {
                      value: "parquet" as const,
                      label:
                        parquetFiles.length > 1
                          ? `Dataset Preview (${parquetFiles.length})`
                          : "Dataset Preview",
                    },
                  ]
                : []),
              { value: "files", label: tCount("detail.files", m.files.length) },
              {
                value: "lineage",
                label:
                  lineage && lineage.totalMatched > 1
                    ? t("detail.tabs.lineageCount", { count: lineage.totalMatched })
                    : t("detail.tabs.lineage"),
              },
              ...(supportsSlices
                ? [{ value: "slices" as const, label: t("detail.tabs.slices", { count: slices.length }) }]
                : []),
              ...(m.type === "model"
                ? [
                    {
                      value: "patches" as const,
                      label:
                        modelPatches.length > 0
                          ? `QR Patches (${modelPatches.length})`
                          : "QR Patches",
                    },
                  ]
                : []),
              { value: "comments", label: tCount("detail.tabs.comments", comments.length) },
              { value: "seeding", label: tCount("detail.tabs.seeding", statuses.length) },
              { value: "reports", label: t("detail.tabs.reports") },
            ]}
          />
        </div>

        <div className="p-4 sm:p-5">
          {activeTab === "card" && (
            <div role="tabpanel">
              <ModelCardViewer
                model={m}
                catalog={catalog}
                onSelectFile={(f) => {
                  setPreviewFile(f);
                  setTab("files");
                }}
              />
            </div>
          )}

          {activeTab === "parquet" && parquetFiles.length > 0 && (
            <div role="tabpanel">
              <Suspense
                fallback={
                  <div className="py-6">
                    <LoadingLine text="Loading client-side Parquet engine…" />
                  </div>
                }
              >
                <ParquetViewer
                  model={m}
                  files={parquetFiles}
                  selectedFileName={selectedParquetFile}
                  onSelectFileName={setSelectedParquetFile}
                />
              </Suspense>
            </div>
          )}

          {activeTab === "lineage" && lineage && (
            <div role="tabpanel">
              <ModelLineageGraph lineage={lineage} healthIndex={healthIndex} />
            </div>
          )}

          {activeTab === "files" && (
            <div role="tabpanel" className="space-y-4">
              {previewFile && (
                <div ref={previewAnchorRef} className="scroll-mt-20">
                  <CodeFileViewer
                    model={m}
                    file={previewFile}
                    onClose={() => setPreviewFile(null)}
                    onSelectFile={setPreviewFile}
                  />
                </div>
              )}
              {m.files.length === 0 ? (
                <p className="font-mono text-xs text-ink-dim">{t("detail.files.empty")}</p>
              ) : (() => {
                const needle = fileFilter.trim().toLowerCase();
                const filteredFiles = needle
                  ? m.files.filter((f) => f.name.toLowerCase().includes(needle))
                  : m.files;
                const visibleFiles = filteredFiles.slice(0, filesShownCount);
                const remainingCount = filteredFiles.length - visibleFiles.length;
                return (
                <div className="space-y-3">
                  {m.files.length > 25 && (
                    <div className="flex items-center justify-between gap-3 flex-wrap">
                      <MonoInput
                        value={fileFilter}
                        onChange={(e) => {
                          setFileFilter(e.target.value);
                          setFilesShownCount(100);
                        }}
                        placeholder={`Filter ${m.files.length.toLocaleString()} files by path…`}
                        aria-label="Filter files by path"
                        className="max-w-sm text-xs"
                      />
                      <span className="font-mono text-[11px] text-ink-faint tabular-nums">
                        {visibleFiles.length.toLocaleString()} / {filteredFiles.length.toLocaleString()}
                      </span>
                    </div>
                  )}
                  <div tabIndex={0} role="region" aria-label={t("detail.files.regionAria")} className="table-wrapper">
                    <table className="w-full text-left border-collapse min-w-[600px]">
                      <thead>
                        <tr className="border-b border-edge font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                          <th scope="col" className="py-2 pr-3">{t("detail.files.path")}</th>
                          <th scope="col" className="py-2 px-3 text-right">{t("detail.files.size")}</th>
                          <th scope="col" className="py-2 px-3">{t("detail.files.sha")}</th>
                          <th scope="col" className="py-2 pl-3 text-right">{t("detail.files.status")}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-edge/70 font-mono text-xs">
                        {visibleFiles.map((f) => {
                        const isParquet = isParquetFile(f.name) && f.size > 0;
                        const canPreview = isPreviewableFile(f.name, f.size);
                        const isOpen = previewFile?.name === f.name;
                        const directUrl =
                          !canPreview && !isOnionBrowser()
                            ? resolvePreviewUrl(m, f.name)
                            : null;
                        return (
                          <tr key={f.name} className="hover:bg-panel-elevated/50">
                            <th scope="row" className="py-2.5 pr-3 font-normal text-ink break-all">
                              {isParquet ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedParquetFile(f.name);
                                    setTab("parquet");
                                  }}
                                  className="text-left hover:text-primary hover:underline cursor-pointer"
                                >
                                  {f.name}
                                </button>
                              ) : canPreview ? (
                                <button
                                  type="button"
                                  onClick={() => setPreviewFile(isOpen ? null : f)}
                                  className="text-left hover:text-primary hover:underline cursor-pointer"
                                >
                                  {f.name}
                                </button>
                              ) : (
                                f.name
                              )}
                            </th>
                            <td className="py-2.5 px-3 text-right text-ink-dim whitespace-nowrap tabular-nums">
                              {humanSize(f.size)}
                            </td>
                            <td className="py-2.5 px-3 text-ink-dim whitespace-nowrap">
                              {f.sha256 ? (
                                <span className="inline-flex items-center gap-1.5">
                                  <span title={f.sha256}>{truncHex(f.sha256, 10, 8)}</span>
                                  <button
                                    type="button"
                                    onClick={() => copy(`sha:${f.name}`, f.sha256!)}
                                    className="text-ink-faint hover:text-primary cursor-pointer"
                                    aria-label={t("detail.files.copyShaAria", { name: f.name })}
                                  >
                                    {copied === `sha:${f.name}` ? (
                                      <Check className="w-3 h-3 text-ok" />
                                    ) : (
                                      <Copy className="w-3 h-3" />
                                    )}
                                  </button>
                                </span>
                              ) : (
                                <span className="text-ink-faint">{t("detail.files.notPublished")}</span>
                              )}
                            </td>
                            <td className="py-2.5 pl-3 text-right whitespace-nowrap">
                              <span className="inline-flex items-center gap-1.5 justify-end">
                                {isParquet && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setSelectedParquetFile(f.name);
                                      setTab("parquet");
                                    }}
                                    className="inline-flex items-center gap-1 rounded border border-primary/45 bg-primary-tint px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-primary hover:bg-primary hover:text-on-primary transition-colors cursor-pointer"
                                  >
                                    <Table2 className="w-2.5 h-2.5" aria-hidden="true" />
                                    {t("detail.files.preview")}
                                  </button>
                                )}
                                {!isParquet && canPreview && (
                                  <button
                                    type="button"
                                    onClick={() => setPreviewFile(isOpen ? null : f)}
                                    className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider transition-colors cursor-pointer ${
                                      isOpen
                                        ? "border-primary bg-primary-tint text-primary"
                                        : "border-edge-strong bg-panel-subtle text-ink-dim hover:border-primary hover:text-primary"
                                    }`}
                                  >
                                    {isOpen ? t("detail.files.close") : t("detail.files.preview")}
                                  </button>
                                )}
                                {directUrl && (
                                  <a
                                    href={`${directUrl}?download=true`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    title={t("detail.files.getTitle")}
                                    className="inline-flex items-center gap-1 rounded border border-edge-strong bg-panel-subtle px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-ink-dim hover:border-primary hover:text-primary transition-colors"
                                  >
                                    <Download className="w-2.5 h-2.5" aria-hidden="true" />
                                    {t("detail.files.get")}
                                  </a>
                                )}
                                {f.sha256 ? (
                                  <Badge tone="verified">{t("detail.files.shaBadge")}</Badge>
                                ) : (
                                  <Badge tone="unverified">{t("detail.files.noHash")}</Badge>
                                )}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                      </tbody>
                    </table>
                  </div>
                  {remainingCount > 0 && (
                    <div className="flex items-center gap-2 flex-wrap">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => setFilesShownCount((c) => c + 100)}
                      >
                        Show {Math.min(100, remainingCount)} more ({visibleFiles.length.toLocaleString()} / {filteredFiles.length.toLocaleString()})
                      </Button>
                      {filteredFiles.length <= 600 && remainingCount > 100 && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setFilesShownCount(filteredFiles.length)}
                        >
                          Show all {filteredFiles.length.toLocaleString()}
                        </Button>
                      )}
                    </div>
                  )}
                </div>
                );
              })()}
              <p className="font-mono text-[11px] text-ink-faint">
                {fill(t("detail.files.digestNote", { shaCount, total: m.files.length }), {
                  pull: <code className="text-ink-dim">nf pull</code>,
                  verify: <code className="text-ink-dim">nf verify</code>,
                })}
              </p>
            </div>
          )}

          {activeTab === "slices" && supportsSlices && (
            <div role="tabpanel" className="space-y-4">
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <h2 className="font-display text-base font-bold text-ink">
                    {t("detail.slices.heading")}
                  </h2>
                  <Badge
                    tone={
                      sliceCoverage.coveragePct === 100
                        ? "verified"
                        : sliceCoverage.coveredSlices > 0
                          ? "claimed"
                          : "danger"
                    }
                  >
                    {t("detail.slices.coveredPct", { pct: sliceCoverage.coveragePct })}
                  </Badge>
                </div>
                <p className="font-mono text-xs text-ink-dim">
                  {t("detail.slices.summary", {
                    covered: tCount("detail.slices.piece", sliceCoverage.coveredSlices, {
                      total: sliceCoverage.totalSlices,
                    }),
                    pct: sliceCoverage.coveragePct,
                    full: tCount("detail.slices.full", sliceCoverage.fullNodes),
                    partial: tCount("detail.slices.partialNode", sliceCoverage.partialNodes),
                    min: sliceCoverage.minReplication,
                  })}
                </p>
              </div>

              {sliceCoverage.slices.length === 0 ? (
                <p className="font-mono text-xs text-ink-faint">
                  {t("detail.slices.empty")}
                </p>
              ) : (
                <>
                  {/* Visual slice coverage bar */}
                  <div
                    className="grid gap-1.5"
                    style={{
                      gridTemplateColumns: `repeat(${Math.min(sliceCoverage.slices.length, 24)}, minmax(0, 1fr))`,
                    }}
                    role="group"
                    aria-label={t("detail.slices.barsAria")}
                  >
                    {sliceCoverage.slices.map((row) => {
                      const active = expandedSliceId === row.slice.id;
                      const tone =
                        row.totalSeeders >= 3
                          ? "border-ok/70 bg-ok/25 hover:bg-ok/35"
                          : row.totalSeeders >= 1
                            ? "border-warn/70 bg-warn-tint hover:bg-warn/30"
                            : "border-danger/60 bg-danger-tint/40 hover:bg-danger-tint/70";
                      return (
                        <button
                          key={row.slice.id}
                          type="button"
                          onClick={() => setExpandedSliceId(active ? null : row.slice.id)}
                          title={t("detail.slices.barTitle", {
                            id: row.slice.id,
                            files: row.slice.files.length,
                            size: humanSize(row.slice.totalSize),
                            seeders: row.totalSeeders,
                          })}
                          className={`h-2.5 rounded-sm border transition-all cursor-pointer ${tone} ${
                            active ? "ring-1 ring-primary scale-y-125" : ""
                          }`}
                          aria-label={t("detail.slices.barAria", {
                            id: row.slice.id,
                            seeders: row.totalSeeders,
                          })}
                        />
                      );
                    })}
                  </div>

                  {/* Slice table */}
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-edge font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                          <th scope="col" className="py-2 pr-2 sm:pr-3">{t("detail.slices.colSlice")}</th>
                          <th scope="col" className="hidden sm:table-cell py-2 px-3">{t("detail.slices.colFiles")}</th>
                          <th scope="col" className="py-2 px-2 sm:px-3">{t("detail.slices.colSize")}</th>
                          <th scope="col" className="py-2 px-2 sm:px-3">{t("detail.slices.colSeeders")}</th>
                          <th scope="col" className="py-2 pl-2 sm:pl-3 text-right">{t("detail.slices.colSeed")}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-edge/70 font-mono text-xs">
                        {sliceCoverage.slices.map((row) => {
                          const expanded = expandedSliceId === row.slice.id;
                          const sliceCmd = sliceCommandFor(m, row.slice.id, true);
                          const seederTone =
                            row.totalSeeders >= 3
                              ? "text-ok"
                              : row.totalSeeders >= 1
                                ? "text-warn"
                                : "text-ink-faint";
                          return (
                            <Fragment key={row.slice.id}>
                              <tr
                                className={`hover:bg-panel-elevated/50 ${expanded ? "bg-panel-elevated/40" : ""}`}
                              >
                                <th scope="row" className="py-2.5 pr-2 sm:pr-3 font-semibold text-ink whitespace-nowrap">
                                  <button
                                    type="button"
                                    onClick={() => setExpandedSliceId(expanded ? null : row.slice.id)}
                                    className="inline-flex items-center gap-1.5 hover:text-primary cursor-pointer"
                                  >
                                    <span className="text-ink-faint text-[10px]">{expanded ? "▾" : "▸"}</span>
                                    {row.slice.id}
                                  </button>
                                </th>
                                <td className="hidden sm:table-cell py-2.5 px-3 text-ink-dim tabular-nums whitespace-nowrap">
                                  {tCount("detail.slices.fileCount", row.slice.files.length)}
                                </td>
                                <td className="py-2.5 px-2 sm:px-3 text-ink-dim tabular-nums whitespace-nowrap">
                                  {humanSize(row.slice.totalSize)}
                                </td>
                                <td className={`py-2.5 px-2 sm:px-3 tabular-nums whitespace-nowrap ${seederTone}`}>
                                  {tCount("detail.slices.seederCount", row.totalSeeders)}
                                  {row.partialSeeders > 0 && (
                                    <span className="text-ink-faint ml-1">
                                      {t("detail.slices.partialSuffix", { count: row.partialSeeders })}
                                    </span>
                                  )}
                                </td>
                                <td className="py-2.5 pl-2 sm:pl-3 text-right whitespace-nowrap">
                                  <button
                                    type="button"
                                    onClick={() => copy(`slice:${row.slice.id}`, sliceCmd)}
                                    title={sliceCmd}
                                    className="inline-flex items-center gap-1 rounded border border-edge-strong bg-panel-subtle px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-ink-dim hover:border-primary hover:text-primary transition-colors cursor-pointer"
                                  >
                                    {copied === `slice:${row.slice.id}` ? (
                                      <>
                                        <Check className="w-3 h-3 text-ok" aria-hidden="true" />
                                        <span className="hidden sm:inline">{t("detail.copied")}</span>
                                      </>
                                    ) : (
                                      <>
                                        <Copy className="w-3 h-3" aria-hidden="true" />
                                        <span className="hidden sm:inline">{t("detail.slices.copyCli")}</span>
                                        <span className="sm:hidden">{t("detail.copy")}</span>
                                      </>
                                    )}
                                  </button>
                                </td>
                              </tr>
                              {expanded && (
                                <tr className="bg-panel-subtle/70">
                                  <td colSpan={5} className="px-3 sm:px-4 py-2.5 space-y-2">
                                    <div className="text-[10px] uppercase tracking-widest text-ink-faint">
                                      {tCount("detail.slices.inSlice", row.slice.files.length, { id: row.slice.id })}
                                    </div>
                                    <div className="flex items-center justify-between gap-2 rounded border border-edge bg-panel px-2.5 py-1.5">
                                      <code className="text-[11px] text-primary break-all min-w-0">
                                        {sliceCmd}
                                      </code>
                                      <button
                                        type="button"
                                        onClick={() => copy(`slice:${row.slice.id}`, sliceCmd)}
                                        className="shrink-0 inline-flex items-center gap-1 rounded border border-edge-strong bg-panel-subtle px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-ink-dim hover:border-primary hover:text-primary transition-colors cursor-pointer"
                                      >
                                        {copied === `slice:${row.slice.id}` ? (
                                          <>
                                            <Check className="w-3 h-3 text-ok" aria-hidden="true" />
                                            {t("detail.copied")}
                                          </>
                                        ) : (
                                          <>
                                            <Copy className="w-3 h-3" aria-hidden="true" />
                                            {t("detail.copy")}
                                          </>
                                        )}
                                      </button>
                                    </div>
                                    <ul className="space-y-1 pt-0.5">
                                      {row.slice.files.map((f) => (
                                        <li
                                          key={f.name}
                                          className="flex items-center justify-between gap-3 text-[11px]"
                                        >
                                          <span className="text-ink-dim break-all min-w-0">{f.name}</span>
                                          <span className="text-ink-faint tabular-nums shrink-0">
                                            {humanSize(f.size)}
                                          </span>
                                        </li>
                                      ))}
                                    </ul>
                                  </td>
                                </tr>
                              )}
                            </Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {/* Help seed callout */}
                  <div className="rounded border border-edge bg-panel-subtle p-3.5 space-y-2">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="font-mono text-[11px] text-ink-dim">
                        {t("detail.slices.help")}
                      </span>
                      <span className="font-mono text-[10px] text-ink-faint">
                        {fill(t("detail.slices.coordinator"), {
                          cmd: <code className="text-ink-dim">nf seed-status --slice</code>,
                        })}
                      </span>
                    </div>
                    <CopyCommand command={downloadCommandFor(m, true)} />
                  </div>
                </>
              )}
            </div>
          )}

          {activeTab === "patches" && m.type === "model" && (
            <div role="tabpanel" className="space-y-4">
              <div className="flex items-center justify-between gap-3 flex-wrap rounded border border-edge bg-panel-subtle px-3.5 py-3">
                <div className="space-y-0.5">
                  <div className="font-mono text-xs font-semibold text-ink flex items-center gap-1.5">
                    <QrCode className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                    <span>Signed Weight Patches &amp; QR Micro-Adapters (kind:2006)</span>
                  </div>
                  <p className="font-mono text-[11px] text-ink-dim">
                    Compact rank-1 Q4 deltas, steering vectors &amp; micro-LoRAs stored inline on Nostr relays.
                  </p>
                </div>
                <Link
                  to={`/patches?base=${encodeURIComponent(m.modelId)}&x=${encodeURIComponent(m.infoHashHex)}`}
                  className="ow-btn-primary inline-flex items-center gap-1.5 rounded bg-primary px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-on-primary hover:bg-primary-hover shrink-0"
                >
                  <Upload className="w-3 h-3" aria-hidden="true" />
                  Publish / Scan QR Patch
                </Link>
              </div>
              {patchesLoading ? (
                <p className="font-mono text-xs text-ink-faint">Loading kind:2006 weight patches…</p>
              ) : modelPatches.length === 0 ? (
                <p className="font-mono text-xs text-ink-dim">
                  No signed weight patches linked to {m.modelId} yet. Upload a Version-40 QR image or
                  .safetensors micro-adapter to attach one directly on Nostr.
                </p>
              ) : (
                <div className="space-y-3">
                  {modelPatches
                    .filter((p) => !shouldHideAuthor(p.pubkey))
                    .map((p) => (
                      <PatchCard key={p.id} patch={p} compactBase />
                    ))}
                </div>
              )}
            </div>
          )}

          {activeTab === "comments" && (
            <div role="tabpanel" className="space-y-4">
              <div className="flex flex-col sm:flex-row gap-2">
                <textarea
                  value={commentText}
                  onChange={(e) => setCommentText(e.target.value)}
                  placeholder={t("detail.comments.placeholder")}
                  rows={2}
                  className="flex-1 rounded border border-edge-strong bg-panel-subtle px-3 py-2 font-mono text-xs text-ink placeholder:text-ink-faint focus:outline-none focus:border-primary resize-y"
                />
                <Button onClick={submitComment} disabled={posting || !commentText.trim()}>
                  {posting ? t("detail.comments.posting") : t("detail.comments.post")}
                </Button>
              </div>
              {postMsg && <p className="font-mono text-xs text-ok">{noticeText(postMsg, t)}</p>}
              {comments.length === 0 ? (
                <p className="font-mono text-xs text-ink-dim">{t("detail.comments.empty")}</p>
              ) : (() => {
                const visibleComments = comments.filter((c) => !shouldHideAuthor(c.event.pubkey));
                const hiddenCount = comments.length - visibleComments.length;
                const shown = showHiddenComments ? comments : visibleComments;
                return (
                  <div className="space-y-3">
                    {hiddenCount > 0 && (
                      <div className="flex items-center justify-between gap-2 rounded border border-edge bg-panel-subtle px-3 py-2 font-mono text-[11px] text-ink-dim">
                        <span>
                          {tCount("detail.comments.hidden", hiddenCount)}
                        </span>
                        <button
                          type="button"
                          onClick={() => setShowHiddenComments((v) => !v)}
                          className="text-primary hover:underline cursor-pointer"
                        >
                          {showHiddenComments ? t("detail.comments.hide") : t("detail.comments.show")}
                        </button>
                      </div>
                    )}
                    {shown.length === 0 ? (
                      <p className="font-mono text-xs text-ink-dim">
                        {t("detail.comments.allFiltered")}
                      </p>
                    ) : (
                      <ul className="space-y-3">
                        {shown.map((c) => {
                          const cRel = getSocialRelation(c.event.pubkey);
                          return (
                            <li
                              key={c.event.id}
                              className="rounded border border-edge bg-panel-subtle p-3.5 space-y-1.5"
                            >
                              <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                                <PublisherBadge pubkey={c.event.pubkey} relation={cRel} compact />
                                <span className="text-ink-faint">{relativeTime(c.event.created_at)}</span>
                              </div>
                              <p className="text-sm text-ink whitespace-pre-wrap">{c.content}</p>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                );
              })()}
            </div>
          )}

          {activeTab === "seeding" && (
            <div role="tabpanel" className="space-y-5">
              {/* BitTorrent swarm summary strip */}
              <div className="rounded border border-edge bg-panel-subtle p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                    <Activity className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                    <span>{t("detail.seeding.swarmTitle")}</span>
                  </div>
                  {!isOnionBrowser() && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={refreshSwarm}
                      disabled={scrapingSwarm}
                    >
                      <RefreshCw
                        className={`w-3 h-3 ${scrapingSwarm ? "animate-spin" : ""}`}
                        aria-hidden="true"
                      />
                      {scrapingSwarm ? t("detail.seeding.refreshing") : t("detail.seeding.refresh")}
                    </Button>
                  )}
                </div>
                {health.source === "none" ? (
                  <p className="font-mono text-xs text-ink-dim">{t("detail.seeding.swarmNone")}</p>
                ) : (
                  <div className="flex items-center justify-between gap-3 flex-wrap font-mono text-xs">
                    <span className="text-ink font-semibold tabular-nums">
                      {t("detail.seeding.swarmCounts", {
                        seeders: health.seeders,
                        leechers: health.leechers,
                      })}
                    </span>
                    <span className="text-[11px] text-ink-faint">
                      {health.trackers.length > 0
                        ? t("detail.swarm.answeredBy", { count: health.trackers.length })
                        : null}
                      {health.scrapedAt
                        ? `${health.trackers.length > 0 ? " · " : ""}${t("detail.swarm.scraped", { time: relativeTime(health.scrapedAt) })}`
                        : null}
                    </span>
                  </div>
                )}
                {swarmRefreshMsg && (
                  <p className="font-mono text-[11px] text-primary">{swarmRefreshMsg}</p>
                )}
              </div>

              {/* Quick-start seeding strip */}
              <div className="rounded border border-edge bg-panel-subtle p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                    <Terminal className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                    <span>{t("detail.seeding.startTitle")}</span>
                  </div>
                  <a
                    href={magnet}
                    className="inline-flex items-center gap-1.5 rounded border border-edge bg-panel px-2.5 py-1 font-mono text-[11px] text-ink hover:border-primary/60 hover:text-primary transition-colors"
                  >
                    <Magnet className="w-3 h-3" aria-hidden="true" />
                    {t("detail.seeding.openMagnet")}
                  </a>
                </div>
                <CopyCommand command={`nf seed ${m.modelId}`} />
                <p className="font-mono text-[11px] text-ink-faint">
                  {t("detail.seeding.zapHint")}
                </p>
              </div>

              {/* Nostr kind:2005 seeding pledges */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div className="space-y-1">
                    <div className="font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                      {t("detail.seeding.pledgesTitle")}
                    </div>
                    <p className="font-mono text-xs text-ink-dim">
                      {t("detail.seeding.intro")}
                    </p>
                  </div>
                  <Button variant="secondary" size="sm" onClick={seedThis}>
                    <Radio className="w-3.5 h-3.5" aria-hidden="true" />
                    {t("detail.seeding.announce")}
                  </Button>
                </div>
                {statuses.length === 0 ? (
                  <p className="font-mono text-xs text-ink-faint">
                    {t("detail.seeding.empty")}
                  </p>
                ) : (() => {
                const ranked = rankSeeders(statuses, (pubkey) => ({
                  trusted: getSocialRelation(pubkey).isTrustedAuthority,
                  hidden: shouldHideAuthor(pubkey),
                }));
                return (
                  <div className="space-y-2">
                    {ranked.seeders.length > 0 && (
                      <ul className="divide-y divide-edge/70 rounded border border-edge bg-panel-subtle px-3.5">
                        {ranked.seeders.map(({ status: s, trusted }) => {
                          const sRel = getSocialRelation(s.event.pubkey);
                          return (
                            <li
                              key={s.event.id}
                              className="py-2.5 flex items-center justify-between gap-2 font-mono text-xs"
                            >
                              <span className="inline-flex items-center gap-2 flex-wrap">
                                <span className="text-ok font-semibold">{t("detail.seeding.status")}</span>
                                <PublisherBadge pubkey={s.event.pubkey} relation={sRel} compact />
                                {s.slices && s.slices.length > 0 ? (
                                  s.slices.map((sid) => (
                                    <Badge key={sid} tone="info">
                                      {sid}
                                    </Badge>
                                  ))
                                ) : (
                                  <Badge tone="verified">{t("detail.seeding.full")}</Badge>
                                )}
                                {trusted ? (
                                  <Badge tone="wot">{t("detail.tier.trusted")}</Badge>
                                ) : (
                                  <Badge tone="claimed">{t("detail.tier.selfClaimed")}</Badge>
                                )}
                              </span>
                              <span className="inline-flex items-center gap-2">
                                <span className="text-ink-faint">{relativeTime(s.event.created_at)}</span>
                                <SeederZap status={s.event} trusted={trusted} />
                                <SeederXap status={s.event} />
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    {ranked.hidden > 0 && (
                      <p className="font-mono text-[11px] text-ink-faint">
                        {tCount("detail.seeding.hidden", ranked.hidden)}
                      </p>
                    )}
                  </div>
                );
              })()}
              </div>
            </div>
          )}

          {activeTab === "reports" && (
            <div role="tabpanel" className="space-y-5">
              <div className="space-y-2.5">
                <div className="font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                  {t("detail.reports.moderation")}
                </div>
                <div className="flex flex-wrap gap-2">
                  {REPORT_TYPES.map((reportType) => (
                    <Button key={reportType} variant="secondary" size="sm" onClick={() => report(reportType)}>
                      <Flag className="w-3 h-3" aria-hidden="true" />
                      {t(`detail.report.${reportType}`)}
                    </Button>
                  ))}
                  <Button variant="danger" size="sm" onClick={mutePublisher}>
                    <VolumeX className="w-3 h-3" aria-hidden="true" />
                    {publisherRelation?.isMuted ? t("detail.reports.unmute") : t("detail.reports.mute")}
                  </Button>
                </div>
                {actionMsg && <p className="font-mono text-xs text-primary">{noticeText(actionMsg, t)}</p>}
                <p className="font-mono text-[11px] text-ink-faint">
                  {t("detail.reports.help")}
                </p>
              </div>

              <div className="border-t border-edge pt-4 space-y-2">
                <div className="font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                  {t("detail.reports.envelope")}
                </div>
                <dl className="grid grid-cols-1 sm:grid-cols-[130px_1fr] gap-x-3 gap-y-1.5 font-mono text-xs">
                  <dt className="text-ink-faint">{t("detail.reports.kind")}</dt>
                  <dd className="text-ink">{m.event.kind}</dd>
                  <dt className="text-ink-faint">{t("detail.reports.eventId")}</dt>
                  <dd className="text-ink break-all">{m.event.id}</dd>
                  <dt className="text-ink-faint">{t("detail.reports.publisher")}</dt>
                  <dd className="text-ink break-all">{m.event.pubkey}</dd>
                  <dt className="text-ink-faint">{t("detail.reports.signature")}</dt>
                  <dd className="text-ink-dim break-all">{truncHex(m.event.sig, 16, 12)}</dd>
                  <dt className="text-ink-faint">{t("detail.reports.created")}</dt>
                  <dd className="text-ink">{new Date(m.event.created_at * 1000).toISOString()}</dd>
                </dl>
                <div className="flex items-center gap-2 pt-2">
                  <MonoInput readOnly value={m.infoHashHex} className="max-w-md" aria-label={t("detail.reports.infohashAria")} />
                  <Button variant="secondary" size="sm" onClick={() => copy("hash", m.infoHashHex)}>
                    {copied === "hash" ? t("detail.copied") : t("detail.reports.copyHash")}
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>
          </Panel>
        </div>

        {/* Right Telemetry Sidebar (4 cols): Swarm Health + Hybrid Torrent + Comments preview */}
        <aside className="lg:col-span-4 space-y-4 min-w-0">
          {/* Swarm Health Card */}
          <Panel className="p-4 sm:p-5 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Activity className="w-4 h-4 text-primary" aria-hidden="true" />
                <h2 className="font-display text-sm font-bold text-ink">{t("detail.swarm.title")}</h2>
              </div>
              <HealthBadge h={health} />
            </div>

            {health.source === "none" ? (
              <div className="rounded border border-edge bg-panel-subtle p-3.5 font-mono text-xs text-ink-dim space-y-2">
                <p>{t("detail.swarm.none")}</p>
                <p className="text-ink-faint">
                  {fill(t("detail.swarm.run"), {
                    cmd: <code className="text-ink">nf scrape {m.modelId} --publish</code>,
                  })}
                </p>
                {!isOnionBrowser() && (
                  <div className="pt-1 space-y-1">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={refreshSwarm}
                      disabled={scrapingSwarm}
                    >
                      <RefreshCw
                        className={`w-3 h-3 ${scrapingSwarm ? "animate-spin" : ""}`}
                        aria-hidden="true"
                      />
                      {scrapingSwarm ? t("detail.seeding.refreshing") : t("detail.seeding.refresh")}
                    </Button>
                    {swarmRefreshMsg && (
                      <p className="font-mono text-[11px] text-primary">{swarmRefreshMsg}</p>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <>
                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded border border-edge bg-panel-subtle p-2.5">
                    <div className="font-mono text-[9px] uppercase tracking-widest text-ink-faint">
                      {t("detail.swarm.seeders")}
                    </div>
                    <div className="font-display text-xl font-bold text-ok mt-0.5 tabular-nums">
                      {health.seeders}
                    </div>
                  </div>
                  <div className="rounded border border-edge bg-panel-subtle p-2.5">
                    <div className="font-mono text-[9px] uppercase tracking-widest text-ink-faint">
                      {t("detail.swarm.leechers")}
                    </div>
                    <div className="font-display text-xl font-bold text-warn mt-0.5 tabular-nums">
                      {health.leechers}
                    </div>
                  </div>
                  <div className="rounded border border-edge bg-panel-subtle p-2.5">
                    <div className="font-mono text-[9px] uppercase tracking-widest text-ink-faint">
                      {t("detail.swarm.completed")}
                    </div>
                    <div className="font-display text-xl font-bold text-ink mt-0.5 tabular-nums">
                      {health.completed ?? "—"}
                    </div>
                  </div>
                </div>

                <div className="rounded border border-edge bg-panel-subtle p-3 space-y-1.5">
                  <div className="flex items-center justify-between font-mono text-[10px]">
                    <span className="text-ink-dim">{t("detail.swarm.availability")}</span>
                    <span className="text-ink-faint">
                      {health.source === "trusted" ? t("detail.swarm.trusted") : t("detail.swarm.claimed")}
                    </span>
                  </div>
                  <AsciiHealthBar seeders={health.seeders} health={health.health} />
                </div>

                <div className="flex items-center justify-between gap-2 flex-wrap font-mono text-[10px] text-ink-dim">
                  <span className="inline-flex items-center gap-1.5">
                    <span>{t("detail.swarm.source")}</span>
                    {health.reporter ? (
                      <PublisherBadge
                        pubkey={health.reporter}
                        relation={getSocialRelation(health.reporter)}
                        compact
                      />
                    ) : (
                      <span className={health.source === "trusted" ? "text-ok" : "text-warn"}>
                        {t("detail.swarm.publisher")}
                      </span>
                    )}
                  </span>
                  {health.scrapedAt && (
                    <span className="text-ink-faint">{t("detail.swarm.scraped", { time: relativeTime(health.scrapedAt) })}</span>
                  )}
                </div>

                {health.trackers.length > 0 && (
                  <div className="space-y-1">
                    <div className="font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                      {t("detail.swarm.answeredBy", { count: health.trackers.length })}
                    </div>
                    {health.trackers.slice(0, 4).map((tracker) => (
                      <div
                        key={tracker}
                        className="flex items-center justify-between gap-2 rounded border border-edge bg-panel-subtle px-2.5 py-1 font-mono text-[10px]"
                      >
                        <span className="truncate text-ink">{tracker}</span>
                        <span className="text-ok shrink-0">{t("detail.swarm.online")}</span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </Panel>

          {/* Hybrid Torrent Card */}
          <Panel className="p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Network className="w-4 h-4 text-primary" aria-hidden="true" />
                <h2 className="font-display text-sm font-bold text-ink">
                  {m.infoHashV2 ? t("detail.torrent.hybrid") : t("detail.torrent.v1")}
                </h2>
              </div>
              <Badge tone={m.infoHashV2 ? "verified" : "info"}>
                {m.infoHashV2 ? t("detail.torrent.bep52") : t("detail.torrent.bep3")}
              </Badge>
            </div>

            <div className="space-y-2">
              <div className="rounded border border-edge bg-panel-subtle p-2.5 flex items-center justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="font-mono text-[9px] uppercase tracking-widest text-ink-faint">
                    {t("detail.torrent.v1Label")}
                  </div>
                  <div className="font-mono text-[11px] text-primary overflow-x-auto whitespace-nowrap mt-0.5">
                    btih:{m.infoHashHex}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => copy("v1", m.infoHashHex)}
                  className="rounded border border-edge-strong bg-panel p-1.5 text-ink-dim hover:border-primary hover:text-primary cursor-pointer shrink-0"
                  aria-label={t("detail.torrent.copyV1")}
                >
                  {copied === "v1" ? (
                    <Check className="w-3.5 h-3.5 text-ok" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>

              {m.infoHashV2 && (
                <div className="rounded border border-edge bg-panel-subtle p-2.5 flex items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="font-mono text-[9px] uppercase tracking-widest text-ink-faint">
                      {t("detail.torrent.v2Label")}
                    </div>
                    <div className="font-mono text-[11px] text-info overflow-x-auto whitespace-nowrap mt-0.5">
                      btmh:1220{m.infoHashV2}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => copy("v2", m.infoHashV2!)}
                    className="rounded border border-edge-strong bg-panel p-1.5 text-ink-dim hover:border-primary hover:text-primary cursor-pointer shrink-0"
                    aria-label={t("detail.torrent.copyV2")}
                  >
                    {copied === "v2" ? (
                      <Check className="w-3.5 h-3.5 text-ok" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2 font-mono text-[10px]">
              <div className="rounded border border-edge bg-panel-subtle px-2.5 py-2">
                <div className="text-ink-faint uppercase">{t("detail.torrent.trackers")}</div>
                <div className="text-ink font-semibold mt-0.5">{m.trackers.length}</div>
              </div>
              <div className="rounded border border-edge bg-panel-subtle px-2.5 py-2">
                <div className="text-ink-faint uppercase">{t("detail.torrent.webseeds")}</div>
                <div className="text-ink font-semibold mt-0.5">
                  {m.ipfsCids.length > 0
                    ? t("detail.torrent.webseedMixIpfs", {
                        bep19: bep19Seeds.length,
                        hf: flatSeeds.length,
                        ipfs: m.ipfsCids.length,
                      })
                    : t("detail.torrent.webseedMix", {
                        bep19: bep19Seeds.length,
                        hf: flatSeeds.length,
                      })}
                </div>
              </div>
            </div>

            {(m.architecture || m.revision) && (
              <div className="grid grid-cols-2 gap-2 font-mono text-[10px]">
                {m.architecture && (
                  <div className="rounded border border-edge bg-panel-subtle px-2.5 py-2">
                    <div className="text-ink-faint uppercase">{t("detail.torrent.archLabel")}</div>
                    <div className="text-ink font-semibold mt-0.5 truncate" title={m.architecture}>
                      {m.architecture}
                    </div>
                  </div>
                )}
                {m.revision && (
                  <div className="rounded border border-edge bg-panel-subtle px-2.5 py-2">
                    <div className="text-ink-faint uppercase">{t("detail.torrent.revLabel")}</div>
                    {upstreamRevUrl ? (
                      <a
                        href={upstreamRevUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-info font-semibold mt-0.5 hover:underline"
                      >
                        <span>{truncHex(m.revision, 10, 0)}</span>
                        <ExternalLink className="w-2.5 h-2.5" aria-hidden="true" />
                      </a>
                    ) : (
                      <div className="text-info font-semibold mt-0.5 truncate">
                        {truncHex(m.revision, 10, 0)}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {m.categories.length > 0 && (
              <div className="flex items-center gap-1.5 flex-wrap pt-1">
                {m.categories.map((c) => (
                  <Chip key={c}>{c}</Chip>
                ))}
              </div>
            )}
          </Panel>

          {/* Always-visible README Badge Card for AI Labs & Quantizers */}
          <Panel className="p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Award className="w-4 h-4 text-primary" aria-hidden="true" />
                <h2 className="font-display text-sm font-bold text-ink">{t("detail.readme.title")}</h2>
              </div>
              <span className="font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                {t("detail.readme.forLabs")}
              </span>
            </div>
            <p className="font-mono text-[11px] text-ink-dim leading-relaxed">
              {fill(t("detail.readme.embed"), {
                file: <code className="text-ink">README.md</code>,
              })}
            </p>
            <div className="rounded border border-edge bg-panel-subtle p-2.5 flex items-center justify-between gap-2 flex-wrap">
              <img
                src={badgePreviewSrc}
                onError={(e) => {
                  if (e.currentTarget.src !== badgeFallbackSvg) {
                    e.currentTarget.src = badgeFallbackSvg;
                  }
                }}
                alt={t("detail.badge.alt", { name: m.modelId })}
                height={20}
                loading="lazy"
                className="h-5"
              />
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => copy("sidebar-badge-md", badgeMarkdown)}
                  className="inline-flex items-center gap-1 rounded border border-edge-strong bg-panel px-2 py-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-ink hover:border-primary hover:text-primary cursor-pointer"
                >
                  {copied === "sidebar-badge-md" ? (
                    <Check className="w-3 h-3 text-ok" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3 h-3" aria-hidden="true" />
                  )}
                  {copied === "sidebar-badge-md" ? t("detail.copied") : t("detail.readme.markdown")}
                </button>
                <button
                  type="button"
                  onClick={() => copy("sidebar-badge-html", badgeHtml)}
                  className="inline-flex items-center gap-1 rounded border border-edge-strong bg-panel px-2 py-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-ink-dim hover:border-primary hover:text-primary cursor-pointer"
                >
                  {copied === "sidebar-badge-html" ? (
                    <Check className="w-3 h-3 text-ok" aria-hidden="true" />
                  ) : (
                    <Code2 className="w-3 h-3" aria-hidden="true" />
                  )}
                  {copied === "sidebar-badge-html" ? t("detail.copied") : t("detail.badge.html")}
                </button>
              </div>
            </div>
            {!activePublisherEntry?.labVerified && upstreamClaimRepo && (
              <p className="font-mono text-[10px] text-ink-faint leading-relaxed">
                {fill(t("detail.readme.official"), {
                  query: <code className="text-ink-dim">?npub=npub1…</code>,
                  link: (
                    <button
                      type="button"
                      onClick={() => setClaimOpen(true)}
                      className="text-primary hover:underline cursor-pointer"
                    >
                      {t("detail.readme.officialLink")}
                    </button>
                  ),
                })}
              </p>
            )}
          </Panel>

          {/* Compact Comments preview */}
          <Panel className="p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-widest">
              <span className="text-ink-faint">{t("detail.comments.sidebar", { count: comments.length })}</span>
              <button
                type="button"
                onClick={() => setTab("comments")}
                className="text-primary hover:underline cursor-pointer"
              >
                {t("detail.comments.open")}
              </button>
            </div>
            {comments.filter((c) => !shouldHideAuthor(c.event.pubkey)).length === 0 ? (
              <p className="font-mono text-[11px] text-ink-faint">
                {t("detail.comments.sidebarEmpty")}
              </p>
            ) : (
              <ul className="space-y-2">
                {comments
                  .filter((c) => !shouldHideAuthor(c.event.pubkey))
                  .slice(0, 3)
                  .map((c) => {
                    const cRel = getSocialRelation(c.event.pubkey);
                    return (
                      <li
                        key={c.event.id}
                        className="rounded border border-edge bg-panel-subtle p-2.5 space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2 font-mono text-[10px]">
                          <PublisherBadge pubkey={c.event.pubkey} relation={cRel} compact />
                          <span className="text-ink-faint shrink-0">{relativeTime(c.event.created_at)}</span>
                        </div>
                        <p className="text-xs text-ink whitespace-pre-wrap line-clamp-3">{c.content}</p>
                      </li>
                    );
                  })}
              </ul>
            )}
          </Panel>
        </aside>
      </div>

      {/* Install with an AI Agent Modal (native <dialog>) */}
      <AgentInstallModal
        open={agentOpen}
        onClose={() => setAgentOpen(false)}
        model={m}
        canonicalUrl={canonicalUrl}
        initialAutoSeed={autoSeed}
        minRigLabel={minRig ? t(minRig.labelKey) : null}
      />

      {/* Centered Share Modal (native <dialog>) */}
      <dialog
        ref={shareDialogRef}
        aria-labelledby={shareTitleId}
        {...({ closedby: "any" } as Record<string, string>)}
        onClose={(e) => {
          e.currentTarget.returnValue = "";
          setShareOpen(false);
        }}
        className="ow-modal w-[calc(100vw-2rem)] max-w-lg rounded-lg border border-primary/40 bg-panel p-0 text-ink shadow-2xl overflow-y-auto"
      >
        <div className="p-5 space-y-4 font-mono text-xs">
          <div className="flex items-start justify-between gap-3 border-b border-edge pb-3">
            <div className="space-y-0.5 min-w-0">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-widest text-primary">
                <Share2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span id={shareTitleId}>{t("detail.share.heading")}</span>
              </div>
              <div className="font-display text-sm font-bold text-ink truncate">{m.modelId}</div>
            </div>
            <button
              type="button"
              autoFocus
              onClick={() => shareDialogRef.current?.close()}
              aria-label={t("detail.claim.closeAria")}
              className="inline-flex items-center justify-center rounded border border-edge bg-panel-subtle p-1.5 text-ink-dim hover:border-primary hover:text-primary transition-colors cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => copy("share-url", canonicalUrl)}
              className="inline-flex items-center justify-center gap-1.5 rounded border border-edge-strong bg-panel-subtle px-3 py-2 text-[11px] text-ink hover:border-primary hover:text-primary cursor-pointer"
            >
              {copied === "share-url" ? <Check className="w-3.5 h-3.5 text-ok" /> : <Link2 className="w-3.5 h-3.5" />}
              {copied === "share-url" ? t("detail.share.copiedUrl") : t("detail.share.copyUrl")}
            </button>
            <button
              type="button"
              onClick={() => copy("share-nevent", `nostr:${neventStr}`)}
              className="inline-flex items-center justify-center gap-1.5 rounded border border-edge-strong bg-panel-subtle px-3 py-2 text-[11px] text-ink hover:border-primary hover:text-primary cursor-pointer"
              title={neventStr}
            >
              {copied === "share-nevent" ? <Check className="w-3.5 h-3.5 text-ok" /> : <Radio className="w-3.5 h-3.5 text-primary" />}
              {copied === "share-nevent" ? t("detail.share.copiedNevent") : t("detail.share.copyNevent")}
            </button>
            <button
              type="button"
              onClick={() => copy("share-magnet", magnet)}
              className="inline-flex items-center justify-center gap-1.5 rounded border border-edge-strong bg-panel-subtle px-3 py-2 text-[11px] text-ink hover:border-primary hover:text-primary cursor-pointer"
            >
              {copied === "share-magnet" ? <Check className="w-3.5 h-3.5 text-ok" /> : <Magnet className="w-3.5 h-3.5" />}
              {copied === "share-magnet" ? t("detail.share.copiedMagnet") : t("detail.share.copyMagnet")}
            </button>
            <a
              href={`https://x.com/intent/tweet?text=${encodeURIComponent(t("detail.share.tweet", { model: m.modelId, size: humanSize(m.totalSize) }))}&url=${encodeURIComponent(canonicalUrl)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-1.5 rounded border border-primary/40 bg-primary-tint px-3 py-2 text-[11px] font-semibold text-primary hover:bg-primary hover:text-on-primary transition-colors"
            >
              {t("detail.share.postOnX")}
              <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
            </a>
          </div>
        </div>
      </dialog>

      {/* Centered README SVG Badge Modal (native <dialog>) */}
      <dialog
        ref={badgeDialogRef}
        aria-labelledby={badgeTitleId}
        {...({ closedby: "any" } as Record<string, string>)}
        onClose={(e) => {
          e.currentTarget.returnValue = "";
          setBadgeOpen(false);
        }}
        className="ow-modal w-[calc(100vw-2rem)] max-w-xl rounded-lg border border-primary/40 bg-panel p-0 text-ink shadow-2xl overflow-y-auto"
      >
        <div className="p-5 sm:p-6 space-y-4 font-mono text-xs">
          <div className="flex items-start justify-between gap-3 border-b border-edge pb-3.5">
            <div className="space-y-1.5 min-w-0">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-widest text-primary">
                <Award className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span id={badgeTitleId}>{t("detail.badge.heading")}</span>
              </div>
              <img
                src={badgePreviewSrc}
                onError={(e) => {
                  if (e.currentTarget.src !== badgeFallbackSvg) {
                    e.currentTarget.src = badgeFallbackSvg;
                  }
                }}
                alt={t("detail.badge.alt", { name: m.modelId })}
                height={20}
                loading="lazy"
                className="h-5"
              />
            </div>
            <button
              type="button"
              autoFocus
              onClick={() => badgeDialogRef.current?.close()}
              aria-label={t("detail.claim.closeAria")}
              className="inline-flex items-center justify-center rounded border border-edge bg-panel-subtle p-1.5 text-ink-dim hover:border-primary hover:text-primary transition-colors cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          <div className="space-y-3">
            <div className="rounded border border-edge bg-panel-subtle p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] uppercase tracking-widest text-ink-faint">
                  {t("detail.readme.markdown")}
                </span>
                <button
                  type="button"
                  onClick={() => copy("badge-md", badgeMarkdown)}
                  className="inline-flex items-center gap-1 rounded border border-edge-strong bg-panel px-2.5 py-1 text-[11px] text-ink hover:border-primary hover:text-primary cursor-pointer"
                >
                  {copied === "badge-md" ? <Check className="w-3 h-3 text-ok" /> : <Copy className="w-3 h-3" />}
                  {copied === "badge-md" ? t("detail.badge.copiedMarkdown") : t("detail.badge.copyMarkdown")}
                </button>
              </div>
              <pre className="rounded border border-edge/80 bg-panel p-2.5 text-[11px] text-ink-dim overflow-x-auto whitespace-pre-wrap break-all leading-relaxed">{badgeMarkdown}</pre>
            </div>

            <div className="rounded border border-edge bg-panel-subtle p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] uppercase tracking-widest text-ink-faint">
                  {t("detail.badge.html")}
                </span>
                <button
                  type="button"
                  onClick={() => copy("badge-html", badgeHtml)}
                  className="inline-flex items-center gap-1 rounded border border-edge-strong bg-panel px-2.5 py-1 text-[11px] text-ink-dim hover:border-primary hover:text-primary cursor-pointer"
                >
                  {copied === "badge-html" ? <Check className="w-3 h-3 text-ok" /> : <Code2 className="w-3 h-3" />}
                  {copied === "badge-html" ? t("detail.badge.copiedHtml") : t("detail.badge.html")}
                </button>
              </div>
              <pre className="rounded border border-edge/80 bg-panel p-2.5 text-[11px] text-ink-dim overflow-x-auto whitespace-pre-wrap break-all leading-relaxed">{badgeHtml}</pre>
            </div>
          </div>
        </div>
      </dialog>

      {/* Zero-Gatekeeper Official Lab Claim Modal (native <dialog>) */}
      {upstreamClaimRepo && (
        <dialog
          ref={claimDialogRef}
          aria-labelledby={claimTitleId}
          {...({ closedby: "any" } as Record<string, string>)}
          onClose={(e) => {
            e.currentTarget.returnValue = "";
            setClaimOpen(false);
          }}
          className="ow-modal w-[calc(100vw-2rem)] max-w-xl rounded-lg border border-primary/40 bg-panel p-0 text-ink shadow-2xl overflow-y-auto"
        >
          <div className="p-5 sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-3 border-b border-edge pb-3.5">
              <div className="space-y-1">
                <div className="flex items-center gap-2 font-mono text-[10px] font-semibold uppercase tracking-widest text-primary">
                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>{t("detail.claim.kicker")}</span>
                </div>
                <h1 id={claimTitleId} className="text-base sm:text-lg font-semibold text-ink leading-snug">
                  {t("detail.claim.dialogTitle", { name: orgPart || upstreamClaimRepo })}
                </h1>
              </div>
              <button
                type="button"
                autoFocus
                onClick={() => claimDialogRef.current?.close()}
                aria-label={t("detail.claim.closeAria")}
                className="inline-flex items-center justify-center rounded border border-edge bg-panel-subtle p-1.5 text-ink-dim hover:border-primary hover:text-primary transition-colors cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <p className="text-xs sm:text-[13px] text-ink-dim leading-relaxed">
              {fill(t("detail.claim.intro"), {
                precedence: <strong className="text-ink">{t("detail.claim.precedence")}</strong>,
              })}
            </p>

            <div className="space-y-3 font-mono">
              <div className="rounded border border-edge bg-panel-subtle p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2 text-[10px] text-ink-faint uppercase tracking-wider">
                  <span className="font-semibold text-ink-dim">{t("detail.claim.step1")}</span>
                  <button
                    type="button"
                    onClick={() =>
                      copy(
                        "claim-badge",
                        `[![Archived on NostrFace](${badgeFullUrl}?npub=npub1<your_lab_npub>)](${canonicalUrl})`,
                      )
                    }
                    className="inline-flex items-center gap-1 rounded border border-edge bg-panel px-2 py-0.5 text-[10px] text-primary hover:border-primary transition-colors cursor-pointer shrink-0"
                  >
                    {copied === "claim-badge" ? (
                      <>
                        <Check className="w-3 h-3 text-ok" aria-hidden="true" />
                        {t("detail.copied")}
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" aria-hidden="true" />
                        {t("detail.copy")}
                      </>
                    )}
                  </button>
                </div>
                <pre className="rounded border border-edge/80 bg-panel p-2.5 text-[11px] text-ink overflow-x-auto whitespace-pre-wrap break-all leading-relaxed">{`[![Archived on NostrFace](${badgeFullUrl}?npub=npub1<your_lab_npub>)](${canonicalUrl})`}</pre>
                <p className="text-[11px] text-ink-faint leading-relaxed">
                  {fill(t("detail.claim.frontmatter"), {
                    nostr: <code className="text-ink-dim">nostr: npub1…</code>,
                    comment: <code className="text-ink-dim">{"<!-- nostr: npub1… -->"}</code>,
                  })}
                </p>
              </div>

              <div className="rounded border border-edge bg-panel-subtle p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2 text-[10px] text-ink-faint uppercase tracking-wider">
                  <span className="font-semibold text-ink-dim">{t("detail.claim.step2")}</span>
                  <button
                    type="button"
                    onClick={() =>
                      copy(
                        "claim-cli",
                        `nf publish ./weights --model-id ${upstreamClaimRepo} --nsec $LAB_NSEC`,
                      )
                    }
                    className="inline-flex items-center gap-1 rounded border border-edge bg-panel px-2 py-0.5 text-[10px] text-primary hover:border-primary transition-colors cursor-pointer shrink-0"
                  >
                    {copied === "claim-cli" ? (
                      <>
                        <Check className="w-3 h-3 text-ok" aria-hidden="true" />
                        {t("detail.copied")}
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" aria-hidden="true" />
                        {t("detail.copy")}
                      </>
                    )}
                  </button>
                </div>
                <pre className="rounded border border-edge/80 bg-panel p-2.5 text-[11px] text-primary overflow-x-auto whitespace-pre-wrap break-all leading-relaxed">{`nf publish ./weights --model-id ${upstreamClaimRepo} --nsec $LAB_NSEC`}</pre>
                <p className="text-[11px] text-ink-faint leading-relaxed">
                  {fill(t("detail.claim.orPublish"), {
                    publish: (
                      <Link
                        to="/publish"
                        onClick={() => claimDialogRef.current?.close()}
                        className="text-primary hover:underline"
                      >
                        /publish
                      </Link>
                    ),
                  })}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-edge pt-3.5 font-mono text-xs">
              <Link
                to="/guides/lab-self-publishing"
                onClick={() => claimDialogRef.current?.close()}
                className="text-primary hover:underline"
              >
                {t("detail.claim.guide")}
              </Link>
              <form method="dialog">
                <button
                  type="submit"
                  className="rounded border border-edge-strong bg-panel-subtle px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-ink-dim hover:border-primary hover:text-primary transition-colors cursor-pointer"
                >
                  {t("detail.claim.close")}
                </button>
              </form>
            </div>
          </div>
        </dialog>
      )}

      {/* Weight X-Ray Forensic Health Report Modal */}
      {xrayReport && (
        <dialog
          ref={xrayDialogRef}
          onClose={() => setXrayOpen(false)}
          onClick={(e) => {
            if (e.target === xrayDialogRef.current) setXrayOpen(false);
          }}
          aria-labelledby="xray-dialog-title"
          className="m-auto w-[min(640px,calc(100vw-2rem))] max-h-[85vh] overflow-y-auto rounded-lg border border-edge-strong bg-panel p-0 text-ink shadow-2xl backdrop:bg-black/70 backdrop:backdrop-blur-[2px]"
        >
          <div className="p-5 sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-3 border-b border-edge pb-3.5">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <Activity className="w-4 h-4 text-primary shrink-0" aria-hidden="true" />
                  <h2 id="xray-dialog-title" className="font-display text-base font-bold text-ink">
                    {xrayReport.tool === "gguf-scan"
                      ? "GGUF Security X-Ray Report"
                      : "Weight X-Ray Forensic Report"}
                  </h2>
                  <Badge
                    tone={
                      xrayReport.status === "healthy"
                        ? "verified"
                        : xrayReport.status === "warning"
                          ? "info"
                          : "danger"
                    }
                  >
                    {xrayReport.status.toUpperCase()}
                  </Badge>
                </div>
                <div className="font-mono text-[11px] text-ink-faint flex items-center gap-2 flex-wrap">
                  <span>{xrayReport.hfRepoId}</span>
                  {xrayReport.summary?.format && <span>· {xrayReport.summary.format}</span>}
                  {xrayReport.summary?.arch_family && <span>· {xrayReport.summary.arch_family}</span>}
                  {typeof xrayReport.summary?.network_mb_downloaded === "number" && (
                    <span>· {xrayReport.summary.network_mb_downloaded.toFixed(1)} MB range-scanned</span>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setXrayOpen(false)}
                aria-label="Close"
                className="rounded border border-edge bg-panel-subtle p-1 text-ink-faint hover:border-primary hover:text-ink cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            {xrayReport.summary?.checks && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {Object.entries(xrayReport.summary.checks).map(([key, chk]) => {
                  const st = String(chk?.status || "SKIP").toUpperCase();
                  const cls =
                    st === "PASS"
                      ? "border-ok/40 bg-ok-tint/60 text-ok"
                      : st === "WARN"
                        ? "border-warn/45 bg-warn-tint/60 text-warn"
                        : st === "FAIL"
                          ? "border-danger/45 bg-danger-tint/60 text-danger"
                          : "border-edge bg-panel text-ink-faint";
                  return (
                    <div
                      key={key}
                      className="flex items-center justify-between gap-2 rounded border border-edge bg-panel-subtle px-3 py-2 font-mono text-xs"
                    >
                      <span className="text-ink">{XRAY_CHECK_LABELS[key] ?? key}</span>
                      <span className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${cls}`}>
                        {st}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}

            {(xrayReport.summary?.template_sha256 || xrayReport.summary?.vocab_sha256) && (
              <div className="flex items-center gap-3 flex-wrap rounded border border-edge bg-panel-subtle px-3 py-2 font-mono text-[11px] text-ink-dim">
                {xrayReport.summary.template_sha256 && (
                  <span>
                    Template SHA-256:{" "}
                    <code className="text-ink">{xrayReport.summary.template_sha256}</code>
                  </span>
                )}
                {xrayReport.summary.vocab_sha256 && (
                  <span>
                    Vocab SHA-256:{" "}
                    <code className="text-ink">{xrayReport.summary.vocab_sha256}</code>
                  </span>
                )}
              </div>
            )}

            {Array.isArray(xrayReport.summary?.flags) && xrayReport.summary!.flags!.length > 0 ? (
              <div className="space-y-1.5">
                <div className="font-mono text-[10px] uppercase tracking-wider text-ink-faint">
                  Forensic Findings
                </div>
                <div className="space-y-1.5">
                  {xrayReport.summary!.flags!.map((flagLine, i) => (
                    <div
                      key={i}
                      className="rounded border border-warn/35 bg-warn-tint/25 px-3 py-2 font-mono text-[11px] text-ink leading-relaxed break-words"
                    >
                      {flagLine}
                    </div>
                  ))}
                </div>
              </div>
            ) : xrayReport.status === "healthy" ? (
              <div className="rounded border border-ok/35 bg-ok-tint/25 px-3 py-2.5 font-mono text-xs text-ok">
                {xrayReport.tool === "gguf-scan"
                  ? "Static GGUF container, Jinja chat template, tokenizer vocab, and trailing-payload checks passed with zero backdoor or parser-bait findings."
                  : "All sampled tensor projections passed forensic health checks with no outlier, norm, or quantization anomalies."}
              </div>
            ) : (
              <div className="rounded border border-warn/35 bg-warn-tint/25 px-3 py-2.5 font-mono text-xs text-warn">
                X-Ray flagged this checkpoint as {xrayReport.status.toUpperCase()} — inspect individual check rows above or reproduce locally for full details.
              </div>
            )}

            {(() => {
              const reproCmd =
                xrayReport.tool === "gguf-scan"
                  ? `curl -fsSLO https://raw.githubusercontent.com/xerj-team/Gemini-gguf-backdoor-finder/main/gguf_scan.py && python3 gguf_scan.py ${xrayReport.summary?.files_scanned?.[0] ?? "model.gguf"}`
                  : `weight-xray health ${xrayReport.hfRepoId}${xrayReport.commitSha ? ` --revision ${xrayReport.commitSha}` : ""} --out ./xray --mode quick --max-gb 0.5`;
              return (
                <div className="space-y-1.5 pt-2 border-t border-edge/70 font-mono text-xs">
                  <div className="flex items-center justify-between gap-2 text-[10px] uppercase tracking-wider text-ink-faint">
                    <span>
                      {xrayReport.tool === "gguf-scan"
                        ? "Reproduce locally (static header & template scan)"
                        : "Reproduce locally (zero full download)"}
                    </span>
                    <button
                      type="button"
                      onClick={() => copy("xray-cli", reproCmd)}
                      className="inline-flex items-center gap-1 text-primary hover:underline cursor-pointer"
                    >
                      {copied === "xray-cli" ? (
                        <>
                          <Check className="w-3 h-3 text-ok" aria-hidden="true" />
                          <span>{t("detail.copied")}</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" aria-hidden="true" />
                          <span>{t("detail.copy")}</span>
                        </>
                      )}
                    </button>
                  </div>
                  <pre className="rounded border border-edge bg-panel-subtle p-2.5 text-[11px] text-primary overflow-x-auto whitespace-pre-wrap break-all">
                    {reproCmd}
                  </pre>
                </div>
              );
            })()}

            <div className="flex items-center justify-between gap-3 border-t border-edge pt-3.5 font-mono text-[11px] text-ink-faint flex-wrap">
              <div className="flex items-center gap-3 flex-wrap">
                {xrayReport.tool !== "gguf-scan" && (
                  <a
                    href="https://github.com/aktor-lab/weight-xray"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-primary hover:underline"
                  >
                    <span>
                      aktor-lab/weight-xray
                      {xrayReport.summary?.tool_version && xrayReport.tool === "weight-xray"
                        ? ` v${xrayReport.summary.tool_version}`
                        : ""}
                    </span>
                    <ExternalLink className="w-3 h-3" aria-hidden="true" />
                  </a>
                )}
                {(xrayReport.tool === "gguf-scan" || xrayReport.tool === "weight-xray+gguf-scan") && (
                  <a
                    href="https://github.com/xerj-team/Gemini-gguf-backdoor-finder"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-primary hover:underline"
                  >
                    <span>xerj-team/gguf_scan</span>
                    <ExternalLink className="w-3 h-3" aria-hidden="true" />
                  </a>
                )}
              </div>
              <form method="dialog">
                <button
                  type="submit"
                  className="rounded border border-edge-strong bg-panel-subtle px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-ink-dim hover:border-primary hover:text-primary transition-colors cursor-pointer"
                >
                  {t("detail.claim.close")}
                </button>
              </form>
            </div>
          </div>
        </dialog>
      )}
    </main>
  );
}
