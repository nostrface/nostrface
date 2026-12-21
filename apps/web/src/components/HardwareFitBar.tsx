/**
 * HardwareFitBar — compact "Fits Your Rig" pill strip for Search, Discover, and Trending.
 * Cumulative consumer/workstation tiers (<= usable VRAM/unified memory with ~15% KV headroom)
 * plus Datacenter (256 GB+).
 */
import { Cpu, X } from "lucide-react";
import { HARDWARE_TIERS, type HardwareTierId } from "../lib/hardware";
import { useT } from "../lib/i18n";

export default function HardwareFitBar({
  value,
  counts,
  onChange,
  compact = false,
}: {
  value: HardwareTierId | null;
  counts: Record<HardwareTierId, number>;
  onChange: (next: HardwareTierId | null) => void;
  compact?: boolean;
}) {
  const t = useT();
  return (
    <div
      role="group"
      aria-label={t("browse.hw.aria")}
      className={`flex items-center gap-1.5 flex-wrap ${compact ? "" : "rounded border border-edge bg-panel/70 px-3 py-2"}`}
    >
      <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-widest text-ink-faint mr-1">
        <Cpu className="w-3.5 h-3.5 text-primary shrink-0" aria-hidden="true" />
        {t("browse.hw.title")}
      </span>

      {HARDWARE_TIERS.map((tier) => {
        const active = value === tier.id;
        const count = counts[tier.id] ?? 0;
        return (
          <button
            key={tier.id}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(active ? null : tier.id)}
            title={
              tier.maxWeightBytes
                ? t("browse.hw.tooltipCumulative", {
                    ram: tier.ramLabel,
                    rig: t(tier.labelKey),
                  })
                : t("browse.hw.tooltipDatacenter")
            }
            className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 font-mono text-[11px] transition-colors cursor-pointer ${
              active
                ? "border-primary bg-primary-tint text-primary font-semibold"
                : "border-edge bg-panel-subtle text-ink-dim hover:border-edge-strong hover:text-ink"
            }`}
          >
            <span>{t(tier.shortKey)}</span>
            <span className={`text-[10px] tabular-nums ${active ? "text-primary/90" : "text-ink-faint"}`}>
              {count.toLocaleString()}
            </span>
          </button>
        );
      })}

      {value && (
        <button
          type="button"
          onClick={() => onChange(null)}
          className="inline-flex items-center gap-1 rounded border border-edge px-2 py-1 font-mono text-[10px] text-ink-faint hover:border-primary hover:text-primary transition-colors cursor-pointer"
          aria-label={t("browse.hw.clear")}
        >
          <X className="w-3 h-3" aria-hidden="true" />
          {t("browse.hw.clear")}
        </button>
      )}
    </div>
  );
}
