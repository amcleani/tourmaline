import type { App, Plugin, TFile } from "obsidian";
import type { PageRect } from "../src/annotations/types";
import type { PdfRect } from "../src/pdf/search";
import { canvasLinks } from "../obsidian/src/highlights/canvasLinks";
import { cropScale, cropWidth, cropsFor, placeCrop, type CropPage } from "../obsidian/src/highlights/crop";
import { LinkIndex, linkedHighlight } from "../obsidian/src/highlights/linkIndex";
import { HighlightLinks } from "../obsidian/src/highlights/links";
import { highlightLink, linkAlias } from "../obsidian/src/highlights/linkText";
import { Papers, type Paper } from "../obsidian/src/highlights/papers";
import { highlightSubpath } from "../obsidian/src/highlights/ref";
import { parseSubpath } from "../obsidian/src/subpath";
import { notices } from "./stubs/obsidian";

const UUID = "0db206d2-b7c8-4581-8c69-afd66874b05b";
const A = { id: UUID, blockId: "hl-k3f9x2" };

describe("the subpath of a highlight", () => {
  it("names it by its block id, in the ways people may write it", () => {
    expect(highlightSubpath(A)).toBe("#hl=hl-k3f9x2");
    for (const s of ["#hl=hl-k3f9x2", "#hl=k3f9x2", "#hl=^hl-k3f9x2", "hl= HL-K3F9X2 "]) {
      expect(parseSubpath(s)).toEqual({ highlight: "hl-k3f9x2" });
    }
    expect(parseSubpath(`#hl=${UUID.toUpperCase()}`)).toEqual({ highlight: UUID });
    expect(parseSubpath("#page=3&hl=hl-k3f9x2&height=200")).toEqual({ page: 2, height: 200, highlight: "hl-k3f9x2" });
    expect(parseSubpath("#hl=")).toEqual({});
    // Nonsense is still a highlight asked for, which won't be found.
    expect(parseSubpath("#hl=<b>")).toEqual({ highlight: "<b>" });
  });

  it("doesn't put an odd block id from the store in a note", () => {
    expect(highlightSubpath({ id: UUID, blockId: "x]] [[evil" })).toBe(`#hl=${UUID}`);
  });
});

describe("highlightLink", () => {
  const make = (path: string, o: { wiki?: boolean; embed?: boolean; generated?: string } = {}) => {
    const { wiki = true, embed = false } = o;
    const subpath = "#hl=hl-k3f9x2";
    const alias = "a, page 3";
    const target = `${path}${subpath}`;
    const generated =
      o.generated ??
      (wiki ? `[[${target}${embed ? "" : `|${alias}`}]]` : `[${embed ? "" : alias}](${target.replace(/ /g, "%20")})`);
    return highlightLink({ generated, path, subpath, alias, embed });
  };

  it("keeps the user's link format", () => {
    expect(make("My paper.pdf")).toBe("[[My paper.pdf#hl=hl-k3f9x2|a, page 3]]");
    expect(make("My paper.pdf", { embed: true })).toBe("![[My paper.pdf#hl=hl-k3f9x2]]");
    expect(make("My paper.pdf", { wiki: false })).toBe("[a, page 3](My%20paper.pdf#hl=hl-k3f9x2)");
    expect(make("My paper.pdf", { wiki: false, embed: true })).toBe("![](My%20paper.pdf#hl=hl-k3f9x2)");
  });

  it("makes one embed mark, whether or not Obsidian put one", () => {
    const generated = "![[a.pdf#hl=hl-k3f9x2]]";
    expect(make("a.pdf", { generated, embed: true })).toBe(generated);
    expect(make("a.pdf", { generated })).toBe("[[a.pdf#hl=hl-k3f9x2]]");
  });

  it("encodes names that would break the link", () => {
    expect(make("a [draft].pdf")).toBe("[a, page 3](a%20%5Bdraft%5D.pdf#hl=hl-k3f9x2)");
    expect(make("a (2).pdf", { wiki: false })).toBe("[a, page 3](a%20%282%29.pdf#hl=hl-k3f9x2)");
    expect(make("a (2).pdf")).toBe("[[a (2).pdf#hl=hl-k3f9x2|a, page 3]]");
    expect(make("50%.pdf", { wiki: false, embed: true })).toBe("![](50%25.pdf#hl=hl-k3f9x2)");
    // What Obsidian does with such a link gives the name back.
    expect(decodeURI("a%20%5Bdraft%5D%20%282%29%2050%25.pdf")).toBe("a [draft] (2) 50%.pdf");
  });

  it("can't link to a name with #", () => {
    expect(make("Paper #1.pdf")).toBeNull();
  });

  it("leaves out of the text what would end the link", () => {
    expect(linkAlias("a [draft]|x\n, page 3")).toBe("a draft x , page 3");
  });
});

describe("LinkIndex", () => {
  const at = (link: string, line: number) => ({ link, position: { start: { line } } });

  it("tells links to a highlight from others", () => {
    expect(linkedHighlight("x.pdf#hl=hl-k3f9x2")).toBe("hl-k3f9x2");
    expect(linkedHighlight("Papers/X.PDF#page=3&hl=k3f9x2")).toBe("hl-k3f9x2");
    expect(linkedHighlight("@Goodman2023GG#^hl-k3f9x2")).toBe("hl-k3f9x2");
    expect(linkedHighlight("#^hl-k3f9x2")).toBe("hl-k3f9x2");
    for (const link of ["x.pdf", "x.pdf#page=3", "note#hl=hl-k3f9x2", "note#^other", "note#Heading", ""]) {
      expect(linkedHighlight(link)).toBeNull();
    }
  });

  it("lists the notes by either id, at their first link", () => {
    const index = new LinkIndex();
    expect(index.set("b.md", { links: [at("x.pdf#hl=hl-k3f9x2", 9)], embeds: [at("x.pdf#hl=hl-k3f9x2", 4)] })).toBe(true);
    index.set("a.md", { links: [at(`y.pdf#hl=${UUID}`, 2)] });
    index.set("c.md", { frontmatterLinks: [{ link: "@X#^hl-k3f9x2" }] });
    index.set("d.md", { links: [at("x.pdf#hl=hl-000000", 1)] });
    expect(index.linking(A)).toEqual([
      { path: "a.md", line: 2, count: 1 },
      { path: "b.md", line: 4, count: 2 },
      { path: "c.md", line: null, count: 1 },
    ]);
  });

  it("follows a note as it changes, saying only what matters", () => {
    const index = new LinkIndex();
    index.set("a.md", { links: [at("x.pdf#hl=hl-k3f9x2", 2)] });
    // Text written above the link moves it, which needs no new sidebar.
    expect(index.set("a.md", { links: [at("x.pdf#hl=hl-k3f9x2", 5)] })).toBe(false);
    expect(index.linking(A)).toEqual([{ path: "a.md", line: 5, count: 1 }]);
    expect(index.set("other.md", { links: [at("note", 1)] })).toBe(false);
    expect(index.rename("a.md", "b/a.md")).toBe(true);
    expect(index.rename("other.md", "c.md")).toBe(false);
    expect(index.linking(A)).toEqual([{ path: "b/a.md", line: 5, count: 1 }]);
    expect(index.set("b/a.md", null)).toBe(true);
    expect(index.linking(A)).toEqual([]);
  });
});

describe("canvasLinks", () => {
  const found = (nodes: unknown) => canvasLinks(JSON.stringify({ nodes, edges: [] }))?.links?.flatMap((l) => linkedHighlight(l.link) ?? []);

  it("finds links in cards of files and of text", () => {
    expect(
      found([
        { type: "file", file: "x.pdf", subpath: "#hl=hl-000001" },
        { type: "file", file: "@X.md", subpath: "#^hl-000002" },
        { type: "file", file: "x.pdf", subpath: "#page=3&hl=hl-000010" },
        { type: "file", file: "x.pdf" },
        { type: "text", text: "See ![[x.pdf#hl=hl-000003]] and [[x.pdf#hl=hl-000004|here]],\n[there](a%20b.pdf#hl=hl-000005) or ![](<a b.pdf#hl=hl-000006>)" },
        { type: "text", text: "`[[x.pdf#hl=hl-000007]]`\n\n```\n[[x.pdf#hl=hl-000008]]\n```" },
        { type: "link", url: "https://example.org/x.pdf#hl=hl-000009" },
      ]),
    ).toEqual(["01", "02", "10", "03", "04", "05", "06"].map((n) => `hl-0000${n}`));
    expect(found([{ type: "file", file: "x.pdf", subpath: "#page=3&hl=k3f9x2" }])).toEqual(["hl-k3f9x2"]);
  });

  it("takes anything else for a canvas without links", () => {
    for (const json of ["", "{", "null", "[]", '{"nodes":{}}', '{"nodes":[null,3,{"type":"text"},{"type":"file","file":1,"subpath":[]}]}']) {
      expect(canvasLinks(`${json} `)?.links ?? []).toEqual([]);
      expect(canvasLinks(json.replace("{", '{"x":"#hl=hl-k3f9x2",'))?.links ?? []).toEqual([]);
    }
    expect(found([null, 3, { type: "text", text: "#hl=hl-k3f9x2" }, { type: "file", file: "x.pdf", subpath: ["#hl=hl-k3f9x2"] }])).toEqual([]);
  });
});

describe("HighlightLinks", () => {
  function setUp() {
    const handlers: Record<string, (...args: never[]) => void> = {};
    // (The vault and the metadata cache name their events differently but for "deleted"/"delete".)
    const on = (name: string, handler: (...args: never[]) => void) => (handlers[name] = handler);
    const note = { path: "n.md" } as TFile;
    const canvases = new Map<string, { file: TFile; text: string }>();
    const cache = { links: [{ link: "x.pdf#hl=hl-k3f9x2", position: { start: { line: 7 } } }] };
    const getFileCache = vi.fn(() => cache);
    const opened: unknown[] = [];
    const leaves: unknown[] = [];
    const app = {
      vault: {
        on,
        getMarkdownFiles: () => [note],
        getFiles: () => [note, ...[...canvases.values()].map((c) => c.file)],
        getFileByPath: (path: string) =>
          path.endsWith(".canvas") ? (canvases.get(path)?.file ?? null) : { path, basename: path.replace(/\.pdf$/, "") },
        cachedRead: async (f: TFile) => canvases.get(f.path)!.text,
      },
      metadataCache: { on, getFileCache, fileToLinktext: (f: TFile) => f.path },
      fileManager: {
        generateMarkdownLink: (f: TFile, _from: string, subpath: string, alias?: string) => `[[${f.path}${subpath}${alias ? `|${alias}` : ""}]]`,
      },
      workspace: {
        iterateAllLeaves: (f: (leaf: unknown) => void) => leaves.forEach(f),
        getLeaf: () => ({ openFile: async (file: TFile, state: unknown) => void opened.push([file.path, state]) }),
        revealLeaf: async () => {},
        setActiveLeaf: () => {},
      },
    } as unknown as App;
    const links = new HighlightLinks(app, "tourmaline-pdf");
    links.watch({ registerEvent: () => {} } as unknown as Plugin);
    /** Writes a canvas, as Obsidian would say it did. */
    const write = (path: string, text: string) => {
      const before = canvases.get(path)?.file;
      const file = before ?? ({ path, stat: { mtime: 0 } } as TFile);
      file.stat.mtime++;
      canvases.set(path, { file, text });
      handlers[before ? "modify" : "create"](file as never);
    };
    return { links, handlers, getFileCache, opened, leaves, canvases, write };
  }

  it("reads the vault once, then each note as it changes", () => {
    const { links, handlers, getFileCache } = setUp();
    const listener = vi.fn();
    links.subscribe(listener);
    handlers.changed({ path: "n.md" } as never, "" as never, {} as never);
    expect(getFileCache).not.toHaveBeenCalled();
    expect(links.linking(A)).toHaveLength(1);
    links.linking(A);
    expect(getFileCache).toHaveBeenCalledTimes(1);
    handlers.changed({ path: "m.md" } as never, "" as never, { embeds: [{ link: "x.pdf#hl=hl-k3f9x2" }] } as never);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(links.version()).toBe(1);
    handlers.deleted({ path: "n.md" } as never);
    handlers.rename({ path: "k.md" } as never, "m.md" as never);
    expect(links.linking(A).map((n) => n.path)).toEqual(["k.md"]);
    expect(getFileCache).toHaveBeenCalledTimes(1);
  });

  const CARD = JSON.stringify({ nodes: [{ id: "1", type: "file", file: "x.pdf", subpath: "#hl=hl-k3f9x2" }] });

  it("counts canvases, read one at a time", async () => {
    const { links, handlers, canvases, write, opened } = setUp();
    write("old.canvas", CARD);
    const listener = vi.fn();
    links.subscribe(listener);
    // (The notes at once, the canvases once they are read.)
    expect(links.linking(A).map((n) => n.path)).toEqual(["n.md"]);
    expect((await links.allLinking(A)).map((n) => n.path)).toEqual(["n.md", "old.canvas"]);
    expect(listener).toHaveBeenCalledTimes(1);

    write("new.canvas", CARD);
    await vi.waitFor(() => expect(links.linking(A)).toHaveLength(3));
    // One being written, or broken, is no canvas with links; the next change counts again.
    write("new.canvas", CARD.slice(0, -5));
    await vi.waitFor(() => expect(links.linking(A)).toHaveLength(2));
    write("new.canvas", CARD);
    await vi.waitFor(() => expect(links.linking(A)).toHaveLength(3));
    const { file } = canvases.get("old.canvas")!;
    canvases.delete("old.canvas");
    handlers.delete(file as never);
    expect(links.linking(A).map((n) => n.path)).toEqual(["n.md", "new.canvas"]);
    await links.openNote(links.linking(A)[1]);
    expect(opened).toEqual([["new.canvas", { active: true, eState: {} }]]);
  });

  it("writes links and embeds, or says why it can't", () => {
    const { links } = setUp();
    expect(links.markdown("x.pdf", A, "xii", false)).toBe("[[x.pdf#hl=hl-k3f9x2|x, page xii]]");
    expect(links.markdown("x.pdf", A, null, true)).toBe("![[x.pdf#hl=hl-k3f9x2]]");
    notices.length = 0;
    expect(links.markdown("#1.pdf", A, null, true)).toBeNull();
    expect(notices[0]).toMatch(/can't link to a file with #/);
  });

  it("uses the tab that has the PDF or note, else a new one", async () => {
    const { links, opened, leaves } = setUp();
    const file = { path: "x.pdf" } as TFile;
    await links.openPdf(file, "#hl=hl-k3f9x2");
    expect(opened).toEqual([["x.pdf", { active: true, eState: { subpath: "#hl=hl-k3f9x2" } }]]);
    const setEphemeralState = vi.fn();
    leaves.push(
      { getViewState: () => ({ type: "empty" }) },
      { getViewState: () => ({ type: "tourmaline-pdf", state: { file: "x.pdf" } }), setEphemeralState },
    );
    await links.openPdf(file, "#hl=hl-k3f9x2");
    expect(setEphemeralState).toHaveBeenCalledWith({ subpath: "#hl=hl-k3f9x2", focus: true });
    await links.openNote({ path: "n.md", line: 7, count: 1 });
    expect(opened[1]).toEqual(["n.md", { active: true, eState: { line: 7 } }]);
  });
});

describe("cropsFor", () => {
  const view: PdfRect = [0, 0, 612, 792];
  const line = (x0: number, y: number, x1: number) => ({ bbox: [x0, y, x1, y + 10] as PdfRect });
  const page = (lines: CropPage["lines"] = [], rotation = 0): CropPage => ({ view, rotation, lines });

  it("shows whole lines around a few words", () => {
    const lines = [line(50, 700, 290), line(50, 688, 290), line(320, 700, 560)];
    const [crop, ...more] = cropsFor("highlight", [[0, 100, 700, 140, 710]], () => page(lines));
    expect(more).toEqual([]);
    // (Down to the line below, not into it.)
    expect(crop.rect).toEqual([42, 698, 298, 716]);
    expect(crop.marks).toEqual([[100, 700, 140, 710]]);
  });

  it("gives each column and page its own part", () => {
    const rects: PageRect[] = [
      [0, 50, 80, 290, 90],
      [0, 50, 68, 290, 78],
      [0, 320, 700, 560, 710],
      [1, 50, 700, 290, 710],
    ];
    const crops = cropsFor("highlight", rects, () => page());
    expect(crops.map((c) => [c.page, c.marks.length])).toEqual([[0, 2], [0, 1], [1, 1]]);
    expect(crops[0].rect).toEqual([42, 62, 298, 96]);
  });

  it("keeps a raised item in its line", () => {
    const rects: PageRect[] = [[0, 50, 700, 100, 710], [0, 100, 704, 106, 711], [0, 106, 700, 200, 710]];
    expect(cropsFor("highlight", rects, () => page())).toHaveLength(1);
  });

  it("keeps to the page, whatever the vault says", () => {
    const rects: PageRect[] = [[0, -1e9, 780, 1e9, 1e9], [0, 700, 100, 650, 110], [0, 5, 5, 5, 9], [9, 0, 0, 10, 10]];
    const crops = cropsFor("area", rects, (p) => (p === 0 ? page() : undefined));
    expect(crops).toEqual([{ page: 0, rect: [0, 774, 612, 792], marks: [[0, 780, 612, 792]] }]);
    expect(cropsFor("highlight", Array.from({ length: 50 }, (_, i): PageRect => [i, 0, 0, 10, 10]), () => page())).toHaveLength(12);
  });

  it("shows an area with a little around it, not its lines", () => {
    const [crop] = cropsFor("area", [[0, 100, 100, 200, 200]], () => page([line(50, 150, 560)]));
    expect(crop.rect).toEqual([94, 94, 206, 206]);
  });

  it("places the marks as the page is displayed", () => {
    const crop = { page: 0, rect: [100, 100, 300, 200] as PdfRect, marks: [[100, 150, 200, 200] as PdfRect] };
    const upright = { convertToViewportPoint: (x: number, y: number) => [x, 792 - y] };
    expect(placeCrop(crop, upright)).toEqual({ width: 200, height: 100, marks: [{ left: 0, top: 0, width: 50, height: 50 }] });
    const turned = { convertToViewportPoint: (x: number, y: number) => [y, x] };
    expect(placeCrop(crop, turned)).toEqual({ width: 100, height: 200, marks: [{ left: 50, top: 0, width: 50, height: 50 }] });
  });

  it("fills the note's width, up to twice the page's size", () => {
    expect(cropScale([{ width: 250 }, { width: 500 }], 600)).toBeCloseTo(1.2);
    expect(cropScale([{ width: 100 }], 600)).toBeCloseTo(8 / 3);
    expect(cropWidth({ width: 250 }, [{ width: 250 }, { width: 500 }])).toEqual({ width: "50%", maxWidth: (250 * 8) / 3 });
  });
});

describe("Papers", () => {
  const file = { path: "x.pdf", stat: { size: 1, mtime: 1 } } as TFile;
  const paper = () => {
    const destroy = vi.fn();
    return { destroy, value: { pdf: { loadingTask: { destroy } }, work: {} } as unknown as Paper };
  };
  afterEach(() => void vi.useRealTimers());

  it("opens a PDF once for all its embeds, and closes it a while after the last", async () => {
    vi.useFakeTimers();
    const p = paper();
    const open = vi.fn(async () => p.value);
    const papers = new Papers(open);
    await Promise.all([papers.use(file, document, async () => 1), papers.use(file, document, async () => 2)]);
    await vi.advanceTimersByTimeAsync(15_000);
    await papers.use(file, document, async () => 3);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(open).toHaveBeenCalledTimes(1);
    expect(p.destroy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(p.destroy).toHaveBeenCalledTimes(1);
    await papers.use(file, document, async () => 4);
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("opens a few at a time, each of them in the end", async () => {
    const done: (() => void)[] = [];
    const open = vi.fn(() => new Promise<Paper>((resolve, reject) => void done.push(() => (done.length === 2 ? reject(new Error("x")) : resolve(paper().value)))));
    const papers = new Papers(open);
    const all = Promise.allSettled(Array.from({ length: 8 }, (_, i) => papers.use({ path: `${i}.pdf`, stat: file.stat } as TFile, document, async () => i)));
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(3));
    for (let i = 0; i < 8; i++) {
      await vi.waitFor(() => expect(done.length).toBeGreaterThan(i));
      await new Promise((r) => setTimeout(r));
      expect(open.mock.calls.length).toBe(Math.min(8, i + 3));
      done[i]();
    }
    expect((await all).length).toBe(8);
    expect(open).toHaveBeenCalledTimes(8);
    papers.clear();
  });

  it("gives a paper the id it has now, though it was opened under another", async () => {
    let now = "a";
    const value = { ...paper().value, work: { workId: "a", fileId: "f" } };
    const papers = new Papers(async () => value, () => now);
    expect(await papers.use(file, document, async ({ work }) => work.workId)).toBe("a");
    now = "b";
    expect(await papers.use(file, document, async ({ work }) => work)).toEqual({ workId: "b", fileId: "f" });
    papers.clear();
  });

  it("tries again what couldn't be opened, and closes everything on unload", async () => {
    const p = paper();
    const open = vi.fn(async () => p.value).mockRejectedValueOnce(new Error("damaged"));
    const papers = new Papers(open);
    await expect(papers.use(file, document, async () => 1)).rejects.toThrow("damaged");
    expect(await papers.use(file, document, async () => 2)).toBe(2);
    papers.clear();
    await vi.waitFor(() => expect(p.destroy).toHaveBeenCalledTimes(1));
  });
});
