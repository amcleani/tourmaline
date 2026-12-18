import { TextFileView, TFile, type App, type TAbstractFile } from "obsidian";
import { readAttachment, type NoteBackend, type VaultNote } from "../../../src/platform";
import { sha256Hex } from "../../../src/util/hash";
import { isImageName, isNotePath, isPlainPath } from "./paths";

/** As the desktop app: notes bigger than this are refused. */
const MAX_NOTE_BYTES = 16 * 1024 * 1024;

const withoutBom = (text: string) => text.replace(/^\uFEFF/, "");
const changed = (path: string) => new Error(`${path} changed while Tourmaline was exporting to it; export again`);

/** Exports' notes and images through Obsidian's vault API, by the rules of src-tauri/src/vault.rs. */
export function noteBackend(app: App): NoteBackend {
  const { vault } = app;

  /**
   * What is at a path: Obsidian tells capitals apart, while Windows and
   * macOS (and so the desktop app) take "Notes/a" and "notes/A" for one.
   * `unlisted`: something is there that Obsidian doesn't list (yet).
   */
  const at = async (path: string): Promise<TAbstractFile | "unlisted" | null> => {
    const exact = vault.getAbstractFileByPath(path);
    if (exact) return exact;
    if (!(await vault.adapter.exists(path))) return null;
    const same = vault.getAllLoadedFiles().filter((f) => f.path.toLowerCase() === path.toLowerCase());
    return same.length === 1 ? same[0] : "unlisted";
  };

  const fileAt = async (path: string): Promise<TFile | null> => {
    const found = await at(path);
    if (found instanceof TFile) return found;
    if (found) throw new Error(`there is already something at ${path}; try again, or choose another note`);
    return null;
  };

  const readWhole = async (file: TFile): Promise<VaultNote> => {
    if (file.stat.size > MAX_NOTE_BYTES) throw new Error(`${file.path} is too large to be a note`);
    const bytes = new Uint8Array(await vault.readBinary(file));
    try {
      // (The byte order mark stays, so it is written back.)
      return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes), sha256: await sha256Hex(bytes) };
    } catch {
      throw new Error(`${file.path} is not UTF-8 text`);
    }
  };

  /** Has the note's open editors write what was typed in them in the last moments. */
  const saveEditors = async (file: TFile) => {
    const views: TextFileView[] = [];
    app.workspace.iterateAllLeaves(({ view }) => {
      // `dirty` isn't in the API: an editor known to hold nothing new is left alone.
      if (view instanceof TextFileView && view.file === file && (view as { dirty?: boolean }).dirty !== false) views.push(view);
    });
    for (const view of views) await view.save();
  };

  const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
  /** Makes a folder if it isn't there; resolves to its path as it is named in the vault. */
  const makeFolder = async (folder: string): Promise<string> => {
    if (!folder) return "";
    const found = await at(folder);
    if (found) return found === "unlisted" ? folder : found.path;
    const parent = await makeFolder(folderOf(folder));
    const path = inFolder(parent, nameOf(folder));
    await vault.createFolder(path);
    return path;
  };
  const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
  const inFolder = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);

  const checkNote = (path: string) => {
    if (!isNotePath(path)) throw new Error(`${path} is not a plain path to a note in the vault`);
  };

  return {
    async readNote(path) {
      checkNote(path);
      const file = await fileAt(path);
      if (!file) return null;
      await saveEditors(file);
      return readWhole(file);
    },

    async writeNote(path, text, expected) {
      checkNote(path);
      const file = await fileAt(path);
      if (!file) {
        if (expected !== null) throw changed(path);
        await vault.create(inFolder(await makeFolder(folderOf(path)), nameOf(path)), text);
        return;
      }
      await saveEditors(file);
      const now = await readWhole(file);
      if (now.sha256 !== expected) throw changed(path);
      // Obsidian reads, compares and writes in one go; an editor open on the
      // note with something still unsaved then merges the two itself.
      let same = false;
      await vault.process(file, (data) => {
        same = withoutBom(data) === withoutBom(now.text);
        return same ? text : data;
      });
      if (!same) throw changed(path);
    },

    async exportImage(annotationId, folder, name) {
      const path = folder ? `${folder}/${name}` : name;
      if (!isImageName(name) || !isPlainPath(path)) throw new Error(`${path} is not a plain path for an image in the vault`);
      const png = await readAttachment(annotationId);
      const file = await fileAt(path);
      const bytes = () => png.slice().buffer as ArrayBuffer;
      if (!file) {
        await vault.createBinary(inFolder(await makeFolder(folder), name), bytes());
      } else {
        const there = new Uint8Array(await vault.readBinary(file));
        if (there.length !== png.length || there.some((b, i) => b !== png[i])) await vault.modifyBinary(file, bytes());
      }
      return path;
    },

    async findBlockLinks(blockIds, except) {
      const found: { path: string; blockId: string }[] = [];
      for (const file of vault.getMarkdownFiles()) {
        if (file.path.toLowerCase() === except.toLowerCase()) continue;
        const cache = app.metadataCache.getFileCache(file);
        // A note Obsidian hasn't read yet is searched as text (as the desktop app does all of them).
        const links = cache
          ? [...(cache.links ?? []), ...(cache.embeds ?? []), ...(cache.frontmatterLinks ?? [])].map((l) => l.link)
          : [await vault.cachedRead(file)];
        for (const blockId of blockIds) if (links.some((l) => l.includes(`#^${blockId}`))) found.push({ path: file.path, blockId });
      }
      return found.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.blockId < b.blockId ? -1 : 1));
    },
  };
}
