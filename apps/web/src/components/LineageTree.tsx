import { useTreeOrbit } from "./useTreeOrbit";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { OrthographicCamera, Vector3 } from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { lineageTree, type ModelLineage } from "../lib/lineage";
import { tCount, useT } from "../lib/i18n";

const colors = { base: "#73ffbf", derivative: "#70caff", quant: "#d2a0ff" };
const stars = Array.from({ length: 320 }, (_, i) => (
  <circle key={i} cx={Math.abs(Math.sin(i * 27)) * 1000 % 600}
    cy={Math.abs(Math.cos(i * 13)) * 1300 % 460} r={i % 8 ? .55 : 1} />
));

// A sparse equatorial ring keeps the orbit visible even for a single vertical branch.
const dust = Array.from({ length: 144 }, (_, i) => {
  const angle = i * Math.PI / 72;
  const radius = 213 + Math.sin(i * 31) * 7;
  return new Vector3(radius * Math.cos(angle), 3 * Math.sin(i * 13), radius * Math.sin(angle));
});

export default function LineageTree({ lineage }: { lineage: ModelLineage }) {
  const t = useT();
  const { branches, current } = useMemo(() => lineageTree(lineage), [lineage]);
  const [paused, setPaused] = useState(false);
  const [hash, select] = useState<string | null>(null);
  const selected = branches.findIndex(b => (b.node?.model.infoHashHex ?? "external") === hash);
  const active = selected < 0 ? current : selected;
  const focus = branches[active];
  const viewport = useRef<SVGSVGElement>(null);
  const orbit = useRef<OrbitControls | null>(null);
  const singleTier = branches.every(b => b.level === 0);
  const camera = useMemo(() => {
    const c = new OrthographicCamera(-300, 300, 230, -230, 1, 3000);
    c.position.set(0, singleTier ? 680 : 280, 900);
    c.lookAt(0, 0, 0);
    c.updateMatrixWorld();
    return c;
  }, [singleTier]);
  const [, redraw] = useState(0);
  useEffect(() => {
    const controls = new OrbitControls(camera, viewport.current!);
    controls.enablePan = false;
    controls.minZoom = .65;
    controls.maxZoom = 4;
    controls.minPolarAngle = .4;
    controls.maxPolarAngle = Math.PI - .4;
    controls.addEventListener("change", () => {
      camera.updateMatrixWorld();
      redraw(n => n + 1);
    });
    orbit.current = controls;
    return () => controls.dispose();
  }, [camera]);

  useTreeOrbit(orbit, paused, camera);

  // Spread each generation around a tilted ellipse. Offset rings so children
  // remain visible behind their parents when orbiting.
  const positions = useMemo(() => {
    const depth = Math.max(...branches.map(b => b.level));
    return branches.map((b, i) => {
      const peers = branches.flatMap((other, j) => other.level === b.level ? [j] : []);
      const angle = Math.PI * 2 * peers.indexOf(i) / peers.length + b.level * .37;
      const r = peers.length === 1 ? 0 : Math.min(226, 80 + peers.length * 22);
      const y = depth ? (0.5 - b.level / depth) * 260 : 0;
      return new Vector3(Math.cos(angle) * r, y,
        Math.sin(angle) * r);
    });
  }, [branches]);
  const project = (p: Vector3) => {
    const v = p.clone().project(camera);
    return { x: 300 + 300 * v.x, y: 230 - 230 * v.y, z: v.z };
  };
  const points = positions.map(project);
  const down = useRef<[number, number, number] | null>(null);
  let root = current;
  while (branches[root].parent >= 0) root = branches[root].parent;
  return (
    <div className="overflow-hidden rounded-lg border border-edge bg-[#05131b] font-mono text-xs text-slate-200">
      <div className="flex flex-wrap items-center gap-3 px-4 pt-4">
        {Object.entries(colors).map(([role, color]) => (
          <span key={role} style={{ color }}>● {t(`detail.tree.role.${role}`)}</span>
        ))}
        <button className="ml-auto underline motion-reduce:hidden" onClick={() => setPaused(!paused)}>
          {paused ? t("detail.tree.resume") : t("detail.tree.pause")}
        </button>
        <button className="underline" onClick={() => orbit.current?.reset()}>{t("detail.tree.reset")}</button>
      </div>
      <svg data-motion={paused ? "off" : "on"} ref={viewport} viewBox="0 0 600 460" className="mx-auto w-full max-w-[680px] cursor-grab active:cursor-grabbing"
        aria-label={t("detail.tree.aria")} onPointerDownCapture={e => {
          const index = (e.target as Element).closest("[data-index]")?.getAttribute("data-index");
          down.current = e.isPrimary && index != null ? [e.clientX, e.clientY, Number(index)] : null;
        }}
        onPointerUpCapture={e => {
          const start = down.current;
          down.current = null;
          if (start && Math.hypot(e.clientX - start[0], e.clientY - start[1]) < 6) {
            select(branches[start[2]].node?.model.infoHashHex ?? "external");
          }
        }}>
        <defs>
          <radialGradient id="lineage-halo">
            <stop stopColor="#38daca" stopOpacity=".14" />
            <stop offset="1" stopColor="#38daca" stopOpacity="0" />
          </radialGradient>
        </defs>
        <rect width="600" height="460" fill="url(#lineage-halo)" />
        <g fill="#98dfeb" opacity=".45">{stars}</g>
        <g fill="#79dfd8" pointerEvents="none">
          {dust.map((p, i) => {
            const { x, y } = project(p);
            return <circle key={i} cx={x} cy={y} opacity={i % 9 ? .24 : .65} r={i % 9 ? .75 : 1.6} />;
          })}
        </g>
        {branches.map(({ parent }, i) => {
          if (parent < 0 && i === root) return null;
          const from = points[parent < 0 ? current : parent];
          const to = points[i];
          const mid = (from.y + to.y) / 2;
          const d = `M${from.x},${from.y} C${from.x},${mid} ${to.x},${mid} ${to.x},${to.y}`;
          return (
            <g key={i} fill="none">
              <path stroke={parent < 0 ? "#97b6c8" : "#61ebc0"}
                strokeWidth={active === i || active === parent ? 2 : 1.2}
                strokeDasharray={parent < 0 ? "3 6" : undefined} d={d} />
              {parent >= 0 && (
                <path className="lineage-spark" d={d} pathLength="100" stroke="#ecfff8"
                  strokeWidth="3" strokeLinecap="round" strokeDasharray="4 96"
                  style={{ animationDelay: `${-i * .63}s` }} />
              )}
            </g>
          );
        })}
        {points.map((_, i) => i).sort((a, b) => points[b].z - points[a].z).map(i => {
          const { node, id } = branches[i];
          const { x, y } = points[i];
          const color = node ? colors[node.role] : "#ffcf85";
          const choose = () => select(node?.model.infoHashHex ?? "external");
          const name = id.split("/").pop()!;
          return (
            <g key={i} data-index={i} transform={`translate(${x} ${y})`} role="button" tabIndex={0}
              aria-label={id} aria-pressed={active === i} className="cursor-pointer"
              onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); choose(); } }}>
              <title>{id}</title>
              <circle className={active === i ? "lineage-pulse" : undefined} r="22" fill={color} opacity=".08" />
              <circle r="14" fill={color} opacity=".2" />
              {active === i && <circle r="17" fill="none" stroke="white" />}
              <circle r={current === i ? 10 : 7} fill={color} />
              <circle r="3" fill="white" />
              {(active === i || branches.length <= 5) && (
                <text y="34" x={Math.max(95 - x, Math.min(505 - x, 0))} textAnchor="middle"
                  pointerEvents="none" fill={color} stroke="#05131b" strokeWidth="4" paintOrder="stroke">
                  {name.length > 24 ? name.slice(0, 11) + "…" + name.slice(-12) : name}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <div className="px-4 pb-3 text-[11px] text-slate-400">
        {t("detail.tree.help")}
      </div>
      <div className="space-y-2 border-t border-white/15 bg-white/5 p-4">
        <select aria-label={t("detail.tree.inspect")} className="ow-select w-full" value={active}
          onChange={e => select(branches[Number(e.target.value)].node?.model.infoHashHex ?? "external")}>
          {branches.map(({ id }, i) => <option key={i} value={i}>{id}</option>)}
        </select>
        <div className="break-all">{focus.id}</div>
        {!focus.node ? t("detail.tree.external") : focus.node.isCurrent ? t("detail.tree.current") : (
          <Link className="text-emerald-300 underline" to={`/model/${focus.node.model.infoHashHex}#lineage`}>{t("detail.tree.open")}</Link>
        )}
        {!!focus.node?.sharedWeightFiles && <span> · {tCount("detail.tree.shared", focus.node.sharedWeightFiles)}</span>}
      </div>
    </div>
  );
}
