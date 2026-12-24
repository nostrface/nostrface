/**
 * Live 3D Forest Explorers FX — renders other live visitors gliding/walking
 * through the 3D Weight Forest as luminous *Journey*-style lantern wisps.
 *
 * Driven by ephemeral Nostr presence (`kind:20013`) & wave pulses (`kind:20015`)
 * from `lib/multiplayer.ts`. Zero network I/O, zero external assets, clean GPU
 * teardown on peer departure or scene unmount.
 */
import * as THREE from "three";
import { peerCallsign, peerColor, type CoopPeer } from "./multiplayer";

export const FOREST_PEERS_ROOT_NAME = "forestPeersFx";

const TRAIL_LEN = 18;
const FADE_IN_SEC = 0.6;
const FADE_OUT_SEC = 0.85;
const LERP_SPEED = 4.8;
const PULSE_LIFETIME_SEC = 1.65;
const MAX_ACTIVE_PULSES = 12;

export interface ForestPeersFxRefs {
  scene: THREE.Scene;
  daylight?: boolean;
}

export interface ForestPeersFx {
  /** Sync latest remote peer snapshots (filters to `scene === "forest"`). */
  syncPeers(peers: readonly CoopPeer[]): void;
  /** Spawn an expanding luminous light-ripple ring at `pos` with RGB color. */
  triggerPulse(pos: [number, number, number], rgb?: [number, number, number]): void;
  /** Switch blending/opacity between Pandora Night and Sunlit Forest. */
  setDaylight(daylight: boolean): void;
  /** Advance smooth lerping, walking bob, firefly trails, fades, and pulses. */
  update(dtSec: number): void;
  /** Number of active (non-departed) remote travelers currently rendered. */
  peerCount(): number;
  /** Current smoothed world position of a remote traveler (for fly-to / tests). */
  peerPosition(sid: string): [number, number, number] | null;
  /** Free all Three.js geometries, materials, textures, and remove root group. */
  dispose(): void;
}

function makeRadialGlowTexture(): THREE.DataTexture {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  const half = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x - half + 0.5) / half;
      const dy = (y - half + 0.5) / half;
      const r = Math.min(1, Math.sqrt(dx * dx + dy * dy));
      const core = Math.pow(Math.max(0, 1 - r), 2.2);
      const halo = Math.pow(Math.max(0, 1 - r), 4.5);
      const a = Math.min(1, core * 0.72 + halo * 0.55);
      const idx = (y * size + x) * 4;
      data[idx] = 255;
      data[idx + 1] = 255;
      data[idx + 2] = 255;
      data[idx + 3] = Math.round(a * 255);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.needsUpdate = true;
  return tex;
}

function makeCallsignTexture(label: string, rgb: [number, number, number]): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 64;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    const r = Math.round(rgb[0] * 255);
    const g = Math.round(rgb[1] * 255);
    const b = Math.round(rgb[2] * 255);

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    // Pill backdrop
    const padX = 20;
    const padY = 12;
    const w = canvas.width - padX * 2;
    const h = canvas.height - padY * 2;
    const rad = h / 2;
    ctx.beginPath();
    ctx.moveTo(padX + rad, padY);
    ctx.lineTo(padX + w - rad, padY);
    ctx.quadraticCurveTo(padX + w, padY, padX + w, padY + rad);
    ctx.lineTo(padX + w, padY + h - rad);
    ctx.quadraticCurveTo(padX + w, padY + h, padX + w - rad, padY + h);
    ctx.lineTo(padX + rad, padY + h);
    ctx.quadraticCurveTo(padX, padY + h, padX, padY + h - rad);
    ctx.lineTo(padX, padY + rad);
    ctx.quadraticCurveTo(padX, padY, padX + rad, padY);
    ctx.closePath();
    ctx.fillStyle = "rgba(6, 14, 22, 0.72)";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.75)`;
    ctx.stroke();

    // Glowing dot
    ctx.beginPath();
    ctx.arc(padX + 22, canvas.height / 2, 5.5, 0, Math.PI * 2);
    ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
    ctx.fill();

    // Label
    ctx.font = "600 22px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle = "#f1f5f9";
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillText(label, padX + 36, canvas.height / 2 + 1);

    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    return tex;
  } catch {
    return null;
  }
}

interface PeerAvatar {
  sid: string;
  rgb: [number, number, number];
  group: THREE.Group;
  bodyGroup: THREE.Group;
  coreMesh: THREE.Mesh;
  coreMat: THREE.MeshBasicMaterial;
  haloSprite: THREE.Sprite;
  haloMat: THREE.SpriteMaterial;
  groundRing: THREE.Mesh;
  groundRingMat: THREE.MeshBasicMaterial;
  labelSprite: THREE.Sprite | null;
  labelMat: THREE.SpriteMaterial | null;
  labelTex: THREE.CanvasTexture | null;
  trailPoints: THREE.Points;
  trailGeo: THREE.BufferGeometry;
  trailMat: THREE.PointsMaterial;
  trailPos: Float32Array;
  trailHead: number;
  trailAccum: number;
  current: THREE.Vector3;
  target: THREE.Vector3;
  age: number;
  leaving: boolean;
  leaveElapsed: number;
  phase: number;
}

interface ActivePulse {
  ring: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  flare: THREE.Sprite;
  flareMat: THREE.SpriteMaterial;
  elapsed: number;
}

function clampExplorerPos(pos: readonly [number, number, number]): THREE.Vector3 {
  return new THREE.Vector3(pos[0], Math.max(1.5, pos[1]), pos[2]);
}

export function createForestPeersFx({ scene, daylight: initialDaylight = false }: ForestPeersFxRefs): ForestPeersFx {
  let daylight = initialDaylight;
  let disposed = false;

  const root = new THREE.Group();
  root.name = FOREST_PEERS_ROOT_NAME;
  scene.add(root);

  const glowTex = makeRadialGlowTexture();
  const coreGeo = new THREE.OctahedronGeometry(0.46, 1);
  const groundRingGeo = new THREE.RingGeometry(0.65, 1.08, 28);
  groundRingGeo.rotateX(-Math.PI / 2);
  const pulseRingGeo = new THREE.RingGeometry(0.85, 1.15, 48);
  pulseRingGeo.rotateX(-Math.PI / 2);

  const avatars = new Map<string, PeerAvatar>();
  const pulses: ActivePulse[] = [];

  function applyThemeToAvatar(av: PeerAvatar, alpha: number): void {
    const blending = daylight ? THREE.NormalBlending : THREE.AdditiveBlending;
    av.coreMat.opacity = Math.min(1, alpha * 0.96);
    av.haloMat.blending = blending;
    av.haloMat.opacity = Math.min(1, alpha * (daylight ? 0.55 : 0.85));
    av.groundRingMat.blending = blending;
    av.groundRingMat.opacity = Math.min(1, alpha * (daylight ? 0.45 : 0.55));
    av.trailMat.blending = blending;
    av.trailMat.opacity = Math.min(1, alpha * (daylight ? 0.65 : 0.82));
    if (av.labelMat) av.labelMat.opacity = Math.min(1, alpha * 0.9);
  }

  function spawnAvatar(peer: CoopPeer): PeerAvatar {
    const rgb = peerColor(peer.sid);
    const color = new THREE.Color(rgb[0], rgb[1], rgb[2]);
    const startPos = clampExplorerPos(peer.pos);

    const group = new THREE.Group();
    const bodyGroup = new THREE.Group();
    bodyGroup.position.copy(startPos);
    group.add(bodyGroup);

    // 1. Luminous crystal-lantern wisp body
    const coreMat = new THREE.MeshBasicMaterial({
      color: color.clone().lerp(new THREE.Color(0xffffff), 0.35),
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const coreMesh = new THREE.Mesh(coreGeo, coreMat);
    coreMesh.scale.set(0.85, 1.25, 0.85);
    bodyGroup.add(coreMesh);

    // 2. Soft outer lantern aura
    const haloMat = new THREE.SpriteMaterial({
      map: glowTex,
      color,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: daylight ? THREE.NormalBlending : THREE.AdditiveBlending,
    });
    const haloSprite = new THREE.Sprite(haloMat);
    haloSprite.scale.set(4.6, 4.6, 1);
    bodyGroup.add(haloSprite);

    // 3. Floating anonymous callsign badge (`wisp-XXXX`)
    const labelTex = makeCallsignTexture(peerCallsign(peer.sid), rgb);
    let labelMat: THREE.SpriteMaterial | null = null;
    let labelSprite: THREE.Sprite | null = null;
    if (labelTex) {
      labelMat = new THREE.SpriteMaterial({
        map: labelTex,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      labelSprite = new THREE.Sprite(labelMat);
      labelSprite.position.set(0, 1.85, 0);
      labelSprite.scale.set(4.2, 1.05, 1);
      bodyGroup.add(labelSprite);
    }

    // 4. Ground presence light ring directly below explorer
    const groundRingMat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: daylight ? THREE.NormalBlending : THREE.AdditiveBlending,
    });
    const groundRing = new THREE.Mesh(groundRingGeo, groundRingMat);
    groundRing.position.set(startPos.x, 0.08, startPos.z);
    group.add(groundRing);

    // 5. Trailing firefly wake
    const trailPos = new Float32Array(TRAIL_LEN * 3);
    for (let i = 0; i < TRAIL_LEN; i++) {
      trailPos[i * 3] = startPos.x;
      trailPos[i * 3 + 1] = startPos.y;
      trailPos[i * 3 + 2] = startPos.z;
    }
    const trailGeo = new THREE.BufferGeometry();
    trailGeo.setAttribute("position", new THREE.BufferAttribute(trailPos, 3));
    const trailMat = new THREE.PointsMaterial({
      color,
      map: glowTex,
      size: 0.95,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: daylight ? THREE.NormalBlending : THREE.AdditiveBlending,
    });
    const trailPoints = new THREE.Points(trailGeo, trailMat);
    trailPoints.frustumCulled = false;
    group.add(trailPoints);

    root.add(group);
    const av: PeerAvatar = {
      sid: peer.sid,
      rgb,
      group,
      bodyGroup,
      coreMesh,
      coreMat,
      haloSprite,
      haloMat,
      groundRing,
      groundRingMat,
      labelSprite,
      labelMat,
      labelTex,
      trailPoints,
      trailGeo,
      trailMat,
      trailPos,
      trailHead: 0,
      trailAccum: 0,
      current: startPos.clone(),
      target: startPos.clone(),
      age: 0,
      leaving: false,
      leaveElapsed: 0,
      phase: (peer.sid.charCodeAt(0) || 1) * 0.37,
    };
    avatars.set(peer.sid, av);
    return av;
  }

  function destroyAvatar(av: PeerAvatar): void {
    root.remove(av.group);
    av.coreMat.dispose();
    av.haloMat.dispose();
    av.groundRingMat.dispose();
    av.labelMat?.dispose();
    av.labelTex?.dispose();
    av.trailGeo.dispose();
    av.trailMat.dispose();
    avatars.delete(av.sid);
  }

  function destroyPulse(p: ActivePulse): void {
    root.remove(p.ring);
    root.remove(p.flare);
    p.ringMat.dispose();
    p.flareMat.dispose();
  }

  return {
    syncPeers(peers) {
      if (disposed) return;
      const activeIds = new Set<string>();
      for (const peer of peers) {
        if (peer.scene !== "forest") continue;
        activeIds.add(peer.sid);
        const existing = avatars.get(peer.sid);
        if (existing) {
          existing.target.copy(clampExplorerPos(peer.pos));
          existing.leaving = false;
          existing.leaveElapsed = 0;
        } else {
          spawnAvatar(peer);
        }
      }
      for (const [sid, av] of avatars) {
        if (!activeIds.has(sid) && !av.leaving) {
          av.leaving = true;
          av.leaveElapsed = 0;
        }
      }
    },

    triggerPulse(pos, rgb = [0.22, 1, 0.55]) {
      if (disposed) return;
      if (pulses.length >= MAX_ACTIVE_PULSES) {
        const oldest = pulses.shift();
        if (oldest) destroyPulse(oldest);
      }
      const color = new THREE.Color(rgb[0], rgb[1], rgb[2]);
      const p = clampExplorerPos(pos);
      const blending = daylight ? THREE.NormalBlending : THREE.AdditiveBlending;

      const ringMat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending,
      });
      const ring = new THREE.Mesh(pulseRingGeo, ringMat);
      ring.position.set(p.x, Math.max(0.2, p.y - 0.8), p.z);
      root.add(ring);

      const flareMat = new THREE.SpriteMaterial({
        map: glowTex,
        color,
        transparent: true,
        opacity: 0.95,
        depthWrite: false,
        blending,
      });
      const flare = new THREE.Sprite(flareMat);
      flare.position.copy(p);
      flare.scale.set(3.5, 3.5, 1);
      root.add(flare);

      pulses.push({ ring, ringMat, flare, flareMat, elapsed: 0 });
    },

    setDaylight(nextDaylight) {
      daylight = nextDaylight;
      for (const av of avatars.values()) {
        const alpha = av.leaving
          ? Math.max(0, 1 - av.leaveElapsed / FADE_OUT_SEC)
          : Math.min(1, av.age / FADE_IN_SEC);
        applyThemeToAvatar(av, alpha);
      }
    },

    update(dtSec) {
      if (disposed) return;
      const dt = Math.max(0, Math.min(0.1, dtSec));

      // 1. Update traveler avatars
      const toRemove: PeerAvatar[] = [];
      for (const av of avatars.values()) {
        av.age += dt;
        const lerpAlpha = 1 - Math.exp(-LERP_SPEED * dt);
        const prevX = av.current.x;
        const prevZ = av.current.z;
        av.current.lerp(av.target, lerpAlpha);

        const speed = dt > 1e-4 ? Math.hypot(av.current.x - prevX, av.current.z - prevZ) / dt : 0;
        const walkFactor = Math.min(1, speed / 6);
        const bobFreq = 2.4 + walkFactor * 4.2;
        const bobAmp = 0.16 + walkFactor * 0.22;
        const bobY = Math.sin(av.age * bobFreq + av.phase) * bobAmp;

        av.bodyGroup.position.set(av.current.x, av.current.y + bobY, av.current.z);
        av.coreMesh.rotation.y += dt * (1.1 + walkFactor * 2.0);
        const pulseScale = 1 + Math.sin(av.age * 3.1 + av.phase) * 0.08;
        av.haloSprite.scale.set(4.6 * pulseScale, 4.6 * pulseScale, 1);

        // Ground light ring tracks horizontal footprint and pulses gently
        av.groundRing.position.set(av.current.x, 0.08, av.current.z);
        const ringScale = 1 + Math.sin(av.age * 2.2 + av.phase) * 0.14 + walkFactor * 0.2;
        av.groundRing.scale.set(ringScale, 1, ringScale);

        // Record firefly trail sample ~14 Hz
        av.trailAccum += dt;
        if (av.trailAccum >= 0.07) {
          av.trailAccum = 0;
          av.trailHead = (av.trailHead + 1) % TRAIL_LEN;
          const idx = av.trailHead * 3;
          av.trailPos[idx] = av.current.x + (Math.sin(av.age * 7 + av.phase) * 0.18);
          av.trailPos[idx + 1] = av.current.y + bobY * 0.5;
          av.trailPos[idx + 2] = av.current.z + (Math.cos(av.age * 6 + av.phase) * 0.18);
          (av.trailGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
        }

        let alpha = Math.min(1, av.age / FADE_IN_SEC);
        if (av.leaving) {
          av.leaveElapsed += dt;
          alpha *= Math.max(0, 1 - av.leaveElapsed / FADE_OUT_SEC);
          if (av.leaveElapsed >= FADE_OUT_SEC) toRemove.push(av);
        }
        applyThemeToAvatar(av, alpha);
      }
      for (const av of toRemove) destroyAvatar(av);

      // 2. Update expanding wave light ripples
      for (let i = pulses.length - 1; i >= 0; i--) {
        const p = pulses[i];
        p.elapsed += dt;
        const progress = p.elapsed / PULSE_LIFETIME_SEC;
        if (progress >= 1) {
          destroyPulse(p);
          pulses.splice(i, 1);
          continue;
        }
        const eased = 1 - Math.pow(1 - progress, 3);
        const radius = 1 + eased * 18;
        p.ring.scale.set(radius, 1, radius);
        p.ringMat.opacity = (1 - progress) * (daylight ? 0.65 : 0.9);
        const flareScale = 3.5 + eased * 8;
        p.flare.scale.set(flareScale, flareScale, 1);
        p.flare.position.y += dt * 1.4;
        p.flareMat.opacity = Math.max(0, (1 - progress * 1.35) * 0.85);
      }
    },

    peerCount() {
      let n = 0;
      for (const av of avatars.values()) {
        if (!av.leaving) n++;
      }
      return n;
    },

    peerPosition(sid) {
      const av = avatars.get(sid);
      if (!av || av.leaving) return null;
      return [av.current.x, av.current.y, av.current.z];
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      for (const av of [...avatars.values()]) destroyAvatar(av);
      for (const p of pulses) destroyPulse(p);
      pulses.length = 0;
      coreGeo.dispose();
      groundRingGeo.dispose();
      pulseRingGeo.dispose();
      glowTex.dispose();
      scene.remove(root);
    },
  };
}
