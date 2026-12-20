/**
 * TopNavBar — OpenWeights v2 Terminal Archive.
 * Brand mark, semantic <nav> with aria-current="page" underline, live relay pool status pill,
 * npub identity chip, 2-state color-scheme toggle, and responsive mobile drawer.
 */
import { useEffect, useState } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { Menu, MessageSquare, Moon, Search as SearchIcon, Settings as SettingsIcon, Sun, X } from "lucide-react";
import { isImportedLocalKey, isNip07Available, loadOrCreateLocalKey } from "@nostrface/core";
import { loadRelays, probeRelay, RELAYS_CHANGED_EVENT } from "../lib/store";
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

const NAV_ITEMS = [
  { to: "/models", labelKey: "shell.nav.models", end: false },
  { to: "/datasets", labelKey: "shell.nav.datasets", end: false },
  { to: "/families", labelKey: "shell.nav.families", end: false },
  { to: "/swarm", labelKey: "shell.nav.swarm", end: false },
  { to: "/archive", labelKey: "shell.nav.archive", end: false },
  { to: "/publish", labelKey: "shell.nav.publish", end: false },
  { to: "/cli", labelKey: "shell.nav.cli", end: false },
  { to: "/guides", labelKey: "shell.nav.guides", end: false },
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
  }, [location.pathname, location.search]);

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
      if (!cancelled) setRelayStats((s) => ({ ...s, total: relays.length, checking: true }));
      const results = await Promise.all(relays.map((u) => probeRelay(u, 2500)));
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
    window.addEventListener(RELAYS_CHANGED_EVENT, onChanged);
    return () => {
      cancelled = true;
      window.removeEventListener(RELAYS_CHANGED_EVENT, onChanged);
    };
  }, []);

  const relayDot = relayStats.checking
    ? "connecting"
    : relayStats.online === 0
      ? "offline"
      : relayStats.online < relayStats.total
        ? "connecting"
        : "online";

  const isDiscoverDataset =
    location.pathname === "/discover" &&
    new URLSearchParams(location.search).get("type") === "dataset";
  const isNavActive = (to: string, routerActive: boolean) => {
    if (to === "/models") {
      return (
        routerActive ||
        location.pathname === "/discover/3d" ||
        (location.pathname === "/discover" && !isDiscoverDataset)
      );
    }
    if (to === "/datasets") {
      return routerActive || isDiscoverDataset;
    }
    return routerActive;
  };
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

        {/* Primary nav (desktop) */}
        <nav className="hidden lg:flex items-center gap-0.5 ml-2" aria-label={t("shell.nav.primaryAria")}>
          {NAV_ITEMS.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.end} className={linkCls(item.to)}>
              {t(item.labelKey)}
            </NavLink>
          ))}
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
          className="lg:hidden border-t border-edge bg-panel px-4 py-3 space-y-1"
        >
          {NAV_ITEMS.map((item) => (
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
        </nav>
      )}
    </header>
  );
}
