/**
 * CatalogTree — Procedural Botanical 3D Lineage Forest (`/discover?view=tree`).
 *
 * Inspired by high-performance instanced procedural Three.js forests:
 * - Every NostrFace model family grows as a real recursive botanical 3D tree
 *   with procedural painted bark grain, vertex-shader flaring surface roots,
 *   painted veined leaves, subsurface sunlight scattering, GPU wind sway, and
 *   distance LOD + green bark tinting (all in 3 instanced draw calls!).
 * - Trees with more descendants/leaves grow taller, thicker, deeper-branched,
 *   and richer in foliage; solo models start as slender young saplings.
 * - Each archive in a tree blooms as an interactive blossom node inside the
 *   canopy (emerald base, cyan derivative, lavender quant, amber external root).
 * - Continuous free-roam sweep across the entire meadow (orbit, right-drag /
 *   WASD pan, scroll dive-in, search & fly-to, autopilot tour, Sunlit/Twilight).
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Link, useSearchParams } from "react-router-dom";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import {
  Check,
  Compass,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Film,
  GitBranch,
  List,
  Pause,
  Play,
  RotateCcw,
  Search,
  Sparkles,
  Trees,
  Wind,
  X,
} from "lucide-react";
import type { Row } from "../lib/facets";
import { canopyTreatment, familySpecies, type TreeSpecies } from "../lib/forestSpecies";
import { catalogForest, type LineageRole } from "../lib/lineage";
import { downloadCommandFor, humanSize } from "../lib/format";
import { useTheme } from "../lib/theme";
import {
  autumnForLeecherShare,
  bloomForSeeders,
  parseFocusHash,
  WITHER_AGING_SECONDS,
  type ForestSwarmStats,
} from "../lib/forestVitality";
import { useSceneAudio } from "../lib/useSceneAudio";
import { SoundHudToggle } from "./SoundHudToggle";
import { t, tCount, useLocale } from "../lib/i18n";
import { CatalogDirectory, type CatalogDirectoryEntry } from "./CatalogDirectory";
import { Badge, Chip } from "./ui";
// §3.6/§3.12 theme skin presets (forest branch)
import {
  effectiveSkinId,
  resolveSkin,
  forestFogDensity,
  hexCss,
  subscribeSkinChanges,
  type ForestSkinDef,
} from "../lib/skins";
import { forestRoute } from "../lib/sceneTour";
import { TourHud, useSceneTour } from "./TourHud";
import { SkinHudSelect } from "./SkinHudSelect";
// §3.4 weather & seasons
import { createWeatherEngine, type WeatherEngineInput, type WeatherFrame } from "../lib/weather";
import { createMeadow, createNightGarden, createServerForest } from "../lib/forestScenery";
import { createCoralOcean } from "../lib/coralOcean";
import { createWeatherFx } from "../lib/weatherFx";
import { createHolidayFx } from "../lib/holidayFx";
import { readHolidayEnabled, resolveHolidayPhase } from "../lib/holidaySeason";
// §3.2 social & hybrid drag-to-breed (+ root bridges / pollen flows)
import {
  createHybridBoard,
  pollenPoint,
  rootBridgePoint,
  type HybridBoard,
  type HybridTreeSpec,
  type SocialGraph,
  type Vec3,
} from "../lib/forestSocial";
// §3.5 treasure/gardener quests + §3.9 rescue HUD controllers
import { isEndangered } from "../lib/quests";
import { createQuestHudFor, type QuestHudController } from "../lib/questHud";
import { GardenerHud, RescueHud, TreasureHud } from "./QuestHud";
// §3.9 rescue FX (endangered markers + one-shot celebration burst)
import { createRescueFx, type RescueFx } from "../lib/rescueFx";
// §3.3/§3.10 identity FX (firefly avatar + contribution highlights)
import { createIdentityFx, type IdentityFx } from "../lib/identityFx";
import { IdentityHud } from "./IdentityHud";
// §3.11 history snapshots + replay timeline
import {
  applySnapshotToNodes,
  createHistoryRecorder,
  createSnapshotStore,
  type HistoryBucket,
  type HistoryRecorder,
  type HistorySnapshot,
  type NodeVisualView,
} from "../lib/history";
import { TimelineHud } from "./TimelineHud";
// §3.13 multiplayer co-explore + live 3D forest travelers
import { peerColor, type CoopClient, type CoopPeer } from "../lib/multiplayer";
import { createForestPeersFx, type ForestPeersFx } from "../lib/forestPeersFx";
import { useCoopClient } from "../lib/useCoopClient";
import { CoopHud } from "./CoopHud";
// §3.5 flight race (canopy collision) — forest branch
import {
  nextRaceControls,
  type RaceCanopy,
  type RaceControlsHandoff,
} from "../lib/flightRace";
import { ForestRace } from "../lib/forestRace";
import { createRaceView } from "../lib/forestRaceView";
import { RaceHud } from "./RaceHud";
import { useViewer, useViewerContributions, useZapBadges } from "../lib/useViewer";
import {
  computeTimelapseSchedule,
  easeOutCrown,
  easeOutCubic,
  evaluateTimelapseFrame,
  flagshipVirtualLeafMass,
  resolveFlagshipShockwaves,
  type TimelapseSchedule,
} from "../lib/flagshipDrops";
import { ForestTimelapseHud, type TimelapseDurationSec } from "./ForestTimelapseHud";
import type { ParsedModelEvent } from "@nostrface/core";

type Forest = ReturnType<typeof catalogForest>;
type ForestTree = Forest["trees"][number];

const ROLE_HEX: Record<LineageRole | "external", string> = {
  base: "#10b981",
  derivative: "#38bdf8",
  quant: "#c084fc",
  external: "#f59e0b",
};

const ROLE_COLOR: Record<LineageRole | "external", number> = {
  base: 0x34d399,
  derivative: 0x38bdf8,
  quant: 0xc084fc,
  external: 0xfbbf24,
};

const GOLDEN_ANGLE = 2.399963229728653;
const DEFAULT_CAM_POS = new THREE.Vector3(0, 20, 48);
const DEFAULT_CAM_TARGET = new THREE.Vector3(0, 6, 0);
const TOP_SIGNPOST_TREES = 18;

const LOD_FADE_START = 115;
const LOD_MAX_DISTANCE = 220;
const LOD_SWAY_FADE_START = 35;
const LOD_SWAY_DISTANCE = 75;

interface PlacedNode {
  id: number; // >= 0 index into forest.nodes, < 0 external virtual root
  treeIdx: number;
  role: LineageRole | "external";
  pos: THREE.Vector3;
  radius: number;
  label: string;
}

interface PlacedTree {
  form: TreeSpecies;
  treeIdx: number;
  tree: ForestTree;
  origin: THREE.Vector3;
  height: number;
  trunkRadius: number;
  canopyRadius: number;
  leafCount: number;
  isFlagship?: boolean;
  totalSeeders: number;
  rootLabel: string;
  nodeIndices: number[]; // indices into placedNodes
}

interface BotanicalForestData {
  trees: PlacedTree[];
  nodes: PlacedNode[];
  branchMatrices: THREE.Matrix4[];
  branchTreeIds: number[];
  leafMatrices: THREE.Matrix4[];
  leafTreeIds: number[];
  leafColors: number[];
  leafRandoms: number[];
  leafWobbleX: number[];
  leafWobbleY: number[];
  leafSwayPhase: number[];
  /** per-leaf §3.1 vitality scalars, parallel to leafMatrices/leafTreeIds */
  leafBloom: number[];
  leafAutumn: number[];
  /** unix seconds of oldest member scrape report, -1 when unknown */
  leafScrapedAt: number[];
  /** 1 when the tree aggregates any known seeders (blocks withering) */
  leafHasSeeders: number[];
  maxRadius: number;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash32(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function shortModelName(modelId: string, maxLen = 26): string {
  const clean = modelId.replace(/\/+$/, "");
  const tail = clean.split("/").pop() || clean;
  if (tail.length <= maxLen) return tail;
  const half = Math.floor(maxLen / 2) - 1;
  return `${tail.slice(0, half)}…${tail.slice(-half)}`;
}

function detectWebGL(): boolean {
  try {
    const c = document.createElement("canvas");
    return Boolean(c.getContext("webgl2") || c.getContext("webgl"));
  } catch {
    return false;
  }
}

/** Alternative canopy silhouettes. The same alpha mask is used for shadows. */
function createCanopyTexture(spec: ForestSkinDef["texture"]): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext("2d")!;
  const gradient = ctx.createLinearGradient(0, 0, 0, 128);
  spec.leafColors.forEach((color, i) => gradient.addColorStop(i / 2, hexCss(color)));
  const accent = hexCss(spec.emissive?.color ?? spec.leafColors[0]);
  if (spec.kind === "circuit-leaf") {
    const plate = new Path2D("M64 3 L101 32 V85 L76 108 V125 H52 V108 L27 85 V32 Z");
    ctx.fillStyle = gradient;
    ctx.fill(plate);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 3;
    ctx.stroke(plate);
    ctx.stroke(new Path2D("M64 124 V25 M64 94 L42 72 V48 M64 74 L86 52 V36"));
    ctx.fillStyle = accent;
    for (const [x, y] of [[42, 48], [86, 36], [64, 25]]) {
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    ctx.strokeStyle = gradient;
    ctx.lineCap = "round";
    ctx.lineWidth = 17;
    ctx.stroke(new Path2D("M64 122 Q60 60 66 11 M63 94 Q21 85 19 48 M64 76 Q100 68 105 32 M63 52 Q40 46 37 22"));
    ctx.fillStyle = accent;
    for (const [x, y] of [[66, 11], [19, 48], [105, 32], [37, 22]]) {
      ctx.beginPath();
      ctx.arc(x, y, 9, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Procedural 128x128 painted botanical leaf with central + side veins & mipmaps. */
function createLeafTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, size, size);

  const leafPath = () => {
    ctx.beginPath();
    ctx.moveTo(size * 0.5, size * 0.03);
    ctx.bezierCurveTo(size * 0.78, size * 0.18, size * 0.82, size * 0.65, size * 0.5, size * 0.97);
    ctx.bezierCurveTo(size * 0.18, size * 0.65, size * 0.22, size * 0.18, size * 0.5, size * 0.03);
  };

  const gradient = ctx.createLinearGradient(0, 0, 0, size);
  gradient.addColorStop(0, "#76c46b");
  gradient.addColorStop(0.3, "#5ea856");
  gradient.addColorStop(0.7, "#4b9446");
  gradient.addColorStop(1, "#3c8037");

  leafPath();
  ctx.fillStyle = gradient;
  ctx.fill();

  const rand = mulberry32(90210);
  ctx.globalCompositeOperation = "overlay";
  for (let i = 0; i < 500; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const b = rand() * 40 - 20;
    ctx.fillStyle = `rgba(${128 + b}, ${128 + b}, ${128 + b}, 0.04)`;
    ctx.fillRect(x, y, 3, 3);
  }
  ctx.globalCompositeOperation = "source-over";

  ctx.save();
  leafPath();
  ctx.clip();

   // Central vein
  ctx.strokeStyle = "rgba(32, 58, 28, 0.2)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(size * 0.5, size * 0.08);
  ctx.quadraticCurveTo(size * 0.5, size * 0.5, size * 0.5, size * 0.92);
  ctx.stroke();

   // Highlight along midrib
  ctx.strokeStyle = "rgba(155, 200, 145, 0.12)";
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(size * 0.5, size * 0.1);
  ctx.quadraticCurveTo(size * 0.48, size * 0.5, size * 0.5, size * 0.88);
  ctx.stroke();

   // Side veins
  ctx.strokeStyle = "rgba(38, 64, 34, 0.12)";
  ctx.lineWidth = 1;
  for (let i = 0; i < 6; i++) {
    const y = size * (0.2 + i * 0.11);
    const spread = size * (0.18 + i * 0.02);
    ctx.beginPath();
    ctx.moveTo(size * 0.5, y);
    ctx.quadraticCurveTo(size * 0.5 - spread * 0.5, y + size * 0.04, size * 0.5 - spread, y + size * 0.06);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(size * 0.5, y);
    ctx.quadraticCurveTo(size * 0.5 + spread * 0.5, y + size * 0.04, size * 0.5 + spread, y + size * 0.06);
    ctx.stroke();
  }
  ctx.restore();

  ctx.globalCompositeOperation = "source-atop";
  const edgeGrad = ctx.createRadialGradient(size / 2, size / 2, size * 0.15, size / 2, size / 2, size * 0.5);
  edgeGrad.addColorStop(0, "rgba(0,0,0,0)");
  edgeGrad.addColorStop(0.7, "rgba(0,0,0,0)");
  edgeGrad.addColorStop(1, "rgba(0,0,0,0.09)");
  ctx.fillStyle = edgeGrad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  return tex;
}

/** Procedural 256x256 bark grain texture with cracks, raised wood, and knots. */
function createBarkTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const rand = mulberry32(424242);

  ctx.fillStyle = "#4a3520";
  ctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 42; i++) {
    const x = rand() * size;
    const width = 1 + rand() * 4;
    const l = rand() > 0.5 ? 25 : -25;
    ctx.fillStyle = `rgba(${100 + l}, ${60 + l}, ${30 + l}, 0.4)`;
    ctx.fillRect(x, 0, width, size);
  }

  for (let i = 0; i < 20; i++) {
    const y = rand() * size;
    ctx.strokeStyle = `rgba(0, 0, 0, ${0.15 + rand() * 0.25})`;
    ctx.lineWidth = 1 + rand() * 2;
    ctx.beginPath();
    ctx.moveTo(0, y);
    for (let x = 0; x < size; x += 8) {
      ctx.lineTo(x, y + (rand() - 0.5) * 6);
    }
    ctx.stroke();
  }

  for (let i = 0; i < 16; i++) {
    ctx.fillStyle = `rgba(160, 120, 80, ${0.1 + rand() * 0.15})`;
    ctx.fillRect(rand() * size, rand() * size, 5 + rand() * 15, 20 + rand() * 40);
  }

  for (let i = 0; i < 750; i++) {
    const b = rand() > 0.5 ? 35 : -35;
    ctx.fillStyle = `rgba(${100 + b}, ${65 + b}, ${35 + b}, 0.15)`;
    ctx.fillRect(rand() * size, rand() * size, 2, 2);
  }

  for (let i = 0; i < 5; i++) {
    ctx.beginPath();
    ctx.arc(rand() * size, rand() * size, 3 + rand() * 8, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(20, 10, 5, ${0.3 + rand() * 0.3})`;
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  return tex;
}

function makeLabelSprite(
  text: string,
  accentHex: string,
  subText: string | undefined,
  daylight: boolean,
  scaleFactor = 1,
): { sprite: THREE.Sprite; tex: THREE.CanvasTexture; mat: THREE.SpriteMaterial } {
  const canvas = document.createElement("canvas");
  const dpr = 2;
  const w = 380;
  const h = subText ? 68 : 48;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(dpr, dpr);

  ctx.fillStyle = daylight ? "rgba(15, 29, 24, 0.84)" : "rgba(4, 15, 20, 0.86)";
  ctx.strokeStyle = `${accentHex}cc`;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.roundRect(6, 4, w - 12, h - 8, 8);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = accentHex;
  ctx.beginPath();
  ctx.arc(20, 24, 4.5, 0, Math.PI * 2);
  ctx.fill();

  ctx.font = "600 16px 'JetBrains Mono', ui-monospace, monospace";
  ctx.fillStyle = "#f8fafc";
  ctx.textBaseline = "middle";
  ctx.fillText(shortModelName(text, 28), 32, 24);

  if (subText) {
    ctx.font = "500 12px 'JetBrains Mono', ui-monospace, monospace";
    ctx.fillStyle = "#cbd5e1";
    ctx.fillText(subText, 32, 46);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.minFilter = THREE.LinearFilter;
  const mat = new THREE.SpriteMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
    depthTest: false,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(5.4 * scaleFactor, (subText ? 0.96 : 0.7) * scaleFactor, 1);
  return { sprite, tex, mat };
}

/**
 * Procedurally generate an entire botanical forest from NostrFace's model families.
 * Families with more descendants grow taller, thicker, deeper-branched, and fuller
 * with veined leaves; standalone models grow as delicate saplings around the outer grove.
 */
export function buildBotanicalForest(
  forest: Forest,
  seederMap: Map<string, number>,
  swarmStatsMap: Map<string, ForestSwarmStats>,
  familiesOnly: boolean,
): BotanicalForestData {
  const sourceTrees = familiesOnly
    ? forest.trees.filter(
        (t) =>
          t.ids.length > 1 ||
          Boolean(t.external) ||
          t.ids.some((id) => {
            const m = forest.nodes[id]?.m;
            return m ? flagshipVirtualLeafMass(m.modelId, m.totalSize) > 1 : false;
          }),
      )
    : forest.trees;
  const activeTrees = sourceTrees.length > 0 ? sourceTrees : forest.trees;

  const placedTrees: PlacedTree[] = [];
  const placedNodes: PlacedNode[] = [];
  const branchMatrices: THREE.Matrix4[] = [];
  const branchTreeIds: number[] = [];
  const leafMatrices: THREE.Matrix4[] = [];
  const leafTreeIds: number[] = [];
  const leafColors: number[] = [];
  const leafRandoms: number[] = [];
  const leafWobbleX: number[] = [];
  const leafWobbleY: number[] = [];
  const leafSwayPhase: number[] = [];
  const leafBloom: number[] = [];
  const leafAutumn: number[] = [];
  const leafScrapedAt: number[] = [];
  const leafHasSeeders: number[] = [];

  const up = new THREE.Vector3(0, 1, 0);
  const quat = new THREE.Quaternion();
  const scaleVec = new THREE.Vector3();
  const mat4 = new THREE.Matrix4();
  const colorTmp = new THREE.Color();
  const localBottom = new THREE.Vector3(0, -0.5, 0);

  const placedCircles: { x: number; z: number; r: number }[] = [];
  let maxRadius = 28;

  const addFoliageLeaves = (
    species: ReturnType<typeof familySpecies>,
    branchEnd: THREE.Vector3,
    branchDir: THREE.Vector3,
    leafSize: number,
    density: number,
    spread: number,
    leafHue: number,
    leafLightness: number,
    topRadius: number,
    level: number,
    maxLevel: number,
    treeIdx: number,
    rand: () => number,
  ) => {
    const perp1 = new THREE.Vector3(1, 0, 0);
    if (Math.abs(branchDir.y) > 0.9) perp1.set(0, 0, 1);
    perp1.crossVectors(branchDir, perp1).normalize();
    const perp2 = new THREE.Vector3().crossVectors(branchDir, perp1).normalize();

    for (let i = 0; i < density; i++) {
      const aroundAngle = rand() * Math.PI * 2;
      const outward = new THREE.Vector3()
        .addScaledVector(perp1, Math.cos(aroundAngle))
        .addScaledVector(perp2, Math.sin(aroundAngle))
        .normalize();

      const along = (rand() - 0.35) * spread * 0.55;
      const attachPoint = branchEnd
        .clone()
        .addScaledVector(branchDir, along)
        .addScaledVector(outward, topRadius);

      const stemDir = new THREE.Vector3()
        .addScaledVector(outward, 0.5 + rand() * 0.32)
        .addScaledVector(branchDir, 0.3 + rand() * 0.4)
        .add(new THREE.Vector3(0, 0.22 + rand() * 0.3, 0))
        .normalize();

      if (species.form === "willow") {
        stemDir.y = -1.65;
        stemDir.normalize();
      } else if (species.form === "palm") {
        stemDir.y -= 0.64;
        stemDir.normalize();
      }
      const leafUp = stemDir;
      const leafNormal = new THREE.Vector3(0, 1, 0).addScaledVector(
        outward,
        (rand() - 0.5) * 0.5,
      );
      leafNormal.sub(leafUp.clone().multiplyScalar(leafNormal.dot(leafUp))).normalize();
      if (leafNormal.lengthSq() < 0.1) {
        leafNormal.copy(outward);
        leafNormal.sub(leafUp.clone().multiplyScalar(leafNormal.dot(leafUp))).normalize();
      }
      const leafRight = new THREE.Vector3().crossVectors(leafUp, leafNormal).normalize();
      leafNormal.crossVectors(leafRight, leafUp).normalize();

      const rotMatrix = new THREE.Matrix4().makeBasis(leafRight, leafUp, leafNormal);
      const jitterQuat = new THREE.Quaternion().setFromEuler(
        new THREE.Euler(
          (rand() - 0.5) * 0.32,
          (rand() - 0.5) * 0.32,
          (rand() - 0.5) * 0.22,
        ),
      );
      const leafQuat = new THREE.Quaternion().setFromRotationMatrix(rotMatrix).multiply(jitterQuat);
      const rotatedBottom = localBottom.clone().applyQuaternion(leafQuat);

      const taperFactor = 0.82 + 0.18 * (1 - level / Math.max(1, maxLevel));
      const leafScale = leafSize * (0.55 + rand() * 0.52) * taperFactor;
      const leafPos = attachPoint.clone().sub(rotatedBottom.multiplyScalar(leafScale * species.length));

      scaleVec.set(leafScale * species.width, leafScale * species.length, leafScale);
      mat4.compose(leafPos, leafQuat, scaleVec);
      leafMatrices.push(mat4.clone());
      leafTreeIds.push(treeIdx);

      // Vary individual leaves around the family hue.
      let h = leafHue + (rand() - 0.5) * 0.05;
      let s = 0.55 + rand() * 0.16;
      let l = leafLightness + (rand() - 0.5) * 0.08;
      if (rand() < 0.16) {
        if (rand() < 0.55) {
          h += 0.032; // sunlit warm gold-green tinge
          l = Math.min(0.9, l + 0.08);
        } else {
          s = Math.max(0.1, s - 0.24); // soft sage-gray tinge
          l = Math.max(0.18, l - 0.06);
        }
      }
      colorTmp.setHSL(h, s, l);
      leafColors.push(colorTmp.r, colorTmp.g, colorTmp.b);
      leafRandoms.push(rand());
      leafWobbleX.push((rand() - 0.5) * 0.12);
      leafWobbleY.push((rand() - 0.5) * 0.12);
      leafSwayPhase.push(rand() * Math.PI * 2);
    }
  };

  activeTrees.forEach((tree, treeIdx) => {
    const leafCount = tree.ids.length;
    const seedKey = tree.external || forest.nodes[tree.id].m.infoHashHex;
    const rootLabel = tree.external || forest.nodes[tree.id].m.modelId;
    const species = familySpecies(rootLabel, forest.nodes[tree.id].m.architecture);
    const rand = mulberry32(hash32(seedKey));

    let totalSeeders = 0;
    for (const id of tree.ids) {
      totalSeeders += seederMap.get(forest.nodes[id].m.infoHashHex.toLowerCase()) ?? 0;
    }

       // §3.1 vitality aggregation across the family: swarm stats per member
    let totalLeechers = 0;
    let oldestScrapedAt = Number.POSITIVE_INFINITY;
    let hasScrape = false;
    for (const id of tree.ids) {
      const stats = swarmStatsMap.get(forest.nodes[id].m.infoHashHex.toLowerCase());
      if (!stats) continue;
      totalLeechers += stats.leechers;
      if (stats.scrapedAt != null && Number.isFinite(stats.scrapedAt)) {
        hasScrape = true;
        oldestScrapedAt = Math.min(oldestScrapedAt, stats.scrapedAt);
      }
    }
    const treeBloom = bloomForSeeders(totalSeeders);
    const treeAutumn = autumnForLeecherShare(totalLeechers, totalSeeders);
    const treeScrapedAtValue = hasScrape ? oldestScrapedAt : -1;
    const treeHasSeeders = totalSeeders > 0 ? 1 : 0;

       // Strength & growth driven by family descendants AND frontier flagship parameter mass!
    let virtualLeafFloor = 1;
    for (const id of tree.ids) {
      const m = forest.nodes[id]?.m;
      if (m) {
        virtualLeafFloor = Math.max(
          virtualLeafFloor,
          flagshipVirtualLeafMass(m.modelId, m.totalSize),
        );
      }
    }
    const isFlagship = virtualLeafFloor > 1;
    const effectiveLeaves = Math.max(leafCount, virtualLeafFloor);

    const seederBoost = Math.min(0.28, Math.log10(totalSeeders + 1) * 0.12);
    const treeScale =
      effectiveLeaves === 1
        ? 0.42 + rand() * 0.22 + seederBoost * 0.35
        : Math.min(2.15, 0.72 + Math.pow(effectiveLeaves, 0.42) * 0.42 + seederBoost);

    const maxLevels =
      effectiveLeaves >= 10 ? 4 : effectiveLeaves >= 4 ? 3 : effectiveLeaves >= 2 ? 3 : 1;
    const branchesPerNode = 3;
    const trunkLength = (effectiveLeaves === 1 ? 2.5 + rand() * 1.1 : 3.8 + rand() * 1.6) * treeScale * species.height;
    const trunkRadius = (effectiveLeaves === 1 ? 0.14 + rand() * 0.05 : 0.22 + rand() * 0.08) * treeScale * species.girth;
    const canopyRadius = trunkLength / species.height * (effectiveLeaves === 1 ? 0.65 : 0.95) * species.spread;
    const minClearance = effectiveLeaves === 1 ? Math.max(2.8, canopyRadius + 1) : canopyRadius * 1.38 + 2.4;

       // Non-overlapping Fibonacci meadow clearing: ancient giant trees near center, saplings outward
    let gx = 0;
    let gz = 0;
    const placementJitter = (rand() - 0.5) * 0.4;
    if (treeIdx > 0) {
      let spiralR =
        effectiveLeaves > 1
          ? 6.0 + Math.sqrt(treeIdx) * 6.4
          : Math.max(34, Math.sqrt(treeIdx) * 4.2);
      const baseTheta = treeIdx * GOLDEN_ANGLE + placementJitter;
      for (let attempt = 0; attempt < 26; attempt++) {
        const theta = baseTheta + attempt * 0.44;
        const candX = Math.cos(theta) * spiralR;
        const candZ = Math.sin(theta) * spiralR;
        let collides = false;
        const checkLimit = Math.min(placedCircles.length, effectiveLeaves > 1 ? placedCircles.length : 130);
        for (let c = 0; c < checkLimit; c++) {
          const other = placedCircles[c];
          const minDist = other.r + minClearance;
          const dx = candX - other.x;
          const dz = candZ - other.z;
          if (dx * dx + dz * dz < minDist * minDist) {
            collides = true;
            break;
          }
        }
        if (!collides) {
          gx = candX;
          gz = candZ;
          break;
        }
        spiralR += effectiveLeaves > 1 ? 2.8 : 1.8;
        gx = Math.cos(theta) * spiralR;
        gz = Math.sin(theta) * spiralR;
      }
    }

    placedCircles.push({ x: gx, z: gz, r: minClearance });
    maxRadius = Math.max(maxRadius, Math.hypot(gx, gz) + canopyRadius + 8);

    const origin = new THREE.Vector3(gx, 0, gz);
    const treeRotation = rand() * Math.PI * 2;
    const leafHue = species.hue + (rand() - 0.5) * 0.034;
    const leafLightness = 0.36 + rand() * 0.14;

    const dir0 = new THREE.Vector3((rand() - 0.5) * 0.1, 1, (rand() - 0.5) * 0.1).normalize();
    const terminalTips: THREE.Vector3[] = [];
    let trunkTopPos = new THREE.Vector3(gx, trunkLength, gz);
    let maxY = trunkLength;

    const growBranch = (
      start: THREE.Vector3,
      direction: THREE.Vector3,
      length: number,
      radius: number,
      level: number,
    ) => {
      if (level > maxLevels || radius < 0.015) return;

      const end = start.clone().addScaledVector(direction, length);
      const mid = start.clone().lerp(end, 0.5);
      if (level === 0) trunkTopPos = end.clone();
      if (end.y > maxY) maxY = end.y;

      quat.setFromUnitVectors(up, direction);
      const topRadius = radius * 0.58;
      const avgRadius = (radius + topRadius) * 0.5;
      scaleVec.set(avgRadius, length, avgRadius);
      mat4.compose(mid, quat, scaleVec);
      branchMatrices.push(mat4.clone());
      branchTreeIds.push(treeIdx);

           // Attach lush painted botanical leaves across outer canopy boughs
      const leafStartLevel = leafCount >= 6 ? Math.max(1, maxLevels - 2) : Math.max(1, maxLevels - 1);
      if (level >= leafStartLevel) {
        if (level >= Math.max(1, maxLevels - 1)) terminalTips.push(end.clone());
        const baseDensity =
          leafCount === 1
            ? 5 + Math.floor(rand() * 3)
            : leafCount >= 8
              ? 9 + Math.floor(rand() * 4)
              : 7 + Math.floor(rand() * 3);
        const leafSize = (leafCount === 1 ? 0.9 : 1.04) * Math.min(1.5, Math.max(0.68, treeScale));
        addFoliageLeaves(
          species,
          end,
          direction,
          leafSize,
          baseDensity,
          0.95 * Math.min(1.45, treeScale),
          leafHue,
          leafLightness,
          topRadius,
          level,
          maxLevels,
          treeIdx,
          rand,
        );
      }

      if (level < maxLevels) {
        const numChildren =
          level === 0
            ? (species.form === "cedar" || species.form === "palm" ? 7 : branchesPerNode + 1)
            : Math.max(2, branchesPerNode - Math.floor(level * 0.35));

        for (let i = 0; i < numChildren; i++) {
          const twistAngle = (i / numChildren) * Math.PI * 2 + rand() * 0.55 + treeRotation;
          const bendAngle = species.angle * (level === 0 ? 1 : 0.62) + (rand() - 0.5) * 0.26;

          const perp = new THREE.Vector3(1, 0, 0);
          if (Math.abs(direction.y) < 0.9) {
            perp.crossVectors(up, direction).normalize();
          } else {
            perp.crossVectors(new THREE.Vector3(0, 0, 1), direction).normalize();
          }

          const childDir = direction
            .clone()
            .applyAxisAngle(perp, bendAngle)
            .applyAxisAngle(direction, twistAngle)
            .normalize();
          const tier = i / Math.max(1, numChildren - 1);
          let startT = level === 0 ? 0.52 + rand() * 0.44 : 0.45 + rand() * 0.48;
          let lengthFactor = species.falloff;
          if (species.form === "cedar" || species.form === "poplar") {
            if (level === 0) {
              startT = 0.28 + tier * 0.7;
              lengthFactor *= species.form === "cedar" ? 0.72 - tier * 0.5 : 0.76;
            }
            childDir.y = species.form === "cedar" ? 0.28 : 1.35;
          } else if (species.form === "acacia") {
            if (level === 0) startT = 0.86 + rand() * 0.12;
            childDir.y = level === 0 ? 0.38 : 0.06 + rand() * 0.12;
          } else if (species.form === "willow") {
            if (level === 0) startT = 0.77 + rand() * 0.22;
            childDir.y = level === 0 ? 0.48 : -0.34 * level;
          } else if (species.form === "palm") {
            if (level === 0) startT = 0.98;
            childDir.y = level === 0 ? 0.08 + tier * 0.65 : -0.38;
          } else {
            childDir.y = Math.max(0.17, childDir.y);
          }
          childDir.normalize();
          const childStart = start.clone().lerp(end, startT);
          const childLength = length * lengthFactor * (0.86 + rand() * 0.28);
          const childRadius = radius * 0.58;

          growBranch(childStart, childDir, childLength, childRadius, level + 1);
        }
      }
    };

    const leafAttrStart = leafMatrices.length;
    growBranch(origin, dir0, trunkLength, trunkRadius, 0);

    // Stamp this tree's vitality scalars onto every leaf it just grew
    // (leaf arrays are pushed in lockstep inside growBranch → addFoliageLeaves).
    for (let li = leafAttrStart; li < leafMatrices.length; li++) {
      leafBloom.push(treeBloom);
      leafAutumn.push(treeAutumn);
      leafScrapedAt.push(treeScrapedAtValue);
      leafHasSeeders.push(treeHasSeeders);
    }

       // Place interactive lineage blossoms (archive nodes) onto real branch tips of this tree!
    const rootId = tree.external ? -1 - treeIdx : tree.id;
    const rootRole: LineageRole | "external" = tree.external
      ? "external"
      : forest.nodes[tree.id].role;

    const treeNodeIndices: number[] = [];
    const registerNode = (
      id: number,
      role: LineageRole | "external",
      pos: THREE.Vector3,
      radius: number,
      label: string,
    ) => {
      const idx = placedNodes.length;
      placedNodes.push({ id, treeIdx, role, pos, radius, label });
      treeNodeIndices.push(idx);
    };

       // Root blossom nestled right at the main trunk crown fork
    const rootPos = trunkTopPos.clone().add(new THREE.Vector3(0, 0.25, 0));
    const rootBlossomR =
      effectiveLeaves === 1
        ? 0.22
        : Math.min(0.56, 0.28 + Math.log2(effectiveLeaves + 1) * 0.08);
    registerNode(rootId, rootRole, rootPos, rootBlossomR, rootLabel);

    // Child blossoms distributed cleanly across the real outer branch tips
    const childIds = tree.ids.filter((id) => id !== rootId);
    if (childIds.length > 0) {
      // Pick well-spread tips across the canopy
      const tips =
        terminalTips.length > 0
          ? terminalTips
          : [rootPos.clone().add(new THREE.Vector3(0, 1.5, 0))];
      const step = Math.max(1, Math.floor(tips.length / childIds.length));
      childIds.forEach((cid, k) => {
        const n = forest.nodes[cid];
        const baseTip = tips[(k * step + k) % tips.length];
        const jitterAngle = (k / childIds.length) * Math.PI * 2;
        const pos = baseTip
          .clone()
          .add(new THREE.Vector3(Math.cos(jitterAngle) * 0.25, 0.22, Math.sin(jitterAngle) * 0.25));
        const r = n.role === "derivative" ? 0.3 : 0.25;
        registerNode(cid, n.role, pos, r, n.m.modelId);
      });
    }

    placedTrees.push({
      form: species.form,
      treeIdx,
      tree,
      origin,
      height: maxY,
      trunkRadius,
      canopyRadius,
      leafCount,
      isFlagship,
      totalSeeders,
      rootLabel,
      nodeIndices: treeNodeIndices,
    });
  });

  return {
    trees: placedTrees,
    nodes: placedNodes,
    branchMatrices,
    branchTreeIds,
    leafMatrices,
    leafTreeIds,
    leafColors,
    leafRandoms,
    leafWobbleX,
    leafWobbleY,
    leafSwayPhase,
    leafBloom,
    leafAutumn,
    leafScrapedAt,
    leafHasSeeders,
    maxRadius,
  };
}

/* ------------------------------------------------------------------ */
/* §3.7 scene-audio source selection (pure, unit-testable)            */
/* ------------------------------------------------------------------ */

export interface ForestAudioVec3 {
  x: number;
  y: number;
  z: number;
}

/** Minimal tree shape the audio source picker needs (PlacedTree is compatible). */
export interface ForestAudioTreeLike {
  origin: ForestAudioVec3;
  /** aggregated seeder flow of the family tree (drone loudness input) */
  totalSeeders: number;
}

export interface ForestAudioSource {
  /** Focus-tree world position relative to the camera (drone HRTF panner input). */
  sourcePosition: ForestAudioVec3;
  /** Camera-to-focus-tree distance in world units (drone attenuation input). */
  distance: number;
  /** Focus-tree aggregated seeder count (drone loudness input). */
  seeders: number;
}

/**
 * §3.7 ("CatalogTree 同理用 PlacedTree.origin"): pick the audio source tree —
 * the selected/focus tree when one exists, otherwise the tree nearest to the
 * camera — and express it as a camera-relative source position plus the raw
 * distance and health data consumed by attachSceneAudio().updateFrame().
 * Returns null for an empty forest.
 */
export function computeForestAudioSource(
  cameraPos: ForestAudioVec3,
  trees: readonly ForestAudioTreeLike[],
  selectedTreeIdx: number | null,
): ForestAudioSource | null {
  if (trees.length === 0) return null;
  const selected = selectedTreeIdx !== null ? trees[selectedTreeIdx] : undefined;
  let focus: ForestAudioTreeLike | undefined = selected;
  if (!focus) {
    let best = Infinity;
    focus = trees[0];
    for (const t of trees) {
      const dx = t.origin.x - cameraPos.x;
      const dy = t.origin.y - cameraPos.y;
      const dz = t.origin.z - cameraPos.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < best) {
        best = d2;
        focus = t;
      }
    }
  }
  const dx = focus.origin.x - cameraPos.x;
  const dy = focus.origin.y - cameraPos.y;
  const dz = focus.origin.z - cameraPos.z;
  return {
    sourcePosition: { x: dx, y: dy, z: dz },
    distance: Math.sqrt(dx * dx + dy * dy + dz * dz),
    seeders: focus.totalSeeders,
  };
}

/* ------------------------------------------------------------------ */
/* §3.4/§3.5/§3.11 scene-input derivation helpers (pure, unit-testable) */
/* ------------------------------------------------------------------ */

/**
 * §3.5 race canopy list mapped from the placed forest trees — the exact
 * {x, y, z, radius} shape flightRace.ts documents for PlacedTree
 * ({x: origin.x, y: height, z: origin.z, radius: canopyRadius}).
 */
export function computeForestRaceCanopies(
  trees: readonly {
    origin: { x: number; y: number; z: number };
    height: number;
    canopyRadius: number;
    rootLabel: string;
  }[],
): RaceCanopy[] {
  return trees.map((t) => ({
    id: t.rootLabel,
    x: t.origin.x,
    y: t.origin.y + t.height,
    z: t.origin.z,
    radius: Math.max(1, t.canopyRadius),
  }));
}

/**
 * §3.4 weather engine input derived from the catalog rows: per-model
 * (infoHashHex, totalSize), the seeder index, the night flag, and Δ new
 * kind-2003 models per hour (event.created_at is unix seconds).
 */
export function forestWeatherInput(
  rows: readonly Row[],
  nightMode: boolean,
  nowMs: number,
): WeatherEngineInput {
  const models = rows.map((r) => ({
    infoHashHex: r.m.infoHashHex,
    totalSize: r.m.totalSize,
  }));
  const seedersByHash = new Map<string, number>();
  const hourAgoMs = nowMs - 3_600_000;
  let newPerHour = 0;
  for (const r of rows) {
    seedersByHash.set(r.m.infoHashHex.toLowerCase(), r.health.seeders);
    const createdMs = Number.isFinite(r.m.event.created_at) ? r.m.event.created_at * 1000 : 0;
    if (createdMs >= hourAgoMs) newPerHour += 1;
  }
  return { models, seedersByHash, nightMode, newModelsPerHour: newPerHour };
}

/** §3.11 recorder input (HealthRowInput[]) derived from the catalog rows. */
export function forestHealthRows(
  rows: readonly Row[],
): { infoHash: string; seeders: number; leechers: number; size: number }[] {
  return rows.filter(r => r.health.source !== "none").map((r) => ({
    infoHash: r.m.infoHashHex.toLowerCase(),
    seeders: r.health.seeders,
    leechers: r.health.leechers,
    size: r.m.totalSize,
  }));
}

export { deriveRaceInput } from "../lib/forestRace";

/**
 * §3.2 hybrid beacon point: midpoint of the two dragged trees, lifted above
 * the canopies so the spawned hybrid is visible from the free-roam camera.
 */
export function hybridBeaconPoint(
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number },
): { x: number; y: number; z: number } {
  return { x: (a.x + b.x) / 2, y: Math.max(a.y, b.y) + 6, z: (a.z + b.z) / 2 };
}

/* ------------------------------------------------------------------ */
/* §3.2 / §3.10 pure seams (unit-testable; regression guards) */
/* ------------------------------------------------------------------ */

/**
 * §3.2 drag-to-breed pointerdown seam: starts a drag on the
 * pressed tree WITHOUT overwriting an already-active drag source, so the
 * second press selects the drop target instead of replacing the source.
 * Returns the active drag source hash (or null when nothing to drag).
 */
export function beginForestDrag(
  board: HybridBoard,
  pressedHash: string | null,
): string | null {
  if (!pressedHash) return null;
  const current = board.draggingHash();
  if (current) return current; // keep the original drag source
  return board.beginDrag(pressedHash) ? pressedHash.toLowerCase() : null;
}

/**
 * §3.2 drag-to-breed pointerup seam: resolves the drop against
 * the board state machine. Returns the hybrid spec when a cross-tree drop
 * produced one; cancels (and returns null) when released on the source or
 * off-target so a plain click still flies to the tree.
 */
export function finishForestDrag(
  board: HybridBoard,
  targetHash: string | null,
): HybridTreeSpec | null {
  const source = board.draggingHash();
  if (!source) return null;
  if (!targetHash || targetHash.toLowerCase() === source) {
    board.cancelDrag();
    return null;
  }
  board.dragOver(targetHash);
  return board.endDrop();
}

/**
 * §3.2 drag-to-breed pointer controller: owns the drag state
 * machine across the REAL pointerdown/pointermove/pointerup handlers the
 * scene registers on the canvas, so both acceptance paths work:
 *  - press tree A → drag to tree B → release on B spawns a hybrid via
 *    HybridBoard.dragOver/endDrop (the moved release resolves the drop
 *    instead of being skipped by the click-vs-drag early return);
 *  - tap A then tap B spawns a hybrid (a stationary tap on the drag
 *    source keeps the selection alive so the next tap on another tree
 *    drops onto it).
 * A moved release on empty space or back on the source cancels the drag;
 * a stationary tap on empty space cancels it too. Plain clicks (no drag
 * active) fly the camera to the tapped tree exactly as before.
 */
export interface ForestPointerDeps {
  /** live hybrid board (recreated when the model feed changes) */
  board: () => HybridBoard;
  /** tree infohash under the pointer, or null for empty space */
  treeAt: (clientX: number, clientY: number) => string | null;
  /** spawned hybrid beacon under the pointer, or null */
  hybridAt: (clientX: number, clientY: number) => HybridTreeSpec | null;
  /** plain click on a tree: fly the camera in */
  flyToTree: (hash: string) => void;
  /** a drop/tap produced a NEW hybrid: spawn its beacon + confirm SFX */
  onHybrid: (spec: HybridTreeSpec) => void;
  /** an existing hybrid beacon was clicked: open the parent panel */
  onHybridClick: (spec: HybridTreeSpec) => void;
  /** hover bookkeeping for the pointermove handler (cursor + tooltip) */
  hoverAt?: (clientX: number, clientY: number) => void;
  /**
   * §3.2 fix: OrbitControls suppression for the breeding gesture.
   * Called with `true` when a pointerdown starts/continues a forest drag
   * (tree under the pointer) and `false` on pointerup/pointercancel, so
   * the scene can disable OrbitControls while the drag is active —
   * otherwise the camera orbits (~0.0065 rad/px) and tree B slides away
   * from the release point, canceling endDrop.
   */
  /**
   * When true, disables tap-A→tap-B / drag-A→B hybrid breeding and OrbitControls
   * suppression so clicking trees always flies cleanly and dragging from any tree
   * smoothly orbits the camera without spawning giant green hybrid orbs.
   */
  disableBreeding?: boolean;
  onDragLockChange?: (locked: boolean) => void;
}

export interface ForestPointerHandlers {
  onPointerDown: (e: { clientX: number; clientY: number }) => void;
  onPointerMove: (e: { clientX: number; clientY: number }) => void;
  onPointerUp: (e: { clientX: number; clientY: number }) => void;
  /** an aborted gesture cancels the drag and releases the lock */
  onPointerCancel: () => void;
}

/** Click-vs-drag slop in CSS pixels (matches the camera-orbit threshold). */
export const FOREST_CLICK_SLOP_PX = 6;

export function createForestPointerController(
  deps: ForestPointerDeps,
): ForestPointerHandlers {
  let downX = 0;
  let downY = 0;
  // true only while THIS gesture holds the OrbitControls lock, so an
  // empty-space press/release pair never emits a spurious unlock.
  let gestureLocked = false;
  const resolveUp = (e: { clientX: number; clientY: number }) => {
      const moved =
        Math.hypot(e.clientX - downX, e.clientY - downY) > FOREST_CLICK_SLOP_PX;
      const target = deps.treeAt(e.clientX, e.clientY);
      if (deps.disableBreeding) {
        if (!moved && target) deps.flyToTree(target);
        return;
      }
      const board = deps.board();
      if (!moved) {
        // §3.2 fix: clicking a spawned hybrid beacon opens the parent
        // panel with links to both real model pages (§3.2 acceptance 3).
        const hybrid = deps.hybridAt(e.clientX, e.clientY);
        if (hybrid) {
          board.cancelDrag();
          deps.onHybridClick(hybrid);
          return;
        }
        const source = board.draggingHash();
        if (source) {
          if (target && target.toLowerCase() !== source) {
            // tap-A-then-tap-B: the stationary release on another tree
            // drops onto it through dragOver()/endDrop() (path B).
            const spec = finishForestDrag(board, target);
            if (spec) deps.onHybrid(spec);
            return;
          }
          if (!target) {
            // stationary tap on empty space cancels the pending selection
            board.cancelDrag();
            return;
          }
          // Stationary tap on the drag source: keep the selection alive so
          // the NEXT tap on another tree breeds; still fly to the tree.
          deps.flyToTree(source);
          return;
        }
        // Plain click (no drag active): fly in; empty space is a no-op.
        if (target) deps.flyToTree(target);
        return;
      }
      // Moved release: resolve the drop where the pointer lifted — on
      // another tree it breeds, on the source or empty space it cancels
      // (path A: the drop is no longer skipped by the early return).
      const spec = finishForestDrag(board, target);
      if (spec) deps.onHybrid(spec);
  };
  return {
    onPointerDown(e) {
      downX = e.clientX;
      downY = e.clientY;
      if (deps.disableBreeding) return;
      // §3.2 fix: begin the board drag on the pressed tree; while a
      // drag is active the source is kept so a second press selects the
      // drop target instead of overwriting the drag source.
      const source = beginForestDrag(deps.board(), deps.treeAt(e.clientX, e.clientY));
      // §3.2 fix: suppress OrbitControls for the whole breeding
      // gesture — a pointerdown on a tree can drag, and orbiting the
      // camera mid-drag moves the drop target away from the release.
      if (source && !gestureLocked) {
        gestureLocked = true;
        deps.onDragLockChange?.(true);
      }
    },
    onPointerMove(e) {
      deps.hoverAt?.(e.clientX, e.clientY);
    },
    onPointerUp(e) {
      try {
        resolveUp(e);
      } finally {
        // leaving the drag state → restore OrbitControls.
        if (gestureLocked) {
          gestureLocked = false;
          deps.onDragLockChange?.(false);
        }
      }
    },
    onPointerCancel() {
      // an aborted gesture (touch takeover, lost pointer) cancels
      // the pending drag and releases the OrbitControls lock.
      deps.board().cancelDrag();
      if (gestureLocked) {
        gestureLocked = false;
        deps.onDragLockChange?.(false);
      }
    },
  };
}

/**
 * §3.2 root-bridge Bezier polyline: `segments + 1` samples along
 * rootBridgePoint (the curve sags below both trees — intertwining roots).
 */
export function bridgeCurvePoints(a: Vec3, b: Vec3, segments = 12): Vec3[] {
  const pts: Vec3[] = [];
  const n = Math.max(1, Math.floor(segments));
  for (let i = 0; i <= n; i++) pts.push(rootBridgePoint(a, b, i / n));
  return pts;
}

/** Deterministic per-particle pollen slots (zero per-frame allocation). */
export interface PollenSlot {
  flowIdx: number;
  /** start phase along the flow arc, in [0, 1) */
  t: number;
  /** globally unique particle index (drives the wobble phase) */
  index: number;
}

/** §3.2 pollen particle slot layout for the scene's instanced Points buffer. */
export function pollenParticleSlots(graph: SocialGraph): PollenSlot[] {
  const slots: PollenSlot[] = [];
  let index = 0;
  graph.pollen.forEach((flow, flowIdx) => {
    const n = Math.max(0, flow.particleCount);
    for (let i = 0; i < n; i++) {
      slots.push({ flowIdx, t: (i + 0.5) / n, index: index++ });
    }
  });
  return slots;
}

/** §3.10 acceptance 3: non-contributed nodes dim toward 0.15. */
export const MINE_VIEW_DIM_FACTOR = 0.15;

/**
 * §3.10 mine-view dimming seam: scales an RGB hex toward
 * MINE_VIEW_DIM_FACTOR for trees the viewer never contributed to while the
 * "我的森林" view is active. Mine trees / inactive view are untouched.
 */
export function mineViewDimmed(hex: number, isMine: boolean, active: boolean): number {
  if (!active || isMine) return hex;
  const f = MINE_VIEW_DIM_FACTOR;
  const r = Math.min(255, Math.round(((hex >> 16) & 0xff) * f));
  const g = Math.min(255, Math.round(((hex >> 8) & 0xff) * f));
  const b = Math.min(255, Math.round((hex & 0xff) * f));
  return (r << 16) | (g << 8) | b;
}

/**
 * §3.11 replay bucket tint map consumed by applySnapshotToNodes:
 * mirrors the swarm health buckets (history.ts bucketForSeeders).
 */
export const REPLAY_BUCKET_HEX: Record<HistoryBucket, number> = {
  immortal: 0x34d399,
  vulnerable: 0x38bdf8,
  endangered: 0xf43f5e,
  webseed: 0x94a3b8,
};

export default function CatalogTree({ rows: incomingRows }: { rows: Row[] }) {
  // Coalesce relay bursts without indefinitely delaying a continuously updating feed.
  const [rows, setRows] = useState(incomingRows);
  const latestRows = useRef(incomingRows);
  useEffect(() => { latestRows.current = incomingRows; }, [incomingRows]);
  const pending = rows !== incomingRows;
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => setRows(latestRows.current), 350);
    return () => clearTimeout(timer);
  }, [pending, rows]);
  const [questsOpen, setQuestsOpen] = useState(false);
  useLocale(); // re-render HUD overlays on locale switch
  const [params] = useSearchParams();
  const [webglOk] = useState(detectWebGL);
  const { resolved: siteTheme } = useTheme();
  const modeParam = params.get("mode")?.toLowerCase();
  const initialTimelapse = params.get("timelapse") === "1" || params.get("timelapse") === "true";
  const initialCinema = params.get("cinema") === "1" || params.get("cinema") === "true" || initialTimelapse;
  const defaultDaylight =
    modeParam === "day" ||
    modeParam === "light" ||
    (!initialTimelapse && modeParam !== "night" && modeParam !== "dark" && siteTheme === "light");
  const [familiesOnly, setFamiliesOnly] = useState(false);
  const [query, setQuery] = useState(params.get("q") ?? "");
  const [selectedHash, setSelectedHash] = useState<string | null>(null);
  const [windOn, setWindOn] = useState(() =>
    typeof window !== "undefined"
      ? !window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : true,
  );
  const [tourActive, setTourActive] = useState(false);
  const { tour, caption, setCaption } = useSceneTour();
  const [zenMode, setZenMode] = useState(false);
  const [timelapseActive, setTimelapseActive] = useState(initialTimelapse);
  const [timelapsePlaying, setTimelapsePlaying] = useState(initialTimelapse);
  const [timelapseCinema, setTimelapseCinema] = useState(initialCinema);
  const [timelapseDuration, setTimelapseDuration] = useState<TimelapseDurationSec>(20);
  const [timelapsePlayhead, setTimelapsePlayhead] = useState(0);
  const [grovesOpen, setGrovesOpen] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1024 : true,
  );
  const [hovered, setHovered] = useState<{
    node: PlacedNode;
    tree: PlacedTree;
    x: number;
    y: number;
  } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const originPrefix =
    import.meta.env.DEV && params.get("catalog") === "public"
      ? "https://nostrface.co"
      : "";

  const forest = useMemo(() => catalogForest(rows.map((r) => r.m)), [rows]);

  const seederMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of rows) {
      if (r.health.source !== "none") map.set(r.m.infoHashHex.toLowerCase(), r.health.seeders);
    }
    return map;
  }, [rows]);

   // §3.1 swarm stats per model (seeders/leechers/scrape age) for vitality shading
  const swarmStatsMap = useMemo(() => {
    const map = new Map<string, ForestSwarmStats>();
    for (const r of rows) {
      map.set(r.m.infoHashHex.toLowerCase(), {
        seeders: r.health.seeders,
        leechers: r.health.leechers,
        scrapedAt: r.health.scrapedAt,
      });
    }
    return map;
  }, [rows]);

  const multiNodeCount = useMemo(
    () => forest.trees.filter((t) => t.ids.length > 1 || Boolean(t.external)).length,
    [forest],
  );

  const data = useMemo(
    () => buildBotanicalForest(forest, seederMap, swarmStatsMap, familiesOnly),
    [forest, seederMap, swarmStatsMap, familiesOnly],
  );

  const flagshipShockwaves = useMemo(() => resolveFlagshipShockwaves(rows), [rows]);

  const timelapseSchedule = useMemo<TimelapseSchedule>(() => {
    const inputs = data.trees.map((pt) => {
      let earliest = Number.POSITIVE_INFINITY;
      const memberModelIds: string[] = [];
      const memberHashes: string[] = [];
      for (const id of pt.tree.ids) {
        const m = forest.nodes[id]?.m;
        if (!m) continue;
        memberModelIds.push(m.modelId);
        memberHashes.push(m.infoHashHex.toLowerCase());
        const ts = m.event?.created_at ?? 0;
        if (ts > 0 && ts < earliest) earliest = ts;
      }
      return {
        treeIdx: pt.treeIdx,
        rootLabel: pt.rootLabel,
        memberModelIds,
        memberHashes,
        earliestCreatedAt: Number.isFinite(earliest) ? earliest : 0,
      };
    });
    return computeTimelapseSchedule(inputs, flagshipShockwaves);
  }, [data.trees, forest.nodes, flagshipShockwaves]);

  const timelapseEval = useMemo(
    () => evaluateTimelapseFrame(timelapseSchedule, timelapsePlayhead),
    [timelapseSchedule, timelapsePlayhead],
  );

  const timelapseRef = useRef({
    active: timelapseActive,
    playing: timelapsePlaying,
    playhead: timelapsePlayhead,
    durationSec: timelapseDuration,
    schedule: timelapseSchedule,
    manualScrub: false,
  });
  timelapseRef.current.active = timelapseActive;
  timelapseRef.current.playing = timelapsePlaying;
  timelapseRef.current.durationSec = timelapseDuration;
  timelapseRef.current.schedule = timelapseSchedule;

  const startTimelapse = useCallback(() => {
    setTourActive(false);
    setZenMode(false);
    setSelectedHash(null);
    setHovered(null);
    if (familiesOnly) setFamiliesOnly(false);
    timelapseRef.current.playhead = 0;
    timelapseRef.current.manualScrub = false;
    setTimelapsePlayhead(0);
    setTimelapseCinema(true);
    setTimelapsePlaying(true);
    setTimelapseActive(true);
    sceneAudioRef.current?.playInteraction("confirm");
  }, [familiesOnly]);

  const stopTimelapse = useCallback(() => {
    setTimelapsePlaying(false);
    setTimelapseActive(false);
    timelapseRef.current.active = false;
    timelapseRef.current.playing = false;
    sceneAudioRef.current?.playInteraction("dismiss");
  }, []);

  const scrubTimelapse = useCallback((next: number) => {
    const clamped = Math.max(0, Math.min(1, next));
    timelapseRef.current.playhead = clamped;
    timelapseRef.current.manualScrub = true;
    setTimelapsePlayhead(clamped);
  }, []);

  const term = query.trim().toLowerCase();
  const matchedForestIds = useMemo(() => {
    if (!term) return null;
    const set = new Set<number>();
    forest.nodes.forEach((n, idx) => {
      if (n.m.modelId.toLowerCase().includes(term)) set.add(idx);
    });
    return set;
  }, [forest, term]);

  const matchedTrees = useMemo(() => {
    if (!term) return data.trees;
    return data.trees.filter(
      (pt) =>
        pt.rootLabel.toLowerCase().includes(term) ||
        pt.tree.ids.some((id) => matchedForestIds?.has(id)),
    );
  }, [data.trees, term, matchedForestIds]);

  // Model directory entries for the viewport-bounded catalog panel
  // (virtualized list + search + family groups + top-N paging). data.trees is
  // already sorted by leaf count descending, so the first N are the "top-N".
  const directoryEntries = useMemo<CatalogDirectoryEntry[]>(
    () =>
      data.trees.map((pt) => ({
        key: String(pt.treeIdx),
        modelId: pt.tree.external || forest.nodes[pt.tree.id].m.modelId,
        label: shortModelName(pt.rootLabel, 34),
        role: pt.tree.external ? "external" : "base",
        leafCount: pt.leafCount,
      })),
    [data.trees, forest.nodes],
  );

  const selectedPlacedNode = useMemo(() => {
    if (!selectedHash) return null;
    const targetHash = selectedHash.toLowerCase();
    return (
      data.nodes.find(
        (pn) =>
          pn.id >= 0 && forest.nodes[pn.id].m.infoHashHex.toLowerCase() === targetHash,
      ) ?? null
    );
  }, [selectedHash, data.nodes, forest.nodes]);

  const selectedTree = useMemo(() => {
    if (!selectedPlacedNode) return null;
    return data.trees[selectedPlacedNode.treeIdx] ?? null;
  }, [selectedPlacedNode, data.trees]);

  const containerRef = useRef<HTMLDivElement>(null);
  // Data refreshes replace the renderer, but the view belongs to this route.
  const orbitView = useRef<{ position: THREE.Vector3; target: THREE.Vector3 } | null>(null);
  const flyTargetRef = useRef<THREE.Vector3 | null>(null);
  const flyCamPosRef = useRef<THREE.Vector3 | null>(null);
  const windOnRef = useRef(windOn);
  windOnRef.current = windOn;
  const selectedTreeIdxRef = useRef<number | null>(selectedTree?.treeIdx ?? null);
  selectedTreeIdxRef.current = selectedTree?.treeIdx ?? null;
  const selectedPlacedIdxRef = useRef<number | null>(
    selectedPlacedNode ? data.nodes.indexOf(selectedPlacedNode) : null,
  );
  selectedPlacedIdxRef.current = selectedPlacedNode
    ? data.nodes.indexOf(selectedPlacedNode)
    : null;
  const matchedTreeIdxSetRef = useRef<Set<number> | null>(null);
  matchedTreeIdxSetRef.current = term
    ? new Set(matchedTrees.map((t) => t.treeIdx))
    : null;
  // §3.7 scene-audio handle (attached in the scene effect; null when unmounted)
  const sceneAudioRef = useSceneAudio(webglOk);

  // §3.6/§3.12 forest skin: resolved per lighting scheme; the HUD picker
  // persists the choice under openweights:sceneSkin and the scene effect
  // hot-swaps fog/sky/ground/palette/bloom on change (no scene rebuild).
  const skinId = useSyncExternalStore(
    subscribeSkinChanges,
    () => effectiveSkinId("forest", defaultDaylight),
    () => effectiveSkinId("forest", defaultDaylight),
  );
  const daylight = skinId === "sunlit-forest";
  const forestSkin = useMemo(() => resolveSkin(skinId, "forest") as ForestSkinDef, [skinId]);

  // §3.3/§3.10 viewer identity + contributions (read-only; no relay writes)
  const viewer = useViewer();
  const { contributions } = useViewerContributions();
  const forestModels = useMemo(() => rows.map((r) => r.m), [rows]);

  // §3.5 treasure/gardener quest HUD controller (chests computed once per feed)
  const questHud = useMemo(() => createQuestHudFor(forestModels), [forestModels]);
  const seedersOf = useCallback(
    (m: ParsedModelEvent) => seederMap.get(m.infoHashHex.toLowerCase()) ?? 0,
    [seederMap],
  );
  const endangeredModels = useMemo(
    () => rows.filter(r => r.health.source !== "none" && isEndangered(r.health.seeders)).map(r => r.m),
    [rows],
  );
 // §3.5 race canopies from the placed forest trees (RaceHud start payload)
  const raceCanopies = useMemo(() => computeForestRaceCanopies(data.trees), [data.trees]);

 // §3.11 history snapshots + recorder (IndexedDB openweights:snapshots)
  const [snapshots, setSnapshots] = useState<HistorySnapshot[]>([]);
  const historyRecorderRef = useRef<HistoryRecorder | null>(null);
  const [historyFrame, setHistoryFrame] = useState<HistorySnapshot | null>(null);
  const replaySnapshot = useRef<HistorySnapshot | null>(null);
  useEffect(() => { replaySnapshot.current = historyFrame; }, [historyFrame]);

  const forestPeersFxRef = useRef<ForestPeersFx | null>(null);
  const viewerCamPosRef = useRef<[number, number, number]>([0, 4, 24]);

  // §3.13 coop client + §3.5 race controller.
  // Clearnet defaults ON with a throwaway per-tab ephemeral key (zero npub,
  // zero relay persistence) so visitors organically see fellow travelers in
  // the 3D forest; Tor `.onion` stays OFF by default; 1-click Ghost toggle persists.
  const defaultCoopOn =
    typeof window !== "undefined" && !window.location.hostname.toLowerCase().endsWith(".onion");
  const coop = useCoopClient({
    defaultEnabled: defaultCoopOn,
    onPulse: (pulse) => {
      if (pulse.scene !== "forest") return;
      forestPeersFxRef.current?.triggerPulse(pulse.pos, peerColor(pulse.sid));
    },
  });
  const coopRef = useRef<CoopClient | null>(coop);
  coopRef.current = coop;
  const [race] = useState(() => new ForestRace());
  const [raceActive, setRaceActive] = useState(false);
  const beforeRace = useRef<typeof orbitView.current>(null);
  const raceHandoffRef = useRef<RaceControlsHandoff>({ owned: false });

 // Scene FX build counter: bumped whenever the WebGL scene effect rebuilds
 // the FX handles (rescueFx/identityFx), so FX-side observers re-attach to
 // the fresh instances instead of a disposed one.
  const [forestFxBuild, setForestFxBuild] = useState(0);

 // §3.3 验收 3 — checked zap badges (kind-9735 receipts) feeding the
 // gold-coin FX on zapped trees.
  const zapBadges = useZapBadges(forestModels);

 // §3.2 hybrid board + scene FX handles (created inside the scene effect)
  const hybridBoardRef = useRef<HybridBoard | null>(null);
  if (!hybridBoardRef.current) hybridBoardRef.current = createHybridBoard({ models: [] });
  const rescueFxRef = useRef<RescueFx | null>(null);
  const identityFxRef = useRef<IdentityFx | null>(null);
  const weatherInputRef = useRef<WeatherEngineInput | null>(null);
  const viewerPubkeyRef = useRef<string | null>(null);
  viewerPubkeyRef.current = viewer.loggedIn ? viewer.viewerPubkey : null;
  const mineRef = useRef<ReadonlySet<string>>(new Set());
  mineRef.current = contributions.mine;

 // §3.10 "我的森林" mine-view state : IdentityHud toggles it and
 // the scene dims non-contributed trees toward 0.15 via mineDimRef.
  const mineViewRef = useRef(false);
  const mineDimRef = useRef<((active: boolean) => void) | null>(null);
 // hash → world position of placed nodes (mine-view centroid fly-to)
  const nodePosByHashRef = useRef<Map<string, THREE.Vector3>>(new Map());
 // §3.12 skin hot-swap applier : skin changes recolor the live
 // scene in place — the WebGL effect must NOT rebuild on skin change.
  const forestSkinApplyRef = useRef<((skin: ForestSkinDef) => void) | null>(null);
 // §3.2 hybrid popup (click a hybrid beacon → parent panel with real links)
  const [hybridPopup, setHybridPopup] = useState<HybridTreeSpec | null>(null);

  const flyToTree = useCallback(
    (pt: PlacedTree, focusNode?: PlacedNode) => {
      sceneAudioRef.current?.playInteraction("confirm");
      const targetPos = focusNode
        ? focusNode.pos.clone()
        : new THREE.Vector3(pt.origin.x, pt.height * 0.52, pt.origin.z);
      flyTargetRef.current = targetPos;

      const outward = new THREE.Vector3(pt.origin.x, 0, pt.origin.z);
      if (outward.lengthSq() < 0.01) outward.set(0.3, 0, 1);
      outward.normalize();
      const side = new THREE.Vector3(-outward.z, 0, outward.x);
      const dist = focusNode
        ? Math.max(7.0, pt.canopyRadius * 1.4)
        : Math.max(11.5, pt.height * 1.25 + pt.canopyRadius * 0.9);

      flyCamPosRef.current = targetPos
        .clone()
        .addScaledVector(outward, dist * 0.9)
        .addScaledVector(side, dist * 0.34)
        .add(new THREE.Vector3(0, Math.max(3.5, pt.height * 0.28), 0));

      const focusForestId =
        focusNode && focusNode.id >= 0 ? focusNode.id : pt.tree.id;
      setSelectedHash(forest.nodes[focusForestId].m.infoHashHex);
    },
    [forest.nodes],
  );

  const resetCamera = useCallback(() => {
    setTourActive(false);
    setSelectedHash(null);
    flyTargetRef.current = DEFAULT_CAM_TARGET.clone();
    flyCamPosRef.current = DEFAULT_CAM_POS.clone();
    sceneAudioRef.current?.playInteraction("dismiss");
  }, []);

  // §3.8 Forest⇄Galaxy deep link: /discover/3d?focus=<infohash> flies to the
  // matching tree and highlights it once the forest data is ready.
  const focusHash = useMemo(() => parseFocusHash(params.get("focus")), [params]);
  const focusAppliedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!focusHash || data.trees.length === 0) return;
    if (focusAppliedRef.current === focusHash) return;
    const target = data.nodes.find(
      (pn) =>
        pn.id >= 0 &&
        forest.nodes[pn.id].m.infoHashHex.toLowerCase() === focusHash,
    );
    if (!target) return;
    const pt = data.trees[target.treeIdx];
    if (!pt) return;
    focusAppliedRef.current = focusHash;
    setTourActive(false);
    flyToTree(pt, target);
  }, [focusHash, data, forest.nodes, flyToTree]);

  // Deep-link ?q=<family> from /families -> /discover/3d?q=deepseek auto-flies to
  // the top matching family tree once the forest layout finishes building.
  const initialQueryParam = useMemo(() => (params.get("q") ?? "").trim().toLowerCase(), [params]);
  const queryFlyAppliedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!initialQueryParam || focusHash || matchedTrees.length === 0) return;
    if (queryFlyAppliedRef.current === initialQueryParam) return;
    queryFlyAppliedRef.current = initialQueryParam;
    setTourActive(false);
    flyToTree(matchedTrees[0]);
  }, [initialQueryParam, focusHash, matchedTrees, flyToTree]);

  // §3.4 weather engine input refresh (recompute cadence per feed change)
  useEffect(() => {
    weatherInputRef.current = forestWeatherInput(rows, !daylight, Date.now());
  }, [rows, daylight]);

  // §3.11 capture health rows into the snapshot store whenever they refresh
  useEffect(() => {
    if (!historyRecorderRef.current) {
      historyRecorderRef.current = createHistoryRecorder({ store: createSnapshotStore() });
    }
    const reports = forestHealthRows(rows);
    if (!reports.length) return;
    void historyRecorderRef.current.onDataUpdate(reports).then((snap) => {
      if (snap) setSnapshots((prev) => [...prev, snap]);
    });
  }, [rows]);

  // §3.11 periodic 15-minute branch tick (timer fires the quiet-feed capture)
  useEffect(() => {
    const id = window.setInterval(() => void historyRecorderRef.current?.tick(), 60_000);
    return () => window.clearInterval(id);
  }, []);

  // §3.11 refresh restore: merge persisted snapshots into the timeline
  useEffect(() => {
    void createSnapshotStore()
      .loadAll()
      .then((snaps) => {
        if (snaps.length === 0) return;
        setSnapshots((prev) => {
          const seen = new Set(prev.map((s) => s.t));
          return [...prev, ...snaps.filter((s) => !seen.has(s.t))].sort((a, b) => a.t - b.t);
        });
      })
      .catch(() => {
        /* IndexedDB unavailable — memory store fallback keeps replay inert */
      });
  }, []);

  // §3.9 rescue observation: mark endangered trees + one-shot recovery FX
  useEffect(() => {
    const fx = rescueFxRef.current;
    if (!fx) return;
    for (const r of rows) {
      if (r.health.source === "none") continue;
      const hash = r.m.infoHashHex.toLowerCase();
      const seeders = r.health.seeders;
      if (isEndangered(seeders)) fx.markEndangered(hash);
      const celebration = questHud.observeHealth(hash, seeders);
      if (celebration) fx.markRecovered(hash, celebration.at);
    }
  }, [rows, questHud, forestFxBuild]);

 // §3.3 验收 3 — push checked zap badges into the scene FX (orbiting gold
 // coins over zapped trees); re-applied after every FX rebuild.
  useEffect(() => {
    identityFxRef.current?.setZapCoins(zapBadges);
  }, [zapBadges, forestFxBuild]);

 // §3.2 hybrid board follows the rendered model set
  useEffect(() => {
    hybridBoardRef.current = createHybridBoard({ models: forestModels });
  }, [forestModels]);

 // §3.3/§3.10 identity FX follows the viewer + contribution index
  useEffect(() => {
    identityFxRef.current?.setViewer(viewerPubkeyRef.current);
    identityFxRef.current?.setMine(mineRef.current);
  }, [viewerPubkeyRef.current, mineRef.current]);

  useEffect(() => {
    if (!tourActive) {
      tour.active = false;
      return;
    }
    flyTargetRef.current = flyCamPosRef.current = null;
    setSelectedHash(null);
    setHovered(null);
    tour.restart();
  }, [tour, tourActive]);

  useEffect(() => { tour.reframe(); }, [tour, skinId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (race.active() || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) {
        return;
      }
      if (e.key === "r" || e.key === "R") {
        e.preventDefault();
        resetCamera();
      } else if (e.key === "t" || e.key === "T") {
        e.preventDefault();
        setTourActive((v) => !v);
      } else if (e.key === "h" || e.key === "H") {
        e.preventDefault();
        setZenMode((v) => !v);
      } else if (e.key === "g" || e.key === "G") {
        const c = coopRef.current;
        if (c?.isEnabled()) {
          e.preventDefault();
          c.sendPulse();
          forestPeersFxRef.current?.triggerPulse(viewerCamPosRef.current, peerColor(c.sid));
        }
      } else if (e.key === "l" || e.key === "L") {
        e.preventDefault();
        if (timelapseRef.current.active) stopTimelapse();
        else startTimelapse();
      } else if (e.key === " " && timelapseRef.current.active) {
        // WCAG 2.1.1: never hijack Space when focus is on an interactive button, link, or control
        if (
          el &&
          (el.tagName === "BUTTON" ||
            el.tagName === "A" ||
            el.tagName === "SELECT" ||
            el.tagName === "SUMMARY" ||
            Boolean(el.closest("button, a, select, summary, [role='button'], [role='tab'], [role='slider']")))
        ) {
          return;
        }
        e.preventDefault();
        if (timelapseRef.current.playhead >= 0.998 && !timelapseRef.current.playing) {
          timelapseRef.current.playhead = 0;
          setTimelapsePlayhead(0);
          setTimelapsePlaying(true);
        } else {
          setTimelapsePlaying((p) => !p);
        }
      } else if (e.key === "Escape") {
        if (timelapseRef.current.active) {
          stopTimelapse();
          return;
        }
        setTourActive(false);
        setSelectedHash(null);
        sceneAudioRef.current?.playInteraction("dismiss");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [resetCamera, startTimelapse, stopTimelapse]);

  // Main Three.js Botanical Forest Scene
  useEffect(() => {
    if (!webglOk || !containerRef.current || data.trees.length === 0) return;
    const container = containerRef.current;
    const forestTotalSeeders = data.trees.reduce((acc, t) => acc + t.totalSeeders, 0);
    const width = Math.max(container.clientWidth, 320);
    const height = Math.max(container.clientHeight, 320);
    const disposables: { dispose: () => void }[] = [];

    const scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(
      daylight ? 0xcce3ef : 0x051116,
      daylight ? 0.0042 : 0.0068,
    );

       // Sky dome gradient (Sunlit clear sky vs deep Pandora indigo night)
    const skyGeo = new THREE.SphereGeometry(520, 32, 16);
    const skyMat = new THREE.ShaderMaterial({
      uniforms: {
        cyber: { value: false },
        topColor: { value: new THREE.Color(daylight ? 0x5c9fd1 : 0x020512) },
        bottomColor: { value: new THREE.Color(daylight ? 0xddeeff : 0x0a1a2e) },
      },
      vertexShader: `
        varying vec3 vWorldPosition;
        void main() {
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
          vWorldPosition = worldPos.xyz;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform bool cyber;
        uniform vec3 topColor;
        uniform vec3 bottomColor;
        varying vec3 vWorldPosition;
        void main() {
          vec3 ray = normalize(vWorldPosition - cameraPosition);
          float h = ray.y;
          vec3 sky = mix(bottomColor, topColor, pow(max(h, 0.0), 0.6));
          if (cyber) {
            float sector = (atan(ray.z,ray.x) / 6.2831853 + 0.5) * 160.;
            float id = floor(sector);
            float roof = 0.03 + 0.18 * fract(sin(id * 35.91) * 4357.4);
            float x = fract(sector);
            if (h < roof && x < 0.88) {
              sky = vec3(0.009,0.015,0.026);
              float row = floor(h * 152.);
              if (x < 0.05 || roof - h < 0.002) sky += vec3(0.45,0.06,0.01);
              if (fract(x * 5.) < 0.48 && fract(h * 152.) < 0.32 &&
                  fract(sin(id + row * 17.) * 713.) > 0.62) sky += vec3(0.03,0.29,0.41);
            }
          }
          gl_FragColor = vec4(sky, 1.0);
        }
      `,
      side: THREE.BackSide,
      depthWrite: false,
    });
    scene.add(new THREE.Mesh(skyGeo, skyMat));
    disposables.push(skyGeo, skyMat);

    const camera = new THREE.PerspectiveCamera(52, width / height, 0.2, 1200);
    const view = orbitView.current;
    camera.position.copy(view?.position ?? DEFAULT_CAM_POS);

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: "high-performance",
    });
    const isTouchOnly =
      typeof window !== "undefined" &&
      "ontouchstart" in window &&
      !window.matchMedia("(pointer: fine)").matches;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isTouchOnly ? 1.25 : 1.75));
    renderer.setSize(width, height);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = true;
    // The sun and depth meshes are static between skin changes.
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = daylight ? 1.35 : 1.08;
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

       // Selective UnrealBloomPass ONLY in Pandora Night Mode so glowing nodes & woodsprites radiate
    let composer: EffectComposer | null = null;
    let bloomPass: UnrealBloomPass | null = null;
    {
      composer = new EffectComposer(renderer);
      composer.addPass(new RenderPass(scene, camera));
      bloomPass = new UnrealBloomPass(new THREE.Vector2(width, height), 0.72, 0.65, 0.56);
      composer.addPass(bloomPass);
      composer.addPass(new OutputPass());
    }

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.copy(view?.target ?? DEFAULT_CAM_TARGET);
    controls.enableDamping = true;
    controls.dampingFactor = 0.065;
    controls.enablePan = true;
    controls.screenSpacePanning = false;
    controls.panSpeed = 1.15;
    controls.rotateSpeed = 0.72;
    controls.minDistance = 2.0;
    controls.maxDistance = Math.max(160, data.maxRadius * 1.45);
    controls.minPolarAngle = 0.1;
    controls.maxPolarAngle = Math.PI * 0.49;
    controls.update();

    const onControlStart = () => {
      flyTargetRef.current = null;
      flyCamPosRef.current = null;
      setTourActive(false);
    };
    controls.addEventListener("start", onControlStart);

       // Lighting — Sunlit golden daylight OR cool moonlit twilight
    const sunDir = new THREE.Vector3(0.5, 1.0, 0.3).normalize();
    const fill = new THREE.AmbientLight();
    const skyLight = new THREE.HemisphereLight();
    const sun = new THREE.DirectionalLight();
    scene.add(fill, skyLight);
    sun.position.set(55, 110, 42);
    sun.castShadow = true;
    sun.shadow.mapSize.width = 1024;
    sun.shadow.mapSize.height = 1024;
    sun.shadow.camera.near = 10;
    sun.shadow.camera.far = 300;
    const shadowExtent = Math.min(180, Math.max(85, data.maxRadius * 0.95));
    sun.shadow.camera.left = -shadowExtent;
    sun.shadow.camera.right = shadowExtent;
    sun.shadow.camera.top = shadowExtent;
    sun.shadow.camera.bottom = -shadowExtent;
    sun.shadow.bias = -0.0003;
    sun.shadow.normalBias = 0.025;
    scene.add(sun);

       // Meadow ground
    const groundRadius = Math.max(240, data.maxRadius * 1.9);
    const groundGeo = new THREE.CircleGeometry(groundRadius, 72);
    const groundMat = new THREE.MeshStandardMaterial({
      color: daylight ? 0x567c4b : 0x0b1f1c,
      roughness: 0.94,
      metalness: 0.02,
    });
    const ground = new THREE.Mesh(groundGeo, groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);
    disposables.push(groundGeo, groundMat);

    // Procedural textures
    const leafTexture = createLeafTexture();
    const canopyTextures = new Map<string, THREE.CanvasTexture>([["leaf-standard", leafTexture]]);
    const surfaceKind = { value: 0 };
    const emission = { value: new THREE.Color() };
    const barkTexture = createBarkTexture();
    disposables.push(leafTexture, barkTexture);

    // 1. BARK INSTANCED MESH (procedural grain + vertex-shader flaring roots + distance green tint)
    const barkGeo = new THREE.CylinderGeometry(0.76, 1.0, 1, 8, 1);
    const barkMat = new THREE.ShaderMaterial({
      uniforms: {
        surfaceKind, emission,
        barkTexture: { value: barkTexture },
        barkColor: { value: new THREE.Color(0.24, 0.16, 0.09) },
        leafTintColor: {
          value: new THREE.Color(
            daylight ? 0.29 : 0.11,
            daylight ? 0.52 : 0.34,
            daylight ? 0.27 : 0.26,
          ),
        },
        sunDirection: { value: sunDir },
        fogColor: { value: new THREE.Color(daylight ? 0xcce3ef : 0x051116) },
        fogDensity: { value: daylight ? 0.0042 : 0.0068 },
        ambientFactor: { value: daylight ? 0.38 : 0.26 },
        leafFadeStart: { value: LOD_FADE_START },
        maxLeafDistance: { value: LOD_MAX_DISTANCE },
      },
      vertexShader: `
        uniform highp float surfaceKind;
        uniform float leafFadeStart;
        uniform float maxLeafDistance;
        varying vec3 vNormal;
        varying vec3 vWorldPosition;
        varying float vLeafTint;
        varying vec2 vUv;
        varying float vTreeRand;
        varying float vFogDepth;

        void main() {
          vec4 worldPos = instanceMatrix * vec4(position, 1.0);
          vec4 instanceCenter = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);

          float treeRand1 = fract(sin(instanceCenter.x * 12.9898 + instanceCenter.z * 78.233) * 43758.5453);
          float treeRand2 = fract(sin(instanceCenter.x * 63.7264 + instanceCenter.z * 10.873) * 43758.5453);
          float treeRand3 = fract(sin(instanceCenter.x * 36.1734 + instanceCenter.z * 91.147) * 43758.5453);

          float rootSpread = mix(0.22, 0.62, treeRand1);
          float rootHeight = mix(0.32, 0.68, treeRand2);
          float rootBumps = floor(mix(2.0, 6.0, treeRand3));

                   // Organic flaring surface roots where trunk meets meadow
          if (surfaceKind != 1.0 && worldPos.y < rootHeight) {
            float rootFactor = clamp(1.0 - (worldPos.y / rootHeight), 0.0, 1.0);
            rootFactor = rootFactor * rootFactor;
            vec2 outwardDir = worldPos.xz - instanceCenter.xz;
            float outwardLen = length(outwardDir);
            outwardDir = outwardLen > 0.001 ? outwardDir / outwardLen : vec2(1.0, 0.0);
            float angle = atan(worldPos.z - instanceCenter.z, worldPos.x - instanceCenter.x);
            float treeSeed = treeRand1 * 6.28318;
            float bumpiness = 1.0 + 0.7 * sin(angle * rootBumps + treeSeed);
            worldPos.xz += outwardDir * (rootFactor * rootSpread * bumpiness * outwardLen * 2.8);
            worldPos.y -= rootFactor * 0.14;
          }

          vWorldPosition = worldPos.xyz;
          vec3 toVertex = worldPos.xyz - instanceCenter.xyz;
          vec3 approxNormal = normalize(vec3(toVertex.x, 0.001, toVertex.z));
          if (abs(normal.y) > 0.9) approxNormal = vec3(0.0, sign(normal.y), 0.0);
          vNormal = approxNormal;

          float dist = length(cameraPosition - vWorldPosition);
          vFogDepth = dist;
          vLeafTint = smoothstep(min(leafFadeStart, maxLeafDistance - 1.0), maxLeafDistance, dist);

          float uvAngle = atan(worldPos.z - instanceCenter.z, worldPos.x - instanceCenter.x);
          vUv = vec2(uvAngle * 1.5, worldPos.y * 0.5);
          vTreeRand = treeRand1;

          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: `
        uniform highp float surfaceKind;
        uniform vec3 emission;
        uniform sampler2D barkTexture;
        uniform vec3 barkColor;
        uniform vec3 leafTintColor;
        uniform vec3 sunDirection;
        uniform vec3 fogColor;
        uniform float fogDensity;
        uniform float ambientFactor;

        varying vec3 vNormal;
        varying vec3 vWorldPosition;
        varying float vLeafTint;
        varying vec2 vUv;
        varying float vTreeRand;
        varying float vFogDepth;

        void main() {
          vec3 N = normalize(vNormal);
          float NdotL = max(dot(N, normalize(sunDirection)), 0.0);
          vec3 texColor = texture2D(barkTexture, fract(vUv)).rgb;
          float brightness = 0.85 + vTreeRand * 0.3;
          vec3 baseColor = mix(barkColor, texColor, 0.7) * 1.75 * brightness;
          baseColor *= vec3(1.0 + (vTreeRand - 0.5) * 0.1, 1.0, 1.0 - (vTreeRand - 0.5) * 0.1);
          baseColor = mix(baseColor, leafTintColor, vLeafTint * 0.72);
          vec3 litColor = baseColor * (ambientFactor + NdotL * 0.68);
          if (surfaceKind > 0.5) {
            vec2 tile = fract(vUv * vec2(5.0, 1.5));
            if (surfaceKind < 1.5) {
              float track = 0.28 + 0.4 * smoothstep(0.36, 0.49, tile.y);
              float wire = 1.0 - smoothstep(0.032, 0.062, abs(tile.x - track));
              float edge = smoothstep(0.0, 0.055, min(tile.x, tile.y));
              vec3 viewDir = normalize(cameraPosition - vWorldPosition);
              float spec = pow(max(dot(N, normalize(viewDir + sunDirection)), 0.0), 28.0);
              litColor = barkColor * edge * (1.4 + NdotL) + spec * 0.65 + emission * wire;
            } else {
              float ripple = sin(vUv.y * 4.0 + sin(vUv.x * 18.0) * 1.8);
              litColor = barkColor * (1.6 + NdotL + ripple * 0.4)
                       + emission * (0.12 + vLeafTint * 0.45);
            }
          }
          float fogFactor = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
          gl_FragColor = vec4(mix(litColor, fogColor, clamp(fogFactor, 0.0, 1.0)), 1.0);
        }
      `,
    });

    const barkMesh = new THREE.InstancedMesh(
      barkGeo,
      barkMat,
      Math.max(1, data.branchMatrices.length),
    );
    barkMesh.castShadow = true;
    barkMesh.receiveShadow = true;
    for (let i = 0; i < data.branchMatrices.length; i++) {
      barkMesh.setMatrixAt(i, data.branchMatrices[i]);
    }
    barkMesh.instanceMatrix.needsUpdate = true;
    scene.add(barkMesh);
    disposables.push(barkGeo, barkMat);

       // 2. BOTANICAL LEAVES INSTANCED MESH (GPU wind sway + subsurface scattering + LOD culling)
    const leafGeo = new THREE.PlaneGeometry(1, 1);
    leafGeo.setAttribute(
      "instanceColorAttr",
      new THREE.InstancedBufferAttribute(new Float32Array(data.leafColors), 3),
    );
    leafGeo.setAttribute(
      "instanceRandom",
      new THREE.InstancedBufferAttribute(new Float32Array(data.leafRandoms), 1),
    );
    leafGeo.setAttribute(
      "instanceWobbleX",
      new THREE.InstancedBufferAttribute(new Float32Array(data.leafWobbleX), 1),
    );
    leafGeo.setAttribute(
      "instanceWobbleY",
      new THREE.InstancedBufferAttribute(new Float32Array(data.leafWobbleY), 1),
    );
    leafGeo.setAttribute(
      "instanceSwayPhase",
      new THREE.InstancedBufferAttribute(new Float32Array(data.leafSwayPhase), 1),
    );
       // §3.1 vitality attributes (parallel arrays, zero extra draw calls)
    leafGeo.setAttribute(
      "aBloom",
      new THREE.InstancedBufferAttribute(new Float32Array(data.leafBloom), 1),
    );
    leafGeo.setAttribute(
      "aAutumn",
      new THREE.InstancedBufferAttribute(new Float32Array(data.leafAutumn), 1),
    );
    leafGeo.setAttribute(
      "aScrapedAt",
      new THREE.InstancedBufferAttribute(new Float32Array(data.leafScrapedAt), 1),
    );
    leafGeo.setAttribute(
      "aHasSeeders",
      new THREE.InstancedBufferAttribute(new Float32Array(data.leafHasSeeders), 1),
    );

    const leafMat = new THREE.ShaderMaterial({
      uniforms: {
        surfaceKind, emission,
        leafTexture: { value: leafTexture },
        sunDirection: { value: sunDir },
        sunColor: { value: new THREE.Color(daylight ? 0xfff8e7 : 0x56c8f5) },
        ambientLight: {
          value: new THREE.Color(
            daylight ? 0.64 : 0.14,
            daylight ? 0.70 : 0.24,
            daylight ? 0.60 : 0.34,
          ),
        },
        fogColor: { value: new THREE.Color(daylight ? 0xcce3ef : 0x051116) },
        fogDensity: { value: daylight ? 0.0042 : 0.0068 },
        nightGlow: { value: daylight ? 0.0 : 1.0 },
        time: { value: 0.0 },
               /** wall-clock unix seconds — drives live wither aging (§3.1) */
        uNow: { value: Date.now() / 1000 },
        witherSpan: { value: WITHER_AGING_SECONDS },
        maxLeafDistance: { value: LOD_MAX_DISTANCE },
        leafFadeStart: { value: LOD_FADE_START },
      },
      vertexShader: `
        uniform highp float surfaceKind;
        attribute vec3 instanceColorAttr;
        attribute float instanceRandom;
        attribute float instanceWobbleX;
        attribute float instanceWobbleY;
        attribute float instanceSwayPhase;
        attribute float aBloom;
        attribute float aAutumn;
        attribute float aScrapedAt;
        attribute float aHasSeeders;
        uniform float time;
        uniform float uNow;
        uniform float witherSpan;
        uniform float maxLeafDistance;
        uniform float leafFadeStart;

        varying vec2 vUv;
        varying vec3 vColor;
        varying vec3 vWorldPosition;
        varying vec3 vNormal;
        varying float vRandom;
        varying float vFogDepth;
        varying float vBloom;
        varying float vAutumn;
        varying float vWither;
        varying float vFall;

        void main() {
          vec3 instancePos = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
          float dist = length(cameraPosition - instancePos);
          vFogDepth = dist;

                   // Zero-cost GPU LOD culling beyond maxLeafDistance
          if (dist > maxLeafDistance) {
            gl_Position = vec4(0.0, 0.0, 0.0, 1.0);
            return;
          }

          float safeFadeStart = min(leafFadeStart, maxLeafDistance - 1.0);
          float lodScale = 1.0 - smoothstep(safeFadeStart, maxLeafDistance, dist) * 0.5;

          vUv = uv;
          vColor = instanceColorAttr;
          vRandom = instanceRandom;
          vBloom = aBloom;
          vAutumn = aAutumn;

          // §3.1 withering: zero-seeding trees age out over witherSpan seconds
          float wither = 0.0;
          if (aHasSeeders < 0.5 && aScrapedAt >= 0.0) {
            wither = clamp((uNow - aScrapedAt) / witherSpan, 0.0, 1.0);
          }
          vWither = wither;

          // Falling-leaf progress for withered canopies (per-leaf random gate)
          float fall = 0.0;
          if (wither > 0.0 && instanceRandom < wither) {
            fall = fract(uNow * 0.22 + instanceRandom * 13.7);
          }
          vFall = fall;

          vec3 pos = position * lodScale;
          float edgeDist = max(abs(pos.x), abs(pos.y)) * 2.0;
          pos.x += instanceWobbleX * edgeDist;
          pos.y += instanceWobbleY * edgeDist;
          pos.x += pos.y * 0.08 * instanceWobbleX;
          pos *= 0.94 + instanceRandom * 0.12;

          // §3.1 breathing: canopy scale pulsation, amplitude & rate = f(health)
          float breath = sin(time * (0.6 + aBloom * 1.2) + instanceSwayPhase * 0.5)
                       * (0.012 + aBloom * 0.05);
          pos *= 1.0 + breath;

          // GPU breeze sway for nearby canopies (health-modulated)
          if (dist < ${LOD_SWAY_DISTANCE.toFixed(1)}) {
            float swayFactor = clamp(1.0 - (dist - ${LOD_SWAY_FADE_START.toFixed(1)}) / ${(LOD_SWAY_DISTANCE - LOD_SWAY_FADE_START).toFixed(1)}, 0.0, 1.0);
            float swayAmp = 0.55 + aBloom * 0.7;
            float s = sin(time * 1.35 + instanceSwayPhase);
            pos.x += s * 0.085 * swayFactor * swayAmp;
            pos.z += s * 0.055 * swayFactor * swayAmp;
          }

          // Circuit boards remain rigid in the wind.
          if (surfaceKind == 1.0) {
            pos = position * lodScale;
            fall = 0.;
            vFall = 0.;
          }
          // Withered leaves shrink as they drift down
          pos *= 1.0 - fall * 0.45;

          vec4 worldPos = instanceMatrix * vec4(pos, 1.0);

          // Leaf-fall drift in world space once detached
          if (fall > 0.0) {
            worldPos.y -= fall * fall * 9.0;
            worldPos.x += sin(uNow * 1.7 + instanceRandom * 21.0) * fall * 1.2;
            worldPos.z += cos(uNow * 1.3 + instanceRandom * 17.0) * fall * 0.9;
          }

          vWorldPosition = worldPos.xyz;
          vNormal = normalize((instanceMatrix * vec4(normal, 0.0)).xyz);
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: `
        precision mediump float;
        uniform highp float surfaceKind;
        uniform vec3 emission;
        uniform sampler2D leafTexture;
        uniform vec3 sunDirection;
        uniform vec3 sunColor;
        uniform vec3 ambientLight;
        uniform vec3 fogColor;
        uniform float fogDensity;
        uniform float nightGlow;

        varying vec2 vUv;
        varying vec3 vColor;
        varying vec3 vWorldPosition;
        varying vec3 vNormal;
        varying float vRandom;
        varying float vFogDepth;
        varying float vBloom;
        varying float vAutumn;
        varying float vWither;

        void main() {
          vec4 texColor = texture2D(leafTexture, vUv);
          if (texColor.a < 0.48) discard;

          vec3 N = normalize(vNormal);
          vec3 L = normalize(sunDirection);
          vec3 V = normalize(cameraPosition - vWorldPosition);
          if (!gl_FrontFacing) N = -N;

          float NdotL = max(dot(N, L), 0.0);
          float leafShadow = smoothstep(0.0, 1.0, dot(N, L) * 0.5 + 0.5);
          float diffuse = NdotL * 0.8 * leafShadow;
          float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0) * 0.12;
          float sss = pow(max(dot(-N, L), 0.0), 2.0) * 0.38;

          float leafDetail = dot(texColor.rgb, vec3(0.25, 0.6, 0.15));
          vec3 baseColor = vColor * leafDetail * (1.12 + vRandom * 0.16);
          float ao = exp(-vWorldPosition.y * 0.09);
          baseColor *= 0.84 + 0.16 * ao;

                   // §3.1 autumn (yellow → orange → brown) by leecher share + withering
          vec3 autumnCol = mix(
            vec3(0.83, 0.62, 0.16), // yellow
            vec3(0.36, 0.22, 0.10), // dead brown
            vWither
          );
          float autumnMix = clamp(vAutumn + vWither * 0.85, 0.0, 1.0);
          baseColor = mix(baseColor, autumnCol * texColor.rgb * 2.6 * (0.9 + vRandom * 0.16), autumnMix);

                   // §3.1 bioluminescence: night glow scales monotonically with health
          float glowScale = 0.5 + vBloom * 1.6;
          vec3 fresnelTint = mix(vec3(0.7, 0.85, 0.65), mix(vec3(0.28, 0.92, 1.05), vColor, 0.75) * 2.2 * glowScale, nightGlow);
          vec3 litColor = baseColor * (ambientLight + sunColor * (diffuse + sss)) + fresnel * fresnelTint;
          if (surfaceKind > 0.5) {
            float tip = max(texColor.r, texColor.g);
            float glow = (0.45 + 0.55 * vBloom) * (1.0 - vWither * 0.6);
            litColor = mix(texColor.rgb, vColor * tip, 0.72) * (0.55 + diffuse + 0.2 * vRandom)
                     + mix(emission, vColor, 0.46) * glow * (tip * tip + fresnel);
          }
          float fogFactor = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
          gl_FragColor = vec4(mix(litColor, fogColor, clamp(fogFactor, 0.0, 1.0)), 1.0);
        }
      `,
      side: THREE.DoubleSide,
    });

    const leafDepthMat = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      map: leafTexture,
      alphaTest: 0.48,
    });
    const leafMesh = new THREE.InstancedMesh(
      leafGeo,
      leafMat,
      Math.max(1, data.leafMatrices.length),
    );
    leafMesh.customDepthMaterial = leafDepthMat;
    leafMesh.castShadow = true;
    const styledLeafBaseMatrices: THREE.Matrix4[] = data.leafMatrices.map((m) => m.clone());
    // Always derive from the original matrices so changing skins never compounds scale.
    const styleLeaves = (skin: ForestSkinDef) => {
      const styles = data.trees.map(({ form }) => {
        const treatment = canopyTreatment(form, skin.id);
        if (!treatment) return null;
        const [hex, width, length] = treatment;
        // Anchor the leaf base at local y = -0.5, including in the shadow pass.
        const transform = new THREE.Matrix4().makeScale(width, length, 1)
          .setPosition(0, (length - 1) / 2, 0);
        return { color: new THREE.Color(hex), transform };
      });
      const colors = leafGeo.getAttribute("instanceColorAttr");
      const matrix = new THREE.Matrix4();
      const color = new THREE.Color();
      data.leafMatrices.forEach((base, i) => {
        const style = styles[data.leafTreeIds[i]];
        color.fromArray(data.leafColors, 3*i);
        if (style) color.lerp(style.color, 0.86).multiplyScalar(0.82 + data.leafRandoms[i]*0.32);
        colors.setXYZ(i, color.r, color.g, color.b);
        const finalMat = style ? matrix.multiplyMatrices(base, style.transform) : base;
        styledLeafBaseMatrices[i].copy(finalMat);
        leafMesh.setMatrixAt(i, finalMat);
      });
      colors.needsUpdate = true;
      leafMesh.instanceMatrix.needsUpdate = true;
      leafMesh.boundingSphere = null;
      renderer.shadowMap.needsUpdate = true;
    };
    scene.add(leafMesh);
    disposables.push(leafGeo, leafMat, leafDepthMat);

    // 3. INTERACTIVE LINEAGE BLOSSOMS (Daylight crystals -> Pandora glowing Avatar spirit lights at night!)
    // §3.6/§3.12 role tint from the resolved forest skin palette
    // (mutable: the §3.12 hot-swap applier reassigns it on skin change)
    let activeRolePalette = forestSkin.rolePalette;
    const blossomGeo = new THREE.IcosahedronGeometry(1, 1);
    const dayBlossom = new THREE.MeshStandardMaterial({
          color: 0xffffff,
          emissive: 0x111111,
          emissiveIntensity: 0.32,
          roughness: 0.3,
          metalness: 0.15,
        });
    const nightBlossom = new THREE.MeshBasicMaterial({
          color: 0xffffff,
          toneMapped: false, // HDR luminance pushes cleanly into UnrealBloomPass!
        });
    const blossomMesh = new THREE.InstancedMesh(
      blossomGeo,
      daylight ? dayBlossom : nightBlossom,
      Math.max(1, data.nodes.length),
    );
    const dummy = new THREE.Object3D();
    const colorTmp = new THREE.Color();
    data.nodes.forEach((pn, idx) => {
      dummy.position.copy(pn.pos);
      dummy.scale.setScalar(daylight ? pn.radius : pn.radius * 1.12);
      dummy.updateMatrix();
      blossomMesh.setMatrixAt(idx, dummy.matrix);
      colorTmp.setHex(activeRolePalette[pn.role]);
      if (!daylight) colorTmp.multiplyScalar(1.45);
      blossomMesh.setColorAt(idx, colorTmp);
    });
    blossomMesh.instanceMatrix.needsUpdate = true;
    if (blossomMesh.instanceColor) blossomMesh.instanceColor.needsUpdate = true;
    scene.add(blossomMesh);
    disposables.push(blossomGeo, dayBlossom, nightBlossom);

    let garden: ReturnType<typeof createNightGarden> | undefined;
    let meadow: ReturnType<typeof createMeadow> | undefined;
    let city: ReturnType<typeof createServerForest> | undefined;
    const cableLinks: [THREE.Vector3, THREE.Vector3][] = [];
    let pollenCloud: THREE.Points | undefined;
    let ocean: ReturnType<typeof createCoralOcean> | undefined;
    let currentSkin = forestSkin;
    const nightEffects = new THREE.Group();
    scene.add(nightEffects);

    // §3.10 fix + §3.12 fix shared node-color recomputation:
    // used by the animate search-highlight pass, the mine-view toggle and
    // the skin hot-swap applier so all three stay consistent.
    const whiteTmp = new THREE.Color(0xffffff);
    const isMineDimmed = (pn: PlacedNode): boolean => {
      if (!mineViewRef.current) return false;
      const hash = pn.id >= 0 ? forest.nodes[pn.id].m.infoHashHex.toLowerCase() : "";
      return hash === "" || !mineRef.current.has(hash);
    };
    const refreshNodeColors = (matchSet: Set<number> | null, selT: number | null) => {
      const haloColAttr = haloGeo?.getAttribute("aColor") as THREE.BufferAttribute | undefined;
      data.nodes.forEach((pn, idx) => {
        const isMatch = matchSet !== null && matchSet.has(pn.treeIdx);
        const isSelected = selT !== null && selT === pn.treeIdx;
               // §3.10 acceptance 3: non-contributed trees dim toward 0.15
        const dim = isMineDimmed(pn) ? MINE_VIEW_DIM_FACTOR : 1;
        colorTmp.setHex(activeRolePalette[pn.role]);
        if (matchSet !== null && !isMatch) colorTmp.multiplyScalar(0.18);
        else if (isSelected || isMatch) colorTmp.lerp(whiteTmp, 0.25);
        if (currentSkin.id !== "sunlit-forest" && (matchSet === null || isMatch)) colorTmp.multiplyScalar(1.45);
        colorTmp.multiplyScalar(dim);
        blossomMesh.setColorAt(idx, colorTmp);

        if (haloColAttr) {
          colorTmp.setHex(activeRolePalette[pn.role]);
          if (matchSet !== null && !isMatch) colorTmp.multiplyScalar(0.12);
          else if (isSelected || isMatch) colorTmp.lerp(whiteTmp, 0.3);
          colorTmp.multiplyScalar(dim);
          haloColAttr.setXYZ(idx, colorTmp.r, colorTmp.g, colorTmp.b);
        }
      });
      if (blossomMesh.instanceColor) blossomMesh.instanceColor.needsUpdate = true;
      if (haloColAttr) haloColAttr.needsUpdate = true;
    };

    // §3.12 fix: skin hot-swap applier — recolor materials/uniforms
    // and instance colors in place. NO scene teardown, no renderer.dispose /
    // forceContextLoss, no WebGL effect rebuild on skin change.
    const applyForestSkin = (skin: ForestSkinDef) => {
      currentSkin = skin;
      styleLeaves(skin);
      const spec = skin.texture;
      let canopy = canopyTextures.get(spec.kind);
      if (!canopy) {
        canopy = createCanopyTexture(spec);
        canopyTextures.set(spec.kind, canopy);
        disposables.push(canopy);
      }
      leafMat.uniforms.leafTexture.value = canopy;
      leafDepthMat.map = canopy;
      surfaceKind.value = spec.kind === "circuit-leaf" ? 1 : spec.kind === "coral-leaf" ? 2 : 0;
      emission.value.setHex(spec.emissive?.color ?? 0).multiplyScalar(spec.emissive?.strength ?? 0);
      if (surfaceKind.value) barkMat.uniforms.barkColor.value.setHex(spec.barkColors[0]);
      else barkMat.uniforms.barkColor.value.setRGB(0.24, 0.16, 0.09);
      const sunlit = skin.id === "sunlit-forest";
      const submerged = skin.id === "abyss-coral-forest";
      if (submerged && !ocean) {
        ocean = createCoralOcean(scene, groundRadius);
        disposables.push(ocean);
      }
      ocean?.setVisible(submerged);
      const cyber = skin.id === "cyber-mech-forest";
      const night = skin.id === "pandora-night";
      if (night && !garden) {
        garden = createNightGarden(scene, data.trees, mulberry32(7256));
        disposables.push(garden);
      }
      garden?.setVisible(night);
      if (sunlit && !meadow) {
        meadow = createMeadow(scene, data.trees, mulberry32(34195));
        disposables.push(meadow);
      }
      if (cyber && !city) {
        city = createServerForest(scene, data.trees, groundRadius, cableLinks);
        disposables.push(city);
      }
      city?.setVisible(cyber);
      meadow?.setVisible(sunlit);
      skyMat.uniforms.cyber.value = cyber;
      if (pollenCloud) pollenCloud.visible = !cyber;
      weatherFx.setVisible(!submerged && !cyber);
      holidayFx?.setVisible(!submerged && !cyber);
      nightEffects.visible = night;
      renderer.toneMappingExposure = sunlit ? 0.86 : 1.08;
      fill.color.setHex(sunlit ? 0xffffff : 0x528090);
      fill.intensity = sunlit ? 0.65 : 0.7;
      skyLight.color.setHex(sunlit ? 0xaaddff : 0x1e404d);
      skyLight.groundColor.setHex(sunlit ? 0x6f9458 : 0x091c18);
      skyLight.intensity = sunlit ? 0.45 : 0.6;
      sun.color.setHex(submerged ? 0x72e9ff : sunlit ? 0xfff8e7 : 0x8be9d4);
      sun.intensity = sunlit ? 1.35 : 1.15;
      blossomMesh.material = sunlit ? dayBlossom : nightBlossom;
      leafMat.uniforms.nightGlow.value = sunlit ? 0 : 1;
      leafMat.uniforms.sunColor.value.setHex(sunlit ? 0xe2d5b6 : 0x56c8f5);
      const ambient = leafMat.uniforms.ambientLight.value;
      if (sunlit) ambient.setRGB(0.36, 0.44, 0.32);
      else ambient.setRGB(0.14, 0.24, 0.34);
      barkMat.uniforms.ambientFactor.value = sunlit ? 0.32 : 0.26;
      barkMat.uniforms.leafTintColor.value.setHex(skin.texture.leafColors[2]);
      activeRolePalette = skin.rolePalette;
      skyMat.uniforms.topColor.value.setHex(skin.sky.top);
      skyMat.uniforms.bottomColor.value.setHex(skin.sky.bottom);
      groundMat.color.setHex(skin.ground);
      if (scene.fog instanceof THREE.FogExp2) {
        scene.fog.color.setHex(skin.fog.color);
        scene.fog.density = skin.fog.density;
      }
      barkMat.uniforms.fogColor.value.setHex(skin.fog.color);
      barkMat.uniforms.fogDensity.value = skin.fog.density;
      leafMat.uniforms.fogColor.value.setHex(skin.fog.color);
      leafMat.uniforms.fogDensity.value = skin.fog.density;
      if (bloomPass) {
        bloomPass.enabled = skin.bloom.strength > 0;
        bloomPass.strength = skin.bloom.strength;
        bloomPass.radius = skin.bloom.radius;
        bloomPass.threshold = skin.bloom.threshold;
      }
      refreshNodeColors(matchedTreeIdxSetRef.current, selectedTreeIdxRef.current);
    };
    forestSkinApplyRef.current = applyForestSkin;
    // §3.10 fix: mine-view toggle recolors non-contributed trees
    mineDimRef.current = () =>
      refreshNodeColors(matchedTreeIdxSetRef.current, selectedTreeIdxRef.current);

    // 3b. PANDORA NIGHT BIOLUMINESCENCE (glowing node halos, hanging Tree-of-Souls tendrils,
    //     starry sky, glowing root mycelium puddles, and drifting Atokirina' woodsprites!)
    let haloMat: THREE.ShaderMaterial | null = null;
    let tendrilMat: THREE.ShaderMaterial | null = null;
    let tendrilSegments: THREE.LineSegments | null = null;
    let spriteMat: THREE.ShaderMaterial | null = null;
    let haloGeo: THREE.BufferGeometry | null = null;
    const baseHaloSizes = new Float32Array(data.nodes.length);
    const baseHaloPositions = new Float32Array(data.nodes.length * 3);

    {
      // Soft breathing radial glow halo around EVERY archive spirit node
      const nodeCount = data.nodes.length;
      const haloPos = new Float32Array(nodeCount * 3);
      const haloCol = new Float32Array(nodeCount * 3);
      const haloSize = new Float32Array(nodeCount);
      const haloPhase = new Float32Array(nodeCount);
      data.nodes.forEach((pn, idx) => {
        haloPos[idx * 3] = pn.pos.x;
        haloPos[idx * 3 + 1] = pn.pos.y;
        haloPos[idx * 3 + 2] = pn.pos.z;
        baseHaloPositions[idx * 3] = pn.pos.x;
        baseHaloPositions[idx * 3 + 1] = pn.pos.y;
        baseHaloPositions[idx * 3 + 2] = pn.pos.z;
        colorTmp.setHex(activeRolePalette[pn.role]);
        haloCol[idx * 3] = colorTmp.r;
        haloCol[idx * 3 + 1] = colorTmp.g;
        haloCol[idx * 3 + 2] = colorTmp.b;
        const treeBoost =
          data.trees[pn.treeIdx]?.leafCount > 1 || data.trees[pn.treeIdx]?.isFlagship
            ? 1.35
            : 0.9;
        haloSize[idx] = pn.radius * 14.5 * treeBoost;
        baseHaloSizes[idx] = haloSize[idx];
        haloPhase[idx] = (idx * 1.6180339) % (Math.PI * 2);
      });
      haloGeo = new THREE.BufferGeometry();
      haloGeo.setAttribute("position", new THREE.BufferAttribute(haloPos, 3));
      haloGeo.setAttribute("aColor", new THREE.BufferAttribute(haloCol, 3));
      haloGeo.setAttribute("aSize", new THREE.BufferAttribute(haloSize, 1));
      haloGeo.setAttribute("aPhase", new THREE.BufferAttribute(haloPhase, 1));
      haloMat = new THREE.ShaderMaterial({
        uniforms: {
          time: { value: 0.0 },
          pixelRatio: { value: renderer.getPixelRatio() },
        },
        vertexShader: `
          attribute vec3 aColor;
          attribute float aSize;
          attribute float aPhase;
          uniform float time;
          uniform float pixelRatio;
          varying vec3 vColor;
          varying float vPulse;
          void main() {
            vColor = aColor;
            vPulse = 0.78 + 0.22 * sin(time * 2.1 + aPhase);
            vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
            gl_Position = projectionMatrix * mvPosition;
            float dist = max(2.5, -mvPosition.z);
            gl_PointSize = clamp((aSize * vPulse * pixelRatio * 34.0) / dist, 3.0, 96.0);
          }
        `,
        fragmentShader: `
          precision mediump float;
          varying vec3 vColor;
          varying float vPulse;
          void main() {
            vec2 uv = gl_PointCoord - 0.5;
            float r = length(uv) * 2.0;
            if (r > 1.0) discard;
            float core = exp(-r * r * 7.5);
            float aura = pow(max(0.0, 1.0 - r), 2.4) * 0.72;
            vec3 col = mix(vColor, vec3(1.0), core * 0.65) * (core + aura) * vPulse;
            gl_FragColor = vec4(col, (core + aura) * 0.95);
          }
        `,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      nightEffects.add(new THREE.Points(haloGeo, haloMat));
      disposables.push(haloGeo, haloMat);

           // Hanging glowing willow tendrils draping from multi-leaf Pandora trees
      const tendrilPositions: number[] = [];
      const tendrilColors: number[] = [];
      const tendrilAlphas: number[] = [];
      const tendrilPhases: number[] = [];
      const tRand = mulberry32(77177);
      for (const pt of data.trees) {
        if (pt.leafCount < 2) continue;
        for (const pIdx of pt.nodeIndices) {
          const pn = data.nodes[pIdx];
          colorTmp.setHex(activeRolePalette[pn.role]);
          const strands = pt.leafCount >= 6 ? 5 : 3;
          for (let s = 0; s < strands; s++) {
            const ang = (s / strands) * Math.PI * 2 + tRand() * 1.2;
            const ox = Math.cos(ang) * pn.radius * 0.65;
            const oz = Math.sin(ang) * pn.radius * 0.65;
            const drop = Math.min(pn.pos.y - 0.35, 1.85 + tRand() * 2.1);
            if (drop < 0.45) continue;
            const ph = tRand() * Math.PI * 2;
                       // Top anchor (bright) -> Bottom tip (soft fade)
            tendrilPositions.push(pn.pos.x + ox, pn.pos.y, pn.pos.z + oz);
            tendrilPositions.push(pn.pos.x + ox * 1.4, pn.pos.y - drop, pn.pos.z + oz * 1.4);
            tendrilColors.push(colorTmp.r, colorTmp.g, colorTmp.b, colorTmp.r, colorTmp.g, colorTmp.b);
            tendrilAlphas.push(0.9, 0.02);
            tendrilPhases.push(ph, ph);
          }
        }
      }
      if (tendrilPositions.length > 0) {
        const tendrilGeo = new THREE.BufferGeometry();
        tendrilGeo.setAttribute("position", new THREE.Float32BufferAttribute(tendrilPositions, 3));
        tendrilGeo.setAttribute("aColor", new THREE.Float32BufferAttribute(tendrilColors, 3));
        tendrilGeo.setAttribute("aAlpha", new THREE.Float32BufferAttribute(tendrilAlphas, 1));
        tendrilGeo.setAttribute("aPhase", new THREE.Float32BufferAttribute(tendrilPhases, 1));
        tendrilMat = new THREE.ShaderMaterial({
          uniforms: { time: { value: 0.0 } },
          vertexShader: `
            attribute vec3 aColor;
            attribute float aAlpha;
            attribute float aPhase;
            uniform float time;
            varying vec3 vColor;
            varying float vAlpha;
            void main() {
              vColor = aColor;
              vAlpha = aAlpha;
              vec3 pos = position;
              float tipWeight = 1.0 - aAlpha;
              pos.x += sin(time * 1.3 + aPhase) * 0.22 * tipWeight;
              pos.z += cos(time * 1.05 + aPhase) * 0.16 * tipWeight;
              gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
            }
          `,
          fragmentShader: `
            precision mediump float;
            varying vec3 vColor;
            varying float vAlpha;
            void main() {
              gl_FragColor = vec4(vColor * 1.35, vAlpha);
            }
          `,
          transparent: true,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        tendrilSegments = new THREE.LineSegments(tendrilGeo, tendrilMat);
        nightEffects.add(tendrilSegments);
        disposables.push(tendrilGeo, tendrilMat);
      }

           // Bioluminescent root mycelium puddles glowing under multi-leaf & flagship trees
      const bigTrees = data.trees.filter((t) => t.leafCount >= 2 || Boolean(t.isFlagship));
      if (bigTrees.length > 0) {
        const puddleGeo = new THREE.CircleGeometry(1, 24);
        puddleGeo.rotateX(-Math.PI / 2);
        const puddleMat = new THREE.ShaderMaterial({
          vertexShader: `
            varying vec2 vUv;
            void main() {
              vUv = uv;
              gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
            }
          `,
          fragmentShader: `
            precision mediump float;
            varying vec2 vUv;
            void main() {
              float r = length(vUv - 0.5) * 2.0;
              if (r > 1.0) discard;
              float moss = pow(max(0.0, 1.0 - r), 2.8) * 0.24;
              float ring = exp(-pow((r - 0.62) * 7.0, 2.0)) * 0.11;
              vec3 col = mix(vec3(0.08, 0.55, 0.62), vec3(0.32, 0.16, 0.68), r);
              gl_FragColor = vec4(col, moss + ring);
            }
          `,
          transparent: true,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const puddleMesh = new THREE.InstancedMesh(puddleGeo, puddleMat, bigTrees.length);
        bigTrees.forEach((pt, idx) => {
          dummy.position.set(pt.origin.x, 0.05, pt.origin.z);
          const rad = pt.canopyRadius * 1.05;
          dummy.scale.set(rad, 1, rad);
          dummy.updateMatrix();
          puddleMesh.setMatrixAt(idx, dummy.matrix);
        });
        puddleMesh.instanceMatrix.needsUpdate = true;
        nightEffects.add(puddleMesh);
        disposables.push(puddleGeo, puddleMat);
      }

           // Starry Pandora sky dome
      const starRand = mulberry32(314159);
      const starCount = 750;
      const starPos = new Float32Array(starCount * 3);
      for (let i = 0; i < starCount; i++) {
        const theta = starRand() * Math.PI * 2;
        const phi = Math.acos(0.12 + starRand() * 0.88);
        const r = 240 + starRand() * 140;
        starPos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
        starPos[i * 3 + 1] = r * Math.cos(phi);
        starPos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
      }
      const starGeo = new THREE.BufferGeometry();
      starGeo.setAttribute("position", new THREE.BufferAttribute(starPos, 3));
      const starMat = new THREE.PointsMaterial({
        color: 0xc7f9ff,
        size: 1.1,
        transparent: true,
        opacity: 0.65,
        sizeAttenuation: true,
      });
      nightEffects.add(new THREE.Points(starGeo, starMat));
      disposables.push(starGeo, starMat);

           // 360 Drifting Pandora Woodsprites (Atokirina' glowing spirit seeds)
      const wsRand = mulberry32(271828);
      const wsCount = 360;
      const wsPos = new Float32Array(wsCount * 3);
      const wsCol = new Float32Array(wsCount * 3);
      const wsSeed = new Float32Array(wsCount * 3); // speed, phase, maxH
      const wsSpread = Math.min(110, data.maxRadius * 0.92);
      const wsPalette = [0xffffff, 0x7ef9ff, 0x6ee7b7, 0xe879f9];
      for (let i = 0; i < wsCount; i++) {
        const a = wsRand() * Math.PI * 2;
        const r = Math.sqrt(wsRand()) * wsSpread;
        wsPos[i * 3] = Math.cos(a) * r;
        wsPos[i * 3 + 1] = 0.6;
        wsPos[i * 3 + 2] = Math.sin(a) * r;
        colorTmp.setHex(wsPalette[i % wsPalette.length]);
        wsCol[i * 3] = colorTmp.r;
        wsCol[i * 3 + 1] = colorTmp.g;
        wsCol[i * 3 + 2] = colorTmp.b;
        wsSeed[i * 3] = 0.28 + wsRand() * 0.42;
        wsSeed[i * 3 + 1] = wsRand() * Math.PI * 2;
        wsSeed[i * 3 + 2] = 6.0 + wsRand() * 18.0;
      }
      const wsGeo = new THREE.BufferGeometry();
      wsGeo.setAttribute("position", new THREE.BufferAttribute(wsPos, 3));
      wsGeo.setAttribute("aColor", new THREE.BufferAttribute(wsCol, 3));
      wsGeo.setAttribute("aSeed", new THREE.BufferAttribute(wsSeed, 3));
      spriteMat = new THREE.ShaderMaterial({
        uniforms: {
          time: { value: 0.0 },
          pixelRatio: { value: renderer.getPixelRatio() },
        },
        vertexShader: `
          attribute vec3 aColor;
          attribute vec3 aSeed;
          uniform float time;
          uniform float pixelRatio;
          varying vec3 vColor;
          varying float vFade;
          void main() {
            vColor = aColor;
            float speed = aSeed.x;
            float phase = aSeed.y;
            float maxH = aSeed.z;
            float cycle = fract((time * speed + phase) / maxH);
            vec3 pos = position;
            pos.x += sin(time * 0.55 + phase) * 1.4;
            pos.z += cos(time * 0.48 + phase * 1.3) * 1.4;
            pos.y = 0.5 + cycle * maxH;
            vFade = sin(cycle * 3.14159);
            vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
            gl_Position = projectionMatrix * mvPosition;
            gl_PointSize = clamp((180.0 * pixelRatio) / max(3.0, -mvPosition.z), 2.5, 22.0);
          }
        `,
        fragmentShader: `
          precision mediump float;
          varying vec3 vColor;
          varying float vFade;
          void main() {
            float r = length(gl_PointCoord - 0.5) * 2.0;
            if (r > 1.0) discard;
            float soft = pow(1.0 - r, 2.2);
            gl_FragColor = vec4(vColor * 1.5, soft * vFade * 0.9);
          }
        `,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      nightEffects.add(new THREE.Points(wsGeo, spriteMat));
      disposables.push(wsGeo, spriteMat);
    }


    // 4. Landmark 3D floating signposts above the biggest flagship trees
    const signpostEntries: {
      treeIdx: number;
      sprite: THREE.Sprite;
      mat: THREE.SpriteMaterial;
      anchor: THREE.Vector3;
    }[] = [];
    const seenSignpostIdx = new Set<number>();
    const landmarkTrees: PlacedTree[] = [];
    for (const pt of data.trees) {
      if (pt.isFlagship) {
        landmarkTrees.push(pt);
        seenSignpostIdx.add(pt.treeIdx);
      }
    }
    for (const pt of data.trees) {
      if (landmarkTrees.length >= TOP_SIGNPOST_TREES + 10) break;
      if (pt.leafCount >= 2 && !seenSignpostIdx.has(pt.treeIdx)) {
        landmarkTrees.push(pt);
        seenSignpostIdx.add(pt.treeIdx);
      }
    }
    for (const pt of landmarkTrees) {
      const sub = `${pt.leafCount} archive${pt.leafCount === 1 ? "" : "s"}${pt.totalSeeders > 0 ? ` · ${pt.totalSeeders} S` : ""}`;
      const { sprite, tex, mat } = makeLabelSprite(
        pt.rootLabel,
        pt.tree.external ? ROLE_HEX.external : ROLE_HEX.base,
        sub,
        daylight,
        1.0,
      );
      const anchor = new THREE.Vector3(pt.origin.x, pt.height + 1.6, pt.origin.z);
      sprite.position.copy(anchor);
      scene.add(sprite);
      signpostEntries.push({ treeIdx: pt.treeIdx, sprite, mat, anchor });
      disposables.push(tex, mat);
    }

       // 5. Selection ring around focused tree trunk + blossom reticle
    const beaconGeo = new THREE.RingGeometry(0.92, 1.08, 48);
    beaconGeo.rotateX(-Math.PI / 2);
    const beaconMat = new THREE.MeshBasicMaterial({
      color: daylight ? 0x059669 : 0x34d399,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    const beaconRing = new THREE.Mesh(beaconGeo, beaconMat);
    beaconRing.visible = false;
    scene.add(beaconRing);
    disposables.push(beaconGeo, beaconMat);

    const reticleGeo = new THREE.RingGeometry(1.4, 1.72, 32);
    const reticleMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
    });
    const reticle = new THREE.Mesh(reticleGeo, reticleMat);
    reticle.visible = false;
    scene.add(reticle);
    disposables.push(reticleGeo, reticleMat);

       // Focused tree's individual branch/blossom labels
    const focusedLabelsGroup = new THREE.Group();
    scene.add(focusedLabelsGroup);
    let focusedLabelTreeIdx: number | null = null;
    let focusedLabelDisposables: { dispose: () => void }[] = [];

    const rebuildFocusedLabels = (treeIdx: number | null) => {
      if (focusedLabelTreeIdx === treeIdx) return;
      focusedLabelTreeIdx = treeIdx;
      focusedLabelsGroup.clear();
      for (const d of focusedLabelDisposables) d.dispose();
      focusedLabelDisposables = [];
      if (treeIdx === null) return;
      const pt = data.trees[treeIdx];
      if (!pt) return;
      for (const pIdx of pt.nodeIndices.slice(0, 16)) {
        const pn = data.nodes[pIdx];
        const { sprite, tex, mat } = makeLabelSprite(
          pn.label,
          ROLE_HEX[pn.role],
          undefined,
          daylight,
          0.74,
        );
        sprite.position.copy(pn.pos).add(new THREE.Vector3(0, pn.radius + 0.75, 0));
        focusedLabelsGroup.add(sprite);
        focusedLabelDisposables.push(tex, mat);
      }
    };

       // Raycasting: click blossom, bark trunk, OR leaves to swoop straight into any tree!
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    let lastHoverIdx = -1;

    const pickNode = (clientX: number, clientY: number): number => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);

      const blossomHits = raycaster.intersectObject(blossomMesh, false);
      if (blossomHits.length > 0 && blossomHits[0].instanceId !== undefined) {
        return blossomHits[0].instanceId;
      }
      const barkHits = raycaster.intersectObject(barkMesh, false);
      if (barkHits.length > 0 && barkHits[0].instanceId !== undefined) {
        const treeIdx = data.branchTreeIds[barkHits[0].instanceId];
        if (treeIdx !== undefined) return data.trees[treeIdx]?.nodeIndices[0] ?? -1;
      }
      const leafHits = raycaster.intersectObject(leafMesh, false);
      if (leafHits.length > 0 && leafHits[0].instanceId !== undefined) {
        const treeIdx = data.leafTreeIds[leafHits[0].instanceId];
        if (treeIdx !== undefined) return data.trees[treeIdx]?.nodeIndices[0] ?? -1;
      }
      return -1;
    };

    const forestTreeAt = (clientX: number, clientY: number): string | null => {
      const idx = pickNode(clientX, clientY);
      return idx >= 0 && data.nodes[idx].id >= 0
        ? forest.nodes[data.nodes[idx].id].m.infoHashHex
        : null;
    };
    const forestHybridAt = (
      clientX: number,
      clientY: number,
    ): HybridTreeSpec | null => {
      const hits = raycaster.intersectObjects(hybridGroup.children, false);
      if (hits.length === 0) return null;
      const spec = hits[0].object.userData.hybridSpec as
        | HybridTreeSpec
        | undefined;
      return spec ?? null;
    };
    const nodeIdxByHash = new Map<string, number>();
    data.nodes.forEach((pn, i) => {
      if (pn.id >= 0) {
        nodeIdxByHash.set(forest.nodes[pn.id].m.infoHashHex.toLowerCase(), i);
      }
    });

    // §3.2 fix: the real pointerdown/pointermove/pointerup handlers
    // are owned by the drag controller, so BOTH acceptance paths breed
    // through HybridBoard.dragOver()/endDrop(): press-A → drag → release-on-B
    // (the moved release resolves the drop instead of being skipped by the
    // click-vs-drag early return) and tap-A → tap-B (a stationary tap on
    // the drag source keeps the selection alive for the next tap).
    // §3.2 fix: while a forest breeding drag is active, OrbitControls
    // must not orbit the camera (it moves tree B away from the release
    // point and cancels endDrop). The drag controller locks/unlocks per
    // gesture; race mode keeps priority (controls stay disabled while the
    // flight race is active, restored afterwards unless a drag is active).
    let forestDragLocked = false;
    const applyForestDragLock = (locked: boolean) => {
      if (forestDragLocked === locked) return;
      forestDragLocked = locked;
      controls.enabled = race.active() ? false : !locked;
    };

    const pointerCtl = createForestPointerController({
      disableBreeding: true,
      board: () => hybridBoardRef.current!,
      treeAt: forestTreeAt,
      hybridAt: forestHybridAt,
      flyToTree: (hash) => {
        const i = nodeIdxByHash.get(hash.toLowerCase());
        if (i === undefined) return;
        const pn = data.nodes[i];
        const pt = data.trees[pn.treeIdx];
        if (!pt) return;
        setTourActive(false);
        // flyToTree() itself fires the §3.7 "confirm" interaction SFX
        flyToTree(pt, pn);
      },
      onHybrid: (spec) => {
        spawnHybridBeacon(spec);
        sceneAudioRef.current?.playInteraction("confirm");
      },
      onHybridClick: (spec) => {
        setHybridPopup(spec);
        sceneAudioRef.current?.playInteraction("confirm");
      },
      onDragLockChange: applyForestDragLock,
      hoverAt: (clientX, clientY) => {
        const idx = pickNode(clientX, clientY);
        renderer.domElement.style.cursor = idx >= 0 ? "pointer" : "grab";
        if (idx >= 0) {
          const pn = data.nodes[idx];
          const pt = data.trees[pn.treeIdx];
          lastHoverIdx = idx;
          setHovered({ node: pn, tree: pt, x: clientX, y: clientY });
        } else if (lastHoverIdx !== -1) {
          lastHoverIdx = -1;
          setHovered(null);
        }
      },
    });

    renderer.domElement.addEventListener("pointerdown", pointerCtl.onPointerDown);
    renderer.domElement.addEventListener("pointermove", pointerCtl.onPointerMove);
    renderer.domElement.addEventListener("pointerup", pointerCtl.onPointerUp);
    renderer.domElement.addEventListener("pointercancel", pointerCtl.onPointerCancel);

    /* ---------------------------------------------------------------- */
    /* §3.4/§3.9/§3.3 standalone module FX (weather, rescue, identity)  */
    /* ---------------------------------------------------------------- */

    // anchor resolver: hash -> placed node position (forest nodes carry the
    // world-space pos; virtual nodes have none and resolve to null)
    const nodePosByHash = new Map<string, THREE.Vector3>();
    for (const pn of data.nodes) {
      if (pn.id >= 0) {
        const node = forest.nodes[pn.id];
        if (node) nodePosByHash.set(node.m.infoHashHex.toLowerCase(), pn.pos.clone());
      }
    }
    const resolveAnchorPosition = (infoHashHex: string) =>
      nodePosByHash.get(infoHashHex.toLowerCase()) ?? null;
    // §3.10 fix: expose positions for the mine-view centroid fly-to
    nodePosByHashRef.current = nodePosByHash;

    // §3.4 weather FX renderer (sky/rain/aurora/petals/fireflies over the scene)
    const weatherEngine = createWeatherEngine();
    const weatherFx = createWeatherFx({
      scene,
      resolveAnchorPosition,
      isNightMode: () => currentSkin.id !== "sunlit-forest",
    });

    // Date-gated Winter Solstice / New Year seasonal FX (Dec 24 – Jan 3, or ?holiday=...)
    const activeHolidayPhase = readHolidayEnabled() ? resolveHolidayPhase() : "none";
    const cedarTops = data.trees
      .filter((t) => t.form === "cedar")
      .sort((a, b) => b.height - a.height)
      .slice(0, 28)
      .map((t) => ({
        x: t.origin.x,
        y: t.origin.y + t.height,
        z: t.origin.z,
        radius: t.canopyRadius,
      }));
    const holidayFx = createHolidayFx({
      scene,
      phase: activeHolidayPhase,
      cedarTops,
    });
    holidayFx.setVisible(
      currentSkin.id !== "abyss-coral-forest" && currentSkin.id !== "cyber-mech-forest",
    );

 // §3.9 rescue FX: endanger markers over Endangered trees
    const rescueFx = createRescueFx({ scene, resolveAnchorPosition });
    rescueFxRef.current = rescueFx;
    for (const [hash, seeders] of seederMap) {
      if (isEndangered(seeders)) rescueFx.markEndangered(hash);
    }
 // FX handles are fresh — let observers (rescue observation, zap coins)
 // re-attach to this build instead of the disposed previous instance.
    setForestFxBuild((v) => v + 1);

 // §3.3/§3.10 identity FX: firefly avatar + contribution highlights
    const identityFx = createIdentityFx({ scene, resolveAnchorPosition });
    identityFxRef.current = identityFx;
    identityFx.setViewer(viewerPubkeyRef.current);
    identityFx.setMine(mineRef.current);

 // §3.13 live 3D forest travelers (luminous wisps + trails + wave ripples)
    const forestPeersFx = createForestPeersFx({ scene, daylight });
    forestPeersFxRef.current = forestPeersFx;

 // §3.2 hybrid beacon group (spawned when two trees are dragged together)
    const hybridGroup = new THREE.Group();
    hybridGroup.name = "hybrids";
    scene.add(hybridGroup);

 // §3.2 spawn a hybrid beacon between the two dragged trees
    const spawnHybridBeacon = (spec: HybridTreeSpec) => {
      const a = nodePosByHash.get(spec.parents[0].infoHashHex.toLowerCase());
      const b = nodePosByHash.get(spec.parents[1].infoHashHex.toLowerCase());
      if (!a || !b) return;
      const mid = hybridBeaconPoint(a, b);
      const geo = new THREE.IcosahedronGeometry(1.6, 2);
      const mat = new THREE.MeshStandardMaterial({
        color: 0x86efac,
        emissive: 0x22c55e,
        emissiveIntensity: 0.9,
        roughness: 0.35,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(mid.x, mid.y, mid.z);
      mesh.userData.hybridSpec = spec; // click target for the parent panel
      hybridGroup.add(mesh);
      disposables.push(geo, mat);
    };

    /* ---------------------------------------------------------------- */
    /* §3.2 fix: consume forestSocial.graph() — same-family root  */
    /* bridges and cross-family pollen particle flows (acceptance 1-2)  */
    /* ---------------------------------------------------------------- */
    interface PollenParticle {
      from: THREE.Vector3;
      to: THREE.Vector3;
      t: number;
      index: number;
      flowIdx: number;
    }
    const pollenParticles: PollenParticle[] = [];
    let pollenGeo: THREE.BufferGeometry | null = null;

    const socialGroup = new THREE.Group();
    socialGroup.name = "social-graph";
    scene.add(socialGroup);
    {
      const social = hybridBoardRef.current!.graph();
           // 1) same-family root bridges: sagging Bezier tubes of root lines
      const bridgeMat = new THREE.LineBasicMaterial({
        color: 0x2dd4bf,
        transparent: true,
        opacity: 0.55,
      });
      disposables.push(bridgeMat);
      const segments: number[] = [];
      for (const br of social.bridges) {
        const pa = nodePosByHash.get(br.aInfoHashHex);
        const pb = nodePosByHash.get(br.bInfoHashHex);
        if (!pa || !pb) continue;
        const pts = bridgeCurvePoints(pa, pb);
        for (let k = 1; k < pts.length; k++) {
          const a = pts[k - 1], b = pts[k];
          segments.push(a.x, a.y, a.z, b.x, b.y, b.z);
        }
      }
      if (segments.length) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.Float32BufferAttribute(segments, 3));
        socialGroup.add(new THREE.LineSegments(geo, bridgeMat));
        disposables.push(geo);
      }
      // Screen-space pollen stays small even when the camera crosses a stream.
      for (const flow of social.pollen) {
        const from = nodePosByHash.get(flow.fromInfoHashHex);
        const to = nodePosByHash.get(flow.toInfoHashHex);
        if (from && to) cableLinks.push([from, to]);
      }
      for (const slot of pollenParticleSlots(social)) {
        const flow = social.pollen[slot.flowIdx];
        const from = nodePosByHash.get(flow.fromInfoHashHex);
        const to = nodePosByHash.get(flow.toInfoHashHex);
        if (!from || !to) continue;
        pollenParticles.push({ from, to, t: slot.t, index: slot.index, flowIdx: slot.flowIdx });
      }
      if (pollenParticles.length > 0) {
        const positions = new Float32Array(pollenParticles.length * 3);
        for (let i = 0; i < pollenParticles.length; i++) {
          const meta = pollenParticles[i];
          const p = pollenPoint(meta.from, meta.to, meta.t, meta.index, 0);
          positions[i * 3] = p.x;
          positions[i * 3 + 1] = p.y;
          positions[i * 3 + 2] = p.z;
        }
        pollenGeo = new THREE.BufferGeometry();
        pollenGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
        const pollenMat = new THREE.PointsMaterial({
          color: 0xfde68a,
          size: 2.25,
          sizeAttenuation: false,
          transparent: true,
          opacity: 0.65,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        const pollen = new THREE.Points(pollenGeo, pollenMat);
        pollenCloud = pollen;
        pollen.name = "pollen-flow";
        socialGroup.add(pollen);
        disposables.push(pollenGeo, pollenMat);
      }
    }

    applyForestSkin(forestSkin);
    const route = forestRoute(data.trees, cableLinks, () => currentSkin.id);

    // §3.11 replay: apply historical snapshots to blossom instances without
    // rebuilding the scene (adapter views translate setScalar/setHex back
    // onto the instanced meshes).
    let lastReplay: HistorySnapshot | null = null;
    const applyReplay = (frame: HistorySnapshot) => {
      const views: NodeVisualView[] = data.nodes.map((pn, idx) => ({
        infoHash: pn.id >= 0 ? forest.nodes[pn.id].m.infoHashHex.toLowerCase() : `virtual:${idx}`,
        bucket: "vulnerable" as HistoryBucket,
        radius: pn.radius,
        mesh: { scale: { setScalar: (radius: number) => {
          dummy.position.copy(pn.pos);
          dummy.scale.setScalar(Math.max(0.05, radius));
          dummy.updateMatrix();
          blossomMesh.setMatrixAt(idx, dummy.matrix);
        } } } as unknown as THREE.Mesh,
        material: { color: { setHex: (hex: number) => {
          blossomMesh.setColorAt(idx, colorTmp.setHex(hex));
        } } } as unknown as THREE.MeshStandardMaterial,
      }));
      applySnapshotToNodes(views, frame, REPLAY_BUCKET_HEX);
    };

    /* ---------------------------------------------------------------- */
    /* WASD / Arrow smooth meadow sweeping */
    /* ---------------------------------------------------------------- */
    let raceView: ReturnType<typeof createRaceView> | undefined;
    const keysDown = new Set<string>();
    const onKeyDown = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
      if (["w", "a", "s", "d", " ", "shift", "arrowup", "arrowdown", "arrowleft", "arrowright"].includes(e.key.toLowerCase())) {
        if (race.active()) e.preventDefault();
        keysDown.add(e.key.toLowerCase());
      }
    };
    const onKeyUp = (e: KeyboardEvent) => keysDown.delete(e.key.toLowerCase());
    const onBlur = () => keysDown.clear();
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);

    const ro = new ResizeObserver(() => {
      const w = Math.max(container.clientWidth, 320);
      const h = Math.max(container.clientHeight, 320);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      composer?.setSize(w, h);
    });
    ro.observe(container);

       // Render loop — GPU does all 35,000+ leaf sway calculations via a single float uniform!
    let rafId = 0;
    let windTime = 0;
    let elapsedSec = 0;
    let weatherClock = 0;
    let lastWeatherSec = -999;
    let weatherFrame: WeatherFrame | null = null;
    let lastTs = performance.now();
    const upVec = new THREE.Vector3(0, 1, 0);
    const forwardVec = new THREE.Vector3();
    const rightVec = new THREE.Vector3();
    const moveVec = new THREE.Vector3();
    let prevSearchKey = "";
    const reducedMotionMq =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
    let reducedMotion = Boolean(reducedMotionMq?.matches);
    const onReducedMotionChange = (ev: MediaQueryListEvent) => {
      reducedMotion = ev.matches;
    };
    reducedMotionMq?.addEventListener?.("change", onReducedMotionChange);

    // Pre-grouped per-tree indices for O(active sprouting trees) 60fps EoY Time-Lapse growth
    const branchesByTree: number[][] = Array.from({ length: data.trees.length }, () => []);
    data.branchTreeIds.forEach((tIdx, bIdx) => {
      branchesByTree[tIdx]?.push(bIdx);
    });
    const leavesByTree: number[][] = Array.from({ length: data.trees.length }, () => []);
    data.leafTreeIds.forEach((tIdx, lIdx) => {
      leavesByTree[tIdx]?.push(lIdx);
    });
    const prevTreePhase = new Float32Array(data.trees.length).fill(1);
    let wasTimelapseActive = false;
    let lastSyncedPlayhead = -1;
    let lastBeatIdx = -1;
    let shockwavePulseAge = 999;
    let shockwaveOrigin = new THREE.Vector3();
    let shockwaveMaxRadius = 8;
    const growMatTmp = new THREE.Matrix4();
    const tlCamTargetTmp = new THREE.Vector3();
    const tlCamPosTmp = new THREE.Vector3();

    const shockwaveGeo = new THREE.RingGeometry(0.84, 1.0, 64);
    shockwaveGeo.rotateX(-Math.PI / 2);
    const shockwaveMat = new THREE.MeshBasicMaterial({
      color: 0x34d399,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const shockwaveRing = new THREE.Mesh(shockwaveGeo, shockwaveMat);
    shockwaveRing.visible = false;
    scene.add(shockwaveRing);
    disposables.push(shockwaveGeo, shockwaveMat);

    const scaleMatrixFromOrigin = (
      out: THREE.Matrix4,
      base: THREE.Matrix4,
      ox: number,
      oz: number,
      gx: number,
      gy: number,
    ) => {
      const src = base.elements;
      const dst = out.elements;
      if (gx <= 0.001 || gy <= 0.001) {
        dst[0] = 0; dst[4] = 0; dst[8] = 0; dst[12] = ox;
        dst[1] = 0; dst[5] = 0; dst[9] = 0; dst[13] = -8;
        dst[2] = 0; dst[6] = 0; dst[10] = 0; dst[14] = oz;
        dst[3] = 0; dst[7] = 0; dst[11] = 0; dst[15] = 1;
        return;
      }
      dst[0] = src[0] * gx;
      dst[4] = src[4] * gx;
      dst[8] = src[8] * gx;
      dst[12] = ox + (src[12] - ox) * gx;
      dst[1] = src[1] * gy;
      dst[5] = src[5] * gy;
      dst[9] = src[9] * gy;
      dst[13] = src[13] * gy;
      dst[2] = src[2] * gx;
      dst[6] = src[6] * gx;
      dst[10] = src[10] * gx;
      dst[14] = oz + (src[14] - oz) * gx;
      dst[3] = src[3];
      dst[7] = src[7];
      dst[11] = src[11];
      dst[15] = src[15];
    };

    const applyTreeGrowthPhase = (
      tIdx: number,
      phase: number,
      haloPosAttr: THREE.BufferAttribute | undefined,
      haloSizeAttr: THREE.BufferAttribute | undefined,
    ) => {
      const pt = data.trees[tIdx];
      if (!pt) return;
      const ox = pt.origin.x;
      const oz = pt.origin.z;

      // Trunk shoots upward first, crown spreads right behind it
      const trunkT = Math.min(1, phase / 0.72);
      const gy = easeOutCubic(trunkT);
      const gx = easeOutCrown(Math.max(0, (phase - 0.06) / 0.76));
      for (const bIdx of branchesByTree[tIdx]) {
        scaleMatrixFromOrigin(growMatTmp, data.branchMatrices[bIdx], ox, oz, gx, gy);
        barkMesh.setMatrixAt(bIdx, growMatTmp);
      }

      // Foliage unfurls shortly after trunk & boughs emerge
      const leafPhase = Math.max(0, Math.min(1, (phase - 0.22) / 0.68));
      const lgy = easeOutCubic(leafPhase);
      const lgx = easeOutCrown(leafPhase);
      for (const lIdx of leavesByTree[tIdx]) {
        scaleMatrixFromOrigin(growMatTmp, styledLeafBaseMatrices[lIdx], ox, oz, lgx, lgy);
        leafMesh.setMatrixAt(lIdx, growMatTmp);
      }

      // Base blossom glows first, then derivative & quant blossoms burst across the crown!
      const nCount = pt.nodeIndices.length;
      const baseMul = currentSkin.id === "sunlit-forest" ? 1 : 1.12;
      pt.nodeIndices.forEach((pIdx, k) => {
        const pn = data.nodes[pIdx];
        const stagger = k === 0 ? 0.26 : 0.36 + (k / Math.max(1, nCount)) * 0.44;
        const nLocal = Math.max(0, Math.min(1, (phase - stagger) / 0.2));
        // Pop up to 1.42x on arrival then settle cleanly to 1.0x
        const pop =
          nLocal <= 0
            ? 0
            : nLocal < 0.65
              ? (nLocal / 0.65) * 1.42
              : 1.42 - ((nLocal - 0.65) / 0.35) * 0.42;
        const px = ox + (pn.pos.x - ox) * gx;
        const py = pn.pos.y * gy;
        const pz = oz + (pn.pos.z - oz) * gx;
        dummy.position.set(px, nLocal <= 0 ? -8 : py, pz);
        dummy.scale.setScalar(Math.max(0, pn.radius * baseMul * pop));
        dummy.updateMatrix();
        blossomMesh.setMatrixAt(pIdx, dummy.matrix);

        if (haloPosAttr && haloSizeAttr) {
          haloPosAttr.setXYZ(pIdx, px, nLocal <= 0 ? -8 : py, pz);
          haloSizeAttr.setX(pIdx, baseHaloSizes[pIdx] * pop);
        }
      });
    };

    const restoreFullForestFromTimelapse = () => {
      const haloPosAttr = haloGeo?.getAttribute("position") as THREE.BufferAttribute | undefined;
      const haloSizeAttr = haloGeo?.getAttribute("aSize") as THREE.BufferAttribute | undefined;
      for (let tIdx = 0; tIdx < data.trees.length; tIdx++) {
        if (prevTreePhase[tIdx] !== 1) {
          applyTreeGrowthPhase(tIdx, 1, haloPosAttr, haloSizeAttr);
          prevTreePhase[tIdx] = 1;
        }
      }
      barkMesh.instanceMatrix.needsUpdate = true;
      leafMesh.instanceMatrix.needsUpdate = true;
      blossomMesh.instanceMatrix.needsUpdate = true;
      if (haloPosAttr) haloPosAttr.needsUpdate = true;
      if (haloSizeAttr) haloSizeAttr.needsUpdate = true;
      socialGroup.visible = true;
      if (tendrilSegments) tendrilSegments.visible = true;
      shockwaveRing.visible = false;
      prevSearchKey = ""; // force standard selection/search pass to refresh
    };

    const animate = (now: number) => {
      rafId = requestAnimationFrame(animate);
      const frameMs = now - lastTs;
      const dt = Math.min(0.05, frameMs / 1000);
      lastTs = now;
      if (!reducedMotion) {
        elapsedSec += dt;
        if (currentSkin.id === "pandora-night") garden?.update(elapsedSec);
      }

      // §3.4 weather & seasons: advance the engine at ~1 Hz, render the FX
      // every frame, and let weather fog density drive the scene fog + the
      // bark/leaf shader fog (sky palette stays skin-driven).
      const cyber = currentSkin.id === "cyber-mech-forest";
      if (!reducedMotion) {
        if (cyber) {
          city?.update(elapsedSec);
        } else if (currentSkin.id === "abyss-coral-forest") {
          ocean?.update(elapsedSec, camera.position);
        } else if (weatherInputRef.current) {
          weatherClock += dt;
          if (weatherClock - lastWeatherSec >= 1) {
            lastWeatherSec = weatherClock;
            weatherFrame = weatherEngine.advance(Date.now() / 1000, weatherInputRef.current);
          }
          if (weatherFrame) {
            const density = forestFogDensity(currentSkin, weatherFrame.fogDensity);
            if (scene.fog instanceof THREE.FogExp2) scene.fog.density = density;
            barkMat.uniforms.fogDensity.value = density;
            leafMat.uniforms.fogDensity.value = density;
            weatherFx.update(elapsedSec, weatherFrame);
          }
        }
        holidayFx.update(elapsedSec, dt, camera.position, currentSkin.id !== "sunlit-forest");
      }

      if (windOnRef.current && !reducedMotion) {
        // §3.4 wind strength (WIND_BY_SKY) modulates the sway clock
        windTime += dt * (weatherFrame ? 0.5 + weatherFrame.windStrength : 1);
        if (currentSkin.id === "sunlit-forest") meadow?.update(windTime);
        leafMat.uniforms.time.value = windTime;
        if (haloMat) haloMat.uniforms.time.value = windTime;
        if (tendrilMat) tendrilMat.uniforms.time.value = windTime;
        if (spriteMat) spriteMat.uniforms.time.value = windTime;
      }
      // §3.1 wither aging runs on wall clock even while wind sway is paused
      leafMat.uniforms.uNow.value = Date.now() / 1000;

      // §3.5 flight race owns the camera while active — skip free-roam input
      const racing = race.active();
      if (!racing && beforeRace.current) {
        camera.position.copy(beforeRace.current.position);
        controls.target.copy(beforeRace.current.target);
        beforeRace.current = null;
        keysDown.clear();
        raceView?.dispose();
        raceView = undefined;
      }

      if (keysDown.size > 0 && !racing) {
        flyTargetRef.current = null;
        flyCamPosRef.current = null;
        setTourActive(false);
        camera.getWorldDirection(forwardVec);
        forwardVec.y = 0;
        if (forwardVec.lengthSq() > 0.0001) forwardVec.normalize();
        rightVec.crossVectors(forwardVec, upVec).normalize();
        moveVec.set(0, 0, 0);
        if (keysDown.has("w") || keysDown.has("arrowup")) moveVec.add(forwardVec);
        if (keysDown.has("s") || keysDown.has("arrowdown")) moveVec.sub(forwardVec);
        if (keysDown.has("d") || keysDown.has("arrowright")) moveVec.add(rightVec);
        if (keysDown.has("a") || keysDown.has("arrowleft")) moveVec.sub(rightVec);
        if (moveVec.lengthSq() > 0) {
          const speed = Math.max(12, camera.position.distanceTo(controls.target) * 0.65) * dt;
          moveVec.normalize().multiplyScalar(speed);
          camera.position.add(moveVec);
          controls.target.add(moveVec);
        }
      }

      // Highlight matching search trees & focused tree blossoms (skipped while EoY Time-Lapse owns tree matrices)
      const tlState = timelapseRef.current;
      if (tlState.active) {
        if (!wasTimelapseActive) {
          wasTimelapseActive = true;
          prevTreePhase.fill(-1);
          lastBeatIdx = -1;
          lastSyncedPlayhead = -1;
        }
        if (tlState.playing) {
          const step = dt / Math.max(6, tlState.durationSec);
          tlState.playhead = Math.min(1, tlState.playhead + step);
          if (tlState.playhead >= 1) {
            tlState.playing = false;
            setTimelapsePlaying(false);
          }
        }
        if (
          Math.abs(tlState.playhead - lastSyncedPlayhead) >= 0.004 ||
          tlState.playhead >= 1 ||
          tlState.playhead === 0
        ) {
          lastSyncedPlayhead = tlState.playhead;
          setTimelapsePlayhead(tlState.playhead);
        }

        const sched = tlState.schedule;
        const growSpan = 0.068;
        const haloPosAttr = haloGeo?.getAttribute("position") as THREE.BufferAttribute | undefined;
        const haloSizeAttr = haloGeo?.getAttribute("aSize") as THREE.BufferAttribute | undefined;
        let dirtyMatrices = false;

        for (let tIdx = 0; tIdx < data.trees.length; tIdx++) {
          const birth = sched.treeBirthAt[tIdx] ?? 0;
          const rawPhase = Math.max(0, Math.min(1, (tlState.playhead - birth) / growSpan));
          if (Math.abs(rawPhase - prevTreePhase[tIdx]) > 0.0005) {
            applyTreeGrowthPhase(tIdx, rawPhase, haloPosAttr, haloSizeAttr);
            prevTreePhase[tIdx] = rawPhase;
            dirtyMatrices = true;
          }
        }
        if (dirtyMatrices) {
          barkMesh.instanceMatrix.needsUpdate = true;
          leafMesh.instanceMatrix.needsUpdate = true;
          blossomMesh.instanceMatrix.needsUpdate = true;
          if (haloPosAttr) haloPosAttr.needsUpdate = true;
          if (haloSizeAttr) haloSizeAttr.needsUpdate = true;
        }

        // Reveal hanging tendrils and cross-family bridges once the forest reaches full canopy
        const finaleNear = tlState.playhead >= sched.finaleStart - 0.02;
        socialGroup.visible = finaleNear;
        if (tendrilSegments) tendrilSegments.visible = finaleNear;
        rescueFx.setVisible(false);

        const frameEval = evaluateTimelapseFrame(sched, tlState.playhead);
        for (const sp of signpostEntries) {
          const grown = prevTreePhase[sp.treeIdx] ?? 0;
          if (grown < 0.72) {
            sp.mat.opacity = 0;
          } else {
            const d = camera.position.distanceTo(sp.anchor);
            const fade = THREE.MathUtils.clamp(1.38 - d / 125, 0.16, 0.96);
            sp.mat.opacity = fade * Math.min(1, (grown - 0.72) / 0.28);
          }
        }

        // Trigger ground bioluminescent shockwave ring on each new flagship eruption
        const curBeatIdx = frameEval.activeBeat?.beatIndex ?? -1;
        if (curBeatIdx >= 0 && curBeatIdx !== lastBeatIdx) {
          lastBeatIdx = curBeatIdx;
          const pt = data.trees[frameEval.activeBeat!.treeIdx];
          if (pt) {
            shockwavePulseAge = 0;
            shockwaveOrigin.copy(pt.origin);
            shockwaveMaxRadius = Math.max(7.5, pt.canopyRadius * 3.1);
            shockwaveMat.color.setHex(
              frameEval.activeBeat!.shockwave.spec.isOpenLicense ? 0x34d399 : 0xfbbf24,
            );
          }
        }
        if (shockwavePulseAge < 1.35 && !reducedMotion) {
          shockwavePulseAge += dt;
          const p = Math.min(1, shockwavePulseAge / 1.35);
          shockwaveRing.visible = true;
          shockwaveRing.position.set(shockwaveOrigin.x, 0.09, shockwaveOrigin.z);
          shockwaveRing.scale.setScalar(0.9 + easeOutCubic(p) * shockwaveMaxRadius);
          shockwaveMat.opacity = (1 - p) * 0.85;
        } else {
          shockwaveRing.visible = false;
        }

        // Autopilot cinematic camera director across erupting flagships -> Grand Finale vista
        if (!racing && (tlState.playing || tlState.manualScrub)) {
          tlState.manualScrub = false;
          if (frameEval.isFinale) {
            const finT =
              (tlState.playhead - sched.finaleStart) / Math.max(0.01, 1 - sched.finaleStart);
            const sweepAngle = (reducedMotion ? 0 : finT * 0.36) - 0.18;
            tlCamTargetTmp.set(0, 7.2, 0);
            tlCamPosTmp.set(Math.sin(sweepAngle) * 52, 24 + finT * 4, Math.cos(sweepAngle) * 52);
            controls.target.lerp(tlCamTargetTmp, reducedMotion ? 0.18 : 0.045);
            camera.position.lerp(tlCamPosTmp, reducedMotion ? 0.18 : 0.04);
          } else if (frameEval.activeBeat) {
            const beat = frameEval.activeBeat;
            const pt = data.trees[beat.treeIdx];
            if (pt) {
              beaconRing.visible = true;
              beaconRing.position.set(pt.origin.x, 0.08, pt.origin.z);
              beaconRing.scale.setScalar(pt.canopyRadius * 0.82 + 1.0);

              const beatSpan = Math.max(0.01, beat.holdUntil - beat.eruptAt);
              const localBeatT = Math.max(
                0,
                Math.min(1, (tlState.playhead - beat.eruptAt) / beatSpan),
              );
              const outward = new THREE.Vector3(pt.origin.x, 0, pt.origin.z);
              if (outward.lengthSq() < 0.01) outward.set(0.35, 0, 1);
              outward.normalize();
              const orbitOffset = reducedMotion ? 0.32 : 0.16 + localBeatT * 0.42;
              const cosA = Math.cos(orbitOffset);
              const sinA = Math.sin(orbitOffset);
              const dirX = outward.x * cosA - outward.z * sinA;
              const dirZ = outward.x * sinA + outward.z * cosA;
              const dist = Math.max(12.5, pt.height * 1.15 + pt.canopyRadius * 0.95);

              tlCamTargetTmp.set(pt.origin.x, Math.max(2.6, pt.height * 0.52), pt.origin.z);
              tlCamPosTmp.set(
                pt.origin.x + dirX * dist,
                Math.max(5.5, pt.height * 0.72 + 2.6),
                pt.origin.z + dirZ * dist,
              );
              const camAlpha = reducedMotion ? 0.22 : 0.068;
              controls.target.lerp(tlCamTargetTmp, camAlpha);
              camera.position.lerp(tlCamPosTmp, camAlpha * 0.9);
            }
          }
        }
      } else {
        if (wasTimelapseActive) {
          wasTimelapseActive = false;
          restoreFullForestFromTimelapse();
        }
        const matchSet = matchedTreeIdxSetRef.current;
        const selT = selectedTreeIdxRef.current;
        const searchKey = currentSkin.id + (matchSet ? `${matchSet.size}:${selT ?? -1}` : `all:${selT ?? -1}`);
        if (searchKey !== prevSearchKey || lastReplay !== replaySnapshot.current) {
          lastReplay = replaySnapshot.current;
          rescueFx.setVisible(!lastReplay);
          prevSearchKey = searchKey;
          // §3.10/§3.12 shared recolor: skin palette + mine-view dim + highlight
          refreshNodeColors(matchSet, selT);
          data.nodes.forEach((pn, idx) => {
            const isMatch = matchSet !== null && matchSet.has(pn.treeIdx);
            const isSelected = selT === pn.treeIdx;
            const baseScale = currentSkin.id === "sunlit-forest" ? pn.radius : pn.radius * 1.12;
            dummy.position.copy(pn.pos);
            dummy.scale.setScalar(
              isSelected ? baseScale * 1.35 : isMatch ? baseScale * 1.45 : baseScale,
            );
            dummy.updateMatrix();
            blossomMesh.setMatrixAt(idx, dummy.matrix);
          });
          if (lastReplay) applyReplay(lastReplay);
          blossomMesh.instanceMatrix.needsUpdate = true;
        }

        // Distance-fade landmark tree signposts
        for (const sp of signpostEntries) {
          const d = camera.position.distanceTo(sp.anchor);
          const fade = THREE.MathUtils.clamp(1.32 - d / 120, 0.12, 0.94);
          sp.mat.opacity = selT !== null ? fade * 0.42 : fade;
        }
      }

      const selT = tlState.active ? null : selectedTreeIdxRef.current;
      // Focused tree beacon + reticle + branch labels
      rebuildFocusedLabels(selT);
      if (!tlState.active) {
        if (selT !== null && data.trees[selT]) {
          const pt = data.trees[selT];
          beaconRing.visible = true;
          beaconRing.position.set(pt.origin.x, 0.08, pt.origin.z);
          const pulse = 1 + Math.sin(windTime * 3.0) * 0.05;
          beaconRing.scale.setScalar((pt.canopyRadius * 0.75 + 0.9) * pulse);
        } else {
          beaconRing.visible = false;
        }
      }

      const selNodeIdx = selectedPlacedIdxRef.current;
      if (selNodeIdx !== null && data.nodes[selNodeIdx]) {
        const pn = data.nodes[selNodeIdx];
        reticle.visible = true;
        reticle.position.copy(pn.pos);
        reticle.scale.setScalar(pn.radius * (1.2 + Math.sin(windTime * 4) * 0.08));
        reticle.lookAt(camera.position);
      } else {
        reticle.visible = false;
      }

      if (racing) {
        if (!raceView) {
          beforeRace.current ??= { position: camera.position.clone(), target: controls.target.clone() };
          raceView = createRaceView(scene);
          setTourActive(false);
          flyTargetRef.current = flyCamPosRef.current = null;
        }
        race.update(frameMs, keysDown);
        raceView.draw(race, camera, controls.target, currentSkin.id, elapsedSec);
      } else {
        if (flyTargetRef.current) {
          controls.target.lerp(flyTargetRef.current, 0.08);
          if (controls.target.distanceTo(flyTargetRef.current) < 0.06) {
            flyTargetRef.current = null;
          }
        }
        if (flyCamPosRef.current) {
          camera.position.lerp(flyCamPosRef.current, 0.07);
          if (camera.position.distanceTo(flyCamPosRef.current) < 0.12) {
            flyCamPosRef.current = null;
          }
        }

        tour.frame(dt, camera.position, controls.target, route, setCaption);
        controls.update();
      }
      const handoff = nextRaceControls(raceHandoffRef.current, racing, forestDragLocked);
      if (handoff !== null) controls.enabled = handoff;

 // §3.9 rescue FX pulse (endanger markers + recovery celebration)
      if (!reducedMotion) {
        rescueFx.update(elapsedSec);
      }

 // §3.2 drift pollen particles along their flow arcs
 // (single BufferAttribute update — no per-frame allocation)
      if (!reducedMotion && !cyber && pollenGeo && pollenParticles.length > 0) {
        const attr = pollenGeo.getAttribute("position") as THREE.BufferAttribute;
        const arr = attr.array as Float32Array;
        for (let i = 0; i < pollenParticles.length; i++) {
          const meta = pollenParticles[i];
          const speed = 0.1 + (meta.index % 7) * 0.018;
          const t = (meta.t + elapsedSec * speed) % 1;
          const p = pollenPoint(meta.from, meta.to, t, meta.index, elapsedSec);
          arr[i * 3] = p.x;
          arr[i * 3 + 1] = p.y;
          arr[i * 3 + 2] = p.z;
        }
        attr.needsUpdate = true;
      }

      // §3.3/§3.10 identity FX: firefly avatar steering + contribution glows
      identityFx.update(dt);

      // §3.13 co-explore: broadcast camera pos + render live fellow travelers
      viewerCamPosRef.current = [camera.position.x, camera.position.y, camera.position.z];
      const coop = coopRef.current;
      if (coop?.isEnabled()) {
        coop.updatePosition(
          [camera.position.x, Math.max(1.5, camera.position.y), camera.position.z],
          "forest",
        );
        forestPeersFx.syncPeers(coop.peers());
      } else {
        forestPeersFx.syncPeers([]);
      }
      forestPeersFx.update(dt);

      // §3.7 scene audio: drive the drone from the focused tree (or the tree
      // nearest the camera) and the ambience from the whole-forest seeder
      // flow. No-op overhead while muted.
      const audioSrc = computeForestAudioSource(camera.position, data.trees, selT);
      if (audioSrc) {
        sceneAudioRef.current?.updateFrame({
          sourcePosition: audioSrc.sourcePosition,
          distance: audioSrc.distance,
          seeders: audioSrc.seeders,
          totalSeeders: forestTotalSeeders,
          skin: currentSkin.id,
        });
      }

      if (composer) composer.render();
      else renderer.render(scene, camera);
    };
    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
      reducedMotionMq?.removeEventListener?.("change", onReducedMotionChange);
      raceView?.dispose();
      orbitView.current = beforeRace.current ?? { position: camera.position.clone(), target: controls.target.clone() };
      ro.disconnect();
      controls.removeEventListener("start", onControlStart);
      renderer.domElement.removeEventListener("pointerdown", pointerCtl.onPointerDown);
      renderer.domElement.removeEventListener("pointermove", pointerCtl.onPointerMove);
      renderer.domElement.removeEventListener("pointerup", pointerCtl.onPointerUp);
      renderer.domElement.removeEventListener("pointercancel", pointerCtl.onPointerCancel);
      // unmount releases the drag lock; controls are disposed below
      forestDragLocked = false;
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      for (const d of focusedLabelDisposables) d.dispose();
           // §3.4/§3.9/§3.3/§3.2 module FX release (no leaks on scene teardown)
      rescueFxRef.current = null;
      identityFxRef.current = null;
      forestPeersFxRef.current = null;
      forestSkinApplyRef.current = null; // §3.12 cleanup
      mineDimRef.current = null; // §3.10 cleanup
      nodePosByHashRef.current = new Map();
      rescueFx.dispose();
      identityFx.dispose();
      forestPeersFx.dispose();
      weatherFx.dispose();
      holidayFx.dispose();
      controls.dispose();
      // UnrealBloomPass owns its own render targets — EffectComposer.dispose()
      // only frees the composer's two ping-pong targets (no GPU leak)
      bloomPass?.dispose();
      composer?.dispose();
      for (const d of disposables) d.dispose();
      renderer.dispose();
      // release the WebGL context reference so repeated enter/exit does not
      // stack GPU contexts (browsers cap ~16 live WebGL contexts)
      renderer.forceContextLoss();
    };
    // §3.12 fix: forestSkin is intentionally NOT a dependency — skin
    // changes are applied in place by forestSkinApplyRef (hot swap), the
    // scene/WebGL context is never torn down and rebuilt for a skin change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [webglOk, data, seederMap, flyToTree]);

  // §3.12 fix: skin hot-swap effect — recolor the live scene in place
  // (materials/uniforms/instance colors) when the resolved skin changes.
  useEffect(() => {
    forestSkinApplyRef.current?.(forestSkin);
  }, [forestSkin]);

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(key);
      setTimeout(() => setCopied((cur) => (cur === key ? null : cur)), 1500);
    } catch {
           /* denied */
    }
  };

  if (!rows.length || !forest.nodes.length) return null;

  if (!webglOk) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <div className="max-w-md rounded border border-edge bg-panel p-6 space-y-3 font-mono text-xs">
          <div className="text-primary font-semibold uppercase tracking-widest">
            {t("scene.webgl.title")}
          </div>
          <p className="text-ink-dim leading-relaxed">
            {t("scene.webgl.forest")}
          </p>
        </div>
      </div>
    );
  }

  const selectedForestNode =
    selectedPlacedNode && selectedPlacedNode.id >= 0
      ? forest.nodes[selectedPlacedNode.id]
      : null;

  const hoveredModel = hovered && hovered.node.id >= 0 ? forest.nodes[hovered.node.id]?.m : null;
  const hoverHash = hoveredModel?.infoHashHex.toLowerCase();
  const hoverSeeders = historyFrame
    ? historyFrame.entries.find(entry => entry.infoHash === hoverHash)?.seeders
    : hoverHash ? seederMap.get(hoverHash) : undefined;
  const centerTree = data.trees[0]?.tree;
  const centerName = centerTree && (centerTree.external || forest.nodes[centerTree.id].m.modelId);
  const hudBg = daylight
    ? "bg-[#0d1f1a]/82 border-white/20 text-slate-100"
    : "bg-[#05131b]/82 border-white/15 text-slate-100";

  return (
    <section className="relative flex-1 min-h-0 w-full overflow-hidden bg-[#0b1915] text-slate-100 select-none">
      {/* Full-bleed WebGL Procedural Botanical Forest */}
      <div ref={containerRef} className="absolute inset-0 touch-none" style={{ pointerEvents: raceActive ? "none" : "auto" }} />

      {timelapseActive && !zenMode && (
        <ForestTimelapseHud
          evaluation={timelapseEval}
          beats={timelapseSchedule.beats}
          playing={timelapsePlaying}
          cinema={timelapseCinema}
          durationSec={timelapseDuration}
          onTogglePlay={() => setTimelapsePlaying((p) => !p)}
          onRestart={() => {
            timelapseRef.current.playhead = 0;
            setTimelapsePlayhead(0);
            setTimelapsePlaying(true);
          }}
          onScrub={(next) => {
            setTimelapsePlaying(false);
            scrubTimelapse(next);
          }}
          onCycleDuration={() =>
            setTimelapseDuration((d) => (d === 20 ? 14 : d === 14 ? 30 : 20))
          }
          onToggleCinema={() => setTimelapseCinema((c) => !c)}
          onExit={stopTimelapse}
        />
      )}

      {tourActive && !zenMode && !timelapseActive && <TourHud scene="forest" daylight={daylight} caption={caption} tour={tour} stop={() => setTourActive(false)} />}
      {(!zenMode || raceActive) && !tourActive && !timelapseActive && (
        <RaceHud controller={race} canopies={raceCanopies} onActive={setRaceActive} />
      )}
      <div hidden={raceActive || tourActive}>
      {/* Zen Mode Floating Exit Pill */}
      {zenMode && (
        <button
          type="button"
          onClick={() => setZenMode(false)}
          className={`absolute top-3 right-3 z-30 inline-flex items-center gap-1.5 rounded border backdrop-blur-md px-3 py-1.5 font-mono text-xs hover:border-emerald-400 hover:text-emerald-300 transition-colors cursor-pointer ${hudBg}`}
        >
          <Eye className="w-3.5 h-3.5" aria-hidden="true" />
          {t("scene.showHud")}
        </button>
      )}

      {/* Floating Top Forest Controls HUD */}
      {!zenMode && !timelapseActive && (
        <div className="pointer-events-none absolute inset-x-0 top-0 z-40 flex flex-wrap items-center justify-between gap-2 p-3">
          <div
            title={centerName ? t("catalog.center", { name: centerName }) : undefined}
            className={`pointer-events-auto inline-flex max-w-full items-center gap-2 rounded border backdrop-blur-md px-2 py-1 font-mono text-[11px] tabular-nums ${hudBg}`}
          >
            <Trees className="w-3.5 h-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
            <span className="text-emerald-300 font-semibold">{multiNodeCount}</span>
            <span className="text-slate-300">{t("scene.familyTrees")}</span>
            <span className="text-white/25">·</span>
            <span className="text-white">{data.trees.length}</span>
            <span className="text-slate-300">{t("scene.planted")}</span>
            <span className="hidden lg:inline text-white/25">·</span>
            <span className="hidden lg:inline text-slate-300">
              {t("scene.leaves", { count: data.leafMatrices.length.toLocaleString() })}
            </span>
            <span className="mx-0.5 h-3.5 w-px bg-white/15" aria-hidden="true" />
            <button
              type="button"
              onClick={() => setFamiliesOnly(false)}
              className={`rounded px-1.5 py-0.5 cursor-pointer ${
                !familiesOnly ? "bg-emerald-500/25 text-emerald-200 font-semibold" : "text-slate-300 hover:text-white"
              }`}
            >
              {t("scene.fullForest")}
            </button>
            <button
              type="button"
              onClick={() => setFamiliesOnly(true)}
              className={`rounded px-1.5 py-0.5 cursor-pointer ${
                familiesOnly ? "bg-emerald-500/25 text-emerald-200 font-semibold" : "text-slate-300 hover:text-white"
              }`}
            >
              {t("scene.families", { count: multiNodeCount })}
            </button>
            <span className="mx-0.5 hidden h-3.5 w-px bg-white/15 xl:inline" aria-hidden="true" />
            <span className="hidden items-center gap-2 text-[10px] xl:inline-flex">
              <span style={{ color: ROLE_HEX.base }}>● {t("scene.role.base")}</span>
              <span style={{ color: ROLE_HEX.derivative }}>● {t("scene.role.derivative")}</span>
              <span style={{ color: ROLE_HEX.quant }}>● {t("scene.role.quant")}</span>
            </span>
          </div>

          <div className="pointer-events-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={startTimelapse}
              className="inline-flex items-center gap-1.5 rounded border border-emerald-400/60 bg-emerald-500/20 backdrop-blur-md px-2.5 py-1.5 font-mono text-xs font-semibold text-emerald-200 hover:bg-emerald-400 hover:text-[#03130d] transition-colors cursor-pointer"
              title={t("timelapse.btnTitle")}
            >
              <Film className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>{t("timelapse.btn")}</span>
            </button>

            <form
              className="relative"
              onSubmit={(e) => {
                e.preventDefault();
                if (matchedTrees.length > 0) {
                  setTourActive(false);
                  flyToTree(matchedTrees[0]);
                }
              }}
            >
              <Search
                className="w-3.5 h-3.5 text-slate-300 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("scene.flyPlaceholder")}
                aria-label={t("scene.flyAria")}
                className={`w-36 sm:w-48 rounded border backdrop-blur-md pl-8 pr-3 py-1.5 font-mono text-xs placeholder:text-slate-400 focus:border-emerald-400 focus:outline-none ${hudBg}`}
              />
              {term && matchedTrees.length > 0 && (
                <span className="absolute right-2 top-1/2 -translate-y-1/2 font-mono text-[10px] text-emerald-300 pointer-events-none">
                  {matchedTrees.length}
                </span>
              )}
            </form>

            <div className={`inline-flex items-center rounded border backdrop-blur-md px-0.5 ${hudBg}`}>
              <button
                type="button"
                onClick={() => setTourActive((v) => !v)}
                className={`inline-flex h-7 w-7 items-center justify-center rounded cursor-pointer ${
                  tourActive ? "bg-emerald-500/30 text-emerald-200" : "text-slate-200 hover:text-emerald-300"
                }`}
                title={t("scene.tourTitle")}
                aria-label={tourActive ? t("scene.tour.stop") : t("scene.tour.start")}
                aria-pressed={tourActive}
              >
                {tourActive ? <Pause className="w-3.5 h-3.5" /> : <Compass className="w-3.5 h-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => setWindOn((v) => !v)}
                className={`inline-flex h-7 w-7 items-center justify-center rounded cursor-pointer ${
                  windOn ? "text-slate-200 hover:text-emerald-300" : "bg-amber-400/20 text-amber-200"
                }`}
                title={t("scene.windTitle")}
                aria-label={windOn ? t("scene.wind.on") : t("scene.wind.off")}
                aria-pressed={windOn}
              >
                {windOn ? <Wind className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              </button>
              <button
                type="button"
                onClick={resetCamera}
                className="inline-flex h-7 w-7 items-center justify-center rounded text-slate-200 hover:text-emerald-300 cursor-pointer"
                title={t("scene.vistaTitle")}
                aria-label={t("scene.vista")}
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setGrovesOpen((v) => !v)}
                className={`inline-flex h-7 w-7 items-center justify-center rounded cursor-pointer ${
                  grovesOpen ? "bg-emerald-500/30 text-emerald-100" : "text-slate-200 hover:text-emerald-300"
                }`}
                title={t("scene.grovesTitle")}
                aria-label={t("scene.groves")}
                aria-pressed={grovesOpen}
              >
                <List className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setZenMode(true)}
                className="inline-flex h-7 w-7 items-center justify-center rounded text-slate-200 hover:text-emerald-300 cursor-pointer"
                title={t("scene.zenTitle")}
                aria-label={t("scene.zenAria")}
              >
                <EyeOff className="w-3.5 h-3.5" />
              </button>
              <SoundHudToggle daylight={daylight} compact className="text-slate-100" />
            </div>

            <SkinHudSelect scene="forest" daylight={daylight} className="" />
          </div>
        </div>
      )}

      {/* §3.3–§3.13 module HUD stack (glassmorphic Tailwind overlays, hidden in zen mode or cinema timelapse) */}
      {!zenMode && !(timelapseActive && timelapseCinema) && (
        <>
          <IdentityHud
            daylight={daylight}
            totalModels={forest.nodes.length}
            className="absolute left-3 top-16 z-20"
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
 // §3.10 dim non-contributed trees + fly to centroid
              mineViewRef.current = active;
              mineDimRef.current?.(active);
              if (active) {
                let cx = 0;
                let cy = 0;
                let cz = 0;
                let n = 0;
                for (const hash of mineRef.current) {
                  const pos = nodePosByHashRef.current.get(hash);
                  if (!pos) continue;
                  cx += pos.x;
                  cy += pos.y;
                  cz += pos.z;
                  n++;
                }
                if (n > 0) {
                  flyTargetRef.current = new THREE.Vector3(cx / n, cy / n, cz / n);
                  flyCamPosRef.current = null;
                }
              }
            }}
          />
          <div className="absolute bottom-28 left-3 z-30 flex max-h-[45%] max-w-[calc(100%-1.5rem)] flex-col items-start gap-2">
            {questsOpen && (
              <div id="forest-quests" className="flex min-h-0 w-72 max-w-full flex-col gap-1 overflow-y-auto overscroll-contain [overflow-wrap:anywhere]">
                <GardenerHud controller={questHud} models={endangeredModels} seedersOf={seedersOf} daylight={daylight} />
                <RescueHud controller={questHud} endangered={endangeredModels} daylight={daylight} />
                <TreasureHud controller={questHud} daylight={daylight} />
              </div>
            )}
            <button type="button" aria-expanded={questsOpen} aria-controls="forest-quests"
              onClick={() => setQuestsOpen(open => !open)}
              className={`shrink-0 rounded border px-3 py-1.5 font-mono text-xs backdrop-blur-md ${hudBg}`}>
              🌱 {t("quest.menu")} {questsOpen ? "▾" : "▴"}
            </button>
          </div>
          <TimelineHud
            snapshots={snapshots}
            daylight={daylight}
            onFrame={(frame) => setHistoryFrame(frame.snapshot)}
            onLive={() => setHistoryFrame(null)}
          />
          {coop && (
          <CoopHud
            client={coop}
            daylight={daylight}
            focusedHash={selectedHash}
            onWave={() => {
              forestPeersFxRef.current?.triggerPulse(
                viewerCamPosRef.current,
                peerColor(coop.sid),
              );
            }}
            onVisitPeer={(peer: CoopPeer) => {
              const p = forestPeersFxRef.current?.peerPosition(peer.sid) ?? peer.pos;
              flyTargetRef.current = new THREE.Vector3(p[0], Math.max(1.8, p[1]), p[2]);
              flyCamPosRef.current = new THREE.Vector3(
                p[0] + 10,
                Math.max(4.5, p[1] + 3.5),
                p[2] + 14,
              );
            }}
            onRally={(c) => {
              flyTargetRef.current = new THREE.Vector3(c[0], c[1], c[2]);
              flyCamPosRef.current = null;
            }}
          />
          )}
        </>
      )}

      {/* §3.2: hybrid parent panel — clicking a hybrid beacon opens
          links to both real model pages (§3.2 acceptance 3) */}
      {hybridPopup && !zenMode && (
        <div
          className="absolute left-1/2 top-24 z-30 -translate-x-1/2 rounded border border-emerald-400/60 bg-[#0a1b16]/94 px-4 py-3 shadow-2xl backdrop-blur-md font-mono text-xs text-slate-100"
          role="dialog"
          aria-label={t("catalog.hybridAria")}
        >
          <div className="mb-2 flex items-center justify-between gap-6">
            <span className="text-emerald-300">
              {t("catalog.hybridTitle", { id: hybridPopup.id.slice(0, 12) })}
            </span>
            <button
              type="button"
              onClick={() => setHybridPopup(null)}
              className="cursor-pointer text-slate-400 hover:text-emerald-300"
              aria-label={t("scene.closeHybrid")}
            >
              ✕
            </button>
          </div>
          <ul className="space-y-1">
            {hybridPopup.parents.map((parent) => (
              <li key={parent.infoHashHex}>
                <Link
                  to={parent.href}
                  className="text-sky-300 underline decoration-sky-400/50 hover:text-sky-200"
                  title={parent.title}
                >
                  {parent.title.slice(0, 64)}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Subtle Bottom Navigation Hint */}
      {!zenMode && !selectedTree && !timelapseActive && (
        <div className={`pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 z-10 hidden sm:flex items-center gap-2 rounded-full border backdrop-blur-md px-3.5 py-1 font-mono text-[10px] whitespace-nowrap ${hudBg}`}>
          <Sparkles className="w-3 h-3 text-emerald-400" aria-hidden="true" />
          {t("scene.hint")}
        </div>
      )}

      {/* Hover Tooltip */}
      {hovered && !zenMode && (
        <div
          className="pointer-events-none fixed z-30 rounded border border-emerald-400/60 bg-[#0a1b16]/94 px-3 py-2 shadow-2xl backdrop-blur-md max-w-xs"
          style={{
            left: Math.min(hovered.x + 14, window.innerWidth - 270),
            top: Math.max(hovered.y - 76, 68),
          }}
        >
          <div className="flex items-center gap-1.5 font-mono text-[10px]">
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: ROLE_HEX[hovered.node.role] }}
            />
            <span className="uppercase tracking-wider text-slate-300">
              {hovered.node.role}
            </span>
            <span className="text-slate-500">·</span>
            <span className="text-emerald-300 font-semibold">
              {tCount("scene.archivesInTree", hovered.tree.leafCount)}
            </span>
          </div>
          <div className="font-mono text-xs font-semibold text-white truncate mt-0.5">
            {hovered.node.label}
          </div>
          {hoveredModel && (
            <div className="font-mono text-[10px] text-slate-300">
              {humanSize(hoveredModel.totalSize)} · {hoverSeeders === undefined
                ? t("catalog.unknownHealth")
                : t("catalog.seeders", { count: hoverSeeders })}
              {hoverSeeders !== undefined && isEndangered(hoverSeeders) && (
                <span className="text-rose-300"> · {t("catalog.endangered")}</span>
              )}
            </div>
          )}
        </div>
      )}

      {/* Selected Tree & Blossom Inspector (Bottom Left) */}
      {selectedTree && selectedForestNode && !zenMode && (
        <aside className="absolute left-3 right-3 sm:right-auto bottom-3 sm:w-[400px] z-20 rounded border border-emerald-400/50 bg-[#0a1b16]/92 p-4 shadow-2xl backdrop-blur-md space-y-3 select-text">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-1.5 flex-wrap">
                <Badge
                  tone={
                    selectedForestNode.role === "base"
                      ? "verified"
                      : selectedForestNode.role === "derivative"
                        ? "wot"
                        : "info"
                  }
                >
                  {selectedForestNode.role}
                </Badge>
                <span className="inline-flex items-center gap-1 font-mono text-[10px] text-emerald-300">
                  <GitBranch className="w-3 h-3" aria-hidden="true" />
                  {tCount("scene.archivesInTree", selectedTree.leafCount)}
                </span>
              </div>
              <h2 className="font-mono text-xs font-bold text-white break-all leading-snug">
                {selectedForestNode.m.modelId}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => {
                setTourActive(false);
                setSelectedHash(null);
              }}
              className="rounded border border-white/15 bg-white/5 p-1 text-slate-300 hover:text-white cursor-pointer shrink-0"
              aria-label={t("scene.closeTree")}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex flex-wrap gap-1.5">
            <Chip>{humanSize(selectedForestNode.m.totalSize)}</Chip>
            {(seederMap.get(selectedForestNode.m.infoHashHex.toLowerCase()) ?? 0) > 0 && (
              <Chip tone="primary">
                {t("scene.seeders", { count: seederMap.get(selectedForestNode.m.infoHashHex.toLowerCase()) ?? 0 })}
              </Chip>
            )}
            {selectedForestNode.m.quantization && (
              <Chip tone="primary">{selectedForestNode.m.quantization}</Chip>
            )}
            {selectedForestNode.m.formats.slice(0, 2).map((f) => (
              <Chip key={f}>{f}</Chip>
            ))}
          </div>

          {selectedTree.tree.external && (
            <div className="rounded border border-amber-400/40 bg-amber-500/15 px-2.5 py-1.5 font-mono text-[11px] text-amber-200 flex items-center justify-between gap-2">
              <span className="truncate">{t("scene.base", { name: selectedTree.tree.external })}</span>
              <Link
                to={`/archive?repo=${encodeURIComponent(selectedTree.tree.external)}`}
                className="shrink-0 text-amber-300 underline hover:text-white"
              >
                {t("scene.archiveLink")}
              </Link>
            </div>
          )}

          {selectedTree.nodeIndices.length > 1 && (
            <div className="space-y-1.5">
              <div className="font-mono text-[10px] uppercase tracking-widest text-slate-300">
                {t("scene.branches", { count: selectedTree.nodeIndices.length })}
              </div>
              <div className="max-h-32 overflow-y-auto space-y-1 pr-1">
                {selectedTree.nodeIndices.map((pIdx) => {
                  const pn = data.nodes[pIdx];
                  const isActive =
                    pn.id >= 0 &&
                    forest.nodes[pn.id].m.infoHashHex === selectedForestNode.m.infoHashHex;
                  return (
                    <button
                      key={pIdx}
                      type="button"
                      onClick={() => flyToTree(selectedTree, pn)}
                      className={`w-full flex items-center justify-between gap-2 rounded border px-2 py-1 font-mono text-[11px] text-left transition-colors cursor-pointer ${
                        isActive
                          ? "border-emerald-400/75 bg-emerald-500/20 text-white"
                          : "border-white/10 bg-white/5 text-slate-200 hover:border-emerald-400/60 hover:text-white"
                      }`}
                    >
                      <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                        <span
                          className="w-1.5 h-1.5 rounded-full shrink-0"
                          style={{ backgroundColor: ROLE_HEX[pn.role] }}
                        />
                        <span className="truncate">{pn.label}</span>
                      </span>
                      <span className="text-[10px] text-slate-400 shrink-0 uppercase">
                        {pn.role}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={() => copyText("pull", downloadCommandFor(selectedForestNode.m, true))}
            className="w-full flex items-center justify-between gap-2 rounded border border-white/15 bg-black/35 px-2.5 py-1.5 font-mono text-[11px] text-slate-100 hover:border-emerald-400 transition-colors cursor-pointer text-left"
          >
            <span className="truncate">
              <span className="text-emerald-400 mr-1.5">$</span>
              {downloadCommandFor(selectedForestNode.m, true)}
            </span>
            {copied === "pull" ? (
              <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            ) : (
              <Copy className="w-3.5 h-3.5 text-slate-300 shrink-0" />
            )}
          </button>

          <div className="flex items-center justify-between gap-2 pt-0.5">
            <div className="flex items-center gap-2 min-w-0 flex-wrap">
              {originPrefix ? (
                <a
                  href={`${originPrefix}/model/${selectedForestNode.m.infoHashHex}${selectedForestNode.m.type === "dataset" ? "" : "#lineage"}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded bg-emerald-400 px-3.5 py-1.5 font-mono text-xs font-semibold uppercase tracking-wider text-[#041319] hover:bg-emerald-300 transition-colors"
                >
                  {t("scene.openModel")}
                  <ExternalLink className="w-3 h-3" aria-hidden="true" />
                </a>
              ) : (
                <Link
                  to={`/model/${selectedForestNode.m.infoHashHex}${selectedForestNode.m.type === "dataset" ? "" : "#lineage"}`}
                  className="inline-flex items-center gap-1.5 rounded bg-emerald-400 px-3.5 py-1.5 font-mono text-xs font-semibold uppercase tracking-wider text-[#041319] hover:bg-emerald-300 transition-colors"
                >
                  {t("scene.openModel")}
                  <ExternalLink className="w-3 h-3" aria-hidden="true" />
                </Link>
              )}
              {/* §3.8 Forest → Galaxy deep link: shareable ?focus=<infohash> */}
              <Link
                to={`/swarm/3d?focus=${selectedForestNode.m.infoHashHex}`}
                className="inline-flex items-center gap-1.5 rounded border border-emerald-400/60 bg-emerald-500/15 px-3 py-1.5 font-mono text-xs font-semibold uppercase tracking-wider text-emerald-200 hover:border-emerald-300 hover:text-white transition-colors"
                title={t("scene.galaxyTitle")}
              >
                <Sparkles className="w-3 h-3" aria-hidden="true" />
                {t("scene.galaxy")}
              </Link>
            </div>
            <span className="font-mono text-[10px] text-slate-300">
              btih:{selectedForestNode.m.infoHashHex.slice(0, 10)}…
            </span>
          </div>
        </aside>
      )}

      {/* Model Directory (Bottom Right) — viewport-bounded virtualized list
          with fuzzy search, family grouping and top-N paging. Clicking a row
          keeps the original fly-to-into-canopy behaviour. */}
      {grovesOpen && !zenMode && !timelapseActive && (
        <div className="absolute right-3 bottom-3 z-20">
          <CatalogDirectory
            entries={directoryEntries}
            onSelect={(entry) => {
              const pt = data.trees.find((t) => String(t.treeIdx) === entry.key);
              if (!pt) return;
              setTourActive(false);
              flyToTree(pt);
            }}
            onClose={() => setGrovesOpen(false)}
          />
        </div>
      )}
      </div>
    </section>
  );
}
