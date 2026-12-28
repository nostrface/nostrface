/**
 * TopNavBar — OpenWeights v2 Terminal Archive.
 * Brand mark, compact 5-slot semantic <nav> (Models, Datasets, Explore ▾, Contribute ▾, Docs ▾),
 * live relay pool status pill, npub identity chip, 2-state color-scheme toggle, and mobile drawer.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import {
  Activity,
  Archive as ArchiveIcon,
  BookOpen,
  ChevronDown,
  Flame,
  GitBranch,
  Globe,
  Heart,
  HeartHandshake,
  Layers,
  Menu,
  MessageSquare,
  Moon,
  Orbit,
  QrCode,
  Search as SearchIcon,
  Settings as SettingsIcon,
  ShieldCheck,
  Sun,
  Terminal,
  Upload,
  X,
} from "lucide-react";
import { isImportedLocalKey, isNip07Available, loadOrCreateLocalKey } from "@nostrface/core";
import { loadRelays, probeRelay, RELAY_ACTIVITY_EVENT, RELAYS_CHANGED_EVENT } from "../lib/store";
import { getSocialRelation, setSocialGraphViewer, useSocialGraph } from "../lib/socialGraph";
import { useProfile } from "../lib/profiles";
import { coolName } from "../lib/coolName";
import { toNpub } from "../lib/format";
import { useTheme } from "../lib/theme";
import { togglePublicChat, usePublicChatUiState } from "../lib/publicChat";
import { StatusDot } from "./ui";
import NostrFaceLogo from "./NostrFaceLogo";
import UserAvatar from "./UserAvatar";
import SocialDistanceBadge from "./SocialDistanceBadge";
import { openCommandPalette } from "./CommandPalette";
import { LocaleToggle } from "./LocaleToggle";
import { useT } from "../lib/i18n";
import { isTabActive } from "../lib/tabActivity";

type NavMenuId = "explore" | "contribute" | "docs";

interface NavDropdownItem {
  to: string;
  labelKey: string;
  descKey: string;
  icon: ReactNode;
  match: (pathname: string, search: string) => boolean;
}

interface NavDropdownGroup {
  id: NavMenuId;
  labelKey: string;
  items: NavDropdownItem[];
}

const DIRECT_NAV_ITEMS = [
  { to: "/models", labelKey: "shell.nav.models", end: false },
  { to: "/datasets", labelKey: "shell.nav.datasets", end: false },
];

const NAV_DROPDOWNS: NavDropdownGroup[] = [
  {
    id: "explore",
    labelKey: "shell.nav.explore",
    items: [
      {
        to: "/trending",
        labelKey: "shell.nav.trending",
        descKey: "shell.nav.desc.trending",
        icon: <Flame className="w-3.5 h-3.5 text-warn shrink-0" aria-hidden="true" />,
        match: (p) => p === "/trending",
      },
      {
        to: "/spaces",
        labelKey: "shell.nav.spaces",
        descKey: "shell.nav.desc.spaces",
        icon: <Globe className="w-3.5 h-3.5 text-primary shrink-0" aria-hidden="true" />,
        match: (p) => p === "/spaces" || p === "/explorer/spaces",
      },
      {
        to: "/patches",
        labelKey: "shell.nav.patches",
        descKey: "shell.nav.desc.patches",
        icon: <QrCode className="w-3.5 h-3.5 text-ok shrink-0" aria-hidden="true" />,
        match: (p) => p === "/patches",
      },
      {
        to: "/families",
        labelKey: "shell.nav.families",
        descKey: "shell.nav.desc.families",
        icon: <Layers className="w-3.5 h-3.5 text-info shrink-0" aria-hidden="true" />,
        match: (p) => p === "/families" || p.startsWith("/families/"),
      },
      {
        to: "/discover/3d",
        labelKey: "shell.nav.forest3d",
        descKey: "shell.nav.desc.forest3d",
        icon: <GitBranch className="w-3.5 h-3.5 text-primary shrink-0" aria-hidden="true" />,
        match: (p, s) =>
          p === "/discover/3d" || (p === "/discover" && new URLSearchParams(s).get("view") === "tree"),
      },
      {
        to: "/swarm/3d",
        labelKey: "shell.nav.galaxy3d",
        descKey: "shell.nav.desc.galaxy3d",
        icon: <Orbit className="w-3.5 h-3.5 text-primary shrink-0" aria-hidden="true" />,
        match: (p) => p === "/swarm/3d",
      },
      {
        to: "/swarm",
        labelKey: "shell.nav.swarm",
        descKey: "shell.nav.desc.swarm",
        icon: <Activity className="w-3.5 h-3.5 text-ok shrink-0" aria-hidden="true" />,
        match: (p) => p === "/swarm",
      },
    ],
  },
  {
    id: "contribute",
    labelKey: "shell.nav.contribute",
    items: [
      {
        to: "/seed",
        labelKey: "shell.nav.seed",
        descKey: "shell.nav.desc.seed",
        icon: <HeartHandshake className="w-3.5 h-3.5 text-ok shrink-0" aria-hidden="true" />,
        match: (p) => p === "/seed",
      },
      {
        to: "/archive",
        labelKey: "shell.nav.archive",
        descKey: "shell.nav.desc.archive",
        icon: <ArchiveIcon className="w-3.5 h-3.5 text-primary shrink-0" aria-hidden="true" />,
        match: (p) => p === "/archive",
      },
      {
        to: "/publish",
        labelKey: "shell.nav.publish",
        descKey: "shell.nav.desc.publish",
        icon: <Upload className="w-3.5 h-3.5 text-info shrink-0" aria-hidden="true" />,
        match: (p) => p === "/publish",
      },
      {
        to: "/donate",
        labelKey: "shell.footer.donate",
        descKey: "shell.nav.desc.donate",
        icon: <Heart className="w-3.5 h-3.5 text-warn shrink-0" aria-hidden="true" />,
        match: (p) => p === "/donate" || p === "/donation",
      },
    ],
  },
  {
    id: "docs",
    labelKey: "shell.nav.docs",
    items: [
      {
        to: "/cli",
        labelKey: "shell.nav.cli",
        descKey: "shell.nav.desc.cli",
        icon: <Terminal className="w-3.5 h-3.5 text-primary shrink-0" aria-hidden="true" />,
        match: (p) => p === "/cli",
      },
      {
        to: "/guides",
        labelKey: "shell.nav.guides",
        descKey: "shell.nav.desc.guides",
        icon: <BookOpen className="w-3.5 h-3.5 text-info shrink-0" aria-hidden="true" />,
        match: (p) => p === "/guides" || p.startsWith("/guides/"),
      },
      {
        to: "/persistence",
        labelKey: "shell.footer.persistence",
        descKey: "shell.nav.desc.persistence",
        icon: <ShieldCheck className="w-3.5 h-3.5 text-warn shrink-0" aria-hidden="true" />,
        match: (p) => p === "/persistence",
      },
    ],
  },
];

export default function TopNavBar() {
  const t = useT();
  const [identity, setIdentity] = useState<string | null>(null);
  const [nip07, setNip07] = useState(false);
  const [relayStats, setRelayStats] = useState<{ online: number; total: number; checking: boolean }>({
    online: 0,
    total: loadRelays().length,
    checking: true,
  });
  const [mobileOpen, setMobileOpen] = useState(false);
  const [openMenu, setOpenMenu] = useState<NavMenuId | null>(null);
  const navRef = useRef<HTMLElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const { resolved, toggleQuick } = useTheme();
  const chatUi = usePublicChatUiState();
  const location = useLocation();
  const sg = useSocialGraph();
  const myProfile = useProfile(identity);
  const myRelation = identity ? getSocialRelation(identity) : null;
  const myExplicitName = myProfile?.name ?? null;
  const myLabel = identity ? myExplicitName || coolName(identity) : "";
  const myNpub = identity ? toNpub(identity) : "";
  void sg.version;

  useEffect(() => {
    setMobileOpen(false);
    setOpenMenu(null);
  }, [location.pathname, location.search]);

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (navRef.current && !navRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenMenu(null);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenu]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    };
  }, []);

  const cancelCloseTimer = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const scheduleCloseMenu = () => {
    cancelCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      setOpenMenu(null);
      closeTimerRef.current = null;
    }, 120);
  };

  useEffect(() => {
    let cancelled = false;
    const resolveIdentity = async () => {
      const has = isNip07Available();
      setNip07(has);
      if (has) {
        try {
          const pk = await (globalThis as any).nostr.getPublicKey();
          if (!cancelled && pk) {
            setIdentity(pk);
            setSocialGraphViewer(pk, "nip07");
            return;
          }
        } catch {
          /* user rejected */
        }
      }
      try {
        const { pubkey } = loadOrCreateLocalKey();
        if (!cancelled) {
          setIdentity(pubkey);
          setSocialGraphViewer(isImportedLocalKey() ? pubkey : null, "local");
        }
      } catch {
        if (!cancelled) setSocialGraphViewer(null);
      }
    };
    resolveIdentity();
    const poll = setInterval(() => {
      if (!isTabActive()) return;
      void resolveIdentity();
    }, 3000);
    return () => {
      cancelled = true;
      clearInterval(poll);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const probeAll = async () => {
      const relays = loadRelays();
      if (!cancelled) {
        setRelayStats((s) => ({
          online: Math.min(s.online, relays.length),
          total: relays.length,
          checking: true,
        }));
      }
      const results = await Promise.all(relays.map((u) => probeRelay(u, 5000)));
      if (!cancelled) {
        setRelayStats({
          online: results.filter(Boolean).length,
          total: relays.length,
          checking: false,
        });
      }
    };
    probeAll();
    const onChanged = () => {
      probeAll();
    };
    const onActivity = (ev: Event) => {
      const detail = (ev as CustomEvent<{ online: number; total: number }>).detail;
      if (!detail || cancelled) return;
      const configuredTotal = loadRelays().length;
      if (configuredTotal <= 0 || detail.total !== configuredTotal) return;
      setRelayStats((prev) => ({
        online: Math.min(configuredTotal, Math.max(Math.min(prev.online, configuredTotal), detail.online)),
        total: configuredTotal,
        checking: false,
      }));
    };
    window.addEventListener(RELAYS_CHANGED_EVENT, onChanged);
    window.addEventListener(RELAY_ACTIVITY_EVENT, onActivity);
    return () => {
      cancelled = true;
      window.removeEventListener(RELAYS_CHANGED_EVENT, onChanged);
      window.removeEventListener(RELAY_ACTIVITY_EVENT, onActivity);
    };
  }, []);

  const relayDot = relayStats.checking
    ? "connecting"
    : relayStats.online === 0
      ? "offline"
      : relayStats.online < relayStats.total
        ? "connecting"
        : "online";

  const params = new URLSearchParams(location.search);
  const isDiscoverDataset =
    location.pathname === "/discover" && params.get("type") === "dataset";
  const isDiscoverTree =
    location.pathname === "/discover" && params.get("view") === "tree";

  const isNavActive = (to: string, routerActive: boolean) => {
    if (to === "/models") {
      return routerActive || (location.pathname === "/discover" && !isDiscoverDataset && !isDiscoverTree);
    }
    if (to === "/datasets") {
      return routerActive || (isDiscoverDataset && !isDiscoverTree);
    }
    return routerActive;
  };
  const isGroupActive = (group: NavDropdownGroup) =>
    group.items.some((item) => item.match(location.pathname, location.search));

  const isSettingsActive = location.pathname.startsWith("/settings");
  const identityLabel = identity
    ? t("shell.nav.identityTitle", {
        name: myLabel,
        source: nip07 ? "NIP-07" : t("shell.nav.localKey"),
        npub: myNpub,
      })
    : "";

  const linkCls = (to: string) => ({ isActive }: { isActive: boolean }) =>
    `ow-nav-link inline-flex items-center h-14 px-2.5 font-mono text-xs font-medium tracking-wide whitespace-nowrap transition-colors ${
      isNavActive(to, isActive) ? "text-primary font-semibold" : "text-ink-dim hover:text-ink"
    }`;

  return (
    <header className="sticky top-0 z-30 border-b border-edge bg-panel/95 backdrop-blur">
      <div className="mx-auto max-w-[1440px] px-3 sm:px-6 h-14 flex items-center gap-2 sm:gap-4 min-w-0">
        {/* Brand */}
        <Link to="/" aria-label={t("shell.nav.homeAria")} className="nf-brand flex items-center gap-2.5 min-w-0 group">
          <NostrFaceLogo size={28} className="ow-glow rounded shrink-0" />
          <span className="font-display text-base font-bold tracking-tight text-ink truncate">
            NostrFace
          </span>
          <span className="hidden sm:inline-flex items-center rounded border border-edge-strong bg-panel-subtle px-1.5 py-0.5 font-mono text-[10px] text-primary font-semibold">
            .co
          </span>
        </Link>

        {/* Primary nav (desktop): 5 clean top-level slots */}
        <nav
          ref={navRef}
          className="hidden lg:flex items-center gap-1 ml-2"
          aria-label={t("shell.nav.primaryAria")}
        >
          {DIRECT_NAV_ITEMS.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.end} className={linkCls(item.to)}>
              {t(item.labelKey)}
            </NavLink>
          ))}

          {NAV_DROPDOWNS.map((group) => {
            const active = isGroupActive(group);
            const open = openMenu === group.id;
            return (
              <div
                key={group.id}
                className="relative"
                onMouseEnter={() => {
                  cancelCloseTimer();
                  setOpenMenu(group.id);
                }}
                onMouseLeave={scheduleCloseMenu}
              >
                <button
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={open}
                  onClick={() => {
                    cancelCloseTimer();
                    setOpenMenu((cur) => (cur === group.id ? null : group.id));
                  }}
                  className={`ow-nav-link inline-flex items-center gap-1 h-14 px-2.5 font-mono text-xs font-medium tracking-wide whitespace-nowrap transition-colors cursor-pointer ${
                    active || open ? "text-primary font-semibold" : "text-ink-dim hover:text-ink"
                  }`}
                >
                  <span>{t(group.labelKey)}</span>
                  <ChevronDown
                    className={`w-3 h-3 transition-transform ${open ? "rotate-180 text-primary" : "opacity-70"}`}
                    aria-hidden="true"
                  />
                </button>

                {open && (
                  <div
                    role="menu"
                    aria-label={t(group.labelKey)}
                    onKeyDown={(e) => {
                      const items = Array.from(
                        e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'),
                      );
                      if (items.length === 0) return;
                      const cur = items.indexOf(document.activeElement as HTMLElement);
                      if (e.key === "ArrowDown") {
                        e.preventDefault();
                        items[(cur + 1) % items.length]?.focus();
                      } else if (e.key === "ArrowUp") {
                        e.preventDefault();
                        items[(cur - 1 + items.length) % items.length]?.focus();
                      } else if (e.key === "Home") {
                        e.preventDefault();
                        items[0]?.focus();
                      } else if (e.key === "End") {
                        e.preventDefault();
                        items[items.length - 1]?.focus();
                      }
                    }}
                    className="absolute left-0 top-[calc(100%-4px)] z-50 min-w-[250px] rounded border border-edge-strong bg-panel/98 backdrop-blur-md shadow-xl p-1.5 space-y-0.5"
                  >
                    {group.items.map((item) => {
                      const itemActive = item.match(location.pathname, location.search);
                      return (
                        <Link
                          key={item.to}
                          to={item.to}
                          role="menuitem"
                          onClick={() => setOpenMenu(null)}
                          className={`flex items-start gap-2.5 rounded px-2.5 py-2 transition-colors ${
                            itemActive
                              ? "bg-primary-tint/80 text-primary"
                              : "text-ink hover:bg-panel-elevated"
                          }`}
                        >
                          <span className="mt-0.5">{item.icon}</span>
                          <span className="min-w-0">
                            <span className="block font-mono text-xs font-semibold leading-tight">
                              {t(item.labelKey)}
                            </span>
                            <span className="block font-mono text-[10px] text-ink-faint leading-snug mt-0.5">
                              {t(item.descKey)}
                            </span>
                          </span>
                        </Link>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </nav>

        {/* Right utilities */}
        <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={openCommandPalette}
            className="inline-flex items-center gap-2 rounded border border-edge bg-panel-subtle px-2.5 py-1.5 font-mono text-[11px] text-ink-dim hover:border-primary/60 hover:text-ink transition-colors cursor-pointer"
            title={t("shell.nav.searchTitle")}
            aria-label={t("shell.nav.searchAria")}
          >
            <SearchIcon className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
            <span className="hidden md:inline">{t("shell.nav.search")}</span>
            <kbd className="hidden sm:inline-flex items-center rounded border border-edge-strong bg-panel px-1 py-0.5 text-[10px] text-ink-faint leading-none">
              /
            </kbd>
          </button>

          <Link
            to="/donate"
            className={`hidden xl:inline-flex items-center gap-1.5 rounded border px-2 py-1.5 font-mono text-[11px] transition-colors ${
              location.pathname === "/donate" || location.pathname === "/donation"
                ? "border-warn bg-warn-tint text-warn"
                : "border-edge bg-panel-subtle text-ink-dim hover:border-warn/60 hover:text-warn"
            }`}
            title={t("shell.nav.desc.donate")}
          >
            <Heart className="w-3.5 h-3.5 text-warn" aria-hidden="true" />
            <span>{t("shell.footer.donate")}</span>
          </Link>

          <button
            type="button"
            onClick={togglePublicChat}
            aria-expanded={chatUi.isOpen}
            aria-label={chatUi.isOpen ? t("chat.nav.closeAria") : t("chat.nav.openAria")}
            title={chatUi.isOpen ? t("chat.nav.closeAria") : t("chat.nav.openAria")}
            className={`relative inline-flex items-center gap-1.5 rounded border px-2 py-1.5 font-mono text-[11px] transition-colors cursor-pointer ${
              chatUi.isOpen
                ? "border-primary bg-primary-tint text-primary"
                : "border-edge bg-panel-subtle text-ink-dim hover:border-primary/60 hover:text-ink"
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
            <span className="hidden xl:inline">{t("chat.nav.button")}</span>
            {!chatUi.isOpen && chatUi.unreadCount > 0 && (
              <span
                className="inline-flex min-w-[16px] items-center justify-center rounded-full bg-primary px-1 py-0.5 text-[9px] font-bold leading-none text-on-primary"
                aria-label={t("chat.nav.unreadAria", { count: chatUi.unreadCount })}
              >
                {chatUi.unreadCount > 99 ? "99+" : chatUi.unreadCount}
              </span>
            )}
          </button>

          <Link
            to="/settings#relays"
            className="hidden lg:inline-flex items-center gap-2 rounded border border-edge bg-panel-subtle px-2.5 py-1.5 font-mono text-[11px] text-ink-dim hover:border-edge-strong hover:text-ink transition-colors"
            title={t("shell.nav.relaysTitle", { online: relayStats.online, total: relayStats.total })}
          >
            <StatusDot state={relayDot} />
            <span className="whitespace-nowrap">
              {relayStats.online}/{relayStats.total}
              <span className="hidden sm:inline"> {t("shell.nav.relays")}</span>
            </span>
          </Link>

          {identity && (
            <Link
              to="/settings#keys"
              className="hidden sm:inline-flex items-center gap-1.5 rounded border border-edge bg-panel-subtle px-1.5 py-1 font-mono text-[11px] text-ink-dim hover:border-edge-strong hover:text-ink transition-colors"
              title={identityLabel}
              aria-label={identityLabel}
            >
              <UserAvatar
                pubkey={identity}
                picture={myProfile?.picture}
                name={myLabel}
                size={18}
              />
              {myRelation && <SocialDistanceBadge relation={myRelation} size={13} />}
              {nip07 && (
                <span className="rounded bg-ok-tint text-ok px-1 text-[9px] font-semibold shrink-0">
                  NIP-07
                </span>
              )}
            </Link>
          )}

          <Link
            to="/settings"
            className={`hidden lg:inline-flex items-center justify-center w-8 h-8 rounded border transition-colors ${
              isSettingsActive
                ? "border-primary bg-primary-tint text-primary"
                : "border-edge bg-panel-subtle text-ink-dim hover:border-primary hover:text-primary"
            }`}
            aria-label={t("shell.nav.settingsAria")}
            title={t("shell.nav.settingsAria")}
          >
            <SettingsIcon className="w-4 h-4" aria-hidden="true" />
          </Link>

          <a
            href="https://github.com/nostrface/nostrface"
            target="_blank"
            rel="noopener noreferrer"
            className="hidden lg:inline-flex items-center justify-center w-8 h-8 rounded border border-edge bg-panel-subtle text-ink-dim hover:border-primary hover:text-primary transition-colors"
            aria-label={t("shell.nav.githubAria")}
            title="github.com/nostrface/nostrface"
          >
            <svg viewBox="0 0 24 24" className="w-4 h-4 fill-current" aria-hidden="true">
              <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.7-3.88-1.54-3.88-1.54-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.71 1.26 3.37.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.68 0-1.25.45-2.28 1.19-3.08-.12-.29-.52-1.46.11-3.04 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.78 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.58.23 2.75.11 3.04.74.8 1.19 1.83 1.19 3.08 0 4.41-2.69 5.39-5.26 5.67.42.36.79 1.06.79 2.14 0 1.55-.01 2.8-.01 3.18 0 .31.21.67.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
            </svg>
          </a>

          <LocaleToggle tone="chrome" />

          <button
            type="button"
            onClick={toggleQuick}
            className="inline-flex items-center justify-center w-8 h-8 rounded border border-edge bg-panel-subtle text-ink-dim hover:border-primary hover:text-primary transition-colors cursor-pointer"
            aria-label={resolved === "dark" ? t("shell.nav.themeLight") : t("shell.nav.themeDark")}
            title={resolved === "dark" ? t("shell.nav.themeLight") : t("shell.nav.themeDark")}
          >
            {resolved === "dark" ? (
              <Sun className="w-4 h-4" aria-hidden="true" />
            ) : (
              <Moon className="w-4 h-4" aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            onClick={() => setMobileOpen((v) => !v)}
            className="lg:hidden inline-flex shrink-0 items-center justify-center w-8 h-8 rounded border border-edge bg-panel-subtle text-ink-dim hover:text-ink cursor-pointer"
            aria-label={mobileOpen ? t("shell.nav.menuClose") : t("shell.nav.menuOpen")}
            aria-expanded={mobileOpen}
            aria-controls="mobile-primary-nav"
          >
            {mobileOpen ? (
              <X className="w-4 h-4" aria-hidden="true" />
            ) : (
              <Menu className="w-4 h-4" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {/* Mobile navigation drawer */}
      {mobileOpen && (
        <nav
          id="mobile-primary-nav"
          aria-label={t("shell.nav.mobileAria")}
          className="lg:hidden border-t border-edge bg-panel px-4 py-3 space-y-2 max-h-[calc(100dvh-56px)] overflow-y-auto"
        >
          <div className="space-y-1">
            {DIRECT_NAV_ITEMS.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  `block rounded px-3 py-2 font-mono text-xs font-semibold uppercase tracking-wider ${
                    isNavActive(item.to, isActive)
                      ? "bg-primary-tint text-primary border border-primary/40"
                      : "text-ink-dim hover:bg-panel-elevated hover:text-ink"
                  }`
                }
              >
                {t(item.labelKey)}
              </NavLink>
            ))}
          </div>

          {NAV_DROPDOWNS.map((group) => (
            <div key={group.id} className="pt-2 border-t border-edge/70 space-y-1">
              <div className="px-3 py-1 font-mono text-[10px] font-semibold uppercase tracking-widest text-ink-faint">
                {t(group.labelKey)}
              </div>
              {group.items.map((item) => {
                const active = item.match(location.pathname, location.search);
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    className={`flex items-center gap-2 rounded px-3 py-2 font-mono text-xs font-semibold uppercase tracking-wider ${
                      active
                        ? "bg-primary-tint text-primary border border-primary/40"
                        : "text-ink-dim hover:bg-panel-elevated hover:text-ink"
                    }`}
                  >
                    {item.icon}
                    <span>{t(item.labelKey)}</span>
                  </Link>
                );
              })}
            </div>
          ))}

          <div className="pt-2 border-t border-edge/70 space-y-1">
            <button
              type="button"
              onClick={() => {
                setMobileOpen(false);
                togglePublicChat();
              }}
              className={`flex w-full items-center justify-between rounded px-3 py-2 font-mono text-xs font-semibold uppercase tracking-wider cursor-pointer ${
                chatUi.isOpen
                  ? "bg-primary-tint text-primary border border-primary/40"
                  : "text-ink-dim hover:bg-panel-elevated hover:text-ink"
              }`}
            >
              <span className="inline-flex items-center gap-2">
                <MessageSquare className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                <span>{t("chat.nav.button")}</span>
              </span>
              {chatUi.unreadCount > 0 && (
                <span className="rounded-full bg-primary px-1.5 py-0.5 text-[10px] font-bold text-on-primary">
                  {chatUi.unreadCount > 99 ? "99+" : chatUi.unreadCount}
                </span>
              )}
            </button>
            <Link
              to="/settings#relays"
              className="flex items-center gap-2 rounded px-3 py-2 font-mono text-xs font-semibold uppercase tracking-wider text-ink-dim hover:bg-panel-elevated hover:text-ink"
            >
              <StatusDot state={relayDot} />
              <span>
                {relayStats.online}/{relayStats.total} {t("shell.nav.relays")}
              </span>
            </Link>
            <NavLink
              to="/settings"
              className={({ isActive }) =>
                `block rounded px-3 py-2 font-mono text-xs font-semibold uppercase tracking-wider ${
                  isActive
                    ? "bg-primary-tint text-primary border border-primary/40"
                    : "text-ink-dim hover:bg-panel-elevated hover:text-ink"
                }`
              }
            >
              {t("shell.nav.settings")}
            </NavLink>
            {identity && (
              <Link
                to="/settings#keys"
                className="flex items-center gap-2 rounded px-3 py-2 font-mono text-[11px] text-ink-dim border-t border-edge mt-2 pt-2.5"
                title={t("shell.nav.identityShort", { name: myLabel, npub: myNpub })}
              >
                <UserAvatar
                  pubkey={identity}
                  picture={myProfile?.picture}
                  name={myLabel}
                  size={18}
                />
                <span className={`truncate ${myExplicitName ? "text-ink font-medium" : "italic opacity-80"}`}>
                  {myLabel}
                </span>
                {myRelation && <SocialDistanceBadge relation={myRelation} size={13} />}
                {nip07 && <span className="text-ok shrink-0">NIP-07</span>}
              </Link>
            )}
          </div>
        </nav>
      )}
    </header>
  );
}
