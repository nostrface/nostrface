/**
 * Procedural Pandora Night botanical canopy renderer for /families.
 *
 * Uses the exact same `familySpecies()` + `canopyTreatment(..., "pandora-night")`
 * definitions from `../lib/forestSpecies` that power the 3D Model Forest
 * (`/discover/3d`), so every family's silhouette (cedar, acacia, willow,
 * cherry, poplar, palm, oak), branching geometry, and Pandora Night foliage
 * pigment match what users see when walking the 3D forest.
 */
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Sparkles } from "lucide-react";
import { type FamilyId, type FamilyTelemetry } from "../lib/families";
import {
  canopyTreatment,
  familySpecies,
  type TreeSpecies,
} from "../lib/forestSpecies";
import { humanSize } from "../lib/format";
import { useT } from "../lib/i18n";

export interface FamilyBotanicalSpec {
  form: TreeSpecies;
  speciesLabel: string;
  pigmentHex: string;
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

function hexFromInt(n: number): string {
  return `#${n.toString(16).padStart(6, "0")}`;
}

export function getFamilyBotanicalSpec(forestQuery: string): FamilyBotanicalSpec {
  const sp = familySpecies(forestQuery);
  const treatment = canopyTreatment(sp.form, "pandora-night");
  const pigmentHex = treatment ? hexFromInt(treatment[0]) : "#41fff2";
  return {
    form: sp.form,
    speciesLabel: SPECIES_LABELS[sp.form],
    pigmentHex,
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

interface BranchPath {
  d: string;
  width: number;
  opacity: number;
}

interface LeafTuft {
  x: number;
  y: number;
  rx: number;
  ry: number;
  rot: number;
  kind: "leaf" | "frond" | "curtain";
  shade: number;
}

interface SilkArc {
  d: string;
  opacity: number;
}

interface Tendril {
  x: number;
  y1: number;
  y2: number;
  color: string;
  opacity: number;
}

interface BlossomDot {
  x: number;
  y: number;
  r: number;
  color: string;
}

interface TreeGeometry {
  trunkPath: string;
  trunkHighlight: string;
  crownFork: { x: number; y: number };
  branches: BranchPath[];
  tufts: LeafTuft[];
  silks: SilkArc[];
  tendrils: Tendril[];
  blossoms: BlossomDot[];
  canopyBounds: { cx: number; cy: number; rx: number; ry: number };
  mushrooms: { x: number; y: number; r: number }[];
}

/**
 * Generates a 2D botanical silhouette faithfully reflecting each species'
 * 3D branching grammar from `CatalogTree.tsx` + `forestSpecies.ts`.
 */
function buildBotanicalTree(params: {
  id: string;
  form: TreeSpecies;
  pigmentHex: string;
  baseX: number;
  groundY: number;
  scale: number;
  seedNorm: number;
  baseShare: number;
  derivShare: number;
  blossomCount: number;
  detail: "full" | "mini";
}): TreeGeometry {
  const {
    id,
    form,
    pigmentHex,
    baseX,
    groundY,
    scale,
    seedNorm,
    baseShare,
    derivShare,
    blossomCount,
    detail,
  } = params;
  const rand = mulberry32(hash32(`${id}:${form}`));
  const sp = familySpecies(id);

  // Calibrated base trunk dimensions modulated by forestSpecies multipliers
  const baseTrunkH = (detail === "full" ? 74 : 26) * scale * (0.76 + sp.height * 0.28);
  const spreadPx = (detail === "full" ? 31 : 34) * scale * (0.68 + sp.spread * 0.48);
  const baseHalfW = Math.max(
    detail === "full" ? 2.5 : 2.1,
    (detail === "full" ? 4.4 : 2.9) * scale * (0.66 + sp.girth * 0.38),
  );
  const topHalfW = Math.max(1.0, baseHalfW * 0.38);

  // Subtle organic trunk lean (palms & cherries curve gently)
  const leanX =
    form === "palm"
      ? (rand() > 0.5 ? 1 : -1) * baseTrunkH * 0.14
      : form === "cherry" || form === "oak"
        ? (rand() - 0.5) * baseTrunkH * 0.1
        : (rand() - 0.5) * baseTrunkH * 0.04;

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

  const topX = baseX + leanX;
  const topY = groundY - baseTrunkH;
  const forkX = baseX + leanX * forkRatio;
  const forkY = groundY - baseTrunkH * forkRatio;

  // Flared root trunk polygon (matches CatalogTree's rootBump flare)
  const flare = baseHalfW * 1.65;
  const midX = baseX + leanX * 0.45;
  const midY = groundY - baseTrunkH * 0.48;
  const trunkPath = [
    `M ${(baseX - flare).toFixed(1)} ${groundY.toFixed(1)}`,
    `Q ${(baseX - baseHalfW * 0.95).toFixed(1)} ${(groundY - baseTrunkH * 0.14).toFixed(1)}, ${(midX - baseHalfW * 0.68).toFixed(1)} ${midY.toFixed(1)}`,
    `Q ${(topX - topHalfW * 1.1).toFixed(1)} ${(topY + baseTrunkH * 0.18).toFixed(1)}, ${(topX - topHalfW).toFixed(1)} ${topY.toFixed(1)}`,
    `L ${(topX + topHalfW).toFixed(1)} ${topY.toFixed(1)}`,
    `Q ${(topX + topHalfW * 1.1).toFixed(1)} ${(topY + baseTrunkH * 0.18).toFixed(1)}, ${(midX + baseHalfW * 0.68).toFixed(1)} ${midY.toFixed(1)}`,
    `Q ${(baseX + baseHalfW * 0.95).toFixed(1)} ${(groundY - baseTrunkH * 0.14).toFixed(1)}, ${(baseX + flare).toFixed(1)} ${groundY.toFixed(1)}`,
    "Z",
  ].join(" ");

  const trunkHighlight = `M ${(baseX - baseHalfW * 0.35).toFixed(1)} ${(groundY - 2).toFixed(1)} Q ${(midX - baseHalfW * 0.25).toFixed(1)} ${midY.toFixed(1)}, ${(topX - topHalfW * 0.2).toFixed(1)} ${(topY + 3).toFixed(1)}`;

  const branches: BranchPath[] = [];
  const tufts: LeafTuft[] = [];
  const tips: { x: number; y: number }[] = [];
  const lowerAnchors: { x: number; y: number }[] = [];

  const leafScale = detail === "full" ? 5.6 * scale : 3.9 * scale;
  const pushCluster = (
    cx: number,
    cy: number,
    count: number,
    rxBase: number,
    ryBase: number,
    kind: LeafTuft["kind"] = "leaf",
    rotBias = 0,
  ) => {
    for (let i = 0; i < count; i++) {
      const a = (i / Math.max(1, count)) * Math.PI * 2 + rand() * 0.9;
      const dist = (0.2 + rand() * 0.85) * rxBase;
      const lx = cx + Math.cos(a) * dist;
      const ly = cy + Math.sin(a) * dist * 0.62;
      tufts.push({
        x: lx,
        y: ly,
        rx: rxBase * (0.62 + rand() * 0.52),
        ry: ryBase * (0.58 + rand() * 0.48),
        rot: rotBias + (rand() - 0.5) * 44,
        kind,
        shade: 0.35 + rand() * 0.65,
      });
    }
  };

  if (form === "cedar") {
    // Tall tiered evergreen conifer spire (Qwen)
    const tiers = detail === "full" ? 6 : 5;
    for (let t = 0; t < tiers; t++) {
      const frac = 0.24 + (t / Math.max(1, tiers - 1)) * 0.72;
      const sy = groundY - baseTrunkH * frac;
      const sx = baseX + leanX * frac;
      const tierSpan = spreadPx * (1.28 - frac * 0.86);
      // Fill central trunk foliage so conifer reads as a dense lush evergreen spire
      pushCluster(sx, sy - 1, detail === "full" ? 3 : 2, leafScale * (1.15 - frac * 0.45), leafScale * 0.52, "leaf", 0);
      for (const dir of [-1, 1]) {
        const ex = sx + dir * tierSpan * (0.9 + rand() * 0.16);
        const ey = sy + tierSpan * 0.14 - (t === tiers - 1 ? 4 : 0);
        branches.push({
          d: `M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${(sx + dir * tierSpan * 0.5).toFixed(1)} ${(sy - 1.5).toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`,
          width: Math.max(0.8, (2.2 - frac * 1.1) * scale),
          opacity: 0.85,
        });
        tips.push({ x: ex, y: ey });
        if (t <= 2) lowerAnchors.push({ x: ex, y: ey });
        pushCluster(
          ex - dir * tierSpan * 0.25,
          ey - 1.5,
          detail === "full" ? 5 : 3,
          leafScale * 1.2,
          leafScale * 0.54,
          "leaf",
          dir * 12,
        );
      }
    }
    // Spire peak
    tips.push({ x: topX, y: topY - leafScale * 1.4 });
    pushCluster(topX, topY - leafScale * 0.8, detail === "full" ? 4 : 3, leafScale * 0.72, leafScale * 0.95, "leaf", 0);
  } else if (form === "acacia") {
    // Broad flat-topped savanna umbrella canopy (Llama, Hunyuan, MiniMax, Whisper)
    const boughs = detail === "full" ? 6 : 5;
    const canopyY = topY - baseTrunkH * 0.22;
    for (let i = 0; i < boughs; i++) {
      const u = (i / (boughs - 1)) * 2 - 1; // -1 .. +1
      const ex = forkX + u * spreadPx * 1.15;
      const ey = canopyY + Math.abs(u) * 4.5 + (rand() - 0.5) * 2.5;
      const cx = forkX + u * spreadPx * 0.45;
      const cy = forkY - (forkY - ey) * 0.45;
      branches.push({
        d: `M ${forkX.toFixed(1)} ${forkY.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`,
        width: Math.max(1.0, (2.5 - Math.abs(u) * 0.8) * scale),
        opacity: 0.9,
      });
      tips.push({ x: ex, y: ey });
      lowerAnchors.push({ x: ex, y: ey });
      pushCluster(
        ex,
        ey - 2,
        detail === "full" ? 5 : 4,
        leafScale * 1.45,
        leafScale * 0.56,
        "leaf",
        u * 8,
      );
    }
    pushCluster(forkX, canopyY - 3, detail === "full" ? 5 : 3, leafScale * 1.5, leafScale * 0.55);
  } else if (form === "willow") {
    // Arching limbs cascading into long glowing weeping curtains (DeepSeek, GLM, Nemotron)
    const boughs = detail === "full" ? 6 : 4;
    for (let i = 0; i < boughs; i++) {
      const u = (i / (boughs - 1)) * 2 - 1;
      const apexX = forkX + u * spreadPx * 0.62;
      const apexY = topY - baseTrunkH * (0.28 - Math.abs(u) * 0.1);
      const ex = forkX + u * spreadPx * 1.02;
      const ey = topY + baseTrunkH * (0.14 + Math.abs(u) * 0.14);
      branches.push({
        d: `M ${forkX.toFixed(1)} ${forkY.toFixed(1)} Q ${apexX.toFixed(1)} ${apexY.toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`,
        width: Math.max(0.9, (2.1 - Math.abs(u) * 0.6) * scale),
        opacity: 0.85,
      });
      tips.push({ x: apexX, y: apexY + 3 });
      tips.push({ x: ex, y: ey });
      lowerAnchors.push({ x: ex, y: ey - 4 });
      pushCluster(apexX, apexY + 2, detail === "full" ? 4 : 3, leafScale * 0.82, leafScale * 1.4, "curtain", u * 8);
      pushCluster(ex, ey - 2, detail === "full" ? 3 : 2, leafScale * 0.62, leafScale * 1.55, "curtain", u * 4);
    }
    pushCluster(forkX, topY - baseTrunkH * 0.2, detail === "full" ? 4 : 3, leafScale * 0.9, leafScale * 1.2, "curtain");
  } else if (form === "cherry") {
    // Wide, lush billowing sakura crown (Gemma, Kimi)
    const boughs = detail === "full" ? 5 : 4;
    for (let i = 0; i < boughs; i++) {
      const u = (i / (boughs - 1)) * 2 - 1;
      const mx = forkX + u * spreadPx * 0.55;
      const my = forkY - baseTrunkH * (0.28 - Math.abs(u) * 0.08);
      const ex = forkX + u * spreadPx * 1.04;
      const ey = topY - baseTrunkH * (0.26 - Math.abs(u) * 0.2);
      branches.push({
        d: `M ${forkX.toFixed(1)} ${forkY.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`,
        width: Math.max(1.0, (2.3 - Math.abs(u) * 0.7) * scale),
        opacity: 0.9,
      });
      // Fork sub-twig
      const sx = ex + (u >= 0 ? 1 : -1) * spreadPx * 0.16;
      const sy = ey - baseTrunkH * 0.12;
      branches.push({
        d: `M ${mx.toFixed(1)} ${my.toFixed(1)} L ${sx.toFixed(1)} ${sy.toFixed(1)}`,
        width: Math.max(0.7, 1.3 * scale),
        opacity: 0.75,
      });
      tips.push({ x: ex, y: ey });
      tips.push({ x: sx, y: sy });
      lowerAnchors.push({ x: ex, y: ey + 2 });
      pushCluster(ex, ey, detail === "full" ? 5 : 4, leafScale * 1.38, leafScale * 0.95);
      pushCluster(sx, sy, detail === "full" ? 3 : 2, leafScale * 1.15, leafScale * 0.82);
    }
  } else if (form === "poplar") {
    // Tall narrow fastigiate flame silhouette (Mistral, Flux, Muse, OLMo)
    const tiers = detail === "full" ? 5 : 4;
    for (let t = 0; t < tiers; t++) {
      const frac = 0.26 + (t / Math.max(1, tiers - 1)) * 0.66;
      const sy = groundY - baseTrunkH * frac;
      const sx = baseX + leanX * frac;
      const span = spreadPx * (0.68 * Math.sin(frac * Math.PI * 0.92) + 0.22);
      pushCluster(sx, sy - baseTrunkH * 0.12, detail === "full" ? 3 : 2, leafScale * 0.92, leafScale * 1.15, "leaf", 0);
      for (const dir of [-1, 1]) {
        const ex = sx + dir * span;
        const ey = sy - baseTrunkH * 0.24;
        branches.push({
          d: `M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${(sx + dir * span * 0.75).toFixed(1)} ${(sy - baseTrunkH * 0.1).toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`,
          width: Math.max(0.8, 1.5 * scale),
          opacity: 0.85,
        });
        tips.push({ x: ex, y: ey });
        if (t <= 1) lowerAnchors.push({ x: ex, y: ey + 4 });
        pushCluster(ex, ey, detail === "full" ? 5 : 3, leafScale * 0.95, leafScale * 1.25, "leaf", dir * -14);
      }
    }
    const peakY = topY - baseTrunkH * 0.24;
    tips.push({ x: topX, y: peakY });
    pushCluster(topX, peakY + 4, detail === "full" ? 4 : 3, leafScale * 0.82, leafScale * 1.32);
  } else if (form === "palm") {
    // Slender curved trunk with radiating arching crown fronds (Phi)
    const fronds = detail === "full" ? 7 : 5;
    for (let i = 0; i < fronds; i++) {
      const u = (i / (fronds - 1)) * 2 - 1; // -1 .. +1
      const reach = spreadPx * (0.72 + (1 - Math.abs(u) * 0.25) * 0.45);
      const lift = baseTrunkH * (0.36 - Math.abs(u) * 0.18);
      const droop = baseTrunkH * (0.04 + Math.abs(u) * 0.2);
      const ex = topX + u * reach;
      const ey = topY - lift + droop;
      const cx = topX + u * reach * 0.56;
      const cy = topY - lift * 1.35;
      branches.push({
        d: `M ${topX.toFixed(1)} ${topY.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`,
        width: Math.max(0.9, 1.55 * scale),
        opacity: 0.88,
      });
      tips.push({ x: ex, y: ey });
      lowerAnchors.push({ x: ex, y: ey });
      // Feathery frond clusters along the arch
      for (const s of [0.42, 0.72, 0.96]) {
        const fx = (1 - s) * (1 - s) * topX + 2 * (1 - s) * s * cx + s * s * ex;
        const fy = (1 - s) * (1 - s) * topY + 2 * (1 - s) * s * cy + s * s * ey;
        tufts.push({
          x: fx,
          y: fy,
          rx: leafScale * (1.28 - s * 0.22),
          ry: leafScale * 0.44,
          rot: u * (24 + s * 28),
          kind: "frond",
          shade: 0.5 + s * 0.45,
        });
      }
    }
  } else {
    // Oak — stout gnarled limbs & wide billowing multi-lobed dome (GPT-OSS)
    const boughs = detail === "full" ? 5 : 4;
    for (let i = 0; i < boughs; i++) {
      const u = (i / (boughs - 1)) * 2 - 1;
      const elbowX = forkX + u * spreadPx * 0.54;
      const elbowY = forkY - baseTrunkH * (0.24 - Math.abs(u) * 0.06);
      const ex = forkX + u * spreadPx * 1.02;
      const ey = topY - baseTrunkH * (0.3 - Math.abs(u) * 0.22);
      branches.push({
        d: `M ${forkX.toFixed(1)} ${forkY.toFixed(1)} Q ${elbowX.toFixed(1)} ${elbowY.toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`,
        width: Math.max(1.2, (2.8 - Math.abs(u) * 0.8) * scale),
        opacity: 0.92,
      });
      tips.push({ x: ex, y: ey });
      lowerAnchors.push({ x: ex, y: ey + 3 });
      pushCluster(ex, ey, detail === "full" ? 6 : 4, leafScale * 1.32, leafScale * 1.02);
    }
    pushCluster(forkX, topY - baseTrunkH * 0.34, detail === "full" ? 5 : 4, leafScale * 1.35, leafScale * 1.05);
  }

  // Compute canopy envelope from placed leaf tufts
  let minX = baseX - spreadPx;
  let maxX = baseX + spreadPx;
  let minY = topY - 12;
  let maxY = forkY;
  for (const tf of tufts) {
    if (tf.x - tf.rx < minX) minX = tf.x - tf.rx;
    if (tf.x + tf.rx > maxX) maxX = tf.x + tf.rx;
    if (tf.y - tf.ry < minY) minY = tf.y - tf.ry;
    if (tf.y + tf.ry > maxY) maxY = tf.y + tf.ry;
  }
  const canopyBounds = {
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
    rx: Math.max(12, (maxX - minX) / 2),
    ry: Math.max(8, (maxY - minY) / 2),
  };

  // Signature Pandora Night sweeping cyan catenary mycelium silk arcs hanging beneath the boughs!
  const silks: SilkArc[] = [];
  const sortedAnchors = [...lowerAnchors].sort((a, b) => a.x - b.x);
  if (sortedAnchors.length >= 2) {
    const leftMost = sortedAnchors[0];
    const rightMost = sortedAnchors[sortedAnchors.length - 1];
    const arcCount = detail === "full" ? 4 : 3;
    for (let i = 0; i < arcCount; i++) {
      const inset = i / Math.max(1, arcCount);
      const ax = leftMost.x + (rightMost.x - leftMost.x) * (0.04 + inset * 0.14);
      const bx = rightMost.x - (rightMost.x - leftMost.x) * (0.04 + inset * 0.14);
      const ay = leftMost.y + inset * 2;
      const by = rightMost.y + inset * 2;
      const sag = (detail === "full" ? 13 : 7) * scale + i * (detail === "full" ? 4.5 : 2.6) * scale;
      const cy = Math.min(groundY - 5, Math.max(ay, by) + sag);
      silks.push({
        d: `M ${ax.toFixed(1)} ${ay.toFixed(1)} Q ${((ax + bx) / 2).toFixed(1)} ${cy.toFixed(1)}, ${bx.toFixed(1)} ${by.toFixed(1)}`,
        opacity: (0.22 + seedNorm * 0.34) * (1 - inset * 0.22),
      });
    }
  }

  // Hanging glowing Tree-of-Souls tendrils drifting down from outer tips
  const tendrils: Tendril[] = [];
  const tendrilStep = Math.max(1, Math.floor(tips.length / (detail === "full" ? 6 : 4)));
  for (let i = 0; i < tips.length; i += tendrilStep) {
    const tip = tips[i];
    const extra = form === "willow" ? 1.55 : 1;
    const len = ((detail === "full" ? 12 : 7) + rand() * (detail === "full" ? 18 : 8)) * scale * extra;
    tendrils.push({
      x: tip.x + (rand() - 0.5) * 3,
      y1: tip.y + 1,
      y2: Math.min(groundY - 4, tip.y + len),
      color: i % 2 === 0 ? pigmentHex : "#ff7ae8",
      opacity: 0.34 + seedNorm * 0.46,
    });
  }

  // Role-colored glowing lineage blossoms perched across branch tips
  const blossoms: BlossomDot[] = [];
  for (let i = 0; i < blossomCount; i++) {
    const tip = tips[i % Math.max(1, tips.length)] ?? { x: canopyBounds.cx, y: canopyBounds.cy };
    const jx = (rand() - 0.5) * leafScale * 1.4;
    const jy = (rand() - 0.5) * leafScale * 1.1;
    const frac = i / Math.max(1, blossomCount);
    const color =
      frac < baseShare ? "#39ff88" : frac < baseShare + derivShare ? "#4dd8ff" : "#ff7ae8";
    blossoms.push({
      x: tip.x + jx,
      y: tip.y + jy,
      r: (detail === "full" ? 1.75 : 1.45) + rand() * 0.65,
      color,
    });
  }

  // Tiny glowing cyan bioluminescent Pandora mushrooms at the trunk base
  const mushrooms =
    detail === "full"
      ? [
          { x: baseX - flare * 1.25, y: groundY - 0.5, r: 2.1 * scale },
          { x: baseX + flare * 1.35, y: groundY - 0.5, r: 1.7 * scale },
          { x: baseX + flare * 0.55, y: groundY + 1.4, r: 1.35 * scale },
        ]
      : [
          { x: baseX - flare * 1.3, y: groundY - 0.4, r: 1.9 },
          { x: baseX + flare * 1.4, y: groundY - 0.2, r: 1.5 },
        ];

  return {
    trunkPath,
    trunkHighlight,
    crownFork: { x: forkX, y: forkY },
    branches,
    tufts,
    silks,
    tendrils,
    blossoms,
    canopyBounds,
    mushrooms,
  };
}

function PandoraTreeDrawing({
  geom,
  pigmentHex,
  form,
  baseX,
  groundY,
  glowOpacity,
  isActive,
  detail,
  gradPrefix,
}: {
  geom: TreeGeometry;
  pigmentHex: string;
  form: TreeSpecies;
  baseX: number;
  groundY: number;
  glowOpacity: number;
  isActive: boolean;
  detail: "full" | "mini";
  gradPrefix: string;
}) {
  const auraRx = geom.canopyBounds.rx * (detail === "full" ? 0.92 : 0.86);
  const orbR = detail === "full" ? (isActive ? 5.0 : 3.7) : 3.4;
  const auraGradId = `${gradPrefix}-aura-${form}`;
  const floorGradId = `${gradPrefix}-floor-${form}`;

  return (
    <g>
      {/* Soft radial bioluminescent floor pool + crisp Pandora ring (no hard bubble edges!) */}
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

      {/* Soft radial canopy bloom melting organically into the night sky */}
      <ellipse
        cx={geom.canopyBounds.cx}
        cy={geom.canopyBounds.cy}
        rx={geom.canopyBounds.rx * 1.55}
        ry={geom.canopyBounds.ry * 1.55}
        fill={`url(#${auraGradId})`}
        opacity={isActive ? 0.95 : 0.42 + glowOpacity * 0.45}
      />

      {/* Hanging Tree-of-Souls tendrils */}
      {geom.tendrils.map((td, idx) => (
        <line
          key={`t-${idx}`}
          x1={td.x}
          y1={td.y1}
          x2={td.x}
          y2={td.y2}
          stroke={td.color}
          strokeWidth={isActive ? 1.0 : 0.75}
          strokeOpacity={td.opacity}
        />
      ))}

      {/* Tapered wooden trunk + flared roots */}
      <path d={geom.trunkPath} fill="#6e4a2d" stroke="#3c2614" strokeWidth="0.6" />
      <path
        d={geom.trunkHighlight}
        fill="none"
        stroke="#9f7048"
        strokeWidth={detail === "full" ? 1.15 : 0.85}
        strokeOpacity="0.6"
        strokeLinecap="round"
      />

      {/* Recursive wooden boughs */}
      {geom.branches.map((br, idx) => (
        <path
          key={`b-${idx}`}
          d={br.d}
          fill="none"
          stroke="#7b5435"
          strokeWidth={br.width}
          strokeOpacity={br.opacity}
          strokeLinecap="round"
        />
      ))}

      {/* Signature Pandora sweeping cyan catenary silk hammock arcs under the boughs */}
      {geom.silks.map((sk, idx) => (
        <path
          key={`s-${idx}`}
          d={sk.d}
          fill="none"
          stroke="#5ef5e8"
          strokeWidth={isActive ? 0.85 : 0.62}
          strokeOpacity={sk.opacity}
        />
      ))}

      {/* Organic pointed botanical leaf blades/fronds (shadow underlayer + Fresnel-lit Pandora foliage) */}
      {geom.tufts.map((tf, idx) => {
        const w = tf.rx;
        const h = tf.ry;
        // Pointed botanical leaf silhouette instead of plain ovals
        const leafPath =
          tf.kind === "curtain"
            ? `M 0 ${(-h * 0.9).toFixed(1)} Q ${(w * 1.1).toFixed(1)} 0, 0 ${(h * 1.15).toFixed(1)} Q ${(-w * 1.1).toFixed(1)} 0, 0 ${(-h * 0.9).toFixed(1)} Z`
            : `M ${(-w * 1.15).toFixed(1)} 0 Q 0 ${(-h * 1.25).toFixed(1)}, ${(w * 1.15).toFixed(1)} 0 Q 0 ${(h * 1.1).toFixed(1)}, ${(-w * 1.15).toFixed(1)} 0 Z`;
        return (
          <g
            key={`l-${idx}`}
            transform={`translate(${tf.x.toFixed(1)} ${tf.y.toFixed(1)}) rotate(${tf.rot.toFixed(1)})`}
          >
            <path d={leafPath} transform="translate(0 1.1)" fill="#0a2826" fillOpacity="0.86" />
            <path
              d={leafPath}
              fill={pigmentHex}
              fillOpacity={0.26 + tf.shade * (isActive ? 0.48 : 0.36)}
              stroke={pigmentHex}
              strokeWidth={isActive ? 0.65 : 0.4}
              strokeOpacity={0.48 + tf.shade * 0.38}
            />
          </g>
        );
      })}

      {/* Crown root spirit orb right at the main trunk fork (CatalogTree root node) */}
      <circle
        cx={geom.crownFork.x}
        cy={geom.crownFork.y}
        r={orbR * 2.1}
        fill={pigmentHex}
        fillOpacity={isActive ? 0.45 : 0.24 + glowOpacity * 0.16}
      />
      <circle
        cx={geom.crownFork.x}
        cy={geom.crownFork.y}
        r={orbR * 0.9}
        fill="#ecfffb"
        fillOpacity={0.88}
      />

      {/* Role-colored glowing lineage blossoms on outer tips */}
      {geom.blossoms.map((bl, idx) => (
        <g key={`bl-${idx}`}>
          <circle cx={bl.x} cy={bl.y} r={bl.r * 1.9} fill={bl.color} fillOpacity={0.28} />
          <circle cx={bl.x} cy={bl.y} r={bl.r} fill={bl.color} fillOpacity={0.92} />
          <circle cx={bl.x} cy={bl.y} r={bl.r * 0.42} fill="#ffffff" fillOpacity={0.85} />
        </g>
      ))}

      {/* Tiny glowing cyan Pandora mushrooms at the trunk base (like forest-ref-2.png) */}
      {geom.mushrooms.map((m, idx) => (
        <g key={`m-${idx}`}>
          <ellipse cx={m.x} cy={m.y + 0.6} rx={m.r * 2.4} ry={m.r * 1.0} fill="#41fff2" fillOpacity={0.24} />
          <path
            d={`M ${(m.x - m.r).toFixed(1)} ${m.y.toFixed(1)} Q ${m.x.toFixed(1)} ${(m.y - m.r * 1.45).toFixed(1)}, ${(m.x + m.r).toFixed(1)} ${m.y.toFixed(1)} Z`}
            fill="#9cfef5"
            fillOpacity={0.92}
          />
        </g>
      ))}
    </g>
  );
}

/**
 * Interactive Pandora Night Canopy panoramic showcase across all 16 families.
 * Uses each family's real 3D Model Forest species & Pandora pigment.
 */
export function PandoraCanopyAtlas({ families }: { families: readonly FamilyTelemetry[] }) {
  const t = useT();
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

  // Deterministic Pandora starfield + faint violet/cyan nebula sparks
  const stars = useMemo(() => {
    const out: { x: number; y: number; r: number; o: number; fill: string }[] = [];
    for (let i = 0; i < 84; i++) {
      const h = hash32(`pandora-star-${i}`);
      const isNebula = (h % 19) === 0;
      out.push({
        x: (h % 1240) + 10,
        y: ((h >>> 10) % 150) + 6,
        r: isNebula ? 2.1 : ((h >>> 20) % 10) > 7 ? 1.35 : 0.85,
        o: isNebula ? 0.72 : 0.25 + ((h >>> 24) % 10) / 15,
        fill: isNebula ? ((h & 1) ? "#e879f9" : "#41fff2") : "#f8fafc",
      });
    }
    return out;
  }, []);

  const groundY = 232;

  // Precompute procedural botanical trees so hover state changes stay instant
  const trees = useMemo(() => {
    return skyline.map((item, idx) => {
      const x = 48 + idx * ((1260 - 96) / Math.max(1, skyline.length - 1));
      const sizeNorm = Math.log1p(item.count) / Math.log1p(maxCount);
      const seedNorm = Math.log1p(item.seeders) / Math.log1p(maxSeeders);
      const spec = getFamilyBotanicalSpec(item.family.forestQuery);
      const totalRoles = Math.max(1, item.baseCount + item.derivCount + item.quantCount);
      const scale = 0.86 + sizeNorm * 0.56;
      const geom = buildBotanicalTree({
        id: item.family.forestQuery,
        form: spec.form,
        pigmentHex: spec.pigmentHex,
        baseX: x,
        groundY,
        scale,
        seedNorm,
        baseShare: item.baseCount / totalRoles,
        derivShare: item.derivCount / totalRoles,
        blossomCount: Math.min(12, Math.max(4, Math.round(4 + sizeNorm * 8))),
        detail: "full",
      });
      return { item, spec, x, seedNorm, geom };
    });
  }, [skyline, maxCount, maxSeeders]);

  const speciesGradients = useMemo(() => {
    const forms: TreeSpecies[] = ["cedar", "acacia", "willow", "cherry", "poplar", "palm", "oak"];
    return forms.map((form) => {
      const treatment = canopyTreatment(form, "pandora-night");
      return { form, hex: treatment ? hexFromInt(treatment[0]) : "#41fff2" };
    });
  }, []);

  return (
    <section
      aria-label={t("browse.families.canopyTitle")}
      className="rounded-lg border border-primary/30 bg-[#030612] overflow-hidden shadow-[0_0_40px_rgba(65,255,242,0.06)]"
    >
      {/* Top canopy bar */}
      <div className="px-4 sm:px-5 py-3 border-b border-white/10 flex items-center justify-between gap-3 flex-wrap">
        <div className="space-y-0.5 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <Sparkles className="w-3.5 h-3.5 text-primary shrink-0" aria-hidden="true" />
            <h2 className="font-display text-sm sm:text-base font-bold text-white">
              {t("browse.families.canopyTitle")}
            </h2>
            <span className="rounded border border-cyan-400/40 bg-cyan-400/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-cyan-300">
              Pandora Night
            </span>
          </div>
          <p className="font-mono text-[11px] text-slate-400">
            {t("browse.families.canopySubtitle")}
          </p>
        </div>
        <div className="flex items-center gap-3 flex-wrap font-mono text-[11px]">
          <span className="inline-flex items-center gap-1.5 text-emerald-300">
            <span className="w-2 h-2 rounded-full bg-[#39ff88]" aria-hidden="true" />
            {t("browse.families.canopyBase")}
          </span>
          <span className="inline-flex items-center gap-1.5 text-cyan-300">
            <span className="w-2 h-2 rounded-full bg-[#4dd8ff]" aria-hidden="true" />
            {t("browse.families.canopyDeriv")}
          </span>
          <span className="inline-flex items-center gap-1.5 text-fuchsia-300">
            <span className="w-2 h-2 rounded-full bg-[#ff7ae8]" aria-hidden="true" />
            {t("browse.families.canopyQuant")}
          </span>
          <Link
            to="/discover/3d?mode=night"
            className="inline-flex items-center gap-1 rounded border border-primary/50 bg-primary/15 px-2.5 py-1 font-semibold text-primary hover:bg-primary hover:text-on-primary transition-colors"
          >
            <span>{t("browse.families.canopyWalk")}</span>
          </Link>
        </div>
      </div>

      {/* Panoramic Pandora Night Botanical Forest SVG */}
      <div className="relative w-full overflow-x-auto">
        <svg
          viewBox="0 0 1260 274"
          className="w-full min-w-[880px] h-auto block select-none"
          role="img"
          aria-label={t("browse.families.canopyTitle")}
        >
          <defs>
            <linearGradient id="nf-pandora-sky" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#030510" />
              <stop offset="68%" stopColor="#050b18" />
              <stop offset="100%" stopColor="#03090d" />
            </linearGradient>
            <linearGradient id="nf-pandora-ground" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#041013" />
              <stop offset="100%" stopColor="#020608" />
            </linearGradient>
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
          <rect x="0" y={groundY - 4} width="1260" height={274 - (groundY - 4)} fill="url(#nf-pandora-ground)" />

          {/* Starfield */}
          {stars.map((s, idx) => (
            <circle key={idx} cx={s.x} cy={s.y} r={s.r} fill={s.fill} opacity={s.o} />
          ))}

          {/* Horizon glow + mycelial filaments linking neighboring groves */}
          <line x1="0" y1={groundY - 4} x2="1260" y2={groundY - 4} stroke="rgba(65,255,242,0.14)" strokeWidth="1" />
          <path
            d={`M 45 ${groundY + 1} Q 340 ${groundY + 14}, 630 ${groundY + 1} T 1215 ${groundY + 1}`}
            fill="none"
            stroke="rgba(65,255,242,0.18)"
            strokeWidth="1"
          />

          {/* 16 Species-accurate Pandora trees */}
          {trees.map(({ item, spec, x, seedNorm, geom }) => {
            const isActive = activeItem?.family.id === item.family.id;
            const glowOpacity = 0.25 + seedNorm * 0.75;

            return (
              <Link
                key={item.family.id}
                to={`/families/${encodeURIComponent(item.family.id)}`}
                onMouseEnter={() => setActiveId(item.family.id)}
                onFocus={() => setActiveId(item.family.id)}
                className="cursor-pointer outline-none"
              >
                <g opacity={activeId && !isActive ? 0.52 : 1}>
                  <PandoraTreeDrawing
                    geom={geom}
                    pigmentHex={spec.pigmentHex}
                    form={spec.form}
                    baseX={x}
                    groundY={groundY}
                    glowOpacity={glowOpacity}
                    isActive={isActive}
                    detail="full"
                    gradPrefix="atlas"
                  />

                  {/* Family label below ground */}
                  <text
                    x={x}
                    y={groundY + 21}
                    textAnchor="middle"
                    fill={isActive ? spec.pigmentHex : "#cbd5e1"}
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
                    fill="#64748b"
                    fontSize="8.2"
                    fontFamily="var(--font-mono)"
                  >
                    {item.count}
                  </text>
                </g>
              </Link>
            );
          })}
        </svg>
      </div>

      {/* Live readout bar for hovered / highlighted family canopy */}
      {activeItem && activeSpec && (
        <div className="px-4 sm:px-5 py-2.5 border-t border-white/10 bg-[#050a14] flex items-center justify-between gap-3 flex-wrap font-mono text-[11px]">
          <div className="flex items-center gap-2.5 flex-wrap">
            <span
              className="inline-block w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: activeSpec.pigmentHex }}
              aria-hidden="true"
            />
            <span className="font-bold text-white">{activeItem.family.name}</span>
            <span
              className="rounded border px-1.5 py-0.2 text-[10px] uppercase tracking-wider"
              style={{
                borderColor: `${activeSpec.pigmentHex}55`,
                color: activeSpec.pigmentHex,
                backgroundColor: `${activeSpec.pigmentHex}14`,
              }}
            >
              {activeSpec.speciesLabel}
            </span>
            <span className="text-slate-400">·</span>
            <span className="text-primary font-semibold tabular-nums">
              {activeItem.count.toLocaleString()} models
            </span>
            <span className="text-slate-400">·</span>
            <span className="text-slate-300 tabular-nums">{humanSize(activeItem.totalBytes)}</span>
            <span className="text-slate-400">·</span>
            <span className="text-emerald-300 tabular-nums">
              {activeItem.seeders.toLocaleString()} seeders
            </span>
            <span className="hidden md:inline text-slate-500">
              ({activeItem.baseCount} base · {activeItem.derivCount} deriv · {activeItem.quantCount} quant)
            </span>
          </div>
          <div className="flex items-center gap-3">
            <span className="hidden lg:inline text-[10px] text-slate-500">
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
 * Miniature species-accurate Pandora Night Canopy portrait inside each FamilyCard.
 */
export function FamilyCanopyMini({ item }: { item: FamilyTelemetry }) {
  const spec = useMemo(
    () => getFamilyBotanicalSpec(item.family.forestQuery),
    [item.family.forestQuery],
  );
  const seedHash = useMemo(() => hash32(item.family.id), [item.family.id]);
  const seedNorm = Math.min(1, Math.log1p(item.seeders) / 6);
  const totalRoles = Math.max(1, item.baseCount + item.derivCount + item.quantCount);
  const geom = useMemo(
    () =>
      buildBotanicalTree({
        id: item.family.forestQuery,
        form: spec.form,
        pigmentHex: spec.pigmentHex,
        baseX: 120,
        groundY: 64,
        scale: 1.24,
        seedNorm,
        baseShare: item.baseCount / totalRoles,
        derivShare: item.derivCount / totalRoles,
        blossomCount: Math.min(12, Math.max(5, Math.round(5 + Math.log1p(item.count) * 1.1))),
        detail: "mini",
      }),
    [item.family.forestQuery, spec.form, spec.pigmentHex, seedNorm, item.baseCount, item.derivCount, totalRoles, item.count],
  );
  const miniPrefix = `mini-${item.family.id}`;

  return (
    <svg viewBox="0 0 240 76" className="w-full h-[74px] block select-none" aria-hidden="true">
      <defs>
        <radialGradient id={`${miniPrefix}-aura-${spec.form}`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={spec.pigmentHex} stopOpacity="0.34" />
          <stop offset="55%" stopColor={spec.pigmentHex} stopOpacity="0.1" />
          <stop offset="100%" stopColor={spec.pigmentHex} stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${miniPrefix}-floor-${spec.form}`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#4dd8ff" stopOpacity="0.44" />
          <stop offset="50%" stopColor={spec.pigmentHex} stopOpacity="0.16" />
          <stop offset="100%" stopColor={spec.pigmentHex} stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* Star specks */}
      {[16, 44, 78, 162, 198, 224].map((sx, i) => (
        <circle
          key={i}
          cx={sx}
          cy={7 + ((seedHash >>> (i * 3)) % 18)}
          r={i === 2 || i === 4 ? 1.1 : 0.75}
          fill={i === 2 ? spec.pigmentHex : "#f8fafc"}
          opacity={0.42}
        />
      ))}

      {/* Dark ground strip */}
      <line x1="0" y1="62" x2="240" y2="62" stroke={`${spec.pigmentHex}22`} strokeWidth="0.8" />

      <PandoraTreeDrawing
        geom={geom}
        pigmentHex={spec.pigmentHex}
        form={spec.form}
        baseX={120}
        groundY={64}
        glowOpacity={0.35 + seedNorm * 0.65}
        isActive={false}
        detail="mini"
        gradPrefix={miniPrefix}
      />

      {/* Left: real forest species · Right: live seeders */}
      <text
        x="8"
        y="71"
        fill={spec.pigmentHex}
        fillOpacity="0.85"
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
        fill="#39ff88"
        fontSize="7.4"
        fontFamily="var(--font-mono)"
        fontWeight="600"
      >
        {item.seeders > 0 ? `${item.seeders}S` : item.family.schematic.leafTop}
      </text>
    </svg>
  );
}
