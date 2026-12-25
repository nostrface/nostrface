import { describe, expect, it } from "vitest";
import { inspectManifestSecurity, isPickleRiskFile } from "../src/lib/manifestSecurity";

describe("manifestSecurity (pickle & custom-code risk scanner)", () => {
  it("flags legacy pickle weight formats and ignores safe safetensors/gguf/tokenizer bins", () => {
    expect(isPickleRiskFile("pytorch_model.bin")).toBe(true);
    expect(isPickleRiskFile("pytorch_model-00001-of-00002.bin")).toBe(true);
    expect(isPickleRiskFile("adapter_model.bin")).toBe(true);
    expect(isPickleRiskFile("checkpoint/weights.pt")).toBe(true);
    expect(isPickleRiskFile("consolidated.00.pth")).toBe(true);
    expect(isPickleRiskFile("payload.pkl")).toBe(true);
    expect(isPickleRiskFile("training_args.bin")).toBe(true);

    expect(isPickleRiskFile("model-00001-of-00004.safetensors")).toBe(false);
    expect(isPickleRiskFile("Qwen3-8B-Q4_K_M.gguf")).toBe(false);
    expect(isPickleRiskFile("tokenizer.bin")).toBe(false);
    expect(isPickleRiskFile("vocab.bin")).toBe(false);
  });

  it("classifies high (pickle), caution (custom .py), and clean (safetensors/gguf only) manifests", () => {
    const clean = inspectManifestSecurity([
      { name: "model-00001-of-00002.safetensors" },
      { name: "config.json" },
      { name: "tokenizer.bin" },
    ]);
    expect(clean.risk).toBe("clean");
    expect(clean.hasSafeTensors).toBe(true);
    expect(clean.pickleFiles).toEqual([]);
    expect(clean.pythonFiles).toEqual([]);

    const caution = inspectManifestSecurity([
      { name: "model.safetensors" },
      { name: "modeling_custom.py" },
    ]);
    expect(caution.risk).toBe("caution");
    expect(caution.pythonFiles).toEqual(["modeling_custom.py"]);

    const high = inspectManifestSecurity([
      { name: "pytorch_model.bin" },
      { name: "evil.pkl" },
      { name: "modeling_evil.py" },
    ]);
    expect(high.risk).toBe("high");
    expect(high.pickleFiles).toEqual(["pytorch_model.bin", "evil.pkl"]);
    expect(high.pythonFiles).toEqual(["modeling_evil.py"]);
  });
});
