import { extractFamilyStem } from "./lineage";

// Height, spread and leaf dimensions are multipliers on the tree's growth stage.
const species = {
  cedar:   { height: 1.48, spread: 0.66, girth: 0.9,  width: 0.46, length: 1.32, hue: 0.43, angle: 1.1,  falloff: 0.52 },
  acacia:  { height: 0.76, spread: 1.45, girth: 1.35, width: 1.35, length: 0.82, hue: 0.21, angle: 1.18, falloff: 0.79 },
  willow:  { height: 1.12, spread: 1.15, girth: 1.06, width: 0.56, length: 1.74, hue: 0.36, angle: 0.96, falloff: 0.64 },
  cherry:  { height: 0.89, spread: 1.22, girth: 1.04, width: 1.48, length: 0.95, hue: 0.94, angle: 0.78, falloff: 0.72 },
  poplar:  { height: 1.23, spread: 0.56, girth: 0.78, width: 0.94, length: 1.14, hue: 0.14, angle: 0.31, falloff: 0.61 },
  palm:    { height: 1.25, spread: 1.04, girth: 0.79, width: 0.74, length: 1.75, hue: 0.29, angle: 1.32, falloff: 0.52 },
  oak:     { height: 0.96, spread: 1.16, girth: 1.52, width: 1.36, length: 1.18, hue: 0.07, angle: 0.66, falloff: 0.75 },
};

export type TreeSpecies = keyof typeof species;
const forms = Object.keys(species) as TreeSpecies[];
const families: [RegExp, TreeSpecies][] = [
  [/qwen/, "cedar"], [/llama/, "acacia"], [/deepseek/, "willow"],
  [/gemma/, "cherry"], [/mistral|mixtral/, "poplar"], [/phi/, "palm"], [/gpt/, "oak"],
];

export function familySpecies(modelId: string, architecture?: string) {
  const name = modelId.split("/").pop()?.toLowerCase() || modelId.toLowerCase();
  const stem = extractFamilyStem(modelId) || name;
  const match = (value: string) => families.find(([pattern]) => pattern.test(value))?.[1];
  const family = match(name) ?? match(architecture?.toLowerCase() ?? "");
  let hash = 0;
  for (const letter of stem) hash = (Math.imul(31, hash) + letter.charCodeAt(0)) >>> 0;
  const form = family ?? forms[hash % forms.length];
  return { form, ...species[form] };
}

// Preserve the branching silhouette across biomes. Each family has a distinct
// leaf pigment and profile in each environment (width, length relative to day).
const treatments = {
  "pandora-night": {
    cedar: [0x41fff2, 0.86, 1.3], acacia: [0x94deff, 1.2, 1.05], willow: [0x9791ff, 0.8, 1.25],
    cherry: [0xff80ee, 1.16, 1.2], poplar: [0x9fffbe, 0.8, 1.3], palm: [0x41baff, 1.2, 1.1], oak: [0xcf78ff, 1.1, 1.08],
  },
  "cyber-mech-forest": {
    cedar: [0x28deff, 1.35, 0.84], acacia: [0xff9e32, 1.2, 0.8], willow: [0x66ffad, 0.65, 1.08],
    cherry: [0xff539a, 0.94, 0.78], poplar: [0xffda42, 0.76, 1.2], palm: [0xadb7ff, 1.3, 0.72], oak: [0xff6024, 1.14, 0.86],
  },
  "abyss-coral-forest": {
    cedar: [0xff8066, 1.8, 0.8], acacia: [0xffce62, 1.15, 1.32], willow: [0x36f3c3, 0.9, 1.13],
    cherry: [0xff61a0, 0.85, 1.28], poplar: [0xb798ff, 1.14, 1.24], palm: [0x3abaff, 1.4, 0.87], oak: [0xff933d, 0.86, 1.08],
  },
} as const;

export function canopyTreatment(form: TreeSpecies, skin: import("./skins").ForestSkinId) {
  return skin === "sunlit-forest" ? null : treatments[skin][form];
}
