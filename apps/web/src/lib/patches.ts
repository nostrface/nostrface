/**
 * Browser helpers for Nostr-native Weight Patches & QR Micro-Adapters (kind: 2006).
 *
 * - Fetches verified kind:2006 events from /api/patches.json (edge-cached) with
 *   automatic WebSocket relay fallback.
 * - Decodes Version-40 binary QR code images 100% client-side via canvas + jsQR.
 * - Renders razor-sharp binary QR codes onto <canvas> via uqr (ECC-L, up to 2,953 B).
 * - Signs & publishes kind:2006 events via NIP-07 or local NostrFace key.
 */
import jsQR from "jsqr";
import { encode as encodeQr } from "uqr";
import { finalizeEvent, type Event } from "nostr-tools";
import {
  RelayPool,
  WEIGHT_PATCH_EVENT_KIND,
  MAX_QR_BINARY_BYTES,
  buildWeightPatchEventTemplate,
  decodeAndVerifyWeightPatch,
  isNip07Available,
  loadOrCreateLocalKey,
  parseWeightPatchEvent,
  signWithNip07,
  type ParsedWeightPatchEvent,
  type WeightPatchInput,
} from "@nostrface/core";
import { isOnionOrigin } from "./store";

type IndexedPatchEvent = Event & { payloadOmitted?: boolean };

function dedupeAndSort(events: IndexedPatchEvent[]): ParsedWeightPatchEvent[] {
  const byId = new Map<string, ParsedWeightPatchEvent>();
  for (const ev of events) {
    const omitted = Boolean(ev.payloadOmitted || !ev.content);
    const parsed = parseWeightPatchEvent(
      ev,
      omitted
        ? { allowOmittedPayload: true, skipSignatureVerification: true }
        : undefined,
    );
    if (!parsed) continue;
    const prev = byId.get(parsed.id);
    if (!prev || (prev.payloadOmitted && !parsed.payloadOmitted)) {
      byId.set(parsed.id, parsed);
    }
  }
  return [...byId.values()].sort((a, b) => b.createdAt - a.createdAt);
}

const PATCHES_CACHE_TTL_MS = 60_000;
let patchesCache: { ts: number; items: ParsedWeightPatchEvent[] } | null = null;
let patchesInflight: Promise<ParsedWeightPatchEvent[]> | null = null;
const hydratedPatchCache = new Map<string, ParsedWeightPatchEvent>();

export function invalidatePatchesCache(): void {
  patchesCache = null;
}

/**
 * Fetch all verified kind:2006 weight patches via the lightweight edge-cached
 * metadata index (`/api/patches-index.json`, ~3 KiB gzip, <50 ms) with an
 * in-memory 60 s SWR cache. Falls back to WebSocket relay query only on `.onion`
 * or when the edge index is unreachable, avoiding multi-MB WS re-downloads.
 */
export async function fetchAllPatches(relays: string[]): Promise<ParsedWeightPatchEvent[]> {
  if (patchesCache && Date.now() - patchesCache.ts < PATCHES_CACHE_TTL_MS) {
    return patchesCache.items;
  }
  if (patchesInflight) return patchesInflight;

  patchesInflight = (async () => {
    if (typeof window !== "undefined" && !isOnionOrigin()) {
      try {
        const res = await fetch("/api/patches-index.json", {
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(10_000),
        });
        if (res.ok) {
          const data = (await res.json()) as { patches?: IndexedPatchEvent[] };
          if (Array.isArray(data.patches)) {
            const parsed = dedupeAndSort(data.patches);
            patchesCache = { ts: Date.now(), items: parsed };
            return parsed;
          }
        }
      } catch {
        /* fall through to WebSocket relay query */
      }
    }

    const collected: Event[] = [];
    if (relays.length > 0) {
      const pool = new RelayPool(relays, { timeoutMs: 12_000 });
      try {
        await pool.connect();
        const wsEvents = await pool.query({
          kinds: [WEIGHT_PATCH_EVENT_KIND],
          limit: 200,
        });
        collected.push(...wsEvents);
      } catch {
        /* return empty if WS also fails */
      } finally {
        pool.close();
      }
    }

    const parsed = dedupeAndSort(collected);
    if (parsed.length > 0) {
      patchesCache = { ts: Date.now(), items: parsed };
    }
    return parsed;
  })();

  try {
    return await patchesInflight;
  } finally {
    patchesInflight = null;
  }
}

/**
 * Hydrate a deferred metadata-only patch into a full Schnorr-verified
 * `ParsedWeightPatchEvent` with its binary payload on demand (clicking
 * "Verify & Inspect" or downloading `.gguf`/`.safetensors`).
 */
export async function ensurePatchPayload(
  patch: ParsedWeightPatchEvent,
  relays: string[],
): Promise<ParsedWeightPatchEvent> {
  if (!patch.payloadOmitted && patch.payloadBase64) return patch;
  const cached = hydratedPatchCache.get(patch.id);
  if (cached) return cached;

  if (typeof window !== "undefined" && !isOnionOrigin()) {
    try {
      const res = await fetch(`/api/patch/${encodeURIComponent(patch.id)}.json`, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
      });
      if (res.ok) {
        const data = (await res.json()) as { event?: Event };
        if (data?.event) {
          const verified = parseWeightPatchEvent(data.event);
          if (verified && verified.id === patch.id) {
            hydratedPatchCache.set(patch.id, verified);
            return verified;
          }
        }
      }
    } catch {
      /* fall through to WebSocket lookup by exact event id */
    }
  }

  if (relays.length > 0) {
    const pool = new RelayPool(relays, { timeoutMs: 12_000 });
    try {
      await pool.connect();
      const events = await pool.query({
        ids: [patch.id],
        kinds: [WEIGHT_PATCH_EVENT_KIND],
        limit: 1,
      });
      for (const ev of events) {
        const verified = parseWeightPatchEvent(ev);
        if (verified && verified.id === patch.id) {
          hydratedPatchCache.set(patch.id, verified);
          return verified;
        }
      }
    } finally {
      pool.close();
    }
  }

  throw new Error("Unable to fetch signed patch payload from edge cache or Nostr relays.");
}

/** Filter patches targeting a given model archive (by infohash or base model repo ID). */
export function filterPatchesForModel(
  patches: ParsedWeightPatchEvent[],
  modelId: string,
  infoHashHex?: string,
): ParsedWeightPatchEvent[] {
  const normId = modelId.trim().toLowerCase();
  const normShort = normId.includes("/") ? normId.split("/").slice(1).join("/") : normId;
  const normHash = infoHashHex?.trim().toLowerCase();

  return patches.filter((p) => {
    if (normHash && p.baseInfoHashHex && p.baseInfoHashHex === normHash) return true;
    const pBase = p.baseModelId.trim().toLowerCase();
    if (pBase === normId) return true;
    const pShort = pBase.includes("/") ? pBase.split("/").slice(1).join("/") : pBase;
    return Boolean(normShort && pShort && pShort === normShort);
  });
}

/** Sign (NIP-07 or local key) and publish a kind:2006 weight patch to Nostr relays. */
export async function publishWeightPatch(
  input: WeightPatchInput,
  relays: string[],
): Promise<{ event: Event; parsed: ParsedWeightPatchEvent; acceptedRelays: number }> {
  if (relays.length === 0) {
    throw new Error("No Nostr relays configured in Settings.");
  }
  const { template } = await buildWeightPatchEventTemplate(input);

  let signed: Event;
  if (isNip07Available()) {
    signed = await signWithNip07(template);
  } else {
    const local = loadOrCreateLocalKey();
    signed = finalizeEvent(template, local.secretKey);
  }

  const parsed = parseWeightPatchEvent(signed);
  if (!parsed) throw new Error("Signed weight patch failed local validation.");
  hydratedPatchCache.set(parsed.id, parsed);
  invalidatePatchesCache();

  const pool = new RelayPool(relays, { timeoutMs: 12_000 });
  await pool.connect();
  try {
    const res = await pool.publish(signed);
    if (!res.accepted) {
      throw new Error("Relays rejected the weight patch event.");
    }
    return {
      event: signed,
      parsed,
      acceptedRelays: res.acceptedBy.length,
    };
  } finally {
    pool.close();
  }
}

/** Decode raw binary bytes from an uploaded QR code image file (PNG/JPG/WebP) via canvas + jsQR. */
export async function decodeQrImageFile(file: File): Promise<Uint8Array> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not load image file"));
      el.src = url;
    });

    // Try native dimensions first, then normalized scales for dense Version-40 photos
    const attempts = [
      { w: img.naturalWidth, h: img.naturalHeight },
      ...(Math.max(img.naturalWidth, img.naturalHeight) > 1600
        ? [{ w: 1200, h: Math.round((img.naturalHeight / img.naturalWidth) * 1200) }]
        : []),
      ...(Math.max(img.naturalWidth, img.naturalHeight) < 800
        ? [{ w: img.naturalWidth * 2, h: img.naturalHeight * 2 }]
        : []),
    ];

    for (const { w, h } of attempts) {
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) continue;
      ctx.imageSmoothingEnabled = false;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      const imageData = ctx.getImageData(0, 0, w, h);
      const decoded = jsQR(imageData.data, w, h, { inversionAttempts: "attemptBoth" });
      if (decoded && decoded.binaryData && decoded.binaryData.length > 0) {
        return new Uint8Array(decoded.binaryData);
      }
    }
    throw new Error("No readable QR code found in image. Try a crisp uncropped PNG/JPG.");
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Render raw binary bytes (up to 2,953 B) as a Version-40 ECC-L QR code onto a canvas. */
export function renderBinaryQrToCanvas(canvas: HTMLCanvasElement, bytes: Uint8Array): {
  version: number;
  size: number;
} {
  if (bytes.byteLength > MAX_QR_BINARY_BYTES) {
    throw new Error(`Payload (${bytes.byteLength} B) exceeds single-QR limit (${MAX_QR_BINARY_BYTES} B).`);
  }
  const qr = encodeQr(Array.from(bytes), { ecc: "L", border: 4 });
  const modules = qr.size;
  const scale = modules > 120 ? 4 : 6;
  canvas.width = modules * scale;
  canvas.height = modules * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#000000";
  for (let y = 0; y < modules; y++) {
    const row = qr.data[y];
    for (let x = 0; x < modules; x++) {
      if (row[x]) ctx.fillRect(x * scale, y * scale, scale, scale);
    }
  }
  return { version: qr.version, size: modules };
}

/** Trigger browser file download for arbitrary binary bytes. */
export function downloadBinaryFile(bytes: Uint8Array, filename: string, mime = "application/octet-stream"): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5_000);
}

/** Export a single-QR binary payload as a crisp PNG file download. */
export function downloadBinaryQrPng(bytes: Uint8Array, filename: string): void {
  const canvas = document.createElement("canvas");
  renderBinaryQrToCanvas(canvas, bytes);
  const dataUrl = canvas.toDataURL("image/png");
  const a = document.createElement("a");
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export { decodeAndVerifyWeightPatch };
