import type {
  Annotation,
  AnnotationEdit,
  Category,
  ImportResult,
  NewAnnotation,
  PageHash,
  PlacementUpdate,
} from "../annotations/types";
import { DEFAULT_CATEGORIES, type LibraryBackend, type LibraryChange } from "../platform/memoryLibrary";
import { looksLikeSamePaper } from "../annotations/version";
import { areDefault, mergeCategories, parseCategories, sameCategories, serialiseCategories } from "./categoriesData";
import type { StoreFs } from "./fs";
import {
  FORMAT,
  NewerFormatError,
  emptyWork,
  mergeWork,
  parseWork,
  sameAnnotations,
  samePlacement,
  sameWork,
  serialiseWork,
  viewOn,
  workIdFor,
  type CategoriesData,
  type StoredAnnotation,
  type StoredFile,
  type WorkData,
} from "./workData";

export const STORE_ROOT = ".tourmaline";
const WORKS = `${STORE_ROOT}/works`;
const ATTACHMENTS = `${STORE_ROOT}/attachments`;
const CATEGORIES = `${STORE_ROOT}/categories.json`;

const workPath = (id: string) => `${WORKS}/${id}.json`;
const attachmentPath = (id: string) => `${ATTACHMENTS}/${id}.png`;
/** Other files in the folder (a sync service's conflicting copies, damaged ones set aside) aren't works. */
const WORK_FILE = /\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.json$/;

/** A file that can't be read may be half written: how long to wait before looking again, and how often. */
const RETRY_MS = 200;
const RETRIES = 2;
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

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
 * An annotation library kept in the vault (`.tourmaline/`, see workData.ts):
 * the Obsidian plugin's own, and what the desktop app merges its library
 * with (desktopSync.ts). Obsidian sends no events for hidden folders, so a file is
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
  /** Papers that went over to a stored one (`join`), by their old id. */
  private joined = new Map<string, string>();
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

  /** The time of a change to something last changed at `before`: later, even if that was by a clock ahead of this one. */
  private after(before: number) {
    return Math.max(this.now(), before + 1);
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
        for (const { path, mtime } of await this.fs.list(WORKS)) {
          const id = WORK_FILE.exec(path)?.[1];
          if (!id || this.scannedAt.get(path) === mtime) continue;
          try {
            await this.run(id, () => this.load(id));
            this.scannedAt.set(path, mtime);
          } catch (err) {
            if (err instanceof NewerFormatError) this.scannedAt.set(path, mtime);
            console.warn(`Tourmaline: skipped ${path}`, err);
          }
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
    let mtime: number | null;
    let disk: WorkData | null = null;
    for (let tries = 0; ; tries++) {
      mtime = await this.fs.mtime(path);
      if (cached && mtime !== null && cached.mtime === mtime) return cached.data;
      const text = mtime === null ? null : await this.fs.read(path);
      if (text === null) {
        // Not there (any more): what this library holds is written at the next change.
        if (cached) cached.mtime = null;
        return cached?.data ?? emptyWork(workId);
      }
      try {
        disk = { ...parseWork(text), id: workId };
        break;
      } catch (err) {
        if (err instanceof NewerFormatError) {
          // Left as it is; its PDFs aren't taken for a new paper meanwhile.
          for (const f of err.files) this.byFile.set(f, workId);
          throw err;
        }
        if (tries < RETRIES) {
          await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
          continue;
        }
        // Cut short (a crash while writing) or not ours: keep it for the user,
        // and go on with what this library holds, written out at the next change.
        const aside = `${path}.damaged-${this.now()}`;
        await this.fs.rename(path, aside);
        this.warn(`${path} couldn't be read (${message(err)}); it was kept as ${aside}.`);
        const data = cached?.data ?? emptyWork(workId);
        this.works.set(workId, { data, mtime: cached?.mtime === null ? null : -1 });
        return data;
      }
    }
    const data = cached ? mergeWork(disk, cached.data) : disk;
    this.works.set(workId, { data, mtime });
    this.index(data);
    // Changed by another program (or device): tell the views.
    if (cached && !sameWork(cached.data, data)) this.emit({ kind: "annotations", workId });
    // Written over by a program that hadn't seen our last change: put that back.
    if (!sameAnnotations(data, disk)) await this.save(data);
    return this.works.get(workId)!.data;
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
        work = mergeWork(work, parseWork(back));
      } catch (err) {
        if (err instanceof NewerFormatError) throw err;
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
      // A paper not stored yet may have been since, by the desktop app or
      // another device (which may know it by another version of its file).
      const unsaved = (id: string | undefined) => !!id && this.works.get(id)?.mtime === null;
      const before = this.byFile.get(fileId);
      if (!before || unsaved(before)) await this.scan();
      const known = this.byFile.get(fileId);
      const there = path ? this.byPath.get(path) : undefined;
      if (known && unsaved(known) && there && there !== known && !unsaved(there)) {
        return { workId: there, fileId, unconfirmed: true };
      }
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
    this.joined.delete(id);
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
  async checkText(identity: Identity, path: string | null, sample: string): Promise<Identity> {
    const now = { ...identity, workId: this.joined.get(identity.workId) ?? identity.workId };
    const { workId, fileId } = await this.confirm(now, path, sample);
    // Now that its text is known, it can be told from what was stored meanwhile.
    return { workId: await this.join(workId), fileId };
  }

  private confirm(identity: Identity, path: string | null, sample: string): Promise<Identity> {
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

  /** The id a paper has now, if it was stored under another meanwhile (`join`). */
  currentId = (workId: string): string => this.joined.get(workId) ?? workId;

  /**
   * A paper not stored yet may have been stored since under another id: by
   * the desktop app, or another device, that first saw another version of
   * its file. Views opened before that go over to the stored one, else the
   * paper would be split for good by the first annotation made in them.
   * Resolves to the id the paper has now.
   */
  private async join(id: string, look = true): Promise<string> {
    const workId = this.joined.get(id) ?? id;
    const unsaved = () => {
      const own = this.works.get(workId);
      return own?.mtime === null && own.data.annotations.length === 0 ? own : null;
    };
    if (!unsaved()) return workId;
    return this.run("identify", async () => {
      if (look) await this.scan();
      const own = unsaved();
      // (Null: its text isn't known yet; checkText looks again.)
      const stored = own && (await this.storedAs(own.data.files))?.find((w) => w.id !== workId);
      // (Another call may just have joined it.)
      if (!stored) return this.joined.get(workId) ?? workId;
      const to = stored.id;
      await this.run(to, async () => {
        const work = await this.load(to);
        const merged = mergeWork(work, own.data);
        if (!sameWork(merged, work)) await this.save(merged);
        else this.index(work);
      });
      this.works.delete(workId);
      this.joined.set(workId, to);
      this.emit({ kind: "joined", from: workId, to });
      return to;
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

  /**
   * Reads again the files of the works shown so far, and the categories, if
   * they changed on disk (window focus). Papers without annotations too: the
   * desktop app may have made their first, under this id or another (`join`).
   */
  async refresh(): Promise<void> {
    await Promise.all([...this.works.keys()].map((id) => this.run(id, () => this.load(id)).catch(() => undefined)));
    const unsaved = [...this.works].filter(([, w]) => w.mtime === null).map(([id]) => id);
    if (unsaved.length) await this.run("identify", () => this.scan()).catch(() => undefined);
    for (const id of unsaved) await this.join(id, false).catch(() => undefined);
    await this.run("categories", () => this.loadCategories()).catch(() => undefined);
  }

  // ---- Another library's copy (the desktop app's, desktopSync.ts) -----------------

  /**
   * The stored papers a paper known by these files is: those with one of
   * the files, else one that had another version at the same path and looks
   * like the same paper (the rule of `identify` and `checkText`). Null if it
   * can't be told yet: the text of the file at that path hasn't been read.
   */
  async matching(files: Record<string, StoredFile>): Promise<WorkData[] | null> {
    await this.scan();
    return this.storedAs(files);
  }

  /** `matching` as of the last scan. */
  private async storedAs(files: Record<string, StoredFile>): Promise<WorkData[] | null> {
    const ids = new Set(Object.keys(files).flatMap((f) => this.byFile.get(f) ?? []));
    for (const id of ids) if (this.works.get(id)?.mtime === null) ids.delete(id);
    const stored = [...this.works.values()].filter((c) => c.mtime !== null).map((c) => c.data);
    for (const w of stored) if (Object.keys(w.files).some((f) => files[f])) ids.add(w.id);
    if (ids.size > 0) return Promise.all([...ids].sort().map((id) => this.run(id, () => this.load(id))));

    const lower = (f: StoredFile) => f.paths.map((p) => p.toLowerCase());
    let undecided = false;
    for (const f of Object.values(files)) {
      const at = new Set(lower(f));
      for (const w of stored) {
        const versions = Object.values(w.files);
        if (!versions.some((v) => lower(v).some((p) => at.has(p)))) continue;
        const { textSample } = f;
        if (textSample === undefined) undecided = true;
        else {
          const samples = versions.flatMap((v) => (v.textSample ? [v.textSample] : []));
          if (samples.length === 0 || samples.some((s) => looksLikeSamePaper(s, textSample))) return [w];
        }
      }
    }
    return undecided ? null : [];
  }

  /**
   * Merges another library's copy of a paper into its file, which is written
   * only if that changes it (or if it has none yet and has annotations).
   * Resolves to both made into one.
   */
  exchange(workId: string, theirs: WorkData): Promise<WorkData> {
    return this.run(workId, async () => {
      const disk = await this.load(workId);
      const mtime = this.works.get(workId)?.mtime ?? null;
      const merged = mergeWork(disk, { ...theirs, id: workId });
      // (-1: a damaged file was just set aside.)
      const write = mtime === null || mtime === -1 ? merged.annotations.some((a) => !a.deleted) : !sameWork(merged, disk);
      if (!write) return merged;
      await this.save(merged);
      return this.works.get(workId)!.data;
    });
  }

  /** The same for the categories, which get a file once they aren't just as Tourmaline came. */
  exchangeCategories(theirs: CategoriesData): Promise<CategoriesData> {
    return this.run("categories", async () => {
      const disk = await this.loadCategories();
      const stored = this.categories?.mtime != null;
      if (!stored && areDefault(theirs.categories)) return theirs;
      const merged = stored
        ? mergeCategories(disk, theirs)
        : { ...theirs, format: FORMAT, modified: theirs.modified || this.now() };
      if (!stored || merged.modified !== disk.modified || !sameCategories(merged.categories, disk.categories)) {
        await this.writeCategories(merged);
      }
      return merged;
    });
  }

  // ---- Annotations (LibraryBackend) ------------------------------------------

  list(workId: string, fileId: string): Promise<Annotation[]> {
    return this.run(workId, async () => {
      const work = await this.load(workId);
      return work.annotations.filter((a) => !a.deleted).map((a) => viewOn(work, a, fileId));
    });
  }

  async create(n: NewAnnotation): Promise<Annotation> {
    return this.change(await this.join(n.workId), (work) => {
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
      const now = this.after(a.modified);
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
        a.modified = this.after(a.modified);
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
      a.modified = this.after(a.modified);
    });
  }

  restore(id: string, fileId: string): Promise<Annotation> {
    return this.change(this.workOf(id), (work) => {
      const a = VaultLibrary.find(work, id);
      a.deleted = false;
      a.modified = this.after(a.modified);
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
      await this.run(workId, async () => {
        const work = structuredClone(await this.load(workId));
        let moved = false;
        for (const u of list) {
          const { placements } = VaultLibrary.find(work, u.annotationId);
          const before = placements[fileId];
          // (The PDF object it is stays the same one wherever it is placed.)
          const placed = { ...u.placement, ...(!u.placement.pdfRef && before?.pdfRef ? { pdfRef: before.pdfRef } : {}) };
          if (before && samePlacement(before, { ...placed, placedAt: before.placedAt })) continue;
          placements[fileId] = { ...placed, placedAt: this.after(before?.placedAt ?? 0) };
          moved = true;
        }
        // Already there (another view placed them first): writing would only
        // have every view, and every device the vault syncs to, read it again.
        if (!moved) return;
        VaultLibrary.recordHashes(work, fileId, hashes);
        await this.save(work);
      });
    }
  }

  // ---- Categories ------------------------------------------------------------------

  private async loadCategories(): Promise<CategoriesData> {
    const cached = this.categories;
    const own = () => cached?.data ?? { format: FORMAT, modified: 0, categories: DEFAULT_CATEGORIES };
    let mtime: number | null;
    let disk: CategoriesData;
    for (let tries = 0; ; tries++) {
      mtime = await this.fs.mtime(CATEGORIES);
      if (cached && mtime !== null && cached.mtime === mtime) return cached.data;
      const text = mtime === null ? null : await this.fs.read(CATEGORIES);
      if (text === null) {
        if (cached) cached.mtime = null;
        return own();
      }
      try {
        disk = parseCategories(text);
        break;
      } catch (err) {
        if (err instanceof NewerFormatError) throw err;
        if (tries < RETRIES) {
          await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
          continue;
        }
        const aside = `${CATEGORIES}.damaged-${this.now()}`;
        await this.fs.rename(CATEGORIES, aside);
        this.warn(`${CATEGORIES} couldn't be read (${message(err)}); it was kept as ${aside}.`);
        if (cached) cached.mtime = null;
        return own();
      }
    }
    const data = cached ? mergeCategories(disk, cached.data) : disk;
    this.categories = { data, mtime };
    if (data.modified !== disk.modified) await this.writeCategories(data); // Written over, as in load().
    else if (cached && !sameCategories(cached.data.categories, data.categories)) this.emit({ kind: "categories" });
    return data;
  }

  private async writeCategories(data: CategoriesData) {
    await this.fs.mkdir(STORE_ROOT);
    await this.fs.write(CATEGORIES, serialiseCategories(data));
    this.categories = { data, mtime: await this.fs.mtime(CATEGORIES) };
    this.emit({ kind: "categories" });
  }

  listCategories(): Promise<Category[]> {
    return this.run("categories", async () => (await this.loadCategories()).categories.map((c) => ({ ...c })));
  }

  saveCategories(list: Category[]): Promise<Category[]> {
    return this.run("categories", async () => {
      const keys = list.filter((c) => !c.deleted && c.hotkey !== null).map((c) => c.hotkey);
      if (new Set(keys).size !== keys.length) throw new Error("Two categories can't use the same key.");
      const before = await this.loadCategories();
      const kept = new Set(list.map((c) => c.id));
      const removed = before.categories.filter((c) => !kept.has(c.id)).map((c) => ({ ...c, hotkey: null, deleted: true }));
      const data: CategoriesData = {
        format: FORMAT,
        modified: this.after(before.modified),
        categories: [...list.map((c) => ({ ...c, name: c.name.trim() })), ...removed],
      };
      await this.writeCategories(data);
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
      a.modified = this.after(a.modified);
    });
    return imagePath;
  }

  async readAttachment(id: string): Promise<Uint8Array> {
    const png = await this.fs.readBinary(attachmentPath(id));
    if (!png) throw new Error("no attachment");
    return png;
  }
}
