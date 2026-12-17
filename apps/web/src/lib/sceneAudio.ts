/**
 * Scene-audio adapter for the two 3D scenes — technical plan v1.1 §3.7
 * (Idea 7, 声音设计), built on the pure WebAudio engine in ./audio.ts.
 *
 * Responsibilities (shared by /swarm/3d and /discover/3d):
 *  - map per-frame scene state (camera distance, swarm health) onto the
 *    engine's spatial/ambience triggers (accent loudness + HRTF position,
 *    ambience activity) — the audio calls themselves are already no-ops
 *    while muted, so this module is zero-overhead before the user gesture;
 *  - expose interaction SFX passthrough (`playInteraction`) for UI feedback;
 *  - all sound is procedurally generated locally by WebAudio: this module
 *    never fetches files, never issues any network request (zero audio
 *    sources by design — no external or file-based track injection);
 *  - clean up on unmount. Repeated mounts never create duplicate engines:
 *    the engine is a module singleton (initAudioEngine is idempotent).
 *
 * Wiring (do NOT modify the scenes from this module):
 *  - HUD: render <SoundHudToggle/>; its click handler calls setAudioEnabled.
 *  - Scene build: `const audio = attachSceneAudio()` in the scene effect.
 *  - animate(): `audio.updateFrame({ sourcePosition, distance, seeders,
 *    totalSeeders })` where sourcePosition is the focused tree's world
 *    position minus the camera position, and seeders/totalSeeders come from
 *    the same health data the scene already uses (Swarm3D: useSwarmHealth /
 *    bucket counts; CatalogTree: seederMap.get(infoHash) / totalSeeders).
 *  - UI events: `audio.playInteraction("tap" | "confirm" | "dismiss")`.
 *  - Cleanup: `audio.dispose()` in the effect teardown.
 */

import {
  disposeAudioEngine,
  initAudioEngine,
  isAudioEnabled,
  playInteractionSfx,
  playParticleBlip,
  updateSpatialLoudness,
  setAmbienceActivity,
  type InteractionSfxKind,
  type Vec3,
} from "./audio";

export { playParticleBlip };

/* ------------------------------------------------------------------ */
/* Pure mappings (unit-testable, no AudioContext required)            */
/* ------------------------------------------------------------------ */

/**
 * Normalized ambience activity (0..1) from the swarm's total seeder flow,
 * per §3.7 ("氛围层 activity = counts.totalSeeders"). log-scaled so a few
 * seeders already raise it, saturating at ~40.
 */
export function activityFromTotalSeeders(totalSeeders: number): number {
  if (!Number.isFinite(totalSeeders) || totalSeeders <= 0) return 0;
  return Math.min(1, Math.log10(totalSeeders + 1) / Math.log10(41));
}

/**
 * Per-node loudness (0..1) from one node's seeder count, per §3.7
 * ("节点响度 = health.seeders"). log-scaled, saturating at ~10 seeders
 * (the immortal threshold).
 */
export function loudnessFromSeeders(seeders: number): number {
  if (!Number.isFinite(seeders) || seeders <= 0) return 0;
  return Math.min(1, Math.log10(seeders + 1) / 1.05);
}

/**
 * Distance attenuation (0..1) for the ambient accents: 1 at the source,
 * smoothly falling to 0 at {@link AMBIENT_AUDIBLE_RADIUS} world units.
 */
export const AMBIENT_AUDIBLE_RADIUS = 60;

export function distanceAttenuation(distance: number): number {
  if (!Number.isFinite(distance) || distance <= 0) return 1;
  const a = 1 - distance / AMBIENT_AUDIBLE_RADIUS;
  return a <= 0 ? 0 : a * a; // smooth quadratic falloff
}

/* ------------------------------------------------------------------ */
/* Scene handle                                                        */
/* ------------------------------------------------------------------ */

export interface SceneAudioFrame {
  skin?: import("./skins").SkinId;
  /** World position of the sound source relative to the camera listener. */
  sourcePosition: Vec3 | null;
  /** Camera-to-source distance in scene world units. */
  distance: number;
  /** Seeder count of the focus node (ModelHealth.seeders). */
  seeders: number;
  /** Total seeder flow across the swarm (ambience activity input). */
  totalSeeders: number;
}

export interface SceneAudioHandle {
  /** Call from the scene's animate() loop; all calls are engine no-ops while muted. */
  updateFrame(frame: SceneAudioFrame): void;
  /** One-shot procedural interaction SFX (no-op when muted). */
  playInteraction(kind?: InteractionSfxKind): void;
  /** Idempotent unmount cleanup: detaches the handle (engine is shared). */
  dispose(): void;
}

/**
 * Attach scene audio. Safe to call on every mount: the underlying engine is
 * a singleton (initAudioEngine is idempotent), so N mounts share one audio
 * graph and never duplicate sources.
 *
 * Lifecycle (goal): handles are reference-counted. When the LAST scene
 * handle is disposed (route leave / unmount / tab switch away from the 3D
 * view) the whole engine is released — all oscillator and gain nodes are stopped
 * and disconnected and the AudioContext is closed. Re-attaching with a
 * persisted opt-in (`openweights:audio` = "1") rebuilds a fresh engine, so
 * repeated enter/exit never accumulates nodes or contexts.
 */
let attachedSceneCount = 0;

export function attachSceneAudio(): SceneAudioHandle {
  let disposed = false;
  attachedSceneCount += 1;
  // restore a persisted opt-in on (re-)entry: leaves a closed engine after
  // route leave, so recreate it here instead of waiting for the next gesture
  if (isAudioEnabled()) {
    try {
      initAudioEngine();
    } catch {
      /* WebAudio unavailable — stay silent until a gesture can retry */
    }
  }
  return {
    updateFrame(frame: SceneAudioFrame): void {
      if (disposed) return;
      const loudness = loudnessFromSeeders(frame.seeders) * distanceAttenuation(frame.distance);
      updateSpatialLoudness(frame.sourcePosition, loudness);
      setAmbienceActivity(activityFromTotalSeeders(frame.totalSeeders), frame.skin);
    },
    playInteraction(kind: InteractionSfxKind = "tap"): void {
      if (disposed) return;
      playInteractionSfx(kind);
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      attachedSceneCount = Math.max(0, attachedSceneCount - 1);
      if (attachedSceneCount === 0) {
               // last scene gone: stop every source, disconnect every node, close ctx
        disposeAudioEngine();
      }
    },
  };
}

/** Reset the scene-handle refcount (tests only). */
export function __resetSceneAudioForTest(): void {
  attachedSceneCount = 0;
}