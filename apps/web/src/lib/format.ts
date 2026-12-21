/** Formatting helpers: human file sizes, hash/metadata truncation, relative time, CLI snippets. */
import { nip19 } from "nostr-tools";
import type { ParsedModelEvent } from "@nostrface/core";
import { getLocale, t } from "./i18n";

export function humanSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let v = bytes;
  let u = 0;
  while (v >= 1000 && u < units.length - 1) {
    v /= 1000;
    u += 1;
  }
  return `${u === 0 || (v >= 100 && u < 4) ? Math.round(v) : v.toFixed(1)} ${units[u]}`;
}

/** Compact popularity count formatter (e.g. 4210 -> "4.2k", 125000 -> "125k"). */
export function formatCompactCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n < 1000) return String(Math.floor(n));
  if (n < 100_000) {
    const v = n / 1000;
    return `${v >= 10 ? v.toFixed(1).replace(/\.0$/, "") : v.toFixed(1)}k`;
  }
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

export function truncHex(hex: string, head = 8, tail = 6): string {
  if (!hex) return "";
  if (tail <= 0) return hex.length <= head ? hex : `${hex.slice(0, head)}…`;
  if (hex.length <= head + tail + 1) return hex;
  return `${hex.slice(0, head)}…${hex.slice(-tail)}`;
}

export function toNpub(pubkeyHex: string): string {
  try {
    if (/^[0-9a-f]{64}$/i.test(pubkeyHex)) {
      return nip19.npubEncode(pubkeyHex.toLowerCase());
    }
  } catch {
    /* fallback to raw */
  }
  return pubkeyHex;
}

export function truncPubkey(pubkey: string): string {
  const npub = toNpub(pubkey);
  return truncHex(npub, 10, 5);
}

export function relativeTime(unixSeconds: number, nowMs = Date.now()): string {
  const diff = Math.max(0, Math.floor(nowMs / 1000) - unixSeconds);
  if (getLocale() !== "en") {
    if (diff < 45) return t("time.justNow");
    if (diff < 3600) return t("time.minutes", { count: Math.max(1, Math.floor(diff / 60)) });
    if (diff < 86400) return t("time.hours", { count: Math.max(1, Math.floor(diff / 3600)) });
    if (diff < 86400 * 30) return t("time.days", { count: Math.max(1, Math.floor(diff / 86400)) });
    if (diff < 86400 * 365) return t("time.months", { count: Math.max(1, Math.floor(diff / (86400 * 30))) });
    return new Date(unixSeconds * 1000).toISOString().slice(0, 10);
  }
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)}d ago`;
  return new Date(unixSeconds * 1000).toISOString().slice(0, 10);
}

const SAFE_SHELL_ARG = /^[A-Za-z0-9._/@:+-]+$/;

/** POSIX-safe shell quoting so copied CLI commands cannot execute metacharacters from untrusted event tags. */
export function shellQuote(arg: string): string {
  const s = String(arg);
  if (s.length > 0 && SAFE_SHELL_ARG.test(s) && !s.startsWith("-")) return s;
  return `'${s.replace(/'/g, "'\\''")}'`;
}

export function downloadCommandFor(
  m: ParsedModelEvent,
  includeSeed = true,
  includeRevision = false,
): string {
  const rev =
    includeRevision && m.revision ? ` --revision ${shellQuote(m.revision.slice(0, 12))}` : "";
  const seed = includeSeed ? " --seed" : "";
  return `nf pull ${shellQuote(m.modelId)}${rev}${seed}`;
}

export function runCommandFor(m: ParsedModelEvent): string {
  const rev = m.revision ? ` --revision ${shellQuote(m.revision)}` : "";
  return `nf run ${shellQuote(m.modelId)}${rev}`;
}

export function sliceCommandFor(m: ParsedModelEvent, sliceId: string, includeSeed = true): string {
  const seed = includeSeed ? " --seed" : "";
  return `nf pull ${shellQuote(m.modelId)} --slice ${shellQuote(sliceId)}${seed}`;
}
