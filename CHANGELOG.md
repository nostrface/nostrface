# NostrFace Changelog

All notable shipments across `nostrface.co`, the `nf` CLI (`nostrface/nostrface`), the standalone Go CLI (`nostrface/nf-go`), and the standalone Rust CLI (`nostrface/nf-rs`).

---

## v0.8.1 (2027-01-02) — E2E Encrypted `nf login`, AI Agent Install Modal, Flagship #13 `River-1-Base`, OpenEvals v0.3 Blossom Loader & Lastcopy Catalog APIs (`nf-rs v0.8.9`, `nf-go v0.8.1`)

### E2E Encrypted Browser-to-CLI Auth (`nf login`) & Unified `nsec` Management (`31a890d`, `nf-rs v0.8.8`, `nf-go v0.8.1`)
- **Hardened Loopback Handoff (`nf-cli-auth-v1` + `/cli-auth`)**: Added `nf login` and `nf key <show|login|generate|import|clear>` across Node, Rust, and Go CLIs with ephemeral P-256 ECDH + RFC 5869 HKDF-SHA256 + AES-256-GCM encryption, terminal-only 6-character confirmation code (never placed in URL), 3-attempt lockout, and a `Separate CLI-Only Key` option on `/cli-auth`.
- **5-Tier `nsec` Resolution & Headless Auto-Provisioning**: Standardized `--nsec` → `--nsec-file` → `NF_NSEC`/`OW_NSEC` → `~/.config/nostrface/nkey` (`0600`) → legacy `publisher.key` read-only fallback, with automatic headless key provisioning and backup reminder when no GUI browser is available.

### Lastcopy Preservation Integration, File-Scanned `hasPickle` & `/api/torrents/<hash>.torrent` (`747b403`, `c56ac4a`, `#19`)
- **Enriched NDJSON Catalog (`GET /api/catalog.jsonl`, `?dedupe=swarm`, `?canonical=1`)**: Added normalized SPDX `license`, `formats`, file-scanned `hasPickle` (`238/238` exact match against OpenFace across `.pkl`/`.pickle`/`.pt`/`.pth`/`.ckpt`/`.joblib`/`.dill`/`.bin` + compressed variants), `hashesPublished`, `leechers`, `revisionSeeders`, and same-publisher `supersededBy`, plus `?dedupe=swarm` (healthiest live swarm per `(type, modelId, revision)`) and same-revision false-rare deduplication in `nf pledge` (`@nostrface/cli` and `nf-rs v0.8.9`).
- **Verified `.torrent` Metainfo Endpoint (`GET /api/torrents/<btih-or-btmh>.torrent`)**: Added 3-tier `.torrent` caching and reconstruction on Contabo (`hash-cache` rebuild, verified `btmh` peer mirror, and BEP-9 `ut_metadata`) with independent WebCrypto `SHA-1`/`SHA-256` `info`-slice verification and immutable caching at the Cloudflare Worker edge.

### "Install with an AI Agent" Modal, Flagship #13 `River-1-Base` & 8 TiB Fair-Lane Archiver (`d06ccc3`, `70be020`, `83839f5`, `2b01879`, `20a9bc2`, `e5a6070`)
- **AI Agent Install Modal (`AgentInstallModal.tsx`, `agentPrompt.ts`)**: Added 1-click hardened prompts on model detail pages with pinned 40-char `--revision`, `--author <npub>` + Infohash verification, non-blocking `nf pull` + detached background seeding, VRAM/RAM OOM guards, `nostrface.cx` fallback, PowerShell `curl.exe` / headless `nf ui --no-open` hints, and localized step-by-step `/guides/beginners` links across all 6 locales (plus expanded `DOC-01` Dense vs. MoE RAM, KV-cache, and split-GGUF rules).
- **Flagship #13 `River-1-Base` (`2.66T`) & Fair-Lane `8 TiB` Archiver**: Added `riverai-org/River-1-Base` (`2.66T` total / `52.8B` active / `1M` context) to the Month of Open Weights showcase, raised `MAX_USER_REPO_BYTES` to `8 TiB`, implemented fair per-lane hash-worker scheduling (`createHashWorkerScheduler`) with fast-lane burst anti-starvation and rolling 15s `MiB/s`, capped `t4-refresh` uncached files (`<= 1,000`), and fixed `auto-refresh` UI badges across all 6 locales.

### Blossom-First OpenEvals Index v0.3 & Automated Release Workflow (`29d4873`)
- **Blossom-First SHA-256 Verified Leaderboard Loader (`spaces.ts`, `sync-hf-spaces.mjs`)**: Resolved `OpenEvals/local-llm-leaderboard` directly from NIP-5A `kind:35128` Blossom blobs with WebCrypto SHA-256 verification (working across `.co`, `.cx`, and Codeberg Pages while preserving `.onion` isolation), added OpenEvals Index v0.3 `ab` (`AutomationBench-300`) and non-removed `hidden_rows` parsing, tightened `nostrface-spaces.timer` to `1h`, and enabled automatic tracking of user-submitted Spaces.
- **Automated Tag Releases (`.github/workflows/release.yml`, `mirror-codeberg.yml`)**: Added tag-driven GitHub Release publishing from `CHANGELOG.md` on `nostrface/nostrface` and fixed detached-HEAD tag mirroring to Codeberg.

---

## v0.8.0 (2026-12-30) — Multi-Plane Mirrors, GGUF Security X-Ray, Volunteer Storage (`volunteer.py`) & Automated GLP Patch Ecosystem (`nf-rs v0.8.7`, `nf-go v0.8.0`)

### Multi-Plane Censorship Resistance & `/mirrors` (`27ff595`, `203bdfb`, `88ff651`, `cb510a2`)
- **Independent Non-US Fallback (`https://nostrface.cx`)**: Provisioned `nostrface.cx` via Njalla DNS pointing directly to our EU London origin with zero Cloudflare in the path, full `.co`-parity security headers (`CSP`, `frame-ancestors 'none'`, `Referrer-Policy: no-referrer`, `Permissions-Policy`), local `/api/*` catalog/stats/X-Ray cache, `noindex, nofollow` SEO isolation, self-hosted static `og-image.png`, and 3 independent fallback relay aliases (`wss://relay.nostrface.cx`, `wss://relay2.nostrface.cx`, `wss://relay3.nostrface.cx`).
- **Codeberg Code & Static Frontend Mirrors (`https://nostrface.codeberg.page`)**: Configured automated Git push mirroring across `nostrface`, `nf-rs`, and `nf-go` on Codeberg (DE non-profit) plus a live Codeberg Pages SPA mirror with `noindex` isolation and self-hosted static OG cards.
- **Unified `/mirrors` Directory & Machine Manifest (`/api/mirrors.json`, `/api/v1/mirrors`)**: Added a lazy-loaded `/mirrors` page (`/mirror` redirect) listing all 5 web planes (`.co`, `.cx`, Codeberg Pages, Tor v3 `.onion`, Nsite/Blossom), all 8 Nostr relays with an on-demand clearnet RTT probe (disabled on `.onion`), Codeberg/GitHub source mirrors, and zero-website escape hatches (`nf ui`, Bitcoin `OP_RETURN`), consolidating the footer `Tor .onion` and `Nsite` links into a single `Mirrors` link.

### GGUF Security X-Ray Pipeline (`113485d`, `7e6c4f4`)
- **Zero-Disk GGUF Backdoor & Container Triage (`scripts/gguf_scan.py`, `scripts/gguf-xray.py`)**: Vendored MIT `xerj-team/Gemini-gguf-backdoor-finder` (`gguf_scan.py`) and wrapped it in a zero-disk HTTP Range scanner (8–32 MiB header + 4 KiB tail check past the last tensor offset) that catches poisoned Jinja chat templates (SSTI/RCE CVE-2024-34359, stealth prompt injection, trigger-word branches, invisible Unicode), parser-bomb headers, duplicate metadata keys, and appended ZIP/ELF/PE/pickle polyglot cargo — while emitting chat template SHA-256 and vocab SHA-256 fingerprints.
- **Archiver, Backfill & ModelDetail Integration**: Wired `gguf-xray.py` into `scripts/hf-archiver.mjs` (auto-scanning new GGUF repos and merging `weight-xray+gguf-scan` on dual-format repos) and `scripts/backfill-weight-xray.mjs` (closing the 600+ GGUF model coverage gap), served static X-Ray sidecars with 1h edge cache, and updated `ModelDetail.tsx` with GGUF check labels, template/vocab SHA-256 chips, and tailored local reproduce commands.

### Volunteer Storage `/seed` Upgrade & Sparse Partial-Piece `volunteer.py` (`113485d`, `a581f21`)
- **Anti-Herd Slice Allocator & Setup ZIP (`apps/web/src/lib/seedBundle.ts`, `Seed.tsx`)**: Upgraded `/seed` with a `25 GB` starter detent, **Archive Scope** selector (`Endangered First`, `Frontier Models`, `Datasets`, `Everything`), inverse-seeder weighted slice allocation (`1 / (seeders + 1)²`) + **Reshuffle Slice**, stacked Category Mix breakdown, native accessible `<details>` **Review N assignments** drawer, **qBittorrent** 1-click Copy All Magnets mode, and zero-dependency client-side **Download Setup ZIP**.
- **PEP 723 `volunteer.py` (`uv run volunteer.py --start`)**: Bundled a self-contained Python BitTorrent helper (`libtorrent` `storage_mode_sparse` + `piece_priorities`) inside every Setup ZIP so even `25 GB` volunteers can keep non-overlapping piece windows of 100 GB–700 GB frontier models alive — zero central coordinator, zero tracking token, with `sha1(info_section)` verification, symlink/private-torrent rejection, upload rate capping, and `.fastresume` persistence.

### Weightless GLP Patch Ecosystem & Auto-Indexer Cron (`10e1acf`, `d575de4`, `dd0d6d1`, `3c8a741`, `658e4ad`–`bc62bc0`)
- **`/patches` Studio & Edge Index**: Upgraded `/patches` to a 2-column card grid, collapsible Patch Studio, comparison strip, 4-layer safety & open-source disclosure, real `kind:0` publisher names on `PatchCard`, and edge-cached `/api/patches-index.json` + on-demand `/api/patch/:id.json`.
- **1.375 MiB GLP Limit & Saved `nkey` Fallback (`nf-rs v0.8.7`, `nf-go v0.8.0`)**: Raised `MAX_GLP_PATCH_ZLIB_BYTES` to `1.375 MiB` (`2 MiB` raw) across all three repos + relays and wired `--nsec > NF_NSEC > ~/.config/nostrface/nkey` fallback into `nf patch publish`.
- **6-Hour HF GLP Patch Auto-Indexer (`scripts/sync-hf-patches.mjs`)**: Deployed `nostrface-hf-patches.timer` with curated trusted-author allowlist + pending review queue, expanding `/patches` to **33 live verified Weightless GLP patches** across 3/3 relays.

### Reliability & Native CLI Fixes (`e7ec6c9`, `a156012`, `nf-rs v0.8.7`)
- Fixed `4/3 relays` indicator overflow and bumped WS probe timeout to 5s (`a156012`), fixed pinned revision ranking & incremental HF refresh (`e7ec6c9`, closing `nostrface#18`), eliminated 60s Schnorr verification freezes on cold start (`7e6c4f4`), and shipped `nf-rs v0.8.7` fixing `resolve_model_event` `#d`/`#i` filtering (`nf-rs#1`) and the `nf-relay` REQ flood permit race.

---

## v0.7.4 (2026-12-28) — Weightless GLP GGUF v3 Steering Vectors (`kind:2006`, `nf-rs v0.8.6`, `nf-go v0.7.4`)

- **Weightless GLP GGUF v3 Support (`glp-gguf`, `gguf+zlib+base64`)**: Added first-class `kind:2006` support for Matt Suiche's Weightless GLP (GGUF Layer Projection) steering vectors across `@nostrface/core`, `nf-rs v0.8.6`, and `nf-go v0.7.4` — enabling `0 B` extra weight RAM dual-model serving (`ds41-serve --glp ... --glp-dual-model`) without downloading or repacking 476 GB checkpoints.
- **Zero-Dependency GGUF v3 GLP Validation**: Strict header parser verifying `"GGUF"` v3 magic, `glp.spec_version` (`1–3`), `glp.mode == "project"`, `glp.hook_point` (`hc_fold_pre_engram` / `residual_stream_post_layer`), `glp.alpha_default`, finite `F32` unit-norm direction vectors (`|‖d‖₂ - 1| <= 1e-3`), `glp.layer_ids_zero_based`, and canonical ascending-layer `glp.content_sha256` verification.
- **2 MiB Inline Relay Support & CLI / Web Studio**: Raised `kind:2006` relay allowance to `2 MiB` (with `1 MiB` zlib / `1.5 MiB` raw cap for `glp-gguf`) across `nf-relay v0.8.6` and `@nostrface/relay`, added auto-filled `nf patch publish <vector.gguf>` + `nf patch export` (`ds41ServeHint`), and updated `/patches` + `PatchCard` with `GLP GGUF v3` / `0 B RAM · DUAL-MODEL` badges, `.gguf` drag-and-drop decoding, and 1-click `.gguf` export.

---

## v0.7.3 (2026-12-27) — Bitcoin Anchor #2 (`seq=1`), Security & Relay DoS Hardening (`nf-rs v0.8.4`, `nf-go v0.7.3`), Month of Open Weights & Windows Support

### Bitcoin Mainnet Anchor #2 (`seq=1`) & Resilient Delta Anchoring (`dad60da`)
- **Second Mainnet Checkpoint (`seq=1`, incremental)**: Confirmed in **Bitcoin block `#981,787`** (`txid: 8a54366c1647e8020834b027c204c435679822b7962f405009367eb634f68772`, `202 sats` at `1 sat/vB`), chaining cleanly off Genesis (`42bd3027...588c:1`) with **`8,484` PQ-signed OAP objects** (`4,296` SHA-256 verified archives, `50.85 MiB` CBOR, `btih: c9556bfa6f758e997ae8964b70c8a00ae9f23a06`) synced across all 3 relays, Contabo seedbox, and Tor `.onion` SSR.
- **Unattended Delta Sync & Stall-Based Timeouts (`scripts/oap-bitcoin-etch.mjs`)**: Added incremental `since` WebSocket sync (48h overlap) for `seq >= 1` checkpoints, 3-relay fallback (`relay`, `relay2`, `relay3`), and stall-based HTTP/WS timeouts (`90s` inactivity / `15–20m` total cap) replacing the fixed `25s`/`60s` cliffs (`dad60da`).

### Cross-Repo Security, Relay DoS & Performance Hardening (`nf-rs v0.8.4`, `nf-go v0.7.3`, `e6477f6`)
- **Native CLI & Supply-Chain Hardening**: Enforced `--author` / `NF_TRUSTED_AUTHORS` allowlist + official pubkey precedence in `nf-rs` `nf seed`, blocked `@` SSRF and bounded request/upstream reads in `nf serve`, added WebSeed SSRF + redirect/IP guards across all 3 CLIs, made `nf scrape --publish` fail closed without live tracker scraping, switched `nsec` key writes to atomic `0o600` + `O_NOFOLLOW`, eliminated O(N²) hybrid path prefix scans, upgraded `nf-go` to `go 1.26.12` (46 → 0 reachable `govulncheck` CVEs), and upgraded `rusqlite 0.44` / `k256 0.14` in `nf-rs`.
- **Relay & Archiver Hardening (`nf-rs v0.8.5`)**: Bounded `nf-relay` concurrent `REQ` queries (`4/conn`, `32` global) with per-`sub_id` abort cleanup and filter caps (`256` items), added NIP-09 `kind:5` deletion tombstones (preventing out-of-order relay sync from resurrecting deleted events), rejected path-traversal `d` tags (`../etc`) and sanitized `upstream` URLs across `nf-core`/`@nostrface/core`/`nf-go`, added a `>= 1 MiB` + `>= 1 file` floor on homepage Featured Swarms & Swarming Now, honored forwarded client IP headers behind loopback nginx in both `nf-relay` and `@nostrface/relay`, added `maxStoreBytes` eviction + coalesced SWR view rebuilds + in-place `kind:5` deletions in `@nostrface/relay`, rolled `nf-relay v0.8.5` out across UK / US / DE relays, fixed missing `assertPublicUrl` import and hardened `SAFE_SEG` in `hf-archiver.mjs`, and hardened `install.sh` / `install.ps1` checksum enforcement.
- **Web Bundle, Worker & Accessibility**: Split Vite vendor/i18n chunks and lazy-loaded 19 secondary routes (`index-*.js` reduced 75% from `847 KB` → `215 KB` gzip), gated `socialGraph.bin` + `profileData.json` cold-load behind idle/clearnet/non-`saveData`, lazy-loaded `@cf-wasm/resvg` inside `/og/*.png` (`12 ms` Worker cold start), fixed `CatalogTree` Space shortcut over focused buttons, improved APG keyboard navigation across `Tabs`, `CommandPalette`, `TopNavBar`, `FlagshipShockwaveDeck`, and `ForestTimelapseHud`, and wired `nf --version` in Node CLI.

### December 2026 "Month of Open Weights" Showcase (`918897f`, `863882c`)
- **3D Forest EoY Time-Lapse Growth & Cinema HUD (`/discover/3d?timelapse=1&cinema=1`)**: Interactive 26-day December drop cadence playback across the 3D family forest with cinema overlay HUD and day scrubber (`918897f`).
- **12-Flagship 3-Ring Shockwaves Deck (`/` & `/trending?mode=flagships`)**: Auto-sliding horizontal pill rail with directional card slide pairing all 12 December frontier releases with their best consumer quant and uncensored community fork (`918897f`, `863882c`).

### End-to-End Windows Support & CI (`nostrface`, `nf-rs v0.8.3` & `nf-go v0.7.2`)
- **PowerShell One-Liner Installer (`https://nostrface.co/install.ps1`) & Git Bash Support (`install.sh`)**: Ship `irm https://nostrface.co/install.ps1 | iex` with strict `SHA256SUMS` verification, `nf.exe` + `nf-relay.exe` extraction to `%LOCALAPPDATA%\Programs\nostrface\bin`, and idempotent User `PATH` registration, plus `MINGW*`/`MSYS*`/`CYGWIN*` detection in `install.sh` and OS-aware install tabs across `/`, `/cli`, `DOC-05`, `DOC-18`, `README.md`, and `docs/node-setup.md` (`23e401c`).
- **Rust CLI Windows Hardening (`nf-rs v0.8.3`)**: Fix duplicate DHT + uTP UDP port binding on Windows (`DhtSessionConfig { port: None }` preventing `WSAEADDRINUSE` `10048` on `--bt-port 51413`), resolve `ollama.exe`/`llama-server.exe` via `std::env::split_paths` + `PATHEXT` + `%LOCALAPPDATA%\Programs\Ollama`, strip verbatim `\\?\` prefixes and escape `Expand-Archive` paths in `nf upgrade`, use `GetDiskFreeSpaceExW` in `nf pledge`, normalize POSIX `/` manifest paths in `seed-hf-cache`, rescan NTFS hardlinks in `cross-seed`, and add `windows-latest` CI.
- **Go CLI & Core Windows Hardening (`nf-go v0.7.2`, `@nostrface/core`, `@nostrface/cli`)**: Replace stubbed `"0:0"` Windows inode keys in `nf-go` with `GetFileInformationByHandle` file indices, retry Hyper-V excluded UDP port `WSAEACCES` collisions in `anacrolix/torrent`, block `C:evil.dll` drive-relative/ADS/Win32 device traversal in `safeJoin`, fall back from symlinks to hardlinks without Developer Mode, publish `nf-windows-amd64.exe` + `nf-windows-arm64.exe`, and enforce `windows-latest` CI across all three repos.

### Packing Standard v1.1 Counted-Pad Alignment & NDJSON Catalog (`#11`)
- **Zero-Disk Archiver Pad Counter (`scripts/hf-archiver.mjs`)**: Increment BEP-47 `.pad/` filenames strictly per emitted pad (`1..P`) rather than 1-based real-file ordinal when 0-byte or piece-aligned files precede a padded file — matching `@nostrface/core`, `nf-rs`, `nf-go`, and PirateFace's 24 frozen Packing Standard v1.1 fixtures (`empty-files` and `sizes-and-padding` pinned in CI across TS and Rust, `57ecacc`).
- **Public NDJSON Catalog (`GET https://nostrface.co/api/catalog.jsonl`) & NKIP-0002 Field Manual (`19fc952`, `57ecacc`)**: Expose an edge-cached, zero-auth `application/x-ndjson` catalog endpoint (`modelId`, `type`, `revision`, `btih`, `btmh`, `oapContentId`, `totalSize`, `filesCount`, `seeders`, `pubkey`, `createdAt`) documented across `README.md`, `docs/node-setup.md`, `DOC-15`, `/cli`, and `/llms.txt`, alongside full 6-locale `NKIP-0002` Monero Xap & `nkips.org` guides (`DOC-14`, `DOC-17`).

---

## v0.7.2 (2026-12-26) — Rust + SQLite-WAL Relay Fleet (`nf-relay`), 1-Click Local/LAN Relay in `nf ui` (`nf-rs v0.8.2`) & Weight X-Ray Hardening

### Rust + SQLite-WAL NostrFace Relay (`nostrface/nf-rs` `v0.8.0` → `v0.8.2`)
- **Production Relay Rewrite (`crates/nf-relay` in `nf-rs`)**: Drop-in Rust + bundled SQLite-WAL (`axum` + `rusqlite`) replacement for `server/relay` rolled out across **Relay 1 (UK)**, **Relay 2 (US)**, and **Relay 3 (DE)** — cutting steady RAM from `340–445 MB` (`1.1 GB` peak + `306 MB` swap on Node V8) down to **`~57 MB` RSS** and **`0 B` swap** across all 4,360+ archives (`c0455d0`).
- **True Non-Blocking SWR Views & Lazy `/snapshot.json` (`nf-rs v0.8.1`)**: Serve pre-gzipped `/catalog-index.json` (28-column v2 schema), `/stats.json`, `/patches.json`, and `/model/:hash.json` in `< 1 ms` from atomic `Arc<BuiltViews>` snapshots while coalesced background `spawn_blocking` tasks revalidate views off the Tokio worker loop, and decouple the 80 MB `/snapshot.json` into a lazy singleflight cache (`d3a43e9`).
- **Zero-Downtime Auto-Migration & `kind:1059` Spam Defense (`store.rs`, `policy.rs`, `server/relay/src/index.ts`)**: Stream-migrate legacy `events.json` (+ `.wal`) into indexed SQLite (`events` + `event_tags`) on first boot while leaving `events.json` intact as a rollback backup, allow ~2 MiB multi-thousand-file `kind:2003`/`kind:33420` manifests while capping other kinds at 512 KiB, and block external `nym-sync` / unknown-recipient `kind:1059` gift-wrap spam (`304e6d4`, `dbc283b`).
- **Zero-Runtime Installer & Fleet Activation (`apps/web/public/install.sh`, `scripts/activate-service.sh`)**: Bundle `nf-relay` alongside `nf` across all 5 `nf-rs` release targets (`SHA256SUMS` verified) so `curl -fsSL https://nostrface.co/install.sh | sh` installs both `~/.local/bin/nf` and `~/.local/bin/nf-relay` with zero runtime dependencies (`dbc283b`).

### Embedded 1-Click Local/LAN Relay in `nf ui` & Loopback-First Offload (`nf-rs v0.8.2`)
- **Embedded Local SQLite-WAL Relay (`nf ui [--local-relay]` & `nf relay [--sync]`)**: Add a 1-click **Local SQLite-WAL Relay** panel to `nf ui` (`Relays` tab) plus `nf ui --local-relay [--local-relay-lan]` and `nf relay [--host 0.0.0.0] [--port 7284] [--sync]`, backed by `~/.local/share/nostrface/relay/events.db` with 1-click **Mirror Public Catalog** single-transaction `/snapshot.json` import (`f9002b5`).
- **Loopback/LAN-First Short-Circuit & Write-Through Cache (`crates/nf/src/relay.rs`)**: Automatically query configured local/LAN relays (`127.0.0.1`, `localhost`, RFC1918 LAN, `.local`) first across `nf ui`, `HF_ENDPOINT`, `nf pull`, `nf search`, `nf info`, and `nf run` — returning local SQLite hits in `< 1 ms` without opening public relay sockets and write-through caching targeted misses automatically (`f9002b5`).

### Weight X-Ray Hardening & Multi-Format Sweep
- **Cgroup Isolation & Memory Cap (`scripts/hf-archiver.mjs`, `scripts/backfill-weight-xray.mjs`, `scripts/activate-service.sh`)**: Cap `weight-xray` subprocesses to `--workers 1` (`--max-gb 0.35`), guard scheduled archiver upgrades against in-flight X-Ray scans, and add an isolated 2 GiB `nostrface-xray-catchup.timer` sidecar (`7e06cc0`).
- **Multi-Format Tag Discovery & Skipped Memo (`scripts/backfill-weight-xray.mjs`)**: Inspect all `["format", ...]` tags instead of only the first tag (unlocking 230+ dual-format `.bin` + `.safetensors`/`.gguf` repos such as `openai/gpt-oss-20b` and `openai/gpt-oss-120b`) and memoize genuinely non-LLM/diffusers skips in `weight-xray-skipped.json` (`a2386d8`).

---

## v0.7.1 (2026-12-26) — Full-Stack Security, Protocol Parity, Supply-Chain & UX Hardening (`nostrface`, `nf-rs` & `nf-go` Unified `v0.7.1`)

### Archiver, Relay & Supply-Chain Security Hardening
- **Archiver SSRF & official-key `kind:2005`/`kind:2003` anti-forgery (`scripts/hf-archiver.mjs`, `scripts/magnet-metadata.mjs`)**: Restrict `/scrape` `kind:2005` signing strictly to trusted `DEFAULT_TRACKERS` (ignoring caller-supplied `trackers`), enforce pre-flight `resolveSafeTrackerHost` DNS/private-IP guards + `redirect: "manual"` on HTTP and UDP tracker announces, validate magnet `ws=` WebSeed URLs (`assertPublicUrl`), bound `ipBuckets` & `scrapeCache`, and trust `CF-Connecting-IP`/`X-Forwarded-For` only from loopback reverse proxies.
- **Zero-disk worker resilience (`scripts/hf-hash-worker.mjs`, `scripts/sync-hf-spaces.mjs`)**: Strip `Authorization: Bearer $HF_TOKEN` on cross-origin redirects, validate redirect target IPs, bound `200 OK` responses when an upstream ignores `Range` (`readBoundedBuffer`), catch prefetched chunk rejections in `orderedChunks`, route `sync-hf-spaces.mjs` snapshot/resolve fetches through `safeFetchManualRedirects`, and enable `enforcePublicCaps` by default.
- **Fail-closed `install.sh` & verified CLI bundle (`apps/web/public/install.sh`, `scripts/build-cli-bundle.sh`)**: Require `SHA256SUMS` verification (`sha256sum` / `shasum` / `openssl`) across Rust, Go, and Node tarball (`nostrface-cli.tar.gz`) installs — failing closed on missing/404 `SHA256SUMS` or missing checksum entries.
- **Relay & Tor mirror defense-in-depth (`server/relay/src/index.ts`, `deploy/tor-mirror/nginx.conf`, `apps/web/worker.ts`)**: Add per-IP concurrent WebSocket caps (`64`) and message-rate limits (`300 / 10s`) on `server/relay`, verify Schnorr signatures on Worker SSR `kind:0` and `spaces.ts` `kind:35128` events, verify HF org README claims before issuing green `/badge/org/*.svg` badges, and add full `Content-Security-Policy` + `X-Frame-Options: DENY` inheritance across all `.onion` nginx locations.

### Protocol Integrity & Unified CLI Parity (`@nostrface/cli`, `nf-rs` & `nf-go` `v0.7.1`)
- **Real piece hashing on `/publish` (`packages/core`, `Publish.tsx`, `nf-rs`)**: Stream piece-aligned BEP-3 SHA-1 `pieces` (`hashBlobsPiecesAsync`) when publishing local files in the browser instead of a 20-byte placeholder, and place BEP-19 `url-list` at the metainfo root dictionary across TS and Rust.
- **Strict `--author` pinning & publisher precedence (`apps/cli`, `nf-rs`, `nf-go`)**: Route `nf-rs` `nf run` through `resolve_model_event` (honoring `--author` / `NF_TRUSTED_AUTHORS` and `OFFICIAL_NOSTRFACE_PUBKEY`), enforce `--author` on infohash targets in `apps/cli` & `nf-go`, and add official-key + WoT precedence to `apps/cli` `nf serve`.
- **Native CLI parity & hardening (`nf-rs v0.7.1`, `nf-go v0.7.1`, `apps/cli v0.7.1`)**:
  - Implement SOCKS5/SOCKS5h/HTTP `--nostr-proxy` tunneling in `nf-rs` (`RelayPool` + `ureq`) and suppress background 24h update checks whenever `--nostr-proxy` is configured across `nf-rs` and `nf-go`.
  - Fix `nf-rs`: prepend `resolve_nf_binary()` in `nf pledge` launchd/systemd autostart, walk subdirectories recursively in `nf publish`, deduplicate identical `pieces_root` keys in BEP-52 `piece layers`, block `../` shard traversal in `nf patch apply` (`model.safetensors.index.json`), align default `nf pull` output dir to `./<org>/<name>`, and require live tracker verification on `nf scrape --publish`.
  - Bring `nf-rs` & `nf-go` `parse_model_event` to full OpenFace / `btmh` / `base_model` tag parity, validate full Monero Base58 + Keccak-256 checksums in `nf profile --xmr`, verify `.part` SHA-256 before `rename`, cap bencode recursion depth (`64`), validate non-overlapping `safetensors` `data_offsets` & `shape × dtype` bounds, quote/sanitize `.Modelfile.nostrface` `FROM` paths, and standardize Torznab `<torznab:attr>` XML + `/api/torznab`.

### Web Performance, Accessibility & CI Gate
- **Shared `RelayPool` & `Strict Relay Isolation` (`feed.ts`, `store.ts`, `Settings.tsx`, `TopNavBar.tsx`)**: Multiplex concurrent page hooks over a reference-counted `RelayPool` (eliminating 20+ duplicate WebSocket handshakes per page), sync filtered-query relay activity to `TopNavBar`, fall back to `wss://relay.nostrface.co` in local Vite dev, and add a `Strict Relay Isolation` privacy toggle gating third-party profile/social relays.
- **Universal & bounded `ParquetViewer` (`ParquetViewer.tsx`)**: Add direct CORS `Range` fallback (working in Vite dev and static NIP-5A Nsites), cap initial preview to 32 columns and 16 MiB Range budget per shard, and cap native `<select>` shard options.
- **Honest telemetry, UX & a11y (`Home.tsx`, `Seed.tsx`, `Donate.tsx`, `Spaces.tsx`, `ModelDetail.tsx`, `Swarm3D.tsx`, `CatalogTree.tsx`, `PandoraCanopy.tsx`, `guides.ts`)**: Verify Schnorr sigs before rendering `SIG VALID` on `Home.tsx`, credit verified `kind:2005` seeders on `/seed` Community Guardians, fix `/seed` SI GB budget math & light-mode contrast, fix `%20` URI encoding + ARIA roving tabs + offline rate notices on `/donate`, gate `nf run` snippets to runnable LLM formats, switch `Swarm3D` to on-demand rendering under `prefers-reduced-motion: reduce`, add focus outlines & `aria-label`s on `PandoraCanopy`, and fix CLI flags across all 6 guide locales.
- **CI & Worker typecheck (`.github/workflows/ci.yml`, `tsconfig.worker.json`)**: Add GitHub Actions CI running builds, `worker.ts` + SPA typechecking, and all `@nostrface/core`, `@nostrface/relay` (all 4 test files), `@nostrface/cli`, and `@nostrface/web` test suites.

---

## v0.7.0 (2026-12-25) — Zero-Download Parquet Viewer, NKIP-0002 Monero Xaps, NIP-5A Spaces, Weight X-Ray, Security Hardening & Native CLIs `v0.6.0`

### Zero-Download Parquet Dataset Viewer (`527` Live Datasets)
- Add a 100% client-side, zero-download **Parquet Dataset Viewer** (`apps/web/src/components/ParquetViewer.tsx`, `src/lib/parquetPreview.ts`) powered by lazy-loaded `hyparquet` + `hyparquet-compressors` (0 bytes added to main bundle) — streams only the Parquet footer and requested 25-row pages via HTTP `Range`, saving >99% bandwidth even on multi-GB shards (verified on 2.1 GB `HuggingFaceFW/fineweb` shards in ~5.9 MB).
- Add an edge-cached, SSRF-locked **`/api/parquet-range`** proxy in `apps/web/worker.ts` allowlisted strictly to HTTPS immutable mirrors (`huggingface.co`/`hf.co` `/resolve/`, `openface.co/ws/`, IPFS `/ipfs/`), `.parquet` paths only, 8 MiB per-slice cap, automatic multi-mirror failover, `'wasm-unsafe-eval'` CSP for ZSTD/LZ4/Brotli codecs, and hard `.onion` disable to prevent clearnet leaks.
- Wire a **`Dataset Preview (N)`** tab (`#parquet`), header **`Preview Parquet`** shortcut chip, and clickable `.parquet` rows in the **Files** tab on `ModelDetail.tsx` with shard switching, typed schema chips, row filtering, click-to-expand cell inspection, inline embedded image thumbnails, and JSON page export (`e9b3a63`, `f6a3fc8`).

### Supply-Chain Security Hardening (SSRF, IOC Denylist & Pickle Risk)
- Add pre-flight **`redirect: "manual"` + DNS private/loopback/link-local/metadata IP SSRF guard** (`safeFetchManualRedirects`) across `scripts/hf-archiver.mjs` and `scripts/sync-hf-spaces.mjs`, plus an ingestion IOC denylist blocking known malicious Fal.ai-campaign repos across the archiver, `/api/archive` Worker proxy, and Spaces mirror (`5c0373f`).
- Surface a top-level **`Pickle Risk (N)`** manifest security badge on model detail pages (`apps/web/src/lib/manifestSecurity.ts`, `ModelDetail.tsx`) whenever legacy `.pkl` / `.pt` / `.pth` / `.ckpt` / PyTorch `.bin` pickle weights are detected (`5c0373f`).

### NKIP-0002 Monero Xaps, Community Guardians `/seed` & Zero-KYC `/donate`
- Ship **NKIP-0002 Monero Xaps** across the relays (`kind:10133` NIP-A3 payment discovery, `kind:1059` gift-wrap, `kind:9042` / `kind:9044` Xap receipts), web (`apps/web/src/lib/xap.ts`, `XapButton.tsx`), and **`nf profile`** across `apps/cli`, **`nf-rs v0.6.0`**, and **`nf-go v0.6.0`** (`f599b15`, `fcc55b2`, `e1b1dae`).
- Launch the live **`/seed` Rescue Console & 3-Tab Community Guardians Leaderboard** (`Rescuers`, `Disk Live`, `Publishers`) with real Nostr `kind:0` names/avatars, WoT badges, tactile disk-budget dial & ECG pulse, shareable Seeder Card, and zero-score filtering (`8d657f2`, `83a46de`, `f599b15`, `ccd61c1`).
- Redesign **`/donate`** into a pure zero-KYC 3-rail QR console (Lightning / Monero / Bitcoin) backed by `/api/rates.json` live spot rates (`api.kyc.rip` primary + Kraken fallback) and clean infrastructure pillars (`94ecbc2`, `f2d06e7`, `fd73e36`, `7e8bb43`).

### Decentralized Hugging Face Spaces (`NIP-5A` Nsites) & OpenEvals Benchmarks
- Launch **`/spaces`** (`NIP-5A` `kind:35128` Nsite mirror directory with `/og/page/spaces.png`, `/archive` Space lane + subfolder picker, `Published by NostrFace` ribbon, and homepage portal cards) supporting both `sdk="static"` and static-built **`sdk="docker"`** Spaces (Astro/Vite/nginx via `docker-static-crawl`, e.g. `HuggingFaceTB/smol-training-playbook`) with Blossom multi-server failover, ASCII control-byte escaping for strict Blossom MIME sniffers, SPA fallback SHA-256 loop guards, and public NIP-5A relay fanout (`75c6a88`, `cf97c85`, `c613c4b`, `f624054`, `581d8f0`, `a525440`, `012fedf`, `6e01192`, `87083d9`, `9680c9b`, `8bb3da1`, `0e94170`, `06d657c`).
- Integrate **OpenEvals Local LLM Leaderboard** into `/trending` (`Top Benchmarked` tab + quant-aware measured VRAM/unified-memory Hardware Fit) and model detail pages (`c0f4e26`, `581d8f0`).

### Weight X-Ray Forensic Sidecar & Background Backfill
- Wire async **Weight X-Ray** (`weight-xray` HTTP-Range tensor inspection pinned to `--revision`) into `scripts/hf-archiver.mjs`, expose the clickable **`X-Ray`** forensic badge & modal on model detail pages, and ship `scripts/backfill-weight-xray.mjs` for low-priority catalog-wide forensic backfills (`75c6a88`, `1540493`, `7ad1c4f`, `40489ae`, `ea6142a`).

### Live 3D Forest Co-Explorers, 16-Family Canopies & Pointer Fix
- Add **Live 3D Forest Co-Explorers** (`apps/web/src/lib/forestPeersFx.ts`) rendering anonymous ephemeral visitors (`kind:20013`) as *Journey*-style lantern wisps with firefly trails, `✨ Wave` light ripples (`kind:20015`, shortcut `G`), live `● N live` fly-to-peer HUD, and `RelayPool` main-thread stall adoption + auto-reconnect (`53e53a3`, `c5d8f5d`).
- Expand `/families` from 8 to **16 Model Families** with real 3D Model Forest species canopies, Sunlit Forest (light mode) / Pandora Night (dark mode) auto-switching, 3D turntable rotation on hover, and date-gated Winter Solstice / New Year forest FX (`d125434`, `26e2f0b`, `8cc09c3`, `9f56230`, `b2f8279`, `3534e48`).
- Fix accidental giant green hybrid-orb spawning and OrbitControls locking on tree-to-tree clicks/drags in `CatalogTree.tsx`.

### Six-Language i18n, Relay/Scraper Scaling & Native CLIs (`v0.6.0`)
- Add full **Portuguese (`pt-BR`)** and **Japanese (`ja`)** translations across all 10 UI & guide slices (6 languages total), plus `kind:0` display names and websites on `/p/:npub` OG cards (`f59f7fe`, `3e71668`, `1a5e6d4`).
- Upgrade relays and archiver with an **O(1) relay ingest index**, delta-only `kind:2005` tracker scraping from compact `/catalog-index.json`, zero-drop tracker guards, and a **200 GiB** archiver fast lane (`63a195b`, `a040508`, `00197b1`, `00468e6`, `daa6f7e`).
- Ship **`nf-rs v0.6.0`** and **`nf-go v0.6.0`** (plus `apps/cli v0.7.0`) with **`nf profile`** (kind:0 / Lightning `lud16` / NKIP-0002 XMR Xaps), zero-nsec **`nf claim`** (Lab ID & HF README verification), redesigned grouped 80-col `--help`, and dynamic `nf-rs/<ver>` / `nf-go/<ver>` / `nf-nodejs/<ver>` User-Agents.

---

## v0.6.0 (2026-12-22) — QR Weight Patches (`kind:2006`), `/trending` + Hardware Fit, Hybrid Likes, Relay WAL & Native CLI `v0.5.0`

### Nostr-Native Weight Patches & QR Micro-Adapters (`kind:2006`)
- Ship **`kind:2006` Weight Patches** across `@nostrface/core` (`packages/core/src/patch.ts`), **`nf-go v0.5.0`**, and **`nf-rs v0.5.0`** — compact, cryptographically signed `.safetensors` deltas (rank-1 Q4 weight patches, micro-LoRAs, steering vectors ≤ 64 KiB zlib-compressed) stored directly inline inside Nostr events with zero central hosting or BitTorrent seeders required, working for any open-weight model from 7B to 422B+. Patches ≤ 2,953 bytes compressed encode 1:1 into a single scannable **Version-40 binary QR code** for air-gapped/offline sharing.
- Add relay validation, gzipped `GET /patches.json`, per-model `patches` attachment on `GET /model/:hash.json`, `kind:2006` replication in `scripts/relay-sync.mjs`, and edge-cached `/api/patches.json` + dedicated `/og/page/patches.png` 1200×630 OG card + `/patches` SSR metadata in `apps/web/worker.ts`.
- Add **`nf patch <inspect|list|publish|export|apply>`** across the TypeScript CLI (`apps/cli/src/patch.ts`), **`nf-go v0.5.0`**, and **`nf-rs v0.5.0`** with numerical rank-1 Q4 patch application ($W_{\text{new}} = W_{\text{old}} + \alpha \cdot u v^T$) on `F32`, `BF16`, and `F16` `.safetensors` shards (including `model.safetensors.index.json` multi-shard lookup and automatic `.bak` backup).
- Launch **`/patches` Studio & Directory** (`apps/web/src/pages/Patches.tsx`, `PatchCard.tsx`) with live catalog `org/repo` autocomplete + infohash autofill, **`QR Patches`** tab on model detail pages (`ModelDetail.tsx`), `Explore ▾` menu, and `/` Command Palette across all 4 locales (`en`, `fr`, `de`, `zh`) — supporting 100% client-side drag-and-drop Version-40 binary QR image decoding (`jsqr`), live tensor/scale/SHA-256 verification, scannable `<canvas>` binary QR PNG generation (`uqr`), and 1-click signed `kind:2006` publishing via NIP-07 or local key.

### Relay Scaling, Append-Only WAL & Off-Relay Scraper
- Upgrade relay storage (`server/relay/src/index.ts`) to an **append-only NDJSON write-ahead log (`events.json.wal`)** with 100ms micro-batched appends, crash-safe startup replay + NIP-09 deletion reconciliation, threshold compaction (1,000 events / 8 MiB), and graceful `SIGTERM`/`SIGINT` snapshot compaction — eliminating 70 MB per-burst rewrites on 1-vCPU relays.
- Offload the 15-minute BitTorrent tracker scraper from Relay 1 onto Contabo (`scripts/run-tracker-scrape.mjs` + `nostrface-scraper.timer`) and tighten Cloudflare Edge relay failover (`4.5s`) + `/api/patches.json` SWR (`60s/600s`) in `apps/web/worker.ts`.

### `/trending` Leaderboard & Hardware Fit ("Fits Your Rig")
- Add **`/trending`** leaderboard (`apps/web/src/pages/Trending.tsx`, slot #1 in `Explore ▾`, `/` Command Palette, and Cloudflare Worker SSR/sitemap) with 3 modes (`Trending Now`, `Most Liked`, `Hot Swarms`), `All | Models | Datasets` tabs, repo-deduped ranked cards, and live Hugging Face `trendingScore` (`col [27]` of `/catalog-index.json`) synced every 6 hours across all 3 relays (`79a932e`, `07e1cbd`).
- Add **Hardware Fit ("Fits Your Rig")** cumulative VRAM/unified-memory filtering (`?hw=16g|32g|96g|128g|256g|datacenter` — `apps/web/src/lib/hardware.ts`, `HardwareFitBar.tsx`) across `/trending`, `/discover`, `/search`, and clickable `Fits <Rig>` chips on `ModelDetail` in all 4 locales (`79a932e`).

### Hybrid Likes (NIP-25 `kind:7` + HF Likes Sidecar)
- Add signed **NIP-25 `kind:7` likes** (with NIP-09 `kind:5` unlike, WoT mute filtering, and 6h Hugging Face `hfLikes` sidecar via `scripts/sync-hf-metrics.mjs`) across Relays 1–3, Cloudflare Edge, and all 4 locales (`fa4a831`, `4f454d1`, `4ad06cf`, `7648109`).
- Place a 0ms optimistic X-style Like button (smooth hover fill, radial spark burst, immediate count slide) beside the `ModelDetail` title alongside muted `HF ♡` counts, add **`Most liked`** sorting across Search, Discover, and Families, hide native `0`-like counters on cards/tables, fix local/Tor/Nsite README badge previews, and hide `Check HF` on BitTorrent-Native archives (`aa60bc1`, `2af8725`, `f90ea86`, `a9f4c08`).

### Compact `/catalog-index.json` (`v2`), IndexedDB SWR & Native CLIs (`v0.4.1`)
- Ship compact gzipped **`/catalog-index.json` (`v: 2`)** on relays + Cloudflare Edge (7.4× smaller over the wire than raw `/stats.json`) with **IndexedDB SWR persistence** (`apps/web/src/lib/idbCache.ts`), reclaiming legacy `localStorage` cache (`ee061d7`).
- Upgrade `apps/cli` (`7795b86`), **`nf-go v0.4.1`** (`456c5c9`), and **`nf-rs v0.4.1`** (`b4beac4`) to prefer `/catalog-index.json` (`v: 2`) with seamless `/stats.json` fallback.

### PirateFace Multi-Source Importer & Relay Persistence
- Expand `nf import pirateface` (`apps/cli/src/import.ts`, `c641d1d`) with multi-source discovery (`/api/home`, `/api/torrents/author-uploads`, `/api/models/lineage/browse`, and cursor-paginated `/api/activity`), 100-repo batching, pre-filtering by existing relay infohashes and `--min-seeders`, BEP-19 `ws=` webseed preservation, and single-quant GGUF file list accuracy — bringing the live catalog to **3,460 archives**.
- Fix `persistAsync()` in `server/relay/src/index.ts` to run a single debounced pass per timer cycle instead of tight-looping back-to-back writes during bulk imports.

### Native CLIs (`nf-go v0.4.0` & `nf-rs v0.4.0`)
- Ship **Universal Hugging Face Hub Fallback** across `nf pull`, `nf run`, `nf info`, `nf search --hf`, `nf revisions`, `nf seed --publish`, `nf serve`, and `nf ui` so both native CLIs act as an in-place `hf` replacement even for repos not yet archived on NostrFace — verifying LFS shards via streamed SHA-256 and non-LFS Git files via byte-size + Git blob SHA-1, with one-step `nf pull <org/name> --publish --seed`, 1-click `Pull & Archive` inside `nf ui`, and strict relay-only `--no-upstream` / `NF_NO_UPSTREAM=1`.
- Document the embedded zero-CDN local Web UI (`nf ui --port 8765`) and universal Hugging Face fallback (`--publish`, `--no-upstream`, `NF_NO_UPSTREAM=1`) on `/cli` and in `DOC-05`, `DOC-07`, `DOC-12`, and `DOC-18` across all 4 locales (`en`, `fr`, `de`, `zh`) (`484e8e6`).

### Model Families Atlas, Navigation & 3D Cross-Links
- Add **Model Families & Independent Labs Atlas** (`/families`) and dedicated **Family Dossier pages** (`/families/:id` for DeepSeek, Qwen, Llama, Mistral, Gemma, GLM, FLUX, and Phi) with live telemetry, survival bars, lineage schematics, sibling family switcher, curated `All | Base & Official | GGUF / Quants | Endangered` filters, composable `family` / `org` search facets (including `Mia-AiLab` alias canonicalization), and full Cloudflare Worker SSR + `sitemap.xml` coverage (`b1f0b9e`, `0053e32`, `58582a8`).
- Consolidate the desktop top navigation from 8 flat links into a cleaner 5-slot dropdown header (`Models · Datasets · Explore ▾ · Contribute ▾ · Docs ▾`) across all 4 locales (`58582a8`).
- Wire bi-directional cross-links across `/families`, `/discover/3d` (3D Forest), `/swarm/3d` (3D Galaxy), `/models`, `/datasets`, `/swarm`, `/`, and the `/` Command Palette — plus auto-fly to matching family trees on `/discover/3d?q=<family>` and live `?q=` filtering on `/swarm/3d` (`58582a8`).

### Homepage, Model Detail UX & Swarm Resolution
- Replace hardcoded homepage Featured Models with dynamic live-swarm ranking (top actively-seeded Flagship + 3 org/family-diversified live swarms) and preserve real `filesCount` from `/stats.json` fast-boot (`7ab8bd8`).
- Declutter Model Detail headers into a calm key-specs strip + `More ▾` operator menu, add a **`BitTorrent-Native`** badge for magnet/upstream-less archives (distinct from `Rescued` upstream takedowns), move `README Badge` and `Share` into centered native `<dialog>` modals, and unify all `<select>` dropdowns with branded `.ow-select` styling (`5bbae94`, `7ab8bd8`, `a4aeb13`).
- Pin `/model/:hash` strictly to the requested torrent (`btih`/`btmh`/`oap:`) and prefer the healthiest live swarm when resolving bare `/<org>/<repo>` URLs across SSR, `buildCatalogIndex`, and `ModelDetail` (`50f0425`, `2d0a894`).
- Compact oversized (`>440 KiB`) imported `kind:2003` manifests while preserving exact `totalSize` and `btmh` during catalog sync (`e29ad76`).

---

## v0.5.0 (2026-12-19) — Local Web UI, Immutable Revisions, Static/Tor Mirrors, Firewalled CLI & Magnet Archiving

- Add a 3-tier inactive-tab controller (`tabActivity.ts`) with throttled `pointermove` wake: after 1 minute without input, queue polling steps down from 4s to 20s (`quiet`), and after 5 minutes or when the tab is hidden/frozen (`paused`), background social-graph sync (also throttled to 30m / 100 authors / 512 KiB), `PublicChatWidget` WebSocket pools, and all polling stop completely to prevent overnight bandwidth drain.
- Rewrite `/publish` into a single-screen flow with a unified local-file / `.torrent` / `magnet:?` drop-or-paste box, automatic SHA-256 + BEP-3 metainfo generation, inferred metadata across 3 core fields, a collapsed `Advanced options` drawer, and inline 1-click Sign & Publish (with updated `en`/`fr`/`de`/`zh` copy).
- Fix `magnet/*` model detail pages: exclude magnet archives from Hugging Face claim/update checks, scope `magnet/` breadcrumbs, switch magnet badges to `/badge/<btih>.svg`, gate `#slices` on BEP-47/52 torrents, and stop `btih:`/`btmh:` single-character wrapping.
- Fix README badges returning `not archived` on fresh entries by falling back to `/model/<hash>.json` on `stats.json` misses and shortening `not archived` cache TTL to 15s (`worker.ts`).
- Add Immutable Revisions history switcher (`apps/web/src/lib/revisions.ts`, `?rev=<sha>`, `GENESIS` + `LATEST` badges) on model detail pages across all 4 locales.
- Add zero-backend static mirror builder (`scripts/build-static-mirror.mjs`), 1-command Tor v3 hidden service kit (`deploy/tor-mirror/`), BEP-52 catalog snapshot torrent packer (`scripts/pack-catalog-torrent.mjs`), and Codeberg mirror workflows (`.github/workflows/mirror-codeberg.yml`) across `nostrface`, `nf-go`, and `nf-rs`.
- Add NostrFace's allowlisted BitTorrent tracker (`udp://tracker.nostrface.co:6969/announce`) first in `DEFAULT_TRACKERS` across `@nostrface/core`, SSR magnet links, Cloudflare Worker feeds, `nf-go`, and `nf-rs`.
- Ship firewalled-network & immutable-revision ergonomics in `nf-go` (`80c680d`): `nf revisions <org/model>` (`GENESIS`/`LATEST`), `nf pull --rev <sha>`, `nf doctor` (relay WebSocket latency, BEP-15 UDP tracker connect probe, local BitTorrent TCP/UDP port bind, and proxy/mirror diagnostics), split SOCKS5h proxy (`--nostr-proxy` / `NF_NOSTR_PROXY` routing `ws://`/`wss://` relays while keeping HTTPS WebSeeds direct), and SHA-256-verified `--hf-mirrors` / `NF_HF_MIRRORS`.
- Ship embedded zero-CDN local web UI (`nf ui` / `nf serve --ui` at `127.0.0.1:8765/ui`) in native `nf-go v0.3.0` (`ffcff2b`) and `nf-rs v0.3.0` (`17dbeb9`) with dark/light mode, live seed telemetry, disk-cached `stats.json` (`ETag`/`304` + 3-tier tab-activity backoff), live relay management, local `0600` `nKey` management, GGUF run triggers, and zero-copy Ollama `.gguf` `kind:2003` publishing & auto-seeding alongside the `HF_ENDPOINT` mirror.
- Upgrade `#seeding` on model detail pages with a BitTorrent swarm summary strip, 1-click `Refresh swarm` tracker scrape (`POST /api/archive/scrape` → archiver `POST /scrape` publishing signed `kind:2005` events), and a `Start seeding` quick-start strip (`nf seed <id>` + Open Magnet + NIP-57 Zap hint) across all 4 locales.
- Add `--schedule` mode to `scripts/activate-service.sh` (and `--schedule-archiver` to `scripts/release.local.sh`) so archiver upgrades stage & preflight immediately and automatically activate via `systemd-run` once current running/queued jobs finish.
- Capture UDP/HTTP tracker `seeders`/`leechers` during BEP-9 magnet resolution (`scripts/magnet-metadata.mjs`) and publish an initial signed `kind:2005` swarm-health event from `scripts/hf-archiver.mjs`.
- Support archiving BitTorrent `magnet:?` links on `/archive` via an isolated `magnet` lane with pure-JS BEP-15/BEP-3 tracker discovery, BEP-10/BEP-9 `ut_metadata` resolution, strict `SHA1(info) === btih` verification, anti-squatting `magnet/<slug>-<btih8>` IDs, and AI-payload filtering (`98dcc1e`).
- Add a **Magnet / `.torrent`** mode to `/publish` (with in-browser zero-dependency bencode parsing and RFC 4648 Base32 `btih` support) so labs can publish existing magnet links or `.torrent` files without re-packing or altering `btih`/`btmh` (`98dcc1e`).
- Fix `/api/file-preview` HTTP `502` errors by adding redirect-following upstream fetches with HF resolve fallback and clearer error states (`98dcc1e`).
- Add a local Vite dev proxy for `/api/archive` (`apps/web/vite.config.ts`) (`98dcc1e`).

---

## v0.4.0 (2026-12-18) — Open Archive Protocol and public chat

- Resolve OAP content IDs from complete file trees. Keep legacy archives accessible by torrent hash when file metadata is incomplete.
- Support signed OAP manifests, keysets and locations on relays and in mirror sync. Native archiver publishing remains opt-in.
- Add NIP-28 public chat with a separate anonymous identity and key rotation.
- Improve large catalog loading on local, Tor and Nsite installations and handle events sharing a timestamp.
- Update the CLI installer and package relay and archiver dependencies together for staged upgrades.

---

## v0.3.0 (2026-12-17) — Four-Language UI, Pandora V2, IPFS Mirrors, Official Lab Claims & Relay 3

### 1. Four-language UI & homepage galaxy/forest doors (`3d0d09d`)
- **Web i18n (`en`, `fr`, `de`, `zh`):** Site chrome, pages, privacy, terms, and the 18-dossier Operator Field Manual follow the browser language automatically until a locale is pinned in Settings.
- **Header & 3D chrome:** Cleaner desktop identity chip, unified single-bar Pandora Forest HUD, and galaxy skin selector in the scene toolbar.
- **Homepage:** Catalog telemetry leads directly into two equal portal cards — the **Swarm Galaxy** (`/swarm/3d`) and **Pandora Model Forest** (`/discover/3d`).

### 2. Official Lab claims (`70547a0`, `826bde7`, `28052c6`)
- Zero-gatekeeper lab claims, strict 3-tier publisher precedence, co-signers, and **DOC-17**.
- README SVG badges verify a claim directly with `?npub=`.
- The claim panel is a centered native `<dialog>` modal.

### 3. Seeder zaps & partial-relay resilience (`fa31995`, `0190642`, `8e2c176`, `b1ef4e6`, `820919e`)
- **PR #12:** NIP-57 Lightning zaps directly to the seeders of a model.
- Cold model URLs hydrate lineage and variants reactively via `useCatalogIndex`.
- **PR #14:** Seeders and comments still load when one relay is down.

### 4. Catalog navigation & SI decimal units (`b31a673`, `ead4028`)
- **Models** and **Datasets** promoted to top-level routes (`/models`, `/datasets`) with dedicated OG cards; Settings moved to the header gear icon; prominent `All | Models | Datasets` tabs on `/search`.
- Sizes standardized to SI decimal (base-1000) KB/MB/GB/TB.

### 5. Guides & dynamic edge OG cards (`80c8f17`, `2348dd7`, `d8a7714`)
- **DOC-18:** Zero-terminal Beginner Guide, `.gguf` Starter Pack, and Win/Mac/Linux FOSS desktop clients (Jan, KoboldCpp, Ollama/Open WebUI, GPT4All).
- Dynamic Cloudflare Edge OG cards for all menu pages and all 18 guides (90ch subtitle wrap, no fallback-stat caching).

### 6. Verified IPFS mirrors (`efd03bd`, `9a362e4`, `b5fc867`, `679cc1c`)
- Relay `/stats.json` exposes `ipfsCids` (59 verified archives enriched from `6529-Collections/6529-ai`); strict weights-only matcher prevents borrowed-tokenizer cross-tagging.
- Dedicated **`IPFS`** tab beside **`WebSeeds`** in Download & Use (`ipfs get <cid>` + public gateways), `IPFS` chips on Cards & Table rows, optional `IPFS CIDs` field on `/publish`, and one-click `IPFS` filter (`?ipfs=1`) on `/search`.

### 7. Pandora V2 scenes (`bfb5022`)
- Forest and galaxy scenes upgraded to Pandora V2 (interactive quests, co-explore HUD, audio, skins, and flight/forest racing).

### 8. Relay 3, relay performance & bulk-sync pagination (`cff36f7`, `50bf1cb`, `78ab5bd`, `ded61c0`, `4109a03`, `4e76df5`)
- Relays enforce the NostrFace kind allowlist, NIP-01 ephemeral/replaceable rules, and `(pubkey, infohash)` compaction for `kind:2003`, with async chunked persistence and cached `REQ` sort order.
- Added **`relay3.nostrface.co` (DE)** across web, worker failover, NIP-05, CLI, and archiver.
- **PR #16:** Paginated `scripts/relay-sync.mjs` (`limit: 100` with `until` cursor and strict completion gating) so bulk imports larger than 1,000 events never drop older listings on mirror relays.
- Archiver file cap raised from 5,000 to 30,000; trending models and datasets interleaved so datasets are never starved.
- Companion **`nf-rs v0.1.5`**: constant-RAM 1 MiB streaming hybrid hasher fixing multi-GB OOMs on low-RAM VPS cross-seeders.

---

## v0.2.0 (2026-12-16) — Pandora 3D Model Forest, Operator Field Manual, Lab Badges, `.py` Audit & Zero-DNS Nsite

### 1. Procedural 3D Botanical Model Forest (`/discover/3d`) (`9c8f196`, `080c76b`, `bf802c6`, `a9196f7`, `38cce84`)
- Replaced the 3-panel tree pager with a continuous, living **3D Model Forest** at `/discover/3d` (matching `/swarm/3d`) where larger model families grow thicker trunks and richer canopies.
- Custom procedural bark textures, veined leaf clusters, GPU wind/LOD shaders, smooth orbit/pan exploration, and **Avatar Pandora bioluminescent night mode** (glowing tendrils, fireflies, and luminous root moss) synced automatically to site/system theme with manual override.

### 2. Operator Field Manual (`/guides` & `/guides/:slug`) (`fbb3725`, `26921ab`, `118693d`, `354e579`, `b4853de`)
- Shipped 16 structured dossiers (`DOC-01`–`DOC-16`) opening with Nostr-native fundamentals (**What Are Open-Weight Models**, **Why Decentralization Matters**, **What Is Nostr**, **What Is Nsite**) followed by 12 operator playbooks (CLI pulls, one-command local inference via `nf run`, slice seeding, cross-seeding, `HF_ENDPOINT` proxy, `.onion` relays, RSS/Torznab, WoT/Zaps).
- Split Mission Control hero with live terminal preview, sticky Mission Tracks rail, asymmetric Bento dossier grid aligned to the `1440px` shell, 16 custom theme-aware blueprint SVG diagrams, per-dossier SSR `<title>`/OG tags, and full `sitemap.xml` coverage.

### 3. Model Detail Power Tools & Always-Visible README.md Badges (`22708a9`, `c7d4086`, `442ff40`, `67bc559`)
- **Live Edge SVG Badges (`/badge/<models|datasets>/<org>/<repo>.svg`, `/badge/<hash>.svg`):** Real-time edge-cached shields showing live swarm seeder counts (`archived · N seeders`) surfaced in a permanent right-sidebar **README.md Badge** card on every model page, a **`Copy Badge`** button on completed `/archive` cards, and a **`README.md Badge for Labs`** card on `/publish`.
- **Static `.py` Security Audit:** Client-side scanner inspects custom Python files in model repos (`trust_remote_code`, `eval`/`exec`, `subprocess`, `pickle`, `os.system`, network calls) with a multi-file switcher and line-level highlighting.
- **Variant Switcher, HF Update Check & Share Drawer:** Switch between sibling quantizations/variants right from the model header, check upstream Hugging Face for newer commits (`Up to date`, `Rescued Archive`, or 1-click `Archive Latest →`), and share clean links (`URL`, `nostr:nevent1…`, `magnet:?`, X).
- **Compact Layout & Signature Race Fix:** Moved compact **Download & Use** into the 8-col grid beside Swarm Health and fixed an SPA navigation race that could hydrate unsigned `/api/stats.json` summaries as `SIG INVALID` (`1,735 / 1,735` relay events verified valid).

### 4. Indexer Zaps, Profile Search/Pagination & Zero-DNS Nsite (`26da43a`, `e043d4a`)
- **NIP-57 Zaps for the Official Indexer:** Published `lud16: nostrface@cake.cash` on the official `_@nostrface.co` `kind:0` profile and `/donate` page.
- **Publisher Profile Overhaul (`/p/:npub`):** Added URL-synced instant search (`?q=`), `All/Models/Datasets` filters, multi-metric sorting, Cards/Table toggle, and cursor pagination.
- **Nsite Footer + NIP-65/Blossom Discovery:** Linked **`Nsite`** directly beside **`Tor .onion`** in the global footer (`npub14w4…fyd3c.nsite.lol`) and published signed `kind:10002` (NIP-65 relay list) + `kind:10063` (Blossom server list) so any Nsite gateway resolves NostrFace automatically.

### 5. Archiver Resilience & CLI Packing Parity (`6ce20d8`, `67bc559`, `801adf9`)
- Aligned default `nf publish` packer in `@nostrface/cli` with **Canonical Packing Standard v1.1**.
- Added automatic `>440 KiB` event `files`-tag compaction (preserving metadata + largest shards under the 512 KiB relay cap while BEP-52 `btmh` anchors full integrity) and explicit relay rejection logging in `scripts/hf-archiver.mjs`.
- Added a one-click **`Retry`** button on failed `/archive` cards (supporting subfolder jobs) and automatic stale-failure pruning on re-enqueue.

---

## 2026-12-15 (Wave 3) — Full-Stack Security Hardening, Packing Standard v1.1, 3D Lineage Forest & Open Discovery APIs

### 1. Security Hardening Audit — Verified Fixed (`2260cb7`, `0cd8f61`, `2721939`, `nf-rs v0.1.4`, `nf-go v0.1.4`)
- Full-stack security audit independently verified fixed across the monorepo (`nostrface`), Rust CLI (`nf-rs v0.1.4`), and Go CLI (`nf-go v0.1.4`):
  - **NIP-35 Event Trust & Anti-Spoofing:** Strict `created_at` future-skew rejection (`> now + 600s`) across TS/Rust/Go parsers, official `_@nostrface.co` publisher trust preference by default when `--author` is omitted, and strict 40/64-hex `x` info-hash validation + Windows drive-letter/path-traversal hardening in `safe_join`/`SafeJoin`.
  - **Relay & Edge Defense:** Enforced author-matched NIP-09 deletion checks (`applyDeletion`), WebSocket `maxPayload` + per-REQ filter/subscription caps + try/catch backpressure guards, operator-scoped `import` with fresh timestamps, HTTPS-only HF host validation rejecting `@` userinfo, production tracker allowlisting, shell-quoted CLI copy commands, proxy hash/Origin enforcement, strict CSP (`script-src 'self'`, `X-Frame-Options: DENY`, `nosniff`), BIP-173 Bech32/npub fixes, and `golang.org/x/net v0.38.0`.
- **Security Credit:** Huge thanks to **`@DeFiAuditCCIE` / `@RunTimeAdmin`** for responsible coordinated disclosure and thorough re-verification across all three repositories.

### 2. Packing Standard v1.1, Multi-Core Archiver & OpenFace Interop (`90c75b7`, `cc1c070`, `322e0ba`, `7594950`)
- **Canonical Packing v1.1:** Converged `scripts/hf-archiver.mjs` onto the v1.1 spec (`<org>--<repo>@<commit_12>`, target-2000 piece curve, indexed `.pad/<n>-<pad>` files), verified bit-for-bit against the 477-byte normative vector.
- **OpenFace v0.4.3 NIP-35 Interop:** Native parsing of OpenFace's `btmh`, `openface_repo`, inline `file[4]` SHA-256, and flat HF webseeds in `@nostrface/core`.
- **Multi-Core Archiver + In-Flight Shard Sharing:** Offloaded `>32 MiB` Range streaming & hashing to `worker_threads` (`scripts/hf-hash-worker.mjs`), raised Fast Lane to `125 GiB`, and added in-flight shard deduplication + upfront cached-byte progress across parallel jobs.

### 3. Model Lineage Graph, 3D Lineage Forest & Local-First WoT (`322e0ba`, `1d7352a`, `6c98112`, `77f2181`)
- **Model Lineage Graph (`#lineage`) & 3D Swarm Constellations:** Added NIP-35 `base_model` tag support, 3-tier `Base Model → Derivatives → Quants & Subsets` graph on model detail pages (with interactive Three.js SVG orbit tree), and cross-org lineage arcs in `/swarm/3d`.
- **Full-Page 3D Lineage Forest (`/discover?view=tree`):** Added an interactive 2D-canvas + Three.js `OrthographicCamera` lineage forest with swaying branches, per-tree controls, search filtering, and Tor Browser Safest compatibility (zero WebGL required).
- **Local-First Web of Trust (`6c98112`):** Anonymous visitors now use only local follows and mutes until connecting an account or explicitly choosing a social graph root in `/settings`.

### 4. Zero-Cost Edge Discovery & `/cli` Redesign (`322e0ba`)
- **Edge Discovery APIs:** Shipped `https://nostrface.co/feed.xml` (RSS 2.0 with BEP-52 hybrid magnet enclosures for qBittorrent/Transmission) and `https://nostrface.co/api/torznab` (Prowlarr/Jackett compatible XML API).
- **Redesigned `/cli` + `docs/node-setup.md`:** Streamlined `/cli` into 6 focused pill-tabs (including a human-gated AI Agent Setup prompt referencing Git-auditable `docs/node-setup.md`) plus the 6-card **Open Discovery Protocols** grid.

---

## 2026-12-15 (Wave 2) — Community PRs (WoT, NIP-57 Zaps, `spill.rs`), Canonical Packing v1, Subfolder Archiving & Nsite Mirror

### 1. Community PRs Merged & Live (`e3ff324`)
- **Web of Trust + Publisher Avatars (`#2`, `#3`, `#4` by `@mmalmi` / Martti Malmi):** Integrated `nostr-social-graph` v4.4.2 across `@nostrface/core`, `@nostrface/web`, and `@nostrface/cli` with offline-verified bootstrap snapshots, live `kind:3` follow / `kind:10000` mute sync, strict Tor `.onion` isolation, batched `kind:0` publisher `[Avatar] Name [Checkmark]` chips (Iris `coolName` fallback + 5×5 SVG identicons on `.onion`), and decluttered cards/tables.
- **NIP-57 Lightning Zaps + BEP-52 Fix (`#6`, `#7` by `@cnghockey` / Sats4AI):** Real NIP-57 publisher zaps on model pages (`ZapButton` + `zap.ts`) with WebLN, client-side `uqr` SVG QR codes, NIP-07 + anonymous one-time key `["anon"]` zaps, strict `bolt11` invoice amount checks, verified `kind:9735` receipt tallies, and deduplicated BEP-52 `piece layers` keys fixing libtorrent 2.1.3 strict validation.
- **Optional `spill.rs` Rust BitTorrent Engine (`#1` by `@yuvadm` / Yuval Adam):** Added `--engine spill` / `NF_ENGINE=spill` backend talking to a `spill` daemon over Unix socket for native BEP-52 v2 + hybrid dual-`xt` swarms without Node native addons.

### 2. Canonical Packing v1, LFS Shard Hash Cache & Subfolder Archiving (`9b4d82c`, `c090191`)
- **Unified Global Swarm (Canonical Packing v1):** Aligned `scripts/hf-archiver.mjs` bit-for-bit with OpenFace Spec v1 (`<org>--<repo>[--<subset>]@<commit_12>`, deterministic piece-length schedule, no trailing `.pad` on last non-empty file, always multi-file `info.files`, canonical exclusions), verified against all 4 normative vectors from `openface-ai/openface/spec/test_vectors.json` — one unified BitTorrent swarm across NostrFace and OpenFace.
- **Content-Addressed LFS SHA-256 Shard Hash Cache:** Single-pass streaming computes and caches both padded & unpadded v1 SHA-1 piece lists + BEP-52 Merkle roots keyed by `<sha256>_<pieceLength>` (zero weight bytes stored), turning variant models, commit bumps, and mid-job restarts into instant 0-byte cache hits.
- **Subfolder / Subset Archiving (`/tree/<rev>/<subpath>`):** Paste any HF subfolder URL into `https://nostrface.co/archive` (e.g. single-quant GGUF folders from 1+ TB multi-quant repos) to archive just that subfolder with `CanonicalSubsetName` and full `/ws/` BEP-19 + flat HF WebSeed support.

### 3. Security & Censorship-Resistant Hosting (`#10`, Nsite)
- Enabled **GitHub Private Vulnerability Reporting** across `nostrface/nostrface`, `nostrface/nf-rs`, and `nostrface/nf-go` and updated `/.well-known/security.txt`.
- Added **Nsite (`nsyte`)** static frontend compatibility (`canUseEdgeApi()` scoped to `nostrface.co`, cross-origin `/api/archive/*` on clearnet Nsites) for a 3rd DNS-free Blossom + Nostr mirror alongside `nostrface.co` and `.onion`.

---

## 2026-12-15 — Zero-Disk Archiver, Trending Auto-Archiver, 12× Parallel CLI & Flagship Homepage

### 1. Public Zero-Disk Hugging Face Archiver + Trending Auto-Archiver (`c51542b`)
- Launched **`https://nostrface.co/archive`** — paste any public Hugging Face model or dataset URL to stream-hash every file in RAM (zero disk writes), verify upstream LFS SHA-256 digests, build exact BEP-52 hybrid v1+v2 + BEP-47 manifests, sign a `kind:2003` event, and publish live to both `relay.nostrface.co` and `relay2.nostrface.co`.
- **Trending Auto-Archiver (`nostrface-archiver.service`)**: Autonomously polls Hugging Face trending models & datasets every 30 minutes (up to 200 GiB per trending repo) and queues unindexed drops automatically; user submissions always jump ahead in the queue (`priority: 10` vs `1`), with automatic catalog deduplication and per-IP rate limiting.
- Live API proxied via Cloudflare Worker: `GET /api/archive/queue`, `POST /api/archive/enqueue`.

### 2. DeepSeek-V4.1-Flash-1214 (763B · 475 GB · MIT) — First on NostrFace
- Distributed zero-disk RAM stream-hashed all 85 files (475.26 GiB, 46 BEP-47/52 slices `s00`–`s45`) pinned to HF commit `1589ebaad349` (`infoHashV1: 9b144ace304702789a8acc60d65f677100d8de46`, `infoHashV2: 1eb022ab766f3c000722325579816b13735f0efc6e35b64d7f944b18572f1d9d`) with stateless `/ws/` BEP-19 WebSeed.
- Live at `https://nostrface.co/deepseek-ai/DeepSeek-V4.1-Flash-1214` (beat centralized mirrors to index; anyone can seed a single ~7 GB slice via `nf pull deepseek-ai/DeepSeek-V4.1-Flash-1214 --slice s00 --seed`).

### 3. `nf-rs` & `nf-go` `v0.1.1` → `v0.1.3` — 12× Speedup, `ALL_PROXY`, & Self-Upgrade
- **12× Parallel Range WebSeed Downloads**: Both `nf-rs` and `nf-go` fan out large shards (`>= 16 MiB`) across parallel HTTP `Range` chunk workers (`NF_WEBSEED_CONNS`, default `8` × `8 MiB`; verified live on Spark-1 ARM64 jumping from `0.65 MB/s → 7.5–8+ MiB/s`).
- **Unified Crash-Resumable `.part.chunks` (`NFCH1`) + Legacy `.part` Migration**: Both CLIs share the same `NFCH1` chunk bitmap format and automatically migrate legacy sequential `.part` files without losing a byte.
- **Fast Multi-Relay Queries (`38s → 4–6s`)**: Parallel relay connect (5s cap, 1.5s grace after first relay) + 1.5s post-first-EOSE grace eliminates secondary-relay stalls.
- **Full Proxy & Headless Server Support**: `ALL_PROXY=socks5h://` (`ureq` `socks-proxy` in Rust; `netutil` HTTP + WebSocket proxy in Go), live flushed `stderr` progress (`GiB`, `%`, `MB/s`, `ETA`), explicit `[nf] warn:` skip logs, unconditional SHA-256 disk-cache skip (even under `--no-p2p`), and clean Linux tarballs (`install.sh` auto-selects zero-runtime native `nf-rs`/`nf-go`).
- **Auto-Update Check + `nf upgrade` (`v0.1.3`)**: Added `nf --version`, zero-latency 24h cached update notice on `stderr` backed by edge-cached `https://nostrface.co/api/releases` (zero GitHub API rate-limit burn), and SHA-256-verified in-place `nf upgrade` (`--check`, `--force`, `--version`).

### 4. Homepage & Web UX Refresh (`4e45d4d`, `a7fa038`, `765414f`, `Home.tsx`)
- **Homepage Flagship + Latest Archived**: Promoted `DeepSeek-V4.1-Flash-1214` flagship spotlight banner (`Seed a 7 GB Slice` CTA), refreshed Featured Models (`Qwen4-35B-A3B` + top verified swarms), and added live **Latest Archived** 6-card grid updating automatically as new models land.
- **Deep-Linking & Mobile Fixes**: Bidirectional URL hash tabs (`#files`, `#slices`, `#comments`, `#seeding`, `#reports`; `/cli#pull`, `#publish`, etc.), fixed slice CLI command clipping on mobile/desktop, decluttered `/cli`, and fixed `/settings` mobile overflow.

---

## 2026-12-14 — Sovereign P2P & Interop Sprint

### 1. Single-Binary Go CLI (`nostrface/nf-go`) — `v0.1.0` Public Release (`b6b8d93` → `0c61423`)
- Published standalone Go repository + `v0.1.0` release tag: **https://github.com/nostrface/nf-go** (24 MB static binary, zero Node.js dependency, 12/12 Go test packages passing with `-race`).
- **Native BitTorrent P2P Engine**: Wired `anacrolix/torrent` (TCP, uTP, DHT, trackers, upload/download rate limits) with a custom virtual BEP-47 `.pad/*` chunk store (zero `.pad/` files written to disk; BEP-52 `TorrentOffset` alignment).
- **Audited Constant-Time Crypto**: Replaced custom `math/big` signing with `btcec/v2/schnorr` for BIP-340 Nostr events.
- **Full Command Parity**: Live seeding wired across `nf seed`, `nf cross-seed`, `nf pull --seed`, `nf seed-hf-cache`, and `nf pledge`, plus `nf serve`/`hf-proxy` (`HF_ENDPOINT`), BEP-47/52 `--slice` pull/seed/`seed-status`, `["ipfs", "<cid>"]` gateway fallback + `nf import 6529`, and persistent `(dev:ino:size:mtime)` hash caching.
- **CI & 5-Platform Releases**: GitHub Actions CI (`ubuntu-latest`, `macos-latest`) + `v*` cross-compiled `CGO_ENABLED=0` release workflow (`linux/amd64`, `linux/arm64`, `darwin/amd64`, `darwin/arm64`, `windows/amd64` + `SHA256SUMS`).

### 2. Decentralized BEP-47/52 Slice Seeding (`fb797ad`)
- Anyone with a normal laptop or small VPS can now seed **4–8 GB piece-aligned slices** of massive 70B+ / 400B+ models without storing the full weights:
  - `nf pull jondurbin/bagel-34b-v0.2 --slice s03 --seed`
  - `nf seed-status <infohash> --slice s03 --nsec $NF_NSEC` (signed `kind:2005` slice receipt)
- Added **Swarm & Slices** coverage UI on model detail pages with segmented slice bars, expandable file lists, and one-click per-slice `Copy CLI`.

### 3. Stateless BEP-19 WebSeed & Drop-In Hugging Face URLs (`e807da9`, `0edb94e`)
- **Drop-in URL replacement**: Swap `huggingface.co` → `nostrface.co` on any indexed model or dataset:
  - `https://nostrface.co/jondurbin/bagel-34b-v0.2`
  - `https://nostrface.co/datasets/cais/mmlu`
- **Stateless BEP-19 WebSeed (`/ws/`)**: Cloudflare Worker streams virtual zero-byte `.pad/*` files with `200`/`206 Range` in O(1) RAM and `302`-redirects real weight files to upstream CDN (preserving nested subdirectories).
- **Cleaner CLI UX**: `nf pull <org>/<repo> --seed` now defaults to `./<org>/<repo>` (no `--dir` or 40-char `--revision` clutter).

### 4. PirateFace `PACKING_SPEC` v1 & OpenAgents Cross-Seeding (`f0c6fed`)
- Full deterministic cross-seeding interop across **OpenFace**, **PirateFace (`PACKING_SPEC.md` v1)**, and **NostrFace** — same bytes, same infohashes, zero duplicate disk.
- Added indexed `.pad/<n>-<len>` packing, PirateFace piece-length ladder (256 KiB–64 MiB), 1-file multi-file matching, and auto-discovery of `~/.openagents/models` alongside Hugging Face, Ollama, LM Studio, and ModelScope.

### 5. IPFS Fallback Support (`6529-ai` Integration) (`0e69a2a`, `1c7fd7d`)
- Added `["ipfs", "<cid>"]` tags on NIP-35 `kind:2003` events (`nf publish --ipfs <cid>` and `nf import 6529`).
- `nf pull` automatically appends SHA-256-verified IPFS gateway fallbacks after primary WebSeeds.
- Web UI displays `ipfs://<cid>` + gateway pills on clearnet (strictly hidden on Tor `.onion` to prevent clearnet leaks).
- Tightened `nf import 6529` to require exact `(repo + revision)` or **full weight-shard SHA-256 match** (zero false positives from shared `tokenizer.json` or frozen layers).

### 6. Production Seeder Stability & CLI Docs (`fb797ad`, `0e69a2a`)
- Fixed `nf cross-seed --daemon` watch-rescan I/O churn (eliminated redundant 30-minute full-disk re-hashing/re-verification via `fileHashCache` + `failedSwarmFingerprints`).
- Verified live seedbox throughput (`7.41 GB` real P2P uploads across 5 swarms on seedbox; loopback `WebTorrentEngine` verified at `5 MiB/s` cap).
- Updated `nostrface.co/cli` with slice seeding, `nf import 6529`, clean `./<org>/<repo>` pull commands, stateless `/ws/` BEP-19 WebSeed, and `nostrface/nf-go`.

### 7. Local `HF_ENDPOINT` Proxy (`nf serve` / `nf hf-proxy`) (`c523d39`)
- Drop-in local Hugging Face Hub shim (`127.0.0.1:8765`) for `transformers`, `vLLM`, `diffusers`, and `huggingface-cli`:
  - `nf serve --port 8765`
  - `HF_ENDPOINT=http://127.0.0.1:8765 huggingface-cli download Qwen/Qwen3-0.6B-FP8`
- Resolves models & datasets live from Nostr `kind:2003` relays (`/api/{models|datasets}/{repo}`, `/tree/{rev}`, `HEAD`/`GET /resolve/{rev}/{path}` with `206 Range`), fetches single files via BEP-47/52 BitTorrent P2P + WebSeed/IPFS fallback, verifies SHA-256 before serving (`502` on tamper), caches locally, and transparently falls back to `huggingface.co` for unindexed repos (disable with `--no-upstream`).

### 8. Single-Binary Rust CLI (`nostrface/nf-rs`) — `v0.1.0` Public Release (`86799e0` → `2697389`)
- Published standalone Rust repository + `v0.1.0` release tag: **https://github.com/nostrface/nf-rs** (15 MB native binary, zero Node.js dependency, 239/239 workspace tests passing across 30 suites).
- **Native BitTorrent P2P Engine**: Wired `librqbit` 9.1.0 (`rust-tls`, TCP, uTP, DHT, BEP-9 magnet metadata, tracker announces, upload/download byte-rate limiting) with native virtual BEP-47 `.pad/*` support (zero `.pad/` files written to disk) across `nf pull`, `nf pull --seed`, `nf seed`, `nf cross-seed`, `nf seed-hf-cache`, and `nf pledge`.
- **Full Feature Parity**: Added `nf serve`/`hf-proxy` (`HF_ENDPOINT`), BEP-47/52 `--slice` selective pull/seed/`seed-status`, `["ipfs", "<cid>"]` gateway fallback + `nf import 6529`, watch-rescan `fileHashCache` + `failedSwarmFingerprints` dedup, PirateFace `PACKING_SPEC v1`, and OpenAgents (`~/.openagents/models`) store auto-discovery.
- **Verified Crypto & TLS**: Audited `k256` BIP-340 Schnorr signing/verification over raw 32-byte NIP-01 event IDs, `rustls` WebSocket (`tungstenite`), and streaming HTTPS (`ureq`) with 64 KiB buffered WebSeed downloads.
- **CI & 5-Platform Releases**: GitHub Actions CI (`ubuntu-latest`, `macos-latest`) + `v*` native release workflow (`x86_64/aarch64 Linux`, `x86_64/aarch64 macOS`, `x86_64 Windows` + `SHA256SUMS`).

### 9. Web OG/SSR Polish & Community Seeding
- Cleaned OG/SSR/`llms.txt`/`install.sh` pull commands across `nostrface.co` to `nf pull <org>/<repo> --seed` (dropped verbose `--revision <40-hex>` / `--dir ./models`).
- Updated `nostrface.co/cli` to highlight both single-binary `nostrface/nf-rs` and `nostrface/nf-go` alongside `nf serve` (`HF_ENDPOINT`).
- Added live seedbox support for the first organic third-party release (`MorbidCorp/morbi-v1.0.0`, 339 MB LoRA).

---

## 2026-12-13 — Autopilot Seeder, Docker & Search UX

- **Autopilot Seeder (`nf pledge`)** (`0d97eeb`, `0b8d3bd`, `aa0eaf6`): Interactive wizard with disk budget (`--disk 50G`), upload cap (`--upload-limit 5M`), scarcity-ranked rescue picking, boot autostart (`systemd`/`launchd`), and immediate per-model seeding as each rescue finishes.
- **Multi-Arch Docker Seeder** (`63dbae3`): `ghcr.io/nostrface/nf` (`amd64` + `arm64`) one-liner for homelabs & NAS boxes.
- **Global Search Palette & Web Polish** (`e6c0503`, `83cd320`, `01c5d24`): Live KPI strip + 3D swarm map card, `/` or `Cmd+K` global command palette, `/search` defaults to `all` types + indexes infohashes.

---

## X / Social Post Angles (Draft Hooks)

1. **Drop-in HF URLs + Stateless BEP-19 WebSeed**
   > Replace `huggingface.co` with `nostrface.co` in any model or dataset URL.
   > `nostrface.co/jondurbin/bagel-34b-v0.2`
   > Signed on Nostr (`kind:2003`), verified by SHA-256, backed by a stateless BEP-19 WebSeed (`/ws/`) and BitTorrent v1+v2 swarms. Zero accounts. Zero gatekeepers.

2. **Decentralized Slice Seeding (BEP-47/52)**
   > You don't need a 400 GB rig to keep 70B+ open weights alive.
   > `nf pull jondurbin/bagel-34b-v0.2 --slice s03 --seed`
   > Pull and seed a single ~7 GB piece-aligned BEP-47/52 slice from your laptop. Swarm coverage updates live on `nostrface.co`.

3. **Single-Binary Go CLI (`nf-go`)**
   > Shipped `nf-go` — a single 24 MB native Go binary for NostrFace. No Node.js, no runtime bloat.
   > Native BitTorrent (`anacrolix/torrent` + virtual BEP-47 `.pad/*`), constant-time BIP-340 Schnorr (`btcec/v2`), zero-disk cross-seeding across HF / Ollama / LM Studio / OpenAgents.
   > `github.com/nostrface/nf-go`

4. **Cross-Ecosystem Interop (OpenFace + PirateFace + OpenAgents + IPFS)**
   > Open-weight preservation shouldn't fragment into silos.
   > NostrFace now cross-seeds OpenFace, PirateFace (`PACKING_SPEC v1`), and OpenAgents (`~/.openagents/models`) deterministically with 0 extra disk — plus SHA-256-verified IPFS gateway fallbacks. One swarm, many mirrors, uncensorable.

5. **Three Native CLIs + Local `HF_ENDPOINT` Proxy (`nf`, `nf-go`, `nf-rs`)**
   > Pick your runtime: TypeScript (`nf`), single-binary Go (`nf-go`, 24 MB, `anacrolix/torrent`), or single-binary Rust (`nf-rs`, 15 MB, `librqbit` 9.x).
   > Or run `nf serve` and point `HF_ENDPOINT=http://127.0.0.1:8765` at any `transformers` / `vLLM` / `huggingface-cli` workflow to pull SHA-256-verified weights straight from Nostr + BitTorrent swarms.
   > `github.com/nostrface/nf-rs` · `github.com/nostrface/nf-go`

6. **Public Zero-Disk HF Archiver + Trending Auto-Archiver (≤280 chars)**
   > Paste any public Hugging Face URL at nostrface.co/archive — our zero-disk worker stream-hashes it in RAM, verifies upstream SHA-256, and publishes a signed BEP-52 kind:2003 event live on Nostr.
   >
   > Plus an auto-archiver now tracks HF trending every 30m. No accounts, no takedowns.

7. **DeepSeek-V4.1-Flash-1214 (763B) Slice Seeding (≤280 chars)**
   > DeepSeek-V4.1-Flash-1214 (763B, 475 GB, MIT) is live on NostrFace — SHA-256 verified across all 85 files & split into 46 piece-aligned BEP-47/52 slices.
   >
   > Can't host 475 GB? Seed a single 7 GB slice:
   > nf pull deepseek-ai/DeepSeek-V4.1-Flash-1214 --slice s00 --seed
   >
   > nostrface.co/deepseek-ai/DeepSeek-V4.1-Flash-1214#slices

8. **nf-rs & nf-go v0.1.3 — 12× Speedup + Self-Upgrade (≤280 chars)**
   > Shipped nf-rs & nf-go v0.1.3 (single native binaries, zero Node):
   > • 12× faster parallel Range WebSeeds + resumable chunk bitmaps
   > • 38s → 4s multi-relay queries
   > • Full ALL_PROXY=socks5h:// + live ETA progress
   > • SHA-256-verified `nf upgrade`
   >
   > curl -fsSL https://nostrface.co/install.sh | sh
