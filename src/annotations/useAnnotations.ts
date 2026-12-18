import { useCallback, useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import {
  createAnnotation,
  deleteAnnotation,
  importAnnotations,
  listAnnotations,
  onLibraryChange,
  repairImportedNotes,
  restoreAnnotation,
  saveAttachment,
  savePlacements,
  syncOpening,
  updateAnnotation,
} from "../platform";
import type { PdfRect } from "../pdf/search";
import { PdfClosedError, whileOpen } from "../pdf/outline";
import { getPageHash, getPageText } from "../pdf/textCache";
import { reanchor } from "./anchor";
import { renderRegion } from "./capture";
import { withoutRepeatedQuote } from "./importPdf";
import { textAnchor, type CapturedSelection } from "./selection";
import {
  byPosition,
  type Annotation,
  type AnnotationEdit,
  type ImportResult,
  type NewAnnotation,
  type PageHash,
  type PlacementUpdate,
} from "./types";

export interface OpenDoc {
  workId: string;
  fileId: string;
  pdf: PDFDocumentProxy;
  /** The document its pages are drawn in, if not this window's (loadPdf's ownerDocument). */
  ownerDocument?: Document;
}

/** A change that can be undone and redone. */
type Op =
  | { kind: "create"; id: string }
  /** One or several deleted together (undone together). */
  | { kind: "delete"; ids: string[] }
  /** Only the fields it changed: another program may change the others meanwhile. */
  | { kind: "edit"; id: string; before: Partial<AnnotationEdit>; after: Partial<AnnotationEdit> };

const UNDO_LIMIT = 100;

/**
 * Undo history by work. Each useAnnotations has its own unless given one to
 * share: the Obsidian plugin shares one between every view of a paper (its
 * tab and its embeds), so Undo undoes the last change made in any of them.
 */
export class AnnotationHistory {
  private stacks = new Map<string, { undo: Op[]; redo: Op[] }>();
  private listeners = new Set<() => void>();

  of(workId: string) {
    let h = this.stacks.get(workId);
    if (!h) this.stacks.set(workId, (h = { undo: [], redo: [] }));
    return h;
  }

  peek(workId: string) {
    return this.stacks.get(workId);
  }

  /** Tells every hook using this history that it changed (their Undo may now be possible). */
  changed() {
    for (const l of this.listeners) l();
  }

  listen(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

const editOf = (a: Annotation): AnnotationEdit => ({ categoryId: a.categoryId, colour: a.colour, note: a.note });
const FIELDS = ["categoryId", "colour", "note"] as const;
const only = (edit: Partial<AnnotationEdit>, fields: readonly (keyof AnnotationEdit)[]): Partial<AnnotationEdit> =>
  Object.fromEntries(fields.map((f) => [f, edit[f]]));

async function hashesFor(pdf: PDFDocumentProxy, pages: Iterable<number>): Promise<PageHash[]> {
  return Promise.all([...new Set(pages)].map(async (page) => ({ page, hash: await getPageHash(pdf, page) })));
}

type Placements = Map<string, Annotation["placement"]>;

/** Files annotations are being placed on now: what was placed, by annotation, and the last call to wait for. */
const placing = new Map<string, { placed: Placements; last: Promise<unknown>; calls: number }>();

/**
 * Places annotations that have no placement on this file yet (made on
 * another version). Every view of a paper (the Obsidian plugin's tab and
 * embeds) finds the same ones unplaced at about the same time: the calls for
 * a file take turns, and each places only what the ones before it didn't. A
 * view closed half-way leaves the work to the next, which has its own PDF.
 */
export async function placeOnFile(pdf: PDFDocumentProxy, fileId: string, unplaced: Annotation[]): Promise<Placements> {
  const now = placing.get(fileId) ?? { placed: new Map(), last: Promise.resolve(), calls: 0 };
  placing.set(fileId, now);
  now.calls++;
  const turn = now.last.then(async () => {
    const left = unplaced.filter((a) => !now.placed.has(a.id));
    if (left.length === 0) return;
    for (const [id, placement] of await whileOpen(pdf, findPlaces(pdf, fileId, left))) now.placed.set(id, placement);
  });
  now.last = turn.catch(() => undefined);
  try {
    await turn;
    return new Map(unplaced.map((a) => [a.id, now.placed.get(a.id) ?? null]));
  } finally {
    if (--now.calls === 0) placing.delete(fileId);
  }
}

async function findPlaces(pdf: PDFDocumentProxy, fileId: string, unplaced: Annotation[]): Promise<Placements> {
  const load = async (page: number) => {
    const [{ text, content }, hash] = await Promise.all([getPageText(pdf, page), getPageHash(pdf, page)]);
    // A closed PDF's pages come without their text: nothing would be found on them.
    if (pdf.loadingTask?.destroyed) throw new PdfClosedError();
    return { text, items: content.items, hash };
  };
  const updates: PlacementUpdate[] = [];
  for (const a of unplaced) updates.push({ annotationId: a.id, placement: await reanchor(a, pdf.numPages, load) });
  const placed = updates.filter((u) => u.placement.status !== "orphan").map((u) => u.placement.page);
  await savePlacements(fileId, updates, await hashesFor(pdf, placed));
  return new Map(updates.map((u) => [u.annotationId, u.placement]));
}

/**
 * Imports before this fix kept a highlight's /Contents as its note even when
 * it was only the highlighted text again. Clears that from imported
 * annotations the user hasn't changed (best effort: on failure the list is
 * shown as stored).
 */
async function withRepairedNotes(list: Annotation[]): Promise<Annotation[]> {
  const repairs = list.flatMap((a) => {
    if (a.source !== "imported" || a.kind !== "highlight" || a.updated !== a.created) return [];
    const note = withoutRepeatedQuote(a.note, a.quote);
    return note === a.note ? [] : [{ id: a.id, note }];
  });
  if (repairs.length === 0) return list;
  try {
    const fixed = new Set(await repairImportedNotes(repairs));
    const notes = new Map(repairs.map((r) => [r.id, r.note]));
    return list.map((a) => (fixed.has(a.id) ? { ...a, note: notes.get(a.id)! } : a));
  } catch (err) {
    console.warn("Could not correct imported notes", err);
    return list;
  }
}

/**
 * The annotations of the open document's work, placed on the open file.
 * Annotations made on another version of the file are re-anchored when first
 * shown on this one.
 *
 * Every change goes through one queue, so quick successive changes (holding
 * Ctrl+Z, a note saving while the category changes) apply in order and each
 * starts from the result of the previous one.
 */
export function useAnnotations(
  doc: OpenDoc | null,
  onError: (what: string, err: unknown) => void,
  options: { history?: AnnotationHistory } = {},
) {
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [reanchoring, setReanchoring] = useState(false);
  /** `workId:fileId` whose list has been loaded. */
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  /** `workId:fileId` whose list couldn't be loaded. */
  const [failedFor, setFailedFor] = useState<string | null>(null);
  const docRef = useRef(doc);
  docRef.current = doc;
  const report = useRef(onError);
  report.current = onError;
  /** The list as of the last change, ahead of React's render. */
  const listRef = useRef<Annotation[]>([]);
  /** The file each work was last shown with, so changes can land after its tab closed. */
  const fileOf = useRef(new Map<string, string>());
  /** Ids deleted in this session, so late saves (a closing popover) don't revive them. */
  const deleted = useRef(new Set<string>());
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const enqueue = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const run = queue.current.then(task, task);
    queue.current = run.catch(() => undefined);
    return run;
  }, []);

  // Undo history per work, so switching tabs keeps each paper's history.
  const ownHistory = useRef<AnnotationHistory | null>(null);
  const history = options.history ?? (ownHistory.current ??= new AnnotationHistory());
  const [historyVersion, setHistoryVersion] = useState(0);
  useEffect(() => history.listen(() => setHistoryVersion((v) => v + 1)), [history]);
  const stacks = (workId: string) => history.of(workId);
  const push = (workId: string, op: Op) => {
    const h = stacks(workId);
    h.undo.push(op);
    if (h.undo.length > UNDO_LIMIT) h.undo.shift();
    h.redo = [];
    history.changed();
  };

  const show = useCallback((list: Annotation[]) => {
    const next = list.filter((a) => !deleted.current.has(a.id)).sort(byPosition);
    listRef.current = next;
    setAnnotations(next);
  }, []);

  /** Shows what the library lists (call in the queue): nothing in it is deleted. */
  const showStored = useCallback(
    (list: Annotation[]) => {
      for (const a of list) deleted.current.delete(a.id);
      show(list);
    },
    [show],
  );

  const workId = doc?.workId;
  const fileId = doc?.fileId;
  const pdf = doc?.pdf;
  if (workId && fileId) fileOf.current.set(workId, fileId);

  useEffect(() => {
    show([]);
    if (!workId || !fileId || !pdf) return;
    let cancelled = false;
    // In the queue, so it has every change made here, and what it lists is
    // shown, even an annotation deleted here this session (since undone in
    // another program).
    const load = () =>
      enqueue(async () => {
        const list = await withRepairedNotes(await listAnnotations(workId, fileId));
        if (!cancelled) showStored(list);
      });
    let listed = false;
    (async () => {
      await load();
      // What the vault has newer comes before anything is made of the list
      // (imports from the PDF, placements on this version).
      if (!cancelled && (await syncOpening(workId))) await load();
      if (cancelled) return;
      listed = true;
      setLoadedFor(`${workId}:${fileId}`);
      const unplaced = listRef.current.filter((a) => !a.placement);
      if (unplaced.length === 0) return;
      setReanchoring(true);
      const placements = await placeOnFile(pdf, fileId, unplaced);
      if (cancelled) return;
      show(listRef.current.map((a) => (placements.has(a.id) ? { ...a, placement: placements.get(a.id)!, fallback: null } : a)));
    })()
      .catch((err) => {
        if (cancelled) return;
        if (!listed) setFailedFor(`${workId}:${fileId}`);
        report.current("Could not load the annotations", err);
      })
      .finally(() => !cancelled && setReanchoring(false));
    return () => {
      cancelled = true;
    };
  }, [workId, fileId, pdf, show, showStored, enqueue]);

  // Changes made elsewhere (another view of the paper, another program):
  // the store is the truth, so what it lists is shown, even an annotation
  // this view deleted (another view undid that).
  useEffect(() => {
    if (!workId || !fileId || !pdf) return;
    let cancelled = false;
    const unsubscribe = onLibraryChange((change) => {
      if (change.kind !== "annotations" || change.workId !== workId) return;
      enqueue(async () => {
        if (cancelled) return;
        const list = await listAnnotations(workId, fileId);
        const unplaced = list.filter((a) => !a.placement);
        const placements = unplaced.length ? await placeOnFile(pdf, fileId, unplaced) : null;
        if (cancelled) return;
        showStored(list.map((a) => (placements?.has(a.id) ? { ...a, placement: placements.get(a.id)!, fallback: null } : a)));
      }).catch((err) => !cancelled && report.current("Could not load the annotations", err));
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [workId, fileId, pdf, showStored, enqueue]);

  /** Applies a change to the list if it still shows the same work. */
  const apply = useCallback(
    (forWork: string, change: (list: Annotation[]) => Annotation[]) => {
      if (docRef.current?.workId === forWork) show(change(listRef.current));
    },
    [show],
  );
  const upsert = (list: Annotation[], a: Annotation) =>
    list.some((x) => x.id === a.id) ? list.map((x) => (x.id === a.id ? a : x)) : [...list, a];

  /** A restored annotation may come from another version of the file: place it on this one. */
  const withPlacement = async (a: Annotation): Promise<Annotation> => {
    const d = docRef.current;
    if (a.placement || !d || d.workId !== a.workId) return a;
    const placements = await placeOnFile(d.pdf, d.fileId, [a]);
    return { ...a, placement: placements.get(a.id) ?? null, fallback: null };
  };

  const highlight = useCallback(
    (capture: CapturedSelection, categoryId: string | null): Promise<Annotation | null> => {
      const d = docRef.current;
      if (!d) return Promise.resolve(null);
      return enqueue(async () => {
        try {
          const { text } = await getPageText(d.pdf, capture.startPage);
          const anchor = textAnchor(text, capture.start, capture.end);
          const created = await createAnnotation({
            workId: d.workId,
            fileId: d.fileId,
            kind: "highlight",
            categoryId,
            colour: null,
            note: "",
            quote: capture.quote,
            prefix: anchor.prefix,
            suffix: anchor.suffix,
            placement: {
              page: capture.startPage,
              geometry: { rects: capture.rects },
              textStart: anchor.textStart,
              textEnd: anchor.textEnd,
              status: "exact",
            },
            pageHashes: await hashesFor(d.pdf, capture.rects.map((r) => r[0])),
          });
          apply(d.workId, (list) => upsert(list, created));
          // (Its own paper: one stored under another id meanwhile, see VaultLibrary.join.)
          push(created.workId, { kind: "create", id: created.id });
          return created;
        } catch (err) {
          report.current("Could not save the highlight", err);
          return null;
        }
      });
    },
    [apply, enqueue],
  );

  /**
   * Adds annotations imported from the PDF (not undoable: deleting one is).
   * Areas get their picture as captured ones do. Null if the paper changed.
   */
  const importFound = useCallback(
    (list: NewAnnotation[]): Promise<ImportResult | null> => {
      const d = docRef.current;
      if (!d || list.some((n) => n.workId !== d.workId)) return Promise.resolve(null);
      return enqueue(async () => {
        const result = await importAnnotations(list);
        apply(d.workId, (current) => result.created.reduce(upsert, current));
        for (const a of result.created) {
          if (a.kind !== "area" || !a.placement) continue;
          const [page, ...rect] = a.placement.geometry.rects[0];
          renderRegion(d.pdf, page, rect as PdfRect)
            .then((png) => saveAttachment(a.id, png))
            .then((imagePath) => apply(d.workId, (l) => l.map((x) => (x.id === a.id ? { ...x, imagePath } : x))))
            .catch((err) => report.current("Could not save the picture of an imported area", err));
        }
        return result;
      });
    },
    [apply, enqueue],
  );

  const captureArea = useCallback(
    (page: number, rect: PdfRect, categoryId: string | null): Promise<Annotation | null> => {
      const d = docRef.current;
      if (!d) return Promise.resolve(null);
      return enqueue(async () => {
        try {
          const created = await createAnnotation({
            workId: d.workId,
            fileId: d.fileId,
            kind: "area",
            categoryId,
            colour: null,
            note: "",
            quote: null,
            prefix: null,
            suffix: null,
            placement: { page, geometry: { rects: [[page, ...rect]] }, textStart: null, textEnd: null, status: "exact" },
            pageHashes: await hashesFor(d.pdf, [page]),
          });
          apply(d.workId, (list) => upsert(list, created));
          push(created.workId, { kind: "create", id: created.id });
          // The picture is what goes into the note; the annotation exists even if it fails.
          renderRegion(d.pdf, page, rect, d.ownerDocument)
            .then((png) => saveAttachment(created.id, png))
            .then((imagePath) =>
              apply(d.workId, (list) => list.map((a) => (a.id === created.id ? { ...a, imagePath } : a))),
            )
            .catch((err) => report.current("Could not save the picture of the area", err));
          return created;
        } catch (err) {
          report.current("Could not capture the area", err);
          return null;
        }
      });
    },
    [apply, enqueue],
  );

  /**
   * Changes an annotation. Takes the annotation rather than its id, and doesn't
   * need its document to be open, so a note saved as its popover closes still
   * lands after the tab was closed or switched.
   */
  const edit = useCallback(
    (target: Annotation, change: Partial<AnnotationEdit>): Promise<void> =>
      enqueue(async () => {
        const file = fileOf.current.get(target.workId);
        if (!file || deleted.current.has(target.id)) return;
        // Its paper is shown and it isn't listed: deleted, maybe in another view.
        if (docRef.current?.workId === target.workId && !listRef.current.some((a) => a.id === target.id)) return;
        // The latest version, after any change queued before this one.
        const current = listRef.current.find((a) => a.id === target.id) ?? target;
        const before = editOf(current);
        const after = { ...before, ...change };
        const fields = FIELDS.filter((f) => before[f] !== after[f]);
        if (fields.length === 0) return;
        try {
          const updated = await updateAnnotation(target.id, file, after);
          apply(target.workId, (list) => upsert(list, updated));
          push(target.workId, { kind: "edit", id: target.id, before: only(before, fields), after: only(after, fields) });
        } catch (err) {
          report.current("Could not save the change", err);
        }
      }),
    [apply, enqueue],
  );

  /** Deletes one annotation, or several as one step of history. */
  const remove = useCallback(
    (which: string | readonly string[]): Promise<void> => {
      const d = docRef.current;
      const ids = typeof which === "string" ? [which] : [...which];
      if (!d || ids.length === 0) return Promise.resolve();
      return enqueue(async () => {
        const done: string[] = [];
        try {
          for (const id of ids) {
            deleted.current.add(id);
            await deleteAnnotation(id);
            done.push(id);
          }
        } catch (err) {
          for (const id of ids) if (!done.includes(id)) deleted.current.delete(id);
          report.current(ids.length === 1 ? "Could not delete the annotation" : "Could not delete all the annotations", err);
        }
        if (done.length) {
          apply(d.workId, (list) => list.filter((a) => !done.includes(a.id)));
          push(d.workId, { kind: "delete", ids: done });
        }
      });
    },
    [apply, enqueue],
  );

  /** Runs one step of history; returns the id of the annotation it touched. */
  const step = useCallback(
    (direction: "undo" | "redo"): Promise<string | null> => {
      const d = docRef.current;
      if (!d) return Promise.resolve(null);
      return enqueue(async () => {
        const h = stacks(d.workId);
        const stack = direction === "undo" ? h.undo : h.redo;
        let stored: Annotation[] = [];
        if (stack.at(-1)?.kind === "edit") {
          // As they are in the library: the list may not be loaded yet, or
          // lack what another program just changed.
          try {
            stored = await listAnnotations(d.workId, d.fileId);
          } catch (err) {
            report.current(`Could not ${direction}`, err);
            return null;
          }
        }
        let op = stack.pop();
        // An edit of an annotation deleted meanwhile in another program can't be undone: on to the one before.
        while (op?.kind === "edit" && !stored.some((a) => a.id === (op as Op & { kind: "edit" }).id)) op = stack.pop();
        if (!op) {
          history.changed();
          return null;
        }
        history.changed();
        const hide = (op.kind === "create") === (direction === "undo");
        try {
          if (op.kind === "edit") {
            const { id, before, after } = op;
            const [from, to] = direction === "undo" ? [after, before] : [before, after];
            const current = editOf(stored.find((a) => a.id === id)!);
            // A field changed since in another program stays as it is there.
            const fields = FIELDS.filter((f) => f in from && from[f] === current[f]);
            if (fields.length === 0) return id;
            const updated = await updateAnnotation(id, d.fileId, { ...current, ...only(to, fields) });
            apply(d.workId, (list) => upsert(list, updated));
            (direction === "undo" ? h.redo : h.undo).push({ kind: "edit", id, before: only(before, fields), after: only(after, fields) });
            history.changed();
            return id;
          }
          const ids = op.kind === "delete" ? op.ids : [op.id];
          if (hide) {
            for (const id of ids) {
              deleted.current.add(id);
              await deleteAnnotation(id);
            }
            apply(d.workId, (list) => list.filter((a) => !ids.includes(a.id)));
          } else {
            const restored: Annotation[] = [];
            for (const id of ids) restored.push(await withPlacement(await restoreAnnotation(id, d.fileId)));
            for (const id of ids) deleted.current.delete(id);
            apply(d.workId, (list) => restored.reduce(upsert, list));
          }
          (direction === "undo" ? h.redo : h.undo).push(op);
          history.changed();
          return hide ? null : ids[0];
        } catch (err) {
          // Put the step back so it can be tried again.
          (direction === "undo" ? h.undo : h.redo).push(op);
          history.changed();
          report.current(`Could not ${direction}`, err);
          return null;
        }
      });
    },
    [apply, enqueue],
  );

  /** Resolves once every change asked for so far has been saved. */
  const settled = useCallback(() => enqueue(async () => undefined), [enqueue]);

  const h = workId ? history.peek(workId) : undefined;
  return {
    annotations,
    reanchoring,
    /** The list as of the last change, even before React re-renders (after `settled`). */
    current: useCallback(() => listRef.current, []),
    /** The open document's annotations have been loaded. */
    loaded: !!workId && loadedFor === `${workId}:${fileId}`,
    /** They couldn't be. */
    failed: !!workId && failedFor === `${workId}:${fileId}`,
    highlight,
    captureArea,
    importFound,
    edit,
    remove,
    settled,
    undo: useCallback(() => step("undo"), [step]),
    redo: useCallback(() => step("redo"), [step]),
    canUndo: (h?.undo.length ?? 0) > 0,
    canRedo: (h?.redo.length ?? 0) > 0,
    historyVersion,
  };
}
