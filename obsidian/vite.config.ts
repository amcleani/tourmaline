import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, normalizePath, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { licenseComment } from "./release.ts";
import { scopeCss } from "./scopeCss.ts";

/**
 * The Obsidian plugin: one CommonJS main.js (React, pdf.js and its worker
 * inside) and styles.css. `npm run build:obsidian` writes them to
 * obsidian/dist/, or to TOURMALINE_PLUGIN_DIR (the test vault's
 * .obsidian/plugins/tourmaline/) with manifest.json beside them.
 */
const outDir = process.env.TOURMALINE_PLUGIN_DIR ?? resolve(import.meta.dirname, "dist");
const root = resolve(import.meta.dirname, "..");

/**
 * The plugin's own versions of shared modules (same exports), by the file
 * they replace: notes rendered by Obsidian, its note editor (the shared one
 * inside), and formulas drawn by Obsidian's MathJax. A replacement may
 * import the module it replaces. Paths are in Vite's form (forward
 * slashes): another spelling of the same file would be a second copy of
 * the module, with its own state.
 */
const SWAPS = new Map(
  [
    ["src/notes/NoteView.tsx", "obsidian/src/notes/NoteView.tsx"],
    ["src/notes/NoteEditor.tsx", "obsidian/src/notes/NoteEditor.tsx"],
    ["src/math/engine.ts", "obsidian/src/math/engine.ts"],
  ].map(([from, to]) => [normalizePath(resolve(root, from)), normalizePath(resolve(root, to))]),
);
const norm = (path: string) => normalizePath(resolve(path.split("?")[0]));

function swapModules(): Plugin {
  return {
    name: "tourmaline-swap-modules",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (!importer) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      const to = resolved && SWAPS.get(norm(resolved.id));
      if (!to || norm(importer) === to) return null;
      return to;
    },
  };
}

const LICENSES = "licenses.md";

/**
 * Puts the licences Vite collects from the bundled packages (`build.license`)
 * at the end of main.js, with those of pdf.js's decoders, which are inlined
 * as data and so not among the modules Vite looks at.
 */
function licensesInMain(): Plugin {
  return {
    name: "tourmaline-licenses",
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        const collected = bundle[LICENSES];
        const main = bundle["main.js"];
        if (collected?.type !== "asset" || main?.type !== "chunk") throw new Error("The licences of the bundled packages are missing.");
        delete bundle[LICENSES];
        const wasm = resolve(root, "node_modules/pdfjs-dist/wasm");
        const decoders = readdirSync(wasm)
          .filter((name) => name.startsWith("LICENSE"))
          .map((name) => `## pdfjs-dist, wasm/${name}\n\n${readFileSync(resolve(wasm, name), "utf8").trim()}\n`);
        main.code += licenseComment([String(collected.source), ...decoders].join("\n"));
      },
    },
  };
}

/**
 * Obsidian provides these to plugins (one copy shared with its editor);
 * everything else is bundled, @codemirror/lang-markdown and @lezer/markdown
 * included.
 */
const PROVIDED = [
  "obsidian",
  "electron",
  "@codemirror/autocomplete",
  "@codemirror/collab",
  "@codemirror/commands",
  "@codemirror/language",
  "@codemirror/lint",
  "@codemirror/search",
  "@codemirror/state",
  "@codemirror/view",
  "@lezer/common",
  "@lezer/highlight",
  "@lezer/lr",
];

export default defineConfig(({ mode }) => ({
  publicDir: false,
  plugins: [
    react(),
    swapModules(),
    // A development build isn't given to anyone, and its source map must stay last.
    mode !== "development" && licensesInMain(),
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
    license: mode !== "development" && { fileName: LICENSES },
    cssCodeSplit: false,
    lib: {
      entry: resolve(import.meta.dirname, "src/main.ts"),
      formats: ["cjs"],
      fileName: () => "main.js",
      cssFileName: "styles",
    },
    rollupOptions: {
      external: PROVIDED,
      // One file: Obsidian installs only main.js (the desktop-only imports of src/platform stay inside, never run).
      output: { exports: "default", codeSplitting: false },
    },
    chunkSizeWarningLimit: 4000,
  },
}));

