import { act, render } from "@testing-library/react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { PdfViewer, type ViewerHandle } from "../src/pdf/PdfViewer";

// The viewer's scrolling, with the browser's part of it stood in for: jsdom
// has no layout, so the pane's size is fixed here, and the scroll position is
// held within the content, as a browser does as soon as the content changes.
const WIDTH = 800;
const HEIGHT = 750;

describe("the viewer's place", () => {
  const scrolled = new WeakMap<Element, number>();
  const isPane = (el: Element) => el.classList.contains("viewer-scroll");
  const restore: (() => void)[] = [];
  const define = (name: string, descriptor: PropertyDescriptor) => {
    const had = Object.getOwnPropertyDescriptor(HTMLElement.prototype, name);
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, ...descriptor });
    restore.push(() => (had ? Object.defineProperty(HTMLElement.prototype, name, had) : delete (HTMLElement.prototype as never)[name]));
  };

  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class {
      constructor(private run: () => void) {}
      observe() { this.run(); }
      disconnect() {}
      unobserve() {}
    });
    define("clientWidth", { get(this: Element) { return isPane(this) ? WIDTH : 0; } });
    define("clientHeight", { get(this: Element) { return isPane(this) ? HEIGHT : 0; } });
    define("scrollTop", {
      get(this: HTMLElement) {
        const content = this.querySelector<HTMLElement>(".viewer-pages");
        const most = Math.max(0, (content ? parseFloat(content.style.height) : 0) - HEIGHT);
        const top = Math.min(scrolled.get(this) ?? 0, most);
        scrolled.set(this, top);
        return top;
      },
      set(this: Element, top: number) { scrolled.set(this, Math.max(0, top)); },
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    while (restore.length) restore.pop()!();
  });

  it("stays on the page when a much smaller layout makes the content shorter", async () => {
    const page = {
      getViewport: ({ scale }: { scale: number }) => ({ width: 440 * scale, height: 666 * scale, scale }),
      getTextContent: () => new Promise(() => {}),
      getAnnotations: () => Promise.resolve([]),
      render: () => ({ promise: new Promise(() => {}), cancel() {} }),
      cleanup() {},
    };
    const doc = { numPages: 38, getPage: () => Promise.resolve(page) } as unknown as PDFDocumentProxy;
    const seen = vi.fn();
    const handle: { current: ViewerHandle | null } = { current: null };
    const viewer = (zoom: number) => (
      <PdfViewer doc={doc} name="x.pdf" zoom={{ mode: "custom", zoom }} handleRef={handle}
        initialAnchor={{ page: 30, fraction: 0.2 }} onViewChange={seen} onZoomStep={() => {}} onZoomTo={() => {}} />
    );
    const { rerender } = render(viewer(1.25));
    await act(async () => {});
    expect(seen.mock.lastCall![0].page).toBe(30);

    await act(async () => rerender(viewer(0.31)));
    // Three small pages are in view, around the one that was there.
    expect(Math.abs(seen.mock.lastCall![0].page - 30)).toBeLessThanOrEqual(1);
    await act(async () => rerender(viewer(1.25)));
    expect(seen.mock.lastCall![0].page).toBe(30);
  });
});
