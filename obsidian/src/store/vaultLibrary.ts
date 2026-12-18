import type {
  Annotation,
  AnnotationEdit,
  Category,
  ImportResult,
  NewAnnotation,
  PageHash,
  PlacementUpdate,
} from "../../../src/annotations/types";
import { DEFAULT_CATEGORIES, type LibraryBackend, type LibraryChange } from "../../../src/platform/memoryLibrary";
import { looksLikeSamePaper } from "../../../src/annotations/version";
import type { StoreFs } from "./fs";
import {
  FORMAT,
  emptyWork,
  mergeWork,
  parseCategories,
  parseWork,
  sameWork,
  serialiseWork,
  viewOn,
  workIdFor,
  type CategoriesData,
  type StoredAnnotation,
  type WorkData,
} from "./workData";

export const STORE_ROOT = ".tourmaline";
const WORKS = `${STORE_ROOT}/works`;
const ATTACHMENTS = `${STORE_ROOT}/attachments`;
const CATEGORIES = `${STORE_ROOT}/categories.json`;

const workPath = (id: string) => `${WORKS}/${id}.json`;
const attachmentPath = (id: string) => `${ATTACHMENTS}/${id}.png`;

interface Cached<T> {
  data: T;
  /** The file's mtime when last read or written; null while it isn't on disk. */
  mtime: number | null;
}

/** Which paper a PDF is, and which version of its file. */
export interface Identity {
  workId: string;
  fileId: string;
  /**
   * The file joined its paper only by its path (a new version, or another
   * paper saved under the same name): `checkText` decides before its
   * annotations are shown.
   */
  unconfirmed?: boolean;
}

/**
 * The plugin's annotation library, kept in the vault (`.tourmaline/`, see
 * workData.ts). Obsidian sends no events for hidden folders, so a file is
 * read again whenever its mtime changed, and merged with what this library
 * holds; every change reads (if needed), changes and writes one work file,
 * one change per work at a time. A paper gets a file only once it has an
 * annotation: until then it lives here only.
 */
export class VaultLibrary implements LibraryBackend {
  private works = new Map<string, Cached<WorkData>>();
  private byFile = new Map<string, string>();
  private byPath = new Map<string, string>();
  private ofAnnotation = new Map<string, string>();
  private categories: Cached<CategoriesData> | null = null;
  /** Mtimes of the work files seen by the last scan, by path. */
  private scannedAt = new Map<string, number>();
  private scanning: Promise<void> | null = null;
  private queues = new Map<string, Promise<unknown>>();
  private listeners = new Set<(change: LibraryChange) => void>();
  private last = 0;

  constructor(
    private fs: StoreFs,
    private clock: () => number = Date.now,
    /** Something the user should know about (a damaged file set aside). */
    private warn: (message: string) => void = (m) => console.warn(`Tourmaline: ${m}`),
  ) {}

  private now() {
    return (this.last = Math.max(this.clock(), this.last + 1));
  }

  subscribe(handler: (change: LibraryChange) => void): () => void {
    this.listeners.add(handler);
    return () => this.listeners.delete(handler);
  }

  private emit(change: LibraryChange) {
    for (const l of this.listeners) {
      try {
        l(change);
      } catch (err) {
        console.error("Tourmaline: a library listener failed", err);
      }
    }
  }

  /** Runs tasks on one key (a work, the categories) one at a time. */
  private run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const run = (this.queues.get(key) ?? Promise.resolve()).then(task, task);
    this.queues.set(
      key,
      run.catch(() => undefined),
    );
    return run;
  }

  private index(work: WorkData) {
    for (const [fileId, file] of Object.entries(work.files)) {
      this.byFile.set(fileId, work.id);
      for (const path of file.paths) this.byPath.set(path, work.id);
    }
    for (const a of work.annotations) this.ofAnnotation.set(a.id, work.id);
  }

  // ---- Reading and writing work files ------------------------------------------

  /** Reads every work file that changed since the last scan (all of them the first time). */
  private scan(): Promise<void> {
    return (this.scanning ??= (async () => {
      try {
        for (const path of await this.fs.list(WORKS)) {
          if (!path.endsWith(".json")) continue;
          const mtime = await this.fs.mtime(path);
          if (mtime === null || this.scannedAt.get(path) === mtime) continue;
          this.scannedAt.set(path, mtime);
          const id = path.slice(WORKS.length + 1, -".json".length);
          await this.run(id, () => this.load(id)).catch((err) => console.warn(`Tourmaline: skipped ${path}`, err));
        }
      } finally {
        this.scanning = null;
      }
    })());
  }

  /** The work as stored, read again if its file changed (call inside run). */
  private async load(workId: string): Promise<WorkData> {
    const cached = this.works.get(workId);
    const path = workPath(workId);
    const mtime = await this.fs.mtime(path);
    if (mtime === null) return cached?.data ?? emptyWork(workId);
    if (cached && cached.mtime === mtime) return cached.data;
    const text = await this.fs.read(path);
    if (text === null) return cached?.data ?? emptyWork(workId);
    let disk: WorkData;
    try {
      disk = parseWork(text);
    } catch (err) {
      // Cut short (a crash while writing) or not ours: keep it for the user,
      // and go on with what this library holds, written out at the next change.
      const aside = `${path}.damaged-${this.now()}`;
      await this.fs.rename(path, aside);
      this.warn(`${path} couldn't be read (${err instanceof Error ? err.message : String(err)}); it was kept as ${aside}.`);
      this.works.set(workId, { data: cached?.data ?? emptyWork(workId), mtime: cached?.mtime === null ? null : -1 });
      return this.works.get(workId)!.data;
    }
    const data = cached ? mergeWork(disk, cached.data) : disk;
    this.works.set(workId, { data, mtime });
    this.index(data);
    // Changed by another program (or device): tell the views.
    if (cached && !sameWork(cached.data, data)) this.emit({ kind: "annotations", workId });
    return data;
  }

  private async save(work: WorkData) {
    await this.fs.mkdir(STORE_ROOT);
    await this.fs.mkdir(WORKS);
    const path = workPath(work.id);
    let text = serialiseWork(work);
    let mtime: number | null = null;
    // Read back what was written: another program (or sync) writing in
    // between would otherwise have its change taken for ours and lost.
    for (let tries = 0; ; tries++) {
      await this.fs.write(path, text);
      mtime = await this.fs.mtime(path);
      const back = await this.fs.read(path);
      if (back === text || tries === 2 || back === null) break;
      try {
        work = mergeWork(parseWork(back), work);
      } catch {
        // Not readable: ours stands.
      }
      text = serialiseWork(work);
    }
    this.works.set(work.id, { data: work, mtime });
    if (mtime !== null) this.scannedAt.set(path, mtime);
    this.index(work);
    this.emit({ kind: "annotations", workId: work.id });
  }

  /** Changes a work and writes it (one change per work at a time). */
  private change<T>(workId: string, edit: (work: WorkData) => T): Promise<T> {
    return this.run(workId, async () => {
      const work = structuredClone(await this.load(workId));
      const result = edit(work);
      await this.save(work);
      return result;
    });
  }

  private workOf(annotationId: string): string {
    const workId = this.ofAnnotation.get(annotationId);
    if (!workId) throw new Error(`no annotation ${annotationId}`);
    return workId;
  }

  private static find(work: WorkData, id: string): StoredAnnotation {
    const a = work.annotations.find((x) => x.id === id);
    if (!a) throw new Error(`no annotation ${id}`);
    return a;
  }

  private static recordHashes(work: WorkData, fileId: string, hashes: PageHash[]) {
    const file = (work.files[fileId] ??= { paths: [], pageHashes: {} });
    for (const h of hashes) file.pageHashes[String(h.page)] ??= h.hash;
  }

  // ---- Identity ------------------------------------------------------------------

  /**
   * Which paper these bytes are: the work that has this exact file, else the
   * one whose file was at this path before (a new version), else a new one.
   * Read the bytes' hash before pdf.js takes them over.
   */
  async identify(fileId: string, path: string | null): Promise<Identity> {
    // One at a time, so a tab and an embed opening a new paper together agree on its id.
    return this.run("identify", async () => {
      if (!this.byFile.has(fileId)) await this.scan();
      const known = this.byFile.get(fileId);
      if (known) {
        await this.seenAt(known, fileId, path);
        return { workId: known, fileId };
      }
      const byPath = path ? this.byPath.get(path) : undefined;
      if (byPath) return { workId: byPath, fileId, unconfirmed: true };
      return this.newWork(fileId, path);
    });
  }

  /** A paper of its own for a file (kept here until it has an annotation). */
  private newWork(fileId: string, path: string | null, textSample?: string): Identity {
    const id = workIdFor(fileId);
    const cached = this.works.get(id);
    const work = cached ? structuredClone(cached.data) : emptyWork(id);
    const file = (work.files[fileId] ??= { paths: [], pageHashes: {} });
    if (path && !file.paths.includes(path)) file.paths.push(path);
    if (textSample !== undefined) file.textSample ??= textSample;
    this.works.set(id, { data: work, mtime: cached?.mtime ?? null });
    this.index(work);
    return { workId: id, fileId };
  }

  /**
   * Given the start of the file's text (once pdf.js has it): an unconfirmed
   * file stays with its paper if it looks like the same paper as one of the
   * paper's files (or none has a sample to compare), else gets a paper of
   * its own. Also keeps the sample, for the next version to be compared with.
   */
  checkText(identity: Identity, path: string | null, sample: string): Promise<Identity> {
    const { workId, fileId } = identity;
    return this.run(workId, async () => {
      const work = await this.load(workId);
      if (identity.unconfirmed) {
        const samples = Object.entries(work.files).flatMap(([id, f]) => (id !== fileId && f.textSample ? [f.textSample] : []));
        if (samples.length > 0 && !samples.some((s) => looksLikeSamePaper(s, sample))) {
          return this.newWork(fileId, path, sample);
        }
      } else if (work.files[fileId]?.textSample) return identity;
      const next = structuredClone(work);
      const file = (next.files[fileId] ??= { paths: [], pageHashes: {} });
      if (path && !file.paths.includes(path)) file.paths.push(path);
      file.textSample ??= sample;
      await this.keep(next);
      return { workId, fileId };
    });
  }

  /** Writes a work if it is stored; one that isn't yet (no annotations) changes here only. */
  private async keep(work: WorkData) {
    if (this.works.get(work.id)?.mtime === null) {
      this.works.set(work.id, { data: work, mtime: null });
      this.index(work);
    } else await this.save(work);
  }

  /** Records that a work's file is at a path (and is one of its files). */
  private seenAt(workId: string, fileId: string, path: string | null): Promise<void> {
    return this.run(workId, async () => {
      const work = await this.load(workId);
      const file = work.files[fileId];
      if (file && (!path || file.paths.includes(path))) return;
      const next = structuredClone(work);
      const f = (next.files[fileId] ??= { paths: [], pageHashes: {} });
      if (path) f.paths.push(path);
      await this.keep(next);
    });
  }

  /** A PDF was renamed or moved in the vault. */
  async rename(oldPath: string, newPath: string): Promise<void> {
    // The store may not have been read yet this session.
    if (!this.byPath.has(oldPath)) await this.run("identify", () => this.scan());
    const workId = this.byPath.get(oldPath);
    if (!workId) return;
    this.byPath.delete(oldPath);
    this.byPath.set(newPath, workId);
    return this.run(workId, async () => {
      const work = structuredClone(await this.load(workId));
      let moved = false;
      for (const file of Object.values(work.files)) {
        const i = file.paths.indexOf(oldPath);
        if (i === -1) continue;
        file.paths[i] = newPath;
        file.paths = [...new Set(file.paths)];
        moved = true;
      }
      if (moved) await this.keep(work);
    });
  }

  /** Reads again the files of the works shown so far, and the categories, if they changed on disk (window focus). */
  async refresh(): Promise<void> {
    const stored = [...this.works.entries()].filter(([, c]) => c.mtime !== null).map(([id]) => id);
    await Promise.all(stored.map((id) => this.run(id, () => this.load(id)).catch(() => undefined)));
    await this.run("categories", () => this.loadCategories()).catch(() => undefined);
  }

  // ---- Annotations (LibraryBackend) ------------------------------------------

  list(workId: string, fileId: string): Promise<Annotation[]> {
    return this.run(workId, async () => {
      const work = await this.load(workId);
      return work.annotations.filter((a) => !a.deleted).map((a) => viewOn(work, a, fileId));
    });
  }

  create(n: NewAnnotation): Promise<Annotation> {
    return this.change(n.workId, (work) => {
      const now = this.now();
      const taken = new Set(work.annotations.map((a) => a.blockId));
      let blockId: string;
      do blockId = `hl-${Math.random().toString(36).slice(2, 8).padEnd(6, "0")}`;
      while (taken.has(blockId));
      const stored: StoredAnnotation = {
        id: crypto.randomUUID(),
        kind: n.kind,
        categoryId: n.categoryId,
        colour: n.colour,
        note: n.note,
        quote: n.quote,
        prefix: n.prefix,
        suffix: n.suffix,
        imagePath: null,
        blockId,
        source: n.sourceNm ? "imported" : "tourmaline",
        sourceNm: n.sourceNm ?? null,
        created: n.created ?? now,
        updated: now,
        modified: now,
        deleted: false,
        placements: { [n.fileId]: { ...n.placement, placedAt: now } },
      };
      work.annotations.push(stored);
      VaultLibrary.recordHashes(work, n.fileId, n.pageHashes);
      return viewOn(work, stored, n.fileId);
    });
  }

  async import(list: NewAnnotation[]): Promise<ImportResult> {
    const created: Annotation[] = [];
    const existing: string[] = [];
    for (const n of list) {
      const keys = await this.importedKeys(n.workId);
      if (n.sourceNm && keys.includes(n.sourceNm)) existing.push(n.sourceNm);
      else created.push(await this.create(n));
    }
    return { created, existing };
  }

  importedKeys(workId: string): Promise<string[]> {
    return this.run(workId, async () =>
      (await this.load(workId)).annotations.flatMap((a) => (a.sourceNm ? [a.sourceNm] : [])),
    );
  }

  update(id: string, fileId: string, edit: AnnotationEdit): Promise<Annotation> {
    return this.change(this.workOf(id), (work) => {
      const a = VaultLibrary.find(work, id);
      // Deleted meanwhile (maybe in another view): a late save mustn't bring it back.
      if (a.deleted) throw new Error("the annotation was deleted");
      const now = this.now();
      Object.assign(a, { categoryId: edit.categoryId, colour: edit.colour, note: edit.note, updated: now, modified: now });
      return viewOn(work, a, fileId);
    });
  }

  async repairImportedNotes(repairs: { id: string; note: string }[]): Promise<string[]> {
    const fixed: string[] = [];
    for (const { id, note } of repairs) {
      const workId = this.ofAnnotation.get(id);
      if (!workId) continue;
      const done = await this.change(workId, (work) => {
        const a = work.annotations.find((x) => x.id === id);
        if (!a || a.source !== "imported" || a.updated !== a.created || a.deleted) return false;
        a.note = note;
        a.modified = this.now();
        return true;
      });
      if (done) fixed.push(id);
    }
    return fixed;
  }

  async delete(id: string): Promise<void> {
    await this.change(this.workOf(id), (work) => {
      const a = VaultLibrary.find(work, id);
      a.deleted = true;
      a.modified = this.now();
    });
  }

  restore(id: string, fileId: string): Promise<Annotation> {
    return this.change(this.workOf(id), (work) => {
      const a = VaultLibrary.find(work, id);
      a.deleted = false;
      a.modified = this.now();
      return viewOn(work, a, fileId);
    });
  }

  async savePlacements(fileId: string, updates: PlacementUpdate[], hashes: PageHash[]): Promise<void> {
    const byWork = new Map<string, PlacementUpdate[]>();
    for (const u of updates) {
      const workId = this.workOf(u.annotationId);
      byWork.set(workId, [...(byWork.get(workId) ?? []), u]);
    }
    for (const [workId, list] of byWork) {
      await this.change(workId, (work) => {
        const now = this.now();
        for (const u of list) VaultLibrary.find(work, u.annotationId).placements[fileId] = { ...u.placement, placedAt: now };
        VaultLibrary.recordHashes(work, fileId, hashes);
      });
    }
  }

  // ---- Categories ------------------------------------------------------------------

  private async loadCategories(): Promise<CategoriesData> {
    const mtime = await this.fs.mtime(CATEGORIES);
    const cached = this.categories;
    if (mtime === null) return cached?.data ?? { format: FORMAT, modified: 0, categories: DEFAULT_CATEGORIES };
    if (cached && cached.mtime === mtime) return cached.data;
    const text = await this.fs.read(CATEGORIES);
    if (text === null) return cached?.data ?? { format: FORMAT, modified: 0, categories: DEFAULT_CATEGORIES };
    let disk: CategoriesData;
    try {
      disk = parseCategories(text);
    } catch (err) {
      const aside = `${CATEGORIES}.damaged-${this.now()}`;
      await this.fs.rename(CATEGORIES, aside);
      this.warn(`${CATEGORIES} couldn't be read (${err instanceof Error ? err.message : String(err)}); it was kept as ${aside}.`);
      return cached?.data ?? { format: FORMAT, modified: 0, categories: DEFAULT_CATEGORIES };
    }
    const data = cached && cached.data.modified > disk.modified ? cached.data : disk;
    this.categories = { data, mtime };
    if (cached && JSON.stringify(cached.data) !== JSON.stringify(data)) this.emit({ kind: "categories" });
    return data;
  }

  listCategories(): Promise<Category[]> {
    return this.run("categories", async () => (await this.loadCategories()).categories.map((c) => ({ ...c })));
  }

  saveCategories(list: Category[]): Promise<Category[]> {
    return this.run("categories", async () => {
      const keys = list.filter((c) => !c.deleted && c.hotkey !== null).map((c) => c.hotkey);
      if (new Set(keys).size !== keys.length) throw new Error("Two categories can't use the same key.");
      const before = (await this.loadCategories()).categories;
      const kept = new Set(list.map((c) => c.id));
      const removed = before.filter((c) => !kept.has(c.id)).map((c) => ({ ...c, hotkey: null, deleted: true }));
      const data: CategoriesData = {
        format: FORMAT,
        modified: this.now(),
        categories: [...list.map((c) => ({ ...c, name: c.name.trim() })), ...removed],
      };
      await this.fs.mkdir(STORE_ROOT);
      await this.fs.write(CATEGORIES, `${JSON.stringify(data, null, 1)}\n`);
      this.categories = { data, mtime: await this.fs.mtime(CATEGORIES) };
      this.emit({ kind: "categories" });
      return data.categories.map((c) => ({ ...c }));
    });
  }

  // ---- Area pictures -------------------------------------------------------------

  async saveAttachment(id: string, png: Uint8Array): Promise<string> {
    await this.fs.mkdir(STORE_ROOT);
    await this.fs.mkdir(ATTACHMENTS);
    await this.fs.writeBinary(attachmentPath(id), png);
    const imagePath = `attachments/${id}.png`;
    await this.change(this.workOf(id), (work) => {
      const a = VaultLibrary.find(work, id);
      a.imagePath = imagePath;
      a.modified = this.now();
    });
    return imagePath;
  }

  async readAttachment(id: string): Promise<Uint8Array> {
    const png = await this.fs.readBinary(attachmentPath(id));
    if (!png) throw new Error("no attachment");
    return png;
  }
}
