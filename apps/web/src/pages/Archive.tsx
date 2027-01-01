/**
 * Archive — Zero-Disk Hugging Face Archival Queue & Trending Auto-Archiver UI.
 * Lets anyone submit any public Hugging Face model or dataset URL to be
 * stream-hashed in RAM (zero disk), SHA-256 verified against upstream LFS,
 * packaged as a canonical BEP-52 hybrid v1+v2 kind:2003 Nostr event, and
 * published live to NostrFace relays.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Award,
  Check,
  CheckCircle2,
  Clock,
  Flame,
  HardDrive,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { Badge, Button, Panel, inputClass } from "../components/ui";
import { humanSize, relativeTime } from "../lib/format";
import { usePageTitle, useT } from "../lib/i18n";
import { type TabActivityTier, useTabActivityTier } from "../lib/tabActivity";

interface SubfolderCandidate {
  subpath: string;
  bytes: number;
  files: number;
  fits: boolean;
  url: string;
}

interface ArchiveJob {
  id: string;
  kind?: "hf" | "magnet" | "space";
  magnetUri?: string;
  displayName?: string;
  dTag?: string | null;
  repoId: string;
  hfRepoId?: string | null;
  subpath?: string | null;
  type: "model" | "dataset" | "space";
  revision: string;
  commitSha: string;
  source: "user" | "trending" | "refresh";
  lane?: "fast" | "heavy" | "magnet" | "space";
  status: "queued" | "running" | "completed" | "failed";
  filesTotal: number;
  filesDone: number;
  bytesTotal: number;
  bytesDone: number;
  cachedBytes?: number;
  currentFile: string | null;
  mbPerSec: number;
  createdAt: number;
  startedAt: number | null;
  completedAt: number | null;
  infoHash: string | null;
  infoHashV2: string | null;
  eventId: string | null;
  url: string;
  error: string | null;
}

interface QueueResponse {
  ok: boolean;
  active: ArchiveJob | null;
  actives?: ArchiveJob[];
  queued: ArchiveJob[];
  history: ArchiveJob[];
  stats: {
    running: number;
    queued: number;
    completed: number;
    failed: number;
    maxQueue: number;
    maxUserBytes: number;
    maxTrendingBytes: number;
  };
  trending: {
    enabled: boolean;
    lastRunAt: number | null;
    lastEnqueued: number;
    lastError: string | null;
    intervalMs: number;
  };
}

export default function Archive() {
  const t = useT();
  usePageTitle(t("browse.archive.title"));
  const [searchParams] = useSearchParams();
  const [urlInput, setUrlInput] = useState(
    () => (searchParams.get("repo") ?? searchParams.get("url") ?? "").trim(),
  );
  const [repoType, setRepoType] = useState<"model" | "dataset" | "space">(() => {
    const raw = searchParams.get("type");
    return raw === "dataset" ? "dataset" : raw === "space" ? "space" : "model";
  });
  const [revision, setRevision] = useState(
    () => (searchParams.get("rev") ?? "main").trim() || "main",
  );
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{
    tone: "ok" | "info" | "danger";
    message: string;
    link?: string;
    subfolders?: SubfolderCandidate[];
    repoId?: string;
    revision?: string;
    type?: "model" | "dataset";
  } | null>(null);

  const [queue, setQueue] = useState<QueueResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [copiedBadgeId, setCopiedBadgeId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const copyJobBadge = async (job: ArchiveJob) => {
    const [org, repo] = job.repoId.split("/");
    const badgeUrl =
      org && repo
        ? `https://nostrface.co/badge/${job.type === "dataset" ? "datasets" : "models"}/${encodeURIComponent(org)}/${encodeURIComponent(repo)}.svg`
        : job.infoHash
          ? `https://nostrface.co/badge/${job.infoHash}.svg`
          : "";
    if (!badgeUrl) return;
    const pageUrl = job.url.startsWith("http") ? job.url : `https://nostrface.co${job.url}`;
    const md = `[![Archived on NostrFace](${badgeUrl})](${pageUrl})`;
    try {
      await navigator.clipboard.writeText(md);
      setCopiedBadgeId(job.id);
      setTimeout(() => setCopiedBadgeId((cur) => (cur === job.id ? null : cur)), 1500);
    } catch {
      /* denied */
    }
  };

  const onion =
    typeof window !== "undefined" && window.location.hostname.toLowerCase().endsWith(".onion");
  const apiBase =
    typeof window !== "undefined" &&
    !onion &&
    window.location.hostname !== "nostrface.co" &&
    !window.location.hostname.endsWith(".nostrface.co") &&
    window.location.hostname !== "localhost" &&
    window.location.hostname !== "127.0.0.1"
      ? "https://nostrface.co"
      : "";

  const fetchQueue = useCallback(async () => {
    if (onion) {
      setLoading(false);
      return;
    }
    try {
      const res = await fetch(`${apiBase}/api/archive/queue`, { cache: "no-store" });
      if (!res.ok) throw new Error(t("browse.archive.errorHttp", { status: res.status }));
      const data = (await res.json()) as QueueResponse;
      if (!data.ok) throw new Error(t("browse.archive.errorArchiver"));
      setQueue(data);
      setLoadErr(null);
    } catch (err) {
      setLoadErr(err instanceof Error ? err.message : t("browse.archive.errorUnreachable"));
    } finally {
      setLoading(false);
    }
  }, [apiBase, onion, t]);

  const tabTier = useTabActivityTier();
  const prevTierRef = useRef<TabActivityTier | null>(null);

  useEffect(() => {
    const prevTier = prevTierRef.current;
    prevTierRef.current = tabTier;
    if (onion || tabTier === "paused") return;
    if (prevTier === null || prevTier === "paused") {
      void fetchQueue();
    }
    const intervalMs = tabTier === "quiet" ? 20_000 : 4_000;
    const id = setInterval(() => void fetchQueue(), intervalMs);
    return () => clearInterval(id);
  }, [fetchQueue, onion, tabTier]);

  const isMagnetInput = urlInput.trim().toLowerCase().startsWith("magnet:?");
  const isSpaceInput =
    repoType === "space" ||
    /(?:huggingface\.co|hf\.co)\/spaces\//i.test(urlInput.trim()) ||
    urlInput.trim().toLowerCase().startsWith("spaces/");

  const enqueueArchive = async (
    payload: { url: string; type: "model" | "dataset" | "space"; revision: string },
    opts?: { clearInput?: boolean; retryJobId?: string },
  ) => {
    const submittingMagnet = payload.url.trim().toLowerCase().startsWith("magnet:?");
    if (opts?.retryJobId) {
      setRetryingId(opts.retryJobId);
    } else {
      setSubmitting(true);
    }
    setFeedback({
      tone: "info",
      message: submittingMagnet
        ? t("browse.archive.checkingMagnet")
        : t("browse.archive.checkingMeta", { url: payload.url }),
    });
    try {
      const res = await fetch(`${apiBase}/api/archive/enqueue`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setFeedback({
          tone: "danger",
          message: data?.error || t("browse.job.submitFailed", { status: res.status }),
          subfolders: Array.isArray(data?.subfolders) ? data.subfolders : undefined,
          repoId: typeof data?.repoId === "string" ? data.repoId : undefined,
          revision: typeof data?.revision === "string" ? data.revision : undefined,
          type: data?.type === "dataset" ? "dataset" : "model",
        });
        return;
      }
      if (data.status === "already_archived") {
        setFeedback({
          tone: "ok",
          message: t("browse.archive.already", {
            revision: String(data.existing?.revision || data.existing?.infoHash || "").slice(0, 12),
          }),
          link: data.existing?.url,
        });
      } else if (data.status === "running") {
        setFeedback({
          tone: "info",
          message: t("browse.archive.alreadyStreaming", { repo: data.job?.repoId ?? "" }),
        });
      } else {
        setFeedback({
          tone: "ok",
          message:
            data.job?.kind === "space"
              ? `Queued Space ${data.job?.repoId ?? ""} (d=${data.job?.dTag ?? "space"}) for NIP-5A Nsite mirroring.`
              : data.job?.kind === "magnet"
                ? t("browse.archive.enqueuedMagnet", {
                    name: data.job?.displayName || data.job?.repoId || "",
                    btih: String(data.job?.infoHash || "").slice(0, 12),
                  })
                : t("browse.job.enqueued", {
                    name: data.job?.repoId ?? "",
                    size: humanSize(data.job?.bytesTotal || 0),
                    files: data.job?.filesTotal || 0,
                  }),
        });
        if (opts?.clearInput) setUrlInput("");
      }
      void fetchQueue();
    } catch (err) {
      setFeedback({
        tone: "danger",
        message: err instanceof Error ? err.message : t("browse.archive.networkError"),
      });
    } finally {
      if (opts?.retryJobId) {
        setRetryingId((cur) => (cur === opts.retryJobId ? null : cur));
      } else {
        setSubmitting(false);
      }
    }
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed) return;
    await enqueueArchive(
      {
        url: trimmed,
        type: repoType,
        revision: trimmed.toLowerCase().startsWith("magnet:?") ? "" : revision.trim() || "main",
      },
      { clearInput: true },
    );
  };

  const retryJob = async (job: ArchiveJob) => {
    if (job.kind === "magnet" && job.magnetUri) {
      await enqueueArchive({ url: job.magnetUri, type: job.type, revision: "" }, { retryJobId: job.id });
    } else if (job.kind === "space" || job.type === "space") {
      const baseRepo = job.hfRepoId || job.repoId;
      await enqueueArchive(
        { url: `https://huggingface.co/spaces/${baseRepo}`, type: "space", revision: job.revision || "main" },
        { retryJobId: job.id },
      );
    } else {
      const rev = job.revision || "main";
      const baseRepo = job.hfRepoId || job.repoId;
      const url = job.subpath
        ? `https://huggingface.co/${job.type === "dataset" ? "datasets/" : ""}${baseRepo}/tree/${rev}/${job.subpath}`
        : baseRepo;
      await enqueueArchive({ url, type: job.type, revision: rev }, { retryJobId: job.id });
    }
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  const actives = queue?.actives ?? (queue?.active ? [queue.active] : []);
  const queued = queue?.queued ?? [];
  const history = queue?.history ?? [];
  const totalShown = actives.length + queued.length + history.length;
  const supersededKeys = new Set<string>([
    ...actives.map((j) => `${j.type}:${j.repoId.toLowerCase()}`),
    ...queued.map((j) => `${j.type}:${j.repoId.toLowerCase()}`),
    ...history
      .filter((j) => j.status === "completed")
      .map((j) => `${j.type}:${j.repoId.toLowerCase()}`),
  ]);

  return (
    <main className="mx-auto max-w-[1040px] px-4 sm:px-6 py-8 sm:py-12 space-y-6">
      {/* Header */}
      <header className="text-center space-y-3 max-w-2xl mx-auto">
        <div className="inline-flex items-center gap-2 rounded border border-edge-strong bg-panel-subtle px-2.5 py-1 font-mono text-[10px] uppercase tracking-widest text-primary">
          <HardDrive className="w-3 h-3" aria-hidden="true" />
          {t("browse.archive.kicker")}
        </div>
        <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-ink">
          {t("browse.archive.title")}
        </h1>
        <p className="font-mono text-xs sm:text-sm text-ink-dim leading-relaxed">
          {t("browse.archive.introLead")}{" "}
          <strong className="text-ink">{t("browse.archive.introSubfolder")}</strong>{" "}
          (<code className="text-ink">{t("browse.archive.introCode")}</code>
          {t("browse.archive.introRest")}
        </p>
      </header>

      {/* Enqueue Form */}
      <Panel className="p-4 sm:p-5 space-y-3">
        {onion ? (
          <div className="rounded border border-warn/40 bg-warn-tint p-3 font-mono text-xs text-warn">
            {t("browse.archive.onionLead")}{" "}
            <code className="text-ink">{t("browse.archive.onionCmd")}</code>{" "}
            {t("browse.archive.onionTail")}{" "}
            <code className="text-ink">{t("browse.archive.onionHost")}</code>
            {t("browse.archive.onionAfter")}
          </div>
        ) : (
          <form onSubmit={onSubmit} className="space-y-3">
            <div className="flex flex-col sm:flex-row gap-2.5">
              <input
                type="text"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder={t("browse.archive.urlPlaceholder")}
                aria-label={t("browse.archive.urlAria")}
                className={`${inputClass} flex-1 min-w-0`}
                disabled={submitting}
              />
              <div className="flex flex-wrap sm:flex-nowrap gap-2 shrink-0">
                <select
                  value={repoType}
                  onChange={(e) => setRepoType(e.target.value as "model" | "dataset" | "space")}
                  aria-label={t("browse.archive.repoType")}
                  className="ow-select ow-select-lg flex-1 sm:flex-none sm:w-32 bg-panel-subtle"
                  disabled={submitting}
                >
                  <option value="model">{t("browse.type.model")}</option>
                  <option value="dataset">{t("browse.type.dataset")}</option>
                  <option value="space">Space (Nsite)</option>
                </select>
                {!isMagnetInput && !isSpaceInput && (
                  <input
                    type="text"
                    value={revision}
                    onChange={(e) => setRevision(e.target.value)}
                    placeholder={t("browse.archive.revisionPlaceholder")}
                    aria-label={t("browse.archive.revisionAria")}
                    className={`${inputClass} flex-1 sm:flex-none sm:w-24`}
                    disabled={submitting}
                  />
                )}
                <Button
                  type="submit"
                  variant="primary"
                  className="w-full sm:w-auto whitespace-nowrap shrink-0"
                  disabled={submitting || !urlInput.trim()}
                >
                  {submitting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
                      {t("browse.job.checking")}
                    </>
                  ) : (
                    <>
                      <Plus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      {t("browse.archive.enqueue")}
                    </>
                  )}
                </Button>
              </div>
            </div>

            {isMagnetInput && !feedback && (
              <div className="rounded border border-info/40 bg-info-tint px-3 py-1.5 font-mono text-[11px] text-info">
                {t("browse.archive.magnetDetected")}
              </div>
            )}

            {isSpaceInput && !isMagnetInput && !feedback && (
              <div className="rounded border border-primary/40 bg-primary-tint px-3 py-1.5 font-mono text-[11px] text-primary">
                Static Hugging Face Spaces (and configured docker-snapshot Spaces like harness-hub/harness-leaderboard) are mirrored to Blossom + NIP-5A Nsite (≤ 200 files, ≤ 100 MiB).
              </div>
            )}

            {feedback && (
              <div
                className={`rounded border px-3 py-2 font-mono text-xs space-y-2.5 ${
                  feedback.tone === "ok"
                    ? "border-ok/40 bg-ok-tint text-ok"
                    : feedback.tone === "info"
                      ? "border-info/40 bg-info-tint text-info"
                      : "border-danger/40 bg-danger-tint text-danger"
                }`}
              >
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <span className="break-words">{feedback.message}</span>
                  {feedback.link && (
                    feedback.link.startsWith("http") ? (
                      <a
                        href={feedback.link}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-semibold underline shrink-0"
                      >
                        {t("browse.archive.open")}
                        <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                      </a>
                    ) : (
                      <Link
                        to={feedback.link}
                        className="inline-flex items-center gap-1 font-semibold underline shrink-0"
                      >
                        {t("browse.archive.open")}
                        <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                      </Link>
                    )
                  )}
                </div>
                {feedback.subfolders && feedback.subfolders.length > 0 && (
                  <div className="space-y-1.5 pt-2 border-t border-danger/25">
                    <div className="text-[11px] text-ink-dim">
                      One-click archive a single subfolder ({feedback.subfolders.filter((s) => s.fits).length}/{feedback.subfolders.length} fit under limit):
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {feedback.subfolders.map((sf) => (
                        <button
                          key={sf.subpath}
                          type="button"
                          disabled={!sf.fits || submitting}
                          onClick={() =>
                            void enqueueArchive(
                              {
                                url: sf.url,
                                type: feedback.type || "model",
                                revision: feedback.revision || "main",
                              },
                              { clearInput: true },
                            )
                          }
                          className={`inline-flex items-center gap-1.5 rounded border px-2 py-1 text-[11px] transition-colors ${
                            sf.fits
                              ? "border-edge-strong bg-panel text-ink hover:border-primary hover:text-primary cursor-pointer"
                              : "border-edge bg-panel-subtle text-ink-faint opacity-55 cursor-not-allowed"
                          }`}
                          title={sf.fits ? `Archive ${sf.subpath}` : `${sf.subpath} exceeds size limit`}
                        >
                          <span className="font-semibold">{sf.subpath}</span>
                          <span className="text-ink-faint tabular-nums">
                            {humanSize(sf.bytes)} · {sf.files}f
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="flex items-center justify-between gap-2 flex-wrap font-mono text-[11px] text-ink-faint">
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-ok" aria-hidden="true" />
                {t("browse.archive.priority")}
              </span>
              <Link to="/publish" className="text-primary hover:underline">
                {t("browse.archive.publishInstead")}
              </Link>
            </div>
          </form>
        )}
      </Panel>

      {/* Trending Auto-Archiver Status */}
      {queue && (
        <div className="flex items-center justify-between gap-3 flex-wrap rounded border border-edge bg-panel px-4 py-2.5 font-mono text-[11px]">
          <div className="flex items-center gap-2 flex-wrap text-ink-dim">
            <Flame className="w-3.5 h-3.5 text-warn shrink-0" aria-hidden="true" />
            <span className="font-semibold text-ink">{t("browse.archive.trendingLabel")}</span>
            <Badge tone={queue.trending.enabled ? "verified" : "unverified"}>
              {queue.trending.enabled ? t("browse.archive.active") : t("browse.archive.paused")}
            </Badge>
            <span>
              {t("browse.archive.poll", {
                minutes: Math.round(queue.trending.intervalMs / 60_000),
                when: queue.trending.lastRunAt ? relativeTime(queue.trending.lastRunAt) : "—",
              })}
            </span>
          </div>
          <button
            type="button"
            onClick={() => void fetchQueue()}
            className="inline-flex items-center gap-1 text-ink-faint hover:text-primary cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" aria-hidden="true" />
            {t("browse.archive.refresh")}
          </button>
        </div>
      )}

      {/* Active Streaming Lanes (Fast Lane <= 20 GB + Heavy Lane > 20 GB) */}
      {actives.length > 0 && (
        <div className="space-y-3">
          {actives.map((job) => {
            const pct =
              job.bytesTotal > 0
                ? Math.min(100, (job.bytesDone / job.bytesTotal) * 100)
                : 0;
            return (
              <Panel key={job.id} className="p-4 sm:p-5 border-primary/50 space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 min-w-0 flex-wrap">
                    <Activity className="w-4 h-4 text-primary animate-pulse shrink-0" aria-hidden="true" />
                    <span className="font-mono text-sm font-bold text-ink break-all">{job.repoId}</span>
                    <Badge tone="verified">{t("browse.archive.streaming")}</Badge>
                    {job.lane && (
                      <Badge
                        tone={
                          job.lane === "space"
                            ? "verified"
                            : job.lane === "magnet"
                              ? "wot"
                              : job.lane === "fast"
                                ? "info"
                                : "claimed"
                        }
                      >
                        {job.lane === "space"
                          ? "Space"
                          : job.lane === "magnet"
                            ? t("browse.lane.magnet")
                            : job.lane === "fast"
                              ? t("browse.lane.fast")
                              : t("browse.lane.heavy")}
                      </Badge>
                    )}
                    <Badge tone={job.source === "trending" || job.source === "refresh" ? "wot" : "info"}>
                      {job.source === "trending"
                        ? t("browse.archive.trending")
                        : job.source === "refresh"
                          ? t("browse.archive.sourceRefresh")
                          : t("browse.archive.user")}
                    </Badge>
                  </div>
                  <span className="font-mono text-xs text-primary tabular-nums">
                    {job.kind === "space" && job.bytesTotal === 0
                      ? `d=${job.dTag || "space"}`
                      : job.kind === "magnet" && job.bytesTotal === 0
                        ? `btih:${String(job.infoHash || "").slice(0, 12)}`
                        : job.mbPerSec > 0
                          ? `${job.mbPerSec.toFixed(1)} MiB/s`
                          : t("browse.job.connecting")}
                  </span>
                </div>

                <div className="space-y-1.5">
                  <div className="h-2 w-full rounded bg-panel-subtle border border-edge overflow-hidden">
                    <div
                      className={`h-full bg-primary transition-all duration-500 ${(job.kind === "magnet" || job.kind === "space") && job.bytesTotal === 0 ? "animate-pulse" : ""}`}
                      style={{ width: `${(job.kind === "magnet" || job.kind === "space") && job.bytesTotal === 0 ? 35 : pct.toFixed(1)}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 flex-wrap font-mono text-[11px] text-ink-dim">
                    <span className="tabular-nums">
                      {job.kind === "magnet" && job.filesTotal === 0
                        ? t("browse.archive.magnetMeta", {
                            type: t(job.type === "dataset" ? "browse.type.datasetLower" : "browse.type.modelLower"),
                            btih: String(job.infoHash || "").slice(0, 12),
                          })
                        : `${humanSize(job.bytesDone)} / ${humanSize(job.bytesTotal)} (${pct.toFixed(1)}%) · ${job.filesDone}/${job.filesTotal} ${t("browse.unit.files")}${job.cachedBytes ? ` · ${humanSize(job.cachedBytes)} ${t("browse.unit.reused")}` : ""}`}
                    </span>
                    {job.currentFile && (
                      <span className="text-ink-faint break-all">{job.currentFile}</span>
                    )}
                  </div>
                </div>
              </Panel>
            );
          })}
        </div>
      )}

      {/* Live Archival Queue & Completed History */}
      <Panel className="p-4 sm:p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-display text-base font-bold text-ink">{t("browse.archive.queueTitle")}</h2>
          <span className="font-mono text-xs text-ink-faint tabular-nums">
            {queue
              ? t("browse.archive.stats", {
                  running: queue.stats.running,
                  queued: queue.stats.queued,
                  completed: queue.stats.completed,
                })
              : t("browse.archive.jobs", { count: totalShown })}
          </span>
        </div>

        {loading && (
          <div className="py-8 text-center font-mono text-xs text-ink-faint">
            {t("browse.archive.loading")}
          </div>
        )}

        {!loading && loadErr && (
          <div className="rounded border border-danger/40 bg-danger-tint p-3 font-mono text-xs text-danger">
            {loadErr}
          </div>
        )}

        {!loading && !loadErr && queued.length === 0 && history.length === 0 && actives.length === 0 && (
          <div className="py-8 text-center font-mono text-xs text-ink-faint">
            {t("browse.archive.idle")}
          </div>
        )}

        {/* Queued jobs */}
        {queued.length > 0 && (
          <div className="space-y-2">
            <div className="font-mono text-[10px] uppercase tracking-widest text-ink-faint">
              {t("browse.archive.waiting", { count: queued.length })}
            </div>
            <div className="space-y-2">
              {queued.map((job, idx) => (
                <div
                  key={job.id}
                  className="flex items-center justify-between gap-3 flex-wrap rounded border border-edge bg-panel-subtle px-3.5 py-2.5"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-[10px] text-ink-faint">#{idx + 1}</span>
                      <span className="font-mono text-xs font-semibold text-ink break-all">
                        {job.repoId}
                      </span>
                      {job.kind === "space" && (
                        <Badge tone="verified">Space</Badge>
                      )}
                      {job.kind === "magnet" && (
                        <Badge tone="wot">{t("browse.lane.magnet")}</Badge>
                      )}
                      <Badge tone={job.source === "trending" || job.source === "refresh" ? "wot" : "info"}>
                        {job.source === "trending"
                          ? t("browse.archive.trending")
                          : job.source === "refresh"
                            ? t("browse.archive.sourceRefresh")
                            : t("browse.archive.user")}
                      </Badge>
                    </div>
                    <div className="font-mono text-[11px] text-ink-faint">
                      {job.kind === "space" && job.filesTotal === 0
                        ? `space · d=${job.dTag || "space"} · NIP-5A Nsite`
                        : job.kind === "magnet" && job.filesTotal === 0
                          ? t("browse.archive.magnetMeta", {
                              type: t(job.type === "dataset" ? "browse.type.datasetLower" : "browse.type.modelLower"),
                              btih: String(job.infoHash || job.commitSha || "").slice(0, 12),
                            })
                          : t("browse.job.meta", {
                              type: job.type === "space" ? "space" : t(job.type === "dataset" ? "browse.type.datasetLower" : "browse.type.modelLower"),
                              revision: job.commitSha.slice(0, 12),
                              files: job.filesTotal,
                              size: humanSize(job.bytesTotal),
                            })}
                    </div>
                  </div>
                  <span className="inline-flex items-center gap-1 rounded border border-edge-strong bg-panel px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-ink-dim">
                    <Clock className="w-3 h-3" aria-hidden="true" />
                    {t("browse.archive.queued")}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Completed / Failed History */}
        {history.length > 0 && (
          <div className="space-y-2">
            <div className="font-mono text-[10px] uppercase tracking-widest text-ink-faint">
              {t("browse.archive.recent", { count: history.length })}
            </div>
            <div className="space-y-2">
              {history.map((job) => {
                const ok = job.status === "completed";
                const inner = (
                  <div className="flex items-center justify-between gap-3 flex-wrap rounded border border-edge bg-panel-subtle hover:border-edge-strong px-3.5 py-2.5 transition-colors">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono text-xs font-semibold text-ink break-all">
                          {job.repoId}
                        </span>
                        {job.kind === "space" && (
                          <Badge tone="verified">Space</Badge>
                        )}
                        {job.kind === "magnet" && (
                          <Badge tone="wot">{t("browse.lane.magnet")}</Badge>
                        )}
                        {(job.source === "trending" || job.source === "refresh") && (
                          <span className="inline-flex items-center gap-0.5 font-mono text-[10px] text-ink-faint">
                            {job.source === "refresh" ? (
                              <RefreshCw className="w-2.5 h-2.5 text-warn" aria-hidden="true" />
                            ) : (
                              <Sparkles className="w-2.5 h-2.5 text-warn" aria-hidden="true" />
                            )}
                            {t(
                              job.source === "refresh"
                                ? "browse.archive.sourceRefresh"
                                : "browse.archive.trending",
                            )}
                          </span>
                        )}
                      </div>
                      <div className="font-mono text-[11px] text-ink-faint">
                        {t("browse.job.meta", {
                          type: job.type === "space" ? "space" : t(job.type === "dataset" ? "browse.type.datasetLower" : "browse.type.modelLower"),
                          revision: job.commitSha.slice(0, 12),
                          files: job.filesTotal,
                          size: humanSize(job.bytesTotal),
                        })} · {job.completedAt ? relativeTime(job.completedAt) : "—"}
                        {!!job.cachedBytes && ` · ${humanSize(job.cachedBytes)} ${t("browse.unit.reused")}`}
                      </div>
                      {!ok && job.error && (
                        <div className="font-mono text-[11px] text-danger break-words pt-0.5">
                          {job.error}
                        </div>
                      )}
                    </div>
                    {ok ? (
                      <div className="flex items-center gap-2 shrink-0">
                        {job.kind !== "space" && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              void copyJobBadge(job);
                            }}
                            className="inline-flex items-center gap-1 rounded border border-edge-strong bg-panel px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-ink-dim hover:border-primary hover:text-primary transition-colors cursor-pointer"
                            title={t("browse.archive.copyBadgeTitle")}
                          >
                            {copiedBadgeId === job.id ? (
                              <Check className="w-3 h-3 text-ok" aria-hidden="true" />
                            ) : (
                              <Award className="w-3 h-3 text-primary" aria-hidden="true" />
                            )}
                            {copiedBadgeId === job.id ? t("browse.archive.copiedBadge") : t("browse.archive.copyBadge")}
                          </button>
                        )}
                        <span className="inline-flex items-center gap-1 rounded border border-ok/40 bg-ok-tint px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-ok">
                          <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                          {t("browse.archive.completed")}
                        </span>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 shrink-0">
                        {!onion && !supersededKeys.has(`${job.type}:${job.repoId.toLowerCase()}`) && (
                          <button
                            type="button"
                            disabled={retryingId === job.id || submitting}
                            onClick={() => void retryJob(job)}
                            className="inline-flex items-center gap-1 rounded border border-edge-strong bg-panel px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-ink-dim hover:border-primary hover:text-primary disabled:opacity-50 transition-colors cursor-pointer"
                            title={t("browse.archive.retryTitle", { repo: job.repoId })}
                          >
                            {retryingId === job.id ? (
                              <Loader2 className="w-3 h-3 animate-spin text-primary" aria-hidden="true" />
                            ) : (
                              <RefreshCw className="w-3 h-3 text-primary" aria-hidden="true" />
                            )}
                            {retryingId === job.id ? t("browse.archive.retrying") : t("browse.archive.retry")}
                          </button>
                        )}
                        <span className="inline-flex items-center gap-1 rounded border border-danger/40 bg-danger-tint px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-danger">
                          <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                          {t("browse.archive.failed")}
                        </span>
                      </div>
                    )}
                  </div>
                );
                return ok ? (
                  job.url.startsWith("http") ? (
                    <a
                      key={job.id}
                      href={job.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block"
                    >
                      {inner}
                    </a>
                  ) : (
                    <Link key={job.id} to={job.url} className="block">
                      {inner}
                    </Link>
                  )
                ) : (
                  <div key={job.id}>{inner}</div>
                );
              })}
            </div>
          </div>
        )}
      </Panel>
    </main>
  );
}
