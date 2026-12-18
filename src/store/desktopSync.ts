import type { LibraryChange } from "../platform/memoryLibrary";
import { sameCategories } from "./categoriesData";
import { mergeWork, workIdFor, type CategoriesData, type WorkData } from "./workData";
import { isUsable, patchFor, resolveDuplicateImports, splitLocal, withoutForeign, type LocalWork, type WorkPatch } from "./syncPlan";
import type { VaultLibrary } from "./vaultLibrary";

// Phase 14d: the desktop app's library (SQLite, sync.rs) and the vault store
// the Obsidian plugin uses are kept the same for papers whose PDF is in the
// chosen vault. Each exchange reads both copies of a paper, merges them
// (workData.ts) and writes to either side only what it lacks. Papers
// correspond by their files' SHA-256: their ids differ between the two.

/** The desktop library (the sync commands in platform/index.ts). */
export interface LocalLibrary {
  /** The paper with everything the store keeps, deleted annotations too; null if none of its files is in the vault. */
  exportWork(workId: string): Promise<LocalWork | null>;
  /** Which of these files (SHA-256) the library has under another paper. */
  foreignFiles(workId: string, fileIds: string[]): Promise<string[]>;
  /** `stale`: something changed since it was read and was left alone. */
  applyWork(workId: string, patch: WorkPatch): Promise<{ changed: boolean; stale: boolean }>;
  /** Copies area pictures to whichever side lacks them. */
  exchangeAttachments(ids: string[]): Promise<void>;
  categories(): Promise<CategoriesData>;
  /** False if they changed since they had the time `base`. */
  applyCategories(data: CategoriesData, base: number): Promise<boolean>;
}

interface Options {
  /** The library changed: open views read it again. */
  onChange: (change: LibraryChange) => void;
  /** Something the user should know. */
  report: (message: string) => void;
}

/** Changes made in quick succession are written together. */
const DELAY_MS = 150;
/** How long opening a paper waits for its exchange. */
const OPEN_WAIT_MS = 4000;
const ATTEMPTS = 3;

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The areas with a picture. */
const pictured = (work: WorkData) =>
  work.annotations.filter((a) => a.kind === "area" && !a.deleted && a.imagePath && isUsable(a)).map((a) => a.id);

export class DesktopSync {
  private queue: Promise<unknown> = Promise.resolve();
  /** Exchanges asked for and not begun, by paper ("": the categories). */
  private waiting = new Map<string, Promise<boolean>>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** What was last reported for each, so a lasting problem is reported once. */
  private reported = new Map<string, string>();
  private told = new WeakSet<Promise<boolean>>();
  private stopped = false;

  constructor(
    private vault: VaultLibrary,
    private local: LocalLibrary,
    private options: Options,
  ) {}

  /** The library (or a paper in it) was changed in this app: the vault gets it shortly. */
  touched(workId: string | null) {
    if (this.stopped) return;
    const key = workId ?? "";
    clearTimeout(this.timers.get(key));
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key);
        void this.exchange(key);
      }, DELAY_MS),
    );
  }

  /** Writes what `touched` still holds back, and waits for it (leaving the window, quitting). */
  async flush(): Promise<void> {
    for (const [key, timer] of this.timers) {
      clearTimeout(timer);
      void this.exchange(key);
    }
    this.timers.clear();
    await Promise.all(this.waiting.values());
    await this.queue;
  }

  /** Looks for changes made elsewhere (window focus); telling the views what changed. */
  async refresh(workIds: readonly string[]): Promise<void> {
    await Promise.all(["", ...workIds].map((key) => this.exchange(key)));
  }

  /**
   * Before a paper's annotations are used: whether the exchange changed them
   * (read them again). One that takes long goes on by itself, and then
   * tells the views.
   */
  async opening(workId: string): Promise<boolean> {
    void this.exchange("");
    const run = this.start(workId);
    const late = Symbol();
    const result = await Promise.race([run, new Promise<typeof late>((resolve) => setTimeout(() => resolve(late), OPEN_WAIT_MS))]);
    if (result !== late) return result as boolean;
    void run.then((changed) => changed && this.tell(workId));
    return false;
  }

  /**
   * The ids the vault has the paper under (one, unless it took its versions
   * for two papers), the open version's first; none if it isn't stored.
   */
  async storedAs(workId: string): Promise<string[]> {
    // A paper's first annotation, made just now, stores it.
    await this.flush();
    const local = await this.local.exportWork(workId);
    const matches = local && (await this.vault.matching(local.files));
    return matches?.length ? splitLocal(local!, matches).map((p) => p.id) : [];
  }

  /** Takes in what the vault has of a paper that isn't open; one that isn't stored isn't added. */
  async stored(workId: string): Promise<void> {
    if (this.stopped) return;
    try {
      const ids = await this.storedAs(workId);
      this.reported.delete("stored");
      if (ids.length) await this.exchange(workId);
    } catch (err) {
      // What this app has of the paper still does, as for an open one.
      this.problem("stored", `Could not read what Obsidian changed in the vault: ${errorText(err)}`);
    }
  }

  stop() {
    this.stopped = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  private tell(key: string) {
    if (!this.stopped) this.options.onChange(key === "" ? { kind: "categories" } : { kind: "annotations", workId: key });
  }

  private async exchange(key: string): Promise<void> {
    const run = this.start(key);
    // (Told once, however many asked for it.)
    const first = !this.told.has(run);
    this.told.add(run);
    if ((await run) && first) this.tell(key);
  }

  /** Runs an exchange after those before it; one already waiting to run serves everyone who asks. */
  private start(key: string): Promise<boolean> {
    const waiting = this.waiting.get(key);
    if (waiting) return waiting;
    const run = this.queue.then(async () => {
      this.waiting.delete(key);
      if (this.stopped) return false;
      try {
        const changed = key === "" ? await this.exchangeCategories() : await this.exchangeWork(key);
        this.reported.delete(key);
        return changed;
      } catch (err) {
        this.problem(key, `Could not share ${key === "" ? "the categories" : "annotations"} with the vault: ${errorText(err)}`);
        return false;
      }
    });
    this.waiting.set(key, run);
    this.queue = run;
    return run;
  }

  private async exchangeCategories(): Promise<boolean> {
    for (let i = 0; i < ATTEMPTS; i++) {
      const local = await this.local.categories();
      const merged = await this.vault.exchangeCategories(local);
      const same = sameCategories(merged.categories, local.categories);
      if (same && merged.modified === local.modified) return false;
      if (await this.local.applyCategories(merged, local.modified)) return !same;
    }
    return false;
  }

  private async exchangeWork(workId: string): Promise<boolean> {
    let changed = false;
    for (let i = 0; i < ATTEMPTS; i++) {
      const local = await this.local.exportWork(workId);
      if (!local) return changed;
      const merged = await this.exchangeVault(local);
      if (!merged) return changed;
      // Before the annotations, so an area's picture is there when it is. (Those this library has went before, in exchangeVault.)
      const had = new Set(pictured(local));
      await this.exchangePictures(workId, pictured(merged).filter((id) => !had.has(id)));
      const patch = patchFor(local, merged);
      if (!patch) return changed;
      const result = await this.local.applyWork(workId, patch);
      changed ||= result.changed;
      if (!result.stale) return changed;
    }
    return changed;
  }

  /** Copies area pictures either way. One that can't be doesn't keep the annotations from being shared. */
  private async exchangePictures(workId: string, ids: string[]) {
    if (!ids.length) return;
    try {
      await this.local.exchangeAttachments(ids);
    } catch (err) {
      this.problem(`${workId} pictures`, `Could not share a picture with the vault: ${errorText(err)}`);
    }
  }

  /** Tells the user, unless it was the last thing told about this (`key`). */
  private problem(key: string, message: string) {
    if (this.reported.get(key) !== message && !this.stopped) this.options.report(message);
    this.reported.set(key, message);
  }

  /** Merges the paper into the vault; resolves to everything both have, or null if there's nothing to share (yet). */
  private async exchangeVault(local: LocalWork): Promise<WorkData | null> {
    const matches = await this.vault.matching(local.files);
    if (!matches) return null;
    // Before the file that says an area has one: the plugin may read it at once.
    await this.exchangePictures(local.id, pictured(local));
    const { current: _c, ...work } = local;
    const parts = matches.length ? splitLocal(local, matches) : [{ id: workIdFor(local.current), part: work }];
    const all = async (list: { id: string; part: WorkData }[]) => {
      const results: WorkData[] = [];
      for (const { id, part } of list) results.push(await this.vault.exchange(id, part));
      return results;
    };
    let stored = await all(parts);
    const unknown = stored.flatMap((w) => Object.keys(w.files)).filter((f) => !(f in local.files));
    const foreign = new Set(unknown.length ? await this.local.foreignFiles(local.id, unknown) : []);
    const fixed = resolveDuplicateImports(withoutForeign(stored.reduce(mergeWork), local, foreign).annotations);
    if (fixed.length) {
      stored = await all(
        stored.map((w) => ({
          id: w.id,
          part: { ...w, annotations: fixed.filter((f) => w.annotations.some((a) => a.id === f.id)) },
        })),
      );
    }
    return withoutForeign(stored.reduce(mergeWork), local, foreign);
  }
}
