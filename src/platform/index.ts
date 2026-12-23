// Bridge between the UI and the Rust side. When the UI runs in a plain browser
// (vite dev server, tests) it falls back to web APIs and an in-memory library
// so it stays usable.

import type {
  Annotation,
  AnnotationEdit,
  Category,
  ImportResult,
  NewAnnotation,
  PageHash,
  PlacementUpdate,
} from "../annotations/types";
import type { VaultMathSettings } from "../math/settings";
import type { VaultSettings } from "../vault/notes";
import type { VaultIndex } from "../notes/wikilinks";
import type { WriteAnnotation } from "../annotations/writeback";
import { sha256Hex } from "../util/hash";
import { MemoryLibrary, type LibraryBackend, type LibraryChange } from "./memoryLibrary";
import type { LocalLibrary } from "../store/desktopSync";
import type { StoreFs } from "../store/fs";

export { sha256Hex };
export type { LibraryBackend, LibraryChange };

export interface DocumentInfo {
  /** SHA-256 of this exact version of the file. */
  fileId: string;
  /** The paper: owns annotations and the reading position across renames and new versions. */
  workId: string;
  path: string | null;
  name: string;
  size: number;
  /** Unix milliseconds. */
  lastOpened: number;
  /** Reading position JSON saved by savePosition, if any. */
  lastPosition?: string | null;
  /**
   * Set when this file replaced another at the same path and hasn't been
   * checked yet: compare the text, then setTextSample (same paper) or
   * detachFile (a different paper).
   */
  previousVersion?: { fileId: string; textSample: string | null } | null;
  /** The paper's bibliography entry, if linked. */
  citekey?: string | null;
  /** An entry this paper must not be matched to again (the user said it's a different paper). */
  citekeyDeclined?: string | null;
}

export interface OpenedDocument {
  info: DocumentInfo;
  bytes: Uint8Array;
}

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** For this folder only: everything else goes through its functions. */
export async function invoke<T>(cmd: string, args?: Record<string, unknown> | Uint8Array, headers?: Record<string, string>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args, headers ? { headers } : undefined);
}

let memory: MemoryLibrary | null = null;
/** The browser stand-in for the library (exported for tests). */
export function memoryLibrary(): MemoryLibrary {
  return (memory ??= new MemoryLibrary());
}

let backend: LibraryBackend | null = null;
/** The library outside the desktop app: the one set (the Obsidian plugin's vault store), else the browser stand-in. */
function library(): LibraryBackend {
  return backend ?? memoryLibrary();
}

/** Keeps annotations and categories in `b` instead of the browser stand-in (the Obsidian plugin); null to stop. */
export function setLibraryBackend(b: LibraryBackend | null): void {
  backend = b;
}

/**
 * Calls `handler` when the library changes outside this caller: another view
 * of the same paper, or another program (through the vault store).
 */
export function onLibraryChange(handler: (change: LibraryChange) => void): () => void {
  if (!isTauri()) return library().subscribe?.(handler) ?? (() => {});
  changeHandlers.add(handler);
  return () => void changeHandlers.delete(handler);
}

const changeHandlers = new Set<(change: LibraryChange) => void>();
/** Desktop app: tells the views that sharing with the vault changed the library. */
export function libraryChanged(change: LibraryChange): void {
  for (const handler of [...changeHandlers]) handler(change);
}

/** Desktop app: what shares the library with the vault (store/desktopSync.ts), while a vault is chosen. */
export interface LibrarySync {
  /** This app changed a paper's annotations, or (null) the categories. */
  touched(workId: string | null): void;
  /** Before a paper's annotations are used: whether sharing changed them. */
  opening(workId: string): Promise<boolean>;
  /** Takes in what the vault has of a paper that isn't open. */
  stored(workId: string): Promise<void>;
  flush(): Promise<void>;
}
let librarySync: LibrarySync | null = null;
export function setLibrarySync(sync: LibrarySync | null): void {
  librarySync = sync;
}

/** Takes in what the vault has for a paper being opened; true if its annotations changed. */
export async function syncOpening(workId: string): Promise<boolean> {
  return (await librarySync?.opening(workId)) ?? false;
}

/** The same for a paper that isn't open (Export all): a paper the vault doesn't have stays out of it. */
export async function syncStored(workId: string): Promise<void> {
  await librarySync?.stored(workId);
}

/** Writes changes not shared with the vault yet (quitting). */
export async function flushLibrarySync(): Promise<void> {
  await librarySync?.flush();
}

/** The paper of each annotation seen, as some commands name only the annotation. */
const paperOf = new Map<string, string>();
const seen = <T extends Annotation | Annotation[]>(a: T): T => {
  for (const x of [a].flat() as Annotation[]) paperOf.set(x.id, x.workId);
  return a;
};
const touched = (annotationIds: Iterable<string>) => {
  for (const work of new Set([...annotationIds].map((id) => paperOf.get(id)))) if (work) librarySync?.touched(work);
};
/** A changed annotation, once its paper is marked to be shared. */
const changed = (a: Annotation): Annotation => {
  touched([seen(a).id]);
  return a;
};

/** Splits `open_document`'s response: u32 header length, JSON header, file bytes. */
export function unpackDocument(buffer: ArrayBuffer): OpenedDocument {
  const view = new DataView(buffer);
  const headerLength = view.getUint32(0, true);
  const header = new TextDecoder().decode(new Uint8Array(buffer, 4, headerLength));
  return { info: JSON.parse(header) as DocumentInfo, bytes: new Uint8Array(buffer, 4 + headerLength) };
}

export async function openPdfAtPath(path: string): Promise<OpenedDocument> {
  return unpackDocument(await invoke<ArrayBuffer>("open_document", { path }));
}

/** Shows a file picker. Resolves to null if the user cancels. */
export async function pickAndOpenPdf(): Promise<OpenedDocument | null> {
  if (isTauri()) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const path = await open({
      multiple: false,
      directory: false,
      filters: [{ name: "PDF documents", extensions: ["pdf"] }],
    });
    return path ? openPdfAtPath(path) : null;
  }
  return pickInBrowser();
}

export async function recentDocuments(limit = 10): Promise<DocumentInfo[]> {
  if (!isTauri()) return [];
  return invoke<DocumentInfo[]>("recent_documents", { limit });
}

/** Papers with a citekey and annotations to export, each with a file that still exists (Export all papers with changes). */
export async function annotatedWorks(): Promise<DocumentInfo[]> {
  if (!isTauri()) return [];
  return invoke<DocumentInfo[]>("annotated_works");
}

/** A PDF's bytes without opening it (Recent is unchanged); refused if the file is no longer the version `fileId`. */
export async function readPdf(path: string, fileId: string): Promise<Uint8Array> {
  if (!isTauri()) throw new Error("not available in the browser");
  return new Uint8Array(await invoke<ArrayBuffer>("read_pdf", { path, fileId }));
}

/** Records the start of a file's text; also marks a new version as checked. */
export async function setTextSample(fileId: string, sample: string): Promise<void> {
  if (isTauri()) await invoke("set_text_sample", { fileId, sample });
}

/** Gives a file that turned out to be a different paper its own work. */
export async function detachFile(fileId: string, sample: string): Promise<DocumentInfo> {
  if (!isTauri()) throw new Error("not available in the browser");
  return invoke<DocumentInfo>("detach_file", { fileId, sample });
}

export async function savePosition(workId: string, position: string): Promise<void> {
  if (isTauri()) await invoke("save_position", { workId, position });
}

// ---- Annotations -------------------------------------------------------------

export async function listAnnotations(workId: string, fileId: string): Promise<Annotation[]> {
  if (!isTauri()) return library().list(workId, fileId);
  return seen(await invoke<Annotation[]>("list_annotations", { workId, fileId }));
}

export async function createAnnotation(annotation: NewAnnotation): Promise<Annotation> {
  if (!isTauri()) return library().create(annotation);
  return changed(await invoke<Annotation>("create_annotation", { annotation: annotation as unknown as Record<string, unknown> }));
}

/** Imports annotations found in a PDF; each only once per paper (even after it's deleted). */
export async function importAnnotations(annotations: NewAnnotation[]): Promise<ImportResult> {
  if (!isTauri()) return library().import(annotations);
  const result = await invoke<ImportResult>("import_annotations", { annotations: annotations as unknown as Record<string, unknown>[] });
  touched(seen(result.created).map((a) => a.id));
  return result;
}

/**
 * Writes annotations into the PDF on disk (backed up first, appended as an
 * incremental update). Resolves to the file's new version, or null if the
 * file already had everything (nothing was written).
 */
export async function saveAnnotationsToPdf(
  path: string,
  fileId: string,
  workId: string,
  annotations: WriteAnnotation[],
): Promise<DocumentInfo | null> {
  if (!isTauri()) throw new Error("saving into the PDF needs the desktop app");
  return invoke<DocumentInfo | null>("save_annotations_to_pdf", {
    path,
    fileId,
    workId,
    annotations: annotations as unknown as Record<string, unknown>[],
  });
}

/**
 * Corrects the notes of imported annotations the user hasn't changed, which
 * then still count as unchanged. Resolves to the ids corrected.
 */
export async function repairImportedNotes(repairs: { id: string; note: string }[]): Promise<string[]> {
  if (repairs.length === 0) return [];
  if (!isTauri()) return library().repairImportedNotes(repairs);
  const ids = await invoke<string[]>("repair_imported_notes", { repairs });
  touched(ids);
  return ids;
}

/** Keys of the annotations already imported into a paper (deleted ones too). */
export async function importedKeys(workId: string): Promise<string[]> {
  if (!isTauri()) return library().importedKeys(workId);
  return invoke<string[]>("imported_keys", { workId });
}

/** pdf.js id → /NM name of the annotations in a PDF (pdf.js doesn't read /NM). Empty in a browser. */
export async function pdfAnnotationNames(path: string | null, fileId: string): Promise<Map<string, string>> {
  if (!isTauri() || !path) return new Map();
  const names = await invoke<{ page: number; id: string; name: string }[]>("pdf_annotation_names", { path, fileId });
  return new Map(names.map((n) => [n.id, n.name]));
}

export async function updateAnnotation(id: string, fileId: string, edit: AnnotationEdit): Promise<Annotation> {
  if (!isTauri()) return library().update(id, fileId, edit);
  return changed(await invoke<Annotation>("update_annotation", { id, fileId, edit: edit as unknown as Record<string, unknown> }));
}

export async function deleteAnnotation(id: string): Promise<void> {
  if (!isTauri()) return library().delete(id);
  await invoke("delete_annotation", { id });
  touched([id]);
}

export async function restoreAnnotation(id: string, fileId: string): Promise<Annotation> {
  if (!isTauri()) return library().restore(id, fileId);
  return changed(await invoke<Annotation>("restore_annotation", { id, fileId }));
}

export async function savePlacements(fileId: string, updates: PlacementUpdate[], pageHashes: PageHash[]): Promise<void> {
  if (!isTauri()) return library().savePlacements(fileId, updates, pageHashes);
  await invoke("save_placements", { fileId, updates, pageHashes });
  touched(updates.map((u) => u.annotationId));
}

export async function listCategories(): Promise<Category[]> {
  if (!isTauri()) return library().listCategories();
  return invoke<Category[]>("list_categories");
}

export async function saveCategories(categories: Category[]): Promise<Category[]> {
  if (!isTauri()) return library().saveCategories(categories);
  const saved = await invoke<Category[]>("save_categories", { categories });
  librarySync?.touched(null);
  return saved;
}

/** Stores the PNG of an area annotation; resolves to its path relative to the data folder. */
export async function saveAttachment(annotationId: string, png: Uint8Array): Promise<string> {
  if (!isTauri()) return library().saveAttachment(annotationId, png);
  const path = await invoke<string>("save_attachment", png, { "annotation-id": annotationId });
  touched([annotationId]);
  return path;
}

export async function readAttachment(annotationId: string): Promise<Uint8Array> {
  if (!isTauri()) return library().readAttachment(annotationId);
  return new Uint8Array(await invoke<ArrayBuffer>("read_attachment", { id: annotationId }));
}

// ---- Obsidian vault (read only) ---------------------------------------------

/** The vault chosen with File › Choose Obsidian vault, if any. */
export async function savedVault(): Promise<string | null> {
  // Browser only: `?preamble=/test/fixtures/math/preamble.sty` stands in for a vault.
  if (!isTauri()) return new URLSearchParams(window.location.search).get("preamble");
  return getState("vault");
}

/** Asks for a folder, checks it is an Obsidian vault and remembers it. Null if cancelled. */
export async function chooseVault(): Promise<string | null> {
  if (!isTauri()) throw new Error("choosing a vault needs the desktop app");
  const { open } = await import("@tauri-apps/plugin-dialog");
  const path = await open({ directory: true, multiple: false, title: "Choose your Obsidian vault" });
  if (!path) return null;
  await invoke("check_vault", { path });
  await setState("vault", path);
  return path;
}

/** How the vault renders math (its MathJax plugins' settings and preamble). */
export async function readMathSettings(vault: string): Promise<VaultMathSettings> {
  if (isTauri()) return invoke<VaultMathSettings>("math_settings", { vault });
  const response = await fetch(vault);
  if (!response.ok) throw new Error(`${vault}: ${response.status}`);
  return { latestMathjax: null, preamble: await response.text(), sources: [] };
}

/** Where the vault keeps literature notes and the bibliography (Citations plugin settings). */
export async function readVaultSettings(vault: string): Promise<VaultSettings | null> {
  if (!isTauri()) return null;
  return invoke<VaultSettings>("vault_settings", { vault });
}

/** The vault's notes for `[[` autocomplete (read only; re-reads only notes that changed). */
export async function readVaultIndex(vault: string): Promise<VaultIndex | null> {
  if (!isTauri()) return null;
  return invoke<VaultIndex>("vault_index", { vault });
}

/** Whether a file exists at a path relative to the vault. */
export async function vaultFileExists(vault: string, path: string): Promise<boolean> {
  if (!isTauri()) return false;
  return invoke<boolean>("vault_file_exists", { vault, path });
}

export interface VaultNote {
  text: string;
  /** SHA-256 of the file's bytes, passed back to writeNote. */
  sha256: string;
}

/**
 * Notes of the vault for exporting, outside the desktop app: the Obsidian
 * plugin's, through Obsidian's API (paths relative to the vault). The same
 * rules as the Rust commands of src-tauri/src/vault.rs.
 */
export interface NoteBackend {
  readNote(path: string): Promise<VaultNote | null>;
  writeNote(path: string, text: string, expected: string | null): Promise<void>;
  exportImage(annotationId: string, folder: string, name: string): Promise<string>;
  findBlockLinks(blockIds: string[], except: string): Promise<{ path: string; blockId: string }[]>;
}
let noteBackend: NoteBackend | null = null;
export function setNoteBackend(b: NoteBackend | null): void {
  noteBackend = b;
}

/** A note in the vault (path relative to it); null if there is none. */
export async function readNote(vault: string, path: string): Promise<VaultNote | null> {
  if (noteBackend) return noteBackend.readNote(path);
  if (!isTauri()) throw new Error("exporting to the vault needs the desktop app");
  return invoke<VaultNote | null>("read_note", { vault, path });
}

/**
 * Writes a note in the vault, refused if it changed since it was read
 * (`expected`: readNote's sha256, or null for a note that didn't exist).
 */
export async function writeNote(vault: string, path: string, text: string, expected: string | null): Promise<void> {
  if (noteBackend) return noteBackend.writeNote(path, text, expected);
  if (!isTauri()) throw new Error("exporting to the vault needs the desktop app");
  return invoke("write_note", { vault, path, text, expected });
}

/** Copies an area annotation's image into a vault folder ("" = its root); resolves to its path in the vault. */
export async function exportImage(vault: string, annotationId: string, folder: string, name: string): Promise<string> {
  if (noteBackend) return noteBackend.exportImage(annotationId, folder, name);
  if (!isTauri()) throw new Error("exporting to the vault needs the desktop app");
  return invoke<string>("export_image", { vault, id: annotationId, folder, name });
}

/** Notes in the vault, other than `except`, that link to any of these blocks. */
export async function findBlockLinks(
  vault: string,
  blockIds: string[],
  except: string,
): Promise<{ path: string; blockId: string }[]> {
  if (blockIds.length === 0) return [];
  if (noteBackend) return noteBackend.findBlockLinks(blockIds, except);
  if (!isTauri()) return [];
  return invoke("find_block_links", { vault, blockIds, except });
}

// ---- Annotations shared with the Obsidian plugin (phase 14d) ----------------------

/** A file of the store as Rust names it: by kind and id, never by a path. */
function storeEntry(path: string): { kind: "work" | "exports"; id: string } | { kind: "categories" | "exportSettings" } {
  if (path === ".tourmaline/categories.json") return { kind: "categories" };
  if (path === ".tourmaline/export-settings.json") return { kind: "exportSettings" };
  const [, folder, id] = /^\.tourmaline\/(works|exports)\/([0-9a-f-]+)\.json$/.exec(path) ?? [];
  if (!id) throw new Error(`${path} isn't in the vault's annotation store`);
  return { kind: folder === "works" ? "work" : "exports", id };
}

/** The vault's `.tourmaline/` for VaultLibrary and ExportStore in the desktop app (vault_store.rs). Pictures go through exchangeAttachments. */
export function vaultStoreFs(vault: string): StoreFs {
  const pictures = () => Promise.reject(new Error("pictures are copied by exchangeAttachments"));
  return {
    read: (path) => invoke<string | null>("vault_store_read", { vault, entry: storeEntry(path) }),
    write: (path, text) => invoke("vault_store_write", { vault, entry: storeEntry(path), text }),
    readBinary: pictures,
    writeBinary: pictures,
    mtime: (path) => invoke<number | null>("vault_store_modified", { vault, entry: storeEntry(path) }),
    list: async (folder) =>
      (await invoke<{ id: string; modified: number }[]>("vault_store_works", { vault })).map((w) => ({
        path: `${folder}/${w.id}.json`,
        mtime: w.modified,
      })),
    // Made by the first write.
    mkdir: async () => {},
    rename: (from, to) => {
      const stamp = Number(/\.damaged-(\d+)$/.exec(to)?.[1]);
      return invoke("vault_store_set_aside", { vault, entry: storeEntry(from), stamp });
    },
  };
}

/** The desktop library's side of sharing with a vault (sync.rs). */
export function desktopLibrary(vault: string): LocalLibrary {
  return {
    exportWork: (workId) => invoke("sync_export", { vault, workId }),
    applyWork: (workId, patch) => invoke("sync_apply", { vault, workId, patch }),
    foreignFiles: (workId, fileIds) => invoke("sync_foreign_files", { workId, fileIds }),
    exchangeAttachments: (ids) => invoke("vault_store_attachments", { vault, ids }),
    categories: () => invoke("sync_categories"),
    applyCategories: (data, base) => invoke("sync_apply_categories", { data, base }),
  };
}

// ---- Export to a file of the user's choice (phase 13) ----------------------------
// The file is chosen in a Save dialog and kept by the Rust side for the
// paper (app state `export.file:<work id>`, read with getState): these
// name the paper, never a path.

/** App state key of the file a paper exports to ("" or absent: its literature note). */
export const exportFileKey = (workId: string) => `export.file:${workId}`;

/** Asks where to export a paper's annotations and remembers it; null if cancelled. `folder`: where the dialog starts. */
export async function chooseExportFile(workId: string, suggestedName: string, folder: string | null): Promise<string | null> {
  if (!isTauri()) throw new Error("exporting to a file needs the desktop app");
  return invoke<string | null>("choose_export_file", { workId, suggestedName, folder });
}

/** The paper exports to its literature note again. */
export async function forgetExportFile(workId: string): Promise<void> {
  if (!isTauri()) return;
  return invoke("forget_export_file", { workId });
}

/** The file a paper exports to, as readNote; null if it doesn't exist yet. */
export async function readExportFile(workId: string): Promise<VaultNote | null> {
  if (!isTauri()) throw new Error("exporting to a file needs the desktop app");
  return invoke<VaultNote | null>("read_export_file", { workId });
}

/** Writes the file a paper exports to, refused if it changed since it was read (as writeNote). */
export async function writeExportFile(workId: string, text: string, expected: string | null): Promise<void> {
  if (!isTauri()) throw new Error("exporting to a file needs the desktop app");
  return invoke("write_export_file", { workId, text, expected });
}

/** Copies an area annotation's image next to the file a paper exports to; resolves to its file name. */
export async function exportImageBeside(workId: string, annotationId: string, name: string): Promise<string> {
  if (!isTauri()) throw new Error("exporting to a file needs the desktop app");
  return invoke<string>("export_image_beside", { workId, id: annotationId, name });
}

/** The JabRef bibliography's text. Only ever read. */
export async function readBibliography(path: string): Promise<{ text: string; modified: number }> {
  if (!isTauri()) {
    // Browser only: `?bib=/test/…` serves a .bib from the dev server.
    const response = await fetch(path);
    if (!response.ok) throw new Error(`${path}: ${response.status}`);
    return { text: await response.text(), modified: 0 };
  }
  return invoke("read_bibliography", { path });
}

export async function bibliographyModified(path: string): Promise<number> {
  if (!isTauri()) return 0;
  return invoke<number>("bibliography_modified", { path });
}

/**
 * Links a file's paper to a bibliography entry. If another paper in the
 * library has that entry and this one has no annotations, the file joins it
 * as a new version (then `previousVersion` is set, as for a new version at a
 * known path).
 */
export async function linkCitekey(fileId: string, citekey: string): Promise<DocumentInfo> {
  if (!isTauri()) throw new Error("linking to the bibliography needs the desktop app");
  return invoke<DocumentInfo>("link_citekey", { fileId, citekey });
}

/** For a tourmaline:// link: the paper's newest file that still exists. */
export async function locateWork(workId: string | null, blockId: string | null): Promise<DocumentInfo | null> {
  if (!isTauri()) return null;
  return invoke<DocumentInfo | null>("locate_work", { workId, blockId });
}

/** Calls `handler` with each tourmaline:// link the app is opened with, now and later. */
export async function onReaderLinks(handler: (url: string) => void): Promise<() => void> {
  if (!isTauri()) return () => {};
  const { getCurrent, onOpenUrl } = await import("@tauri-apps/plugin-deep-link");
  const unlisten = await onOpenUrl((urls) => urls.forEach(handler));
  // The link the app was started with, if any.
  (await getCurrent().catch(() => null))?.forEach(handler);
  return unlisten;
}

/**
 * PDFs handed to the app by Windows ("Open with Tourmaline"): those it was
 * started with, then any opened while it runs.
 */
export async function onOpenFiles(handler: (paths: string[]) => void): Promise<() => void> {
  if (!isTauri()) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  // The files wait in Rust until taken, so none is lost while nothing listens.
  const take = async () => {
    const paths = await invoke<string[]>("take_launch_files");
    if (paths.length > 0) handler(paths);
  };
  const unlisten = await listen("open-files", () => {
    take().catch((e) => console.error("Could not take the files to open", e));
  });
  await take();
  return unlisten;
}

export async function copyText(text: string): Promise<void> {
  if (isTauri()) {
    const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
    return writeText(text);
  }
  return navigator.clipboard.writeText(text);
}

/** Opens the file's folder in Explorer with the file selected. */
export async function showInFolder(path: string): Promise<void> {
  if (!isTauri()) throw new Error("Only the desktop app can show a file in its folder");
  // As for our own file commands: only PDFs (the permission itself has no scope).
  if (!/\.pdf$/i.test(path)) throw new Error("Only PDF files can be shown in their folder");
  const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
  return revealItemInDir(path);
}

/** Opens a web or mail link from a PDF in the default browser or mail program. */
export async function openExternal(url: string): Promise<void> {
  if (!/^(https?:|mailto:)/i.test(url)) throw new Error(`Tourmaline doesn't open ${url.split(":")[0]} links`);
  if (!isTauri()) {
    window.open(url, "_blank", "noopener");
    return;
  }
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  return openUrl(url);
}

/** Opens an obsidian:// link. */
export async function openInObsidian(url: string): Promise<void> {
  if (!url.startsWith("obsidian://")) throw new Error("not an Obsidian link");
  if (!isTauri()) {
    window.open(url);
    return;
  }
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  return openUrl(url);
}

// ---- App state and window ----------------------------------------------------

/** Small persistent app state (open tabs, layout). Falls back to localStorage in a browser. */
export async function getState(key: string): Promise<string | null> {
  if (isTauri()) return invoke<string | null>("get_state", { key });
  try {
    return localStorage.getItem(`tourmaline:${key}`);
  } catch {
    return null;
  }
}

export async function setState(key: string, value: string): Promise<void> {
  if (isTauri()) return invoke("set_state", { key, value });
  try {
    localStorage.setItem(`tourmaline:${key}`, value);
  } catch {
    // Storage unavailable (private mode); state just isn't remembered.
  }
}

/**
 * Runs `handler` (awaited) before the window closes. Returns an unsubscribe
 * function. Outside Tauri this is best effort (pagehide).
 */
export async function onWindowClose(handler: () => Promise<void>): Promise<() => void> {
  if (isTauri()) {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    return getCurrentWindow().onCloseRequested(async () => {
      await handler();
    });
  }
  const listener = () => void handler();
  window.addEventListener("pagehide", listener);
  return () => window.removeEventListener("pagehide", listener);
}

/**
 * Sets the size of the window's contents (View › Appearance): the webview's
 * zoom, which also raises the pixel density pages are drawn at, so they stay sharp.
 */
export async function setUiScale(scale: number): Promise<void> {
  if (isTauri()) {
    const { getCurrentWebview } = await import("@tauri-apps/api/webview");
    await getCurrentWebview().setZoom(scale);
  } else {
    document.documentElement.style.zoom = scale === 1 ? "" : String(scale);
  }
}

export interface AvailableUpdate {
  version: string;
  /** The release notes, if any. */
  notes: string | null;
  /** Downloads and installs it, then starts the new version. `progress` gets 0-1 while downloading (when the size is known). */
  install(progress?: (fraction: number) => void): Promise<void>;
}

/** A newer signed release, if there is one (the endpoint is plugins.updater in tauri.conf.json). */
export async function checkForUpdate(): Promise<AvailableUpdate | null> {
  if (!isTauri()) return null;
  const { check } = await import("@tauri-apps/plugin-updater");
  const update = await check();
  if (!update) return null;
  return {
    version: update.version,
    notes: update.body?.trim() || null,
    async install(progress) {
      let total = 0;
      let done = 0;
      await update.downloadAndInstall((event) => {
        if (event.event === "Started") total = event.data.contentLength ?? 0;
        else if (event.event === "Progress" && total > 0) progress?.(Math.min(1, (done += event.data.chunkLength) / total));
      });
      // On Windows the installer has taken over by now; elsewhere, restart into the new version.
      const { relaunch } = await import("@tauri-apps/plugin-process");
      await relaunch();
    },
  };
}

/** Tourmaline's version ("0.1.0"). */
export async function appVersion(): Promise<string> {
  if (!isTauri()) return "development";
  const { getVersion } = await import("@tauri-apps/api/app");
  return getVersion();
}

export async function quitApp(): Promise<void> {
  if (isTauri()) {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().close();
  } else {
    window.close();
  }
}

/**
 * Browser only (`npm run dev`): opens a PDF served by the dev server, so the
 * UI can be tried without the file picker: `?pdf=/test/fixtures/two-column.pdf`.
 */
export async function openPdfFromUrl(url: string): Promise<OpenedDocument> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const id = await sha256Hex(bytes);
  const name = decodeURIComponent(url.split("/").pop() || "document.pdf");
  return { info: { fileId: id, workId: id, path: null, name, size: bytes.length, lastOpened: Date.now() }, bytes };
}

function pickInBrowser(): Promise<OpenedDocument | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/pdf,.pdf";
    input.addEventListener("cancel", () => resolve(null));
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (!file) return resolve(null);
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const id = await sha256Hex(bytes);
        resolve({
          info: { fileId: id, workId: id, path: null, name: file.name, size: file.size, lastOpened: Date.now() },
          bytes,
        });
      } catch (err) {
        reject(err);
      }
    });
    input.click();
  });
}

