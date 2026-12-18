import type { Annotation, Category, Placement } from "../../../src/annotations/types";

// The vault store's file formats (phase 14b). One JSON file per paper (work)
// in `.tourmaline/works/<work id>.json`, categories in
// `.tourmaline/categories.json`, area pictures in
// `.tourmaline/attachments/<annotation id>.png`. Two programs (the plugin,
// later the desktop app) and a sync service may write them, so every write
// merges with what is on disk: annotation by annotation, the newer `modified`
// wins, and deletions stay as tombstones (`deleted`) so they win too.

export const FORMAT = 1;

export interface StoredPlacement extends Placement {
  /** When it was placed on this file (Unix ms): the newer wins a merge. */
  placedAt: number;
}

export interface StoredAnnotation extends Omit<Annotation, "workId" | "placement" | "fallback"> {
  /** Last change of anything but placements (Unix ms), deletion included: the newer wins a merge. */
  modified: number;
  deleted: boolean;
  /** Placement on each version of the paper's file, by file id (SHA-256). */
  placements: Record<string, StoredPlacement>;
}

export interface StoredFile {
  /** Vault paths this exact file has been seen at. */
  paths: string[];
  /** Hash of each page's text, by 0-based page (the first one recorded is kept). */
  pageHashes: Record<string, string>;
  /** The start of its text (src/annotations/version.ts), to tell a new version from another paper. */
  textSample?: string;
}

export interface WorkData {
  format: number;
  id: string;
  /** Versions of the paper's PDF, by SHA-256. */
  files: Record<string, StoredFile>;
  annotations: StoredAnnotation[];
}

export interface CategoriesData {
  format: number;
  /** When they were last saved (Unix ms): the newer file wins. */
  modified: number;
  categories: Category[];
}

/**
 * The id of a paper first seen as this file (its SHA-256, shaped as a UUID):
 * two devices that each annotate a new paper before syncing then write the
 * same work file, and their annotations merge instead of splitting.
 */
export function workIdFor(fileId: string): string {
  const h = fileId.toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

export function emptyWork(id: string): WorkData {
  return { format: FORMAT, id, files: {}, annotations: [] };
}

/** Parses a work file; throws if it isn't one (or is from a newer Tourmaline). */
export function parseWork(text: string): WorkData {
  const data = JSON.parse(text) as Partial<WorkData>;
  if (typeof data !== "object" || data === null || typeof data.id !== "string") throw new Error("not a Tourmaline work file");
  if ((data.format ?? 0) > FORMAT) throw new Error("written by a newer version of Tourmaline");
  return {
    format: FORMAT,
    id: data.id,
    files: data.files && typeof data.files === "object" ? data.files : {},
    annotations: Array.isArray(data.annotations) ? data.annotations : [],
  };
}

export function serialiseWork(work: WorkData): string {
  const annotations = [...work.annotations].sort((a, b) => a.created - b.created || (a.id < b.id ? -1 : 1));
  return `${JSON.stringify({ ...work, format: FORMAT, annotations }, null, 1)}\n`;
}

export function parseCategories(text: string): CategoriesData {
  const data = JSON.parse(text) as Partial<CategoriesData>;
  if (!Array.isArray(data.categories)) throw new Error("not a Tourmaline categories file");
  if ((data.format ?? 0) > FORMAT) throw new Error("written by a newer version of Tourmaline");
  return { format: FORMAT, modified: data.modified ?? 0, categories: data.categories };
}

const newer = <T extends { modified: number }>(a: T, b: T) => (b.modified > a.modified ? b : a);

/** Two copies of a work file made into one (each annotation and placement: the newer wins). */
export function mergeWork(a: WorkData, b: WorkData): WorkData {
  const files: Record<string, StoredFile> = {};
  for (const [id, f] of [...Object.entries(a.files), ...Object.entries(b.files)]) {
    const known = files[id];
    files[id] = known
      ? {
          paths: [...new Set([...known.paths, ...f.paths])],
          pageHashes: { ...f.pageHashes, ...known.pageHashes },
          ...((known.textSample ?? f.textSample) !== undefined ? { textSample: known.textSample ?? f.textSample } : {}),
        }
      : structuredClone(f);
  }
  const byId = new Map<string, StoredAnnotation>();
  for (const x of [...a.annotations, ...b.annotations]) {
    const known = byId.get(x.id);
    if (!known) {
      byId.set(x.id, x);
      continue;
    }
    const placements = { ...known.placements };
    for (const [file, p] of Object.entries(x.placements)) {
      if (!placements[file] || p.placedAt > placements[file].placedAt) placements[file] = p;
    }
    byId.set(x.id, { ...newer(known, x), placements });
  }
  return { format: FORMAT, id: a.id, files, annotations: [...byId.values()] };
}

/** Whether two work files hold the same (ignoring order). */
export function sameWork(a: WorkData, b: WorkData): boolean {
  return serialiseWork(a) === serialiseWork(b);
}

/** An annotation as the frontend sees it on one file (as list_annotations in Rust). */
export function viewOn(work: WorkData, s: StoredAnnotation, fileId: string): Annotation {
  const { modified: _m, deleted: _d, placements, ...rest } = s;
  const strip = ({ placedAt: _p, ...p }: StoredPlacement): Placement => p;
  const own = placements[fileId];
  let fallback: Annotation["fallback"] = null;
  if (!own) {
    const other = Object.entries(placements)
      .filter(([f, p]) => f !== fileId && p.status !== "orphan")
      .sort((x, y) => y[1].placedAt - x[1].placedAt)[0];
    if (other) {
      const [f, p] = other;
      fallback = { fileId: f, placement: strip(p), pageHash: work.files[f]?.pageHashes[String(p.page)] ?? null };
    }
  }
  return { ...rest, workId: work.id, placement: own ? strip(own) : null, fallback };
}
