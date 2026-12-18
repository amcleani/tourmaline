import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { useAnnotations, type AnnotationHistory } from "../../src/annotations/useAnnotations";
import { colourOf, type Annotation, type Category } from "../../src/annotations/types";
import type { Mark, SelectionEnd, ViewerHandle } from "../../src/pdf/PdfViewer";
import type { PdfRect } from "../../src/pdf/search";
import { listCategories, onLibraryChange, saveCategories } from "../../src/platform";
import { AnnotationPopover } from "../../src/ui/AnnotationPopover";
import { CategoriesDialog } from "../../src/ui/CategoriesDialog";
import { SelectionToolbar } from "../../src/ui/SelectionToolbar";
import { keyHint } from "./commands";
import { Layer } from "./Layer";
import type { ExportSource } from "./useExporter";
import type { Identity } from "../../src/store/vaultLibrary";

const NO_CATEGORIES: Category[] = [];

/** What the reader's commands can do now (Obsidian's palette hides the others). */
export interface AnnotatorState {
  hasTextSelection: boolean;
  annotationSelected: boolean;
  canUndo: boolean;
  canRedo: boolean;
  captureMode: boolean;
}

/**
 * Highlights, area captures, notes and categories in one reader (a tab or an
 * embed), as App does them in the desktop app: the selection toolbar and the
 * annotation popover drawn over the pages, marks, undo. The annotations
 * live in the vault store (the platform's library backend), which tells
 * every view of the paper about a change.
 */
export function useAnnotator({
  doc,
  work,
  viewer,
  root,
  history,
  onError,
}: {
  doc: PDFDocumentProxy | null;
  /** Null while it isn't known (no annotations are shown or made). */
  work: Identity | null;
  viewer: RefObject<ViewerHandle | null>;
  /** The reader's element (its document: a pop-out window has its own). */
  root: RefObject<HTMLElement | null>;
  history: AnnotationHistory;
  onError: (what: string, err: unknown) => void;
}) {
  const report = useRef(onError);
  report.current = onError;
  const reportError = useCallback((what: string, err: unknown) => report.current(what, err), []);
  const workId = work?.workId;
  const fileId = work?.fileId;
  const openDoc = useMemo(
    () =>
      doc && workId && fileId ? { workId, fileId, pdf: doc, ownerDocument: root.current?.ownerDocument } : null,
    [doc, workId, fileId, root],
  );
  const notes = useAnnotations(openDoc, reportError, { history });

  /** Null until they are read: without them an export would lose their names, colours and filters. */
  const [loadedCategories, setCategories] = useState<Category[] | null>(null);
  const categories = loadedCategories ?? NO_CATEGORIES;
  const [categoriesProblem, setCategoriesProblem] = useState<string | null>(null);
  const readCategories = useRef<() => void>(() => {});
  useEffect(() => {
    let cancelled = false;
    let problem: string | null = null;
    const load = () =>
      listCategories().then(
        (list) => {
          if (cancelled) return;
          problem = null;
          setCategoriesProblem(null);
          setCategories(list);
        },
        (err) => {
          if (cancelled) return;
          const why = err instanceof Error ? err.message : String(err);
          // (A lasting problem is said once.)
          if (why !== problem) reportError("Could not load the categories", err);
          problem = why;
          setCategoriesProblem(`the categories could not be loaded (${why})`);
        },
      );
    readCategories.current = () => void load();
    void load();
    const unsubscribe = onLibraryChange((change) => change.kind === "categories" && void load());
    const win = root.current?.ownerDocument.defaultView ?? window;
    const onFocus = () => problem !== null && void load();
    win.addEventListener("focus", onFocus);
    return () => {
      cancelled = true;
      unsubscribe();
      win.removeEventListener("focus", onFocus);
    };
  }, [reportError, root]);
  const liveCategories = useMemo(() => categories.filter((c) => !c.deleted), [categories]);
  const [lastCategory, setLastCategory] = useState<string | null>(null);
  const currentCategory = liveCategories.find((c) => c.id === lastCategory)?.id ?? liveCategories[0]?.id ?? null;

  /** Null if the PDF has none; undefined until that is known. */
  const [labels, setLabels] = useState<string[] | null | undefined>(undefined);
  useEffect(() => {
    let stale = false;
    setLabels(undefined);
    const known = (list: string[] | null) => !stale && setLabels(list);
    doc?.getPageLabels().then(known, () => known(null));
    return () => {
      stale = true;
    };
  }, [doc]);
  const pageLabel = useCallback((page: number) => labels?.[page] ?? String(page + 1), [labels]);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [chosen, setChosen] = useState<{ ids: ReadonlySet<string>; active: string } | null>(null);
  const [captureMode, setCaptureMode] = useState(false);
  const [selectionEnd, setSelectionEnd] = useState<SelectionEnd | null>(null);
  const [noteFocusFor, setNoteFocusFor] = useState<string | null>(null);
  const clearNoteFocus = useCallback(() => setNoteFocusFor(null), []);
  const [editingCategories, setEditingCategories] = useState(false);
  /** Saves the note being typed in an open popover. */
  const drafts = useRef(new Set<() => Promise<void> | void>());
  const registerFlush = useCallback((flush: () => Promise<void> | void) => {
    drafts.current.add(flush);
    return () => void drafts.current.delete(flush);
  }, []);
  const selected = notes.annotations.find((a) => a.id === selectedId) ?? null;
  const selection = useMemo<ReadonlySet<string>>(() => {
    if (chosen && chosen.active === selectedId) {
      const live = new Set(notes.annotations.map((a) => a.id));
      return new Set([...chosen.ids].filter((id) => live.has(id)));
    }
    return new Set(selectedId ? [selectedId] : []);
  }, [chosen, selectedId, notes.annotations]);

  // A deleted (or undone, maybe in another view) annotation can't stay selected.
  useEffect(() => {
    if (selectedId && !notes.annotations.some((a) => a.id === selectedId)) setSelectedId(null);
  }, [notes.annotations, selectedId]);

  const marks = useMemo(() => {
    const byPage = new Map<number, Mark[]>();
    for (const a of notes.annotations) {
      if (!a.placement || a.placement.status === "orphan") continue;
      const colour = colourOf(a, categories);
      const rectsByPage = new Map<number, PdfRect[]>();
      for (const [page, ...rect] of a.placement.geometry.rects) {
        rectsByPage.set(page, [...(rectsByPage.get(page) ?? []), rect as PdfRect]);
      }
      for (const [page, rects] of rectsByPage) {
        const list = byPage.get(page) ?? [];
        list.push({ id: a.id, kind: a.kind, rects, colour, selected: selection.has(a.id) });
        byPage.set(page, list);
      }
    }
    return byPage;
  }, [notes.annotations, categories, selection]);

  /** Selects an annotation and scrolls it into view. */
  const selectAnnotation = useCallback(
    (a: Annotation | null) => {
      setSelectedId(a?.id ?? null);
      const first = a?.placement?.status !== "orphan" ? a?.placement?.geometry.rects[0] : undefined;
      if (first) {
        const [page, ...rect] = first;
        void viewer.current?.revealRect(page, rect as PdfRect);
      }
    },
    [viewer],
  );

  const highlightSelection = useCallback(
    async (categoryId: string | null, withNote = false) => {
      const capture = viewer.current?.captureSelection();
      if (!capture) return;
      viewer.current?.clearSelection();
      setSelectionEnd(null);
      if (categoryId) setLastCategory(categoryId);
      const created = await notes.highlight(capture, categoryId);
      if (created && withNote) {
        setSelectedId(created.id);
        setNoteFocusFor(created.id);
      }
    },
    [notes, viewer],
  );

  const onCapture = useCallback(
    async (page: number, rect: PdfRect) => {
      setCaptureMode(false);
      const created = await notes.captureArea(page, rect, currentCategory);
      if (created) setSelectedId(created.id);
    },
    [notes, currentCategory],
  );

  const state: AnnotatorState = {
    hasTextSelection: selectionEnd !== null,
    annotationSelected: selection.size > 0,
    canUndo: notes.canUndo,
    canRedo: notes.canRedo,
    captureMode,
  };

  // The actions, for keys, Obsidian's commands and the toolbars; they read
  // the latest state, so they can be called from outside React.
  const latest = useRef({ state, selected, selection, currentCategory, liveCategories, notes, highlightSelection, loadedCategories });
  latest.current = { state, selected, selection, currentCategory, liveCategories, notes, highlightSelection, loadedCategories };
  const actions = useMemo(
    () => ({
      state: () => latest.current.state,
      highlight: () => void latest.current.highlightSelection(latest.current.currentCategory),
      /** Highlights with a note, or puts the cursor in the selected annotation's note. */
      editNote: () => {
        const l = latest.current;
        if (l.state.hasTextSelection) void l.highlightSelection(l.currentCategory, true);
        else if (l.selected) setNoteFocusFor(l.selected.id);
      },
      /** Key 1-9: highlights the selection with that category, or moves the selected annotation to it. */
      category: (key: number): boolean => {
        const l = latest.current;
        const c = l.liveCategories.find((x) => x.hotkey === key);
        if (!c || !(l.state.hasTextSelection || l.selected)) return false;
        setLastCategory(c.id);
        if (l.state.hasTextSelection) void l.highlightSelection(c.id);
        else if (l.selected) void l.notes.edit(l.selected, { categoryId: c.id });
        return true;
      },
      toggleCapture: () => {
        viewer.current?.clearSelection();
        setSelectionEnd(null);
        setCaptureMode((on) => !on);
        // The arrow keys place the rectangle, so the document needs focus.
        viewer.current?.focus();
      },
      /** Every selected annotation, as one step to undo. */
      deleteSelected: () => {
        const ids = latest.current.selection;
        if (ids.size) void latest.current.notes.remove([...ids]);
      },
      undo: async () => {
        const id = await latest.current.notes.undo();
        if (id) setSelectedId(id);
      },
      redo: async () => {
        const id = await latest.current.notes.redo();
        if (id) setSelectedId(id);
      },
      /** Escape: stops capturing, else deselects; false if there was nothing to cancel. */
      cancel: (): boolean => {
        const s = latest.current.state;
        if (s.captureMode) setCaptureMode(false);
        else if (s.annotationSelected) setSelectedId(null);
        else if (s.hasTextSelection) {
          viewer.current?.clearSelection();
          setSelectionEnd(null);
        } else return false;
        return true;
      },
      editCategories: () => {
        if (latest.current.loadedCategories) return setEditingCategories(true);
        // Saving a list that isn't theirs would delete the user's.
        reportError("The categories can't be edited", new Error("they haven't been loaded; try again in a moment"));
        readCategories.current();
      },
    }),
    [viewer, reportError],
  );

  const renderPopover = (a: Annotation, style?: React.CSSProperties) => (
    <AnnotationPopover
      key={a.id}
      annotation={a}
      categories={categories}
      style={style}
      focusNote={noteFocusFor === a.id}
      onNoteFocused={clearNoteFocus}
      registerFlush={registerFlush}
      onCategory={(categoryId) => {
        setLastCategory(categoryId);
        void notes.edit(a, { categoryId });
      }}
      onNote={(note) => notes.edit(a, { note })}
      onDelete={actions.deleteSelected}
      onClose={() => {
        setSelectedId(null);
        viewer.current?.focus();
      }}
    />
  );

  /** Popovers drawn over a page: the selection toolbar and the selected annotation. */
  const overlay = (page: number, toCss: (r: PdfRect) => { left: number; top: number; width: number; height: number }) => {
    const parts: React.ReactNode[] = [];
    if (selectionEnd?.page === page && !captureMode) {
      const r = toCss(selectionEnd.rect);
      parts.push(
        <SelectionToolbar
          key="selection"
          categories={liveCategories}
          style={{ left: r.left + r.width, top: r.top + r.height + 6 }}
          onHighlight={(id) => void highlightSelection(id)}
          onHighlightWithNote={() => void highlightSelection(currentCategory, true)}
        />,
      );
    }
    // The popover goes under the annotation's last rectangle.
    const rects = selected?.placement?.status !== "orphan" ? selected?.placement?.geometry.rects : undefined;
    const last = rects?.[rects.length - 1];
    if (selected && last && last[0] === page) {
      const [, ...rect] = last;
      const r = toCss(rect as PdfRect);
      parts.push(renderPopover(selected, { left: r.left, top: r.top + r.height + 6 }));
    }
    return parts;
  };

  /** The props PdfViewer takes for annotations. */
  const viewerProps = {
    marks,
    onMarkClick: (id: string | null) => {
      setSelectedId(id);
      // Keep the keys (Delete, N, 1-9) working after a click.
      viewer.current?.focus();
    },
    captureMode,
    onCapture: (page: number, rect: PdfRect) => void onCapture(page, rect),
    onSelectionChange: setSelectionEnd,
    overlay,
  };

  /** The props of the annotations sidebar (the full view only). */
  const panelProps = {
    annotations: notes.annotations,
    categories,
    selectedId,
    selection,
    reanchoring: notes.reanchoring,
    pageLabel,
    onSelect: (id: string) => selectAnnotation(notes.annotations.find((a) => a.id === id) ?? null),
    onChoose: (ids: string[], active: string) => {
      setChosen({ ids: new Set(ids), active });
      selectAnnotation(notes.annotations.find((a) => a.id === active) ?? null);
    },
    onEditNote: actions.editNote,
    inlineEditor:
      selected && (!selected.placement || selected.placement.status === "orphan") ? renderPopover(selected) : undefined,
    emptyHint: `No annotations yet. Select text and press ${keyHint("highlight")} (or a category's key, or choose a colour), or capture an area with ${keyHint("capture-area")}.`,
  };

  const dialogs = editingCategories ? (
    <Layer doc={root.current?.ownerDocument ?? document}>
      <CategoriesDialog
        categories={categories}
        onSave={async (list) => setCategories(await saveCategories(list))}
        onClose={() => setEditingCategories(false)}
      />
    </Layer>
  ) : null;

  const exportSource: ExportSource = {
    annotations: notes.annotations,
    ready: notes.loaded && !notes.reanchoring && loadedCategories !== null && labels !== undefined,
    problem: loadedCategories === null ? categoriesProblem : null,
    retry: () => readCategories.current(),
    flush: async () => {
      await Promise.all([...drafts.current].map((flush) => flush()));
      await notes.settled();
    },
    categories,
    pageLabel,
    selection,
  };

  return { state, actions, viewerProps, panelProps, dialogs, exportSource };
}

export type AnnotatorActions = ReturnType<typeof useAnnotator>["actions"];
