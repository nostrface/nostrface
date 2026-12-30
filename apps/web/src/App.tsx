/** App shell: React Router routes + shared TopNavBar + terminal grid background. */
import { lazy, Suspense, useEffect } from "react";
import { Link, Navigate, Route, Routes, useLocation } from "react-router-dom";
import TopNavBar from "./components/TopNavBar";
import CommandPalette from "./components/CommandPalette";
import PublicChatWidget from "./components/PublicChatWidget";
import NostrFaceLogo from "./components/NostrFaceLogo";
import Home from "./pages/Home";
import { isOnionOrigin } from "./lib/store";
import { warmSocialGraph } from "./lib/socialGraph";
import { isTabActive } from "./lib/tabActivity";
import { useT } from "./lib/i18n";
import pkg from "../package.json";

const APP_VERSION = `v${pkg.version}`;
const CHANGELOG_URL = "https://github.com/nostrface/nostrface/blob/main/CHANGELOG.md";

const Discover = lazy(() => import("./pages/Discover"));
const Trending = lazy(() => import("./pages/Trending"));
const Patches = lazy(() => import("./pages/Patches"));
const Spaces = lazy(() => import("./pages/Spaces"));
const Seed = lazy(() => import("./pages/Seed"));
const Families = lazy(() => import("./pages/Families"));
const FamilyDetail = lazy(() => import("./pages/FamilyDetail"));
const Search = lazy(() => import("./pages/Search"));
const ModelDetail = lazy(() => import("./pages/ModelDetail"));
const Archive = lazy(() => import("./pages/Archive"));
const Publish = lazy(() => import("./pages/Publish"));
const Settings = lazy(() => import("./pages/Settings"));
const Swarm = lazy(() => import("./pages/Swarm"));
const Swarm3D = lazy(() => import("./pages/Swarm3D"));
const Cli = lazy(() => import("./pages/Cli"));
const Guides = lazy(() => import("./pages/Guides"));
const Persistence = lazy(() => import("./pages/Persistence"));
const Mirrors = lazy(() => import("./pages/Mirrors"));
const CliAuth = lazy(() => import("./pages/CliAuth"));
const Privacy = lazy(() => import("./pages/Privacy"));
const Terms = lazy(() => import("./pages/Terms"));
const Donate = lazy(() => import("./pages/Donate"));
const Profile = lazy(() => import("./pages/Profile"));

function isSaveDataConnection(): boolean {
  if (typeof navigator === "undefined") return false;
  const conn = (navigator as unknown as { connection?: { saveData?: boolean } }).connection;
  return Boolean(conn?.saveData);
}

export default function App() {
  const t = useT();
  const { pathname, search } = useLocation();
  const isFullBleed =
    pathname === "/swarm/3d" ||
    pathname === "/discover/3d" ||
    (pathname === "/discover" && new URLSearchParams(search).get("view") === "tree");

  // Restore scroll position to top on route navigation
  useEffect(() => {
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, left: 0, behavior: "auto" });
    }
  }, [pathname]);

  // Defer 1.4 MB socialGraph.bin download + Schnorr verification until idle on active clearnet tabs
  useEffect(() => {
    if (isOnionOrigin() || isSaveDataConnection()) return;
    let cancelled = false;
    let idleHandle: number | null = null;
    let timerHandle: number | null = null;
    const trigger = () => {
      if (cancelled || !isTabActive()) return;
      void warmSocialGraph();
    };
    const schedule = () => {
      if (cancelled || !isTabActive()) return;
      const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
      if (typeof ric === "function") {
        idleHandle = ric(trigger, { timeout: 4000 });
      } else {
        timerHandle = window.setTimeout(trigger, 1800);
      }
    };
    const onVis = () => {
      if (isTabActive()) {
        document.removeEventListener("visibilitychange", onVis);
        schedule();
      }
    };
    if (isTabActive()) {
      schedule();
    } else if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVis);
    }
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVis);
      const cic = (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
      if (idleHandle !== null && typeof cic === "function") cic(idleHandle);
      if (timerHandle !== null) window.clearTimeout(timerHandle);
    };
  }, []);

  const routeFallback = (
    <main className="mx-auto max-w-[1440px] px-4 sm:px-6 py-12 font-mono text-xs text-ink-dim">
      {t("shell.loading3d")}
    </main>
  );

  return (
    <div className="min-h-screen bg-grid-terminal text-ink font-sans flex flex-col">
      <TopNavBar />
      <CommandPalette />
      <div className="flex-1 flex flex-col">
        <div className="flex-1">
          <Suspense fallback={routeFallback}>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/models" element={<Discover defaultType="model" />} />
            <Route path="/datasets" element={<Discover defaultType="dataset" />} />
            <Route path="/trending" element={<Trending />} />
            <Route path="/spaces" element={<Spaces />} />
            <Route path="/explorer/spaces" element={<Spaces />} />
            <Route path="/seed" element={<Seed />} />
            <Route path="/patches" element={<Patches />} />
            <Route path="/families" element={<Families />} />
            <Route path="/families/:familyId" element={<FamilyDetail />} />
            <Route path="/discover" element={<Discover />} />
            <Route path="/discover/3d" element={<Discover forceTree />} />
            <Route path="/search" element={<Search />} />
            <Route path="/model/:infohash" element={<ModelDetail />} />
            <Route path="/p/:id" element={<Profile />} />
            <Route path="/swarm" element={<Swarm />} />
            <Route
              path="/swarm/3d"
              element={
                <Suspense
                  fallback={
                    <main className="flex h-[calc(100dvh-56px)] items-center justify-center bg-[#050807] font-mono text-xs text-primary">
                      {t("shell.loading3d")}
                    </main>
                  }
                >
                  <Swarm3D />
                </Suspense>
              }
            />
            <Route path="/persistence" element={<Persistence />} />
            <Route path="/mirrors" element={<Mirrors />} />
            <Route path="/mirror" element={<Navigate to="/mirrors" replace />} />
            <Route path="/cli-auth" element={<CliAuth />} />
            <Route path="/archive" element={<Archive />} />
            <Route path="/publish" element={<Publish />} />
            <Route path="/cli" element={<Cli />} />
            <Route path="/guides" element={<Guides />} />
            <Route path="/guides/:slug" element={<Guides />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="/privacy" element={<Privacy />} />
            <Route path="/terms" element={<Terms />} />
            <Route path="/donate" element={<Donate />} />
            <Route path="/donation" element={<Donate />} />
            <Route path="/datasets/:org/:repo" element={<ModelDetail routeType="dataset" />} />
            <Route path="/models/:org/:repo" element={<ModelDetail routeType="model" />} />
            <Route path="/:org/:repo" element={<ModelDetail />} />
            <Route
              path="*"
              element={
                <main className="mx-auto max-w-xl px-4 py-20 text-center space-y-4">
                  <div className="font-mono text-xs uppercase tracking-widest text-primary">
                    {t("shell.notFound.code")}
                  </div>
                  <h1 className="font-display text-3xl font-bold text-ink">{t("shell.notFound.title")}</h1>
                  <p className="font-mono text-xs text-ink-dim">
                    {t("shell.notFound.body")}
                  </p>
                  <div className="flex items-center justify-center gap-3 pt-2">
                    <Link
                      to="/"
                      className="ow-btn-primary inline-flex items-center rounded bg-primary px-4 py-2 font-mono text-xs font-semibold uppercase tracking-wider text-on-primary hover:bg-primary-hover"
                    >
                      {t("shell.notFound.home")}
                    </Link>
                    <Link
                      to="/discover"
                      className="ow-btn-secondary inline-flex items-center rounded border border-edge-strong bg-panel-subtle px-4 py-2 font-mono text-xs font-semibold uppercase tracking-wider text-ink hover:border-primary hover:text-primary"
                    >
                      {t("shell.notFound.discover")}
                    </Link>
                  </div>
                </main>
              }
            />
          </Routes>
          </Suspense>
        </div>
        <PublicChatWidget isFullBleed={isFullBleed} />
      </div>
      {!isFullBleed && (
      <footer className="border-t border-edge bg-panel/80">
        <div className="mx-auto max-w-[1440px] px-4 sm:px-6 py-6 flex flex-col md:flex-row md:items-center md:justify-between gap-4 font-mono text-[11px] text-ink-faint">
          <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-2.5">
            <div className="flex items-center gap-2">
              <NostrFaceLogo size={20} />
              <span className="font-semibold text-ink">nostrface.co</span>
              <a
                href={CHANGELOG_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded border border-edge-strong bg-panel-subtle px-1.5 py-0.5 text-[10px] font-semibold text-primary hover:border-primary transition-colors"
                title={t("shell.footer.versionTitle", { version: APP_VERSION })}
              >
                {APP_VERSION}
              </a>
            </div>
            <span className="hidden sm:inline text-edge-strong">·</span>
            <span>{t("shell.footer.tagline")}</span>
          </div>
          <nav
            aria-label={t("shell.footer.aria")}
            className="flex items-center gap-x-3 sm:gap-x-4 gap-y-2 flex-wrap"
          >
            <a
              href="https://openarchiveprotocol.org/"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-primary transition-colors"
              title={t("shell.footer.oapTitle")}
            >
              {t("shell.footer.oap")}
            </a>
            <Link
              to="/persistence"
              className="hover:text-primary transition-colors"
              title={t("shell.footer.persistenceTitle")}
            >
              {t("shell.footer.persistence")}
            </Link>
            <Link to="/guides" className="hover:text-primary transition-colors">
              {t("shell.footer.guides")}
            </Link>
            <Link to="/donate" className="text-primary font-semibold hover:underline transition-colors">
              {t("shell.footer.donate")}
            </Link>
            <Link to="/privacy" className="hover:text-primary transition-colors">
              {t("shell.footer.privacy")}
            </Link>
            <Link to="/terms" className="hover:text-primary transition-colors">
              {t("shell.footer.terms")}
            </Link>
            <Link
              to="/mirrors"
              className="hover:text-primary transition-colors"
              title="Web mirrors (.co, .cx, Codeberg, Tor .onion, Nsite), Nostr relays, and code mirrors"
            >
              Mirrors
            </Link>
            <a
              href="https://github.com/nostrface/nostrface"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-primary transition-colors"
            >
              GitHub
            </a>
            <a
              href="https://app.ros.rip/nostr/p/npub14w4hlvvr3fa2v88dkyuczpm9r2azrxmeckp4avx8pdv2vak5vapq8fyd3c?chrome=0"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-primary transition-colors"
              title={t("shell.footer.nostrTitle")}
            >
              Nostr
            </a>
            <a
              href="https://x.com/nostrface"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-primary transition-colors"
              title={t("shell.footer.xTitle")}
            >
              X
            </a>
          </nav>
        </div>
      </footer>
      )}
    </div>
  );
}
