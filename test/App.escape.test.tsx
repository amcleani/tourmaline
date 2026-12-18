import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useImperativeHandle } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { PdfViewer } from "../src/pdf/PdfViewer";

// What Escape closes in the desktop app, with a real PDF open (in a viewer
// whose pages are there at once) and the browser's stand-in for the library.

type ViewerProps = React.ComponentProps<typeof PdfViewer>;

/** The viewers drawn: the main pane's, and the second pane's. */
const drawn = vi.hoisted(() => ({ main: null as unknown, second: null as unknown }));
const pane = (which: "main" | "second") => drawn[which] as ViewerProps;

const pdfs = import.meta.glob<string>("./fixtures/*.pdf", { eager: true, query: "?inline", import: "default" });
vi.mock("../src/platform", async (original) => ({
  ...(await original<typeof import("../src/platform")>()),
  pickAndOpenPdf: async () => ({
    info: { fileId: "f", workId: "w", path: null, name: "Two columns.pdf", size: 1, lastOpened: 1 },
    bytes: new Uint8Array(),
  }),
}));
vi.mock("../src/pdf/loader", () => ({
  PDF_TO_CSS: 96 / 72,
  async loadPdf() {
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const url = pdfs["./fixtures/two-column.pdf"];
    return getDocument({ data: Uint8Array.from(atob(url.slice(url.indexOf(",") + 1)), (c) => c.charCodeAt(0)) }).promise as Promise<PDFDocumentProxy>;
  },
}));
vi.mock("../src/pdf/PdfViewer", () => ({
  PdfViewer(props: ViewerProps) {
    drawn[props.paneLabel ? "second" : "main"] = props;
    useImperativeHandle(
      props.handleRef,
      () =>
        ({
          scrollToEye: async () => {},
          pointAt: async () => ({ page: 0, x: 300, y: 10000 }),
          isInView: async () => true,
          focus: () => document.querySelector<HTMLElement>(".viewer-scroll")!.focus(),
          clearSelection() {},
        }) as never,
      [],
    );
    const { onViewChange } = props;
    useEffect(() => onViewChange({ page: 0, zoom: 1, anchor: { page: 0, fraction: 0 } }), []);
    return <div className="viewer-scroll" tabIndex={0} />;
  },
}));

import { App } from "../src/App";

/** Presses a key where focus is; whether the app took it. */
async function press(key: string, more: KeyboardEventInit = {}) {
  let free = true;
  await act(async () => void (free = fireEvent.keyDown(document.activeElement ?? document.body, { key, ...more })));
  return !free;
}

const link = { id: "l", rects: [], label: "Link to example.org", to: { kind: "url", url: "https://example.org/" } };
/** Rests the pointer on a link in a pane until its preview shows. */
async function hover(which: "main" | "second") {
  act(() => pane(which).onSpotHover!(0, link, new DOMRect()));
  await waitFor(() => expect(previews()).toBe(1));
  // (The commands hear of it after it is drawn.)
  await act(async () => {});
}
const previews = () => document.querySelectorAll(".reference-preview").length;
const lit = () => document.querySelector(".focus-bar [aria-live]")?.textContent ?? null;

describe("Escape in the desktop app", () => {
  it("closes a link preview, in either pane, and leaves focus mode", async () => {
    render(<App />);
    await press("o", { ctrlKey: true });
    await waitFor(() => expect(document.querySelector(".viewer-scroll")).toBeTruthy());
    // Nothing to close: the key keeps its usual meaning.
    expect(await press("Escape")).toBe(false);

    await hover("main");
    expect(await press("Escape")).toBe(true);
    expect(previews()).toBe(0);
    expect(await press("Escape")).toBe(false);

    await press("f");
    await waitFor(() => expect(lit()).toBeTruthy());
    const at = lit();
    // The Columns switch takes no text: the keys go on working from it, and a click on it gives them to the pages.
    const columns = screen.getByRole("checkbox", { name: "Columns" });
    columns.focus();
    expect(await press("s")).toBe(true);
    act(() => columns.click());
    expect(document.activeElement?.className).toBe("viewer-scroll");
    await waitFor(() => expect(lit()).toBeTruthy());
    expect(await press("ArrowDown")).toBe(true);
    await waitFor(() => expect(lit()).not.toBe(at));

    // First the preview, then focus mode.
    await hover("main");
    expect(await press("Escape")).toBe(true);
    expect(previews()).toBe(0);
    expect(lit()).not.toBeNull();
    expect(await press("Escape")).toBe(true);
    expect(lit()).toBeNull();
    expect(await press("Escape")).toBe(false);

    await press("s", { ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(drawn.second).toBeTruthy());
    await hover("second");
    expect(await press("Escape")).toBe(true);
    expect(previews()).toBe(0);
    expect(await press("Escape")).toBe(false);
  });
});
