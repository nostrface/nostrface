import { MathUtils, Vector3 } from "three";
import type { ForestSkinId, GalaxySkinId } from "./skins";
import { pollenPoint } from "./forestSocial";

export const SHOTS = 5;
const DURATION = 9;
export interface TourCaption { index: number; key: string; model?: string }
interface Pose {
  center: Vector3;
  angle: number;
  distance: number;
  elevation: number;
}
export type Route = (shot: number, lap: number, progress: number, pose: Pose) => Omit<TourCaption, "index">;

function arc(pose: Pose, angle: number, distance: number, elevation: number) {
  pose.angle = angle;
  pose.distance = distance;
  pose.elevation = elevation;
}

/** Blend in polar coordinates to avoid flying through a subject on opposite-side cuts. */
export class SceneTour {
  private elapsed = 0;
  private shot = 0;
  private angleDelta = 0;
  private entering = true;
  private start = new Vector3();
  private offset = new Vector3();
  private pose: Pose = { center: new Vector3(), angle: 0, distance: 0, elevation: 0 };
  private lastCaption = "";
  active = false;

  restart() {
    this.shot = 0;
    this.elapsed = 0;
    this.entering = true;
    this.lastCaption = "";
    this.active = true;
  }

  next() {
    this.shot++;
    this.reframe();
  }

  reframe() {
    this.elapsed = 0;
    this.entering = true;
  }

  frame(dt: number, position: Vector3, target: Vector3, route: Route,
    caption: (value: TourCaption) => void) {
    if (!this.active) return;
    if (this.elapsed >= DURATION) this.next();
    if (this.entering) {
      this.angleDelta = 0;
      this.start.copy(target);
      this.offset.subVectors(position, target);
      this.entering = false;
    }
    this.elapsed += MathUtils.clamp(dt, 0, 0.12);
    const index = this.shot % SHOTS;
    const p = this.pose;
    const label = route(index, Math.floor(this.shot / SHOTS), Math.min(1, this.elapsed / DURATION), p);
    const id = index + label.key + label.model;
    if (id !== this.lastCaption) {
      this.lastCaption = id;
      caption({index, ...label});
    }
    const blend = MathUtils.smootherstep(this.elapsed, 0, 3.3);
    const startAngle = Math.atan2(this.offset.x, this.offset.z);
    // Unwrap the moving heading through ±π so a tracking shot cannot flip sides.
    const delta = p.angle - startAngle - this.angleDelta;
    this.angleDelta += Math.atan2(Math.sin(delta), Math.cos(delta));
    const angle = startAngle + this.angleDelta * blend;
    const radius = MathUtils.lerp(Math.hypot(this.offset.x, this.offset.z), p.distance, blend);
    const height = MathUtils.lerp(this.offset.y, p.elevation, blend);
    const lift = Math.min(16, this.start.distanceTo(p.center)*0.35) * 4 * blend * (1-blend);
    target.lerpVectors(this.start, p.center, blend);
    position.set(target.x + radius*Math.sin(angle), target.y + height + lift, target.z + radius*Math.cos(angle));
  }
}

interface Site { origin: Vector3; rootLabel: string; height: number; canopyRadius: number; form: string }
export function forestRoute(trees: readonly Site[], links: readonly [Vector3, Vector3][],
  skin: () => ForestSkinId): Route {
  // Feature a different silhouette at each stop before repeating a species.
  const seen = new Set<string>();
  const featured = trees.filter(tree => {
    if (seen.has(tree.form)) return false;
    seen.add(tree.form);
    return true;
  });
  const streams = links.filter(([a,b]) => a.distanceTo(b) > 5 && a.distanceTo(b) < 45);
  return (shot, lap, u, p) => {
    if (shot === 4 || !featured.length) {
      p.center.set(0,4,0);
      arc(p, 1.2+u*0.94, 26+26*u, 18+50*u);
      return {key: "tour.overview"};
    }
    const tree = featured[(lap + (shot === 3 ? 1 : 0)) % featured.length];
    const h = tree.height;
    const r = Math.max(3, tree.canopyRadius);
    p.center.copy(tree.origin);
    if (shot === 0) {
      p.center.y = h * 0.58;
      arc(p, 0.3 + u*1.15, Math.max(11, h*1.65, r*2.4) * (1.32-u*0.32), h*(0.86-u*0.7));
      return { key: "tour.family", model: tree.rootLabel };
    }
    if (shot === 1) {
      // Track across the ground beside the trunk, then rise into the crown.
      const rise = MathUtils.smootherstep(u, 0.66, 1);
      p.center.set(tree.origin.x+1.6, 0.4 + rise*h*0.57, tree.origin.z+1);
      arc(p, 1.6-u*1.55, 5 + rise*r, 0.95 + rise*2);
      return {key: "skin." + skin()};
    }
    if (shot === 2 && streams.length && skin() !== "cyber-mech-forest") {
      const [a,b] = streams[lap % streams.length];
      const point = pollenPoint(a,b,u,0,0);
      p.center.set(point.x,point.y,point.z);
      arc(p, Math.atan2(b.z-a.z, a.x-b.x), 8 + a.distanceTo(b)*0.25, 3);
      return {key: "tour.pollen"};
    }
    p.center.y = h * (0.48 + u*0.35);
    arc(p, 1.7 + 1.4*u, Math.max(r*1.65,7), 1 + u*r);
    return {key: "tour.canopy", model: tree.rootLabel};
  };
}

interface OrbitSite { group: { position: Vector3 }; node: { m: { modelId: string }; health: { seeders: number } } }
export function galaxyRoute(entries: readonly OrbitSite[], skin: () => GalaxySkinId): Route {
  const ranked = [...entries].sort((a,b) => b.node.health.seeders - a.node.health.seeders);
  return (shot, lap, u, p) => {
    p.center.set(0,0,0);
    if (shot === 0) {
      arc(p, 0.2 + u*1.36, 40-31*u, 17-15*u);
      return {key: "tour.core"};
    }
    if ((shot === 1 || shot === 2) && ranked.length) {
      const entry = ranked[lap % ranked.length];
      const pos = entry.group.position;
      p.center.copy(pos);
      const angle = Math.atan2(pos.x,pos.z);
      if (shot === 1 && entry.node.health.seeders > 0) {
        p.center.multiplyScalar(0.15 + u*0.85);
        arc(p, angle + 1.2, 8, 3.5);
        return {key: "tour.packets", model: entry.node.m.modelId};
      }
      arc(p, angle + (shot === 1 ? 2.4-u : 1.4-1.7*u), 11-5*u, 3-u*2);
      return {key: "tour.orbit", model: entry.node.m.modelId};
    }
    if (shot === 3) {
      const id = skin();
      if (id === "orbital-dark") {
        const a = u*0.9;
        p.center.set(34*Math.sin(a), 6*Math.sin(a), 34*Math.cos(a));
        arc(p, a+1.3, 11, 3);
      } else if (id === "nebula") {
        arc(p, 1+u, 34, 20+29*u);
      } else {
        p.center.set(8+12*u,-7,8);
        arc(p, 1.1+u, 14, 8);
      }
      return {key:"skin." + id};
    }
    arc(p, 2+u*0.92, 42+14*u, 7+62*u);
    return {key: "tour.overview"};
  };
}
