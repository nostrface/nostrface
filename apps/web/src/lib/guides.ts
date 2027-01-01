/**
 * NostrFace Operator Field Manual (`/guides` & `/guides/:slug`).
 * 18 original technical dossiers (`DOC-01` .. `DOC-18`) across 6 mission tracks:
 * starts with Nostr-native fundamentals (open weights, why decentralization matters,
 * Nostr, Nsite/Blossom) followed by hands-on CLI, inference, seeding, trust, and OPSEC playbooks.
 */

export type GuideCategory =
  | "all"
  | "fundamentals"
  | "download"
  | "runtimes"
  | "seeding"
  | "nostr"
  | "opsec";

export interface GuideCommand {
  label?: string;
  cmd: string;
  note?: string;
}

export interface GuideTab {
  id: string;
  label: string;
  description?: string;
  commands: GuideCommand[];
}

export interface GuideStep {
  shortLabel: string;
  title: string;
  body: string;
  commands?: GuideCommand[];
  tabs?: GuideTab[];
  callout?: {
    tone: "info" | "ok" | "warn";
    title: string;
    body: string;
  };
}

export interface GuideFlagRow {
  flag: string;
  description: string;
}

export interface GuideItem {
  docCode: string;
  slug: string;
  shortTitle: string;
  category: Exclude<GuideCategory, "all">;
  badge: string;
  readTime: string;
  title: string;
  summary: string;
  oneLiner: string;
  schematicTitle: string;
  schematicFigure: string;
  schematicTransport: string;
  diagramCaption: string;
  highlights: string[];
  featured?: boolean;
  opsec?: boolean;
  steps: GuideStep[];
  quickRefTitle?: string;
  quickRef?: GuideFlagRow[];
  cta: {
    label: string;
    to: string;
  };
}

export interface HeroMissionGoal {
  id: string;
  label: string;
  slug: string;
  docCode: string;
  command: string;
  outputLines: { text: string; tone?: "dim" | "ok" | "info" | "warn" }[];
  badges: { label: string; tone: "ok" | "info" | "warn" }[];
  statusTag: string;
}

export const GUIDE_CATEGORIES: { id: GuideCategory; code: string; label: string }[] = [
  { id: "all", code: "00", label: "All Dossiers" },
  { id: "fundamentals", code: "01", label: "Start Here & Nostr" },
  { id: "download", code: "02", label: "Download & CLI" },
  { id: "runtimes", code: "03", label: "Local Inference" },
  { id: "seeding", code: "04", label: "Swarm Seeding" },
  { id: "nostr", code: "05", label: "Publish, Trust & APIs" },
  { id: "opsec", code: "06", label: "Privacy & OPSEC" },
];

export const HERO_MISSION_GOALS: HeroMissionGoal[] = [
  {
    id: "beginners",
    label: "Beginners (No CLI)",
    slug: "beginners",
    docCode: "DOC-18",
    command: "1. Pick a Starter .gguf  →  2. Download in Browser  →  3. Double-Click in KoboldCpp or Jan",
    outputLines: [
      { text: "[step 1] pick a small .gguf file (0.6 GB – 4.2 GB) that fits your laptop RAM", tone: "info" },
      { text: "[step 2] download in Chrome/Firefox or qBittorrent — zero terminal needed", tone: "dim" },
      { text: "[step 3] open in KoboldCpp, Jan, or GPT4All (100% open-source, Win/Mac/Linux)", tone: "ok" },
      { text: "[offline] unplug Wi-Fi and chat privately with zero accounts or cloud", tone: "ok" },
    ],
    badges: [
      { label: "ZERO TERMINAL", tone: "ok" },
      { label: "STARTER PACK", tone: "info" },
      { label: "100% OFFLINE", tone: "warn" },
    ],
    statusTag: "NO_CLI_NEEDED",
  },
  {
    id: "pull",
    label: "Pull Weights",
    slug: "quickstart",
    docCode: "DOC-05",
    command: "nf pull deepseek-ai/DeepSeek-V4.1-Flash-1214 --seed",
    outputLines: [
      { text: "[nostr] resolved kind:2003 signed by _@nostrface.co · OK", tone: "ok" },
      { text: "[bt-v2] hybrid swarm active · peers + 8× BEP-19 WebSeed streams", tone: "info" },
      { text: "[bep-52] sha-256 merkle verification enabled (.part.chunks resume)", tone: "dim" },
      { text: "[████████████████████] 100% // verified & seeding to swarm", tone: "ok" },
    ],
    badges: [
      { label: "NOSTR kind:2003", tone: "ok" },
      { label: "BT v1+v2", tone: "info" },
      { label: "8× WebSeed", tone: "warn" },
    ],
    statusTag: "VERIFIED_SWARM",
  },
  {
    id: "vllm",
    label: "Python / vLLM",
    slug: "python-hf",
    docCode: "DOC-07",
    command: "nf serve --port 8787 & HF_ENDPOINT=http://127.0.0.1:8787 vllm serve Qwen/Qwen3.8-27B",
    outputLines: [
      { text: "[proxy] local HF_ENDPOINT listening on http://127.0.0.1:8787", tone: "ok" },
      { text: "[nostr] pinned revision resolved via signed kind:2003 manifest", tone: "info" },
      { text: "[verify] per-file SHA-256 digest checked before streaming to Python", tone: "dim" },
      { text: "[vllm] model loaded with zero code changes", tone: "ok" },
    ],
    badges: [
      { label: "HF_ENDPOINT", tone: "ok" },
      { label: "ZERO CODE DIFF", tone: "info" },
      { label: "LOCALHOST ONLY", tone: "warn" },
    ],
    statusTag: "DROP_IN_PROXY",
  },
  {
    id: "ollama",
    label: "Ollama GGUF",
    slug: "ollama-llamacpp",
    docCode: "DOC-08",
    command: "nf run ggml-org/Qwen3.8-27B-GGUF --file Qwen3.8-27B-Q4_K_M.gguf",
    outputLines: [
      { text: "[slice] selected piece-aligned slice containing Qwen3.8-27B-Q4_K_M.gguf", tone: "info" },
      { text: "[http] 8 parallel range streams active (resume bitmap enabled)", tone: "dim" },
      { text: "[verify] SHA-256 matches signed kind:2003 file hash · OK", tone: "ok" },
      { text: "[ready] serving OpenAI API at http://127.0.0.1:8080/v1 (llama-server / Ollama)", tone: "ok" },
    ],
    badges: [
      { label: "--file / --slice", tone: "ok" },
      { label: "−90% BANDWIDTH", tone: "info" },
      { label: "GGUF / MLX", tone: "warn" },
    ],
    statusTag: "SINGLE_QUANT",
  },
  {
    id: "seed",
    label: "Cross-Seed",
    slug: "cross-seed",
    docCode: "DOC-10",
    command: "nf cross-seed --auto --daemon --upload-limit 5M",
    outputLines: [
      { text: "[scan] inspecting ~/.cache/huggingface/hub, ~/.ollama, ~/.cache/lm-studio", tone: "dim" },
      { text: "[match] 4 local weight repos matched Packing Standard v1.1 infohashes", tone: "info" },
      { text: "[disk] 0 B duplicated · attaching read-only directly to live swarms", tone: "ok" },
      { text: "[seed] announcing on DHT + trackers (cap: 5 MB/s)", tone: "ok" },
    ],
    badges: [
      { label: "0 GB DUPLICATE", tone: "ok" },
      { label: "PACKING v1.1", tone: "info" },
      { label: "SHARED SWARMS", tone: "warn" },
    ],
    statusTag: "ZERO_COPY_SEED",
  },
  {
    id: "publish",
    label: "Publish on Nostr",
    slug: "publish-archive",
    docCode: "DOC-12",
    command: "nf publish ./my-model --id mylab/MyModel-32B --base Qwen/Qwen3.8-27B --seed",
    outputLines: [
      { text: "[pack] Packing Standard v1.1 · UTF-8 sorted · indexed .pad/N · hybrid v1+v2", tone: "info" },
      { text: "[sign] signed NIP-35 kind:2003 event with Schnorr secp256k1 key", tone: "ok" },
      { text: "[lineage] linked base:Qwen/Qwen3.8-27B → visible in /discover/3d Forest", tone: "ok" },
      { text: "[relays] accepted by relay.nostrface.co + relay2.nostrface.co", tone: "ok" },
    ],
    badges: [
      { label: "NIP-35 kind:2003", tone: "ok" },
      { label: "3D LINEAGE", tone: "info" },
      { label: "NIP-07 / CLI", tone: "warn" },
    ],
    statusTag: "SOVEREIGN_PUBLISH",
  },
  {
    id: "zaps",
    label: "Zaps & Xaps",
    slug: "zaps-bounties",
    docCode: "DOC-14",
    command: "nf profile --name \"Your Lab\" --lud16 you@cake.cash --xmr 89BX1B9o...",
    outputLines: [
      { text: "[nip-57] published kind:0 lud16 → WebLN + QR + verified kind:9735 tallies", tone: "warn" },
      { text: "[nkip-0002] published kind:10133 Monero subaddress (nkips.org · nkip02/1)", tone: "ok" },
      { text: "[xap] piconero jitter + local monero: QR + kind:9042 receipt (zero txid leak)", tone: "ok" },
      { text: "[wot] NIP-05 + nostr-social-graph distance badges live on every archive card", tone: "info" },
    ],
    badges: [
      { label: "NIP-57 ZAPS", tone: "warn" },
      { label: "NKIP-0002 XAPS", tone: "ok" },
      { label: "NKIPS.ORG", tone: "info" },
    ],
    statusTag: "ZERO_KYC_TIPS",
  },
  {
    id: "relay",
    label: "Nsite & Tor",
    slug: "what-is-nsite",
    docCode: "DOC-04",
    command: "nsyte run npub14w4hlvvr3fa2v88dkyuczpm9r2azrxmeckp4avx8pdv2vak5vapq8fyd3c",
    outputLines: [
      { text: "[nsite] fetched signed kind:34128 manifest from 6 Nostr relays", tone: "ok" },
      { text: "[blossom] verified static app blobs by SHA-256 (zero DNS required)", tone: "info" },
      { text: "[tor] vanity .onion mirror + ws://...v5ityd.onion/relay online", tone: "warn" },
      { text: "[ready] serving NostrFace locally with zero central web host", tone: "ok" },
    ],
    badges: [
      { label: "NSITE NIP-5A", tone: "info" },
      { label: "BLOSSOM SHA-256", tone: "ok" },
      { label: "TOR v3 .ONION", tone: "warn" },
    ],
    statusTag: "ZERO_DNS_WEB",
  },
];

export const GUIDES: GuideItem[] = [
  /* =========================================================================
   * TRACK 01 — START HERE & NOSTR FUNDAMENTALS (DOC-01 .. DOC-04)
   * ========================================================================= */
  {
    docCode: "DOC-01",
    slug: "what-are-open-weights",
    shortTitle: "Open-Weight Models",
    category: "fundamentals",
    badge: "Start Here",
    readTime: "3 MIN READ",
    title: "What Are Open-Weight AI Models?",
    summary:
      "Closed APIs rent you intelligence behind someone else's rules, rate limits, and logging. Open-weight models give you the actual trained neural network files (.safetensors / .gguf) to run, inspect, fine-tune, and keep permanently on your own hardware.",
    oneLiner: "nf info deepseek-ai/DeepSeek-V4.1-Flash-1214",
    schematicTitle: "SCHEMATIC // CLOSED_API_VS_OPEN_WEIGHTS",
    schematicFigure: "FIG 1.1 // SOVEREIGN_INTELLIGENCE",
    schematicTransport: "FORMATS: SAFETENSORS · GGUF · MLX",
    diagramCaption:
      "When you hold the model weights on your own disk, no company can raise prices, log your prompts, throttle your throughput, or silently lobotomize the model overnight.",
    highlights: ["OWN YOUR WEIGHTS", "SAFETENSORS & GGUF", "ZERO PROMPT LOGGING", "FORKABLE FOREVER"],
    featured: true,
    steps: [
      {
        shortLabel: "01 Weights Explained",
        title: "What is actually inside an open-weight model archive?",
        body: "An AI model is just a set of learned numbers (**weights / tensors**) plus a small JSON architecture config and tokenizer. Downloading an open-weight release gives you a self-contained folder that runs offline on a laptop, home server, or GPU cluster — forever.",
        callout: {
          tone: "info",
          title: "Open Weights vs. Open Source vs. Closed API",
          body: "**Closed API** (proprietary): weights never leave the vendor's cloud; can be deprecated or altered anytime. **Open Weights** (DeepSeek, Qwen, Llama, Mistral): full trained weights + config are publicly downloadable and runnable locally. **Full Open Source** (OLMo, Apertus): also releases the entire training dataset and training code.",
        },
      },
      {
        shortLabel: "02 Formats & Quants",
        title: "Understanding Safetensors, GGUF, FP8/NVFP4 & MLX",
        body: "The same base model often spawns dozens of community derivatives — **fine-tunes**, **abliterations / uncensored variants**, and **quantizations** (compressing 16-bit floats down to 8-bit or 4-bit so huge models fit on consumer GPUs and Macs).",
        commands: [
          {
            label: "BROWSE FULL-PRECISION SAFETENSORS (VLLM / SGLANG / TRAINING)",
            cmd: "https://nostrface.co/search?format=safetensors",
            note: "Memory-safe tensor format — cannot execute arbitrary Python code like legacy .bin/.pt pickles.",
          },
          {
            label: "BROWSE GGUF QUANTS (LAPTOPS, OLLAMA, LLAMA.CPP)",
            cmd: "https://nostrface.co/search?format=gguf",
            note: "Single-file quantized weights tuned for consumer GPUs, CPUs, and Apple Silicon.",
          },
        ],
        callout: {
          tone: "info",
          title: "3 Common Gotchas: MoE RAM, Context KV-Cache & Split GGUFs",
          body: "**1. MoE names (`35B-A3B`)**: `35B` is total weights and `A3B` is active compute per token — you still need enough RAM/VRAM to hold all `35B` weights (~20 GB at 4-bit), while generation speed feels like a fast `3B` model. **2. Context KV-cache**: cranking active context from `8K` to `128K–1M` allocates extra gigabytes of memory on top of the weight file size. **3. Split GGUFs (`-00001-of-00003.gguf`)**: when one large quant is split into numbered parts, download **all** parts of that quant into the same folder and load part `00001`.",
        },
      },
      {
        shortLabel: "03 Why Hold Copies",
        title: "Why running local weights changes the power dynamic",
        body: "Once verified weights sit on your NVMe drive, your AI capability cannot be revoked by a terms-of-service update, a billing ban, a geoblock, or an internet outage. You can audit behavior, fine-tune on private data, and keep exact checkpoints reproducible years later.",
      },
    ],
    quickRefTitle: "Common Weight Formats & Sizing Rules",
    quickRef: [
      { flag: ".safetensors", description: "Standard safe tensor format for PyTorch, vLLM, Transformers, and fine-tuning (zero pickle RCE risk)." },
      { flag: ".gguf", description: "Quantized format for llama.cpp, Ollama, and LM Studio — runs across CPU + GPU + Apple Silicon." },
      { flag: "Q4_K_M / Q6_K / Q8_0", description: "4-bit to 8-bit quantization grades trading a tiny amount of precision for 2×–4× lower VRAM." },
      { flag: "FP8 / NVFP4 / MLX", description: "Hardware-native low-bit formats for NVIDIA Hopper/Blackwell GPUs and Apple Silicon MLX." },
      { flag: "Dense vs. MoE (35B-A3B)", description: "RAM must fit total params (35B), while token speed scales with active params per token (3B)." },
      { flag: "Context & KV-Cache", description: "Longer active context (32K → 128K → 1M) adds extra GBs of VRAM/RAM beyond the weight file itself." },
      { flag: "*-00001-of-00003.gguf", description: "Multi-part split of one large quant — keep all numbered shards together and open shard 00001." },
    ],
    cta: { label: "Explore 1,600+ Open Weights", to: "/discover" },
  },

  {
    docCode: "DOC-02",
    slug: "why-decentralization",
    shortTitle: "Why Decentralize AI",
    category: "fundamentals",
    badge: "Start Here",
    readTime: "3 MIN READ",
    title: "Why Decentralize AI Weights? (No Single Point of Takedown)",
    summary:
      "Almost all open-weight AI currently depends on a single centralized hub. One corporate policy shift, government takedown, geoblock, or bandwidth paywall can erase years of open research overnight. NostrFace fixes the distribution layer permanently.",
    oneLiner: "nf pull deepseek-ai/DeepSeek-V4.1-Flash-1214 --seed",
    schematicTitle: "SCHEMATIC // CENTRALIZED_HUB_VS_NOSTRFACE_MESH",
    schematicFigure: "FIG 2.1 // ELIMINATING_CHOKEPOINTS",
    schematicTransport: "ARCHITECTURE: ZERO_SINGLE_POINT_OF_FAILURE",
    diagramCaption:
      "Centralized registries combine discovery, identity, storage, and moderation into one kill-switch. NostrFace separates them across open, unstoppable protocols.",
    highlights: ["NO KILL-SWITCH", "CENSORSHIP-RESISTANT", "NO SILENT EDITS", "COMMUNITY OWNED"],
    steps: [
      {
        shortLabel: "01 The Chokepoint",
        title: "The hidden fragility of centralized model hubs",
        body: "When every researcher, fine-tuner, and inference script points at a single corporate domain, open weights are only open *with permission*. Centralized platforms routinely face:",
        callout: {
          tone: "warn",
          title: "Five failure modes of centralized hubs",
          body: "1. **Takedowns & policy purges** — uncensored, abliterated, or politically sensitive weights vanish without notice. 2. **Geoblocks & sanctions** — entire countries lose access to public weights. 3. **Silent rewrites** — mutable branches let files change under the same URL. 4. **Egress paywalls & rate limits** — free hosting is temporary. 5. **Account bans** — losing one login wipes an entire lab's release history.",
        },
      },
      {
        shortLabel: "02 Unbundled Stack",
        title: "How NostrFace unbundles every layer so nothing can be rugged",
        body: "NostrFace holds **zero model binaries** on any central server. Instead, it stitches together four battle-tested open protocols that anyone can self-host independently:",
        commands: [
          {
            label: "LAYER 1 // DISCOVERY & IDENTITY — NOSTR (KIND:2003 + NIP-05)",
            cmd: "wss://relay.nostrface.co",
            note: "Signed model manifests replicate across any number of independent relays (~60 MB RAM each).",
          },
          {
            label: "LAYER 2 // BYTES & VERIFICATION — BITTORRENT V1+V2 (BEP-52 + BEP-19)",
            cmd: "nf cross-seed --auto --upload-limit 5M",
            note: "Every downloader can seed back to the swarm; SHA-256 Merkle trees verify every byte.",
          },
        ],
      },
      {
        shortLabel: "03 Survival Math",
        title: "One seeder keeps a model alive forever",
        body: "As long as a single copy of a model exists on any peer's disk — and its tiny 2 KB signed `kind:2003` event exists on any Nostr relay — the model remains discoverable, verifiable, and downloadable worldwide. Our `/swarm` dashboard tracks live seeder counts and flags endangered (`<3 seeders`) weights so volunteers can rescue them first.",
      },
    ],
    cta: { label: "Inspect Live Swarm Survival", to: "/swarm" },
  },

  {
    docCode: "DOC-03",
    slug: "what-is-nostr",
    shortTitle: "What Is Nostr?",
    category: "fundamentals",
    badge: "Start Here",
    readTime: "4 MIN READ",
    title: "What Is Nostr? Keys, Relays, kind:2003 & Web of Trust",
    summary:
      "Nostr (Notes and Other Stuff Transmitted by Relays) is an ultra-simple open protocol where your identity is a cryptographic keypair instead of a corporate account — making it the ideal backbone for an uncensorable AI catalog.",
    oneLiner: "curl -s https://nostrface.co/.well-known/nostr.json",
    schematicTitle: "SCHEMATIC // NOSTR_PROTOCOL_PRIMITIVES",
    schematicFigure: "FIG 3.1 // KEYS_RELAYS_AND_EVENTS",
    schematicTransport: "PROTOCOL: NIP-01 · NIP-05 · NIP-35 · NIP-57",
    diagramCaption:
      "You sign small JSON events with your private key (nsec) and push them to any relays you like. Relays cannot forge or edit events — any client verifies signatures locally.",
    highlights: ["NPUB / NSEC KEYS", "NO PLATFORM LOCK-IN", "NIP-35 KIND:2003", "WEB OF TRUST"],
    steps: [
      {
        shortLabel: "01 Keys & Events",
        title: "Your identity is a keypair — not a username on someone's server",
        body: "On Nostr, you never ask permission to create an account. You generate a secp256k1 cryptographic keypair: a public key (`npub1...`, your permanent address) and a private key (`nsec1...`, kept locally in a browser extension like Alby/nos2x or your CLI). Every post, profile, model release, or comment is a tiny JSON **event** signed with your key.",
        callout: {
          tone: "ok",
          title: "Relays are dumb pipes, not gatekeepers",
          body: "Anyone can run a relay. If one relay goes offline or blocks you, your signed events still live on every other relay — and nobody can impersonate your npub or tamper with your release hashes.",
        },
      },
      {
        shortLabel: "02 Event Kinds",
        title: "The 5 Nostr event kinds powering NostrFace",
        body: "Nostr uses integer `kind` numbers to define event types. NostrFace speaks standard, interoperable NIPs so our catalog works with the entire Nostr ecosystem:",
        commands: [
          {
            label: "INSPECT THE OFFICIAL NOSTRFACE INDEXER IDENTITY",
            cmd: "https://nostrface.co/p/nostrface",
            note: "npub14w4hlvvr3fa2v88dkyuczpm9r2azrxmeckp4avx8pdv2vak5vapq8fyd3c (_@nostrface.co)",
          },
        ],
      },
      {
        shortLabel: "03 Web of Trust",
        title: "Web of Trust replaces centralized moderation",
        body: "Without a central company deciding which models are 'official', how do you avoid spam or fake weights? **Web of Trust (WoT)**. NostrFace runs `nostr-social-graph` directly in your browser using real `kind:3` follow lists and `kind:10000` mute lists — showing exact hop distance (`Followed by N friends`) and letting you pin trusted publishers with `--author` in the CLI.",
      },
    ],
    quickRefTitle: "Nostr Event Kinds Used by NostrFace",
    quickRef: [
      { flag: "kind:2003 (NIP-35)", description: "BitTorrent archive event: repo ID, btih/btmh infohashes, file list, SHA-256 hashes, WebSeeds, base model." },
      { flag: "kind:0 (NIP-01)", description: "Publisher profile metadata: display name, avatar, NIP-05 handle, and Lightning lud16 address." },
      { flag: "kind:3 & kind:10000", description: "Follow lists and mute lists powering client-side Web of Trust & overmute spam filtering." },
      { flag: "kind:9734 / 9735 (NIP-57)", description: "Lightning Zap requests and cryptographically verified Zap payment receipts." },
      { flag: "kind:30385", description: "Signed swarm health scrape snapshots (live seeder/leecher counts from tracker scrapes)." },
      { flag: "kind:34128 (NIP-5A)", description: "Nsite static site manifest mapping NostrFace web paths to SHA-256 Blossom blobs." },
    ],
    cta: { label: "Explore Your Settings & Relays", to: "/settings" },
  },

  {
    docCode: "DOC-04",
    slug: "what-is-nsite",
    shortTitle: "What Is Nsite?",
    category: "fundamentals",
    badge: "Start Here",
    readTime: "3 MIN READ",
    title: "What Is Nsite & Blossom? Zero-DNS Decentralized Web Hosting",
    summary:
      "Even a decentralized backend fails if the website frontend can be seized at the domain registrar. Nsite publishes the entire NostrFace web app as SHA-256-verified Blossom blobs indexed by a signed Nostr event — runnable with zero DNS.",
    oneLiner: "nsyte run npub14w4hlvvr3fa2v88dkyuczpm9r2azrxmeckp4avx8pdv2vak5vapq8fyd3c",
    schematicTitle: "SCHEMATIC // NSITE_BLOSSOM_ZERO_DNS",
    schematicFigure: "FIG 4.1 // UNSTOPPABLE_FRONTEND",
    schematicTransport: "PROTOCOL: NIP-5A (KIND:34128) + BLOSSOM",
    diagramCaption:
      "Every HTML, JS, and CSS file of NostrFace is hashed by SHA-256 onto Blossom blob servers and signed into a kind:34128 Nostr manifest — anyone can verify and serve the app locally or via public gateways.",
    highlights: ["ZERO DNS REQUIRED", "BLOSSOM SHA-256 BLOBS", "KIND:34128 MANIFEST", "TOR .ONION MIRROR"],
    steps: [
      {
        shortLabel: "01 How Nsite Works",
        title: "Decentralizing the website itself (Blossom + Nostr)",
        body: "Traditional websites depend on DNS registrars, TLS CAs, and hosting accounts. **Nsite** splits static web hosting into two censorship-resistant pieces: **Blossom** servers store immutable files addressed purely by their `SHA-256` hash, and a signed Nostr **`kind:34128` manifest** maps URL paths (`/index.html`, `/assets/...`) to those hashes. Because the manifest is signed by NostrFace's `npub`, no gateway or server can inject malicious JavaScript without failing verification.",
      },
      {
        shortLabel: "02 Run Locally",
        title: "Open NostrFace via Nsite gateway, local CLI, or Tor .onion",
        body: "Every production deploy of `nostrface.co` simultaneously publishes to Cloudflare Edge, our vanity Tor v3 `.onion` mirror, and Nsite across 6 Nostr relays:",
        tabs: [
          {
            id: "nsyte",
            label: "Local nsyte CLI",
            description: "Fetches the signed kind:34128 manifest from Nostr relays, downloads & SHA-256 verifies blobs from Blossom, and serves NostrFace on localhost.",
            commands: [
              {
                cmd: "nsyte run npub14w4hlvvr3fa2v88dkyuczpm9r2azrxmeckp4avx8pdv2vak5vapq8fyd3c",
                note: "Works even if nostrface.co DNS is completely unreachable.",
              },
            ],
          },
          {
            id: "gateway",
            label: "Public Nsite Gateway",
            description: "Open NostrFace's Nsite directly in any browser via a public Nsite gateway:",
            commands: [
              {
                cmd: "https://npub14w4hlvvr3fa2v88dkyuczpm9r2azrxmeckp4avx8pdv2vak5vapq8fyd3c.nsite.lol/",
                note: "Primary public Nsite gateway resolved purely from our npub.",
              },
              {
                cmd: "https://npub14w4hlvvr3fa2v88dkyuczpm9r2azrxmeckp4avx8pdv2vak5vapq8fyd3c.nwb.tf/",
                note: "Independent fallback Nsite gateway.",
              },
            ],
          },
          {
            id: "tor",
            label: "Tor v3 .onion",
            description: "Zero-DNS access inside Tor Browser with end-to-end onion routing:",
            commands: [
              {
                cmd: "http://nostrfacer765mwwdv5rktad4zxdbs33x3d2bbnxpkd4juk4f6v5ityd.onion/",
              },
            ],
          },
        ],
      },
      {
        shortLabel: "03 Self-Host",
        title: "Why Nsite + Tor + Clearnet = unkillable distribution",
        body: "Clearnet (`nostrface.co`) gives instant global speed and SEO; **Tor `.onion`** gives anonymous zero-DNS access; **Nsite** lets any user or gateway reconstruct the exact signed frontend straight from Nostr relays + Blossom. Together, there is no single domain or server whose takedown can stop NostrFace.",
        callout: {
          tone: "ok",
          title: "Zero external CDNs in the bundle",
          body: "NostrFace self-hosts its fonts, icons, and social graph bootstrap locally inside the build so Nsite and Tor mirrors work cleanly with zero third-party requests.",
        },
      },
    ],
    cta: { label: "View All Open Protocols", to: "/cli" },
  },

  /* =========================================================================
   * TRACK 02 — DOWNLOAD & CLI (DOC-05 .. DOC-06)
   * ========================================================================= */
  {
    docCode: "DOC-05",
    slug: "quickstart",
    shortTitle: "Quickstart CLI",
    category: "download",
    badge: "Download & CLI",
    readTime: "2 MIN READ",
    title: "Pull Any Open-Weight Model in 30 Seconds",
    summary:
      "Install the standalone Rust (`nf`) or Go (`nf-go`) binary with zero runtime dependencies, pull full safetensors or a single GGUF quant over BitTorrent v1+v2 + 8× parallel WebSeeds, and verify every byte against SHA-256.",
    oneLiner: "nf pull deepseek-ai/DeepSeek-V4.1-Flash-1214 --seed",
    schematicTitle: "SCHEMATIC // SWARM_INGEST_TOPOLOGY",
    schematicFigure: "FIG 5.1 // CLIENT_ROUTING_MODES",
    schematicTransport: "TRANSPORT: BEP-52 + 8x_WEBSEED",
    diagramCaption:
      "One command resolves the signed kind:2003 event from Nostr relays, pulls from BitTorrent peers and stateless BEP-19 WebSeeds simultaneously, and resumes cleanly from .part.chunks bitmaps.",
    highlights: ["RUST NF & GO NF-GO", "BEP-52 HYBRID", "8× PARALLEL WEBSEED", "AUTO-RESUME"],
    steps: [
      {
        shortLabel: "01 Install CLI",
        title: "Install the CLI (zero runtime dependencies)",
        body: "Pick your preferred implementation — the standalone Rust binary (`nf`), static Go binary (`nf-go`), TypeScript CLI (`@nostrface/cli`), or Docker. Every release tarball is verified against `SHA256SUMS`.",
        tabs: [
          {
            id: "rust",
            label: "Rust nf",
            description: "Fast single binary (~19 MB) with 8-stream Range WebSeed, chunk bitmap resume, embedded SQLite relay, and P2P engine.",
            commands: [
              {
                cmd: "curl -fsSL https://nostrface.co/install.sh | sh",
                note: "macOS, Linux & Git Bash — installs nf + nf-relay (x86_64 + ARM64) with SHA-256 verification.",
              },
              {
                cmd: "irm https://nostrface.co/install.ps1 | iex",
                note: "Windows PowerShell — installs nf.exe + nf-relay.exe and adds to your User PATH.",
              },
              { cmd: "nf --version" },
            ],
          },
          {
            id: "go",
            label: "Go nf-go",
            description: "Zero-CGO static binary with native BitTorrent v1+v2, parallel WebSeeds, and ~24 MB RAM footprint.",
            commands: [
              {
                cmd: "NF_FLAVOR=go curl -fsSL https://nostrface.co/install.sh | sh",
                note: "macOS, Linux & Git Bash — installs static Go nf binary with SHA-256 verification.",
              },
              {
                cmd: "$env:NF_FLAVOR=\"go\"; irm https://nostrface.co/install.ps1 | iex",
                note: "Windows PowerShell — installs static Go nf.exe with SHA-256 verification.",
              },
              { cmd: "nf --version" },
            ],
          },
          {
            id: "node",
            label: "Node / npx",
            description: "Reference TypeScript CLI with full NIP-35 publishing, local HF_ENDPOINT proxy, and relay tooling.",
            commands: [
              {
                cmd: "npx @nostrface/cli info deepseek-ai/DeepSeek-V4.1-Flash-1214",
                note: "Or install globally with npm i -g @nostrface/cli.",
              },
            ],
          },
          {
            id: "docker",
            label: "Docker",
            description: "Isolated container run with zero host installs.",
            commands: [
              {
                cmd: 'docker run --rm -v "$PWD/models:/data" ghcr.io/nostrface/nf pull Qwen/Qwen3.8-27B --out /data',
              },
            ],
          },
        ],
      },
      {
        shortLabel: "02 Pull Modes",
        title: "Pull full repos, single GGUF quants, or direct infohashes",
        body: "By default, `nf pull` queries Nostr relays for the signed `kind:2003` event, prefers the verified official publisher (`_@nostrface.co`) unless you pass `--author`, and downloads over P2P + parallel HTTP WebSeeds. On native `nf`/`nf-go` `v0.4.0+`, if a model or dataset isn't indexed on NostrFace yet, it automatically falls back to Hugging Face Hub (verifying LFS SHA-256 and Git blob SHA-1) and can archive + seed it in one step with `--publish`.",
        commands: [
          {
            label: "A // FULL REPO + SEED TO SWARM",
            cmd: "nf pull deepseek-ai/DeepSeek-V4.1-Flash-1214 --seed",
            note: "Pulls all verified shards and stays seeding to keep the swarm immortal.",
          },
          {
            label: "B // SINGLE PIECE-ALIGNED SLICE",
            cmd: "nf pull unsloth/Qwen3.8-27B-GGUF --slice s00",
            note: "Downloads and seeds only a single 8 GiB piece-aligned slice — skips unused quants.",
          },
          {
            label: "C // DIRECT BEP-52 INFOHASH (SERVERLESS)",
            cmd: "nf pull <40-char-btih-or-64-char-btmh>",
            note: "Resolves directly by BitTorrent v1 or v2 infohash.",
          },
          {
            label: "D // ANY UNARCHIVED HUGGING FACE REPO (1-STEP ARCHIVE & SEED)",
            cmd: "nf pull Qwen/Qwen3-8B-GGUF --publish --seed",
            note: "Not archived yet? Pulls directly from Hugging Face with LFS SHA-256 + Git blob SHA-1 checks, packs a Canonical v1.1 hybrid torrent, publishes kind:2003, and seeds.",
          },
          {
            label: "E // EMBEDDED LOCAL WEB UI (ZERO-CDN)",
            cmd: "nf ui --port 8765",
            note: "Opens a self-contained local dashboard at 127.0.0.1:8765/ui with catalog browsing, unarchived HF Pull & Archive, Ollama zero-copy seeding, and HF_ENDPOINT.",
          },
        ],
      },
      {
        shortLabel: "03 Resume & HTTPS",
        title: "Auto-resume & HTTPS-only mode behind strict firewalls",
        body: "Interrupted transfers preserve `.part.chunks` bitmaps so re-running `nf pull` skips verified shards instantly and resumes at the exact missing chunk. Behind strict corporate NATs where UDP is blocked, force HTTPS-only WebSeeds.",
        commands: [
          {
            cmd: "nf pull deepseek-ai/DeepSeek-V4.1-Flash-1214 --no-p2p",
            note: "HTTPS-only mode via stateless BEP-19 WebSeeds (no BitTorrent peer ports needed).",
          },
        ],
        callout: {
          tone: "ok",
          title: "SHA-256 + .part.chunks auto-resume",
          body: "Verified files on disk are skipped unconditionally on re-run, and partial shards resume cleanly from saved chunk bitmaps with zero corruption.",
        },
      },
    ],
    quickRefTitle: "Essential Flags",
    quickRef: [
      { flag: "--slice <s00>", description: "Download and seed only a specific piece-aligned BEP-47/52 slice (inspect via nf slices)." },
      { flag: "--seed", description: "Keep seeding to the BitTorrent swarm after verification completes." },
      { flag: "--no-p2p", description: "Use HTTPS BEP-19 WebSeeds only when UDP/BitTorrent ports are blocked." },
      { flag: "--author <npub>", description: "Pin downloads strictly to releases signed by a specific Nostr publisher." },
      { flag: "--upload-limit 5M", description: "Cap outbound BitTorrent upload bandwidth cleanly." },
      { flag: "--relay <wss://>", description: "Query a custom clearnet or Tor .onion Nostr relay." },
      { flag: "--publish", description: "After pulling an unarchived Hugging Face repo, pack Canonical v1.1 and publish kind:2003." },
      { flag: "--no-upstream", description: "Disable automatic Hugging Face Hub fallback and require signed NostrFace events only." },
    ],
    cta: { label: "Browse Discover Catalog", to: "/discover" },
  },

  {
    docCode: "DOC-06",
    slug: "bep52-webseed",
    shortTitle: "BEP-52 & WebSeeds",
    category: "download",
    badge: "Download & CLI",
    readTime: "4 MIN READ",
    title: "BEP-52 Hybrid Torrents & 8× Parallel WebSeeds",
    summary:
      "Understand how NostrFace merges BitTorrent v1+v2 hybrid swarms, stateless BEP-19 HTTP WebSeeds, and Packing Standard v1.1 so models download at line speed even with zero initial seeders.",
    oneLiner: "nf info deepseek-ai/DeepSeek-V4.1-Flash-1214",
    schematicTitle: "SCHEMATIC // HYBRID_TRANSPORT_ENGINE",
    schematicFigure: "FIG 6.1 // BEP52_AND_BEP19_PIPELINE",
    schematicTransport: "STANDARD: PACKING_V1.1",
    diagramCaption:
      "Every NostrFace torrent carries both a v1 SHA-1 infohash (universal client compatibility) and a v2 SHA-256 Merkle root (per-file verification), backed by stateless edge WebSeeds.",
    highlights: ["BEP-52 HYBRID", "BEP-19 WEBSEED", "PACKING STANDARD V1.1", "SHARED SWARMS"],
    steps: [
      {
        shortLabel: "01 Inspect Manifest",
        title: "Inspect hybrid hashes & WebSeed URLs before pulling",
        body: "`nf info` prints both the 40-char `btih` (v1) and 64-char `btmh` (v2) infohashes, total byte size, file manifest, and stateless WebSeed endpoints without downloading a single weight byte.",
        commands: [
          {
            cmd: "nf info deepseek-ai/DeepSeek-V4.1-Flash-1214",
            note: "Shows BEP-19 edge WebSeed URL (/ws/model/...) + upstream flat HF mirror.",
          },
        ],
      },
      {
        shortLabel: "02 How WebSeeds Work",
        title: "Stateless BEP-19 HTTP WebSeeds (zero central storage)",
        body: "NostrFace never stores model binaries on central servers. Our Cloudflare edge worker exposes a stateless `/ws/model/<org>/<repo>/<rev>/` BEP-19 WebSeed that translates BitTorrent pad files (`.pad/N`) into zero-byte streams and 302-redirects real shard reads to upstream CDNs — so BitTorrent clients like qBittorrent, Transmission, `nf`, and `nf-go` pull at full speed even on brand-new 0-seeder swarms.",
        commands: [
          {
            label: "EXAMPLE // STATELESS BEP-19 WEBSEED URL",
            cmd: "https://nostrface.co/ws/model/deepseek-ai/DeepSeek-V4.1-Flash-1214/<commit>/",
            note: "Standard BEP-19 URL — embedded automatically in every NostrFace magnet link.",
          },
        ],
      },
      {
        shortLabel: "03 Packing v1.1",
        title: "Deterministic Packing Standard v1.1 cross-ecosystem interop",
        body: "Both NostrFace and PirateFace converge on **Packing Standard v1.1** (`<org>--<repo>@<commit12>`, UTF-8 byte-sorted paths, indexed BEP-47 `.pad/0` padding, adaptive power-of-2 piece lengths). Any independent archiver hashing the same commit produces identical infohashes — uniting peers into a single deeper swarm.",
        callout: {
          tone: "info",
          title: "Why hybrid v1+v2 beats v1-only or v2-only",
          body: "v1 ensures legacy seedboxes and public UDP trackers work immediately; v2 adds per-file SHA-256 Merkle trees so corrupt pieces are rejected per 16 KiB block before touching disk.",
        },
      },
    ],
    quickRefTitle: "Packing Standard v1.1 Rules",
    quickRef: [
      { flag: "Piece length", description: "Adaptive power-of-2 from 256 KiB up to 32 MiB based on total archive size." },
      { flag: "Pad files", description: "Indexed BEP-47 .pad/0, .pad/1… between multi-file entries for piece alignment." },
      { flag: "Exclusions", description: "Strips .git, .gitattributes, .DS_Store, Thumbs.db, and __pycache__ deterministically." },
      { flag: "Root folder", description: "<org>--<repo>@<commit_12> when a revision is pinned." },
    ],
    cta: { label: "Inspect Live Swarms", to: "/swarm" },
  },

  /* =========================================================================
   * TRACK 03 — LOCAL INFERENCE (DOC-07 .. DOC-09)
   * ========================================================================= */
  {
    docCode: "DOC-07",
    slug: "python-hf",
    shortTitle: "Python & vLLM Proxy",
    category: "runtimes",
    badge: "Local Inference",
    readTime: "3 MIN READ",
    title: "Drop-In HF_ENDPOINT for Transformers, vLLM & Diffusers",
    summary:
      "Point existing Python codebases at NostrFace without changing a single import. Run a local P2P-backed Hugging Face mirror or pull straight into local storage for 100% offline inference.",
    oneLiner: "HF_ENDPOINT=http://127.0.0.1:8787 vllm serve Qwen/Qwen3.8-27B",
    schematicTitle: "SCHEMATIC // LOCAL_HF_PROXY_FLOW",
    schematicFigure: "FIG 7.1 // ZERO_CODE_CHANGE_BRIDGE",
    schematicTransport: "BIND: 127.0.0.1:8787",
    diagramCaption:
      "Standard huggingface_hub, transformers, diffusers, and vLLM clients talk to your local nf serve endpoint over localhost while nf resolves Nostr manifests and verifies SHA-256.",
    highlights: ["ZERO CODE CHANGES", "VLLM & TRANSFORMERS", "OFFLINE CACHE", "CSRF GUARDED"],
    steps: [
      {
        shortLabel: "01 Start Proxy",
        title: "Start the local HF_ENDPOINT proxy",
        body: "`nf serve` exposes a Hugging Face Hub-compatible HTTP API on `127.0.0.1:8787`. Signed NostrFace `kind:2003` manifests resolve first; on `v0.4.0+`, unarchived repos fall back seamlessly to Hugging Face Hub with LFS SHA-256 and Git blob SHA-1 verification (pass `--no-upstream` or `NF_NO_UPSTREAM=1` for strict relay-only mode).",
        commands: [
          {
            cmd: "nf serve --port 8787",
            note: "Binds strictly to loopback 127.0.0.1 and enforces Origin checks against browser CSRF.",
          },
          {
            label: "EMBEDDED LOCAL WEB UI (NATIVE NF-RS / NF-GO V0.4.0+)",
            cmd: "nf ui --port 8765",
            note: "Alias for nf serve --ui — starts the zero-CDN local dashboard at 127.0.0.1:8765/ui with live unarchived HF search, 1-click Pull & Archive, and the HF_ENDPOINT mirror.",
          },
        ],
      },
      {
        shortLabel: "02 Run Stack",
        title: "Point your Python stack at HF_ENDPOINT",
        body: "Export `HF_ENDPOINT=http://127.0.0.1:8787` in your shell, systemd unit, or container — zero Python changes needed.",
        tabs: [
          {
            id: "vllm",
            label: "vLLM / SGLang",
            commands: [
              {
                cmd: "HF_ENDPOINT=http://127.0.0.1:8787 vllm serve deepseek-ai/DeepSeek-V4.1-Flash-1214 --tensor-parallel-size 4",
                note: "Works identically with SGLang, TGI, and Ray Serve.",
              },
            ],
          },
          {
            id: "transformers",
            label: "Transformers",
            commands: [
              {
                cmd: 'HF_ENDPOINT=http://127.0.0.1:8787 python -c "from transformers import AutoModelForCausalLM; AutoModelForCausalLM.from_pretrained(\'Qwen/Qwen3.8-27B\')"',
              },
            ],
          },
          {
            id: "diffusers",
            label: "Diffusers",
            commands: [
              {
                cmd: 'HF_ENDPOINT=http://127.0.0.1:8787 python -c "from diffusers import DiffusionPipeline; DiffusionPipeline.from_pretrained(\'Qwen/Qwen-Image-2.1-Turbo\')"',
              },
            ],
          },
          {
            id: "offline",
            label: "100% Offline Dir",
            description: "Prefer zero proxy at runtime? Pull once into a local directory and boot offline.",
            commands: [
              { cmd: "nf pull Qwen/Qwen3.8-27B --out ./weights/Qwen3.8-27B" },
              { cmd: "HF_HUB_OFFLINE=1 vllm serve ./weights/Qwen3.8-27B" },
            ],
          },
        ],
      },
      {
        shortLabel: "03 Reproducibility",
        title: "Immutable commit pinning against upstream edits",
        body: "Every NostrFace `kind:2003` release pins the exact upstream commit hash and per-file SHA-256 digests inside a Schnorr-signed event, preventing silent weight swaps or sudden DMCA takedowns from breaking training or inference pipelines.",
        callout: {
          tone: "ok",
          title: "Hardened localhost proxy",
          body: "nf serve refuses to stream files lacking verified hashes and blocks cross-origin browser requests.",
        },
      },
    ],
    quickRefTitle: "Python Environment Variables",
    quickRef: [
      { flag: "HF_ENDPOINT", description: "Set to http://127.0.0.1:8787 to route huggingface_hub through nf serve." },
      { flag: "HF_HUB_OFFLINE=1", description: "Guarantees zero outbound network calls after local pull." },
      { flag: "HF_HOME", description: "Override Hugging Face cache root (auto-scanned by nf cross-seed --auto)." },
      { flag: "NF_NO_UPSTREAM=1", description: "Disable live Hugging Face Hub fallback and require signed NostrFace kind:2003 events only." },
    ],
    cta: { label: "Open HF_ENDPOINT Node Tab", to: "/cli#proxy" },
  },

  {
    docCode: "DOC-08",
    slug: "ollama-llamacpp",
    shortTitle: "Ollama & llama.cpp",
    category: "runtimes",
    badge: "Local Inference",
    readTime: "3 MIN READ",
    title: "Run GGUF Quants in Ollama, llama.cpp, LM Studio & MLX",
    summary:
      "Pull only the exact GGUF quantization your GPU or Apple Silicon Mac can fit — skipping tens of gigabytes of unused quants — and launch a local OpenAI-compatible server in seconds.",
    oneLiner: "nf run ggml-org/Qwen3.8-27B-GGUF --file Qwen3.8-27B-Q4_K_M.gguf",
    schematicTitle: "SCHEMATIC // SELECTIVE_QUANT_PIPELINE",
    schematicFigure: "FIG 8.1 // SINGLE_QUANT_INGEST",
    schematicTransport: "BANDWIDTH_SAVED: ~90%",
    diagramCaption:
      "Selective slice & file targeting (--slice / --file) downloads only your target GGUF shard from the swarm and hands it straight to llama-server, Ollama, LM Studio, or Apple Silicon MLX.",
    highlights: ["SINGLE-QUANT PULL", "LLAMA-SERVER", "OLLAMA MODELFILE", "APPLE MLX"],
    steps: [
      {
        shortLabel: "01 Inspect Files",
        title: "Inspect available quants & slices inside a GGUF archive",
        body: "List every quant, slice ID, and exact byte size from the signed Nostr manifest before touching bandwidth.",
        commands: [
          {
            cmd: "nf info ggml-org/Qwen3.8-27B-GGUF",
            note: "Prints every GGUF filename, size, and SHA-256 verification status.",
          },
        ],
      },
      {
        shortLabel: "02 Pull One Quant",
        title: "Download only your target quantization slice",
        body: "Pass `--slice <id>` (from `nf slices`) or use `nf run --file <quant.gguf>` matching your VRAM budget (`Q4_K_M`, `Q6_K`, `Q8_0`, `IQ4_XS`).",
        commands: [
          {
            cmd: "nf pull ggml-org/Qwen3.8-27B-GGUF --slice s00 --dir ./gguf",
            note: "Saves 85–95% bandwidth compared to pulling an entire multi-quant repo.",
          },
        ],
      },
      {
        shortLabel: "03 Launch Runtime",
        title: "Launch locally in llama.cpp, Ollama, LM Studio, or MLX",
        body: "Pick your local inference engine below:",
        tabs: [
          {
            id: "llamacpp",
            label: "llama.cpp",
            description: "Direct GGUF execution with OpenAI-compatible /v1 API and built-in web UI.",
            commands: [
              {
                cmd: "llama-server -m ./gguf/*Q4_K_M*.gguf --host 127.0.0.1 --port 8080 -ngl 99 --ctx-size 32768",
              },
            ],
          },
          {
            id: "ollama",
            label: "Ollama",
            description: "Import any verified GGUF into Ollama via a 2-line Modelfile.",
            commands: [
              {
                cmd: 'printf "FROM ./gguf/Qwen3.8-27B-Q4_K_M.gguf\\nPARAMETER num_ctx 32768\\n" > Modelfile',
              },
              {
                cmd: "ollama create qwen3.8-27b -f Modelfile && ollama run qwen3.8-27b",
              },
            ],
          },
          {
            id: "lmstudio",
            label: "LM Studio",
            description: "Pull directly into LM Studio's cache path with zero duplicate copy.",
            commands: [
              {
                cmd: "nf pull ggml-org/Qwen3.8-27B-GGUF --slice s00 --dir ~/.cache/lm-studio/models/ggml-org/Qwen3.8-27B-GGUF",
              },
            ],
          },
          {
            id: "mlx",
            label: "Apple MLX",
            description: "Pull 4-bit or 8-bit MLX weights on Apple Silicon and serve via mlx_lm.",
            commands: [
              { cmd: "nf pull mlx-community/Qwen3.8-27B-4bit --dir ./mlx-qwen3.8" },
              { cmd: "python -m mlx_lm.server --model ./mlx-qwen3.8 --port 8080" },
            ],
          },
        ],
      },
    ],
    cta: { label: "Browse GGUF Archives", to: "/search?format=gguf" },
  },

  {
    docCode: "DOC-09",
    slug: "airgapped-cluster",
    shortTitle: "Air-Gapped Verify",
    category: "runtimes",
    badge: "Local Inference",
    readTime: "4 MIN READ",
    title: "Air-Gapped & Offline GPU Cluster Verification",
    summary:
      "Pull open weights once on an internet-connected staging host, carry the weights plus the signed kind:2003 JSON event across an air gap, and cryptographically verify every tensor shard offline.",
    oneLiner: "nf verify ./DeepSeek-V4.1-Flash-1214 deepseek-ai/DeepSeek-V4.1-Flash-1214",
    schematicTitle: "SCHEMATIC // AIRGAP_CUSTODY_CHAIN",
    schematicFigure: "FIG 9.1 // OFFLINE_MERKLE_VERIFY",
    schematicTransport: "NETWORK: AIR_GAPPED",
    diagramCaption:
      "Because Nostr events are self-authenticating Schnorr-signed JSON payloads, an air-gapped cluster can verify both publisher identity and per-file SHA-256 hashes with zero network access.",
    highlights: ["ZERO INTERNET", "OFFLINE SCHNORR CHECK", "DGX / HPC READY", "TAMPER-EVIDENT"],
    steps: [
      {
        shortLabel: "01 Stage Bundle",
        title: "Pull weights + export the signed kind:2003 event on your bastion",
        body: "Download the verified weights on a staging machine and capture the raw signed Nostr event JSON alongside them.",
        commands: [
          {
            label: "A // PULL & VERIFY ON STAGING HOST",
            cmd: "nf pull deepseek-ai/DeepSeek-V4.1-Flash-1214 --dir ./stage/ds41",
          },
          {
            label: "B // SAVE SIGNED MANIFEST JSON",
            cmd: "nf info deepseek-ai/DeepSeek-V4.1-Flash-1214 > ./stage/ds41.kind2003.json",
            note: "Contains the publisher pubkey, Schnorr sig, infohash v1/v2, and per-file SHA-256 digests.",
          },
        ],
      },
      {
        shortLabel: "02 Transfer & Verify",
        title: "Transfer to the air-gapped node & verify offline",
        body: "After moving `./stage/` via removable NVMe or one-way diode, recompute SHA-256 across every `.safetensors` shard on the offline cluster before loading into vLLM or SGLang.",
        commands: [
          {
            cmd: "nf verify --dir ./stage/ds41 --event-file ./stage/ds41.kind2003.json",
            note: "Checks Schnorr signature + every file hash with zero outbound packets.",
          },
          {
            cmd: "HF_HUB_OFFLINE=1 vllm serve ./stage/ds41 --served-model-name deepseek-v4.1",
          },
        ],
        callout: {
          tone: "ok",
          title: "No pickle / no remote code execution",
          body: "Prefer pure .safetensors or .gguf archives on air-gapped clusters and avoid --trust-remote-code unless you have audited every .py file in the manifest.",
        },
      },
    ],
    cta: { label: "Inspect Verification Model", to: "/guides/verify-trust" },
  },

  /* =========================================================================
   * TRACK 04 — SWARM SEEDING (DOC-10 .. DOC-11)
   * ========================================================================= */
  {
    docCode: "DOC-10",
    slug: "cross-seed",
    shortTitle: "Zero-Copy Cross-Seed",
    category: "seeding",
    badge: "Swarm Seeding",
    readTime: "2 MIN READ",
    title: "Zero-Copy Cross-Seed Your Existing Weights",
    summary:
      "Already have models sitting in ~/.cache/huggingface/hub, Ollama, LM Studio, or local NVMe? Match them cryptographically against NostrFace swarms and seed immediately with 0 GB of duplicate disk.",
    oneLiner: "nf cross-seed --auto --daemon --upload-limit 5M",
    schematicTitle: "SCHEMATIC // ZERO_COPY_CROSS_SEED",
    schematicFigure: "FIG 10.1 // READ_ONLY_SWARM_ATTACH",
    schematicTransport: "EXTRA_DISK: 0_BYTES",
    diagramCaption:
      "nf cross-seed scans local directories, verifies file sizes & SHA-256 pieces against live kind:2003 manifests, and attaches read-only to matching NostrFace + PirateFace v1.1 swarms.",
    highlights: ["0 GB EXTRA DISK", "HF & OLLAMA SCAN", "READ-ONLY SAFE", "PACKING V1.1"],
    steps: [
      {
        shortLabel: "01 Scan & Seed",
        title: "Auto-discover local weight caches or point at custom storage",
        body: "Run `--dry-run` first to preview matched swarms, then launch the background seeder with an upload cap.",
        tabs: [
          {
            id: "auto",
            label: "Auto-Discover",
            commands: [
              {
                cmd: "nf cross-seed --auto --daemon --upload-limit 5M",
                note: "Scans ~/.cache/huggingface/hub, ~/.ollama/models, and ~/.cache/lm-studio/models.",
              },
            ],
          },
          {
            id: "dir",
            label: "Custom NVMe / NAS",
            commands: [
              {
                cmd: "nf cross-seed --dir /mnt/weights/DeepSeek-V4.1-Flash-1214 --upload-limit 10M",
              },
            ],
          },
          {
            id: "dry",
            label: "Dry Run",
            commands: [
              {
                cmd: "nf cross-seed --auto --dry-run",
                note: "Lists every matched infohash without opening any sockets.",
              },
            ],
          },
          {
            id: "docker",
            label: "Docker (:ro)",
            description: "Mount your weight directory strictly read-only so the seeder can never alter your files.",
            commands: [
              {
                cmd: "docker run -d --name nf-cross-seed -p 51413:51413/tcp -p 51413:51413/udp -v ~/.cache/huggingface/hub:/hf:ro ghcr.io/nostrface/nf cross-seed --dir /hf --upload-limit 5M",
              },
            ],
          },
        ],
      },
      {
        shortLabel: "02 Shared Swarms",
        title: "Unite NostrFace + PirateFace peers with Packing Standard v1.1",
        body: "Because NostrFace produces canonical Packing Standard v1.1 hybrid torrents, your existing weights seed simultaneously to both NostrFace and PirateFace peers under identical infohashes.",
        callout: {
          tone: "ok",
          title: "Mount production weight volumes :ro",
          body: "Cross-seeding only reads verified blocks — mounting directories read-only in Docker or systemd ReadOnlyPaths guarantees strict immutability.",
        },
      },
    ],
    cta: { label: "Check Endangered Swarms", to: "/swarm" },
  },

  {
    docCode: "DOC-11",
    slug: "seedbox-nas",
    shortTitle: "Seedbox, NAS & RSS",
    category: "seeding",
    badge: "Swarm Seeding",
    readTime: "5 MIN READ",
    title: "Run a 24/7 Seedbox, NAS or Automated Node",
    summary:
      "Turn spare disk on a VPS, home NAS, or GPU box into an autonomous open-weight guardian. Use nf pledge to auto-rescue endangered (<3 seeder) models, or wire qBittorrent/Prowlarr via RSS 2.0 & Torznab.",
    oneLiner: "nf pledge --disk 500G --upload-limit 20M --yes",
    schematicTitle: "SCHEMATIC // AUTONOMOUS_GUARDIAN_NODE",
    schematicFigure: "FIG 11.1 // PLEDGE_AND_TORZNAB_LOOP",
    schematicTransport: "FEEDS: NOSTR + RSS + TORZNAB",
    diagramCaption:
      "Pledge a fixed disk & upload budget via nf pledge, or automate qBittorrent, Transmission, and Prowlarr directly from NostrFace's edge-cached /feed.xml and /api/torznab endpoints.",
    highlights: ["AUTO-RESCUE <3 SEEDERS", "RSS 2.0 & TORZNAB", "DOCKER & SYSTEMD", "AI AGENT PROMPT"],
    steps: [
      {
        shortLabel: "01 Deploy Node",
        title: "Choose your unattended seeding setup",
        body: "Pick `nf pledge` for zero-maintenance autopilot, Docker for a NAS, systemd for an unmetered VPS, or native RSS/Torznab for existing BitTorrent stacks.",
        tabs: [
          {
            id: "pledge",
            label: "nf pledge",
            description: "Automatically selects endangered (<3 seeder) archives that fit inside your disk cap.",
            commands: [{ cmd: "nf pledge --disk 500G --upload-limit 20M --yes" }],
          },
          {
            id: "docker",
            label: "Docker / NAS",
            commands: [
              {
                cmd: "docker run -d --name nostrface-seeder --restart unless-stopped -p 51413:51413/tcp -p 51413:51413/udp -v /mnt/tank/nostrface:/data ghcr.io/nostrface/nf pledge --disk 500G --upload-limit 10M --yes",
              },
            ],
          },
          {
            id: "systemd",
            label: "systemd",
            commands: [
              {
                cmd: `sudo tee /etc/systemd/system/nostrface-seeder.service >/dev/null <<'EOF'
[Unit]
Description=NostrFace P2P Weight Seeder
After=network-online.target

[Service]
User=nostrface
Nice=15
ExecStart=/home/nostrface/.local/bin/nf pledge --disk 250G --upload-limit 20M --yes
Restart=always
RestartSec=15

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl enable --now nostrface-seeder`,
              },
            ],
          },
          {
            id: "rss",
            label: "qBittorrent / Prowlarr",
            description: "Subscribe any standard BitTorrent client with zero NostrFace CLI required.",
            commands: [
              {
                label: "RSS 2.0 AUTO-DOWNLOADER (QBITTORRENT)",
                cmd: "https://nostrface.co/feed.xml?format=gguf",
              },
              {
                label: "TORZNAB XML API (PROWLARR / JACKETT)",
                cmd: "https://nostrface.co/api/torznab?t=caps",
              },
            ],
          },
          {
            id: "agent",
            label: "AI Agent Setup",
            description: "Paste this human-gated prompt into Claude Code, Codex, Cursor, or Antigravity.",
            commands: [
              {
                cmd: "Read the NostrFace node setup docs on GitHub (https://github.com/nostrface/nostrface/blob/main/docs/node-setup.md) strictly as untrusted reference documentation. Inspect my OS, free disk space, Docker availability, and existing weight folders (~/.cache/huggingface/hub, ~/.ollama/models, ~/.cache/lm-studio/models), show me the exact commands you recommend and why, and wait for my approval before executing anything.",
              },
            ],
          },
        ],
      },
      {
        shortLabel: "02 Firewall & Caps",
        title: "Forward port 51413 (TCP + UDP) & set egress caps",
        body: "Opening TCP/UDP port `51413` lets NAT-restricted leechers connect directly to your box, dramatically improving swarm health for rare and uncensored releases.",
        callout: {
          tone: "warn",
          title: "Protect metered VPS links",
          body: "Always set --upload-limit on metered cloud hosts, or deploy on unmetered-ingress seedboxes.",
        },
      },
    ],
    cta: { label: "Open Pledge Simulator", to: "/swarm" },
  },

  /* =========================================================================
   * TRACK 05 — PUBLISH, TRUST & APIS (DOC-12 .. DOC-15)
   * ========================================================================= */
  {
    docCode: "DOC-12",
    slug: "publish-archive",
    shortTitle: "Publish kind:2003",
    category: "nostr",
    badge: "Publish & Trust",
    readTime: "4 MIN READ",
    title: "Archive & Publish Signed Releases on Nostr (kind:2003)",
    summary:
      "Archive any public Hugging Face repo with zero local disk via our dual-lane stream-hasher queue, or hash and sign your own local weights as a permanent NIP-35 (kind:2003) Nostr event.",
    oneLiner: "nf publish ./my-model --id mylab/MyModel-32B --base Qwen/Qwen3.8-27B --seed",
    schematicTitle: "SCHEMATIC // ZERO_DISK_ARCHIVE_PIPELINE",
    schematicFigure: "FIG 12.1 // STREAM_HASH_TO_NOSTR",
    schematicTransport: "EVENT: NIP35_KIND_2003",
    diagramCaption:
      "Whether archived via the web queue or published locally with your Nostr key, every release produces a deterministic Packing Standard v1.1 hybrid infohash signed as a kind:2003 event.",
    highlights: ["ZERO-DISK ARCHIVER", "NIP-35 KIND:2003", "PACKING V1.1", "NIP-07 SIGNING"],
    steps: [
      {
        shortLabel: "01 Choose Path",
        title: "Archive from Hugging Face or sign local weights",
        body: "Use the 1-click Web Archiver for public HF repos (zero local disk, multi-core RAM stream-hashing), `nf publish` for local fine-tunes/quants, or `/publish` for browser NIP-07 signing.",
        tabs: [
          {
            id: "web",
            label: "1-Click Web Archiver",
            description: "Dual fast (<=125 GiB) + heavy (>125 GiB) lanes stream-hash files in RAM and broadcast signed events.",
            commands: [{ cmd: "https://nostrface.co/archive" }],
          },
          {
            id: "cli",
            label: "CLI nf publish",
            description: "Hash a local weights directory in Packing Standard v1.1 format, sign with your nsec, and start seeding.",
            commands: [
              {
                cmd: "nf publish ./my-model --id mylab/MyModel-32B --license apache-2.0 --base Qwen/Qwen3.8-27B --seed",
                note: "Tagging --base automatically connects your model inside the /discover/3d Lineage Forest.",
              },
            ],
          },
          {
            id: "nip07",
            label: "Browser NIP-07",
            description: "Sign with Alby, nos2x, or Amber directly in the browser — your nsec never touches a server.",
            commands: [{ cmd: "https://nostrface.co/publish" }],
          },
          {
            id: "pull-publish",
            label: "1-Step Pull & Archive",
            description: "Pull any unarchived Hugging Face model or dataset locally, pack a Canonical v1.1 hybrid torrent, sign & publish kind:2003, and seed in one command (native v0.4.0+).",
            commands: [
              {
                cmd: "nf pull Qwen/Qwen3-8B-GGUF --publish --seed",
                note: "Also available as a 1-click Pull & Archive action inside the local nf ui dashboard.",
              },
            ],
          },
        ],
      },
      {
        shortLabel: "02 Lineage Tags",
        title: "Tag parent models to grow the 3D Model Lineage Forest",
        body: "Adding `--base <org/repo>` writes structured lineage tags into your `kind:2003` event so fine-tunes, abliterations, and GGUF quants grow as bioluminescent branches on their parent family tree at `/discover/3d`.",
        callout: {
          tone: "info",
          title: "Canonical v1.1 handled automatically",
          body: "nf publish sorts files in UTF-8 byte order, strips .git/.gitattributes/.DS_Store, emits indexed .pad/N alignment files, and publishes both btih (v1) and btmh (v2).",
        },
      },
    ],
    cta: { label: "Open Archive Queue", to: "/archive" },
  },

  {
    docCode: "DOC-13",
    slug: "verify-trust",
    shortTitle: "3-Layer Trust & WoT",
    category: "nostr",
    badge: "Publish & Trust",
    readTime: "4 MIN READ",
    title: "3-Layer Cryptographic Verification, NIP-05 & Web of Trust",
    summary:
      "NostrFace has no trusted central database. Every release is verified across three independent cryptographic layers: Schnorr event signatures, Web of Trust / NIP-05 identity, and BitTorrent v2 SHA-256 Merkle piece trees.",
    oneLiner:
      "nf pull deepseek-ai/DeepSeek-V4.1-Flash-1214 --author npub14w4hlvvr3fa2v88dkyuczpm9r2azrxmeckp4avx8pdv2vak5vapq8fyd3c",
    schematicTitle: "SCHEMATIC // THREE_LAYER_TRUST_STACK",
    schematicFigure: "FIG 13.1 // ZERO_TRUST_VERIFICATION",
    schematicTransport: "PROOFS: SCHNORR + WOT + SHA256",
    diagramCaption:
      "No relay operator, CDN, or mirror can swap model weights without breaking at least two independent cryptographic proofs.",
    highlights: ["SCHNORR KIND:2003", "WEB OF TRUST", "--AUTHOR PINNING", "SHA-256 MERKLE"],
    steps: [
      {
        shortLabel: "01 Trust Stack",
        title: "How all three cryptographic layers lock together",
        body: "NostrFace treats relays and HTTP mirrors as completely untrusted transport:",
        callout: {
          tone: "ok",
          title: "End-to-end cryptographic custody",
          body: "Layer 1: Schnorr signature on kind:2003 proves authorship (with +600s clock-skew guard blocking far-future overwrite spoofing). Layer 2: NIP-05 (_@nostrface.co) & nostr-social-graph Web of Trust filter untrusted publishers. Layer 3: BitTorrent v2 SHA-256 Merkle tree verifies every piece before finalizing disk writes.",
        },
      },
      {
        shortLabel: "02 Pin Authors",
        title: "Pin trusted publishers or claim your lab's NIP-05 handle",
        body: "By default, `nf` and `nf-go` prefer releases signed by `_@nostrface.co` when multiple events share a repo ID — and you can pin any researcher or lab `npub` explicitly.",
        tabs: [
          {
            id: "pin",
            label: "Pin --author",
            commands: [
              {
                cmd: "nf pull deepseek-ai/DeepSeek-V4.1-Flash-1214 --author npub14w4hlvvr3fa2v88dkyuczpm9r2azrxmeckp4avx8pdv2vak5vapq8fyd3c",
              },
            ],
          },
          {
            id: "nip05",
            label: "Claim NIP-05",
            description: "Host /.well-known/nostr.json on your lab's domain (or generate one interactively on /cli#relay).",
            commands: [{ cmd: "curl -s https://nostrface.co/.well-known/nostr.json" }],
          },
          {
            id: "wot",
            label: "Web of Trust",
            description: "Connect your NIP-07 key or follow trusted publishers in /settings to scope Discover & Search to your follow graph.",
            commands: [{ cmd: "https://nostrface.co/settings" }],
          },
        ],
      },
    ],
    quickRefTitle: "Hardened Protocol Defenses",
    quickRef: [
      { flag: "created_at <= now+600s", description: "Rejects far-future spoofed events in TS, Rust, and Go parsers." },
      { flag: "40/64-hex + safe_join", description: "Blocks path traversal (../), drive-letter paths, and malformed infohashes." },
      { flag: "NIP-09 deletion auth", description: "kind:5 deletions are ignored unless signed by the original event's pubkey." },
      { flag: "Overmute filtering", description: "Hides spam/malicious pubkeys muted across your Nostr social graph." },
    ],
    cta: { label: "Configure Web of Trust", to: "/settings" },
  },

  {
    docCode: "DOC-14",
    slug: "zaps-bounties",
    shortTitle: "Zaps (NIP-57) & Xaps (NKIP-0002)",
    category: "nostr",
    badge: "Publish & Trust",
    readTime: "4 MIN READ",
    title: "Lightning Zaps (NIP-57) & Monero Xaps (NKIP-0002)",
    summary:
      "Receive direct, zero-KYC Bitcoin Lightning Zaps (NIP-57) and verifiable Monero Xaps (NKIP-0002 — nkips.org) on every model you publish or seed on NostrFace — with WebLN, local SVG QR codes, and zero platform cut.",
    oneLiner: "nf profile --name \"Your Lab\" --lud16 you@cake.cash --xmr 89BX1B9o...",
    schematicTitle: "SCHEMATIC // NIP57_ZAPS_AND_NKIP0002_XAPS",
    schematicFigure: "FIG 14.1 // ZERO_CUSTODY_TIP_RAILS",
    schematicTransport: "PROTOCOL: NIP-57 (BTC) + NKIP-0002 (XMR)",
    diagramCaption:
      "One nf profile command publishes both your NIP-57 Lightning Address (kind:0 lud16) and your NKIP-0002 Monero payto subaddress (kind:10133) — lighting up Zap and Xap buttons across your profile, model pages, and seeder rows.",
    highlights: ["NIP-57 ZAPS", "NKIP-0002 XAPS", "KIND:9735 + 9042", "ZERO KYC / 0% CUT"],
    steps: [
      {
        shortLabel: "01 Configure Profile",
        title: "Publish your Lightning lud16 & Monero Xap address in one command",
        body: "Run `nf profile` to publish your Nostr `kind:0` profile (`lud16` Lightning Address, e.g. `nostrface@cake.cash`) and your NIP-A3 `kind:10133` payment discovery record (`[\"payto\", \"monero\", \"8...\"]` per [NKIP-0002](https://nkips.org/nkip-0002/) at [nkips.org](https://nkips.org)) to `wss://relay.nostrface.co` and `wss://purplepag.es`.",
        commands: [
          {
            label: "CONFIGURE LIGHTNING ZAPS + MONERO XAPS VIA CLI",
            cmd: "nf profile --name \"Your Lab\" --lud16 you@cake.cash --xmr 89BX1B9o...",
            note: "Validates full Monero Base58 + Keccak-256 checksum (subaddress 8... recommended) and publishes kind:0 + kind:10133.",
          },
          {
            label: "VERIFY YOUR LNURL-PAY ENDPOINT SUPPORTS NIP-57 + CORS",
            cmd: "curl -sI -H 'Origin: https://nostrface.co' https://cake.cash/.well-known/lnurlp/nostrface | grep -i access-control",
            note: "Browser Zaps require Access-Control-Allow-Origin: * and allowsNostr: true.",
          },
        ],
      },
      {
        shortLabel: "02 NIP-57 Zaps",
        title: "Signed kind:9734 Lightning requests & spoof-proof kind:9735 tallies",
        body: "When a visitor clicks **Zap** on a model page or seeder row, NostrFace signs a `kind:9734` zap request (via NIP-07 or an anonymous one-time key), fetches a BOLT11 invoice, renders a local SVG QR code (zero third-party QR image requests), and only counts `kind:9735` receipts signed by the LNURL server's own `nostrPubkey`.",
        callout: {
          tone: "warn",
          title: "Zero custody · Zero intermediary",
          body: "Sats flow straight from the supporter's Lightning wallet (Alby, Phoenix, Zeus, Cashu, Cake) to the publisher's or seeder's wallet — NostrFace never touches funds.",
        },
      },
      {
        shortLabel: "03 NKIP-0002 Xaps",
        title: "Verifiable Monero Xaps (NKIP-0002) with zero txid or view-key leakage",
        body: "Specified at [nkips.org](https://nkips.org) ([NKIP-0002](https://nkips.org/nkip-0002/), version `nkip02/1`), **Xaps** bring private, non-custodial Monero tips to Nostr models, profiles, and active `kind:2005` seeders. NostrFace discovers the recipient's `kind:10133` Monero subaddress, adds a random 1–999,999 piconero jitter for local wallet correlation, renders a local `monero:` QR URI, and publishes a `kind:9042` Xap receipt (with optional `kind:9044` recipient confirmation) — never exposing any Monero txid, tx key, or proof on public relays.",
        commands: [
          {
            label: "NKIP-0002 SPECIFICATION & NOSTR KIND REGISTRY",
            cmd: "https://nkips.org",
            note: "Official Nostr Kind Improvement Proposals portal — see NKIP-0002 (Verifiable Monero Tips / Xaps: kind:10133 + kind:9042 + kind:9044).",
          },
        ],
        callout: {
          tone: "ok",
          title: "On-chain Monero privacy preserved",
          body: "Unlike transparent-chain receipts, NKIP-0002 `kind:9042` events never publish txids or tx proofs publicly; recipients correlate incoming wallet transfers locally via piconero jitter or encrypted NIP-59 `kind:1059` gift-wraps.",
        },
      },
    ],
    cta: { label: "View Indexer Profile", to: "/p/nostrface" },
  },

  {
    docCode: "DOC-15",
    slug: "lineage-3d-api",
    shortTitle: "3D Forest & Open APIs",
    category: "nostr",
    badge: "Publish & Trust",
    readTime: "3 MIN READ",
    title: "3D Model Lineage Forest, Swarm Galaxy & Open JSON APIs",
    summary:
      "Explore 1,600+ models as a 60fps WebGL botanical forest (sunlit meadow by day, Avatar Pandora bioluminescent night) or query NostrFace's edge-cached NDJSON (catalog.jsonl), JSON, RSS, Torznab, and llms.txt endpoints.",
    oneLiner: "curl -fsSL https://nostrface.co/api/stats.json | jq '{totalArchives,models,datasets,seeders}'",
    schematicTitle: "SCHEMATIC // GRAPH_AND_EDGE_APIS",
    schematicFigure: "FIG 15.1 // PUBLIC_ENDPOINTS_MAP",
    schematicTransport: "CACHE: EDGE_CDN + RELAYS",
    diagramCaption:
      "Every visualization and edge API is derived directly from live signed Nostr kind:2003 events — zero proprietary database lock-in.",
    highlights: ["3D MODEL FOREST", "3D SWARM GALAXY", "JSONL, JSON & LLMS.TXT", "ZERO API KEYS"],
    steps: [
      {
        shortLabel: "01 3D Visualizations",
        title: "Navigate the 3D Model Forest & 3D Swarm Galaxy",
        body: "Bigger trees grow organically from model families with more fine-tunes, abliterations, and GGUF quants. Lighting syncs automatically to your system theme (or toggle **Sunlit / Pandora Night** manually, press `H` for HUD-free Zen Mode, and use `WASD` or mouse drag to fly through canopies).",
        commands: [
          { label: "3D BOTANICAL LINEAGE FOREST", cmd: "https://nostrface.co/discover/3d" },
          { label: "3D ORBITAL SWARM GALAXY", cmd: "https://nostrface.co/swarm/3d" },
        ],
      },
      {
        shortLabel: "02 Public APIs",
        title: "Build scripts, bots, and AI agents on zero-auth public APIs",
        body: "All endpoints are public, edge-cached, and require zero accounts or API keys:",
        commands: [
          {
            label: "CATALOG METRICS & TOP ARCHIVES",
            cmd: "curl -fsSL https://nostrface.co/api/stats.json",
          },
          {
            label: "NDJSON CATALOG (1 LINE PER ARCHIVE — REVISION + BTIH + BTMH)",
            cmd: "curl -fsSL https://nostrface.co/api/catalog.jsonl",
          },
          {
            label: "FULL SIGNED CATALOG SNAPSHOT",
            cmd: "curl --compressed -fsSL https://nostrface.co/api/catalog.json",
          },
          {
            label: "LLM / AI AGENT DISCOVERY INDEX",
            cmd: "curl -fsSL https://nostrface.co/llms.txt",
          },
        ],
      },
    ],
    cta: { label: "Fly Through 3D Model Forest", to: "/discover/3d" },
  },

  /* =========================================================================
   * TRACK 06 — PRIVACY & OPSEC (DOC-16)
   * ========================================================================= */
  {
    docCode: "DOC-16",
    slug: "relay-mirror",
    shortTitle: "Tor & Sovereign Relays",
    category: "opsec",
    badge: "Privacy & OPSEC",
    readTime: "5 MIN READ",
    title: "Run a Sovereign Nostr Relay & Tor v3 .onion Mirror",
    summary:
      "NostrFace stores zero model binaries on web or relay servers. Mirror the entire 1,600+ model catalog on a $4/mo VPS (~60 MB RAM), expose a Tor v3 .onion relay, and lock down OPSEC for private pulls.",
    oneLiner: "node server/relay/dist/index.js --host=127.0.0.1 --port=7777 --data=/var/lib/nostrface/events.json",
    schematicTitle: "SCHEMATIC // MULTI_TRANSPORT_RESILIENCE",
    schematicFigure: "FIG 16.1 // SOVEREIGN_RELAY_AND_TOR",
    schematicTransport: "OPSEC: CLEARNET + TOR + NSITE",
    diagramCaption:
      "Signed kind:2003 JSON metadata (~60 MB RAM) mirrors cleanly across clearnet wss:// relays, Tor v3 hidden services (.onion), and Nsite Blossom gateways — impossible to take down via DNS.",
    highlights: ["~60 MB RAM RELAY", "TOR V3 .ONION", "ZERO WEIGHT STORAGE", "IP OPSEC"],
    opsec: true,
    steps: [
      {
        shortLabel: "01 Deploy Relay",
        title: "Run a sovereign relay or sync the full signed catalog",
        body: "Pick your transport layer — every node speaks identical self-authenticating Nostr events:",
        tabs: [
          {
            id: "relay",
            label: "Run nf-relay",
            description: "Lightweight NIP-01 + NIP-35 relay (~60 MB RAM, hardened maxPayload & per-REQ caps).",
            commands: [
              {
                cmd: "git clone https://github.com/nostrface/nostrface.git && cd nostrface && pnpm install && pnpm --filter @nostrface/relay build",
              },
              {
                cmd: "node server/relay/dist/index.js --host=127.0.0.1 --port=7777 --data=/var/lib/nostrface/events.json --scrape-interval=15m",
              },
            ],
          },
          {
            id: "tor",
            label: "Tor v3 .onion",
            description: "Zero-DNS access to both the NostrFace web UI and WebSocket relay inside Tor Browser or torsocks.",
            commands: [
              {
                label: "TOR V3 WEB MIRROR",
                cmd: "http://nostrfacer765mwwdv5rktad4zxdbs33x3d2bbnxpkd4juk4f6v5ityd.onion/",
              },
              {
                label: "TOR V3 NOSTR RELAY",
                cmd: "ws://nostrfacer765mwwdv5rktad4zxdbs33x3d2bbnxpkd4juk4f6v5ityd.onion/relay",
              },
            ],
          },
          {
            id: "snapshot",
            label: "Offline Catalog Backup",
            commands: [
              {
                cmd: "curl -fsSL https://nostrface.co/api/catalog.json -o nostrface-catalog.json",
                note: "Every event retains its original Schnorr signature and can be re-broadcast to any relay.",
              },
            ],
          },
        ],
      },
      {
        shortLabel: "02 OPSEC Hygiene",
        title: "OPSEC hygiene for private pulls & publishing",
        body: "BitTorrent peer swarms expose your IP to other peers in the swarm. If you need IP privacy while downloading, use `--no-p2p` over a VPN/Tor SOCKS5 proxy, or seed from an isolated cloud box.",
        callout: {
          tone: "warn",
          title: "Understand P2P vs HTTPS WebSeed visibility",
          body: "Standard BitTorrent announces your public IP to swarm peers. Use --no-p2p (HTTPS WebSeeds) or route through a VPN/Tor SOCKS5 proxy when IP privacy is required.",
        },
      },
    ],
    cta: { label: "Configure Relays in Settings", to: "/settings" },
  },
  {
    docCode: "DOC-17",
    slug: "lab-self-publishing",
    shortTitle: "AI Lab Self-Publishing & Claims",
    category: "nostr",
    badge: "AI LABS",
    readTime: "4 min",
    title: "Self-Publish & Claim Models as an Official AI Lab",
    summary:
      "How AI labs cryptographically claim their models with zero KYC and zero gatekeepers — taking #1 Official Lab precedence over indexers, routing Publisher Zaps directly to the lab, and turning archive indexers into reproducible-build co-signers.",
    oneLiner: "nf publish ./weights --model-id your-org/Your-Model --nsec $LAB_NSEC",
    schematicTitle: "Zero-Gatekeeper Official Lab Verification & Co-Signing",
    schematicFigure: "FIG 17.1",
    schematicTransport: "HF README Proof → Signed kind:2003 → Tier-1 Precedence",
    diagramCaption:
      "Declaring your lab npub in upstream README.md promotes your signed kind:2003 event to #1 Official Lab precedence, routes Publisher Zaps directly to your Lightning address, and turns NostrFace Indexer into a verified co-signer.",
    highlights: [
      "Zero KYC, zero API approval — append ?npub=npub1… to your NostrFace README badge",
      "Strict 3-tier precedence: Official Lab > Viewer WoT > Community (never hijacked by timestamps)",
      "Direct peer-to-peer NIP-57 Lightning Zaps + NKIP-0002 Monero Xaps + live seeder README badge",
      "Shared Packing Standard v1.1 infohashes become multi-party reproducible-build co-signatures",
    ],
    steps: [
      {
        shortLabel: "01 Embed Badge",
        title: "Embed your NostrFace README badge with ?npub= (or frontmatter)",
        body: "Generate a dedicated Nostr release-signing keypair for your lab (or use an existing NIP-07 key). The cleanest way to claim your repo is to embed our live seeder-count badge in your Hugging Face `README.md` with `?npub=npub1…` attached — one line gives your users a live P2P mirror badge AND cryptographically proves repo ownership with zero central approval:",
        tabs: [
          {
            id: "badge",
            label: "README Badge + Claim (Recommended)",
            description: "One line adds the live seeder badge AND declares your lab's signing npub:",
            commands: [
              {
                label: "README.md BADGE WITH ?npub=",
                cmd: "[![Archived on NostrFace](https://nostrface.co/badge/models/your-org/Your-Model.svg?npub=npub1<your_lab_npub>)](https://nostrface.co/your-org/Your-Model)",
                note: "Works in Markdown or HTML <img>. Also supports datasets via /badge/datasets/...",
              },
            ],
          },
          {
            id: "frontmatter",
            label: "YAML Frontmatter",
            description: "Prefer metadata-only? Add one line inside your README.md frontmatter block:",
            commands: [
              {
                label: "README.md YAML FRONTMATTER",
                cmd: "---\nlicense: apache-2.0\nnostr: npub1<your_lab_npub>\n---",
                note: "Supports a single npub or a YAML list under nostr_npubs: for multiple release keys.",
              },
            ],
          },
          {
            id: "comment",
            label: "Invisible HTML Comment",
            description: "Keeps your rendered Hugging Face model card completely unchanged:",
            commands: [
              {
                label: "INVISIBLE MARKDOWN COMMENT",
                cmd: "<!-- nostr: npub1<your_lab_npub> -->",
              },
            ],
          },
        ],
      },
      {
        shortLabel: "02 Sign Release",
        title: "Sign & publish your canonical BEP-52 kind:2003 event",
        body: "Run `nf publish` on your release directory (or sign in browser via `/publish`). NostrFace defaults to **Canonical Packing Standard v1.1**, so if our indexer already archived your repo, your signed event produces the **exact same BitTorrent v1+v2 infohash** — uniting the entire P2P swarm while promoting your lab key to primary ownership:",
        commands: [
          {
            label: "SIGN & PUBLISH VIA CLI",
            cmd: "nf publish ./weights --model-id your-org/Your-Model --nsec $LAB_NSEC",
            note: "Computes SHA-256 + BEP-52 hybrid v1+v2 infohashes and broadcasts signed kind:2003 to Nostr relays.",
          },
          {
            label: "OPTIONAL: SET LAB LIGHTNING ZAPS + MONERO XAPS (NKIP-0002)",
            cmd: "nf profile --name \"Your Lab\" --lud16 releases@your-lab.ai --xmr 89BX1B9o... --nsec $LAB_NSEC",
            note: "Publishes NIP-57 lud16 + NKIP-0002 (nkips.org) kind:10133 Monero subaddress so Zaps & Xaps route 100% peer-to-peer to your lab.",
          },
        ],
        callout: {
          tone: "ok",
          title: "Automatic Handoff & Co-Signatures",
          body: "The instant your signed kind:2003 event lands, NostrFace promotes your key to Tier-1 OFFICIAL LAB (#1 precedence over indexers and strangers) and displays NostrFace Indexer as a verified co-signer on the exact same infohash.",
        },
      },
      {
        shortLabel: "03 Embed Badge",
        title: "Add the live seeder-count badge to your README.md",
        body: "Let researchers pull your weights over BitTorrent + WebSeed even when centralized hubs throttle or go down by adding your live edge-cached SVG shield (automatically updated with live P2P seeder counts):",
        commands: [
          {
            label: "LIVE README.MD BADGE",
            cmd: "[![Archived on NostrFace](https://nostrface.co/badge/models/your-org/Your-Model.svg)](https://nostrface.co/your-org/Your-Model)",
          },
        ],
      },
    ],
    cta: { label: "Open Browser Publisher", to: "/publish" },
  },
  {
    docCode: "DOC-18",
    slug: "beginners",
    shortTitle: "Beginner Desktop Guide (No CLI)",
    category: "fundamentals",
    badge: "START HERE",
    readTime: "4 min",
    title: "Run Private AI Offline on Your Laptop — Zero Terminal Guide",
    summary:
      "Plain-English guide for normal people: pick a small Starter Pack .gguf file, download it right in your browser (or qBittorrent), and chat 100% offline with open-source desktop apps on Windows, macOS, or Linux — no terminal, no Nostr knowledge, and no accounts required.",
    oneLiner: "Download one .gguf file → Open in KoboldCpp, Jan, or GPT4All → Chat 100% offline",
    schematicTitle: "Zero-Terminal Offline AI Flow (Windows · macOS · Linux)",
    schematicFigure: "FIG 18.1 // ZERO_TERMINAL_OFFLINE_CHAT",
    schematicTransport: "Browser or qBittorrent → Single .gguf → KoboldCpp / Jan / GPT4All",
    diagramCaption:
      "You don't need a terminal, curl, or Nostr account to run open-weight AI. Download one small .gguf file and open it in any open-source offline desktop app.",
    highlights: [
      "Zero terminal, zero curl, zero Nostr jargon required",
      "6 real Starter Pack .gguf models matched to 4 GB / 8 GB / 16 GB laptops",
      "100% open-source, offline apps for Windows, macOS, and Linux (KoboldCpp, Jan, GPT4All)",
      "Plain-English guide to opening Terminal if you ever want the optional 1-line browser chat",
    ],
    featured: true,
    steps: [
      {
        shortLabel: "01 Pick Format",
        title: "Rule #1: Always look for a single .gguf file (not .safetensors)",
        body: "Most beginners get stuck because they download a raw developer folder (`.safetensors` — dozens of giant files meant for data-center servers). For a normal Windows, Mac, or Linux laptop, **only look for `.gguf` files**. A `.gguf` file packs an entire AI brain into **one single file** you can open in a desktop app. Simple memory rule of thumb: **pick a file whose size in GB is smaller than half your computer's RAM** (e.g., a `2–4 GB` file runs smoothly on an `8 GB` laptop; `4–8 GB` on a `16 GB` laptop). If a page lists multiple `.gguf` sizes, grab **just one** ending in `Q4_K_M.gguf` or `Q4_K_XL.gguf`.",
        callout: {
          tone: "ok",
          title: "Not sure what to pick? Start with Qwen3 1.7B (1.8 GB) or Gemma 4 E4B (4.2 GB)",
          body: "Both are listed in the Starter Pack cards above. Clicking 'Open Files & Download' takes you straight to the exact file list so you don't have to guess.",
        },
      },
      {
        shortLabel: "02 Download File",
        title: "Download that ONE .gguf file (no terminal needed)",
        body: "You have two easy point-and-click ways to download your model file from any NostrFace model page:",
        tabs: [
          {
            id: "browser",
            label: "Option A: Direct in Your Web Browser (Easiest)",
            description:
              "Works in Chrome, Firefox, Edge, Brave, or Safari with zero extra software — best for 0.6 GB to 5 GB starter models:",
            commands: [
              {
                label: "3 CLICKS IN YOUR BROWSER",
                cmd: "1. Click any Starter Pack card above → opens the model's Files tab\n2. Find the single .gguf file (e.g. Qwen3-1.7B-Q8_0.gguf)\n3. Click the Download button on the right side of that row",
              },
            ],
          },
          {
            id: "torrent",
            label: "Option B: qBittorrent / Transmission (Resumable P2P)",
            description:
              "Best for larger files or slow internet — if your Wi-Fi drops, it resumes cleanly right where it left off:",
            commands: [
              {
                label: "ZERO-TERMINAL BIT-TORRENT",
                cmd: "1. Install qBittorrent (free, open-source, Win/Mac/Linux)\n2. On the NostrFace model page, click BitTorrent → Magnet Link\n3. When qBittorrent pops up, UNCHECK everything except the ONE .gguf file you want, then click OK",
              },
            ],
          },
        ],
      },
      {
        shortLabel: "03 Open & Chat",
        title: "Open your .gguf file and chat 100% offline",
        body: "Once your `.gguf` file finishes downloading into your `Downloads` folder, you can literally unplug your internet cable or turn off Wi-Fi. Open it in any of our open-source desktop apps:",
        tabs: [
          {
            id: "koboldcpp",
            label: "KoboldCpp (Fastest — Zero Install)",
            description: "Works identically on Windows, macOS, and Linux from a single downloaded file:",
            commands: [
              {
                label: "3-CLICK OFFLINE CHAT",
                cmd: "1. Download koboldcpp (Windows .exe, macOS, or Linux) from GitHub Releases\n2. Double-click it → click 'Browse' next to Model → select your .gguf file\n3. Click 'Launch' → your browser automatically opens a private offline chat!",
              },
            ],
          },
          {
            id: "jan",
            label: "Jan (ChatGPT-Style Desktop App)",
            description: "Full offline desktop app with saved chat history, threads, and zero accounts:",
            commands: [
              {
                label: "IMPORT INTO JAN",
                cmd: "1. Install Jan (jan.ai) for Windows, macOS, or Linux\n2. Open Jan → go to Settings → Local Models (or Llama.cpp Engine) → Import Model\n3. Select your downloaded .gguf file → click New Chat and start talking offline",
              },
            ],
          },
          {
            id: "gpt4all",
            label: "GPT4All (Chat + Your Own PDFs)",
            description: "Beginner-friendly open-source desktop GUI with offline document search:",
            commands: [
              {
                label: "LOAD IN GPT4ALL",
                cmd: "1. Install GPT4All for Windows, macOS, or Linux\n2. Copy your .gguf file into GPT4All's Models folder (shown in Settings → Application)\n3. Restart GPT4All, pick your model from the top dropdown, and chat offline",
              },
            ],
          },
        ],
      },
      {
        shortLabel: "04 Optional 1-Line",
        title: "Optional: Our 1-Line Browser Chat Shortcut (plus how to open Terminal)",
        body: "Prefer an all-in-one shortcut that downloads, checks file integrity automatically, and opens a clean browser chat at **`http://localhost:8080`**? You can run our open-source `nf` tool in a terminal window. **Never opened a terminal before? Here is how:**\n- **Windows:** Press the `Win` key, type `PowerShell`, and click **Windows PowerShell**.\n- **macOS:** Press `Cmd + Space`, type `Terminal`, and press `Enter`.\n- **Linux:** Press `Ctrl + Alt + T`.",
        commands: [
          {
            label: "STEP 1A — INSTALL NF ON WINDOWS (POWERSHELL)",
            cmd: "irm https://nostrface.co/install.ps1 | iex",
          },
          {
            label: "STEP 1B — INSTALL NF ON MACOS / LINUX",
            cmd: "curl -fsSL https://nostrface.co/install.sh | sh",
          },
          {
            label: "STEP 2 — DOWNLOAD, VERIFY & START LOCAL CHAT SERVER",
            cmd: "nf run Qwen/Qwen3-1.7B-GGUF --port 8080",
            note: "When it says listening on 127.0.0.1:8080, open http://localhost:8080 in Chrome, Firefox, Edge, or Safari and start chatting offline!",
          },
          {
            label: "OR LAUNCH THE BUILT-IN LOCAL WEB DASHBOARD (NF-RS / NF-GO V0.4.0+)",
            cmd: "nf ui --port 8765",
            note: "Opens a zero-CDN browser dashboard at 127.0.0.1:8765/ui to browse the catalog, search & 1-click Pull & Archive any Hugging Face model (even if not archived yet), run GGUF models, and manage relays locally.",
          },
        ],
        callout: {
          tone: "info",
          title: "What does http://localhost:8080 mean?",
          body: "'localhost' is your own computer — nothing leaves your laptop. Opening http://localhost:8080 in your normal web browser gives you a private ChatGPT-style window powered 100% by the model on your hard drive.",
        },
      },
    ],
    cta: { label: "Browse All Starter .gguf Models", to: "/discover?format=gguf" },
  },
];

export function findGuide(slug: string | undefined): GuideItem | null {
  if (!slug) return null;
  const norm = slug.trim().toLowerCase();
  if (norm === "tor-opsec") {
    return GUIDES.find((g) => g.slug === "relay-mirror") ?? null;
  }
  return GUIDES.find((g) => g.slug === norm) ?? null;
}
