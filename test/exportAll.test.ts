import type { Annotation } from "../src/annotations/types";
import type { DocumentInfo } from "../src/platform";

// A library, vault and app state in memory.
const notes = new Map<string, { text: string; version: number }>();
const state = new Map<string, string>();
let works: DocumentInfo[] = [];
const library = new Map<string, Annotation[]>();
const changedFiles = new Set<string>();
vi.mock("../src/platform", () => ({
  annotatedWorks: vi.fn(async () => works),
  syncStored: vi.fn(async () => {}),
  listAnnotations: vi.fn(async (workId: string) => library.get(workId) ?? []),
  readPdf: vi.fn(async (_path: string, fileId: string) => {
    if (changedFiles.has(fileId)) throw new Error("it has changed since Tourmaline last opened it");
    return new Uint8Array([1]);
  }),
  readNote: vi.fn(async (_vault: string, path: string) => {
    const n = notes.get(path);
    return n ? { text: n.text, sha256: String(n.version) } : null;
  }),
  writeNote: vi.fn(async (_vault: string, path: string, text: string) => {
    notes.set(path, { text, version: (notes.get(path)?.version ?? 0) + 1 });
  }),
  exportImage: vi.fn(async () => ""),
  findBlockLinks: vi.fn(async () => []),
  exportFileKey: (workId: string) => `export.file:${workId}`,
  readExportFile: vi.fn(async (workId: string) => {
    const n = notes.get(state.get(`export.file:${workId}`)!);
    return n ? { text: n.text, sha256: String(n.version) } : null;
  }),
  writeExportFile: vi.fn(async (workId: string, text: string) => {
    const path = state.get(`export.file:${workId}`)!;
    notes.set(path, { text, version: (notes.get(path)?.version ?? 0) + 1 });
  }),
  exportImageBeside: vi.fn(async () => ""),
  getState: vi.fn(async (key: string) => state.get(key) ?? null),
  setState: vi.fn(async (key: string, value: string) => void state.set(key, value)),
}));
// Page labels "i", "ii"…: the export must use the PDF's own.
vi.mock("../src/pdf/loader", () => ({
  loadPdf: vi.fn(async () => ({
    getPageLabels: async () => ["i", "ii", "iii", "iv", "v"],
    loadingTask: { destroy: async () => {} },
  })),
}));

import { Bibliography } from "../src/vault/bibliography";
import { blockBasis, DEFAULT_EXPORT_SETTINGS, DEFAULT_PRESET } from "../src/vault/export";
import { changesSince, describeChanges, exportPapers, papersToExport, summarise, type PaperToExport } from "../src/vault/exportAll";
import type { VaultSettings } from "../src/vault/notes";
import { runExport } from "../src/vault/runExport";

const citations: VaultSettings["citations"] = {
  enabled: true,
  format: "biblatex",
  bibliography: null,
  noteTitleTemplate: "@{{citekey}}",
  noteFolder: "Notes",
  noteTemplate: "",
};
const vaultSettings: VaultSettings = { name: "V", citations, attachmentFolder: null, strictLineBreaks: false, newLinkFormat: "shortest" };
const bibliography = new Bibliography(`
@article{Alpha2020, title = {Alpha Paper}, author = {A, B}}
@article{Beta2021, title = {Beta Paper}, author = {C, D}}
@article{Gamma2022, title = {Gamma Paper}, author = {E, F}}
@article{Delta2023, title = {Delta Paper}, author = {G, H}}
`, "C:/vault/database.bib");

/** A paper's literature note as its place. */
const lit = (citekey: string) => ({ kind: "vault" as const, path: `Notes/@${citekey}.md`, chosen: false });

const doc = (n: string, citekey: string | null): DocumentInfo => ({
  fileId: `f-${n}`,
  workId: `w-${n}`,
  path: `C:/lib/${n}.pdf`,
  name: `${n}.pdf`,
  size: 1,
  lastOpened: 0,
  citekey,
});
const hl = (work: string, n: number, extra: Partial<Annotation> = {}): Annotation => ({
  id: `${work}-${n}`,
  workId: `w-${work}`,
  kind: "highlight",
  categoryId: null,
  colour: null,
  note: "",
  quote: `quote ${n}`,
  prefix: null,
  suffix: null,
  imagePath: null,
  blockId: `hl-${work}0000${n}`.slice(0, 9),
  source: "tourmaline",
  created: n,
  updated: n,
  placement: { page: n, geometry: { rects: [[n, 0, 0, 1, 1]] }, textStart: 0, textEnd: 1, status: "exact" },
  fallback: null,
  ...extra,
});

const asked: unknown[] = [];
const job = () => ({
  vault: "C:/vault",
  vaultSettings,
  settings: DEFAULT_EXPORT_SETTINGS,
  preset: DEFAULT_PRESET,
  categories: [],
  ask: async (q: unknown) => {
    asked.push(q);
    return true;
  },
});

/** A whole export of a paper as the app does it, so it has a record. */
async function exportNow(work: string, citekey: string) {
  await runExport({
    ...job(),
    workId: `w-${work}`,
    input: { annotations: library.get(`w-${work}`) ?? [], categories: [], pageLabel: (p) => String(p + 1), entry: { citekey } },
  });
}

beforeEach(() => {
  notes.clear();
  state.clear();
  library.clear();
  changedFiles.clear();
  asked.length = 0;
  works = [];
});

describe("changes since the last export", () => {
  it("counts annotations made since, those edited since they were written, and blocks gone", () => {
    const record = { exportedAt: 10, blocks: { "hl-a00001": "x", "hl-a00002": "y", "hl-a00009": "z" }, writtenAt: { "hl-a00002": 30 } };
    const list = [
      hl("a", 1, { updated: 20 }), // edited after the export
      hl("a", 2, { updated: 20 }), // edited, but written again later by Export selected
      hl("a", 3, { created: 15, updated: 15 }), // new
      hl("a", 4), // older, left out on purpose
      hl("a", 5, { kind: "ink", created: 50, updated: 50 }),
    ];
    const c = changesSince(record, list, [], "t");
    expect(c).toEqual({ added: 1, changed: 1, deleted: 1, templates: false });
    expect(describeChanges(c)).toBe("1 new, 1 changed, 1 deleted");
  });

  it("counts a block moved to another page or whose category was edited, and changed templates", () => {
    const cat = { id: "c1", name: "Claim", colour: "#f7d14c", callout: "quote", hotkey: 1, deleted: false };
    const a = hl("a", 1, { categoryId: "c1" });
    const record = { exportedAt: 10, blocks: { "hl-a00001": "x" }, basis: { "hl-a00001": blockBasis(a, [cat]) }, templates: "t" };
    expect(changesSince(record, [a], [cat], "t")).toEqual({ added: 0, changed: 0, deleted: 0, templates: false });
    // A new version put it on another page.
    const moved = { ...a, placement: { ...a.placement!, page: 4 } };
    expect(changesSince(record, [moved], [cat], "t").changed).toBe(1);
    // Its category renamed.
    expect(changesSince(record, [a], [{ ...cat, name: "Thesis" }], "t").changed).toBe(1);
    // Other templates.
    const c = changesSince(record, [a], [cat], "u");
    expect(c).toEqual({ added: 0, changed: 0, deleted: 0, templates: true });
    expect(describeChanges(c)).toBe("templates changed");
    expect(describeChanges({ ...c, added: 2 })).toBe("2 new; templates changed");
  });
});

describe("the summary", () => {
  const paper: PaperToExport = { doc: doc("a", "A"), citekey: "A", label: "@A", title: "", entry: {}, place: lit("A"), notePath: "", changes: null };
  const outcome = (status: "written" | "unchanged" | "cancelled") => ({ status, path: "", count: 1, total: 1, created: false });
  it("says what happened to each paper, and why any failed", () => {
    expect(
      summarise(
        [
          { paper, outcome: outcome("written") },
          { paper, outcome: outcome("written") },
          { paper, outcome: outcome("unchanged") },
          { paper, outcome: outcome("cancelled") },
          { paper: { ...paper, label: "@B" }, error: new Error("it has changed") },
        ],
        2,
      ),
    ).toEqual({
      notice: "Updated 2 notes; 1 was up to date; 1 was skipped; 1 failed; stopped before 2 papers",
      failures: "Could not export @B (it has changed).",
    });
    expect(summarise([])).toEqual({ notice: "Nothing was exported", failures: null });
  });
});

describe("papers to export", () => {
  it("lists exported papers whose annotations changed, and those exported before records were kept", async () => {
    works = [doc("a", "Alpha2020"), doc("b", "Beta2021"), doc("c", "Gamma2022"), doc("d", "Delta2023"), doc("e", "NotInBib"), doc("f", null)];
    library.set("w-a", [hl("a", 1)]);
    library.set("w-b", [hl("b", 1)]);
    library.set("w-d", [hl("d", 1)]);
    await exportNow("a", "Alpha2020");
    await exportNow("b", "Beta2021");
    // Alpha changes after its export; Beta doesn't; Gamma was never exported;
    // Delta was exported before records were kept.
    library.set("w-a", [hl("a", 1, { note: "new note", updated: Date.now() + 1000 })]);
    state.set("export.section:w-d:Notes/@Delta2023.md", "hash");
    const papers = await papersToExport(citations, DEFAULT_EXPORT_SETTINGS, [], bibliography);
    expect(papers.map((p) => [p.citekey, p.title, p.notePath, p.changes])).toEqual([
      ["Alpha2020", "Alpha Paper", "Notes/@Alpha2020.md", { added: 0, changed: 1, deleted: 0, templates: false }],
      ["Delta2023", "Delta Paper", "Notes/@Delta2023.md", null],
    ]);
  });
});

describe("papers that export to a file of their own", () => {
  it("are listed linked or not, even with no bibliography; a linked one without an entry keeps its note", async () => {
    works = [doc("a", "Alpha2020"), doc("f", null)];
    library.set("w-a", [hl("a", 1)]);
    library.set("w-f", [hl("f", 1)]);
    await exportNow("a", "Alpha2020");
    state.set("export.file:w-f", "D:/Reading/f notes.md");
    await runExport({
      ...job(),
      vault: null,
      vaultSettings: null,
      workId: "w-f",
      place: { kind: "file", path: "D:/Reading/f notes.md" },
      input: { annotations: library.get("w-f")!, categories: [], pageLabel: (p) => String(p + 1), entry: { citekey: "" } },
    });
    // Both changed since.
    library.set("w-a", [hl("a", 1, { note: "x", updated: Date.now() + 1000 })]);
    library.set("w-f", [hl("f", 1, { note: "x", updated: Date.now() + 1000 })]);
    const papers = await papersToExport(null, DEFAULT_EXPORT_SETTINGS, [], null);
    expect(papers.map((p) => [p.label, p.place])).toEqual([
      // No Citations settings: a linked paper has no note to go to.
      ["f.pdf", { kind: "file", path: "D:/Reading/f notes.md" }],
    ]);
    const withNotes = await papersToExport(citations, DEFAULT_EXPORT_SETTINGS, [], null);
    expect(withNotes.map((p) => [p.label, p.notePath])).toEqual([
      ["@Alpha2020", "Notes/@Alpha2020.md"],
      ["f.pdf", "D:/Reading/f notes.md"],
    ]);
  });
});

describe("exporting the papers", () => {
  it("exports each with its PDF's page labels, goes on past one that fails, and asks the usual questions", async () => {
    works = [doc("a", "Alpha2020"), doc("b", "Beta2021")];
    library.set("w-a", [hl("a", 1), hl("a", 2)]);
    library.set("w-b", [hl("b", 1)]);
    const papers = [
      { doc: works[0], citekey: "Alpha2020", label: "@Alpha2020", title: "", entry: { citekey: "Alpha2020" }, place: lit("Alpha2020"), notePath: "", changes: null },
      { doc: works[1], citekey: "Beta2021", label: "@Beta2021", title: "", entry: { citekey: "Beta2021" }, place: lit("Beta2021"), notePath: "", changes: null },
    ];
    changedFiles.add("f-b");
    const seen: string[] = [];
    const results = await exportPapers(papers, { ...job(), onPaper: (i, p) => seen.push(`${i}:${p.citekey}`) });
    expect(seen).toEqual(["0:Alpha2020", "1:Beta2021"]);
    expect(results[0].outcome).toMatchObject({ status: "written", count: 2, path: "Notes/@Alpha2020.md" });
    expect(notes.get("Notes/@Alpha2020.md")!.text).toContain("[p. ii]");
    expect(String(results[1].error)).toContain("has changed");
    expect(notes.has("Notes/@Beta2021.md")).toBe(false);

    // A highlight removed: the preview is asked, as for a single export.
    library.set("w-a", [hl("a", 1)]);
    await exportPapers([papers[0]], job());
    expect(asked).toMatchObject([{ kind: "preview", plan: { removed: [{ blockId: "hl-a00002" }] } }]);
  });

  it("records when each paper's annotations were read, so an edit made while it was written still counts", async () => {
    works = [doc("a", "Alpha2020")];
    library.set("w-a", [hl("a", 1)]);
    const paper = { doc: works[0], citekey: "Alpha2020", label: "@Alpha2020", title: "", entry: { citekey: "Alpha2020" }, place: lit("Alpha2020"), notePath: "", changes: null };
    const before = Date.now();
    await exportPapers([paper], {
      ...job(),
      // While the note is being written, the user edits the annotation.
      ask: async () => true,
    });
    const record = JSON.parse(state.get("export.blocks:w-a:Notes/@Alpha2020.md")!);
    expect(record.exportedAt).toBeGreaterThanOrEqual(before);
    expect(record.exportedAt).toBeLessThanOrEqual(Date.now());
    expect(record.basis).toEqual({ "hl-a00001": "1" });
    expect(typeof record.templates).toBe("string");
  });

  it("stops when told to", async () => {
    works = [doc("a", "Alpha2020")];
    const papers = [{ doc: works[0], citekey: "Alpha2020", label: "@Alpha2020", title: "", entry: { citekey: "Alpha2020" }, place: lit("Alpha2020"), notePath: "", changes: null }];
    expect(await exportPapers(papers, { ...job(), stopped: () => true })).toEqual([]);
  });
});
