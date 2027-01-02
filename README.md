<p align="center">
  <a href="https://nostrface.co">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/nostrface/.github/main/profile/banner-dark.svg" />
      <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/nostrface/.github/main/profile/banner-light.svg" />
      <img alt="NostrFace — Uncensorable AI weights, verified by math." src="https://raw.githubusercontent.com/nostrface/.github/main/profile/banner-dark.svg" width="100%" />
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://nostrface.co"><strong>nostrface.co</strong></a> ·
  <a href="https://nostrface.co/discover"><strong>Discover</strong></a> ·
  <a href="https://nostrface.co/trending"><strong>Trending &amp; Benchmarks</strong></a> ·
  <a href="https://nostrface.co/seed"><strong>Seed &amp; Rescue</strong></a> ·
  <a href="https://nostrface.co/forest"><strong>3D Model Forest</strong></a> ·
  <a href="https://nostrface.co/spaces"><strong>Spaces (NIP-5A)</strong></a> ·
  <a href="https://nostrface.co/cli"><strong>CLI &amp; Node</strong></a> ·
  <a href="https://nostrface.co/donate"><strong>Donate (Zero-KYC)</strong></a> ·
  <a href="https://x.com/nostrface"><strong>@nostrface</strong></a>
</p>

# NostrFace (`nostrface.co` / `nostrface.com`)

A **Nostr-native, censorship-resistant discovery, verification, and P2P distribution layer for open-weight AI models, datasets, and static Spaces**.

Publish and discover content-addressed **BEP-52 hybrid (v1+v2)** BitTorrent swarms via Schnorr-signed **NIP-35 (`kind:2003`)** manifests, **Open Archive Protocol (`kind:3420` / `kind:33420`)** witness trees, and **NIP-5A (`kind:35128`)** Blossom-hosted Spaces. Actual file transfer runs peer-to-peer over BitTorrent (trackers + DHT), with commit-pinned HTTPS WebSeeds and IPFS (`["ipfs", "<cid>"]`) gateways as fallback — and **strict per-file SHA-256 verification** as the trust boundary before a single byte is loaded or seeded.

No central gatekeeper, no mandatory account, no KYC, no telemetry — the network is the relay set you choose (including a **1-click local SQLite-WAL relay** built right into `nf ui`). Available in **6 languages** (`en`, `fr`, `es`, `pt-BR`, `zh`, `ja`) across clearnet, a **zero-JS Tor `.onion` mirror**, and decentralized **NIP-5A Nsites**.

Requirements: `docs/OpenWeights-PRD.md`. Stack decisions: `DESIGN.md`. Release history: [`CHANGELOG.md`](CHANGELOG.md).

## Highlights

- **4,360+ Verified Archives (~445 TB) & Multi-Runtime Native CLIs:** Zero-runtime single-binary CLIs in **Rust ([`nostrface/nf-rs`](https://github.com/nostrface/nf-rs) `v0.8.2`)** and **Go ([`nostrface/nf-go`](https://github.com/nostrface/nf-go))** alongside the TypeScript reference monorepo (`apps/cli`). Universal Hugging Face upstream fallback turns `nf` into a drop-in `hf` replacement (`nf pull <org/model> --publish --seed`, `nf serve` `HF_ENDPOINT` proxy, `--slice s00` ~8 GiB partial seeding, `nf patch` `kind:2006` weight patches, and `--nostr-proxy` Tor/SOCKS5h).
- **High-Efficiency Rust + SQLite-WAL Relay (`nf-relay`) & 1-Click Local/LAN Relay in `nf ui`:** Production relays and self-hosters run the native Rust `nf-relay` (`~57 MB` steady RSS, `0` swap, non-blocking SWR gzipped HTTP views, automatic migration from legacy `events.json`). Inside `nf ui` (`Relays` tab or `nf ui --local-relay`), users can start an embedded local/LAN SQLite-WAL relay and mirror the entire catalog in one click — `nf` automatically queries local/LAN SQLite first (`< 1 ms`) before touching public relays.
- **Pre-Download Supply-Chain Forensics (Weight X-Ray & Pickle Risk):** Automated 7-check [`weight-xray`](https://github.com/aktor-lab/weight-xray) HTTP-Range tensor inspection across `2,300+` checkpoints exposes outlier spikes, abliteration/heretic damage, NaN/Inf corruption, VRAM fit, and relabeled architectures *before* you pull 40 GB — paired with top-level **Pickle Risk** warnings on legacy `.pkl`/`.pt`/`.bin` repos.
- **Zero-Download Client-Side Parquet Dataset Viewer (`520+` Datasets):** Preview multi-gigabyte `.parquet` shards directly in the browser via HTTP `Range` footer + 25-row page streaming (`hyparquet` + ZSTD/LZ4/Brotli codecs, saving >99% bandwidth).
- **Decentralized Hugging Face Spaces (`NIP-5A` Nsites at `/spaces`):** Mirror static and static-built Docker HF Spaces onto content-addressed Blossom servers (`kind:35128` / `kind:15128`), viewable anywhere without Hugging Face uptime.
- **3D Model Forest (`/forest` & 16-Family Canopies `/families`):** Interactive WebGL lineage forest with Sunlit / Pandora Night modes, species-distinct family canopies, and anonymous live co-explorer lantern wisps (`kind:20013` / `kind:20015`).
- **Community Guardians (`/seed`), NKIP-0002 Monero Xaps & Zero-KYC `/donate`:** 3-tab guardian leaderboard (`Rescuers`, `Disk Live`, `Publishers`) with real `kind:0` profiles & WoT badges, peer-to-peer **NIP-57 Lightning Zaps** + **NKIP-0002 Monero Xaps** (`kind:10133` NIP-A3 discovery, `kind:1059` NIP-59 gift-wraps, `kind:9042` receipts, `nf profile --xmr`), and a pure zero-KYC Lightning / Monero / Bitcoin donation console.

## Architecture

```
                ┌──────────────────────────────────────────────────────────┐
                │                       Nostr Relays                       │
                │   wss:// public fleet · self-hosted · or embedded LAN    │
                │   kind 2003 archives · 2005 health · 2006 weight patches │
                │   3420/33420 OAP · 35128 Spaces · 10133/9042 Monero Xaps │
                └──────────▲───────────────────────────────────▲───────────┘
                           │ NIP-01 EVENT/REQ (loopback-first) │
        ┌──────────────────┴─────────────┐     ┌───────────────┴────────────────┐
        │  Native nf CLI & Local UI      │     │  Web / Tor .onion / Nsite      │
        │  nf-rs (librqbit + nf-relay)   │     │  Discover · Parquet Preview    │
        │  nf-go · apps/cli (TypeScript) │     │  Weight X-Ray · 3D Forest      │
        │  nf ui [--local-relay] · serve │     │  Spaces · Seed · Xaps & Zaps   │
        └──────────────────┬─────────────┘     └───────────────┬────────────────┘
                           │  BEP-52 hybrid (v1+v2) · BEP-47 slices · OAP trees
                           │  Schnorr sig verify + per-file SHA-256 trust boundary
                           ▼
        ┌──────────────────────────────────────────────────────────────────┐
        │  BitTorrent Swarm (UDP/HTTP trackers + DHT) → WebSeeds → IPFS    │
        │  magnet:?xt=urn:btih:<v1>&xt=urn:btmh:1220<v2>&tr=…&ws=…         │
        └──────────────────────────────────────────────────────────────────┘

        ┌──────────────────────────────────────────────────────────────────┐
        │  nf-relay (Rust + SQLite WAL in nf-rs, parity w/ server/relay)   │
        │  ~57 MB RSS · non-blocking SWR gzipped /catalog-index.json v2    │
        │  NIP-01/09/11/25/28/35/56/59 · auto-migrates legacy events.json  │
        └──────────────────────────────────────────────────────────────────┘
```

## Quickstart

### 1-Command Native CLI, Local UI & Relay (macOS, Linux & Windows — Zero Runtime)

Installs native zero-dependency **`nf`** and **`nf-relay`** binaries (`nf-rs`, with automatic `SHA256SUMS` verification; falls back to `nf-go`, or set `NF_FLAVOR=node` for the Node.js bundle):

**macOS / Linux / Git Bash:**
```bash
curl -fsSL https://nostrface.co/install.sh | sh
```

**Windows (PowerShell):**
```powershell
irm https://nostrface.co/install.ps1 | iex
```

**Run your local dashboard, relay, or seeder:**
```bash
nf ui --local-relay   # local web UI + HF_ENDPOINT proxy (127.0.0.1:8765) + embedded SQLite relay (127.0.0.1:7284)
nf pledge             # interactive autopilot seeder: disk cap, upload cap, rescues endangered swarms
nf pull Qwen/Qwen3-8B-GGUF --seed
nf upgrade            # SHA-256-verified self-update
```

<p align="center">
  <img src="apps/web/public/nf-ui.png" alt="NostrFace local web UI running at 127.0.0.1:8765/ui" width="820" />
</p>

### 1-Command Docker Seeder (`amd64` + `arm64`, zero Node setup)

```bash
# Autopilot rescue seeder (50G disk cap, 5 MB/s upload cap)
docker run -d --name nostrface-seeder --restart unless-stopped \
  -p 51413:51413/tcp -p 51413:51413/udp \
  -v nf-data:/data \
  ghcr.io/nostrface/nf pledge --disk 50G --upload-limit 5M --yes

# Or cross-seed existing Hugging Face / Ollama / LM Studio caches (0 extra disk)
docker compose -f docker-compose.seeder.yml up -d
```

### Build from Source

```bash
pnpm install                # install workspace deps
pnpm -r rebuild              # ONCE per checkout: fetch native addons (see below)
pnpm -r build                # build every package
```

> **Native addons.** The default BitTorrent engine (`webtorrent`) loads two native
> N-API addons, `node-datachannel` (WebRTC) and `utp-native` (uTP). They are
> allow-listed in `pnpm-workspace.yaml` (`onlyBuiltDependencies`), but pnpm 10
> does not re-run install scripts on an existing checkout, so run
> `pnpm -r rebuild` once. If the engine still fails to load, `nf download`
> warns and falls back to web seeds; `NF_ENGINE=none` disables the engine
> entirely (web seeds only, no BitTorrent sockets opened).
>
> **Alternative engine (`spill`).** To avoid Node native addons and get full
> BEP-52 v2 + hybrid swarm support, pass `--engine spill` or set
> `NF_ENGINE=spill` (requires a running [`spill`](https://spill.rs) >= 0.8.4
> daemon; override the socket path with `--spill-socket` or `SPILL_SOCKET`).

Start a self-hosted or LAN relay (native Rust SQLite-WAL `nf-relay` recommended — ~57 MB RAM for 4,300+ archives, auto-migrates legacy `events.json` on first boot):

```bash
# Option A: Standalone native Rust relay binary (installed by install.sh)
nf-relay --host=0.0.0.0 --port=7284 --data=/var/lib/nostrface/events.db

# Option B: Subcommand inside `nf` (optionally mirrors the full public catalog on boot)
nf relay --host 0.0.0.0 --port 7284 --sync

# Option C: Reference Node.js relay (1:1 protocol parity; optional in-process tracker scraper)
node server/relay/dist/index.js --port=7284 --data=/var/lib/nf-relay/events.json
NF_SCRAPE_NSEC=nsec1... node server/relay/dist/index.js --port=7284 \
  --data=/var/lib/nf-relay/events.json --scrape-interval=15m
```

### Open Archive Protocol (OAP)

NostrFace derives a [tree ID](https://github.com/OpenArchiveProtocol/spec) from
signed file paths, byte sizes and SHA-256 digests. Use an
`oap:tree:sha256:<64 hex digits>` ID with `nf download` or `/model/<id>`.
The client checks the metadata first and verifies downloaded files separately.
Compacted kind-2003 announcements retain the publisher’s claimed ID, but only
complete trees qualify for content lookup. Torrent hash lookup still works.

The HF archiver continues publishing kind 2003 by default. Set
`ARCHIVER_OAP_DUAL_EMIT=1` to also publish a classical witness keyset and
manifest (kind 3420), then a seven-day location (kind 33420). For large
trees, configure `ARCHIVER_OAP_TREE_DIR` as a dedicated static directory and
`ARCHIVER_OAP_TREE_URL` as its public HTTPS base URL. The archiver checks that
the hosted JSON matches the generated tree before announcing it. Missing
settings or failed readback skip native publication for that archive and
leave the successful kind-2003 publication intact.

Preview the web client:

```bash
pnpm --filter @nostrface/web preview   # serves the built static bundle
```

CLI examples (every command prints JSON for agents):

```bash
# publish a local model directory as a signed kind-2003 event
nf publish ./model-dir \
  --id openweights/demo-model --title "Demo Model" \
  --license apache-2.0 --arch llama --quant Q4_K_M --params 8B \
  --nsec <nsec1...|64-hex> --relays ws://127.0.0.1:7284 \
  --webseed http://my-seed.example/files/ --out ./out

# publishes a BEP-52 hybrid (v1+v2) torrent; default public UDP trackers are
# added (override: --tracker <url>... / --no-default-trackers).
# --webseed = BEP-19 seed (torrent url-list + magnet ws=); --flat-webseed =
# base URL joined as base + <file path> (event only, see "Web seeds" below)

# prefill from a Hugging Face repo (metadata; no download required).
# Records the commit sha as `revision`, upstream LFS sha256 per file, formats,
# size, and a flat web seed https://huggingface.co/[datasets/]<id>/resolve/<sha>/
# (HF_TOKEN env is passed through for gated/private repos)
nf hf-import meta-llama/Llama-3-70B
nf hf-import HuggingFaceFW/fineweb-edu --dataset
nf publish ./model-dir --id meta-llama/Llama-3-70B --from-hf meta-llama/Llama-3-70B --nsec ...
# local bytes must match the pinned upstream revision, or publish fails
nf publish ./ds-dir --from-hf acme/corpus --dataset --nsec ...
nf publish ./my-data --id me/my-data --type dataset --nsec ...   # formats auto-detected

# import live swarms from OpenFace (MIT JSONL snapshot) or PirateFace (public API)
# Publishes signed kind-2003 events with hybrid v1+v2 infohashes, trackers, per-file
# SHA-256 digests, and BEP-19/flat web seeds (deduplicated by infohash on the relay).
# Use --with-health for upstream claimed counts, or --scrape to verify live via trackers.
nf import openface --limit 50 --min-seeders 1 --with-health --nsec ... --relays ws://127.0.0.1:7284
nf import pirateface --limit 25 --with-health --nsec ... --relays ws://127.0.0.1:7284
nf import pirateface meta-llama/Llama-3.1-8B-Instruct --scrape --nsec ... --relays ws://127.0.0.1:7284
nf import openface --dry-run --limit 10   # preview without signing or publishing

# search / info / download / verify
nf search "qwen 72b" --relay ws://127.0.0.1:7284
nf info openweights/demo-model --relay ws://127.0.0.1:7284
nf download openweights/demo-model --dir ./models --relay ws://127.0.0.1:7284
nf download meta-llama/Llama-3-70B --revision <sha> --author <npub> --dir ./models --relay ws://127.0.0.1:7284
nf verify --event-file out/openweights-demo-model.event.json --dir ./models

# P2P: peers first (trackers + DHT), then web seeds for anything missing;
# every file is sha256-re-verified against the event either way
nf download openweights/demo-model --dir ./models --seed                 # keep seeding until Ctrl-C
nf download openweights/demo-model --dir ./models --seed-ratio 2        # …or until ratio 2
nf download openweights/demo-model --dir ./models --seed-time 1h        # …or for 1 hour
nf download openweights/demo-model --dir ./models --no-dht --tracker udp://my.tracker:6969
nf download openweights/demo-model --dir ./models --no-p2p              # web seeds only
# --peer-timeout 15s (120s when there are no web seeds), --stall-timeout 60s

# pull, SHA-256 verify on disk before load, and boot local llama-server / mlx_lm / vllm / ollama
nf run OBLITERATUS/Inkling-2-Mini-OBLITERATED --port 8080
nf run Qwen/Qwen3-8B-GGUF --chat -- -ngl 99 -c 8192

# seed files you already have (rebuilds the hybrid torrent, checks it
# matches the event's infohash, then announces)
nf seed ./models --id openweights/demo-model [--torrent demo-model.torrent] [--seed-time 24h]

# turn your local ~/.cache/huggingface/hub into live BitTorrent seeds (zero extra disk)
nf seed-hf-cache --dry-run                                 # preview local HF snapshots vs relays
nf seed-hf-cache                                           # verify & seed already-indexed snapshots
nf seed-hf-cache --publish --nsec $NF_NSEC                 # index unindexed snapshots + seed all

# cross-seed by SHA-256 across Ollama, LM Studio, ModelScope, HF cache & NAS (0 bytes copied)
nf cross-seed --auto --dry-run                             # preview matched swarms across local stores
nf cross-seed --auto --dir /mnt/nas/models --daemon        # stage 0-byte symlinks + auto-adopt every 30m

# swarm health: BEP-15 UDP / BEP-48 HTTP tracker scrape (max across trackers)
nf scrape openweights/demo-model
nf scrape --all --publish --nsec <scraper nsec>   # sign kind-2005 tracker-scrape events

# social: comment (2004), seeding status (2005), report (1984 NIP-56)
nf comment openweights/demo-model --content "works great" --nsec ... --relay ws://127.0.0.1:7284
nf seed-status openweights/demo-model --nsec ... --relay ws://127.0.0.1:7284
nf report openweights/demo-model --type spam --nsec ... --relay ws://127.0.0.1:7284

# drop-in local HF_ENDPOINT proxy (serves from P2P/WebSeed/IPFS with SHA-256 verification)
nf serve --port 8765
HF_ENDPOINT=http://127.0.0.1:8765 python -c 'from huggingface_hub import snapshot_download; snapshot_download("Qwen/Qwen3-8B-GGUF")'

# selective ~8 GiB BEP-47/52 slice pull & seeding + kind-2006 surgical weight patches
nf pull deepseek-ai/DeepSeek-R1 --slice s00 --seed
nf patch list --model Qwen/Qwen3-8B
nf patch apply <patch-event-id> --dir ./Qwen/Qwen3-8B

# configure Nostr publisher profile (kind:0) + Lightning Zaps (lud16) + NKIP-0002 Monero Xaps (kind:10133)
nf profile --name "My Lab" --lud16 lab@getalby.com --xmr 89BX1B9o...

# Torznab indexer for Sonarr/Radarr/Prowlarr-style automation
nf torznab --port 9117 --relay ws://127.0.0.1:7284
curl "http://127.0.0.1:9117/api?t=caps"
curl "http://127.0.0.1:9117/api?t=search&q=demo"
nf torznab --port 9117 --relay ws://127.0.0.1:7284 --json   # JSON mode for agents
```

## Public catalog & open discovery APIs

Every catalog endpoint is public, edge-cached, CORS-enabled (`Access-Control-Allow-Origin: *`), and requires **zero accounts or API keys**:

| Endpoint | Format & Payload |
|---|---|
| `https://nostrface.co/api/catalog.jsonl` | **NDJSON catalog** (`1` JSON object per line: `modelId`, `type`, `revision`, `license`, `formats`, `hasPickle`, `hashesPublished`, `btih`, `btmh`, `oapContentId`, `totalSize`, `filesCount`, `seeders`, `leechers`, `revisionSeeders`, `supersededBy`, `pubkey`, `createdAt`; supports `?dedupe=swarm` & `?canonical=1`) — ideal for preservation daemons, cross-catalog hash audits, and scripts |
| `https://nostrface.co/api/torrents/<btih>.torrent` | **Verified `.torrent` metainfo** (accepts 40-hex `btih` or 64-hex `btmh`; `SHA-1`/`SHA-256` verified at edge with BEP-19 WebSeed `url-list`) |
| `https://nostrface.co/api/stats.json` | **Live metrics & parsed archive summaries** (`totalArchives`, `models`, `datasets`, `totalBytes`, `seeders`, `archives[]`) |
| `https://nostrface.co/api/catalog.json` | **Full signed Nostr snapshot** — raw Schnorr-signed `kind:2003` manifests & `kind:2005` tracker-scrape health events (`curl --compressed` recommended) |
| `wss://relay.nostrface.co` (`relay2`, `relay3`) | **Direct NIP-01 / NIP-35 WebSocket relays** (`["REQ","cat",{"kinds":[2003]}]`) or full local SQLite mirror via `nf relay --sync` |
| `https://nostrface.co/feed.xml` (`?endangered=1`) | **RSS 2.0 BitTorrent feed** for auto-seeding new or endangered (`<3` seeders) swarms in qBittorrent, Transmission, or Deluge |
| `https://nostrface.co/api/torznab` | **Torznab indexer API** for Prowlarr, Jackett, and automated seedboxes |
| `https://nostrface.co/llms.txt` | **AI agent manifest** — machine-readable protocol, CLI, and endpoint index |

```sh
# Stream 1-line-per-archive NDJSON catalog (revision + v1 btih + v2 btmh)
curl -fsSL https://nostrface.co/api/catalog.jsonl | head -n 5

# Inspect live catalog KPIs
curl -fsSL https://nostrface.co/api/stats.json | jq '{totalArchives,models,datasets,seeders}'

# Download full Schnorr-signed kind:2003 + kind:2005 Nostr event snapshot
curl --compressed -fsSL https://nostrface.co/api/catalog.json -o nostrface-catalog.json
```

## Event tags (kind 2003)

All P2P-slice tags are additive; older events still parse. New tags are
**bold**.

| Tag | Meaning |
|---|---|
| `["title", t]` + `["t", t]` | title. **`title`** is the NIP-35 tag; `t` is the legacy title, still emitted this release (see DESIGN.md §8) |
| `["d", "org/name"]` | model / dataset id (HF-style) |
| `["x", v1hex]` | BitTorrent v1 infohash (NIP-35) |
| **`["i", "btmh:1220<v2hex>"]`** | BitTorrent v2 infohash (multihash, like magnet `urn:btmh`) |
| **`["tracker", url]`** | repeatable announce URL (NIP-35) |
| **`["type", "model" \| "dataset"]`** | missing ⇒ `model` |
| **`["revision", sha]`** | upstream commit the bytes are pinned to (e.g. HF commit) |
| **`["upstream", url]`** | e.g. `https://huggingface.co/<id>` |
| **`["format", fmt]`** | repeatable, derived from file extensions (`gguf`, `safetensors`, `parquet`, …) |
| **`["size", bytes]`** | total payload size |
| `["file", name, size, piecesRoot?]` | repeatable; **4th element** = v2 per-file pieces root (hex) |
| `["sha256", name, hex]` | official per-file SHA-256 — the download trust boundary |
| `["webseed", url, "flat"?]` | repeatable; **`"flat"`** ⇒ file URL = `url + path` (see below) |
| **`["ipfs", cid]`** | optional content-addressed IPFS CID fallback (verified against `sha256` tags) |
| **`["base_model", id]`** | optional upstream base checkpoint (drives `/forest` & `/families` lineage trees) |
| `license` / `architecture` / `quantization` / `params` / `category` | metadata |
| `["seeders", n]` / `["leechers", n]` | optional publisher self-report (shown as "claimed") |

Swarm health is a separate kind-**2005** event with
`["source","tracker-scrape"]`, `x`, optional `i` btmh, `t` = model id,
`seeders`, `leechers`, `completed` and the `tracker`s that answered.

## Hybrid torrents, trackers and DHT

- `nf publish` builds a **BEP-52 hybrid (v1+v2)** torrent: one info dict
  carrying v1 `pieces` + BEP-47 pad files *and* the v2 `file tree` /
  `piece layers`. Its v1 and v2 infohashes are byte-identical to
  libtorrent's (golden fixtures in `packages/core/test/fixtures/hybrid/`).
  Magnets carry both `xt=urn:btih:` and `xt=urn:btmh:1220…`. Piece length
  is a power of two ≥ 16 KiB (`--piece-length`, else picked from size).
- **Default trackers** (`DEFAULT_TRACKERS` in `packages/core/src/trackers.ts`;
  added to `announce-list`, magnets and `tracker` tags):
  `udp://tracker.opentrackr.org:1337/announce`,
  `udp://open.stealth.si:80/announce`,
  `udp://tracker.torrent.eu.org:451/announce`,
  `udp://exodus.desync.com:6969/announce`. Explicit `--tracker <url>`
  (repeatable) goes first; `--no-default-trackers` drops the defaults
  (`nf publish`, and `nf scrape`, which otherwise falls back to them for
  events without `tracker` tags).
- The CLI engine also uses the **DHT** by default; `--no-dht` turns it off.
  LSD and UPnP/NAT-PMP are always off.

> **Privacy: trackers and DHT peers see your IP.** Announcing to a public
> tracker (or the DHT) tells its operator and every peer which infohash your
> IP is fetching or seeding. For anonymity use `--no-default-trackers`
> + `--no-dht` with your own tracker, `--no-p2p` (web seeds only, ideally via
> Tor/proxy), or `NF_ENGINE=none`. Relays and web seeds never learn more
> than they already did.

## Web seeds: BEP-19 vs flat

- `["webseed", url]` (`--webseed`): BEP-19. Goes into the torrent `url-list`
  and the magnet `ws=`, so every BitTorrent client can use it.
- `["webseed", url, "flat"]` (`--flat-webseed`): the file URL is simply
  `url + <file path>`. This is what Hugging Face serves:
  `https://huggingface.co/[datasets/]<id>/resolve/<revision>/` — pinned to
  the commit, so the bytes can't drift. BEP-19 would append
  `<torrent-name>/<path>`, which doesn't match HF's layout, so flat seeds are
  **event-only** (not in `url-list`/`ws=`); `nf download` uses them, other
  clients still get peers + BEP-19 seeds.

## Datasets and revisions

- `nf hf-import <id> --dataset` / `nf publish --from-hf <id> --dataset` use
  `/api/datasets/<id>`; `nf publish --type dataset` (or `--dataset`) for
  local data. Formats are auto-detected from extensions.
- `--from-hf` records `revision` (HF commit sha), `upstream`, per-file LFS
  sha256 from the HF tree API, `format`, `size`, and a flat HF web seed.
  Local bytes must match the pinned upstream revision, or publish fails.
- `nf download <id> --revision <sha|≥7-char prefix>` picks the event for that
  revision; otherwise the newest event (from `--author`/`NF_TRUSTED_AUTHORS`
  when set) wins.
- The web client has Models | Datasets tabs, facets (format, size bucket,
  license, health, architecture, quantization), sorting and pagination.

## Swarm health and its trust model

- `nf scrape <id> | --all` scrapes the event's trackers (BEP-15 UDP, BEP-48
  HTTP), takes the max across trackers and classifies: **endangered** < 3
  seeders, **vulnerable** 3–9, **immortal** ≥ 10.
- `--publish --nsec <key>` signs kind-2005 `tracker-scrape` events. A relay
  operator can run the same bot in-process with
  `--scrape-interval=15m --scrape-nsec=…` (or `NF_SCRAPE_NSEC`).
- **Anyone can sign a scrape event, so the web client shows health as
  "trusted" only for scrape events signed by pubkeys you follow** (Settings →
  Web-of-Trust follow list). Everything else — scrapes from unfollowed keys
  and the publisher's own `seeders`/`leechers` tags — is labelled "claimed".
  With an empty follow list every number is "claimed".
- **Operators:** publish your scraper's **npub** (README of your relay, your
  site, a pinned note). **Users:** add that npub in Settings to see trusted
  health. Use a dedicated scraper key, not your publishing key.

## Security & privacy model

- **NIP-07 in the browser**: the web client signs with an extension when
  present; otherwise it generates a local nsec kept in localStorage with a
  clear warning. Keys never leave the client.
- **Strict signature verification** (PRD §6): every ingest path — the pool
  client, the relay server, and the event parser — runs nostr-tools
  `verifyEvent` and rejects/drops bad-signature events. Unverified or
  hash-mismatched publishers are flagged in the UI.
- **Tor / proxy notes**: the CLI and web client speak plain WebSocket;
  route them through Tor (e.g. `torsocks node apps/cli/dist/cli.js ...`) or
  your own proxy for privacy. No telemetry, no analytics, no phone-home
  endpoints exist anywhere in this codebase.
- **Hash verification**: downloads are SHA-256-verified against the hashes
  published in the kind-2003 event; tampered files are reported as `tampered`
  with a non-zero exit code. This holds for P2P too: BitTorrent piece hashes
  only prove the bytes match the torrent; the event's `sha256` tags are the
  trust boundary, and `--seed` never seeds a file that failed them.
- **BitTorrent exposure**: see the privacy note under "Hybrid torrents,
  trackers and DHT" (`--no-default-trackers`, `--no-dht`, `--no-p2p`,
  `NF_ENGINE=none`).

## PRD requirement → implementation map

| PRD section | Requirement | Implementation |
|---|---|---|
| §5.1 Publishing | Signed kind-2003 event: title, infohash, files+sizes, SHA-256, modelId, license/arch/quant/params, web seeds, categories | `packages/core/src/nip35.ts` (`createModelEvent`/`parseModelEvent`), `nf publish` |
| §5.1 | v1 + v2 (BEP-52) infohashes "where relevant" | BEP-52 hybrid torrents (`createHybridTorrent`, libtorrent golden vectors); `x` + `i btmh:1220…` tags; dual-`xt` magnets (DESIGN.md §6) |
| §5.1 | One-click publish from local files or Hugging Face repo | `nf publish <dir>` + `nf hf-import` / `nf publish --from-hf` prefill |
| §5.2 Discovery | Query relays for kind 2003; filters by name/org, license, arch, recency | `RelayPool.query`, `nf search`, web Discover/Search |
| §5.2 | Web-of-trust filtering | Follow-list filter in web client (kind 10000-style WoT) |
| §5.3 Download | Magnet from event, web seeds, resume, auto SHA-256 verify | `nf download`: webtorrent peers (trackers/DHT) → BEP-19/flat web-seed fallback with resume → SHA-256 re-verify; `--seed`, `nf seed`, `nf verify` |
| §5.2/§5.4 | Seeding status / swarm health | `nf scrape [--publish]`, relay `--scrape-interval`; kind-2005 `tracker-scrape`; web health badges + Swarm page (trusted = followed scraper) |
| §5.4 Social | Comments (2004), seeding status (2005), report (1984), mute | `nf comment`, `nf seed-status`, `nf report`; web threads + trust badges |
| §5.5 Agents | CLI with JSON output; Torznab endpoint; simple agent API | all `ow` commands print JSON; `nf torznab` serves `/api?t=caps|search|tvsearch` (+ `--json`) |
| §4 Relays | Self-hostable relay | `server/relay` (`nf-relay`): NIP-01 + NIP-09 deletion, `--data` persistence, strict sig verification |
| §6 Privacy | No telemetry, keys stay client-side, Tor/proxy support | no network calls except user-chosen relays + optional Hugging Face API |
| §6 Security | Strict signature verification, low-trust warnings | `verifyEvent` everywhere; UI trust badges |
| §10 Success | Publish → discover → download with zero websites | verified live in `docs/verification/e2e-run.log`; P2P (peer-only download + scrape → health event) in `docs/verification/p2p-verification.md` |

## Verification

P2P slice: `docs/verification/p2p-verification.md` (e2e transcript of
hybrid publish → peer-only download → tracker scrape → signed health event,
plus Search-facets / Swarm / Detail-health screenshots).

The full live transcript (publish → search → info → download → verify,
tamper detection, missing-file detection) is committed at
`docs/verification/e2e-run.log`. The exact commands it ran:

```bash
nohup node server/relay/dist/index.js --port=7777 > /tmp/nf-relay.log 2>&1 &
nohup node scripts/ow-static-server.mjs /tmp/ow-fixture 8099 > /tmp/ow-http.log 2>&1 &

node apps/cli/dist/cli.js publish /tmp/ow-fixture \
  --id openweights/demo-model --title 'NostrFace Demo' \
  --license apache-2.0 --arch llama --quant Q4_K_M --params 8B \
  --nsec <64-hex> --relays ws://127.0.0.1:7777 \
  --webseed http://127.0.0.1:8099/ --out /tmp/ow-out

node apps/cli/dist/cli.js search demo-model --relay ws://127.0.0.1:7777
node apps/cli/dist/cli.js info openweights/demo-model --relay ws://127.0.0.1:7777
node apps/cli/dist/cli.js download openweights/demo-model --dir /tmp/ow-dl --relay ws://127.0.0.1:7777
node apps/cli/dist/cli.js verify --event-file /tmp/ow-out/ev.json --dir /tmp/ow-dl   # exit 0
# one-byte tamper of a downloaded file, then:
node apps/cli/dist/cli.js verify --event-file /tmp/ow-out/ev.json --dir /tmp/ow-dl   # tampered, exit 1
# delete a file, then:
node apps/cli/dist/cli.js verify --event-file /tmp/ow-out/ev.json --dir /tmp/ow-dl   # missing, exit 1
```

Torznab live output (kind-2003 event → Torznab item):

```console
$ curl "http://127.0.0.1:9118/api?t=search&q=demo"
<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:attr="http://www.newznab.com/DTD/2010/feeds/attributes/">
  <channel>
    <title>NostrFace</title>
    <item>
      <title>NostrFace Demo</title>
      <link>magnet:?xt=urn:btih:d4544bb1589f0864804ea7e4f8be570f8f4ca038&amp;dn=openweights%2Fdemo-model&amp;xl=65549</link>
      <pubDate>Fri, 11 Dec 2026 18:25:50 GMT</pubDate>
      <size>65549</size>
      <category xbtid="2000" name="AI Models" />
      <attr name="infohash">d4544bb1589f0864804ea7e4f8be570f8f4ca038</attr>
      ...
    </item>
  </channel>
</rss>
```

## Tests

```bash
pnpm --filter @nostrface/core test   # protocol unit tests
pnpm --filter @nostrface/cli test    # CLI tests (publish/download/hf-import/torznab/social, local swarm + scrape)
pnpm --filter @nostrface/e2e test     # local e2e: smoke + P2P (relay + local tracker, no internet, DHT off)
pnpm -r build && pnpm typecheck && pnpm -r test   # everything
```

No test touches public trackers or the DHT: `apps/cli/vitest.config.ts`
sets `NF_ENGINE=none` for the suite, and the swarm tests / e2e opt in with a
local `bittorrent-tracker` and `dht: false`.

## License

MIT (PRD §6 "MIT or GPL-3.0+").