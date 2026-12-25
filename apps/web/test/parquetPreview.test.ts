import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  detectImageMime,
  formatParquetCell,
  isParquetFile,
  matchesParquetRowFilter,
  parquetColumnTypeLabel,
} from "../src/lib/parquetPreview";

describe("parquetPreview helpers & /api/parquet-range edge proxy", () => {
  it("detects .parquet files and image magic bytes cleanly", () => {
    expect(isParquetFile("data/train-00000-of-00004.parquet")).toBe(true);
    expect(isParquetFile("README.md")).toBe(false);

    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const txt = new Uint8Array([0x68, 0x65, 0x6c, 0x6c, 0x6f, 0x20, 0x77, 0x6f, 0x72, 0x6c, 0x64, 0x21]);
    expect(detectImageMime(png)).toBe("image/png");
    expect(detectImageMime(jpg)).toBe("image/jpeg");
    expect(detectImageMime(txt)).toBeNull();
  });

  it("formats primitives, BigInt, JSON, and HF image structs safely", () => {
    expect(formatParquetCell(null).kind).toBe("null");
    expect(formatParquetCell(42n)).toMatchObject({ kind: "number", preview: "42" });
    expect(formatParquetCell(true)).toMatchObject({ kind: "bool", preview: "true" });

    const obj = formatParquetCell([{ role: "user", content: "hello" }]);
    expect(obj.kind).toBe("json");
    expect(obj.full).toContain('"role": "user"');

    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const imgCell = formatParquetCell({ bytes: png, path: "sample.png" });
    expect(imgCell.kind).toBe("image");
    expect(imgCell.imageMime).toBe("image/png");
    expect(imgCell.preview).toContain("sample.png");
  });

  it("filters rows case-insensitively and maps Parquet schema types", () => {
    const row = { id: 7n, prompt: "Explain BEP-52 Merkle roots", score: 0.98 };
    expect(matchesParquetRowFilter(row, "merkle")).toBe(true);
    expect(matchesParquetRowFilter(row, "nope")).toBe(false);

    expect(parquetColumnTypeLabel({ type: "BYTE_ARRAY", converted_type: "UTF8" })).toBe("string");
    expect(parquetColumnTypeLabel({ logical_type: { type: "TIMESTAMP" } })).toBe("timestamp");
    expect(parquetColumnTypeLabel({ num_children: 2 })).toBe("struct");
  });

  it("exposes SSRF-locked /api/parquet-range in worker.ts capped at 8 MiB and .parquet only", () => {
    const workerSrc = readFileSync(resolve(__dirname, "../worker.ts"), "utf8");
    expect(workerSrc).toContain('pathname === "/api/parquet-range"');
    expect(workerSrc).toContain("MAX_PARQUET_RANGE_BYTES = 8 * 1024 * 1024");
    expect(workerSrc).toContain("/\\.parquet$/i.test(targetUrl.pathname)");
  });
});
