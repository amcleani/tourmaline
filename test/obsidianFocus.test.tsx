import { createRef, useEffect, useImperativeHandle } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { SHORTCUTS, keyHint } from "../obsidian/src/commands";
import { FocusPreferences } from "../obsidian/src/focusSettings";
import { Reader, type ReaderHandle } from "../obsidian/src/Reader";
import { AnnotationHistory } from "../src/annotations/useAnnotations";
import type { PdfViewer } from "../src/pdf/PdfViewer";
import { setLibraryBackend } from "../src/platform";
import { VaultLibrary } from "../src/store/vaultLibrary";
import { MemoryFs } from "./memoryFs";
import { notices } from "./stubs/obsidian";

type ViewerProps = React.ComponentProps<typeof PdfViewer>;

/** The viewer the reader drew, what it was asked to show, and the page it shows. */
const shown = vi.hoisted(() => ({
  props: null as unknown,
  page: 0,
  went: [] as [string, number][],
}));
const viewer = () => shown.props as ViewerProps;

const pdfs = import.meta.glob<string>("./fixtures/*.pdf", { eager: true, query: "?inline", import: "default" });
vi.mock("../src/pdf/loader", () => ({
  async loadPdf() {
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const url = pdfs["./fixtures/two-column.pdf"];
    return getDocument({ data: Uint8Array.from(atob(url.slice(url.indexOf(",") + 1)), (c) => c.charCodeAt(0)) }).promise as Promise<PDFDocumentProxy>;
  },
}));
// Its pages are there at once.
vi.mock("../src/pdf/PdfViewer", () => ({
  PdfViewer(props: ViewerProps) {
    shown.props = props;
    const { onViewChange } = props;
    useImperativeHandle(props.handleRef, () => {
      const went = (what: string) => async (page: number) => void shown.went.push([what, page]);
      return {
        goToPage: went("page"),
        revealRect: went("rect"),
        scrollToEye: went("eye"),
        pointAt: async () => ({ page: shown.page, x: 300, y: 10000 }),
        isInView: async () => true,
        focus: () => document.querySelector<HTMLElement>(".viewer-scroll")!.focus(),
        clearSelection() {},
      } as never;
    }, []);
    useEffect(() => onViewChange({ page: shown.page, zoom: 1, anchor: { page: shown.page, fraction: 0 } }), [onViewChange]);
    const box = () => ({ left: 0, top: 0, width: 10, height: 10 });
    return (
      <div className="viewer-scroll" tabIndex={0}>
        {[0, 1, 2].map((p) => (
          <div key={p}>{props.overlay?.(p, box)}</div>
        ))}
      </div>
    );
  },
}));

const FILE = "a".repeat(64);

async function open(mode: "full" | "embed" = "full", saved: unknown = null) {
  const library = new VaultLibrary(new MemoryFs());
  setLibraryBackend(library);
  const work = await library.identify(FILE, "a.pdf");
  const reader = createRef<ReaderHandle>();
  const save = vi.fn();
  const preferences = new FocusPreferences(saved, save);
  const onError = vi.fn();
  const view = render(
    <Reader
      bytes={new Uint8Array()}
      name="Two columns"
      path="a.pdf"
      work={work}
      history={new AnnotationHistory()}
      mode={mode}
      focusPreferences={mode === "full" ? preferences : null}
      handleRef={reader}
      onError={onError}
    />,
  );
  await waitFor(() => expect(reader.current!.focusMode.ready()).toBe(true));
  const pages = view.container.querySelector<HTMLElement>(".viewer-scroll")!;
  /** Presses a key where focus is (or on `on`); whether the reader took it. */
  const press = async (key: string, on: Element = pages, more: KeyboardEventInit = {}) => {
    let free = true;
    await act(async () => void (free = fireEvent.keyDown(on, { key, ...more })));
    return !free;
  };
  const lit = () => document.querySelector(".focus-bar [aria-live]")?.textContent ?? null;
  return { ...view, reader, library, work, preferences, save, onError, pages, press, lit };
}

describe("focus mode in a PDF tab in Obsidian", () => {
  beforeEach(() => {
    shown.page = 0;
    shown.went = [];
    notices.length = 0;
  });
  afterEach(() => {
    cleanup();
    setLibraryBackend(null);
  });
  const list = (r: Awaited<ReturnType<typeof open>>) => r.library.list(r.work.workId, r.work.fileId);

  it("steps in reading order through a two-column paper, and marks the step", async () => {
    shown.page = 1;
    const r = await open();
    // Outside focus mode the arrows scroll, and H has nothing to mark.
    for (const key of ["ArrowDown", "H", "1", "s"]) expect(await r.press(key)).toBe(false);
    expect(await r.press("f")).toBe(true);
    await waitFor(() => expect(screen.getByText(/^Step \d+ of \d+$/)).toBeTruthy());
    // The page shown stays, and only the step is lit.
    expect(shown.went).toEqual([["eye", 1]]);
    expect([...viewer().focus!.keys()]).toEqual([1]);

    // Down the whole page: the left column first, then the right one.
    const lefts: number[] = [];
    while ([...viewer().focus!.keys()][0] === 1 && lefts.length < 200) {
      lefts.push(viewer().focus!.get(1)![0][0]);
      expect(await r.press("ArrowDown")).toBe(true);
    }
    const firstRight = lefts.findIndex((x) => x > 300);
    expect(firstRight).toBeGreaterThan(3);
    expect(lefts.slice(firstRight).every((x) => x > 300)).toBe(true);
    await r.press("ArrowUp");

    const text = r.lit();
    expect(text).toBeTruthy();
    expect(await r.press("h")).toBe(true);
    await waitFor(async () => expect(await list(r)).toHaveLength(1));
    const [made] = await list(r);
    expect(made).toMatchObject({ kind: "highlight", quote: text, placement: { page: 1 } });
    // Again: nothing new, and 2 gives it that category.
    await r.press("h");
    await waitFor(() => expect(notices).toEqual(["This step is already highlighted"]));
    await r.press("h", r.pages, { repeat: true });
    expect(notices).toHaveLength(1);
    expect(await r.press("2")).toBe(true);
    await waitFor(async () => expect((await list(r))[0].categoryId).not.toBe(made.categoryId));
    expect(await list(r)).toHaveLength(1);
    expect(r.onError).not.toHaveBeenCalled();

    expect(await r.press("Escape")).toBe(true);
    expect(viewer().focus).toBeNull();
    expect(await r.press("Escape")).toBe(false);
  });

  it("leaves keys to fields, lists and the bars", async () => {
    const r = await open();
    await r.press("f");
    await waitFor(() => expect(r.lit()).toBeTruthy());
    const at = r.lit();
    const pageBox = screen.getByRole("textbox", { name: "Page" });
    for (const key of ["f", "h", "n", "1", "ArrowDown", "Escape"]) expect(await r.press(key, pageBox)).toBe(false);
    const size = screen.getByRole("combobox", { name: "Step" });
    for (const key of ["s", "ArrowDown"]) expect(await r.press(key, size)).toBe(false);
    // The arrows are the document's only; F works from a button too.
    const button = screen.getByRole("button", { name: "Focus mode (F)" });
    expect(await r.press("ArrowDown", button)).toBe(false);
    expect(r.lit()).toBe(at);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(await r.press("f", button)).toBe(true);
    expect(r.lit()).toBeNull();
  });

  it("follows a link while it is on", async () => {
    const r = await open();
    await r.press("f");
    await waitFor(() => expect(r.lit()).toBeTruthy());
    await act(async () => r.reader.current!.goTo({ page: 2 }));
    expect([...viewer().focus!.keys()]).toEqual([2]);
    expect(shown.went.slice(-2)).toEqual([["page", 2], ["eye", 2]]);
    await r.press("h");
    await waitFor(async () => expect(await list(r)).toHaveLength(1));
    const [made] = await list(r);
    const text = r.lit();
    await act(async () => r.reader.current!.goTo({ page: 0 }));
    expect(r.lit()).not.toBe(text);
    await act(async () => r.reader.current!.goTo({ highlight: made.id }));
    await waitFor(() => expect(r.lit()).toBe(text));
    // It is selected, so the keys are about it until the next step.
    expect(r.reader.current!.annotations.state().oneSelected).toBe(true);
    await r.press("ArrowDown");
    expect(r.reader.current!.annotations.state().oneSelected).toBe(false);
  });

  it("keeps the keys when the button pressed last goes away", async () => {
    const r = await open();
    /** Presses a key where focus is, as a keyboard does. */
    const type = (key: string) => r.press(key, document.activeElement!);
    await r.press("f");
    await waitFor(() => expect(r.lit()).toBeTruthy());
    await r.press("h");
    await waitFor(async () => expect(await list(r)).toHaveLength(1));
    const [made] = await list(r);
    const swatch = async () => {
      await act(async () => r.reader.current!.goTo({ highlight: made.id }));
      const button = document.querySelector<HTMLElement>(".annotation-popover .swatch-button")!;
      await act(async () => button.focus());
      expect(document.activeElement).toBe(button);
    };
    // A step closes the popover its button was in.
    await swatch();
    await act(() => r.reader.current!.focusMode.move(1));
    expect(document.querySelector(".annotation-popover")).toBeNull();
    expect(document.activeElement).toBe(r.pages);
    // So does F, and Escape on one of the focus bar's buttons takes the bar away.
    await act(async () => r.reader.current!.focusMode.off());
    await swatch();
    expect(await type("f")).toBe(true);
    await waitFor(() => expect(r.lit()).toBeTruthy());
    expect(document.activeElement).toBe(r.pages);
    expect(await type("ArrowDown")).toBe(true);
    await act(async () => screen.getByRole("button", { name: "Next step" }).focus());
    expect(await type("Escape")).toBe(true);
    expect(r.lit()).toBeNull();
    expect(document.activeElement).toBe(r.pages);
    // Focus that is elsewhere stays there.
    await swatch();
    const elsewhere = document.body.appendChild(document.createElement("button"));
    await act(async () => elsewhere.focus());
    await act(async () => r.reader.current!.annotations.deselect());
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });

  it("takes its keys from the Columns switch, which takes no text", async () => {
    const r = await open();
    await r.press("f");
    await waitFor(() => expect(r.lit()).toBeTruthy());
    const columns = screen.getByRole("checkbox", { name: "Columns" });
    await act(async () => columns.focus());
    expect(await r.press("s", columns)).toBe(true);
    expect(await r.press(" ", columns)).toBe(false);
    await act(async () => columns.click());
    expect(r.preferences.toJSON().noColumns).toEqual([r.work.workId]);
    // The pages have focus again, for the arrows.
    expect(document.activeElement).toBe(r.pages);
    await act(async () => columns.focus());
    expect(await r.press("Escape", columns)).toBe(true);
    expect(r.lit()).toBeNull();
  });

  it("survives a link to a highlight that is nowhere on the page", async () => {
    const r = await open();
    await r.press("f");
    await waitFor(() => expect(r.lit()).toBeTruthy());
    await r.press("h");
    await waitFor(async () => expect(await list(r)).toHaveLength(1));
    const [made] = await list(r);
    const placement = { ...made.placement!, geometry: { rects: [] } };
    await act(async () => void (await r.library.savePlacements(r.work.fileId, [{ annotationId: made.id, placement }], [])));
    const text = r.lit();
    await act(async () => r.reader.current!.goTo({ highlight: made.id }));
    expect(r.reader.current!.annotations.state().oneSelected).toBe(true);
    expect(r.lit()).toBe(text);
  });

  it("keeps the settings in the plugin's data, the columns by paper", async () => {
    const r = await open("full", { unit: 2, eye: 0.5, noColumns: ["other", 4] });
    await act(async () => r.reader.current!.focusMode.switchColumns());
    expect(notices).toEqual(["Columns are ignored in this paper: each line is read straight across"]);
    await act(async () => r.reader.current!.focusMode.changeStepSize());
    expect(r.preferences.toJSON()).toEqual({ unit: 3, eye: 0.5, noColumns: ["other", r.work.workId] });
    expect(r.save).toHaveBeenCalledTimes(2);
    r.preferences.joined(r.work.workId, "joined");
    expect(r.preferences.toJSON().noColumns).toEqual(["other", "joined"]);
  });

  it("isn't in an embed, whose note keeps its keys", async () => {
    const r = await open("embed");
    for (const key of ["f", "s", "ArrowDown", "ArrowUp", "Escape"]) expect(await r.press(key)).toBe(false);
    expect(viewer().focus).toBeNull();
    expect(screen.queryByRole("button", { name: /Find|Focus/ })).toBeNull();
  });
});

describe("find in a PDF tab in Obsidian", () => {
  afterEach(() => {
    cleanup();
    setLibraryBackend(null);
  });

  it("finds text, goes round the matches, and gives the document its keys back", async () => {
    shown.page = 0;
    shown.went = [];
    const r = await open();
    const { find } = r.reader.current!;
    act(() => find.next());
    const field = screen.getByRole("searchbox", { name: "Find in document" });
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "column" } });
    await waitFor(() => expect(screen.getByText(/^1 of \d+$/)).toBeTruthy());
    expect(viewer().highlights!.size).toBeGreaterThan(1);
    expect(shown.went).toContainEqual(["rect", 0]);
    await r.press("Enter", field);
    expect(screen.getByText(/^2 of \d+$/)).toBeTruthy();
    act(() => find.previous());
    act(() => find.previous());
    expect(screen.getByText(/^(\d+) of \1$/)).toBeTruthy();
    // Typing there is text; Ctrl+F again selects it.
    expect(await r.press("f", field)).toBe(false);
    r.pages.focus();
    act(() => find.open());
    expect(document.activeElement).toBe(field);
    expect(await r.press("Escape", field)).toBe(true);
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(document.activeElement).toBe(r.pages);
    expect(viewer().highlights).toBeUndefined();
  });

  it("names the keys", () => {
    expect([keyHint("find"), keyHint("find-previous"), keyHint("focus-mode")]).toEqual(["Ctrl+F", "Shift+F3", "F"]);
    expect(SHORTCUTS.get("nav.findNext")?.shortcut).toBe("F3");
    expect(SHORTCUTS.get("file.closeTab")?.shortcut).toBeUndefined();
  });
});
