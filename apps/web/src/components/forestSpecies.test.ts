import { expect, it } from "vitest";
import type { ParsedModelEvent } from "@nostrface/core";
import { catalogForest } from "../lib/lineage";
import { canopyTreatment, familySpecies } from "../lib/forestSpecies";
import { buildBotanicalForest } from "./CatalogTree";

const names = ["Qwen3", "Llama-3", "DeepSeek-V3", "Gemma-4", "Mistral", "Phi-4", "GPT-OSS"];
function grow(models: string[]) {
  const forest = catalogForest(models.map((name, i) => ({
    modelId: "lab/" + name, type: "model", infoHashHex: String(i+1).repeat(40),
  } as ParsedModelEvent)));
  return buildBotanicalForest(forest, new Map(), new Map(), false);
}

it("gives equal-sized families distinct crowns, foliage and palettes", () => {
  const trees = names.map(name => grow([name]));
  const shapes = trees.map(({trees: [tree]}) => tree.height / tree.canopyRadius);
  expect(shapes[0]).toBeGreaterThan(2 * shapes[1]);
  expect(new Set(trees.map(data => data.leafColors.slice(0,3).join()))).toHaveLength(7);
  for (const data of trees) {
    expect(data.leafMatrices.length).toBeGreaterThan(0);
    expect(data.leafTreeIds).toHaveLength(data.leafMatrices.length);
    expect(data.leafMatrices.every(m => m.elements.every(Number.isFinite))).toBe(true);
    expect(data.nodes).toHaveLength(1);
  }
});

it("keeps family identity across forks and detects architecture when the name is unrelated", () => {
  expect(familySpecies("other/Qwen2.5-7B-Instruct-GGUF")).toEqual(familySpecies("Qwen/Qwen3-8B"));
  expect(familySpecies("lab/custom", "gemma3").form).toBe("cherry");
  expect(familySpecies("lab/DeepSeek-R1-Distill-Llama-8B").form).toBe("acacia");
});

it("preserves the generated crown when filtering moves the tree to the center", () => {
  const models = ["Llama-3", "Qwen3"].map((name, i) => ({
    modelId: "lab/" + name, type: "model", infoHashHex: String(i+1).repeat(40),
  } as ParsedModelEvent));
  const crown = (rows: ParsedModelEvent[]) => {
    const data = buildBotanicalForest(catalogForest(rows), new Map(), new Map(), false);
    const index = data.trees.findIndex(tree => tree.rootLabel === "lab/Qwen3");
    return data.leafMatrices.filter((_,i) => data.leafTreeIds[i] === index)
      .map(m => m.elements.slice(0,12));
  };
  const isolated = crown(models.slice(1));
  expect(isolated.length).toBeGreaterThan(0);
  expect(crown(models)).toEqual(isolated);
});

it("gives each family a distinct leaf treatment per skin and restores original daylight geometry", () => {
  for (const name of names) {
    const { form } = familySpecies(name);
    expect(canopyTreatment(form, "sunlit-forest")).toBeNull();
    const treatments = (["pandora-night", "cyber-mech-forest", "abyss-coral-forest"] as const)
      .map(skin => canopyTreatment(form, skin)!);
    expect(new Set(treatments.map(([color]) => color)).size).toBe(3);
    expect(new Set(treatments.map(([,w,h]) => w/h)).size).toBe(3);
  }
});
