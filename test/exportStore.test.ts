import { act, renderHook, waitFor } from "@testing-library/react";
import { DEFAULT_EXPORT_SETTINGS, DEFAULT_PRESET, type ExportSettings } from "../src/vault/export";
import {
  mergeExports,
  mergeSettings,
  ownSettings,
  parseExports,
  parseSettings,
  serialise,
  settingsText,
  type PaperExports,
  type SharedSettings,
  type StoredExport,
} from "../src/store/exportData";
import { ExportStore } from "../src/store/exportStore";
import { FORMAT } from "../src/store/workData";
import { useExportSettings } from "../src/vault/useExportSettings";
import { MemoryFs } from "./memoryFs";

const ID = "4f3b0563-7404-4731-bc0d-9ac6a2965080";
const PATH = `.tourmaline/exports/${ID}.json`;
const SETTINGS = ".tourmaline/export-settings.json";
const entry = (at: number, text = `written at ${at}`): StoredExport => ({
  at,
  hash: `hash ${text}`,
  record: { exportedAt: at, blocks: { "hl-000001": text }, seen: { "hl-000001": 1 }, at },
});
const exportsOf = (notes: Record<string, StoredExport>, citekey?: PaperExports["citekey"]): PaperExports => ({
  format: FORMAT,
  id: ID,
  ...(citekey ? { citekey } : {}),
  notes,
});

describe("what was exported, shared", () => {
  it("merges note by note, the later export winning, the same in either order", () => {
    const a = exportsOf({ "a.md": entry(5), "b.md": entry(1), "same.md": entry(3, "x") }, { key: "Old", at: 1 });
    const b = exportsOf({ "a.md": entry(4), "b.md": entry(2), "c.md": entry(1), "same.md": entry(3, "y") }, { key: "New", at: 2 });
    const merged = mergeExports(a, b);
    expect(merged.notes["a.md"].at).toBe(5);
    expect(merged.notes["b.md"].at).toBe(2);
    expect(merged.notes["c.md"].at).toBe(1);
    expect(merged.citekey?.key).toBe("New");
    expect(mergeExports(b, a).notes).toEqual(merged.notes);
    expect(parseExports(serialise(merged), ID)).toEqual(merged);
  });

  it("takes only what has the right shape from the vault", () => {
    const odd = JSON.stringify({
      format: 1,
      id: "not this",
      citekey: { key: 7 },
      notes: {
        "ok.md": entry(1),
        "no-hash.md": { record: entry(1).record },
        "no-record.md": { hash: "h", record: { blocks: [] } },
        "odd.md": { hash: "h", record: { exportedAt: 2, blocks: { "hl-000001": 4, "hl-000002": "t" }, at: "soon" } },
        __proto__: 3,
      },
    });
    const read = parseExports(odd, ID);
    expect(read.id).toBe(ID);
    expect(read.citekey).toBeUndefined();
    expect(Object.keys(read.notes)).toEqual(["ok.md", "odd.md"]);
    expect(read.notes["odd.md"]).toEqual({ at: 2, hash: "h", record: { exportedAt: 2, blocks: { "hl-000002": "t" } } });
    for (const bad of ["[]", "null", '{"notes":[]}', "{"]) expect(() => parseExports(bad, ID)).toThrow();
  });

  it("keeps what another program wrote in between", async () => {
    const fs = new MemoryFs();
    const store = new ExportStore(fs);
    await store.record(ID, "a.md", entry(1), null);
    fs.afterWrite = (path) => {
      fs.afterWrite = null;
      fs.external(path, serialise(exportsOf({ "a.md": entry(1), "theirs.md": entry(9) })));
    };
    await store.record(ID, "mine.md", entry(2), "Goodman2023GG");
    const now = await store.exports(ID);
    expect(Object.keys(now.notes).sort()).toEqual(["a.md", "mine.md", "theirs.md"]);
    expect(now.citekey?.key).toBe("Goodman2023GG");
  });

  it("writes nothing for the same export again, and follows a renamed note", async () => {
    const fs = new MemoryFs();
    const store = new ExportStore(fs);
    await store.record(ID, "a.md", entry(1, "x"), null);
    const before = fs.files.get(PATH)!.mtime;
    await store.record(ID, "a.md", { ...entry(7, "x") }, null);
    await store.renamed(ID, "elsewhere.md", "b.md");
    expect(fs.files.get(PATH)!.mtime).toBe(before);
    await store.renamed(ID, "a.md", "b.md");
    expect(Object.keys((await store.exports(ID)).notes)).toEqual(["b.md"]);
  });

  it("sets a damaged file aside, and leaves one from a newer Tourmaline alone", async () => {
    const fs = new MemoryFs();
    const warnings: string[] = [];
    const store = new ExportStore(fs, () => 42, (m) => warnings.push(m));
    fs.external(PATH, '{"notes":');
    await store.record(ID, "a.md", entry(1), null);
    expect(fs.files.get(`${PATH}.damaged-42`)?.data).toBe('{"notes":');
    expect(warnings).toHaveLength(1);
    const newer = JSON.stringify({ format: FORMAT + 1, notes: {} });
    fs.external(PATH, newer);
    await expect(store.record(ID, "b.md", entry(2), null)).rejects.toThrow(/newer version/);
    fs.external(SETTINGS, newer);
    await expect(store.saveSettings(DEFAULT_EXPORT_SETTINGS, null)).rejects.toThrow(/newer version/);
    expect(fs.files.get(PATH)!.data).toBe(newer);
    expect(fs.files.get(SETTINGS)!.data).toBe(newer);
  });
});

const mine: ExportSettings = { ...DEFAULT_EXPORT_SETTINGS, heading: "## Highlights", highlightTemplate: "- {{quote}} ^{{blockId}}" };
const shared = (modified: number, settings: ExportSettings): SharedSettings => ({ modified, settings });

describe("export settings, shared", () => {
  it("never shares defaults nobody chose", async () => {
    const fs = new MemoryFs();
    const store = new ExportStore(fs);
    expect(ownSettings(null, null)).toBeNull();
    expect(ownSettings(JSON.stringify(DEFAULT_EXPORT_SETTINGS), null)).toBeNull();
    expect(await store.exchangeSettings(null)).toBeNull();
    expect(fs.files.size).toBe(0);
    // The desktop app shares the user's; an app just installed takes them.
    const own = ownSettings(JSON.stringify(mine), null)!;
    expect((await store.exchangeSettings(own))!.modified).toBeGreaterThan(0);
    const written = fs.files.get(SETTINGS)!.mtime;
    expect((await store.exchangeSettings(null))!.settings).toEqual(mine);
    expect(fs.files.get(SETTINGS)!.mtime).toBe(written);
    // Choosing the defaults again is a choice.
    expect(ownSettings(JSON.stringify(DEFAULT_EXPORT_SETTINGS), "5")).toEqual(shared(5, DEFAULT_EXPORT_SETTINGS));
  });

  it("takes the later saved, the same in either order", () => {
    const a = shared(5, mine);
    const b = shared(6, DEFAULT_EXPORT_SETTINGS);
    expect(mergeSettings(a, b)).toBe(b);
    expect(mergeSettings(b, a)).toBe(b);
    expect(mergeSettings(a, null)).toBe(a);
  });

  it("keeps what was set before settings were shared where the other has only defaults", () => {
    const preset = { ...DEFAULT_PRESET, id: "c", name: "Comments" };
    const old = shared(0, { ...mine, presets: [DEFAULT_PRESET, preset], defaultPreset: "c" });
    const now = shared(8, { ...DEFAULT_EXPORT_SETTINGS, heading: "# Notes" });
    const merged = mergeSettings(old, now)!;
    expect(merged).toEqual(mergeSettings(now, old));
    expect(merged.modified).toBe(9);
    expect(merged.settings).toMatchObject({ heading: "# Notes", highlightTemplate: mine.highlightTemplate, defaultPreset: "c" });
    expect(merged.settings.presets).toHaveLength(2);
  });

  it("counts what the user just saved, though another device's clock is ahead", async () => {
    const fs = new MemoryFs();
    const before = await new ExportStore(fs, () => 1000).saveSettings(mine, null);
    await new ExportStore(fs, () => 5000).saveSettings({ ...mine, heading: "# Other device" }, before);
    const here = new ExportStore(fs, () => 2000);
    const saved = await here.saveSettings({ ...mine, heading: "# Just now" }, before);
    expect(saved).toEqual(shared(5001, { ...mine, heading: "# Just now" }));
    expect(parseSettings((await fs.read(SETTINGS))!)).toEqual(saved);
    // Or one that saved in the same moment.
    fs.afterWrite = (path) => {
      fs.afterWrite = null;
      fs.external(path, settingsText(shared(9000, mine)));
    };
    await here.saveSettings({ ...mine, heading: "# Again" }, saved);
    expect(parseSettings((await fs.read(SETTINGS))!).settings.heading).toBe("# Again");
  });

  it("reads settings from the vault like its own: defaults for what is missing or of the wrong type", () => {
    expect(parseSettings('{"modified":"x","settings":{"heading":3,"noteFolder":"Notes"}}')).toEqual(
      shared(0, { ...DEFAULT_EXPORT_SETTINGS, noteFolder: "Notes" }),
    );
    expect(() => parseSettings('{"settings":[]}')).toThrow();
  });
});

describe("useExportSettings in the desktop app", () => {
  // Enough of Tauri for app state and the vault's store.
  const state = new Map<string, string>();
  let fs: MemoryFs;
  /** Another vault. */
  let other: MemoryFs;
  let unreachable: boolean;
  const heading = (f: MemoryFs) => parseSettings(f.files.get(SETTINGS)!.data as string).settings.heading;
  beforeEach(() => {
    state.clear();
    state.set("vault", "C:/vault");
    fs = new MemoryFs();
    other = new MemoryFs();
    unreachable = false;
    vi.doMock("@tauri-apps/api/core", () => ({
      invoke: async (cmd: string, args: { key: string; value: string; text: string; vault: string }) => {
        if (cmd.startsWith("vault_store") && unreachable) throw new Error("the drive is away");
        const there = args.vault === "D:/other" ? other : fs;
        if (cmd === "get_state") return state.get(args.key) ?? null;
        if (cmd === "set_state") return void state.set(args.key, args.value);
        if (cmd === "vault_store_read") return there.read(SETTINGS);
        if (cmd === "vault_store_write") return there.write(SETTINGS, args.text);
        throw new Error(cmd);
      },
    }));
    (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
  });
  afterEach(() => {
    vi.doUnmock("@tauri-apps/api/core");
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  });

  it("shares the user's, takes in later ones on focus, and saves over them", async () => {
    state.set("export.settings", JSON.stringify(mine));
    const report = vi.fn();
    const { result } = renderHook(() => useExportSettings("C:/vault", report));
    await waitFor(() => expect(result.current.settings.heading).toBe("## Highlights"));
    await waitFor(() => expect(result.current.problem).toBeNull());
    const there = parseSettings((await fs.read(SETTINGS))!);
    expect(there.settings).toEqual(mine);

    // Changed in Obsidian.
    const plugin = new ExportStore(fs);
    await plugin.saveSettings({ ...mine, heading: "# From Obsidian" }, there);
    act(() => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(result.current.settings.heading).toBe("# From Obsidian"));
    expect(parseSettings(state.get("export.settings:c:/vault")!).settings.heading).toBe("# From Obsidian");

    await act(() => result.current.save({ ...mine, heading: "# From here" }));
    expect((await plugin.exchangeSettings(null))!.settings.heading).toBe("# From here");
    expect(result.current.settings.heading).toBe("# From here");
    expect(report).not.toHaveBeenCalled();
  });

  it("starts with the vault's when it has none of its own", async () => {
    await new ExportStore(fs).saveSettings(mine, null);
    const { result } = renderHook(() => useExportSettings("C:/vault", vi.fn()));
    await waitFor(() => expect(result.current.settings.heading).toBe("## Highlights"));
    expect(parseSettings((await fs.read(SETTINGS))!).settings).toEqual(mine);
  });

  it("keeps each vault's: choosing one never overwrites the settings it has", async () => {
    // Saved in the other vault long ago, in Obsidian; here only just now.
    await new ExportStore(other, () => 5).saveSettings({ ...mine, heading: "# The other's" }, null);
    const theirs = { ...other.files.get(SETTINGS)! };
    state.set("export.settings", JSON.stringify(mine));
    state.set("export.settings.modified", String(Date.now()));
    const report = vi.fn();
    const { result, rerender } = renderHook(({ vault }) => useExportSettings(vault, report), { initialProps: { vault: null as string | null } });
    await waitFor(() => expect(result.current.problem).toBeNull());
    // The user's settings from before stay with the vault they had then.
    rerender({ vault: "C:/vault" });
    expect(result.current.problem).toMatch(/still being read/);
    await waitFor(() => expect(result.current.problem).toBeNull());
    expect(result.current.settings.heading).toBe("## Highlights");
    rerender({ vault: "D:/other" });
    await waitFor(() => expect(result.current.settings.heading).toBe("# The other's"));
    expect(other.files.get(SETTINGS)).toEqual(theirs);
    expect(heading(fs)).toBe("## Highlights");

    // A save is the chosen vault's only.
    await act(() => result.current.save({ ...mine, heading: "# Saved there" }));
    expect(heading(other)).toBe("# Saved there");
    rerender({ vault: "c:\\Vault\\" });
    await waitFor(() => expect(result.current.settings.heading).toBe("## Highlights"));
    expect(heading(fs)).toBe("## Highlights");
    expect(report).not.toHaveBeenCalled();
  });

  it("starts a vault that has none with the last saved here, which count less than any of its own", async () => {
    state.set("export.settings", JSON.stringify(mine));
    const { result, rerender } = renderHook(({ vault }) => useExportSettings(vault, vi.fn()), { initialProps: { vault: "C:/vault" } });
    await waitFor(() => expect(result.current.problem).toBeNull());
    rerender({ vault: "D:/other" });
    await waitFor(() => expect(result.current.problem).toBeNull());
    expect(result.current.settings.heading).toBe("## Highlights");
    // Its own arrive later (the vault was still being copied).
    other.external(SETTINGS, settingsText(shared(5, { ...mine, heading: "# The other's" })));
    act(() => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(result.current.settings.heading).toBe("# The other's"));
    expect(heading(other)).toBe("# The other's");
  });

  it("reports a lasting problem once, and doesn't take other settings for a new vault's", async () => {
    state.set("export.settings", JSON.stringify(mine));
    const report = vi.fn();
    const { result, rerender } = renderHook(({ vault }) => useExportSettings(vault, report), { initialProps: { vault: "C:/vault" } });
    await waitFor(() => expect(result.current.problem).toBeNull());
    unreachable = true;
    const focus = async () => {
      act(() => void window.dispatchEvent(new Event("focus")));
      await act(() => new Promise((r) => setTimeout(r, 20)));
    };
    for (let i = 0; i < 3; i++) await focus();
    expect(report).toHaveBeenCalledTimes(1);
    // This app has this vault's, so it goes on with them.
    expect(result.current).toMatchObject({ problem: null, settings: { heading: "## Highlights" } });
    rerender({ vault: "D:/other" });
    await waitFor(() => expect(result.current.problem).toMatch(/the drive is away/));
    unreachable = false;
    await focus();
    expect(result.current.problem).toBeNull();
    // Once it worked, the same problem is news again.
    unreachable = true;
    await focus();
    expect(report).toHaveBeenCalledTimes(3);
  });
});
