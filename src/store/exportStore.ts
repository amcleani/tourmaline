import type { ExportSettings } from "../vault/export";
import {
  emptyExports,
  mergeExports,
  mergeSettings,
  parseExports,
  parseSettings,
  sameExport,
  sameSettings,
  serialise,
  settingsText,
  type PaperExports,
  type SharedSettings,
  type StoredExport,
} from "./exportData";
import type { StoreFs } from "./fs";
import { NewerFormatError } from "./workData";

const ROOT = ".tourmaline";
const EXPORTS = `${ROOT}/exports`;
const SETTINGS = `${ROOT}/export-settings.json`;
const exportsPath = (workId: string) => `${EXPORTS}/${workId}.json`;

/** A file that can't be read may be half written: how long to wait before looking again, and how often. */
const RETRY_MS = 200;
const RETRIES = 2;

/**
 * The shared export files (exportData.ts). They are small and read only when
 * exporting or looking (window focus), so nothing is kept in memory: every
 * change reads, merges and writes, one at a time.
 */
export class ExportStore {
  private queue: Promise<unknown> = Promise.resolve();
  /** Where a damaged settings file was set aside, until there are settings again. */
  settingsSetAside: string | null = null;

  constructor(
    private fs: StoreFs,
    private clock: () => number = Date.now,
    /** Something the user should know about (a damaged file set aside). */
    private warn: (message: string) => void = (m) => console.warn(`Tourmaline: ${m}`),
  ) {}

  private run<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Null if there is none; a damaged file is set aside (as VaultLibrary does), one from a newer Tourmaline throws. */
  private async load<T>(path: string, parse: (text: string) => T): Promise<T | null> {
    for (let tries = 0; ; tries++) {
      const text = await this.fs.read(path);
      if (text === null) return null;
      try {
        return parse(text);
      } catch (err) {
        if (err instanceof NewerFormatError) throw new Error(`${path} was ${err.message}`);
        if (tries < RETRIES) {
          await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
          continue;
        }
        const aside = `${path}.damaged-${this.clock()}`;
        await this.fs.rename(path, aside);
        if (path === SETTINGS) this.settingsSetAside = aside;
        this.warn(`${path} couldn't be read (${err instanceof Error ? err.message : String(err)}); it was kept as ${aside}.`);
        return null;
      }
    }
  }

  /** Writes, and reads back: another program writing in between is merged in, not written over. */
  private async save<T>(path: string, data: T, text: (data: T) => string, parse: (text: string) => T, merge: (theirs: T, ours: T) => T): Promise<T> {
    await this.fs.mkdir(ROOT);
    if (path.startsWith(EXPORTS)) await this.fs.mkdir(EXPORTS);
    for (let tries = 0; ; tries++) {
      const written = text(data);
      await this.fs.write(path, written);
      const back = await this.fs.read(path);
      if (back === written || back === null || tries === 2) return data;
      try {
        data = merge(parse(back), data);
      } catch (err) {
        if (err instanceof NewerFormatError) throw err;
        // Not readable: ours stands.
      }
    }
  }

  private change(workId: string, edit: (data: PaperExports) => PaperExports | null): Promise<void> {
    return this.run(async () => {
      const path = exportsPath(workId);
      const parse = (text: string) => parseExports(text, workId);
      const next = edit((await this.load(path, parse)) ?? emptyExports(workId));
      if (next) await this.save(path, next, serialise, parse, mergeExports);
    });
  }

  /** What was exported of a paper. */
  exports(workId: string): Promise<PaperExports> {
    return this.run(async () => (await this.load(exportsPath(workId), (text) => parseExports(text, workId))) ?? emptyExports(workId));
  }

  /** Records an export to a note; the citekey if the paper's is known (not merely matched). */
  record(workId: string, note: string, entry: StoredExport, citekey: string | null): Promise<void> {
    return this.change(workId, (data) => {
      const before = Object.hasOwn(data.notes, note) ? data.notes[note] : undefined;
      const newKey = citekey !== null && data.citekey?.key !== citekey;
      const same = !!before && sameExport(before, entry);
      if (same && !newKey) return null;
      const merged = same ? data : mergeExports(data, { ...data, notes: { [note]: entry } });
      return newKey ? { ...merged, citekey: { key: citekey, at: Math.max(entry.at, (data.citekey?.at ?? 0) + 1) } } : merged;
    });
  }

  /** A note was renamed: what was exported to it goes with it. */
  renamed(workId: string, from: string, to: string): Promise<void> {
    return this.change(workId, (data) => {
      if (!Object.hasOwn(data.notes, from)) return null;
      const { [from]: entry, ...notes } = data.notes;
      return { ...data, notes: { ...notes, [to]: entry } };
    });
  }

  /**
   * Makes an app's settings (null: the user never changed them there) and
   * the shared ones into one, written only if that changes the file.
   */
  exchangeSettings(own: SharedSettings | null): Promise<SharedSettings | null> {
    return this.run(async () => {
      const shared = await this.load(SETTINGS, parseSettings);
      let merged = mergeSettings(shared, own);
      if (!merged) return null;
      this.settingsSetAside = null;
      if (merged.modified === 0) merged = { ...merged, modified: this.clock() };
      if (!shared || shared.modified !== merged.modified || !sameSettings(shared.settings, merged.settings)) {
        merged = await this.save(SETTINGS, merged, settingsText, parseSettings, (a, b) => mergeSettings(a, b)!);
      }
      return merged;
    });
  }

  /**
   * The user saved new settings: they count from now on, so they are dated
   * after the ones there, whose time may be ahead (another device's clock).
   */
  saveSettings(settings: ExportSettings, before: SharedSettings | null): Promise<SharedSettings> {
    return this.run(async () => {
      const there = await this.load(SETTINGS, parseSettings);
      const modified = Math.max(this.clock(), (there?.modified ?? 0) + 1, (before?.modified ?? 0) + 1);
      const saved = await this.save(SETTINGS, { settings, modified }, settingsText, parseSettings, (theirs, ours) => ({
        settings: ours.settings,
        modified: Math.max(ours.modified, theirs.modified + 1),
      }));
      this.settingsSetAside = null;
      return saved;
    });
  }
}
