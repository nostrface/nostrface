/**
 * Swarm3D (`/swarm/3d`) — Interactive WebGL 3D Orbital Swarm Galaxy.
 *
 * Pure Three.js + OrbitControls + UnrealBloomPass (lazy-loaded in its own chunk).
 * Features:
 * - Selective CRT-phosphor UnrealBloomPass + ACESFilmic tone mapping
 * - Central dual-gimbal Nostr Relay Mesh core (EU + US + Tor .onion)
 * - Concentric orbital rings: Immortal (emerald + orbiting seeder satellites),
 *   Vulnerable (amber), Endangered (crimson), WebSeed halo (cyan), plus full
 *   1,250+ archive deep-space starfield
 * - Animated photonic data packets streaming along live P2P swarm filaments
 * - Dynamic org-family constellation arcs when hovering/selecting a model
 * - High-DPI 3D floating monospace labels for top swarms
 * - Smooth cinematic camera fly-to + Autopilot Tour mode (`T`) + Zen HUD mode (`H`)
 * - In-app inspector with one-click `nf pull --seed` / `nf run` + `/model/:hash`
 * - §3.8 Forest×Galaxy deep link: `?focus=<infohash>` flies to the matching
 *   node once feed data is ready (3s eased arrival + reticle highlight); the
 *   inspector offers a "View in Forest" link back to `/discover/3d?focus=…`
 * - §3.1 health-driven breathing glow: node emissive/halo breathe at tiers
 *   derived from seeders counts (see lib/swarm3d.ts GLOW_TIER_SPECS)
 * - Palette extracted to `Swarm3DPalette` (lib/swarm3d.ts) per plan v1.1 §5 P0
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import * as THREE from "three";
import { galaxyNavigation } from "../lib/galaxyNavigation";
import { galaxyScenery } from "../lib/galaxyScenery";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import {
  ArrowLeft,
  Check,
  Compass,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  GitBranch,
  Layers,
  List,
  Pause,
  Play,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Terminal,
  X,
} from "lucide-react";
import { HEALTH_THRESHOLDS, type ParsedModelEvent } from "@nostrface/core";
import { useModelFeed, useSwarmHealth } from "../lib/feed";
import { resolveHealth, type ModelHealth } from "../lib/health";
import { isLineageRelated, normalizeModelRef } from "../lib/lineage";
import { shouldHideAuthor, useSocialGraph } from "../lib/socialGraph";
import { downloadCommandFor, humanSize, runCommandFor } from "../lib/format";
import {
  nodeSizeFactorFor,
  FOCUS_FLY_DURATION_MS,
  GLOW_TIER_SPECS,
  breathGlow,
  focusFlyEase,
  galaxyBlipEligible,
  glowTierForBucket,
  matchFocusIndex,
  normalizeFocusHash,
  pickGalaxyAudioFocus,
  type GalaxyAudioNodeInput,
  type GlowTierSpec,
  type Swarm3DPaletteConfig,
  type SwarmBucket,
} from "../lib/swarm3d";
import { playParticleBlip } from "../lib/sceneAudio";
import { useSceneAudio } from "../lib/useSceneAudio";
import { SoundHudToggle } from "../components/SoundHudToggle";
import { t, tCount, useLocale, usePageTitle } from "../lib/i18n";
import { Badge, Chip, LoadingLine } from "../components/ui";
import { TypeBadge } from "../components/HealthBadge";
/* §3.4 weather/season engine + FX renderer (galaxy sky/fog/aurora/流萤) */
import { createWeatherEngine, type WeatherEngineInput } from "../lib/weather";
import { createWeatherFx, type WeatherFx } from "../lib/weatherFx";
/* §3.6/§3.12 skin catalogue (galaxy palettes, Nebula dark default) */
import {
  effectiveSkinId,
  hexCss,
  resolveSkin,
  subscribeSkinChanges,
  type GalaxySkinDef,
  type SkinId,
} from "../lib/skins";
/* §3.3/§3.10 identity: firefly avatar + contribution visuals + HUD */
import { createIdentityFx, type IdentityFx, type TrajectoryPoint } from "../lib/identityFx";
import { createIdentityHudController } from "../lib/identityHud";
import { useViewer, useViewerContributions, useZapBadges } from "../lib/useViewer";
/* §3.13 co-explore client + HUD */
import { useCoopClient } from "../lib/useCoopClient";
import { createDebouncedApplier, type DebouncedApplier } from "../lib/incremental";
import { CoopHud } from "../components/CoopHud";
/* §3.11 time travel: snapshot recorder + replay HUD + in-place node views */
import {
  applySnapshotToNodes,
  createHistoryRecorder,
  createSnapshotStore,
  type HistoryBucket,
  type HistoryRecorder,
  type HistorySnapshot,
  type NodeVisualView,
  type ReplayFrame,
  type SnapshotStore,
} from "../lib/history";
/* §3.6 / §3.11 / §3.13 HUD overlays (glassmorphic, same pattern as SoundHudToggle) */
import { galaxyRoute } from "../lib/sceneTour";
import { TourHud, useSceneTour } from "../components/TourHud";
import { SkinHudSelect } from "../components/SkinHudSelect";
import { IdentityHud } from "../components/IdentityHud";
import { TimelineHud } from "../components/TimelineHud";

type HealthFilter = "all" | "immortal" | "vulnerable" | "endangered" | "webseed";
type FormatFilter = "all" | "gguf" | "safetensors" | "parquet" | "other";

interface SwarmNode {
  m: ParsedModelEvent;
  health: ModelHealth;
  bucket: Exclude<HealthFilter, "all">;
  org: string;
  position: THREE.Vector3;
  radius: number;
  orbitRadius: number;
  orbitSpeed: number;
  angle: number;
  yOffset: number;
}

/** Scene palette comes from the resolved §3.6 galaxy skin (see skinPalette). */

const MAX_INTERACTIVE_NODES = 140;
const TOP_3D_LABELS = 14;
// Hard cap on photonic packet ("fountain") particles — bounded regardless of
// node count so a data burst can never grow the packet buffers unboundedly.
const MAX_PACKETS = 480;
const DEFAULT_CAM_POS = new THREE.Vector3(0, 21, 44);

function classifyBucket(seeders: number): Exclude<HealthFilter, "all"> {
  if (seeders >= HEALTH_THRESHOLDS.immortal) return "immortal";
  if (seeders >= HEALTH_THRESHOLDS.vulnerable) return "vulnerable";
  if (seeders >= 1) return "endangered";
  return "webseed";
}

function hash32(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function seededUnit(str: string, salt: number): number {
  return (hash32(`${str}:${salt}`) % 100_000) / 100_000;
}

function extractOrg(modelId: string): string {
  const slash = modelId.indexOf("/");
  return slash > 0 ? modelId.slice(0, slash).toLowerCase() : "";
}

function matchesFormat(m: ParsedModelEvent, fmt: FormatFilter): boolean {
  if (fmt === "all") return true;
  if (fmt === "other") {
    return (
      m.formats.length === 0 ||
      m.formats.every((f) => f !== "gguf" && f !== "safetensors" && f !== "parquet")
    );
  }
  return m.formats.includes(fmt);
}

/** Soft radial glow texture for halos and photonic data packets. */
function createGlowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grad.addColorStop(0, "rgba(255,255,255,1)");
    grad.addColorStop(0.2, "rgba(255,255,255,0.82)");
    grad.addColorStop(0.5, "rgba(255,255,255,0.18)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/** Crisp high-DPI 3D floating monospace label texture for top swarms. */
function createLabelSprite(title: string, badge: string, accentHex: string): {
  sprite: THREE.Sprite;
  texture: THREE.CanvasTexture;
  material: THREE.SpriteMaterial;
} {
  const canvas = document.createElement("canvas");
  const w = 512;
  const h = 84;
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.clearRect(0, 0, w, h);
    const shortTitle = title.length > 26 ? title.slice(0, 25) + "…" : title;
    ctx.font = "600 22px 'JetBrains Mono', ui-monospace, monospace";
    const titleWidth = ctx.measureText(shortTitle).width;
    ctx.font = "600 18px 'JetBrains Mono', ui-monospace, monospace";
    const badgeWidth = ctx.measureText(badge).width;
    const pillW = Math.min(w - 16, Math.max(150, titleWidth + badgeWidth + 52));
    const pillH = 48;
    const x = (w - pillW) / 2;
    const y = (h - pillH) / 2;

       // Translucent terminal pill
    ctx.fillStyle = "rgba(6, 12, 10, 0.82)";
    ctx.strokeStyle = accentHex;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(x, y, pillW, pillH, 8);
    ctx.fill();
    ctx.stroke();

    // Accent dot
    ctx.fillStyle = accentHex;
    ctx.beginPath();
    ctx.arc(x + 16, y + pillH / 2, 4.5, 0, Math.PI * 2);
    ctx.fill();

    // Title
    ctx.fillStyle = "#ecfdf5";
    ctx.font = "600 21px 'JetBrains Mono', ui-monospace, monospace";
    ctx.textBaseline = "middle";
    ctx.fillText(shortTitle, x + 28, y + pillH / 2 + 1);

    // Seeders badge
    ctx.fillStyle = accentHex;
    ctx.font = "600 18px 'JetBrains Mono', ui-monospace, monospace";
    ctx.fillText(badge, x + pillW - badgeWidth - 14, y + pillH / 2 + 1);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
    depthTest: false,
  });
  const sprite = new THREE.Sprite(material);
  sprite.scale.set(6.4, 1.05, 1);
  return { sprite, texture, material };
}

/* ------------------------------------------------------------------ */
/* §3.12/§3.6 skin hot-swap applier seam — fixes the label texture  */
/* leak (textures were never disposed nor registered) and the stale  */
/* P2P packet vertex colors (they stayed on the creation palette). Pure  */
/* and offline-testable: the scene effect builds the live handles     */
/* once; applyGalaxySkin recolors the scene in place without ever     */
/* rebuilding the three.js scene or the WebGL context.                */
/* ------------------------------------------------------------------ */

export interface SkinColorLike {
  setHex(hex: number): void;
  r: number;
  g: number;
  b: number;
}

export interface SkinAttrLike {
  array: Float32Array;
  needsUpdate: boolean;
}

export interface SkinGeoLike {
  getAttribute(name: string): SkinAttrLike | null;
}

export interface SkinTextureLike {
  dispose(): void;
}

/** One floating 3D label slot whose texture follows the active skin. */
export interface GalaxyLabelSlot {
  sprite: {
    material: { map: SkinTextureLike | null; needsUpdate: boolean };
    /** label rides above the node — y follows the driver-driven radius () */
    position: { y: number };
  };
  node: {
    m: { title: string; totalSize: number; params?: string };
    health: { seeders: number };
    bucket: SwarmBucket;
  };
  badge: string;
   /** the texture currently bound to the sprite (disposed on replacement) */
  texture: SkinTextureLike;
}

export interface GalaxySkinHandles {
  scene: { background: SkinColorLike; fog: THREE.Fog | null };
  bloomPass: { strength: number; radius: number; threshold: number };
  ambientLight: { color: SkinColorLike };
  coreLight: { color: SkinColorLike };
  rimLight: { color: SkinColorLike };
  coreWireMat: { color: SkinColorLike };
  innerMat: { color: SkinColorLike };
  gimbalMat1: { color: SkinColorLike };
  gimbalMat2: { color: SkinColorLike };
  coreHaloMat: { color: SkinColorLike };
  ringMats: { mat: { color: SkinColorLike }; bucket: SwarmBucket }[];
  starGeo: SkinGeoLike;
  starCount: number;
  allRows: ReadonlyArray<{ bucket: SwarmBucket } | undefined>;
  entries: {
    node: {
      bucket: SwarmBucket;
      /** size-driver inputs kept on the handle so the applier can rescale
       *  nodes IN PLACE on skin switches without rebuilding the scene () */
      m: { totalSize: number; params?: string };
      health: { seeders: number };
      /** current rendered radius — kept in sync by the applier so the
       *  selection reticle, fly-to/focus camera distance and §3.11 history
       *  views all match the driver-driven node size () */
      radius: number;
    };
    mat: { color: SkinColorLike; emissive: SkinColorLike };
    halo: {
      material: { color: SkinColorLike };
      scale: { setScalar(n: number): void };
    };
    mesh: { scale: { setScalar(n: number): void } };
    /** seeder satellites — orbit radius updated in place with node size */
    satellites: { radius: number }[];
    filamentIdx: number;
  }[];
  /** §3.11 history view rows parallel to `entries` — the applier keeps their
   *  radius in sync with the driver-driven node radius () */
  views: { radius: number }[];
  filamentGeo: SkinGeoLike | null;
  packetGeo: SkinGeoLike | null;
  packets: { entryIdx: number }[];
  labelMeta: GalaxyLabelSlot[];
  disposables: { dispose: () => void }[];
  tmpCol: SkinColorLike;
   /** palette the scene (and its initial label textures) were built with */
  initialPalette: Swarm3DPaletteConfig;
  createLabel: (title: string, badge: string, accentHex: string) => {
    texture: SkinTextureLike;
    material: { dispose(): void };
  };
  hexCss: (n: number) => string;
}

/**
 * §3.2 P2P packet vertex colors for the given palette — each bucket color
 * lerped 35% toward white. Shared by scene creation and the skin hot-swap
 * applier so both paths compute byte-identical colors.
 */
export function galaxyPacketColorArray(
  packets: { entryIdx: number }[],
  colorOf: (packetIdx: number) => number,
  tmpCol: SkinColorLike,
): Float32Array {
  const col = new Float32Array(packets.length * 3);
  for (let i = 0; i < packets.length; i++) {
    tmpCol.setHex(colorOf(i));
    col[i * 3] = tmpCol.r + (1 - tmpCol.r) * 0.35;
    col[i * 3 + 1] = tmpCol.g + (1 - tmpCol.g) * 0.35;
    col[i * 3 + 2] = tmpCol.b + (1 - tmpCol.b) * 0.35;
  }
  return col;
}

/**
 * §3.6 node radius from the active skin's nodeSizeDriver — shared by the
 * nodes memo (build-time baseline) and the hot-swap applier (in-place
 * rescale), so both paths compute byte-identical radii.
 */
export function galaxyNodeRadiusFor(
  driver: "totalSize" | "params",
  totalSize: number,
  params: string | undefined,
  seeders: number,
): number {
  const sizeFactor = nodeSizeFactorFor(driver, totalSize, params);
  const seederBoost = Math.min(0.28, Math.log10(seeders + 1) * 0.14);
  return 0.28 + sizeFactor * 0.62 + seederBoost;
}

/**
 * §3.12 skin hot-swap applier (label texture, packet colors, node size, scene-rebuild fixes):
 * recolors the live scene in place — background/fog/bloom/lights/materials/
 * starfield/node spheres, filaments, packet vertex colors, label textures
 * and node sizes — without rebuilding the three.js scene or the WebGL
 * context, and without re-running the scene-build effect (§3.12 hot swap).
 *
 * Label textures are only rebuilt when the palette actually changed (the
 * initial mount applies the creation palette and is a no-op for labels);
 * the replaced texture is disposed AND removed from `disposables` while
 * the new one is registered, so `disposables` stays bounded (one texture
 * generation per label) across ≥10 skin switches. Node sizes
 * follow `sizeDriver` on EVERY apply — the nodes memo no longer depends on
 * the driver, so orbital-dark ↔ Nebula switches never rebuild the scene
 * or the WebGL context.
 */
export function createGalaxySkinApplier(
  h: GalaxySkinHandles,
): (palette: Swarm3DPaletteConfig, sizeDriver: "totalSize" | "params") => void {
  let appliedPalette = h.initialPalette;
  return (palette: Swarm3DPaletteConfig, sizeDriver: "totalSize" | "params") => {
    h.scene.background.setHex(palette.bg);
    const fog = h.scene.fog;
    if (fog instanceof THREE.FogExp2) fog.color.setHex(palette.fog.color);
    h.bloomPass.strength = palette.bloom.strength;
    h.bloomPass.radius = palette.bloom.radius;
    h.bloomPass.threshold = palette.bloom.threshold;
    h.ambientLight.color.setHex(palette.ambient.color);
    h.coreLight.color.setHex(palette.core.halo);
    h.rimLight.color.setHex(palette.rim.color);
    h.coreWireMat.color.setHex(palette.core.wire);
    h.innerMat.color.setHex(palette.core.inner);
    h.gimbalMat1.color.setHex(palette.nodes.immortal);
    h.gimbalMat2.color.setHex(palette.nodes.webseed);
    h.coreHaloMat.color.setHex(palette.core.halo);
    for (const ringRec of h.ringMats) {
      ringRec.mat.color.setHex(palette.nodes[ringRec.bucket]);
    }
       // starfield bucket colors
    const starAttr = h.starGeo.getAttribute("color");
    if (starAttr) {
      const starArr = starAttr.array;
      for (let i = 0; i < h.starCount; i++) {
        const row = h.allRows[i];
        h.tmpCol.setHex(row ? palette.nodes[row.bucket] : 0x38bdf8);
        starArr[i * 3] = h.tmpCol.r;
        starArr[i * 3 + 1] = h.tmpCol.g;
        starArr[i * 3 + 2] = h.tmpCol.b;
      }
      starAttr.needsUpdate = true;
    }
    // node spheres + halos
    for (const e of h.entries) {
      const hex = palette.nodes[e.node.bucket];
      e.mat.color.setHex(hex);
      e.mat.emissive.setHex(hex);
      e.halo.material.color.setHex(hex);
    }
    // P2P filaments
    if (h.filamentGeo) {
      const fAttr = h.filamentGeo.getAttribute("color");
      if (fAttr) {
        const fArr = fAttr.array;
        for (const e of h.entries) {
          if (e.filamentIdx < 0) continue;
          const base = e.filamentIdx * 6;
          h.tmpCol.setHex(palette.nodes[e.node.bucket]);
          fArr[base] = h.tmpCol.r * 0.35;
          fArr[base + 1] = h.tmpCol.g * 0.35;
          fArr[base + 2] = h.tmpCol.b * 0.35;
          fArr[base + 3] = h.tmpCol.r;
          fArr[base + 4] = h.tmpCol.g;
          fArr[base + 5] = h.tmpCol.b;
        }
        fAttr.needsUpdate = true;
      }
    }
    // §3.2 P2P packets: vertex colors follow the new bucket palette
    // previously left on the scene-creation palette).
    if (h.packetGeo && h.packets.length > 0) {
      const pAttr = h.packetGeo.getAttribute("color");
      if (pAttr) {
        pAttr.array.set(
          galaxyPacketColorArray(
            h.packets,
            (i) => palette.nodes[h.entries[h.packets[i].entryIdx].node.bucket],
            h.tmpCol,
          ),
        );
        pAttr.needsUpdate = true;
      }
    }
    // §3.12 fix: node sizes follow the skin's nodeSizeDriver IN PLACE
    // (mesh/halo scale, satellite orbit radii, label height) — the nodes
    // memo no longer depends on the driver, so switching orbital-dark ↔
    // Nebula never re-runs the scene effect or the WebGL context.
    for (let i = 0; i < h.entries.length; i++) {
      const e = h.entries[i];
      const radius = galaxyNodeRadiusFor(
        sizeDriver,
        e.node.m.totalSize,
        e.node.m.params,
        e.node.health.seeders,
      );
      // keep node.radius + §3.11 history view radius in sync with the
      // driver-driven radius — the selection reticle (node.radius × pulse),
      // flyToNode/focus camera distance (node.radius × 14.5) and history
      // views must match the rendered node. The driver inputs
      // (totalSize/params/seeders) stay on the entry, so switching back to
      // the totalSize driver recomputes the exact legacy baseline — ≥10
      // round-trip switches are drift-free and reversible.
      e.node.radius = radius;
      const view = h.views[i];
      if (view) view.radius = radius;
      e.mesh.scale.setScalar(radius);
      e.halo.scale.setScalar(radius * 4.0);
      for (let s = 0; s < e.satellites.length; s++) {
        e.satellites[s].radius = radius + 0.55 + s * 0.22;
      }
    }
    for (const lm of h.labelMeta) {
      lm.sprite.position.y =
        galaxyNodeRadiusFor(
          sizeDriver,
          lm.node.m.totalSize,
          lm.node.m.params,
          lm.node.health.seeders,
        ) + 1.15;
    }
    // Label textures: rebuild ONLY when the palette actually changed — the
    // scene was built with `initialPalette`, so the initial-mount apply
    // regenerates nothing (no extra texture generation on mount).
    // The replaced texture is disposed AND removed from `disposables` while
    // the new one is registered there, so the registry stays bounded —
    // one texture generation per label, zero accumulation over ≥10 skin
    // switches.
    if (palette !== appliedPalette) {
      for (const lm of h.labelMeta) {
        const built = h.createLabel(
          lm.node.m.title,
          lm.badge,
          h.hexCss(palette.nodes[lm.node.bucket]),
        );
        const sm = lm.sprite.material;
        const prev = sm.map;
        sm.map = built.texture;
        sm.needsUpdate = true;
        built.material.dispose();
        if (prev && prev !== built.texture) {
          const prevIdx = h.disposables.indexOf(prev);
          if (prevIdx >= 0) h.disposables.splice(prevIdx, 1);
          prev.dispose();
        }
        h.disposables.push(built.texture);
        lm.texture = built.texture;
      }
      appliedPalette = palette;
    }
  };
}

function supportsWebGL(): boolean {
  try {
    const c = document.createElement("canvas");
    return Boolean(window.WebGLRenderingContext && (c.getContext("webgl2") || c.getContext("webgl")));
  } catch {
    return false;
  }
}

/** §3.8 timed focus fly-in state (deterministic eased arrival over ~FOCUS_FLY_DURATION_MS). */
interface FocusFly {
  fromCam: THREE.Vector3;
  fromTarget: THREE.Vector3;
  toCam: THREE.Vector3;
  toTarget: THREE.Vector3;
  startMs: number;
}

export default function Swarm3D() {
  useLocale();
  usePageTitle(t("scene.pageTitle.galaxy"));
  const { models, status } = useModelFeed();
  const { index } = useSwarmHealth();
  const sg = useSocialGraph();
  const [searchParams] = useSearchParams();
  const focusParam = searchParams.get("focus");

  const [query, setQuery] = useState(() => searchParams.get("q") ?? "");
  const [healthFilter, setHealthFilter] = useState<HealthFilter>("all");
  const [formatFilter, setFormatFilter] = useState<FormatFilter>("all");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [zenMode, setZenMode] = useState(false);
  const [tourActive, setTourActive] = useState(false);
  const { tour, caption, setCaption } = useSceneTour();
  const [autoOrbit, setAutoOrbit] = useState(() => {
    if (typeof window === "undefined") return true;
    return !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  });
  const [selectedHash, setSelectedHash] = useState<string | null>(null);
  const [hovered, setHovered] = useState<{
    node: SwarmNode;
    x: number;
    y: number;
  } | null>(null);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [webglOk] = useState<boolean>(() => (typeof window !== "undefined" ? supportsWebGL() : true));

  const containerRef = useRef<HTMLDivElement | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  // Data refreshes replace the renderer, but the view belongs to this route.
  const orbitView = useRef<{ position: THREE.Vector3; target: THREE.Vector3 } | null>(null);
  const flyTargetRef = useRef<THREE.Vector3 | null>(null);
  const flyCamPosRef = useRef<THREE.Vector3 | null>(null);
  const nodePositionsRef = useRef<Map<string, THREE.Vector3>>(new Map());
  const orbitSeconds = useRef(0);
  const autoOrbitRef = useRef(autoOrbit);
  autoOrbitRef.current = autoOrbit;
  const selectedHashRef = useRef(selectedHash);
  selectedHashRef.current = selectedHash;
  const hoveredHashRef = useRef<string | null>(null);
  const focusFlyRef = useRef<FocusFly | null>(null);
  const appliedFocusRef = useRef<string | null>(null);
  // §3.7 scene-audio handle (attached inside the WebGL effect, released on teardown)
  const sceneAudioRef = useSceneAudio(webglOk);
  // §3.7 live swarm-wide seeder total for the ambience layer (read in animate)
  const countsRef = useRef<{ seeders: number } | null>(null);

  // §3.3/§3.10 Nostr viewer identity + contribution index (mine sets, trajectory)
  const viewer = useViewer();
  const { contributions } = useViewerContributions();

  // §3.6/§3.12 galaxy skin: resolved from openweights:sceneSkin (dark default
  // = Nebula per §3.6.2); re-resolves when the skin HUD switches it.
  const [skinId, setSkinId] = useState<SkinId>(() =>
    typeof window === "undefined" ? "orbital-dark" : effectiveSkinId("galaxy", false),
  );
  useEffect(() => subscribeSkinChanges(() => setSkinId(effectiveSkinId("galaxy", false))), []);
  const skinDef = useMemo(() => resolveSkin(skinId, "galaxy") as GalaxySkinDef, [skinId]);
  const skinPalette = skinDef.palette;
  const bucketHex = useMemo(
    () => ({
      immortal: hexCss(skinPalette.nodes.immortal),
      vulnerable: hexCss(skinPalette.nodes.vulnerable),
      endangered: hexCss(skinPalette.nodes.endangered),
      webseed: hexCss(skinPalette.nodes.webseed),
    }),
    [skinPalette],
  );

  // §3.4 weather: per-frame input read by animate() through a ref (no re-render);
  // newModelsPerHour from a rolling baseline over the kind-2003 feed count.
  const activityRef = useRef({ t0: Date.now(), n0: models.length, rate: 0 });
  if (models.length !== activityRef.current.n0) {
    const hours = Math.max(1 / 60, (Date.now() - activityRef.current.t0) / 3_600_000);
    activityRef.current.rate = Math.max(0, (models.length - activityRef.current.n0) / hours);
    activityRef.current.t0 = Date.now();
    activityRef.current.n0 = models.length;
  }
  const weatherEngineRef = useRef(createWeatherEngine());
  const weatherFxRef = useRef<WeatherFx | null>(null);
  const weatherInputRef = useRef<WeatherEngineInput>({
    models: [],
    seedersByHash: new Map(),
    nightMode: true,
    newModelsPerHour: 0,
  });

   // §3.3/§3.10 identity FX handle + HUD controller (shared with IdentityHud)
  const identityFxRef = useRef<IdentityFx | null>(null);
  const identityHudCtrl = useMemo(() => createIdentityHudController(), []);
  const mineViewRef = useRef(false);
  const mineHashesRef = useRef<ReadonlySet<string>>(new Set());
  const viewerPubkeyRef = useRef<string | null>(null);
  viewerPubkeyRef.current = viewer.viewerPubkey;
  mineHashesRef.current = contributions.mine;
 // Bumped once per scene build so contribution wiring re-syncs the fresh fx
  const [fxEpoch, setFxEpoch] = useState(0);

 // §3.11 history recorder + snapshot store + timeline snapshots state
  const historyRef = useRef<{ recorder: HistoryRecorder; store: SnapshotStore } | null>(null);
  const [snapshots, setSnapshots] = useState<readonly HistorySnapshot[]>([]);
  const nodeViewsRef = useRef<NodeVisualView[]>([]);

 // §3.11 `["params", "70B"]` tag per infoHash for replay sizing —
 // snapshot rows only carry seeders/size, but the params-driven (Nebula)
 // driver needs the params tag; indexed at scene build time.
  const replayParamsRef = useRef<Map<string, string | undefined>>(new Map());

 // §3.13 co-explore client (opt-in; zero broadcast while disabled).
 // created inside an effect via useCoopClient so
 // the StrictMode double-render can no longer leak a render-phase session;
 // the scene animate loop still reads it through coopRef (available after mount).
  const coop = useCoopClient();
  const coopRef = useRef(coop);
  coopRef.current = coop;

 // §3.12 skin hot-swap applier — skin changes recolor the live
 // scene (materials/uniforms/instance colors) in place; the WebGL effect
 // must NOT rebuild (no renderer.dispose / forceContextLoss on skin change)
  const galaxySkinApplyRef = useRef<((skin: GalaxySkinDef) => void) | null>(null);
  const wakeRenderRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    wakeRenderRef.current?.();
  });

  const steerKeysRef = useRef<Set<string>>(new Set());

  const applyReplayFrame = useCallback(
    (frame: ReplayFrame) => {
 // §3.11: mutate existing node visuals in place — the scene is NEVER rebuilt.
 // respect the ACTIVE nodeSizeDriver — scrub and the automatic
 // live tick must size nodes exactly like the hot-swap applier, so the
 // rendered size stays consistent with the synced node.radius
 // (reticle / flyToNode camera distance) under Nebula (params) as well
 // as orbital-dark (totalSize).
      applySnapshotToNodes(nodeViewsRef.current, frame.snapshot, {
        immortal: skinPalette.nodes.immortal,
        vulnerable: skinPalette.nodes.vulnerable,
        endangered: skinPalette.nodes.endangered,
        webseed: skinPalette.nodes.webseed,
      }, {
        sizeDriver: skinDef.nodeSizeDriver,
        paramsByHash: replayParamsRef.current,
      });
    },
    [skinPalette, skinDef.nodeSizeDriver],
  );

   // §3.13 rally: ease the camera to the squad centroid (CoopHud onRally)
  const rallyTo = useCallback((centroid: [number, number, number]) => {
    const target = new THREE.Vector3(centroid[0], centroid[1], centroid[2]);
    flyTargetRef.current = target.clone();
    flyCamPosRef.current = target.clone().add(new THREE.Vector3(7, 9, 14));
    setTourActive(false);
  }, []);

   // Deduplicated catalog rows sorted by seeders desc, leechers desc, size desc
  const allRows = useMemo(() => {
    const seen = new Set<string>();
    const out: { m: ParsedModelEvent; health: ModelHealth; bucket: Exclude<HealthFilter, "all"> }[] = [];
    for (const m of models) {
      if (shouldHideAuthor(m.event.pubkey)) continue;
      const h = m.infoHashHex.toLowerCase();
      if (seen.has(h)) continue;
      seen.add(h);
      const health = resolveHealth(m, index);
      out.push({ m, health, bucket: classifyBucket(health.seeders) });
    }
    out.sort(
      (a, b) =>
        b.health.seeders - a.health.seeders ||
        b.health.leechers - a.health.leechers ||
        b.m.totalSize - a.m.totalSize,
    );
    return out;
       // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [models, index, sg.version]);

  const counts = useMemo(() => {
    const c = { immortal: 0, vulnerable: 0, endangered: 0, webseed: 0, bytes: 0, seeders: 0, leechers: 0 };
    for (const r of allRows) {
      c[r.bucket] += 1;
      c.bytes += r.m.totalSize;
      c.seeders += r.health.seeders;
      c.leechers += r.health.leechers;
    }
    return c;
  }, [allRows]);
  countsRef.current = counts;

  // §3.4 weather input snapshot read by the animate() loop every frame
  {
    const seedersByHash = new Map<string, number>();
    for (const r of allRows) {
      seedersByHash.set(r.m.infoHashHex.toLowerCase(), r.health.seeders);
    }
    weatherInputRef.current = {
      models: allRows.map((r) => ({
        infoHashHex: r.m.infoHashHex,
        totalSize: r.m.totalSize,
      })),
      seedersByHash,
      nightMode: true, // galaxy is always the dark scheme
      newModelsPerHour: activityRef.current.rate,
    };
  }

  const filteredRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allRows.filter((r) => {
      if (healthFilter !== "all" && r.bucket !== healthFilter) return false;
      if (!matchesFormat(r.m, formatFilter)) return false;
      if (q) {
        const hay = `${r.m.title} ${r.m.modelId} ${r.m.infoHashHex} ${r.m.architecture ?? ""} ${r.m.quantization ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allRows, query, healthFilter, formatFilter]);

  const nodes: SwarmNode[] = useMemo(() => {
    return filteredRows.slice(0, MAX_INTERACTIVE_NODES).map((r, idx) => {
      const h = r.m.infoHashHex.toLowerCase();
      const u1 = seededUnit(h, 1);
      const u2 = seededUnit(h, 2);
      const u3 = seededUnit(h, 3);

      const [rMin, rMax] =
        r.bucket === "immortal"
          ? [6.8, 13.8]
          : r.bucket === "vulnerable"
            ? [15, 23]
            : r.bucket === "endangered"
              ? [24.2, 33.5]
              : [35, 45];

      const orbitRadius = rMin + u1 * (rMax - rMin);
      const angle = (idx * 2.399963229728653 + u2 * Math.PI * 2) % (Math.PI * 2);
      const tilt = r.bucket === "immortal" ? 2.4 : r.bucket === "vulnerable" ? 4.2 : 6.2;
      const yOffset = (u3 - 0.5) * 2 * tilt;

      // §3.6/§3.12 fix: nodes always use the legacy totalSize baseline;
      // the skin's nodeSizeDriver (e.g. Nebula's 参数量 sizing) is applied
      // IN PLACE by the hot-swap applier via galaxyNodeRadiusFor, so this
      // memo stays driver-independent — switching orbital-dark ↔ Nebula
      // never produces a new nodes array and never re-runs the scene's
      // WebGL effect (which would dispose/rebuild the whole scene).
      const radius = galaxyNodeRadiusFor(
        "totalSize",
        r.m.totalSize,
        r.m.params,
        r.health.seeders,
      );
      const orbitSpeed = (0.012 + (1 - orbitRadius / 52) * 0.032) * (u2 > 0.5 ? 1 : -1);

      const position = new THREE.Vector3(
        Math.cos(angle) * orbitRadius,
        yOffset,
        Math.sin(angle) * orbitRadius,
      );

      return {
        ...r,
        org: extractOrg(r.m.modelId),
        position,
        radius,
        orbitRadius,
        orbitSpeed,
        angle,
        yOffset,
      };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filteredRows]);

  // Relay-flood fix: the WebGL scene effect below rebuilds the whole galaxy
  // (starfield, node meshes, label canvases, packet/filament buffers, and a
  // fresh WebGL context via forceContextLoss). Production relays deliver feed
  // data in bursts (kind-2003/2005 deltas), and each burst previously tore
  // down + rebuilt the scene repeatedly, producing long tasks that froze
  // mouse/keyboard input. Coalesce bursts into ONE rebuild with a debounce;
  // identity checks skip no-op updates.
  const [sceneNodes, setSceneNodes] = useState(nodes);
  const [sceneAllRows, setSceneAllRows] = useState(allRows);
  const sceneSyncRef = useRef<
    DebouncedApplier<{ nodes: typeof nodes; rows: typeof allRows }> | null
  >(null);
  if (sceneSyncRef.current === null) {
    sceneSyncRef.current = createDebouncedApplier(
      (v) => {
        setSceneNodes((prev) => (prev === v.nodes ? prev : v.nodes));
        setSceneAllRows((prev) => (prev === v.rows ? prev : v.rows));
      },
      350,
    );
  }
  useEffect(() => {
    sceneSyncRef.current?.schedule({ nodes, rows: allRows });
  }, [nodes, allRows]);
  useEffect(() => () => sceneSyncRef.current?.cancel(), []);

 // Scene FX build counter: bumped whenever the WebGL scene effect rebuilds
 // the identity FX handle, so the zap-coin push effect re-attaches to the
 // fresh instance instead of a disposed one.
  const [galaxyFxBuild, setGalaxyFxBuild] = useState(0);

 // §3.3 验收 3 — checked zap badges (kind-9735 receipts) → gold-coin FX
 // over zapped nodes.
  const zapModels = useMemo(() => nodes.map((n) => n.m), [nodes]);
  const zapBadges = useZapBadges(zapModels);
  useEffect(() => {
    identityFxRef.current?.setZapCoins(zapBadges);
  }, [zapBadges, galaxyFxBuild]);

  const selectedNode = useMemo(
    () => (selectedHash ? nodes.find((n) => n.m.infoHashHex.toLowerCase() === selectedHash) ?? null : null),
    [nodes, selectedHash],
  );

  const selectedOrgSiblings = useMemo(() => {
    if (!selectedNode?.org) return 0;
    return nodes.filter((n) => n.org === selectedNode.org).length;
  }, [nodes, selectedNode]);

  const selectedLineageRelatives = useMemo(() => {
    if (!selectedNode) return 0;
    return nodes.filter((n) => isLineageRelated(selectedNode.m, n.m)).length;
  }, [nodes, selectedNode]);

  const flyToNode = useCallback((node: SwarmNode) => {
    const h = node.m.infoHashHex.toLowerCase();
    setSelectedHash(h);
    const livePos = (nodePositionsRef.current.get(h) ?? node.position).clone();
    flyTargetRef.current = livePos;

       // Dramatic close-up camera offset angled outward from core
    const outward = livePos.clone().normalize();
    if (outward.lengthSq() < 0.01) outward.set(0, 0, 1);
    const side = new THREE.Vector3(-outward.z, 0, outward.x).normalize();
    const dist = Math.max(12.5, node.radius * 14.5);
    flyCamPosRef.current = livePos
      .clone()
      .addScaledVector(outward, dist * 0.8)
      .addScaledVector(side, dist * 0.48)
      .add(new THREE.Vector3(0, dist * 0.45, 0));
  }, []);

  const resetCamera = useCallback(() => {
    setTourActive(false);
    setSelectedHash(null);
    focusFlyRef.current = null;
    flyTargetRef.current = new THREE.Vector3(0, 0, 0);
    flyCamPosRef.current = DEFAULT_CAM_POS.clone();
  }, []);

  // §3.11 history recorder: snapshot the health table when it changes plus a
  // 15-minute breadcrumb tick; refresh the TimelineHud snapshot list after each
  // capture (snapshots live in IndexedDB openweights:snapshots, never a relay).
  useEffect(() => {
    const store = createSnapshotStore();
    const recorder = createHistoryRecorder({ store });
    historyRef.current = { recorder, store };
    let alive = true;
    store.loadAll().then((s) => {
      if (alive) setSnapshots(s);
    }).catch(() => {
           /* IndexedDB unavailable → replay disabled, scene unaffected */
    });
    const id = window.setInterval(() => {
      recorder.tick().catch(() => {});
    }, 60_000);
    return () => {
      alive = false;
      window.clearInterval(id);
      historyRef.current = null;
    };
  }, []);

  useEffect(() => {
    const h = historyRef.current;
    if (!h || allRows.length === 0) return;
    const rows = allRows.filter(r => r.health.source !== "none").map((r) => ({
      infoHash: r.m.infoHashHex.toLowerCase(),
      seeders: r.health.seeders,
      leechers: r.health.leechers,
      size: r.m.totalSize,
    }));
    if (!rows.length) return;
    h.recorder
      .onDataUpdate(rows)
      .then((snap) => {
        if (!snap) return;
        h.store.loadAll().then((s) => setSnapshots(s)).catch(() => {});
      })
      .catch(() => {});
  }, [allRows]);

  // §3.3/§3.10 identity wiring: viewer login state + mine set + galaxy
  // trajectory (sorted by created_at) pushed into the scene's identityFx.
  useEffect(() => {
    identityHudCtrl.setViewer(viewer.viewerPubkey);
    identityHudCtrl.setMineTotal(contributions.mine.size, allRows.length);
    const fx = identityFxRef.current;
    if (!fx) return;
    fx.setViewer(viewer.viewerPubkey);
    fx.setMine(contributions.mine);
    if (viewer.viewerPubkey) {
      const pts: TrajectoryPoint[] = [];
      for (const entry of contributions.entries.values()) {
        const p = nodePositionsRef.current.get(entry.infoHashHex);
        if (p) pts.push({ position: p.clone(), createdAt: entry.latestCreatedAt });
      }
      pts.sort((a, b) => a.createdAt - b.createdAt);
      fx.setTrajectory(pts);
    } else {
      fx.setTrajectory([]);
    }
  }, [viewer.viewerPubkey, contributions, allRows.length, identityHudCtrl, fxEpoch]);

  // §3.8 Forest×Galaxy deep link: once feed data is ready, fly to the
  // matching ?focus=<infohash> node within FOCUS_FLY_DURATION_MS and keep it
  // selected (reticle + inspector). Invalid/absent param → default behavior.
  useEffect(() => {
    const focus = normalizeFocusHash(focusParam);
    if (!focus) {
      appliedFocusRef.current = null;
      return;
    }
    if (appliedFocusRef.current === focus) return;
    const camera = cameraRef.current;
    if (!camera) return;
    const idx = matchFocusIndex(
      nodes.map((n) => ({ infoHashHex: n.m.infoHashHex })),
      focus,
    );
    if (idx < 0) return; // data not ready yet → retry when nodes change
    appliedFocusRef.current = focus;
    const node = nodes[idx];
    setTourActive(false);
    setSelectedHash(focus);
    const livePos = (nodePositionsRef.current.get(focus) ?? node.position).clone();
          // Dramatic close-up camera offset angled outward from core (same as flyToNode)
    const outward = livePos.clone().normalize();
    if (outward.lengthSq() < 0.01) outward.set(0, 0, 1);
    const side = new THREE.Vector3(-outward.z, 0, outward.x).normalize();
    const dist = Math.max(12.5, node.radius * 14.5);
    const toCam = livePos
      .clone()
      .addScaledVector(outward, dist * 0.8)
      .addScaledVector(side, dist * 0.48)
      .add(new THREE.Vector3(0, dist * 0.45, 0));
    focusFlyRef.current = {
      fromCam: camera.position.clone(),
      fromTarget: controlsRef.current?.target.clone() ?? new THREE.Vector3(0, 0, 0),
      toCam,
      toTarget: livePos,
      startMs: performance.now(),
    };
    flyTargetRef.current = null;
    flyCamPosRef.current = null;
  }, [focusParam, nodes]);

  useEffect(() => {
    if (!tourActive) {
      tour.active = false;
      return;
    }
    flyTargetRef.current = flyCamPosRef.current = null;
    setSelectedHash(null);
    setHovered(null);
    focusFlyRef.current = null;
    tour.restart();
  }, [tour, tourActive]);

  useEffect(() => { tour.reframe(); }, [tour, skinId]);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const tag = (ev.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" ||
          (ev.target as HTMLElement | null)?.isContentEditable || ev.ctrlKey || ev.metaKey || ev.altKey) return;
      if (ev.key === " " || ev.code === "Space") {
        ev.preventDefault();
        setAutoOrbit((v) => !v);
      } else if (ev.key === "t" || ev.key === "T") {
        setTourActive((v) => !v);
      } else if (ev.key === "h" || ev.key === "H") {
        setZenMode((v) => !v);
      } else if (ev.key === "r" || ev.key === "R") {
        resetCamera();
      } else if (ev.key === "Escape") {
        setTourActive(false);
        setSelectedHash(null);
               // §3.7 dismissal feedback (no-op while muted)
        sceneAudioRef.current?.playInteraction("dismiss");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [resetCamera]);

  // §3.3 firefly-avatar steering: held WASD/QE (arrows also mapped) become a
  // per-frame steer force pushed into identityFx in animate().
  useEffect(() => {
    const STEER_KEYS = new Set([
      "w", "a", "s", "d", "q", "e",
      "arrowup", "arrowdown", "arrowleft", "arrowright",
    ]);
    const onDown = (ev: KeyboardEvent) => {
      const tag = (ev.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" ||
          (ev.target as HTMLElement | null)?.isContentEditable || ev.ctrlKey || ev.metaKey || ev.altKey) return;
      const key = ev.key.toLowerCase();
      if (!STEER_KEYS.has(key)) return;
      ev.preventDefault();
      steerKeysRef.current.add(key);
    };
    const onUp = (ev: KeyboardEvent) => {
      steerKeysRef.current.delete(ev.key.toLowerCase());
    };
    const onBlur = () => steerKeysRef.current.clear();
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", onBlur);
      steerKeysRef.current.clear();
    };
  }, []);

   // Main Three.js + UnrealBloomPass WebGL Scene
  useEffect(() => {
    if (!webglOk || !containerRef.current) return;
    const container = containerRef.current;

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    const scene = new THREE.Scene();
       // §3.6 skin palette (default dark galaxy = Nebula per §3.6.2)
    scene.background = new THREE.Color(skinPalette.bg);
    scene.fog = new THREE.FogExp2(skinPalette.fog.color, skinPalette.fog.density);

    const camera = new THREE.PerspectiveCamera(48, width / height, 0.1, 360);
    const view = orbitView.current;
    camera.position.copy(view?.position ?? DEFAULT_CAM_POS);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: "high-performance",
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

       // Post-processing: crisp selective CRT phosphor bloom
    const composer = new EffectComposer(renderer);
    const renderPass = new RenderPass(scene, camera);
    const bloomPass = new UnrealBloomPass(
      new THREE.Vector2(width, height),
      skinPalette.bloom.strength,
      skinPalette.bloom.radius,
      skinPalette.bloom.threshold,
    );
    const outputPass = new OutputPass();
    composer.addPass(renderPass);
    composer.addPass(bloomPass);
    composer.addPass(outputPass);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.055;
    controls.minDistance = 5;
    controls.maxDistance = 125;
    if (view) {
      controls.target.copy(view.target);
      controls.update();
    }
    controls.autoRotate = autoOrbitRef.current;
    controls.autoRotateSpeed = 0.4;
    controlsRef.current = controls;

       // Cancel camera fly-to if user manually grabs the scene
    const onControlStart = () => {
      if (autoOrbitRef.current) {
        autoOrbitRef.current = false;
        setAutoOrbit(false);
      }
      controls.autoRotate = false;
      setTourActive(false);
      hoveredHashRef.current = null;
      setHovered(null);
      flyCamPosRef.current = null;
      flyTargetRef.current = null;
      focusFlyRef.current = null;
    };
    controls.addEventListener("start", onControlStart);
    const navigation = galaxyNavigation(renderer.domElement, camera, controls.target, onControlStart);

    // Lights (colors/intensities from the resolved §3.6 galaxy skin palette)
    // (ambientLight is kept for the §3.12 skin hot-swap applier below)
    const ambientLight = new THREE.AmbientLight(
      skinPalette.ambient.color,
      skinPalette.ambient.intensity,
    );
    scene.add(ambientLight);
    const coreLight = new THREE.PointLight(skinPalette.core.halo, 4.2, 95, 1.4);
    scene.add(coreLight);
    const rimLight = new THREE.DirectionalLight(skinPalette.rim.color, skinPalette.rim.intensity);
    rimLight.position.set(32, 42, 24);
    scene.add(rimLight);

    const glowTexture = createGlowTexture();
    const disposables: { dispose: () => void }[] = [glowTexture];

       // Central Dual-Gimbal Nostr Relay Core (EU + US + Tor .onion)
    const coreGroup = new THREE.Group();
    const coreGeo = new THREE.IcosahedronGeometry(2.0, 1);
    const coreWireMat = new THREE.MeshBasicMaterial({
      color: skinPalette.core.wire,
      wireframe: true,
      transparent: true,
      opacity: 0.62,
    });
    const coreMesh = new THREE.Mesh(coreGeo, coreWireMat);
    coreGroup.add(coreMesh);

    const innerGeo = new THREE.OctahedronGeometry(1.05, 1);
    const innerMat = new THREE.MeshBasicMaterial({
      color: skinPalette.core.inner,
      transparent: true,
      opacity: 0.9,
    });
    const innerCore = new THREE.Mesh(innerGeo, innerMat);
    coreGroup.add(innerCore);

    const gimbalGeo = new THREE.TorusGeometry(3.15, 0.04, 12, 72);
    const gimbalMat1 = new THREE.MeshBasicMaterial({
      color: skinPalette.nodes.immortal,
      transparent: true,
      opacity: 0.55,
    });
    const gimbalMat2 = new THREE.MeshBasicMaterial({
      color: skinPalette.nodes.webseed,
      transparent: true,
      opacity: 0.45,
    });
    const gimbal1 = new THREE.Mesh(gimbalGeo, gimbalMat1);
    const gimbal2 = new THREE.Mesh(gimbalGeo, gimbalMat2);
    gimbal2.rotation.x = Math.PI / 2;
    gimbal2.scale.setScalar(1.22);
    coreGroup.add(gimbal1, gimbal2);

    const coreHaloMat = new THREE.SpriteMaterial({
      map: glowTexture,
      color: skinPalette.core.halo,
      transparent: true,
      opacity: 0.55,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const coreHalo = new THREE.Sprite(coreHaloMat);
    coreHalo.scale.set(13, 13, 1);
    coreGroup.add(coreHalo);
    scene.add(coreGroup);
    disposables.push(coreGeo, coreWireMat, innerGeo, innerMat, gimbalGeo, gimbalMat1, gimbalMat2, coreHaloMat);

       // Subtle polar grid floor plane (deep holographic radar disk)
    const polarGrid = new THREE.PolarGridHelper(46, 12, 4, 96, 0x163829, 0x0c2218);
    polarGrid.position.y = -7.5;
    (polarGrid.material as THREE.Material).transparent = true;
    (polarGrid.material as THREE.Material).opacity = 0.28;
    scene.add(polarGrid);
    disposables.push(polarGrid.geometry, polarGrid.material as THREE.Material);

    // Concentric orbital guide rings (colors from Swarm3DPalette)
    // (ring bucket tags feed the §3.12 skin hot-swap applier)
    const ringMats: { mat: THREE.LineBasicMaterial; bucket: keyof typeof skinPalette.nodes }[] = [];
    const ringConfigs: { r: number; color: number; opacity: number; bucket: keyof typeof skinPalette.nodes }[] = [
      { r: 10.3, color: skinPalette.nodes.immortal, opacity: 0.26, bucket: "immortal" },
      { r: 19.0, color: skinPalette.nodes.vulnerable, opacity: 0.18, bucket: "vulnerable" },
      { r: 28.8, color: skinPalette.nodes.endangered, opacity: 0.14, bucket: "endangered" },
      { r: 40.0, color: skinPalette.nodes.webseed, opacity: 0.13, bucket: "webseed" },
    ];
    for (const rc of ringConfigs) {
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= 112; i++) {
        const a = (i / 112) * Math.PI * 2;
        pts.push(new THREE.Vector3(Math.cos(a) * rc.r, 0, Math.sin(a) * rc.r));
      }
      const g = new THREE.BufferGeometry().setFromPoints(pts);
      const m = new THREE.LineBasicMaterial({ color: rc.color, transparent: true, opacity: rc.opacity });
      scene.add(new THREE.Line(g, m));
      disposables.push(g, m);
      ringMats.push({ mat: m, bucket: rc.bucket });
    }

       // Multi-layer deep-space starfield representing the entire 1,250+ archive halo
    const starCount = Math.max(550, sceneAllRows.length);
    const starPos = new Float32Array(starCount * 3);
    const starCols = new Float32Array(starCount * 3);
    const tmpCol = new THREE.Color();
    for (let i = 0; i < starCount; i++) {
      const r = 47 + (((i * 7919) % 1000) / 1000) * 78;
      const theta = ((i * 2654435761) % 3600) * (Math.PI / 1800);
      const phi = Math.acos(2 * (((i * 1597334677) % 1000) / 1000) - 1);
      starPos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      starPos[i * 3 + 1] = r * Math.cos(phi) * 0.52;
      starPos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);

      const row = sceneAllRows[i];
      tmpCol.setHex(row ? skinPalette.nodes[row.bucket] : 0x38bdf8);
      starCols[i * 3] = tmpCol.r;
      starCols[i * 3 + 1] = tmpCol.g;
      starCols[i * 3 + 2] = tmpCol.b;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute("position", new THREE.BufferAttribute(starPos, 3));
    starGeo.setAttribute("color", new THREE.BufferAttribute(starCols, 3));
    const starMat = new THREE.PointsMaterial({
      size: 0.48,
      map: glowTexture,
      vertexColors: true,
      transparent: true,
      opacity: 0.55,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    scene.add(new THREE.Points(starGeo, starMat));
    disposables.push(starGeo, starMat);

       // Interactive archive nodes + satellites + 3D floating labels
    const sphereGeo = new THREE.SphereGeometry(1, 22, 22);
    const scenery = galaxyScenery(scene, glowTexture, sphereGeo);
    disposables.push(scenery);
    const satGeo = new THREE.SphereGeometry(0.11, 8, 8);
    const satMat = new THREE.MeshBasicMaterial({ color: 0xbbf7d0 });
    disposables.push(sphereGeo, satGeo, satMat);

    interface MeshEntry {
      node: SwarmNode;
      group: THREE.Group;
      mesh: THREE.Mesh;
      mat: THREE.MeshStandardMaterial;
      halo: THREE.Sprite;
      label?: THREE.Sprite;
      tierSpec: GlowTierSpec;
      breathPhase: number;
      seedCount: number;
      quantCount: number;
      satellites: { mesh: THREE.Mesh; radius: number; speed: number; phase: number }[];
      filamentIdx: number;
    }

    interface Packet {
      entryIdx: number;
      phase: number;
      speed: number;
      outward: boolean;
    }

    const entries: MeshEntry[] = [];
    // §3.12 fix: label sprites + bucket, hot-swapped on skin change
    // (texture tracked so the applier can dispose/replacement safely — )
    const labelMeta: {
      sprite: THREE.Sprite;
      node: SwarmNode;
      badge: string;
      texture: THREE.CanvasTexture;
    }[] = [];
    const pickableMeshes: THREE.Object3D[] = [];
    const packets: Packet[] = [];

    const filamentPositions = new Float32Array(sceneNodes.length * 6);
    const filamentColors = new Float32Array(sceneNodes.length * 6);
    let filamentCount = 0;

    const quants = new Map<string, Set<string>>();
    for (const { m } of sceneAllRows) {
      const base = normalizeModelRef(m.baseModel);
      if (!base || !m.quantization) continue;
      if (!quants.has(base)) quants.set(base, new Set());
      quants.get(base)!.add(m.quantization.toLowerCase());
    }
    sceneNodes.forEach((node, idx) => {
      const hex = skinPalette.nodes[node.bucket];
           // §3.1 brightness tier from swarm health — breathing base/amplitude/speed
      const tierSpec = GLOW_TIER_SPECS[glowTierForBucket(node.bucket)];
      const group = new THREE.Group();
      group.position.copy(node.position);

      const mat = new THREE.MeshStandardMaterial({
        color: hex,
        emissive: hex,
        emissiveIntensity: tierSpec.baseEmissive,
        roughness: 0.3,
        metalness: 0.2,
      });
      const mesh = new THREE.Mesh(sphereGeo, mat);
      mesh.scale.setScalar(node.radius);
      mesh.userData = { hash: node.m.infoHashHex.toLowerCase(), node };
      group.add(mesh);
      pickableMeshes.push(mesh);

      const haloMat = new THREE.SpriteMaterial({
        map: glowTexture,
        color: hex,
        transparent: true,
        opacity: tierSpec.haloOpacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const halo = new THREE.Sprite(haloMat);
      halo.scale.setScalar(node.radius * 4.0);
      group.add(halo);
      disposables.push(mat, haloMat);

           // 3D floating monospace label for top active swarms
      let label: THREE.Sprite | undefined;
      if (idx < TOP_3D_LABELS && node.health.seeders > 0) {
        const badge = `${node.health.seeders}S`;
        const built = createLabelSprite(node.m.title, badge, bucketHex[node.bucket]);
        built.sprite.position.set(0, node.radius + 1.15, 0);
        group.add(built.sprite);
        label = built.sprite;
        disposables.push(built.texture, built.material);
        // §3.12 fix: label texture is hot-swapped on skin change
        labelMeta.push({ sprite: built.sprite, node, badge, texture: built.texture });
      }

      // Allocate once for the larger of the two satellite populations.
      const satellites: MeshEntry["satellites"] = [];
      const seedCount = node.bucket === "immortal"
        ? Math.min(5, Math.max(2, Math.floor(Math.log2(node.health.seeders)))) : 0;
      const quantCount = Math.min(5, quants.get(normalizeModelRef(node.m.modelId))?.size ?? 0);
      const satCount = Math.max(seedCount, quantCount);
      if (satCount) {
        for (let s = 0; s < satCount; s++) {
          const sm = new THREE.Mesh(satGeo, satMat);
          group.add(sm);
          satellites.push({
            mesh: sm,
            radius: node.radius + 0.55 + s * 0.22,
            speed: 1.15 + s * 0.42,
            phase: (s / satCount) * Math.PI * 2,
          });
        }
      }

      let filamentIdx = -1;
      if (node.health.seeders > 0) {
        filamentIdx = filamentCount;
        const base = filamentCount * 6;
        filamentPositions[base] = 0;
        filamentPositions[base + 1] = 0;
        filamentPositions[base + 2] = 0;
        filamentPositions[base + 3] = node.position.x;
        filamentPositions[base + 4] = node.position.y;
        filamentPositions[base + 5] = node.position.z;

        tmpCol.setHex(hex);
        filamentColors[base] = tmpCol.r * 0.35;
        filamentColors[base + 1] = tmpCol.g * 0.35;
        filamentColors[base + 2] = tmpCol.b * 0.35;
        filamentColors[base + 3] = tmpCol.r;
        filamentColors[base + 4] = tmpCol.g;
        filamentColors[base + 5] = tmpCol.b;
        filamentCount++;

               // Spawn photonic peer packets streaming along this swarm's filament
        const pktCount =
          node.bucket === "immortal" ? 3 : node.bucket === "vulnerable" ? 2 : 1;
        for (let p = 0; p < pktCount; p++) {
          // Hard cap: the fountain can never exceed MAX_PACKETS particles.
          if (packets.length >= MAX_PACKETS) break;
          packets.push({
            entryIdx: idx,
            phase: (p / pktCount + seededUnit(node.m.infoHashHex, 10 + p)) % 1,
            speed: 0.14 + Math.min(0.28, Math.log10(node.health.seeders + node.health.leechers + 1) * 0.1),
            outward: p % 2 === 0,
          });
        }
      }

      scene.add(group);
      entries.push({
        node,
        group,
        mesh,
        mat,
        halo,
        label,
        tierSpec,
        breathPhase: seededUnit(node.m.infoHashHex, 7) * Math.PI * 2,
        satellites, seedCount, quantCount,
        filamentIdx,
      });
    });

    const audioNodes: GalaxyAudioNodeInput[] = entries.map((e) => ({
      infoHashHex: e.node.m.infoHashHex.toLowerCase(),
      seeders: e.node.health.seeders,
      position: {
        get x() {
          return e.group.position.x;
        },
        get y() {
          return e.group.position.y;
        },
        get z() {
          return e.group.position.z;
        },
      },
    }));

    // §3.4 weather/season FX: the pure weather.ts engine drives sky/season/
    // storm/aurora state from live feed inputs; weatherFx.ts renders it into
    // this scene (rain clouds anchored at nodePositionsRef, 极光/流萤 at night,
    // spring blossom). Frame is advanced every animate() tick.
    const weatherEngine = createWeatherEngine();
    const weatherFx = createWeatherFx({
      scene,
      resolveAnchorPosition: (hash) => nodePositionsRef.current.get(hash) ?? null,
      isNightMode: () => true, // galaxy is always the dark scheme
    });
    weatherFxRef.current = weatherFx;

    // §3.3/§3.10 identity FX: firefly avatar, mine halos, "你贡献过" highlight,
    // territory badges, galaxy trajectory — all keyed off nodePositionsRef.
    const identity = createIdentityFx({
      scene,
      resolveAnchorPosition: (hash) => nodePositionsRef.current.get(hash) ?? null,
    });
    identityFxRef.current = identity;
    identity.setViewer(viewerPubkeyRef.current);
    identity.setMine(mineHashesRef.current);
 // FX handle is fresh — let the zap-coin push effect re-attach to this build.
    setGalaxyFxBuild((v) => v + 1);

 // §3.11 replay views: the animate loop mutates these in place when the
 // TimelineHud scrubs — the scene is never rebuilt (acceptance 2).
    nodeViewsRef.current = entries.map((e) => ({
      infoHash: e.node.m.infoHashHex.toLowerCase(),
      bucket: e.node.bucket as HistoryBucket,
      radius: e.node.radius,
      mesh: e.mesh,
      material: e.mat,
      halo: e.halo,
      // replay keeps node.radius in sync with the driver-driven
      // rendered radius (selection reticle / flyToNode camera distance).
      node: e.node,
    }));
    // params tag per infoHash for params-driven replay sizing.
    replayParamsRef.current = new Map(
      entries.map((e) => [e.node.m.infoHashHex.toLowerCase(), e.node.m.params]),
    );

    // Bump the epoch so the contribution-wiring effect re-syncs the fresh fx
    setFxEpoch((n) => n + 1);

    // Active P2P filaments
    let filamentGeo: THREE.BufferGeometry | null = null;
    if (filamentCount > 0) {
      filamentGeo = new THREE.BufferGeometry();
      filamentGeo.setAttribute(
        "position",
        new THREE.BufferAttribute(filamentPositions.subarray(0, filamentCount * 6), 3),
      );
      filamentGeo.setAttribute(
        "color",
        new THREE.BufferAttribute(filamentColors.subarray(0, filamentCount * 6), 3),
      );
      const filamentMat = new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.17,
        blending: THREE.AdditiveBlending,
      });
      scene.add(new THREE.LineSegments(filamentGeo, filamentMat));
      disposables.push(filamentGeo, filamentMat);
    }

    // Photonic Peer Data Packets (Points)
    let packetGeo: THREE.BufferGeometry | null = null;
    if (packets.length > 0) {
      const pktPos = new Float32Array(packets.length * 3);
      // §3.2 fix: packet vertex colors come from the shared seam so
      // the skin hot-swap applier recomputes byte-identical colors.
      const pktCol = galaxyPacketColorArray(
        packets,
        (i) => skinPalette.nodes[entries[packets[i].entryIdx].node.bucket],
        tmpCol,
      );
      packetGeo = new THREE.BufferGeometry();
      packetGeo.setAttribute("position", new THREE.BufferAttribute(pktPos, 3));
      packetGeo.setAttribute("color", new THREE.BufferAttribute(pktCol, 3));
      const packetMat = new THREE.PointsMaterial({
        size: 0.72,
        map: glowTexture,
        vertexColors: true,
        transparent: true,
        opacity: 0.92,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      scene.add(new THREE.Points(packetGeo, packetMat));
      disposables.push(packetGeo, packetMat);
    }

    // §3.12 fix: skin hot-swap applier seam — recolors
    // the live scene in place (materials / vertex colors / label textures);
    // NO scene teardown on skin change. Weather drives fog density
    // per-frame, so only the fog color is swapped here. Label textures are
    // disposed on replacement and registered in `disposables`;
    // P2P packet vertex colors follow the new palette.
    const applyGalaxySkin = createGalaxySkinApplier({
      scene: scene as unknown as GalaxySkinHandles["scene"],
      bloomPass,
      ambientLight,
      coreLight,
      rimLight,
      coreWireMat,
      innerMat,
      gimbalMat1,
      gimbalMat2,
      coreHaloMat,
      ringMats,
      starGeo: starGeo as unknown as GalaxySkinHandles["starGeo"],
      starCount,
      allRows: sceneAllRows,
      entries: entries as unknown as GalaxySkinHandles["entries"],
      views: nodeViewsRef.current,
      filamentGeo: filamentGeo as unknown as GalaxySkinHandles["filamentGeo"],
      packetGeo: packetGeo as unknown as GalaxySkinHandles["packetGeo"],
      packets,
      labelMeta,
      disposables,
      tmpCol,
      initialPalette: skinPalette,
      createLabel: createLabelSprite,
      hexCss,
    });
    let activeMusic = skinDef.id;
    const route = galaxyRoute(entries, () => activeMusic);
    let nextChime = 0;
    galaxySkinApplyRef.current = (skin) => {
      activeMusic = skin.id;
      applyGalaxySkin(skin.palette, skin.nodeSizeDriver);
      const geometry = scenery.apply(skin);
      for (const entry of entries) {
        entry.mesh.geometry = geometry;
        const count = skin.satelliteAttachment === "quant-satellites" ? entry.quantCount : entry.seedCount;
        entry.satellites.forEach((sat, i) => {
          sat.mesh.visible = i < count;
          if (i < count) sat.phase = i / count * Math.PI * 2;
        });
      }
      polarGrid.visible = skin.id === "orbital-dark";
      for (const { mat } of ringMats) mat.visible = skin.nodeShape === "glow-sphere";
      satMat.color.setHex(skin.palette.core.inner);
      gimbal1.visible = gimbal2.visible = skin.nodeShape === "glow-sphere";
    };
    galaxySkinApplyRef.current(skinDef);

    // Dynamic Org-Family Constellation Lines (illuminates sibling models from the same org)
    const MAX_CONSTELLATION_SEGS = 48;
    const constPos = new Float32Array(MAX_CONSTELLATION_SEGS * 6);
    const constGeo = new THREE.BufferGeometry();
    constGeo.setAttribute("position", new THREE.BufferAttribute(constPos, 3));
    constGeo.setDrawRange(0, 0);
    const constMat = new THREE.LineBasicMaterial({
      color: 0x4ade80,
      transparent: true,
      opacity: 0.52,
      blending: THREE.AdditiveBlending,
    });
    const constLines = new THREE.LineSegments(constGeo, constMat);
    scene.add(constLines);
    disposables.push(constGeo, constMat);

       // Dual Reticle Ring on selected node
    const reticleGroup = new THREE.Group();
    const reticleGeo1 = new THREE.RingGeometry(1.38, 1.54, 40);
    const reticleGeo2 = new THREE.RingGeometry(1.85, 1.92, 40);
    const reticleMat1 = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.95,
    });
    const reticleMat2 = new THREE.MeshBasicMaterial({
      color: 0x4ade80,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.55,
    });
    reticleGroup.add(new THREE.Mesh(reticleGeo1, reticleMat1), new THREE.Mesh(reticleGeo2, reticleMat2));
    reticleGroup.visible = false;
    scene.add(reticleGroup);
    disposables.push(reticleGeo1, reticleGeo2, reticleMat1, reticleMat2);

       // Raycasting
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downPos = { x: 0, y: 0 };

    const updatePointer = (ev: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    };

    const onPointerMove = (ev: PointerEvent) => {
      if (ev.buttons) return;
      updatePointer(ev);
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(pickableMeshes, false);
      const prevHover = hoveredHashRef.current;
      if (hits.length > 0) {
        const hitNode = hits[0].object.userData.node as SwarmNode;
        hoveredHashRef.current = hitNode.m.infoHashHex.toLowerCase();
        renderer.domElement.style.cursor = "pointer";
        setHovered({ node: hitNode, x: ev.clientX, y: ev.clientY });
      } else {
        hoveredHashRef.current = null;
        renderer.domElement.style.cursor = "grab";
        setHovered(null);
      }
      if (prevHover !== hoveredHashRef.current) wakeRender();
    };

    const onPointerDown = (ev: PointerEvent) => {
      downPos = { x: ev.clientX, y: ev.clientY };
    };

    const onPointerUp = (ev: PointerEvent) => {
      if (ev.button !== 0) return;
      const dx = ev.clientX - downPos.x;
      const dy = ev.clientY - downPos.y;
      if (dx * dx + dy * dy > 36) return;
      updatePointer(ev);
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(pickableMeshes, false);
      if (hits.length > 0) {
        const hitNode = hits[0].object.userData.node as SwarmNode;
        setTourActive(false);
        flyToNode(hitNode);
        wakeRender();
               // §3.7 interaction SFX (real selection gesture; no-op while muted)
        sceneAudioRef.current?.playInteraction("tap");
      }
    };

    renderer.domElement.addEventListener("pointermove", onPointerMove);
    renderer.domElement.addEventListener("pointerdown", onPointerDown);
    renderer.domElement.addEventListener("pointerup", onPointerUp);

    const onResize = () => {
      const w = container.clientWidth || window.innerWidth;
      const h = container.clientHeight || window.innerHeight;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      composer.setSize(w, h);
      bloomPass.resolution.set(w, h);
      wakeRender();
    };
    const ro = new ResizeObserver(onResize);
    ro.observe(container);

      // 60 FPS Animation Loop (switches to on-demand rendering under prefers-reduced-motion)
    const reducedMotionQuery =
      typeof window !== "undefined" ? window.matchMedia?.("(prefers-reduced-motion: reduce)") : null;
    let rafId = 0;
    const clock = new THREE.Clock();
    let lastFrameT = 0;
    let dirtyFrame = true;

    function wakeRender() {
      dirtyFrame = true;
      if (rafId === 0) {
        rafId = requestAnimationFrame(animate);
      }
    }
    wakeRenderRef.current = wakeRender;

    controls.addEventListener("change", wakeRender);
    window.addEventListener("keydown", wakeRender);
    reducedMotionQuery?.addEventListener?.("change", wakeRender);

    function animate() {
      rafId = 0;
      const reduced = Boolean(reducedMotionQuery?.matches);
      const t = clock.getElapsedTime();
      const animT = reduced ? 0 : t;
      const dtSec = Math.min(0.1, Math.max(0, t - lastFrameT));
      lastFrameT = t;
      const hasActiveMotion =
        !reduced ||
        steerKeysRef.current.size > 0 ||
        autoOrbitRef.current ||
        tour.active ||
        Boolean(flyTargetRef.current || flyCamPosRef.current || focusFlyRef.current);
      if (!hasActiveMotion && !dirtyFrame) {
        return;
      }
      dirtyFrame = false;
      navigation.steer(steerKeysRef.current, dtSec);
      if (autoOrbitRef.current && !reduced) orbitSeconds.current += dtSec;
      scenery.update(orbitSeconds.current);

           // Central dual-gimbal relay core animation
      coreMesh.rotation.y = animT * 0.24;
      coreMesh.rotation.x = animT * 0.12;
      gimbal1.rotation.z = animT * 0.35;
      gimbal1.rotation.x = Math.sin(animT * 0.4) * 0.55;
      gimbal2.rotation.y = -animT * 0.28;
      const pulse = 1 + Math.sin(animT * 2.2) * 0.07;
      innerCore.scale.setScalar(pulse);
      coreHalo.scale.set(13 * pulse, 13 * pulse, 1);

      const activeHash = selectedHashRef.current;
      const focusHash = hoveredHashRef.current ?? activeHash;
      let activeEntry: MeshEntry | null = null;
      let focusEntry: MeshEntry | null = null;

      const filAttr = filamentGeo?.getAttribute("position") as THREE.BufferAttribute | undefined;

           // §3.10 mine view: non-contribution nodes dim toward 0.15 opacity
      const mineViewActive = mineViewRef.current;
      const mineSet = mineHashesRef.current;

      for (const e of entries) {
        const a = e.node.angle + orbitSeconds.current * e.node.orbitSpeed;
        const x = Math.cos(a) * e.node.orbitRadius;
        const y = e.node.yOffset + Math.sin(animT * 0.75 + e.node.angle) * 0.2;
        const z = Math.sin(a) * e.node.orbitRadius;
        e.group.position.set(x, y, z);

        const hashKey = e.node.m.infoHashHex.toLowerCase();
        let trackedPos = nodePositionsRef.current.get(hashKey);
        if (!trackedPos) {
          trackedPos = new THREE.Vector3();
          nodePositionsRef.current.set(hashKey, trackedPos);
        }
        trackedPos.set(x, y, z);

        // §3.1 health-driven breathing glow: emissive + halo breathe at the
        // node's health tier (per-node seeded phase so the forest feels alive)
        e.mat.emissiveIntensity = breathGlow(e.tierSpec, animT + e.breathPhase / e.tierSpec.breatheSpeed);
        (e.halo.material as THREE.SpriteMaterial).opacity = Math.max(
          0.05,
          e.tierSpec.haloOpacity * (1 + Math.sin(animT * e.tierSpec.breatheSpeed + e.breathPhase) * 0.35),
        );

        // §3.10 "我的星系" view: dim nodes the viewer never contributed to
        if (mineViewActive && !mineSet.has(hashKey)) {
          e.mat.emissiveIntensity *= 0.15;
          const hm = e.halo.material as THREE.SpriteMaterial;
          hm.opacity = Math.max(0.02, hm.opacity * 0.15);
        }

        for (const sat of e.satellites) {
          if (!sat.mesh.visible) continue;
          const sa = animT * sat.speed + sat.phase;
          sat.mesh.position.set(
            Math.cos(sa) * sat.radius,
            Math.sin(sa * 0.7) * 0.36,
            Math.sin(sa) * sat.radius,
          );
        }

        if (e.filamentIdx >= 0 && filAttr) {
          filAttr.setXYZ(e.filamentIdx * 2 + 1, x, y, z);
        }

               // Distance-fade 3D labels so they never clutter from afar
        if (e.label) {
          const camDist = camera.position.distanceTo(e.group.position);
          const fade = THREE.MathUtils.clamp(1.25 - camDist / 72, 0.18, 0.92);
          (e.label.material as THREE.SpriteMaterial).opacity = fade;
        }

        if (activeHash && hashKey === activeHash) activeEntry = e;
        if (focusHash && hashKey === focusHash) focusEntry = e;
      }

      if (filAttr) filAttr.needsUpdate = true;

           // Update streaming photonic data packets
      const pktAttr = packetGeo?.getAttribute("position") as THREE.BufferAttribute | undefined;
      if (pktAttr) {
        for (let i = 0; i < packets.length; i++) {
          const p = packets[i];
          const pos = entries[p.entryIdx].group.position;
          const rawProgress = (p.phase + animT * p.speed) % 1;
          const u = p.outward ? rawProgress : 1 - rawProgress;
          pktAttr.setXYZ(i, pos.x * u, pos.y * u, pos.z * u);
        }
        pktAttr.needsUpdate = true;
      }

      // Update dynamic lineage-family + org constellation arcs
      const cAttr = constGeo.getAttribute("position") as THREE.BufferAttribute;
      let segCount = 0;
      if (focusEntry) {
        const org = focusEntry.node.org;
        const p0 = focusEntry.group.position;
        const connected = new Set<typeof focusEntry>();
        // Prioritize cross-org model lineage relatives first (base/derivatives/quants)
        for (const e of entries) {
          if (e === focusEntry) continue;
          if (!isLineageRelated(focusEntry.node.m, e.node.m)) continue;
          if (segCount >= MAX_CONSTELLATION_SEGS) break;
          connected.add(e);
          const p1 = e.group.position;
          cAttr.setXYZ(segCount * 2, p0.x, p0.y, p0.z);
          cAttr.setXYZ(segCount * 2 + 1, p1.x, p1.y, p1.z);
          segCount++;
        }
               // Fill remaining budget with same-org constellation siblings
        if (org) {
          for (const e of entries) {
            if (e === focusEntry || connected.has(e) || e.node.org !== org) continue;
            if (segCount >= MAX_CONSTELLATION_SEGS) break;
            const p1 = e.group.position;
            cAttr.setXYZ(segCount * 2, p0.x, p0.y, p0.z);
            cAttr.setXYZ(segCount * 2 + 1, p1.x, p1.y, p1.z);
            segCount++;
          }
        }
      }
      constGeo.setDrawRange(0, segCount * 2);
      if (segCount > 0) cAttr.needsUpdate = true;

           // Reticle on selected node
      if (activeEntry) {
        reticleGroup.visible = true;
        reticleGroup.position.copy(activeEntry.group.position);
        reticleGroup.scale.setScalar(activeEntry.node.radius * (1 + Math.sin(t * 4) * 0.04));
        reticleGroup.lookAt(camera.position);
      } else {
        reticleGroup.visible = false;
      }

           // Smooth cinematic fly-to (both target AND camera position)
      if (flyTargetRef.current) {
        controls.target.lerp(flyTargetRef.current, 0.075);
        if (controls.target.distanceTo(flyTargetRef.current) < 0.06) {
          flyTargetRef.current = null;
        }
      }
      if (flyCamPosRef.current) {
        camera.position.lerp(flyCamPosRef.current, 0.06);
        if (camera.position.distanceTo(flyCamPosRef.current) < 0.12) {
          flyCamPosRef.current = null;
        }
      }

      // §3.8 focus deep-link timed fly-in: deterministic eased arrival over
      // FOCUS_FLY_DURATION_MS (smoothstep ease-in-out = document flight feel)
      const ff = focusFlyRef.current;
      if (ff) {
        const u = (performance.now() - ff.startMs) / FOCUS_FLY_DURATION_MS;
        const e = focusFlyEase(u);
        camera.position.lerpVectors(ff.fromCam, ff.toCam, e);
        controls.target.lerpVectors(ff.fromTarget, ff.toTarget, e);
        if (u >= 1) focusFlyRef.current = null;
      }

      tour.frame(dtSec, camera.position, controls.target, route, setCaption);
      controls.autoRotate = !tour.active && autoOrbitRef.current && !flyCamPosRef.current;
      controls.update();
      navigation.look(dtSec);

      // §3.7 sound field: focus node (hover → selection → nearest active)
      // drives ambient drone loudness via camera distance × health, and the
      // swarm-wide seeder total drives the ambience layer. All engine calls
      // are no-ops while muted (default) → zero overhead on the silent path.
      const audioFrame = pickGalaxyAudioFocus({
        cameraPosition: camera.position,
        selectedHash: activeHash,
        hoveredHash: hoveredHashRef.current,
        nodes: audioNodes,
        totalSeeders: countsRef.current?.seeders ?? 0,
      });
      if (audioFrame) {
        sceneAudioRef.current?.updateFrame({ ...audioFrame, skin: activeMusic });
        if (t >= nextChime && galaxyBlipEligible(audioFrame)) {
          playParticleBlip();
          nextChime = t + 1.75;
        }
      }

      // §3.4 weather: advance the pure engine on the wall clock, render the
      // frame into the scene and interpolate the fog density with the frame.
      const wFrame = weatherEngine.advance(Date.now() / 1000, weatherInputRef.current);
      weatherFx.update(t, wFrame);
      const sceneFog = scene.fog as THREE.FogExp2 | null;
      if (sceneFog) sceneFog.density = wFrame.fogDensity;

      // §3.3 firefly avatar: held WASD/QE steering force + per-frame tick
      const identity = identityFxRef.current;
      if (identity && identity.avatarVisible()) {
        const k = steerKeysRef.current;
        const dx =
          (k.has("d") || k.has("arrowright") ? 1 : 0) -
          (k.has("a") || k.has("arrowleft") ? 1 : 0);
        const dz =
          (k.has("s") || k.has("arrowdown") ? 1 : 0) -
          (k.has("w") || k.has("arrowup") ? 1 : 0);
        const dy = (k.has("e") ? 1 : 0) - (k.has("q") ? 1 : 0);
        if (dx !== 0 || dy !== 0 || dz !== 0) identity.steer(dx, dy, dz);
        identity.update(dtSec);
      }

 // §3.13 co-explore presence broadcast (no-op while the session is disabled)
      const coopClient = coopRef.current;
      if (coopClient && coopClient.isEnabled()) {
        coopClient.updatePosition(
          [camera.position.x, camera.position.y, camera.position.z],
          "galaxy",
        );
      }

      composer.render();
      const stillMoving =
        !reduced ||
        steerKeysRef.current.size > 0 ||
        autoOrbitRef.current ||
        tour.active ||
        dirtyFrame ||
        Boolean(flyTargetRef.current || flyCamPosRef.current || focusFlyRef.current);
      if (stillMoving && rafId === 0) {
        rafId = requestAnimationFrame(animate);
      }
    }
    animate();

    return () => {
      cancelAnimationFrame(rafId);
      orbitView.current = { position: camera.position.clone(), target: controls.target.clone() };
      ro.disconnect();
      navigation.dispose();
      controls.removeEventListener("start", onControlStart);
      controls.removeEventListener("change", wakeRender);
      window.removeEventListener("keydown", wakeRender);
      reducedMotionQuery?.removeEventListener?.("change", wakeRender);
      renderer.domElement.removeEventListener("pointermove", onPointerMove);
      renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      renderer.domElement.removeEventListener("pointerup", onPointerUp);
      // §3.4/§3.3/§3.11 scene-side releases
      weatherFx.dispose();
      weatherFxRef.current = null;
      identityFxRef.current?.dispose();
      identityFxRef.current = null;
      nodeViewsRef.current = [];
      galaxySkinApplyRef.current = null; // §3.12 fix
      wakeRenderRef.current = null;
      controls.dispose();
      // UnrealBloomPass owns its own render targets — EffectComposer.dispose()
      // only frees the composer's two ping-pong targets (no GPU leak)
      bloomPass.dispose();
      composer.dispose();
      for (const d of disposables) d.dispose();
      renderer.dispose();
      // release the WebGL context reference so repeated enter/exit does not
      // stack GPU contexts (browsers cap ~16 live WebGL contexts)
      renderer.forceContextLoss();
    };
    // §3.12 fix: skinId is intentionally NOT a dependency — skin
    // changes are applied in place by galaxySkinApplyRef (hot swap), the
    // scene/WebGL context is never torn down and rebuilt for a skin change.
       // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [webglOk, sceneNodes, sceneAllRows, flyToNode]);

  useEffect(() => {
    galaxySkinApplyRef.current?.(skinDef);
  }, [skinDef]);

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(key);
      // §3.7 confirmation SFX for the copy command gesture (no-op while muted)
      sceneAudioRef.current?.playInteraction("confirm");
      setTimeout(() => setCopied((cur) => (cur === key ? null : cur)), 1500);
    } catch {
      /* denied */
    }
  };

  if (!webglOk) {
    return (
      <main className="mx-auto max-w-[760px] px-4 py-16 space-y-4">
        <div className="rounded border border-edge bg-panel p-6 space-y-3 font-mono text-xs">
          <div className="text-primary font-semibold uppercase tracking-widest">
            {t("scene.webgl.title")}
          </div>
          <p className="text-ink-dim leading-relaxed">
            {t("scene.webgl.galaxy")}
          </p>
          <Link to="/swarm" className="inline-flex items-center gap-1.5 text-primary hover:underline">
            <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
            {t("scene.webgl.back")}
          </Link>
        </div>
      </main>
    );
  }

  const activeFiltersCount =
    (healthFilter !== "all" ? 1 : 0) + (formatFilter !== "all" ? 1 : 0) + (query.trim() ? 1 : 0);

  return (
    <main className="relative h-[calc(100dvh-56px)] min-h-[560px] w-full overflow-hidden bg-[#040706] text-ink select-none">
      {/* WebGL Canvas Container */}
      <div ref={containerRef} className="absolute inset-0 touch-none" />

      {tourActive && !zenMode && <TourHud scene="galaxy" caption={caption} tour={tour} stop={() => setTourActive(false)} />}
      <div hidden={tourActive}>
      {/* §3.7 sound opt-in toggle: default muted, gesture-enabled, persisted
          under openweights:audio and restored across scenes/reloads */}
      <SoundHudToggle
        className="absolute right-3 bottom-28 sm:bottom-3 z-30"
        onToggle={(enabled) => {
          if (enabled) sceneAudioRef.current?.playInteraction("tap");
        }}
      />

      {/* §3.3/§3.10 identity HUD: mine/total, contribution list, territory */}
      {!zenMode && (
        <IdentityHud
          controller={identityHudCtrl}
          totalModels={allRows.length}
          className="absolute top-16 left-3 z-30"
          focusedHash={selectedHash}
          isTerritory={(h) =>
            identityFxRef.current?.territories().has(h.toLowerCase()) ?? false
          }
          onToggleTerritory={(h) => {
 // §3.3 领地标记: persist the badge on the identity FX instance
            const fx = identityFxRef.current;
            if (!fx) return;
            const key = h.toLowerCase();
            if (fx.territories().has(key)) fx.unmarkTerritory(key);
            else fx.markTerritory(key);
          }}
          onToggleMineView={(active) => {
            mineViewRef.current = active;
            if (active) {
 // camera flies to the contribution centroid; animate dims the rest
              let cx = 0;
              let cy = 0;
              let cz = 0;
              let n = 0;
              for (const h of contributions.mine) {
                const p = nodePositionsRef.current.get(h);
                if (p) {
                  cx += p.x;
                  cy += p.y;
                  cz += p.z;
                  n++;
                }
              }
              if (n > 0) {
                const c = new THREE.Vector3(cx / n, cy / n, cz / n);
                flyTargetRef.current = c.clone();
                flyCamPosRef.current = c.clone().add(new THREE.Vector3(8, 10, 16));
                setTourActive(false);
              }
            }
          }}
        />
      )}

      {/* §3.13 co-explore HUD (zero relay traffic until the user opts in) */}
      {!zenMode && !catalogOpen && coop && <CoopHud className="absolute bottom-40 sm:bottom-16 right-3 z-30" client={coop} onRally={rallyTo} focusedHash={selectedHash} />}

      {/* §3.11 timeline HUD: mounted once ≥2 snapshots exist in IndexedDB */}
      {!zenMode && snapshots.length >= 2 && (
        <TimelineHud snapshots={snapshots} onFrame={applyReplayFrame} />
      )}

      {/* Zen Mode Floating Exit Pill */}
      {zenMode && (
        <button
          type="button"
          onClick={() => setZenMode(false)}
          className="absolute top-4 right-4 z-30 inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel/75 backdrop-blur-md px-3 py-1.5 font-mono text-xs text-ink-dim hover:border-primary hover:text-primary transition-colors cursor-pointer"
          title={t("scene.exitZen")}
        >
          <Eye className="w-3.5 h-3.5" aria-hidden="true" />
          {t("scene.showHud")}
        </button>
      )}

      {/* Slim Glassmorphic Top HUD */}
      {!zenMode && (
        <header className="pointer-events-none absolute inset-x-0 top-0 z-10 flex flex-col gap-2 p-3 sm:p-4">
          <div className="pointer-events-auto flex flex-wrap items-center justify-between gap-2">
            {/* Left: Back + Compact Brand + Live Telemetry */}
            <div className="flex items-center gap-2 flex-wrap">
              <Link
                to="/swarm"
                className="inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel/80 backdrop-blur-md px-2.5 py-1.5 font-mono text-xs text-ink-dim hover:border-primary hover:text-primary transition-colors"
              >
                <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                {t("scene.backSwarm")}
              </Link>
              <Link
                to="/discover/3d"
                className="hidden sm:inline-flex items-center gap-1.5 rounded border border-edge bg-panel/80 backdrop-blur-md px-2.5 py-1.5 font-mono text-[11px] text-ink-dim hover:border-primary hover:text-primary transition-colors"
              >
                <GitBranch className="w-3 h-3 text-primary" aria-hidden="true" />
                <span>{t("shell.nav.forest3d")}</span>
              </Link>
              <Link
                to="/families"
                className="hidden md:inline-flex items-center gap-1.5 rounded border border-edge bg-panel/80 backdrop-blur-md px-2.5 py-1.5 font-mono text-[11px] text-ink-dim hover:border-primary hover:text-primary transition-colors"
              >
                <Layers className="w-3 h-3 text-info" aria-hidden="true" />
                <span>{t("shell.nav.families")}</span>
              </Link>
              <div className="inline-flex items-center gap-2.5 rounded border border-edge bg-panel/80 backdrop-blur-md px-3 py-1.5 font-mono text-[11px] tabular-nums">
                <span className="font-display font-bold text-xs text-primary tracking-wide">
                  {t("scene.galaxyBrand")}
                </span>
                <span className="text-edge-strong">|</span>
                <span className="text-ink font-semibold">{allRows.length.toLocaleString()}</span>
                <span className="hidden sm:inline text-ink-faint">{humanSize(counts.bytes)}</span>
                <span className="text-ok font-semibold">{counts.seeders.toLocaleString()} S</span>
                <span className="hidden md:inline text-warn">{counts.leechers.toLocaleString()} L</span>
              </div>
            </div>

            {/* Right: Quick Action Controls */}
            <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
              <button
                type="button"
                onClick={() => setFiltersOpen((v) => !v)}
                className={`inline-flex items-center gap-1 rounded border px-2.5 py-1.5 transition-colors cursor-pointer backdrop-blur-md ${
                  filtersOpen || activeFiltersCount > 0
                    ? "border-primary bg-primary/15 text-primary font-semibold"
                    : "border-edge bg-panel/80 text-ink-dim hover:border-edge-strong hover:text-ink"
                }`}
              >
                <SlidersHorizontal className="w-3 h-3" aria-hidden="true" />
                {t("scene.filter")}{activeFiltersCount > 0 ? ` (${activeFiltersCount})` : ""}
              </button>

              <button
                type="button"
                onClick={() => setTourActive((v) => !v)}
                className={`inline-flex items-center gap-1 rounded border px-2.5 py-1.5 transition-colors cursor-pointer backdrop-blur-md ${
                  tourActive
                    ? "border-primary bg-primary text-on-primary font-semibold ow-glow"
                    : "border-edge bg-panel/80 text-ink-dim hover:border-primary hover:text-primary"
                }`}
                title={t("scene.tourCinematic")}
              >
                <Compass className={`w-3 h-3 ${tourActive ? "animate-spin" : ""}`} aria-hidden="true" />
                {tourActive ? t("scene.touring") : t("scene.tour.start")}
              </button>

              <button
                type="button"
                onClick={() => setAutoOrbit((v) => !v)}
                className={`inline-flex items-center gap-1 rounded border px-2.5 py-1.5 transition-colors cursor-pointer backdrop-blur-md ${
                  autoOrbit
                    ? "border-primary/50 bg-primary/10 text-primary"
                    : "border-edge bg-panel/80 text-ink-dim hover:text-ink"
                }`}
                title={t("scene.orbitTitle")}
              >
                {autoOrbit ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                <span className="hidden sm:inline">{t("scene.orbit")}</span>
              </button>

              <button
                type="button"
                onClick={resetCamera}
                className="inline-flex items-center gap-1 rounded border border-edge bg-panel/80 backdrop-blur-md px-2.5 py-1.5 text-ink-dim hover:border-edge-strong hover:text-ink transition-colors cursor-pointer"
                title={t("scene.resetTitle")}
              >
                <RotateCcw className="w-3 h-3" aria-hidden="true" />
                <span className="hidden md:inline">{t("scene.reset")}</span>
              </button>

              <button
                type="button"
                onClick={() => setCatalogOpen((v) => !v)}
                className={`inline-flex items-center gap-1 rounded border px-2.5 py-1.5 transition-colors cursor-pointer backdrop-blur-md ${
                  catalogOpen
                    ? "border-primary bg-primary/15 text-primary font-semibold"
                    : "border-edge bg-panel/80 text-ink-dim hover:text-ink"
                }`}
              >
                <List className="w-3 h-3" aria-hidden="true" />
                {t("scene.nodes", { count: filteredRows.length })}
              </button>

              <SkinHudSelect scene="galaxy" daylight={false} tone="panel" className="" />

              <button
                type="button"
                onClick={() => setZenMode(true)}
                className="inline-flex items-center gap-1 rounded border border-edge bg-panel/80 backdrop-blur-md px-2 py-1.5 text-ink-dim hover:border-edge-strong hover:text-ink transition-colors cursor-pointer"
                title={t("scene.hideHudTitle")}
                aria-label={t("scene.hideHudAria")}
              >
                <EyeOff className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Collapsible Filter Drawer */}
          {filtersOpen && (
            <div className="pointer-events-auto rounded border border-edge-strong bg-panel/90 backdrop-blur-md p-3 space-y-2.5 max-w-3xl">
              <div className="flex flex-col sm:flex-row gap-2">
                <label className="flex items-center gap-2 rounded border border-edge-strong bg-panel-subtle px-2.5 py-1.5 flex-1 focus-within:border-primary">
                  <Search className="w-3.5 h-3.5 text-ink-faint shrink-0" aria-hidden="true" />
                  <input
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={t("scene.searchPlaceholder")}
                    className="w-full bg-transparent font-mono text-xs text-ink placeholder:text-ink-faint focus:outline-none"
                    aria-label={t("scene.searchAria")}
                  />
                </label>
                {activeFiltersCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery("");
                      setHealthFilter("all");
                      setFormatFilter("all");
                    }}
                    className="rounded border border-edge bg-panel-subtle px-2.5 py-1.5 font-mono text-[11px] text-ink-dim hover:text-primary hover:border-primary cursor-pointer"
                  >
                    {t("scene.clear")}
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                {(
                  [
                    { id: "all", label: t("scene.allCount", { count: allRows.length }), cls: "text-ink" },
                    { id: "immortal", label: `${t("scene.bucket.immortal")} ${counts.immortal}`, cls: "text-ok" },
                    { id: "vulnerable", label: `${t("scene.bucket.vulnerable")} ${counts.vulnerable}`, cls: "text-warn" },
                    { id: "endangered", label: `${t("scene.bucket.endangered")} ${counts.endangered}`, cls: "text-danger" },
                    { id: "webseed", label: `${t("scene.bucket.webseed")} ${counts.webseed}`, cls: "text-info" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setHealthFilter(opt.id)}
                    className={`rounded border px-2 py-0.5 transition-colors cursor-pointer ${
                      healthFilter === opt.id
                        ? `border-primary bg-primary/15 ${opt.cls} font-semibold`
                        : `border-edge bg-panel-subtle ${opt.cls} opacity-80 hover:opacity-100`
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
                <span className="mx-1 text-edge-strong">|</span>
                {(["all", "gguf", "safetensors", "parquet", "other"] as const).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    onClick={() => setFormatFilter(fmt)}
                    className={`rounded border px-2 py-0.5 uppercase tracking-wider transition-colors cursor-pointer ${
                      formatFilter === fmt
                        ? "border-primary bg-primary/15 text-primary font-semibold"
                        : "border-edge bg-panel-subtle text-ink-dim hover:text-ink"
                    }`}
                  >
                    {fmt === "all" ? t("scene.anyFormat") : fmt}
                  </button>
                ))}
              </div>
            </div>
          )}
        </header>
      )}

      {/* Loading banner */}
      {status === "connecting" && allRows.length === 0 && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
          <div className="rounded border border-edge bg-panel/90 px-4 py-3 backdrop-blur-md">
            <LoadingLine text={t("scene.loading")} />
          </div>
        </div>
      )}

      {/* Hover Tooltip */}
      {hovered && !zenMode && (
        <div
          className="pointer-events-none fixed z-30 rounded border border-primary/50 bg-panel/95 px-3 py-2 shadow-2xl backdrop-blur-md max-w-xs"
          style={{
            left: Math.min(hovered.x + 14, window.innerWidth - 260),
            top: Math.max(hovered.y - 72, 70),
          }}
        >
          <div className="flex items-center gap-1.5 font-mono text-[10px]">
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: bucketHex[hovered.node.bucket] }}
            />
            <span className="uppercase tracking-wider text-ink-faint">
              {t(`scene.bucket.${hovered.node.bucket}`)}
            </span>
            <span className="text-ink-faint">·</span>
            <span className="text-ok font-semibold">{hovered.node.health.seeders} S</span>
            <span className="text-warn">{hovered.node.health.leechers} L</span>
            <span className="text-ink-faint">· {humanSize(hovered.node.m.totalSize)}</span>
          </div>
          <div className="font-display text-xs font-bold text-ink truncate mt-0.5">
            {hovered.node.m.title}
          </div>
          <div className="font-mono text-[10px] text-ink-faint truncate">
            {hovered.node.m.modelId}
          </div>
        </div>
      )}

      {/* Selected Archive Inspector Card (Bottom Left) */}
      {selectedNode && !zenMode && (
        <aside className="absolute left-3 right-3 sm:right-auto bottom-28 sm:left-4 xl:bottom-16 z-20 sm:w-[400px] max-h-[60dvh] overflow-y-auto rounded border border-primary/55 bg-panel/92 p-4 shadow-2xl backdrop-blur-md space-y-3 select-text">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap mb-1">
                <TypeBadge type={selectedNode.m.type} />
                <Badge
                  tone={
                    selectedNode.bucket === "immortal"
                      ? "verified"
                      : selectedNode.bucket === "vulnerable"
                        ? "claimed"
                        : selectedNode.bucket === "endangered"
                          ? "danger"
                          : "info"
                  }
                >
                  {t(`scene.bucket.${selectedNode.bucket}`)}
                </Badge>
                {selectedLineageRelatives > 0 && (
                  <Link
                    to={`/model/${selectedNode.m.infoHashHex}#lineage`}
                    className="inline-flex items-center gap-1 font-mono text-[10px] text-primary hover:underline"
                    title={t("scene.lineageTitle")}
                  >
                    <GitBranch className="w-2.5 h-2.5" aria-hidden="true" />
                    {tCount("scene.lineage", selectedLineageRelatives)}
                  </Link>
                )}
                {selectedOrgSiblings > 1 && (
                  <span className="font-mono text-[10px] text-ink-faint">
                    {t("scene.inOrg", { count: selectedOrgSiblings, org: selectedNode.org })}
                  </span>
                )}
              </div>
              <h2 className="font-display text-base font-bold text-ink truncate">
                {selectedNode.m.title}
              </h2>
              <div className="font-mono text-[11px] text-ink-faint truncate">
                {selectedNode.m.modelId}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setTourActive(false);
                setSelectedHash(null);
              }}
              className="rounded border border-edge bg-panel-subtle p-1 text-ink-dim hover:text-ink cursor-pointer"
              aria-label={t("scene.closeInspector")}
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="flex flex-wrap gap-1.5">
            <Chip>{humanSize(selectedNode.m.totalSize)}</Chip>
            <Chip tone="primary">{t("scene.seeders", { count: selectedNode.health.seeders })}</Chip>
            <Chip tone="warn">{t("scene.leechers", { count: selectedNode.health.leechers })}</Chip>
            {selectedNode.m.quantization && (
              <Chip tone="primary">{selectedNode.m.quantization}</Chip>
            )}
            {selectedNode.m.formats.map((f) => (
              <Chip key={f}>{f}</Chip>
            ))}
          </div>

          <div className="space-y-1.5">
            <button
              type="button"
              onClick={() => copyText("pull", downloadCommandFor(selectedNode.m, true))}
              className="w-full flex items-center justify-between gap-2 rounded border border-edge-strong bg-panel-subtle px-2.5 py-1.5 font-mono text-[11px] text-ink hover:border-primary transition-colors cursor-pointer text-left"
              title={t("scene.copyPull")}
            >
              <span className="truncate">
                <span className="text-primary mr-1.5">$</span>
                {downloadCommandFor(selectedNode.m, true)}
              </span>
              {copied === "pull" ? (
                <Check className="w-3.5 h-3.5 text-ok shrink-0" />
              ) : (
                <Copy className="w-3.5 h-3.5 text-ink-faint shrink-0" />
              )}
            </button>

            {selectedNode.m.type !== "dataset" && (
              <button
                type="button"
                onClick={() => copyText("run", runCommandFor(selectedNode.m))}
                className="w-full flex items-center justify-between gap-2 rounded border border-edge bg-panel-subtle px-2.5 py-1.5 font-mono text-[11px] text-ink-dim hover:border-primary hover:text-ink transition-colors cursor-pointer text-left"
                title={t("scene.copyRun")}
              >
                <span className="truncate inline-flex items-center gap-1.5">
                  <Terminal className="w-3 h-3 text-primary shrink-0" />
                  nf run {selectedNode.m.modelId}
                </span>
                {copied === "run" ? (
                  <Check className="w-3.5 h-3.5 text-ok shrink-0" />
                ) : (
                  <Copy className="w-3.5 h-3.5 text-ink-faint shrink-0" />
                )}
              </button>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 pt-0.5">
            <div className="flex items-center gap-2 flex-wrap">
              <Link
                to={`/model/${selectedNode.m.infoHashHex}`}
                className="ow-btn-primary inline-flex items-center gap-1.5 rounded bg-primary px-3.5 py-1.5 font-mono text-xs font-semibold uppercase tracking-wider text-on-primary hover:bg-primary-hover"
              >
                {t("scene.openModel")}
                <ExternalLink className="w-3 h-3" aria-hidden="true" />
              </Link>
              <Link
                to={`/discover/3d?focus=${selectedNode.m.infoHashHex}`}
                className="inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel-subtle px-3 py-1.5 font-mono text-xs text-ink-dim hover:border-primary hover:text-ink transition-colors"
                title={t("scene.viewForestTitle")}
              >
                <Compass className="w-3 h-3" aria-hidden="true" />
                {t("scene.viewForest")}
              </Link>
            </div>
            <span className="font-mono text-[10px] text-ink-faint">
              btih:{selectedNode.m.infoHashHex.slice(0, 10)}…
            </span>
          </div>
        </aside>
      )}

      {/* Collapsible Catalog Sidebar (Bottom Right) */}
      {catalogOpen && !zenMode && (
        <aside className="absolute right-3 bottom-32 sm:right-4 z-30 flex w-[min(calc(100%-1.5rem),21rem)] max-h-[50dvh] lg:max-h-[calc(100dvh-16rem)] flex-col overflow-hidden rounded border border-edge bg-panel/90 shadow-2xl backdrop-blur-md">
          <div className="flex items-center justify-between gap-2 border-b border-edge px-3.5 py-2.5">
            <div>
              <div className="font-display text-xs font-bold text-ink">
                {t("scene.nodesActive", { count: nodes.length })}
              </div>
              <div className="font-mono text-[10px] text-ink-faint">
                {t("scene.nodesHint", { drawn: MAX_INTERACTIVE_NODES, total: allRows.length })}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setCatalogOpen(false)}
              className="rounded border border-edge bg-panel-subtle p-1 text-ink-dim hover:text-ink cursor-pointer"
              aria-label={t("scene.hideSidebar")}
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>

          <ul className="min-h-0 flex-1 overflow-y-auto divide-y divide-edge/60">
            {nodes.length === 0 ? (
              <li className="px-3.5 py-6 font-mono text-xs text-ink-faint text-center">
                {t("scene.noMatch")}
              </li>
            ) : (
              nodes.map((node) => {
                const isSel = selectedHash === node.m.infoHashHex.toLowerCase();
                return (
                  <li key={node.m.infoHashHex}>
                    <button
                      type="button"
                      onClick={() => {
                        setTourActive(false);
                        flyToNode(node);
                        if (window.innerWidth < 1024) setCatalogOpen(false);
                      }}
                      className={`w-full px-3.5 py-2 text-left transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                        isSel ? "bg-primary/15" : "hover:bg-panel-elevated/70"
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: bucketHex[node.bucket] }}
                          />
                          <span className="font-display text-xs font-semibold text-ink truncate">
                            {node.m.title}
                          </span>
                        </div>
                        <div className="font-mono text-[10px] text-ink-faint truncate pl-3.5">
                          {humanSize(node.m.totalSize)}
                          {node.m.formats[0] ? ` · ${node.m.formats[0]}` : ""}
                        </div>
                      </div>
                      <span
                        className="font-mono text-[11px] font-semibold tabular-nums shrink-0"
                        style={{ color: bucketHex[node.bucket] }}
                      >
                        {node.health.seeders > 0 ? `${node.health.seeders} S` : "WS"}
                      </span>
                    </button>
                  </li>
                );
              })
            )}
          </ul>
        </aside>
      )}

      {/* Minimal Bottom Legend & Shortcuts */}
      {!selectedNode && !zenMode && (
        <div className="pointer-events-none absolute bottom-3 left-4 z-10 hidden lg:flex flex-col items-start gap-1 rounded border border-edge/80 bg-panel/70 backdrop-blur-md px-3 py-1.5 font-mono text-[10px] text-ink-faint">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full" style={{ backgroundColor: bucketHex.immortal }} /> {t("scene.bucket.immortal")}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full" style={{ backgroundColor: bucketHex.vulnerable }} /> {t("scene.bucket.vulnerable")}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full" style={{ backgroundColor: bucketHex.endangered }} /> {t("scene.bucket.endangered")}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full" style={{ backgroundColor: bucketHex.webseed }} /> {t("scene.bucket.webseed")}
          </span>
          <span>{t("scene.legend.drag")}</span>
          <span>{t("scene.legend.fly")}</span>
          <span>{t("scene.legend.keys")}</span>
        </div>
      )}
      </div>
    </main>
  );
}
