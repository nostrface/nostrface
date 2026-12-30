/**
 * Minimal argv parser shared by every ow command.
 * Supports `--flag value`, `--flag=value`, boolean flags and repeatable flags.
 */

export interface ParsedArgs {
  positional: string[];
  /** flag name (without leading dashes) -> collected values */
  flags: Map<string, string[]>;
  /** raw arguments appearing after `--` (forwarded to child runtimes) */
  extra: string[];
}

export function parseArgs(
  argv: string[],
  booleanFlags: Set<string> = new Set([
    "json",
    "force",
    "private",
    "resume",
    "dataset",
    "no-default-trackers",
    "no-hf-webseed",
    "no-p2p",
    "no-dht",
    "no-upstream",
    "seed",
    "all",
    "publish",
    "dry-run",
    "with-health",
    "scrape",
    "auto",
    "daemon",
    "chat",
    "yes",
    "reconfigure",
    "startup",
    "no-startup",
    "no-cross-seed",
    "uninstall",
    "no-open",
    "show",
    "reveal",
    "help",
  ]),
): ParsedArgs {
  const positional: string[] = [];
  const flags = new Map<string, string[]>();
  const extra: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === "--") {
      extra.push(...argv.slice(i + 1));
      break;
    }
    if (tok.startsWith("--")) {
      const eq = tok.indexOf("=");
      if (eq >= 0) {
        const name = tok.slice(2, eq);
        const val = tok.slice(eq + 1);
        push(flags, name, val);
        continue;
      }
      const name = tok.slice(2);
      if (booleanFlags.has(name)) {
        push(flags, name, "true");
        continue;
      }
      const val = argv[i + 1];
      if (val === undefined || val.startsWith("--")) {
        push(flags, name, "true");
        continue;
      }
      push(flags, name, val);
      i++;
      continue;
    }
    positional.push(tok);
  }
  return { positional, flags, extra };
}

function push(flags: Map<string, string[]>, name: string, value: string): void {
  const arr = flags.get(name) ?? [];
  arr.push(value);
  flags.set(name, arr);
}

/** First value for a flag, or undefined. */
export function flag(args: ParsedArgs, name: string): string | undefined {
  return args.flags.get(name)?.[0];
}

/** All values for a repeatable flag. */
export function flagAll(args: ParsedArgs, name: string): string[] {
  return args.flags.get(name) ?? [];
}

/** Comma-separated `--relays a,ws://b` (also accepts repeated --relay/--relays). */
export function relayList(args: ParsedArgs): string[] {
  const out: string[] = [];
  for (const name of ["relay", "relays"]) {
    for (const v of args.flags.get(name) ?? []) {
      for (const part of v.split(",")) {
        const trimmed = part.trim();
        if (trimmed) out.push(trimmed);
      }
    }
  }
  return out;
}

/** Boolean flag present (`--name` or `--name=true`). */
export function hasFlag(args: ParsedArgs, name: string): boolean {
  const v = args.flags.get(name);
  return v !== undefined && v[v.length - 1] !== "false";
}
