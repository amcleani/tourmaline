// What Tourmaline last wrote into a paper's section of a note: to tell the
// user's edits from its own, and what changed since. The desktop app keeps
// it in app state; for notes in the vault it is also shared with the
// Obsidian plugin through `.tourmaline/exports/` (phase 14e), the plugin's
// only place for it. Of the two the later export counts.

import { getState, setState } from "../platform";
import type { PaperExports, StoredExport } from "../store/exportData";
import type { ExportStore } from "../store/exportStore";
import { sha256Hex } from "../util/hash";
import { normaliseSection, parseExportRecord, recordTime, type ExportRecord } from "./export";

/** The vault's shared records, by this app's id of a paper. */
export interface SharedExports {
  /** Whether this app keeps records of its own too, in app state (the desktop app). */
  appState: boolean;
  /** Null if there is none, or the paper isn't shared. */
  read(workId: string, note: string): Promise<StoredExport | null>;
  write(workId: string, note: string, entry: StoredExport, citekey: string | null): Promise<void>;
  /** An export this app remembers couldn't be shared (null: one was). */
  unshared?(err: unknown): void;
}

let shared: SharedExports | null = null;
/** Set while a vault is chosen (desktop app) or the plugin is loaded. */
export function setSharedExports(s: SharedExports | null): void {
  shared = s;
}

export const sectionStateKey = (workId: string, path: string) => `export.section:${workId}:${path}`;
/** The record, block by block (ExportRecord): the sidebar's status and Export selected. */
export const recordKey = (workId: string, path: string) => `export.blocks:${workId}:${path}`;

/** What identifies a section as written. */
export const sectionHash = async (body: string) => sha256Hex(new TextEncoder().encode(normaliseSection(body)));

/** One app's memory of the last export to a note. Either part may be missing in the oldest app state. */
export interface LastExport {
  hash: string | null;
  record: ExportRecord | null;
}

const keepsState = () => shared?.appState !== false;
/** A file outside the vault (an absolute path) is the desktop app's alone. */
const inVault = (path: string) => !/^([a-z]:)?[\\/]/i.test(path);
const timeOf = (e: LastExport) => (e.record ? recordTime(e.record) : 0);

async function ownExport(workId: string, path: string): Promise<LastExport | null> {
  if (!keepsState()) return null;
  const [hash, json] = [await getState(sectionStateKey(workId, path)), await getState(recordKey(workId, path))];
  const record = parseExportRecord(json);
  return hash !== null || record ? { hash, record } : null;
}

async function keepOwn(workId: string, path: string, e: LastExport): Promise<void> {
  if (!keepsState()) return;
  if (e.hash !== null) await setState(sectionStateKey(workId, path), e.hash);
  if (e.record) await setState(recordKey(workId, path), JSON.stringify(e.record));
}

/** The shared record. The desktop app has its own to go on with, so a store it can't read doesn't stop it. */
async function sharedExport(workId: string, path: string): Promise<StoredExport | null> {
  if (!shared || !inVault(path)) return null;
  try {
    return await shared.read(workId, path);
  } catch (err) {
    if (!keepsState()) throw err;
    console.warn("Could not read what was exported from Obsidian", err);
    return null;
  }
}

/** What each app last exported of the paper to the note, the latest first; none if neither did. */
export async function lastExports(workId: string, path: string): Promise<LastExport[]> {
  const [own, theirs] = [await ownExport(workId, path), await sharedExport(workId, path)];
  // Kept here too, for when the vault isn't there.
  if (theirs && (!own || timeOf(theirs) > timeOf(own))) await keepOwn(workId, path, theirs);
  return [own, theirs].filter((e): e is LastExport => e !== null).sort((a, b) => timeOf(b) - timeOf(a));
}

export async function loadExportRecord(workId: string, path: string): Promise<ExportRecord | null> {
  return (await lastExports(workId, path)).find((e) => e.record)?.record ?? null;
}

/** Remembers an export (`hash` null: the section is still the user's edit of an unknown one). */
export async function rememberExport(
  workId: string,
  path: string,
  hash: string | null,
  record: ExportRecord,
  citekey: string | null,
): Promise<void> {
  await keepOwn(workId, path, { hash, record });
  if (!shared || !inVault(path)) return;
  try {
    // ("": no section has that hash.)
    await shared.write(workId, path, { at: recordTime(record), hash: hash ?? "", record }, keepsState() ? citekey : null);
    shared.unshared?.(null);
  } catch (err) {
    // The note is written and this app remembers it: not a failed export.
    if (!keepsState()) throw err;
    shared.unshared?.(err);
  }
}

/**
 * Shares this app's record of a note with the plugin if it is later than the
 * shared one, or the only one (exported before records were shared, or by
 * an older Tourmaline), and `section`, what the note has now, is what it
 * wrote. (It may not be: app state doesn't say which vault it was.)
 */
export async function shareOwnExport(workId: string, path: string, section: string, citekey: string | null): Promise<void> {
  if (!shared?.appState || !inVault(path)) return;
  const own = await ownExport(workId, path);
  if (!own?.record || own.hash !== (await sectionHash(section))) return;
  const theirs = await shared.read(workId, path);
  if (theirs && (timeOf(theirs) >= timeOf(own) || theirs.hash === own.hash)) return;
  await shared.write(workId, path, { at: timeOf(own), hash: own.hash, record: own.record }, citekey);
}

/**
 * The shared records for the desktop app, whose ids of papers aren't the
 * vault's: `sync` tells which they are there. A paper the vault has as two
 * is recorded under both.
 */
export function desktopExports(
  store: ExportStore,
  sync: { storedAs(workId: string): Promise<string[]> },
  report: (message: string) => void = (m) => console.warn(m),
): SharedExports {
  let reported: string | null = null;
  return {
    appState: true,
    unshared(err) {
      const why = err === null ? null : err instanceof Error ? err.message : String(err);
      // A lasting problem is reported once, not at every paper.
      if (why !== null && why !== reported) {
        report(`Exported, but the Obsidian plugin can't be told what was written (${why}). Exporting from there may ask about edits you didn't make.`);
      }
      reported = why;
    },
    async read(workId, note) {
      const found = await Promise.all((await sync.storedAs(workId)).map(async (id) => noteExport(await store.exports(id), note)));
      return found.reduce((a, b) => (a && b ? (b.at > a.at ? b : a) : (a ?? b)), null);
    },
    async write(workId, note, entry, citekey) {
      for (const id of await sync.storedAs(workId)) await store.record(id, note, entry, citekey);
    },
  };
}

/** The shared records for the Obsidian plugin, its only ones. */
export const pluginExports = (store: ExportStore): SharedExports => ({
  appState: false,
  read: async (workId, note) => noteExport(await store.exports(workId), note),
  write: (workId, note, entry) => store.record(workId, note, entry, null),
});

/** A note's record. Its path may come with other capitals from the settings than from a note picked in the vault. */
const noteExport = ({ notes }: PaperExports, note: string): StoredExport | null =>
  Object.entries(notes)
    .filter(([path]) => path.toLowerCase() === note.toLowerCase())
    .reduce<StoredExport | null>((a, [, b]) => (a && a.at >= b.at ? a : b), null);
