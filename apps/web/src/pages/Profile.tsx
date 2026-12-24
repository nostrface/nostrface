/**
 * Publisher Profile (`/p/:id`) — Accepts npub1..., 64-hex pubkey, or a verified
 * @nostrface.co NIP-05 handle (e.g. `/p/nostrface`, `/p/indexer`, `/p/qwen`).
 * Displays kind:0 metadata, verified NIP-05 badge, nostr-social-graph distance
 * badge, known followers ("Followed by N friends"), following/follower counts,
 * 1-click WoT Follow / Mute, Lightning Zap, aggregate swarm stats, and every
 * kind:2003 archive signed by this publisher.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { nip19 } from "nostr-tools";
import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  LayoutGrid,
  Network,
  Search as SearchIcon,
  Share2,
  Table2,
  UserCheck,
  UserPlus,
  Users,
  VolumeX,
  X,
  Zap,
} from "lucide-react";
import { useXap, XapButton } from "../components/XapButton";
import {
  fetchPublisherLightning,
  useModelFeed,
  useSwarmHealth,
  type PublisherLightning,
} from "../lib/feed";
import { resolveHealth } from "../lib/health";
import {
  PAGE_SIZES,
  paginate,
  textScore,
  type FacetType,
  type Row,
} from "../lib/facets";
import {
  fetchProfileSocial,
  getSocialRelation,
  toggleLocalFollow,
  toggleLocalMute,
  useSocialGraph,
} from "../lib/socialGraph";
import { humanSize, toNpub, truncHex } from "../lib/format";
import { usePageTitle, useT } from "../lib/i18n";
import { useProfile } from "../lib/profiles";
import { coolName } from "../lib/coolName";
import { Badge, Button, LoadingLine, Panel, Segmented } from "../components/ui";
import ModelCard from "../components/ModelCard";
import ArchiveTable from "../components/ArchiveTable";
import Pager from "../components/Pager";
import PublisherBadge from "../components/PublisherBadge";
import UserAvatar from "../components/UserAvatar";
import SocialDistanceBadge, { SocialDistanceTag } from "../components/SocialDistanceBadge";

type ProfileSort = "seeded" | "newest" | "largest" | "smallest" | "name";
type ProfileView = "cards" | "table";

const PROFILE_SORTS: { value: ProfileSort; labelKey: string }[] = [
  { value: "seeded", labelKey: "account.profile.sort.seeded" },
  { value: "newest", labelKey: "account.profile.sort.newest" },
  { value: "largest", labelKey: "account.profile.sort.largest" },
  { value: "smallest", labelKey: "account.profile.sort.smallest" },
  { value: "name", labelKey: "account.profile.sort.name" },
];

type ProfileResolveError =
  | { code: "unknown"; id: string }
  | { code: "noHandle"; handle: string }
  | { code: "failed"; handle: string };

function decodeStaticPubkey(id: string): string | null {
  const clean = id.trim();
  if (/^[0-9a-f]{64}$/i.test(clean)) return clean.toLowerCase();
  if (/^npub1[0-9a-z]+$/i.test(clean)) {
    try {
      const dec = nip19.decode(clean);
      if (dec.type === "npub" && typeof dec.data === "string") {
        return dec.data.toLowerCase();
      }
    } catch {
      return null;
    }
  }
  return null;
}

export default function Profile() {
  const t = useT();
  const { id = "" } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const [pubkey, setPubkey] = useState<string | null>(() => decodeStaticPubkey(id));
  const [resolvingHandle, setResolvingHandle] = useState(false);
  const [resolveError, setResolveError] = useState<ProfileResolveError | null>(null);
  const [profile, setProfile] = useState<PublisherLightning | null>(null);
  const [copied, setCopied] = useState(false);
  const [copiedLn, setCopiedLn] = useState(false);
  const archivesRef = useRef<HTMLElement>(null);
  const sg = useSocialGraph();
  const cachedProfile = useProfile(pubkey);

  const query = searchParams.get("q") ?? "";
  const typeRaw = searchParams.get("type");
  const typeFilter: FacetType =
    typeRaw === "model" || typeRaw === "dataset" ? typeRaw : "all";
  const sortRaw = searchParams.get("sort") as ProfileSort | null;
  const sort: ProfileSort =
    sortRaw && PROFILE_SORTS.some((s) => s.value === sortRaw) ? sortRaw : "seeded";
  const view: ProfileView = searchParams.get("view") === "table" ? "table" : "cards";
  const perRaw = Number(searchParams.get("per"));
  const per = (PAGE_SIZES as readonly number[]).includes(perRaw) ? perRaw : 25;
  const pageRaw = Number(searchParams.get("page"));
  const pageParam = Number.isInteger(pageRaw) && pageRaw > 0 ? pageRaw : 1;

  const updateQuery = (patch: {
    q?: string;
    type?: FacetType;
    sort?: ProfileSort;
    view?: ProfileView;
    per?: number;
    page?: number;
  }) => {
    const next = new URLSearchParams(searchParams);
    const nextQ = patch.q !== undefined ? patch.q : query;
    const nextType = patch.type !== undefined ? patch.type : typeFilter;
    const nextSort = patch.sort !== undefined ? patch.sort : sort;
    const nextView = patch.view !== undefined ? patch.view : view;
    const nextPer = patch.per !== undefined ? patch.per : per;
    const nextPage = patch.page !== undefined ? patch.page : pageParam;

    if (nextQ.trim()) next.set("q", nextQ);
    else next.delete("q");
    if (nextType !== "all") next.set("type", nextType);
    else next.delete("type");
    if (nextSort !== "seeded") next.set("sort", nextSort);
    else next.delete("sort");
    if (nextView !== "cards") next.set("view", nextView);
    else next.delete("view");
    if (nextPer !== 25) next.set("per", String(nextPer));
    else next.delete("per");
    if (nextPage > 1) next.set("page", String(nextPage));
    else next.delete("page");

    setSearchParams(next, { replace: true });
  };

  // Resolve npub / hex / @nostrface.co NIP-05 handle
  useEffect(() => {
    const direct = decodeStaticPubkey(id);
    if (direct) {
      setPubkey(direct);
      setResolveError(null);
      setResolvingHandle(false);
      return;
    }
    const handle = id.trim().toLowerCase().replace(/@nostrface\.co$/, "");
    if (!handle || !/^[a-z0-9._-]+$/.test(handle)) {
      setPubkey(null);
      setResolveError({ code: "unknown", id });
      return;
    }
    let cancelled = false;
    setResolvingHandle(true);
    setResolveError(null);
    fetch(`/.well-known/nostr.json?name=${encodeURIComponent(handle)}`, {
      headers: { Accept: "application/json" },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { names?: Record<string, string> } | null) => {
        if (cancelled) return;
        const found = data?.names?.[handle];
        if (found && /^[0-9a-f]{64}$/i.test(found)) {
          setPubkey(found.toLowerCase());
        } else {
          setPubkey(null);
          setResolveError({ code: "noHandle", handle });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPubkey(null);
          setResolveError({ code: "failed", handle });
        }
      })
      .finally(() => {
        if (!cancelled) setResolvingHandle(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  // Fetch kind:0 profile + NIP-05 verification + live kind:3 social graph data
  useEffect(() => {
    if (!pubkey) {
      setProfile(null);
      return;
    }
    let cancelled = false;
    fetchPublisherLightning(pubkey).then((p) => {
      if (!cancelled) setProfile(p);
    });
    void fetchProfileSocial(pubkey);
    return () => {
      cancelled = true;
    };
  }, [pubkey]);

  const relation = useMemo(
    () => (pubkey ? getSocialRelation(pubkey) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pubkey, sg.version, t],
  );

  const feed = useModelFeed();
  const { models, status, hasMore, loadingOlder, loadOlder } = feed;
  const { index } = useSwarmHealth();

  const published = useMemo<Row[]>(() => {
    if (!pubkey) return [];
    const seen = new Set<string>();
    const out: Row[] = [];
    for (const m of models) {
      if (m.event.pubkey.toLowerCase() !== pubkey) continue;
      const h = m.infoHashHex.toLowerCase();
      if (seen.has(h)) continue;
      seen.add(h);
      out.push({ m, health: resolveHealth(m, index), social: relation ?? undefined });
    }
    return out;
  }, [models, index, pubkey, relation]);

  const filtered = useMemo(() => {
    const q = query.trim();
    const out = published.filter((r) => {
      if (typeFilter !== "all" && r.m.type !== typeFilter) return false;
      if (q && textScore(r.m, q) <= 0) return false;
      return true;
    });

    const byNewest = (a: Row, b: Row) => b.m.event.created_at - a.m.event.created_at;
    return out.sort((a, b) => {
      if (q) {
        const diff = textScore(b.m, q) - textScore(a.m, q);
        if (diff !== 0) return diff;
      }
      switch (sort) {
        case "newest":
          return byNewest(a, b);
        case "largest":
          return b.m.totalSize - a.m.totalSize || byNewest(a, b);
        case "smallest":
          return a.m.totalSize - b.m.totalSize || byNewest(a, b);
        case "name":
          return a.m.title.localeCompare(b.m.title) || byNewest(a, b);
        case "seeded":
        default:
          return b.health.seeders - a.health.seeders || byNewest(a, b);
      }
    });
  }, [published, query, typeFilter, sort]);

  const { slice: pageRows, pages, page } = useMemo(
    () => paginate(filtered, per, pageParam),
    [filtered, per, pageParam],
  );

  const handlePageChange = (nextPage: number) => {
    updateQuery({ page: nextPage });
    archivesRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const stats = useMemo(() => {
    let modelsCount = 0;
    let datasetsCount = 0;
    let totalBytes = 0;
    let totalSeeders = 0;
    for (const r of published) {
      if (r.m.type === "dataset") datasetsCount += 1;
      else modelsCount += 1;
      totalBytes += r.m.totalSize;
      totalSeeders += r.health.seeders;
    }
    return { modelsCount, datasetsCount, totalBytes, totalSeeders };
  }, [published]);

  const isLocalFollowed = Boolean(relation?.isLocalFollow);
  const isGraphFollowed = Boolean(relation?.isGraphFollow);
  const isFollowed = Boolean(relation?.isFollowed);
  const isMuted = Boolean(relation?.isMuted);

  const onToggleFollow = () => {
    if (!pubkey) return;
    toggleLocalFollow(pubkey);
  };

  const onToggleMute = () => {
    if (!pubkey) return;
    toggleLocalMute(pubkey);
  };

  const npub = pubkey ? toNpub(pubkey) : "";
  const xap = useXap(pubkey);
  const shareGuardianUrl = useMemo(() => {
    if (!npub) return "";
    const profileUrl = `https://nostrface.co/p/${npub}`;
    const sizeText = stats.totalBytes > 0 ? humanSize(stats.totalBytes) : "open-weight AI models";
    const totalCount = stats.modelsCount + stats.datasetsCount;
    const text =
      totalCount > 0
        ? `Keeping ${sizeText} (${totalCount.toLocaleString()} uncensorable open-weight archives) alive on @nostrface — signed on Nostr & seeded over BitTorrent.\n${profileUrl}`
        : `Supporting uncensorable open-weight AI on @nostrface — signed on Nostr & seeded over BitTorrent.\n${profileUrl}`;
    return `https://x.com/intent/tweet?text=${encodeURIComponent(text)}`;
  }, [npub, stats.totalBytes, stats.modelsCount, stats.datasetsCount]);
  const copyNpub = async () => {
    if (!npub) return;
    try {
      await navigator.clipboard.writeText(npub);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* denied */
    }
  };

  const copyLud16 = async () => {
    if (!profile?.lud16) return;
    try {
      await navigator.clipboard.writeText(profile.lud16);
      setCopiedLn(true);
      setTimeout(() => setCopiedLn(false), 1500);
    } catch {
      /* denied */
    }
  };

  const explicitTitle = profile?.displayName || profile?.name || cachedProfile?.name || null;
  const displayTitle = pubkey ? explicitTitle || coolName(pubkey) : "";
  const displayPicture = profile?.picture || cachedProfile?.picture || null;
  usePageTitle(
    displayTitle
      ? t("account.profile.docTitle", { name: displayTitle })
      : t("account.profile.docTitleFallback"),
  );
  const resolveErrorText = resolveError
    ? resolveError.code === "unknown"
      ? t("account.profile.unknownId", { id: resolveError.id })
      : resolveError.code === "noHandle"
        ? t("account.profile.noHandle", { handle: resolveError.handle })
        : t("account.profile.resolveFailed", { handle: resolveError.handle })
    : null;

  if (resolvingHandle) {
    return (
      <main className="mx-auto max-w-[1440px] px-4 sm:px-6 py-10">
        <Panel className="p-6">
          <LoadingLine text={t("account.profile.resolving", { id })} />
        </Panel>
      </main>
    );
  }

  if (!pubkey || resolveError) {
    return (
      <main className="mx-auto max-w-[1440px] px-4 sm:px-6 py-10 space-y-4">
        <Panel className="p-8 text-center font-mono text-xs text-ink-dim space-y-2">
          <p>{resolveErrorText ?? t("account.profile.invalidId")}</p>
          <p className="text-ink-faint">
            {t("account.profile.idHintBefore")} <code className="text-ink">npub1…</code>
            {t("account.profile.idHintMiddle")}{" "}
            <Link to="/p/nostrface" className="text-primary hover:underline">
              /p/nostrface
            </Link>
            {t("account.profile.idHintAfter")}
          </p>
        </Panel>
        <Link to="/discover" className="font-mono text-xs text-primary hover:underline inline-block">
          {t("account.profile.backDiscover")}
        </Link>
      </main>
    );
  }

  const safeWebsite =
    profile?.website && /^https?:\/\//i.test(profile.website) ? profile.website : null;

  return (
    <main className="mx-auto max-w-[1440px] px-4 sm:px-6 py-6 sm:py-8 space-y-6">
      {/* Publisher Header Card */}
      <Panel className="p-5 sm:p-6 space-y-5">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div className="flex items-start gap-4 min-w-0">
            <UserAvatar
              pubkey={pubkey}
              picture={displayPicture}
              name={displayTitle}
              size={56}
              className="border border-edge-strong"
            />

            <div className="space-y-1.5 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h1
                  className={`font-display text-2xl sm:text-3xl font-bold tracking-tight text-ink ${
                    explicitTitle ? "" : "italic opacity-85"
                  }`}
                >
                  {displayTitle}
                </h1>
                {relation && <SocialDistanceBadge relation={relation} size={20} />}
                {profile?.nip05Verified && profile.nip05Display && (
                  <Badge tone="verified" className="normal-case tracking-normal">
                    <Check className="w-3 h-3" aria-hidden="true" />
                    {profile.nip05Display}
                  </Badge>
                )}
                {relation && <SocialDistanceTag relation={relation} />}
              </div>

              <div className="flex items-center gap-2 flex-wrap font-mono text-xs">
                <button
                  type="button"
                  onClick={copyNpub}
                  className="inline-flex items-center gap-1.5 rounded border border-edge bg-panel-subtle px-2 py-0.5 text-ink-dim hover:border-primary hover:text-ink transition-colors cursor-pointer"
                  title={t("account.profile.copyNpubTitle", { npub })}
                >
                  <span>{truncHex(npub, 18, 8)}</span>
                  {copied ? (
                    <Check className="w-3 h-3 text-ok" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3 h-3 text-ink-faint" aria-hidden="true" />
                  )}
                </button>
                {safeWebsite && (
                  <a
                    href={safeWebsite}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-primary hover:underline"
                  >
                    {safeWebsite.replace(/^https?:\/\//, "").replace(/\/$/, "")}
                    <ExternalLink className="w-3 h-3" aria-hidden="true" />
                  </a>
                )}
                {profile?.lud16 && (
                  <button
                    type="button"
                    onClick={copyLud16}
                    className="inline-flex items-center gap-1 rounded border border-warn/40 bg-warn-tint/60 px-2 py-0.5 text-warn hover:border-warn transition-colors cursor-pointer"
                    title={t("account.profile.copyLud16Title", { address: profile.lud16 })}
                  >
                    <Zap className="w-3 h-3" aria-hidden="true" />
                    <span>{profile.lud16}</span>
                    {copiedLn ? (
                      <Check className="w-3 h-3 text-ok" aria-hidden="true" />
                    ) : (
                      <Copy className="w-3 h-3 opacity-70" aria-hidden="true" />
                    )}
                  </button>
                )}
                {!profile?.nip05Verified && (
                  <Link
                    to="/cli#verify"
                    className="inline-flex items-center gap-1 text-[11px] text-ink-faint hover:text-primary transition-colors"
                    title={t("account.profile.verifyTitle")}
                  >
                    {t("account.profile.verifyLink")}
                  </Link>
                )}
              </div>

              {profile?.about && (
                <p className="text-sm text-ink-dim leading-relaxed max-w-2xl pt-1">
                  {profile.about}
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <Button
              variant={isLocalFollowed || isGraphFollowed ? "secondary" : "primary"}
              size="sm"
              onClick={onToggleFollow}
              title={
                isGraphFollowed && !isLocalFollowed
                  ? t("account.profile.followGraphTitle")
                  : undefined
              }
            >
              {isLocalFollowed || isGraphFollowed ? (
                <UserCheck className="w-3.5 h-3.5 text-ok" aria-hidden="true" />
              ) : (
                <UserPlus className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              {isLocalFollowed
                ? t("account.action.following")
                : isGraphFollowed
                  ? t("account.action.followingNostr")
                  : t("account.action.follow")}
            </Button>
            {profile?.lud16 && (
              <a
                href={`lightning:${profile.lud16}`}
                className="inline-flex items-center gap-1.5 rounded border border-warn/50 bg-warn-tint px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-warn hover:bg-warn hover:text-on-primary transition-colors"
                title={t("account.profile.zapTitle", { address: profile.lud16 })}
              >
                <Zap className="w-3.5 h-3.5" aria-hidden="true" />
                {t("account.profile.zap")}
              </a>
            )}
            {pubkey && xap.address && (
              <XapButton
                recipientPubkey={pubkey}
                address={xap.address}
                tally={xap.tally}
                onXapped={xap.refreshTally}
                recipientLabel={displayTitle}
              />
            )}
            {shareGuardianUrl && (
              <a
                href={shareGuardianUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded border border-primary/50 bg-primary-tint/50 px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-primary hover:bg-primary hover:text-on-primary transition-colors"
                title="Share this live Guardian Card on X (auto-generates OG stats card)"
              >
                <Share2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Share Card</span>
              </a>
            )}
            <a
              href={`https://app.ros.rip/nostr/p/${npub}?chrome=0`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel-subtle px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-ink hover:border-primary hover:text-primary transition-colors"
              title={t("account.profile.notesTitle")}
            >
              {t("account.profile.notes")}
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
            </a>
            <Button variant={isMuted ? "danger" : "ghost"} size="sm" onClick={onToggleMute}>
              <VolumeX className="w-3.5 h-3.5" aria-hidden="true" />
              {isMuted ? t("account.action.muted") : t("account.action.mute")}
            </Button>
          </div>
        </div>

        {/* Overmuted warning banner */}
        {relation?.isOvermuted && (
          <div className="rounded border border-warn/50 bg-warn-tint px-3.5 py-2.5 flex items-start gap-2.5 font-mono text-xs text-warn">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              {t("account.profile.overmuted", { count: relation.mutedByFriendsCount })}
            </span>
          </div>
        )}

        {/* Nostr Social Graph Context Bar */}
        {relation && (
          <div className="rounded border border-edge bg-panel-subtle px-4 py-3 space-y-2.5 font-mono text-xs">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2 text-ink">
                <Network className="w-3.5 h-3.5 text-primary shrink-0" aria-hidden="true" />
                <span className="font-semibold">
                  {relation.distance !== null || relation.isMuted || relation.isOvermuted
                    ? relation.description : t("account.profile.nostrConnections")}
                </span>
              </div>
              <div className="flex items-center gap-4 text-[11px] text-ink-dim tabular-nums">
                <span>
                  {t("account.profile.followingCount", {
                    count: relation.followingCount.toLocaleString(),
                  })}
                </span>
                <span>
                  {t("account.profile.knownFollowers", {
                    count: relation.followerCount.toLocaleString(),
                  })}
                </span>
                {relation.mutedByFriendsCount > 0 && (
                  <span className="text-warn">
                    {t("account.profile.networkMutes", { count: relation.mutedByFriendsCount })}
                  </span>
                )}
              </div>
            </div>

            {relation.followedByFriendsCount > 0 && (
              <div className="flex items-center gap-1.5 flex-wrap text-[11px] pt-1 border-t border-edge/70">
                <span className="inline-flex items-center gap-1 text-ink-faint mr-1">
                  <Users className="w-3 h-3" aria-hidden="true" />
                  {t("account.profile.followedBy")}
                </span>
                {relation.followedByFriends.slice(0, 8).map((friendPk) => (
                  <PublisherBadge
                    key={friendPk}
                    pubkey={friendPk}
                    relation={getSocialRelation(friendPk)}
                    compact
                  />
                ))}
                {relation.followedByFriendsCount > 8 && (
                  <span className="text-ink-faint">
                    {t("account.profile.more", {
                      count: (relation.followedByFriendsCount - 8).toLocaleString(),
                    })}
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        {/* Publisher Stats Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-4 border-t border-edge font-mono">
          <div className="rounded border border-edge bg-panel-subtle p-3">
            <div className="text-[10px] uppercase tracking-widest text-ink-faint">{t("account.profile.stat.models")}</div>
            <div className="font-display text-xl font-bold text-ink mt-0.5 tabular-nums">
              {stats.modelsCount}
            </div>
          </div>
          <div className="rounded border border-edge bg-panel-subtle p-3">
            <div className="text-[10px] uppercase tracking-widest text-ink-faint">{t("account.profile.stat.datasets")}</div>
            <div className="font-display text-xl font-bold text-info mt-0.5 tabular-nums">
              {stats.datasetsCount}
            </div>
          </div>
          <div className="rounded border border-edge bg-panel-subtle p-3">
            <div className="text-[10px] uppercase tracking-widest text-ink-faint">{t("account.profile.stat.indexed")}</div>
            <div className="font-display text-xl font-bold text-primary mt-0.5 tabular-nums">
              {humanSize(stats.totalBytes)}
            </div>
          </div>
          <div className="rounded border border-edge bg-panel-subtle p-3">
            <div className="text-[10px] uppercase tracking-widest text-ink-faint">{t("account.profile.stat.seeders")}</div>
            <div className="font-display text-xl font-bold text-ok mt-0.5 tabular-nums">
              {stats.totalSeeders.toLocaleString()}
            </div>
          </div>
        </div>
      </Panel>

      {/* Published Archives */}
      <section ref={archivesRef} className="space-y-4 scroll-mt-16">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-baseline gap-2.5 flex-wrap">
            <h2 className="font-display text-xl font-bold text-ink">
              {t("account.profile.signedArchives", { count: published.length.toLocaleString() })}
            </h2>
            {(query.trim() || typeFilter !== "all") && (
              <span className="font-mono text-xs text-primary tabular-nums">
                {t("account.profile.matching", { count: filtered.length.toLocaleString() })}
              </span>
            )}
          </div>
          <Link to="/discover" className="font-mono text-xs text-primary hover:underline">
            {t("account.profile.explore")}
          </Link>
        </div>

        {/* Search, Type Filter, Sort & View Controls */}
        {published.length > 0 && (
          <Panel className="p-3 sm:p-3.5 space-y-3">
            <div className="flex flex-col sm:flex-row gap-2.5">
              <div className="relative flex-1 min-w-0">
                <SearchIcon
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-ink-faint"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => updateQuery({ q: e.target.value, page: 1 })}
                  placeholder={t("account.profile.filterPlaceholder", {
                    count: published.length.toLocaleString(),
                  })}
                  aria-label={t("account.profile.filterAria")}
                  className="w-full rounded border border-edge-strong bg-panel-subtle pl-8 pr-8 py-1.5 font-mono text-xs text-ink placeholder:text-ink-faint focus:outline-none focus:border-primary"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => updateQuery({ q: "", page: 1 })}
                    aria-label={t("account.profile.clearFilter")}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-ink-faint hover:text-ink cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <Segmented<FacetType>
                  value={typeFilter}
                  onChange={(next) => updateQuery({ type: next, page: 1 })}
                  options={[
                    { value: "all", label: t("account.profile.typeAll", { count: published.length }) },
                    { value: "model", label: t("account.profile.typeModels", { count: stats.modelsCount }) },
                    { value: "dataset", label: t("account.profile.typeDatasets", { count: stats.datasetsCount }) },
                  ]}
                />

                <label className="inline-flex items-center gap-1.5 font-mono text-[11px] text-ink-faint">
                  <span className="sr-only">{t("account.profile.sortAria")}</span>
                  <select
                    value={sort}
                    onChange={(e) => updateQuery({ sort: e.target.value as ProfileSort, page: 1 })}
                    className="ow-select bg-panel-subtle"
                  >
                    {PROFILE_SORTS.map((s) => (
                      <option key={s.value} value={s.value}>
                        {t(s.labelKey)}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="inline-flex rounded border border-edge-strong bg-panel-subtle p-0.5">
                  <button
                    type="button"
                    onClick={() => updateQuery({ view: "cards" })}
                    aria-pressed={view === "cards"}
                    title={t("account.profile.viewCardsTitle")}
                    className={`inline-flex items-center gap-1 rounded px-2 py-1 font-mono text-[11px] font-semibold transition-colors cursor-pointer ${
                      view === "cards"
                        ? "bg-primary text-on-primary"
                        : "text-ink-dim hover:text-ink"
                    }`}
                  >
                    <LayoutGrid className="w-3 h-3" aria-hidden="true" />
                    {t("account.profile.cards")}
                  </button>
                  <button
                    type="button"
                    onClick={() => updateQuery({ view: "table" })}
                    aria-pressed={view === "table"}
                    title={t("account.profile.viewTableTitle")}
                    className={`inline-flex items-center gap-1 rounded px-2 py-1 font-mono text-[11px] font-semibold transition-colors cursor-pointer ${
                      view === "table"
                        ? "bg-primary text-on-primary"
                        : "text-ink-dim hover:text-ink"
                    }`}
                  >
                    <Table2 className="w-3 h-3" aria-hidden="true" />
                    {t("account.profile.table")}
                  </button>
                </div>
              </div>
            </div>
          </Panel>
        )}

        {status === "connecting" && published.length === 0 ? (
          <Panel className="p-6">
            <LoadingLine text={t("account.profile.loading")} />
          </Panel>
        ) : published.length === 0 ? (
          <Panel className="p-8 text-center font-mono text-xs text-ink-dim">
            {t("account.profile.empty")}
          </Panel>
        ) : filtered.length === 0 ? (
          <Panel className="p-8 text-center font-mono text-xs text-ink-dim space-y-3">
            <p>{t("account.profile.noMatch")}</p>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => updateQuery({ q: "", type: "all", page: 1 })}
            >
              {t("account.profile.resetFilters")}
            </Button>
          </Panel>
        ) : (
          <>
            {view === "table" ? (
              <ArchiveTable
                rows={pageRows}
                follows={isFollowed && pubkey ? new Set([pubkey]) : undefined}
                getRelation={relation ? () => relation : undefined}
                label={t("account.profile.tableLabel", { name: displayTitle })}
              />
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                {pageRows.map(({ m, health }) => (
                  <ModelCard
                    key={m.event.id}
                    m={m}
                    health={health}
                    followed={isFollowed}
                    relation={relation}
                  />
                ))}
              </div>
            )}

            <Pager
              page={page}
              pages={pages}
              per={per}
              total={filtered.length}
              hasMore={hasMore}
              loadingOlder={loadingOlder}
              onPage={handlePageChange}
              onPer={(nextPer) => updateQuery({ per: nextPer, page: 1 })}
              onLoadOlder={loadOlder}
            />
          </>
        )}
      </section>

      {/* Lab / Publisher NIP-05 Verification Note */}
      <Panel className="p-4 bg-panel-subtle flex items-center justify-between gap-3 flex-wrap font-mono text-xs text-ink-dim">
        <span>
          {t("account.profile.verifyFootBefore")}{" "}
          <code className="text-primary">yourlab@nostrface.co</code>{" "}
          {t("account.profile.verifyFootAfter")}
        </span>
        <a
          href="https://github.com/nostrface/nostrface"
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary font-semibold hover:underline shrink-0"
        >
          {t("account.profile.verifyGithub")}
        </a>
      </Panel>
    </main>
  );
}
