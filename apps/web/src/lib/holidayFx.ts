/**
 * Procedural Winter Solstice & New Year Three.js FX for the 3D Model Forest.
 *
 * Standalone renderer mirroring `weatherFx.ts`:
 *  - Gentle 3D camera-wrapped snowfall (`christmas` & `newyear`)
 *  - Radiant starlight crown & warm champagne-gold fairy twinkle on evergreen
 *    Cedar spires (`christmas` & `newyear`)
 *  - Graceful bioluminescent sky starlight bursts (`newyear`, Dec 31 – Jan 3
 *    or `?holiday=newyear`)
 *
 * Allocates zero GPU buffers when `phase === "none"` and disposes every
 * geometry & material cleanly on unmount.
 */
import * as THREE from "three";
import type { HolidayPhase } from "./holidaySeason";

export interface CedarApexTarget {
  x: number;
  y: number;
  z: number;
  radius: number;
}

export interface HolidayFxHandle {
  update(elapsedSec: number, dt: number, cameraPos: THREE.Vector3, isNight: boolean): void;
  setVisible(visible: boolean): void;
  dispose(): void;
}

const SNOW_COUNT = 920;
const SNOW_SPAN = 150;
const SNOW_HEIGHT = 72;

const BURST_SLOTS = 3;
const SPARKS_PER_BURST = 54;
const BURST_CYCLE_SEC = 4.6;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createHolidayFx(opts: {
  scene: THREE.Scene;
  phase: HolidayPhase;
  cedarTops: readonly CedarApexTarget[];
}): HolidayFxHandle {
  const { scene, phase, cedarTops } = opts;

  if (phase === "none") {
    return {
      update() {},
      setVisible() {},
      dispose() {},
    };
  }

  const group = new THREE.Group();
  group.name = `holiday-fx-${phase}`;
  scene.add(group);

  const disposables: { dispose(): void }[] = [];
  const rand = mulberry32(phase === "newyear" ? 20270101 : 20261224);

  /* ---------------------------------------------------------------- */
  /* 1. Gentle camera-wrapped 3D snowfall                             */
  /* ---------------------------------------------------------------- */
  const snowPositions = new Float32Array(SNOW_COUNT * 3);
  const snowSeeds = new Float32Array(SNOW_COUNT * 3); // speed, phase, size
  for (let i = 0; i < SNOW_COUNT; i++) {
    snowPositions[i * 3] = (rand() - 0.5) * SNOW_SPAN;
    snowPositions[i * 3 + 1] = rand() * SNOW_HEIGHT;
    snowPositions[i * 3 + 2] = (rand() - 0.5) * SNOW_SPAN;
    snowSeeds[i * 3] = 2.1 + rand() * 2.6; // fall speed (u/s)
    snowSeeds[i * 3 + 1] = rand() * Math.PI * 2; // sway phase
    snowSeeds[i * 3 + 2] = 0.7 + rand() * 0.9; // size multiplier
  }

  const snowGeo = new THREE.BufferGeometry();
  snowGeo.setAttribute("position", new THREE.BufferAttribute(snowPositions, 3));
  snowGeo.setAttribute("aSeed", new THREE.BufferAttribute(snowSeeds, 3));

  const snowMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uCamX: { value: 0 },
      uCamZ: { value: 0 },
      uNight: { value: 1 },
      uSpan: { value: SNOW_SPAN },
      uHeight: { value: SNOW_HEIGHT },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aSeed;
      uniform float uTime;
      uniform float uCamX;
      uniform float uCamZ;
      uniform float uSpan;
      uniform float uHeight;
      varying float vAlpha;
      varying float vTint;
      void main() {
        float speed = aSeed.x;
        float phase = aSeed.y;
        float sz = aSeed.z;

        // Continuous seamless wrap around the camera so snow always surrounds you
        float y = mod(position.y - uTime * speed, uHeight);
        float driftX = sin(uTime * 0.55 + phase) * 2.6;
        float driftZ = cos(uTime * 0.48 + phase * 1.3) * 2.6;
        float x = mod(position.x + driftX - uCamX + uSpan * 0.5, uSpan) - uSpan * 0.5 + uCamX;
        float z = mod(position.z + driftZ - uCamZ + uSpan * 0.5, uSpan) - uSpan * 0.5 + uCamZ;

        vec4 mv = modelViewMatrix * vec4(x, y, z, 1.0);
        gl_Position = projectionMatrix * mv;
        float dist = max(6.0, -mv.z);
        gl_PointSize = clamp((135.0 * sz) / dist, 1.8, 9.5);

        // Soft fade near ground & top ceiling
        float edgeY = smoothstep(0.0, 5.0, y) * smoothstep(uHeight, uHeight - 8.0, y);
        float farFade = smoothstep(uSpan * 0.52, uSpan * 0.18, length(vec2(x - uCamX, z - uCamZ)));
        vAlpha = edgeY * farFade * (0.55 + 0.35 * sin(uTime * 2.0 + phase));
        vTint = fract(phase * 1.7);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uNight;
      varying float vAlpha;
      varying float vTint;
      void main() {
        vec2 c = gl_PointCoord - 0.5;
        float d = length(c) * 2.0;
        if (d > 1.0) discard;
        float soft = pow(1.0 - d, 1.9);
        vec3 dayCol = vec3(0.97, 0.99, 1.0);
        vec3 nightCol = mix(vec3(0.76, 0.96, 1.0), vec3(1.0, 0.93, 0.78), step(0.78, vTint));
        vec3 col = mix(dayCol, nightCol, uNight);
        gl_FragColor = vec4(col, soft * vAlpha * mix(0.72, 0.88, uNight));
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const snowPoints = new THREE.Points(snowGeo, snowMat);
  snowPoints.frustumCulled = false;
  group.add(snowPoints);
  disposables.push(snowGeo, snowMat);

  /* ---------------------------------------------------------------- */
  /* 2. Starlight crown + warm fairy twinkle on tallest Cedar spires  */
  /* ---------------------------------------------------------------- */
  const featuredCedars = cedarTops.slice(0, 28);
  let fairyMat: THREE.ShaderMaterial | null = null;
  if (featuredCedars.length > 0) {
    const fPos: number[] = [];
    const fCol: number[] = [];
    const fMeta: number[] = []; // size, phase

    const palette = [
      new THREE.Color(0xffe08a), // warm champagne gold
      new THREE.Color(0x64ffef), // pandora ice cyan
      new THREE.Color(0xfff4d4), // starlight white
      new THREE.Color(0xff9ce6), // soft sakura rose
    ];

    for (const c of featuredCedars) {
      // Apex starlight crown right above spire tip
      fPos.push(c.x, c.y + 0.9, c.z);
      fCol.push(1.0, 0.9, 0.56);
      fMeta.push(2.6, rand() * Math.PI * 2);

      // Spiral garland of 10 delicate fairy lights draping around the evergreen tiers
      const lights = 10;
      for (let i = 0; i < lights; i++) {
        const t = (i + 1) / (lights + 1); // 0.09..0.91 down the cone
        const ang = i * 2.15 + c.x * 0.2;
        const r = Math.max(0.7, c.radius * (0.28 + t * 0.72));
        const yOff = -(t * Math.max(3.2, c.radius * 1.9));
        fPos.push(c.x + Math.cos(ang) * r, c.y + yOff, c.z + Math.sin(ang) * r);
        const col = palette[i % palette.length];
        fCol.push(col.r, col.g, col.b);
        fMeta.push(1.05 + (i % 3) * 0.22, rand() * Math.PI * 2);
      }
    }

    const fairyGeo = new THREE.BufferGeometry();
    fairyGeo.setAttribute("position", new THREE.Float32BufferAttribute(fPos, 3));
    fairyGeo.setAttribute("aColor", new THREE.Float32BufferAttribute(fCol, 3));
    fairyGeo.setAttribute("aMeta", new THREE.Float32BufferAttribute(fMeta, 2));

    fairyMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uNight: { value: 1 },
      },
      vertexShader: /* glsl */ `
        attribute vec3 aColor;
        attribute vec2 aMeta;
        uniform float uTime;
        varying vec3 vColor;
        varying float vTwinkle;
        varying float vIsStar;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          float dist = max(5.0, -mv.z);
          float tw = 0.62 + 0.38 * sin(uTime * 2.6 + aMeta.y);
          gl_PointSize = clamp((210.0 * aMeta.x * (0.85 + 0.2 * tw)) / dist, 2.5, 34.0);
          vColor = aColor;
          vTwinkle = tw;
          vIsStar = step(2.0, aMeta.x);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uNight;
        varying vec3 vColor;
        varying float vTwinkle;
        varying float vIsStar;
        void main() {
          vec2 uv = (gl_PointCoord - 0.5) * 2.0;
          float d = length(uv);
          if (d > 1.0) discard;
          float core = exp(-d * d * 7.5);
          // 4-point star flare for the Cedar apex star topper
          float crossFlare = (exp(-abs(uv.x) * 14.0) * exp(-abs(uv.y) * 2.4)
                            + exp(-abs(uv.y) * 14.0) * exp(-abs(uv.x) * 2.4)) * 0.72 * vIsStar;
          float alpha = clamp((core + crossFlare) * vTwinkle * mix(0.55, 1.0, uNight), 0.0, 1.0);
          gl_FragColor = vec4(vColor * (1.0 + crossFlare * 0.5), alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    const fairyPoints = new THREE.Points(fairyGeo, fairyMat);
    group.add(fairyPoints);
    disposables.push(fairyGeo, fairyMat);
  }

  /* ---------------------------------------------------------------- */
  /* 3. Bioluminescent New Year sky starlight bursts (Dec 31 – Jan 3) */
  /* ---------------------------------------------------------------- */
  interface BurstSlot {
    origin: THREE.Vector3;
    dirs: Float32Array;
    speeds: Float32Array;
    cycleOffset: number;
    cycleIdx: number;
    color: THREE.Color;
  }

  let burstPoints: THREE.Points | null = null;
  let burstMat: THREE.ShaderMaterial | null = null;
  let burstPosAttr: THREE.BufferAttribute | null = null;
  let burstColAttr: THREE.BufferAttribute | null = null;
  let burstAlphaAttr: THREE.BufferAttribute | null = null;
  const slots: BurstSlot[] = [];

  if (phase === "newyear") {
    const totalSparks = BURST_SLOTS * SPARKS_PER_BURST;
    const bPos = new Float32Array(totalSparks * 3);
    const bCol = new Float32Array(totalSparks * 3);
    const bAlpha = new Float32Array(totalSparks);

    const burstPalette = [
      new THREE.Color(0x41fff2), // Pandora turquoise
      new THREE.Color(0xffe08a), // champagne gold
      new THREE.Color(0xff80ee), // sakura magenta
      new THREE.Color(0x5effa8), // swarm emerald
    ];

    for (let s = 0; s < BURST_SLOTS; s++) {
      const dirs = new Float32Array(SPARKS_PER_BURST * 3);
      const speeds = new Float32Array(SPARKS_PER_BURST);
      for (let i = 0; i < SPARKS_PER_BURST; i++) {
        // Uniform spherical burst shell
        const u = rand() * 2 - 1;
        const theta = rand() * Math.PI * 2;
        const sinPhi = Math.sqrt(Math.max(0, 1 - u * u));
        dirs[i * 3] = sinPhi * Math.cos(theta);
        dirs[i * 3 + 1] = u;
        dirs[i * 3 + 2] = sinPhi * Math.sin(theta);
        speeds[i] = 9 + rand() * 8;
      }
      slots.push({
        origin: new THREE.Vector3((s - 1) * 48, 52 + s * 6, -45 - s * 18),
        dirs,
        speeds,
        cycleOffset: s * (BURST_CYCLE_SEC / BURST_SLOTS),
        cycleIdx: -1,
        color: burstPalette[s % burstPalette.length].clone(),
      });
    }

    const burstGeo = new THREE.BufferGeometry();
    burstPosAttr = new THREE.BufferAttribute(bPos, 3);
    burstColAttr = new THREE.BufferAttribute(bCol, 3);
    burstAlphaAttr = new THREE.BufferAttribute(bAlpha, 1);
    burstGeo.setAttribute("position", burstPosAttr);
    burstGeo.setAttribute("aColor", burstColAttr);
    burstGeo.setAttribute("aAlpha", burstAlphaAttr);

    burstMat = new THREE.ShaderMaterial({
      uniforms: { uNight: { value: 1 } },
      vertexShader: /* glsl */ `
        attribute vec3 aColor;
        attribute float aAlpha;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          float dist = max(10.0, -mv.z);
          gl_PointSize = clamp(320.0 / dist, 2.5, 16.0);
          vColor = aColor;
          vAlpha = aAlpha;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uNight;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          float d = length(gl_PointCoord - 0.5) * 2.0;
          if (d > 1.0) discard;
          float glow = pow(1.0 - d, 2.2);
          gl_FragColor = vec4(vColor * 1.35, glow * vAlpha * mix(0.42, 0.95, uNight));
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    burstPoints = new THREE.Points(burstGeo, burstMat);
    burstPoints.frustumCulled = false;
    group.add(burstPoints);
    disposables.push(burstGeo, burstMat);
  }

  let visible = true;
  const nyPalette = [
    new THREE.Color(0x41fff2),
    new THREE.Color(0xffe08a),
    new THREE.Color(0xff80ee),
    new THREE.Color(0x5effa8),
  ];

  return {
    update(elapsedSec, _dt, cameraPos, isNight) {
      if (!visible) return;
      const nightVal = isNight ? 1 : 0;
      snowMat.uniforms.uTime.value = elapsedSec;
      snowMat.uniforms.uCamX.value = cameraPos.x;
      snowMat.uniforms.uCamZ.value = cameraPos.z;
      snowMat.uniforms.uNight.value = nightVal;

      if (fairyMat) {
        fairyMat.uniforms.uTime.value = elapsedSec;
        fairyMat.uniforms.uNight.value = nightVal;
      }

      if (burstPoints && burstMat && burstPosAttr && burstColAttr && burstAlphaAttr) {
        burstMat.uniforms.uNight.value = nightVal;
        const posArr = burstPosAttr.array as Float32Array;
        const colArr = burstColAttr.array as Float32Array;
        const alpArr = burstAlphaAttr.array as Float32Array;

        for (let s = 0; s < slots.length; s++) {
          const slot = slots[s];
          const tRaw = elapsedSec + slot.cycleOffset;
          const cyc = Math.floor(tRaw / BURST_CYCLE_SEC);
          const age = tRaw - cyc * BURST_CYCLE_SEC; // 0..BURST_CYCLE_SEC

          // Respawn burst center on each new cycle around the sky dome ahead of camera
          if (cyc !== slot.cycleIdx) {
            slot.cycleIdx = cyc;
            const ang = (cyc * 1.618 + s * 2.1) % (Math.PI * 2);
            const dist = 56 + ((cyc * 17 + s * 13) % 34);
            slot.origin.set(
              cameraPos.x + Math.cos(ang) * dist,
              46 + ((cyc * 11 + s * 7) % 24),
              cameraPos.z + Math.sin(ang) * dist,
            );
            slot.color.copy(nyPalette[(cyc + s) % nyPalette.length]);
          }

          // First 0.8s quiet pause, next 2.9s graceful bloom + gravity drift
          const activeAge = age - 0.7;
          const baseIdx = s * SPARKS_PER_BURST;
          if (activeAge < 0 || activeAge > 3.1) {
            for (let i = 0; i < SPARKS_PER_BURST; i++) alpArr[baseIdx + i] = 0;
            continue;
          }

          const drag = 1 - Math.exp(-activeAge * 1.45);
          const fade = Math.sin(Math.min(1, activeAge / 0.25) * Math.PI * 0.5) * Math.pow(Math.max(0, 1 - activeAge / 3.1), 1.6);
          const gravityDrop = 2.4 * activeAge * activeAge;

          for (let i = 0; i < SPARKS_PER_BURST; i++) {
            const idx = baseIdx + i;
            const r = slot.speeds[i] * drag * 1.15;
            posArr[idx * 3] = slot.origin.x + slot.dirs[i * 3] * r;
            posArr[idx * 3 + 1] = slot.origin.y + slot.dirs[i * 3 + 1] * r - gravityDrop;
            posArr[idx * 3 + 2] = slot.origin.z + slot.dirs[i * 3 + 2] * r;

            const shimmer = 0.75 + 0.25 * Math.sin(elapsedSec * 9.0 + i * 1.7);
            colArr[idx * 3] = slot.color.r;
            colArr[idx * 3 + 1] = slot.color.g;
            colArr[idx * 3 + 2] = slot.color.b;
            alpArr[idx] = fade * shimmer;
          }
        }

        burstPosAttr.needsUpdate = true;
        burstColAttr.needsUpdate = true;
        burstAlphaAttr.needsUpdate = true;
      }
    },
    setVisible(v) {
      visible = v;
      group.visible = v;
    },
    dispose() {
      scene.remove(group);
      for (const d of disposables) d.dispose();
    },
  };
}
