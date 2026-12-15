import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { loadPdf } from "../../src/pdf/loader";
import { PdfViewer, type ViewState, type ViewerHandle, type ZoomSpec } from "../../src/pdf/PdfViewer";
import { ZOOM_STEPS, nextZoom, type Anchor } from "../../src/pdf/layout";
import { Icon } from "./Icon";

/** Where a reader is, to open there again. */
export interface ReaderPlace {
  anchor: Anchor;
  zoom: ZoomSpec;
}

export interface ReaderHandle {
  /** 0-based; waits for the document if it isn't shown yet. */
  goToPage(page: number): void;
  zoomIn(): void;
  zoomOut(): void;
  zoomReset(): void;
  fitWidth(): void;
  fitPage(): void;
  focus(): void;
  /** Puts the cursor in the toolbar's page number (Go to page). */
  focusPageInput(): void;
}

interface Props {
  /** The PDF's bytes (pdf.js takes them over: pass a copy that isn't used elsewhere). */
  bytes: Uint8Array;
  name: string;
  /** A tab of its own, or an embed in a note (no toolbar or side panels; doesn't take focus). */
  mode: "full" | "embed";
  initial?: { anchor?: Anchor | null; zoom?: ZoomSpec };
  onPlace?: (place: ReaderPlace) => void;
  /** The embed's Open button: open this PDF in a tab at this page. */
  onOpen?: (page: number) => void;
  handleRef?: Ref<ReaderHandle>;
}

const FIT_WIDTH: ZoomSpec = { mode: "fit-width", zoom: 1 };

export function Reader({ bytes, name, mode, initial, onPlace, onOpen, handleRef }: Props) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoomSpec] = useState<ZoomSpec>(initial?.zoom ?? FIT_WIDTH);
  const [view, setView] = useState<ViewState | null>(null);
  const viewer = useRef<ViewerHandle>(null);
  const pageInput = useRef<HTMLInputElement>(null);
  const applied = useRef(1);
  const pending = useRef<number | null>(null);
  const ready = useRef(false);

  useEffect(() => {
    let current: PDFDocumentProxy | null = null;
    let cancelled = false;
    setDoc(null);
    setError(null);
    ready.current = false;
    loadPdf(bytes).then(
      (pdf) => {
        if (cancelled) void pdf.loadingTask.destroy();
        else {
          current = pdf;
          setDoc(pdf);
        }
      },
      (e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      },
    );
    return () => {
      cancelled = true;
      if (current) void current.loadingTask.destroy();
    };
  }, [bytes]);

  const setZoom = useCallback((next: (applied: number) => ZoomSpec) => setZoomSpec(() => next(applied.current)), []);

  const place = useRef(onPlace);
  place.current = onPlace;
  const zoomNow = useRef(zoom);
  zoomNow.current = zoom;
  const onViewChange = useCallback((v: ViewState) => {
    applied.current = v.zoom;
    setView(v);
    if (!ready.current) {
      ready.current = true;
      if (pending.current !== null) {
        viewer.current?.goToPage(pending.current);
        pending.current = null;
        return;
      }
    }
    place.current?.({ anchor: v.anchor, zoom: zoomNow.current });
  }, []);

  useImperativeHandle(
    handleRef,
    () => ({
      goToPage(page: number) {
        if (ready.current && viewer.current) viewer.current.goToPage(page);
        else pending.current = page;
      },
      zoomIn: () => setZoom((z) => ({ mode: "custom", zoom: nextZoom(z, 1) })),
      zoomOut: () => setZoom((z) => ({ mode: "custom", zoom: nextZoom(z, -1) })),
      zoomReset: () => setZoom(() => ({ mode: "custom", zoom: 1 })),
      fitWidth: () => setZoom((z) => ({ mode: "fit-width", zoom: z })),
      fitPage: () => setZoom((z) => ({ mode: "fit-page", zoom: z })),
      focus: () => viewer.current?.focus(),
      focusPageInput: () => pageInput.current?.select(),
    }),
    [setZoom],
  );

  const pages = doc?.numPages ?? 0;
  const page = view?.page ?? 0;

  return (
    <div className={`tourmaline-reader tourmaline-${mode}-reader`}>
      {mode === "full" ? (
        <Toolbar
          inputRef={pageInput}
          page={page}
          pages={pages}
          zoom={zoom}
          applied={view?.zoom ?? 1}
          onPage={(p) => {
            viewer.current?.goToPage(p);
            viewer.current?.focus();
          }}
          onZoom={setZoom}
        />
      ) : (
        <div className="tourmaline-embed-bar">
          <span className="tourmaline-page-count">{pages ? `${page + 1} / ${pages}` : ""}</span>
          {onOpen && (
            <button
              type="button"
              className="clickable-icon"
              aria-label="Open in a tab"
              onClick={() => onOpen(page)}
            >
              <Icon name="maximize-2" />
            </button>
          )}
        </div>
      )}
      {error && (
        <p className="viewer-error" role="alert">
          This PDF could not be opened: {error}
        </p>
      )}
      {doc && (
        <PdfViewer
          doc={doc}
          name={name}
          zoom={zoom}
          initialAnchor={pending.current !== null ? { page: pending.current, fraction: 0 } : initial?.anchor}
          onViewChange={onViewChange}
          onZoomStep={(d) => setZoom((z) => ({ mode: "custom", zoom: nextZoom(z, d) }))}
          onZoomTo={(z) => setZoom(() => ({ mode: "custom", zoom: z }))}
          handleRef={viewer}
          autoFocus={mode === "full"}
        />
      )}
    </div>
  );
}

function Toolbar({
  inputRef,
  page,
  pages,
  zoom,
  applied,
  onPage,
  onZoom,
}: {
  inputRef: Ref<HTMLInputElement>;
  page: number;
  pages: number;
  zoom: ZoomSpec;
  applied: number;
  onPage: (page: number) => void;
  onZoom: (next: (applied: number) => ZoomSpec) => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const go = () => {
    const n = Number(typed);
    setTyped(null);
    if (Number.isInteger(n) && n >= 1 && n <= pages) onPage(n - 1);
  };
  const zoomValue = zoom.mode === "custom" ? String(zoom.zoom) : zoom.mode;
  const steps = ZOOM_STEPS.includes(zoom.zoom) || zoom.mode !== "custom" ? ZOOM_STEPS : [...ZOOM_STEPS, zoom.zoom].sort((a, b) => a - b);
  return (
    <div className="tourmaline-toolbar" role="toolbar" aria-label="PDF">
      <input
        ref={inputRef}
        className="tourmaline-page-input"
        type="text"
        inputMode="numeric"
        aria-label="Page"
        value={typed ?? (pages ? String(page + 1) : "")}
        onChange={(e) => setTyped(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") go();
          if (e.key === "Escape") setTyped(null);
        }}
        onBlur={() => setTyped(null)}
      />
      <span className="tourmaline-page-count">/ {pages || "…"}</span>
      <span className="tourmaline-toolbar-gap" />
      <button
        type="button"
        className="clickable-icon"
        aria-label="Zoom out"
        onClick={() => onZoom((z) => ({ mode: "custom", zoom: nextZoom(z, -1) }))}
      >
        <Icon name="zoom-out" />
      </button>
      <select
        className="dropdown tourmaline-zoom"
        aria-label="Zoom"
        value={zoomValue}
        onChange={(e) => {
          const v = e.target.value;
          onZoom((z) =>
            v === "fit-width" || v === "fit-page" ? { mode: v, zoom: z } : { mode: "custom", zoom: Number(v) },
          );
        }}
      >
        <option value="fit-width">Fit width{zoom.mode === "fit-width" ? ` (${Math.round(applied * 100)}%)` : ""}</option>
        <option value="fit-page">Fit page{zoom.mode === "fit-page" ? ` (${Math.round(applied * 100)}%)` : ""}</option>
        {steps.map((s) => (
          <option key={s} value={String(s)}>
            {Math.round(s * 100)}%
          </option>
        ))}
      </select>
      <button
        type="button"
        className="clickable-icon"
        aria-label="Zoom in"
        onClick={() => onZoom((z) => ({ mode: "custom", zoom: nextZoom(z, 1) }))}
      >
        <Icon name="zoom-in" />
      </button>
    </div>
  );
}
