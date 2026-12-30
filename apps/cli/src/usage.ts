/**
 * Concise top-level CLI overview (<= 80 columns) and focused per-command help.
 */

export const USAGE = [
  "NostrFace CLI (nf) — https://nostrface.co",
  "Uncensorable open-weight AI models via Nostr + BitTorrent v1/v2",
  "",
  "Usage:",
  "  nf <command> [args] [options]",
  "",
  "Download & Run:",
  "  pull <org/model>       Download a model or dataset (alias: download)",
  "  run <org/model>        Pull & launch with llama.cpp, MLX, vLLM, Ollama",
  "  serve                  Start local HF_ENDPOINT proxy (alias: hf-proxy)",
  "",
  "Seed & Rescue:",
  "  pledge                 Auto-seed under-seeded models on a disk budget",
  "  seed <dir>             Seed a local model directory over BitTorrent",
  "  cross-seed             Find & seed local models matching the catalog",
  "  seed-hf-cache          Seed models from your local Hugging Face cache",
  "  seed-status <model>    Announce your seeding status for a model",
  "",
  "Discover & Verify:",
  "  search <query>         Search catalog models and datasets",
  "  info <org/model>       Show metadata, files, hashes, and swarm health",
  "  verify                 Verify downloaded files against a Nostr event",
  "  wot <action>           Manage local Web-of-Trust follow/mute graph",
  "",
  "Publish & Patch:",
  "  login                  Link your browser NostrFace key to this CLI (loopback)",
  "  key <subcmd>           Manage saved nsec (show|login|generate|import|clear)",
  "  publish <dir>          Hash, create .torrent, and publish to Nostr",
  "  profile [options]      Set name, Lightning Zap (lud16) & Monero Xap (XMR)",
  "  patch <subcmd>         Inspect, list, publish, export, or apply patches",
  "  comment <model>        Post a review or comment on a model",
  "  report <model>         Report spam, malware, or mislabeled entries",
  "",
  "Operators & Tools:",
  "  import <source>        Import catalog entries (openface|pirateface|6529)",
  "  scrape                 Query BitTorrent trackers for swarm health",
  "  hf-import <org/name>   Fetch repo metadata & file hashes from HF",
  "  torznab                Run a Torznab indexer server at /api",
  "",
  "Run `nf <command> --help` (or `nf help <command>`) for full flags and examples.",
].join("\n");

export function hasHelpFlag(rest: string[]): boolean {
  for (const tok of rest) {
    if (tok === "--") break;
    if (tok === "--help" || tok === "-h" || tok === "--help=true") return true;
  }
  return false;
}

const COMMAND_HELP: Record<string, string> = {
  login: `nf login — Link your browser NostrFace key to this CLI (loopback 127.0.0.1)

Usage:
  nf login [options]

Options:
  --origin <url>           Web origin to open (default: https://nostrface.co)
  --no-open                Print the link without launching a browser
  --json                   Print machine-readable JSON output

Examples:
  nf login
  nf login --origin https://nostrface.cx --no-open`,

  key: `nf key — Manage your local Nostr signing key (~/.config/nostrface/nkey)

Usage:
  nf key [show|login|generate|import|clear] [options]

Subcommands:
  show [--reveal]          Show active npub, pubkey, source, and key file path
  login                    Link browser key via loopback handshake (same as nf login)
  generate [--force]       Generate a fresh secp256k1 key (chmod 600)
  import [--nsec-file P]   Import nsec1... from file, stdin, or prompt
  clear                    Remove saved ~/.config/nostrface/nkey

Examples:
  nf key
  nf key generate
  nf key import --nsec-file ./my.nsec`,

  pull: `nf pull — Download a model or dataset (alias: download)

Usage:
  nf pull <org/model> [options]
  nf download <org/model> [options]

Options:
  --dir <path>             Output directory (default: ./<org>/<model>)
  --slice <id>             Pull a single shard slice (e.g. s00)
  --revision <sha>         Pin a specific revision or commit SHA
  --author <npub>          Restrict to trusted author (repeatable)
  --relay, --relays <url>  Nostr relay URL(s), comma-separated
  --engine <kind>          webtorrent|spill|none
  --spill-socket <path>    Spill daemon UNIX socket path
  --no-p2p                 Disable BitTorrent; use web seeds only
  --no-dht                 Disable BitTorrent DHT
  --tracker <url>          Additional tracker URL (repeatable)
  --no-default-trackers    Omit built-in public trackers
  --peer-timeout <dur>     Peer discovery timeout (e.g. 15s)
  --stall-timeout <dur>    Transfer stall timeout (e.g. 60s)
  --upload-limit <rate>    Max upload rate (e.g. 10M, 500K)
  --download-limit <rate>  Max download rate (e.g. 50M)
  --bt-port <port>         BitTorrent listen port (default: 51413)
  --max-conns <n>          Max peer connections (1-500, default: 55)
  --seed                   Keep seeding after download completes
  --seed-ratio <n>         Stop seeding after share ratio N
  --seed-time <dur>        Stop seeding after duration (e.g. 1h)

Examples:
  nf pull bartowski/Llama-3.2-3B-Instruct-GGUF
  nf pull Qwen/Qwen2.5-7B-Instruct --dir ./qwen --seed --seed-ratio 2`,

  run: `nf run — Pull and launch a model with a local inference runtime

Usage:
  nf run <org/model|infohash> [options] [-- <runtime args>]

Options:
  --dir <path>             Local models cache directory
  --runtime <name>         auto|llama-server|llama-cli|mlx-lm|vllm|ollama
  --file <name>            Specific model file (e.g. Q4_K_M.gguf)
  --host <addr>            Bind address for server runtimes
  --port <port>            Listen port for server runtimes (e.g. 8080)
  --chat                   Start interactive chat mode
  --revision <sha>         Pin a specific revision or commit SHA
  --no-p2p                 Disable BitTorrent; use web seeds only
  --dry-run                Print resolved command without launching
  --author <npub>          Restrict to trusted author (repeatable)
  --relay, --relays <url>  Nostr relay URL(s), comma-separated

Examples:
  nf run bartowski/Llama-3.2-3B-Instruct-GGUF --chat
  nf run Qwen/Qwen2.5-7B-Instruct-GGUF --runtime llama-server --port 8080`,

  serve: `nf serve — Start local HF_ENDPOINT proxy (alias: hf-proxy)

Usage:
  nf serve [options]
  nf hf-proxy [options]

Options:
  --port <port>            Listen port (default: 8765, 0 for random)
  --host <addr>            Bind address (default: 127.0.0.1)
  --cache-dir <path>       Directory for cached model files
  --no-p2p                 Disable BitTorrent; use web seeds/upstream
  --no-upstream            Disable Hugging Face upstream fallback
  --upstream <url>         Override upstream Hugging Face endpoint URL
  --peer-timeout <dur>     Peer discovery timeout (e.g. 10s)
  --stall-timeout <dur>    Transfer stall timeout (e.g. 30s)
  --author <npub>          Restrict to trusted author (repeatable)
  --relay, --relays <url>  Nostr relay URL(s), comma-separated

Examples:
  nf serve --port 8765
  HF_ENDPOINT=http://127.0.0.1:8765 huggingface-cli download org/model`,

  pledge: `nf pledge — Auto-seed under-seeded models on a disk budget (alias: auto-seed)

Usage:
  nf pledge [options]

Options:
  --disk <size>            Disk budget (e.g. 50G, 200G, 1T)
  --upload-limit <rate>    Max upload rate (e.g. 5M, 10M)
  --download-limit <rate>  Max download rate (e.g. 20M)
  --dir <path>             Storage directory for pledged models
  --bt-port <port>         BitTorrent listen port (default: 51413)
  --max-conns <n>          Max peer connections (1-500, default: 40)
  --yes                    Skip interactive prompts
  --dry-run                Show planned rescue downloads without pulling
  --reconfigure            Re-run setup and overwrite saved config
  --startup                Install background startup service
  --no-startup             Skip background startup service
  --no-cross-seed          Skip cross-seeding local model directories
  --uninstall              Remove startup service and pledge config
  --relay, --relays <url>  Nostr relay URL(s), comma-separated

Examples:
  nf pledge --disk 50G --upload-limit 5M --yes
  nf pledge --disk 100G --dry-run`,

  seed: `nf seed — Seed a local model directory over BitTorrent

Usage:
  nf seed <dir> --id <org/model> [options]

Options:
  --id <org/model>         Catalog model ID to seed (required)
  --torrent <file>         Use an existing .torrent file
  --name <name>            Override torrent root name
  --piece-length <n>       Power-of-two piece length >= 16384
  --revision <sha>         Pin a specific revision or commit SHA
  --engine <kind>          webtorrent|spill
  --spill-socket <path>    Spill daemon UNIX socket path
  --tracker <url>          Additional tracker URL (repeatable)
  --upload-limit <rate>    Max upload rate (e.g. 10M)
  --bt-port <port>         BitTorrent listen port (default: 51413)
  --max-conns <n>          Max peer connections (1-500, default: 55)
  --seed-ratio <n>         Stop seeding after share ratio N
  --seed-time <dur>        Stop seeding after duration (e.g. 1h)
  --relay, --relays <url>  Nostr relay URL(s), comma-separated

Examples:
  nf seed ./models/qwen --id Qwen/Qwen2.5-7B-Instruct
  nf seed ./models/qwen --id Qwen/Qwen2.5-7B-Instruct --upload-limit 10M`,

  "cross-seed": `nf cross-seed — Find and seed local models matching the catalog

Usage:
  nf cross-seed [dir ...] [options]

Options:
  --auto                   Auto-discover Ollama, LM Studio, HF, GGUF dirs
  --dir <path>             Directory to scan (repeatable)
  --staging-dir <path>     Hardlink/symlink staging directory
  --dry-run                Report matches without starting torrents
  --watch <dur>            Re-scan periodically (e.g. 30m, 1h)
  --daemon                 Run continuously with 30m re-scan interval
  --filter <substr>        Only match model IDs containing substring
  --type <kind>            Filter by model or dataset
  --limit <n>              Maximum number of matches to seed
  --engine <kind>          webtorrent|spill
  --spill-socket <path>    Spill daemon UNIX socket path
  --upload-limit <rate>    Max upload rate (e.g. 10M)
  --bt-port <port>         BitTorrent listen port (default: 51413)
  --max-conns <n>          Max peer connections (1-500, default: 55)
  --seed-ratio <n>         Stop seeding after share ratio N
  --seed-time <dur>        Stop seeding after duration (e.g. 1h)
  --relay, --relays <url>  Nostr relay URL(s), comma-separated

Examples:
  nf cross-seed --auto --dry-run
  nf cross-seed --auto --daemon --upload-limit 10M`,

  "seed-hf-cache": `nf seed-hf-cache — Seed models from your local Hugging Face cache

Usage:
  nf seed-hf-cache [cacheDir] [options]

Options:
  --cache-dir <path>       Hugging Face hub cache path
  --publish                Publish missing catalog entries to Nostr
  --nsec <nsec1...>        Nostr signing key (or NF_NSEC env)
  --dry-run                Scan cache and report without seeding
  --filter <substr>        Only seed repos containing substring
  --type <kind>            Filter by model or dataset
  --limit <n>              Maximum number of repos to seed
  --engine <kind>          webtorrent|spill
  --spill-socket <path>    Spill daemon UNIX socket path
  --upload-limit <rate>    Max upload rate (e.g. 10M)
  --bt-port <port>         BitTorrent listen port (default: 51413)
  --seed-ratio <n>         Stop seeding after share ratio N
  --seed-time <dur>        Stop seeding after duration (e.g. 1h)
  --relay, --relays <url>  Nostr relay URL(s), comma-separated

Examples:
  nf seed-hf-cache --dry-run
  nf seed-hf-cache ~/.cache/huggingface/hub --upload-limit 10M`,

  "seed-status": `nf seed-status — Announce your seeding status for a model

Usage:
  nf seed-status <org/model> [options]

Options:
  --seeding                Mark status as actively seeding (default)
  --no-seeding             Mark status as no longer seeding
  --slice <id>             Slice ID being seeded (repeatable)
  --content <text>         Optional status note
  --nsec <nsec1...>        Nostr signing key (or NF_NSEC env)
  --relay, --relays <url>  Nostr relay URL(s), comma-separated

Examples:
  nf seed-status Qwen/Qwen2.5-7B-Instruct --seeding
  nf seed-status Qwen/Qwen2.5-7B-Instruct --no-seeding`,

  search: `nf search — Search catalog models and datasets

Usage:
  nf search <query> [options]

Options:
  --relay, --relays <url>  Nostr relay URL(s), comma-separated
  --root <npub|hex>        Override Web-of-Trust root pubkey
  --max-distance <n>       Maximum WoT hop distance
  --no-wot                 Disable Web-of-Trust filtering

Examples:
  nf search "llama 3.2 gguf"
  nf search qwen --no-wot`,

  info: `nf info — Show metadata, files, hashes, and swarm health

Usage:
  nf info <org/model> [options]

Options:
  --relay, --relays <url>  Nostr relay URL(s), comma-separated
  --root <npub|hex>        Override Web-of-Trust root pubkey
  --max-distance <n>       Maximum WoT hop distance
  --no-wot                 Disable Web-of-Trust filtering

Examples:
  nf info bartowski/Llama-3.2-3B-Instruct-GGUF`,

  verify: `nf verify — Verify downloaded files against a Nostr event

Usage:
  nf verify --event-file <ev.json> [--dir <path>]

Options:
  --event-file <file>      Signed Nostr kind-2003 event JSON (required)
  --dir <path>             Directory containing files (default: .)

Examples:
  nf verify --event-file event.json --dir ./downloads/model`,

  wot: `nf wot — Manage local Web-of-Trust follow/mute graph

Usage:
  nf wot <action> [npub|hex] [options]

Actions:
  status | sync | check | follow | unfollow | mute | unmute | root

Options:
  --root <npub|hex>        Override Web-of-Trust root pubkey
  --max-distance <n>       Maximum follow-graph hop distance
  --include-overmuted      Include pubkeys muted by many follows
  --no-wot                 Disable Web-of-Trust filtering
  --sync-graph             Refresh local graph before running
  --no-public-relays       Use only explicitly configured relays
  --publish                Publish updated follow/mute list to relays
  --nsec <nsec1...>        Nostr signing key (or NF_NSEC env)
  --relay, --relays <url>  Nostr relay URL(s), comma-separated

Examples:
  nf wot status
  nf wot follow npub1... --publish`,

  publish: `nf publish — Hash, create .torrent, and publish to Nostr

Usage:
  nf publish <dir> --id <org/model> [options]
  nf publish <dir> --from-hf <org/model> [options]

Options:
  --id <org/model>         Catalog model or dataset identifier
  --from-hf <org/name>     Prefill metadata, pin revision & HF webseed
  --type <kind>            model (default) or dataset (--dataset)
  --title <text>           Human-readable display title
  --license <spdx>         License identifier (e.g. apache-2.0)
  --arch <name>            Architecture (e.g. llama, qwen2)
  --quant <name>           Quantization (e.g. Q4_K_M, BF16)
  --params <size>          Parameter count (e.g. 7B, 70B)
  --description <text>     Model card summary
  --revision <sha>         Upstream commit SHA
  --upstream <url>         Upstream repository URL
  --webseed <url>          BEP-19 web seed URL (repeatable)
  --flat-webseed <url>     Flat HTTP web seed base URL (repeatable)
  --no-hf-webseed          Skip HF flat webseed when using --from-hf
  --piece-length <n>       Power-of-two piece length >= 16384 (BEP-52)
  --tracker <url>          Tracker URL (repeatable)
  --no-default-trackers    Omit built-in public trackers
  --out <dir>              Write .torrent and event JSON to directory
  --nsec <nsec1...>        Nostr signing key (or NF_NSEC env)
  --relay, --relays <url>  Nostr relay URL(s), comma-separated

Examples:
  nf publish ./model --id org/my-model --license apache-2.0
  nf publish ./qwen --from-hf Qwen/Qwen2.5-7B-Instruct --nsec nsec1...`,

  patch: `nf patch — Inspect, list, publish, export, or apply weight patches

Usage:
  nf patch inspect <file|event-id>
  nf patch list [--base <org/model>] [--limit N]
  nf patch publish <file> --base <org/model> [options]
  nf patch export <event-id> --out <file> [--zlib]
  nf patch apply <file|event-id> --model <path> [options]

Options:
  --base <org/model>       Base model ID (for list/publish)
  --title <text>           Patch title (for publish)
  --summary <text>         Patch description (for publish)
  --model <path>           Target model file or dir (for apply)
  --out <path>             Output file path (for export/apply)
  --zlib                   Export compressed .zlib payload
  --dry-run                Preview publish or apply without writing
  --limit <n>              Max results (for list)
  --nsec <nsec1...>        Nostr signing key (or NF_NSEC env)
  --relay, --relays <url>  Nostr relay URL(s), comma-separated

Examples:
  nf patch list --base Qwen/Qwen2.5-7B-Instruct
  nf patch apply ./fix.safetensors --model ./model.safetensors --dry-run`,

  comment: `nf comment — Post a review or comment on a model

Usage:
  nf comment <org/model> --content <text> [options]

Options:
  --content <text>         Comment body text (required)
  --nsec <nsec1...>        Nostr signing key (or NF_NSEC env)
  --relay, --relays <url>  Nostr relay URL(s), comma-separated

Examples:
  nf comment Qwen/Qwen2.5-7B-Instruct --content "Verified Q4_K_M works"`,

  report: `nf report — Report spam, malware, or mislabeled entries

Usage:
  nf report <org/model> --type <reason> [options]

Options:
  --type <reason>          spam|mislabeled|malware|scam|other (required)
  --content <text>         Additional details for the report
  --nsec <nsec1...>        Nostr signing key (or NF_NSEC env)
  --relay, --relays <url>  Nostr relay URL(s), comma-separated

Examples:
  nf report spam/fake-model --type spam --content "Corrupted weights"`,

  import: `nf import — Import catalog entries from an external source

Usage:
  nf import <openface|pirateface|6529> [org/name ...] [options]

Options:
  --limit <n>              Maximum number of entries to import
  --type <kind>            Filter by model or dataset
  --min-seeders <n>        Minimum seeder count threshold
  --with-health            Fetch swarm health counts during import
  --scrape                 Live-scrape trackers before publishing
  --timeout <dur>          Tracker scrape timeout
  --dry-run                Preview imported events without publishing
  --force                  Re-publish entries already in catalog
  --file <path>            Import from a local snapshot file
  --url <url>              Override source feed URL
  --nsec <nsec1...>        Nostr signing key (or NF_NSEC env)
  --relay, --relays <url>  Nostr relay URL(s), comma-separated

Examples:
  nf import openface --limit 25 --dry-run
  nf import pirateface --min-seeders 2 --scrape --nsec nsec1...`,

  scrape: `nf scrape — Query BitTorrent trackers for swarm health

Usage:
  nf scrape <org/model> | --all [options]

Options:
  --all                    Scrape all models in the relay catalog
  --tracker <url>          Additional tracker URL (repeatable)
  --no-default-trackers    Omit built-in public trackers
  --timeout <dur>          Per-tracker timeout (default: 8s)
  --publish                Publish updated health counts to Nostr
  --nsec <nsec1...>        Nostr signing key (required with --publish)
  --revision <sha>         Pin a specific revision
  --relay, --relays <url>  Nostr relay URL(s), comma-separated

Examples:
  nf scrape bartowski/Llama-3.2-3B-Instruct-GGUF
  nf scrape --all --timeout 10s --publish --nsec nsec1...`,

  "hf-import": `nf hf-import — Fetch repo metadata and file hashes from Hugging Face

Usage:
  nf hf-import <org/name> [options]

Options:
  --dataset                Fetch a Hugging Face dataset repository
  --revision <rev>         Branch, tag, or commit SHA (default: main)
  --out <dir>              Write hf-import.json into directory

Examples:
  nf hf-import Qwen/Qwen2.5-7B-Instruct
  nf hf-import cais/mmlu --dataset --out ./meta`,

  profile: `nf profile — Configure Nostr identity, Lightning Zaps & Monero Xaps (NKIP-0002)

Usage:
  nf profile --show [options]
  nf profile --name "Your Lab" --lud16 you@cake.cash --xmr 8... [options]

Options:
  --show                   Display current kind:0 & NIP-A3 (kind:10133) profile
  --name <name>            Display name shown on /seed leaderboard & /p/<npub>
  --about <bio>            Short bio / lab description
  --lud16 <user@domain>    Lightning Address for NIP-57 Zaps
  --xmr <address>          Monero mainnet address for NKIP-0002 Xaps (kind:10133)
  --website <https://...>  Public website URL
  --picture <https://...>  Avatar image URL (https://)
  --nsec <nsec1...>        Nostr signing key (or NF_NSEC / publisher.key)
  --key-file <path>        Override ~/.config/nostrface/publisher.key
  --relay, --relays <url>  Nostr relay URL(s), comma-separated
  --json                   Output JSON

Examples:
  nf profile --show
  nf profile --name "Teske's Lab" --lud16 lab@cake.cash --xmr 89BX...`,

  torznab: `nf torznab — Run a Torznab indexer server at /api

Usage:
  nf torznab [options]

Options:
  --port <port>            Listen port (default: 9117)
  --host <addr>            Bind address (default: 127.0.0.1)
  --json                   Enable JSON responses alongside XML
  --relay, --relays <url>  Nostr relay URL(s) (required or NF_RELAYS)

Examples:
  nf torznab --port 9117 --relay wss://relay.nostrface.co
  nf torznab --port 9117 --json`,
};

const ALIASES: Record<string, string> = {
  download: "pull",
  "hf-proxy": "serve",
  "auto-seed": "pledge",
};

export function commandHelp(cmd: string): string | undefined {
  const canonical = ALIASES[cmd] ?? cmd;
  return COMMAND_HELP[canonical];
}
