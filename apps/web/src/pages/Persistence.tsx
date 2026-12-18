/**
 * Bitcoin Catalog Persistence & Rolling UTXO Baton Lineage (/persistence).
 *
 * Publishes NostrFace's canonical `(network, trusted_genesis_txid)` + `authority_id`
 * root of trust, live rolling `vout[1]` Baton Tip, checkpoint BTIH/IPFS locators,
 * 80-byte `OAP\x06` `OP_RETURN` byte layout, and copyable offline `oap recover`
 * verification commands.
 */
import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Database,
  FileJson,
  Link2,
  Magnet,
  RefreshCw,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import { Badge, CopyCommand, Panel, StatTile } from "../components/ui";
import { humanSize } from "../lib/format";
import { usePageTitle, useT } from "../lib/i18n";
import {
  NOSTRFACE_OAP_NAMESPACE_HEX,
  buildCheckpointMagnetUri,
  buildMempoolTxUrl,
  buildOapDecodeCommand,
  buildOapEtchDryRunCommand,
  buildOapRecoverCommand,
  buildOpreturnLineageApiUrl,
  buildOpreturnMessageUrl,
  buildOpreturnProtocolUrl,
  fetchOapLineage,
  getCachedOapLineage,
  shortHex,
  type ResolvedOapLineage,
} from "../lib/oapLineage";
import { RELAYS_CHANGED_EVENT, isOnionOrigin } from "../lib/store";

function CopyField({
  label,
  value,
  placeholder,
  href,
  secondaryHref,
  secondaryLabel,
}: {
  label: string;
  value: string | null | undefined;
  placeholder: string;
  href?: string | null;
  secondaryHref?: string | null;
  secondaryLabel?: string;
}) {
  const t = useT();
  const [copied, setCopied] = useState(false);

  const onCopy = async () => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[10px] font-semibold uppercase tracking-widest text-ink-faint">
          {label}
        </span>
        <div className="flex items-center gap-2">
          {href && value && (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-primary hover:underline"
            >
              opreturn.xyz
              <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
            </a>
          )}
          {secondaryHref && value && (
            <a
              href={secondaryHref}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-info hover:underline"
            >
              {secondaryLabel ?? t("persistence.action.mempool")}
              <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
            </a>
          )}
        </div>
      </div>
      <div className="flex items-center gap-2 rounded border border-edge bg-panel-subtle px-2.5 py-1.5 font-mono text-xs">
        {value ? (
          <>
            <code className="flex-1 min-w-0 break-all text-ink">{value}</code>
            <button
              type="button"
              onClick={() => void onCopy()}
              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider hover:text-primary hover:bg-panel-elevated transition-colors shrink-0 cursor-pointer ${
                copied ? "text-ok" : "text-ink-dim"
              }`}
              aria-label={`${t("shell.copy.copy")} ${label}`}
            >
              {copied ? (
                <Check className="w-3.5 h-3.5 text-ok" aria-hidden="true" />
              ) : (
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>{copied ? t("shell.copy.copied") : t("shell.copy.copy")}</span>
            </button>
          </>
        ) : (
          <span className="text-ink-faint italic">{placeholder}</span>
        )}
      </div>
    </div>
  );
}

export default function Persistence() {
  const t = useT();
  usePageTitle(t("persistence.pageTitle"));

  const [resolved, setResolved] = useState<ResolvedOapLineage>(() => getCachedOapLineage());
  const [refreshing, setRefreshing] = useState(false);
  const onion = isOnionOrigin();

  const reload = useCallback(async () => {
    setRefreshing(true);
    try {
      const next = await fetchOapLineage();
      setResolved(next);
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void reload();
    if (typeof window === "undefined") return;
    const onRelays = () => void reload();
    window.addEventListener(RELAYS_CHANGED_EVENT, onRelays);
    return () => window.removeEventListener(RELAYS_CHANGED_EVENT, onRelays);
  }, [reload]);

  const { lineage, pinnedMismatch, mismatchReason } = resolved;
  const isActive = lineage.status === "active" && Boolean(lineage.genesisTxid);
  const nsHex = lineage.namespaceHex || NOSTRFACE_OAP_NAMESPACE_HEX;

  const genesisOpreturnUrl = lineage.genesisTxid
    ? buildOpreturnMessageUrl(lineage.genesisTxid, lineage.network)
    : null;
  const genesisMempoolUrl = lineage.genesisTxid
    ? buildMempoolTxUrl(lineage.genesisTxid, lineage.network)
    : null;
  const tipOpreturnUrl = lineage.latestTxid
    ? buildOpreturnMessageUrl(lineage.latestTxid, lineage.network)
    : null;
  const tipMempoolUrl = lineage.latestTxid
    ? buildMempoolTxUrl(lineage.latestTxid, lineage.network)
    : null;
  const opreturnLineageJsonUrl = lineage.genesisTxid
    ? buildOpreturnLineageApiUrl(lineage.genesisTxid, lineage.network)
    : null;
  const checkpointMagnet =
    lineage.latestMagnetUri ||
    buildCheckpointMagnetUri(lineage.latestBtih, lineage.cborBytes);

  const modeLabel =
    lineage.latestMode === "incremental"
      ? t("persistence.mode.incremental")
      : t("persistence.mode.full");

  const wireRows = [
    { bytes: "0..3 (4B)", field: t("persistence.wire.r1Field"), val: t("persistence.wire.r1Val") },
    { bytes: "4..5 (2B)", field: t("persistence.wire.r2Field"), val: t("persistence.wire.r2Val") },
    {
      bytes: "6..13 (8B)",
      field: t("persistence.wire.r3Field"),
      val: t("persistence.wire.r3Val", { nsHex }),
    },
    { bytes: "14..21 (8B)", field: t("persistence.wire.r4Field"), val: t("persistence.wire.r4Val") },
    { bytes: "22..23 (2B)", field: t("persistence.wire.r5Field"), val: t("persistence.wire.r5Val") },
    { bytes: "24..55 (32B)", field: t("persistence.wire.r6Field"), val: t("persistence.wire.r6Val") },
    { bytes: "56..79 (24B)", field: t("persistence.wire.r7Field"), val: t("persistence.wire.r7Val") },
  ];

  return (
    <main className="mx-auto max-w-[1120px] px-4 sm:px-6 py-8 sm:py-12 space-y-6">
      {/* Header */}
      <header className="space-y-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="inline-flex items-center gap-2 rounded border border-edge-strong bg-panel-subtle px-2.5 py-1 font-mono text-[10px] uppercase tracking-widest text-warn">
            <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
            {t("persistence.kicker")}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {pinnedMismatch ? (
              <Badge tone="danger">
                <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                {t("persistence.status.mismatch")}
              </Badge>
            ) : isActive ? (
              <Badge tone="verified">
                <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                {t("persistence.status.active")}
              </Badge>
            ) : (
              <Badge tone="claimed">
                <Clock className="w-3 h-3" aria-hidden="true" />
                {t("persistence.status.preGenesis")}
              </Badge>
            )}

            <button
              type="button"
              onClick={() => void reload()}
              disabled={refreshing}
              className="inline-flex items-center gap-1 rounded border border-edge-strong bg-panel-subtle px-2.5 py-1 font-mono text-[11px] font-semibold uppercase tracking-wider text-ink-dim hover:border-primary hover:text-primary disabled:opacity-50 transition-colors cursor-pointer"
            >
              <RefreshCw
                className={`w-3 h-3 ${refreshing ? "animate-spin text-primary" : ""}`}
                aria-hidden="true"
              />
              {t("persistence.refresh")}
            </button>

            <a
              href={buildOpreturnProtocolUrl()}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded border border-edge-strong bg-panel-subtle px-2.5 py-1 font-mono text-[11px] font-semibold uppercase tracking-wider text-primary hover:border-primary transition-colors"
            >
              {t("persistence.explorerOpreturn")}
              <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
            </a>

            <a
              href="/api/oap-lineage.json"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded border border-edge-strong bg-panel-subtle px-2.5 py-1 font-mono text-[11px] font-semibold uppercase tracking-wider text-ink-dim hover:border-primary hover:text-primary transition-colors"
            >
              <FileJson className="w-3 h-3" aria-hidden="true" />
              {t("persistence.action.json")}
            </a>
          </div>
        </div>

        <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-ink">
          {t("persistence.title")}
        </h1>
        <p className="font-mono text-xs sm:text-sm text-ink-dim leading-relaxed max-w-4xl">
          {t("persistence.subtitle")}
        </p>
      </header>

      {/* Tor .onion & Pinned Mismatch Notices */}
      {onion && (
        <div className="rounded border border-info/40 bg-info-tint px-3.5 py-2.5 font-mono text-xs text-info">
          {t("persistence.onionNotice")}
        </div>
      )}

      {pinnedMismatch && (
        <div className="rounded border border-danger/50 bg-danger-tint px-3.5 py-2.5 font-mono text-xs text-danger">
          {t("persistence.mismatchNotice", { reason: mismatchReason ?? "mismatch" })}
        </div>
      )}

      {!isActive && (
        <Panel className="p-4 sm:p-5 border-warn/40 space-y-2">
          <div className="flex items-center gap-2 font-display text-base font-bold text-warn">
            <Clock className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{t("persistence.preGenesisTitle")}</span>
          </div>
          <p className="font-mono text-xs text-ink-dim leading-relaxed">
            {t("persistence.preGenesisBody")}
          </p>
        </Panel>
      )}

      {/* KPI Tiles */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <StatTile
          label={t("persistence.kpi.network")}
          value={(lineage.network || "mainnet").toUpperCase()}
          sub={lineage.schema}
          tone="text-warn"
          icon={<ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />}
        />
        <StatTile
          label={t("persistence.kpi.namespace")}
          value={`ns:${nsHex.slice(0, 8)}…`}
          sub={`${lineage.namespace} (${nsHex})`}
          tone="text-ink"
          icon={<Link2 className="w-3.5 h-3.5" aria-hidden="true" />}
        />
        <StatTile
          label={t("persistence.kpi.sequence")}
          value={
            isActive && lineage.latestSequence !== null
              ? `SEQ #${lineage.latestSequence}`
              : t("persistence.kpi.sequencePre")
          }
          sub={isActive ? modeLabel : t("persistence.mode.full")}
          tone={isActive ? "text-ok" : "text-ink-dim"}
          icon={<Clock className="w-3.5 h-3.5" aria-hidden="true" />}
        />
        <StatTile
          label={t("persistence.kpi.objects")}
          value={
            isActive && typeof lineage.activeCatalogObjects === "number"
              ? lineage.activeCatalogObjects.toLocaleString()
              : t("persistence.kpi.objectsPre")
          }
          sub={
            isActive && typeof lineage.cborBytes === "number" && lineage.cborBytes > 0
              ? `${humanSize(lineage.cborBytes)} CBOR · ~202 vB tx`
              : `~202 vB · ${t("persistence.kpi.wireSub")}`
          }
          tone="text-primary"
          icon={<Database className="w-3.5 h-3.5" aria-hidden="true" />}
        />
      </section>

      {/* Genesis Root of Trust vs. Current UTXO Baton Tip */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Card 1: Genesis Root of Trust */}
        <Panel className="p-4 sm:p-5 space-y-4 flex flex-col justify-between">
          <div className="space-y-3">
            <div className="space-y-1">
              <div className="font-mono text-[10px] font-semibold uppercase tracking-widest text-warn">
                {t("persistence.genesisCard.eyebrow")}
              </div>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <h2 className="font-display text-lg font-bold text-ink">
                  {t("persistence.genesisCard.title")}
                </h2>
                {opreturnLineageJsonUrl && (
                  <a
                    href={opreturnLineageJsonUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-primary hover:underline"
                  >
                    {t("persistence.action.lineageApi")}
                    <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
                  </a>
                )}
              </div>
              <p className="font-mono text-xs text-ink-dim leading-relaxed">
                {t("persistence.genesisCard.desc", { nsHex })}
              </p>
            </div>

            <div className="space-y-3 pt-1">
              <CopyField
                label={t("persistence.field.genesisTxid")}
                value={lineage.genesisTxid}
                placeholder={t("persistence.field.unanchored")}
                href={genesisOpreturnUrl}
                secondaryHref={genesisMempoolUrl}
              />
              <CopyField
                label={t("persistence.field.authorityId")}
                value={lineage.authorityId}
                placeholder={t("persistence.field.unanchored")}
              />
              <CopyField
                label={`${t("persistence.kpi.namespace")} (BLAKE3[0..8])`}
                value={`${lineage.namespace} (${nsHex})`}
                placeholder={nsHex}
              />
              {lineage.genesisBtih && (
                <CopyField
                  label={t("persistence.field.genesisBtih")}
                  value={lineage.genesisBtih}
                  placeholder={t("persistence.field.unanchored")}
                />
              )}
            </div>
          </div>

          {lineage.genesisAnchoredAt && (
            <div className="pt-2 border-t border-edge font-mono text-[11px] text-ink-faint flex items-center justify-between">
              <span>{t("persistence.field.updatedAt")} (Seq #0)</span>
              <span className="text-ink-dim">{lineage.genesisAnchoredAt}</span>
            </div>
          )}
        </Panel>

        {/* Card 2: Current Rolling UTXO Baton Tip */}
        <Panel className="p-4 sm:p-5 space-y-4 flex flex-col justify-between">
          <div className="space-y-3">
            <div className="space-y-1">
              <div className="font-mono text-[10px] font-semibold uppercase tracking-widest text-primary">
                {t("persistence.tipCard.eyebrow")}
              </div>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <h2 className="font-display text-lg font-bold text-ink">
                  {t("persistence.tipCard.title")}
                </h2>
                {checkpointMagnet && (
                  <a
                    href={checkpointMagnet}
                    className="inline-flex items-center gap-1 rounded border border-primary/50 bg-primary-tint px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-primary hover:bg-primary hover:text-on-primary transition-colors"
                  >
                    <Magnet className="w-3 h-3" aria-hidden="true" />
                    {t("persistence.action.magnet")}
                  </a>
                )}
              </div>
              <p className="font-mono text-xs text-ink-dim leading-relaxed">
                {t("persistence.tipCard.desc")}
              </p>
            </div>

            <div className="space-y-3 pt-1">
              <CopyField
                label={t("persistence.field.latestTxid")}
                value={lineage.latestTxid}
                placeholder={t("persistence.field.unanchored")}
                href={tipOpreturnUrl}
                secondaryHref={tipMempoolUrl}
              />
              <CopyField
                label={t("persistence.field.prevTxid")}
                value={
                  isActive
                    ? lineage.prevAnchorTxid
                      ? `${lineage.prevAnchorTxid}:1`
                      : t("persistence.field.genesisRoot")
                    : null
                }
                placeholder={t("persistence.field.unanchored")}
                href={
                  lineage.prevAnchorTxid
                    ? buildOpreturnMessageUrl(lineage.prevAnchorTxid, lineage.network)
                    : null
                }
                secondaryHref={
                  lineage.prevAnchorTxid
                    ? buildMempoolTxUrl(lineage.prevAnchorTxid, lineage.network)
                    : null
                }
              />
              <CopyField
                label={t("persistence.field.btih")}
                value={lineage.latestBtih}
                placeholder={t("persistence.field.unanchored")}
              />
              {lineage.latestIpfsCarRootCid && (
                <CopyField
                  label={t("persistence.field.ipfsCid")}
                  value={lineage.latestIpfsCarRootCid}
                  placeholder="—"
                />
              )}
              <CopyField
                label={t("persistence.field.superRoot")}
                value={lineage.catalogSuperRootBlake3}
                placeholder={t("persistence.field.unanchored")}
              />
              <CopyField
                label={t("persistence.field.commitment")}
                value={lineage.commitmentDigestBlake3}
                placeholder={t("persistence.field.unanchored")}
              />
              <CopyField
                label={t("persistence.field.opReturnHex")}
                value={lineage.opReturnHex}
                placeholder={t("persistence.field.unanchored")}
              />
            </div>
          </div>

          {lineage.updatedAt && (
            <div className="pt-2 border-t border-edge font-mono text-[11px] text-ink-faint flex items-center justify-between">
              <span>{t("persistence.field.updatedAt")}</span>
              <span className="text-ink-dim">{lineage.updatedAt}</span>
            </div>
          )}
        </Panel>
      </section>

      {/* Offline Verification & Autonomous Catalog Recovery */}
      <Panel className="p-4 sm:p-5 space-y-4">
        <div className="space-y-1">
          <div className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-widest text-primary">
            <Terminal className="w-3.5 h-3.5" aria-hidden="true" />
            {t("persistence.recover.eyebrow")}
          </div>
          <h2 className="font-display text-lg font-bold text-ink">
            {t("persistence.recover.title")}
          </h2>
          <p className="font-mono text-xs text-ink-dim leading-relaxed">
            {t("persistence.recover.body")}
          </p>
        </div>

        <div className="space-y-3">
          <div className="space-y-1">
            <div className="font-mono text-[11px] font-semibold text-ink-dim">
              {t("persistence.recover.cmdRecoverLabel")}
            </div>
            <CopyCommand wrap command={buildOapRecoverCommand(lineage)} />
          </div>

          <div className="space-y-1">
            <div className="font-mono text-[11px] font-semibold text-ink-dim">
              {t("persistence.recover.cmdDecodeLabel")}
            </div>
            <CopyCommand wrap command={buildOapDecodeCommand(lineage.opReturnHex)} />
          </div>

          <div className="space-y-1">
            <div className="font-mono text-[11px] font-semibold text-ink-faint">
              {t("persistence.recover.cmdOperatorLabel")}
            </div>
            <CopyCommand wrap command={buildOapEtchDryRunCommand()} />
          </div>
        </div>
      </Panel>

      {/* Verified Checkpoint Baton Chain Ledger (shown once Sequence 0 is anchored) */}
      {lineage.history.length > 0 && (
        <Panel className="p-4 sm:p-5 space-y-3">
          <div className="space-y-0.5">
            <div className="font-mono text-[10px] font-semibold uppercase tracking-widest text-primary">
              {t("persistence.history.eyebrow")}
            </div>
            <h2 className="font-display text-lg font-bold text-ink">
              {t("persistence.history.title")}
            </h2>
          </div>

          <div className="overflow-x-auto rounded border border-edge">
            <table className="w-full text-left font-mono text-xs">
              <thead className="bg-panel-subtle border-b border-edge text-[10px] uppercase tracking-wider text-ink-faint">
                <tr>
                  <th className="px-3 py-2">{t("persistence.history.colSeq")}</th>
                  <th className="px-3 py-2">{t("persistence.history.colMode")}</th>
                  <th className="px-3 py-2">{t("persistence.history.colTxid")}</th>
                  <th className="px-3 py-2">{t("persistence.history.colSpends")}</th>
                  <th className="px-3 py-2">{t("persistence.history.colBtih")}</th>
                  <th className="px-3 py-2">{t("persistence.history.colItems")}</th>
                  <th className="px-3 py-2">{t("persistence.history.colTime")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-edge/60">
                {lineage.history.map((step) => {
                  const txOpreturn = buildOpreturnMessageUrl(step.txid, lineage.network);
                  const txMempool = buildMempoolTxUrl(step.txid, lineage.network);
                  const prevUrl = step.prevAnchorTxid
                    ? buildOpreturnMessageUrl(step.prevAnchorTxid, lineage.network) ??
                      buildMempoolTxUrl(step.prevAnchorTxid, lineage.network)
                    : null;
                  return (
                    <tr key={`${step.sequence}:${step.txid}`} className="hover:bg-panel-subtle/60">
                      <td className="px-3 py-2 whitespace-nowrap font-semibold text-ink">
                        <div className="inline-flex items-center gap-1.5">
                          <span>#{step.sequence}</span>
                          {step.sequence === 0 && (
                            <Badge tone="claimed">{t("persistence.history.genesisBadge")}</Badge>
                          )}
                          {step.batonReset && (
                            <Badge tone="danger">{t("persistence.history.resetBadge")}</Badge>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <Badge tone={step.mode === "incremental" ? "info" : "verified"}>
                          {step.mode === "incremental" ? "0x02 DELTA" : "0x01 FULL"}
                        </Badge>
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <code className="text-ink">{shortHex(step.txid, 10, 8)}</code>
                          {txOpreturn && (
                            <a
                              href={txOpreturn}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-[10px] text-primary hover:underline"
                            >
                              OAP
                            </a>
                          )}
                          {txMempool && (
                            <a
                              href={txMempool}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-[10px] text-info hover:underline"
                            >
                              TX
                            </a>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap text-ink-dim">
                        {step.prevAnchorTxid ? (
                          prevUrl ? (
                            <a
                              href={prevUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="hover:text-primary hover:underline"
                            >
                              {shortHex(step.prevAnchorTxid, 8, 6)}:1
                            </a>
                          ) : (
                            <code>{shortHex(step.prevAnchorTxid, 8, 6)}:1</code>
                          )
                        ) : (
                          <span className="text-ink-faint">—</span>
                        )}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap text-ink-dim">
                        {step.btih ? <code>{shortHex(step.btih, 8, 6)}</code> : "—"}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap tabular-nums text-ink-dim">
                        {typeof step.activeCatalogObjects === "number" && step.activeCatalogObjects > 0
                          ? step.activeCatalogObjects.toLocaleString()
                          : typeof step.itemCount === "number"
                            ? step.itemCount.toLocaleString()
                            : "—"}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap text-ink-faint">
                        {step.anchoredAt ? step.anchoredAt.slice(0, 19).replace("T", " ") : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      {/* 80-Byte OAP\x06 OP_RETURN Byte Layout Reference */}
      <Panel className="p-4 sm:p-5 space-y-3">
        <div className="space-y-0.5">
          <div className="font-mono text-[10px] font-semibold uppercase tracking-widest text-ink-faint">
            {t("persistence.wire.eyebrow")}
          </div>
          <h2 className="font-display text-base font-bold text-ink">
            {t("persistence.wire.title")}
          </h2>
        </div>

        <div className="overflow-x-auto rounded border border-edge">
          <table className="w-full text-left font-mono text-xs">
            <thead className="bg-panel-subtle border-b border-edge text-[10px] uppercase tracking-wider text-ink-faint">
              <tr>
                <th className="px-3 py-2 w-36">{t("persistence.wire.colBytes")}</th>
                <th className="px-3 py-2 w-52">{t("persistence.wire.colField")}</th>
                <th className="px-3 py-2">{t("persistence.wire.colValue")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-edge/60">
              {wireRows.map((row) => (
                <tr key={row.bytes} className="hover:bg-panel-subtle/50">
                  <td className="px-3 py-2 whitespace-nowrap text-primary font-semibold">
                    {row.bytes}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap text-ink font-semibold">
                    {row.field}
                  </td>
                  <td className="px-3 py-2 text-ink-dim">{row.val}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </main>
  );
}
