import { fireEvent, render, screen } from "@testing-library/react";
import type { App } from "obsidian";

import { Scope, TFile, TextFileView } from "obsidian";
import { isPlainPath, newNotePath, pathInVault } from "../obsidian/src/export/paths";
import { noteBackend } from "../obsidian/src/export/noteBackend";
import { readVaultSettings } from "../obsidian/src/export/vaultSettings";
import { setHostApp } from "../obsidian/src/host";
import { Layer } from "../obsidian/src/Layer";
import { setLibraryBackend, sha256Hex, type LibraryBackend } from "../src/platform";

describe("paths an export may use", () => {
  it("are plain ones inside the vault, out of hidden folders", () => {
    for (const ok of ["a.md", "Notes/@Goodman2023GG.md", "Übung/x y.md"]) expect(isPlainPath(ok), ok).toBe(true);
    for (const bad of ["", "../a.md", "a/../b.md", "/a.md", "C:/a.md", "a\\b.md", ".obsidian/a.md", "x/.trash/a.md", "a//b.md"]) {
      expect(isPlainPath(bad), bad).toBe(false);
    }
  });

  it("find a file the settings name, if it is in the vault", () => {
    const base = "C:\\Users\\me\\Vault";
    expect(pathInVault("C:\\Users\\me\\Vault\\Library\\database.bib", base)).toBe("Library/database.bib");
    expect(pathInVault("c:/users/ME/vault/Library/database.bib", base)).toBe("Library/database.bib");
    expect(pathInVault("Library\\database.bib", base)).toBe("Library/database.bib");
    for (const out of ["C:/Users/me/Vault2/x.bib", "D:/x.bib", "../x.bib", "C:/Users/me/Vault/../x.bib", "/etc/x.bib"]) {
      expect(pathInVault(out, base), out).toBeNull();
    }
    // A phone has no such folder.
    expect(pathInVault("C:/Users/me/Vault/x.bib", "")).toBeNull();
    expect(pathInVault("Library/x.bib", "")).toBe("Library/x.bib");
  });

  it("name a new note as typed, in the folder for new notes unless it has one", () => {
    expect(newNotePath(" Grounding ", "Notes")).toBe("Notes/Grounding.md");
    expect(newNotePath("Grounding.md", "/")).toBe("Grounding.md");
    expect(newNotePath("Reading/Grounding", "Notes")).toBe("Reading/Grounding.md");
    for (const bad of ["", "a:b", "what?", "a#b", "[[a]]", "../a", ".hidden", "a/.b/c", "a. /b"]) expect(newNotePath(bad, "Notes"), bad).toBeNull();
  });
});

describe("readVaultSettings", () => {
  const read = (files: Record<string, unknown>) =>
    readVaultSettings(async (p) => (p in files ? (typeof files[p] === "string" ? (files[p] as string) : JSON.stringify(files[p])) : null), ".obsidian", "Academia");

  it("reads what the desktop app reads, the same way", async () => {
    const s = await read({
      ".obsidian/app.json": { attachmentFolderPath: "/Obsidian/Attachments/", strictLineBreaks: true, newLinkFormat: "relative" },
      ".obsidian/community-plugins.json": ["obsidian-citation-plugin"],
      ".obsidian/plugins/obsidian-citation-plugin/data.json": {
        citationExportPath: " Library/database.bib ",
        citationExportFormat: "biblatex",
        literatureNoteTitleTemplate: "@{{citekey}}",
        literatureNoteFolder: "Obsidian\\Library\\",
        literatureNoteContentTemplate: "x",
      },
    });
    expect(s).toEqual({
      name: "Academia",
      citations: {
        enabled: true,
        format: "biblatex",
        bibliography: "Library/database.bib",
        noteTitleTemplate: "@{{citekey}}",
        noteFolder: "Obsidian/Library",
        noteTemplate: "x",
      },
      attachmentFolder: "Obsidian/Attachments",
      strictLineBreaks: true,
      newLinkFormat: "relative",
    });
  });

  it("has the plugin's defaults for what is missing or damaged", async () => {
    const s = await read({ ".obsidian/app.json": "{", ".obsidian/plugins/obsidian-citation-plugin/data.json": { literatureNoteFolder: 3 } });
    expect(s.citations).toMatchObject({ enabled: false, format: "csl-json", bibliography: null, noteTitleTemplate: "@{{citekey}}", noteFolder: "Reading notes" });
    expect(s).toMatchObject({ attachmentFolder: null, strictLineBreaks: false, newLinkFormat: "shortest" });
  });
});

const bytes = (text: string) => new TextEncoder().encode(text);

/** A vault on a disk: `files` are its bytes, `listed` what Obsidian knows of. */
function fakeVault(start: Record<string, string | Uint8Array>, caseMatters = true) {
  const files = new Map(Object.entries(start).map(([p, d]) => [p, typeof d === "string" ? bytes(d) : d]));
  const listed = new Set(files.keys());
  const views: unknown[] = [];
  const caches = new Map<string, unknown>();
  let onProcess: (() => void) | null = null;
  const known = new Map<string, TFile>();
  const file = (path: string) => {
    if (!listed.has(path)) return null;
    if (!known.has(path)) known.set(path, new (TFile as unknown as new (p: string, s: object) => TFile)(path, { size: files.get(path)!.length, mtime: 1 }));
    return known.get(path)!;
  };
  // Obsidian's text functions keep a byte order mark when processing, not when reading.
  const text = (path: string) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(files.get(path)!);
  const create = async (path: string, data: string | ArrayBuffer) => {
    if (files.has(path)) throw new Error("File already exists.");
    files.set(path, typeof data === "string" ? bytes(data) : new Uint8Array(data));
    listed.add(path);
  };
  const folders = new Set<string>();
  const exists = (p: string) => [...files.keys(), ...folders].some((q) => (caseMatters ? q === p : q.toLowerCase() === p.toLowerCase()));
  const app = {
    vault: {
      adapter: { exists: async (p: string) => exists(p) },
      getAbstractFileByPath: (p: string) => file(p) ?? (folders.has(p) ? { path: p } : null),
      getAllLoadedFiles: () => [...[...listed].map(file), ...[...folders].map((path) => ({ path }))],
      getMarkdownFiles: () => [...listed].filter((p) => p.endsWith(".md")).map(file),
      readBinary: async (f: TFile) => files.get(f.path)!.slice().buffer,
      cachedRead: async (f: TFile) => text(f.path),
      process: async (f: TFile, edit: (data: string) => string) => {
        onProcess?.();
        files.set(f.path, bytes(edit(text(f.path))));
      },
      create,
      createBinary: create,
      modifyBinary: async (f: TFile, data: ArrayBuffer) => void files.set(f.path, new Uint8Array(data)),
      createFolder: async (p: string) => void folders.add(p),
    },
    workspace: { iterateAllLeaves: (each: (leaf: { view: unknown }) => void) => views.forEach((view) => each({ view })) },
    metadataCache: { getFileCache: (f: TFile) => caches.get(f.path) ?? null },
  };
  return {
    app: app as unknown as App,
    files,
    listed,
    folders,
    caches,
    views,
    file,
    text,
    write: (path: string, t: string) => void files.set(path, bytes(t)),
    during: (f: () => void) => (onProcess = f),
  };
}

describe("notes through Obsidian's vault", () => {
  it("reads and writes every byte outside its edit: a byte order mark, CRLF", async () => {
    const v = fakeVault({ "a.md": "\uFEFFone\r\ntwo  \n" });
    const notes = noteBackend(v.app);
    const note = (await notes.readNote("a.md"))!;
    expect(note).toEqual({ text: "\uFEFFone\r\ntwo  \n", sha256: await sha256Hex(v.files.get("a.md")!) });
    await notes.writeNote("a.md", note.text.replace("two", "2"), note.sha256);
    expect(v.files.get("a.md")).toEqual(bytes("\uFEFFone\r\n2  \n"));
  });

  it("doesn't write over a change made meanwhile, at any moment", async () => {
    const v = fakeVault({ "a.md": "one" });
    const notes = noteBackend(v.app);
    const { sha256 } = (await notes.readNote("a.md"))!;
    v.write("a.md", "theirs");
    await expect(notes.writeNote("a.md", "mine", sha256)).rejects.toThrow(/changed while/);
    // Between its own check and Obsidian's write.
    const again = (await notes.readNote("a.md"))!;
    v.during(() => v.write("a.md", "theirs again"));
    await expect(notes.writeNote("a.md", "mine", again.sha256)).rejects.toThrow(/changed while/);
    expect(v.text("a.md")).toBe("theirs again");
    // Expected to be new, or to be there.
    await expect(notes.writeNote("a.md", "mine", null)).rejects.toThrow(/changed while/);
    await expect(notes.writeNote("gone.md", "mine", sha256)).rejects.toThrow(/changed while/);
    expect(v.files.has("gone.md")).toBe(false);
  });

  it("first has open editors write what was just typed, unless they have nothing new", async () => {
    const v = fakeVault({ "a.md": "one" });
    const view = (dirty: boolean, typed: string) =>
      Object.assign(new (TextFileView as unknown as new () => object)(), { file: v.file("a.md"), dirty, save: async () => v.write("a.md", typed) });
    v.views.push(view(true, "one and more"), view(false, "stale"), { file: v.file("a.md"), save: () => Promise.reject(new Error("not a text view")) });
    expect((await noteBackend(v.app).readNote("a.md"))!.text).toBe("one and more");
  });

  it("makes a new note and its folder, not over one Obsidian hasn't listed", async () => {
    const v = fakeVault({});
    const notes = noteBackend(v.app);
    expect(await notes.readNote("Notes/@a.md")).toBeNull();
    await notes.writeNote("Notes/@a.md", "text", null);
    expect(v.folders.has("Notes")).toBe(true);
    expect(v.text("Notes/@a.md")).toBe("text");
    v.write("Notes/@b.md", "from the desktop app just now");
    await expect(notes.readNote("Notes/@b.md")).rejects.toThrow(/already something/);
    await expect(notes.writeNote("Notes/@b.md", "mine", null)).rejects.toThrow(/already something/);
    expect(v.text("Notes/@b.md")).toBe("from the desktop app just now");
  });

  it("takes a note or folder named with other capitals for the one asked for, where the disk does", async () => {
    const v = fakeVault({ "Reading notes/@a.md": "one" }, false);
    v.folders.add("Reading notes");
    const notes = noteBackend(v.app);
    const note = (await notes.readNote("Reading Notes/@A.md"))!;
    expect(note.text).toBe("one");
    await notes.writeNote("Reading Notes/@A.md", "two", note.sha256);
    // A new one goes in the folder as it is named, and so does a folder made in it.
    await notes.writeNote("reading notes/@b.md", "b", null);
    await notes.writeNote("reading notes/More/@c.md", "c", null);
    expect(Object.fromEntries([...v.files.keys()].map((p) => [p, v.text(p)]))).toEqual({
      "Reading notes/@a.md": "two",
      "Reading notes/@b.md": "b",
      "Reading notes/More/@c.md": "c",
    });
    // Where capitals tell files apart, it is another note.
    expect(await noteBackend(fakeVault({ "a.md": "" }).app).readNote("A.md")).toBeNull();
  });

  it("refuses other paths, and notes that aren't text", async () => {
    const v = fakeVault({ "latin.md": new Uint8Array([0x63, 0xe9]) });
    const notes = noteBackend(v.app);
    for (const path of ["a.txt", "../a.md", ".obsidian/a.md", "C:/a.md"]) {
      await expect(notes.readNote(path), path).rejects.toThrow(/plain path/);
      await expect(notes.writeNote(path, "x", null), path).rejects.toThrow(/plain path/);
    }
    await expect(notes.readNote("latin.md")).rejects.toThrow(/not UTF-8/);
    expect(v.files.size).toBe(1);
  });

  it("puts images in the attachment folder under their own names only, once", async () => {
    const png = new Uint8Array([137, 80, 78, 71]);
    setLibraryBackend({ readAttachment: async () => png } as unknown as LibraryBackend);
    const v = fakeVault({});
    const notes = noteBackend(v.app);
    expect(await notes.exportImage("id", "Files/img", "tourmaline-hl-000001.png")).toBe("Files/img/tourmaline-hl-000001.png");
    expect(v.files.get("Files/img/tourmaline-hl-000001.png")).toEqual(png);
    await notes.exportImage("id", "Files/img", "tourmaline-hl-000001.png");
    for (const [folder, name] of [
      ["", "x.png"],
      ["", "../tourmaline-hl-000001.png"],
      [".hidden", "tourmaline-hl-000001.png"],
      ["..", "tourmaline-hl-000001.png"],
    ]) {
      await expect(notes.exportImage("id", folder, name), name).rejects.toThrow(/plain path/);
    }
    expect(v.files.size).toBe(1);
    setLibraryBackend(null);
  });

  it("finds links to blocks in Obsidian's cache, or in the text of a note it hasn't read", async () => {
    const v = fakeVault({ "self.md": "", "a.md": "", "b.md": "", "new.md": "see [x](n.md#^hl-000001)", "code.md": "`[[n#^hl-000001]]`" });
    const link = (l: string) => ({ link: l });
    v.caches.set("self.md", { links: [link("#^hl-000001")] });
    v.caches.set("a.md", { links: [link("Other"), link("n#^hl-000001")] });
    v.caches.set("b.md", { embeds: [link("n#^hl-000002")], frontmatterLinks: [link("n#^hl-000001")] });
    v.caches.set("code.md", {});
    expect(await noteBackend(v.app).findBlockLinks(["hl-000001", "hl-000002"], "Self.md")).toEqual([
      { path: "a.md", blockId: "hl-000001" },
      { path: "b.md", blockId: "hl-000001" },
      { path: "b.md", blockId: "hl-000002" },
      { path: "new.md", blockId: "hl-000001" },
    ]);
  });
});

describe("a dialog's layer", () => {
  it("has its keys to itself: not Obsidian's hotkeys, nor the reader's", () => {
    const scopes: unknown[] = [];
    const keymap = { pushScope: (s: unknown) => scopes.push(s), popScope: (s: unknown) => scopes.splice(scopes.indexOf(s), 1) };
    setHostApp({ keymap } as unknown as App);
    const readerKey = vi.fn();
    const view = render(
      <div onKeyDown={readerKey}>
        <Layer doc={document}>
          <input aria-label="Heading" />
        </Layer>
      </div>,
    );
    expect(scopes).toEqual([expect.any(Scope)]);
    fireEvent.keyDown(screen.getByLabelText("Heading"), { key: "a" });
    expect(readerKey).not.toHaveBeenCalled();
    view.unmount();
    expect(scopes).toEqual([]);
    setHostApp(null);
  });
});
