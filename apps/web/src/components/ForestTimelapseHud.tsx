/**
 * ForestTimelapseHud — Broadcast-grade End-of-Year 3D Forest Time-Lapse overlay
 * (`/discover/3d?timelapse=1`).
 *
 * Designed both for interactive exploration (scrubbable slider, clickable
 * `DEC 01 — DEC 26` drop-cadence squares, play/pause, duration toggle) and for
 * zero-clutter 60fps screen-capture ("Cinema" mode hides surrounding chrome so
 * the 3D Pandora trees + broadcast lower-third record cleanly for X).
 */
import { Film, Pause, Play, RotateCcw, Sparkles, X } from "lucide-react";
import {
  DECEMBER_DROP_DAYS,
  type TimelapseBeat,
  type TimelapseFrameEvaluation,
} from "../lib/flagshipDrops";
import { humanSize } from "../lib/format";
import { useT } from "../lib/i18n";

export type TimelapseDurationSec = 14 | 20 | 30;

interface ForestTimelapseHudProps {
  evaluation: TimelapseFrameEvaluation;
  beats: readonly TimelapseBeat[];
  playing: boolean;
  cinema: boolean;
  durationSec: TimelapseDurationSec;
  onTogglePlay: () => void;
  onRestart: () => void;
  onScrub: (nextPlayhead: number) => void;
  onCycleDuration: () => void;
  onToggleCinema: () => void;
  onExit: () => void;
}

const DROP_DAY_SET = new Set<number>(DECEMBER_DROP_DAYS);
const MAX_SCALE_PARAMS_B = 2660; // 2.66T River-1-Base reference scale

export function ForestTimelapseHud({
  evaluation,
  beats,
  playing,
  cinema,
  durationSec,
  onTogglePlay,
  onRestart,
  onScrub,
  onCycleDuration,
  onToggleCinema,
  onExit,
}: ForestTimelapseHudProps) {
  const t = useT();
  const {
    playhead,
    isFinale,
    activeBeat,
    unlockedCount,
    totalFlagships,
    unlockedOpenLicenseCount,
    currentDayOfMonth,
  } = evaluation;

  const atEnd = playhead >= 0.998 && !playing;
  const activeSpec = activeBeat?.shockwave.spec ?? null;
  const activeSw = activeBeat?.shockwave ?? null;

  // Jump to the first flagship beat matching a clicked calendar day (1..26)
  const jumpToDay = (day: number) => {
    const match = beats.find((b) => b.shockwave.spec.dayOfMonth === day);
    if (match) onScrub(Math.min(0.99, match.eruptAt + 0.004));
  };

  return (
    <div className="pointer-events-none absolute inset-0 z-30 flex flex-col justify-between p-3 sm:p-5 select-none">
      {/* Top Broadcast Header: Title + Live KPIs + 01..26 Drop Cadence Strip */}
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-start sm:justify-between">
        <div className="pointer-events-auto max-w-xl rounded-lg border border-emerald-400/30 bg-[#04110d]/86 px-3.5 py-3 shadow-2xl backdrop-blur-md space-y-2.5">
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-widest text-emerald-300">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
                {t("timelapse.headerKicker")}
              </div>
              <div className="font-display text-lg sm:text-2xl font-extrabold tracking-tight text-white leading-tight">
                {t("timelapse.headerTitle").split(" ").slice(0, 2).join(" ")}{" "}
                <span className="text-emerald-400">
                  {t("timelapse.headerTitle").split(" ").slice(2).join(" ") || ""}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0 font-mono">
              <div className="rounded border border-white/12 bg-black/35 px-2.5 py-1 text-center">
                <div className="text-sm sm:text-base font-bold text-white tabular-nums">
                  {unlockedCount}
                  <span className="text-slate-400 text-xs">/{totalFlagships || 13}</span>
                </div>
                <div className="text-[9px] uppercase tracking-wider text-slate-400">
                  {t("flagship.kpi.flagships")}
                </div>
              </div>
              <div className="hidden sm:block rounded border border-emerald-400/30 bg-emerald-500/10 px-2.5 py-1 text-center">
                <div className="text-sm sm:text-base font-bold text-emerald-300 tabular-nums">
                  {unlockedOpenLicenseCount}/{Math.max(1, unlockedCount)}
                </div>
                <div className="text-[9px] uppercase tracking-wider text-emerald-200/75">
                  {t("flagship.kpi.openLic")}
                </div>
              </div>
              <div className="hidden md:block rounded border border-emerald-400/30 bg-emerald-500/10 px-2.5 py-1 text-center">
                <div className="text-sm sm:text-base font-bold text-emerald-300 tabular-nums">
                  100%
                </div>
                <div className="text-[9px] uppercase tracking-wider text-emerald-200/75">
                  {t("flagship.kpi.context")}
                </div>
              </div>
            </div>
          </div>

          {/* 01..26 Drop Cadence Strip */}
          <div className="space-y-1">
            <div className="flex items-center justify-between font-mono text-[9.5px] uppercase tracking-widest text-slate-400">
              <span>{t("flagship.cadenceLabel")}</span>
              <span className="text-emerald-300 font-semibold">
                {isFinale ? "DEC 01 — DEC 31 · 12 LABS" : `DEC ${String(currentDayOfMonth).padStart(2, "0")}`}
              </span>
            </div>
            <div className="grid grid-cols-[repeat(16,minmax(0,1fr))] sm:flex sm:items-center gap-1">
              {Array.from({ length: 31 }, (_, i) => i + 1).map((day) => {
                const isDropDay = DROP_DAY_SET.has(day);
                const isUnlocked = isDropDay && (isFinale || day <= currentDayOfMonth);
                const isCurrent = !isFinale && isDropDay && day === currentDayOfMonth;
                if (!isDropDay) {
                  return (
                    <span
                      key={day}
                      className="h-4 sm:flex-1 rounded-[3px] border border-white/6 bg-white/[0.03]"
                      aria-hidden="true"
                    />
                  );
                }
                return (
                  <button
                    key={day}
                    type="button"
                    onClick={() => jumpToDay(day)}
                    className={`h-4 sm:flex-1 min-w-[18px] rounded-[3px] font-mono text-[9px] font-bold tabular-nums transition-colors cursor-pointer ${
                      isCurrent
                        ? "bg-emerald-300 text-[#03130d] ring-1 ring-white"
                        : isUnlocked
                          ? "bg-emerald-500/85 text-[#03130d] hover:bg-emerald-400"
                          : "border border-emerald-400/30 bg-emerald-500/10 text-emerald-300/60 hover:border-emerald-300"
                    }`}
                    title={`Jump to DEC ${String(day).padStart(2, "0")}`}
                  >
                    {day}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Top-Right Compact Transport Controls */}
        <div className="pointer-events-auto flex items-center gap-1.5 self-end sm:self-start rounded-lg border border-white/15 bg-[#04110d]/84 px-2 py-1.5 shadow-xl backdrop-blur-md font-mono text-xs">
          <button
            type="button"
            onClick={atEnd ? onRestart : onTogglePlay}
            className="inline-flex items-center gap-1.5 rounded bg-emerald-400 px-2.5 py-1 font-semibold text-[#03130d] hover:bg-emerald-300 transition-colors cursor-pointer"
          >
            {atEnd ? (
              <>
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                {t("timelapse.replay")}
              </>
            ) : playing ? (
              <>
                <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                {t("timelapse.pause")}
              </>
            ) : (
              <>
                <Play className="w-3.5 h-3.5" aria-hidden="true" />
                {t("timelapse.play")}
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onCycleDuration}
            className="rounded border border-white/15 bg-white/5 px-2 py-1 text-[11px] text-slate-200 hover:border-emerald-400 hover:text-emerald-300 tabular-nums transition-colors cursor-pointer"
            title={t("timelapse.speedTitle")}
          >
            {durationSec}s
          </button>

          <button
            type="button"
            onClick={onToggleCinema}
            aria-pressed={cinema}
            aria-label={t("timelapse.cinema")}
            className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] transition-colors cursor-pointer ${
              cinema
                ? "border-emerald-400/70 bg-emerald-500/20 text-emerald-200 font-semibold"
                : "border-white/15 bg-white/5 text-slate-300 hover:border-emerald-400"
            }`}
            title={t("timelapse.cinemaTitle")}
          >
            <Film className="w-3 h-3" aria-hidden="true" />
            <span className="hidden sm:inline">{t("timelapse.cinema")}</span>
          </button>

          <button
            type="button"
            onClick={onExit}
            aria-label={t("timelapse.exit")}
            title={t("timelapse.exit")}
            className="inline-flex items-center gap-1 rounded border border-white/15 bg-white/5 px-2 py-1 text-[11px] text-slate-300 hover:border-rose-400/70 hover:text-rose-200 transition-colors cursor-pointer"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">{t("timelapse.exit")}</span>
          </button>
        </div>
      </div>

      {/* Bottom Broadcast Lower-Third: Active Flagship Card OR Grand Finale Summary + Scrubber */}
      <div className="mx-auto w-full max-w-2xl space-y-2">
        {isFinale ? (
          <div className="pointer-events-auto rounded-lg border border-emerald-400/55 bg-[#04110d]/90 px-4 py-3.5 shadow-2xl backdrop-blur-md space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap font-mono text-[10px] uppercase tracking-widest text-emerald-300">
              <span className="inline-flex items-center gap-1.5 font-semibold">
                <Sparkles className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
                {t("timelapse.finaleKicker")}
              </span>
              <span className="text-slate-300">nostrface.co</span>
            </div>
            <div className="font-display text-base sm:text-xl font-bold text-white leading-snug">
              {t("timelapse.finaleTitle")}
            </div>
            <div className="font-mono text-[11px] text-slate-300 leading-relaxed">
              {t("timelapse.finaleSub")}
            </div>
          </div>
        ) : (
          activeSpec &&
          activeSw && (
            <div className="pointer-events-auto rounded-lg border border-emerald-400/45 bg-[#04110d]/88 px-4 py-3 shadow-2xl backdrop-blur-md space-y-2.5">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <span className="shrink-0 rounded border border-emerald-400/40 bg-emerald-500/20 px-2.5 py-1.5 font-mono text-xs font-bold uppercase tracking-wider text-emerald-300">
                    {activeSpec.dateLabel}
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-display text-lg sm:text-xl font-bold text-white truncate">
                        {activeSpec.displayName}
                      </span>
                      {activeSpec.isNew && (
                        <span className="rounded-full bg-emerald-400 px-2 py-0.5 font-mono text-[9.5px] font-bold uppercase tracking-wider text-[#03130d]">
                          {t("flagship.newBadge")}
                        </span>
                      )}
                      {activeSw.forkCount > 0 && (
                        <span className="rounded border border-sky-400/40 bg-sky-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-sky-200">
                          {t("flagship.forksBloom", { count: activeSw.forkCount })}
                        </span>
                      )}
                    </div>
                    <div className="font-mono text-xs text-slate-300 truncate mt-0.5">
                      <span className="text-slate-200 font-semibold">{activeSpec.lab}</span>
                      <span className="mx-1.5 text-white/30">·</span>
                      <span>{activeSpec.archSummary}</span>
                      {activeSw.baseRow && activeSw.baseRow.m.totalSize > 0 && (
                        <>
                          <span className="mx-1.5 text-white/30">·</span>
                          <span className="text-slate-400">
                            {humanSize(activeSw.baseRow.m.totalSize)}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                {/* License Badge + Scale Bar */}
                <div className="flex flex-col items-end gap-1.5 shrink-0">
                  <span
                    className={`rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider ${
                      activeSpec.isOpenLicense
                        ? "border-emerald-400/55 bg-emerald-500/18 text-emerald-300"
                        : "border-amber-400/55 bg-amber-500/15 text-amber-300"
                    }`}
                  >
                    {activeSpec.licenseLabel}
                  </span>
                  <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
                    <span className="text-slate-200 font-semibold">{activeSpec.scaleLabel}</span>
                    <div
                      className="relative h-2 w-20 sm:w-28 overflow-hidden rounded-full bg-white/10"
                      aria-label={t("flagship.moeBarAria", {
                        active: `${activeSpec.activeParamsB}B`,
                        total: activeSpec.scaleLabel,
                      })}
                    >
                      <div
                        className={`h-full rounded-full ${
                          activeSpec.isOpenLicense ? "bg-emerald-400/80" : "bg-amber-400/80"
                        }`}
                        style={{
                          width: `${Math.max(8, Math.min(100, (activeSpec.totalParamsB / MAX_SCALE_PARAMS_B) * 100))}%`,
                        }}
                      />
                      {activeSpec.isMoe && (
                        <div
                          className="absolute inset-y-0 left-0 rounded-full bg-white"
                          style={{
                            width: `${Math.max(4, Math.min(100, (activeSpec.activeParamsB / MAX_SCALE_PARAMS_B) * 100))}%`,
                          }}
                        />
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )
        )}

        {/* Scrubbable Progress Strip + Watermark */}
        <div className="pointer-events-auto flex items-center gap-3 rounded-md border border-white/12 bg-[#04110d]/82 px-3 py-1.5 backdrop-blur-md font-mono text-[10px] text-slate-300">
          <span className="shrink-0 font-semibold text-emerald-300">nostrface.co</span>
          <input
            type="range"
            min={0}
            max={1000}
            value={Math.round(playhead * 1000)}
            onChange={(e) => onScrub(Number(e.target.value) / 1000)}
            aria-label={t("timelapse.scrubAria")}
            className="h-1.5 flex-1 cursor-pointer accent-emerald-400"
          />
          <span className="hidden sm:inline shrink-0 uppercase tracking-wider text-slate-400">
            OPEN WEIGHTS ARE FREE SPEECH
          </span>
        </div>
      </div>
    </div>
  );
}
