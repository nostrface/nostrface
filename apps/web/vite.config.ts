import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig(({ command }) => ({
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
        const path = id.split("?")[0];
        this.addWatchFile(path);
        const source = JSON.stringify(JSON.parse(readFileSync(path, "utf8"), (_, value) =>
          typeof value === "string" ? value.replace(/nsec1[a-z0-9]{58}/gi, "") : value,
        ));
        if (command === "serve") {
          return 'export default "data:application/json;base64,' + Buffer.from(source).toString("base64") + '"';
        }
        const ref = this.emitFile({ type: "asset", name: "profileData.json", source });
        return `export default import.meta.ROLLUP_FILE_URL_${ref}`;
      },
    },
  ],
}));
