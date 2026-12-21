/**
 * ArchiveTable — dense terminal archive table shared by Discover ("Archive Index") and Search.
 * Follows modern-web-guidance responsive-table: keyboard-scrollable wrapper with role="region"
 * and tabindex="0", semantic <thead>/<tbody>/<th scope="col">, crisp tabular monospace data.
 */
import { Link } from "react-router-dom";
import { Heart, Magnet } from "lucide-react";
import type { Row } from "../lib/facets";
import { magnetFor } from "./ModelCard";
import { HealthBadge, TrustBadge, TypeBadge } from "./HealthBadge";
import PublisherBadge from "./PublisherBadge";
import { archiveHfLikes, archiveLikes } from "../lib/feed";
import { formatCompactCount, humanSize } from "../lib/format";
import { tCount, useT } from "../lib/i18n";
import type { SocialRelation } from "../lib/socialGraph";

export default function ArchiveTable({
  rows,
  follows = new Set<string>(),
  getRelation,
  label,
}: {
  rows: Row[];
  follows?: Set<string>;
  getRelation?: (pubkey: string) => SocialRelation;
  label?: string;
}) {
  const t = useT();
  return (
    <div
      tabIndex={0}
      role="region"
      aria-label={label ?? t("browse.table.label")}
      className="table-wrapper rounded border border-edge bg-panel"
    >
      <table className="w-full text-left border-collapse min-w-[680px]">
        <thead>
          <tr className="border-b border-edge bg-panel-subtle font-mono text-[10px] font-semibold uppercase tracking-widest text-ink-faint">
            <th scope="col" className="py-2.5 px-3">{t("browse.table.name")}</th>
            <th scope="col" className="py-2.5 px-1.5">{t("browse.table.type")}</th>
            <th scope="col" className="py-2.5 px-1.5">{t("browse.table.format")}</th>
            <th scope="col" className="py-2.5 px-1.5 text-right">{t("browse.table.size")}</th>
            <th scope="col" className="py-2.5 px-1.5">{t("browse.table.license")}</th>
            <th scope="col" className="py-2.5 px-1.5">{t("browse.table.publisher")}</th>
            <th scope="col" className="py-2.5 px-1.5">{t("browse.table.health")}</th>
            <th scope="col" className="py-2.5 px-1.5 text-right">{t("browse.table.sl")}</th>
            <th scope="col" className="py-2.5 px-3 text-right">Magnet</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-edge/70 text-xs">
          {rows.map((row) => {
            const { m, health } = row;
            const hashesPublished = m.files.length > 0 && m.files.every((f) => Boolean(f.sha256));
            const relation = row.social ?? getRelation?.(m.event.pubkey) ?? null;
            const followed = relation ? relation.isFollowed : follows.has(m.event.pubkey);
            const magnet = magnetFor(m);
            const nfLikes = archiveLikes(m);
            const hfLikes = archiveHfLikes(m);
            const fmtLabel = [
              ...m.formats.map((f) => f.toUpperCase()),
              m.quantization ? `(${m.quantization})` : "",
            ]
              .filter(Boolean)
              .join(" ");

            return (
              <tr
                key={m.event.id}
                className="hover:bg-panel-elevated/60 transition-colors"
              >
                <th scope="row" className="py-2.5 px-3 font-normal max-w-[220px]">
                  <Link
                    to={`/model/${m.infoHashHex}`}
                    className="font-display text-sm font-semibold text-ink hover:text-primary block truncate"
                    title={m.title}
                  >
                    {m.title}
                  </Link>
                  <div className="flex items-center gap-2 min-w-0 font-mono text-[10px] text-ink-faint">
                    <span className="truncate" title={m.modelId}>
                      {m.modelId}
                    </span>
                    {nfLikes > 0 && (
                      <span
                        className="inline-flex items-center gap-0.5 text-primary font-semibold shrink-0 tabular-nums"
                        title={t("browse.likes.nfTitle", { count: nfLikes.toLocaleString() })}
                      >
                        <Heart className="w-2.5 h-2.5 fill-current" aria-hidden="true" />
                        {formatCompactCount(nfLikes)}
                      </span>
                    )}
                    {hfLikes > 0 && (
                      <span
                        className="inline-flex items-center gap-0.5 text-ink-faint shrink-0 tabular-nums"
                        title={t("browse.likes.hfTitle", { count: hfLikes.toLocaleString() })}
                      >
                        <Heart className="w-2.5 h-2.5" aria-hidden="true" />
                        HF {formatCompactCount(hfLikes)}
                      </span>
                    )}
                  </div>
                </th>
                <td className="py-2.5 px-1.5 whitespace-nowrap">
                  <div className="inline-flex items-center gap-1">
                    <TypeBadge type={m.type} />
                    {m.ipfsCids.length > 0 && (
                      <span
                        className="inline-flex items-center rounded border border-info/40 bg-info-tint px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-info"
                        title={tCount("browse.table.ipfs", m.ipfsCids.length)}
                      >
                        IPFS
                      </span>
                    )}
                  </div>
                </td>
                <td className="py-2.5 px-1.5 font-mono text-[11px] text-ink-dim whitespace-nowrap">
                  {fmtLabel || "—"}
                </td>
                <td className="py-2.5 px-1.5 text-right font-mono text-[11px] text-ink tabular-nums whitespace-nowrap">
                  {m.totalSize > 0 ? humanSize(m.totalSize) : "—"}
                </td>
                <td className="py-2.5 px-1.5 font-mono text-[11px] text-ink-dim whitespace-nowrap">
                  {m.license ?? "—"}
                </td>
                <td className="py-2.5 px-1.5 whitespace-nowrap">
                  {m.event.pubkey ? (
                    <PublisherBadge
                      pubkey={m.event.pubkey}
                      relation={relation}
                      followed={followed}
                      hashesPublished={hashesPublished}
                      compact
                    />
                  ) : (
                    <TrustBadge
                      hashesPublished={hashesPublished}
                      followed={followed}
                      relation={relation}
                    />
                  )}
                </td>
                <td className="py-2.5 px-1.5 whitespace-nowrap">
                  <HealthBadge h={health} compact />
                </td>
                <td className="py-2.5 px-1.5 text-right font-mono text-[11px] tabular-nums whitespace-nowrap">
                  {health.source === "none" ? (
                    <span className="text-ink-faint">—</span>
                  ) : (
                    <>
                      <span
                        className={
                          health.health === "endangered"
                            ? "text-danger font-semibold"
                            : health.health === "vulnerable"
                              ? "text-warn font-semibold"
                              : "text-ok font-semibold"
                        }
                      >
                        {health.seeders}
                      </span>
                      <span className="text-ink-faint"> / </span>
                      <span className="text-ink-dim">{health.leechers}</span>
                    </>
                  )}
                </td>
                <td className="py-2.5 px-3 text-right whitespace-nowrap">
                  <a
                    href={magnet}
                    className="inline-flex items-center gap-1 rounded bg-primary px-2 py-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-on-primary hover:bg-primary-hover transition-colors"
                    title={t("browse.table.magnetTitle")}
                  >
                    <Magnet className="w-3 h-3" aria-hidden="true" />
                    Magnet
                  </a>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
