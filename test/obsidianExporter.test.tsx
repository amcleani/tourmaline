import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { FileSystemAdapter, type App } from "obsidian";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { Exporting } from "../obsidian/src/export/exporting";
import { setHostApp } from "../obsidian/src/host";
import { useExporter, type ExporterActions, type ExportSource } from "../obsidian/src/useExporter";
import { setLibraryBackend, setNoteBackend } from "../src/platform";
import { ExportStore } from "../src/store/exportStore";
import { VaultLibrary } from "../src/store/vaultLibrary";
import { pluginExports, setSharedExports } from "../src/vault/exportRecords";
import { MemoryFs } from "./memoryFs";
import { notices } from "./stubs/obsidian";

const FILE = "a".repeat(64);
const PDF = "Library/Goodman2023GG - Grounding Generalizations.pdf";
const NOTE = "Notes/@Goodman2023GG.md";
const BIB = "@article{Goodman2023GG, title = {Grounding Generalizations}, author = {Goodman, Jeremy}, date = {2023}}";
let doc: PDFDocumentProxy;
/** Runs once, when an export reads the note. */
let onRead: (() => void) | null = null;
/** A PDF; `close` is what pdf.js does when its tab closes: what is still asked is never answered. */
const pdf = (outline: () => Promise<unknown[] | null> = async () => null) => {
  const loadingTask = { destroyed: false };
  const made = { loadingTask, getMetadata: async () => ({ info: {} }), getOutline: outline, getPageIndex: async () => 0 };
  return made as unknown as PDFDocumentProxy;
};
const close = (d: PDFDocumentProxy) => void ((d.loadingTask as { destroyed: boolean }).destroyed = true);

let fs: MemoryFs;
let library: VaultLibrary;
let exporting: Exporting;
let workId: string;
const citations = (path: string) =>
  JSON.stringify({ citationExportPath: path, citationExportFormat: "biblatex", literatureNoteFolder: "Notes", literatureNoteContentTemplate: "---\nTitle: {{title}}\n---\n\n" });

beforeEach(async () => {
  fs = new MemoryFs();
  doc = pdf();
  notices.length = 0;
  fs.external("Library/database.bib", BIB);
  const adapter = Object.assign(new FileSystemAdapter(), {
    exists: async (p: string) => fs.files.has(p),
    read: (p: string) => fs.read(p),
    stat: async (p: string) => (fs.files.has(p) ? { type: "file", size: 1, mtime: await fs.mtime(p) } : null),
  });
  const app = { vault: { adapter, configDir: ".obsidian", getName: () => "V" }, keymap: { pushScope() {}, popScope() {} } } as unknown as App;
  setHostApp(app);
  library = new VaultLibrary(fs);
  setLibraryBackend(library);
  ({ workId } = await library.identify(FILE, PDF));
  await library.create({
    workId,
    fileId: FILE,
    kind: "highlight",
    categoryId: null,
    colour: null,
    note: "",
    quote: "every generalization is grounded",
    prefix: null,
    suffix: null,
    placement: { page: 1, geometry: { rects: [[1, 0, 0, 1, 1]] }, textStart: 0, textEnd: 1, status: "exact" },
    pageHashes: [],
  });
  const store = new ExportStore(fs);
  setSharedExports(pluginExports(store));
  exporting = new Exporting(app, store, {}, () => {});
  // (A version counter stands for the hash.)
  setNoteBackend({
    readNote: async (p) => {
      onRead?.();
      onRead = null;
      return fs.files.has(p) ? { text: (await fs.read(p))!, sha256: String(await fs.mtime(p)) } : null;
    },
    writeNote: async (p, text) => fs.write(p, text),
    exportImage: async () => "",
    findBlockLinks: async () => [],
  });
});
afterEach(() => {
  setHostApp(null);
  setLibraryBackend(null);
  setNoteBackend(null);
  setSharedExports(null);
});

async function open() {
  const annotations = await library.list(workId, FILE);
  let actions!: ExporterActions;
  const errors: unknown[] = [];
  const source: ExportSource = {
    annotations,
    ready: true,
    problem: null,
    retry: () => {},
    flush: async () => {},
    categories: [],
    pageLabel: (p) => `${p + 820}`,
    selection: new Set(),
  };
  const work = { workId, fileId: FILE };
  const onError = (_what: string, err: unknown) => void errors.push(err);
  function Tab() {
    const root = useRef<HTMLDivElement>(null);
    const exporter = useExporter({ exporting, doc, work, path: PDF, source, root, onError });
    actions = exporter.actions;
    return (
      <div ref={root}>
        <output>{exporter.unexported}</output>
        {exporter.dialogs}
      </div>
    );
  }
  const view = render(<Tab />);
  await waitFor(() => expect(exporting.state().vault).not.toBeNull());
  await act(async () => {});
  return { view, errors, actions: () => actions };
}

describe("exporting from a PDF tab in Obsidian", () => {
  it("finds the paper's literature note from its file name and the bibliography, asks, and writes it", async () => {
    fs.external(".obsidian/plugins/obsidian-citation-plugin/data.json", citations("C:\\vault\\Library\\database.bib"));
    const { actions, errors } = await open();
    act(() => void actions().start());
    expect(screen.getByRole("dialog").textContent).toContain(NOTE);
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    await waitFor(() => expect(notices).toEqual([`Exported 1 annotation to a new note, ${NOTE}`]));
    expect(await fs.read(NOTE)).toMatch(/^---\nTitle: Grounding Generalizations\n---\n\n# Annotations\n\n%% tourmaline:begin %%\n> \[!quote\] \[p\. 821\]/);
    expect(errors).toEqual([]);
    expect(await fs.read("Library/database.bib")).toBe(BIB);
    expect(exporting.running).toBe(false);
  });

  it("asks about the user's edits, and a tab closed meanwhile means no", async () => {
    fs.external(".obsidian/plugins/obsidian-citation-plugin/data.json", citations("Library/database.bib"));
    const { actions, view } = await open();
    const start = () => {
      act(() => void actions().start());
      fireEvent.click(screen.getByRole("button", { name: "Export" }));
    };
    start();
    await waitFor(() => expect(notices).toHaveLength(1));
    const edited = (await fs.read(NOTE))!.replace("grounded", "grounded, I think");
    fs.external(NOTE, edited);
    start();
    expect((await screen.findByRole("alertdialog")).textContent).toContain("Replace your edits?");
    view.unmount();
    await waitFor(() => expect(exporting.running).toBe(false));
    expect(await fs.read(NOTE)).toBe(edited);
    expect(notices[1]).toBe("Nothing was exported");

    // Closed before it could ask: nobody is asked, and other tabs can still export.
    const { actions: again, view: second } = await open();
    const press = (a: typeof actions) => {
      act(() => void a().start());
      fireEvent.click(screen.getByRole("button", { name: "Export" }));
    };
    onRead = () => second.unmount();
    press(again);
    await waitFor(() => expect(notices).toHaveLength(3));
    expect(exporting.running).toBe(false);
    expect(await fs.read(NOTE)).toBe(edited);
    const { actions: third } = await open();
    press(third);
    fireEvent.click(await screen.findByRole("button", { name: "Replace" }));
    await waitFor(() => expect(notices).toHaveLength(4));
    expect(await fs.read(NOTE)).not.toContain("I think");
  });

  it("doesn't take the section headings out when the tab closes, or the outline can't be read", async () => {
    fs.external(".obsidian/plugins/obsidian-citation-plugin/data.json", citations("Library/database.bib"));
    const bySection = { presets: [{ id: "s", name: "S", groupBy: "section", filter: {} }], defaultPreset: "s" };
    fs.external(".tourmaline/export-settings.json", JSON.stringify({ format: 1, modified: 5, settings: bySection }));
    const outline = async () => [{ title: "Intro", dest: [0, { name: "XYZ" }, 0, 800], items: [] }];
    const press = async () => {
      const tab = await open();
      act(() => void tab.actions().start());
      fireEvent.click(screen.getByRole("button", { name: "Export" }));
      return tab;
    };
    doc = pdf(outline);
    const first = await press();
    await waitFor(() => expect(notices).toHaveLength(1));
    const written = (await fs.read(NOTE))!;
    expect(written).toContain("## Intro");
    first.view.unmount();

    // pdf.js never answers.
    doc = pdf(() => new Promise(() => {}));
    const second = await press();
    await act(() => new Promise((r) => setTimeout(r, 20)));
    second.view.unmount();
    close(doc);
    await waitFor(() => expect(notices[1]).toMatch(/Nothing was exported: .*was closed/));
    expect(exporting.running).toBe(false);

    doc = pdf(async () => Promise.reject(new Error("bad xref")));
    const third = await press();
    await waitFor(() => expect(String(third.errors[0])).toMatch(/outline can't be read.*bad xref/));
    expect(await fs.read(NOTE)).toBe(written);
  });

  it("says so when another export is being made", async () => {
    fs.external(".obsidian/plugins/obsidian-citation-plugin/data.json", citations("Library/database.bib"));
    const { actions } = await open();
    exporting.running = true;
    act(() => void actions().start());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(notices[0]).toMatch(/Another export is being made/);
  });

  it("says why when the bibliography is outside the vault, and can still export to a chosen note", async () => {
    fs.external(".obsidian/plugins/obsidian-citation-plugin/data.json", citations("C:\\Users\\me\\database.bib"));
    const { actions } = await open();
    act(() => void actions().start());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(notices[0]).toMatch(/C:\\Users\\me\\database\.bib is outside this vault.*Export to a file/);
    act(() => exporting.choose(workId, "Mine.md"));
    expect(actions().state().hasFile).toBe(true);
    act(() => void actions().start());
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    await waitFor(() => expect(fs.files.has("Mine.md")).toBe(true));
    expect(await fs.read("Mine.md")).toContain(`%% tourmaline:begin ${workId} %%`);
    // The note is renamed: the paper still exports there, without taking its section for an edit.
    fs.external("Moved.md", (await fs.read("Mine.md"))!);
    await act(() => exporting.renamed("Mine.md", "Moved.md"));
    expect(exporting.state().files[workId]).toBe("Moved.md");
    expect(Object.keys((await exporting.store.exports(workId)).notes)).toEqual(["Moved.md"]);
  });

  describe("without the shared settings", () => {
    const SETTINGS = ".tourmaline/export-settings.json";
    const theirs = JSON.stringify({ format: 1, modified: 5, settings: { heading: "# My heading" } });
    beforeEach(() => fs.external(".obsidian/plugins/obsidian-citation-plugin/data.json", citations("Library/database.bib")));

    it("exports nothing, and edits none, until they can be read", async () => {
      fs.external(SETTINGS, theirs);
      const read = fs.read.bind(fs);
      let locked = true;
      fs.read = async (p) => {
        if (locked && p === SETTINGS) throw new Error("the file is locked");
        return read(p);
      };
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const { actions } = await open();
      for (const action of ["start", "settings", "toFile"] as const) {
        act(() => void actions()[action]());
        expect(screen.queryByRole("dialog")).toBeNull();
      }
      expect(notices).toHaveLength(3);
      for (const n of notices) expect(n).toMatch(/export settings can't be used: the file is locked/);
      await act(async () => {});
      locked = false;
      // Each try reads them again.
      act(() => void actions().start());
      await act(() => exporting.load());
      act(() => void actions().start());
      fireEvent.click(screen.getByRole("button", { name: "Export" }));
      await waitFor(() => expect(fs.files.has(NOTE)).toBe(true));
      expect(await read(NOTE)).toContain("# My heading");
      expect(await read(SETTINGS)).toBe(theirs);
      warn.mockRestore();
    });

    it("has them before the bibliography, which may take long", async () => {
      fs.external(SETTINGS, theirs);
      const read = fs.read.bind(fs);
      let bib!: () => void;
      fs.read = async (p) => {
        if (p.endsWith(".bib")) await new Promise<void>((resolve) => (bib = resolve));
        return read(p);
      };
      expect(exporting.state().settings).toBeNull();
      const { actions } = await open();
      await waitFor(() => expect(bib).toBeDefined());
      expect(exporting.state().settings?.heading).toBe("# My heading");
      act(() => void actions().start());
      expect(notices[0]).toMatch(/bibliography is still being read/);
      await act(async () => bib());
    });

    it("exports with no defaults after damaged ones were set aside, until the user has saved some", async () => {
      fs.external(SETTINGS, "{");
      const { actions } = await open();
      await waitFor(() => expect(exporting.state().settingsLost).toBe(true));
      act(() => void actions().start());
      expect(notices[0]).toMatch(/damaged and were kept as .*damaged-/);
      await act(() => exporting.load());
      expect(exporting.state().settings).toBeNull();
      act(() => void actions().settings());
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(exporting.state().settings).not.toBeNull());
      act(() => void actions().start());
      expect(screen.getByRole("dialog")).toBeTruthy();
    });
  });
});
