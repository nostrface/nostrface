/**
 * PublicChatWidget — Sovereign NIP-28 (`kind: 42`) Nostr public chatroom widget.
 *
 * Features:
 * - Connects strictly to the user's configured relays (`loadRelays()`) with full
 *   Tor `.onion` isolation and automatic reconnect on relay/network changes.
 * - Built-in rooms (`#general`, `#models`, `#swarm`) + automatic contextual room
 *   whenever viewing a model or dataset card.
 * - Switchable identity: toggle anytime between Primary identity (NIP-07 `window.nostr`
 *   or primary local key) and an isolated Anonymous burner `npub` (with 1-click
 *   `New npub` rotation) that never touches NIP-07 or overwrites `openweights:nsec`.
 * - Inline `kind: 0` display handle editor, NIP-28 reply threading, Web-of-Trust
 *   distance badges, one-click local mute, and XSS-safe rich token rendering.
 * - Hides the floating bottom-right pill on full-bleed 3D HUD routes (`isFullBleed`)
 *   so 3D controls never collide, while staying accessible via TopNavBar or `Alt+C`.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { Link, useLocation } from "react-router-dom";
import {
  Check,
  ChevronDown,
  CornerDownRight,
  EyeOff,
  Hash,
  MessageSquare,
  Pencil,
  RefreshCw,
  Reply,
  Send,
  UserCheck,
  VolumeX,
  X,
} from "lucide-react";
import type { Event, EventTemplate } from "nostr-tools";
import {
  RelayPool,
  finalizeWithLocalKey,
  isNip07Available,
  loadOrCreateLocalKey,
  signWithNip07,
  type RelaySubscription,
} from "@nostrface/core";
import { MUTES_CHANGED_EVENT, RELAYS_CHANGED_EVENT, loadRelays } from "../lib/store";
import {
  getSocialRelation,
  shouldHideAuthor,
  toggleLocalMute,
  useSocialGraph,
} from "../lib/socialGraph";
import { observeProfileEvent, rememberProfile, useProfile } from "../lib/profiles";
import { coolName } from "../lib/coolName";
import { relativeTime, toNpub, truncPubkey } from "../lib/format";
import { useT } from "../lib/i18n";
import { useTabActive } from "../lib/tabActivity";
import {
  BUILTIN_CHAT_CHANNELS,
  MAX_CHAT_MESSAGE_LENGTH,
  NIP28_CHANNEL_MESSAGE_KIND,
  buildChatMessageTemplate,
  buildProfileNameTemplate,
  clearRequestedChatChannel,
  closePublicChat,
  loadChatIdentityMode,
  loadChatLastReadMap,
  loadOrCreateAnonChatKey,
  openPublicChat,
  parseChatMessageEvent,
  resolveRouteChatChannel,
  rotateAnonChatKey,
  saveChatIdentityMode,
  saveChatLastRead,
  setPublicChatUnreadCount,
  togglePublicChat,
  tokenizeChatContent,
  usePublicChatUiState,
  type ChatChannelSpec,
  type ChatIdentityMode,
  type ParsedChatMessage,
} from "../lib/publicChat";
import { StatusDot } from "./ui";
import UserAvatar from "./UserAvatar";
import SocialDistanceBadge from "./SocialDistanceBadge";

const MAX_CACHED_MESSAGES = 400;
const INITIAL_HISTORY_LIMIT = 140;

interface ChatMessageRowProps {
  message: ParsedChatMessage;
  parentMessage: ParsedChatMessage | null;
  isOwn: boolean;
  onReply: (msg: ParsedChatMessage, authorLabel: string) => void;
  onMute: (pubkey: string) => void;
  onJumpToParent: (eventId: string) => void;
  highlighted: boolean;
}

function ChatMessageRow({
  message,
  parentMessage,
  isOwn,
  onReply,
  onMute,
  onJumpToParent,
  highlighted,
}: ChatMessageRowProps) {
  const t = useT();
  const profile = useProfile(message.pubkey);
  const parentProfile = useProfile(parentMessage?.pubkey ?? message.replyToPubkey);
  const relation = getSocialRelation(message.pubkey);
  const displayName = profile?.name || coolName(message.pubkey);
  const isCustomName = Boolean(profile?.name);
  const npub = toNpub(message.pubkey);
  const tokens = useMemo(() => tokenizeChatContent(message.content), [message.content]);

  const parentAuthorLabel = parentMessage
    ? parentProfile?.name || coolName(parentMessage.pubkey)
    : message.replyToPubkey
      ? parentProfile?.name || coolName(message.replyToPubkey)
      : null;

  return (
    <div
      id={`ow-chat-msg-${message.id}`}
      className={`group rounded border px-2.5 py-2 transition-colors ${
        highlighted
          ? "border-primary bg-primary-tint/40"
          : isOwn
            ? "border-primary/30 bg-panel-subtle/80"
            : "border-edge/70 bg-panel-subtle/40 hover:border-edge-strong"
      }`}
    >
      {message.replyToId && (
        <button
          type="button"
          onClick={() => onJumpToParent(message.replyToId!)}
          className="mb-1 flex max-w-full items-center gap-1 text-left font-mono text-[10px] text-ink-faint hover:text-primary transition-colors cursor-pointer truncate"
        >
          <CornerDownRight className="h-2.5 w-2.5 shrink-0 text-primary/80" aria-hidden="true" />
          <span className="font-semibold text-ink-dim shrink-0">
            {parentAuthorLabel ?? t("chat.msg.inReplyTo")}
          </span>
          {parentMessage && (
            <span className="truncate opacity-80">: {parentMessage.content}</span>
          )}
        </button>
      )}

      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Link
            to={`/p/${npub}`}
            className="flex min-w-0 items-center gap-1.5 hover:text-primary transition-colors"
            title={`${displayName} (${npub})`}
          >
            <UserAvatar
              pubkey={message.pubkey}
              picture={profile?.picture}
              name={displayName}
              size={16}
            />
            <span
              className={`truncate font-mono text-[11px] ${
                isCustomName
                  ? "font-semibold text-ink hover:text-primary"
                  : "italic text-ink-dim hover:text-primary"
              }`}
            >
              {displayName}
            </span>
          </Link>
          <SocialDistanceBadge relation={relation} size={12} />
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <span className="font-mono text-[10px] text-ink-faint">
            {relativeTime(message.createdAt)}
          </span>
          <button
            type="button"
            onClick={() => onReply(message, displayName)}
            className="opacity-70 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 inline-flex items-center justify-center rounded p-0.5 text-ink-faint hover:bg-panel-elevated hover:text-primary transition-all cursor-pointer"
            title={t("chat.msg.reply")}
            aria-label={t("chat.msg.reply")}
          >
            <Reply className="h-3 w-3" aria-hidden="true" />
          </button>
          {!isOwn && (
            <button
              type="button"
              onClick={() => onMute(message.pubkey)}
              className="opacity-70 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 inline-flex items-center justify-center rounded p-0.5 text-ink-faint hover:bg-panel-elevated hover:text-danger transition-all cursor-pointer"
              title={t("chat.msg.mute")}
              aria-label={t("chat.msg.mute")}
            >
              <VolumeX className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      <div className="mt-1 whitespace-pre-wrap break-words font-sans text-xs leading-relaxed text-ink">
        {tokens.map((tok, idx) => {
          if (tok.type === "code") {
            return (
              <code
                key={idx}
                className="rounded border border-edge bg-panel px-1 py-0.5 font-mono text-[11px] text-primary"
              >
                {tok.value}
              </code>
            );
          }
          if (tok.type === "repo" || tok.type === "oap") {
            return (
              <Link
                key={idx}
                to={tok.to}
                className="font-mono text-[11px] font-medium text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary"
              >
                {tok.type === "oap" ? `${tok.value.slice(0, 25)}…` : tok.value}
              </Link>
            );
          }
          if (tok.type === "url") {
            return (
              <a
                key={idx}
                href={tok.href}
                target="_blank"
                rel="noopener noreferrer"
                className="font-mono text-[11px] text-info underline decoration-info/40 underline-offset-2 hover:decoration-info break-all"
              >
                {tok.value}
              </a>
            );
          }
          return <span key={idx}>{tok.value}</span>;
        })}
      </div>
    </div>
  );
}

export interface PublicChatWidgetProps {
  isFullBleed?: boolean;
  /** Optional relay override (e.g. `[]` in offline unit tests). */
  relaysOverride?: string[];
}

export default function PublicChatWidget({
  isFullBleed = false,
  relaysOverride,
}: PublicChatWidgetProps) {
  const t = useT();
  const location = useLocation();
  const ui = usePublicChatUiState();
  const tabActive = useTabActive();
  const sg = useSocialGraph();
  void sg.version;

  const contextualChannel = useMemo(
    () => resolveRouteChatChannel(location.pathname),
    [location.pathname],
  );

  const channels = useMemo<ChatChannelSpec[]>(() => {
    if (!contextualChannel) return [...BUILTIN_CHAT_CHANNELS];
    return [...BUILTIN_CHAT_CHANNELS, contextualChannel];
  }, [contextualChannel]);

  const [selectedSlug, setSelectedSlug] = useState<string>("general");
  const [messagesById, setMessagesById] = useState<Map<string, ParsedChatMessage>>(
    () => new Map(),
  );
  const [connState, setConnState] = useState<"connecting" | "online" | "offline">("connecting");
  const [onlineRelayCount, setOnlineRelayCount] = useState(0);
  const [initialSynced, setInitialSynced] = useState(false);
  const [muteVersion, setMuteVersion] = useState(0);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);

  // Switchable Identity: Primary (NIP-07 / primary local key) vs. isolated Anonymous burner npub
  const [identityMode, setIdentityMode] = useState<ChatIdentityMode>(() =>
    loadChatIdentityMode(),
  );
  const [primaryIdentity, setPrimaryIdentity] = useState<{
    pubkey: string;
    source: "nip07" | "local";
  } | null>(null);
  const [anonKey, setAnonKey] = useState<{ pubkey: string; secretKey: Uint8Array }>(() =>
    loadOrCreateAnonChatKey(),
  );

  const activeIdentity = useMemo<{
    pubkey: string;
    source: "nip07" | "local" | "anon";
  } | null>(() => {
    if (identityMode === "anon") {
      return { pubkey: anonKey.pubkey, source: "anon" };
    }
    return primaryIdentity;
  }, [identityMode, anonKey.pubkey, primaryIdentity]);

  const myProfile = useProfile(activeIdentity?.pubkey ?? null);
  const [editingHandle, setEditingHandle] = useState(false);
  const [handleDraft, setHandleDraft] = useState("");
  const [savingHandle, setSavingHandle] = useState(false);

  // Composer & reply state
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [replyTarget, setReplyTarget] = useState<{
    message: ParsedChatMessage;
    authorLabel: string;
  } | null>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);

  const poolRef = useRef<RelayPool | null>(null);
  const subRef = useRef<RelaySubscription | null>(null);
  const primaryLocalKeyRef = useRef<{ pubkey: string; secretKey: Uint8Array } | null>(null);
  const feedRef = useRef<HTMLDivElement | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stickToBottomRef = useRef(true);
  const lastReadRef = useRef<Record<string, number>>(loadChatLastReadMap());
  const sessionStartSecRef = useRef<number>(Math.floor(Date.now() / 1000));

  const flashNotice = useCallback((msg: string) => {
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    setInfoNotice(msg);
    noticeTimerRef.current = setTimeout(() => {
      setInfoNotice(null);
      noticeTimerRef.current = null;
    }, 3200);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, []);

  // Ensure selected channel always points to an available tab
  const activeChannel = useMemo(
    () => channels.find((c) => c.slug === selectedSlug) ?? BUILTIN_CHAT_CHANNELS[0],
    [channels, selectedSlug],
  );

  // Honor explicit `openPublicChat(slug)` requests
  useEffect(() => {
    if (!ui.requestedChannelSlug) return;
    const match = channels.find((c) => c.slug === ui.requestedChannelSlug);
    if (match) setSelectedSlug(match.slug);
    clearRequestedChatChannel();
  }, [ui.requestedChannelSlug, channels]);

  // Resolve primary Nostr identity ONLY when in primary mode (never trigger NIP-07 prompts while in anon mode!)
  useEffect(() => {
    if (identityMode === "anon") return;
    let cancelled = false;
    const syncPrimaryIdentity = async () => {
      if (isNip07Available()) {
        try {
          const pk = await (globalThis as any).nostr.getPublicKey();
          if (!cancelled && typeof pk === "string" && /^[0-9a-f]{64}$/i.test(pk)) {
            setPrimaryIdentity({ pubkey: pk.toLowerCase(), source: "nip07" });
            return;
          }
        } catch {
          /* extension declined; fall back to local key */
        }
      }
      try {
        if (!primaryLocalKeyRef.current) {
          const k = loadOrCreateLocalKey();
          primaryLocalKeyRef.current = { pubkey: k.pubkey.toLowerCase(), secretKey: k.secretKey };
        }
        if (!cancelled) {
          setPrimaryIdentity({ pubkey: primaryLocalKeyRef.current.pubkey, source: "local" });
        }
      } catch {
        /* localStorage unavailable */
      }
    };
    void syncPrimaryIdentity();
  }, [ui.isOpen, identityMode]);

  // Re-filter on local mute updates
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onMutes = () => setMuteVersion((v) => v + 1);
    window.addEventListener(MUTES_CHANGED_EVENT, onMutes);
    return () => window.removeEventListener(MUTES_CHANGED_EVENT, onMutes);
  }, []);

  // Global keyboard shortcuts: Alt+C toggles chat, Esc minimizes when open
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.altKey && !e.metaKey && !e.ctrlKey && e.code === "KeyC") {
        e.preventDefault();
        togglePublicChat();
        return;
      }
      if (e.key === "Escape" && ui.isOpen) {
        if (editingHandle) {
          setEditingHandle(false);
          return;
        }
        if (replyTarget) {
          setReplyTarget(null);
          return;
        }
        closePublicChat();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [ui.isOpen, editingHandle, replyTarget]);

  const ingestEvent = useCallback((ev: Event) => {
    if (ev.kind === 0) {
      observeProfileEvent(ev);
      return;
    }
    const parsed = parseChatMessageEvent(ev);
    if (!parsed) return;
    setMessagesById((prev) => {
      if (prev.has(parsed.id)) return prev;
      const next = new Map(prev);
      next.set(parsed.id, parsed);
      if (next.size > MAX_CACHED_MESSAGES) {
        const sorted = [...next.values()].sort((a, b) => a.createdAt - b.createdAt);
        const dropCount = next.size - MAX_CACHED_MESSAGES;
        for (let i = 0; i < dropCount; i++) {
          next.delete(sorted[i].id);
        }
      }
      return next;
    });
  }, []);

  // Subscribed channel IDs string key so live subscription updates cleanly on route context changes
  const subscribedIdsKey = useMemo(
    () => channels.map((c) => c.channelId).join(","),
    [channels],
  );

  // Live NIP-28 relay connection (strictly configured relays -> Tor .onion safe;
  // disconnects cleanly when tab is hidden or idle so background tabs use zero data)
  useEffect(() => {
    if (typeof window === "undefined" || typeof WebSocket === "undefined") {
      return;
    }
    if (!tabActive) {
      subRef.current?.close();
      subRef.current = null;
      poolRef.current?.close();
      poolRef.current = null;
      setConnState("offline");
      setOnlineRelayCount(0);
      return;
    }

    let disposed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connectAndSubscribe = async () => {
      subRef.current?.close();
      subRef.current = null;
      poolRef.current?.close();
      poolRef.current = null;

      const relays = relaysOverride ?? loadRelays();
      if (relays.length === 0) {
        if (!disposed) {
          setConnState("offline");
          setOnlineRelayCount(0);
          setInitialSynced(true);
        }
        return;
      }

      if (!disposed) setConnState("connecting");
      const pool = new RelayPool(relays, { timeoutMs: 5500 });
      poolRef.current = pool;

      try {
        await pool.connect();
      } catch {
        /* partial relay connectivity is normal */
      }

      if (disposed || poolRef.current !== pool) {
        pool.close();
        return;
      }

      const connectedCount = pool.connectedRelays.length;
      setOnlineRelayCount(connectedCount);
      if (connectedCount === 0) {
        setConnState("offline");
        setInitialSynced(true);
        pool.close();
        poolRef.current = null;
        reconnectTimer = setTimeout(() => {
          if (!disposed) void connectAndSubscribe();
        }, 10_000);
        return;
      }

      setConnState("online");
      const channelIds = subscribedIdsKey.split(",").filter(Boolean);
      subRef.current = pool.subscribe(
        {
          kinds: [NIP28_CHANNEL_MESSAGE_KIND],
          "#e": channelIds,
          limit: INITIAL_HISTORY_LIMIT,
        },
        {
          onEvent: (ev) => {
            if (!disposed) ingestEvent(ev);
          },
          onEose: () => {
            if (!disposed) setInitialSynced(true);
          },
          onAllEose: () => {
            if (!disposed) setInitialSynced(true);
          },
          onDisconnect: () => {
            if (disposed) return;
            setConnState("offline");
            setOnlineRelayCount(0);
            if (!reconnectTimer) {
              reconnectTimer = setTimeout(() => {
                reconnectTimer = null;
                if (!disposed) void connectAndSubscribe();
              }, 6000);
            }
          },
        },
      );
    };

    void connectAndSubscribe();

    const onRelaysChanged = () => {
      if (reconnectTimer) clearTimeout(reconnectTimer);
      void connectAndSubscribe();
    };
    const onOnline = () => {
      if (reconnectTimer) clearTimeout(reconnectTimer);
      void connectAndSubscribe();
    };

    window.addEventListener(RELAYS_CHANGED_EVENT, onRelaysChanged);
    window.addEventListener("online", onOnline);

    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      window.removeEventListener(RELAYS_CHANGED_EVENT, onRelaysChanged);
      window.removeEventListener("online", onOnline);
      subRef.current?.close();
      subRef.current = null;
      poolRef.current?.close();
      poolRef.current = null;
    };
  }, [subscribedIdsKey, ingestEvent, relaysOverride, tabActive]);

  // Visible messages per channel (chronological, WoT/mute filtered)
  const visibleByChannel = useMemo(() => {
    void muteVersion;
    const map = new Map<string, ParsedChatMessage[]>();
    for (const ch of channels) map.set(ch.channelId, []);
    for (const msg of messagesById.values()) {
      const bucket = map.get(msg.channelId);
      if (!bucket) continue;
      if (shouldHideAuthor(msg.pubkey)) continue;
      bucket.push(msg);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    }
    return map;
  }, [messagesById, channels, muteVersion, sg.version]);

  const activeMessages = useMemo(
    () => visibleByChannel.get(activeChannel.channelId) ?? [],
    [visibleByChannel, activeChannel.channelId],
  );

  const ownPubkeys = useMemo(() => {
    const s = new Set<string>();
    if (primaryIdentity?.pubkey) s.add(primaryIdentity.pubkey);
    if (anonKey.pubkey) s.add(anonKey.pubkey);
    return s;
  }, [primaryIdentity?.pubkey, anonKey.pubkey]);

  // Mark active channel read while open; compute unread counts for closed widget & inactive tabs
  const unreadByChannel = useMemo(() => {
    const counts = new Map<string, number>();
    let totalUnread = 0;
    for (const ch of channels) {
      const list = visibleByChannel.get(ch.channelId) ?? [];
      const baseline = lastReadRef.current[ch.channelId] ?? sessionStartSecRef.current;
      if (ui.isOpen && ch.channelId === activeChannel.channelId) {
        counts.set(ch.channelId, 0);
        continue;
      }
      let c = 0;
      for (const m of list) {
        if (m.createdAt > baseline && !ownPubkeys.has(m.pubkey)) {
          c += 1;
        }
      }
      counts.set(ch.channelId, c);
      totalUnread += c;
    }
    return { counts, totalUnread };
  }, [channels, visibleByChannel, ui.isOpen, activeChannel.channelId, ownPubkeys]);

  useEffect(() => {
    if (ui.isOpen) {
      const latestTs =
        activeMessages.length > 0
          ? activeMessages[activeMessages.length - 1].createdAt
          : Math.floor(Date.now() / 1000);
      lastReadRef.current = saveChatLastRead(activeChannel.channelId, latestTs);
      setPublicChatUnreadCount(0);
    } else {
      setPublicChatUnreadCount(unreadByChannel.totalUnread);
    }
  }, [ui.isOpen, activeChannel.channelId, activeMessages, unreadByChannel.totalUnread]);

  // Keep feed scrolled to newest when pinned near bottom or switching rooms
  useEffect(() => {
    if (!ui.isOpen) return;
    const el = feedRef.current;
    if (!el) return;
    if (stickToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [ui.isOpen, activeChannel.channelId, activeMessages.length]);

  const handleFeedScroll = () => {
    const el = feedRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = distanceFromBottom < 48;
  };

  const handleToggleIdentityMode = () => {
    setEditingHandle(false);
    setErrorMsg(null);
    if (identityMode === "primary") {
      const freshOrSaved = loadOrCreateAnonChatKey();
      setAnonKey(freshOrSaved);
      saveChatIdentityMode("anon");
      setIdentityMode("anon");
      flashNotice(t("chat.identity.anonNotice", { npub: truncPubkey(freshOrSaved.pubkey) }));
    } else {
      saveChatIdentityMode("primary");
      setIdentityMode("primary");
      if (!primaryLocalKeyRef.current) {
        const k = loadOrCreateLocalKey();
        primaryLocalKeyRef.current = { pubkey: k.pubkey.toLowerCase(), secretKey: k.secretKey };
      }
      const pk = primaryIdentity?.pubkey ?? primaryLocalKeyRef.current.pubkey;
      flashNotice(t("chat.identity.primaryNotice", { npub: truncPubkey(pk) }));
    }
  };

  const handleRotateAnonKey = () => {
    setEditingHandle(false);
    setErrorMsg(null);
    const rotated = rotateAnonChatKey();
    setAnonKey(rotated);
    if (identityMode !== "anon") {
      saveChatIdentityMode("anon");
      setIdentityMode("anon");
    }
    flashNotice(t("chat.identity.rotatedNotice", { npub: truncPubkey(rotated.pubkey) }));
  };

  const signTemplate = async (template: EventTemplate): Promise<Event> => {
    // Privacy invariant: in Anonymous mode, NEVER invoke NIP-07 or the user's primary local key.
    if (identityMode === "anon") {
      return finalizeWithLocalKey(template, anonKey.secretKey);
    }
    if (isNip07Available()) {
      const signed = await signWithNip07(template);
      setPrimaryIdentity({ pubkey: signed.pubkey.toLowerCase(), source: "nip07" });
      return signed;
    }
    if (!primaryLocalKeyRef.current) {
      const k = loadOrCreateLocalKey();
      primaryLocalKeyRef.current = { pubkey: k.pubkey.toLowerCase(), secretKey: k.secretKey };
    }
    const { secretKey, pubkey } = primaryLocalKeyRef.current;
    setPrimaryIdentity({ pubkey, source: "local" });
    return finalizeWithLocalKey(template, secretKey);
  };

  const handleSendMessage = async () => {
    const trimmed = draft.trim();
    if (!trimmed || sending) return;
    setErrorMsg(null);

    const pool = poolRef.current;
    if (!pool || pool.connectedRelays.length === 0) {
      setErrorMsg(t("chat.error.noRelays"));
      return;
    }

    setSending(true);
    try {
      const relayHint = pool.connectedRelays[0] ?? loadRelays()[0] ?? "";
      const template = buildChatMessageTemplate({
        channelSlug: activeChannel.slug,
        channelId: activeChannel.channelId,
        content: trimmed,
        relayHint,
        replyToEventId: replyTarget?.message.id ?? null,
        replyToPubkey: replyTarget?.message.pubkey ?? null,
      });

      let signed: Event;
      try {
        signed = await signTemplate(template);
      } catch {
        setErrorMsg(t("chat.error.signFailed"));
        return;
      }

      const res = await pool.publish(signed);
      if (!res.accepted) {
        setErrorMsg(t("chat.error.rejected"));
        return;
      }

      stickToBottomRef.current = true;
      ingestEvent(signed);
      lastReadRef.current = saveChatLastRead(activeChannel.channelId, signed.created_at);
      setDraft("");
      setReplyTarget(null);
    } finally {
      setSending(false);
    }
  };

  const handleComposerKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void handleSendMessage();
    }
  };

  const handleSaveProfileName = async () => {
    const clean = handleDraft.trim();
    if (!clean || savingHandle) return;
    const pool = poolRef.current;
    if (!pool || pool.connectedRelays.length === 0) {
      setErrorMsg(t("chat.error.noRelays"));
      return;
    }
    setSavingHandle(true);
    setErrorMsg(null);
    try {
      const template = buildProfileNameTemplate(clean, myProfile);
      const signed = await signTemplate(template);
      const res = await pool.publish(signed);
      if (!res.accepted) {
        setErrorMsg(t("chat.error.rejected"));
        return;
      }
      rememberProfile(signed.pubkey, { name: clean }, signed.created_at);
      setEditingHandle(false);
    } catch {
      setErrorMsg(t("chat.error.signFailed"));
    } finally {
      setSavingHandle(false);
    }
  };

  const handleMuteAuthor = (pubkey: string) => {
    toggleLocalMute(pubkey);
    flashNotice(t("chat.msg.muteConfirm"));
  };

  const handleJumpToParent = (parentId: string) => {
    setHighlightedId(parentId);
    const el = typeof document !== "undefined" ? document.getElementById(`ow-chat-msg-${parentId}`) : null;
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
    setTimeout(() => {
      setHighlightedId((cur) => (cur === parentId ? null : cur));
    }, 1800);
  };

  const getChannelLabel = (ch: ChatChannelSpec) =>
    ch.labelKey ? t(ch.labelKey) : ch.fallbackLabel;

  const activeTopic = activeChannel.isContextual
    ? t("chat.topic.contextual", { target: activeChannel.targetLabel ?? activeChannel.fallbackLabel })
    : t(activeChannel.topicKey);

  const myDisplayName = activeIdentity
    ? myProfile?.name || coolName(activeIdentity.pubkey)
    : "";
  const activeShortNpub = activeIdentity ? truncPubkey(activeIdentity.pubkey) : "";
  const isAnon = identityMode === "anon";

  // Minimized launcher pill: uses a pointer-events-none sticky rail inside the
  // pre-footer flex container so it floats at bottom-right while scrolling and
  // docks cleanly above the site footer (never overlapping footer links).
  if (!ui.isOpen) {
    if (isFullBleed) return null;
    return (
      <div
        data-testid="public-chat-launcher-rail"
        className="pointer-events-none sticky bottom-4 z-40 mt-6 mb-3 flex justify-end px-4"
      >
        <button
          type="button"
          onClick={() => openPublicChat(contextualChannel?.slug)}
          data-testid="public-chat-launcher"
          className="pointer-events-auto inline-flex items-center gap-1.5 sm:gap-2 rounded-full border border-edge-strong bg-panel/95 px-2.5 py-2 sm:px-3.5 font-mono text-xs font-semibold text-ink shadow-lg backdrop-blur hover:border-primary hover:text-primary transition-all cursor-pointer ow-glow"
          aria-label={t("chat.nav.openAria")}
          title={t("chat.nav.openAria")}
        >
          <StatusDot state={connState} />
          <MessageSquare className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
          <span className="hidden sm:inline">{t("chat.launcher.label")}</span>
          <span className="hidden sm:inline text-[10px] font-normal text-ink-faint">
            {contextualChannel ? contextualChannel.fallbackLabel : "#general"}
          </span>
          {isAnon && (
            <span className="inline-flex items-center gap-1 rounded border border-ok/40 bg-ok-tint px-1.5 py-0.5 text-[9px] font-semibold uppercase text-ok">
              <EyeOff className="h-2.5 w-2.5" aria-hidden="true" />
              {t("chat.identity.anonBadge")}
            </span>
          )}
          {ui.unreadCount > 0 && (
            <span
              className="inline-flex min-w-[18px] items-center justify-center rounded-full bg-primary px-1.5 py-0.5 text-[10px] font-bold leading-none text-on-primary"
              aria-label={t("chat.nav.unreadAria", { count: ui.unreadCount })}
            >
              {ui.unreadCount > 99 ? "99+" : ui.unreadCount}
            </span>
          )}
        </button>
      </div>
    );
  }

  return (
    <aside
      aria-label={t("chat.header.title")}
      data-testid="public-chat-panel"
      className="fixed bottom-3 right-3 z-40 flex h-[min(560px,calc(100dvh-4.5rem))] w-[calc(100vw-1.5rem)] sm:w-[396px] flex-col overflow-hidden rounded-lg border border-edge-strong bg-panel/95 shadow-2xl backdrop-blur-md"
    >
      {/* Top terminal bar */}
      <div className="flex items-center justify-between gap-2 border-b border-edge bg-panel-elevated/90 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <MessageSquare className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
          <span className="font-display text-sm font-bold tracking-tight text-ink truncate">
            {t("chat.header.title")}
          </span>
          <span className="rounded border border-edge-strong bg-panel-subtle px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-wider text-primary shrink-0">
            {t("chat.header.protocol")}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <Link
            to="/settings#relays"
            className="inline-flex items-center gap-1.5 rounded border border-edge bg-panel-subtle px-2 py-0.5 font-mono text-[10px] text-ink-dim hover:border-primary/60 hover:text-ink transition-colors"
            title={
              connState === "online"
                ? t("chat.header.relaysOnline", { count: onlineRelayCount })
                : connState === "connecting"
                  ? t("chat.header.relaysConnecting")
                  : t("chat.header.relaysOffline")
            }
          >
            <StatusDot state={connState} />
            <span>
              {connState === "online"
                ? onlineRelayCount
                : connState === "connecting"
                  ? "…"
                  : "0"}
            </span>
          </Link>

          <button
            type="button"
            onClick={closePublicChat}
            className="inline-flex h-6 w-6 items-center justify-center rounded border border-edge bg-panel-subtle text-ink-dim hover:border-primary hover:text-primary transition-colors cursor-pointer"
            aria-label={t("chat.header.minimize")}
            title={t("chat.header.minimize")}
          >
            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Channel tabs + switchable identity bar */}
      <div className="border-b border-edge bg-panel px-2.5 pt-2 pb-1.5 space-y-1.5">
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
          {channels.map((ch) => {
            const active = ch.slug === activeChannel.slug;
            const tabUnread = unreadByChannel.counts.get(ch.channelId) ?? 0;
            return (
              <button
                key={ch.slug}
                type="button"
                onClick={() => {
                  stickToBottomRef.current = true;
                  setSelectedSlug(ch.slug);
                  setReplyTarget(null);
                }}
                className={`inline-flex shrink-0 items-center gap-1 rounded px-2 py-1 font-mono text-[11px] font-semibold transition-colors cursor-pointer ${
                  active
                    ? "border border-primary/50 bg-primary-tint text-primary"
                    : "border border-transparent text-ink-dim hover:bg-panel-subtle hover:text-ink"
                }`}
              >
                {ch.isContextual && <Hash className="h-3 w-3 shrink-0" aria-hidden="true" />}
                <span className="max-w-[150px] truncate">{getChannelLabel(ch)}</span>
                {!active && tabUnread > 0 && (
                  <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-primary px-1 text-[9px] font-bold text-on-primary">
                    {tabUnread > 9 ? "9+" : tabUnread}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="px-0.5 font-mono text-[10px] text-ink-faint truncate">
          {activeTopic}
        </div>

        {/* Active Identity & Anonymous Switcher Strip */}
        <div className="flex items-center justify-between gap-1.5 rounded border border-edge bg-panel-subtle/70 px-2 py-1 font-mono text-[10px]">
          {activeIdentity ? (
            <button
              type="button"
              onClick={() => {
                setHandleDraft(myProfile?.name ?? "");
                setEditingHandle((v) => !v);
              }}
              data-testid="chat-active-persona"
              className="flex min-w-0 items-center gap-1.5 text-left text-ink-dim hover:text-primary transition-colors cursor-pointer"
              title={`${myDisplayName} (${toNpub(activeIdentity.pubkey)}) — ${t("chat.identity.editHandle")}`}
            >
              <UserAvatar
                pubkey={activeIdentity.pubkey}
                picture={myProfile?.picture}
                name={myDisplayName}
                size={14}
              />
              <span className="truncate font-semibold text-ink max-w-[105px]">
                {myDisplayName}
              </span>
              <span className="hidden sm:inline text-[9px] text-ink-faint shrink-0">
                {activeShortNpub}
              </span>
              <Pencil className="h-2.5 w-2.5 shrink-0 opacity-75" aria-hidden="true" />
            </button>
          ) : (
            <span className="text-ink-faint">…</span>
          )}

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={handleToggleIdentityMode}
              data-testid="chat-identity-switch"
              aria-pressed={isAnon}
              title={
                isAnon
                  ? t("chat.identity.switchToPrimary")
                  : t("chat.identity.switchToAnon")
              }
              aria-label={
                isAnon
                  ? t("chat.identity.switchToPrimary")
                  : t("chat.identity.switchToAnon")
              }
              className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold transition-colors cursor-pointer ${
                isAnon
                  ? "border-ok/60 bg-ok-tint text-ok hover:border-ok"
                  : "border-edge-strong bg-panel text-ink-dim hover:border-primary/60 hover:text-primary"
              }`}
            >
              {isAnon ? (
                <>
                  <EyeOff className="h-2.5 w-2.5" aria-hidden="true" />
                  <span>{t("chat.identity.anonBadge")}</span>
                </>
              ) : (
                <>
                  <EyeOff className="h-2.5 w-2.5" aria-hidden="true" />
                  <span>{t("chat.identity.anon")}</span>
                </>
              )}
            </button>

            {isAnon && (
              <button
                type="button"
                onClick={handleRotateAnonKey}
                data-testid="chat-anon-rotate"
                title={t("chat.identity.rotateAnonAria")}
                aria-label={t("chat.identity.rotateAnonAria")}
                className="inline-flex items-center gap-1 rounded border border-edge-strong bg-panel px-1.5 py-0.5 text-[10px] text-ink-dim hover:border-ok/60 hover:text-ok transition-colors cursor-pointer"
              >
                <RefreshCw className="h-2.5 w-2.5" aria-hidden="true" />
                <span>{t("chat.identity.rotateAnon")}</span>
              </button>
            )}
          </div>
        </div>

        {editingHandle && (
          <div className="flex items-center gap-1.5 pt-0.5">
            <input
              type="text"
              value={handleDraft}
              onChange={(e) => setHandleDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleSaveProfileName();
                }
              }}
              maxLength={48}
              placeholder={t("chat.identity.handlePlaceholder")}
              autoFocus
              className="min-w-0 flex-1 rounded border border-edge-strong bg-panel-subtle px-2 py-1 font-mono text-[11px] text-ink placeholder:text-ink-faint focus:border-primary focus:outline-none"
            />
            <button
              type="button"
              disabled={savingHandle || !handleDraft.trim()}
              onClick={() => void handleSaveProfileName()}
              className="inline-flex items-center gap-1 rounded bg-primary px-2 py-1 font-mono text-[10px] font-semibold text-on-primary hover:bg-primary-hover disabled:opacity-40 cursor-pointer"
            >
              <Check className="h-3 w-3" aria-hidden="true" />
              <span>
                {savingHandle ? t("chat.identity.savingHandle") : t("chat.identity.saveHandle")}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setEditingHandle(false)}
              className="inline-flex items-center justify-center rounded border border-edge bg-panel-subtle p-1 text-ink-dim hover:text-ink cursor-pointer"
              aria-label={t("chat.identity.cancelHandle")}
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      {/* Message stream */}
      <div
        ref={feedRef}
        onScroll={handleFeedScroll}
        className="flex-1 overflow-y-auto px-2.5 py-2.5 space-y-2"
      >
        {!initialSynced && activeMessages.length === 0 ? (
          <div className="flex h-full items-center justify-center px-4 text-center font-mono text-[11px] text-ink-faint">
            {t("chat.feed.loading")}
          </div>
        ) : activeMessages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center px-4 text-center space-y-1.5">
            <div className="font-mono text-xs font-semibold text-ink-dim">
              {t("chat.feed.emptyTitle", { channel: getChannelLabel(activeChannel) })}
            </div>
            <p className="font-mono text-[10px] leading-relaxed text-ink-faint">
              {t("chat.feed.emptyHint")}
            </p>
          </div>
        ) : (
          activeMessages.map((msg) => (
            <ChatMessageRow
              key={msg.id}
              message={msg}
              parentMessage={msg.replyToId ? (messagesById.get(msg.replyToId) ?? null) : null}
              isOwn={Boolean(activeIdentity && msg.pubkey === activeIdentity.pubkey)}
              onReply={(targetMsg, authorLabel) => {
                setReplyTarget({ message: targetMsg, authorLabel });
              }}
              onMute={handleMuteAuthor}
              onJumpToParent={handleJumpToParent}
              highlighted={highlightedId === msg.id}
            />
          ))
        )}
      </div>

      {/* Inline identity / mute / error status */}
      {(infoNotice || errorMsg) && (
        <div
          className={`flex items-center justify-between gap-2 border-t px-3 py-1.5 font-mono text-[10px] ${
            errorMsg
              ? "border-danger/40 bg-danger-tint text-danger"
              : isAnon
                ? "border-ok/40 bg-ok-tint text-ok"
                : "border-primary/30 bg-primary-tint text-primary"
          }`}
        >
          <span className="truncate">{errorMsg ?? infoNotice}</span>
          {errorMsg && (
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="shrink-0 opacity-80 hover:opacity-100 cursor-pointer"
              aria-label={t("chat.header.minimize")}
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      {/* Active reply banner */}
      {replyTarget && (
        <div className="flex items-center justify-between gap-2 border-t border-edge bg-panel-elevated px-3 py-1.5 font-mono text-[10px] text-ink-dim">
          <div className="flex min-w-0 items-center gap-1.5">
            <Reply className="h-3 w-3 shrink-0 text-primary" aria-hidden="true" />
            <span className="truncate">
              {t("chat.msg.replyingTo", { name: replyTarget.authorLabel })}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setReplyTarget(null)}
            className="shrink-0 text-ink-faint hover:text-ink cursor-pointer"
            aria-label={t("chat.msg.cancelReply")}
          >
            <X className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleSendMessage();
        }}
        className="border-t border-edge bg-panel-elevated/80 p-2.5 space-y-1.5"
      >
        <div className="flex items-end gap-1.5">
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleComposerKeyDown}
            rows={2}
            maxLength={MAX_CHAT_MESSAGE_LENGTH}
            placeholder={t("chat.input.placeholder", {
              channel: getChannelLabel(activeChannel),
            })}
            className="min-w-0 flex-1 resize-none rounded border border-edge-strong bg-panel px-2.5 py-1.5 font-sans text-xs text-ink placeholder:text-ink-faint focus:border-primary focus:outline-none"
          />
          <button
            type="submit"
            disabled={sending || !draft.trim()}
            className="ow-btn-primary inline-flex h-9 shrink-0 items-center gap-1.5 rounded bg-primary px-3 font-mono text-[11px] font-semibold uppercase tracking-wider text-on-primary hover:bg-primary-hover disabled:opacity-40 cursor-pointer"
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">
              {sending ? t("chat.input.sending") : t("chat.input.send")}
            </span>
          </button>
        </div>

        <div className="flex items-center justify-between font-mono text-[10px] text-ink-faint">
          <button
            type="button"
            onClick={handleToggleIdentityMode}
            className={`inline-flex items-center gap-1 hover:underline cursor-pointer ${
              isAnon ? "text-ok font-semibold" : "text-ink-faint hover:text-ink"
            }`}
            title={
              isAnon
                ? t("chat.identity.switchToPrimary")
                : t("chat.identity.switchToAnon")
            }
          >
            {isAnon ? (
              <>
                <EyeOff className="h-2.5 w-2.5" aria-hidden="true" />
                <span>
                  {t("chat.identity.anon")} · {activeShortNpub}
                </span>
              </>
            ) : (
              <>
                <UserCheck className="h-2.5 w-2.5" aria-hidden="true" />
                <span>
                  {activeIdentity?.source === "nip07"
                    ? t("chat.identity.nip07")
                    : t("chat.identity.local")}
                </span>
              </>
            )}
          </button>
          <span>
            {draft.length}/{MAX_CHAT_MESSAGE_LENGTH}
          </span>
        </div>
      </form>
    </aside>
  );
}
