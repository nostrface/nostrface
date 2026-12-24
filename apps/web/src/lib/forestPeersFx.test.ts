import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { createForestPeersFx, FOREST_PEERS_ROOT_NAME } from "./forestPeersFx";
import type { CoopPeer } from "./multiplayer";

function makePeer(sid: string, pos: [number, number, number], scene: "forest" | "galaxy" = "forest"): CoopPeer {
  return { sid, pos, scene, lastUpdateMs: 1000, groupId: null };
}

describe("forestPeersFx (live 3D forest travelers)", () => {
  it("spawns forest peers, ignores galaxy peers, and smoothly lerps movement", () => {
    const scene = new THREE.Scene();
    const fx = createForestPeersFx({ scene, daylight: false });

    expect(scene.getObjectByName(FOREST_PEERS_ROOT_NAME)).toBeTruthy();

    fx.syncPeers([
      makePeer("peer-alpha", [10, 4, -8], "forest"),
      makePeer("peer-galaxy", [1, 2, 3], "galaxy"),
    ]);
    expect(fx.peerCount()).toBe(1);
    expect(fx.peerPosition("peer-alpha")).toEqual([10, 4, -8]);
    expect(fx.peerPosition("peer-galaxy")).toBeNull();

    // Move target and step simulation: should smoothly interpolate partway, not teleport
    fx.syncPeers([makePeer("peer-alpha", [30, 6, -8], "forest")]);
    fx.update(0.1);
    const mid = fx.peerPosition("peer-alpha")!;
    expect(mid[0]).toBeGreaterThan(10);
    expect(mid[0]).toBeLessThan(30);

    // After enough time, converges closely to target
    for (let i = 0; i < 40; i++) fx.update(0.05);
    const end = fx.peerPosition("peer-alpha")!;
    expect(end[0]).toBeCloseTo(30, 1);

    fx.dispose();
    expect(scene.getObjectByName(FOREST_PEERS_ROOT_NAME)).toBeUndefined();
  });

  it("fades out departed peers cleanly and expires wave light-ripple pulses", () => {
    const scene = new THREE.Scene();
    const fx = createForestPeersFx({ scene, daylight: true });
    const root = scene.getObjectByName(FOREST_PEERS_ROOT_NAME)!;

    fx.syncPeers([makePeer("peer-beta", [5, 0.2, 5], "forest")]);
    // Height clamped >= 1.5 so ground-level explorers hover cleanly above terrain
    expect(fx.peerPosition("peer-beta")![1]).toBe(1.5);

    fx.triggerPulse([5, 3, 5], [0.2, 1, 0.6]);
    const childrenWithPulse = root.children.length;
    expect(childrenWithPulse).toBeGreaterThanOrEqual(3); // avatar group + ring + flare

    // Peer leaves -> immediate peerCount drops to 0, mesh fades & removes after >0.85s
    fx.syncPeers([]);
    expect(fx.peerCount()).toBe(0);
    for (let i = 0; i < 25; i++) fx.update(0.08); // 2.0s elapsed -> avatar + pulse both disposed
    expect(root.children.length).toBe(0);

    fx.setDaylight(false);
    fx.dispose();
  });
});
