import type { TFile } from "obsidian";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { HighlightEmbed, PRINT_WAIT_MS } from "../obsidian/src/highlights/embed";
import type { HighlightLinks } from "../obsidian/src/highlights/links";
import { PassageView } from "../obsidian/src/highlights/PassageView";
import { HighlightPassage, type Passage, type PassageSource } from "../obsidian/src/highlights/passage";
import type { Papers } from "../obsidian/src/highlights/papers";
import type TourmalinePlugin from "../obsidian/src/main";
import { useAnnotator } from "../obsidian/src/useAnnotator";
import { AnnotationHistory } from "../src/annotations/useAnnotations";
import type { Annotation, NewAnnotation } from "../src/annotations/types";
import { createAnnotation, deleteAnnotation, restoreAnnotation, setLibraryBackend, updateAnnotation } from "../src/platform";
import { VaultLibrary } from "../src/store/vaultLibrary";
import { notices } from "./stubs/obsidian";
import { MemoryFs } from "./memoryFs";

const FILE = "a".repeat(64);
const crop = { page: 2, rect: [0, 0, 300, 30] as [number, number, number, number], marks: [] };
const PASSAGE: Passage = {
  kind: "highlight",
  quote: "Generics express generalizations.",
  colour: "#ffd400",
  pageLabel: "xiv",
  parts: [{ crop, width: 300, height: 30, marks: [{ left: 10, top: 20, width: 50, height: 60 }] }],
};

describe("an embed of a highlight", () => {
  beforeEach(() => void vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(600));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function source(passage: Passage | null) {
    let changed = () => {};
    const s = {
      now: passage,
      read: vi.fn(async () => s.now),
      draw: vi.fn(async () => document.createElement("canvas")),
      onChange: (l: () => void) => {
        changed = l;
        return () => {};
      },
    };
    return { s: s as typeof s & PassageSource, change: (p: Passage | null) => act(async () => ((s.now = p), changed())) };
  }

  it("is one link, drawn at the note's width, that opens the PDF there", async () => {
    const { s, change } = source(PASSAGE);
    const onOpen = vi.fn();
    const { container } = render(<PassageView source={s} name="Goodman" onOpen={onOpen} />);
    const link = await screen.findByRole("link", { name: "Highlight in Goodman, page xiv: Generics express generalizations." });
    await waitFor(() => expect(container.querySelector("canvas")).not.toBeNull());
    expect(s.draw).toHaveBeenCalledWith(crop, 2);
    const part = container.querySelector<HTMLElement>(".tourmaline-passage-part")!;
    // (As wide as the note; at most twice the page's size.)
    expect([part.style.width, part.style.maxWidth, part.style.aspectRatio]).toEqual(["100%", "800px", "300 / 30"]);
    expect(container.querySelector<HTMLElement>(".mark-highlight")!.style.left).toBe("10%");
    fireEvent.click(link);
    fireEvent.keyDown(link, { key: "Enter" });
    expect(onOpen).toHaveBeenCalledTimes(2);

    // Another colour needs no new picture.
    await change({ ...PASSAGE, colour: "#00ff00" });
    expect(container.querySelector<HTMLElement>(".mark")!.style.getPropertyValue("--mark-colour")).toBe("#00ff00");
    expect(s.draw).toHaveBeenCalledTimes(1);
    await change(null);
    expect(container.textContent).toBe("This highlight isn't in Goodman (any more).");
    await change(PASSAGE);
    await waitFor(() => expect(container.querySelector("canvas")).not.toBeNull());
  });

  it("follows its width by its own window's observer", async () => {
    const main = vi.fn();
    const own = vi.fn();
    const observer = (made: () => void) =>
      class {
        constructor() {
          made();
        }
        observe() {}
        disconnect() {}
      };
    vi.stubGlobal("ResizeObserver", observer(main));
    const frame = document.body.appendChild(document.createElement("iframe"));
    Object.assign(frame.contentWindow!, { ResizeObserver: observer(own) });
    const box = frame.contentDocument!.body.appendChild(frame.contentDocument!.createElement("div"));
    render(<PassageView source={source(PASSAGE).s} name="Goodman" onOpen={() => {}} />, { container: box });
    expect(own).toHaveBeenCalledTimes(1);
    expect(main).not.toHaveBeenCalled();
    frame.remove();
  });

  it("reads nothing until it is about to be seen", async () => {
    const options = vi.fn();
    let seen: (entries: { isIntersecting: boolean }[]) => void = () => {};
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: typeof seen, o: unknown) {
          seen = callback;
          options(o);
        }
        observe() {}
        disconnect() {}
      },
    );
    const { s } = source(PASSAGE);
    render(<PassageView source={s} name="Goodman" onOpen={() => {}} />);
    // Not "in the note's view": a note embedded in another is as tall as it is long, and scrolled by that one.
    expect(options).toHaveBeenCalledWith({ rootMargin: "400px", scrollMargin: "400px" });
    await act(async () => seen([{ isIntersecting: false }]));
    expect(s.read).not.toHaveBeenCalled();
    await act(async () => seen([{ isIntersecting: true }]));
    expect(s.read).toHaveBeenCalledTimes(1);
  });
});

describe("an embed being printed", () => {
  const paper = (draw: () => Promise<unknown>) => ({
    use: async () => draw(),
  });
  function embed(inPrint: boolean, read: () => Promise<Passage | null>, draw: () => Promise<unknown>) {
    vi.spyOn(HighlightPassage.prototype, "read").mockImplementation(read);
    vi.spyOn(HighlightPassage.prototype, "onChange").mockReturnValue(() => {});
    const outer = document.body.appendChild(document.createElement("div"));
    if (inPrint) outer.className = "print";
    const containerEl = outer.appendChild(document.createElement("div"));
    // (What Obsidian adds to elements.)
    Object.assign(containerEl, {
      createDiv({ cls }: { cls: string }) {
        const box = containerEl.appendChild(document.createElement("div"));
        box.className = cls;
        return Object.assign(box, { onWindowMigrated: () => () => {} });
      },
    });
    const plugin = { papers: paper(draw), app: { vault: { on: () => ({}) } } } as unknown as TourmalinePlugin;
    const component = new HighlightEmbed(plugin, { containerEl } as never, { basename: "Goodman" } as TFile, "#hl=hl-k3f9x2", "hl-k3f9x2");
    component.load();
    return { component, containerEl };
  }
  /** As Obsidian waits for it. */
  async function loaded(component: HighlightEmbed) {
    const done = vi.fn();
    act(() => void Promise.resolve(component.loadFile()).then(done));
    await waitFor(() => expect(done).toHaveBeenCalled());
  }
  beforeEach(() => {
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it("is there when Obsidian prints, though nobody sees it and its width isn't known", async () => {
    const draw = vi.fn(async () => document.createElement("canvas"));
    const { component, containerEl } = embed(true, async () => PASSAGE, draw);
    await loaded(component);
    expect(containerEl.querySelector("canvas")).not.toBeNull();
    act(() => component.unload());
  });

  it("doesn't wait for what can't be shown", async () => {
    for (const [read, draw, said] of [
      [async () => null, async () => {}, /isn't in Goodman/],
      [async () => Promise.reject(new Error("damaged")), async () => {}, /could not be shown: damaged/],
      [async () => PASSAGE, async () => Promise.reject(new Error("broken")), /could not be drawn/],
    ] as const) {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const { component, containerEl } = embed(true, read, draw);
      await loaded(component);
      expect(containerEl.textContent).toMatch(said);
      act(() => component.unload());
    }
  });

  it("doesn't hold up the export for ever", async () => {
    vi.useFakeTimers();
    const { component } = embed(true, () => new Promise(() => {}), async () => {});
    const done = vi.fn();
    act(() => void Promise.resolve(component.loadFile()).then(done));
    await act(() => vi.advanceTimersByTimeAsync(PRINT_WAIT_MS - 1000));
    expect(done).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(done).toHaveBeenCalled();
    act(() => component.unload());
  });

  it("isn't waited for in a note on screen", async () => {
    const { component, containerEl } = embed(false, async () => PASSAGE, async () => {});
    act(() => expect(component.loadFile()).toBeUndefined());
    expect(containerEl.textContent).toBe("Highlight in Goodman");
    act(() => component.unload());
  });
});

const page = {
  view: [0, 0, 612, 792],
  rotate: 0,
  getViewport: () => ({ convertToViewportPoint: (x: number, y: number) => [x, 792 - y] }),
  getTextContent: async () => ({ items: [] }),
};
const loadingTask = { destroyed: false };
const pdf = { numPages: 3, loadingTask, getPage: async () => page, getPageLabels: async () => null } as unknown as PDFDocumentProxy;
const HIGHLIGHT: Omit<NewAnnotation, "workId"> = {
  fileId: FILE,
  kind: "highlight",
  categoryId: null,
  colour: "#123456",
  note: "",
  quote: "words",
  prefix: "",
  suffix: "",
  placement: { page: 1, geometry: { rects: [[1, 100, 700, 200, 710]] }, textStart: 0, textEnd: 5, status: "exact" },
  pageHashes: [],
};

describe("a highlight in the vault", () => {
  afterEach(() => setLibraryBackend(null));

  async function setUp() {
    const library = new VaultLibrary(new MemoryFs());
    setLibraryBackend(library);
    const work = await library.identify(FILE, "a.pdf");
    const a = await createAnnotation({ ...HIGHLIGHT, workId: work.workId });
    return { work, a };
  }

  it("is read by either id, and opens the PDF only to find its place", async () => {
    const { work, a } = await setUp();
    const use = vi.fn((_file, _doc, task) => task({ pdf, work }));
    const papers = { use } as unknown as Papers;
    const passage = new HighlightPassage(papers, {} as never, a.blockId, () => document);
    const first = await passage.read();
    expect(first).toMatchObject({ kind: "highlight", quote: "words", colour: "#123456", pageLabel: "2" });
    expect(first!.parts).toHaveLength(1);
    expect(await new HighlightPassage(papers, {} as never, a.id, () => document).read()).not.toBeNull();
    expect(await new HighlightPassage(papers, {} as never, "hl-nothere", () => document).read()).toBeNull();

    const changed = vi.fn();
    const stop = passage.onChange(changed);
    const before = use.mock.calls.length;
    await updateAnnotation(a.id, FILE, { categoryId: null, colour: "#654321", note: "" });
    expect(changed).toHaveBeenCalled();
    const second = await passage.read();
    expect(second!.colour).toBe("#654321");
    expect(second!.parts).toBe(first!.parts);
    await deleteAnnotation(a.id);
    expect(await passage.read()).toBeNull();
    await restoreAnnotation(a.id, FILE);
    expect((await passage.read())!.parts).toBe(first!.parts);
    expect(use.mock.calls.length).toBe(before);
    stop();
  });

  it("is selected by a link, copied, and said to be linked when deleted", async () => {
    const { work, a } = await setUp();
    const doc = { getPageLabels: async () => null, numPages: 3 } as unknown as PDFDocumentProxy;
    const links = {
      linking: () => [{ path: "Notes/Idea.md", line: 1, count: 1 }],
      allLinking: async () => [{ path: "Notes/Idea.md", line: 1, count: 1 }],
      markdown: vi.fn(() => "[[a.pdf#hl=x]]"),
      subscribe: () => () => {},
      version: () => 0,
    } as unknown as HighlightLinks;
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText } }));
    const revealRect = vi.fn();
    const viewer = { current: { revealRect, focus: () => {} } as never };
    const history = new AnnotationHistory();
    const root = { current: null };
    const onError = vi.fn();
    const { result } = renderHook(() => useAnnotator({ doc, work, viewer, root, history, path: "a.pdf", links, onError }));
    await waitFor(() => expect(result.current.settled).toBe(true));
    expect(result.current.actions.show("hl-000000")).toBeNull();
    act(() => expect(result.current.actions.show(a.blockId)?.id).toBe(a.id));
    expect(revealRect).toHaveBeenCalledWith(1, [100, 700, 200, 710]);
    expect(result.current.panelProps.selectedId).toBe(a.id);
    expect(result.current.actions.isLinked()).toBe(true);

    await act(() => result.current.actions.copyLink(false));
    expect(links.markdown).toHaveBeenCalledWith("a.pdf", expect.objectContaining({ id: a.id }), "2", false);
    expect(writeText).toHaveBeenCalledWith("[[a.pdf#hl=x]]");

    notices.length = 0;
    await act(() => result.current.actions.deleteSelected());
    expect(notices).toEqual(["Notes link to what you deleted: Idea. Undo (Ctrl+Z) brings it back."]);
    expect(onError).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe("highlights made on another version of the PDF", () => {
  const NEW = "b".repeat(64);
  /** Twenty pages, whose text comes at very different times. */
  const newVersion = () => {
    const task = { destroyed: false };
    const getPage = async (n: number) => ({
      ...page,
      getTextContent: async () => {
        await new Promise((r) => setTimeout(r, 5 + 7 * ((n * 7) % 20)));
        // (As pdf.js does: a closed document's pages have no text.)
        if (task.destroyed) return { items: [], styles: {} };
        const str = `page ${n} has words${n - 1}x in it and more`;
        return { items: [{ str, transform: [10, 0, 0, 10, 50, 700], width: 300, height: 10, hasEOL: true, dir: "ltr", fontName: "f" }], styles: {} };
      },
    });
    return { task, pdf: { numPages: 20, loadingTask: task, getPage, getPageLabels: async () => null } as unknown as PDFDocumentProxy };
  };

  async function setUp(count: number) {
    const fs = new MemoryFs();
    const library = new VaultLibrary(fs);
    setLibraryBackend(library);
    const { workId } = await library.identify(FILE, "a.pdf");
    const list: Annotation[] = [];
    for (let i = 0; i < count; i++) {
      const placement = { ...HIGHLIGHT.placement, page: i % 20, geometry: { rects: [[i % 20, 100, 700, 200, 710]] as never } };
      list.push(await createAnnotation({ ...HIGHLIGHT, workId, quote: `words${i % 20}x`, placement }));
    }
    const work = { workId, fileId: NEW };
    const saved = vi.spyOn(library, "savePlacements");
    const written = vi.spyOn(fs, "write");
    return { library, list, work, saved, written };
  }
  const reader = (doc: PDFDocumentProxy, work: { workId: string; fileId: string }) => {
    const props = { doc, work, viewer: { current: null }, root: { current: null }, history: new AnnotationHistory(), path: "a.pdf", onError: vi.fn() };
    return renderHook(() => useAnnotator(props));
  };

  beforeEach(() => void vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(600));
  afterEach(() => {
    setLibraryBackend(null);
    vi.restoreAllMocks();
  });

  it.each([
    [1, 2],
    [20, 0],
    [20, 2],
  ])("are placed once for %i embeds and %i tabs showing the paper", async (count, open) => {
    const { list, work, saved, written } = await setUp(count);
    const { pdf: shared } = newVersion();
    const papers = { use: async (_file: unknown, _doc: unknown, task: (p: unknown) => unknown) => task({ pdf: shared, work }) } as unknown as Papers;
    const embeds = list.map((a) =>
      render(<PassageView source={new HighlightPassage(papers, {} as never, a.blockId, () => document)} name="x" onOpen={() => {}} />),
    );
    const tabs = Array.from({ length: open }, () => reader(newVersion().pdf, work));
    await waitFor(
      () => {
        for (const e of embeds) expect(e.container.querySelector(".mark-highlight")).not.toBeNull();
        for (const t of tabs) expect(t.result.current.settled).toBe(true);
      },
      { timeout: 10_000 },
    );
    await act(() => new Promise((r) => setTimeout(r, 300)));
    expect(saved).toHaveBeenCalledTimes(1);
    expect(written).toHaveBeenCalledTimes(1);
    for (const t of tabs) {
      expect(t.result.current.exportSource.annotations.map((a) => a.placement?.status)).toEqual(list.map(() => "moved"));
    }
  }, 20_000);

  it("aren't lost because a tab placing them is closed", async () => {
    const { library, list, work } = await setUp(3);
    const closed = newVersion();
    const first = reader(closed.pdf, work);
    await act(() => new Promise((r) => setTimeout(r, 20)));
    const second = reader(newVersion().pdf, work);
    closed.task.destroyed = true;
    first.unmount();
    await waitFor(() => expect(second.result.current.settled).toBe(true), { timeout: 5000 });
    expect((await library.list(work.workId, NEW)).map((a) => a.placement?.status)).toEqual(list.map(() => "moved"));
  });

  it("aren't written again when they are where they were", async () => {
    const { library, list, written } = await setUp(1);
    const update = [{ annotationId: list[0].id, placement: { ...HIGHLIGHT.placement, status: "moved" as const } }];
    const changed = vi.fn();
    library.subscribe(changed);
    await library.savePlacements(NEW, update, []);
    await library.savePlacements(NEW, structuredClone(update), []);
    expect(written).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledTimes(1);
    await library.savePlacements(NEW, [{ ...update[0], placement: { ...update[0].placement, page: 2 } }], []);
    expect(written).toHaveBeenCalledTimes(2);
  });
});
