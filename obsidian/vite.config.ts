import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { scopeCss } from "./scopeCss.ts";

/**
 * The Obsidian plugin: one CommonJS main.js (React, pdf.js and its worker
 * inside) and styles.css. `npm run build:obsidian` writes them to
 * obsidian/dist/, or to TOURMALINE_PLUGIN_DIR (the test vault's
 * .obsidian/plugins/tourmaline/) with manifest.json beside them.
 */
const outDir = process.env.TOURMALINE_PLUGIN_DIR ?? resolve(import.meta.dirname, "dist");

export default defineConfig(({ mode }) => ({
  publicDir: false,
  plugins: [
    react(),
    {
      name: "tourmaline-manifest",
      generateBundle() {
        this.emitFile({ type: "asset", fileName: "manifest.json", source: readFileSync(resolve(import.meta.dirname, "manifest.json"), "utf8") });
      },
    },
  ],
  define: { "process.env.NODE_ENV": JSON.stringify(mode === "development" ? "development" : "production") },
  css: {
    postcss: { plugins: [scopeCss(".tourmaline", (file) => file.includes("/src/styles/"))] },
  },
  build: {
    target: "es2022",
    outDir,
    emptyOutDir: false,
    minify: mode !== "development",
    sourcemap: mode === "development" ? "inline" : false,
    cssCodeSplit: false,
    lib: {
      entry: resolve(import.meta.dirname, "src/main.ts"),
      formats: ["cjs"],
      fileName: () => "main.js",
      cssFileName: "styles",
    },
    rollupOptions: {
      // Provided by Obsidian at run time.
      external: ["obsidian", "electron", /^@codemirror\//, /^@lezer\//],
      output: { exports: "default" },
    },
    chunkSizeWarningLimit: 4000,
  },
}));

