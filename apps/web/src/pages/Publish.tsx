/**
 * Publish — Simplified single-screen OpenWeights v2 publisher.
 * Unified drop/paste box (local files / .torrent / magnet:?) -> auto-inferred metadata +
 * 3 visible core fields + collapsed Advanced options drawer -> 1-click Sign & Publish.
 */
import { useEffect, useMemo, useState, type DragEvent } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  Download,
  FileUp,
  KeyRound,
  Magnet,
  ShieldCheck,
  Upload,
  X,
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
  hashBlobsPiecesAsync,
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
import { isTabActive } from "../lib/tabActivity";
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
const DATASET_EXT_RE = /\.(?:parquet|arrow|jsonl|ndjson|csv|tsv)(?:\.(?:gz|zst|bz2|xz))?$/i;

function inferMetadataFromInput(rawName: string, fileNames: string[], infoHashHex?: string) {
  const hay = `${rawName} ${fileNames.join(" ")}`;
  const stripped = rawName
    .trim()
    .replace(/\.(?:gguf|safetensors|torrent|bin|onnx|parquet)$/i, "");

  // Infer type (dataset vs model)
  const datasetHits = fileNames.filter((n) => DATASET_EXT_RE.test(n)).length;
  const type: ModelType =
    fileNames.length > 0 && datasetHits > fileNames.length / 2 ? "dataset" : "model";

  // Infer valid org/name modelId
  let suggestedId = "";
  if (stripped.includes("/")) {
    const [o, r] = stripped.split("/", 2);
    const cleanO = o.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
    const cleanR = r.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
    if (cleanO && cleanR) suggestedId = `${cleanO}/${cleanR}`;
  } else if (stripped.includes("--")) {
    const [o, r] = stripped.split("--", 2);
    const cleanO = o.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
    const cleanR = r.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
    if (cleanO && cleanR) suggestedId = `${cleanO}/${cleanR}`;
  }
  if (!suggestedId && stripped) {
    const slug = stripped
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64)
      .replace(/-+$/, "");
    if (slug) {
      suggestedId = infoHashHex
        ? `community/${slug}-${infoHashHex.slice(0, 8).toLowerCase()}`
        : `community/${slug}`;
    }
  }

  // Infer quantization
  let quantization = "";
  const qMatch =
    hay.match(/\b(NVFP4|MXFP4|FP4|FP8|BF16|FP16|INT4|INT8|W4A16|W8A8|AWQ|GPTQ|EXL2)\b/i) ||
    hay.match(/\b(I?Q[1-8]_[0-9A-Z_]+)\b/i);
  if (qMatch) quantization = qMatch[1].toUpperCase();

  // Infer parameter count
  let params = "";
  const pMatch = hay.match(/(?:^|[-_.\s/])(\d+(?:\.\d+)?[BM])(?=$|[-_.\s/])/i);
  if (pMatch) params = pMatch[1].toUpperCase();

  // Infer architecture
  let architecture = "";
  const archPatterns: [RegExp, string][] = [
    [/\bdeepseek/i, "deepseek"],
    [/\bqwen/i, "qwen"],
    [/\bllama|nemotron|nemochonk/i, "llama"],
    [/\bmistral|mixtral/i, "mistral"],
    [/\bgemma/i, "gemma"],
    [/\bphi[-_ ]?[1-4]/i, "phi"],
    [/\bflux/i, "flux"],
    [/\bwhisper/i, "whisper"],
  ];
  for (const [re, name] of archPatterns) {
    if (re.test(hay)) {
      architecture = name;
      break;
    }
  }

  return {
    type,
    title: stripped || rawName.trim(),
    modelId: suggestedId,
    quantization,
    params,
    architecture,
  };
}

export default function Publish() {
  const t = useT();
  usePageTitle(t("account.publish.title"));

  const [sourceKind, setSourceKind] = useState<"none" | "files" | "torrent" | "magnet">("none");
  const [magnetText, setMagnetText] = useState("");
  const [importedSize, setImportedSize] = useState<number>(0);
  const [files, setFiles] = useState<File[]>([]);
  const [hashed, setHashed] = useState<HashedFile[]>([]);
  const [hashing, setHashing] = useState(false);
  const [computing, setComputing] = useState(false);
  const [hashError, setHashError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const [itemType, setItemType] = useState<ModelType>("model");
  const [title, setTitle] = useState("");
  const [modelId, setModelId] = useState("");
  const [license, setLicense] = useState("Apache-2.0");
  const [architecture, setArchitecture] = useState("");
  const [quantization, setQuantization] = useState("");
  const [params, setParams] = useState("");
  const [webSeedsText, setWebSeedsText] = useState("");
  const [ipfsCidsText, setIpfsCidsText] = useState("");
  const [description, setDescription] = useState("");
  const [trackersText, setTrackersText] = useState(DEFAULT_TRACKERS.join("\n"));
  const [revision, setRevision] = useState("");
  const [upstream, setUpstream] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);

  const [metainfo, setMetainfo] = useState<{
    infoHashHex: string;
    infoHashV2Hex?: string;
    magnet: string;
    torrentBytes?: Uint8Array;
  } | null>(null);

  const [nip07, setNip07] = useState(() => isNip07Available());
  const [signedEvent, setSignedEvent] = useState<Event | null>(null);
  const [publishLog, setPublishLog] = useState<string[]>([]);
  const [publishing, setPublishing] = useState(false);
  const [publishAccepted, setPublishAccepted] = useState(false);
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

  const applyInferred = (rawName: string, fileNames: string[], infoHashHex?: string) => {
    const inf = inferMetadataFromInput(rawName, fileNames, infoHashHex);
    setItemType(inf.type);
    if (inf.title && !title) setTitle(inf.title);
    if (inf.modelId && !modelId) setModelId(inf.modelId);
    if (inf.quantization && !quantization) setQuantization(inf.quantization);
    if (inf.params && !params) setParams(inf.params);
    if (inf.architecture && !architecture) setArchitecture(inf.architecture);
  };

  const resetSource = () => {
    setSourceKind("none");
    setMagnetText("");
    setFiles([]);
    setHashed([]);
    setImportedSize(0);
    setMetainfo(null);
    setHashError(null);
    setSignedEvent(null);
    setPublishLog([]);
    setPublishAccepted(false);
    setPublishError(null);
  };

  const onMagnetChange = (raw: string) => {
    setMagnetText(raw);
    setHashError(null);
    setSignedEvent(null);
    setPublishLog([]);
    setPublishAccepted(false);
    const clean = raw.replace(/[\r\n]+/g, "").trim();
    if (!clean) {
      if (sourceKind === "magnet") {
        setSourceKind("none");
        setMetainfo(null);
        setImportedSize(0);
      }
      return;
    }
    try {
      const parsed = parseMagnet(clean);
      const infoHashHex = parsed.infoHashHex ?? parsed.infoHashV2Hex ?? "";
      const mergedTrackers = [...new Set([...parsed.trackers, ...DEFAULT_TRACKERS])];
      setSourceKind("magnet");
      setFiles([]);
      setHashed([]);
      setTrackersText(mergedTrackers.join("\n"));
      if (parsed.webSeeds.length > 0) setWebSeedsText(parsed.webSeeds.join("\n"));
      setImportedSize(parsed.length ?? 0);
      applyInferred(parsed.name || infoHashHex.slice(0, 12), [], infoHashHex);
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

  const handleTorrentFile = async (file: File) => {
    setHashError(null);
    setSignedEvent(null);
    setPublishLog([]);
    setPublishAccepted(false);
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
      setSourceKind("torrent");
      setFiles([]);
      setTrackersText(mergedTrackers.join("\n"));
      if (parsed.webSeeds.length > 0) setWebSeedsText(parsed.webSeeds.join("\n"));
      setHashed(parsed.files.map((f) => ({ name: f.name, size: f.size, piecesRoot: f.piecesRoot })));
      setImportedSize(parsed.totalSize);
      applyInferred(
        parsed.name || file.name,
        parsed.files.map((f) => f.name),
        infoHashHex,
      );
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

  const onAnyFiles = async (list: FileList | null) => {
    if (!list || list.length === 0) return;
    const arr = Array.from(list);
    if (arr.length === 1 && arr[0].name.toLowerCase().endsWith(".torrent")) {
      await handleTorrentFile(arr[0]);
      return;
    }
    setSourceKind("files");
    setMagnetText("");
    setFiles(arr);
    setHashed([]);
    setImportedSize(0);
    setHashError(null);
    setMetainfo(null);
    setSignedEvent(null);
    setPublishLog([]);
    setPublishAccepted(false);
    setHashing(true);
    try {
      const out: HashedFile[] = [];
      for (const f of arr) {
        const sha256 = await sha256Blob(f);
        out.push({ name: f.name, size: f.size, sha256 });
        setHashed([...out]);
      }
      setHashing(false);

      // Auto-infer metadata & immediately build BEP-3 metainfo (no manual Step 3 click needed)
      const inf = inferMetadataFromInput(arr[0].name, arr.map((f) => f.name));
      setItemType(inf.type);
      const nextTitle = title || inf.title;
      const nextId = modelId || inf.modelId;
      if (!title && inf.title) setTitle(inf.title);
      if (!modelId && inf.modelId) setModelId(inf.modelId);
      if (!quantization && inf.quantization) setQuantization(inf.quantization);
      if (!params && inf.params) setParams(inf.params);
      if (!architecture && inf.architecture) setArchitecture(inf.architecture);

      setComputing(true);
      const pieces = await hashBlobsPiecesAsync(arr, PIECE_LENGTH);
      const torrentRootName =
        arr.length === 1
          ? arr[0].name
          : (nextId || nextTitle || "nostrface-archive").split("/").pop() || "nostrface-archive";
      const built = await buildTorrentAsync({
        name: torrentRootName,
        files: arr.map((f) => ({ path: f.webkitRelativePath || f.name, length: f.size })),
        pieceLength: PIECE_LENGTH,
        pieces,
        trackers: trackers.length > 0 ? trackers : undefined,
        urlList: webSeeds.length > 0 ? webSeeds : undefined,
        comment: `NostrFace publish: ${nextId || nextTitle}`,
      });
      let magnet = built.magnet;
      try {
        magnet = createMagnet({
          infoHashHex: built.infoHashHex,
          name: nextId || nextTitle || arr[0].name,
          trackers: trackers.length > 0 ? trackers : undefined,
          webSeeds: webSeeds.length > 0 ? webSeeds : undefined,
          length: arr.reduce((n, f) => n + f.size, 0),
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
      setHashing(false);
      setComputing(false);
    }
  };

  const onDrop = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files?.length) {
      void onAnyFiles(e.dataTransfer.files);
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

  const previewJson = useMemo(() => {
    if (signedEvent) return JSON.stringify(signedEvent, null, 2);
    try {
      const tags = buildModelTags(publishInput);
      const preview = {
        kind: 2003,
        created_at: Math.floor(Date.now() / 1000),
        tags,
        content: description,
        id: metainfo ? "<pending_sha256>" : "<select_source_first>",
        sig: nip07 ? "<pending_nip07_signature>" : "<pending_local_nsec_signature>",
      };
      return JSON.stringify(preview, null, 2);
    } catch {
      return "{}";
    }
  }, [signedEvent, publishInput, description, metainfo, nip07]);

  const idValid = /^[0-9a-z/_-]+\/[0-9a-z._-]+$/i.test(modelId.trim());
  const busy = hashing || computing;
  const canPublish = metainfo !== null && idValid && !busy;

  const signAndPublish = async () => {
    if (!canPublish) return;
    setPublishing(true);
    setPublishError(null);
    setPublishLog([]);
    setPublishAccepted(false);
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
        setPublishLog((l) => [...l, t("account.publish.log.signedLocal")]);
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
        setPublishAccepted(true);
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
    const timer = setInterval(() => {
      if (!isTabActive()) return;
      if (isNip07Available()) setNip07(true);
    }, 2000);
    return () => clearInterval(timer);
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

  const advancedSummary = [
    itemType === "model" && architecture ? architecture : null,
    itemType === "model" && quantization ? quantization : null,
    itemType === "model" && params ? params : null,
    trackers.length > 0 ? `${trackers.length} trackers` : "DHT-only",
    webSeeds.length > 0 ? `${webSeeds.length} WebSeeds` : null,
    ipfsCids.length > 0 ? `${ipfsCids.length} IPFS` : null,
  ]
    .filter(Boolean)
    .join(" · ");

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

      {/* Slim CLI shortcut */}
      <Panel className="p-3 sm:px-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-panel-subtle">
        <p className="font-mono text-xs text-ink-dim min-w-0">
          {t("account.publish.cliBefore")} <code className="text-ink">~/.cache/huggingface/hub</code>{" "}
          {t("account.publish.cliMid")} <code className="text-ink">nf cross-seed --auto</code>
          {t("account.publish.cliAfter")}{" "}
          <Link to="/cli" className="text-primary hover:underline">
            {t("account.publish.cliDocs")}
          </Link>
        </p>
        <div className="shrink-0 lg:w-[410px]">
          <CopyCommand command="nf seed-hf-cache --publish --nsec $NF_NSEC" compact />
        </div>
      </Panel>

      {/* Main single-screen publish card + sticky preview */}
      <div className="grid grid-cols-1 xl:grid-cols-[1fr_420px] gap-5 items-start">
        <Panel className="p-5 sm:p-6 space-y-5 min-w-0">
          {/* 1. Unified Drop / Paste Zone */}
          <div className="space-y-3">
            <label
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
              className={`flex flex-col items-center justify-center gap-1.5 rounded border border-dashed px-4 py-6 text-center transition-colors cursor-pointer ${
                dragging
                  ? "border-primary bg-primary-tint"
                  : "border-edge-strong bg-panel-subtle hover:border-primary"
              }`}
            >
              <FileUp className="w-5 h-5 text-primary" aria-hidden="true" />
              <span className="font-mono text-xs font-semibold text-ink">
                {t("account.publish.dropOrPaste")}
              </span>
              <span className="font-mono text-[10px] text-ink-faint max-w-lg">
                {t("account.publish.dropHint")}
              </span>
              <input
                type="file"
                multiple
                onChange={(e) => void onAnyFiles(e.target.files)}
                className="sr-only"
              />
            </label>

            <div className="relative">
              <Magnet
                className="w-3.5 h-3.5 text-ink-faint absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="text"
                value={magnetText}
                onChange={(e) => onMagnetChange(e.target.value)}
                placeholder={t("account.publish.magnetPlaceholder")}
                aria-label={t("account.publish.magnetLabel")}
                className={`${inputClass} pl-8 font-mono text-xs`}
              />
            </div>

            {hashing && (
              <p className="font-mono text-xs text-primary">
                {t("account.publish.hashing", { done: hashed.length, total: files.length })}
              </p>
            )}
            {computing && (
              <p className="font-mono text-xs text-primary">{t("account.publish.computing")}</p>
            )}
            {hashError && <p className="font-mono text-xs text-danger">{hashError}</p>}

            {metainfo && !busy && (
              <div className="rounded border border-ok/40 bg-ok-tint/60 px-3 py-2 flex items-center justify-between gap-2 flex-wrap font-mono text-[11px]">
                <div className="flex items-center gap-2 min-w-0 flex-wrap text-ok">
                  <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span className="font-semibold">btih:{metainfo.infoHashHex.slice(0, 14)}…</span>
                  {totalSize > 0 && <span className="text-ink-dim">· {humanSize(totalSize)}</span>}
                  {hashed.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setFilesOpen((v) => !v)}
                      className="text-ink-dim hover:text-primary underline cursor-pointer"
                    >
                      · {tCount("account.publish.filesHashed", hashed.length, { size: humanSize(totalSize) }).split(" · ")[0]}
                    </button>
                  )}
                  {(sourceKind === "magnet" || sourceKind === "torrent") && (
                    <Badge tone="verified">{t("account.publish.magnetPreserved")}</Badge>
                  )}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {metainfo.torrentBytes && (
                    <Button variant="ghost" size="sm" onClick={downloadTorrent}>
                      <Download className="w-3 h-3" aria-hidden="true" />
                      {t("account.publish.downloadTorrent")}
                    </Button>
                  )}
                  <button
                    type="button"
                    onClick={resetSource}
                    className="p-1 text-ink-faint hover:text-ink cursor-pointer"
                    aria-label={t("account.action.reset")}
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}

            {filesOpen && hashed.length > 0 && (
              <div tabIndex={0} role="region" aria-label={t("account.publish.hashedAria")} className="table-wrapper rounded border border-edge max-h-48 overflow-y-auto">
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
          </div>

          {/* 2. Three Core Fields (ID + Type, License, Notes) */}
          <div className="space-y-3.5 pt-1 border-t border-edge">
            <div className="grid grid-cols-1 md:grid-cols-[1fr_auto] gap-3 items-end">
              <label className="space-y-1 font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                {itemType === "dataset" ? t("account.publish.datasetId") : t("account.publish.modelId")}
                <MonoInput
                  value={modelId}
                  onChange={(e) => setModelId(e.target.value)}
                  placeholder="org/model-name"
                />
              </label>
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

            <div className="grid grid-cols-1 md:grid-cols-[200px_1fr] gap-3">
              <label className="space-y-1 font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                {t("account.publish.license")}
                <select
                  className="ow-select ow-select-lg w-full bg-panel-subtle"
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
              <label className="space-y-1 font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                {t("account.publish.description")}
                <input
                  type="text"
                  className={inputClass}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={t("account.publish.descriptionPlaceholder")}
                />
              </label>
            </div>
          </div>

          {/* 3. Collapsible Advanced Options Drawer */}
          <div className="rounded border border-edge bg-panel-subtle/60">
            <button
              type="button"
              onClick={() => setAdvancedOpen((v) => !v)}
              aria-expanded={advancedOpen}
              className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left font-mono text-xs cursor-pointer hover:text-primary transition-colors"
            >
              <span className="inline-flex items-center gap-1.5 font-semibold text-ink">
                {advancedOpen ? (
                  <ChevronDown className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5 text-ink-faint" aria-hidden="true" />
                )}
                {t("account.publish.advanced")}
              </span>
              <span className="text-[10px] text-ink-faint truncate">
                {advancedSummary || t("account.publish.advancedHint")}
              </span>
            </button>

            {advancedOpen && (
              <div className="px-3.5 pb-4 pt-2 border-t border-edge space-y-3.5">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <label className="space-y-1 font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                    {t("account.publish.displayTitle")}
                    <input
                      className={inputClass}
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="Llama 3.1 8B Instruct (GGUF)"
                    />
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
                          className={`rounded border px-2 py-0.5 font-mono text-[11px] font-semibold transition-colors cursor-pointer ${
                            quantization === q
                              ? "border-primary bg-primary-tint text-primary"
                              : "border-edge-strong bg-panel text-ink-dim hover:text-ink"
                          }`}
                        >
                          {q}
                        </button>
                      ))}
                      <MonoInput
                        value={quantization}
                        onChange={(e) => setQuantization(e.target.value)}
                        placeholder={t("account.publish.quantPlaceholder")}
                        className="w-28 py-0.5 text-[11px]"
                        aria-label={t("account.publish.quantAria")}
                      />
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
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
                  {t("account.publish.trackers")}
                  <textarea
                    className={`${inputClass} font-mono text-[11px]`}
                    rows={3}
                    value={trackersText}
                    onChange={(e) => setTrackersText(e.target.value)}
                  />
                </label>

                <div className="rounded border border-warn/40 bg-warn-tint px-3 py-2 flex items-start gap-2 font-mono text-[11px] text-warn">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{t("account.publish.trackerWarn")}</span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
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
                </div>
              </div>
            )}
          </div>

          {/* 4. Inline 1-Click Sign & Publish */}
          <div className="space-y-3 pt-1 border-t border-edge">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <Badge tone={nip07 ? "verified" : "unverified"}>
                <KeyRound className="w-3 h-3" aria-hidden="true" />
                {nip07 ? t("account.publish.nip07Active") : t("account.publish.localNsec")}
              </Badge>
              {!nip07 && (
                <span className="font-mono text-[10px] text-ink-faint">
                  {t("account.publish.noNip07")}
                </span>
              )}
            </div>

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

            {!canPublish && !busy && (
              <p className="font-mono text-[11px] text-ink-faint">
                {!metainfo ? t("account.publish.needMagnet") : t("account.publish.needId")}
              </p>
            )}

            {publishError && <p className="font-mono text-xs text-danger">{publishError}</p>}

            {publishLog.length > 0 && (
              <div className="rounded border border-edge bg-panel-subtle p-3 space-y-2">
                <ul className="font-mono text-[11px] text-ink-dim space-y-1">
                  {publishLog.map((l, i) => (
                    <li key={i}>› {l}</li>
                  ))}
                </ul>
                {publishAccepted && metainfo && (
                  <Link
                    to={`/model/${metainfo.infoHashHex.toLowerCase()}`}
                    className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-primary hover:underline"
                  >
                    {t("account.publish.viewPublished")}
                  </Link>
                )}
              </div>
            )}
          </div>
        </Panel>

        {/* Right sticky: Live Kind-2003 Event JSON Preview + Lab README Badge */}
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
            <pre className="p-4 font-mono text-[11px] leading-relaxed text-ink-dim overflow-auto max-h-[520px]">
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
            <p className="font-mono text-[10px] text-ink-faint">
              <Link to="/guides/lab-self-publishing" className="text-primary hover:underline">
                {t("account.publish.labGuide")}
              </Link>
            </p>
          </Panel>
        </aside>
      </div>
    </main>
  );
}
