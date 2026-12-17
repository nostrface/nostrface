import type { SkinId } from "./skins";

interface Arrangement {
  bpm: number;
  swing: number;
  wave: "sine" | "triangle";
  attack: number;
  decay: number;
  // Two eight-step phrases, indexed into the major pentatonic scale. -1 is a rest.
  melody: readonly number[];
}

// The short notes leave space for selection chimes and the spatial layer.
export const arrangements: Record<SkinId, Arrangement> = {
  "sunlit-forest": { // Bouncy wooden mallets
    bpm: 106, swing: 0.12, wave: "sine", attack: 0.007, decay: 0.74,
    melody: [2,3,5,-1,4,3,2,-1, 1,-1,2,4,3,-1,0,-1],
  },
  "pandora-night": { // Glass bells
    bpm: 86, swing: 0, wave: "sine", attack: 0.036, decay: 0.99,
    melody: [3,-1,5,6,-1,4,5,-1, 7,-1,6,-1,3,4,5,-1],
  },
  "cyber-mech-forest": { // Syncopated synth
    bpm: 126, swing: 0.04, wave: "triangle", attack: 0.006, decay: 0.61,
    melody: [0,5,-1,3,2,-1,4,5, 1,6,4,-1,3,2,-1,3],
  },
  "abyss-coral-forest": { // Rolling marimba
    bpm: 98, swing: 0.24, wave: "sine", attack: 0.012, decay: 0.86,
    melody: [1,-1,3,5,-1,4,2,3, 4,3,-1,1,2,-1,0,1],
  },
  "orbital-dark": { // Even arpeggios
    bpm: 100, swing: 0, wave: "triangle", attack: 0.023, decay: 0.85,
    melody: [0,2,3,5,3,2,3,-1, 1,3,4,6,4,3,1,-1],
  },
  nebula: { // Floating high chimes
    bpm: 92, swing: 0.06, wave: "sine", attack: 0.048, decay: 0.99,
    melody: [5,-1,7,-1,6,5,-1,3, 4,-1,6,7,-1,5,3,-1],
  },
  "swarm-hive": { // Skipping plucks
    bpm: 116, swing: 0.18, wave: "triangle", attack: 0.009, decay: 0.54,
    melody: [2,2,-1,4,3,3,-1,5, 4,4,-1,3,2,-1,1,2],
  },
  "circuit-board": { // Staccato arcade lead
    bpm: 132, swing: 0, wave: "triangle", attack: 0.004, decay: 0.44,
    melody: [3,0,2,3,-1,5,4,3, 2,1,2,-1,4,3,5,-1],
  },
};

// Start and end frequency (Hz), duration (seconds), and peak gain.
type Accent = readonly [number, number, number, number];
export const accents: Record<SkinId, { tone: Accent; breeze: Accent }> = {
  "sunlit-forest": { tone: [1420, 2310, .16, .017], breeze: [3100, 1800, .72, .048] },
  "pandora-night": { tone: [1318, 1175, .54, .016], breeze: [4100, 3300, .36, .023] },
  "cyber-mech-forest": { tone: [880, 1760, .08, .018], breeze: [1400, 3900, .13, .038] },
  "abyss-coral-forest": { tone: [520, 1040, .19, .022], breeze: [680, 1580, 1.9, .074] },
  "orbital-dark": { tone: [740, 739, .72, .014], breeze: [2400, 720, .94, .038] },
  nebula: { tone: [1175, 1318, .85, .013], breeze: [1500, 3200, 1.34, .027] },
  "swarm-hive": { tone: [660, 987, .13, .019], breeze: [2100, 1200, .28, .052] },
  "circuit-board": { tone: [1760, 880, .065, .016], breeze: [4200, 1900, .09, .038] },
};
