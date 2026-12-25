/**
 * Pure helpers for the zero-download HTTP-Range Parquet Dataset Viewer.
 */

export interface FormattedParquetCell {
  kind: "null" | "number" | "bool" | "string" | "json" | "image" | "binary";
  /** Compact single-line table preview string. */
  preview: string;
  /** Full string representation for expanded cell viewer / copy. */
  full: string;
  /** Embedded image bytes when a Hugging Face `{ bytes, path }` image struct is detected. */
  imageBytes?: Uint8Array;
  imageMime?: string;
}

export function isParquetFile(name: string): boolean {
  return /\.parquet$/i.test(String(name || "").trim());
}

/** Detect PNG / JPEG / WebP / GIF magic bytes inside a Uint8Array. */
export function detectImageMime(bytes: Uint8Array): string | null {
  if (!bytes || bytes.byteLength < 12) return null;
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return "image/gif";
  }
  return null;
}

function safeJsonStringify(val: unknown, indent = 0): string {
  try {
    return JSON.stringify(
      val,
      (_k, v) => {
        if (typeof v === "bigint") return v.toString();
        if (v instanceof Uint8Array) return `[Uint8Array ${v.byteLength}B]`;
        return v;
      },
      indent,
    );
  } catch {
    return String(val);
  }
}

export function formatParquetCell(val: unknown, maxPreviewChars = 140): FormattedParquetCell {
  if (val === null || val === undefined) {
    return { kind: "null", preview: "null", full: "null" };
  }
  if (typeof val === "boolean") {
    const s = val ? "true" : "false";
    return { kind: "bool", preview: s, full: s };
  }
  if (typeof val === "number") {
    const s = Number.isInteger(val) ? String(val) : Number(val.toPrecision(7)).toString();
    return { kind: "number", preview: s, full: String(val) };
  }
  if (typeof val === "bigint") {
    const s = val.toString();
    return { kind: "number", preview: s, full: s };
  }
  if (val instanceof Date) {
    const s = Number.isNaN(val.getTime()) ? String(val) : val.toISOString();
    return { kind: "string", preview: s, full: s };
  }
  if (val instanceof Uint8Array) {
    const mime = detectImageMime(val);
    if (mime) {
      const label = `[image ${mime.slice(6)} · ${(val.byteLength / 1024).toFixed(1)} KB]`;
      return { kind: "image", preview: label, full: label, imageBytes: val, imageMime: mime };
    }
    const label = `[binary · ${val.byteLength.toLocaleString()} B]`;
    return { kind: "binary", preview: label, full: label };
  }
  if (typeof val === "string") {
    const flat = val.replace(/\s+/g, " ").trim();
    const preview = flat.length > maxPreviewChars ? `${flat.slice(0, maxPreviewChars)}…` : flat;
    return { kind: "string", preview, full: val };
  }
  // Hugging Face Datasets image struct: `{ bytes: Uint8Array, path?: string }`
  if (typeof val === "object" && !Array.isArray(val)) {
    const rec = val as Record<string, unknown>;
    if (rec.bytes instanceof Uint8Array) {
      const mime = detectImageMime(rec.bytes);
      if (mime) {
        const name = typeof rec.path === "string" && rec.path ? rec.path : `image.${mime.slice(6)}`;
        const label = `${name} (${(rec.bytes.byteLength / 1024).toFixed(1)} KB)`;
        return {
          kind: "image",
          preview: label,
          full: label,
          imageBytes: rec.bytes,
          imageMime: mime,
        };
      }
    }
  }
  const compact = safeJsonStringify(val, 0);
  const pretty = safeJsonStringify(val, 2);
  const preview = compact.length > maxPreviewChars ? `${compact.slice(0, maxPreviewChars)}…` : compact;
  return { kind: "json", preview, full: pretty };
}

export function matchesParquetRowFilter(row: Record<string, unknown>, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  for (const val of Object.values(row)) {
    const cell = formatParquetCell(val, 500);
    if (cell.full.toLowerCase().includes(q)) return true;
  }
  return false;
}

export function parquetColumnTypeLabel(el: {
  type?: string;
  converted_type?: string;
  logical_type?: { type?: string };
  num_children?: number;
}): string {
  const logical = el.logical_type?.type?.toLowerCase();
  if (logical === "string") return "string";
  if (logical === "json") return "json";
  if (logical === "timestamp") return "timestamp";
  if (logical === "date") return "date";
  if (logical === "list") return "list";
  if (logical === "map") return "map";
  const conv = el.converted_type?.toLowerCase();
  if (conv === "utf8") return "string";
  if (conv === "json") return "json";
  if (conv === "list") return "list";
  if (conv === "map") return "map";
  if ((el.num_children ?? 0) > 0) return "struct";
  const raw = (el.type || "").toLowerCase();
  if (raw === "byte_array") return "binary";
  if (raw === "boolean") return "bool";
  return raw || "any";
}
