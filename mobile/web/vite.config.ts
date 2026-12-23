import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const outDir = resolve(__dirname, "../core/webui/dist");

function keepGitkeepPlugin() {
  return {
    name: "keep-gitkeep",
    closeBundle() {
      mkdirSync(outDir, { recursive: true });
      writeFileSync(resolve(outDir, ".gitkeep"), "");
    },
  };
}

export default defineConfig({
  plugins: [react(), keepGitkeepPlugin()],
  build: {
    outDir,
    emptyOutDir: true,
    target: "es2020",
  },
  server: {
    host: "127.0.0.1",
    port: 5174,
    proxy: {
      "/api": "http://127.0.0.1:18920",
      "/ws": {
        target: "ws://127.0.0.1:18920",
        ws: true,
      },
    },
  },
});
