/**
 * Spaces — Decentralized Static Spaces (NIP-5A kind:35128 + Blossom).
 *
 * Mirror-first / claim-later directory for curated static HF Spaces
 * (leaderboards, eval viewers, pure-JS tools). Every Space runs on its own
 * isolated NIP-5A subdomain (`<pubkeyB36><dTag>.nsite.lol`), never same-origin
 * with nostrface.co.
 *
 * Claim UX hides Nostr crypto jargon behind "Lab ID" and "Publisher Key"
 * with a zero-friction `nf claim <org>` one-liner.
 */
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  FileCode2,
  Flame,
  Globe,
  KeyRound,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import {
  PILOT_SPACES,
  fetchLiveSpaceEvents,
  fetchUpstreamSpaceClaim,
  resolveSpaceOrgClaims,
  resolveSpacesWithClaimHandoff,
  type ParsedSpaceEvent,
  type ResolvedSpace,
} from "../lib/spaces";
import { fetchUpstreamLabClaim } from "../lib/publishers";
import { useSocialGraph } from "../lib/socialGraph";
import { toNpub } from "../lib/format";
import { Chip, CopyCommand, LoadingLine, Panel } from "../components/ui";
import { usePageTitle } from "../lib/i18n";

function shortId(hex: string): string {
  const id = toNpub(hex);
  return `${id.slice(0, 12)}…${id.slice(-6)}`;
}

export default function Spaces() {
  usePageTitle("Decentralized Static Spaces — NostrFace");
  const sg = useSocialGraph();

  const [liveEvents, setLiveEvents] = useState<ParsedSpaceEvent[]>([]);
  const [orgClaims, setOrgClaims] = useState<Record<string, Set<string>>>({});
  const [loading, setLoading] = useState(true);
  const [claimTarget, setClaimTarget] = useState<ResolvedSpace | null>(null);
  const [claimCheck, setClaimCheck] = useState<{
    checking: boolean;
    declared: string[];
    error?: string;
  }>({ checking: false, declared: [] });

  const loadAll = async () => {
    setLoading(true);
    try {
      const events = await fetchLiveSpaceEvents();
      setLiveEvents(events);
      // Only probe upstream HF READMEs for orgs/spaces that actually have a non-mirror
      // candidate kind:35128 event on relays (prevents 7x 401 console errors & direct HF
      // traffic when viewing mirrored pilot Spaces).
      const candidateClaimEvents = events.filter((e) => !e.mirror);
      if (candidateClaimEvents.length > 0) {
        const orgs = candidateClaimEvents
          .map((e) => e.hfOrg)
          .filter((o): o is string => Boolean(o));
        const spaceIds = candidateClaimEvents
          .map((e) => e.hfRepoId)
          .filter((r): r is string => Boolean(r));
        const claims = await resolveSpaceOrgClaims(orgs, spaceIds);
        setOrgClaims(claims);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const spaces = useMemo(
    () => resolveSpacesWithClaimHandoff(liveEvents, orgClaims, PILOT_SPACES, sg.trustedAuthorities),
    [liveEvents, orgClaims, sg.trustedAuthorities],
  );

  const openClaimModal = (space: ResolvedSpace) => {
    setClaimTarget(space);
    setClaimCheck({ checking: false, declared: [] });
  };

  const runLiveClaimCheck = async () => {
    if (!claimTarget?.org) return;
    setClaimCheck({ checking: true, declared: [] });
    try {
      const [orgRes, spaceKeys] = await Promise.all([
        fetchUpstreamLabClaim({ modelId: `${claimTarget.org}/README`, type: "model" }),
        claimTarget.repoId ? fetchUpstreamSpaceClaim(claimTarget.repoId) : Promise.resolve([]),
      ]);
      const declared = [...new Set([...(orgRes?.pubkeys ?? []), ...spaceKeys])];
      setClaimCheck({ checking: false, declared });
      if (declared.length > 0) {
        setOrgClaims((prev) => ({
          ...prev,
          [claimTarget.org!.toLowerCase()]: new Set(declared.map((p: string) => p.toLowerCase())),
        }));
      }
    } catch (err) {
      setClaimCheck({
        checking: false,
        declared: [],
        error: err instanceof Error ? err.message : "Could not check upstream README",
      });
    }
  };

  const verifiedCount = spaces.filter((s) => s.status === "verified_lab").length;
  const mirroredCount = spaces.filter((s) => s.status === "mirrored").length;

  return (
    <main className="mx-auto max-w-[1440px] px-4 sm:px-6 py-6 space-y-5">
      {/* Header */}
      <Panel className="p-5 sm:p-6">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div className="space-y-1.5 min-w-0">
            <div
              className="inline-flex items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-widest text-primary"
              title="NIP-5A (kind:35128): signed Nostr manifest mapping static SHA-256 Blossom files to an isolated *.nsite.lol subdomain"
            >
              <Globe className="w-4 h-4" aria-hidden="true" />
              <span>NIP-5A NAMED NSITES // KIND:35128</span>
            </div>
            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-ink">
              Decentralized Static Spaces
            </h1>
            <p className="font-mono text-xs text-ink-dim max-w-2xl">
              Curated static leaderboards, eval viewers, and pure-JS AI tools mirrored onto
              content-addressed Blossom blobs and isolated subdomains — with automatic handoff
              when the upstream lab claims its organization.
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => void loadAll()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded border border-edge bg-panel px-3 py-1.5 font-mono text-[11px] text-ink-dim hover:border-primary hover:text-primary transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
              Refresh Relays
            </button>
            <Link
              to="/archive?type=space"
              className="ow-btn-primary inline-flex items-center gap-1.5 rounded bg-primary px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-on-primary hover:bg-primary-hover ow-glow"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Mirror a Space</span>
            </Link>
            <Link
              to="/trending"
              className="ow-btn-secondary inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel-subtle px-3 py-1.5 font-mono text-[11px] font-semibold text-ink hover:border-primary hover:text-primary transition-colors"
            >
              <Flame className="w-3.5 h-3.5 text-warn" aria-hidden="true" />
              <span>Trending &amp; Fits Your Rig</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </Link>
          </div>
        </div>

        {/* Summary strip */}
        <div className="mt-4 pt-3 border-t border-edge/60 flex items-center gap-3 flex-wrap font-mono text-[11px] text-ink-dim">
          <Chip tone="primary">{spaces.length} Curated Static Space{spaces.length === 1 ? "" : "s"}</Chip>
          <Chip tone="info">{verifiedCount} Verified Lab</Chip>
          <Chip tone="warn">{mirroredCount} Mirrored</Chip>
          <span className="text-ink-faint">
            Origin isolation: every Space runs on its own <code className="text-ink">*.nsite.lol</code> subdomain, never same-origin with nostrface.co.
          </span>
        </div>
      </Panel>

      {loading && liveEvents.length === 0 && (
        <LoadingLine text="Querying relays for kind:35128 Named Nsites & verifying lab claims…" />
      )}

      {/* Space cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {spaces.map((space) => {
          const isVerified = space.status === "verified_lab";
          const isMirrored = space.status === "mirrored";
          const statusBadge = isVerified ? (
            <span className="inline-flex items-center gap-1 rounded border border-ok/40 bg-ok-tint px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-ok">
              <ShieldCheck className="w-3 h-3" aria-hidden="true" />
              Verified Lab
            </span>
          ) : isMirrored ? (
            <span className="inline-flex items-center gap-1 rounded border border-warn/40 bg-warn-tint px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-warn">
              <Sparkles className="w-3 h-3" aria-hidden="true" />
              Mirrored
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded border border-info/40 bg-info-tint px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-info">
              <Globe className="w-3 h-3" aria-hidden="true" />
              Static Pilot
            </span>
          );

          return (
            <Panel key={space.key} className="p-5 flex flex-col gap-3.5 min-w-0">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    {statusBadge}
                    <Chip>d:{space.dTag}</Chip>
                    {space.snapshotMode === "docker-readonly" ? (
                      <Chip>Read-Only Snapshot</Chip>
                    ) : (
                      <Chip>sdk:static</Chip>
                    )}
                  </div>
                  <h2 className="font-display text-xl font-bold text-ink mt-2 truncate">
                    {space.title}
                  </h2>
                  {space.repoId && (
                    <div className="font-mono text-[11px] text-ink-faint truncate">
                      source: hf:{space.repoId}
                    </div>
                  )}
                </div>
              </div>

              <p className="font-mono text-xs text-ink-dim leading-relaxed">
                {space.description}
              </p>

              {/* Key static files */}
              <div className="space-y-1.5">
                <div className="font-mono text-[10px] uppercase tracking-wider text-ink-faint flex items-center gap-1.5">
                  <FileCode2 className="w-3 h-3 text-primary" aria-hidden="true" />
                  <span>
                    {space.files.length > 0
                      ? `${space.files.length} SHA-256 Blossom files`
                      : "Target static payload"}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {space.highlightFiles.map((f) => (
                    <Chip key={f}>{f}</Chip>
                  ))}
                </div>
              </div>

              {/* Publisher metadata */}
              <div className="pt-2 border-t border-edge/60 flex items-center justify-between gap-2 flex-wrap font-mono text-[11px] text-ink-faint">
                <span>
                  {space.activeEvent
                    ? `Lab ID: ${shortId(space.activeEvent.pubkey)}`
                    : "Awaiting first kind:35128 mirror publish"}
                </span>
                {space.lastModified && (
                  <span>Updated {new Date(space.lastModified).toLocaleDateString()}</span>
                )}
              </div>

              {/* Actions */}
              <div className="flex items-center gap-2 flex-wrap pt-1 mt-auto">
                {space.nsiteUrl ? (
                  <a
                    href={space.nsiteUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ow-btn-primary inline-flex items-center gap-1.5 rounded bg-primary px-3.5 py-2 font-mono text-[11px] font-semibold uppercase tracking-wider text-on-primary hover:bg-primary-hover ow-glow"
                  >
                    <span>Launch Isolated Nsite</span>
                    <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                  </a>
                ) : space.hfUrl ? (
                  <a
                    href={space.hfUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ow-btn-primary inline-flex items-center gap-1.5 rounded bg-primary px-3.5 py-2 font-mono text-[11px] font-semibold uppercase tracking-wider text-on-primary hover:bg-primary-hover"
                  >
                    <span>Open Upstream Space</span>
                    <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                  </a>
                ) : null}

                {space.hfUrl && space.nsiteUrl && (
                  <a
                    href={space.hfUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded border border-edge bg-panel-subtle px-3 py-2 font-mono text-[11px] text-ink-dim hover:border-primary hover:text-primary transition-colors"
                  >
                    <span>Upstream HF</span>
                    <ExternalLink className="w-3 h-3" aria-hidden="true" />
                  </a>
                )}

                {!isVerified && space.org && (
                  <button
                    type="button"
                    onClick={() => openClaimModal(space)}
                    className="inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel px-3 py-2 font-mono text-[11px] font-semibold text-ink hover:border-primary hover:text-primary transition-colors cursor-pointer ml-auto"
                  >
                    <KeyRound className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                    <span>Claim as {space.org}</span>
                  </button>
                )}
              </div>
            </Panel>
          );
        })}
      </div>

      {/* Zero-jargon Claim Handoff Banner */}
      <Panel className="p-5 space-y-3">
        <div className="flex items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-widest text-primary">
          <KeyRound className="w-4 h-4" aria-hidden="true" />
          <span>ZERO-SETUP LAB CLAIM // NO WALLET EXTENSIONS REQUIRED</span>
        </div>
        <p className="font-mono text-xs text-ink-dim max-w-3xl leading-relaxed">
          Run one command with the <code className="text-ink">nf</code> CLI. It creates a local{" "}
          <strong className="text-ink">Publisher Key</strong> at{" "}
          <code className="text-ink">~/.config/nostrface/publisher.key</code> and prints the exact
          one-line verification snippet for your Hugging Face README. Once added, your lab&apos;s
          published Spaces automatically replace the community mirror with a{" "}
          <span className="text-ok font-semibold">Verified Lab</span> badge.
        </p>
        <div className="max-w-xl">
          <CopyCommand command="nf claim OpenEvals --space OpenEvals/local-llm-leaderboard" />
        </div>
      </Panel>

      {/* Claim Modal */}
      {claimTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Claim ${claimTarget.title}`}
          tabIndex={-1}
          ref={(el) => {
            if (el && !el.contains(document.activeElement)) {
              el.focus();
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              setClaimTarget(null);
            }
          }}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setClaimTarget(null);
          }}
        >
          <div className="w-full max-w-lg rounded-md border border-primary/45 bg-panel shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-edge bg-panel-subtle">
              <div className="flex items-center gap-2 font-mono text-xs font-semibold text-ink">
                <KeyRound className="w-4 h-4 text-primary" aria-hidden="true" />
                <span>Claim {claimTarget.repoId || claimTarget.title}</span>
              </div>
              <button
                type="button"
                onClick={() => setClaimTarget(null)}
                className="rounded border border-edge p-1 text-ink-faint hover:text-ink cursor-pointer"
                aria-label="Close claim dialog"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>

            <div className="p-5 space-y-4 font-mono text-xs">
              <p className="text-ink-dim leading-relaxed">
                Take over ownership of <strong className="text-ink">{claimTarget.title}</strong> in
                two steps. No browser extensions or crypto wallets needed.
              </p>

              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-ink">
                  1. Generate your local Publisher Key &amp; Lab ID
                </div>
                <CopyCommand
                  command={
                    claimTarget.repoId
                      ? `nf claim ${claimTarget.org} --space ${claimTarget.repoId}`
                      : `nf claim ${claimTarget.org}`
                  }
                />
                <p className="text-[10px] text-ink-faint">
                  Stores your Publisher Key locally at{" "}
                  <code className="text-ink">~/.config/nostrface/publisher.key</code> (chmod 600)
                  and prints your Lab ID + README verification line.
                </p>
              </div>

              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-ink">
                  2. Paste the printed verification line into your HF README.md
                </div>
                <p className="text-[11px] text-ink-dim">
                  Once your Lab ID appears in your Hugging Face organization or Space{" "}
                  <code className="text-ink">README.md</code>, any Space published with your
                  Publisher Key automatically supersedes the community mirror.
                </p>
              </div>

              <div className="pt-2 border-t border-edge/60 flex items-center justify-between gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => void runLiveClaimCheck()}
                  disabled={claimCheck.checking}
                  className="inline-flex items-center gap-1.5 rounded border border-primary/60 bg-primary-tint px-3 py-1.5 text-[11px] font-semibold text-primary hover:bg-primary hover:text-on-primary transition-colors cursor-pointer disabled:opacity-50"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  {claimCheck.checking ? "Checking HF README…" : "Check Claim Status"}
                </button>

                <Link
                  to="/cli"
                  onClick={() => setClaimTarget(null)}
                  className="text-[11px] text-ink-dim hover:text-primary transition-colors"
                >
                  Install nf CLI →
                </Link>
              </div>

              {claimCheck.declared.length > 0 && (
                <div className="rounded border border-ok/40 bg-ok-tint p-3 text-[11px] text-ok">
                  Verified Lab ID found in upstream README ({shortId(claimCheck.declared[0])}).
                  Future publishes from this Publisher Key will display the Verified Lab badge.
                </div>
              )}
              {!claimCheck.checking && claimCheck.error && (
                <div className="rounded border border-warn/40 bg-warn-tint p-3 text-[11px] text-warn">
                  {claimCheck.error}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
