import type { Annotation } from "../src/annotations/types";
import { setNoteBackend, type NoteBackend } from "../src/platform";
import { ExportStore } from "../src/store/exportStore";
import { FORMAT } from "../src/store/workData";
import { sha256Hex } from "../src/util/hash";
import { changesSince } from "../src/vault/exportAll";
import {
  DEFAULT_EXPORT_SETTINGS,
  DEFAULT_PRESET,
  exportStatus,
  renderAnnotation,
  settingsFor,
  templatesKey,
  type ExportPlace,
  type ExportSettings,
} from "../src/vault/export";
import { desktopExports, loadExportRecord, pluginExports, setSharedExports } from "../src/vault/exportRecords";
import type { VaultSettings } from "../src/vault/notes";
import { runExport, shareExport, type ExportQuestion } from "../src/vault/runExport";
import { MemoryFs } from "./memoryFs";

// The desktop app and the Obsidian plugin exporting one paper, which each
// has under an id of its own, to the notes of one vault in memory. This
// page's localStorage is the desktop app's app state.

const DESKTOP_ID = "0190a0b0-1c2d-7e3f-8a4b-5c6d7e8f9a0b";
const STORE_ID = "4f3b0563-7404-4731-bc0d-9ac6a2965080";
const OTHER_ID = "8df0202d-3be0-1eaf-5987-04cbf370775d";
const NOTE = "Obsidian/Library/@Goodman2023GG.md";
const EXPORTS = `.tourmaline/exports/${STORE_ID}.json`;

const vaultSettings: VaultSettings = {
  name: "Academia",
  citations: {
    enabled: true,
    format: "biblatex",
    bibliography: null,
    noteTitleTemplate: "@{{citekey}}",
    noteFolder: "Obsidian/Library",
    noteTemplate: '---\nTitle: "{{title}}"\n---\n\n',
  },
  attachmentFolder: null,
  strictLineBreaks: false,
  newLinkFormat: "shortest",
};

const highlight = (n: number, extra: Partial<Annotation> = {}): Annotation => ({
  id: `id-${n}`,
  workId: "set by the app",
  kind: "highlight",
  categoryId: null,
  colour: null,
  note: "",
  quote: `quote ${n}`,
  prefix: null,
  suffix: null,
  imagePath: null,
  blockId: `hl-00000${n}`,
  source: "tourmaline",
  created: n,
  updated: n,
  placement: { page: n, geometry: { rects: [[n, 0, 0, 1, 1]] }, textStart: 0, textEnd: 1, status: "exact" },
  fallback: null,
  ...extra,
});

let fs: MemoryFs;
let asked: ExportQuestion[];
let answer: boolean;

const textOf = (path: string) => (fs.files.get(path)?.data as string | undefined) ?? null;
const shaOf = (text: string) => sha256Hex(new TextEncoder().encode(text));
const backend: NoteBackend = {
  readNote: async (path) => {
    const text = textOf(path);
    return text === null ? null : { text, sha256: await shaOf(text) };
  },
  writeNote: async (path, text, expected) => {
    const now = textOf(path);
    if ((now === null ? null : await shaOf(now)) !== expected) throw new Error("changed");
    await fs.write(path, text);
  },
  exportImage: async (_id, folder, name) => `${folder}/${name}`,
  findBlockLinks: async () => [],
};

interface App {
  workId: string;
  /** Takes the apps' shared state over, as one program after the other would run. */
  use(): void;
}
/** Papers of each app by the store's id. */
const desktop: App = {
  workId: DESKTOP_ID,
  use: () => setSharedExports(desktopExports(new ExportStore(fs), { storedAs: async (id) => [id === DESKTOP_ID ? STORE_ID : id] })),
};
const plugin: App = { workId: STORE_ID, use: () => setSharedExports(pluginExports(new ExportStore(fs))) };
/** A Tourmaline from before records were shared. */
const oldDesktop: App = { workId: DESKTOP_ID, use: () => setSharedExports(null) };

interface Options {
  settings?: ExportSettings;
  place?: ExportPlace;
  only?: string[];
}
const inputFor = (app: App, annotations: Annotation[]) => ({
  annotations: annotations.map((a) => ({ ...a, workId: app.workId })),
  categories: [],
  pageLabel: (p: number) => String(p + 1),
  entry: { citekey: "Goodman2023GG", title: "Grounding Generalizations" },
  fileName: "Goodman2023GG.pdf",
});
function exportFrom(app: App, annotations: Annotation[], { settings = DEFAULT_EXPORT_SETTINGS, place, only }: Options = {}) {
  app.use();
  return runExport({
    vault: "v",
    vaultSettings,
    settings,
    preset: DEFAULT_PRESET,
    place,
    title: "Grounding Generalizations",
    only: only && new Set(only),
    workId: app.workId,
    input: inputFor(app, annotations),
    ask: async (q) => {
      asked.push(q);
      return answer;
    },
  });
}
/** What the app's sidebar says of the annotations: ids by status. */
async function statusIn(app: App, annotations: Annotation[], path = NOTE, place?: ExportPlace) {
  app.use();
  const record = await loadExportRecord(app.workId, path);
  if (!record) return null;
  const settings = place ? settingsFor(DEFAULT_EXPORT_SETTINGS, place) : DEFAULT_EXPORT_SETTINGS;
  const input = inputFor(app, annotations);
  const { byId, deleted } = exportStatus(record, input.annotations, (a) => renderAnnotation(settings, input, a));
  const all = changesSince(record, input.annotations, [], templatesKey(settings));
  return { marks: Object.fromEntries(byId), deleted, all };
}
const UP_TO_DATE = { marks: {}, deleted: [], all: { added: 0, changed: 0, deleted: 0, templates: false } };
const edit = (path: string, change: (text: string) => string) => fs.external(path, change(textOf(path)!));

beforeEach(() => {
  fs = new MemoryFs();
  asked = [];
  answer = true;
  localStorage.clear();
  setNoteBackend(backend);
});
afterEach(() => {
  setNoteBackend(null);
  setSharedExports(null);
});

describe("exporting one paper from both apps", () => {
  const MINE = '---\nTitle: "Mine"\n---\n\n# Summary\r\nKeep  \r\n\r\n# Annotations\r\n\r\nAfter.\r\n';

  it.each([
    ["the desktop app, then Obsidian", desktop, plugin],
    ["Obsidian, then the desktop app", plugin, desktop],
  ])("is up to date in the other, which writes nothing: %s", async (_name, first, second) => {
    fs.external(NOTE, MINE);
    const list = [highlight(1), highlight(2, { note: "mine" })];
    expect(await exportFrom(first, list)).toMatchObject({ status: "written", path: NOTE });
    expect(await statusIn(second, list)).toEqual(UP_TO_DATE);
    const note = { ...fs.files.get(NOTE)! };
    expect(await exportFrom(second, list)).toMatchObject({ status: "unchanged" });
    // (The desktop app has added which entry the paper has.)
    const exports = { ...fs.files.get(EXPORTS)! };
    expect(JSON.parse(exports.data as string).citekey.key).toBe("Goodman2023GG");
    expect(await exportFrom(first, list)).toMatchObject({ status: "unchanged" });
    expect(fs.files.get(NOTE)).toEqual(note);
    expect(fs.files.get(EXPORTS)).toEqual(exports);

    // The other goes on from there, without asking and without touching the links.
    const more = [...list, highlight(3)];
    expect(await statusIn(second, more)).toMatchObject({ marks: { "id-3": "new" } });
    expect(await exportFrom(second, more)).toMatchObject({ status: "written", count: 3 });
    expect(asked).toEqual([]);
    const text = textOf(NOTE)!;
    expect(text.match(new RegExp(`doc=${first.workId}&hl=hl-00000[123]`, "g"))).toHaveLength(3);
    expect(text).not.toContain(second.workId);
    expect(await statusIn(first, more)).toEqual(UP_TO_DATE);

    // The user's text is byte for byte as it was, line endings too.
    const region = /\r\n%% tourmaline:begin %%[^]*%% tourmaline:end %%\r\n/;
    expect(text.match(/(?<!\r)\n/g)).toHaveLength(MINE.match(/(?<!\r)\n/g)!.length);
    expect(text.replace(region, "")).toBe(MINE);
    if (first === plugin) return;
    // The plugin has no app state: nothing of it may end up in localStorage, which all vaults share.
    localStorage.clear();
    await exportFrom(plugin, [...more, highlight(4)]);
    expect(localStorage.length).toBe(0);
  });

  it("still catches the user's edit, whichever app wrote last and whichever exports", async () => {
    for (const writer of [desktop, plugin]) {
      for (const exporter of [desktop, plugin]) {
        fs.files.clear();
        localStorage.clear();
        asked = [];
        await exportFrom(writer === desktop ? plugin : desktop, [highlight(1)]);
        await exportFrom(writer, [highlight(1), highlight(2)]);
        edit(NOTE, (t) => t.replace("quote 2", "quote 2, as I see it"));
        answer = false;
        expect(await exportFrom(exporter, [highlight(1), highlight(2), highlight(3)])).toMatchObject({ status: "cancelled" });
        expect(asked).toEqual([{ kind: "edited", path: NOTE }]);
        expect(textOf(NOTE)).toContain("as I see it");
        answer = true;
        asked = [];
        // Export selected from the other: only the edited block is asked about.
        expect(await exportFrom(exporter, [highlight(1, { note: "n" }), highlight(2)], { only: ["id-1"] })).toMatchObject({ status: "written" });
        expect(asked).toEqual([]);
        answer = false;
        await exportFrom(exporter, [highlight(1), highlight(2, { note: "n" })], { only: ["id-2"] });
        expect(asked).toEqual([{ kind: "edited", path: NOTE, blocks: ["hl-000002"] }]);
        // And a whole export still asks, from either.
        asked = [];
        await exportFrom(writer, [highlight(1), highlight(2), highlight(3)]);
        expect(asked).toEqual([{ kind: "edited", path: NOTE }]);
        answer = true;
      }
    }
  });

  it("doesn't take other templates for the user's edits", async () => {
    const list = [highlight(1), highlight(2)];
    const listed = { ...DEFAULT_EXPORT_SETTINGS, highlightTemplate: "- {{quote}} ([p. {{page}}]({{readerLink}})) ^{{blockId}}\n" };
    await exportFrom(plugin, list);
    expect(await exportFrom(desktop, list, { settings: listed })).toMatchObject({ status: "written" });
    expect(await statusIn(plugin, list)).toMatchObject({ marks: { "id-1": "changed", "id-2": "changed" }, all: { templates: true } });
    expect(await exportFrom(plugin, list)).toMatchObject({ status: "written" });
    expect(asked).toEqual([]);
  });

  it("knows what an older desktop app wrote: told when the paper is opened there, or by its text", async () => {
    const list = [highlight(1), highlight(2)];
    const place: ExportPlace = { kind: "vault", path: NOTE, chosen: false };
    const blocks = new Set(list.map((a) => a.blockId));
    await exportFrom(oldDesktop, list);
    expect(fs.files.has(EXPORTS)).toBe(false);
    // Nothing is known, but the section says what its highlights say.
    expect(await exportFrom(plugin, [...list, highlight(3)])).toMatchObject({ status: "written" });
    expect(asked).toEqual([]);

    // Changed since, so its text doesn't tell: the plugin asks, unless the desktop app has shared its record.
    fs.files.clear();
    localStorage.clear();
    await exportFrom(oldDesktop, list);
    const since = [highlight(1, { note: "added" }), highlight(2)];
    answer = false;
    expect(await exportFrom(plugin, since)).toMatchObject({ status: "cancelled" });
    expect(asked).toEqual([{ kind: "edited", path: NOTE }]);
    asked = [];
    desktop.use();
    await shareExport("v", DESKTOP_ID, place, { citekey: "Goodman2023GG" }, blocks);
    expect(JSON.parse(textOf(EXPORTS)!).citekey.key).toBe("Goodman2023GG");
    expect(await statusIn(plugin, since)).toMatchObject({ marks: { "id-1": "changed" } });
    expect(await exportFrom(plugin, since)).toMatchObject({ status: "written" });
    expect(asked).toEqual([]);

    // Not what the user has edited since.
    fs.files.clear();
    localStorage.clear();
    await exportFrom(oldDesktop, list);
    edit(NOTE, (t) => t.replace("quote 1", "my words"));
    desktop.use();
    await shareExport("v", DESKTOP_ID, place, {}, blocks);
    expect(fs.files.has(EXPORTS)).toBe(false);
    expect(await exportFrom(plugin, since)).toMatchObject({ status: "cancelled" });
    expect(asked).toEqual([{ kind: "edited", path: NOTE }]);
  });

  it("goes on with its own record when the desktop app can't read the vault's", async () => {
    await exportFrom(desktop, [highlight(1)]);
    const newer = JSON.stringify({ format: FORMAT + 1, id: STORE_ID, notes: {} });
    fs.external(EXPORTS, newer);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await statusIn(desktop, [highlight(1)])).toEqual(UP_TO_DATE);
    // The plugin has no other, and must not guess.
    await expect(exportFrom(plugin, [highlight(1), highlight(2)])).rejects.toThrow(/newer version/);
    expect(textOf(EXPORTS)).toBe(newer);
    warn.mockRestore();
  });

  it("exports from the desktop app though the plugin can't be told, and says so once", async () => {
    await exportFrom(desktop, [highlight(1)]);
    fs.external(EXPORTS, JSON.stringify({ format: FORMAT + 1, id: STORE_ID, notes: {} }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const report = vi.fn();
    const shared = desktopExports(new ExportStore(fs), { storedAs: async () => [STORE_ID] }, report);
    const app: App = { workId: DESKTOP_ID, use: () => setSharedExports(shared) };
    const list = [highlight(1), highlight(2)];
    expect(await exportFrom(app, list)).toMatchObject({ status: "written" });
    expect(await exportFrom(app, list)).toMatchObject({ status: "unchanged" });
    expect(await statusIn(app, list)).toEqual(UP_TO_DATE);
    expect(report).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0][0]).toMatch(/can't be told.*newer version/);
    // Its own record stands: the next export takes nothing for an edit.
    expect(await exportFrom(app, [...list, highlight(3)])).toMatchObject({ status: "written" });
    expect(asked).toEqual([]);
    warn.mockRestore();
  });
});

describe("a literature note in one app that is a chosen file in the other", () => {
  const usual: ExportPlace = { kind: "vault", path: NOTE, chosen: false };
  const chosen: ExportPlace = { kind: "vault", path: NOTE, chosen: true };

  it.each([
    ["the desktop app's literature note", desktop, usual, plugin, chosen, "%% tourmaline:begin %%"],
    ["a file chosen in Obsidian first", plugin, chosen, desktop, usual, `%% tourmaline:begin ${STORE_ID} %%`],
  ])("keeps its one section: %s", async (_name, first, its, second, others, begin) => {
    fs.external(NOTE, "# Annotations\n\nmine\n");
    await exportFrom(first, [highlight(1)], { place: its });
    await exportFrom(second, [highlight(1), highlight(2)], { place: others });
    await exportFrom(first, [highlight(1), highlight(2), highlight(3)], { place: its });
    // Even if nobody knows any more what was exported there.
    fs.files.delete(EXPORTS);
    localStorage.clear();
    await exportFrom(second, [highlight(1), highlight(2), highlight(3), highlight(4)], { place: others });
    const text = textOf(NOTE)!;
    expect(text.match(/%% tourmaline:begin.*/g)).toEqual([begin]);
    expect([...text.matchAll(/\^hl-00000(\d)/g)].map((m) => m[1])).toEqual(["1", "2", "3", "4"]);
    expect(text).toContain("mine\n");
    expect(asked).toEqual([]);
  });

  it("still asks before replacing the user's edits in it", async () => {
    await exportFrom(desktop, [highlight(1)], { place: usual });
    edit(NOTE, (t) => t.replace("quote 1", "my words"));
    answer = false;
    expect(await exportFrom(plugin, [highlight(1), highlight(2)], { place: chosen })).toMatchObject({ status: "cancelled" });
    expect(asked).toEqual([{ kind: "edited", path: NOTE }]);
  });

  it("is not another paper's, though this one was exported there too", async () => {
    const other: App = { workId: OTHER_ID, use: plugin.use };
    await exportFrom(desktop, [highlight(1)], { place: usual });
    await exportFrom(other, [highlight(7)], { place: chosen });
    // The user deletes the other paper's section; it must not take the paper's own.
    edit(NOTE, (t) => t.slice(0, t.indexOf(`%% tourmaline:begin ${OTHER_ID}`)));
    const before = textOf(NOTE)!.trimEnd();
    await exportFrom(other, [highlight(7)], { place: chosen });
    expect(textOf(NOTE)!.startsWith(before)).toBe(true);
    expect(textOf(NOTE)).toContain(`%% tourmaline:begin ${OTHER_ID} %%`);
    expect(asked).toEqual([]);
  });

  it("has its record whatever the capitals of its path", async () => {
    await exportFrom(desktop, [highlight(1)], { place: usual });
    expect(await statusIn(plugin, [highlight(1)], NOTE.toLowerCase())).toEqual(UP_TO_DATE);
  });
});

describe("exporting from both apps to one chosen note", () => {
  const FILE = "Reading/Grounding.md";
  const place: ExportPlace = { kind: "vault", path: FILE, chosen: true };
  const markers = () => [...textOf(FILE)!.matchAll(/%% tourmaline:begin (\S+) %%/g)].map((m) => m[1]);

  it.each([
    ["the desktop app first", desktop, plugin],
    ["Obsidian first", plugin, desktop],
  ])("updates the one section, whose markers keep the id of the app that began it: %s", async (_name, first, second) => {
    fs.external(FILE, "# Grounding\n\nMine.\n");
    await exportFrom(first, [highlight(1)], { place });
    expect(await statusIn(second, [highlight(1)], FILE, place)).toEqual(UP_TO_DATE);
    expect(await exportFrom(second, [highlight(1), highlight(2)], { place })).toMatchObject({ status: "written" });
    expect(markers()).toEqual([first.workId]);
    // Even with the shared record lost: its highlights tell whose section it is.
    fs.files.delete(EXPORTS);
    localStorage.clear();
    await exportFrom(second, [highlight(1), highlight(2), highlight(3)], { place });
    expect(markers()).toEqual([first.workId]);
    expect(textOf(FILE)).toMatch(/^# Grounding\n\nMine\.\n\n%% tourmaline:begin /);
    expect(asked).toEqual([]);
  });

  it("leaves another paper's section in it alone", async () => {
    const other: App = { workId: OTHER_ID, use: plugin.use };
    await exportFrom(desktop, [highlight(1)], { place });
    await exportFrom(other, [highlight(7)], { place });
    await exportFrom(plugin, [highlight(1), highlight(2)], { place });
    await exportFrom(other, [highlight(7), highlight(8)], { place });
    expect(markers()).toEqual([DESKTOP_ID, OTHER_ID]);
    const [one, two] = textOf(FILE)!.split(`%% tourmaline:begin ${OTHER_ID} %%`);
    expect(one).toContain("^hl-000002");
    expect(two).toContain("^hl-000008");
    expect(asked).toEqual([]);
  });
});
