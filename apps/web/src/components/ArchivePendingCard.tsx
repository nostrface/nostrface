/**
 * ArchivePendingCard — Shown on /<org>/<repo> (or /datasets/<org>/<repo>) when
 * a repository isn't indexed on Nostr relays yet. Checks /api/archive/queue:
 *  - If currently streaming or queued: displays live progress / queue position
 *    and auto-reloads as soon as archival completes.
 *  - If not queued yet: offers a 1-click "Archive Now" button right on the page.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  ExternalLink,
  HardDrive,
  Loader2,
  Plus,
} from "lucide-react";
import { Badge, Button, Panel } from "./ui";
import { humanSize } from "../lib/format";
import { useT } from "../lib/i18n";
import { type TabActivityTier, useTabActivityTier } from "../lib/tabActivity";

interface QueueJob {
  id: string;
  repoId: string;
  type: "model" | "dataset";
  commitSha: string;
  source: "user" | "trending" | "refresh";
  lane?: "fast" | "heavy";
  status: "queued" | "running" | "completed" | "failed";
  filesTotal: number;
  filesDone: number;
  bytesTotal: number;
  bytesDone: number;
  cachedBytes?: number;
  currentFile: string | null;
  mbPerSec: number;
  infoHash: string | null;
  url: string;
  error: string | null;
}

interface QueueData {
  ok: boolean;
  active: QueueJob | null;
  actives?: QueueJob[];
  queued: QueueJob[];
  history: QueueJob[];
}

export default function ArchivePendingCard({
  modelId,
  routeType,
}: {
  modelId: string;
  routeType?: "model" | "dataset";
}) {
  const t = useT();
  const effectiveType: "model" | "dataset" = routeType === "dataset" ? "dataset" : "model";
  const [job, setJob] = useState<QueueJob | null>(null);
  const [queuePos, setQueuePos] = useState<number | null>(null);
  const [checkingQueue, setCheckingQueue] = useState(true);
  const [enqueuing, setEnqueuing] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ tone: "info" | "ok" | "danger"; text: string } | null>(null);

  const onion =
    typeof window !== "undefined" && window.location.hostname.toLowerCase().endsWith(".onion");

  const pollQueue = useCallback(async () => {
    if (onion) {
      setCheckingQueue(false);
      return;
    }
    try {
      const res = await fetch("/api/archive/queue", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as QueueData;
      if (!data.ok) return;

      const want = modelId.toLowerCase();
      const actives = data.actives ?? (data.active ? [data.active] : []);
      const activeHit = actives.find(
        (j) => j.repoId.toLowerCase() === want && (!routeType || j.type === effectiveType),
      );
      if (activeHit) {
        setJob(activeHit);
        setQueuePos(null);
        return;
      }
      const qIdx = (data.queued ?? []).findIndex(
        (j) => j.repoId.toLowerCase() === want && (!routeType || j.type === effectiveType),
      );
      if (qIdx >= 0) {
        setJob(data.queued[qIdx]);
        setQueuePos(qIdx + 1);
        return;
      }
      const histHit = (data.history ?? []).find(
        (j) => j.repoId.toLowerCase() === want && (!routeType || j.type === effectiveType),
      );
      if (histHit) {
        setJob(histHit);
        setQueuePos(null);
        return;
      }
      setJob(null);
      setQueuePos(null);
    } catch {
      /* queue temporarily unreachable */
    } finally {
      setCheckingQueue(false);
    }
  }, [modelId, routeType, effectiveType, onion]);

  const tabTier = useTabActivityTier();
  const prevTierRef = useRef<TabActivityTier | null>(null);

  useEffect(() => {
    const prevTier = prevTierRef.current;
    prevTierRef.current = tabTier;
    if (onion || tabTier === "paused") return;
    if (prevTier === null || prevTier === "paused") {
      void pollQueue();
    }
    const intervalMs = tabTier === "quiet" ? 20_000 : 4_000;
    const id = setInterval(() => void pollQueue(), intervalMs);
    return () => clearInterval(id);
  }, [pollQueue, onion, tabTier]);

  const handleEnqueue = async () => {
    setEnqueuing(true);
    setStatusMsg({ tone: "info", text: t("browse.pending.checkingMeta", { modelId }) });
    try {
      const res = await fetch("/api/archive/enqueue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: modelId, type: effectiveType, revision: "main" }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setStatusMsg({ tone: "danger", text: data?.error || t("browse.job.submitFailed", { status: res.status }) });
        return;
      }
      if (data.status === "already_archived") {
        setStatusMsg({ tone: "ok", text: t("browse.pending.already") });
        window.location.reload();
        return;
      }
      setStatusMsg({
        tone: "ok",
        text: t("browse.job.enqueued", {
          name: modelId,
          size: humanSize(data.job?.bytesTotal || 0),
          files: data.job?.filesTotal || 0,
        }),
      });
      void pollQueue();
    } catch (err) {
      setStatusMsg({
        tone: "danger",
        text: err instanceof Error ? err.message : t("browse.pending.networkError"),
      });
    } finally {
      setEnqueuing(false);
    }
  };

  const hfUrl =
    effectiveType === "dataset"
      ? `https://huggingface.co/datasets/${modelId}`
      : `https://huggingface.co/${modelId}`;

  return (
    <Panel className="p-6 sm:p-8 max-w-2xl mx-auto space-y-5">
      <div className="space-y-2">
        <div className="flex items-center gap-2 flex-wrap font-mono text-[10px] uppercase tracking-widest">
          <Badge tone={job?.status === "running" ? "verified" : job?.status === "queued" ? "claimed" : "info"}>
            <HardDrive className="w-3 h-3" aria-hidden="true" />
            {job?.status === "running"
              ? t("browse.pending.archiving")
              : job?.status === "queued"
                ? queuePos
                  ? t("browse.pending.inQueuePos", { position: queuePos })
                  : t("browse.pending.inQueue")
                : job?.status === "completed"
                  ? t("browse.pending.published")
                  : t("browse.pending.notYet")}
          </Badge>
          {job?.lane && (
            <Badge tone={job.lane === "fast" ? "info" : "claimed"}>
              {job.lane === "fast" ? t("browse.lane.fast") : t("browse.lane.heavy")}
            </Badge>
          )}
        </div>
        <h1 className="font-display text-2xl sm:text-3xl font-bold text-ink break-words">
          {modelId}
        </h1>
      </div>

      {checkingQueue ? (
        <div className="flex items-center gap-2 font-mono text-xs text-ink-dim">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-primary" aria-hidden="true" />
          {t("browse.pending.checkingQueue")}
        </div>
      ) : job?.status === "running" ? (
        <div className="space-y-3 rounded border border-primary/40 bg-panel-subtle p-4">
          <div className="flex items-center justify-between gap-2 flex-wrap font-mono text-xs">
            <span className="inline-flex items-center gap-2 text-ink font-semibold">
              <Activity className="w-4 h-4 text-primary animate-pulse" aria-hidden="true" />
              {t("browse.pending.streaming")}
            </span>
            <span className="text-primary tabular-nums">
              {job.mbPerSec > 0 ? `${job.mbPerSec.toFixed(1)} MiB/s` : t("browse.job.connecting")}
            </span>
          </div>
          {(() => {
            const pct = job.bytesTotal > 0 ? Math.min(100, (job.bytesDone / job.bytesTotal) * 100) : 0;
            return (
              <div className="space-y-1.5">
                <div className="h-2 w-full rounded bg-panel border border-edge overflow-hidden">
                  <div
                    className="h-full bg-primary transition-all duration-500"
                    style={{ width: `${pct.toFixed(1)}%` }}
                  />
                </div>
                <div className="flex items-center justify-between gap-2 flex-wrap font-mono text-[11px] text-ink-dim">
                  <span className="tabular-nums">
                    {humanSize(job.bytesDone)} / {humanSize(job.bytesTotal)} ({pct.toFixed(1)}%) ·{" "}
                    {job.filesDone}/{job.filesTotal} {t("browse.unit.files")}
                    {!!job.cachedBytes && ` · ${humanSize(job.cachedBytes)} ${t("browse.unit.reused")}`}
                  </span>
                  {job.currentFile && (
                    <span className="text-ink-faint break-all">{job.currentFile}</span>
                  )}
                </div>
              </div>
            );
          })()}
          <p className="font-mono text-[11px] text-ink-faint">
            {t("browse.pending.verify")}
          </p>
        </div>
      ) : job?.status === "queued" ? (
        <div className="space-y-2.5 rounded border border-edge-strong bg-panel-subtle p-4 font-mono text-xs">
          <div className="flex items-center gap-2 text-ink font-semibold">
            <Clock className="w-4 h-4 text-warn shrink-0" aria-hidden="true" />
            {queuePos
              ? t("browse.pending.queuedPos", { position: queuePos })
              : t("browse.pending.queued")}
          </div>
          <div className="text-ink-dim">
            {t("browse.job.meta", {
              type: t(job.type === "dataset" ? "browse.type.datasetLower" : "browse.type.modelLower"),
              revision: job.commitSha.slice(0, 12),
              files: job.filesTotal,
              size: humanSize(job.bytesTotal),
            })}
          </div>
          <p className="text-[11px] text-ink-faint">
            {t("browse.pending.workerBefore")}{" "}
            <code className="text-ink-dim">kind:2003</code>{" "}
            {t("browse.pending.workerAfter")}
          </p>
        </div>
      ) : job?.status === "completed" ? (
        <div className="space-y-3 rounded border border-ok/40 bg-ok-tint p-4 font-mono text-xs text-ok">
          <div className="flex items-center gap-2 font-semibold">
            <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            {t("browse.pending.complete")}
          </div>
          <Button variant="primary" size="sm" onClick={() => window.location.reload()}>
            {t("browse.pending.loadPage")}
          </Button>
        </div>
      ) : (
        <div className="space-y-3">
          {job?.status === "failed" && job.error && (
            <div className="flex items-start gap-2 rounded border border-danger/40 bg-danger-tint p-3 font-mono text-xs text-danger">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{t("browse.pending.failedPrefix", { error: job.error })}</span>
            </div>
          )}
          <p className="font-mono text-xs text-ink-dim leading-relaxed">
            {t("browse.pending.explainBefore")}{" "}
            <code className="text-ink">kind:2003</code>{" "}
            {t("browse.pending.explainMid")}{" "}
            <code className="text-ink">{modelId}</code>
            {t("browse.pending.explainAfter")}
          </p>
          {!onion && (
            <div className="flex items-center gap-2.5 flex-wrap">
              <Button variant="primary" onClick={handleEnqueue} disabled={enqueuing}>
                {enqueuing ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    {t("browse.job.checking")}
                  </>
                ) : (
                  <>
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    {t("browse.pending.archiveNow", { modelId })}
                  </>
                )}
              </Button>
              <a
                href={hfUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel-subtle px-3 py-2 font-mono text-xs font-semibold text-ink-dim hover:border-primary hover:text-primary transition-colors"
              >
                {t("browse.pending.viewHf")}
                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              </a>
            </div>
          )}
        </div>
      )}

      {statusMsg && (
        <div
          className={`rounded border px-3 py-2 font-mono text-xs ${
            statusMsg.tone === "ok"
              ? "border-ok/40 bg-ok-tint text-ok"
              : statusMsg.tone === "info"
                ? "border-info/40 bg-info-tint text-info"
                : "border-danger/40 bg-danger-tint text-danger"
          }`}
        >
          {statusMsg.text}
        </div>
      )}

      <div className="flex items-center justify-between gap-3 flex-wrap pt-3 border-t border-edge font-mono text-xs">
        <Link to="/archive" className="inline-flex items-center gap-1 text-primary font-semibold hover:underline">
          {t("browse.pending.viewQueue")}
          <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
        </Link>
        <Link to="/discover" className="text-ink-dim hover:text-primary transition-colors">
          {t("browse.pending.browse")}
        </Link>
      </div>
    </Panel>
  );
}
