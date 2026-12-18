import { GlobalWorkerOptions, getDocument, type PDFDocumentProxy } from "pdfjs-dist";

/**
 * Where pdf.js finds its worker and runtime data (cmaps, standard fonts, ICC
 * profiles, wasm decoders). The desktop app sets these in main.tsx (its data
 * is copied into public/pdfjs by scripts/copy-runtime-assets.mjs); the
 * Obsidian plugin points at Obsidian's own copy for the data that doesn't
 * depend on pdf.js's version, and brings its own wasm decoders (`files`).
 */
let assetBase: string | null = null;
/** Runtime files served from memory instead of `assetBase`, by file name. */
let builtIn: ReadonlyMap<string, () => Promise<Uint8Array>> | null = null;

export function configurePdfJs(options: {
  workerSrc: string;
  assetBase: string;
  files?: ReadonlyMap<string, () => Promise<Uint8Array>>;
}) {
  GlobalWorkerOptions.workerSrc = options.workerSrc;
  assetBase = options.assetBase.endsWith("/") ? options.assetBase : `${options.assetBase}/`;
  builtIn = options.files ?? null;
}

export { PDF_TO_CSS } from "./units";

type DataKind = "cMapUrl" | "standardFontDataUrl" | "wasmUrl";

/**
 * pdf.js's BinaryDataFactory: built-in files first, else fetched from the
 * URLs given (used, on the main thread, only when there are built-in files).
 */
class BuiltInDataFactory {
  private urls: Record<DataKind, string | null>;

  constructor(urls: { cMapUrl?: string | null; standardFontDataUrl?: string | null; wasmUrl?: string | null }) {
    this.urls = {
      cMapUrl: urls.cMapUrl ?? null,
      standardFontDataUrl: urls.standardFontDataUrl ?? null,
      wasmUrl: urls.wasmUrl ?? null,
    };
  }

  async fetch({ kind, filename }: { kind: DataKind; filename: string }): Promise<Uint8Array> {
    const own = kind === "wasmUrl" ? builtIn?.get(filename) : undefined;
    if (own) return own();
    const base = this.urls[kind];
    if (!base) throw new Error(`No ${kind} for ${filename}`);
    const response = await fetch(`${base}${filename}`);
    if (!response.ok) throw new Error(`Unable to load ${filename}: ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  }
}

/**
 * Opens a PDF. `ownerDocument`: the document its pages are drawn in. Fonts
 * are registered in this window's document, and a canvas in another one (an
 * Obsidian pop-out window) can't use them, so there pdf.js draws the glyphs
 * as shapes instead.
 */
export function loadPdf(bytes: Uint8Array, ownerDocument?: Document): Promise<PDFDocumentProxy> {
  const base = assetBase ?? new URL(`${import.meta.env.BASE_URL}pdfjs/`, window.location.href).toString();
  return getDocument({
    data: bytes,
    cMapUrl: `${base}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${base}standard_fonts/`,
    iccUrl: `${base}iccs/`,
    wasmUrl: `${base}wasm/`,
    ...(builtIn ? { BinaryDataFactory: BuiltInDataFactory, useWorkerFetch: false } : {}),
    ...(ownerDocument && ownerDocument !== globalThis.document ? { disableFontFace: true } : {}),
  }).promise;
}
