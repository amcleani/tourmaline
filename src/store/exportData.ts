import { DEFAULT_EXPORT_SETTINGS, parseExportSettings, readExportRecord, recordTime, type ExportRecord, type ExportSettings } from "../vault/export";
import { FORMAT, NewerFormatError } from "./workData";

// What the desktop app and the Obsidian plugin share about exports (phase
// 14e), beside the works in the vault's `.tourmaline/`:
// - `exports/<work id>.json`: what was last written into each note for a
//   paper, so that neither app takes the other's export for the user's edits;
// - `export-settings.json`: templates, heading, presets, so that both write
//   the same text.
// Merges give the same result in either order (see workData.ts).

/** A paper's last export to one note. */
export interface StoredExport {
  /** When it was written (Unix ms): the later export wins. */
  at: number;
  /** SHA-256 of the section as written (sectionHash in exportRecords.ts): anything else there is the user's edit. */
  hash: string;
  record: ExportRecord;
}

export interface PaperExports {
  format: number;
  id: string;
  /** The bibliography entry the desktop app exported it under: the user may have chosen it by hand. */
  citekey?: { key: string; at: number };
  /** By the note's path in the vault. */
  notes: Record<string, StoredExport>;
}

export interface SharedSettings {
  /** When the user last saved them (Unix ms); 0 if that isn't known (from before they were shared). */
  modified: number;
  settings: ExportSettings;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const time = (v: unknown): number => (Number.isSafeInteger(v) ? (v as number) : 0);

function readObject(text: string): Record<string, unknown> {
  const data: unknown = JSON.parse(text);
  if (!isObject(data)) throw new Error("not a Tourmaline file");
  if (typeof data.format === "number" && data.format > FORMAT) throw new NewerFormatError();
  return data;
}

// ---- What was exported ---------------------------------------------------------

export const emptyExports = (id: string): PaperExports => ({ format: FORMAT, id, notes: {} });

/** Parses a paper's exports; throws if it isn't that. A note's entry that isn't one is left out. */
export function parseExports(text: string, id: string): PaperExports {
  const data = readObject(text);
  if (!isObject(data.notes)) throw new Error("not a Tourmaline exports file");
  const notes = Object.entries(data.notes).flatMap(([path, v]): [string, StoredExport][] => {
    if (!isObject(v) || typeof v.hash !== "string") return [];
    const record = readExportRecord(v.record);
    return record ? [[path, { at: recordTime(record), hash: v.hash, record }]] : [];
  });
  const { citekey } = data;
  return {
    format: FORMAT,
    id,
    ...(isObject(citekey) && typeof citekey.key === "string" && citekey.key ? { citekey: { key: citekey.key, at: time(citekey.at) } } : {}),
    notes: Object.fromEntries(notes),
  };
}

export const serialise = (data: PaperExports | (SharedSettings & { format: number })) => `${JSON.stringify(data, null, 1)}\n`;

const later = <T extends { at: number }>(a: T, b: T): T =>
  a.at !== b.at ? (a.at > b.at ? a : b) : JSON.stringify(a) >= JSON.stringify(b) ? a : b;

/** Two copies made into one: for each note the later export stands. */
export function mergeExports(a: PaperExports, b: PaperExports): PaperExports {
  const notes = new Map(Object.entries(a.notes));
  for (const [path, e] of Object.entries(b.notes)) {
    const known = notes.get(path);
    notes.set(path, known ? later(known, e) : e);
  }
  const citekey = a.citekey && b.citekey ? later(a.citekey, b.citekey) : (a.citekey ?? b.citekey);
  return { format: FORMAT, id: a.id, ...(citekey ? { citekey } : {}), notes: Object.fromEntries(notes) };
}

/** Whether two exports wrote the same from the same annotations (exporting what is up to date writes nothing). */
export function sameExport(a: StoredExport, b: StoredExport): boolean {
  // (Read back, so both have their fields in one order.)
  const key = ({ hash, record }: StoredExport) => {
    const { exportedAt: _e, at: _a, ...rest } = readExportRecord(record)!;
    return JSON.stringify([hash, rest]);
  };
  return key(a) === key(b);
}

// ---- Export settings ---------------------------------------------------------------

export function parseSettings(text: string): SharedSettings {
  const data = readObject(text);
  if (!isObject(data.settings)) throw new Error("not a Tourmaline export settings file");
  return { modified: time(data.modified), settings: parseExportSettings(JSON.stringify(data.settings)) };
}

export const settingsText = ({ modified, settings }: SharedSettings) => serialise({ format: FORMAT, modified, settings });

const key = (s: unknown) => JSON.stringify(s);
export const sameSettings = (a: ExportSettings, b: ExportSettings) => key(a) === key(b);

/**
 * An app's own settings, from how it keeps them. Null if the user never
 * changed them: defaults must not be shared, or an app just installed would
 * replace the user's settings in the other.
 */
export function ownSettings(json: string | null, modified: string | null): SharedSettings | null {
  if (!json) return null;
  const settings = parseExportSettings(json);
  const at = time(Number(modified ?? 0));
  return at === 0 && sameSettings(settings, DEFAULT_EXPORT_SETTINGS) ? null : { modified: at, settings };
}

/**
 * Two apps' settings made into one: the later saved. Ones saved at an
 * unknown time (by a Tourmaline from before they were shared) keep what the
 * user set there where the others are still the defaults.
 */
export function mergeSettings(a: SharedSettings | null, b: SharedSettings | null): SharedSettings | null {
  if (!a || !b) return a ?? b;
  const aFirst = a.modified !== b.modified ? a.modified > b.modified : key(a.settings) >= key(b.settings);
  const [first, second] = aFirst ? [a, b] : [b, a];
  if (second.modified !== 0 || first.modified === 0) return first;
  const settings = { ...first.settings };
  const adopt = <K extends keyof ExportSettings>(k: K) => {
    if (key(settings[k]) === key(DEFAULT_EXPORT_SETTINGS[k])) settings[k] = second.settings[k];
  };
  // (The default preset goes with the presets it is one of.)
  for (const k of Object.keys(DEFAULT_EXPORT_SETTINGS) as (keyof ExportSettings)[]) if (k !== "presets" && k !== "defaultPreset") adopt(k);
  if (key(settings.presets) === key(DEFAULT_EXPORT_SETTINGS.presets)) {
    settings.presets = second.settings.presets;
    settings.defaultPreset = second.settings.defaultPreset;
  }
  return sameSettings(settings, first.settings) ? first : { modified: first.modified + 1, settings };
}
