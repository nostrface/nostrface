/**
 * Settings — OpenWeights v2 Terminal Archive.
 * Sticky left section navigation + panels for Relays (with live latency probe),
 * Nostr Keys (NIP-07 / localStorage nsec), Nostr Social Graph & Web-of-Trust
 * (powered by `nostr-social-graph` v4.4.2), Mute list, Offline Cache,
 * Appearance (language plus System / Light / Dark), and Network/Privacy.
 */
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  HardDrive,
  KeyRound,
  Languages,
  Monitor,
  Moon,
  Network,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Shield,
  Sun,
  Trash2,
  Upload,
  VolumeX,
} from "lucide-react";
import {
  deleteLocalKey,
  exportLocalKeyHex,
  hasLocalKey,
  importLocalKey,
  isImportedLocalKey,
  isNip07Available,
  loadOrCreateLocalKey,
  pubkeyViaNip07,
} from "@nostrface/core";
import { nip19 } from "nostr-tools";
import {
  DEFAULT_RELAYS,
  isOnionOrigin,
  loadRelays,
  probeRelayLatency,
  saveFollows,
  saveMutes,
  saveRelays,
  saveSocialGraphSettings,
} from "../lib/store";
import {
  exportSocialGraphBinary,
  getSocialRelation,
  importSocialGraphBinary,
  recalculateSocialGraph,
  resetSocialGraphToBundled,
  setCustomSocialGraphRoot,
  setSocialGraphViewer,
  syncSocialGraphNow,
  useSocialGraph,
} from "../lib/socialGraph";
import { cacheClear, cacheKeyCount, cacheSizeBytes } from "../lib/cache";
import { useTheme, type ThemePref } from "../lib/theme";
import { Badge, Button, MonoInput, Panel, StatusDot } from "../components/ui";
import PublisherBadge from "../components/PublisherBadge";
import { humanSize, relativeTime, toNpub, truncHex } from "../lib/format";
import { isTabActive } from "../lib/tabActivity";
import {
  LOCALE_IDS,
  LOCALE_META,
  detectedLocale,
  setLocalePreference,
  tCount,
  useLocalePreference,
  usePageTitle,
  useT,
} from "../lib/i18n";

interface RelayProbeState {
  status: "online" | "connecting" | "offline";
  ms: number | null;
}

function distanceBucketLabel(
  d: number,
  rootedAtViewer: boolean,
  tr: (key: string, vars?: Record<string, string | number>) => string,
): string {
  if (d === 0) {
    return tr(rootedAtViewer ? "account.settings.distance.rootYou" : "account.settings.distance.rootSelected");
  }
  if (d === 1) return tr("account.settings.distance.direct");
  if (d === 2) return tr("account.settings.distance.second");
  if (d === 3) return tr("account.settings.distance.third");
  return tr("account.settings.distance.nth", { n: d });
}

export default function Settings() {
  const t = useT();
  usePageTitle(t("account.settings.title"));
  const sg = useSocialGraph();
  const { stats: graphStats, settings: graphSettings, localFollows: follows, localMutes: mutes } = sg;
  const onion = isOnionOrigin();

  const [relays, setRelays] = useState<string[]>(() => loadRelays());
  const [newRelay, setNewRelay] = useState("");
  const [probes, setProbes] = useState<Record<string, RelayProbeState>>({});

  const [customRootInput, setCustomRootInput] = useState(() =>
    graphSettings.customRoot ? toNpub(graphSettings.customRoot) : "",
  );
  const [graphMsg, setGraphMsg] = useState<string | null>(null);
  const [graphErr, setGraphErr] = useState<string | null>(null);
  const [graphBusy, setGraphBusy] = useState(false);
  const importGraphInputRef = useRef<HTMLInputElement | null>(null);

  const [newFollow, setNewFollow] = useState("");
  const [followError, setFollowError] = useState<string | null>(null);

  const [newMute, setNewMute] = useState("");
  const [muteError, setMuteError] = useState<string | null>(null);

  const [cacheBytes, setCacheBytes] = useState(() => {
    try {
      return cacheSizeBytes();
    } catch {
      return 0;
    }
  });
  const [cacheCount, setCacheCount] = useState(() => {
    try {
      return cacheKeyCount();
    } catch {
      return 0;
    }
  });
  const refreshCacheStats = () => {
    try {
      setCacheBytes(cacheSizeBytes());
      setCacheCount(cacheKeyCount());
    } catch {
      setCacheBytes(0);
      setCacheCount(0);
    }
  };

  const [nip07, setNip07] = useState(() => isNip07Available());
  const [nip07Pubkey, setNip07Pubkey] = useState<string | null>(null);
  const [localKeyHex, setLocalKeyHex] = useState<string | null>(() => {
    try {
      return hasLocalKey() ? exportLocalKeyHex() : null;
    } catch {
      return null;
    }
  });
  const [localPubkey, setLocalPubkey] = useState<string | null>(() => {
    try {
      return hasLocalKey() ? loadOrCreateLocalKey().pubkey : null;
    } catch {
      return null;
    }
  });
  const [keyVisible, setKeyVisible] = useState(false);
  const [importText, setImportText] = useState("");
  const [keyMessage, setKeyMessage] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const { pref: themePref, system: systemTheme, setPref: setThemePref } = useTheme();
  const localePref = useLocalePreference();

  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      if (!isNip07Available()) return;
      setNip07(true);
      if (!nip07Pubkey && !cancelled) {
        try {
          const pk = await pubkeyViaNip07();
          if (!cancelled) {
            setNip07Pubkey(pk);
            setSocialGraphViewer(pk);
          }
        } catch {
          /* user hasn't granted yet */
        }
      }
    };
    check();
    const t = setInterval(() => {
      if (!isTabActive()) return;
      void check();
    }, 2000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [nip07Pubkey]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const initial: Record<string, RelayProbeState> = {};
      for (const r of relays) initial[r] = { status: "connecting", ms: null };
      if (!cancelled) setProbes((p) => ({ ...p, ...initial }));
      await Promise.all(
        relays.map(async (r) => {
          const res = await probeRelayLatency(r);
          if (cancelled) return;
          setProbes((p) => ({
            ...p,
            [r]: { status: res.ok ? "online" : "offline", ms: res.ms },
          }));
        }),
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [relays]);

  const connectedCount = relays.filter((r) => probes[r]?.status === "online").length;

  const addRelay = () => {
    const url = newRelay.trim();
    if (!/^wss?:\/\/\S+$/i.test(url)) return;
    if (relays.includes(url)) {
      setNewRelay("");
      return;
    }
    const next = [...relays, url];
    setRelays(next);
    saveRelays(next);
    setNewRelay("");
  };
  const removeRelay = (url: string) => {
    const next = relays.filter((r) => r !== url);
    setRelays(next);
    saveRelays(next);
  };
  const resetRelays = () => {
    setRelays([...DEFAULT_RELAYS]);
    saveRelays(DEFAULT_RELAYS);
  };

  const decodePubkey = (raw: string): string => {
    if (raw.startsWith("npub1")) {
      const decoded = nip19.decode(raw);
      if (decoded.type !== "npub") throw new Error(t("account.settings.err.notNpub"));
      return decoded.data as string;
    }
    if (/^[0-9a-f]{64}$/i.test(raw)) return raw.toLowerCase();
    throw new Error(t("account.settings.err.expectedPubkey"));
  };

  const applyCustomRoot = () => {
    setGraphErr(null);
    setGraphMsg(null);
    try {
      const raw = customRootInput.trim();
      if (!raw) {
        setCustomSocialGraphRoot(null);
        setGraphMsg(t("account.settings.msg.rootAuto"));
        return;
      }
      const next = setCustomSocialGraphRoot(raw);
      if (next.customRoot) {
        setCustomRootInput(toNpub(next.customRoot));
        setGraphMsg(t("account.settings.msg.rootSet", { npub: truncHex(toNpub(next.customRoot), 14, 6) }));
      }
    } catch (err) {
      setGraphErr(err instanceof Error ? err.message : String(err));
    }
  };

  const clearCustomRoot = () => {
    setGraphErr(null);
    setCustomSocialGraphRoot(null);
    setCustomRootInput("");
    setGraphMsg(t("account.settings.msg.rootCleared"));
  };

  const onSyncGraph = async () => {
    setGraphErr(null);
    setGraphMsg(null);
    const res = await syncSocialGraphNow();
    if (res.error) setGraphErr(res.error);
    else setGraphMsg(tCount("account.settings.syncComplete", res.appliedEvents));
  };

  const onRecalculateGraph = async () => {
    setGraphBusy(true);
    setGraphErr(null);
    setGraphMsg(null);
    try {
      await recalculateSocialGraph();
      setGraphMsg(t("account.settings.msg.recalculated"));
    } catch (err) {
      setGraphErr(err instanceof Error ? err.message : String(err));
    } finally {
      setGraphBusy(false);
    }
  };

  const onExportGraph = async () => {
    setGraphBusy(true);
    setGraphErr(null);
    setGraphMsg(null);
    try {
      const bytes = await exportSocialGraphBinary();
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy.buffer], { type: "application/octet-stream" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "nostrface-social-graph.bin";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setGraphMsg(t("account.settings.msg.exported", { size: humanSize(bytes.byteLength) }));
    } catch (err) {
      setGraphErr(err instanceof Error ? err.message : String(err));
    } finally {
      setGraphBusy(false);
    }
  };

  const onImportGraphFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setGraphBusy(true);
    setGraphErr(null);
    setGraphMsg(null);
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const next = await importSocialGraphBinary(buf);
      setGraphMsg(
        t("account.settings.msg.imported", {
          users: next.users.toLocaleString(),
          follows: next.follows.toLocaleString(),
        }),
      );
    } catch (err) {
      setGraphErr(err instanceof Error ? err.message : String(err));
    } finally {
      setGraphBusy(false);
    }
  };

  const onResetGraph = async () => {
    setGraphBusy(true);
    setGraphErr(null);
    setGraphMsg(null);
    try {
      const next = await resetSocialGraphToBundled();
      setGraphMsg(
        t("account.settings.msg.reset", { users: next.users.toLocaleString() }),
      );
    } catch (err) {
      setGraphErr(err instanceof Error ? err.message : String(err));
    } finally {
      setGraphBusy(false);
    }
  };

  const addFollow = () => {
    setFollowError(null);
    try {
      const pubkey = decodePubkey(newFollow.trim());
      if (follows.includes(pubkey)) {
        setFollowError(t("account.settings.err.followDup"));
        return;
      }
      saveFollows([...follows, pubkey]);
      setNewFollow("");
    } catch (err) {
      setFollowError(err instanceof Error ? err.message : String(err));
    }
  };
  const removeFollow = (pubkey: string) => {
    saveFollows(follows.filter((f) => f !== pubkey));
  };

  const addMute = () => {
    setMuteError(null);
    try {
      const pubkey = decodePubkey(newMute.trim());
      if (mutes.includes(pubkey)) {
        setMuteError(t("account.settings.err.muteDup"));
        return;
      }
      saveMutes([...mutes, pubkey]);
      setNewMute("");
    } catch (err) {
      setMuteError(err instanceof Error ? err.message : String(err));
    }
  };
  const removeMute = (pubkey: string) => {
    saveMutes(mutes.filter((m) => m !== pubkey));
  };

  const doImport = () => {
    setKeyMessage(null);
    try {
      const hex = importLocalKey(importText);
      const pubkey = loadOrCreateLocalKey().pubkey;
      setLocalKeyHex(hex);
      setLocalPubkey(pubkey);
      if (!nip07Pubkey) setSocialGraphViewer(pubkey, "local");
      setImportText("");
      setKeyMessage(t("account.settings.msg.keyImported"));
    } catch (err) {
      setKeyMessage(err instanceof Error ? err.message : String(err));
    }
  };
  const doDelete = () => {
    deleteLocalKey();
    setLocalKeyHex(null);
    setLocalPubkey(null);
    if (!nip07Pubkey) setSocialGraphViewer(null);
    setKeyVisible(false);
    setKeyMessage(t("account.settings.msg.keyDeleted"));
  };
  const doRotate = () => {
    deleteLocalKey();
    const { pubkey } = loadOrCreateLocalKey();
    setLocalKeyHex(exportLocalKeyHex());
    setLocalPubkey(pubkey);
    if (!nip07Pubkey) setSocialGraphViewer(isImportedLocalKey() ? pubkey : null, "local");
    setKeyMessage(t("account.settings.msg.keyRotated"));
  };

  const copyText = async (id: string, v: string) => {
    try {
      await navigator.clipboard.writeText(v);
      setCopied(id);
      setTimeout(() => setCopied((cur) => (cur === id ? null : cur)), 1500);
    } catch {
      /* denied */
    }
  };

  const activePubkey = nip07Pubkey ?? localPubkey;
  const activeNpub = activePubkey ? toNpub(activePubkey) : null;
  const maxDistanceCount = Math.max(1, ...graphStats.distances.map((d) => d.count));

  const sections = [
    { id: "relays", label: t("account.settings.nav.relays"), badge: String(relays.length).padStart(2, "0") },
    {
      id: "keys",
      label: t("account.settings.nav.keys"),
      badge: nip07 ? "NIP-07" : localKeyHex ? t("account.settings.badge.local") : t("account.settings.badge.none"),
    },
    {
      id: "wot",
      label: t("account.settings.nav.wot"),
      badge: graphStats.loaded ? `${(graphStats.users / 1000).toFixed(graphStats.users >= 1000 ? 1 : 0)}${graphStats.users >= 1000 ? "k" : ""}` : "…",
    },
    { id: "mutes", label: t("account.settings.nav.mutes"), badge: String(mutes.length).padStart(2, "0") },
    { id: "cache", label: t("account.settings.nav.cache"), badge: humanSize(cacheBytes) },
    { id: "appearance", label: t("account.settings.nav.appearance"), badge: t(`account.settings.theme.short.${themePref}`) },
    { id: "privacy", label: t("account.settings.nav.privacy"), badge: t("account.settings.badge.local") },
  ];

  const relayStatus = (probe: RelayProbeState) =>
    probe.status === "online"
      ? probe.ms
        ? t("account.settings.relay.connectedMs", { ms: probe.ms })
        : t("account.settings.relay.connected")
      : probe.status === "offline"
        ? t("account.settings.relay.offline")
        : t("account.settings.relay.connecting");

  const themeOptions: { value: ThemePref; label: string; desc: string; icon: typeof Sun }[] = [
    {
      value: "system",
      label: t("account.settings.theme.system", {
        theme: t(systemTheme === "dark" ? "account.settings.theme.word.dark" : "account.settings.theme.word.light"),
      }),
      desc: t("account.settings.theme.systemDesc"),
      icon: Monitor,
    },
    {
      value: "dark",
      label: t("account.settings.theme.dark"),
      desc: t("account.settings.theme.darkDesc"),
      icon: Moon,
    },
    {
      value: "light",
      label: t("account.settings.theme.light"),
      desc: t("account.settings.theme.lightDesc"),
      icon: Sun,
    },
  ];

  return (
    <main className="mx-auto max-w-[1440px] px-4 sm:px-6 py-5 sm:py-6 space-y-5 overflow-x-clip">
      {/* Header */}
      <div className="flex items-end justify-between gap-3 flex-wrap">
        <div className="space-y-1 min-w-0">
          <div className="font-mono text-[11px] font-semibold uppercase tracking-widest text-primary">
            {t("account.settings.kicker")}
          </div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-ink">
            {t("account.settings.title")}
          </h1>
        </div>
        <div className="font-mono text-[11px] sm:text-xs text-ink-faint">
          {t("account.settings.storage")}{" "}
          <span className={nip07 ? "text-ok font-semibold" : "text-ink-dim"}>
            {nip07 ? t("account.settings.active") : t("account.settings.inactive")}
          </span>
        </div>
      </div>

      {/* 2-Col layout: compact horizontal pills on mobile, sticky left nav on desktop */}
      <div className="grid grid-cols-1 lg:grid-cols-[240px_minmax(0,1fr)] gap-5 items-start">
        <aside className="min-w-0 lg:sticky lg:top-20" aria-label={t("account.settings.sectionsAria")}>
          <Panel className="p-2">
            <div className="hidden lg:block px-2.5 py-2 font-mono text-[10px] font-semibold uppercase tracking-widest text-ink-faint border-b border-edge mb-1">
              {t("account.settings.sections")}
            </div>
            <nav className="flex lg:flex-col gap-1 lg:gap-0.5 overflow-x-auto lg:overflow-visible pb-0.5 lg:pb-0">
              {sections.map((sec) => (
                <a
                  key={sec.id}
                  href={`#${sec.id}`}
                  className="shrink-0 lg:shrink flex items-center justify-between gap-2 rounded border border-edge lg:border-transparent bg-panel-subtle lg:bg-transparent px-2.5 py-1.5 lg:py-2 font-mono text-xs text-ink-dim hover:bg-panel-elevated hover:text-primary transition-colors whitespace-nowrap"
                >
                  <span>{sec.label}</span>
                  <span className="text-[10px] text-ink-faint">{sec.badge}</span>
                </a>
              ))}
            </nav>
          </Panel>
        </aside>

        <div className="space-y-5 min-w-0">
          {/* Relays */}
          <section id="relays" className="scroll-mt-20 min-w-0">
            <Panel className="p-4 sm:p-5 space-y-4">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="min-w-0">
                  <h2 className="font-display text-base font-bold text-ink flex items-center gap-2">
                    <Radio className="w-4 h-4 text-primary shrink-0" aria-hidden="true" />
                    {t("account.settings.relaysTitle")}
                  </h2>
                  <p className="font-mono text-xs text-ink-dim mt-0.5">
                    {t("account.settings.relaysHelp")}
                  </p>
                </div>
                <Badge tone={connectedCount > 0 ? "verified" : "danger"}>
                  {t("account.settings.connected", { online: connectedCount, total: relays.length })}
                </Badge>
              </div>

              {/* Mobile card layout (< sm) — zero horizontal overflow */}
              <ul className="sm:hidden divide-y divide-edge/70 rounded border border-edge bg-panel-subtle font-mono text-xs">
                {relays.map((r) => {
                  const probe = probes[r] ?? { status: "connecting", ms: null };
                  return (
                    <li key={r} className="p-3 space-y-2">
                      <div className="text-ink break-all text-[11px]">{r}</div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-2">
                          <StatusDot state={probe.status} />
                          <span
                            className={
                              probe.status === "online"
                                ? "text-ok"
                                : probe.status === "offline"
                                  ? "text-danger"
                                  : "text-warn"
                            }
                          >
                            {relayStatus(probe)}
                          </span>
                        </span>
                        <button
                          type="button"
                          onClick={() => removeRelay(r)}
                          className="font-mono text-[10px] uppercase tracking-wider text-ink-faint hover:text-danger cursor-pointer"
                          aria-label={t("account.settings.relay.removeAria", { url: r })}
                        >
                          {t("account.action.remove")}
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>

              {/* Desktop table layout (>= sm) */}
              <div tabIndex={0} role="region" aria-label={t("account.settings.relay.tableAria")} className="hidden sm:block table-wrapper rounded border border-edge">
                <table className="w-full text-left border-collapse font-mono text-xs">
                  <thead>
                    <tr className="border-b border-edge bg-panel-subtle text-[10px] uppercase tracking-widest text-ink-faint">
                      <th scope="col" className="py-2 px-3">{t("account.settings.relay.col.url")}</th>
                      <th scope="col" className="py-2 px-3">{t("account.settings.relay.col.status")}</th>
                      <th scope="col" className="py-2 px-3 text-right">{t("account.settings.relay.col.action")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-edge/70">
                    {relays.map((r) => {
                      const probe = probes[r] ?? { status: "connecting", ms: null };
                      return (
                        <tr key={r} className="hover:bg-panel-elevated/50">
                          <td className="py-2.5 px-3 text-ink break-all">{r}</td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span className="inline-flex items-center gap-2">
                              <StatusDot state={probe.status} />
                              <span
                                className={
                                  probe.status === "online"
                                    ? "text-ok"
                                    : probe.status === "offline"
                                      ? "text-danger"
                                      : "text-warn"
                                }
                              >
                                {relayStatus(probe)}
                              </span>
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            <button
                              type="button"
                              onClick={() => removeRelay(r)}
                              className="font-mono text-[10px] uppercase tracking-wider text-ink-faint hover:text-danger cursor-pointer"
                              aria-label={t("account.settings.relay.removeAria", { url: r })}
                            >
                              {t("account.action.remove")}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-col sm:flex-row gap-2">
                <MonoInput
                  value={newRelay}
                  onChange={(e) => setNewRelay(e.target.value)}
                  placeholder={t("account.settings.relay.placeholder")}
                  onKeyDown={(e) => e.key === "Enter" && addRelay()}
                  aria-label={t("account.settings.relay.addAria")}
                  className="min-w-0 flex-1"
                />
                <div className="flex gap-2 shrink-0">
                  <Button onClick={addRelay} disabled={!/^wss?:\/\/\S+$/i.test(newRelay.trim())} className="flex-1 sm:flex-none">
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    {t("account.settings.relay.add")}
                  </Button>
                  <Button variant="secondary" onClick={resetRelays}>
                    {t("account.action.reset")}
                  </Button>
                </div>
              </div>
              <p className="font-mono text-[11px] text-ink-faint break-all">
                {t("account.settings.relay.default", { list: DEFAULT_RELAYS.join(", ") })}
              </p>
            </Panel>
          </section>

          {/* Keys */}
          <section id="keys" className="scroll-mt-20 min-w-0">
            <Panel className="p-4 sm:p-5 space-y-4">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="min-w-0">
                  <h2 className="font-display text-base font-bold text-ink flex items-center gap-2">
                    <KeyRound className="w-4 h-4 text-primary shrink-0" aria-hidden="true" />
                    {t("account.settings.keysTitle")}
                  </h2>
                  <p className="font-mono text-xs text-ink-dim mt-0.5">
                    {t("account.settings.keysHelp")}
                  </p>
                </div>
                <Badge tone={nip07 ? "verified" : "info"}>
                  {nip07 ? t("account.settings.nip07Detected") : t("account.settings.nip07Missing")}
                </Badge>
              </div>

              {activeNpub && (
                <div className="space-y-1">
                  <div className="font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                    {t("account.settings.npubLabel")}
                  </div>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <MonoInput readOnly value={activeNpub} className="min-w-0 flex-1 text-xs" aria-label={t("account.settings.npubAria")} />
                    <Button variant="secondary" onClick={() => copyText("npub", activeNpub)} className="shrink-0">
                      {copied === "npub" ? <Check className="w-3.5 h-3.5 text-ok" /> : <Copy className="w-3.5 h-3.5" />}
                      {copied === "npub" ? t("account.action.copied") : t("account.action.copy")}
                    </Button>
                  </div>
                </div>
              )}

              <div className="rounded border border-warn/40 bg-warn-tint px-3.5 py-2.5 flex items-start gap-2.5 font-mono text-[11px] text-warn">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span className="min-w-0 break-words">
                  {t("account.settings.keyWarn")}
                </span>
              </div>

              {localKeyHex ? (
                <div className="space-y-2.5">
                  <div className="font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                    {t("account.settings.nsecLabel")}
                  </div>
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                    <MonoInput
                      readOnly
                      type={keyVisible ? "text" : "password"}
                      value={localKeyHex}
                      className="min-w-0 flex-1 text-xs"
                      aria-label={t("account.settings.nsecAria")}
                    />
                    <div className="flex gap-2 shrink-0">
                      <Button variant="secondary" size="sm" onClick={() => setKeyVisible((v) => !v)} className="flex-1 sm:flex-none">
                        {keyVisible ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        {keyVisible ? t("account.settings.hide") : t("account.settings.show")}
                      </Button>
                      <Button variant="secondary" size="sm" onClick={() => copyText("nsec", localKeyHex)} className="flex-1 sm:flex-none">
                        {copied === "nsec" ? <Check className="w-3.5 h-3.5 text-ok" /> : <Copy className="w-3.5 h-3.5" />}
                        {copied === "nsec" ? t("account.action.copied") : t("account.action.copy")}
                      </Button>
                    </div>
                  </div>
                  <div className="flex gap-2 flex-wrap">
                    <Button variant="danger" size="sm" onClick={doDelete}>
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      {t("account.settings.deleteKey")}
                    </Button>
                    <Button variant="secondary" size="sm" onClick={doRotate}>
                      <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                      {t("account.settings.rotate")}
                    </Button>
                  </div>
                </div>
              ) : (
                <p className="font-mono text-xs text-ink-faint">
                  {t("account.settings.noLocalKey")}
                </p>
              )}

              <div className="space-y-1.5 border-t border-edge pt-3.5">
                <div className="font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                  {t("account.settings.importLabel")}
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <MonoInput
                    value={importText}
                    onChange={(e) => setImportText(e.target.value)}
                    placeholder={t("account.settings.importPlaceholder")}
                    className="min-w-0 flex-1 text-xs"
                  />
                  <Button
                    variant="secondary"
                    onClick={doImport}
                    disabled={importText.trim().length === 0}
                    className="shrink-0"
                  >
                    {t("account.settings.import")}
                  </Button>
                </div>
                {keyMessage && <p className="font-mono text-xs text-primary break-words">{keyMessage}</p>}
              </div>
            </Panel>
          </section>

          {/* Nostr Social Graph & Web-of-Trust */}
          <section id="wot" className="scroll-mt-20 min-w-0">
            <Panel className="p-4 sm:p-5 space-y-5">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div>
                  <h2 className="font-display text-base font-bold text-ink flex items-center gap-2">
                    <Network className="w-4 h-4 text-primary" aria-hidden="true" />
                    {t("account.settings.wotTitle")}
                  </h2>
                  <p className="font-mono text-xs text-ink-dim mt-0.5">
                    {t("account.settings.wotHelpBefore")} <code className="text-ink">nostr-social-graph</code>{" "}
                    {t("account.settings.wotHelpAfter")}
                  </p>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  {graphStats.liveSubscribed && (
                    <Badge tone="verified">{t("account.settings.liveKind3")}</Badge>
                  )}
                  <Badge tone={graphStats.loaded ? "verified" : "info"}>
                    {graphStats.loaded
                      ? t(`account.settings.source.${graphStats.source}`)
                      : t("account.settings.loading")}
                  </Badge>
                  <Badge tone="wot">{t("account.settings.trustedCount", { count: sg.trustedAuthorities.size })}</Badge>
                </div>
              </div>

              {/* Graph Statistics */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono">
                <div className="rounded border border-edge bg-panel-subtle p-3">
                  <div className="text-[10px] uppercase tracking-widest text-ink-faint">{t("account.settings.stat.profiles")}</div>
                  <div className="font-display text-xl font-bold text-ink mt-0.5 tabular-nums">
                    {graphStats.loaded ? graphStats.users.toLocaleString() : "—"}
                  </div>
                </div>
                <div className="rounded border border-edge bg-panel-subtle p-3">
                  <div className="text-[10px] uppercase tracking-widest text-ink-faint">{t("account.settings.stat.follows")}</div>
                  <div className="font-display text-xl font-bold text-primary mt-0.5 tabular-nums">
                    {graphStats.loaded ? graphStats.follows.toLocaleString() : "—"}
                  </div>
                </div>
                <div className="rounded border border-edge bg-panel-subtle p-3">
                  <div className="text-[10px] uppercase tracking-widest text-ink-faint">{t("account.settings.stat.mutes")}</div>
                  <div className="font-display text-xl font-bold text-warn mt-0.5 tabular-nums">
                    {graphStats.loaded ? graphStats.mutes.toLocaleString() : "—"}
                  </div>
                </div>
                <div className="rounded border border-edge bg-panel-subtle p-3">
                  <div className="text-[10px] uppercase tracking-widest text-ink-faint">{t("account.settings.stat.lastSync")}</div>
                  <div className="font-mono text-xs font-semibold text-ink mt-1.5">
                    {graphStats.lastSyncedAt
                      ? relativeTime(Math.floor(graphStats.lastSyncedAt / 1000))
                      : t("account.settings.bundled")}
                  </div>
                </div>
              </div>

              {/* Follow Distance Breakdown */}
              {graphStats.distances.length > 0 && (
                <div className="rounded border border-edge bg-panel-subtle p-3.5 space-y-2.5 font-mono text-xs">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-[10px] font-semibold uppercase tracking-widest text-ink-faint">
                      {t("account.settings.distances")}
                    </span>
                    <a
                      href="https://graph.iris.to"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
                    >
                      {t("account.settings.exploreIris")}
                      <ExternalLink className="w-3 h-3" aria-hidden="true" />
                    </a>
                  </div>
                  <div className="space-y-1.5">
                    {graphStats.distances.map((row) => {
                      const pct = Math.max(2, Math.round((row.count / maxDistanceCount) * 100));
                      return (
                        <div key={row.distance} className="space-y-0.5">
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="text-ink-dim">
                              {distanceBucketLabel(row.distance, graphStats.root === graphStats.viewerPubkey, t)}
                            </span>
                            <span className="text-ink font-semibold tabular-nums">
                              {row.count.toLocaleString()}
                            </span>
                          </div>
                          <div className="h-1.5 rounded-[1px] bg-panel-elevated overflow-hidden">
                            <div
                              className={row.distance <= 1 ? "h-full bg-ok" : row.distance === 2 ? "h-full bg-info" : "h-full bg-primary/60"}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                    {graphStats.unreachable > 0 && (
                      <div className="flex items-center justify-between gap-2 text-[11px] pt-1 border-t border-edge/60 text-ink-faint">
                        <span>{t("account.settings.noPath")}</span>
                        <span className="tabular-nums">{graphStats.unreachable.toLocaleString()}</span>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Graph Perspective / Root */}
              <div className="space-y-2 border-t border-edge pt-4">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="font-mono text-[10px] font-semibold uppercase tracking-widest text-ink-faint">
                    {t("account.settings.perspective")}
                  </div>
                  <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-ink-dim">
                    <span>{t("account.settings.activeRoot")}</span>
                    {graphStats.root ? <PublisherBadge
                      pubkey={graphStats.root}
                      relation={getSocialRelation(graphStats.root)}
                      compact
                    /> : t("account.settings.localOnly")}
                  </span>
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <MonoInput
                    value={customRootInput}
                    onChange={(e) => setCustomRootInput(e.target.value)}
                    placeholder={t("account.settings.rootPlaceholder")}
                    onKeyDown={(e) => e.key === "Enter" && applyCustomRoot()}
                    aria-label={t("account.settings.rootAria")}
                    className="min-w-0 flex-1"
                  />
                  <div className="flex gap-2 shrink-0">
                    <Button size="sm" onClick={applyCustomRoot}>
                      {t("account.settings.setRoot")}
                    </Button>
                    {graphSettings.customRoot && (
                      <Button variant="secondary" size="sm" onClick={clearCustomRoot}>
                        {t("account.settings.auto")}
                      </Button>
                    )}
                  </div>
                </div>
                <p className="font-mono text-[11px] text-ink-faint">
                  {t("account.settings.perspectiveHelp")}
                </p>
              </div>

              {/* Sync & Filtering Toggles */}
              <div className="space-y-2 border-t border-edge pt-4 font-mono text-xs">
                <label className="flex items-start justify-between gap-4 rounded border border-edge bg-panel-subtle px-3.5 py-2.5 cursor-pointer">
                  <div className="min-w-0">
                    <div className="text-ink font-semibold">{t("account.settings.hideOvermuted")}</div>
                    <div className="text-[11px] text-ink-faint break-words">
                      {t("account.settings.hideOvermutedHelp")}
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={graphSettings.hideOvermuted}
                    onChange={(e) => saveSocialGraphSettings({ hideOvermuted: e.target.checked })}
                    className="mt-1 accent-primary shrink-0"
                  />
                </label>

                <label className={`flex items-start justify-between gap-4 rounded border border-edge bg-panel-subtle px-3.5 py-2.5 ${onion ? "opacity-60" : "cursor-pointer"}`}>
                  <div className="min-w-0">
                    <div className="text-ink font-semibold">{t("account.settings.relaySync")}</div>
                    <div className="text-[11px] text-ink-faint break-words">
                      {onion ? t("account.settings.relaySyncOnion") : t("account.settings.relaySyncHelp")}
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    disabled={onion}
                    checked={graphSettings.relayGraphSync}
                    onChange={(e) => saveSocialGraphSettings({ relayGraphSync: e.target.checked })}
                    className="mt-1 accent-primary shrink-0"
                  />
                </label>

                <label className={`flex items-start justify-between gap-4 rounded border border-edge bg-panel-subtle px-3.5 py-2.5 ${onion ? "opacity-60" : "cursor-pointer"}`}>
                  <div className="min-w-0">
                    <div className="text-ink font-semibold">{t("account.settings.snapshot")}</div>
                    <div className="text-[11px] text-ink-faint break-words">
                      {onion ? t("account.settings.snapshotOnion") : t("account.settings.snapshotHelp")}
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    disabled={onion}
                    checked={graphSettings.publicGraphSnapshot}
                    onChange={(e) => saveSocialGraphSettings({ publicGraphSnapshot: e.target.checked })}
                    className="mt-1 accent-primary shrink-0"
                  />
                </label>
              </div>

              {/* Maintenance & Binary Import/Export */}
              <div className="flex items-center gap-2 flex-wrap pt-1">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={graphStats.syncing || graphBusy}
                  onClick={() => void onSyncGraph()}
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${graphStats.syncing ? "animate-spin" : ""}`} aria-hidden="true" />
                  {graphStats.syncing ? t("account.settings.syncing") : t("account.settings.syncNow")}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={graphBusy}
                  onClick={() => void onRecalculateGraph()}
                >
                  {t("account.settings.recalculate")}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={graphBusy}
                  onClick={() => void onExportGraph()}
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  {t("account.settings.exportBin")}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={graphBusy}
                  onClick={() => importGraphInputRef.current?.click()}
                >
                  <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                  {t("account.settings.importBin")}
                </Button>
                <input
                  ref={importGraphInputRef}
                  type="file"
                  accept=".bin,application/octet-stream"
                  className="hidden"
                  onChange={(e) => void onImportGraphFile(e)}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={graphBusy}
                  onClick={() => void onResetGraph()}
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  {t("account.settings.resetSnapshot")}
                </Button>
              </div>

              {graphMsg && <p className="font-mono text-xs text-primary">{graphMsg}</p>}
              {(graphErr || graphStats.error) && (
                <p className="font-mono text-xs text-danger">{graphErr ?? graphStats.error}</p>
              )}

              {/* Local Pinned Follows */}
              <div className="space-y-3 border-t border-edge pt-4">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div>
                    <div className="font-mono text-xs font-semibold text-ink">
                      {t("account.settings.pinned", { count: follows.length })}
                    </div>
                    <p className="font-mono text-[11px] text-ink-faint">
                      {t("account.settings.pinnedHelp")}
                    </p>
                  </div>
                </div>

                {follows.length === 0 ? (
                  <p className="font-mono text-xs text-ink-faint">
                    {t("account.settings.pinnedEmpty")}
                  </p>
                ) : (
                  <ul className="divide-y divide-edge/70 rounded border border-edge bg-panel-subtle px-3.5 font-mono text-xs">
                    {follows.map((f) => (
                      <li key={f} className="py-2.5 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2 min-w-0">
                          <PublisherBadge pubkey={f} relation={getSocialRelation(f)} compact />
                          <span className="hidden sm:inline text-[10px] text-ink-faint truncate">
                            {truncHex(toNpub(f), 12, 6)}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => removeFollow(f)}
                          className="text-[10px] uppercase tracking-wider text-ink-faint hover:text-danger shrink-0 cursor-pointer"
                        >
                          {t("account.action.unfollow")}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}

                <div className="flex flex-col sm:flex-row gap-2">
                  <MonoInput
                    value={newFollow}
                    onChange={(e) => setNewFollow(e.target.value)}
                    placeholder={t("account.settings.followPlaceholder")}
                    onKeyDown={(e) => e.key === "Enter" && addFollow()}
                  />
                  <Button onClick={addFollow} disabled={!newFollow.trim()}>
                    {t("account.action.follow")}
                  </Button>
                </div>
                {followError && <p className="font-mono text-xs text-danger">{followError}</p>}
              </div>
            </Panel>
          </section>

          {/* Mute list */}
          <section id="mutes" className="scroll-mt-20 min-w-0">
            <Panel className="p-4 sm:p-5 space-y-4">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div>
                  <h2 className="font-display text-base font-bold text-ink flex items-center gap-2">
                    <VolumeX className="w-4 h-4 text-danger" aria-hidden="true" />
                    {t("account.settings.mutesTitle")}
                  </h2>
                  <p className="font-mono text-xs text-ink-dim mt-0.5">
                    {t("account.settings.mutesHelp")}
                  </p>
                </div>
                <Badge tone="info">{t("account.settings.mutedCount", { count: mutes.length })}</Badge>
              </div>

              {mutes.length === 0 ? (
                <p className="font-mono text-xs text-ink-faint">{t("account.settings.mutesEmpty")}</p>
              ) : (
                <ul className="divide-y divide-edge/70 rounded border border-edge bg-panel-subtle px-3.5 font-mono text-xs">
                  {mutes.map((m) => (
                    <li key={m} className="py-2.5 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2 min-w-0">
                        <PublisherBadge pubkey={m} relation={getSocialRelation(m)} compact />
                        <span className="hidden sm:inline text-[10px] text-ink-faint truncate">
                          {truncHex(toNpub(m), 12, 6)}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeMute(m)}
                        className="text-[10px] uppercase tracking-wider text-ink-faint hover:text-primary shrink-0 cursor-pointer"
                      >
                        {t("account.action.unmute")}
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              <div className="flex flex-col sm:flex-row gap-2">
                <MonoInput
                  value={newMute}
                  onChange={(e) => setNewMute(e.target.value)}
                  placeholder={t("account.settings.mutePlaceholder")}
                  onKeyDown={(e) => e.key === "Enter" && addMute()}
                  className="min-w-0 flex-1"
                />
                <Button variant="secondary" onClick={addMute} disabled={!newMute.trim()} className="shrink-0">
                  {t("account.action.mute")}
                </Button>
              </div>
              {muteError && <p className="font-mono text-xs text-danger">{muteError}</p>}
            </Panel>
          </section>

          {/* Offline Cache */}
          <section id="cache" className="scroll-mt-20 min-w-0">
            <Panel className="p-4 sm:p-5 space-y-4">
              <div>
                <h2 className="font-display text-base font-bold text-ink flex items-center gap-2">
                  <HardDrive className="w-4 h-4 text-primary" aria-hidden="true" />
                  {t("account.settings.cacheTitle")}
                </h2>
                <p className="font-mono text-xs text-ink-dim mt-0.5">
                  {t("account.settings.cacheHelp")}
                </p>
              </div>
              <div className="flex items-center justify-between gap-4 flex-wrap">
                <div className="flex items-center gap-6">
                  <div>
                    <div className="font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                      {t("account.settings.sizeUsed")}
                    </div>
                    <div className="font-display text-2xl font-bold text-primary mt-0.5">
                      {humanSize(cacheBytes)}
                    </div>
                  </div>
                  <div>
                    <div className="font-mono text-[10px] uppercase tracking-widest text-ink-faint">
                      {t("account.settings.buckets")}
                    </div>
                    <div className="font-display text-2xl font-bold text-ink mt-0.5">
                      {cacheCount}
                    </div>
                  </div>
                </div>
                <div className="flex gap-2">
                  <Button variant="secondary" size="sm" onClick={refreshCacheStats}>
                    {t("account.settings.refresh")}
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={() => {
                      cacheClear();
                      refreshCacheStats();
                    }}
                  >
                    {t("account.settings.clearCache")}
                  </Button>
                </div>
              </div>
            </Panel>
          </section>

          {/* Appearance: language, then color scheme */}
          <section id="appearance" className="scroll-mt-20 min-w-0">
            <Panel className="p-4 sm:p-5 space-y-4">
              <div>
                <h2 className="font-display text-base font-bold text-ink flex items-center gap-2">
                  <Sun className="w-4 h-4 text-primary" aria-hidden="true" />
                  {t("account.settings.appearanceTitle")}
                </h2>
              </div>
              <div className="space-y-2">
                <h3 className="font-mono text-xs font-semibold text-ink flex items-center gap-2">
                  <Languages className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                  {t("account.settings.languageTitle")}
                </h3>
                <p className="font-mono text-[11px] text-ink-faint">
                  {t("account.settings.languageHelp")}
                </p>
                <div
                  className="grid grid-cols-2 lg:grid-cols-5 gap-2"
                  role="radiogroup"
                  aria-label={t("account.settings.language.aria")}
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={localePref === "auto"}
                    data-testid="settings-locale-auto"
                    onClick={() => setLocalePreference("auto")}
                    className={`text-left rounded border p-3 space-y-1 transition-colors cursor-pointer ${
                      localePref === "auto"
                        ? "border-primary bg-primary-tint"
                        : "border-edge bg-panel-subtle hover:border-edge-strong"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <Languages
                        className={`w-4 h-4 ${localePref === "auto" ? "text-primary" : "text-ink-dim"}`}
                        aria-hidden="true"
                      />
                      {localePref === "auto" && (
                        <Badge tone="verified">{t("account.settings.theme.active")}</Badge>
                      )}
                    </div>
                    <div className="font-mono text-xs font-semibold text-ink">
                      {t("account.settings.language.auto", {
                        language: LOCALE_META[detectedLocale()].endonym,
                      })}
                    </div>
                    <div className="font-mono text-[11px] text-ink-faint">
                      {t("account.settings.language.autoDesc")}
                    </div>
                  </button>
                  {LOCALE_IDS.map((id) => {
                    const active = localePref === id;
                    const meta = LOCALE_META[id];
                    return (
                      <button
                        key={id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        data-testid={`settings-locale-${id}`}
                        onClick={() => setLocalePreference(id)}
                        className={`text-left rounded border p-3 space-y-1 transition-colors cursor-pointer ${
                          active
                            ? "border-primary bg-primary-tint"
                            : "border-edge bg-panel-subtle hover:border-edge-strong"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`font-mono text-[11px] ${active ? "text-primary" : "text-ink-dim"}`}
                          >
                            {meta.short}
                          </span>
                          {active && <Badge tone="verified">{t("account.settings.theme.active")}</Badge>}
                        </div>
                        <div className="font-mono text-xs font-semibold text-ink">{meta.endonym}</div>
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="space-y-2 border-t border-edge pt-4">
                <h3 className="font-mono text-xs font-semibold text-ink">{t("account.settings.theme.aria")}</h3>
                <p className="font-mono text-[11px] text-ink-faint">
                  {t("account.settings.appearanceHelp")}
                </p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3" role="radiogroup" aria-label={t("account.settings.theme.aria")}>
                {themeOptions.map((opt) => {
                  const Icon = opt.icon;
                  const active = themePref === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => setThemePref(opt.value)}
                      className={`text-left rounded border p-3.5 space-y-1.5 transition-colors cursor-pointer ${
                        active
                          ? "border-primary bg-primary-tint"
                          : "border-edge bg-panel-subtle hover:border-edge-strong"
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <Icon
                          className={`w-4 h-4 ${active ? "text-primary" : "text-ink-dim"}`}
                          aria-hidden="true"
                        />
                        {active && <Badge tone="verified">{t("account.settings.theme.active")}</Badge>}
                      </div>
                      <div className="font-mono text-xs font-semibold text-ink">{opt.label}</div>
                      <div className="font-mono text-[11px] text-ink-faint">{opt.desc}</div>
                    </button>
                  );
                })}
              </div>
            </Panel>
          </section>

          {/* Network / Privacy */}
          <section id="privacy" className="scroll-mt-20 min-w-0">
            <Panel className="p-4 sm:p-5 space-y-3">
              <div>
                <h2 className="font-display text-base font-bold text-ink flex items-center gap-2">
                  <Shield className="w-4 h-4 text-ok shrink-0" aria-hidden="true" />
                  {t("account.settings.privacyTitle")}
                </h2>
                <p className="font-mono text-xs text-ink-dim mt-0.5">
                  {t("account.settings.privacyHelp")}
                </p>
              </div>
              <div className="space-y-2 font-mono text-xs">
                <div className="flex flex-wrap sm:flex-nowrap items-start sm:items-center justify-between gap-2.5 rounded border border-edge bg-panel-subtle px-3.5 py-2.5">
                  <div className="min-w-0">
                    <div className="text-ink font-semibold">{t("account.settings.telemetryTitle")}</div>
                    <div className="text-[11px] text-ink-faint break-words">
                      {t("account.settings.telemetryHelp")}
                    </div>
                  </div>
                  <Badge tone="verified" className="shrink-0">{t("account.settings.enforced")}</Badge>
                </div>
                <label className={`flex items-start justify-between gap-4 rounded border border-edge bg-panel-subtle px-3.5 py-2.5 ${onion ? "opacity-60" : "cursor-pointer"}`}>
                  <div className="min-w-0">
                    <div className="text-ink font-semibold">{t("account.settings.strictIsolation")}</div>
                    <div className="text-[11px] text-ink-faint break-words">
                      {onion ? t("account.settings.strictIsolationOnion") : t("account.settings.strictIsolationHelp")}
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    disabled={onion}
                    checked={onion || Boolean(graphSettings.strictRelayIsolation)}
                    onChange={(e) => saveSocialGraphSettings({ strictRelayIsolation: e.target.checked })}
                    className="mt-1 accent-primary shrink-0"
                  />
                </label>
                <div className="flex flex-wrap sm:flex-nowrap items-start sm:items-center justify-between gap-2.5 rounded border border-edge bg-panel-subtle px-3.5 py-2.5">
                  <div className="min-w-0">
                    <div className="text-ink font-semibold">{t("account.settings.torTitle")}</div>
                    <div className="text-[11px] text-ink-faint break-words">
                      {t("account.settings.torBefore")} <code className="text-ink">ws://….onion</code>{" "}
                      {t("account.settings.torAfter")}
                    </div>
                  </div>
                  <Badge tone="info" className="shrink-0">{t("account.settings.socks")}</Badge>
                </div>
              </div>
            </Panel>
          </section>
        </div>
      </div>
    </main>
  );
}
