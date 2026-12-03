// Builds the review desk's page (web/) into dist/, which the desk's server serves on 127.0.0.1.
import { defineConfig } from "vite";

export default defineConfig({
  root: "web",
  base: "/",
  // MapLibre makes the bundle about 1.3 MB: fine for a page served from this computer.
  build: { outDir: "../dist", emptyOutDir: true, sourcemap: false, chunkSizeWarningLimit: 2000 },
  oxc: { jsx: { runtime: "automatic" } },
});
