import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { createHfMetricsReader } from "../dist/index.js";

test("createHfMetricsReader loads and hot-reloads hf-metrics.json on mtime change", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nf-hf-metrics-"));
  const file = path.join(dir, "hf-metrics.json");
  try {
    const read = createHfMetricsReader(file);
    assert.equal(read().byModelId.size, 0);

    writeFileSync(
      file,
      JSON.stringify({
        updatedAt: 1770000000,
        metrics: {
          "model:deepseek-ai/deepseek-r1": { likes: 12345, downloads: 999999 },
          "dataset:huggingfacefw/fineweb-edu": { likes: 890 },
        },
      }),
      "utf8",
    );
    const snap1 = read();
    assert.equal(snap1.updatedAt, 1770000000);
    assert.equal(snap1.byModelId.get("model:deepseek-ai/deepseek-r1")?.likes, 12345);
    assert.equal(snap1.byModelId.get("dataset:huggingfacefw/fineweb-edu")?.likes, 890);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
