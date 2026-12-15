import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { App } from "./App";
import { configurePdfJs } from "./pdf/loader";
import { preventPageZoom } from "./platform/pageZoom";
import { trapModalFocus } from "./ui/focusTrap";
import "./styles/pdfjs-text-layer.css";
import "./styles/app.css";

// pdf.js runtime data is copied into public/pdfjs by scripts/copy-runtime-assets.mjs.
configurePdfJs({ workerSrc: workerUrl, assetBase: new URL(`${import.meta.env.BASE_URL}pdfjs/`, window.location.href).toString() });
preventPageZoom();
trapModalFocus();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
