/**
 * Stitch-styled Blueprint Schematic Panel (`SCHEMATIC // ...` + `LIVE_SIGNAL`)
 * with theme-aware inline SVG vector diagrams for all 12 NostrFace dossiers.
 * Uses NostrFace's light-dark() CSS variables (--ow-*) for crisp Light & Dark rendering.
 */
import { useT } from "../lib/i18n";

export default function GuideDiagram({
  slug,
  title,
  figure,
  transport,
  caption,
}: {
  slug: string;
  title: string;
  figure: string;
  transport: string;
  caption: string;
}) {
  const t = useT();
  return (
    <figure className="rounded border border-edge-strong bg-panel overflow-hidden">
      {/* Top Blueprint Chrome */}
      <div className="px-4 py-2 bg-panel-subtle border-b border-edge flex items-center justify-between gap-2 flex-wrap font-mono text-[11px]">
        <span className="text-ink-dim font-semibold tracking-wider">{title}</span>
        <span className="inline-flex items-center gap-1.5 text-primary font-semibold tracking-wider">
          <span className="w-1.5 h-1.5 rounded-full bg-primary animate-pulse" aria-hidden="true" />
          {t("guide.diagram.liveSignal")}
        </span>
      </div>

      {/* SVG Canvas */}
      <div className="p-3 sm:p-4 bg-panel-subtle/60 overflow-x-auto">
        <div className="min-w-[600px]">{renderSvg(slug, t)}</div>
      </div>

      {/* Bottom Figure + Caption Chrome */}
      <figcaption className="border-t border-edge bg-panel px-4 py-2.5 space-y-1">
        <div className="flex items-center justify-between gap-2 flex-wrap font-mono text-[10px] uppercase tracking-widest text-ink-faint">
          <span>{figure}</span>
          <span className="text-ink-dim">{transport}</span>
        </div>
        <p className="font-mono text-[11px] text-ink-dim leading-relaxed">{caption}</p>
      </figcaption>
    </figure>
  );
}

function renderSvg(slug: string, t: (key: string) => string) {
  switch (slug) {
    case "what-are-open-weights":
      return (
        <svg viewBox="0 0 820 210" className="w-full h-auto block" role="img" aria-label={t("guide.diagram.what-are-open-weights.aria")}>
          <rect x="1" y="1" width="818" height="208" rx="8" fill="var(--ow-bg)" stroke="var(--ow-edge)" />

          {/* Left: Closed API */}
          <rect x="24" y="24" width="366" height="162" rx="6" fill="var(--ow-panel)" stroke="var(--ow-danger)" strokeDasharray="5 3" />
          <text x="44" y="50" fill="var(--ow-danger)" fontFamily="var(--font-mono)" fontSize="10.5" fontWeight="700">{t("guide.diagram.what-are-open-weights.t0")}</text>
          <text x="44" y="78" fill="var(--ow-ink)" fontSize="14" fontWeight="700">{t("guide.diagram.what-are-open-weights.t1")}</text>
          <text x="44" y="106" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10.5">{t("guide.diagram.what-are-open-weights.t2")}</text>
          <text x="44" y="128" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10.5">{t("guide.diagram.what-are-open-weights.t3")}</text>
          <text x="44" y="150" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10.5">{t("guide.diagram.what-are-open-weights.t4")}</text>
          <text x="44" y="172" fill="var(--ow-danger)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.what-are-open-weights.t5")}</text>

          {/* Right: Open Weights */}
          <rect x="430" y="24" width="366" height="162" rx="6" fill="var(--ow-panel)" stroke="var(--ow-primary)" strokeWidth="1.6" />
          <text x="450" y="50" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="10.5" fontWeight="700">{t("guide.diagram.what-are-open-weights.t6")}</text>
          <text x="450" y="78" fill="var(--ow-ink)" fontSize="14" fontWeight="700">{t("guide.diagram.what-are-open-weights.t7")}</text>
          <text x="450" y="106" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="10.5">{t("guide.diagram.what-are-open-weights.t8")}</text>
          <text x="450" y="128" fill="var(--ow-ink)" fontFamily="var(--font-mono)" fontSize="10.5">{t("guide.diagram.what-are-open-weights.t9")}</text>
          <text x="450" y="150" fill="var(--ow-ink)" fontFamily="var(--font-mono)" fontSize="10.5">{t("guide.diagram.what-are-open-weights.t10")}</text>
          <text x="450" y="172" fill="var(--ow-info)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.what-are-open-weights.t11")}</text>
        </svg>
      );

    case "why-decentralization":
      return (
        <svg viewBox="0 0 820 214" className="w-full h-auto block" role="img" aria-label={t("guide.diagram.why-decentralization.aria")}>
          <rect x="1" y="1" width="818" height="212" rx="8" fill="var(--ow-bg)" stroke="var(--ow-edge)" />

          {/* Left: Centralized Hub */}
          <rect x="24" y="24" width="318" height="166" rx="6" fill="var(--ow-panel)" stroke="var(--ow-danger)" />
          <text x="183" y="48" textAnchor="middle" fill="var(--ow-danger)" fontFamily="var(--font-mono)" fontSize="10" fontWeight="700">{t("guide.diagram.why-decentralization.t0")}</text>
          <rect x="78" y="66" width="210" height="54" rx="5" fill="var(--ow-danger-tint)" stroke="var(--ow-danger)" />
          <text x="183" y="89" textAnchor="middle" fill="var(--ow-danger)" fontSize="12.5" fontWeight="700">{t("guide.diagram.why-decentralization.t1")}</text>
          <text x="183" y="108" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="9.5">{t("guide.diagram.why-decentralization.t2")}</text>
          <text x="183" y="144" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.why-decentralization.t3")}</text>
          <text x="183" y="164" textAnchor="middle" fill="var(--ow-danger)" fontFamily="var(--font-mono)" fontSize="10.5" fontWeight="700">{t("guide.diagram.why-decentralization.t4")}</text>

          {/* Arrow */}
          <line x1="348" y1="107" x2="394" y2="107" stroke="var(--ow-primary)" strokeWidth="2" />
          <polygon points="394,102 404,107 394,112" fill="var(--ow-primary)" />

          {/* Right: NostrFace Unbundled Mesh */}
          <rect x="410" y="24" width="386" height="166" rx="6" fill="var(--ow-panel)" stroke="var(--ow-primary)" strokeWidth="1.6" />
          <text x="603" y="48" textAnchor="middle" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="10" fontWeight="700">{t("guide.diagram.why-decentralization.t5")}</text>
          <rect x="428" y="62" width="166" height="50" rx="5" fill="var(--ow-bg)" stroke="var(--ow-primary)" />
          <text x="511" y="83" textAnchor="middle" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="10.5" fontWeight="700">{t("guide.diagram.why-decentralization.t6")}</text>
          <text x="511" y="100" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="9.5">{t("guide.diagram.why-decentralization.t7")}</text>

          <rect x="612" y="62" width="166" height="50" rx="5" fill="var(--ow-bg)" stroke="var(--ow-info)" />
          <text x="695" y="83" textAnchor="middle" fill="var(--ow-info)" fontFamily="var(--font-mono)" fontSize="10.5" fontWeight="700">{t("guide.diagram.why-decentralization.t8")}</text>
          <text x="695" y="100" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="9.5">{t("guide.diagram.why-decentralization.t9")}</text>

          <rect x="428" y="124" width="166" height="50" rx="5" fill="var(--ow-bg)" stroke="var(--ow-warn)" />
          <text x="511" y="145" textAnchor="middle" fill="var(--ow-warn)" fontFamily="var(--font-mono)" fontSize="10.5" fontWeight="700">{t("guide.diagram.why-decentralization.t10")}</text>
          <text x="511" y="162" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="9.5">{t("guide.diagram.why-decentralization.t11")}</text>

          <rect x="612" y="124" width="166" height="50" rx="5" fill="var(--ow-bg)" stroke="var(--ow-ok)" />
          <text x="695" y="145" textAnchor="middle" fill="var(--ow-ok)" fontFamily="var(--font-mono)" fontSize="10.5" fontWeight="700">{t("guide.diagram.why-decentralization.t12")}</text>
          <text x="695" y="162" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="9.5">{t("guide.diagram.why-decentralization.t13")}</text>
        </svg>
      );

    case "what-is-nostr":
      return (
        <svg viewBox="0 0 820 206" className="w-full h-auto block" role="img" aria-label={t("guide.diagram.what-is-nostr.aria")}>
          <rect x="1" y="1" width="818" height="204" rx="8" fill="var(--ow-bg)" stroke="var(--ow-edge)" />

          <rect x="24" y="38" width="194" height="130" rx="6" fill="var(--ow-panel)" stroke="var(--ow-primary)" strokeWidth="1.6" />
          <text x="121" y="64" textAnchor="middle" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="10" fontWeight="700">{t("guide.diagram.what-is-nostr.t0")}</text>
          <text x="121" y="92" textAnchor="middle" fill="var(--ow-ink)" fontSize="13.5" fontWeight="700">{t("guide.diagram.what-is-nostr.t1")}</text>
          <text x="121" y="116" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.what-is-nostr.t2")}</text>
          <text x="121" y="138" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.what-is-nostr.t3")}</text>

          <line x1="218" y1="103" x2="288" y2="103" stroke="var(--ow-primary)" strokeWidth="2" />
          <polygon points="288,98 298,103 288,108" fill="var(--ow-primary)" />
          <text x="255" y="90" textAnchor="middle" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="9.5">{t("guide.diagram.what-is-nostr.t4")}</text>

          <rect x="300" y="28" width="218" height="150" rx="6" fill="var(--ow-panel)" stroke="var(--ow-info)" />
          <text x="409" y="54" textAnchor="middle" fill="var(--ow-info)" fontFamily="var(--font-mono)" fontSize="10" fontWeight="700">{t("guide.diagram.what-is-nostr.t5")}</text>
          <rect x="320" y="68" width="178" height="24" rx="4" fill="var(--ow-bg)" stroke="var(--ow-edge)" />
          <text x="409" y="84" textAnchor="middle" fill="var(--ow-ink)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.what-is-nostr.t6")}</text>
          <rect x="320" y="98" width="178" height="24" rx="4" fill="var(--ow-bg)" stroke="var(--ow-edge)" />
          <text x="409" y="114" textAnchor="middle" fill="var(--ow-ink)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.what-is-nostr.t7")}</text>
          <rect x="320" y="128" width="178" height="24" rx="4" fill="var(--ow-bg)" stroke="var(--ow-edge)" />
          <text x="409" y="144" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.what-is-nostr.t8")}</text>

          <line x1="518" y1="103" x2="588" y2="103" stroke="var(--ow-info)" strokeWidth="2" />
          <polygon points="588,98 598,103 588,108" fill="var(--ow-info)" />

          <rect x="600" y="34" width="196" height="138" rx="6" fill="var(--ow-panel)" stroke="var(--ow-warn)" />
          <text x="698" y="60" textAnchor="middle" fill="var(--ow-warn)" fontFamily="var(--font-mono)" fontSize="10" fontWeight="700">{t("guide.diagram.what-is-nostr.t9")}</text>
          <text x="698" y="88" textAnchor="middle" fill="var(--ow-ink)" fontSize="13" fontWeight="700">{t("guide.diagram.what-is-nostr.t10")}</text>
          <text x="698" y="112" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.what-is-nostr.t11")}</text>
          <text x="698" y="134" textAnchor="middle" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.what-is-nostr.t12")}</text>
          <text x="698" y="154" textAnchor="middle" fill="var(--ow-warn)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.what-is-nostr.t13")}</text>
        </svg>
      );

    case "what-is-nsite":
      return (
        <svg viewBox="0 0 820 206" className="w-full h-auto block" role="img" aria-label={t("guide.diagram.what-is-nsite.aria")}>
          <rect x="1" y="1" width="818" height="204" rx="8" fill="var(--ow-bg)" stroke="var(--ow-edge)" />

          <rect x="24" y="44" width="184" height="118" rx="6" fill="var(--ow-panel)" stroke="var(--ow-edge-strong)" />
          <text x="116" y="70" textAnchor="middle" fill="var(--ow-ink-faint)" fontFamily="var(--font-mono)" fontSize="10" fontWeight="700">{t("guide.diagram.what-is-nsite.t0")}</text>
          <text x="116" y="98" textAnchor="middle" fill="var(--ow-ink)" fontSize="13.5" fontWeight="700">{t("guide.diagram.what-is-nsite.t1")}</text>
          <text x="116" y="122" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.what-is-nsite.t2")}</text>
          <text x="116" y="144" textAnchor="middle" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.what-is-nsite.t3")}</text>

          <path d="M208 84 L280 58" fill="none" stroke="var(--ow-primary)" strokeWidth="1.8" />
          <path d="M208 122 L280 148" fill="none" stroke="var(--ow-info)" strokeWidth="1.8" />

          <rect x="282" y="24" width="234" height="68" rx="6" fill="var(--ow-panel)" stroke="var(--ow-primary)" />
          <text x="399" y="50" textAnchor="middle" fill="var(--ow-primary)" fontSize="12.5" fontWeight="700">{t("guide.diagram.what-is-nsite.t4")}</text>
          <text x="399" y="72" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.what-is-nsite.t5")}</text>

          <rect x="282" y="114" width="234" height="68" rx="6" fill="var(--ow-panel)" stroke="var(--ow-info)" />
          <text x="399" y="140" textAnchor="middle" fill="var(--ow-info)" fontSize="12.5" fontWeight="700">{t("guide.diagram.what-is-nsite.t6")}</text>
          <text x="399" y="162" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.what-is-nsite.t7")}</text>

          <path d="M516 58 L586 96" fill="none" stroke="var(--ow-primary)" strokeWidth="1.8" />
          <path d="M516 148 L586 110" fill="none" stroke="var(--ow-info)" strokeWidth="1.8" />

          <rect x="588" y="34" width="208" height="138" rx="6" fill="var(--ow-panel)" stroke="var(--ow-warn)" strokeWidth="1.5" />
          <text x="692" y="60" textAnchor="middle" fill="var(--ow-warn)" fontFamily="var(--font-mono)" fontSize="10" fontWeight="700">{t("guide.diagram.what-is-nsite.t8")}</text>
          <text x="692" y="88" textAnchor="middle" fill="var(--ow-ink)" fontSize="13" fontWeight="700">{t("guide.diagram.what-is-nsite.t9")}</text>
          <text x="692" y="112" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.what-is-nsite.t10")}</text>
          <text x="692" y="134" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.what-is-nsite.t11")}</text>
          <text x="692" y="156" textAnchor="middle" fill="var(--ow-ok)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.what-is-nsite.t12")}</text>
        </svg>
      );

    case "quickstart":
      return (
        <svg viewBox="0 0 820 226" className="w-full h-auto block" role="img" aria-label={t("guide.diagram.quickstart.aria")}>
          <rect x="1" y="1" width="818" height="224" rx="8" fill="var(--ow-bg)" stroke="var(--ow-edge)" />
          <rect x="24" y="64" width="180" height="98" rx="6" fill="var(--ow-panel)" stroke="var(--ow-primary)" strokeWidth="1.6" />
          <text x="114" y="88" textAnchor="middle" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="9.5" fontWeight="700">{t("guide.diagram.quickstart.t0")}</text>
          <text x="114" y="114" textAnchor="middle" fill="var(--ow-ink)" fontSize="15" fontWeight="700" fontFamily="var(--font-display)">{t("guide.diagram.quickstart.t1")}</text>
          <text x="114" y="138" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.quickstart.t2")}</text>

          <path d="M204 113 L254 113 L254 48 L302 48" fill="none" stroke="var(--ow-primary)" strokeWidth="1.6" strokeDasharray="4 3" />
          <path d="M204 113 L302 113" fill="none" stroke="var(--ow-info)" strokeWidth="2" />
          <path d="M204 113 L254 113 L254 178 L302 178" fill="none" stroke="var(--ow-edge-strong)" strokeWidth="1.6" />
          <circle cx="254" cy="113" r="4" fill="var(--ow-primary)" />
          <circle cx="302" cy="48" r="3.5" fill="var(--ow-primary)" />
          <circle cx="302" cy="113" r="3.5" fill="var(--ow-info)" />
          <circle cx="302" cy="178" r="3.5" fill="var(--ow-warn)" />

          <rect x="310" y="20" width="486" height="56" rx="6" fill="var(--ow-panel)" stroke="var(--ow-primary)" />
          <text x="328" y="42" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="12.5" fontWeight="700">{t("guide.diagram.quickstart.t3")}</text>
          <text x="328" y="62" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10.5">{t("guide.diagram.quickstart.t4")}</text>

          <rect x="310" y="85" width="486" height="56" rx="6" fill="var(--ow-panel)" stroke="var(--ow-info)" />
          <text x="328" y="107" fill="var(--ow-info)" fontFamily="var(--font-mono)" fontSize="12.5" fontWeight="700">{t("guide.diagram.quickstart.t5")}</text>
          <text x="328" y="127" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10.5">{t("guide.diagram.quickstart.t6")}</text>

          <rect x="310" y="150" width="486" height="56" rx="6" fill="var(--ow-panel)" stroke="var(--ow-edge-strong)" />
          <text x="328" y="172" fill="var(--ow-ink)" fontFamily="var(--font-mono)" fontSize="12.5" fontWeight="700">{t("guide.diagram.quickstart.t7")}</text>
          <text x="328" y="192" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10.5">{t("guide.diagram.quickstart.t8")}</text>
        </svg>
      );

    case "bep52-webseed":
      return (
        <svg viewBox="0 0 820 206" className="w-full h-auto block" role="img" aria-label={t("guide.diagram.bep52-webseed.aria")}>
          <rect x="1" y="1" width="818" height="204" rx="8" fill="var(--ow-bg)" stroke="var(--ow-edge)" />
          <rect x="24" y="34" width="218" height="138" rx="6" fill="var(--ow-panel)" stroke="var(--ow-primary)" strokeWidth="1.5" />
          <text x="133" y="58" textAnchor="middle" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="10" fontWeight="700">{t("guide.diagram.bep52-webseed.t0")}</text>
          <text x="133" y="86" textAnchor="middle" fill="var(--ow-ink)" fontSize="13" fontWeight="700">{t("guide.diagram.bep52-webseed.t1")}</text>
          <text x="133" y="110" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.bep52-webseed.t2")}</text>
          <text x="133" y="130" textAnchor="middle" fill="var(--ow-info)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.bep52-webseed.t3")}</text>
          <text x="133" y="152" textAnchor="middle" fill="var(--ow-ink-faint)" fontFamily="var(--font-mono)" fontSize="9.5">{t("guide.diagram.bep52-webseed.t4")}</text>

          <path d="M242 80 L306 58" fill="none" stroke="var(--ow-primary)" strokeWidth="1.8" />
          <path d="M242 126 L306 148" fill="none" stroke="var(--ow-warn)" strokeWidth="1.8" />

          <rect x="308" y="24" width="224" height="68" rx="6" fill="var(--ow-panel)" stroke="var(--ow-primary)" />
          <text x="420" y="50" textAnchor="middle" fill="var(--ow-primary)" fontSize="12" fontWeight="700">{t("guide.diagram.bep52-webseed.t5")}</text>
          <text x="420" y="72" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.bep52-webseed.t6")}</text>

          <rect x="308" y="114" width="224" height="68" rx="6" fill="var(--ow-panel)" stroke="var(--ow-warn)" />
          <text x="420" y="140" textAnchor="middle" fill="var(--ow-warn)" fontSize="12" fontWeight="700">{t("guide.diagram.bep52-webseed.t7")}</text>
          <text x="420" y="162" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.bep52-webseed.t8")}</text>

          <path d="M532 58 L596 98" fill="none" stroke="var(--ow-primary)" strokeWidth="1.8" />
          <path d="M532 148 L596 108" fill="none" stroke="var(--ow-warn)" strokeWidth="1.8" />

          <rect x="598" y="42" width="198" height="122" rx="6" fill="var(--ow-panel)" stroke="var(--ow-info)" strokeWidth="1.5" />
          <text x="697" y="74" textAnchor="middle" fill="var(--ow-info)" fontFamily="var(--font-mono)" fontSize="10.5" fontWeight="700">{t("guide.diagram.bep52-webseed.t9")}</text>
          <text x="697" y="102" textAnchor="middle" fill="var(--ow-ink)" fontSize="13.5" fontWeight="700">{t("guide.diagram.bep52-webseed.t10")}</text>
          <text x="697" y="126" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.bep52-webseed.t11")}</text>
          <text x="697" y="146" textAnchor="middle" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.bep52-webseed.t12")}</text>
        </svg>
      );

    case "python-hf":
      return (
        <svg viewBox="0 0 820 206" className="w-full h-auto block" role="img" aria-label={t("guide.diagram.python-hf.aria")}>
          <rect x="1" y="1" width="818" height="204" rx="8" fill="var(--ow-bg)" stroke="var(--ow-edge)" />
          <rect x="22" y="38" width="188" height="130" rx="6" fill="var(--ow-panel)" stroke="var(--ow-edge-strong)" />
          <text x="116" y="64" textAnchor="middle" fill="var(--ow-ink-faint)" fontSize="10" fontWeight="700" fontFamily="var(--font-mono)">{t("guide.diagram.python-hf.t0")}</text>
          <text x="116" y="92" textAnchor="middle" fill="var(--ow-ink)" fontSize="13" fontWeight="700">{t("guide.diagram.python-hf.t1")}</text>
          <text x="116" y="114" textAnchor="middle" fill="var(--ow-ink-dim)" fontSize="11.5">{t("guide.diagram.python-hf.t2")}</text>
          <rect x="42" y="130" width="148" height="24" rx="4" fill="var(--ow-primary-tint)" />
          <text x="116" y="146" textAnchor="middle" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="10.5" fontWeight="600">{t("guide.diagram.python-hf.t3")}</text>

          <line x1="210" y1="103" x2="296" y2="103" stroke="var(--ow-primary)" strokeWidth="2" />
          <polygon points="296,98 306,103 296,108" fill="var(--ow-primary)" />
          <text x="256" y="91" textAnchor="middle" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="9.5">{t("guide.diagram.python-hf.t4")}</text>
          <text x="256" y="121" textAnchor="middle" fill="var(--ow-ink-faint)" fontFamily="var(--font-mono)" fontSize="9.5">{t("guide.diagram.python-hf.t5")}</text>

          <rect x="308" y="32" width="214" height="142" rx="6" fill="var(--ow-panel)" stroke="var(--ow-primary)" strokeWidth="1.6" />
          <text x="415" y="58" textAnchor="middle" fill="var(--ow-primary)" fontSize="10.5" fontWeight="700" fontFamily="var(--font-mono)">{t("guide.diagram.python-hf.t6")}</text>
          <text x="415" y="84" textAnchor="middle" fill="var(--ow-ink)" fontSize="15" fontWeight="700" fontFamily="var(--font-mono)">{t("guide.diagram.python-hf.t7")}</text>
          <text x="415" y="110" textAnchor="middle" fill="var(--ow-ink-dim)" fontSize="11">{t("guide.diagram.python-hf.t8")}</text>
          <text x="415" y="130" textAnchor="middle" fill="var(--ow-ink-dim)" fontSize="11">{t("guide.diagram.python-hf.t9")}</text>
          <text x="415" y="150" textAnchor="middle" fill="var(--ow-ink-dim)" fontSize="11">{t("guide.diagram.python-hf.t10")}</text>

          <path d="M522 82 C558 82, 558 58, 594 58" fill="none" stroke="var(--ow-info)" strokeWidth="1.8" />
          <path d="M522 124 C558 124, 558 148, 594 148" fill="none" stroke="var(--ow-primary)" strokeWidth="1.8" />

          <rect x="596" y="26" width="202" height="66" rx="6" fill="var(--ow-panel)" stroke="var(--ow-info)" />
          <text x="697" y="52" textAnchor="middle" fill="var(--ow-info)" fontSize="12" fontWeight="700">{t("guide.diagram.python-hf.t11")}</text>
          <text x="697" y="74" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.python-hf.t12")}</text>

          <rect x="596" y="114" width="202" height="66" rx="6" fill="var(--ow-panel)" stroke="var(--ow-primary)" />
          <text x="697" y="140" textAnchor="middle" fill="var(--ow-primary)" fontSize="12" fontWeight="700">{t("guide.diagram.python-hf.t13")}</text>
          <text x="697" y="162" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.python-hf.t14")}</text>
        </svg>
      );

    case "ollama-llamacpp":
      return (
        <svg viewBox="0 0 820 206" className="w-full h-auto block" role="img" aria-label={t("guide.diagram.ollama-llamacpp.aria")}>
          <rect x="1" y="1" width="818" height="204" rx="8" fill="var(--ow-bg)" stroke="var(--ow-edge)" />
          <rect x="22" y="34" width="212" height="138" rx="6" fill="var(--ow-panel)" stroke="var(--ow-edge-strong)" />
          <text x="128" y="58" textAnchor="middle" fill="var(--ow-ink-faint)" fontSize="10" fontWeight="700" fontFamily="var(--font-mono)">{t("guide.diagram.ollama-llamacpp.t0")}</text>
          <rect x="38" y="70" width="180" height="20" rx="3" fill="var(--ow-panel-elevated)" />
          <text x="48" y="84" fill="var(--ow-ink-faint)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.ollama-llamacpp.t1")}</text>
          <rect x="38" y="96" width="180" height="24" rx="3" fill="var(--ow-primary-tint)" stroke="var(--ow-primary)" />
          <text x="48" y="112" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="10.5" fontWeight="700">{t("guide.diagram.ollama-llamacpp.t2")}</text>
          <rect x="38" y="126" width="180" height="20" rx="3" fill="var(--ow-panel-elevated)" />
          <text x="48" y="140" fill="var(--ow-ink-faint)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.ollama-llamacpp.t3")}</text>

          <line x1="234" y1="108" x2="314" y2="108" stroke="var(--ow-primary)" strokeWidth="2" />
          <polygon points="314,103 324,108 314,113" fill="var(--ow-primary)" />
          <text x="276" y="95" textAnchor="middle" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="9.5">{t("guide.diagram.ollama-llamacpp.t4")}</text>
          <text x="276" y="126" textAnchor="middle" fill="var(--ow-ink-faint)" fontFamily="var(--font-mono)" fontSize="9.5">{t("guide.diagram.ollama-llamacpp.t5")}</text>

          <rect x="326" y="54" width="176" height="104" rx="6" fill="var(--ow-panel)" stroke="var(--ow-primary)" strokeWidth="1.5" />
          <text x="414" y="84" textAnchor="middle" fill="var(--ow-ink)" fontSize="13" fontWeight="700">{t("guide.diagram.ollama-llamacpp.t6")}</text>
          <text x="414" y="106" textAnchor="middle" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="11">{t("guide.diagram.ollama-llamacpp.t7")}</text>
          <text x="414" y="130" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.ollama-llamacpp.t8")}</text>

          <path d="M502 82 C540 82, 540 44, 578 44" fill="none" stroke="var(--ow-edge-strong)" strokeWidth="1.6" />
          <path d="M502 106 L578 106" fill="none" stroke="var(--ow-primary)" strokeWidth="2" />
          <path d="M502 130 C540 130, 540 164, 578 164" fill="none" stroke="var(--ow-edge-strong)" strokeWidth="1.6" />

          <rect x="580" y="22" width="218" height="44" rx="6" fill="var(--ow-panel)" stroke="var(--ow-edge)" />
          <text x="689" y="42" textAnchor="middle" fill="var(--ow-ink)" fontSize="12" fontWeight="700">{t("guide.diagram.ollama-llamacpp.t9")}</text>
          <text x="689" y="57" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="9.5">{t("guide.diagram.ollama-llamacpp.t10")}</text>

          <rect x="580" y="82" width="218" height="48" rx="6" fill="var(--ow-panel)" stroke="var(--ow-primary)" />
          <text x="689" y="103" textAnchor="middle" fill="var(--ow-primary)" fontSize="12" fontWeight="700">{t("guide.diagram.ollama-llamacpp.t11")}</text>
          <text x="689" y="120" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="9.5">{t("guide.diagram.ollama-llamacpp.t12")}</text>

          <rect x="580" y="144" width="218" height="44" rx="6" fill="var(--ow-panel)" stroke="var(--ow-edge)" />
          <text x="689" y="164" textAnchor="middle" fill="var(--ow-ink)" fontSize="12" fontWeight="700">{t("guide.diagram.ollama-llamacpp.t13")}</text>
          <text x="689" y="179" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="9.5">{t("guide.diagram.ollama-llamacpp.t14")}</text>
        </svg>
      );

    case "airgapped-cluster":
      return (
        <svg viewBox="0 0 820 206" className="w-full h-auto block" role="img" aria-label={t("guide.diagram.airgapped-cluster.aria")}>
          <rect x="1" y="1" width="818" height="204" rx="8" fill="var(--ow-bg)" stroke="var(--ow-edge)" />
          <rect x="24" y="36" width="210" height="134" rx="6" fill="var(--ow-panel)" stroke="var(--ow-info)" />
          <text x="129" y="62" textAnchor="middle" fill="var(--ow-info)" fontFamily="var(--font-mono)" fontSize="10" fontWeight="700">{t("guide.diagram.airgapped-cluster.t0")}</text>
          <text x="129" y="90" textAnchor="middle" fill="var(--ow-ink)" fontSize="13" fontWeight="700">{t("guide.diagram.airgapped-cluster.t1")}</text>
          <text x="129" y="114" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.airgapped-cluster.t2")}</text>
          <text x="129" y="136" textAnchor="middle" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.airgapped-cluster.t3")}</text>

          <line x1="234" y1="103" x2="348" y2="103" stroke="var(--ow-warn)" strokeWidth="2" strokeDasharray="6 4" />
          <rect x="256" y="76" width="76" height="54" rx="4" fill="var(--ow-warn-tint)" stroke="var(--ow-warn)" />
          <text x="294" y="99" textAnchor="middle" fill="var(--ow-warn)" fontFamily="var(--font-mono)" fontSize="10" fontWeight="700">{t("guide.diagram.airgapped-cluster.t4")}</text>
          <text x="294" y="116" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="9">{t("guide.diagram.airgapped-cluster.t5")}</text>

          <rect x="352" y="32" width="218" height="142" rx="6" fill="var(--ow-panel)" stroke="var(--ow-primary)" strokeWidth="1.6" />
          <text x="461" y="58" textAnchor="middle" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="10" fontWeight="700">{t("guide.diagram.airgapped-cluster.t6")}</text>
          <text x="461" y="84" textAnchor="middle" fill="var(--ow-ink)" fontSize="13.5" fontWeight="700">{t("guide.diagram.airgapped-cluster.t7")}</text>
          <text x="461" y="108" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.airgapped-cluster.t8")}</text>
          <text x="461" y="128" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.airgapped-cluster.t9")}</text>
          <text x="461" y="150" textAnchor="middle" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.airgapped-cluster.t10")}</text>

          <line x1="570" y1="103" x2="612" y2="103" stroke="var(--ow-primary)" strokeWidth="2" />
          <polygon points="612,98 622,103 612,108" fill="var(--ow-primary)" />

          <rect x="624" y="42" width="172" height="122" rx="6" fill="var(--ow-panel)" stroke="var(--ow-ok)" />
          <text x="710" y="76" textAnchor="middle" fill="var(--ow-ok)" fontSize="13" fontWeight="700">{t("guide.diagram.airgapped-cluster.t11")}</text>
          <text x="710" y="102" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.airgapped-cluster.t12")}</text>
          <text x="710" y="124" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.airgapped-cluster.t13")}</text>
          <text x="710" y="146" textAnchor="middle" fill="var(--ow-ok)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.airgapped-cluster.t14")}</text>
        </svg>
      );

    case "cross-seed":
      return (
        <svg viewBox="0 0 820 206" className="w-full h-auto block" role="img" aria-label={t("guide.diagram.cross-seed.aria")}>
          <rect x="1" y="1" width="818" height="204" rx="8" fill="var(--ow-bg)" stroke="var(--ow-edge)" />
          <rect x="22" y="28" width="224" height="150" rx="6" fill="var(--ow-panel)" stroke="var(--ow-edge-strong)" />
          <text x="134" y="54" textAnchor="middle" fill="var(--ow-ink-faint)" fontSize="10" fontWeight="700" fontFamily="var(--font-mono)">{t("guide.diagram.cross-seed.t0")}</text>
          <text x="40" y="82" fill="var(--ow-ink)" fontFamily="var(--font-mono)" fontSize="11">{t("guide.diagram.cross-seed.t1")}</text>
          <text x="40" y="106" fill="var(--ow-ink)" fontFamily="var(--font-mono)" fontSize="11">{t("guide.diagram.cross-seed.t2")}</text>
          <text x="40" y="130" fill="var(--ow-ink)" fontFamily="var(--font-mono)" fontSize="11">{t("guide.diagram.cross-seed.t3")}</text>
          <text x="40" y="154" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="11">{t("guide.diagram.cross-seed.t4")}</text>

          <line x1="246" y1="103" x2="314" y2="103" stroke="var(--ow-primary)" strokeWidth="2" />
          <polygon points="314,98 324,103 314,108" fill="var(--ow-primary)" />
          <text x="282" y="90" textAnchor="middle" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="9.5">{t("guide.diagram.cross-seed.t5")}</text>

          <rect x="326" y="38" width="212" height="130" rx="6" fill="var(--ow-panel)" stroke="var(--ow-primary)" strokeWidth="1.6" />
          <text x="432" y="65" textAnchor="middle" fill="var(--ow-primary)" fontSize="11" fontWeight="700" fontFamily="var(--font-mono)">{t("guide.diagram.cross-seed.t6")}</text>
          <text x="432" y="92" textAnchor="middle" fill="var(--ow-ink)" fontSize="12" fontWeight="600">{t("guide.diagram.cross-seed.t7")}</text>
          <text x="432" y="114" textAnchor="middle" fill="var(--ow-ink-dim)" fontSize="11">{t("guide.diagram.cross-seed.t8")}</text>
          <rect x="358" y="130" width="148" height="24" rx="4" fill="var(--ow-ok-tint)" />
          <text x="432" y="146" textAnchor="middle" fill="var(--ow-ok)" fontFamily="var(--font-mono)" fontSize="10.5" fontWeight="700">{t("guide.diagram.cross-seed.t9")}</text>

          <line x1="538" y1="103" x2="594" y2="103" stroke="var(--ow-ok)" strokeWidth="2" />
          <polygon points="594,98 604,103 594,108" fill="var(--ow-ok)" />

          <rect x="606" y="34" width="192" height="138" rx="6" fill="var(--ow-panel)" stroke="var(--ow-ok)" />
          <text x="702" y="64" textAnchor="middle" fill="var(--ow-ok)" fontSize="12.5" fontWeight="700">{t("guide.diagram.cross-seed.t10")}</text>
          <text x="702" y="92" textAnchor="middle" fill="var(--ow-ink)" fontSize="11.5">{t("guide.diagram.cross-seed.t11")}</text>
          <text x="702" y="114" textAnchor="middle" fill="var(--ow-ink)" fontSize="11.5">{t("guide.diagram.cross-seed.t12")}</text>
          <text x="702" y="144" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.cross-seed.t13")}</text>
        </svg>
      );

    case "publish-archive":
      return (
        <svg viewBox="0 0 820 206" className="w-full h-auto block" role="img" aria-label={t("guide.diagram.publish-archive.aria")}>
          <rect x="1" y="1" width="818" height="204" rx="8" fill="var(--ow-bg)" stroke="var(--ow-edge)" />
          <rect x="22" y="36" width="176" height="134" rx="6" fill="var(--ow-panel)" stroke="var(--ow-edge-strong)" />
          <text x="110" y="64" textAnchor="middle" fill="var(--ow-ink-faint)" fontSize="10" fontWeight="700" fontFamily="var(--font-mono)">{t("guide.diagram.publish-archive.t0")}</text>
          <text x="110" y="94" textAnchor="middle" fill="var(--ow-ink)" fontSize="12.5" fontWeight="700">{t("guide.diagram.publish-archive.t1")}</text>
          <text x="110" y="116" textAnchor="middle" fill="var(--ow-ink-dim)" fontSize="11">{t("guide.diagram.publish-archive.t2")}</text>
          <text x="110" y="144" textAnchor="middle" fill="var(--ow-info)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.publish-archive.t3")}</text>

          <line x1="198" y1="103" x2="246" y2="103" stroke="var(--ow-primary)" strokeWidth="2" />
          <polygon points="246,98 256,103 246,108" fill="var(--ow-primary)" />

          <rect x="258" y="30" width="246" height="146" rx="6" fill="var(--ow-panel)" stroke="var(--ow-primary)" strokeWidth="1.6" />
          <text x="381" y="56" textAnchor="middle" fill="var(--ow-primary)" fontSize="10.5" fontWeight="700" fontFamily="var(--font-mono)">{t("guide.diagram.publish-archive.t4")}</text>
          <text x="381" y="82" textAnchor="middle" fill="var(--ow-ink)" fontSize="12.5" fontWeight="700">{t("guide.diagram.publish-archive.t5")}</text>
          <text x="381" y="106" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.publish-archive.t6")}</text>
          <text x="381" y="126" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.publish-archive.t7")}</text>
          <text x="381" y="150" textAnchor="middle" fill="var(--ow-ok)" fontFamily="var(--font-mono)" fontSize="10.5" fontWeight="600">{t("guide.diagram.publish-archive.t8")}</text>

          <line x1="504" y1="103" x2="552" y2="103" stroke="var(--ow-primary)" strokeWidth="2" />
          <polygon points="552,98 562,103 552,108" fill="var(--ow-primary)" />

          <rect x="564" y="30" width="234" height="146" rx="6" fill="var(--ow-panel)" stroke="var(--ow-info)" strokeWidth="1.5" />
          <text x="681" y="56" textAnchor="middle" fill="var(--ow-info)" fontSize="10.5" fontWeight="700" fontFamily="var(--font-mono)">{t("guide.diagram.publish-archive.t9")}</text>
          <text x="681" y="82" textAnchor="middle" fill="var(--ow-ink)" fontSize="13" fontWeight="700">{t("guide.diagram.publish-archive.t10")}</text>
          <text x="681" y="106" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.publish-archive.t11")}</text>
          <text x="681" y="126" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.publish-archive.t12")}</text>
          <text x="681" y="150" textAnchor="middle" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.publish-archive.t13")}</text>
        </svg>
      );

    case "verify-trust":
      return (
        <svg viewBox="0 0 820 218" className="w-full h-auto block" role="img" aria-label={t("guide.diagram.verify-trust.aria")}>
          <rect x="1" y="1" width="818" height="216" rx="8" fill="var(--ow-bg)" stroke="var(--ow-edge)" />
          <rect x="28" y="20" width="764" height="50" rx="6" fill="var(--ow-panel)" stroke="var(--ow-primary)" strokeWidth="1.5" />
          <rect x="42" y="33" width="76" height="24" rx="4" fill="var(--ow-primary-tint)" />
          <text x="80" y="49" textAnchor="middle" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="10.5" fontWeight="700">{t("guide.diagram.verify-trust.t0")}</text>
          <text x="136" y="43" fill="var(--ow-ink)" fontSize="13" fontWeight="700">{t("guide.diagram.verify-trust.t1")}</text>
          <text x="136" y="60" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.verify-trust.t2")}</text>

          <rect x="28" y="84" width="764" height="50" rx="6" fill="var(--ow-panel)" stroke="var(--ow-info)" strokeWidth="1.5" />
          <rect x="42" y="97" width="76" height="24" rx="4" fill="var(--ow-info-tint)" />
          <text x="80" y="113" textAnchor="middle" fill="var(--ow-info)" fontFamily="var(--font-mono)" fontSize="10.5" fontWeight="700">{t("guide.diagram.verify-trust.t3")}</text>
          <text x="136" y="107" fill="var(--ow-ink)" fontSize="13" fontWeight="700">{t("guide.diagram.verify-trust.t4")}</text>
          <text x="136" y="124" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.verify-trust.t5")}</text>

          <rect x="28" y="148" width="764" height="50" rx="6" fill="var(--ow-panel)" stroke="var(--ow-warn)" strokeWidth="1.5" />
          <rect x="42" y="161" width="76" height="24" rx="4" fill="var(--ow-warn-tint)" />
          <text x="80" y="177" textAnchor="middle" fill="var(--ow-warn)" fontFamily="var(--font-mono)" fontSize="10.5" fontWeight="700">{t("guide.diagram.verify-trust.t6")}</text>
          <text x="136" y="171" fill="var(--ow-ink)" fontSize="13" fontWeight="700">{t("guide.diagram.verify-trust.t7")}</text>
          <text x="136" y="188" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.verify-trust.t8")}</text>
        </svg>
      );

    case "zaps-bounties":
      return (
        <svg viewBox="0 0 820 206" className="w-full h-auto block" role="img" aria-label={t("guide.diagram.zaps-bounties.aria")}>
          <rect x="1" y="1" width="818" height="204" rx="8" fill="var(--ow-bg)" stroke="var(--ow-edge)" />
          <rect x="24" y="42" width="184" height="122" rx="6" fill="var(--ow-panel)" stroke="var(--ow-primary)" />
          <text x="116" y="70" textAnchor="middle" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="10" fontWeight="700">{t("guide.diagram.zaps-bounties.t0")}</text>
          <text x="116" y="96" textAnchor="middle" fill="var(--ow-ink)" fontSize="13" fontWeight="700">{t("guide.diagram.zaps-bounties.t1")}</text>
          <text x="116" y="118" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.zaps-bounties.t2")}</text>
          <text x="116" y="140" textAnchor="middle" fill="var(--ow-warn)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.zaps-bounties.t3")}</text>

          <line x1="208" y1="103" x2="278" y2="103" stroke="var(--ow-warn)" strokeWidth="2" />
          <polygon points="278,98 288,103 278,108" fill="var(--ow-warn)" />
          <text x="246" y="90" textAnchor="middle" fill="var(--ow-warn)" fontFamily="var(--font-mono)" fontSize="9.5">{t("guide.diagram.zaps-bounties.t4")}</text>

          <rect x="290" y="34" width="234" height="138" rx="6" fill="var(--ow-panel)" stroke="var(--ow-warn)" strokeWidth="1.6" />
          <text x="407" y="60" textAnchor="middle" fill="var(--ow-warn)" fontFamily="var(--font-mono)" fontSize="10.5" fontWeight="700">{t("guide.diagram.zaps-bounties.t5")}</text>
          <text x="407" y="88" textAnchor="middle" fill="var(--ow-ink)" fontSize="13.5" fontWeight="700">{t("guide.diagram.zaps-bounties.t6")}</text>
          <text x="407" y="112" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.zaps-bounties.t7")}</text>
          <text x="407" y="134" textAnchor="middle" fill="var(--ow-ok)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.zaps-bounties.t8")}</text>
          <text x="407" y="154" textAnchor="middle" fill="var(--ow-ink-faint)" fontFamily="var(--font-mono)" fontSize="9.5">{t("guide.diagram.zaps-bounties.t9")}</text>

          <line x1="524" y1="103" x2="588" y2="103" stroke="var(--ow-info)" strokeWidth="2" />
          <polygon points="588,98 598,103 588,108" fill="var(--ow-info)" />

          <rect x="600" y="42" width="196" height="122" rx="6" fill="var(--ow-panel)" stroke="var(--ow-info)" />
          <text x="698" y="70" textAnchor="middle" fill="var(--ow-info)" fontFamily="var(--font-mono)" fontSize="10" fontWeight="700">{t("guide.diagram.zaps-bounties.t10")}</text>
          <text x="698" y="96" textAnchor="middle" fill="var(--ow-ink)" fontSize="13" fontWeight="700">{t("guide.diagram.zaps-bounties.t11")}</text>
          <text x="698" y="118" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.zaps-bounties.t12")}</text>
          <text x="698" y="140" textAnchor="middle" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.zaps-bounties.t13")}</text>
        </svg>
      );

    case "lineage-3d-api":
      return (
        <svg viewBox="0 0 820 206" className="w-full h-auto block" role="img" aria-label={t("guide.diagram.lineage-3d-api.aria")}>
          <rect x="1" y="1" width="818" height="204" rx="8" fill="var(--ow-bg)" stroke="var(--ow-edge)" />
          <rect x="24" y="48" width="194" height="110" rx="6" fill="var(--ow-panel)" stroke="var(--ow-primary)" strokeWidth="1.6" />
          <text x="121" y="78" textAnchor="middle" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="10" fontWeight="700">{t("guide.diagram.lineage-3d-api.t0")}</text>
          <text x="121" y="104" textAnchor="middle" fill="var(--ow-ink)" fontSize="13.5" fontWeight="700">{t("guide.diagram.lineage-3d-api.t1")}</text>
          <text x="121" y="128" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.lineage-3d-api.t2")}</text>

          <path d="M218 82 C260 82, 260 44, 304 44" fill="none" stroke="var(--ow-primary)" strokeWidth="1.8" />
          <path d="M218 103 L304 103" fill="none" stroke="var(--ow-info)" strokeWidth="1.8" />
          <path d="M218 124 C260 124, 260 162, 304 162" fill="none" stroke="var(--ow-warn)" strokeWidth="1.8" />

          <rect x="306" y="20" width="490" height="48" rx="6" fill="var(--ow-panel)" stroke="var(--ow-primary)" />
          <text x="324" y="42" fill="var(--ow-primary)" fontSize="12" fontWeight="700">{t("guide.diagram.lineage-3d-api.t3")}</text>
          <text x="324" y="59" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.lineage-3d-api.t4")}</text>

          <rect x="306" y="79" width="490" height="48" rx="6" fill="var(--ow-panel)" stroke="var(--ow-info)" />
          <text x="324" y="101" fill="var(--ow-info)" fontSize="12" fontWeight="700">{t("guide.diagram.lineage-3d-api.t5")}</text>
          <text x="324" y="118" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.lineage-3d-api.t6")}</text>

          <rect x="306" y="138" width="490" height="48" rx="6" fill="var(--ow-panel)" stroke="var(--ow-warn)" />
          <text x="324" y="160" fill="var(--ow-warn)" fontSize="12" fontWeight="700">{t("guide.diagram.lineage-3d-api.t7")}</text>
          <text x="324" y="177" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="9.2">{t("guide.diagram.lineage-3d-api.t8")}</text>
        </svg>
      );

    case "seedbox-nas":
      return (
        <svg viewBox="0 0 820 206" className="w-full h-auto block" role="img" aria-label={t("guide.diagram.seedbox-nas.aria")}>
          <rect x="1" y="1" width="818" height="204" rx="8" fill="var(--ow-bg)" stroke="var(--ow-edge)" />
          <rect x="22" y="34" width="212" height="138" rx="6" fill="var(--ow-panel)" stroke="var(--ow-info)" />
          <text x="128" y="58" textAnchor="middle" fill="var(--ow-info)" fontSize="10.5" fontWeight="700" fontFamily="var(--font-mono)">{t("guide.diagram.seedbox-nas.t0")}</text>
          <text x="128" y="86" textAnchor="middle" fill="var(--ow-ink)" fontSize="12" fontWeight="600">{t("guide.diagram.seedbox-nas.t1")}</text>
          <text x="128" y="110" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10.5">{t("guide.diagram.seedbox-nas.t2")}</text>
          <text x="128" y="132" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10.5">{t("guide.diagram.seedbox-nas.t3")}</text>
          <text x="128" y="154" textAnchor="middle" fill="var(--ow-warn)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.seedbox-nas.t4")}</text>

          <line x1="234" y1="103" x2="296" y2="103" stroke="var(--ow-primary)" strokeWidth="2" />
          <polygon points="296,98 306,103 296,108" fill="var(--ow-primary)" />

          <rect x="308" y="28" width="234" height="150" rx="6" fill="var(--ow-panel)" stroke="var(--ow-primary)" strokeWidth="1.6" />
          <text x="425" y="54" textAnchor="middle" fill="var(--ow-primary)" fontSize="10.5" fontWeight="700" fontFamily="var(--font-mono)">{t("guide.diagram.seedbox-nas.t5")}</text>
          <text x="425" y="80" textAnchor="middle" fill="var(--ow-ink)" fontSize="13.5" fontWeight="700">{t("guide.diagram.seedbox-nas.t6")}</text>
          <text x="425" y="106" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10.5">{t("guide.diagram.seedbox-nas.t7")}</text>
          <text x="425" y="128" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10.5">{t("guide.diagram.seedbox-nas.t8")}</text>
          <rect x="348" y="142" width="154" height="22" rx="4" fill="var(--ow-primary-tint)" />
          <text x="425" y="157" textAnchor="middle" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="10" fontWeight="700">{t("guide.diagram.seedbox-nas.t9")}</text>

          <line x1="542" y1="103" x2="600" y2="103" stroke="var(--ow-ok)" strokeWidth="2" />
          <polygon points="600,98 610,103 600,108" fill="var(--ow-ok)" />

          <rect x="612" y="42" width="186" height="122" rx="6" fill="var(--ow-panel)" stroke="var(--ow-ok)" />
          <text x="705" y="76" textAnchor="middle" fill="var(--ow-ok)" fontSize="13" fontWeight="700">{t("guide.diagram.seedbox-nas.t10")}</text>
          <text x="705" y="102" textAnchor="middle" fill="var(--ow-ink-dim)" fontSize="11">{t("guide.diagram.seedbox-nas.t11")}</text>
          <text x="705" y="120" textAnchor="middle" fill="var(--ow-ink-dim)" fontSize="11">{t("guide.diagram.seedbox-nas.t12")}</text>
          <text x="705" y="144" textAnchor="middle" fill="var(--ow-ok)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.seedbox-nas.t13")}</text>
        </svg>
      );

    case "lab-self-publishing":
      return (
        <svg viewBox="0 0 820 206" className="w-full h-auto block" role="img" aria-label={t("guide.diagram.lab-self-publishing.aria")}>
          <rect x="1" y="1" width="818" height="204" rx="8" fill="var(--ow-bg)" stroke="var(--ow-edge)" />

          <rect x="20" y="22" width="224" height="70" rx="6" fill="var(--ow-panel)" stroke="var(--ow-primary)" strokeWidth="1.6" />
          <text x="34" y="45" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="10.5" fontWeight="700">{t("guide.diagram.lab-self-publishing.t0")}</text>
          <text x="34" y="64" fill="var(--ow-ink)" fontFamily="var(--font-mono)" fontSize="11.5" fontWeight="700">{t("guide.diagram.lab-self-publishing.t1")}</text>
          <text x="34" y="81" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.lab-self-publishing.t2")}</text>

          <rect x="20" y="114" width="224" height="70" rx="6" fill="var(--ow-panel)" stroke="var(--ow-info)" strokeWidth="1.6" />
          <text x="34" y="137" fill="var(--ow-info)" fontFamily="var(--font-mono)" fontSize="10.5" fontWeight="700">{t("guide.diagram.lab-self-publishing.t3")}</text>
          <text x="34" y="156" fill="var(--ow-ink)" fontFamily="var(--font-mono)" fontSize="11.5" fontWeight="700">{t("guide.diagram.lab-self-publishing.t4")}</text>
          <text x="34" y="173" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.lab-self-publishing.t5")}</text>

          <path d="M244 57 C278 57, 278 88, 312 88" fill="none" stroke="var(--ow-primary)" strokeWidth="2" />
          <path d="M244 149 C278 149, 278 118, 312 118" fill="none" stroke="var(--ow-info)" strokeWidth="2" />

          <rect x="314" y="22" width="224" height="162" rx="6" fill="var(--ow-panel)" stroke="var(--ow-primary)" strokeWidth="1.8" />
          <text x="328" y="45" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="10.5" fontWeight="700">{t("guide.diagram.lab-self-publishing.t6")}</text>
          <rect x="328" y="57" width="196" height="32" rx="4" fill="var(--ow-bg)" stroke="var(--ow-primary)" />
          <text x="338" y="77" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="10.5" fontWeight="700">{t("guide.diagram.lab-self-publishing.t7")}</text>
          <rect x="328" y="97" width="196" height="32" rx="4" fill="var(--ow-bg)" stroke="var(--ow-info)" />
          <text x="338" y="117" fill="var(--ow-info)" fontFamily="var(--font-mono)" fontSize="10.5">{t("guide.diagram.lab-self-publishing.t8")}</text>
          <rect x="328" y="137" width="196" height="32" rx="4" fill="var(--ow-bg)" stroke="var(--ow-edge)" />
          <text x="338" y="157" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10.5">{t("guide.diagram.lab-self-publishing.t9")}</text>

          <path d="M538 103 L582 103" fill="none" stroke="var(--ow-primary)" strokeWidth="2" />

          <rect x="584" y="22" width="214" height="162" rx="6" fill="var(--ow-panel)" stroke="var(--ow-edge)" />
          <text x="598" y="45" fill="var(--ow-ink)" fontFamily="var(--font-mono)" fontSize="10.5" fontWeight="700">{t("guide.diagram.lab-self-publishing.t10")}</text>
          <text x="598" y="74" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="11" fontWeight="700">{t("guide.diagram.lab-self-publishing.t11")}</text>
          <text x="598" y="100" fill="var(--ow-warn)" fontFamily="var(--font-mono)" fontSize="11">{t("guide.diagram.lab-self-publishing.t12")}</text>
          <text x="598" y="126" fill="var(--ow-info)" fontFamily="var(--font-mono)" fontSize="11">{t("guide.diagram.lab-self-publishing.t13")}</text>
          <text x="598" y="154" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="9.5">{t("guide.diagram.lab-self-publishing.t14")}</text>
          <text x="598" y="170" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="9.5">{t("guide.diagram.lab-self-publishing.t15")}</text>
        </svg>
      );

    case "beginners":
      return (
        <svg viewBox="0 0 820 206" className="w-full h-auto block" role="img" aria-label={t("guide.diagram.beginners.aria")}>
          <rect x="1" y="1" width="818" height="204" rx="8" fill="var(--ow-bg)" stroke="var(--ow-edge)" />

          <rect x="20" y="34" width="174" height="138" rx="6" fill="var(--ow-panel)" stroke="var(--ow-primary)" strokeWidth="1.6" />
          <text x="34" y="60" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="10.5" fontWeight="700">{t("guide.diagram.beginners.t0")}</text>
          <text x="34" y="84" fill="var(--ow-ink)" fontFamily="var(--font-mono)" fontSize="12" fontWeight="700">{t("guide.diagram.beginners.t1")}</text>
          <text x="34" y="106" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.beginners.t2")}</text>
          <text x="34" y="124" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.beginners.t3")}</text>
          <text x="34" y="140" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.beginners.t4")}</text>

          <path d="M194 103 L226 103" fill="none" stroke="var(--ow-primary)" strokeWidth="2" />

          <rect x="228" y="34" width="174" height="138" rx="6" fill="var(--ow-panel)" stroke="var(--ow-info)" strokeWidth="1.6" />
          <text x="242" y="60" fill="var(--ow-info)" fontFamily="var(--font-mono)" fontSize="10.5" fontWeight="700">{t("guide.diagram.beginners.t5")}</text>
          <text x="242" y="84" fill="var(--ow-ink)" fontFamily="var(--font-mono)" fontSize="12" fontWeight="700">{t("guide.diagram.beginners.t6")}</text>
          <text x="242" y="106" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.beginners.t7")}</text>
          <text x="242" y="124" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.beginners.t8")}</text>
          <text x="242" y="140" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.beginners.t9")}</text>

          <path d="M402 103 L434 103" fill="none" stroke="var(--ow-info)" strokeWidth="2" />

          <rect x="436" y="34" width="174" height="138" rx="6" fill="var(--ow-panel)" stroke="var(--ow-primary)" strokeWidth="1.6" />
          <text x="450" y="60" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="10.5" fontWeight="700">{t("guide.diagram.beginners.t10")}</text>
          <text x="450" y="84" fill="var(--ow-ink)" fontFamily="var(--font-mono)" fontSize="12" fontWeight="700">{t("guide.diagram.beginners.t11")}</text>
          <text x="450" y="106" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.beginners.t12")}</text>
          <text x="450" y="124" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.beginners.t13")}</text>
          <text x="450" y="142" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.beginners.t14")}</text>

          <path d="M610 103 L642 103" fill="none" stroke="var(--ow-primary)" strokeWidth="2" />

          <rect x="644" y="34" width="156" height="138" rx="6" fill="var(--ow-panel)" stroke="var(--ow-warn)" strokeWidth="1.6" />
          <text x="658" y="60" fill="var(--ow-warn)" fontFamily="var(--font-mono)" fontSize="10.5" fontWeight="700">{t("guide.diagram.beginners.t15")}</text>
          <text x="658" y="84" fill="var(--ow-ink)" fontFamily="var(--font-mono)" fontSize="12" fontWeight="700">{t("guide.diagram.beginners.t16")}</text>
          <text x="658" y="106" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.beginners.t17")}</text>
          <text x="658" y="122" fill="var(--ow-primary)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.beginners.t18")}</text>
          <text x="658" y="142" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.beginners.t19")}</text>
        </svg>
      );

    case "relay-mirror":
    default:
      return (
        <svg viewBox="0 0 820 206" className="w-full h-auto block" role="img" aria-label={t("guide.diagram.relay-mirror.aria")}>
          <rect x="1" y="1" width="818" height="204" rx="8" fill="var(--ow-bg)" stroke="var(--ow-edge)" />
          <rect x="22" y="48" width="194" height="110" rx="6" fill="var(--ow-panel)" stroke="var(--ow-primary)" strokeWidth="1.6" />
          <text x="119" y="78" textAnchor="middle" fill="var(--ow-primary)" fontSize="11" fontWeight="700" fontFamily="var(--font-mono)">{t("guide.diagram.relay-mirror.t0")}</text>
          <text x="119" y="104" textAnchor="middle" fill="var(--ow-ink)" fontSize="13" fontWeight="700">{t("guide.diagram.relay-mirror.t1")}</text>
          <text x="119" y="126" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.relay-mirror.t2")}</text>
          <text x="119" y="144" textAnchor="middle" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.relay-mirror.t3")}</text>

          <path d="M216 82 C260 82, 260 44, 304 44" fill="none" stroke="var(--ow-primary)" strokeWidth="2" />
          <path d="M216 103 L304 103" fill="none" stroke="var(--ow-info)" strokeWidth="2" />
          <path d="M216 124 C260 124, 260 164, 304 164" fill="none" stroke="var(--ow-warn)" strokeWidth="2" />

          <rect x="306" y="20" width="492" height="48" rx="6" fill="var(--ow-panel)" stroke="var(--ow-primary)" />
          <text x="324" y="42" fill="var(--ow-primary)" fontSize="12" fontWeight="700">{t("guide.diagram.relay-mirror.t4")}</text>
          <text x="324" y="59" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.relay-mirror.t5")}</text>

          <rect x="306" y="79" width="492" height="48" rx="6" fill="var(--ow-panel)" stroke="var(--ow-info)" />
          <text x="324" y="101" fill="var(--ow-info)" fontSize="12" fontWeight="700">{t("guide.diagram.relay-mirror.t6")}</text>
          <text x="324" y="118" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.relay-mirror.t7")}</text>

          <rect x="306" y="138" width="492" height="48" rx="6" fill="var(--ow-panel)" stroke="var(--ow-warn)" />
          <text x="324" y="160" fill="var(--ow-warn)" fontSize="12" fontWeight="700">{t("guide.diagram.relay-mirror.t8")}</text>
          <text x="324" y="177" fill="var(--ow-ink-dim)" fontFamily="var(--font-mono)" fontSize="10">{t("guide.diagram.relay-mirror.t9")}</text>
        </svg>
      );


  }
}
