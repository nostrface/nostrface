/**
 * Publish — OpenWeights v2 Terminal Archive.
 * 4-step visual stepper (Files -> Metadata -> Torrent -> Sign & Publish) + sticky right-hand
 * live kind-2003 JSON preview. Preserves all browser WebCrypto SHA-256 hashing, BEP-3 metainfo
 * building, NIP-07 / localStorage key signing, and relay pool publishing.
 */
import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  Code2,
  Copy,
  Download,
  FileUp,
  KeyRound,
  ShieldCheck,
  Upload,
} from "lucide-react";
import {
  buildModelTags,
  buildEventTemplate,
  signWithNip07,
  finalizeWithLocalKey,
  isNip07Available,
  loadOrCreateLocalKey,
  RelayPool,
  buildTorrentAsync,
  sha256Blob,
  createMagnet,
  parseMagnet,
  parseTorrentMetainfo,
  bytesToHex,
  detectFormats,
  resolveTrackers,
  DEFAULT_TRACKERS,
  type ModelType,
} from "@nostrface/core";
import type { Event } from "nostr-tools";
import { loadRelays } from "../lib/store";
import { Link } from "react-router-dom";
import {
  Badge,
  Button,
  CopyCommand,
  MonoInput,
  Panel,
  Segmented,
  inputClass,
} from "../components/ui";
import { humanSize } from "../lib/format";
import { tCount, usePageTitle, useT } from "../lib/i18n";

interface HashedFile {
  name: string;
  size: number;
  sha256?: string;
  piecesRoot?: string;
}

const PIECE_LENGTH = 1 << 18; // 256 KiB
const QUANT_PRESETS = ["Q4_K_M", "Q5_K_M", "Q8_0", "FP16", "BF16"];

export default function Publish() {
  const t = useT();
  usePageTitle(t("account.publish.title"));
  const [sourceMode, setSourceMode] = useState<"files" | "magnet">("files");
  const [magnetText, setMagnetText] = useState("");
  const [importedSize, setImportedSize] = useState<number>(0);
  const [files, setFiles] = useState<File[]>([]);
  const [hashed, setHashed] = useState<HashedFile[]>([]);
  const [hashing, setHashing] = useState(false);
  const [hashError, setHashError] = useState<string | null>(null);

  const [itemType, setItemType] = useState<ModelType>("model");
  const [title, setTitle] = useState("");
  const [modelId, setModelId] = useState("");
  const [license, setLicense] = useState("Apache-2.0");
  const [architecture, setArchitecture] = useState("llama");
  const [quantization, setQuantization] = useState("Q4_K_M");
  const [params, setParams] = useState("");
  const [webSeedsText, setWebSeedsText] = useState("");
  const [ipfsCidsText, setIpfsCidsText] = useState("");
  const [description, setDescription] = useState("");
  const [trackersText, setTrackersText] = useState(DEFAULT_TRACKERS.join("\n"));
  const [revision, setRevision] = useState("");
  const [upstream, setUpstream] = useState("");

  const [metainfo, setMetainfo] = useState<{
    infoHashHex: string;
    infoHashV2Hex?: string;
    magnet: string;
    torrentBytes?: Uint8Array;
  } | null>(null);
  const [computing, setComputing] = useState(false);

  const [nip07, setNip07] = useState(() => isNip07Available());
  const [signedEvent, setSignedEvent] = useState<Event | null>(null);
  const [publishLog, setPublishLog] = useState<string[]>([]);
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [copiedJson, setCopiedJson] = useState(false);

  const relays = useMemo(() => loadRelays(), []);

  const webSeeds = useMemo(
    () =>
      webSeedsText
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    [webSeedsText],
  );
  const ipfsCids = useMemo(
    () =>
      ipfsCidsText
        .split(/[\s,]+/)
        .map((s) => s.trim().replace(/^ipfs:\/\//i, "").replace(/\/+$/, ""))
        .filter((s) => /^(?:Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{50,})$/i.test(s)),
    [ipfsCidsText],
  );
  const trackers = useMemo(
    () => resolveTrackers({ trackers: trackersText.split(/[\s,]+/), noDefaultTrackers: true }),
    [trackersText],
  );
  const formats = useMemo(
    () => detectFormats(hashed.map((h) => h.name), itemType),
    [hashed, itemType],
  );
  const totalSize = useMemo(() => {
    const sum = hashed.reduce((n, h) => n + h.size, 0);
    return sum > 0 ? sum : importedSize;
  }, [hashed, importedSize]);

  const switchSourceMode = (mode: "files" | "magnet") => {
    setSourceMode(mode);
    setHashError(null);
    setSignedEvent(null);
    setPublishLog([]);
    if (mode === "files") {
      setMagnetText("");
      setImportedSize(0);
      setMetainfo(null);
      setHashed([]);
    } else {
      setFiles([]);
      setHashed([]);
      setMetainfo(null);
    }
  };

  const onMagnetChange = (raw: string) => {
    setMagnetText(raw);
    setHashError(null);
    setSignedEvent(null);
    setPublishLog([]);
    const clean = raw.replace(/[\r\n]+/g, "").trim();
    if (!clean) {
      setMetainfo(null);
      setImportedSize(0);
      return;
    }
    try {
      const parsed = parseMagnet(clean);
      const infoHashHex = parsed.infoHashHex ?? parsed.infoHashV2Hex ?? "";
      const mergedTrackers = [...new Set([...parsed.trackers, ...DEFAULT_TRACKERS])];
      setTrackersText(mergedTrackers.join("\n"));
      if (parsed.webSeeds.length > 0) setWebSeedsText(parsed.webSeeds.join("\n"));
      if (parsed.name && !title) setTitle(parsed.name);
      setImportedSize(parsed.length ?? 0);
      const rebuilt = createMagnet({
        infoHashHex: parsed.infoHashHex,
        infoHashV2Hex: parsed.infoHashV2Hex,
        name: parsed.name || title || undefined,
        trackers: mergedTrackers,
        webSeeds: parsed.webSeeds.length > 0 ? parsed.webSeeds : undefined,
        length: parsed.length,
      });
      setMetainfo({
        infoHashHex,
        infoHashV2Hex: parsed.infoHashV2Hex,
        magnet: rebuilt,
      });
    } catch (err) {
      setMetainfo(null);
      setHashError(err instanceof Error ? err.message : String(err));
    }
  };

  const onTorrentFile = async (list: FileList | null) => {
    const file = list?.[0];
    if (!file) return;
    setHashError(null);
    setSignedEvent(null);
    setPublishLog([]);
    try {
      const rawBytes = new Uint8Array(await file.arrayBuffer());
      const parsed = parseTorrentMetainfo(rawBytes);
      const infoBuf = new Uint8Array(parsed.infoBytes);
      const sha1Buf = await crypto.subtle.digest("SHA-1", infoBuf);
      const infoHashHex = bytesToHex(new Uint8Array(sha1Buf));
      let infoHashV2Hex: string | undefined;
      if (parsed.metaVersion === 2) {
        const sha256Buf = await crypto.subtle.digest("SHA-256", infoBuf);
        infoHashV2Hex = bytesToHex(new Uint8Array(sha256Buf));
      }
      const mergedTrackers = [...new Set([...parsed.trackers, ...DEFAULT_TRACKERS])];
      setTrackersText(mergedTrackers.join("\n"));
      if (parsed.webSeeds.length > 0) setWebSeedsText(parsed.webSeeds.join("\n"));
      if (parsed.name && !title) setTitle(parsed.name);
      setHashed(parsed.files.map((f) => ({ name: f.name, size: f.size, piecesRoot: f.piecesRoot })));
      setImportedSize(parsed.totalSize);
      const magnet = createMagnet({
        infoHashHex,
        infoHashV2Hex,
        name: parsed.name || title || undefined,
        trackers: mergedTrackers,
        webSeeds: parsed.webSeeds.length > 0 ? parsed.webSeeds : undefined,
        length: parsed.totalSize > 0 ? parsed.totalSize : undefined,
      });
      setMagnetText(magnet);
      setMetainfo({
        infoHashHex,
        infoHashV2Hex,
        magnet,
        torrentBytes: rawBytes,
      });
    } catch (err) {
      setMetainfo(null);
      setHashError(err instanceof Error ? err.message : String(err));
    }
  };

  const onFiles = async (list: FileList | null) => {
    if (!list || list.length === 0) return;
    const arr = Array.from(list);
    setFiles(arr);
    setHashed([]);
    setImportedSize(0);
    setHashError(null);
    setMetainfo(null);
    setSignedEvent(null);
    setPublishLog([]);
    setHashing(true);
    try {
      const out: HashedFile[] = [];
      for (const f of arr) {
        const sha256 = await sha256Blob(f);
        out.push({ name: f.name, size: f.size, sha256 });
        setHashed([...out]);
      }
      if (!title) setTitle(arr[0].name.replace(/\.[^.]+$/, ""));
    } catch (err) {
      setHashError(err instanceof Error ? err.message : String(err));
    } finally {
      setHashing(false);
    }
  };

  const computeTorrent = async () => {
    if (files.length === 0) return;
    setComputing(true);
    setMetainfo(null);
    try {
      const built = await buildTorrentAsync({
        name: modelId || title || files[0].name,
        files: files.map((f) => ({ path: f.name, length: f.size })),
        pieceLength: PIECE_LENGTH,
        urlList: webSeeds.length > 0 ? webSeeds : undefined,
        comment: `NostrFace publish: ${modelId || title}`,
      });
      let magnet = built.magnet;
      try {
        magnet = createMagnet({
          infoHashHex: built.infoHashHex,
          name: modelId || title || files[0].name,
          trackers: trackers.length > 0 ? trackers : undefined,
          webSeeds: webSeeds.length > 0 ? webSeeds : undefined,
          length: files.reduce((n, f) => n + f.size, 0),
        });
      } catch {
        /* keep fallback magnet */
      }
      setMetainfo({
        infoHashHex: built.infoHashHex,
        magnet,
        torrentBytes: built.metainfo,
      });
    } catch (err) {
      setHashError(err instanceof Error ? err.message : String(err));
    } finally {
      setComputing(false);
    }
  };

  const publishInput = useMemo(
    () => ({
      title: title || modelId || "untitled",
      modelId: modelId || "org/artifact-name",
      infoHashHex: metainfo?.infoHashHex ?? "0".repeat(40),
      infoHashV2Hex: metainfo?.infoHashV2Hex,
      type: itemType,
      formats: formats.length > 0 ? formats : undefined,
      totalSize: totalSize > 0 ? totalSize : undefined,
      trackers: trackers.length > 0 ? trackers : undefined,
      revision: revision.trim() || undefined,
      upstream: upstream.trim() || undefined,
      license,
      architecture: itemType === "model" ? architecture || undefined : undefined,
      quantization: itemType === "model" ? quantization || undefined : undefined,
      params: itemType === "model" ? params || undefined : undefined,
      files: hashed.map((h) => ({
        name: h.name,
        size: h.size,
        ...(h.sha256 ? { sha256: h.sha256 } : {}),
        ...(h.piecesRoot ? { piecesRoot: h.piecesRoot } : {}),
      })),
      webSeeds: webSeeds.length > 0 ? webSeeds : undefined,
      ipfsCids: ipfsCids.length > 0 ? ipfsCids : undefined,
      description,
    }),
    [
      title,
      modelId,
      metainfo,
      itemType,
      formats,
      totalSize,
      trackers,
      revision,
      upstream,
      license,
      architecture,
      quantization,
      params,
      hashed,
      webSeeds,
      ipfsCids,
      description,
    ],
  );

  // Live preview of the exact kind-2003 event (or the real signed event once published)
  const previewJson = useMemo(() => {
    if (signedEvent) return JSON.stringify(signedEvent, null, 2);
    try {
      const tags = buildModelTags(publishInput);
      const preview = {
        kind: 2003,
        created_at: Math.floor(Date.now() / 1000),
        tags,
        content: description,
        id: metainfo ? "<pending_sha256>" : "<compute_metainfo_first>",
        sig: nip07 ? "<pending_nip07_signature>" : "<pending_local_nsec_signature>",
      };
      return JSON.stringify(preview, null, 2);
    } catch {
      return "{}";
    }
  }, [signedEvent, publishInput, description, metainfo, nip07]);

  const idValid = /^[0-9a-z/_-]+\/[0-9a-z._-]+$/i.test(modelId.trim());
  const canPublish =
    metainfo !== null && idValid && (sourceMode === "magnet" || hashed.length > 0);

  const step1Done = sourceMode === "magnet" ? metainfo !== null : hashed.length > 0 && !hashing;
  const step2Done = idValid && Boolean(title.trim());
  const step3Done = metainfo !== null;
  const step4Done = signedEvent !== null;
  const activeStep = !step1Done ? 1 : !step2Done ? 2 : !step3Done ? 3 : 4;

  const signAndPublish = async () => {
    if (!canPublish) return;
    setPublishing(true);
    setPublishError(null);
    setPublishLog([]);
    try {
      const tags = buildModelTags({
        ...publishInput,
        modelId: modelId.trim(),
        infoHashHex: metainfo!.infoHashHex,
      });
      const template = buildEventTemplate(tags, description);

      let signed: Event;
      if (isNip07Available()) {
        signed = await signWithNip07(template);
        setPublishLog((l) => [...l, t("account.publish.log.signedNip07")]);
      } else {
        const { secretKey } = loadOrCreateLocalKey();
        signed = finalizeWithLocalKey(template, secretKey);
        setPublishLog((l) => [
          ...l,
          t("account.publish.log.signedLocal"),
        ]);
      }
      setSignedEvent(signed);

      const configuredRelays = loadRelays();
      const pool = new RelayPool(configuredRelays, { timeoutMs: 5000 });
      setPublishLog((l) => [
        ...l,
        t("account.publish.log.connecting", {
          count: configuredRelays.length,
          list: configuredRelays.join(", "),
        }),
      ]);
      try {
        await pool.connect();
      } catch {
        setPublishLog((l) => [...l, t("account.publish.log.warnConnect")]);
      }
      if (pool.connectedRelays.length === 0) {
        throw new Error(t("account.publish.log.noRelay"));
      }
      setPublishLog((l) => [
        ...l,
        t("account.publish.log.publishing", { count: pool.connectedRelays.length }),
      ]);
      const result = await pool.publish(signed);
      pool.close();
      if (result.accepted) {
        setPublishLog((l) => [
          ...l,
          t("account.publish.log.accepted", { list: result.acceptedBy.join(", ") }),
          ...(result.rejectedBy.length
            ? [t("account.publish.log.rejected", { list: result.rejectedBy.join(", ") })]
            : []),
        ]);
      } else {
        setPublishLog((l) => [...l, t("account.publish.log.noneAccepted")]);
      }
    } catch (err) {
      setPublishError(err instanceof Error ? err.message : String(err));
    } finally {
      setPublishing(false);
    }
  };

  useEffect(() => {
    if (nip07) return;
    const t = setInterval(() => {
      if (isNip07Available()) setNip07(true);
    }, 2000);
    return () => clearInterval(t);
  }, [nip07]);

  const downloadTorrent = () => {
    if (!metainfo?.torrentBytes) return;
    const blob = new Blob([metainfo.torrentBytes as BlobPart], {
      type: "application/x-bittorrent",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(modelId || title || "artifact").replace(/[^\w.-]+/g, "_")}.torrent`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const copyPreview = async () => {
    try {
      await navigator.clipboard.writeText(previewJson);
      setCopiedJson(true);
      setTimeout(() => setCopiedJson(false), 1500);
    } catch {
      /* denied */
    }
  };

  const steps = [
    { num: 1, title: t("account.publish.step.files"), done: step1Done },
    { num: 2, title: t("account.publish.step.metadata"), done: step2Done },
    { num: 3, title: t("account.publish.step.torrent"), done: step3Done },
    { num: 4, title: t("account.publish.step.sign"), done: step4Done },
  ];

  return (
    <main className="mx-auto max-w-[1440px] px-4 sm:px-6 py-6 space-y-5">
      {/* Header */}
      <div className="flex items-end justify-between gap-4 flex-wrap">
        <div className="space-y-1">
          <div className="font-mono text-[11px] font-semibold uppercase tracking-widest text-primary">
            {t("account.publish.kicker")}
          </div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-ink">
            {t("account.publish.title")}
          </h1>
        </div>
        <div className="font-mono text-xs text-ink-dim flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-ok" aria-hidden="true" />
          {hashed.length > 0
            ? tCount("account.publish.filesHashed", hashed.length, { size: humanSize(totalSize) })
            : t("account.publish.hashLocal")}
        </div>
      </div>

      {/* CLI shortcut for local Hugging Face caches */}
      <Panel className="p-3.5 sm:px-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-panel-subtle">
        <div className="space-y-0.5 min-w-0">
          <div className="font-mono text-[10px] font-semibold uppercase tracking-widest text-primary">
            {t("account.publish.cliKicker")}
          </div>
          <p className="font-mono text-xs text-ink-dim">
            {t("account.publish.cliBefore")} <code className="text-ink">~/.cache/huggingface/hub</code>{" "}
            {t("account.publish.cliMid")} <code className="text-ink">nf cross-seed --auto</code>
            {t("account.publish.cliAfter")}{" "}
            <Link to="/cli" className="text-primary hover:underline">
              {t("account.publish.cliDocs")}
            </Link>
          </p>
        </div>
        <div className="shrink-0 lg:w-[430px]">
          <CopyCommand command="nf seed-hf-cache --publish --nsec $NF_NSEC" compact />
        </div>
      </Panel>

      {/* 4-Step Progress Bar */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
        {steps.map((st) => {
          const isCurrent = activeStep === st.num;
          return (
            <div
              key={st.num}
              className={`rounded border px-3.5 py-2.5 flex items-center gap-3 font-mono ${
                isCurrent
                  ? "border-primary bg-primary-tint"
                  : st.done
                    ? "border-ok/40 bg-panel"
                    : "border-edge bg-panel"
              }`}
            >
              <span
                className={`w-6 h-6 rounded flex items-center justify-center text-xs font-bold shrink-0 ${
                  st.done
                    ? "bg-ok-tint text-ok border border-ok/50"
                    : isCurrent
                      ? "bg-primary text-on-primary"
                      : "bg-panel-subtle text-ink-faint border border-edge-strong"
                }`}
              >
                {st.done ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : st.num}
              </span>
              <div className="min-w-0">
                <div className="text-[10px] uppercase tracking-widest text-ink-faint">
                  {isCurrent
                    ? t("account.publish.stepActive", { num: st.num })
                    : t("account.publish.stepIdle", { num: st.num })}
                </div>
                <div className="text-xs font-semibold text-ink truncate">{st.title}</div>
              </div>
            </div>
          );
        })}
      </div>

      {/* 2-Column Wizard + Live Event Preview */}
      <div className="grid grid-cols-1 xl:grid-cols-[1fr_440px] gap-5 items-start">
        <div className="space-y-4 min-w-0">
          {/* 01. Source Files or Existing Magnet / .torrent */}
          <Panel className="p-5 space-y-3.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h2 className="font-mono text-xs font-semibold uppercase tracking-widest text-ink flex items-center gap-2">
                <span className="w-1.5 h-1.5 bg-primary rounded-[1px]" aria-hidden="true" />
                {t("account.publish.filesTitle")}
              </h2>
              <Segmented<"files" | "magnet">
                ariaLabel={t("account.publish.sourceAria")}
                value={sourceMode}
                onChange={switchSourceMode}
                options={[
                  { value: "files", label: t("account.publish.sourceFiles") },
                  { value: "magnet", label: t("account.publish.sourceMagnet") },
                ]}
              />
            </div>

            {sourceMode === "files" ? (
              <label className="flex flex-col items-center justify-center gap-2 rounded border border-dashed border-edge-strong bg-panel-subtle px-4 py-6 text-center hover:border-primary transition-colors cursor-pointer">
                <FileUp className="w-5 h-5 text-primary" aria-hidden="true" />
                <span className="font-mono text-xs text-ink">
                  {t("account.publish.selectFiles")}
                </span>
                <span className="font-mono text-[10px] text-ink-faint">
                  {t("account.publish.selectHintBefore")} <code className="text-ink-dim">nf publish</code>{" "}
                  {t("account.publish.selectHintAfter")}
                </span>
                <input
                  type="file"
                  multiple
                  onChange={(e) => onFiles(e.target.files)}
                  className="sr-only"
                />
              </label>
            ) : (
              <div className="space-y-3">
                <label className="block space-y-1 font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                  {t("account.publish.magnetLabel")}
                  <textarea
                    className={`${inputClass} font-mono text-[11px]`}
                    rows={3}
                    value={magnetText}
                    onChange={(e) => onMagnetChange(e.target.value)}
                    placeholder={t("account.publish.magnetPlaceholder")}
                  />
                </label>
                <label className="flex items-center justify-center gap-2 rounded border border-dashed border-edge-strong bg-panel-subtle px-4 py-3 text-center hover:border-primary transition-colors cursor-pointer">
                  <FileUp className="w-4 h-4 text-primary shrink-0" aria-hidden="true" />
                  <span className="font-mono text-[11px] text-ink-dim">
                    {t("account.publish.torrentUpload")}
                  </span>
                  <input
                    type="file"
                    accept=".torrent,application/x-bittorrent"
                    onChange={(e) => void onTorrentFile(e.target.files)}
                    className="sr-only"
                  />
                </label>
                {metainfo && (
                  <div className="rounded border border-ok/40 bg-ok-tint px-3 py-2 font-mono text-[11px] text-ok">
                    {t("account.publish.magnetPreserved")} · btih:{metainfo.infoHashHex.slice(0, 12)}
                  </div>
                )}
              </div>
            )}

            {hashing && (
              <p className="font-mono text-xs text-primary">
                {t("account.publish.hashing", { done: hashed.length, total: files.length })}
              </p>
            )}
            {hashError && <p className="font-mono text-xs text-danger">{hashError}</p>}

            {hashed.length > 0 && (
              <div tabIndex={0} role="region" aria-label={t("account.publish.hashedAria")} className="table-wrapper rounded border border-edge">
                <table className="w-full text-left border-collapse font-mono text-[11px]">
                  <thead>
                    <tr className="border-b border-edge bg-panel-subtle text-[10px] uppercase tracking-widest text-ink-faint">
                      <th scope="col" className="py-1.5 px-3">{t("account.publish.col.file")}</th>
                      <th scope="col" className="py-1.5 px-2 text-right">{t("account.publish.col.size")}</th>
                      <th scope="col" className="py-1.5 px-3">{t("account.publish.col.sha")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-edge/70">
                    {hashed.map((h) => (
                      <tr key={h.name}>
                        <td className="py-1.5 px-3 text-ink">{h.name}</td>
                        <td className="py-1.5 px-2 text-right text-ink-dim whitespace-nowrap">
                          {humanSize(h.size)}
                        </td>
                        <td className="py-1.5 px-3 text-ok break-all">
                          {h.sha256 ?? (h.piecesRoot ? `v2:${h.piecesRoot.slice(0, 16)}…` : "—")}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>

          {/* 02. Artifact Metadata */}
          <Panel className="p-5 space-y-4">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h2 className="font-mono text-xs font-semibold uppercase tracking-widest text-ink flex items-center gap-2">
                <span className="w-1.5 h-1.5 bg-primary rounded-[1px]" aria-hidden="true" />
                {t("account.publish.metaTitle")}
              </h2>
              <Segmented<ModelType>
                ariaLabel={t("account.publish.typeAria")}
                value={itemType}
                onChange={setItemType}
                options={[
                  { value: "model", label: t("account.publish.type.model") },
                  { value: "dataset", label: t("account.publish.type.dataset") },
                ]}
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              <label className="space-y-1 font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                {itemType === "dataset" ? t("account.publish.datasetId") : t("account.publish.modelId")}
                <MonoInput
                  value={modelId}
                  onChange={(e) => setModelId(e.target.value)}
                  placeholder="meta-llama/Llama-3.1-8B-Instruct"
                />
              </label>
              <label className="space-y-1 font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                {t("account.publish.displayTitle")}
                <input
                  className={inputClass}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Llama 3.1 8B Instruct (GGUF)"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
              <label className="space-y-1 font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                {t("account.publish.license")}
                <select
                  className={`${inputClass} font-mono`}
                  value={license}
                  onChange={(e) => setLicense(e.target.value)}
                >
                  {["Apache-2.0", "MIT", "llama3.1", "cc-by-4.0", "cc-by-sa-4.0", "Other"].map(
                    (l) => (
                      <option key={l} value={l}>
                        {l === "Other" ? t("account.publish.licenseOther") : l}
                      </option>
                    ),
                  )}
                </select>
              </label>
              {itemType === "model" && (
                <>
                  <label className="space-y-1 font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                    {t("account.publish.architecture")}
                    <MonoInput
                      value={architecture}
                      onChange={(e) => setArchitecture(e.target.value)}
                      placeholder="llama"
                    />
                  </label>
                  <label className="space-y-1 font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                    {t("account.publish.parameters")}
                    <MonoInput
                      value={params}
                      onChange={(e) => setParams(e.target.value)}
                      placeholder="8B"
                    />
                  </label>
                </>
              )}
            </div>

            {itemType === "model" && (
              <div className="space-y-1.5">
                <div className="font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                  {t("account.publish.quantization")}
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {QUANT_PRESETS.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => setQuantization(q)}
                      className={`rounded border px-2.5 py-1 font-mono text-[11px] font-semibold transition-colors cursor-pointer ${
                        quantization === q
                          ? "border-primary bg-primary-tint text-primary"
                          : "border-edge-strong bg-panel-subtle text-ink-dim hover:text-ink"
                      }`}
                    >
                      {q}
                    </button>
                  ))}
                  <MonoInput
                    value={quantization}
                    onChange={(e) => setQuantization(e.target.value)}
                    placeholder={t("account.publish.quantPlaceholder")}
                    className="w-28 py-1 text-[11px]"
                    aria-label={t("account.publish.quantAria")}
                  />
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              <label className="space-y-1 font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                {t("account.publish.revision")}
                <MonoInput
                  value={revision}
                  onChange={(e) => setRevision(e.target.value)}
                  placeholder="5206a32…"
                />
              </label>
              <label className="space-y-1 font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                {t("account.publish.upstream")}
                <MonoInput
                  value={upstream}
                  onChange={(e) => setUpstream(e.target.value)}
                  placeholder="https://huggingface.co/org/name"
                />
              </label>
            </div>

            <label className="block space-y-1 font-mono text-[10px] uppercase tracking-widest text-ink-faint">
              {t("account.publish.description")}
              <textarea
                className={inputClass}
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={t("account.publish.descriptionPlaceholder")}
              />
            </label>
          </Panel>

          {/* 03. Torrent & Swarm Config */}
          <Panel className="p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-mono text-xs font-semibold uppercase tracking-widest text-ink flex items-center gap-2">
                <span className="w-1.5 h-1.5 bg-primary rounded-[1px]" aria-hidden="true" />
                {t("account.publish.torrentTitle")}
              </h2>
              <span className="font-mono text-[10px] text-ink-faint">{t("account.publish.bep3")}</span>
            </div>

            <label className="block space-y-1 font-mono text-[10px] uppercase tracking-widest text-ink-faint">
              {t("account.publish.trackers")}
              <textarea
                className={`${inputClass} font-mono text-[11px]`}
                rows={4}
                value={trackersText}
                onChange={(e) => setTrackersText(e.target.value)}
              />
            </label>

            <div className="rounded border border-warn/40 bg-warn-tint px-3.5 py-2.5 flex items-start gap-2.5 font-mono text-[11px] text-warn">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                {t("account.publish.trackerWarn")}
              </span>
            </div>

            <label className="block space-y-1 font-mono text-[10px] uppercase tracking-widest text-ink-faint">
              {t("account.publish.webSeeds")}
              <textarea
                className={`${inputClass} font-mono text-[11px]`}
                rows={2}
                value={webSeedsText}
                onChange={(e) => setWebSeedsText(e.target.value)}
                placeholder="https://mirror.example.com/weights/"
              />
            </label>

            <label className="block space-y-1 font-mono text-[10px] uppercase tracking-widest text-ink-faint">
              {t("account.publish.ipfs")}
              <textarea
                className={`${inputClass} font-mono text-[11px]`}
                rows={2}
                value={ipfsCidsText}
                onChange={(e) => setIpfsCidsText(e.target.value)}
                placeholder={t("account.publish.ipfsPlaceholder")}
              />
            </label>

            <div className="flex items-center gap-2 flex-wrap">
              {sourceMode === "files" ? (
                <Button
                  variant="secondary"
                  disabled={files.length === 0 || computing}
                  onClick={computeTorrent}
                >
                  {computing ? t("account.publish.computing") : t("account.publish.compute")}
                </Button>
              ) : (
                metainfo && (
                  <Badge tone="verified">{t("account.publish.magnetPreserved")}</Badge>
                )
              )}
              {metainfo?.torrentBytes && (
                <Button variant="ghost" onClick={downloadTorrent}>
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  {t("account.publish.downloadTorrent")}
                </Button>
              )}
            </div>

            {metainfo && (
              <div className="space-y-2 pt-1">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[10px] uppercase text-ink-faint w-20 shrink-0">
                    {t("account.publish.btih")}
                  </span>
                  <MonoInput readOnly value={metainfo.infoHashHex} className="text-[11px]" />
                </div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[10px] uppercase text-ink-faint w-20 shrink-0">
                    {t("account.publish.magnet")}
                  </span>
                  <MonoInput readOnly value={metainfo.magnet} className="text-[11px]" />
                </div>
              </div>
            )}
          </Panel>

          {/* 04. Key & Signing */}
          <Panel className="p-5 space-y-4">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h2 className="font-mono text-xs font-semibold uppercase tracking-widest text-ink flex items-center gap-2">
                <span className="w-1.5 h-1.5 bg-primary rounded-[1px]" aria-hidden="true" />
                {t("account.publish.signTitle")}
              </h2>
              <Badge tone={nip07 ? "verified" : "unverified"}>
                <KeyRound className="w-3 h-3" aria-hidden="true" />
                {nip07 ? t("account.publish.nip07Active") : t("account.publish.localNsec")}
              </Badge>
            </div>

            {!nip07 && (
              <div className="rounded border border-warn/40 bg-warn-tint px-3.5 py-2.5 font-mono text-[11px] text-warn">
                {t("account.publish.noNip07")}
              </div>
            )}

            <Button
              variant="primary"
              className="w-full py-3"
              disabled={!canPublish || publishing}
              onClick={signAndPublish}
            >
              <Upload className="w-4 h-4" aria-hidden="true" />
              {publishing
                ? t("account.publish.signing")
                : tCount("account.publish.relays", relays.length)}
            </Button>

            {!canPublish && (
              <p className="font-mono text-[11px] text-ink-faint">
                {sourceMode === "magnet" && !metainfo
                  ? t("account.publish.needMagnet")
                  : sourceMode === "files" && files.length === 0
                    ? t("account.publish.needFiles")
                    : !idValid
                      ? t("account.publish.needId")
                      : t("account.publish.needMeta")}
              </p>
            )}

            {publishError && (
              <p className="font-mono text-xs text-danger">{publishError}</p>
            )}

            {publishLog.length > 0 && (
              <ul className="rounded border border-edge bg-panel-subtle p-3 font-mono text-[11px] text-ink-dim space-y-1">
                {publishLog.map((l, i) => (
                  <li key={i}>› {l}</li>
                ))}
              </ul>
            )}
          </Panel>
        </div>

        {/* Right sticky: Live Kind-2003 Event JSON Preview + README Badge */}
        <aside className="xl:sticky xl:top-20 space-y-4" aria-label={t("account.publish.previewAria")}>
          <Panel className="overflow-hidden">
            <div className="px-4 py-3 border-b border-edge bg-panel-subtle flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-widest text-ink">
                <Code2 className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                {t("account.publish.previewTitle")}
              </div>
              <div className="flex items-center gap-1.5">
                <Badge tone={signedEvent ? "verified" : "claimed"}>
                  {signedEvent ? t("account.publish.signed") : t("account.publish.unsigned")}
                </Badge>
                <Badge tone="verified">{t("account.publish.liveJson")}</Badge>
              </div>
            </div>
            <pre className="p-4 font-mono text-[11px] leading-relaxed text-ink-dim overflow-auto max-h-[680px]">
              {previewJson}
            </pre>
            <div className="px-4 py-2.5 border-t border-edge bg-panel-subtle flex items-center justify-between font-mono text-[10px] text-ink-faint">
              <span>{t("account.publish.nip35")}</span>
              <button
                type="button"
                onClick={copyPreview}
                className="inline-flex items-center gap-1 rounded border border-edge-strong bg-panel px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-ink-dim hover:border-primary hover:text-primary cursor-pointer"
              >
                {copiedJson ? (
                  <Check className="w-3 h-3 text-ok" aria-hidden="true" />
                ) : (
                  <Copy className="w-3 h-3" aria-hidden="true" />
                )}
                {copiedJson ? t("account.action.copied") : t("account.publish.copyJson")}
              </button>
            </div>
          </Panel>

          {idValid && (
            <Panel className="p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2 font-mono text-[10px] uppercase tracking-widest">
                <span className="text-primary font-semibold">{t("account.publish.readmeTitle")}</span>
                <span className="text-ink-faint">{t("account.publish.readmeLive")}</span>
              </div>
              <p className="font-mono text-[11px] text-ink-dim leading-relaxed">
                {t("account.publish.readmeHintBefore")} <code className="text-ink">README.md</code>{" "}
                {t("account.publish.readmeHintAfter")}
              </p>
              <div className="rounded border border-edge bg-panel-subtle px-2.5 py-2 font-mono text-[10px] text-ink-dim overflow-x-auto whitespace-nowrap">
                <code>
                  {`[![Archived on NostrFace](https://nostrface.co/badge/${itemType === "dataset" ? "datasets" : "models"}/${modelId.trim()}.svg)](https://nostrface.co/${itemType === "dataset" ? "datasets/" : ""}${modelId.trim()})`}
                </code>
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  const cleanId = modelId.trim();
                  const md = `[![Archived on NostrFace](https://nostrface.co/badge/${itemType === "dataset" ? "datasets" : "models"}/${cleanId}.svg)](https://nostrface.co/${itemType === "dataset" ? "datasets/" : ""}${cleanId})`;
                  void navigator.clipboard.writeText(md);
                }}
              >
                <Copy className="w-3 h-3" aria-hidden="true" />
                {t("account.publish.copyReadme")}
              </Button>
            </Panel>
          )}

          <Panel className="p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2 font-mono text-[10px] uppercase tracking-widest">
              <span className="text-primary font-semibold">{t("account.publish.labTitle")}</span>
              <span className="text-ink-faint">{t("account.publish.labBadge")}</span>
            </div>
            <p className="font-mono text-[11px] text-ink-dim leading-relaxed">
              {t("account.publish.labBefore")} <code className="text-ink">?npub=npub1…</code>{" "}
              {t("account.publish.labMid")}{" "}
              <strong className="text-ink">{t("account.publish.labOfficial")}</strong>{" "}
              {t("account.publish.labAfter")}
            </p>
            <pre className="rounded border border-edge bg-panel-subtle px-2.5 py-2 font-mono text-[10px] text-ink overflow-x-auto whitespace-pre-wrap break-all">{`[![Archived on NostrFace](https://nostrface.co/badge/${itemType === "dataset" ? "datasets" : "models"}/${idValid ? modelId.trim() : "your-org/Your-Model"}.svg?npub=npub1<your_lab_npub>)](https://nostrface.co/${itemType === "dataset" ? "datasets/" : ""}${idValid ? modelId.trim() : "your-org/Your-Model"})`}</pre>
            <p className="font-mono text-[10px] text-ink-faint">
              {t("account.publish.labAlsoBefore")}
              <code className="text-ink-dim">nostr: npub1…</code>
              {t("account.publish.labAlsoOr")}{" "}
              <code className="text-ink-dim">&lt;!-- nostr: npub1… --&gt;</code>
              {t("account.publish.labAlsoAfter")}{" "}
              <a href="/guides/lab-self-publishing" className="text-primary hover:underline">
                {t("account.publish.labGuide")}
              </a>
            </p>
          </Panel>
        </aside>
      </div>
    </main>
  );
}
