import workerCode from "pdfjs-dist/build/pdf.worker.min.mjs?raw";
import jbig2 from "pdfjs-dist/wasm/jbig2.wasm?url";
import openjpeg from "pdfjs-dist/wasm/openjpeg.wasm?url";
import qcms from "pdfjs-dist/wasm/qcms_bg.wasm?url";
import { configurePdfJs } from "../../src/pdf/loader";
import { dataUrlBytes } from "./dataUrl";

let configured = false;
let workerUrl: string | null = null;

/**
 * pdf.js's worker comes inside main.js (a plugin installs only main.js,
 * manifest.json and styles.css) and runs from a blob URL. Its wasm decoders
 * (JBIG2 scans, JPEG 2000 images, ICC colours) come inside too, as data URLs
 * (a library build inlines every asset): their code is part of the worker, so
 * they must be this pdf.js's own. CMaps, standard fonts and ICC profiles
 * don't depend on pdf.js's version and come from Obsidian's built-in PDF
 * viewer.
 */
export function setUpPdfJs() {
  if (configured) return;
  configured = true;
  workerUrl = URL.createObjectURL(new Blob([workerCode], { type: "text/javascript" }));
  configurePdfJs({
    workerSrc: workerUrl,
    assetBase: new URL("lib/pdfjs/", window.location.href).toString(),
    files: new Map([
      ["jbig2.wasm", lazyBytes(jbig2)],
      ["openjpeg.wasm", lazyBytes(openjpeg)],
      ["qcms_bg.wasm", lazyBytes(qcms)],
    ]),
  });
}

export function tearDownPdfJs() {
  if (workerUrl) URL.revokeObjectURL(workerUrl);
  workerUrl = null;
  configured = false;
}

/** A data URL's bytes, decoded once when first asked for (a copy each time: pdf.js may transfer it). */
function lazyBytes(url: string): () => Promise<Uint8Array> {
  let bytes: Uint8Array | null = null;
  return async () => {
    bytes ??= dataUrlBytes(url);
    return bytes.slice();
  };
}
