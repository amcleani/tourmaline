import { renderHook, waitFor } from "@testing-library/react";
import type { Category, NewAnnotation } from "../src/annotations/types";
import { deleteAnnotation, listAnnotations, onLibraryChange } from "../src/platform";
import { DEFAULT_CATEGORIES, type LibraryChange } from "../src/platform/memoryLibrary";
import { mergeCategories, parseCategories } from "../src/store/categoriesData";
import { DesktopSync, type LocalLibrary } from "../src/store/desktopSync";
import { patchFor, resolveDuplicateImports, type LocalWork, type WorkPatch } from "../src/store/syncPlan";
import { useVaultSync } from "../src/store/useVaultSync";
import { VaultLibrary } from "../src/store/vaultLibrary";
import {
  FORMAT,
  mergeWork,
  parseWork,
  sameWork,
  serialiseWork,
  viewOn,
  workIdFor,
  type CategoriesData,
  type StoredAnnotation,
  type WorkData,
} from "../src/store/workData";
import { MemoryFs } from "./memoryFs";

const FILE_A = "a".repeat(64);
const FILE_B = "b".repeat(64);
const FILE_C = "c".repeat(64);
const SAMPLE =
  "Grounding generalizations. Some propositions are true, and it is true that some propositions are true. Each of these facts looks like an impeccable ground of the other. But they cannot both ground each other, since grounding is asymmetric. This paper explores two new diagnoses of this much discussed puzzle.";
const OTHER_SAMPLE =
  "A completely different paper about the history of medieval trade routes in the Mediterranean, the ships that sailed them, and the merchants of Genoa and Venice who financed the voyages and kept careful records of every cargo they carried home.";
const WORKS = ".tourmaline/works/";

/** The desktop library as sync.rs has it: papers with ids of their own, changes checked against what was read. */
class Desktop implements LocalLibrary {
  works = new Map<string, LocalWork>();
  cats: CategoriesData = { format: FORMAT, modified: 0, categories: DEFAULT_CATEGORIES };
  pictures = new Set<string>();
  applied = 0;
  /** Runs once, after a paper has been read (an edit made meanwhile). */
  afterExport: (() => void) | null = null;
  private clock = 2_000_000_000_000;
  constructor(private fs: MemoryFs) {}

  open(id: string, file: string, path: string | null, textSample: string | undefined = SAMPLE) {
    const work = this.works.get(id) ?? { format: FORMAT, id, current: file, files: {}, annotations: [] };
    work.current = file;
    work.files[file] = { paths: path ? [path] : [], pageHashes: {}, ...(textSample !== undefined ? { textSample } : {}) };
    this.works.set(id, work);
    return id;
  }
  create(workId: string, file: string, over: Partial<StoredAnnotation> = {}): StoredAnnotation {
    const now = ++this.clock;
    const a: StoredAnnotation = {
      id: crypto.randomUUID(),
      kind: "highlight",
      categoryId: "default-1",
      colour: null,
      note: "",
      quote: "from the desktop",
      prefix: null,
      suffix: null,
      imagePath: null,
      blockId: `hl-${Math.random().toString(36).slice(2, 8).padEnd(6, "0")}`,
      source: "tourmaline",
      sourceNm: null,
      created: now,
      updated: now,
      modified: now,
      deleted: false,
      placements: { [file]: { page: 0, geometry: { rects: [[0, 1, 2, 3, 4]] }, textStart: 1, textEnd: 2, status: "exact", placedAt: now } },
      ...over,
    };
    this.works.get(workId)!.annotations.push(a);
    return a;
  }
  change(id: string, change: Partial<StoredAnnotation>) {
    const a = [...this.works.values()].flatMap((w) => w.annotations).find((x) => x.id === id)!;
    Object.assign(a, change, { modified: Math.max((this.clock += 10), a.modified + 1) });
  }
  live(workId: string) {
    return this.works.get(workId)!.annotations.filter((a) => !a.deleted);
  }

  async exportWork(workId: string) {
    const work = this.works.get(workId)!;
    if (!Object.values(work.files).some((f) => f.paths.length)) return null;
    const copy = structuredClone(work);
    this.afterExport?.();
    this.afterExport = null;
    return copy;
  }
  async foreignFiles(workId: string, ids: string[]) {
    return ids.filter((f) => [...this.works.values()].some((w) => w.id !== workId && f in w.files));
  }
  async applyWork(workId: string, patch: WorkPatch) {
    this.applied++;
    const work = this.works.get(workId)!;
    let changed = false;
    let stale = false;
    for (const [id, f] of Object.entries(patch.files)) {
      work.files[id] = work.files[id]
        ? { ...work.files[id], pageHashes: { ...f.pageHashes, ...work.files[id].pageHashes } }
        : structuredClone(f);
      changed = true;
    }
    for (const p of [...patch.annotations].sort((a, b) => Number(a.base === null) - Number(b.base === null))) {
      const all = [...this.works.values()].flatMap((w) => w.annotations.map((a) => ({ w, a })));
      const known = all.find((x) => x.a.id === p.annotation.id);
      if (known && known.w !== work) continue;
      if ((known?.a.modified ?? null) !== p.base) {
        stale = true;
        continue;
      }
      const key = p.annotation.sourceNm;
      if (key && work.annotations.some((a) => a.id !== p.annotation.id && a.sourceNm === key)) throw new Error("UNIQUE: source_nm");
      const a = known?.a ?? { ...structuredClone(p.annotation), placements: {} };
      if (!known) work.annotations.push(a);
      if (p.fields) Object.assign(a, structuredClone(p.annotation));
      for (const q of p.placements) a.placements[q.fileId] = structuredClone(q.placement);
      changed = true;
    }
    return { changed, stale };
  }
  async exchangeAttachments(ids: string[]) {
    for (const id of ids) {
      const path = `.tourmaline/attachments/${id}.png`;
      if (this.pictures.has(id)) await this.fs.writeBinary(path, new Uint8Array([1]));
      else if (this.fs.files.has(path)) this.pictures.add(id);
    }
  }
  async categories() {
    return structuredClone(this.cats);
  }
  async applyCategories(data: CategoriesData, base: number) {
    if (this.cats.modified !== base) return false;
    this.cats = structuredClone(data);
    return true;
  }
}

function highlight(workId: string, fileId: string, quote = "from Obsidian"): NewAnnotation {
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
    placement: { page: 2, geometry: { rects: [[2, 10, 10, 100, 20.123456789]] }, textStart: 5, textEnd: 14, status: "exact" },
    pageHashes: [{ page: 2, hash: "h2" }],
  };
}

/** A desktop app and an Obsidian plugin on one vault. */
function setUp() {
  const fs = new MemoryFs();
  const desktop = new Desktop(fs);
  const changes: LibraryChange[] = [];
  const reports: string[] = [];
  const start = () =>
    new DesktopSync(new VaultLibrary(fs, Date.now, (m) => reports.push(m)), desktop, {
      onChange: (c) => changes.push(c),
      report: (m) => reports.push(m),
    });
  const plugin = new VaultLibrary(fs);
  return { fs, desktop, changes, reports, sync: start(), start, plugin, works: () => [...fs.files.keys()].filter((p) => p.startsWith(WORKS)) };
}
const quotes = (list: { quote: string | null }[]) => list.map((a) => a.quote).sort();

describe("sharing a paper between the desktop app and Obsidian", () => {
  it("carries highlights, edits, deletions and undone deletions both ways", async () => {
    const { fs, desktop, sync, plugin, changes, works } = setUp();
    desktop.open("desktop-id", FILE_A, "Library/a.pdf");
    const mine = desktop.create("desktop-id", FILE_A);
    await sync.refresh(["desktop-id"]);
    // One file, named as the plugin would name the paper, not by the desktop's id.
    expect(works()).toEqual([`${WORKS}${workIdFor(FILE_A)}.json`]);

    const { workId } = await plugin.identify(FILE_A, "Library/a.pdf");
    expect(quotes(await plugin.list(workId, FILE_A))).toEqual(["from the desktop"]);
    const theirs = await plugin.create(highlight(workId, FILE_A));
    expect(changes).toEqual([]);
    await sync.refresh(["desktop-id"]);
    expect(changes).toEqual([{ kind: "annotations", workId: "desktop-id" }]);
    expect(quotes(desktop.live("desktop-id"))).toEqual(["from Obsidian", "from the desktop"]);

    // Edited in Obsidian, then in the desktop app: the later stands.
    await plugin.update(mine.id, FILE_A, { categoryId: "default-2", colour: null, note: "there" });
    await sync.refresh(["desktop-id"]);
    expect(desktop.live("desktop-id").find((a) => a.id === mine.id)).toMatchObject({ note: "there", categoryId: "default-2" });
    desktop.change(mine.id, { note: "here" });
    await sync.refresh(["desktop-id"]);
    await plugin.refresh();
    expect((await plugin.list(workId, FILE_A)).find((a) => a.id === mine.id)?.note).toBe("here");

    // Deleted in either: gone from both, and back in both once undone.
    desktop.change(theirs.id, { deleted: true });
    await sync.refresh(["desktop-id"]);
    await plugin.refresh();
    expect(quotes(await plugin.list(workId, FILE_A))).toEqual(["from the desktop"]);
    await plugin.delete(mine.id);
    await sync.refresh(["desktop-id"]);
    expect(desktop.live("desktop-id")).toEqual([]);
    await plugin.restore(mine.id, FILE_A);
    desktop.change(theirs.id, { deleted: false });
    await sync.refresh(["desktop-id"]);
    await plugin.refresh();
    expect(quotes(desktop.live("desktop-id"))).toEqual(["from Obsidian", "from the desktop"]);
    expect(await plugin.list(workId, FILE_A)).toHaveLength(2);
    expect(works()).toHaveLength(1);
    expect(sameWork(parseWork((await fs.read(works()[0]))!), { ...desktop.works.get("desktop-id")!, id: workId })).toBe(true);
  });

  it("tells Obsidian of the first highlight of a paper open there", async () => {
    const { desktop, sync, plugin } = setUp();
    const { workId } = await plugin.identify(FILE_A, "Library/a.pdf");
    expect(await plugin.list(workId, FILE_A)).toEqual([]);
    const seen: LibraryChange[] = [];
    plugin.subscribe((c) => seen.push(c));
    desktop.open("d", FILE_A, "Library/a.pdf");
    desktop.create("d", FILE_A);
    await sync.refresh(["d"]);
    await plugin.refresh();
    expect(seen).toEqual([{ kind: "annotations", workId }]);
    expect(await plugin.list(workId, FILE_A)).toHaveLength(1);
  });

  it("writes nothing when nothing changed, in a new session either", async () => {
    const { fs, desktop, sync, start, plugin, works } = setUp();
    desktop.open("d", FILE_A, "Library/a.pdf");
    desktop.create("d", FILE_A);
    await sync.refresh(["d"]);
    const { workId } = await plugin.identify(FILE_A, "Library/a.pdf");
    await plugin.create(highlight(workId, FILE_A));
    await sync.refresh(["d"]);
    const before = fs.files.get(works()[0])!.mtime;
    desktop.applied = 0;
    await sync.refresh(["d"]);
    await start().refresh(["d"]);
    await plugin.refresh();
    expect(fs.files.get(works()[0])!.mtime).toBe(before);
    expect(desktop.applied).toBe(0);
  });

  it("gives no file to a paper without annotations, or with only deleted ones, or outside the vault", async () => {
    const { fs, desktop, sync } = setUp();
    desktop.open("none", FILE_A, "a.pdf");
    desktop.open("deleted", FILE_B, "b.pdf");
    desktop.change(desktop.create("deleted", FILE_B).id, { deleted: true });
    desktop.open("outside", FILE_C, null);
    desktop.create("outside", FILE_C);
    await sync.refresh(["none", "deleted", "outside"]);
    expect(fs.files.size).toBe(0);
  });

  it("loses nothing when both had annotations before they were ever shared", async () => {
    const { desktop, sync, plugin } = setUp();
    const { workId } = await plugin.identify(FILE_A, "Library/a.pdf");
    await plugin.create(highlight(workId, FILE_A));
    const gone = await plugin.create(highlight(workId, FILE_A, "deleted in Obsidian"));
    await plugin.delete(gone.id);
    desktop.open("d", FILE_A, "Library/a.pdf");
    desktop.create("d", FILE_A);
    desktop.change(desktop.create("d", FILE_A, { quote: "deleted here" }).id, { deleted: true });
    await sync.refresh(["d"]);
    await plugin.refresh();
    expect(quotes(desktop.live("d"))).toEqual(["from Obsidian", "from the desktop"]);
    expect(quotes(await plugin.list(workId, FILE_A))).toEqual(["from Obsidian", "from the desktop"]);
    expect(desktop.works.get("d")!.annotations).toHaveLength(4);
  });

  it("finds a paper by any of its versions, whatever its file is called", async () => {
    const { fs, desktop, sync, works } = setUp();
    const stored: WorkData = { format: FORMAT, id: "4f3b0563-7404-4731-bc0d-9ac6a2965080", files: {}, annotations: [] };
    stored.files[FILE_A] = { paths: ["a.pdf"], pageHashes: {}, textSample: SAMPLE };
    fs.external(`${WORKS}${stored.id}.json`, serialiseWork(stored));
    desktop.open("d", FILE_A, "a.pdf");
    desktop.open("d", FILE_B, "a.pdf");
    desktop.create("d", FILE_B);
    await sync.refresh(["d"]);
    expect(works()).toEqual([`${WORKS}${stored.id}.json`]);
    const now = parseWork((await fs.read(works()[0]))!);
    expect(Object.keys(now.files).sort()).toEqual([FILE_A, FILE_B]);
    expect(now.annotations).toHaveLength(1);
  });

  it("says under which ids the vault has a paper, one just annotated included, and takes in closed papers only if it has them", async () => {
    const { desktop, sync, plugin, works } = setUp();
    desktop.open("d", FILE_A, "a.pdf");
    expect(await sync.storedAs("d")).toEqual([]);
    desktop.create("d", FILE_A);
    sync.touched("d");
    expect(await sync.storedAs("d")).toEqual([workIdFor(FILE_A)]);
    // The plugin has its two versions as two papers: the one open now first.
    const { workId } = await plugin.identify(FILE_B, "b.pdf");
    await plugin.create(highlight(workId, FILE_B));
    desktop.open("d", FILE_B, "b.pdf");
    expect(await sync.storedAs("d")).toEqual([workIdFor(FILE_B), workIdFor(FILE_A)]);
    expect(desktop.live("d")).toHaveLength(1);
    await sync.stored("d");
    expect(desktop.live("d")).toHaveLength(2);

    desktop.open("alone", FILE_C, "c.pdf", OTHER_SAMPLE);
    desktop.create("alone", FILE_C);
    await sync.stored("alone");
    expect(works()).toHaveLength(2);
  });

  it("says once that the vault can't be read for papers that aren't open, and goes on", async () => {
    const { desktop, sync, reports } = setUp();
    desktop.open("d", FILE_A, "a.pdf");
    desktop.create("d", FILE_A);
    vi.spyOn(desktop, "exportWork").mockRejectedValue(new Error("the drive is away"));
    for (const id of ["d", "another"]) await expect(sync.stored(id)).resolves.toBeUndefined();
    expect(reports.filter((r) => r.includes("the drive is away"))).toHaveLength(1);
  });

  it("takes a new version at the same path for the same paper only if its text looks like it", async () => {
    const paper = async (sample: string | undefined) => {
      const { desktop, sync, plugin, works } = setUp();
      const known = await plugin.identify(FILE_A, "Library/a.pdf");
      await plugin.create(highlight(known.workId, FILE_A));
      await plugin.checkText(known, "Library/a.pdf", SAMPLE);
      // The desktop app only ever saw the new one (and another case of the path).
      desktop.open("d", FILE_B, "library/A.pdf", sample);
      if (sample === undefined) delete desktop.works.get("d")!.files[FILE_B].textSample;
      desktop.create("d", FILE_B);
      await sync.refresh(["d"]);
      return { files: works().length, live: desktop.live("d").length };
    };
    expect(await paper(`${SAMPLE} And a paragraph added later.`)).toEqual({ files: 1, live: 2 });
    expect(await paper(OTHER_SAMPLE)).toEqual({ files: 2, live: 1 });
    // Not read yet: nothing is decided, so nothing is written.
    expect(await paper(undefined)).toEqual({ files: 1, live: 1 });
  });

  it("keeps two papers of the plugin apart that the desktop app has as one", async () => {
    const { desktop, sync, plugin, works } = setUp();
    const a = await plugin.identify(FILE_A, "a.pdf");
    const b = await plugin.identify(FILE_B, "b.pdf");
    await plugin.create(highlight(a.workId, FILE_A, "on a"));
    const onB = await plugin.create(highlight(b.workId, FILE_B, "on b"));
    desktop.open("d", FILE_A, "a.pdf");
    desktop.open("d", FILE_B, "b.pdf");
    desktop.create("d", FILE_A, { quote: "new on a" });
    await sync.refresh(["d"]);
    expect(quotes(desktop.live("d"))).toEqual(["new on a", "on a", "on b"]);
    desktop.change(onB.id, { note: "edited" });
    await sync.refresh(["d"]);
    await plugin.refresh();
    expect(works()).toHaveLength(2);
    expect(quotes(await plugin.list(a.workId, FILE_A))).toEqual(["new on a", "on a"]);
    expect(await plugin.list(b.workId, FILE_B)).toMatchObject([{ quote: "on b", note: "edited" }]);
  });

  it("keeps two papers of the desktop app apart that the plugin has as one", async () => {
    const { desktop, sync, plugin, works } = setUp();
    const first = await plugin.identify(FILE_A, "a.pdf");
    await plugin.create(highlight(first.workId, FILE_A, "on a"));
    await plugin.checkText(first, "a.pdf", SAMPLE);
    const next = await plugin.checkText(await plugin.identify(FILE_B, "a.pdf"), "a.pdf", SAMPLE);
    expect(next.workId).toBe(first.workId);
    const onB = await plugin.create(highlight(first.workId, FILE_B, "on b"));
    const imported = { sourceNm: "nm:okular-1", source: "imported" as const, created: 5, updated: 5 };
    desktop.open("one", FILE_A, "old/a.pdf");
    desktop.create("one", FILE_A, { ...imported, quote: "imported" });
    desktop.open("two", FILE_B, "a.pdf");
    desktop.create("two", FILE_B, { ...imported, quote: "imported" });
    for (let i = 0; i < 2; i++) await sync.refresh(["one", "two"]);
    expect(quotes(desktop.live("one"))).toEqual(["imported", "on a"]);
    expect(quotes(desktop.live("two"))).toEqual(["imported", "on b"]);
    expect(desktop.live("two").some((a) => a.id === onB.id)).toBe(true);
    expect(works()).toHaveLength(1);
  });

  it("copies an area's picture to the side that lacks it", async () => {
    const { fs, desktop, sync, plugin } = setUp();
    desktop.open("d", FILE_A, "a.pdf");
    const mine = desktop.create("d", FILE_A, { kind: "area", quote: null });
    desktop.change(mine.id, { imagePath: `attachments/${mine.id}.png` });
    desktop.pictures.add(mine.id);
    const { workId } = await plugin.identify(FILE_A, "a.pdf");
    const theirs = await plugin.create({ ...highlight(workId, FILE_A), kind: "area", quote: null });
    await plugin.saveAttachment(theirs.id, new Uint8Array([2]));
    await sync.refresh(["d"]);
    expect(desktop.pictures.has(theirs.id)).toBe(true);
    expect(desktop.live("d").find((a) => a.id === theirs.id)?.imagePath).toBe(`attachments/${theirs.id}.png`);
    expect(fs.files.has(`.tourmaline/attachments/${mine.id}.png`)).toBe(true);
  });

  it("writes an area's picture before the file that says it has one", async () => {
    const { fs, desktop, sync } = setUp();
    desktop.open("d", FILE_A, "a.pdf");
    const mine = desktop.create("d", FILE_A, { kind: "area", quote: null });
    desktop.change(mine.id, { imagePath: `attachments/${mine.id}.png` });
    desktop.pictures.add(mine.id);
    const there: boolean[] = [];
    fs.afterWrite = (path) => path.startsWith(WORKS) && there.push(fs.files.has(`.tourmaline/attachments/${mine.id}.png`));
    await sync.refresh(["d"]);
    expect(there).toEqual([true]);
  });

  it("takes in the rest when a picture can't be copied or an entry can't be used", async () => {
    const { fs, desktop, sync, plugin, reports, works } = setUp();
    const { workId } = await plugin.identify(FILE_A, "a.pdf");
    await plugin.create(highlight(workId, FILE_A, "good"));
    const area = await plugin.create({ ...highlight(workId, FILE_A, "area"), kind: "area" });
    await plugin.saveAttachment(area.id, new Uint8Array([2]));
    const work = parseWork((await fs.read(works()[0]))!);
    work.annotations.push({ ...work.annotations[1], id: "../evil", blockId: "hl-aaaaaa" });
    fs.external(works()[0], serialiseWork(work));
    const asked: string[][] = [];
    desktop.exchangeAttachments = async (ids) => {
      asked.push(ids);
      throw new Error("the disk is full");
    };
    desktop.open("d", FILE_A, "a.pdf");
    for (let i = 0; i < 2; i++) await sync.refresh(["d"]);
    expect(asked[0]).toEqual([area.id]);
    expect(quotes(desktop.live("d"))).toEqual(["area", "good"]);
    expect(reports).toEqual([expect.stringMatching(/picture.*disk is full/)]);
  });

  it("removes a second copy of an import without its PDF object, which is the kept one's", async () => {
    const { desktop, sync, plugin } = setUp();
    const imported = (d: Desktop, work: string) => {
      const a = d.create(work, FILE_A, { source: "imported", sourceNm: "nm:okular-1", created: 5, updated: 5 });
      a.placements[FILE_A].pdfRef = "9R";
      return a;
    };
    desktop.open("d", FILE_A, "a.pdf");
    const mine = imported(desktop, "d");
    await sync.refresh(["d"]);
    // Another computer, which imported it as well.
    const { fs } = setUp();
    const there = new Desktop(fs);
    there.open("w", FILE_A, "a.pdf");
    const theirs = imported(there, "w");
    const { workId } = await plugin.identify(FILE_A, "a.pdf");
    await plugin.exchange(workId, { ...there.works.get("w")!, id: workId });
    await sync.refresh(["d"]);
    const all = desktop.works.get("d")!.annotations;
    expect(all.map((a) => a.id).sort()).toEqual([mine.id, theirs.id].sort());
    expect(all.filter((a) => !a.deleted).map((a) => a.placements[FILE_A].pdfRef)).toEqual(["9R"]);
    expect(all.filter((a) => a.deleted).map((a) => a.placements[FILE_A].pdfRef)).toEqual([undefined]);
    // An older copy of it doesn't give it back.
    const old: WorkData = { ...there.works.get("w")!, id: "w" };
    const now: WorkData = { ...desktop.works.get("d")!, id: "w" };
    for (const merged of [mergeWork(old, now), mergeWork(now, old)]) {
      expect(merged.annotations.filter((a) => a.placements[FILE_A].pdfRef)).toHaveLength(1);
    }
  });

  it("takes in an edit made while it was exchanging at the next try", async () => {
    const { desktop, sync, plugin } = setUp();
    desktop.open("d", FILE_A, "a.pdf");
    const mine = desktop.create("d", FILE_A);
    await sync.refresh(["d"]);
    const { workId } = await plugin.identify(FILE_A, "a.pdf");
    await plugin.update(mine.id, FILE_A, { categoryId: null, colour: null, note: "there" });
    desktop.afterExport = () => desktop.change(mine.id, { note: "here, later" });
    await sync.refresh(["d"]);
    await plugin.refresh();
    expect(desktop.live("d")[0].note).toBe("here, later");
    expect((await plugin.list(workId, FILE_A))[0].note).toBe("here, later");
  });

  it("writes a change made here by itself, once for several", async () => {
    const { fs, desktop, sync, works } = setUp();
    desktop.open("d", FILE_A, "a.pdf");
    const write = vi.spyOn(fs, "write");
    for (let i = 0; i < 3; i++) {
      desktop.create("d", FILE_A);
      sync.touched("d");
    }
    expect(fs.files.size).toBe(0);
    await sync.flush();
    expect(parseWork((await fs.read(works()[0]))!).annotations).toHaveLength(3);
    expect(write).toHaveBeenCalledTimes(1);
    // Nothing more once the vault is no longer the chosen one.
    desktop.create("d", FILE_A);
    sync.touched("d");
    sync.stop();
    await sync.flush();
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("says on opening whether the paper's annotations changed", async () => {
    const { desktop, sync, plugin, changes } = setUp();
    const { workId } = await plugin.identify(FILE_A, "a.pdf");
    await plugin.create(highlight(workId, FILE_A));
    desktop.open("d", FILE_A, "a.pdf");
    expect(await sync.opening("d")).toBe(true);
    expect(changes).toEqual([]);
    expect(await sync.opening("d")).toBe(false);
  });
});

describe("files that can't be used", () => {
  it("sets a damaged one aside and writes the paper again", async () => {
    const { fs, desktop, sync, reports, works } = setUp();
    desktop.open("d", FILE_A, "a.pdf");
    desktop.create("d", FILE_A);
    const path = `${WORKS}${workIdFor(FILE_A)}.json`;
    fs.external(path, '{"format":1,"id":"');
    await sync.refresh(["d"]);
    expect(works().some((p) => p.startsWith(`${path}.damaged-`))).toBe(true);
    expect(parseWork((await fs.read(path))!).annotations).toHaveLength(1);
    expect(reports).toHaveLength(1);
  });

  it("waits for one that is being written", async () => {
    const { fs, desktop, sync, reports } = setUp();
    desktop.open("d", FILE_A, "a.pdf");
    const path = `${WORKS}${workIdFor(FILE_A)}.json`;
    fs.external(path, "");
    const whole: WorkData = { format: FORMAT, id: workIdFor(FILE_A), files: { [FILE_A]: { paths: ["a.pdf"], pageHashes: {} } }, annotations: [] };
    setTimeout(() => fs.external(path, serialiseWork(whole)), 100);
    desktop.create("d", FILE_A);
    await sync.refresh(["d"]);
    expect(reports).toEqual([]);
    expect(parseWork((await fs.read(path))!).annotations).toHaveLength(1);
  });

  it("leaves one from a newer Tourmaline exactly as it is, and says so once", async () => {
    const { fs, desktop, sync, reports, plugin, works } = setUp();
    const path = `${WORKS}4f3b0563-7404-4731-bc0d-9ac6a2965080.json`;
    const text = JSON.stringify({ format: FORMAT + 1, id: "4f3b0563-7404-4731-bc0d-9ac6a2965080", files: { [FILE_A]: {} }, annotations: "new" });
    fs.external(path, text);
    desktop.open("d", FILE_A, "a.pdf");
    desktop.create("d", FILE_A);
    for (let i = 0; i < 2; i++) await sync.refresh(["d"]);
    expect(reports).toEqual([expect.stringMatching(/newer version/)]);
    await expect(plugin.identify(FILE_A, "a.pdf")).rejects.toThrow(/newer version/);
    expect(works()).toEqual([path]);
    expect(await fs.read(path)).toBe(text);

    fs.external(".tourmaline/categories.json", JSON.stringify({ format: FORMAT + 1, categories: [] }));
    await expect(plugin.saveCategories(DEFAULT_CATEGORIES.slice(1))).rejects.toThrow(/newer version/);
  });

  it("reads only files of the right shape, and passes on only what the library can hold", () => {
    const good: WorkData = { format: FORMAT, id: "w", files: {}, annotations: [] };
    const a = new Desktop(new MemoryFs());
    a.open("w", FILE_A, "a.pdf");
    const annotation = a.create("w", FILE_A);
    const read = (change: object) => parseWork(JSON.stringify({ ...good, annotations: [{ ...annotation, ...change }] }));
    expect(read({}).annotations[0]).toEqual(annotation);
    // Placed, but nowhere: listed as not found in this version, with all its own data.
    const place = annotation.placements[FILE_A];
    const nowhere = read({ placements: { [FILE_A]: { ...place, geometry: { rects: [] } } } });
    expect(nowhere.annotations[0]).toEqual({
      ...annotation,
      placements: { [FILE_A]: { ...place, geometry: { rects: [] }, textStart: null, textEnd: null, status: "orphan" } },
    });
    expect(parseWork(serialiseWork(nowhere))).toEqual(nowhere);
    expect(viewOn(nowhere, nowhere.annotations[0], "another version").fallback).toBeNull();
    for (const bad of [{ id: 1 }, { modified: "now" }, { modified: 1e300 }, { note: {} }, { placements: [] }, { placements: { f: { page: 0 } } }]) {
      expect(() => read(bad)).toThrow(/not a Tourmaline file/);
    }
    for (const unusable of [{ id: "../x" }, { blockId: "hl-x\n%% tourmaline:end %%" }, { kind: "ink2" }, { colour: "url(x)" }]) {
      expect(patchFor(good, read(unusable))).toBeNull();
    }
    const far = read({ placements: { [FILE_A]: { ...annotation.placements[FILE_A], page: 2 ** 32 } } });
    expect(patchFor(good, far)?.annotations[0].placements).toEqual([]);
    const lost = read({ placements: { [FILE_A]: { ...annotation.placements[FILE_A], status: "lost" }, "../f": annotation.placements[FILE_A] } });
    expect(patchFor(good, lost)?.annotations[0].placements).toEqual([]);
  });
});

describe("merging", () => {
  it("gives the same whichever copy comes first, even for changes of the same moment", () => {
    const desktop = new Desktop(new MemoryFs());
    desktop.open("w", FILE_A, "a.pdf");
    const a = desktop.create("w", FILE_A);
    const copy = (change: Partial<StoredAnnotation>, hash: string): WorkData => ({
      format: FORMAT,
      id: "w",
      files: { [FILE_A]: { paths: [hash], pageHashes: { "0": hash }, textSample: hash } },
      annotations: [{ ...a, ...change }],
    });
    const one = copy({ note: "one" }, "x");
    const two = copy({ note: "two", placements: { [FILE_A]: { ...a.placements[FILE_A], page: 1 } } }, "y");
    expect(sameWork(mergeWork(one, two), mergeWork(two, one))).toBe(true);
    expect(mergeWork(one, copy({ deleted: true }, "x")).annotations[0].deleted).toBe(true);
    expect(sameWork(one, two)).toBe(false);
  });

  it("keeps the PDF object of an annotation placed again by a program that doesn't know it", () => {
    const desktop = new Desktop(new MemoryFs());
    desktop.open("w", FILE_A, "a.pdf");
    const a = desktop.create("w", FILE_A);
    const copy = (change: object): WorkData => ({
      format: FORMAT,
      id: "w",
      files: {},
      annotations: [{ ...a, placements: { [FILE_A]: { ...a.placements[FILE_A], ...change } } }],
    });
    const saved = copy({ pdfRef: "12R" });
    const placed = copy({ page: 4, placedAt: a.placements[FILE_A].placedAt + 1 });
    for (const merged of [mergeWork(saved, placed), mergeWork(placed, saved)]) {
      expect(merged.annotations[0].placements[FILE_A]).toMatchObject({ page: 4, pdfRef: "12R" });
      expect(sameWork(mergeWork(merged, placed), merged)).toBe(true);
    }
  });

  it("puts back a change another program wrote over", async () => {
    const fs = new MemoryFs();
    const plugin = new VaultLibrary(fs);
    const { workId } = await plugin.identify(FILE_A, "a.pdf");
    await plugin.create(highlight(workId, FILE_A, "one"));
    const path = `${WORKS}${workId}.json`;
    const older = (await fs.read(path))!;
    await plugin.create(highlight(workId, FILE_A, "two"));
    fs.external(path, older);
    await plugin.refresh();
    expect(quotes(parseWork((await fs.read(path))!).annotations)).toEqual(["one", "two"]);
  });

  it("keeps an annotation imported by two libraries once, with what the user did to it", () => {
    const base = new Desktop(new MemoryFs());
    base.open("w", FILE_A, "a.pdf");
    const make = (id: string, over: Partial<StoredAnnotation>) =>
      ({ ...base.create("w", FILE_A), id, source: "imported", sourceNm: "nm:x", created: 5, updated: 5, modified: 10, ...over }) as StoredAnnotation;
    const apply = (list: StoredAnnotation[]) => {
      const fixed = resolveDuplicateImports(list);
      expect(resolveDuplicateImports([...list].reverse())).toEqual(fixed);
      const now = list.map((a) => fixed.find((f) => f.id === a.id) ?? a);
      expect(resolveDuplicateImports(now)).toEqual([]);
      return now.filter((a) => !a.deleted).map((a) => [a.id, a.sourceNm]);
    };
    expect(apply([make("a", {}), make("b", {})])).toEqual([["a", "nm:x"]]);
    expect(apply([make("a", {}), make("b", { updated: 8, note: "mine" })])).toEqual([["b", "nm:x"]]);
    expect(apply([make("a", {}), make("b", { deleted: true })])).toEqual([]);
    // Changed in both: neither note is lost.
    expect(apply([make("a", { updated: 8, note: "one" }), make("b", { updated: 9, modified: 11, note: "two" })])).toEqual([
      ["a", null],
      ["b", "nm:x"],
    ]);
  });
});

describe("sharing the categories", () => {
  const list = (change: (c: Category) => Category) => DEFAULT_CATEGORIES.map(change);
  const named = (id: string, name: string) => list((c) => (c.id === id ? { ...c, name } : c));
  const extra = (id: string, hotkey: number | null): Category => ({ id, name: id, colour: "#123456", callout: "note", hotkey, deleted: false });
  const data = (modified: number, categories: Category[]): CategoriesData => ({ format: FORMAT, modified, categories });

  it("writes a file only once they differ from Tourmaline's own, and then follows either app", async () => {
    const { fs, desktop, sync, plugin, changes } = setUp();
    await sync.refresh([]);
    expect(fs.files.size).toBe(0);
    desktop.cats = data(0, named("default-1", "Quote"));
    await sync.refresh([]);
    await plugin.refresh();
    expect((await plugin.listCategories())[0].name).toBe("Quote");
    const mtime = fs.files.get(".tourmaline/categories.json")!.mtime;
    await sync.refresh([]);
    expect(fs.files.get(".tourmaline/categories.json")!.mtime).toBe(mtime);
    expect(changes).toEqual([]);

    await plugin.saveCategories([...(await plugin.listCategories()).slice(1), extra("mine", 1)]);
    await sync.refresh([]);
    expect(changes).toEqual([{ kind: "categories" }]);
    expect(desktop.cats.categories.map((c) => [c.id, c.deleted])).toContainEqual(["default-1", true]);
    expect(desktop.cats.categories).toContainEqual(extra("mine", 1));
  });

  it("loses none of either list when they first meet", () => {
    const vault = data(50, [...named("default-2", "Key claim"), extra("theirs", 6)]);
    const legacy = data(0, [...named("default-1", "Quote"), extra("ours", 6)]);
    const merged = mergeCategories(vault, legacy);
    expect(merged).toEqual(mergeCategories(legacy, vault));
    expect(merged.modified).toBe(51);
    expect(merged.categories.map((c) => [c.name, c.hotkey])).toEqual([
      ["Quote", 1],
      ["Key claim", 2],
      ["Definition", 3],
      ["Question", 4],
      ["Method", 5],
      ["theirs", 6],
      ["ours", null],
    ]);
    // And it stays so.
    expect(mergeCategories(merged, vault)).toEqual(merged);
    expect(mergeCategories(merged, merged)).toEqual(merged);
  });

  it("takes the newer list, its deletions too", () => {
    const newer = data(9, list((c) => (c.id === "default-5" ? { ...c, hotkey: null, deleted: true } : c)));
    expect(mergeCategories(data(5, DEFAULT_CATEGORIES), newer)).toEqual(newer);
  });

  it("refuses a file that isn't one", () => {
    const text = (c: unknown) => JSON.stringify({ format: 1, modified: 1, categories: c });
    expect(() => parseCategories(text([{ ...extra("a", 1), colour: "red" }]))).toThrow();
    expect(() => parseCategories(text([extra("a", 1), extra("a", 2)]))).toThrow();
    expect(() => parseCategories("null")).toThrow();
    expect(parseCategories(text([extra("a", 1), extra("b", 1), extra("c", 12)])).categories.map((c) => c.hotkey)).toEqual([1, null, null]);
  });
});

describe("in the desktop app", () => {
  afterEach(() => delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);

  it("looks at the vault when the window gets focus, and writes there after each change", async () => {
    const { fs, desktop, plugin } = setUp();
    type Args = Record<string, never> & { entry: { kind: string; id: string } };
    const path = ({ entry }: Args) => (entry.kind === "work" ? `${WORKS}${entry.id}.json` : ".tourmaline/categories.json");
    const commands: Record<string, (a: Args) => unknown> = {
      vault_store_works: async () =>
        (await fs.list(".tourmaline/works")).map((f) => ({ id: f.path.slice(WORKS.length, -".json".length), modified: f.mtime })),
      vault_store_modified: (a) => fs.mtime(path(a)),
      vault_store_read: (a) => fs.read(path(a)),
      vault_store_write: (a) => fs.write(path(a), a.text),
      sync_export: (a) => desktop.exportWork(a.workId),
      sync_apply: (a) => desktop.applyWork(a.workId, a.patch),
      sync_categories: () => desktop.categories(),
      list_annotations: () => desktop.live("d").map((a) => ({ ...a, workId: "d" })),
      delete_annotation: (a) => desktop.change(a.id, { deleted: true }),
    };
    Object.assign(window, { __TAURI_INTERNALS__: { invoke: async (cmd: string, args: Args) => commands[cmd](args) } });

    desktop.open("d", FILE_A, "a.pdf");
    const report = vi.fn();
    const seen: LibraryChange[] = [];
    const stop = onLibraryChange((c) => seen.push(c));
    const hook = renderHook(() => useVaultSync("V", ["d"], report));
    const { workId } = await plugin.identify(FILE_A, "a.pdf");
    const theirs = await plugin.create(highlight(workId, FILE_A));
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(seen).toEqual([{ kind: "annotations", workId: "d" }]));
    expect(quotes(await listAnnotations("d", FILE_A))).toEqual(["from Obsidian"]);

    await deleteAnnotation(theirs.id);
    window.dispatchEvent(new Event("blur"));
    await waitFor(async () => expect(parseWork((await fs.read(`${WORKS}${workId}.json`))!).annotations[0].deleted).toBe(true));
    await plugin.refresh();
    expect(await plugin.list(workId, FILE_A)).toEqual([]);

    // No vault any more: the library is this app's alone.
    hook.unmount();
    const { mtime } = fs.files.get(`${WORKS}${workId}.json`)!;
    desktop.create("d", FILE_A);
    window.dispatchEvent(new Event("focus"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fs.files.get(`${WORKS}${workId}.json`)!.mtime).toBe(mtime);
    expect(report).not.toHaveBeenCalled();
    stop();
  });
});
