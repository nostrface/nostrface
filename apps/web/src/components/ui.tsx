/**
 * OpenWeights v2 UI primitives — Archive Dashboard × Terminal Identity.
 * Crisp 4px corners, 1px hairline borders, JetBrains Mono data/labels,
 * Space Grotesk display headings, full light/dark CSS token support.
 */
import {
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type InputHTMLAttributes,
  type ReactNode,
} from "react";
import { Check, Copy } from "lucide-react";
import type { HealthClass } from "@nostrface/core";
import { tCount, useT } from "../lib/i18n";

export function Button({
  variant = "primary",
  size = "md",
  className = "",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger" | "amber";
  size?: "sm" | "md";
}) {
  const base =
    "inline-flex items-center justify-center gap-1.5 rounded font-mono font-semibold uppercase tracking-wider transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-bg disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap";
  const sizes = {
    sm: "px-2.5 py-1.5 text-[11px]",
    md: "px-4 py-2 text-xs",
  };
  const variants: Record<string, string> = {
    primary: "ow-btn-primary bg-primary text-on-primary hover:bg-primary-hover ow-glow",
    secondary:
      "ow-btn-secondary border border-edge-strong bg-panel-subtle text-ink hover:border-primary hover:text-primary",
    ghost: "border border-transparent text-ink-dim hover:bg-panel-elevated hover:text-ink active:translate-y-px",
    danger: "border border-danger/50 bg-danger-tint text-danger hover:bg-danger hover:text-on-primary active:translate-y-px",
    amber: "border border-warn/50 bg-warn-tint text-warn hover:bg-warn hover:text-on-primary active:translate-y-px",
  };
  return <button className={`${base} ${sizes[size]} ${variants[variant]} ${className}`} {...rest} />;
}

export function Panel({
  className = "",
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={`rounded border border-edge bg-panel ${className}`}>
      {children}
    </div>
  );
}

/** Alias kept for drop-in compatibility. */
export const Card = Panel;

export function Badge({
  tone,
  className = "",
  title,
  children,
}: {
  tone: "verified" | "wot" | "claimed" | "unverified" | "info" | "danger" | "model" | "dataset";
  className?: string;
  title?: string;
  children: ReactNode;
}) {
  const tones: Record<string, string> = {
    verified: "border-ok/50 bg-ok-tint text-ok",
    wot: "border-info/50 bg-info-tint text-info",
    claimed: "border-warn/50 bg-warn-tint text-warn",
    unverified: "border-warn/50 bg-warn-tint text-warn",
    danger: "border-danger/50 bg-danger-tint text-danger",
    info: "border-edge-strong bg-panel-elevated text-ink-dim",
    model: "border-edge-strong bg-panel-subtle text-ink-dim",
    dataset: "border-info/50 bg-info-tint text-info",
  };
  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider whitespace-nowrap ${tones[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export function Chip({
  children,
  tone = "default",
  className = "",
  title,
}: {
  children: ReactNode;
  tone?: "default" | "primary" | "info" | "warn" | "danger";
  className?: string;
  title?: string;
}) {
  const tones: Record<string, string> = {
    default: "border-edge bg-panel-subtle text-ink-dim",
    primary: "border-primary/40 bg-primary-tint text-primary",
    info: "border-info/40 bg-info-tint text-info",
    warn: "border-warn/40 bg-warn-tint text-warn",
    danger: "border-danger/40 bg-danger-tint text-danger",
  };
  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wide whitespace-nowrap ${tones[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export function StatusDot({
  state,
}: {
  state: "online" | "connecting" | "offline";
}) {
  const colors: Record<string, string> = {
    online: "bg-ok",
    connecting: "bg-warn ow-pulse",
    offline: "bg-danger",
  };
  return (
    <span
      className={`inline-block h-2 w-2 rounded-full shrink-0 ${colors[state]}`}
      aria-hidden="true"
    />
  );
}

export function LoadingLine({ text }: { text: string }) {
  return (
    <div className="inline-flex items-center gap-2 font-mono text-xs text-ink-dim">
      <span className="inline-block h-2 w-2 rounded-full bg-primary ow-pulse" aria-hidden="true" />
      {text}
    </div>
  );
}

export const inputClass =
  "w-full rounded border border-edge-strong bg-panel-subtle px-3 py-2 text-xs text-ink placeholder:text-ink-faint focus:outline-none focus:border-primary transition-colors";

export function MonoInput({
  className = "",
  ...rest
}: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={`${inputClass} font-mono ${className}`} {...rest} />;
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  ariaLabel,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: ReactNode }[];
  ariaLabel?: string;
}) {
  return (
    <div
      className="inline-flex items-center rounded border border-edge bg-panel-subtle p-0.5 gap-0.5"
      role="group"
      aria-label={ariaLabel}
    >
      {options.map((o) => {
        const active = value === o.value;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(o.value)}
            className={`inline-flex items-center gap-1.5 rounded-[3px] px-2.5 py-1 font-mono text-[11px] font-semibold uppercase tracking-wider transition-colors cursor-pointer whitespace-nowrap ${
              active
                ? "bg-primary text-on-primary"
                : "text-ink-dim hover:text-ink hover:bg-panel-elevated"
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** Accessible single-row horizontal tablist with APG roving tabIndex + arrow/Home/End keyboard contract (WCAG 1.4.1 & 2.1.1). */
export function Tabs<T extends string>({
  value,
  onChange,
  options,
  ariaLabel,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: ReactNode }[];
  ariaLabel: string;
}) {
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (options.length === 0) return;
    const idx = Math.max(
      0,
      options.findIndex((o) => o.value === value),
    );
    let nextIdx = -1;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % options.length;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + options.length) % options.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = options.length - 1;
    if (nextIdx < 0) return;
    e.preventDefault();
    onChange(options[nextIdx].value);
    const tabs = e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    tabs[nextIdx]?.focus();
  };
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      onKeyDown={onKeyDown}
      className="flex items-center gap-1 border-b border-edge overflow-x-auto"
    >
      {options.map((o) => {
        const active = value === o.value;
        return (
          <button
            key={o.value}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(o.value)}
            className={`ow-tab shrink-0 px-3 py-2.5 font-mono text-xs font-semibold uppercase tracking-wider transition-colors cursor-pointer whitespace-nowrap ${
              active ? "text-primary" : "text-ink-dim hover:text-ink"
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** KPI tile matching the C+A archive dashboard mockup, driven strictly by real values. */
export function StatTile({
  label,
  value,
  sub,
  tone = "text-ink",
  icon,
  bars,
  barTone = "bg-primary",
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: string;
  icon?: ReactNode;
  /** Optional real series (e.g. 5–7 daily counts); rendered as mini bars. */
  bars?: number[];
  barTone?: string;
}) {
  const maxBar = bars && bars.length > 0 ? Math.max(...bars, 1) : 1;
  return (
    <Panel className="p-3.5 flex flex-col justify-between gap-2 min-w-0">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[10px] font-semibold uppercase tracking-widest text-ink-faint truncate">
          {label}
        </span>
        {icon && <span className="text-ink-faint shrink-0">{icon}</span>}
      </div>
      <div className={`font-display text-2xl font-bold leading-none tracking-tight ${tone}`}>
        {value}
      </div>
      <div className="flex items-end justify-between gap-2 min-h-[16px]">
        {bars && bars.length > 0 ? (
          <div className="flex items-end gap-[3px] h-3.5" aria-hidden="true">
            {bars.map((v, i) => {
              const pct = v === 0 ? 18 : Math.max(24, Math.round((v / maxBar) * 100));
              return (
                <span
                  key={i}
                  className={`w-1 rounded-[1px] ${v === 0 ? "bg-edge-strong" : barTone}`}
                  style={{ height: `${pct}%` }}
                />
              );
            })}
          </div>
        ) : (
          <span />
        )}
        {sub && (
          <span className="font-mono text-[10px] text-ink-faint truncate text-right">{sub}</span>
        )}
      </div>
    </Panel>
  );
}

/** Stacked horizontal survival bar (immortal / vulnerable / endangered / unknown). */
export function SurvivalBar({
  immortal,
  vulnerable,
  endangered,
  unknown,
  heightClass = "h-2",
}: {
  immortal: number;
  vulnerable: number;
  endangered: number;
  unknown: number;
  heightClass?: string;
}) {
  const total = immortal + vulnerable + endangered + unknown;
  const pct = (n: number) => (total > 0 ? `${(n / total) * 100}%` : "0%");
  return (
    <div
      className={`flex w-full overflow-hidden rounded-[2px] bg-panel-elevated border border-edge ${heightClass}`}
      aria-hidden="true"
    >
      {immortal > 0 && <div className="bg-ok" style={{ width: pct(immortal) }} />}
      {vulnerable > 0 && <div className="bg-warn" style={{ width: pct(vulnerable) }} />}
      {endangered > 0 && <div className="bg-danger" style={{ width: pct(endangered) }} />}
      {unknown > 0 && <div className="bg-ink-faint/40" style={{ width: pct(unknown) }} />}
    </div>
  );
}

/** Map real seeder count to 0–10 discrete pixel blocks (log-tiered so healthy swarms still show scale). */
function seederBlocks(seeders: number): number {
  if (seeders <= 0) return 0;
  if (seeders === 1) return 1;
  if (seeders === 2) return 2;
  if (seeders <= 4) return 3;
  if (seeders <= 7) return 4;
  if (seeders <= 9) return 5;
  if (seeders <= 24) return 6;
  if (seeders <= 49) return 7;
  if (seeders <= 99) return 8;
  if (seeders <= 249) return 9;
  return 10;
}

/** Retro pixelated `[██████░░░░]` block-and-dither swarm health bar. */
export function AsciiHealthBar({
  seeders,
  health,
  unknown = false,
  mode = "pct",
  blocks = 10,
}: {
  seeders: number;
  health: HealthClass | null;
  unknown?: boolean;
  /** "pct" shows right-aligned %, "seeders" shows "118 seeders", "none" hides trailing text. */
  mode?: "pct" | "seeders" | "none";
  blocks?: number;
}) {
  const t = useT();
  const active = !unknown && Boolean(health);
  const filled = active
    ? Math.round((seederBlocks(seeders) / 10) * blocks)
    : 0;
  const pct = active ? Math.round((filled / blocks) * 100) : 0;

  const fillColor =
    health === "immortal"
      ? "bg-ok"
      : health === "vulnerable"
        ? "bg-warn"
        : health === "endangered"
          ? "bg-danger"
          : "bg-ink-faint/40";
  const textColor =
    health === "immortal"
      ? "text-ok"
      : health === "vulnerable"
        ? "text-warn"
        : health === "endangered"
          ? "text-danger"
          : "text-ink-faint";

  return (
    <div className="ow-health-bar inline-flex items-center gap-2 font-mono text-xs leading-none">
      <div className={`inline-flex items-center gap-[2px] ${textColor}`} aria-hidden="true">
        <span className="select-none font-semibold text-sm leading-none">[</span>
        <div className="inline-flex items-center gap-[1.5px] py-[1px]">
          {Array.from({ length: blocks }).map((_, i) =>
            i < filled ? (
              <span
                key={i}
                style={{ "--ow-i": i } as CSSProperties}
                className={`ow-bar-block inline-block w-[7px] h-[13px] ${fillColor}`}
              />
            ) : (
              <span
                key={i}
                className="inline-block w-[7px] h-[13px] ow-pixel-dither"
              />
            ),
          )}
        </div>
        <span className="select-none font-semibold text-sm leading-none">]</span>
      </div>
      {mode === "pct" && (
        <span className={`font-semibold tabular-nums text-[11px] ${textColor}`}>
          {!active ? "—" : `${pct}%`}
        </span>
      )}
      {mode === "seeders" && (
        <span className={`font-medium tabular-nums text-xs whitespace-nowrap ${textColor}`}>
          {!active
            ? t("shell.health.unscraped")
            : tCount("shell.health.seeders", seeders, { formatted: seeders.toLocaleString() })}
        </span>
      )}
    </div>
  );
}

/** Monospace copyable CLI command bar (`$ ow download ...`). */
export function CopyCommand({
  command,
  compact = false,
  wrap = false,
  className = "",
}: {
  command: string;
  compact?: boolean;
  wrap?: boolean;
  className?: string;
}) {
  const t = useT();
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const copied = copyState === "copied";
  const doCopy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopyState("copied");
      setTimeout(() => setCopyState("idle"), 1500);
    } catch {
      setCopyState("failed");
      setTimeout(() => setCopyState("idle"), 2000);
    }
  };
  return (
    <div
      className={`ow-copy-box flex ${wrap ? "items-start" : "items-center"} gap-2 rounded border border-edge-strong bg-panel-subtle font-mono ${
        copied ? "ow-copied-flash" : ""
      } ${compact ? "px-2 py-1 text-[11px]" : "px-3 py-2 text-xs"} ${className}`}
    >
      <span className="text-primary select-none shrink-0">$</span>
      <code
        className={`flex-1 min-w-0 ${wrap ? "break-all whitespace-pre-wrap" : "truncate"} text-ink`}
        title={command}
      >
        {command}
      </code>
      <button
        type="button"
        onClick={doCopy}
        className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider hover:text-primary hover:bg-panel-elevated active:translate-y-px transition-colors shrink-0 cursor-pointer ${
          copyState === "copied"
            ? "text-ok"
            : copyState === "failed"
              ? "text-danger"
              : "text-ink-dim"
        }`}
        aria-label={t("shell.copy.commandAria", { command })}
        title={t("shell.copy.command")}
      >
        {copied ? <Check className="w-3.5 h-3.5 text-ok" /> : <Copy className="w-3.5 h-3.5" />}
        {!compact && (
          <span>
            {copyState === "copied"
              ? t("shell.copy.copied")
              : copyState === "failed"
                ? "Failed"
                : t("shell.copy.copy")}
          </span>
        )}
      </button>
      <span className="sr-only" role="status" aria-live="polite">
        {copyState === "copied"
          ? t("shell.copy.copied")
          : copyState === "failed"
            ? "Copy failed"
            : ""}
      </span>
    </div>
  );
}
