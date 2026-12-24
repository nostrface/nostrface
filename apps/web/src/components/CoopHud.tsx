/**
 * Co-explore HUD — technical plan v1.1 §3.13 (Idea 13, 多人共游).
 *
 * Thin glassmorphic React overlay (same pattern as SoundHudToggle / QuestHud:
 * rounded border + backdrop-blur + font-mono). All protocol state lives in
 * lib/multiplayer.ts; this component only renders the opt-in toggle, the
 * live peer count, the temporary rescue-squad controls and the rally button
 * (camera fly to squad centroid, delegated to the scene via onRally).
 *
 * Mount once per scene (Swarm3D.tsx / CatalogTree.tsx) inside the existing
 * HUD overlay; the scene passes its CoopClient and an onRally callback that
 * eases the camera to the centroid. No scene logic changes required.
 */

import { useEffect, useState } from "react";
import { t, useLocale } from "../lib/i18n";
import type { CoopClient, CoopPeer } from "../lib/multiplayer";

export interface CoopHudProps {
  client: CoopClient;
 /** Called with the squad centroid when 集合 is pressed (scene eases camera there). */
  onRally?: (centroid: [number, number, number]) => void;
 /** Called when the viewer clicks the live peer badge to fly over to another explorer. */
  onVisitPeer?: (peer: CoopPeer) => void;
 /** Called when the viewer emits a Journey-style light ripple wave. */
  onWave?: () => void;
 /** §3.3 有趣标记 — infohash of the currently focused model, if any. */
  focusedHash?: string | null;
 /** Position the light-theme variant like the CatalogTree HUD. */
  daylight?: boolean;
  className?: string;
}

export function CoopHud({
  client,
  onRally,
  onVisitPeer,
  onWave,
  focusedHash,
  daylight = false,
  className = "absolute bottom-16 right-3 z-30",
}: CoopHudProps) {
  useLocale(); // re-render on locale switch
  const [enabled, setEnabled] = useState(client.isEnabled());
  const [, setTick] = useState(0);
  const [joinId, setJoinId] = useState("");
  const [visitCursor, setVisitCursor] = useState(0);

  useEffect(() => {
    setEnabled(client.isEnabled());
    const unsub = client.subscribe?.(() => {
      setEnabled(client.isEnabled());
      setTick((x) => x + 1);
    });
    return () => {
      unsub?.();
    };
  }, [client]);

  const enabledNow = enabled;
  const squad = enabledNow ? client.squad() : null;
  const livePeers = enabledNow ? client.peers() : [];
  const peerCount = livePeers.length;
  const canRally = !!squad && squad.members.length >= 1 && client.rallyCentroid() !== null;

  const visitNextPeer = () => {
    if (livePeers.length === 0 || !onVisitPeer) return;
    const target = livePeers[visitCursor % livePeers.length];
    setVisitCursor((c) => c + 1);
    onVisitPeer(target);
  };

  const wave = () => {
    client.sendPulse?.();
    onWave?.();
  };

  const toggle = () => {
    const next = !enabledNow;
    client.setEnabled(next);
    setEnabled(next);
    setTick((x) => x + 1);
  };

  const createSquad = () => {
    client.createSquad();
    setTick((x) => x + 1);
  };

  const leaveSquad = () => {
    client.leaveSquad();
    setTick((x) => x + 1);
  };

 // §3.2/§3.13 小队加入: join an existing squad by group id
  const joinSquad = () => {
    const id = joinId.trim();
    if (!id) return;
    client.joinSquad(id);
    setJoinId("");
    setTick((x) => x + 1);
  };

 // §3.3 有趣标记: broadcast the focused model as interesting (ephemeral)
  const markInteresting = () => {
    if (!focusedHash) return;
    client.markInteresting(focusedHash);
  };

  const rally = () => {
    const centroid = client.rallyCentroid();
    if (centroid) onRally?.(centroid);
  };

  const hudBg = daylight
    ? "bg-[#0d1f1a]/82 border-white/20 text-slate-100"
    : "bg-[#05131b]/82 border-white/15 text-slate-100";

  return (
    <div className={`rounded border backdrop-blur-md px-3 py-2 font-mono text-xs flex flex-col gap-1.5 ${hudBg} ${className}`}>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={toggle}
          aria-pressed={enabledNow}
          aria-label={enabledNow ? t("coop.disable") : t("coop.enable")}
          title={enabledNow ? t("coop.disableTitle") : t("coop.enableTitle")}
          className={`inline-flex items-center gap-1 rounded border px-2 py-1 hover:border-emerald-400 hover:text-emerald-300 transition-colors cursor-pointer ${
            enabledNow ? "border-emerald-400/60 text-emerald-300" : "border-white/20"
          }`}
        >
          <span aria-hidden="true">{enabledNow ? "🛰️" : "🌑"}</span>
          {enabledNow ? t("coop.disable") : t("coop.enable")}
        </button>
        {enabledNow && (
          peerCount > 0 && onVisitPeer ? (
            <button
              type="button"
              onClick={visitNextPeer}
              aria-label="Fly to another explorer"
              title="Click to fly over to another live explorer in the forest"
              className="inline-flex items-center gap-1 rounded border border-emerald-400/50 bg-emerald-500/15 px-2 py-1 text-emerald-200 hover:bg-emerald-500/30 transition-colors cursor-pointer"
            >
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" aria-hidden="true" />
              <span>{peerCount + 1} live</span>
            </button>
          ) : (
            <span className="inline-flex items-center gap-1 text-slate-300" title={t("coop.peerCountTitle")}>
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-400/80" aria-hidden="true" />
              👥 {peerCount}
            </span>
          )
        )}
        {enabledNow && onWave && (
          <button
            type="button"
            onClick={wave}
            aria-label="Send light ripple wave"
            title="Emit a glowing light ripple across the forest (shortcut: G)"
            className="rounded border border-white/20 px-2 py-1 hover:border-cyan-300 hover:text-cyan-200 transition-colors cursor-pointer"
          >
            ✨ Wave
          </button>
        )}
        {enabledNow && (
          <button
            type="button"
            onClick={markInteresting}
            disabled={!focusedHash}
            aria-label={t("coop.markInteresting")}
            title={focusedHash ? t("coop.markInterestingTitle") : t("coop.needTree")}
            className="rounded border border-white/20 px-2 py-1 hover:border-emerald-400 hover:text-emerald-300 disabled:opacity-40 disabled:hover:border-white/20 disabled:hover:text-slate-100 transition-colors cursor-pointer"
          >
            📌 {t("coop.interesting")}
          </button>
        )}
      </div>
      {enabledNow && (
        <div className="flex items-center gap-1.5">
          {squad ? (
            <>
              <span className="text-slate-300" title={t("coop.squadTitle", { id: squad.groupId.slice(0, 8), count: squad.members.length })}>
                🚩 {t("coop.squadCount", { count: squad.members.length + 1 })}
              </span>
              <button
                type="button"
                onClick={rally}
                disabled={!canRally}
                aria-label={t("coop.rallyAria")}
                title={t("coop.rallyTitle")}
                className="rounded border border-white/20 px-2 py-1 hover:border-amber-400 hover:text-amber-300 disabled:opacity-40 disabled:hover:border-white/20 disabled:hover:text-slate-100 transition-colors cursor-pointer"
              >
                {t("coop.rally")}
              </button>
              <button
                type="button"
                onClick={leaveSquad}
                aria-label={t("coop.leaveAria")}
                className="rounded border border-white/20 px-2 py-1 hover:border-rose-400 hover:text-rose-300 transition-colors cursor-pointer"
              >
                {t("coop.leave")}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={createSquad}
                aria-label={t("coop.createSquadAria")}
                title={t("coop.createSquadTitle")}
                className="rounded border border-white/20 px-2 py-1 hover:border-amber-400 hover:text-amber-300 transition-colors cursor-pointer"
              >
                🚩 {t("coop.createSquad")}
              </button>
              <input
                value={joinId}
                onChange={(e) => setJoinId(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") joinSquad();
                }}
                placeholder={t("coop.joinPlaceholder")}
                aria-label={t("coop.joinInputAria")}
                className="w-24 rounded border border-white/20 bg-transparent px-1.5 py-1 text-[10px] text-slate-200 placeholder:text-slate-500"
              />
              <button
                type="button"
                onClick={joinSquad}
                disabled={!joinId.trim()}
                aria-label={t("coop.joinAria")}
                title={t("coop.joinTitle")}
                className="rounded border border-white/20 px-2 py-1 hover:border-amber-400 hover:text-amber-300 disabled:opacity-40 disabled:hover:border-white/20 disabled:hover:text-slate-100 transition-colors cursor-pointer"
              >
                {t("coop.join")}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}