import { useEffect } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { DEFAULT_FOCUS_SETTINGS, nextChoice, readFocusSettings, STEP_UNITS, type FocusSettings } from "../src/focus/settings";
import { useFocusMode } from "../src/focus/useFocusMode";
import type { PdfRect } from "../src/pdf/search";

/** A page's lines, one text item each, from y = 700 down. */
const items = (lines: string[]) =>
  lines.map((str, i) => ({ str, transform: [10, 0, 0, 10, 72, 700 - 14 * i], width: str.length * 5, height: 10, hasEOL: true }));

/** A PDF of these pages; `gate(page)` can hold a page's text back. */
function pdfOf(pages: string[][], gate: (page: number) => Promise<void> = async () => {}) {
  return {
    numPages: pages.length,
    getPage: async (n: number) => ({
      view: [0, 0, 612, 792],
      rotate: 0,
      getTextContent: async () => {
        await gate(n - 1);
        return { items: items(pages[n - 1]) };
      },
    }),
  } as unknown as PDFDocumentProxy;
}

/** A book whose sentences run on over every page. */
const book = (n: number, gate?: (page: number) => Promise<void>) =>
  pdfOf(
    Array.from({ length: n }, (_, p) => [`ends ${p} here. Second on ${p}.`, `Page ${p} goes on and`]),
    gate,
  );

/** Holds pages back until `open`, so that the steps are seen growing. */
function hold(held: (page: number) => boolean) {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { gate: (page: number) => (held(page) ? opened : Promise.resolve()), open: () => act(async () => open()) };
}

function open(initial: { pdf: PDFDocumentProxy; page: number; settings?: FocusSettings }) {
  const eye = { page: initial.page, x: 300, y: 720 };
  let inView = true;
  const scrolls: { page: number; rect: PdfRect }[] = [];
  const viewer = {
    current: {
      pointAt: async () => ({ ...eye }),
      isInView: async () => inView,
      scrollToEye: async (page: number, rect: PdfRect) => void scrolls.push({ page, rect }),
    },
  };
  const onError = vi.fn();
  const onStep = vi.fn();
  const base = { viewer: viewer as never, settings: DEFAULT_FOCUS_SETTINGS, detectColumns: true, onStep, onError };
  /** The step lit each time something was drawn. */
  const drawn: (string | null)[] = [];
  const hook = renderHook(
    (props: typeof initial) => {
      const mode = useFocusMode({ ...base, ...props });
      useEffect(() => void drawn.push(mode.step?.text ?? null));
      return mode;
    },
    { initialProps: initial },
  );
  return {
    ...hook,
    drawn,
    scrolls,
    onError,
    onStep,
    actions: () => hook.result.current.actions,
    done: () => waitFor(() => expect(hook.result.current.position).toMatch(/^Step /)),
    scrollAway(to: typeof eye) {
      Object.assign(eye, to);
      inView = false;
      // (Focus mode's own scrolling is over.)
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5000);
    },
  };
}

describe("useFocusMode", () => {
  afterEach(() => vi.restoreAllMocks());
  const sentences: FocusSettings = { unit: "sentence", eye: 0.35 };

  it("starts on the page shown and stays there while the rest of a long document is read", async () => {
    const before = hold((p) => p < 100);
    const f = open({ pdf: book(170, before.gate), page: 100, settings: sentences });
    await act(() => f.actions().toggle());
    await waitFor(() => expect(f.result.current.step?.text).toBe("ends 100 here."));
    expect(f.result.current.position).toBe("Reading pages: 66 of 170");
    await before.open();
    await f.done();
    // The sentence turned out to start on the page before; its part on this page stays the one shown.
    expect(f.result.current.step!.text).toBe("Page 99 goes on and ends 100 here.");
    expect(new Set(f.scrolls.map((s) => s.page))).toEqual(new Set([100]));
    expect(f.scrolls).toHaveLength(1);
    await act(() => f.actions().move(1));
    expect(f.result.current.step!.text).toBe("Second on 100.");
    await act(() => f.actions().move(-1));
    await act(() => f.actions().move(-1));
    expect(f.result.current.step!.text).toBe("Second on 99.");
    // Again from where the reader is now, not from there.
    act(() => f.actions().off());
    expect(f.result.current).toMatchObject({ active: false, rects: null });
  });

  it("never shows another step while the numbers of the steps change", async () => {
    const before = hold((p) => p < 20);
    const f = open({ pdf: book(30, before.gate), page: 20 });
    await act(() => f.actions().toggle());
    await waitFor(() => expect(f.result.current.step?.text).toBe("ends 20 here. Second on 20."));
    await before.open();
    await f.done();
    expect(f.result.current.step!.text).toBe("ends 20 here. Second on 20.");
    expect(new Set(f.drawn)).toEqual(new Set([null, "ends 20 here. Second on 20."]));
    expect(f.scrolls).toHaveLength(1);
  });

  it("keeps the place when the step size changes", async () => {
    const pdf = book(20);
    const f = open({ pdf, page: 10 });
    await act(() => f.actions().toggle());
    await f.done();
    await act(() => f.actions().move(1));
    expect(f.result.current.step!.text).toBe("Page 10 goes on and");
    f.rerender({ pdf, page: 10, settings: { unit: 2, eye: 0.35 } });
    await f.done();
    expect(f.result.current.step!.text).toBe("ends 10 here. Second on 10. Page 10 goes on and");
  });

  it("waits for text when the first pages read have none", async () => {
    const pages = Array.from({ length: 120 }, (_, p) => (p < 90 && p > 1 ? [] : [`Text of ${p}`]));
    const later = hold((p) => p > 80);
    const f = open({ pdf: pdfOf(pages, later.gate), page: 10 });
    await act(() => f.actions().toggle());
    await waitFor(() => expect(f.result.current.position).toBe("Reading pages: 66 of 120"));
    await later.open();
    await f.done();
    expect(f.result.current.step!.text).toBe("Text of 90");
  });

  it("goes on from a page not read yet that the reader scrolled to, or a link led to", async () => {
    const some = hold((p) => p >= 10 && p < 20);
    const pages = Array.from({ length: 300 }, (_, p) => [`First of ${p}`, `Last of ${p}`]);
    // Pages 10-19 can't be read yet, so the pages after them aren't either.
    const f = open({ pdf: pdfOf(pages, some.gate), page: 0 });
    await act(() => f.actions().toggle());
    await waitFor(() => expect(f.result.current.step?.text).toBe("First of 0"));
    f.scrollAway({ page: 200, x: 300, y: 690 });
    await act(() => f.actions().move(1));
    await waitFor(() => expect(f.result.current.step?.text).toBe("Last of 200"));
    act(() => f.actions().goTo(150, Infinity));
    await waitFor(() => expect(f.result.current.step?.text).toBe("First of 150"));
    expect(f.scrolls.map((s) => s.page)).toEqual([0, 200, 150]);
    await some.open();
    await f.done();
    expect(f.result.current.step!.text).toBe("First of 150");
    expect(f.scrolls).toHaveLength(3);
  });

  it("stays on a page without steps that a link leads to, and goes on from there", async () => {
    const pages = Array.from({ length: 10 }, (_, p) => (p === 5 || p === 6 || p === 9 ? [] : [`First of ${p}`, `Last of ${p}`]));
    const f = open({ pdf: pdfOf(pages), page: 4 });
    await act(() => f.actions().toggle());
    await f.done();
    await act(() => f.actions().move(1));
    expect(f.result.current.step!.text).toBe("Last of 4");
    const before = f.scrolls.length;
    for (const [by, next] of [[1, "First of 7"], [-1, "Last of 4"]] as const) {
      act(() => f.actions().goTo(5, Infinity));
      expect(f.result.current).toMatchObject({ step: null, rects: null, markable: false, position: "No step on this page" });
      f.scrollAway({ page: 5, x: 300, y: 500 });
      await act(() => f.actions().move(by));
      expect(f.result.current.step!.text).toBe(next);
    }
    // (Last of 4 again, though it was the one lit before the link.)
    expect(f.scrolls.slice(before).map((s) => s.page)).toEqual([7, 4]);
    // A place on such a page (an area's) too; after the last page there is nothing to go on to.
    act(() => f.actions().goTo(9, 400, 100));
    f.scrollAway({ page: 9, x: 300, y: 500 });
    await act(() => f.actions().move(1));
    expect(f.result.current.step).toBeNull();
    expect(f.scrolls).toHaveLength(before + 2);
    // The reader scrolled on to a page with steps: those at the eye line.
    f.scrollAway({ page: 3, x: 300, y: 690 });
    await act(() => f.actions().move(1));
    expect(f.result.current.step!.text).toBe("Last of 3");
  });

  it("stays there too when the page is read only then, while the other pages come in", async () => {
    const later = hold((p) => p >= 70 && p < 200);
    const pages = Array.from({ length: 300 }, (_, p) => (p === 200 ? [] : [`First of ${p}`, `Last of ${p}`]));
    const f = open({ pdf: pdfOf(pages, later.gate), page: 0 });
    await act(() => f.actions().toggle());
    await waitFor(() => expect(f.result.current.step?.text).toBe("First of 0"));
    act(() => f.actions().goTo(200, Infinity));
    await waitFor(() => expect(f.result.current.position).toBe("Reading pages: 126 of 300"));
    f.scrollAway({ page: 200, x: 300, y: 500 });
    // Page 199 isn't read yet, so the step before isn't known.
    await act(() => f.actions().move(-1));
    expect(f.result.current.step).toBeNull();
    await later.open();
    await waitFor(() => expect(f.result.current.position).toBe("No step on this page"));
    expect(f.scrolls.map((s) => s.page)).toEqual([0]);
    await act(() => f.actions().move(-1));
    expect(f.result.current.step!.text).toBe("Last of 199");
  });

  it("goes by the last of two links followed at once", async () => {
    const later = hold((p) => p >= 70);
    const pages = Array.from({ length: 300 }, (_, p) => [`First of ${p}`, `Last of ${p}`]);
    const f = open({ pdf: pdfOf(pages, later.gate), page: 0 });
    await act(() => f.actions().toggle());
    await waitFor(() => expect(f.result.current.step?.text).toBe("First of 0"));
    // Page 200 isn't read yet, page 3 is.
    act(() => {
      f.actions().goTo(200, Infinity);
      f.actions().goTo(3, Infinity);
    });
    await later.open();
    await f.done();
    expect(f.result.current.step!.text).toBe("First of 3");
    expect(f.scrolls.map((s) => s.page)).not.toContain(200);
  });

  it("puts the old steps away as soon as another page is to be read", async () => {
    const later = hold((p) => p >= 70);
    const pages = Array.from({ length: 300 }, (_, p) => [`First of ${p}`, `Last of ${p}`]);
    const f = open({ pdf: pdfOf(pages, later.gate), page: 0 });
    await act(() => f.actions().toggle());
    await waitFor(() => expect(f.result.current.step?.text).toBe("First of 0"));
    act(() => f.actions().goTo(200, Infinity));
    expect(f.result.current).toMatchObject({ position: "Finding the lines…", rects: null });
    await later.open();
    await f.done();
    expect(f.result.current.step!.text).toBe("First of 200");
  });

  it("says nothing when the PDF is closed part-way", async () => {
    let fail!: (err: Error) => void;
    const closed = new Promise<void>((_, reject) => (fail = reject));
    const f = open({ pdf: pdfOf([["a"], ["b"]], (p) => (p ? closed : Promise.resolve())), page: 0 });
    await act(() => f.actions().toggle());
    f.unmount();
    fail(new Error("Transport destroyed"));
    await new Promise((r) => setTimeout(r, 20));
    expect(f.onError).not.toHaveBeenCalled();
  });

  it("has nothing to step through in a scanned paper", async () => {
    const f = open({ pdf: pdfOf([[], []]), page: 0 });
    await act(() => f.actions().toggle());
    await waitFor(() => expect(f.result.current.empty).toBe(true));
    expect(f.result.current.announcement).toBe("No text to step through");
    await act(() => f.actions().move(1));
    expect(f.result.current.step).toBeNull();
  });
});

describe("focus settings", () => {
  it("keeps what is a choice, and goes round the choices", () => {
    expect(readFocusSettings({ unit: "sentence", eye: 0.5 })).toEqual({ unit: "sentence", eye: 0.5 });
    expect(readFocusSettings({ unit: 7, eye: "high" })).toEqual(DEFAULT_FOCUS_SETTINGS);
    for (const odd of [null, "", 3, undefined]) expect(readFocusSettings(odd)).toEqual(DEFAULT_FOCUS_SETTINGS);
    expect(nextChoice(STEP_UNITS, 1).value).toBe(2);
    expect(nextChoice(STEP_UNITS, "sentence").value).toBe(1);
  });
});
