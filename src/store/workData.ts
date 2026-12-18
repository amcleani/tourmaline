import type { Annotation, Category, Placement } from "../annotations/types";

// The vault store's file formats (phase 14b). One JSON file per paper (work)
// in `.tourmaline/works/<work id>.json`, categories in
// `.tourmaline/categories.json`, area pictures in
// `.tourmaline/attachments/<annotation id>.png`. The Obsidian plugin, the
// desktop app (desktopSync.ts) and a sync service may all write them, so
// every write merges with what is on disk: annotation by annotation, the
// newer `modified` wins, and deletions stay as tombstones (`deleted`) so
// they win too. A merge must give the same result whichever copy comes
// first, or two programs would keep rewriting each other's file.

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

/** A file from a newer Tourmaline, which this one must leave exactly as it is. */
export class NewerFormatError extends Error {
  /** The ids its `files` seem to have, so the paper isn't taken for a new one. */
  constructor(readonly files: string[] = []) {
    super("written by a newer version of Tourmaline");
  }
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

// ---- Reading -------------------------------------------------------------------
// What is in the vault may be cut short, edited by hand or written by anyone:
// a file is used only if all of it has the right shape.

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

function check(ok: boolean, what: string): asserts ok {
  if (!ok) throw new Error(`not a Tourmaline file (${what})`);
}

const text = (v: unknown, what: string): string => {
  check(typeof v === "string", what);
  return v;
};
const textOrNull = (v: unknown, what: string): string | null => (v === undefined || v === null ? null : text(v, what));
const whole = (v: unknown, what: string): number => {
  check(Number.isSafeInteger(v), what);
  return v as number;
};
const wholeOrNull = (v: unknown, what: string): number | null => (v === undefined || v === null ? null : whole(v, what));

function checkFormat(data: unknown): asserts data is Json {
  check(isObject(data), "no object");
  if (typeof data.format === "number" && data.format > FORMAT) {
    throw new NewerFormatError(isObject(data.files) ? Object.keys(data.files) : []);
  }
}

function readPlacement(v: unknown): StoredPlacement {
  check(isObject(v), "placement");
  const page = whole(v.page, "page");
  check(page >= 0, "page");
  check(isObject(v.geometry) && Array.isArray(v.geometry.rects), "geometry");
  for (const r of v.geometry.rects) check(Array.isArray(r) && r.length === 5 && r.every((n) => Number.isFinite(n)), "rectangle");
  const placement = {
    ...(v as unknown as StoredPlacement),
    page,
    textStart: wholeOrNull(v.textStart, "textStart"),
    textEnd: wholeOrNull(v.textEnd, "textEnd"),
    status: text(v.status, "status") as Placement["status"],
    placedAt: whole(v.placedAt, "placedAt"),
  };
  // Placed nowhere, whatever it says: there is nothing to draw or go to, so it is
  // listed as not found in this version (as anchor.ts has it), not lost.
  return v.geometry.rects.length ? placement : { ...placement, textStart: null, textEnd: null, status: "orphan" };
}

function readAnnotation(v: unknown): StoredAnnotation {
  check(isObject(v), "annotation");
  const placements = v.placements ?? {};
  check(isObject(placements), "placements");
  return {
    ...(v as unknown as StoredAnnotation),
    id: text(v.id, "annotation id"),
    kind: text(v.kind, "kind") as Annotation["kind"],
    categoryId: textOrNull(v.categoryId, "categoryId"),
    colour: textOrNull(v.colour, "colour"),
    note: textOrNull(v.note, "note") ?? "",
    quote: textOrNull(v.quote, "quote"),
    prefix: textOrNull(v.prefix, "prefix"),
    suffix: textOrNull(v.suffix, "suffix"),
    imagePath: textOrNull(v.imagePath, "imagePath"),
    blockId: text(v.blockId, "blockId"),
    source: (textOrNull(v.source, "source") ?? "tourmaline") as Annotation["source"],
    sourceNm: textOrNull(v.sourceNm, "sourceNm"),
    created: whole(v.created, "created"),
    updated: whole(v.updated, "updated"),
    modified: whole(v.modified, "modified"),
    deleted: v.deleted === true,
    placements: Object.fromEntries(Object.entries(placements).map(([f, p]) => [f, readPlacement(p)])),
  };
}

function readFile(v: unknown): StoredFile {
  check(isObject(v), "file");
  const { paths = [], pageHashes = {}, textSample } = v;
  check(Array.isArray(paths) && paths.every((p) => typeof p === "string"), "paths");
  check(isObject(pageHashes) && Object.values(pageHashes).every((h) => typeof h === "string"), "pageHashes");
  return {
    paths: paths as string[],
    pageHashes: pageHashes as Record<string, string>,
    ...(typeof textSample === "string" ? { textSample } : {}),
  };
}

/** Parses a work file; throws if it isn't one, or (NewerFormatError) if it is from a newer Tourmaline. */
export function parseWork(json: string): WorkData {
  const data: unknown = JSON.parse(json);
  checkFormat(data);
  const files = data.files ?? {};
  const annotations = data.annotations ?? [];
  check(isObject(files), "files");
  check(Array.isArray(annotations), "annotations");
  return {
    format: FORMAT,
    id: text(data.id, "id"),
    files: Object.fromEntries(Object.entries(files).map(([id, f]) => [id, readFile(f)])),
    annotations: annotations.map(readAnnotation),
  };
}

export function serialiseWork(work: WorkData): string {
  const annotations = [...work.annotations].sort((a, b) => a.created - b.created || (a.id < b.id ? -1 : 1));
  return `${JSON.stringify({ ...work, format: FORMAT, annotations }, null, 1)}\n`;
}

// ---- Comparing -----------------------------------------------------------------

/** JSON that is the same for equal data: keys in order, absent and null alike. */
function canonical(v: unknown): string {
  return JSON.stringify(v, (_key, x: unknown) =>
    isObject(x)
      ? Object.fromEntries(
          Object.entries(x)
            .filter(([, y]) => y !== null && y !== undefined)
            .sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : x,
  );
}

const same = (a: unknown, b: unknown) => a === b || canonical(a) === canonical(b);

/** Everything but placements, which merge on their own. */
const fieldsOf = ({ placements: _p, ...fields }: StoredAnnotation) => fields;

/** Whether two copies of an annotation are the same but for where it is placed. */
export const sameFields = (a: StoredAnnotation, b: StoredAnnotation) => same(fieldsOf(a), fieldsOf(b));
export const samePlacement = (a: StoredPlacement, b: StoredPlacement) => same(a, b);

const byId = (list: readonly StoredAnnotation[]) => [...list].sort((a, b) => (a.id < b.id ? -1 : 1));

/** Whether two work files hold the same annotations (in any order). */
export function sameAnnotations(a: WorkData, b: WorkData): boolean {
  return a === b || same(byId(a.annotations), byId(b.annotations));
}

/** Whether two work files hold the same (in any order). */
export function sameWork(a: WorkData, b: WorkData): boolean {
  if (a === b) return true;
  const files = (w: WorkData) =>
    Object.fromEntries(Object.entries(w.files).map(([id, f]) => [id, { ...f, paths: [...f.paths].sort() }]));
  return a.id === b.id && same(files(a), files(b)) && sameAnnotations(a, b);
}

// ---- Merging -------------------------------------------------------------------

const newer = (a: StoredAnnotation, b: StoredAnnotation): StoredAnnotation => {
  if (a.modified !== b.modified) return b.modified > a.modified ? b : a;
  if (a.deleted !== b.deleted) return a.deleted ? a : b;
  // Changed in the same millisecond: either will do, but always the same one.
  return canonical(fieldsOf(b)) > canonical(fieldsOf(a)) ? b : a;
};
const smaller = (a: string, b: string) => (b < a ? b : a);

/**
 * Two placements on the same file: the newer, with the PDF object the
 * annotation is in there whichever copy knows it (one placed by the plugin
 * doesn't). An object counts only from a copy with the result's `sourceNm`:
 * an annotation that lost its key (resolveDuplicateImports) is no longer
 * the PDF's, and an older copy mustn't make it so again.
 */
function mergePlacements(result: StoredAnnotation, a: StoredAnnotation, b: StoredAnnotation, file: string): StoredPlacement {
  const refs: string[] = [];
  const split = (from: StoredAnnotation): StoredPlacement | undefined => {
    if (!from.placements[file]) return undefined;
    const { pdfRef, ...place } = from.placements[file];
    if (pdfRef && (from.sourceNm ?? null) === (result.sourceNm ?? null)) refs.push(pdfRef);
    return place;
  };
  const [p, q] = [split(a), split(b)];
  const later = !p || (q && (q.placedAt !== p.placedAt ? q.placedAt > p.placedAt : canonical(q) > canonical(p))) ? q! : p;
  return refs.length ? { ...later, pdfRef: refs.reduce(smaller) } : later;
}

/** Two copies of a work file made into one (each annotation and placement: the newer wins). */
export function mergeWork(a: WorkData, b: WorkData): WorkData {
  const files: Record<string, StoredFile> = {};
  for (const [id, f] of [...Object.entries(a.files), ...Object.entries(b.files)]) {
    const known = files[id];
    if (!known) {
      files[id] = structuredClone(f);
      continue;
    }
    // Two records of the same bytes' text agree, unless they were read differently: then either, but always the same one.
    for (const [page, hash] of Object.entries(f.pageHashes)) {
      known.pageHashes[page] = known.pageHashes[page] === undefined ? hash : smaller(known.pageHashes[page], hash);
    }
    known.paths = [...new Set([...known.paths, ...f.paths])];
    if (f.textSample !== undefined) {
      known.textSample = known.textSample === undefined ? f.textSample : smaller(known.textSample, f.textSample);
    }
  }
  const merged = new Map<string, StoredAnnotation>();
  for (const x of [...a.annotations, ...b.annotations]) {
    const known = merged.get(x.id);
    if (!known) {
      merged.set(x.id, x);
      continue;
    }
    const result = newer(known, x);
    const placed = Object.keys({ ...known.placements, ...x.placements });
    merged.set(x.id, { ...result, placements: Object.fromEntries(placed.map((f) => [f, mergePlacements(result, known, x, f)])) });
  }
  return { format: FORMAT, id: a.id, files, annotations: [...merged.values()] };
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
