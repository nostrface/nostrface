import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
// @ts-expect-error plain ESM SSR module shared with Worker & Tor prerender
import { PINNED_MAINNET_GENESIS_LINEAGE } from "./ssr-html.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOCAL_LINEAGE_PATH = path.resolve(__dirname, "../../data/oap-bitcoin/lineage-state.json");

function loadActiveLineageJson(): string {
  if (existsSync(LOCAL_LINEAGE_PATH)) {
    try {
      const parsed = JSON.parse(readFileSync(LOCAL_LINEAGE_PATH, "utf8"));
      if (
        parsed &&
        typeof parsed === "object" &&
        typeof parsed.genesisTxid === "string" &&
        /^[0-9a-f]{64}$/i.test(parsed.genesisTxid.trim())
      ) {
        return JSON.stringify(parsed, null, 2);
      }
    } catch {
      /* fall through to pinned mainnet Genesis */
    }
  }
  return JSON.stringify(PINNED_MAINNET_GENESIS_LINEAGE, null, 2);
}

export default defineConfig(({ command }) => ({
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules")) {
            if (id.includes("/three/")) return "three-vendor";
            if (id.includes("/nostr-tools/") || id.includes("/@noble/") || id.includes("/nostr-social-graph/")) {
              return "nostr-vendor";
            }
            if (id.includes("/react/") || id.includes("/react-dom/") || id.includes("/react-router")) {
              return "react-vendor";
            }
            if (id.includes("/lucide-react/")) return "icons-vendor";
          }
          if (id.includes("/src/lib/i18n/slices/guide")) return "i18n-guides";
          if (id.includes("/src/lib/i18n/slices/account") || id.includes("/src/lib/i18n/slices/detail") || id.includes("/src/lib/i18n/slices/catalog")) {
            return "i18n-pages";
          }
          return undefined;
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    cors: false,
    fs: {
      strict: true,
      deny: [".env", ".env.*", "*.{crt,pem,key}", ".dev.vars", "data/**"],
    },
    proxy: {
      "/api/archive": {
        target: ["http:", "//", "127.0.0.1:7778"].join(""),
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/api\/archive/, "/archive"),
      },
    },
  },
  preview: {
    host: "127.0.0.1",
    cors: false,
  },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "sanitize-profile-data",
      enforce: "pre",
      load(id) {
        if (!id.endsWith("/data/profileData.json?url")) return;
        // Imported profile fields are untrusted. Redact private keys before
        // Vite hashes the asset or serves it to the browser.
        const filePath = id.split("?")[0];
        this.addWatchFile(filePath);
        const source = JSON.stringify(JSON.parse(readFileSync(filePath, "utf8"), (_, value) =>
          typeof value === "string" ? value.replace(/nsec1[a-z0-9]{58}/gi, "") : value,
        ));
        if (command === "serve") {
          return 'export default "data:application/json;base64,' + Buffer.from(source).toString("base64") + '"';
        }
        const ref = this.emitFile({ type: "asset", name: "profileData.json", source });
        return `export default import.meta.ROLLUP_FILE_URL_${ref}`;
      },
    },
    {
      name: "oap-lineage-endpoint",
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (req.method === "GET" && (req.url ?? "").split("?")[0] === "/api/oap-lineage.json") {
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.setHeader("Cache-Control", "no-store");
            res.end(loadActiveLineageJson());
            return;
          }
          next();
        });
      },
      configurePreviewServer(server) {
        server.middlewares.use((req, res, next) => {
          if (req.method === "GET" && (req.url ?? "").split("?")[0] === "/api/oap-lineage.json") {
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.setHeader("Cache-Control", "no-store");
            res.end(loadActiveLineageJson());
            return;
          }
          next();
        });
      },
      generateBundle() {
        this.emitFile({
          type: "asset",
          fileName: "api/oap-lineage.json",
          source: loadActiveLineageJson() + "\n",
        });
      },
    },
  ],
}));
