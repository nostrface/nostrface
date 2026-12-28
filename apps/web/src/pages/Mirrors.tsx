/**
 * Mirrors (`/mirrors`) — Multi-plane access directory: Web Mirrors (.co, .cx,
 * Codeberg Pages, Tor .onion v3, Nsite/Blossom), Nostr Relays, Code Mirrors,
 * and zero-website escape hatches (nf CLI + Bitcoin OP_RETURN genesis anchor).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  Activity,
  Anchor,
  Check,
  Code2,
  Copy,
  ExternalLink,
  FileJson,
  Globe,
  Radio,
  RefreshCw,
  Shield,
  Terminal,
} from "lucide-react";
import { Badge, Button, Chip, CopyCommand, Panel } from "../components/ui";
import {
  CLEARNET_DEFAULT_RELAYS,
  CODEBERG_PAGES_URL,
  CX_DEFAULT_RELAYS,
  CX_HOSTNAME,
  CX_URL,
  NSITE_NPUB,
  NSITE_URL,
  ONION_HOSTNAME,
  ONION_RELAY2_URL,
  ONION_RELAY_URL,
  ONION_URL,
  isOnionOrigin,
} from "../lib/store";
import { usePageTitle } from "../lib/i18n";

const PRIMARY_CO_HOSTNAME = "nostrface.co";
const PRIMARY_CO_URL = `https://${PRIMARY_CO_HOSTNAME}`;
const CODEBERG_PAGES_HOSTNAME = "nostrface.codeberg.page";
const NSYTE_CMD = `npx nsyte run ${NSITE_NPUB}`;
const INSTALL_CMD = "curl -fsSL https://nostrface.co/install.sh | sh";

interface WebMirrorSpec {
  id: string;
  name: string;
  plane: string;
  jurisdiction: string;
  url: string;
  displayUrl: string;
  network: "https" | "tor" | "nsite";
  badgeText: string;
  badgeTone: "verified" | "wot" | "info" | "claimed";
  description: string;
  extraCommand?: string;
  extraCommandLabel?: string;
  matchesHost: (host: string) => boolean;
}

const WEB_MIRRORS: WebMirrorSpec[] = [
  {
    id: "primary-co",
    name: "NostrFace Primary (.co)",
    plane: "Cloudflare Edge",
    jurisdiction: "Global Anycast · Canonical Index",
    url: PRIMARY_CO_URL,
    displayUrl: PRIMARY_CO_URL,
    network: "https",
    badgeText: "Primary",
    badgeTone: "verified",
    description:
      "Fastest global delivery with edge-cached catalog snapshots, OG previews, and canonical search indexing.",
    matchesHost: (h) => h === PRIMARY_CO_HOSTNAME || h === `www.${PRIMARY_CO_HOSTNAME}`,
  },
  {
    id: "fallback-cx",
    name: "NostrFace Fallback (.cx)",
    plane: "Direct EU Origin · Zero Cloudflare",
    jurisdiction: "London UK · Njalla DNS · Nginx",
    url: CX_URL,
    displayUrl: CX_URL,
    network: "https",
    badgeText: "Zero CDN",
    badgeTone: "wot",
    description:
      "Independent non-US domain served directly from our EU origin with local stats and catalog cache — zero Cloudflare in the path.",
    matchesHost: (h) => h === CX_HOSTNAME || h === `www.${CX_HOSTNAME}`,
  },
  {
    id: "codeberg-pages",
    name: "Codeberg Pages",
    plane: "Static SPA Mirror",
    jurisdiction: "Germany · Codeberg e.V. (Non-Profit)",
    url: CODEBERG_PAGES_URL,
    displayUrl: CODEBERG_PAGES_URL,
    network: "https",
    badgeText: "EU Non-Profit",
    badgeTone: "info",
    description:
      "Static frontend hosted by a German non-profit Forgejo cooperative on separate DNS and hosting infrastructure.",
    matchesHost: (h) => h === CODEBERG_PAGES_HOSTNAME,
  },
  {
    id: "tor-onion",
    name: "Tor Hidden Service (.onion v3)",
    plane: "Tor Network · Zero DNS",
    jurisdiction: "End-to-End Encrypted · Onion-Location",
    url: ONION_URL,
    displayUrl: ONION_URL,
    network: "tor",
    badgeText: "Tor v3",
    badgeTone: "claimed",
    description:
      "Anonymous zero-DNS mirror. Automatically switches to .onion relays and blocks all clearnet fetches. Tor Browser auto-detects via Onion-Location.",
    matchesHost: (h) => h === ONION_HOSTNAME || h.endsWith(".onion"),
  },
  {
    id: "nsite-blossom",
    name: "Nsite (Nostr + Blossom)",
    plane: "Content-Addressed Static Bundle",
    jurisdiction: "Decentralized · Signed by NostrFace npub",
    url: NSITE_URL,
    displayUrl: NSITE_URL.replace(/\/$/, ""),
    network: "nsite",
    badgeText: "Zero DNS",
    badgeTone: "info",
    description:
      "Every frontend asset is SHA-256-addressed on Blossom servers and indexed by a signed kind:34128 Nostr manifest. Open via a public gateway or serve locally with nsyte.",
    extraCommand: NSYTE_CMD,
    extraCommandLabel: "Serve locally without any gateway",
    matchesHost: (h) => h.includes("nsite") || h.includes(NSITE_NPUB),
  },
];

interface RelayGroupSpec {
  id: string;
  label: string;
  note: string;
  torOnly?: boolean;
  urls: readonly string[];
}

const RELAY_GROUPS: RelayGroupSpec[] = [
  {
    id: "primary-co",
    label: "Primary Clearnet Relays (.co)",
    note: "3× geographically distributed Rust relays (EU · US · DE)",
    urls: CLEARNET_DEFAULT_RELAYS,
  },
  {
    id: "fallback-cx",
    label: "Fallback Clearnet Relays (.cx · Direct DNS)",
    note: "Independent Njalla DNS aliases pointing directly to the same 3-node mesh",
    urls: CX_DEFAULT_RELAYS,
  },
  {
    id: "tor-onion",
    label: "Tor Hidden Service Relays (.onion v3)",
    note: "Reachable via Tor Browser or local SOCKS5 proxy (--proxy socks5h://127.0.0.1:9050)",
    torOnly: true,
    urls: [ONION_RELAY_URL, ONION_RELAY2_URL],
  },
];

interface CodeRepoSpec {
  name: string;
  summary: string;
  codeberg: string;
  github: string;
}

const CODE_REPOS: CodeRepoSpec[] = [
  {
    name: "nostrface",
    summary: "Web frontend, core NIP-35/OAP TypeScript SDK, Node CLI, archiver scripts, and worker",
    codeberg: "https://codeberg.org/nostrface/nostrface",
    github: "https://github.com/nostrface/nostrface",
  },
  {
    name: "nf-rs",
    summary: "Native Rust CLI (nf) and high-throughput SQLite Nostr relay (nf-relay)",
    codeberg: "https://codeberg.org/nostrface/nf-rs",
    github: "https://github.com/nostrface/nf-rs",
  },
  {
    name: "nf-go",
    summary: "Native Go CLI & BitTorrent swarm client with independent implementation",
    codeberg: "https://codeberg.org/nostrface/nf-go",
    github: "https://github.com/nostrface/nf-go",
  },
];

type ProbeResult =
  | { state: "idle" }
  | { state: "probing" }
  | { state: "online"; ms: number }
  | { state: "offline" };

function probeRelay(url: string, timeoutMs = 4000): Promise<{ online: boolean; ms: number }> {
  return new Promise((resolve) => {
    const start = performance.now();
    let settled = false;
    let ws: WebSocket | null = null;

    const done = (online: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      try {
        ws?.close();
      } catch {
        /* ignore */
      }
      resolve({ online, ms: Math.max(1, Math.round(performance.now() - start)) });
    };

    const timer = window.setTimeout(() => done(false), timeoutMs);
    try {
      ws = new WebSocket(url);
      ws.onopen = () => done(true);
      ws.onerror = () => done(false);
      ws.onclose = () => done(false);
    } catch {
      done(false);
    }
  });
}

function getCurrentHost(): string {
  if (typeof window === "undefined") return PRIMARY_CO_HOSTNAME;
  return window.location.hostname.toLowerCase();
}

export default function Mirrors() {
  usePageTitle("Mirrors & Fallback Endpoints — NostrFace");

  const onionMode = isOnionOrigin();
  const currentHost = getCurrentHost();
  const activeMirror = WEB_MIRRORS.find((m) => m.matchesHost(currentHost)) ?? null;

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const [probeMap, setProbeMap] = useState<Record<string, ProbeResult>>({});
  const [probingAll, setProbingAll] = useState(false);

  const mountedRef = useRef(true);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const copyValue = useCallback(async (id: string, value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      if (!mountedRef.current) return;
      setCopiedId(id);
      setLiveAnnouncement(`Copied ${label} to clipboard.`);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) setCopiedId(null);
      }, 1600);
    } catch {
      if (!mountedRef.current) return;
      setLiveAnnouncement(`Could not copy ${label}. Copy it manually.`);
    }
  }, []);

  const runRelayProbe = useCallback(async () => {
    if (onionMode || probingAll) return;
    const targets = [...CLEARNET_DEFAULT_RELAYS, ...CX_DEFAULT_RELAYS];
    setProbingAll(true);
    setProbeMap(() => {
      const next: Record<string, ProbeResult> = {};
      for (const u of targets) next[u] = { state: "probing" };
      return next;
    });

    const results = await Promise.all(
      targets.map(async (url) => {
        const res = await probeRelay(url);
        if (mountedRef.current) {
          setProbeMap((prev) => ({
            ...prev,
            [url]: res.online ? { state: "online", ms: res.ms } : { state: "offline" },
          }));
        }
        return res.online;
      }),
    );

    if (!mountedRef.current) return;
    const onlineCount = results.filter(Boolean).length;
    setProbingAll(false);
    setLiveAnnouncement(`${onlineCount} of ${targets.length} clearnet relays reachable.`);
  }, [onionMode, probingAll]);

  return (
    <main className="mx-auto max-w-[1040px] px-4 sm:px-6 py-10 space-y-8">
      {/* Centralized polite live region for clipboard & relay probe announcements */}
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </span>

      {/* Header */}
      <header className="space-y-2.5">
        <div className="font-mono text-[11px] font-semibold uppercase tracking-widest text-primary">
          Infrastructure · Censorship Resistance
        </div>
        <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-ink">
          Mirrors &amp; Fallback Endpoints
        </h1>
        <p className="text-sm sm:text-base text-ink-dim max-w-2xl leading-relaxed">
          Every web mirror, Nostr relay, code forge, and zero-website escape hatch for NostrFace.
          Bookmark a backup plane or run locally — every entry point talks to the same signed Nostr
          catalog and BitTorrent swarms.
        </p>
      </header>

      {/* Active Mirror Banner */}
      <Panel className="p-4 sm:p-5 border-ok/40 bg-ok-tint/25 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap font-mono text-xs font-semibold uppercase tracking-wider text-ok">
            <Shield className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>Currently Browsing</span>
            <Badge tone="verified">{activeMirror ? activeMirror.plane : "Self-Hosted / Local"}</Badge>
          </div>
          <p className="font-mono text-xs text-ink break-all">
            {currentHost}
            {onionMode && " · Tor isolation active (zero clearnet requests)"}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          <a
            href="/api/mirrors.json"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel px-3 py-1.5 min-h-[32px] font-mono text-[11px] font-semibold uppercase tracking-wider text-ink hover:border-primary hover:text-primary transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <FileJson className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
            <span>mirrors.json</span>
          </a>
        </div>
      </Panel>

      {/* Section 1: Web Mirrors */}
      <section aria-labelledby="web-mirrors-heading" className="space-y-4">
        <div className="flex items-baseline justify-between gap-3 flex-wrap">
          <h2
            id="web-mirrors-heading"
            className="flex items-center gap-2 font-display text-xl font-bold text-ink"
          >
            <Globe className="w-5 h-5 text-primary" aria-hidden="true" />
            <span>Web Mirrors</span>
          </h2>
          <span className="font-mono text-[11px] text-ink-faint uppercase tracking-wider">
            5 Independent Planes
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {WEB_MIRRORS.map((mirror) => {
            const isCurrent = mirror.matchesHost(currentHost);
            const isCopied = copiedId === `mirror:${mirror.id}`;
            const spanFull = mirror.id === "nsite-blossom";

            return (
              <article
                key={mirror.id}
                className={`rounded border bg-panel p-5 flex flex-col justify-between gap-4 transition-colors ${
                  isCurrent ? "border-primary/70 ring-1 ring-primary/25" : "border-edge"
                } ${spanFull ? "md:col-span-2" : ""}`}
              >
                <div className="space-y-3">
                  <header className="flex items-start justify-between gap-2">
                    <div className="space-y-1 min-w-0">
                      <h3 className="font-display text-base font-bold text-ink leading-snug">
                        {mirror.name}
                      </h3>
                      <p className="font-mono text-[11px] text-ink-faint">
                        {mirror.jurisdiction}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
                      {isCurrent && <Badge tone="verified">Active Here</Badge>}
                      <Badge tone={mirror.badgeTone}>{mirror.badgeText}</Badge>
                    </div>
                  </header>

                  <p className="text-xs sm:text-sm text-ink-dim leading-relaxed">
                    {mirror.description}
                  </p>

                  <div className="rounded border border-edge bg-panel-subtle px-2.5 py-1.5 font-mono text-[11px] text-ink break-all">
                    {mirror.displayUrl}
                  </div>

                  {mirror.extraCommand && (
                    <div className="space-y-1.5 pt-1">
                      <p className="font-mono text-[10px] uppercase tracking-wider text-ink-faint">
                        {mirror.extraCommandLabel}
                      </p>
                      <CopyCommand command={mirror.extraCommand} compact />
                    </div>
                  )}
                </div>

                <footer className="flex items-center gap-2 pt-2 border-t border-edge flex-wrap">
                  {!isCurrent && (
                    <a
                      href={mirror.url}
                      target={mirror.network === "tor" ? undefined : "_blank"}
                      rel="noopener noreferrer"
                      aria-label={`Open ${mirror.name}`}
                      className="inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel-subtle px-3 py-1.5 min-h-[32px] font-mono text-[11px] font-semibold uppercase tracking-wider text-ink hover:border-primary hover:text-primary transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    >
                      <span>{mirror.network === "tor" ? "Open in Tor" : "Open"}</span>
                      <ExternalLink className="w-3 h-3" aria-hidden="true" />
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => void copyValue(`mirror:${mirror.id}`, mirror.url, mirror.name)}
                    aria-label={`Copy URL for ${mirror.name}`}
                    className="inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel-subtle px-3 py-1.5 min-h-[32px] font-mono text-[11px] font-semibold uppercase tracking-wider text-ink-dim hover:border-primary hover:text-primary transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    {isCopied ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-ok" aria-hidden="true" />
                        <span className="text-ok">Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Copy URL</span>
                      </>
                    )}
                  </button>
                </footer>
              </article>
            );
          })}
        </div>
      </section>

      {/* Section 2: Nostr Relays */}
      <section aria-labelledby="nostr-relays-heading" className="space-y-4">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="space-y-0.5">
            <h2
              id="nostr-relays-heading"
              className="flex items-center gap-2 font-display text-xl font-bold text-ink"
            >
              <Radio className="w-5 h-5 text-primary" aria-hidden="true" />
              <span>Nostr Relays</span>
            </h2>
            <p className="font-mono text-[11px] text-ink-faint">
              8 endpoints across .co, .cx (Njalla direct DNS), and Tor v3 .onion
            </p>
          </div>

          {onionMode ? (
            <Chip tone="warn">Tor mode · clearnet probes disabled</Chip>
          ) : (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void runRelayProbe()}
              disabled={probingAll}
              className="min-h-[32px]"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${probingAll ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              <span>{probingAll ? "Testing Relays…" : "Test Clearnet Relays"}</span>
            </Button>
          )}
        </div>

        <Panel className="divide-y divide-edge">
          {RELAY_GROUPS.map((group) => (
            <div key={group.id} className="p-4 sm:p-5 space-y-3">
              <div className="flex items-baseline justify-between gap-2 flex-wrap">
                <h3 className="font-mono text-xs font-semibold uppercase tracking-wider text-ink">
                  {group.label}
                </h3>
                <span className="font-mono text-[11px] text-ink-faint">{group.note}</span>
              </div>

              <ul role="list" className="space-y-2">
                {group.urls.map((url) => {
                  const probe = probeMap[url] ?? { state: "idle" };
                  const isCopied = copiedId === `relay:${url}`;

                  return (
                    <li
                      key={url}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded border border-edge bg-panel-subtle px-3 py-2"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          aria-hidden="true"
                          className={`inline-block w-2 h-2 rounded-full shrink-0 ${
                            group.torOnly
                              ? "bg-warn"
                              : probe.state === "online"
                                ? "bg-ok"
                                : probe.state === "offline"
                                  ? "bg-danger"
                                  : probe.state === "probing"
                                    ? "bg-primary animate-pulse"
                                    : "bg-ink-faint/50"
                          }`}
                        />
                        <code className="font-mono text-xs text-ink break-all">{url}</code>
                      </div>

                      <div className="flex items-center gap-2.5 shrink-0 justify-end">
                        {group.torOnly ? (
                          <span className="font-mono text-[10px] uppercase tracking-wider text-ink-faint">
                            Tor only
                          </span>
                        ) : probe.state === "online" ? (
                          <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold tabular-nums text-ok">
                            <Activity className="w-3 h-3" aria-hidden="true" />
                            <span>{probe.ms}ms</span>
                          </span>
                        ) : probe.state === "offline" ? (
                          <span className="font-mono text-[11px] font-semibold text-danger">
                            unreachable
                          </span>
                        ) : probe.state === "probing" ? (
                          <span className="font-mono text-[11px] text-ink-faint">checking…</span>
                        ) : null}

                        <button
                          type="button"
                          onClick={() => void copyValue(`relay:${url}`, url, url)}
                          aria-label={`Copy relay URL ${url}`}
                          className="inline-flex items-center gap-1 rounded border border-edge-strong bg-panel px-2.5 py-1 min-h-[28px] font-mono text-[10px] font-semibold uppercase tracking-wider text-ink-dim hover:border-primary hover:text-primary transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                        >
                          {isCopied ? (
                            <>
                              <Check className="w-3 h-3 text-ok" aria-hidden="true" />
                              <span className="text-ok">Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" aria-hidden="true" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}

          <div className="px-4 sm:px-5 py-3 bg-panel-subtle/50 flex items-center justify-between gap-2 flex-wrap font-mono text-[11px] text-ink-dim">
            <span>Want to pin custom relays or switch your active browser pool?</span>
            <Link to="/settings" className="text-primary font-semibold hover:underline">
              Open Relay Settings →
            </Link>
          </div>
        </Panel>
      </section>

      {/* Section 3: Source Code Mirrors */}
      <section aria-labelledby="code-mirrors-heading" className="space-y-4">
        <div className="flex items-baseline justify-between gap-3 flex-wrap">
          <h2
            id="code-mirrors-heading"
            className="flex items-center gap-2 font-display text-xl font-bold text-ink"
          >
            <Code2 className="w-5 h-5 text-primary" aria-hidden="true" />
            <span>Source Code Mirrors</span>
          </h2>
          <span className="font-mono text-[11px] text-ink-faint uppercase tracking-wider">
            Auto-Synced on Every Push
          </span>
        </div>

        <ul role="list" className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {CODE_REPOS.map((repo) => (
            <li key={repo.name}>
              <article className="h-full rounded border border-edge bg-panel p-4 flex flex-col justify-between gap-4">
                <div className="space-y-1.5">
                  <h3 className="font-mono text-sm font-bold text-ink">
                    nostrface/{repo.name}
                  </h3>
                  <p className="text-xs text-ink-dim leading-relaxed">{repo.summary}</p>
                </div>

                <footer className="flex items-center gap-2 pt-2 border-t border-edge flex-wrap">
                  <a
                    href={repo.codeberg}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Open ${repo.name} on Codeberg`}
                    className="inline-flex items-center gap-1 rounded border border-primary/40 bg-primary-tint/50 px-2.5 py-1 min-h-[28px] font-mono text-[11px] font-semibold text-primary hover:border-primary transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    <span>Codeberg</span>
                    <ExternalLink className="w-3 h-3" aria-hidden="true" />
                  </a>
                  <a
                    href={repo.github}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Open ${repo.name} on GitHub`}
                    className="inline-flex items-center gap-1 rounded border border-edge-strong bg-panel-subtle px-2.5 py-1 min-h-[28px] font-mono text-[11px] font-semibold text-ink-dim hover:border-primary hover:text-primary transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    <span>GitHub</span>
                    <ExternalLink className="w-3 h-3" aria-hidden="true" />
                  </a>
                </footer>
              </article>
            </li>
          ))}
        </ul>
      </section>

      {/* Section 4: Zero-Website Escape Hatches */}
      <section aria-labelledby="escape-hatches-heading" className="space-y-4">
        <h2
          id="escape-hatches-heading"
          className="flex items-center gap-2 font-display text-xl font-bold text-ink"
        >
          <Terminal className="w-5 h-5 text-primary" aria-hidden="true" />
          <span>Zero-Website Escape Hatches</span>
        </h2>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Panel className="p-5 space-y-3">
            <h3 className="font-display text-base font-bold text-ink">
              Run Locally with the <code className="font-mono text-primary">nf</code> CLI
            </h3>
            <p className="text-xs sm:text-sm text-ink-dim leading-relaxed">
              Skip every website completely. Install the standalone Rust or Go binary and launch a
              local web UI or pull models straight from Nostr relays and BitTorrent DHT.
            </p>
            <div className="space-y-2">
              <CopyCommand command={INSTALL_CMD} compact />
              <CopyCommand command="nf ui" compact />
            </div>
            <div className="pt-1">
              <Link
                to="/cli"
                className="font-mono text-xs font-semibold text-primary hover:underline"
              >
                Full CLI &amp; Local Relay Docs →
              </Link>
            </div>
          </Panel>

          <Panel className="p-5 flex flex-col justify-between gap-4">
            <div className="space-y-3">
              <h3 className="flex items-center gap-1.5 font-display text-base font-bold text-ink">
                <Anchor className="w-4 h-4 text-primary" aria-hidden="true" />
                <span>Bitcoin Genesis Anchor &amp; Machine Manifest</span>
              </h3>
              <p className="text-xs sm:text-sm text-ink-dim leading-relaxed">
                Even if every domain and relay vanishes simultaneously, the catalog snapshot hash
                is anchored on Bitcoin via <code className="font-mono text-xs text-ink">OP_RETURN</code>{" "}
                and recoverable directly over BitTorrent DHT.
              </p>

              <div className="space-y-1.5">
                <p className="font-mono text-[10px] uppercase tracking-wider text-ink-faint">
                  Official NostrFace Signing Key (npub)
                </p>
                <div className="flex items-center gap-2 rounded border border-edge bg-panel-subtle px-2.5 py-1.5">
                  <code className="font-mono text-[11px] text-ink break-all flex-1">
                    {NSITE_NPUB}
                  </code>
                  <button
                    type="button"
                    onClick={() => void copyValue("npub", NSITE_NPUB, "NostrFace npub")}
                    aria-label="Copy NostrFace official npub"
                    className="inline-flex items-center gap-1 rounded px-2 py-1 min-h-[28px] font-mono text-[10px] font-semibold uppercase tracking-wider text-ink-dim hover:text-primary hover:bg-panel-elevated transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    {copiedId === "npub" ? (
                      <Check className="w-3.5 h-3.5 text-ok" aria-hidden="true" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    <span>{copiedId === "npub" ? "Copied" : "Copy"}</span>
                  </button>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-4 pt-2 border-t border-edge flex-wrap font-mono text-xs">
              <Link to="/persistence" className="text-primary font-semibold hover:underline">
                Persistence &amp; OP_RETURN →
              </Link>
              <a
                href="/api/v1/mirrors"
                target="_blank"
                rel="noopener noreferrer"
                className="text-ink-dim hover:text-primary hover:underline"
              >
                /api/v1/mirrors
              </a>
            </div>
          </Panel>
        </div>
      </section>
    </main>
  );
}
