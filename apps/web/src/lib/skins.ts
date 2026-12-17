/**
 * Theme skin presets — technical plan v1.1 §3.6 (Idea 6 狂野视觉主题) and
 * §3.12 (主题皮肤包, same implementation, separate acceptance).
 *
 * Pure TypeScript module (no Three.js/React imports) so everything is
 * offline-testable, mirroring the swarm3d.ts palette-extraction pattern:
 *
 *   Forest 皮肤包: sunlit-forest (existing Sunlit), pandora-night (existing
 *   Pandora Night), cyber-mech-forest (赛博机械林), abyss-coral-forest
 *   (深海珊瑚林).
 *   Galaxy 皮肤包: orbital-dark (existing orbital galaxy default),
 *   nebula (太空星云), swarm-hive (虫群), circuit-board (电路板).
 *
 * Scene docking (wiring, done in the scene build useEffect — one read):
 *   - Forest (CatalogTree.tsx): pick the skin with `effectiveSkinId("forest",
 *     daylight)` / `resolveSkin(id, "forest")` once inside the existing scene
 *     build useEffect, then feed `def.texture` into the existing
 *     `createLeafTexture()` CanvasTexture routine (bark/leaf canvas colors,
 *     metalness/roughness, emissive circuit lines), `def.fog` into the
 *     FogExp2/shader fog uniforms, `def.sky`/`def.ground` into the sky dome
 *     and ground materials, `def.rolePalette` in place of
 *     `activeRolePalette` (ROLE_COLOR/PANDORA_COLOR), and `def.bloom` into
 *     the existing UnrealBloomPass params. Hot-swap = regenerate the
 *     CanvasTextures + update material/uniform colors; NO scene rebuild
 *     (acceptance §3.12).
 *   - Galaxy (Swarm3D.tsx): same single read via `effectiveSkinId("galaxy",
 *     …)` / `resolveSkin(id, "galaxy")`; apply `def.palette` (a
 *     Swarm3DPaletteConfig — fog/ambient/core/rim/bloom/node colors) to the
 *     scene materials, `def.nodeShape` to the node geometry, `def.nodeSizeDriver`
 *     (nebula uses `params` = ParsedModelEvent.params per §3.6 instead of
 *     totalSize) and `def.satelliteAttachment` (quant satellites per §3.6).
 *
 * Persistence: `openweights:sceneSkin` (localStorage, openweights:* prefix,
 * shared across both scenes per §3.6), cross-tab sync via the "storage"
 * event and in-tab sync via the "ow:scene-skin-change" custom event — the
 * same pattern as ./theme.ts and ./audio.ts.
 */
import type { Swarm3DPaletteConfig } from "./swarm3d";
import { DEFAULT_SWARM3D_PALETTE } from "./swarm3d";

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

export type SceneId = "forest" | "galaxy";

export type ForestSkinId =
  | "sunlit-forest"
  | "pandora-night"
  | "cyber-mech-forest"
  | "abyss-coral-forest";

export type GalaxySkinId =
  | "orbital-dark"
  | "nebula"
  | "swarm-hive"
  | "circuit-board";

export type SkinId = ForestSkinId | GalaxySkinId;

/** Canvas-draw routine selector consumed by the scene's texture builder. */
export type LeafTextureKind = "leaf-standard" | "circuit-leaf" | "coral-leaf";

export interface ForestTextureSpec {
  kind: LeafTextureKind;
  /** canvas gradient stops for the leaf/canopy texture (hex numbers) */
  leafColors: [number, number, number];
  /** trunk/bark canvas colors */
  barkColors: [number, number];
  /** emissive overlay (cyber circuit lines / bioluminescence); null = none */
  emissive: { color: number; strength: number } | null;
  metalness: number;
  roughness: number;
}

export interface ForestSkinDef {
  id: ForestSkinId;
  scene: "forest";
  /** short English label for HUD */
  label: string;
  /** Chinese label per plan §3.6/§3.12 */
  texture: ForestTextureSpec;
  fog: { color: number; density: number };
  sky: { top: number; bottom: number };
  ground: number;
  /** role colors keyed like CatalogTree activeRolePalette */
  rolePalette: Record<"base" | "derivative" | "quant" | "external", number>;
  bloom: { strength: number; radius: number; threshold: number };
}

export interface GalaxySkinDef {
  id: GalaxySkinId;
  scene: "galaxy";
  /** English label; localized names come from lib/i18n (`skin.<id>`). */
  label: string;
  /** full Swarm3DPaletteConfig applied to scene materials/fog/bloom */
  palette: Swarm3DPaletteConfig;
  nodeShape: "glow-sphere" | "hive-sphere" | "chip-box";
  /** §3.6 nebula: node size from ParsedModelEvent.params, not totalSize */
  nodeSizeDriver: "totalSize" | "params";
  /** §3.6 nebula: satellites hang quant versions instead of seeder count */
  satelliteAttachment: "seeder-satellites" | "quant-satellites";
  texture: "none";
}

export type SkinDef = ForestSkinDef | GalaxySkinDef;

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

/** Numeric hex (0xRRGGBB) → CSS hex string for CanvasTexture painting. */
export function hexCss(n: number): string {
  return `#${(n >>> 0).toString(16).padStart(6, "0")}`;
}

function isValidHex(n: unknown): boolean {
  return typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 0xffffff;
}

/* ------------------------------------------------------------------ */
/* §3.6 / §3.12 — the skin catalogue                                    */
/* ------------------------------------------------------------------ */

/** Forest "Sunlit" — mirrors CatalogTree's daylight palette (existing). */
const SUNLIT_FOREST: ForestSkinDef = {
  id: "sunlit-forest",
  scene: "forest",
  label: "Sunlit",
  texture: {
    kind: "leaf-standard",
    leafColors: [0x9fd48a, 0x6f9458, 0x3f6b3a],
    barkColors: [0x6b4f35, 0x3d2c1d],
    emissive: null,
    metalness: 0.0,
    roughness: 0.9,
  },
  fog: { color: 0x89adb0, density: 0.003 },
  sky: { top: 0x548bb4, bottom: 0xa2bfca },
  ground: 0x49683e,
  rolePalette: { base: 0x34d399, derivative: 0x38bdf8, quant: 0xc084fc, external: 0xfbbf24 },
  bloom: { strength: 0, radius: 0.3, threshold: 0.95 },
};

/** Keep at least 69% of tree contrast at 100 units even in heavy daylight rain. */
export function forestFogDensity(skin: ForestSkinDef, weatherDensity: number): number {
  if (skin.id !== "sunlit-forest") return weatherDensity;
  return Math.min(0.006, skin.fog.density + Math.max(0, weatherDensity - 0.0072) * 0.25);
}

/** Forest "Pandora Night" — mirrors CatalogTree night/pandora palette (existing). */
const PANDORA_NIGHT: ForestSkinDef = {
  id: "pandora-night",
  scene: "forest",
  label: "Pandora Night",
  texture: {
    kind: "leaf-standard",
    leafColors: [0x5effd8, 0x1f7a68, 0x0d3d34],
    barkColors: [0x1a2b26, 0x0a1411],
    emissive: { color: 0x5effd8, strength: 0.55 },
    metalness: 0.05,
    roughness: 0.75,
  },
  fog: { color: 0x051116, density: 0.0068 },
  sky: { top: 0x020512, bottom: 0x0a1a2e },
  ground: 0x091c18,
  rolePalette: { base: 0x5effd8, derivative: 0x38e8ff, quant: 0xf075ff, external: 0xffe066 },
  bloom: { strength: 0.42, radius: 0.4, threshold: 0.45 },
};

/** 赛博机械林 — metallic trees with emissive circuit lines (§3.6). */
const CYBER_MECH_FOREST: ForestSkinDef = {
  id: "cyber-mech-forest",
  scene: "forest",
  label: "Cyber Mech Forest",
  texture: {
    kind: "circuit-leaf",
    leafColors: [0xff933b, 0x764325, 0x1c2430],
    barkColors: [0x2b3440, 0x0d1117],
    emissive: { color: 0xff671c, strength: 0.95 },
    metalness: 0.9,
    roughness: 0.28,
  },
  fog: { color: 0x211828, density: 0.0075 },
  sky: { top: 0x040816, bottom: 0x97432a },
  ground: 0x151c28,
  rolePalette: { base: 0xff7626, derivative: 0x00dfff, quant: 0xff2ea6, external: 0xffc400 },
  bloom: { strength: 0.52, radius: 0.42, threshold: 0.38 },
};

/** 深海珊瑚林 — coral reef trees, blue-black dense fog, fish = seeders (§3.6). */
const ABYSS_CORAL_FOREST: ForestSkinDef = {
  id: "abyss-coral-forest",
  scene: "forest",
  label: "Abyss Coral Forest",
  texture: {
    kind: "coral-leaf",
    leafColors: [0xff7e6b, 0xc2456e, 0x5b1f45],
    barkColors: [0x30263f, 0x141024],
    emissive: { color: 0xffb37e, strength: 0.3 },
    metalness: 0.02,
    roughness: 0.6,
  },
  fog: { color: 0x064458, density: 0.0105 },
  sky: { top: 0x188aab, bottom: 0x064458 },
  ground: 0x103c46,
  rolePalette: { base: 0xff7e6b, derivative: 0x4dd0e1, quant: 0xba68c8, external: 0xffd54f },
  bloom: { strength: 0.36, radius: 0.5, threshold: 0.5 },
};

/** Galaxy "orbital dark" — byte-identical to the extracted default palette. */
const ORBITAL_DARK: GalaxySkinDef = {
  id: "orbital-dark",
  scene: "galaxy",
  label: "Orbital Dark",
  palette: DEFAULT_SWARM3D_PALETTE,
  nodeShape: "glow-sphere",
  nodeSizeDriver: "totalSize",
  satelliteAttachment: "seeder-satellites",
  texture: "none",
};

/** 太空星云 — node size from params, quant satellites (§3.6 Galaxy). */
const NEBULA: GalaxySkinDef = {
  id: "nebula",
  scene: "galaxy",
  label: "Nebula",
  palette: {
    bg: 0x0b0416,
    fog: { color: 0x0b0416, density: 0.006 },
    ambient: { color: 0xc9b8ff, intensity: 0.5 },
    core: { wire: 0xa855f7, inner: 0xd8b4fe, halo: 0x7c3aed },
    rim: { color: 0xf472b6, intensity: 0.9 },
    bloom: { strength: 0.5, radius: 0.5, threshold: 0.4 },
    nodes: {
      immortal: 0xa855f7,
      vulnerable: 0xf472b6,
      endangered: 0xf43f5e,
      webseed: 0x818cf8,
    },
  },
  nodeShape: "glow-sphere",
  nodeSizeDriver: "params",
  satelliteAttachment: "quant-satellites",
  texture: "none",
};

/** 虫群 — amber honeycomb hive. */
const SWARM_HIVE: GalaxySkinDef = {
  id: "swarm-hive",
  scene: "galaxy",
  label: "Swarm Hive",
  palette: {
    bg: 0x0c0802,
    fog: { color: 0x0c0802, density: 0.009 },
    ambient: { color: 0xffe9b8, intensity: 0.5 },
    core: { wire: 0xf59e0b, inner: 0xfcd34d, halo: 0xd97706 },
    rim: { color: 0xfbbf24, intensity: 0.8 },
    bloom: { strength: 0.44, radius: 0.4, threshold: 0.46 },
    nodes: {
      immortal: 0xf59e0b,
      vulnerable: 0xfbbf24,
      endangered: 0xef4444,
      webseed: 0x84cc16,
    },
  },
  nodeShape: "hive-sphere",
  nodeSizeDriver: "totalSize",
  satelliteAttachment: "seeder-satellites",
  texture: "none",
};

/** 电路板 — green PCB board with gold traces. */
const CIRCUIT_BOARD: GalaxySkinDef = {
  id: "circuit-board",
  scene: "galaxy",
  label: "Circuit Board",
  palette: {
    bg: 0x02120a,
    fog: { color: 0x02120a, density: 0.005 },
    ambient: { color: 0xbaf7c7, intensity: 0.55 },
    core: { wire: 0x22c55e, inner: 0x86efac, halo: 0x16a34a },
    rim: { color: 0xfacc15, intensity: 0.75 },
    bloom: { strength: 0.38, radius: 0.35, threshold: 0.55 },
    nodes: {
      immortal: 0x22c55e,
      vulnerable: 0xfacc15,
      endangered: 0xf87171,
      webseed: 0x38bdf8,
    },
  },
  nodeShape: "chip-box",
  nodeSizeDriver: "totalSize",
  satelliteAttachment: "seeder-satellites",
  texture: "none",
};

/** SKINS: Record<SkinId, def> exactly as specified in plan §3.6. */
export const SKINS: Record<SkinId, SkinDef> = {
  "sunlit-forest": SUNLIT_FOREST,
  "pandora-night": PANDORA_NIGHT,
  "cyber-mech-forest": CYBER_MECH_FOREST,
  "abyss-coral-forest": ABYSS_CORAL_FOREST,
  "orbital-dark": ORBITAL_DARK,
  nebula: NEBULA,
  "swarm-hive": SWARM_HIVE,
  "circuit-board": CIRCUIT_BOARD,
};

export const SKIN_IDS: readonly SkinId[] = [
  "sunlit-forest",
  "pandora-night",
  "cyber-mech-forest",
  "abyss-coral-forest",
  "orbital-dark",
  "nebula",
  "swarm-hive",
  "circuit-board",
];

export const SKINS_BY_SCENE: Record<SceneId, readonly SkinId[]> = {
  forest: ["sunlit-forest", "pandora-night", "cyber-mech-forest", "abyss-coral-forest"],
  galaxy: ["orbital-dark", "nebula", "swarm-hive", "circuit-board"],
};

/**
 * Acceptance §3.6.2: preference must not conflict with site light/dark —
 * dark defaults to Pandora Night (forest) / Nebula (galaxy) per plan §3.6
 * ("dark 下默认 Nebula/Pandora"), light keeps the existing Sunlit forest /
 * orbital-dark galaxy.
 */
export const DEFAULT_SKIN: Record<SceneId, Record<"light" | "dark", SkinId>> = {
  forest: { light: "sunlit-forest", dark: "pandora-night" },
  galaxy: { light: "orbital-dark", dark: "nebula" },
};

/* ------------------------------------------------------------------ */
/* Persistence (openweights:sceneSkin) + fallback                       */
/* ------------------------------------------------------------------ */

export const SKIN_STORAGE_KEY = "openweights:sceneSkin";

/** In-tab change event (mirrors theme.ts pattern). */
export const SKIN_SYNC_EVENT = "ow:scene-skin-change";

export interface SkinStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Injectable storage (default globalThis.localStorage); null = blocked. */
const sessionSkins = new Map<SceneId, SkinId>();
const sceneKey = (scene: SceneId) => SKIN_STORAGE_KEY + ":" + scene;
let storageOverride: SkinStorageLike | null | undefined = undefined;

/** Test hook: force a storage (or restore the default) for the skin key. */
export function __setSkinStorageForTest(storage: SkinStorageLike | null | undefined): void {
  sessionSkins.clear();
  storageOverride = storage;
}

function defaultStorage(): SkinStorageLike | null {
  try {
    const s = globalThis.localStorage;
    if (s && typeof s.getItem === "function" && typeof s.setItem === "function") {
      return {
        getItem: (k) => s.getItem(k),
        setItem: (k, v) => s.setItem(k, v),
        removeItem: (k) => s.removeItem(k),
      };
    }
  } catch {
    /* storage blocked */
  }
  return null;
}

function storage(): SkinStorageLike | null {
  if (storageOverride === undefined) return defaultStorage();
  return storageOverride;
}

/** Type guard: is `v` one of the 8 declared skin ids? */
export function isSkinId(v: unknown): v is SkinId {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(SKINS, v);
}

/**
 * Read + validate the persisted skin. Invalid/unset → null (callers fall
 * back via `effectiveSkinId`). Acceptance §3.6: 无效值回退.
 */
export function readStoredSkinId(): SkinId | null {
  const s = storage();
  if (!s) return null;
  try {
    const raw = s.getItem(SKIN_STORAGE_KEY);
    return isSkinId(raw) ? raw : null;
  } catch {
    return null;
  }
}

/** Prefer a session fallback when writes are blocked, then the scene's own preference. */
export function effectiveSkinId(scene: SceneId, daylight: boolean): SkinId {
  const pending = sessionSkins.get(scene);
  if (pending) return pending;
  try {
    const saved = storage()?.getItem(sceneKey(scene));
    if (isSkinId(saved) && SKINS[saved].scene === scene) return saved;
  } catch { /* Browser storage unavailable. */ }
  const stored = readStoredSkinId();
  if (stored && SKINS[stored].scene === scene) return stored;
  return DEFAULT_SKIN[scene][daylight ? "light" : "dark"];
}

/**
 * Persist a skin choice under `openweights:sceneSkin` and notify in-tab
 * subscribers. Invalid ids are rejected (no write) and return false.
 */
export function setSceneSkin(id: SkinId): boolean {
  if (!isSkinId(id)) return false;
  const scene = SKINS[id].scene;
  const s = storage();
  sessionSkins.set(scene, id);
  if (s) {
    try {
      // Preserve the legacy preference before another scene overwrites the shared key.
      const previous = readStoredSkinId();
      if (previous && SKINS[previous].scene !== scene) {
        const key = sceneKey(SKINS[previous].scene);
        if (s.getItem(key) === null) s.setItem(key, previous);
      }
      const key = sceneKey(scene);
      s.setItem(key, id);
      if (s.getItem(key) === id) sessionSkins.delete(scene);
      s.setItem(SKIN_STORAGE_KEY, id);
    } catch { /* Keep the in-tab selection even if the store is read-only or full. */ }
  }
  try {
    globalThis.dispatchEvent?.(new CustomEvent(SKIN_SYNC_EVENT, { detail: id }));
  } catch {
    /* no CustomEvent support (old env) — storage event path still works */
  }
  return true;
}

/** Resolve a skin def for a scene with the same fallback as effectiveSkinId. */
export function resolveSkin(id: SkinId, scene: SceneId): SkinDef {
  if (isSkinId(id) && SKINS[id].scene === scene) return SKINS[id];
  return SKINS[DEFAULT_SKIN[scene].dark];
}

/**
 * Subscribe to skin changes: cross-tab via the "storage" event and in-tab
 * via the SKIN_SYNC_EVENT custom event. Returns the unsubscribe fn.
 */
export function subscribeSkinChanges(onStoreChange: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === null) sessionSkins.clear();
    else if (e.key === sceneKey("forest")) sessionSkins.delete("forest");
    else if (e.key === sceneKey("galaxy")) sessionSkins.delete("galaxy");
    else if (e.key !== SKIN_STORAGE_KEY) return;
    onStoreChange();
  };
  const onSync = () => onStoreChange();
  globalThis.addEventListener?.("storage", onStorage);
  globalThis.addEventListener?.(SKIN_SYNC_EVENT, onSync as EventListener);
  return () => {
    globalThis.removeEventListener?.("storage", onStorage);
    globalThis.removeEventListener?.(SKIN_SYNC_EVENT, onSync as EventListener);
  };
}

/* ------------------------------------------------------------------ */
/* Structural validation used by tests (keeps defs honest offline).     */
/* ------------------------------------------------------------------ */

/** True when every palette color of a galaxy skin is a valid 0xRRGGBB. */
export function galaxyPaletteValid(def: GalaxySkinDef): boolean {
  const p = def.palette;
  const colors: unknown[] = [
    p.bg,
    p.fog.color,
    p.ambient.color,
    p.core.wire,
    p.core.inner,
    p.core.halo,
    p.rim.color,
    p.nodes.immortal,
    p.nodes.vulnerable,
    p.nodes.endangered,
    p.nodes.webseed,
  ];
  return colors.every(isValidHex) && p.fog.density > 0 && p.bloom.strength >= 0;
}

/** True when every color of a forest skin def is a valid 0xRRGGBB. */
export function forestSkinValid(def: ForestSkinDef): boolean {
  const colors: unknown[] = [
    def.fog.color,
    def.sky.top,
    def.sky.bottom,
    def.ground,
    def.rolePalette.base,
    def.rolePalette.derivative,
    def.rolePalette.quant,
    def.rolePalette.external,
    ...def.texture.leafColors,
    ...def.texture.barkColors,
  ];
  return colors.every(isValidHex) && def.fog.density > 0;
}