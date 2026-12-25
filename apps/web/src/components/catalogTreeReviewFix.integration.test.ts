import { describe, expect, it } from "vitest";
import {
  beginForestDrag,
  bridgeCurvePoints,
  createForestPointerController,
  finishForestDrag,
  mineViewDimmed,
  pollenParticleSlots,
  type PollenSlot,
} from "./CatalogTree";
import type { ParsedModelEvent } from "@nostrface/core";
import {
  createHybridBoard,
  type PollenFlow,
  type SocialGraph,
} from "../lib/forestSocial";

/**
 * Regression guards for the forest interaction review findings:
 * (plan §3.2 drag-to-breed, §3.2 root bridges/pollen, §3.12 skin
 * hot-swap, §3.10 mine view). Pure seams + source-contract assertions.
 */

const H = (c: string) => c.repeat(64);

const sha64 = (prefix: string) => (prefix + "0".repeat(64)).slice(0, 64);

const model = (
  hash: string,
  modelId: string,
  architecture: string,
  baseModel?: string,
): ParsedModelEvent =>
  ({
    infoHashHex: hash,
    modelId,
    title: modelId,
    type: "model",
    totalSize: 10 * 1024 * 1024 * 1024,
    architecture,
    baseModel,
    files: [
      {
        name: "shard-0.safetensors",
        size: 5 * 1024 * 1024 * 1024,
        sha256: sha64(hash),
      },
    ],
    event: { created_at: 0 } as ParsedModelEvent["event"],
  }) as ParsedModelEvent;

const A = model(H("a"), "owner/alpha", "qwen3");
const B = model(H("b"), "other/beta", "qwen3");

const makeBoard = (models = [A, B]) =>
  createHybridBoard({ models, storage: null, now: () => 1_000_000 });

describe("§3.2 drag-to-breed state machine (CatalogTree seam)", () => {
  it("dragOver()/endDrop() produce a hybrid only after beginDrag", () => {
    const board = makeBoard();
       // control: without beginDrag the board can never spawn a hybrid
    expect(board.draggingHash()).toBeNull();
    expect(board.dragOver(H("b"))).toBeNull();
    expect(board.endDrop()).toBeNull();
    expect(board.hybrids()).toHaveLength(0);
  });

  it("pointerdown begins the drag and a second press keeps the source", () => {
    const board = makeBoard();
    // first press on tree A starts the drag with A as the source
    expect(beginForestDrag(board, H("a"))).toBe(H("a"));
    expect(board.draggingHash()).toBe(H("a"));
    // second press on tree B must NOT overwrite the drag source
    expect(beginForestDrag(board, H("b"))).toBe(H("a"));
    expect(board.draggingHash()).toBe(H("a"));
  });

  it("release on the other tree yields a clickable hybrid spec", () => {
    const board = makeBoard();
    beginForestDrag(board, H("a"));
    const spec = finishForestDrag(board, H("b"));
    expect(spec).not.toBeNull();
    expect(board.hybrids()).toHaveLength(1);
    expect(spec!.parents.map((p) => p.infoHashHex)).toEqual([H("a"), H("b")]);
    // §3.2 acceptance 3: parents link to the real model pages
    expect(spec!.parents[0].href).toBe(`/model/${H("a")}`);
    expect(spec!.parents[1].href).toBe(`/model/${H("b")}`);
    // endDrop cleared the drag state
    expect(board.draggingHash()).toBeNull();
  });

  it("release on the source tree or off-target cancels without spawning", () => {
    const board = makeBoard();
    beginForestDrag(board, H("a"));
    expect(finishForestDrag(board, H("a"))).toBeNull(); // self-drop → plain click
    expect(board.draggingHash()).toBeNull();
    expect(board.hybrids()).toHaveLength(0);
    beginForestDrag(board, H("a"));
    expect(finishForestDrag(board, null)).toBeNull(); // empty-space drop cancels
    expect(board.draggingHash()).toBeNull();
    expect(board.hybrids()).toHaveLength(0);
  });

  it("pressing empty space never starts a drag", () => {
    const board = makeBoard();
    expect(beginForestDrag(board, null)).toBeNull();
    expect(board.draggingHash()).toBeNull();
  });
});

/**
 * Regression guard: the drag-to-breed
 * state machine must work through the REAL pointerdown/pointermove/
 * pointerup handlers (createForestPointerController — the exact handler
 * objects CatalogTree registers on the canvas), not only via the pure
 * beginForestDrag/finishForestDrag seams. Both acceptance paths must
 * spawn a hybrid through HybridBoard.dragOver/endDrop.
 */
describe("§3.2 real pointer-handler drag-to-breed (controller)", () => {
  const posA = { x: 10, y: 20 };
  const posB = { x: 140, y: 110 };

  const makeCtl = (board: ReturnType<typeof makeBoard>) => {
    const treeAt = (x: number, y: number) => {
      if (x === posA.x && y === posA.y) return H("a");
      if (x === posB.x && y === posB.y) return H("b");
      return null; // empty space
    };
    const flown: string[] = [];
    const spawned: import("../lib/forestSocial").HybridTreeSpec[] = [];
    const beaconClicked: import("../lib/forestSocial").HybridTreeSpec[] = [];
    const ctl = createForestPointerController({
      board: () => board,
      treeAt,
      hybridAt: () => null,
      flyToTree: (h) => flown.push(h),
      onHybrid: (s) => spawned.push(s),
      onHybridClick: (s) => beaconClicked.push(s),
    });
    return { ctl, flown, spawned, beaconClicked };
  };

  it("path A: press A → drag to B → release on B spawns a hybrid", () => {
    const board = makeBoard();
    const { ctl, spawned, flown } = makeCtl(board);
    ctl.onPointerDown({ clientX: posA.x, clientY: posA.y });
    ctl.onPointerMove({ clientX: 70, clientY: 60 }); // drag across the scene
    ctl.onPointerUp({ clientX: posB.x, clientY: posB.y }); // moved > 6px
       // the moved release is NO LONGER skipped — the drop resolves the breed
    expect(spawned).toHaveLength(1);
    expect(spawned[0].parents.map((p) => p.infoHashHex)).toEqual([
      H("a"),
      H("b"),
    ]);
    expect(board.hybrids()).toHaveLength(1);
    expect(board.draggingHash()).toBeNull(); // drop cleared the drag state
    expect(flown).toHaveLength(0); // a drag never flies the camera
  });

  it("path B: tap A then tap B breeds through dragOver/endDrop", () => {
    const board = makeBoard();
    const { ctl, spawned, flown } = makeCtl(board);
    // tap A: stationary press+release on A → selection kept, camera flies
    ctl.onPointerDown({ clientX: posA.x, clientY: posA.y });
    ctl.onPointerUp({ clientX: posA.x, clientY: posA.y });
    expect(board.draggingHash()).toBe(H("a")); // selection survives the tap
    expect(flown).toEqual([H("a")]);
    // tap B: stationary release on B drops onto it → hybrid
    ctl.onPointerDown({ clientX: posB.x, clientY: posB.y });
    ctl.onPointerUp({ clientX: posB.x, clientY: posB.y });
    expect(spawned).toHaveLength(1);
    expect(board.hybrids()).toHaveLength(1);
    expect(board.draggingHash()).toBeNull();
  });

  it("drag released on empty space cancels without spawning or flying", () => {
    const board = makeBoard();
    const { ctl, spawned, flown } = makeCtl(board);
    ctl.onPointerDown({ clientX: posA.x, clientY: posA.y });
    ctl.onPointerMove({ clientX: 90, clientY: 90 });
    ctl.onPointerUp({ clientX: 400, clientY: 400 }); // released off-target
    expect(spawned).toHaveLength(0);
    expect(board.draggingHash()).toBeNull();
    expect(flown).toHaveLength(0);
       // a second drag that ends on another tree still works afterwards
    ctl.onPointerDown({ clientX: posA.x, clientY: posA.y });
    ctl.onPointerMove({ clientX: 80, clientY: 80 });
    ctl.onPointerUp({ clientX: posB.x, clientY: posB.y });
    expect(spawned).toHaveLength(1);
  });

  it("tap on empty space cancels a pending selection", () => {
    const board = makeBoard();
    const { ctl, spawned, flown } = makeCtl(board);
    ctl.onPointerDown({ clientX: posA.x, clientY: posA.y });
    ctl.onPointerUp({ clientX: posA.x, clientY: posA.y }); // select A (flies)
    expect(flown).toEqual([H("a")]);
    ctl.onPointerUp({ clientX: 400, clientY: 400 }); // tap empty space
    expect(board.draggingHash()).toBeNull();
    expect(spawned).toHaveLength(0);
    expect(flown).toHaveLength(1); // only the selection tap flew
  });

  it("plain click without a drag flies to the tree", () => {
    const board = makeBoard();
    const { ctl, spawned, flown } = makeCtl(board);
    ctl.onPointerDown({ clientX: posB.x, clientY: posB.y });
    ctl.onPointerUp({ clientX: posB.x, clientY: posB.y });
    expect(flown).toEqual([H("b")]);
    expect(spawned).toHaveLength(0);
  });
});

describe("§3.2 root bridges and pollen particle flows (render seams)", () => {
  it("bridgeCurvePoints samples rootBridgePoint between the two trees", () => {
    const a = { x: 0, y: 5, z: 0 };
    const b = { x: 6, y: 7, z: 2 };
    const pts = bridgeCurvePoints(a, b);
    expect(pts).toHaveLength(13); // segments + 1
    expect(pts[0]).toEqual(a);
    expect(pts[pts.length - 1]).toEqual(b);
       // the Bezier control point sags below both trees (intertwining roots)
    const mid = pts[Math.floor(pts.length / 2)];
    expect(mid.y).toBeLessThan(Math.min(a.y, b.y));
  });

  it("pollenParticleSlots lays out one slot per flow particle", () => {
    const graph: SocialGraph = {
      bridges: [],
      pollen: [
        {
          fromInfoHashHex: H("c"),
          toInfoHashHex: H("d"),
          reason: "architecture",
          particleCount: 5,
        },
        {
          fromInfoHashHex: H("e"),
          toInfoHashHex: H("f"),
          reason: "shared_weights",
          particleCount: 3,
        },
      ],
    };
    const slots = pollenParticleSlots(graph);
    expect(slots).toHaveLength(8);
    const indices = new Set(slots.map((s: PollenSlot) => s.index));
    expect(indices.size).toBe(8); // globally unique wobble phases
    for (const s of slots) {
      expect(s.t).toBeGreaterThanOrEqual(0);
      expect(s.t).toBeLessThan(1);
      expect(s.flowIdx).toBeGreaterThanOrEqual(0);
      expect(s.flowIdx).toBeLessThan(graph.pollen.length);
    }
    expect(slots.filter((s) => s.flowIdx === 0)).toHaveLength(5);
    expect(slots.filter((s) => s.flowIdx === 1)).toHaveLength(3);
  });

  it("forestSocial.graph() output feeds the scene seams end to end", () => {
       // same-family pair → root bridge; compatible cross-family pair → pollen
    const b = makeBoard([
      model(H("a"), "same/family-one", "qwen3"),
      model(H("b"), "same/family-two", "qwen3", "same/family-one"),
      model(H("c"), "other/compatible", "qwen3"),
    ]);
    const graph: SocialGraph = b.graph();
    expect(graph.bridges.length).toBeGreaterThan(0);
    for (const slot of pollenParticleSlots(graph)) {
      expect(slot.index).toBeGreaterThanOrEqual(0);
    }
       // bridge polylines can be built for every bridge pair
    const pos = new Map([[H("a"), { x: 0, y: 4, z: 0 }], [H("b"), { x: 5, y: 6, z: 0 }]]);
    for (const br of graph.bridges) {
      const pa = pos.get(br.aInfoHashHex);
      const pb = pos.get(br.bInfoHashHex);
      if (!pa || !pb) continue;
      expect(bridgeCurvePoints(pa, pb)).toHaveLength(13);
    }
  });
});

describe("§3.10 mine-view dimming seam", () => {
  it("dims non-contributed trees toward 0.15 while active", () => {
    expect(mineViewDimmed(0x00ff00, true, true)).toBe(0x00ff00); // mine untouched
    expect(mineViewDimmed(0x00ff00, false, false)).toBe(0x00ff00); // inactive untouched
    const dimmed = mineViewDimmed(0x00ff00, false, true);
    expect(dimmed).toBe(0x002600); // 0xff * 0.15 ≈ 38 (0x26)
    expect(mineViewDimmed(0x112233, false, true)).toBe(0x030508);
  });
});

describe("OrbitControls suppression during breeding drag (controller)", () => {
  const posA = { x: 10, y: 20 };
  const posB = { x: 140, y: 110 };

  const makeCtl = (board: ReturnType<typeof makeBoard>) => {
    const treeAt = (x: number, y: number) => {
      if (x === posA.x && y === posA.y) return H("a");
      if (x === posB.x && y === posB.y) return H("b");
      return null; // empty space
    };
    const locks: boolean[] = [];
    const spawned: import("../lib/forestSocial").HybridTreeSpec[] = [];
    const ctl = createForestPointerController({
      board: () => board,
      treeAt,
      hybridAt: () => null,
      flyToTree: () => {},
      onHybrid: (s) => spawned.push(s),
      onHybridClick: () => {},
      onDragLockChange: (locked) => locks.push(locked),
    });
    return { ctl, locks, spawned };
  };

  it("drag A → move → release on B: controls locked during the gesture, restored after, breed still spawns", () => {
    const board = makeBoard();
    const { ctl, locks, spawned } = makeCtl(board);
    ctl.onPointerDown({ clientX: posA.x, clientY: posA.y });
    expect(locks).toEqual([true]); // OrbitControls suppressed mid-drag
    ctl.onPointerMove({ clientX: 70, clientY: 60 });
    ctl.onPointerUp({ clientX: posB.x, clientY: posB.y });
    expect(locks).toEqual([true, false]); // restored on pointerup
    expect(spawned).toHaveLength(1);
    expect(board.hybrids()).toHaveLength(1);
    expect(board.draggingHash()).toBeNull();
  });

  it("tap A → tap B breeds with per-gesture lock/unlock (camera free between taps)", () => {
    const board = makeBoard();
    const { ctl, locks, spawned } = makeCtl(board);
    ctl.onPointerDown({ clientX: posA.x, clientY: posA.y });
    ctl.onPointerUp({ clientX: posA.x, clientY: posA.y });
    expect(locks).toEqual([true, false]);
    ctl.onPointerDown({ clientX: posB.x, clientY: posB.y });
    ctl.onPointerUp({ clientX: posB.x, clientY: posB.y });
    expect(locks).toEqual([true, false, true, false]);
    expect(spawned).toHaveLength(1);
    expect(board.hybrids()).toHaveLength(1);
  });

  it("pressing empty space never locks OrbitControls (camera ops unaffected)", () => {
    const board = makeBoard();
    const { ctl, locks } = makeCtl(board);
    ctl.onPointerDown({ clientX: 400, clientY: 400 });
    ctl.onPointerMove({ clientX: 420, clientY: 420 });
    ctl.onPointerUp({ clientX: 430, clientY: 430 });
    expect(locks).toEqual([]);
  });

  it("pointercancel cancels the pending drag and releases the lock", () => {
    const board = makeBoard();
    const { ctl, locks, spawned } = makeCtl(board);
    ctl.onPointerDown({ clientX: posA.x, clientY: posA.y });
    ctl.onPointerCancel();
    expect(locks).toEqual([true, false]);
    expect(board.draggingHash()).toBeNull();
    expect(spawned).toHaveLength(0);
 // a later gesture still breeds
    ctl.onPointerDown({ clientX: posA.x, clientY: posA.y });
    ctl.onPointerUp({ clientX: posB.x, clientY: posB.y });
    expect(spawned).toHaveLength(1);
  });

  it("disableBreeding mode never locks OrbitControls or spawns hybrid orbs on tree-to-tree clicks/drags", () => {
    const board = makeBoard();
    const locks: boolean[] = [];
    const flown: string[] = [];
    const spawned: import("../lib/forestSocial").HybridTreeSpec[] = [];
    const ctl = createForestPointerController({
      disableBreeding: true,
      board: () => board,
      treeAt: (x, y) => {
        if (x === posA.x && y === posA.y) return H("a");
        if (x === posB.x && y === posB.y) return H("b");
        return null;
      },
      hybridAt: () => null,
      flyToTree: (h) => flown.push(h),
      onHybrid: (s) => spawned.push(s),
      onHybridClick: () => {},
      onDragLockChange: (locked) => locks.push(locked),
    });

    // Click tree A, then click tree B — both fly cleanly, zero hybrids, zero orbit locks
    ctl.onPointerDown({ clientX: posA.x, clientY: posA.y });
    ctl.onPointerUp({ clientX: posA.x, clientY: posA.y });
    ctl.onPointerDown({ clientX: posB.x, clientY: posB.y });
    ctl.onPointerUp({ clientX: posB.x, clientY: posB.y });
    // Drag from tree A to tree B — camera orbits freely, zero hybrids, zero fly-to
    ctl.onPointerDown({ clientX: posA.x, clientY: posA.y });
    ctl.onPointerMove({ clientX: 70, clientY: 60 });
    ctl.onPointerUp({ clientX: posB.x, clientY: posB.y });

    expect(locks).toEqual([]);
    expect(spawned).toEqual([]);
    expect(flown).toEqual([H("a"), H("b")]);
  });
});

// keep PollenFlow import referenced for type clarity in future edits
export type _Flow = PollenFlow;