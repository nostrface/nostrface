# NostrFace Zero-Backend Static & Tor v3 Mirror Kit

Host a read-only, zero-JS-compatible NostrFace mirror on **Tor v3 `.onion`**, **IPFS**, **GitHub Pages**, or **Cloudflare Pages** with zero database or backend server.

## 1. Build the static bundle

From the repository root:

```bash
pnpm --filter @nostrface/web build
node scripts/build-static-mirror.mjs \
  --out ./deploy/tor-mirror/site \
  --stats /path/to/stats.json   # or --relay-http <your-relay-http-url>
```

## 2. Launch the Tor v3 hidden service

```bash
cd deploy/tor-mirror
docker compose up -d
docker compose exec tor cat /var/lib/tor/hidden_service/hostname
```

## 3. Host on IPFS / GitHub Pages / Cloudflare Pages

Upload `./deploy/tor-mirror/site` directly:
- **IPFS**: `ipfs add -r ./deploy/tor-mirror/site`
- **Cloudflare Pages / GitHub Pages**: publish `./deploy/tor-mirror/site` as the static root (includes `404.html` SPA fallback and `/api/stats.json`).
