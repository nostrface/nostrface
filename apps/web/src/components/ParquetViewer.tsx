/**
 * Zero-download HTTP-Range Parquet Dataset Viewer (`hyparquet` + `hyparquet-compressors`).
 *
 * Lazy-loaded only when a user opens the Dataset Preview tab or clicks a `.parquet`
 * file — zero main-bundle overhead. Streams only the Parquet footer + requested page
 * of rows via `/api/parquet-range` (SSRF-locked, edge-cached) so even multi-GB shards
 * preview in ~100–300 KB. Strictly disabled on `.onion` origins to prevent clearnet leaks.
 */
import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Database,
  Download,
  ExternalLink,
  Search,
  Table2,
  X,
} from "lucide-react";
import type { ParsedModelEvent } from "@nostrface/core";
import { isOnionBrowser, resolvePreviewUrls } from "./FilePreview";
import { Badge, Button, LoadingLine } from "./ui";
import { humanSize } from "../lib/format";
import {
  formatParquetCell,
  matchesParquetRowFilter,
  parquetColumnTypeLabel,
  type FormattedParquetCell,
} from "../lib/parquetPreview";

export interface ParquetFileEntry {
  name: string;
  size: number;
  sha256?: string;
}

interface ParquetColumnMeta {
  name: string;
  typeLabel: string;
}

interface ExpandedCell {
  rowIndex: number;
  column: string;
  cell: FormattedParquetCell;
}

const PAGE_SIZE = 25;
const MAX_PREVIEW_COLUMNS = 32;
const MAX_SHARD_RANGE_BUDGET_BYTES = 16 * 1024 * 1024; // 16 MiB per shard view
const MAX_SELECT_SHARDS = 250;
let workerParquetProxyAvailable: boolean | null = null;

function ParquetImageThumb({ bytes, mime, alt }: { bytes: Uint8Array; mime: string; alt: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy], { type: mime });
    const url = URL.createObjectURL(blob);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [bytes, mime]);

  if (!src) return <span className="text-ink-faint">{alt}</span>;
  return (
    <img
      src={src}
      alt={alt}
      className="max-h-20 max-w-[140px] rounded border border-edge object-contain bg-black/20"
      loading="lazy"
    />
  );
}

export default function ParquetViewer({
  model,
  files,
  selectedFileName,
  onSelectFileName,
}: {
  model: ParsedModelEvent;
  files: readonly ParquetFileEntry[];
  selectedFileName?: string | null;
  onSelectFileName?: (name: string) => void;
}) {
  const [activeName, setActiveName] = useState<string>(
    () =>
      (selectedFileName && files.some((f) => f.name === selectedFileName)
        ? selectedFileName
        : files[0]?.name) ?? "",
  );

  useEffect(() => {
    if (selectedFileName && files.some((f) => f.name === selectedFileName)) {
      setActiveName(selectedFileName);
      setPage(0);
      setExpanded(null);
    } else if (!files.some((f) => f.name === activeName)) {
      setActiveName(files[0]?.name ?? "");
      setPage(0);
      setExpanded(null);
    }
  }, [selectedFileName, files]);

  const activeFile = useMemo(
    () => files.find((f) => f.name === activeName) ?? files[0] ?? null,
    [files, activeName],
  );

  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [totalRows, setTotalRows] = useState<number>(0);
  const [rowGroups, setRowGroups] = useState<number>(0);
  const [columns, setColumns] = useState<ParquetColumnMeta[]>([]);
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [bytesFetched, setBytesFetched] = useState<number>(0);
  const [activeMirrorHost, setActiveMirrorHost] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<ExpandedCell | null>(null);
  const [copiedCell, setCopiedCell] = useState(false);

  const isOnion = isOnionBrowser();

  useEffect(() => {
    if (!activeFile || isOnion) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setExpanded(null);

    const run = async () => {
      const candidates = resolvePreviewUrls(model, activeFile.name);
      if (candidates.length === 0) {
        throw new Error("No HTTPS mirror URL available on this archive for HTTP-Range Parquet reading.");
      }

      const [{ parquetMetadataAsync, parquetReadObjects, parquetSchema, cachedAsyncBuffer }, compressorsMod] =
        await Promise.all([
          import("hyparquet"),
          import("hyparquet-compressors").catch(() => null),
        ]);
      const compressors = compressorsMod?.compressors;

      let lastErr: unknown = null;
      for (const mirrorUrl of candidates) {
        if (cancelled) return;
        let fetchedForMirror = 0;
        const fetchDirectRange = async (clampedStart: number, clampedEnd: number): Promise<ArrayBuffer> => {
          const directRes = await fetch(mirrorUrl, {
            headers: { Range: `bytes=${clampedStart}-${clampedEnd - 1}` },
            credentials: "omit",
            referrerPolicy: "no-referrer",
          });
          if (directRes.status !== 206 && !(directRes.status === 200 && clampedStart === 0)) {
            throw new Error(`HTTP ${directRes.status} reading Parquet bytes ${clampedStart}-${clampedEnd - 1}`);
          }
          const ab = await directRes.arrayBuffer();
          const wantLen = clampedEnd - clampedStart;
          return ab.byteLength > wantLen ? ab.slice(0, wantLen) : ab;
        };

        const asyncFile = cachedAsyncBuffer({
          byteLength: activeFile.size,
          slice: async (start: number, end?: number) => {
            const clampedStart = Math.max(0, Math.floor(start));
            const clampedEnd = Math.min(activeFile.size, Math.floor(end ?? activeFile.size));
            if (clampedEnd <= clampedStart) return new ArrayBuffer(0);
            const wantBytes = clampedEnd - clampedStart;
            if (fetchedForMirror + wantBytes > MAX_SHARD_RANGE_BUDGET_BYTES) {
              throw new Error(
                `Parquet preview exceeded ${(MAX_SHARD_RANGE_BUDGET_BYTES / (1024 * 1024)).toFixed(0)} MiB HTTP-Range safety budget — pull locally via nf pull to inspect large row groups`,
              );
            }

            let ab: ArrayBuffer;
            if (workerParquetProxyAvailable === false) {
              ab = await fetchDirectRange(clampedStart, clampedEnd);
            } else {
              const rangeUrl = `/api/parquet-range?url=${encodeURIComponent(mirrorUrl)}&start=${clampedStart}&end=${clampedEnd - 1}`;
              try {
                const res = await fetch(rangeUrl, { headers: { Accept: "application/octet-stream" } });
                const ct = (res.headers.get("content-type") || "").toLowerCase();
                if (res.ok && !ct.includes("text/html")) {
                  workerParquetProxyAvailable = true;
                  ab = await res.arrayBuffer();
                } else if (res.status === 404 || ct.includes("text/html")) {
                  // Vite dev, static Nsite gateway, or non-Worker host -> fall back to direct CORS HTTP Range
                  workerParquetProxyAvailable = false;
                  ab = await fetchDirectRange(clampedStart, clampedEnd);
                } else {
                  throw new Error(`HTTP ${res.status} reading Parquet bytes ${clampedStart}-${clampedEnd - 1}`);
                }
              } catch (proxyErr) {
                if (workerParquetProxyAvailable === true) throw proxyErr;
                workerParquetProxyAvailable = false;
                ab = await fetchDirectRange(clampedStart, clampedEnd);
              }
            }

            fetchedForMirror += ab.byteLength;
            if (!cancelled) setBytesFetched(fetchedForMirror);
            return ab;
          },
        });

        try {
          const metadata = await parquetMetadataAsync(asyncFile);
          if (cancelled) return;
          const schemaTree = parquetSchema(metadata);
          const allCols: ParquetColumnMeta[] = (schemaTree.children ?? []).map((child) => ({
            name: child.element.name,
            typeLabel: parquetColumnTypeLabel(child.element),
          }));
          const cols = allCols.slice(0, MAX_PREVIEW_COLUMNS);
          const numRows = Number(metadata.num_rows ?? 0);
          const rowStart = page * PAGE_SIZE;
          const rowEnd = Math.min(numRows, rowStart + PAGE_SIZE);
          const pageRows =
            numRows > 0 && rowStart < numRows
              ? await parquetReadObjects({
                  file: asyncFile,
                  metadata,
                  compressors,
                  columns: allCols.length > MAX_PREVIEW_COLUMNS ? cols.map((c) => c.name) : undefined,
                  rowStart,
                  rowEnd,
                })
              : [];

          if (cancelled) return;
          setColumns(cols);
          setTotalRows(numRows);
          setRowGroups(metadata.row_groups?.length ?? 0);
          setRows(pageRows as Record<string, unknown>[]);
          try {
            setActiveMirrorHost(new URL(mirrorUrl).hostname);
          } catch {
            setActiveMirrorHost(null);
          }
          setLoading(false);
          return;
        } catch (err) {
          lastErr = err;
        }
      }
      throw lastErr instanceof Error ? lastErr : new Error("Failed to preview Parquet file from mirrors.");
    };

    run().catch((err) => {
      if (cancelled) return;
      setError(err instanceof Error ? err.message : "Failed to load Parquet preview");
      setLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [model, activeFile?.name, activeFile?.size, page, isOnion]);

  const filteredRows = useMemo(
    () =>
      rows
        .map((row, idx) => ({ row, rowIndex: page * PAGE_SIZE + idx }))
        .filter(({ row }) => matchesParquetRowFilter(row, filter)),
    [rows, page, filter],
  );

  const totalPages = Math.max(1, Math.ceil(totalRows / PAGE_SIZE));
  const savedPct =
    activeFile && activeFile.size > 0 && bytesFetched > 0
      ? Math.max(0, (1 - bytesFetched / activeFile.size) * 100)
      : null;

  const exportPageJson = () => {
    const payload = JSON.stringify(
      filteredRows.map((r) => r.row),
      (_k, v) => {
        if (typeof v === "bigint") return v.toString();
        if (v instanceof Uint8Array) return `[binary ${v.byteLength}B]`;
        return v;
      },
      2,
    );
    const blob = new Blob([payload], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(activeFile?.name.split("/").pop() || "dataset").replace(/\.parquet$/i, "")}-rows-${page * PAGE_SIZE + 1}-${page * PAGE_SIZE + filteredRows.length}.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  if (files.length === 0 || !activeFile) {
    return (
      <div className="font-mono text-xs text-ink-dim py-6 text-center">
        No <code>.parquet</code> files in this archive.
      </div>
    );
  }

  if (isOnion) {
    return (
      <div className="rounded border border-edge bg-panel-subtle p-5 font-mono text-xs text-ink-dim space-y-2">
        <div className="flex items-center gap-2 text-ink font-semibold">
          <Database className="w-4 h-4 text-primary" aria-hidden="true" />
          <span>Parquet preview disabled on Tor .onion</span>
        </div>
        <p>
          Browser HTTP-Range previews are disabled on <code>.onion</code> mirrors to prevent any clearnet
          requests. Pull the dataset locally via <code>nf pull</code> to inspect Parquet shards offline.
        </p>
      </div>
    );
  }

  const directMirrorUrl = resolvePreviewUrls(model, activeFile.name)[0] ?? null;

  return (
    <div className="space-y-4">
      {/* Header & Shard Selector */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap min-w-0">
          <Table2 className="w-4 h-4 text-primary shrink-0" aria-hidden="true" />
          <span className="font-mono text-xs font-semibold uppercase tracking-wider text-ink">
            Parquet Dataset Viewer
          </span>
          <Badge tone="info">HTTP-RANGE · PARTIAL STREAM</Badge>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {files.length > 1 ? (
            <label className="inline-flex items-center gap-1.5 font-mono text-[11px] text-ink-dim">
              <span>Shard:</span>
              <select
                aria-label="Select Parquet shard"
                value={activeFile.name}
                onChange={(e) => {
                  const next = e.target.value;
                  setActiveName(next);
                  setPage(0);
                  onSelectFileName?.(next);
                }}
                className="max-w-[280px] rounded border border-edge-strong bg-panel-subtle px-2 py-1 font-mono text-[11px] text-ink focus:border-primary focus:outline-none"
              >
                {(files.length > MAX_SELECT_SHARDS
                  ? [
                      ...files.slice(0, MAX_SELECT_SHARDS),
                      ...(files.slice(0, MAX_SELECT_SHARDS).some((f) => f.name === activeFile.name)
                        ? []
                        : [activeFile]),
                    ]
                  : files
                ).map((f) => (
                  <option key={f.name} value={f.name}>
                    {f.name} ({humanSize(f.size)})
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <span className="font-mono text-[11px] text-ink-dim truncate max-w-[320px]" title={activeFile.name}>
              {activeFile.name} ({humanSize(activeFile.size)})
            </span>
          )}

          {directMirrorUrl && (
            <a
              href={directMirrorUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded border border-edge-strong bg-panel-subtle px-2 py-1 font-mono text-[10px] text-ink-dim hover:border-primary hover:text-primary transition-colors"
              title="Open raw Parquet shard URL"
            >
              Raw
              <ExternalLink className="w-2.5 h-2.5" aria-hidden="true" />
            </a>
          )}
        </div>
      </div>

      {/* Live Metadata + Bandwidth Savings Strip */}
      <div className="flex items-center justify-between gap-2 flex-wrap rounded border border-edge bg-panel-subtle px-3 py-2 font-mono text-[11px] text-ink-dim">
        <div className="flex items-center gap-3 flex-wrap tabular-nums">
          <span>
            <strong className="text-ink">{totalRows.toLocaleString()}</strong> rows
          </span>
          <span className="text-edge-strong">·</span>
          <span>
            <strong className="text-ink">{columns.length}</strong> cols
          </span>
          <span className="text-edge-strong">·</span>
          <span>
            <strong className="text-ink">{rowGroups}</strong> row group{rowGroups === 1 ? "" : "s"}
          </span>
          <span className="text-edge-strong">·</span>
          <span>
            shard <strong className="text-ink">{humanSize(activeFile.size)}</strong>
          </span>
        </div>
        {bytesFetched > 0 && (
          <span className="text-ok tabular-nums">
            {humanSize(bytesFetched)} fetched
            {savedPct !== null && savedPct >= 1 ? ` (${savedPct.toFixed(savedPct > 99 ? 2 : 1)}% saved)` : ""}
            {activeMirrorHost ? ` · ${activeMirrorHost}` : ""}
          </span>
        )}
      </div>

      {/* Schema Column Chips */}
      {columns.length > 0 && (
        <div className="flex items-center gap-1.5 flex-wrap">
          {columns.map((col) => (
            <span
              key={col.name}
              className="inline-flex items-center gap-1 rounded border border-edge bg-panel-subtle px-2 py-0.5 font-mono text-[10px]"
            >
              <span className="text-ink font-medium">{col.name}</span>
              <span className="text-ink-faint">{col.typeLabel}</span>
            </span>
          ))}
        </div>
      )}

      {/* Filter & Pagination Toolbar */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search
            className="w-3.5 h-3.5 text-ink-faint absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter loaded rows…"
            aria-label="Filter loaded Parquet rows"
            className="w-full rounded border border-edge-strong bg-panel-subtle pl-8 pr-2.5 py-1 font-mono text-xs text-ink placeholder:text-ink-faint focus:border-primary focus:outline-none"
          />
        </div>

        <div className="flex items-center gap-1.5 font-mono text-[11px]">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            disabled={loading || page === 0}
            aria-label="Previous Parquet page"
          >
            <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
            Prev
          </Button>
          <span className="px-2 text-ink-dim tabular-nums">
            {totalRows > 0
              ? `${page * PAGE_SIZE + 1}–${Math.min(totalRows, (page + 1) * PAGE_SIZE)} / ${totalRows.toLocaleString()}`
              : `Page ${page + 1}`}
          </span>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
            disabled={loading || page + 1 >= totalPages}
            aria-label="Next Parquet page"
          >
            Next
            <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
          </Button>
          {filteredRows.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              onClick={exportPageJson}
              title="Download visible rows as JSON"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              JSON
            </Button>
          )}
        </div>
      </div>

      {/* Loading / Error States */}
      {loading && (
        <div className="py-8">
          <LoadingLine text={`Streaming Parquet footer & rows ${page * PAGE_SIZE + 1}–${(page + 1) * PAGE_SIZE} via HTTP Range…`} />
        </div>
      )}

      {!loading && error && (
        <div className="rounded border border-warn/45 bg-warn-tint/50 px-3.5 py-3 font-mono text-xs text-warn flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1">
            <div className="font-semibold">Could not stream Parquet preview</div>
            <div className="text-[11px] opacity-90">{error}</div>
          </div>
        </div>
      )}

      {/* Expanded Cell Drawer (for long prompts, chat arrays, JSON objects) */}
      {expanded && (
        <div className="rounded border border-primary/45 bg-panel-subtle p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
            <div className="flex items-center gap-2 min-w-0">
              <span className="rounded bg-primary-tint px-1.5 py-0.5 text-primary font-semibold">
                Row #{expanded.rowIndex}
              </span>
              <span className="font-semibold text-ink truncate">{expanded.column}</span>
              <span className="text-ink-faint">{expanded.cell.kind}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(expanded.cell.full);
                    setCopiedCell(true);
                    window.setTimeout(() => setCopiedCell(false), 1400);
                  } catch {
                    /* ignore */
                  }
                }}
                className="inline-flex items-center gap-1 rounded border border-edge-strong bg-panel px-2 py-0.5 text-ink-dim hover:border-primary hover:text-ink cursor-pointer"
              >
                {copiedCell ? <Check className="w-3 h-3 text-ok" /> : <Copy className="w-3 h-3" />}
                {copiedCell ? "Copied" : "Copy"}
              </button>
              <button
                type="button"
                onClick={() => setExpanded(null)}
                aria-label="Close cell preview"
                className="rounded border border-edge-strong bg-panel p-1 text-ink-faint hover:text-ink cursor-pointer"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
          {expanded.cell.kind === "image" && expanded.cell.imageBytes && expanded.cell.imageMime ? (
            <div className="flex justify-center p-2">
              <ParquetImageThumb
                bytes={expanded.cell.imageBytes}
                mime={expanded.cell.imageMime}
                alt={expanded.cell.preview}
              />
            </div>
          ) : (
            <pre className="max-h-72 overflow-auto rounded border border-edge bg-panel p-3 font-mono text-[11px] leading-relaxed text-ink whitespace-pre-wrap break-words">
              {expanded.cell.full}
            </pre>
          )}
        </div>
      )}

      {/* Data Table */}
      {!loading && !error && columns.length > 0 && (
        <div
          tabIndex={0}
          role="region"
          aria-label="Parquet dataset preview table"
          className="overflow-x-auto max-h-[560px] overflow-y-auto rounded border border-edge"
        >
          <table className="w-full text-left border-collapse font-mono text-xs">
            <thead className="sticky top-0 z-10 bg-panel-subtle border-b border-edge-strong">
              <tr className="text-[10px] uppercase tracking-wider text-ink-faint">
                <th scope="col" className="py-2 px-2.5 text-right w-12 border-r border-edge/60">
                  #
                </th>
                {columns.map((col) => (
                  <th
                    key={col.name}
                    scope="col"
                    className="py-2 px-3 whitespace-nowrap border-r border-edge/60 last:border-r-0"
                  >
                    <span className="text-ink font-semibold normal-case tracking-normal">{col.name}</span>
                    <span className="ml-1.5 text-[9px] text-ink-faint">{col.typeLabel}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-edge/60">
              {filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={columns.length + 1} className="py-6 text-center text-ink-dim">
                    {filter ? "No rows on this page match your filter." : "No rows in this range."}
                  </td>
                </tr>
              ) : (
                filteredRows.map(({ row, rowIndex }) => (
                  <tr key={rowIndex} className="hover:bg-panel-elevated/50 align-top">
                    <td className="py-2 px-2.5 text-right text-ink-faint tabular-nums border-r border-edge/50 select-none">
                      {rowIndex}
                    </td>
                    {columns.map((col) => {
                      const cell = formatParquetCell(row[col.name]);
                      const isSelected =
                        expanded?.rowIndex === rowIndex && expanded?.column === col.name;
                      return (
                        <td
                          key={col.name}
                          onClick={() => setExpanded({ rowIndex, column: col.name, cell })}
                          title="Click to inspect full cell value"
                          className={`py-2 px-3 max-w-[320px] border-r border-edge/50 last:border-r-0 cursor-pointer transition-colors ${
                            isSelected ? "bg-primary-tint/40" : ""
                          } ${
                            cell.kind === "null"
                              ? "text-ink-faint italic"
                              : cell.kind === "number"
                                ? "text-info tabular-nums"
                                : cell.kind === "bool"
                                  ? "text-ok"
                                  : "text-ink"
                          }`}
                        >
                          {cell.kind === "image" && cell.imageBytes && cell.imageMime ? (
                            <ParquetImageThumb
                              bytes={cell.imageBytes}
                              mime={cell.imageMime}
                              alt={cell.preview}
                            />
                          ) : (
                            <div className="line-clamp-3 break-words leading-snug">{cell.preview}</div>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
