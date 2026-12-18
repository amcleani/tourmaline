import { act, renderHook, waitFor } from "@testing-library/react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { NewAnnotation } from "../src/annotations/types";
import { AnnotationHistory, useAnnotations } from "../src/annotations/useAnnotations";
import { setLibraryBackend } from "../src/platform";
import { sha256Hex } from "../src/util/hash";
import type { LibraryChange } from "../src/platform/memoryLibrary";
import { VaultLibrary } from "../src/store/vaultLibrary";
import { MemoryFs } from "./memoryFs";
import {
  mergeWork,
  parseWork,
  serialiseWork,
  workIdFor,
  type StoredAnnotation,
  type WorkData,
} from "../src/store/workData";

/** A PDF's file id: the SHA-256 of these bytes. */
const pdf = (text: string) => sha256Hex(new TextEncoder().encode(text));
const SAMPLE_A =
  "Grounding generalizations. Some propositions are true, and it is true that some propositions are true. Each of these facts looks like an impeccable ground of the other. But they cannot both ground each other, since grounding is asymmetric. This paper explores two new diagnoses of this much discussed puzzle, using higher-order logic.";
const SAMPLE_B =
  "A completely different paper about the history of medieval trade routes in the Mediterranean, the ships that sailed them, and the merchants of Genoa and Venice who financed the voyages and kept careful records of every cargo they carried.";

function newHighlight(workId: string, fileId: string, quote = "a passage"): NewAnnotation {
  return {
    workId,
    fileId,
    kind: "highlight",
    categoryId: "default-1",
    colour: null,
    note: "",
    quote,
    prefix: null,
    suffix: null,
    placement: { page: 2, geometry: { rects: [[2, 10, 10, 100, 20]] }, textStart: 5, textEnd: 14, status: "exact" },
    pageHashes: [{ page: 2, hash: "h2" }],
  };
}

describe("vault store", () => {
  it("knows a paper by its bytes after a rename, and keeps its annotations", async () => {
    const fs = new MemoryFs();
    const lib = new VaultLibrary(fs);
    const { workId, fileId } = await lib.identify(await pdf("paper one"), "Library/a.pdf");
    // Nothing is written for a paper without annotations.
    expect(fs.files.size).toBe(0);
    await lib.create(newHighlight(workId, fileId));
    await lib.rename("Library/a.pdf", "Library/b.pdf");

    // A new session (Obsidian restarted) reads it back.
    const again = new VaultLibrary(fs);
    expect(await again.identify(await pdf("paper one"), "Library/b.pdf")).toEqual({ workId, fileId });
    const list = await again.list(workId, fileId);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ quote: "a passage", workId, placement: { page: 2, status: "exact" } });
    const stored = parseWork((await fs.read(`.tourmaline/works/${workId}.json`))!);
    expect(stored.files[fileId].paths).toEqual(["Library/b.pdf"]);
    expect(stored.files[fileId].pageHashes).toEqual({ "2": "h2" });
  });

  it("gives a tab and an embed opening a new paper together the same work", async () => {
    const lib = new VaultLibrary(new MemoryFs());
    const file = await pdf("x");
    const [a, b] = await Promise.all([lib.identify(file, "x.pdf"), lib.identify(file, "x.pdf")]);
    expect(a).toEqual(b);
  });

  it("gives a new paper the same id on every device, so their first annotations merge", async () => {
    const file = await pdf("new paper");
    const here = await new VaultLibrary(new MemoryFs()).identify(file, "a.pdf");
    const there = await new VaultLibrary(new MemoryFs()).identify(file, "elsewhere/a.pdf");
    expect(here.workId).toBe(there.workId);
    expect(here.workId).toBe(workIdFor(file));
    expect(here.workId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });

  it("treats new bytes at a known path as a new version of its paper", async () => {
    const fs = new MemoryFs();
    const lib = new VaultLibrary(fs);
    const first = await lib.identify(await pdf("v1"), "p.pdf");
    await lib.create(newHighlight(first.workId, first.fileId));
    await lib.checkText(first, "p.pdf", SAMPLE_A);
    const next = new VaultLibrary(fs);
    const joined = await next.identify(await pdf("v2"), "p.pdf");
    expect(joined).toMatchObject({ workId: first.workId, unconfirmed: true });
    // A revision of the same paper keeps its annotations.
    const second = await next.checkText(joined, "p.pdf", `${SAMPLE_A} A paragraph added in the revision.`);
    expect(second).toEqual({ workId: first.workId, fileId: joined.fileId });
    expect(second.fileId).not.toBe(first.fileId);
    // Not placed on the new version yet: the frontend re-anchors it, from the old placement.
    const [a] = await lib.list(first.workId, second.fileId);
    expect(a.placement).toBeNull();
    expect(a.fallback).toMatchObject({ fileId: first.fileId, pageHash: "h2" });
  });

  it("gives another paper saved under a known name a paper of its own", async () => {
    const fs = new MemoryFs();
    const lib = new VaultLibrary(fs);
    const first = await lib.identify(await pdf("draft v1"), "draft.pdf");
    await lib.create(newHighlight(first.workId, first.fileId));
    await lib.checkText(first, "draft.pdf", SAMPLE_A);
    const joined = await lib.identify(await pdf("unrelated"), "draft.pdf");
    expect(joined.unconfirmed).toBe(true);
    const own = await lib.checkText(joined, "draft.pdf", SAMPLE_B);
    expect(own.workId).not.toBe(first.workId);
    expect(own.unconfirmed).toBeUndefined();
    expect(await lib.list(own.workId, own.fileId)).toEqual([]);
    // And it is known as itself from then on.
    expect(await lib.identify(joined.fileId, "draft.pdf")).toEqual(own);
  });

  it("finds a paper stored meanwhile under another version of its file", async () => {
    const fs = new MemoryFs();
    const lib = new VaultLibrary(fs);
    const [v1, v2] = [await pdf("v1"), await pdf("v2")];
    // Opened here without annotations, so known only to this library...
    const own = await lib.identify(v2, "p.pdf");
    // ...while the desktop app, which saw the older version, stores the paper.
    const desktop = new VaultLibrary(fs);
    const first = await desktop.identify(v1, "p.pdf");
    await desktop.create(newHighlight(first.workId, v1));
    const again = await lib.identify(v2, "p.pdf");
    expect(again).toEqual({ workId: first.workId, fileId: v2, unconfirmed: true });
    expect(own.workId).not.toBe(first.workId);
  });

  it("takes open views to the paper the desktop app stored meanwhile from another version", async () => {
    // The desktop app knows v1 only; the file was replaced by v2, opened here first.
    const meanwhile = async (sample: string) => {
      const fs = new MemoryFs();
      const lib = new VaultLibrary(fs);
      const [v1, v2] = [await pdf("v1"), await pdf("v2")];
      const own = await lib.checkText(await lib.identify(v2, "p.pdf"), "p.pdf", SAMPLE_A);
      const changes: LibraryChange[] = [];
      lib.subscribe((c) => changes.push(c));
      const desktop = new VaultLibrary(fs);
      const first = await desktop.identify(v1, "p.pdf");
      await desktop.create(newHighlight(first.workId, v1, "on v1"));
      await desktop.checkText(first, "p.pdf", sample);
      const joined = () => changes.filter((c) => c.kind === "joined");
      const works = () => [...fs.files.keys()].filter((p) => p.includes("/works/"));
      return { lib, own, first, v2, joined, works };
    };
    // On focus.
    let t = await meanwhile(SAMPLE_A);
    await t.lib.refresh();
    expect(t.joined()).toEqual([{ kind: "joined", from: t.own.workId, to: t.first.workId }]);
    expect((await t.lib.list(t.first.workId, t.v2)).map((a) => a.quote)).toEqual(["on v1"]);
    expect(await t.lib.identify(t.v2, "p.pdf")).toEqual({ workId: t.first.workId, fileId: t.v2 });
    await t.lib.refresh();
    expect(t.joined()).toHaveLength(1);
    // A view that hasn't gone over yet writes there too.
    expect((await t.lib.create(newHighlight(t.own.workId, t.v2))).workId).toBe(t.first.workId);
    expect(t.works()).toHaveLength(1);

    // Or when the first highlight is made, without that.
    t = await meanwhile(SAMPLE_A);
    expect((await t.lib.create(newHighlight(t.own.workId, t.v2))).workId).toBe(t.first.workId);
    expect(t.joined()).toHaveLength(1);
    expect(t.works()).toHaveLength(1);

    // Another paper under the same name stays one.
    t = await meanwhile(SAMPLE_B);
    await t.lib.refresh();
    expect((await t.lib.create(newHighlight(t.own.workId, t.v2))).workId).toBe(t.own.workId);
    expect(t.joined()).toEqual([]);
    expect(t.works()).toHaveLength(2);
  });

  it("records a rename made before the store was read", async () => {
    const fs = new MemoryFs();
    const first = new VaultLibrary(fs);
    const { workId, fileId } = await first.identify(await pdf("p"), "old.pdf");
    await first.create(newHighlight(workId, fileId));
    await new VaultLibrary(fs).rename("old.pdf", "new.pdf");
    expect(parseWork((await fs.read(`.tourmaline/works/${workId}.json`))!).files[fileId].paths).toEqual(["new.pdf"]);
  });

  it("sets a damaged work file aside and still opens the paper", async () => {
    const fs = new MemoryFs();
    const lib = new VaultLibrary(fs);
    const { workId, fileId } = await lib.identify(await pdf("p"), "p.pdf");
    await lib.create(newHighlight(workId, fileId));
    const path = `.tourmaline/works/${workId}.json`;
    fs.external(path, '{"format":1,"id":"');
    const warnings: string[] = [];
    const fresh = new VaultLibrary(fs, Date.now, (m) => warnings.push(m));
    expect(await fresh.list(workId, fileId)).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect([...fs.files.keys()].some((p) => p.startsWith(`${path}.damaged-`))).toBe(true);
    // The next annotation writes a good file again.
    await fresh.create(newHighlight(workId, fileId, "again"));
    expect(parseWork((await fs.read(path))!).annotations.map((a) => a.quote)).toEqual(["again"]);
  });

  it("keeps another program's change written at the same moment as its own", async () => {
    const fs = new MemoryFs();
    const lib = new VaultLibrary(fs);
    const { workId, fileId } = await lib.identify(await pdf("p"), "p.pdf");
    const mine = await lib.create(newHighlight(workId, fileId, "mine"));
    const path = `.tourmaline/works/${workId}.json`;
    fs.afterWrite = (written) => {
      if (written !== path) return;
      fs.afterWrite = null;
      const theirs = parseWork(fs.files.get(path)!.data as string);
      theirs.annotations = theirs.annotations.filter((a) => a.id === mine.id);
      theirs.annotations.push({ ...theirs.annotations[0], id: "theirs", blockId: "hl-theirs", quote: "theirs" });
      fs.external(path, serialiseWork(theirs));
    };
    await lib.create(newHighlight(workId, fileId, "second"));
    const stored = parseWork((await fs.read(path))!).annotations.map((a) => a.quote).sort();
    expect(stored).toEqual(["mine", "second", "theirs"]);
  });

  it("refuses to edit an annotation deleted meanwhile", async () => {
    const lib = new VaultLibrary(new MemoryFs());
    const { workId, fileId } = await lib.identify(await pdf("p"), "p.pdf");
    const a = await lib.create(newHighlight(workId, fileId));
    await lib.delete(a.id);
    await expect(lib.update(a.id, fileId, { categoryId: null, colour: null, note: "late" })).rejects.toThrow(/deleted/);
  });

  it("edits, deletes and restores, telling every listener", async () => {
    const lib = new VaultLibrary(new MemoryFs());
    const changes: LibraryChange[] = [];
    lib.subscribe((c) => changes.push(c));
    const { workId, fileId } = await lib.identify(await pdf("p"), "p.pdf");
    const a = await lib.create(newHighlight(workId, fileId));
    expect(a.blockId).toMatch(/^hl-[a-z0-9]{6}$/);
    const edited = await lib.update(a.id, fileId, { categoryId: "default-2", colour: null, note: "why $x$" });
    expect(edited).toMatchObject({ categoryId: "default-2", note: "why $x$" });
    await lib.delete(a.id);
    expect(await lib.list(workId, fileId)).toEqual([]);
    expect((await lib.restore(a.id, fileId)).note).toBe("why $x$");
    expect(await lib.list(workId, fileId)).toHaveLength(1);
    expect(changes.every((c) => c.kind === "annotations" && c.workId === workId)).toBe(true);
    expect(changes.length).toBe(4);
  });

  it("merges a change another program wrote, and tells the views", async () => {
    const fs = new MemoryFs();
    const lib = new VaultLibrary(fs);
    const { workId, fileId } = await lib.identify(await pdf("p"), "p.pdf");
    const mine = await lib.create(newHighlight(workId, fileId, "mine"));

    // The desktop app (or a sync) adds one and edits ours, from its own copy.
    const path = `.tourmaline/works/${workId}.json`;
    const theirs = parseWork((await fs.read(path))!);
    const other = { ...theirs.annotations[0], id: "other", blockId: "hl-other1", quote: "theirs", modified: Date.now() + 10_000 };
    theirs.annotations[0] = { ...theirs.annotations[0], note: "edited there", modified: Date.now() + 10_000 };
    theirs.annotations.push(other);
    await fs.write(path, serialiseWork(theirs));

    const changes: LibraryChange[] = [];
    lib.subscribe((c) => changes.push(c));
    await lib.refresh();
    expect(changes).toEqual([{ kind: "annotations", workId }]);
    const list = await lib.list(workId, fileId);
    expect(list.map((a) => a.quote).sort()).toEqual(["mine", "theirs"]);
    expect(list.find((a) => a.id === mine.id)?.note).toBe("edited there");
  });

  it("keeps categories in the vault", async () => {
    const fs = new MemoryFs();
    const lib = new VaultLibrary(fs);
    const [first, second, ...rest] = await lib.listCategories();
    await expect(lib.saveCategories([{ ...first, hotkey: 2 }, second, ...rest])).rejects.toThrow(/same key/);
    await lib.saveCategories([{ ...first, name: " Gold " }, second]);
    const read = await new VaultLibrary(fs).listCategories();
    expect(read.filter((c) => !c.deleted).map((c) => c.name)).toEqual(["Gold", second.name]);
    expect(read.filter((c) => c.deleted)).toHaveLength(rest.length);
  });

  it("stores an area's picture beside the work", async () => {
    const fs = new MemoryFs();
    const lib = new VaultLibrary(fs);
    const { workId, fileId } = await lib.identify(await pdf("p"), "p.pdf");
    const a = await lib.create({ ...newHighlight(workId, fileId), kind: "area", quote: null });
    expect(await lib.saveAttachment(a.id, new Uint8Array([1, 2, 3]))).toBe(`attachments/${a.id}.png`);
    expect([...(await lib.readAttachment(a.id))]).toEqual([1, 2, 3]);
    expect((await lib.list(workId, fileId))[0].imagePath).toBe(`attachments/${a.id}.png`);
  });
});

describe("mergeWork", () => {
  const base = (over: Partial<StoredAnnotation> = {}): StoredAnnotation => ({
    id: "a",
    kind: "highlight",
    categoryId: null,
    colour: null,
    note: "",
    quote: "q",
    prefix: null,
    suffix: null,
    imagePath: null,
    blockId: "hl-aaaaaa",
    source: "tourmaline",
    created: 1,
    updated: 1,
    modified: 1,
    deleted: false,
    placements: {},
    ...over,
  });
  const work = (annotations: StoredAnnotation[], files: WorkData["files"] = {}): WorkData => ({
    format: 1,
    id: "w",
    files,
    annotations,
  });

  it("keeps the newer copy of each annotation, deletions too", () => {
    const merged = mergeWork(
      work([base({ note: "old" }), base({ id: "b", modified: 5, deleted: true })]),
      work([base({ note: "new", modified: 2 }), base({ id: "b", modified: 3, note: "edited before the delete" })]),
    );
    expect(merged.annotations.find((a) => a.id === "a")?.note).toBe("new");
    expect(merged.annotations.find((a) => a.id === "b")?.deleted).toBe(true);
  });

  it("joins placements, files and paths", () => {
    const p = (placedAt: number, page: number) => ({
      page,
      geometry: { rects: [] },
      textStart: null,
      textEnd: null,
      status: "exact" as const,
      placedAt,
    });
    const merged = mergeWork(
      work([base({ placements: { f1: p(1, 1), f2: p(5, 2) } })], { f1: { paths: ["a.pdf"], pageHashes: { "1": "x" } } }),
      work([base({ placements: { f2: p(3, 9), f3: p(1, 3) } })], {
        f1: { paths: ["b.pdf"], pageHashes: { "1": "y", "2": "z" } },
      }),
    );
    expect(Object.keys(merged.annotations[0].placements).sort()).toEqual(["f1", "f2", "f3"]);
    expect(merged.annotations[0].placements.f2.page).toBe(2);
    expect(merged.files.f1).toEqual({ paths: ["a.pdf", "b.pdf"], pageHashes: { "1": "x", "2": "z" } });
  });
});

describe("several views of one paper", () => {
  afterEach(() => setLibraryBackend(null));

  it("show each other's changes at once, and share one undo history", async () => {
    const lib = new VaultLibrary(new MemoryFs());
    setLibraryBackend(lib);
    const { workId, fileId } = await lib.identify(await pdf("p"), "p.pdf");
    const a = await lib.create(newHighlight(workId, fileId, "one"));
    const doc = { workId, fileId, pdf: {} as PDFDocumentProxy };
    const history = new AnnotationHistory();
    const onError = vi.fn();
    const tab = renderHook(() => useAnnotations(doc, onError, { history }));
    const embed = renderHook(() => useAnnotations(doc, onError, { history }));
    await waitFor(() => expect(tab.result.current.annotations).toHaveLength(1));
    await waitFor(() => expect(embed.result.current.annotations).toHaveLength(1));

    // Deleted in the embed: gone from the tab too.
    await act(() => embed.result.current.remove(a.id));
    await waitFor(() => expect(tab.result.current.annotations).toHaveLength(0));

    // A note saved late in the tab (its popover closing) doesn't bring it back.
    await act(() => tab.result.current.edit(a, { note: "late" }));
    expect(tab.result.current.annotations).toHaveLength(0);

    // Undone in the tab: back in both.
    expect(tab.result.current.canUndo).toBe(true);
    await act(async () => void (await tab.result.current.undo()));
    await waitFor(() => expect(embed.result.current.annotations.map((x) => x.id)).toEqual([a.id]));
    expect(tab.result.current.annotations.map((x) => x.id)).toEqual([a.id]);
    expect(onError).not.toHaveBeenCalled();
  });

  /** One view of a paper with one annotation, and the store another program changes it through. */
  async function oneView() {
    const fs = new MemoryFs();
    const lib = new VaultLibrary(fs);
    setLibraryBackend(lib);
    const { workId, fileId } = await lib.identify(await pdf("p"), "p.pdf");
    const a = await lib.create(newHighlight(workId, fileId));
    const other = new VaultLibrary(fs);
    await other.identify(fileId, "p.pdf");
    const doc = { workId, fileId, pdf: {} as PDFDocumentProxy };
    const onError = vi.fn();
    const view = renderHook(({ open }) => useAnnotations(open ? doc : null, onError), { initialProps: { open: true } });
    await waitFor(() => expect(view.result.current.loaded).toBe(true));
    const now = () => view.result.current.annotations.find((x) => x.id === a.id);
    return { lib, other, a, fileId, view, now, onError };
  }

  it("undo only what they changed, not what another program wrote meanwhile", async () => {
    const { lib, other, a, fileId, view, now } = await oneView();
    await act(() => view.result.current.edit(a, { categoryId: "default-2" }));
    await other.refresh();
    await other.update(a.id, fileId, { categoryId: "default-2", colour: null, note: "written elsewhere" });
    await act(() => lib.refresh());
    await act(async () => void (await view.result.current.undo()));
    expect(now()).toMatchObject({ categoryId: "default-1", note: "written elsewhere" });
    await act(async () => void (await view.result.current.redo()));
    expect(now()).toMatchObject({ categoryId: "default-2", note: "written elsewhere" });

    // The same field changed there since: that stands, and the highlight too.
    await act(() => view.result.current.edit(now()!, { note: "mine" }));
    await other.refresh();
    await other.update(a.id, fileId, { categoryId: "default-2", colour: null, note: "theirs" });
    // (Even before this view has heard of it.)
    await act(async () => void (await view.result.current.undo()));
    expect(now()).toMatchObject({ note: "theirs" });
    expect(view.result.current.canRedo).toBe(false);
  });

  it("show an annotation deleted here and undone elsewhere, once opened again", async () => {
    const { lib, other, a, fileId, view, now } = await oneView();
    await act(() => view.result.current.remove(a.id));
    expect(now()).toBeUndefined();
    view.rerender({ open: false });
    await other.refresh();
    await other.restore(a.id, fileId);
    // (Read while no view of it was open, as the desktop app does when opening it.)
    await lib.refresh();
    lib.subscribe = () => () => {};
    view.rerender({ open: true });
    await waitFor(() => expect(now()).toBeDefined());
  });

  it("keep the undo history when undoing before the annotations are read", async () => {
    const { lib, a, view, now, onError } = await oneView();
    await act(() => view.result.current.edit(a, { note: "one" }));
    await act(() => view.result.current.edit(a, { note: "two" }));
    view.rerender({ open: false });
    const list = lib.list.bind(lib);
    vi.spyOn(lib, "list").mockImplementation(async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return list(...args);
    });
    view.rerender({ open: true });
    expect(view.result.current.annotations).toEqual([]);
    await act(async () => void (await view.result.current.undo()));
    expect(now()?.note).toBe("one");
    expect(view.result.current.canUndo).toBe(true);

    // Nor when they can't be read.
    vi.spyOn(lib, "list").mockRejectedValueOnce(new Error("locked"));
    await act(async () => void (await view.result.current.undo()));
    expect(onError).toHaveBeenCalled();
    await act(async () => void (await view.result.current.undo()));
    expect(now()?.note).toBe("");
  });
});
