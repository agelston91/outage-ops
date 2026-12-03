// Builds the review desk's page (web/) into dist/, which the desk's server serves on 127.0.0.1.
import { defineConfig } from "vite";

export default defineConfig({
  root: "web",
  base: "/",
  build: { outDir: "../dist", emptyOutDir: true, sourcemap: false },
  oxc: { jsx: { runtime: "automatic" } },
});
