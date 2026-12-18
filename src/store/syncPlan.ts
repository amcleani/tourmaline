import {
  emptyWork,
  sameFields,
  samePlacement,
  type StoredAnnotation,
  type StoredFile,
  type StoredPlacement,
  type WorkData,
} from "./workData";

// What to exchange between the desktop app's library and the vault store
// (desktopSync.ts), as pure functions of their copies of a paper.

/** A paper as the desktop library has it (`sync_export` in sync.rs). */
export interface LocalWork extends WorkData {
  /** Its file in the vault opened last: the one the Obsidian plugin would name the paper by. */
  current: string;
}

/**
 * The local copy split over the stored papers it corresponds to, one part
 * for each. Usually there is one; there are two when the desktop app joined
 * files (by citekey, or because the user said so) that the plugin took for
 * two papers. An annotation then stays in the paper that has it, and a new
 * one goes to the paper whose file it was placed on last, else (like a file
 * none has) to the one with the file opened last.
 */
export function splitLocal(local: LocalWork, matches: readonly WorkData[]): { id: string; part: WorkData }[] {
  const ranked = [...matches].sort(
    (a, b) => Number(local.current in b.files) - Number(local.current in a.files) || (a.id < b.id ? -1 : 1),
  );
  const parts = ranked.map((w) => ({ id: w.id, work: w, part: emptyWork(w.id) }));
  const primary = parts[0];
  for (const [id, file] of Object.entries(local.files)) {
    const having = parts.filter((p) => id in p.work.files);
    for (const p of having.length ? having : [primary]) p.part.files[id] = file;
  }
  for (const a of local.annotations) {
    const having = parts.filter((p) => p.work.annotations.some((x) => x.id === a.id));
    const placed = lastPlacedOn(a);
    const home = (placed !== undefined && parts.find((p) => placed in p.part.files)) || primary;
    for (const p of having.length ? having : [home]) p.part.annotations.push(a);
  }
  return parts.map(({ id, part }) => ({ id, part }));
}

const lastPlacedOn = (a: StoredAnnotation): string | undefined =>
  Object.entries(a.placements).sort((x, y) => y[1].placedAt - x[1].placedAt)[0]?.[0];

/**
 * A stored paper without what belongs to other papers of the desktop
 * library: the plugin may know as one paper what the desktop has as two (a
 * new version first opened from another folder). `foreign` are the files it
 * has under another paper; an annotation it doesn't have under this one goes
 * with the file it was placed on last.
 */
export function withoutForeign(merged: WorkData, local: WorkData, foreign: ReadonlySet<string>): WorkData {
  if (foreign.size === 0) return merged;
  const mine = new Set(local.annotations.map((a) => a.id));
  return {
    ...merged,
    files: Object.fromEntries(Object.entries(merged.files).filter(([id]) => !foreign.has(id))),
    annotations: merged.annotations
      .filter((a) => mine.has(a.id) || !foreign.has(lastPlacedOn(a) ?? ""))
      .map((a) => ({ ...a, placements: Object.fromEntries(Object.entries(a.placements).filter(([f]) => !foreign.has(f))) })),
  };
}

/** Imported and never touched (as link_citekey in library.rs counts it). */
const untouched = (a: StoredAnnotation) => !a.deleted && a.updated === a.created;

/**
 * Two desktop libraries that each imported the same annotation from a PDF
 * have it under two ids, where a paper has each only once (by `sourceNm`).
 * One keeps it: one the user changed or deleted rather than an untouched
 * one, then the one changed last. The others are deleted, or, if the user
 * changed them as well, become annotations of their own. Returns those
 * changed; the same whichever library does it.
 */
export function resolveDuplicateImports(annotations: readonly StoredAnnotation[]): StoredAnnotation[] {
  const groups = new Map<string, StoredAnnotation[]>();
  for (const a of annotations) if (a.sourceNm) groups.set(a.sourceNm, [...(groups.get(a.sourceNm) ?? []), a]);
  const changed: StoredAnnotation[] = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const [kept, ...others] = group.sort(
      (a, b) => Number(untouched(a)) - Number(untouched(b)) || b.modified - a.modified || (a.id < b.id ? -1 : 1),
    );
    for (const a of others) {
      // No longer the PDF's annotation, so not its object either: saving into
      // the PDF would otherwise remove the object, which is the kept one's.
      const placements = Object.fromEntries(
        Object.entries(a.placements).map(([f, { pdfRef: _r, ...p }]) => [f, { ...p, placedAt: p.placedAt + 1 }]),
      );
      const modified = Math.max(kept.modified, a.modified) + 1;
      const own =
        !a.deleted && !untouched(a) && (kept.deleted || a.note !== kept.note || a.categoryId !== kept.categoryId || a.colour !== kept.colour);
      changed.push({ ...a, sourceNm: null, modified, placements, ...(own ? { source: "tourmaline" } : { deleted: true }) });
    }
  }
  return changed;
}

// ---- What to write into the desktop library -----------------------------------------

/**
 * An annotation to write (`sync_apply` in sync.rs). `base` is what the
 * library had when it was read (its `modified`, a placement's `placedAt`;
 * null: nothing): if that changed meanwhile, the change is left for the
 * next exchange.
 */
export interface AnnotationPatch {
  annotation: Omit<StoredAnnotation, "placements">;
  base: number | null;
  /** Whether anything but placements differs. */
  fields: boolean;
  placements: { fileId: string; placement: StoredPlacement; base: number | null }[];
}

export interface WorkPatch {
  files: Record<string, StoredFile>;
  annotations: AnnotationPatch[];
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const FILE_ID = /^[0-9a-f]{64}$/;
const BLOCK_ID = /^hl-[0-9a-z]{6}$/;
const COLOUR = /^#[0-9a-f]{6}$/i;
const KINDS: readonly string[] = ["highlight", "area", "note", "ink"];
const STATUSES: readonly string[] = ["exact", "moved", "fuzzy", "orphan"];
/** The library's page numbers are 32-bit. */
const MAX_PAGE = 0xffffffff;

/** Whether the desktop library can hold it: the store's contents come from outside, and block ids go into notes. */
export const isUsable = (a: StoredAnnotation): boolean =>
  UUID.test(a.id) &&
  BLOCK_ID.test(a.blockId) &&
  KINDS.includes(a.kind) &&
  (a.source === "tourmaline" || a.source === "imported") &&
  (a.colour === null || COLOUR.test(a.colour)) &&
  (a.categoryId === null || (a.categoryId !== "" && a.categoryId.length <= 100));

/** What the local library lacks of `merged` (which includes it); null if nothing. */
export function patchFor(local: WorkData, merged: WorkData): WorkPatch | null {
  const files: Record<string, StoredFile> = {};
  for (const [id, f] of Object.entries(merged.files)) {
    const own = local.files[id];
    if (FILE_ID.test(id) && (!own || Object.keys(f.pageHashes).some((page) => own.pageHashes[page] === undefined))) files[id] = f;
  }
  const mine = new Map(local.annotations.map((a) => [a.id, a]));
  const annotations: AnnotationPatch[] = [];
  for (const a of merged.annotations) {
    if (!isUsable(a)) continue;
    const own = mine.get(a.id);
    const { placements, ...annotation } = a;
    const fields = !own || !sameFields(own, a);
    const moved = Object.entries(placements)
      .filter(([f, p]) => FILE_ID.test(f) && STATUSES.includes(p.status) && p.page <= MAX_PAGE && !(own?.placements[f] && samePlacement(own.placements[f], p)))
      .map(([fileId, placement]) => ({ fileId, placement, base: own?.placements[fileId]?.placedAt ?? null }));
    if (fields || moved.length) annotations.push({ annotation, base: own?.modified ?? null, fields, placements: moved });
  }
  return annotations.length || Object.keys(files).length ? { files, annotations } : null;
}
