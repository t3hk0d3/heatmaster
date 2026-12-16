import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const page = (name: string): string => fileURLToPath(new URL(name, import.meta.url));

export default defineConfig({
  base: "./",
  build: {
    // The Lit panel, and today's page kept as the classic page until plan 5d.
    rolldownOptions: { input: { index: page("index.html"), classic: page("classic.html") } },
  },
  server: {
    proxy: { "/api": { target: "http://127.0.0.1:3000", ws: true } },
  },
});
