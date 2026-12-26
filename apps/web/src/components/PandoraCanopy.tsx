/**
 * Procedural 3D-projected botanical canopy renderer for /families.
 *
 * Uses the exact same `familySpecies()` + `canopyTreatment(..., "pandora-night")`
 * definitions from `../lib/forestSpecies` that power the 3D Model Forest
 * (`/discover/3d`). Automatically renders Sunlit Forest in Light Mode and
 * Pandora Night in Dark Mode (with a 1-click toggle), and smoothly rotates
 * each tree around its vertical trunk axis in true 3D when hovered.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Moon, Snowflake, Sparkles, Sun } from "lucide-react";
import { type FamilyId, type FamilyTelemetry } from "../lib/families";
import {
  canopyTreatment,
  familySpecies,
  type TreeSpecies,
} from "../lib/forestSpecies";
import {
  holidayBadgeLabel,
  readHolidayEnabled,
  resolveHolidayPhase,
  writeHolidayEnabled,
  type HolidayPhase,
} from "../lib/holidaySeason";
import { humanSize } from "../lib/format";
import { useT } from "../lib/i18n";
import { useTheme } from "../lib/theme";

export type CanopyMode = "pandora" | "sunlit";

export interface FamilyBotanicalSpec {
  form: TreeSpecies;
  speciesLabel: string;
  pigmentHex: string;
  daylightHex: string;
  daylightShadowHex: string;
  heightMult: number;
  spreadMult: number;
  girthMult: number;
}

const SPECIES_LABELS: Record<TreeSpecies, string> = {
  cedar: "Cedar",
  acacia: "Acacia",
  willow: "Willow",
  cherry: "Cherry",
  poplar: "Poplar",
  palm: "Palm",
  oak: "Oak",
};

/**
 * Daylight botanical foliage colors matching `species[form].hue` in
 * `forestSpecies.ts` + `SUNLIT_FOREST` in `skins.ts`.
 */
const SUNLIT_SPECIES_PALETTE: Record<TreeSpecies, { leaf: string; shadow: string }> = {
  cedar: { leaf: "#389c78", shadow: "#1e5945" },   // hue 0.43 evergreen pine
  acacia: { leaf: "#88b340", shadow: "#4e6d22" },  // hue 0.21 savanna olive
  willow: { leaf: "#4db064", shadow: "#296939" },  // hue 0.36 weeping emerald
  cherry: { leaf: "#f28fbe", shadow: "#b55282" },  // hue 0.94 sunlit sakura pink
  poplar: { leaf: "#d9ae3b", shadow: "#8c6b1c" },  // hue 0.14 golden poplar
  palm: { leaf: "#62b043", shadow: "#346921" },    // hue 0.29 tropical frond
  oak: { leaf: "#cf7438", shadow: "#7d401c" },     // hue 0.07 warm russet oak
};

function hexFromInt(n: number): string {
  return `#${n.toString(16).padStart(6, "0")}`;
}

export function getFamilyBotanicalSpec(forestQuery: string): FamilyBotanicalSpec {
  const sp = familySpecies(forestQuery);
  const treatment = canopyTreatment(sp.form, "pandora-night");
  const pigmentHex = treatment ? hexFromInt(treatment[0]) : "#41fff2";
  const daylight = SUNLIT_SPECIES_PALETTE[sp.form];
  return {
    form: sp.form,
    speciesLabel: SPECIES_LABELS[sp.form],
    pigmentHex,
    daylightHex: daylight.leaf,
    daylightShadowHex: daylight.shadow,
    heightMult: sp.height,
    spreadMult: sp.spread,
    girthMult: sp.girth,
  };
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

function hash32(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Smoothly spins a tree in 3D while hovered, with gentle spin-up and coast-down. */
function useTurntableYaw(spinning: boolean, speedRadPerSec = 1.08): number {
  const [yaw, setYaw] = useState(0);
  const stateRef = useRef({ yaw: 0, vel: 0, spinning });
  stateRef.current.spinning = spinning;

  useEffect(() => {
    if (
      typeof window === "undefined" ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    if (!spinning && stateRef.current.vel < 0.005) return;

    let raf = 0;
    let lastTs = performance.now();

    const tick = (ts: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
      lastTs = ts;
      const st = stateRef.current;
      const targetVel = st.spinning ? speedRadPerSec : 0;
      const rate = st.spinning ? 6.5 : 4.2;
      st.vel += (targetVel - st.vel) * Math.min(1, dt * rate);

      if (!st.spinning && Math.abs(st.vel) < 0.004) {
        st.vel = 0;
        return;
      }

      st.yaw = (st.yaw + st.vel * dt) % (Math.PI * 2);
      setYaw(st.yaw);
      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [spinning, speedRadPerSec]);

  return yaw;
}

/* ------------------------------------------------------------------ */
/* 3D Botanical Tree Model & Projection                               */
/* ------------------------------------------------------------------ */

interface Vec3 {
  x: number; // right
  y: number; // upward from ground (positive = up)
  z: number; // toward camera (positive = front)
}

interface Branch3D {
  start: Vec3;
  ctrl: Vec3;
  end: Vec3;
  width: number;
  opacity: number;
}

interface LeafTuft3D {
  pos: Vec3;
  rx: number;
  ry: number;
  rot: number;
  kind: "leaf" | "frond" | "curtain";
  shade: number;
}

interface SilkArc3D {
  a: Vec3;
  b: Vec3;
  sag: number;
  opacity: number;
}

interface Tendril3D {
  top: Vec3;
  len: number;
  color: string;
  opacity: number;
}

interface Blossom3D {
  pos: Vec3;
  r: number;
  color: string;
}

interface RootFlora3D {
  pos: Vec3;
  r: number;
}

interface TreeModel3D {
  trunkH: number;
  baseHalfW: number;
  topHalfW: number;
  lean: { x: number; z: number };
  forkRatio: number;
  branches: Branch3D[];
  tufts: LeafTuft3D[];
  silks: SilkArc3D[];
  tendrils: Tendril3D[];
  blossoms: Blossom3D[];
  flora: RootFlora3D[];
  canopyEnvelope: { cy: number; rx: number; ry: number };
}

/**
 * Generates a full 360° 3D procedural botanical tree faithful to
 * `CatalogTree.tsx` + `forestSpecies.ts`, ready for real-time Y-axis turntable
 * projection into crisp SVG.
 */
function buildBotanicalTree3D(params: {
  id: string;
  form: TreeSpecies;
  pigmentHex: string;
  scale: number;
  seedNorm: number;
  baseShare: number;
  derivShare: number;
  blossomCount: number;
  detail: "full" | "mini";
}): TreeModel3D {
  const {
    id,
    form,
    pigmentHex,
    scale,
    seedNorm,
    baseShare,
    derivShare,
    blossomCount,
    detail,
  } = params;
  const rand = mulberry32(hash32(`${id}:${form}:3d`));
  const sp = familySpecies(id);

  const trunkH = (detail === "full" ? 74 : 26) * scale * (0.76 + sp.height * 0.28);
  const spreadPx = (detail === "full" ? 31 : 34) * scale * (0.68 + sp.spread * 0.48);
  const baseHalfW = Math.max(
    detail === "full" ? 2.5 : 2.1,
    (detail === "full" ? 4.4 : 2.9) * scale * (0.66 + sp.girth * 0.38),
  );
  const topHalfW = Math.max(1.0, baseHalfW * 0.38);

  const leanAngle = rand() * Math.PI * 2;
  const leanMag =
    form === "palm"
      ? trunkH * 0.14
      : form === "cherry" || form === "oak"
        ? trunkH * 0.055
        : trunkH * 0.02;
  const lean = {
    x: Math.cos(leanAngle) * leanMag,
    z: Math.sin(leanAngle) * leanMag,
  };

  const forkRatio =
    form === "cedar"
      ? 0.88
      : form === "poplar"
        ? 0.82
        : form === "palm"
          ? 0.98
          : form === "acacia"
            ? 0.86
            : form === "willow"
              ? 0.8
              : form === "oak"
                ? 0.64
                : 0.72;

  const trunkPoint = (frac: number): Vec3 => ({
    x: lean.x * frac,
    y: trunkH * frac,
    z: lean.z * frac,
  });
  const fork = trunkPoint(forkRatio);
  const top = trunkPoint(1);

  const branches: Branch3D[] = [];
  const tufts: LeafTuft3D[] = [];
  const tips: Vec3[] = [];
  const perimeterAnchors: { angle: number; pos: Vec3 }[] = [];

  const leafScale = detail === "full" ? 5.4 * scale : 3.8 * scale;

  const pushCluster3D = (
    center: Vec3,
    count: number,
    rxBase: number,
    ryBase: number,
    kind: LeafTuft3D["kind"] = "leaf",
    rotBias = 0,
  ) => {
    for (let i = 0; i < count; i++) {
      const az = (i / Math.max(1, count)) * Math.PI * 2 + rand() * 0.9;
      const rad = (0.2 + rand() * 0.85) * rxBase;
      const vert = (rand() - 0.5) * ryBase * 1.1;
      tufts.push({
        pos: {
          x: center.x + Math.cos(az) * rad,
          y: center.y + vert,
          z: center.z + Math.sin(az) * rad,
        },
        rx: rxBase * (0.64 + rand() * 0.48),
        ry: ryBase * (0.6 + rand() * 0.46),
        rot: rotBias + (rand() - 0.5) * 42,
        kind,
        shade: 0.35 + rand() * 0.65,
      });
    }
  };

  if (form === "cedar") {
    // Tall tiered 360° evergreen conifer spire (Qwen)
    const tiers = detail === "full" ? 6 : 5;
    for (let t = 0; t < tiers; t++) {
      const frac = 0.24 + (t / Math.max(1, tiers - 1)) * 0.72;
      const origin = trunkPoint(frac);
      const tierSpan = spreadPx * (1.26 - frac * 0.86);
      const boughsInTier = detail === "full" ? (t < 3 ? 6 : 4) : 4;
      pushCluster3D(origin, detail === "full" ? 3 : 2, leafScale * (1.1 - frac * 0.42), leafScale * 0.52);
      for (let i = 0; i < boughsInTier; i++) {
        // Start at 0 & π so silhouette is wide from every angle
        const az = (i / boughsInTier) * Math.PI * 2 + (t % 2) * 0.45 + (rand() - 0.5) * 0.16;
        const r = tierSpan * (0.9 + rand() * 0.15);
        const end: Vec3 = {
          x: origin.x + Math.cos(az) * r,
          y: origin.y - r * 0.12 + (t === tiers - 1 ? 3 : 0),
          z: origin.z + Math.sin(az) * r,
        };
        const ctrl: Vec3 = {
          x: origin.x + Math.cos(az) * r * 0.52,
          y: origin.y + 1.5,
          z: origin.z + Math.sin(az) * r * 0.52,
        };
        branches.push({
          start: origin,
          ctrl,
          end,
          width: Math.max(0.75, (2.1 - frac * 1.05) * scale),
          opacity: 0.85,
        });
        tips.push(end);
        if (t === 0 || t === 1) perimeterAnchors.push({ angle: az, pos: end });
        pushCluster3D(
          {
            x: origin.x + Math.cos(az) * r * 0.76,
            y: end.y + 1.5,
            z: origin.z + Math.sin(az) * r * 0.76,
          },
          detail === "full" ? 3 : 2,
          leafScale * 1.15,
          leafScale * 0.52,
          "leaf",
          Math.cos(az) * 12,
        );
      }
    }
    const peak = { x: top.x, y: top.y + leafScale * 1.35, z: top.z };
    tips.push(peak);
    pushCluster3D({ x: top.x, y: top.y + leafScale * 0.7, z: top.z }, 3, leafScale * 0.72, leafScale * 0.95);
  } else if (form === "acacia") {
    // Broad flat-topped 360° savanna umbrella canopy (Llama, Hunyuan, MiniMax, Whisper)
    const boughs = detail === "full" ? 8 : 6;
    const canopyY = top.y + trunkH * 0.22;
    for (let i = 0; i < boughs; i++) {
      const az = (i / boughs) * Math.PI * 2 + (rand() - 0.5) * 0.16;
      const r = spreadPx * (1.06 + rand() * 0.16);
      const end: Vec3 = {
        x: fork.x + Math.cos(az) * r,
        y: canopyY - 2 + (rand() - 0.5) * 3,
        z: fork.z + Math.sin(az) * r,
      };
      const ctrl: Vec3 = {
        x: fork.x + Math.cos(az) * r * 0.45,
        y: fork.y + (end.y - fork.y) * 0.48,
        z: fork.z + Math.sin(az) * r * 0.45,
      };
      branches.push({
        start: fork,
        ctrl,
        end,
        width: Math.max(0.95, 2.3 * scale),
        opacity: 0.9,
      });
      tips.push(end);
      perimeterAnchors.push({ angle: az, pos: end });
      pushCluster3D(
        { x: end.x, y: end.y + 2, z: end.z },
        detail === "full" ? 4 : 3,
        leafScale * 1.4,
        leafScale * 0.54,
      );
    }
    pushCluster3D({ x: fork.x, y: canopyY + 3, z: fork.z }, detail === "full" ? 4 : 3, leafScale * 1.45, leafScale * 0.52);
  } else if (form === "willow") {
    // Graceful 360° weeping willow dome with drooping outer boughs (DeepSeek, GLM, Nemotron)
    const boughs = detail === "full" ? 8 : 6;
    for (let i = 0; i < boughs; i++) {
      const az = (i / boughs) * Math.PI * 2 + (rand() - 0.5) * 0.18;
      const r = spreadPx * (0.94 + rand() * 0.16);
      const apex: Vec3 = {
        x: fork.x + Math.cos(az) * r * 0.62,
        y: top.y + trunkH * (0.24 + (rand() - 0.5) * 0.06),
        z: fork.z + Math.sin(az) * r * 0.62,
      };
      const end: Vec3 = {
        x: fork.x + Math.cos(az) * r,
        y: top.y - trunkH * (0.16 + rand() * 0.12),
        z: fork.z + Math.sin(az) * r,
      };
      branches.push({
        start: fork,
        ctrl: apex,
        end,
        width: Math.max(0.85, 1.95 * scale),
        opacity: 0.86,
      });
      tips.push(apex);
      tips.push(end);
      perimeterAnchors.push({ angle: az, pos: { x: end.x, y: end.y + 4, z: end.z } });
      pushCluster3D(apex, detail === "full" ? 3 : 2, leafScale * 0.78, leafScale * 1.35, "curtain");
      pushCluster3D({ x: end.x, y: end.y + 2, z: end.z }, detail === "full" ? 2 : 2, leafScale * 0.62, leafScale * 1.5, "curtain");
    }
    pushCluster3D({ x: fork.x, y: top.y + trunkH * 0.2, z: fork.z }, 3, leafScale * 0.86, leafScale * 1.15, "curtain");
  } else if (form === "cherry") {
    // Wide 360° billowing sakura crown (Gemma, Kimi)
    const boughs = detail === "full" ? 7 : 5;
    for (let i = 0; i < boughs; i++) {
      const az = (i / boughs) * Math.PI * 2 + (rand() - 0.5) * 0.2;
      const r = spreadPx * (0.96 + rand() * 0.18);
      const mid: Vec3 = {
        x: fork.x + Math.cos(az) * r * 0.52,
        y: fork.y + trunkH * (0.24 + rand() * 0.08),
        z: fork.z + Math.sin(az) * r * 0.52,
      };
      const end: Vec3 = {
        x: fork.x + Math.cos(az) * r,
        y: top.y + trunkH * (0.12 + rand() * 0.18),
        z: fork.z + Math.sin(az) * r,
      };
      branches.push({
        start: fork,
        ctrl: mid,
        end,
        width: Math.max(0.95, 2.2 * scale),
        opacity: 0.9,
      });
      const subEnd: Vec3 = {
        x: mid.x + Math.cos(az + 0.35) * r * 0.45,
        y: end.y + trunkH * 0.14,
        z: mid.z + Math.sin(az + 0.35) * r * 0.45,
      };
      branches.push({
        start: mid,
        ctrl: { x: (mid.x + subEnd.x) / 2, y: (mid.y + subEnd.y) / 2 + 2, z: (mid.z + subEnd.z) / 2 },
        end: subEnd,
        width: Math.max(0.65, 1.25 * scale),
        opacity: 0.78,
      });
      tips.push(end);
      tips.push(subEnd);
      perimeterAnchors.push({ angle: az, pos: { x: end.x, y: end.y - 2, z: end.z } });
      pushCluster3D(end, detail === "full" ? 4 : 3, leafScale * 1.32, leafScale * 0.92);
      pushCluster3D(subEnd, detail === "full" ? 3 : 2, leafScale * 1.12, leafScale * 0.8);
    }
  } else if (form === "poplar") {
    // Tall slender 360° upright Lombardy poplar flame (Mistral, Flux, Muse, OLMo)
    const tiers = detail === "full" ? 5 : 4;
    for (let t = 0; t < tiers; t++) {
      const frac = 0.26 + (t / Math.max(1, tiers - 1)) * 0.66;
      const origin = trunkPoint(frac);
      const span = spreadPx * (0.68 * Math.sin(frac * Math.PI * 0.92) + 0.22);
      const count = detail === "full" ? 4 : 3;
      pushCluster3D({ x: origin.x, y: origin.y + trunkH * 0.12, z: origin.z }, 2, leafScale * 0.9, leafScale * 1.12);
      for (let i = 0; i < count; i++) {
        const az = (i / count) * Math.PI * 2 + t * 0.78;
        const end: Vec3 = {
          x: origin.x + Math.cos(az) * span,
          y: origin.y + trunkH * 0.24,
          z: origin.z + Math.sin(az) * span,
        };
        const ctrl: Vec3 = {
          x: origin.x + Math.cos(az) * span * 0.78,
          y: origin.y + trunkH * 0.08,
          z: origin.z + Math.sin(az) * span * 0.78,
        };
        branches.push({
          start: origin,
          ctrl,
          end,
          width: Math.max(0.75, 1.45 * scale),
          opacity: 0.85,
        });
        tips.push(end);
        if (t <= 1) perimeterAnchors.push({ angle: az, pos: { x: end.x, y: end.y - 4, z: end.z } });
        pushCluster3D(end, detail === "full" ? 3 : 2, leafScale * 0.92, leafScale * 1.22);
      }
    }
    const peak = { x: top.x, y: top.y + trunkH * 0.24, z: top.z };
    tips.push(peak);
    pushCluster3D({ x: peak.x, y: peak.y - 3, z: peak.z }, 3, leafScale * 0.8, leafScale * 1.3);
  } else if (form === "palm") {
    // Slender curved trunk with 360° radiating arched palm fronds (Phi)
    const fronds = detail === "full" ? 8 : 6;
    for (let i = 0; i < fronds; i++) {
      const az = (i / fronds) * Math.PI * 2 + (rand() - 0.5) * 0.14;
      const reach = spreadPx * (0.92 + rand() * 0.26);
      const lift = trunkH * (0.28 + rand() * 0.1);
      const droop = trunkH * (0.14 + rand() * 0.12);
      const end: Vec3 = {
        x: top.x + Math.cos(az) * reach,
        y: top.y + lift - droop,
        z: top.z + Math.sin(az) * reach,
      };
      const ctrl: Vec3 = {
        x: top.x + Math.cos(az) * reach * 0.56,
        y: top.y + lift * 1.38,
        z: top.z + Math.sin(az) * reach * 0.56,
      };
      branches.push({
        start: top,
        ctrl,
        end,
        width: Math.max(0.85, 1.5 * scale),
        opacity: 0.88,
      });
      tips.push(end);
      perimeterAnchors.push({ angle: az, pos: end });
      for (const s of [0.42, 0.72, 0.96]) {
        const fx = (1 - s) * (1 - s) * top.x + 2 * (1 - s) * s * ctrl.x + s * s * end.x;
        const fy = (1 - s) * (1 - s) * top.y + 2 * (1 - s) * s * ctrl.y + s * s * end.y;
        const fz = (1 - s) * (1 - s) * top.z + 2 * (1 - s) * s * ctrl.z + s * s * end.z;
        tufts.push({
          pos: { x: fx, y: fy, z: fz },
          rx: leafScale * (1.24 - s * 0.2),
          ry: leafScale * 0.44,
          rot: Math.cos(az) * (20 + s * 24),
          kind: "frond",
          shade: 0.5 + s * 0.45,
        });
      }
    }
  } else {
    // Oak — stout gnarled trunk & broad 360° billowing dome (GPT-OSS)
    const boughs = detail === "full" ? 7 : 5;
    for (let i = 0; i < boughs; i++) {
      const az = (i / boughs) * Math.PI * 2 + (rand() - 0.5) * 0.2;
      const r = spreadPx * (0.94 + rand() * 0.16);
      const elbow: Vec3 = {
        x: fork.x + Math.cos(az) * r * 0.52,
        y: fork.y + trunkH * (0.22 + rand() * 0.08),
        z: fork.z + Math.sin(az) * r * 0.52,
      };
      const end: Vec3 = {
        x: fork.x + Math.cos(az) * r,
        y: top.y + trunkH * (0.14 + rand() * 0.18),
        z: fork.z + Math.sin(az) * r,
      };
      branches.push({
        start: fork,
        ctrl: elbow,
        end,
        width: Math.max(1.15, 2.5 * scale),
        opacity: 0.92,
      });
      tips.push(end);
      perimeterAnchors.push({ angle: az, pos: { x: end.x, y: end.y - 3, z: end.z } });
      pushCluster3D(end, detail === "full" ? 4 : 3, leafScale * 1.28, leafScale * 0.98);
    }
    pushCluster3D({ x: fork.x, y: top.y + trunkH * 0.34, z: fork.z }, detail === "full" ? 5 : 4, leafScale * 1.32, leafScale * 1.02);
  }

  // Canopy envelope in local coordinates (y upward)
  let maxR = spreadPx * 0.85;
  let minY = fork.y;
  let maxY = top.y + 12;
  for (const tf of tufts) {
    const r = Math.hypot(tf.pos.x, tf.pos.z) + tf.rx;
    if (r > maxR) maxR = r;
    if (tf.pos.y - tf.ry < minY) minY = tf.pos.y - tf.ry;
    if (tf.pos.y + tf.ry > maxY) maxY = tf.pos.y + tf.ry;
  }
  const canopyEnvelope = {
    cy: (minY + maxY) / 2,
    rx: Math.max(12, maxR * 0.94),
    ry: Math.max(8, (maxY - minY) / 2),
  };

  // Signature Pandora sweeping cyan catenary silk hammock arcs linking perimeter boughs in 3D
  const silks: SilkArc3D[] = [];
  const sortedPerim = [...perimeterAnchors].sort((a, b) => a.angle - b.angle);
  if (sortedPerim.length >= 3) {
    const stride = sortedPerim.length >= 6 ? 2 : 1;
    const count = Math.min(detail === "full" ? 6 : 4, sortedPerim.length);
    for (let i = 0; i < count; i++) {
      const a = sortedPerim[i].pos;
      const b = sortedPerim[(i + stride) % sortedPerim.length].pos;
      silks.push({
        a,
        b,
        sag: (detail === "full" ? 13 : 7.5) * scale + (i % 3) * (detail === "full" ? 3.5 : 2) * scale,
        opacity: (0.2 + seedNorm * 0.32) * (0.75 + (i % 2) * 0.25),
      });
    }
  }

  // Hanging glowing Tree-of-Souls tendrils dropping from 3D tips
  const tendrils: Tendril3D[] = [];
  const tendrilStep = Math.max(1, Math.floor(tips.length / (detail === "full" ? 7 : 4)));
  for (let i = 0; i < tips.length; i += tendrilStep) {
    const tip = tips[i];
    const extra = form === "willow" ? 1.55 : 1;
    const len = ((detail === "full" ? 12 : 7) + rand() * (detail === "full" ? 17 : 8)) * scale * extra;
    tendrils.push({
      top: { x: tip.x, y: tip.y - 1, z: tip.z },
      len,
      color: i % 2 === 0 ? pigmentHex : "#ff7ae8",
      opacity: 0.32 + seedNorm * 0.45,
    });
  }

  // Role-colored glowing lineage blossoms on 3D branch tips
  const blossoms: Blossom3D[] = [];
  for (let i = 0; i < blossomCount; i++) {
    const tip = tips[i % Math.max(1, tips.length)] ?? { x: 0, y: canopyEnvelope.cy, z: 0 };
    const frac = i / Math.max(1, blossomCount);
    const color =
      frac < baseShare ? "#39ff88" : frac < baseShare + derivShare ? "#4dd8ff" : "#ff7ae8";
    blossoms.push({
      pos: {
        x: tip.x + (rand() - 0.5) * leafScale * 1.1,
        y: tip.y + (rand() - 0.5) * leafScale * 0.9,
        z: tip.z + (rand() - 0.5) * leafScale * 1.1,
      },
      r: (detail === "full" ? 1.7 : 1.4) + rand() * 0.6,
      color,
    });
  }

  // Root flora (glowing Pandora mushrooms at night / wildflowers in Sunlit) orbiting the base
  const flare = baseHalfW * 1.65;
  const flora: RootFlora3D[] =
    detail === "full"
      ? [
          { pos: { x: -flare * 1.25, y: 0.5, z: flare * 0.55 }, r: 2.0 * scale },
          { pos: { x: flare * 1.32, y: 0.5, z: -flare * 0.35 }, r: 1.65 * scale },
          { pos: { x: flare * 0.3, y: 0.3, z: flare * 1.2 }, r: 1.4 * scale },
        ]
      : [
          { pos: { x: -flare * 1.28, y: 0.4, z: flare * 0.5 }, r: 1.85 },
          { pos: { x: flare * 1.35, y: 0.3, z: -flare * 0.4 }, r: 1.5 },
        ];

  return {
    trunkH,
    baseHalfW,
    topHalfW,
    lean,
    forkRatio,
    branches,
    tufts,
    silks,
    tendrils,
    blossoms,
    flora,
    canopyEnvelope,
  };
}

/** Projects a 3D tree at arbitrary `yaw` into depth-sorted back/front SVG layers. */
function PandoraTreeDrawing3D({
  model,
  spec,
  baseX,
  groundY,
  glowOpacity,
  isActive,
  detail,
  gradPrefix,
  mode,
  yaw,
  holidayPhase = "none",
}: {
  model: TreeModel3D;
  spec: FamilyBotanicalSpec;
  baseX: number;
  groundY: number;
  glowOpacity: number;
  isActive: boolean;
  detail: "full" | "mini";
  gradPrefix: string;
  mode: CanopyMode;
  yaw: number;
  holidayPhase?: HolidayPhase;
}) {
  const sunlit = mode === "sunlit";
  const pigmentHex = sunlit ? spec.daylightHex : spec.pigmentHex;
  const shadowHex = sunlit ? spec.daylightShadowHex : "#0a2826";
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);

  // Mild 3/4 perspective tilt so orbiting branches visibly trace an elliptical 3D arc
  const tiltY = 0.14;
  const proj = (v: Vec3) => {
    const rx = v.x * cosY + v.z * sinY;
    const rz = -v.x * sinY + v.z * cosY;
    const persp = 1 + rz * 0.0026;
    return {
      sx: baseX + rx * persp,
      sy: groundY - v.y + rz * tiltY,
      z: rz,
      persp,
    };
  };

  // Rotated trunk geometry
  const topProj = proj({ x: model.lean.x, y: model.trunkH, z: model.lean.z });
  const midProj = proj({ x: model.lean.x * 0.45, y: model.trunkH * 0.48, z: model.lean.z * 0.45 });
  const forkProj = proj({
    x: model.lean.x * model.forkRatio,
    y: model.trunkH * model.forkRatio,
    z: model.lean.z * model.forkRatio,
  });

  const flare = model.baseHalfW * 1.65;
  const trunkPath = [
    `M ${(baseX - flare).toFixed(1)} ${groundY.toFixed(1)}`,
    `Q ${(baseX - model.baseHalfW * 0.95).toFixed(1)} ${(groundY - model.trunkH * 0.14).toFixed(1)}, ${(midProj.sx - model.baseHalfW * 0.68).toFixed(1)} ${midProj.sy.toFixed(1)}`,
    `Q ${(topProj.sx - model.topHalfW * 1.1).toFixed(1)} ${(topProj.sy + model.trunkH * 0.18).toFixed(1)}, ${(topProj.sx - model.topHalfW).toFixed(1)} ${topProj.sy.toFixed(1)}`,
    `L ${(topProj.sx + model.topHalfW).toFixed(1)} ${topProj.sy.toFixed(1)}`,
    `Q ${(topProj.sx + model.topHalfW * 1.1).toFixed(1)} ${(topProj.sy + model.trunkH * 0.18).toFixed(1)}, ${(midProj.sx + model.baseHalfW * 0.68).toFixed(1)} ${midProj.sy.toFixed(1)}`,
    `Q ${(baseX + model.baseHalfW * 0.95).toFixed(1)} ${(groundY - model.trunkH * 0.14).toFixed(1)}, ${(baseX + flare).toFixed(1)} ${groundY.toFixed(1)}`,
    "Z",
  ].join(" ");
  const trunkHighlight = `M ${(baseX - model.baseHalfW * 0.35).toFixed(1)} ${(groundY - 2).toFixed(1)} Q ${(midProj.sx - model.baseHalfW * 0.25).toFixed(1)} ${midProj.sy.toFixed(1)}, ${(topProj.sx - model.topHalfW * 0.2).toFixed(1)} ${(topProj.sy + 3).toFixed(1)}`;

  // Depth-split branches & tufts into back (behind trunk) and front (in front of trunk)
  const backBranches: { d: string; width: number; opacity: number }[] = [];
  const frontBranches: { d: string; width: number; opacity: number }[] = [];
  for (const br of model.branches) {
    const s = proj(br.start);
    const c = proj(br.ctrl);
    const e = proj(br.end);
    const item = {
      d: `M ${s.sx.toFixed(1)} ${s.sy.toFixed(1)} Q ${c.sx.toFixed(1)} ${c.sy.toFixed(1)}, ${e.sx.toFixed(1)} ${e.sy.toFixed(1)}`,
      width: br.width * e.persp,
      opacity: br.opacity * (e.z < 0 ? 0.78 : 1),
    };
    if (e.z < 0) backBranches.push(item);
    else frontBranches.push(item);
  }

  const projectedTufts = model.tufts
    .map((tf) => {
      const p = proj(tf.pos);
      return {
        ...tf,
        sx: p.sx,
        sy: p.sy,
        z: p.z,
        rxP: tf.rx * p.persp,
        ryP: tf.ry * p.persp,
        depthFade: p.z < 0 ? 0.78 : 1.0,
      };
    })
    .sort((a, b) => a.z - b.z);

  const backTufts = projectedTufts.filter((t) => t.z < 0);
  const frontTufts = projectedTufts.filter((t) => t.z >= 0);

  const projectedBlossoms = model.blossoms
    .map((bl) => {
      const p = proj(bl.pos);
      return { ...bl, sx: p.sx, sy: p.sy, z: p.z, rP: bl.r * p.persp };
    })
    .sort((a, b) => a.z - b.z);

  const projectedFlora = model.flora
    .map((fl) => {
      const p = proj(fl.pos);
      return { ...fl, sx: p.sx, sy: p.sy, z: p.z, rP: fl.r * p.persp };
    })
    .sort((a, b) => a.z - b.z);

  const auraRx = model.canopyEnvelope.rx * (detail === "full" ? 0.92 : 0.86);
  const orbR = detail === "full" ? (isActive ? 5.0 : 3.7) : 3.4;
  const auraGradId = `${gradPrefix}-aura-${spec.form}`;
  const floorGradId = `${gradPrefix}-floor-${spec.form}`;

  const renderTuft = (tf: (typeof projectedTufts)[number], key: string) => {
    const w = tf.rxP;
    const h = tf.ryP;
    const leafPath =
      tf.kind === "curtain"
        ? `M 0 ${(-h * 0.9).toFixed(1)} Q ${(w * 1.1).toFixed(1)} 0, 0 ${(h * 1.15).toFixed(1)} Q ${(-w * 1.1).toFixed(1)} 0, 0 ${(-h * 0.9).toFixed(1)} Z`
        : `M ${(-w * 1.15).toFixed(1)} 0 Q 0 ${(-h * 1.25).toFixed(1)}, ${(w * 1.15).toFixed(1)} 0 Q 0 ${(h * 1.1).toFixed(1)}, ${(-w * 1.15).toFixed(1)} 0 Z`;
    return (
      <g
        key={key}
        transform={`translate(${tf.sx.toFixed(1)} ${tf.sy.toFixed(1)}) rotate(${tf.rot.toFixed(1)})`}
      >
        <path
          d={leafPath}
          transform="translate(0 1.1)"
          fill={shadowHex}
          fillOpacity={(sunlit ? 0.72 : 0.86) * tf.depthFade}
        />
        <path
          d={leafPath}
          fill={pigmentHex}
          fillOpacity={
            (sunlit
              ? 0.62 + tf.shade * (isActive ? 0.36 : 0.3)
              : 0.26 + tf.shade * (isActive ? 0.48 : 0.36)) * tf.depthFade
          }
          stroke={sunlit ? "#f6ffe8" : pigmentHex}
          strokeWidth={sunlit ? (isActive ? 0.5 : 0.3) : isActive ? 0.65 : 0.4}
          strokeOpacity={(sunlit ? 0.28 + tf.shade * 0.25 : 0.48 + tf.shade * 0.38) * tf.depthFade}
        />
      </g>
    );
  };

  return (
    <g>
      {/* Ground effect: soft meadow shadow in Sunlit vs glowing bioluminescent rings in Pandora */}
      {sunlit ? (
        <ellipse
          cx={baseX + 3}
          cy={groundY + 1.5}
          rx={auraRx * 1.05}
          ry={detail === "full" ? 7.5 : 4.5}
          fill="#243a1f"
          fillOpacity={isActive ? 0.42 : 0.28}
        />
      ) : (
        <>
          <ellipse
            cx={baseX}
            cy={groundY + 1}
            rx={auraRx * 1.45}
            ry={detail === "full" ? 11.5 : 7}
            fill={`url(#${floorGradId})`}
            opacity={0.55 + glowOpacity * 0.45}
          />
          <ellipse
            cx={baseX}
            cy={groundY + 1}
            rx={auraRx * 0.86}
            ry={detail === "full" ? 6.6 : 4.2}
            fill="none"
            stroke="#4dd8ff"
            strokeWidth={isActive ? 1.1 : 0.7}
            strokeOpacity={0.22 + glowOpacity * 0.28}
          />
        </>
      )}

      {/* Canopy atmospheric bloom */}
      {(!sunlit || isActive) && (
        <ellipse
          cx={baseX + (topProj.sx - baseX) * 0.6}
          cy={groundY - model.canopyEnvelope.cy}
          rx={model.canopyEnvelope.rx * 1.5}
          ry={model.canopyEnvelope.ry * 1.5}
          fill={`url(#${auraGradId})`}
          opacity={sunlit ? 0.35 : isActive ? 0.95 : 0.42 + glowOpacity * 0.45}
        />
      )}

      {/* Back-side tendrils (Pandora Night) */}
      {!sunlit &&
        model.tendrils.map((td, idx) => {
          const p = proj(td.top);
          if (p.z >= 0) return null;
          return (
            <line
              key={`tb-${idx}`}
              x1={p.sx}
              y1={p.sy}
              x2={p.sx}
              y2={Math.min(groundY - 4, p.sy + td.len * p.persp)}
              stroke={td.color}
              strokeWidth={isActive ? 0.9 : 0.65}
              strokeOpacity={td.opacity * 0.65}
            />
          );
        })}

      {/* Back-side branches & foliage (behind trunk) */}
      {backBranches.map((br, idx) => (
        <path
          key={`bb-${idx}`}
          d={br.d}
          fill="none"
          stroke={sunlit ? "#5a3e28" : "#64442b"}
          strokeWidth={br.width}
          strokeOpacity={br.opacity}
          strokeLinecap="round"
        />
      ))}
      {backTufts.map((tf, idx) => renderTuft(tf, `lb-${idx}`))}

      {/* Back-side root flora */}
      {projectedFlora
        .filter((m) => m.z < 0)
        .map((m, idx) =>
          sunlit ? (
            <circle key={`mb-${idx}`} cx={m.sx} cy={m.sy - 0.5} r={m.rP * 0.65} fill="#fef08a" fillOpacity={0.8} />
          ) : (
            <g key={`mb-${idx}`} opacity={0.78}>
              <ellipse cx={m.sx} cy={m.sy + 0.5} rx={m.rP * 2.1} ry={m.rP * 0.9} fill="#41fff2" fillOpacity={0.2} />
              <path
                d={`M ${(m.sx - m.rP).toFixed(1)} ${m.sy.toFixed(1)} Q ${m.sx.toFixed(1)} ${(m.sy - m.rP * 1.4).toFixed(1)}, ${(m.sx + m.rP).toFixed(1)} ${m.sy.toFixed(1)} Z`}
                fill="#9cfef5"
              />
            </g>
          ),
        )}

      {/* Tapered wooden trunk + flared roots */}
      <path
        d={trunkPath}
        fill={sunlit ? "#6d4c33" : "#6e4a2d"}
        stroke={sunlit ? "#422b1a" : "#3c2614"}
        strokeWidth="0.6"
      />
      <path
        d={trunkHighlight}
        fill="none"
        stroke={sunlit ? "#9e7452" : "#9f7048"}
        strokeWidth={detail === "full" ? 1.15 : 0.85}
        strokeOpacity={sunlit ? "0.7" : "0.6"}
        strokeLinecap="round"
      />

      {/* Front-side branches */}
      {frontBranches.map((br, idx) => (
        <path
          key={`bf-${idx}`}
          d={br.d}
          fill="none"
          stroke={sunlit ? "#6c4b31" : "#7b5435"}
          strokeWidth={br.width}
          strokeOpacity={br.opacity}
          strokeLinecap="round"
        />
      ))}

      {/* Signature Pandora sweeping cyan catenary silk hammock arcs orbiting in 3D */}
      {!sunlit &&
        model.silks.map((sk, idx) => {
          const pa = proj(sk.a);
          const pb = proj(sk.b);
          const midX = (pa.sx + pb.sx) / 2;
          const midY = Math.min(groundY - 5, Math.max(pa.sy, pb.sy) + sk.sag);
          return (
            <path
              key={`s-${idx}`}
              d={`M ${pa.sx.toFixed(1)} ${pa.sy.toFixed(1)} Q ${midX.toFixed(1)} ${midY.toFixed(1)}, ${pb.sx.toFixed(1)} ${pb.sy.toFixed(1)}`}
              fill="none"
              stroke="#5ef5e8"
              strokeWidth={isActive ? 0.85 : 0.62}
              strokeOpacity={sk.opacity}
            />
          );
        })}

      {/* Front-side tendrils (Pandora Night) */}
      {!sunlit &&
        model.tendrils.map((td, idx) => {
          const p = proj(td.top);
          if (p.z < 0) return null;
          return (
            <line
              key={`tf-${idx}`}
              x1={p.sx}
              y1={p.sy}
              x2={p.sx}
              y2={Math.min(groundY - 4, p.sy + td.len * p.persp)}
              stroke={td.color}
              strokeWidth={isActive ? 1.05 : 0.78}
              strokeOpacity={td.opacity}
            />
          );
        })}

      {/* Front-side foliage (sweeps cleanly in front of trunk!) */}
      {frontTufts.map((tf, idx) => renderTuft(tf, `lf-${idx}`))}

      {/* Crown fork jewel: sunlit dew crystal vs Pandora glowing spirit orb */}
      {sunlit ? (
        <>
          <circle cx={forkProj.sx} cy={forkProj.sy} r={orbR * 1.15} fill="#ffffff" fillOpacity={0.35} />
          <circle cx={forkProj.sx} cy={forkProj.sy} r={orbR * 0.62} fill="#fef9c3" stroke="#166534" strokeWidth="0.5" />
        </>
      ) : (
        <>
          <circle
            cx={forkProj.sx}
            cy={forkProj.sy}
            r={orbR * 2.1}
            fill={pigmentHex}
            fillOpacity={isActive ? 0.45 : 0.24 + glowOpacity * 0.16}
          />
          <circle
            cx={forkProj.sx}
            cy={forkProj.sy}
            r={orbR * 0.9}
            fill="#ecfffb"
            fillOpacity={0.88}
          />
        </>
      )}

      {/* Seasonal starlight topper on evergreen Cedar spires (Dec 24 – Jan 3) */}
      {holidayPhase !== "none" && spec.form === "cedar" && (() => {
        const starY = topProj.sy - (detail === "full" ? 11 : 6.5);
        const sx = topProj.sx;
        const rOuter = detail === "full" ? (isActive ? 7.8 : 6.2) : 4.2;
        const rInner = rOuter * 0.28;
        return (
          <g className="nf-holiday-star">
            <circle cx={sx} cy={starY} r={rOuter * 1.9} fill="#ffe08a" fillOpacity={sunlit ? 0.25 : 0.34} />
            <path
              d={`M ${sx} ${starY - rOuter} L ${sx + rInner} ${starY - rInner} L ${sx + rOuter} ${starY} L ${sx + rInner} ${starY + rInner} L ${sx} ${starY + rOuter} L ${sx - rInner} ${starY + rInner} L ${sx - rOuter} ${starY} L ${sx - rInner} ${starY - rInner} Z`}
              fill="#fff7d6"
              stroke="#fbbf24"
              strokeWidth="0.6"
            />
          </g>
        );
      })()}

      {/* Role-colored lineage blossoms orbiting across 3D branch tips */}
      {projectedBlossoms.map((bl, idx) => {
        const isFairy = holidayPhase !== "none" && idx % 3 === 0;
        const color = isFairy ? "#ffe08a" : bl.color;
        return (
          <g key={`bl-${idx}`} opacity={bl.z < 0 ? 0.68 : 1}>
            {(!sunlit || isFairy) && (
              <circle cx={bl.sx} cy={bl.sy} r={bl.rP * (isFairy ? 2.3 : 1.9)} fill={color} fillOpacity={isFairy ? 0.36 : 0.28} />
            )}
            <circle
              cx={bl.sx}
              cy={bl.sy}
              r={sunlit ? bl.rP * 0.92 : bl.rP}
              fill={color}
              stroke={sunlit ? "#ffffff" : "none"}
              strokeWidth={sunlit ? "0.45" : "0"}
              fillOpacity={sunlit ? 0.95 : 0.92}
            />
            <circle cx={bl.sx} cy={bl.sy} r={bl.rP * 0.4} fill="#ffffff" fillOpacity={0.85} />
          </g>
        );
      })}

      {/* Front-side root flora orbiting trunk roots */}
      {projectedFlora
        .filter((m) => m.z >= 0)
        .map((m, idx) =>
          sunlit ? (
            <g key={`mf-${idx}`}>
              <circle cx={m.sx} cy={m.sy - 0.5} r={m.rP * 0.72} fill={idx % 2 === 0 ? "#fef08a" : "#fbcfe8"} fillOpacity={0.94} />
              <circle cx={m.sx} cy={m.sy - 0.5} r={m.rP * 0.28} fill="#ffffff" />
            </g>
          ) : (
            <g key={`mf-${idx}`}>
              <ellipse cx={m.sx} cy={m.sy + 0.6} rx={m.rP * 2.4} ry={m.rP * 1.0} fill="#41fff2" fillOpacity={0.26} />
              <path
                d={`M ${(m.sx - m.rP).toFixed(1)} ${m.sy.toFixed(1)} Q ${m.sx.toFixed(1)} ${(m.sy - m.rP * 1.45).toFixed(1)}, ${(m.sx + m.rP).toFixed(1)} ${m.sy.toFixed(1)} Z`}
                fill="#9cfef5"
                fillOpacity={0.94}
              />
            </g>
          ),
        )}
    </g>
  );
}

/** Single interactive tree slot inside the 16-family skyline with independent 3D hover spin. */
function AtlasTreeSlot({
  item,
  spec,
  x,
  groundY,
  seedNorm,
  model,
  isActive,
  isDimmed,
  mode,
  sunlit,
  holidayPhase,
  onHover,
  onLeave,
}: {
  item: FamilyTelemetry;
  spec: FamilyBotanicalSpec;
  x: number;
  groundY: number;
  seedNorm: number;
  model: TreeModel3D;
  isActive: boolean;
  isDimmed: boolean;
  mode: CanopyMode;
  sunlit: boolean;
  holidayPhase: HolidayPhase;
  onHover: () => void;
  onLeave: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const yaw = useTurntableYaw(hovered, 1.05);
  const glowOpacity = 0.25 + seedNorm * 0.75;

  return (
    <Link
      to={`/families/${encodeURIComponent(item.family.id)}`}
      aria-label={`${item.family.name} (${spec.speciesLabel}, ${item.count} archives)`}
      onMouseEnter={() => {
        setHovered(true);
        onHover();
      }}
      onMouseLeave={() => {
        setHovered(false);
        onLeave();
      }}
      onFocus={() => {
        setHovered(true);
        onHover();
      }}
      onBlur={() => {
        setHovered(false);
        onLeave();
      }}
      className="cursor-pointer focus:outline-none focus-visible:outline-2 focus-visible:outline-primary"
    >
      <g opacity={isDimmed ? 0.56 : 1}>
        <PandoraTreeDrawing3D
          model={model}
          spec={spec}
          baseX={x}
          groundY={groundY}
          glowOpacity={glowOpacity}
          isActive={isActive}
          detail="full"
          gradPrefix="atlas"
          mode={mode}
          yaw={yaw}
          holidayPhase={holidayPhase}
        />

        {/* Family label below ground */}
        <text
          x={x}
          y={groundY + 21}
          textAnchor="middle"
          fill={
            sunlit
              ? isActive
                ? "#ffffff"
                : "#edf7ea"
              : isActive
                ? spec.pigmentHex
                : "#cbd5e1"
          }
          fontSize={isActive ? "10.5" : "9.5"}
          fontFamily="var(--font-mono)"
          fontWeight={isActive ? "700" : "500"}
        >
          {item.family.name}
        </text>
        <text
          x={x}
          y={groundY + 33}
          textAnchor="middle"
          fill={sunlit ? "#cbe0c6" : "#64748b"}
          fontSize="8.2"
          fontFamily="var(--font-mono)"
        >
          {item.count}
        </text>
      </g>
    </Link>
  );
}

/**
 * Interactive botanical canopy panoramic showcase across all 16 families.
 * Automatically renders Sunlit Forest in Light Mode and Pandora Night in Dark
 * Mode (with a quick 1-click toggle right in the header). Hovering any tree
 * smoothly rotates it in true 3D around its trunk axis.
 */
export function PandoraCanopyAtlas({
  families,
  modeOverride,
  onToggleMode,
}: {
  families: readonly FamilyTelemetry[];
  modeOverride?: CanopyMode | null;
  onToggleMode?: (next: CanopyMode) => void;
}) {
  const t = useT();
  const { resolved: siteTheme } = useTheme();
  const [internalMode, setInternalMode] = useState<CanopyMode | null>(null);
  const calendarHoliday = useMemo(() => resolveHolidayPhase(), []);
  const [holidayOn, setHolidayOn] = useState<boolean>(() => readHolidayEnabled());
  const holidayPhase: HolidayPhase = holidayOn ? calendarHoliday : "none";
  const toggleHoliday = () => {
    const next = !holidayOn;
    setHolidayOn(next);
    writeHolidayEnabled(next);
  };
  const mode: CanopyMode =
    modeOverride ?? internalMode ?? (siteTheme === "light" ? "sunlit" : "pandora");
  const sunlit = mode === "sunlit";
  const handleToggle = () => {
    const next: CanopyMode = sunlit ? "pandora" : "sunlit";
    if (onToggleMode) onToggleMode(next);
    else setInternalMode(next);
  };
  const [activeId, setActiveId] = useState<FamilyId | null>(null);

  // Arrange tallest canopies gently toward center for a natural forest skyline
  const skyline = useMemo(() => {
    const bySize = [...families].sort(
      (a, b) => b.count - a.count || b.seeders - a.seeders,
    );
    const slots: FamilyTelemetry[] = new Array(bySize.length);
    let left = Math.floor((bySize.length - 1) / 2);
    let right = left + 1;
    bySize.forEach((item, idx) => {
      if (idx % 2 === 0 && left >= 0) {
        slots[left--] = item;
      } else if (right < bySize.length) {
        slots[right++] = item;
      } else if (left >= 0) {
        slots[left--] = item;
      }
    });
    return slots.filter(Boolean);
  }, [families]);

  const maxCount = useMemo(
    () => Math.max(1, ...families.map((f) => f.count)),
    [families],
  );
  const maxSeeders = useMemo(
    () => Math.max(1, ...families.map((f) => f.seeders)),
    [families],
  );

  const activeItem = useMemo(
    () =>
      (activeId ? families.find((f) => f.family.id === activeId) : null) ??
      [...families].sort((a, b) => b.count - a.count)[0] ??
      null,
    [activeId, families],
  );
  const activeSpec = useMemo(
    () => (activeItem ? getFamilyBotanicalSpec(activeItem.family.forestQuery) : null),
    [activeItem],
  );

  const stars = useMemo(() => {
    const out: { x: number; y: number; r: number; o: number; fill: string }[] = [];
    for (let i = 0; i < 84; i++) {
      const h = hash32(`pandora-star-${i}`);
      const isNebula = h % 19 === 0;
      out.push({
        x: (h % 1240) + 10,
        y: ((h >>> 10) % 150) + 6,
        r: isNebula ? 2.1 : ((h >>> 20) % 10) > 7 ? 1.35 : 0.85,
        o: isNebula ? 0.72 : 0.25 + ((h >>> 24) % 10) / 15,
        fill: isNebula ? (h & 1 ? "#e879f9" : "#41fff2") : "#f8fafc",
      });
    }
    return out;
  }, []);

  // Deterministic lightweight winter snowflakes (CSS-animated, zero JS loop)
  const snowflakes = useMemo(() => {
    const out: { x: number; y: number; r: number; dur: number; delay: number; o: number }[] = [];
    for (let i = 0; i < 62; i++) {
      const h = hash32(`nf-snow-${i}`);
      out.push({
        x: (h % 1240) + 10,
        y: (h >>> 8) % 240,
        r: 1.0 + ((h >>> 16) % 14) / 10,
        dur: 7.5 + ((h >>> 20) % 70) / 10,
        delay: -(((h >>> 24) % 90) / 10),
        o: 0.35 + ((h >>> 4) % 55) / 100,
      });
    }
    return out;
  }, []);

  // Subtle bioluminescent sky bursts for New Year phase (Dec 31 – Jan 3 or ?holiday=newyear)
  const nyBursts = useMemo(
    () => [
      { cx: 245, cy: 62, color: "#41fff2", delay: 0 },
      { cx: 635, cy: 48, color: "#ffe08a", delay: 1.4 },
      { cx: 995, cy: 58, color: "#ff80ee", delay: 2.8 },
    ],
    [],
  );

  const groundY = 232;

  // Precompute 3D botanical tree models once per telemetry update
  const trees = useMemo(() => {
    return skyline.map((item, idx) => {
      const x = 48 + idx * ((1260 - 96) / Math.max(1, skyline.length - 1));
      const sizeNorm = Math.log1p(item.count) / Math.log1p(maxCount);
      const seedNorm = Math.log1p(item.seeders) / Math.log1p(maxSeeders);
      const spec = getFamilyBotanicalSpec(item.family.forestQuery);
      const totalRoles = Math.max(1, item.baseCount + item.derivCount + item.quantCount);
      const scale = 0.86 + sizeNorm * 0.56;
      const model = buildBotanicalTree3D({
        id: item.family.forestQuery,
        form: spec.form,
        pigmentHex: spec.pigmentHex,
        scale,
        seedNorm,
        baseShare: item.baseCount / totalRoles,
        derivShare: item.derivCount / totalRoles,
        blossomCount: Math.min(12, Math.max(4, Math.round(4 + sizeNorm * 8))),
        detail: "full",
      });
      return { item, spec, x, seedNorm, model };
    });
  }, [skyline, maxCount, maxSeeders]);

  const speciesGradients = useMemo(() => {
    const forms: TreeSpecies[] = ["cedar", "acacia", "willow", "cherry", "poplar", "palm", "oak"];
    return forms.map((form) => {
      const treatment = canopyTreatment(form, "pandora-night");
      return {
        form,
        hex: sunlit ? SUNLIT_SPECIES_PALETTE[form].leaf : treatment ? hexFromInt(treatment[0]) : "#41fff2",
      };
    });
  }, [sunlit]);

  const forestHref = sunlit ? "/discover/3d?mode=day" : "/discover/3d?mode=night";
  const activeColor = activeSpec ? (sunlit ? activeSpec.daylightShadowHex : activeSpec.pigmentHex) : "#41fff2";

  return (
    <section
      aria-label={t("browse.families.canopyTitle")}
      className={
        sunlit
          ? "rounded-lg border border-edge-strong bg-[#f4f8f4] overflow-hidden shadow-sm"
          : "rounded-lg border border-primary/30 bg-[#030612] overflow-hidden shadow-[0_0_40px_rgba(65,255,242,0.06)]"
      }
    >
      {/* Top canopy bar */}
      <div
        className={`px-4 sm:px-5 py-3 border-b flex items-center justify-between gap-3 flex-wrap ${
          sunlit ? "border-edge bg-[#edf4ee]" : "border-white/10"
        }`}
      >
        <div className="space-y-0.5 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            {sunlit ? (
              <Sun className="w-3.5 h-3.5 text-amber-600 shrink-0" aria-hidden="true" />
            ) : (
              <Sparkles className="w-3.5 h-3.5 text-primary shrink-0" aria-hidden="true" />
            )}
            <h2 className={`font-display text-sm sm:text-base font-bold ${sunlit ? "text-ink" : "text-white"}`}>
              {t("browse.families.canopyTitle")}
            </h2>
            <button
              type="button"
              onClick={handleToggle}
              className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider transition-colors cursor-pointer ${
                sunlit
                  ? "border-emerald-700/35 bg-emerald-600/10 text-emerald-800 hover:bg-emerald-600/20"
                  : "border-cyan-400/40 bg-cyan-400/10 text-cyan-300 hover:bg-cyan-400/20"
              }`}
              title={sunlit ? "Switch to Pandora Night" : "Switch to Sunlit Forest"}
            >
              {sunlit ? <Sun className="w-2.5 h-2.5" aria-hidden="true" /> : <Moon className="w-2.5 h-2.5" aria-hidden="true" />}
              <span>{sunlit ? "Sunlit Forest" : "Pandora Night"}</span>
            </button>
            {calendarHoliday !== "none" && (
              <button
                type="button"
                onClick={toggleHoliday}
                className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider transition-colors cursor-pointer ${
                  holidayOn
                    ? sunlit
                      ? "border-amber-600/40 bg-amber-500/15 text-amber-800 hover:bg-amber-500/25"
                      : "border-amber-300/45 bg-amber-300/10 text-amber-200 hover:bg-amber-300/20"
                    : sunlit
                      ? "border-edge bg-panel text-ink-faint hover:text-ink"
                      : "border-white/15 bg-white/5 text-slate-400 hover:text-slate-200"
                }`}
                title={holidayOn ? "Hide seasonal winter snow" : "Show seasonal winter snow"}
              >
                <Snowflake className="w-2.5 h-2.5" aria-hidden="true" />
                <span>{holidayBadgeLabel(calendarHoliday)}</span>
              </button>
            )}
          </div>
          <p className={`font-mono text-[11px] ${sunlit ? "text-ink-dim" : "text-slate-400"}`}>
            {t("browse.families.canopySubtitle")}
          </p>
        </div>
        <div className="flex items-center gap-3 flex-wrap font-mono text-[11px]">
          <span className={`inline-flex items-center gap-1.5 ${sunlit ? "text-emerald-700" : "text-emerald-300"}`}>
            <span className="w-2 h-2 rounded-full bg-[#34d399]" aria-hidden="true" />
            {t("browse.families.canopyBase")}
          </span>
          <span className={`inline-flex items-center gap-1.5 ${sunlit ? "text-sky-700" : "text-cyan-300"}`}>
            <span className="w-2 h-2 rounded-full bg-[#38bdf8]" aria-hidden="true" />
            {t("browse.families.canopyDeriv")}
          </span>
          <span className={`inline-flex items-center gap-1.5 ${sunlit ? "text-fuchsia-700" : "text-fuchsia-300"}`}>
            <span className="w-2 h-2 rounded-full bg-[#e879f9]" aria-hidden="true" />
            {t("browse.families.canopyQuant")}
          </span>
          <Link
            to={forestHref}
            className={`inline-flex items-center gap-1 rounded border px-2.5 py-1 font-semibold transition-colors ${
              sunlit
                ? "border-primary/50 bg-primary text-on-primary hover:bg-primary-hover"
                : "border-primary/50 bg-primary/15 text-primary hover:bg-primary hover:text-on-primary"
            }`}
          >
            <span>{t("browse.families.canopyWalk")}</span>
          </Link>
        </div>
      </div>

      {/* Panoramic Botanical Forest SVG */}
      <div className="relative w-full overflow-x-auto">
        {holidayPhase !== "none" && (
          <style>{`
            @keyframes nf-snow-fall {
              0% { transform: translate(0px, -24px); opacity: 0; }
              12% { opacity: 1; }
              85% { opacity: 0.9; }
              100% { transform: translate(18px, 245px); opacity: 0; }
            }
            @keyframes nf-star-pulse {
              0%, 100% { opacity: 0.88; }
              50% { opacity: 1; }
            }
            @keyframes nf-ny-burst {
              0% { transform: scale(0.25); opacity: 0; }
              20% { opacity: 0.95; }
              72% { transform: scale(1.18); opacity: 0.55; }
              100% { transform: scale(1.38); opacity: 0; }
            }
            .nf-snowflake { animation: nf-snow-fall linear infinite; }
            .nf-holiday-star { animation: nf-star-pulse 2.8s ease-in-out infinite; }
            .nf-ny-burst { transform-box: fill-box; transform-origin: center; animation: nf-ny-burst 4.4s ease-out infinite; }
            @media (prefers-reduced-motion: reduce) {
              .nf-snowflake, .nf-holiday-star, .nf-ny-burst { animation: none; }
            }
          `}</style>
        )}
        <svg
          viewBox="0 0 1260 274"
          className="w-full min-w-[880px] h-auto block select-none"
          role="group"
          aria-label={t("browse.families.canopyTitle")}
        >
          <defs>
            <linearGradient id="nf-pandora-sky" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={sunlit ? "#5b92ba" : "#030510"} />
              <stop offset="62%" stopColor={sunlit ? "#9fc2cf" : "#050b18"} />
              <stop offset="100%" stopColor={sunlit ? "#d4e5e4" : "#03090d"} />
            </linearGradient>
            <linearGradient id="nf-aurora-ribbon" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#39ff88" stopOpacity="0" />
              <stop offset="28%" stopColor="#41fff2" stopOpacity="0.24" />
              <stop offset="56%" stopColor="#39ff88" stopOpacity="0.2" />
              <stop offset="80%" stopColor="#c084fc" stopOpacity="0.18" />
              <stop offset="100%" stopColor="#41fff2" stopOpacity="0" />
            </linearGradient>
            <linearGradient id="nf-pandora-ground" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={sunlit ? "#5c8049" : "#041013"} />
              <stop offset="100%" stopColor={sunlit ? "#3d5932" : "#020608"} />
            </linearGradient>
            <radialGradient id="nf-day-sun" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#fffbeb" stopOpacity="0.95" />
              <stop offset="35%" stopColor="#fef08a" stopOpacity="0.45" />
              <stop offset="100%" stopColor="#fef08a" stopOpacity="0" />
            </radialGradient>
            {speciesGradients.map(({ form, hex }) => (
              <radialGradient key={`a-${form}`} id={`atlas-aura-${form}`} cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor={hex} stopOpacity="0.32" />
                <stop offset="52%" stopColor={hex} stopOpacity="0.1" />
                <stop offset="100%" stopColor={hex} stopOpacity="0" />
              </radialGradient>
            ))}
            {speciesGradients.map(({ form, hex }) => (
              <radialGradient key={`f-${form}`} id={`atlas-floor-${form}`} cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="#4dd8ff" stopOpacity="0.42" />
                <stop offset="48%" stopColor={hex} stopOpacity="0.16" />
                <stop offset="100%" stopColor={hex} stopOpacity="0" />
              </radialGradient>
            ))}
          </defs>

          <rect width="1260" height="274" fill="url(#nf-pandora-sky)" />

          {sunlit ? (
            <g>
              <circle cx="1075" cy="54" r="68" fill="url(#nf-day-sun)" />
              <circle cx="1075" cy="54" r="15" fill="#fffdf0" fillOpacity="0.9" />
              <ellipse cx="260" cy="56" rx="74" ry="11" fill="#ffffff" fillOpacity="0.28" />
              <ellipse cx="305" cy="50" rx="46" ry="9" fill="#ffffff" fillOpacity="0.22" />
              <ellipse cx="780" cy="42" rx="64" ry="10" fill="#ffffff" fillOpacity="0.24" />
              <path
                d={`M 0 ${groundY - 4} Q 210 ${groundY - 26}, 450 ${groundY - 12} T 920 ${groundY - 18} T 1260 ${groundY - 8} L 1260 ${groundY + 4} L 0 ${groundY + 4} Z`}
                fill="#719668"
                fillOpacity="0.55"
              />
            </g>
          ) : (
            <>
              {holidayPhase !== "none" && (
                <path
                  d="M 40 74 Q 290 26, 580 62 T 1220 44 L 1220 88 Q 920 108, 590 92 T 40 106 Z"
                  fill="url(#nf-aurora-ribbon)"
                  opacity={holidayPhase === "newyear" ? 0.92 : 0.72}
                />
              )}
              {stars.map((s, idx) => (
                <circle key={idx} cx={s.x} cy={s.y} r={s.r} fill={s.fill} opacity={s.o} />
              ))}
              {holidayPhase === "newyear" &&
                nyBursts.map((b, bi) => (
                  <g
                    key={`ny-${bi}`}
                    className="nf-ny-burst"
                    style={{ animationDelay: `${b.delay}s` }}
                  >
                    <circle cx={b.cx} cy={b.cy} r={22} fill={b.color} fillOpacity={0.14} />
                    {Array.from({ length: 12 }).map((_, ri) => {
                      const a = (ri / 12) * Math.PI * 2;
                      const x1 = b.cx + Math.cos(a) * 6;
                      const y1 = b.cy + Math.sin(a) * 6;
                      const x2 = b.cx + Math.cos(a) * 24;
                      const y2 = b.cy + Math.sin(a) * 24;
                      return (
                        <g key={ri}>
                          <line
                            x1={x1}
                            y1={y1}
                            x2={x2}
                            y2={y2}
                            stroke={b.color}
                            strokeWidth="1.05"
                            strokeLinecap="round"
                            strokeOpacity="0.82"
                          />
                          <circle cx={x2} cy={y2} r="1.4" fill="#ffffff" fillOpacity="0.9" />
                        </g>
                      );
                    })}
                  </g>
                ))}
            </>
          )}

          <rect x="0" y={groundY - 4} width="1260" height={274 - (groundY - 4)} fill="url(#nf-pandora-ground)" />

          <line
            x1="0"
            y1={groundY - 4}
            x2="1260"
            y2={groundY - 4}
            stroke={sunlit ? "rgba(255,255,255,0.22)" : "rgba(65,255,242,0.14)"}
            strokeWidth="1"
          />
          {!sunlit && (
            <path
              d={`M 45 ${groundY + 1} Q 340 ${groundY + 14}, 630 ${groundY + 1} T 1215 ${groundY + 1}`}
              fill="none"
              stroke="rgba(65,255,242,0.18)"
              strokeWidth="1"
            />
          )}

          {/* 16 Species-accurate forest trees with independent 3D hover rotation */}
          {trees.map(({ item, spec, x, seedNorm, model }) => {
            const isActive = activeItem?.family.id === item.family.id;
            return (
              <AtlasTreeSlot
                key={item.family.id}
                item={item}
                spec={spec}
                x={x}
                groundY={groundY}
                seedNorm={seedNorm}
                model={model}
                isActive={isActive}
                isDimmed={Boolean(activeId && !isActive)}
                mode={mode}
                sunlit={sunlit}
                holidayPhase={holidayPhase}
                onHover={() => setActiveId(item.family.id)}
                onLeave={() => setActiveId((prev) => (prev === item.family.id ? null : prev))}
              />
            );
          })}

          {/* Gentle winter snowfall foreground layer (Dec 24 – Jan 3) */}
          {holidayPhase !== "none" && (
            <g pointerEvents="none">
              {snowflakes.map((sf, idx) => (
                <circle
                  key={`sf-${idx}`}
                  cx={sf.x}
                  cy={0}
                  r={sf.r}
                  fill={sunlit ? "#ffffff" : idx % 4 === 0 ? "#ffe8a3" : "#e2f8ff"}
                  fillOpacity={sf.o}
                  className="nf-snowflake"
                  style={{
                    animationDuration: `${sf.dur}s`,
                    animationDelay: `${sf.delay}s`,
                  }}
                />
              ))}
            </g>
          )}
        </svg>
      </div>

      {/* Live readout bar for hovered / highlighted family canopy */}
      {activeItem && activeSpec && (
        <div
          className={`px-4 sm:px-5 py-2.5 border-t flex items-center justify-between gap-3 flex-wrap font-mono text-[11px] ${
            sunlit ? "border-edge bg-[#edf4ee]" : "border-white/10 bg-[#050a14]"
          }`}
        >
          <div className="flex items-center gap-2.5 flex-wrap">
            <span
              className="inline-block w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: sunlit ? activeSpec.daylightHex : activeSpec.pigmentHex }}
              aria-hidden="true"
            />
            <span className={`font-bold ${sunlit ? "text-ink" : "text-white"}`}>{activeItem.family.name}</span>
            <span
              className="rounded border px-1.5 py-0.2 text-[10px] uppercase tracking-wider"
              style={{
                borderColor: `${activeColor}55`,
                color: activeColor,
                backgroundColor: `${activeColor}14`,
              }}
            >
              {activeSpec.speciesLabel}
            </span>
            <span className={sunlit ? "text-ink-faint" : "text-slate-400"}>·</span>
            <span className="text-primary font-semibold tabular-nums">
              {activeItem.count.toLocaleString()} models
            </span>
            <span className={sunlit ? "text-ink-faint" : "text-slate-400"}>·</span>
            <span className={`tabular-nums ${sunlit ? "text-ink" : "text-slate-300"}`}>
              {humanSize(activeItem.totalBytes)}
            </span>
            <span className={sunlit ? "text-ink-faint" : "text-slate-400"}>·</span>
            <span className={`tabular-nums ${sunlit ? "text-emerald-700 font-semibold" : "text-emerald-300"}`}>
              {activeItem.seeders.toLocaleString()} seeders
            </span>
            <span className={`hidden md:inline ${sunlit ? "text-ink-dim" : "text-slate-500"}`}>
              ({activeItem.baseCount} base · {activeItem.derivCount} deriv · {activeItem.quantCount} quant)
            </span>
          </div>
          <div className="flex items-center gap-3">
            <span className={`hidden lg:inline text-[10px] ${sunlit ? "text-ink-faint" : "text-slate-500"}`}>
              {t("browse.families.canopyHoverHint")}
            </span>
            <Link
              to={`/families/${encodeURIComponent(activeItem.family.id)}`}
              className="text-primary font-semibold hover:underline"
            >
              {t("browse.families.exploreFamily")}
            </Link>
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * Miniature species-accurate 3D Canopy portrait inside each FamilyCard.
 * Smoothly rotates in 3D when the card or canopy preview is hovered.
 */
export function FamilyCanopyMini({
  item,
  modeOverride,
  spinning = false,
}: {
  item: FamilyTelemetry;
  modeOverride?: CanopyMode | null;
  spinning?: boolean;
}) {
  const { resolved: siteTheme } = useTheme();
  const mode: CanopyMode = modeOverride ?? (siteTheme === "light" ? "sunlit" : "pandora");
  const sunlit = mode === "sunlit";
  const calendarHoliday = useMemo(() => resolveHolidayPhase(), []);
  const [holidayOn, setHolidayOn] = useState<boolean>(() => readHolidayEnabled());
  useEffect(() => {
    const sync = () => setHolidayOn(readHolidayEnabled());
    window.addEventListener("ow:holiday-change", sync);
    return () => window.removeEventListener("ow:holiday-change", sync);
  }, []);
  const holidayPhase: HolidayPhase = holidayOn ? calendarHoliday : "none";
  const [localHover, setLocalHover] = useState(false);
  const yaw = useTurntableYaw(spinning || localHover, 1.15);

  const spec = useMemo(
    () => getFamilyBotanicalSpec(item.family.forestQuery),
    [item.family.forestQuery],
  );
  const seedHash = useMemo(() => hash32(item.family.id), [item.family.id]);
  const seedNorm = Math.min(1, Math.log1p(item.seeders) / 6);
  const totalRoles = Math.max(1, item.baseCount + item.derivCount + item.quantCount);
  const model = useMemo(
    () =>
      buildBotanicalTree3D({
        id: item.family.forestQuery,
        form: spec.form,
        pigmentHex: spec.pigmentHex,
        scale: 1.22,
        seedNorm,
        baseShare: item.baseCount / totalRoles,
        derivShare: item.derivCount / totalRoles,
        blossomCount: Math.min(12, Math.max(5, Math.round(5 + Math.log1p(item.count) * 1.1))),
        detail: "mini",
      }),
    [item.family.forestQuery, spec.form, spec.pigmentHex, seedNorm, item.baseCount, item.derivCount, totalRoles, item.count],
  );
  const miniPrefix = `mini-${item.family.id}`;
  const gradHex = sunlit ? spec.daylightHex : spec.pigmentHex;

  return (
    <svg
      viewBox="0 0 240 76"
      preserveAspectRatio="xMidYMid meet"
      className="w-full h-[76px] block select-none overflow-visible"
      aria-hidden="true"
      onMouseEnter={() => setLocalHover(true)}
      onMouseLeave={() => setLocalHover(false)}
    >
      <defs>
        <linearGradient id={`${miniPrefix}-sky`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={sunlit ? "#6a9ec2" : "#040814"} />
          <stop offset="100%" stopColor={sunlit ? "#cbe0e0" : "#06101c"} />
        </linearGradient>
        <radialGradient id={`${miniPrefix}-aura-${spec.form}`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={gradHex} stopOpacity="0.34" />
          <stop offset="55%" stopColor={gradHex} stopOpacity="0.1" />
          <stop offset="100%" stopColor={gradHex} stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${miniPrefix}-floor-${spec.form}`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#4dd8ff" stopOpacity="0.44" />
          <stop offset="50%" stopColor={gradHex} stopOpacity="0.16" />
          <stop offset="100%" stopColor={gradHex} stopOpacity="0" />
        </radialGradient>
      </defs>

      <rect x="-120" y="0" width="480" height="76" fill={`url(#${miniPrefix}-sky)`} />
      {sunlit && <rect x="-120" y="59" width="480" height="17" fill="#4f703f" />}

      {sunlit ? (
        <g>
          <circle cx="206" cy="14" r="7" fill="#fffbeb" fillOpacity="0.72" />
          <ellipse cx="46" cy="15" rx="20" ry="3.5" fill="#ffffff" fillOpacity="0.35" />
        </g>
      ) : (
        [16, 44, 78, 162, 198, 224].map((sx, i) => (
          <circle
            key={i}
            cx={sx}
            cy={7 + ((seedHash >>> (i * 3)) % 18)}
            r={i === 2 || i === 4 ? 1.1 : 0.75}
            fill={i === 2 ? spec.pigmentHex : "#f8fafc"}
            opacity={0.42}
          />
        ))
      )}

      <line
        x1="-120"
        y1="60"
        x2="360"
        y2="60"
        stroke={sunlit ? "rgba(255,255,255,0.22)" : `${spec.pigmentHex}22`}
        strokeWidth="0.8"
      />

      <PandoraTreeDrawing3D
        model={model}
        spec={spec}
        baseX={120}
        groundY={62}
        glowOpacity={0.35 + seedNorm * 0.65}
        isActive={spinning || localHover}
        detail="mini"
        gradPrefix={miniPrefix}
        mode={mode}
        yaw={yaw}
        holidayPhase={holidayPhase}
      />

      {/* Subtle seasonal snow specks inside card mini-canopy */}
      {holidayPhase !== "none" && (
        <g pointerEvents="none">
          {[28, 66, 102, 144, 182, 212].map((sx, idx) => (
            <circle
              key={`msf-${idx}`}
              cx={sx}
              cy={12 + ((seedHash >>> (idx * 4)) % 36)}
              r={idx % 2 === 0 ? 1.15 : 0.85}
              fill={sunlit ? "#ffffff" : "#e2f8ff"}
              fillOpacity={0.62}
            />
          ))}
        </g>
      )}

      {/* Left: real forest species · Right: live seeders */}
      <text
        x="8"
        y="71"
        fill={sunlit ? "#eef7eb" : spec.pigmentHex}
        fillOpacity={sunlit ? "0.95" : "0.85"}
        fontSize="7.4"
        fontFamily="var(--font-mono)"
        fontWeight="600"
      >
        {spec.speciesLabel.toUpperCase()}
      </text>
      <text
        x="232"
        y="71"
        textAnchor="end"
        fill={sunlit ? "#dcfce7" : "#39ff88"}
        fontSize="7.4"
        fontFamily="var(--font-mono)"
        fontWeight="600"
      >
        {item.seeders > 0 ? `${item.seeders}S` : item.family.schematic.leafTop}
      </text>
    </svg>
  );
}
