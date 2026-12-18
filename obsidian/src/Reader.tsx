import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { AnnotationHistory } from "../../src/annotations/useAnnotations";
import { textSample } from "../../src/annotations/version";
import { eventToShortcut, normaliseShortcut } from "../../src/commands/shortcuts";
import { RegistryContext } from "../../src/commands/useShortcut";
import { loadPdf } from "../../src/pdf/loader";
import { PdfViewer, type ViewState, type ViewerHandle, type ZoomSpec } from "../../src/pdf/PdfViewer";
import { ZOOM_STEPS, nextZoom, type Anchor } from "../../src/pdf/layout";
import { onLibraryChange } from "../../src/platform";
import { AnnotationsPanel } from "../../src/ui/AnnotationsPanel";
import { FindBar } from "../../src/ui/FindBar";
import { FocusBar } from "../../src/ui/FocusBar";
import { READER_COMMANDS, SHORTCUTS, keyHint, type ReaderCommand } from "./commands";
import { Notice, type Scope } from "obsidian";
import type { HighlightLinks } from "./highlights/links";
import type { FocusPreferences } from "./focusSettings";
import type { Subpath } from "./subpath";
import { SourcePathContext, TabScopeContext } from "./host";
import { Icon } from "./Icon";
import type { Identity } from "../../src/store/vaultLibrary";
import type { Exporting } from "./export/exporting";
import { useAnnotator, type AnnotatorActions } from "./useAnnotator";
import { useExporter, type ExporterActions } from "./useExporter";
import { useFind, type FindActions } from "./useFind";
import { useFocus, type FocusActions } from "./useFocus";

/** Where a reader is, to open there again. */
export interface ReaderPlace {
  anchor: Anchor;
  zoom: ZoomSpec;
}

export interface ReaderHandle {
  /** A page (0-based) or a highlight, or the page if there is no such highlight; waits for the document if it isn't shown yet. */
  goTo(target: Subpath): void;
  zoomIn(): void;
  zoomOut(): void;
  zoomReset(): void;
  fitWidth(): void;
  fitPage(): void;
  focus(): void;
  /** Puts the cursor in the toolbar's page number (Go to page). */
  focusPageInput(): void;
  /** Shows or hides the annotations sidebar (a tab only). */
  toggleSidebar(): void;
  annotations: AnnotatorActions;
  /** Find, and focus mode (a tab only). */
  find: FindActions;
  focusMode: FocusActions;
  /** Exporting to the vault's notes (a tab only). */
  exports: ExporterActions;
}

interface Props {
  /** The PDF's bytes (pdf.js takes them over: pass a copy that isn't used elsewhere). */
  bytes: Uint8Array;
  name: string;
  /** The PDF's vault path: links in notes resolve from it. */
  path: string;
  /**
   * Which paper and version it is (VaultLibrary.identify, from the bytes
   * before pdf.js has them); null if the store couldn't say (no annotations).
   */
  work: Identity | null;
  /** Given the start of the text: the paper a file that joined one by its path really belongs to. */
  checkText?: (identity: Identity, path: string, sample: string) => Promise<Identity>;
  /** Undo history shared by every view of a paper. */
  history: AnnotationHistory;
  /** A tab of its own, or an embed in a note (no toolbar or side panels; doesn't take focus). */
  mode: "full" | "embed";
  initial?: { anchor?: Anchor | null; zoom?: ZoomSpec };
  onPlace?: (place: ReaderPlace) => void;
  /** The embed's Open button: open this PDF in a tab at this page. */
  onOpen?: (page: number) => void;
  handleRef?: Ref<ReaderHandle>;
  /** A tab: whether the annotations sidebar is open (one setting for every tab). */
  sidebarOpen?: boolean;
  onSidebarOpen?: (open: boolean) => void;
  /** A tab: its key scope, which a note being written passes keys on to. */
  tabScope?: Scope | null;
  /** A tab: what exporting to the vault's notes needs. */
  exporting?: Exporting | null;
  /** A tab: focus mode's settings. */
  focusPreferences?: FocusPreferences | null;
  /** Links between the highlights and the vault's notes. */
  links?: HighlightLinks | null;
  onError: (what: string, err: unknown) => void;
}

/** The reader's own keys (see commands.ts), by normalised shortcut. */
function keyTable(mode: "full" | "embed"): Map<string, ReaderCommand> {
  const table = new Map<string, ReaderCommand>();
  for (const c of READER_COMMANDS) {
    if (c.tabOnly && mode === "embed") continue;
    for (const key of c.keys ?? []) table.set(normaliseShortcut(key), c);
  }
  return table;
}
const KEYS = { full: keyTable("full"), embed: keyTable("embed") };

/**
 * Typing there is text, not the reader's keys (a checkbox takes no text).
 * Only fields inside the reader count: an embed sits inside the note
 * editor's contenteditable.
 */
const isTextField = (el: Element, reader: Element | null) => {
  const field = el.closest("input:not([type='checkbox']), textarea, select, [contenteditable='true'], [contenteditable='']");
  return !!field && !!reader?.contains(field);
};

const FIT_WIDTH: ZoomSpec = { mode: "fit-width", zoom: 1 };

export function Reader({
  bytes,
  name,
  path,
  work,
  checkText,
  history,
  mode,
  initial,
  onPlace,
  onOpen,
  handleRef,
  sidebarOpen = false,
  onSidebarOpen,
  tabScope = null,
  exporting = null,
  focusPreferences = null,
  links = null,
  onError,
}: Props) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoomSpec] = useState<ZoomSpec>(initial?.zoom ?? FIT_WIDTH);
  const [view, setView] = useState<ViewState | null>(null);
  const viewer = useRef<ViewerHandle>(null);
  /** The reader's element: its document is where pages are drawn (a pop-out window has its own). */
  const root = useRef<HTMLDivElement>(null);
  const pageInput = useRef<HTMLInputElement>(null);
  const applied = useRef(1);
  const pending = useRef<number | null>(null);
  const ready = useRef(false);

  useEffect(() => {
    let current: PDFDocumentProxy | null = null;
    let cancelled = false;
    setDoc(null);
    setError(null);
    ready.current = false;
    loadPdf(bytes, root.current?.ownerDocument).then(
      (pdf) => {
        if (cancelled) void pdf.loadingTask.destroy();
        else {
          current = pdf;
          setDoc(pdf);
        }
      },
      (e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      },
    );
    return () => {
      cancelled = true;
      if (current) void current.loadingTask.destroy();
    };
  }, [bytes]);

  const setZoom = useCallback((next: (applied: number) => ZoomSpec) => setZoomSpec(() => next(applied.current)), []);
  // Annotations wait for the text check of a file that joined its paper by
  // path (another paper saved under the same name mustn't inherit them).
  const [confirmed, setConfirmed] = useState<Identity | null>(work && !work.unconfirmed ? work : null);
  /** Which paper it is can't be told, so there are no annotations. */
  const [unidentified, setUnidentified] = useState(!work);
  const check = useRef({ checkText, onError, path });
  check.current = { checkText, onError, path };
  useEffect(() => {
    setConfirmed(work && !work.unconfirmed ? work : null);
    setUnidentified(!work);
    if (!doc || !work) return;
    let cancelled = false;
    const { checkText: run, onError: report, path: at } = check.current;
    if (!run) {
      setConfirmed(work);
      return;
    }
    textSample(doc)
      .catch(() => "")
      .then((sample) => run(work, at, sample))
      .then(
        (identity) => !cancelled && setConfirmed(identity),
        (err) => {
          if (cancelled) return;
          report("Could not check which paper this PDF is", err);
          if (work.unconfirmed) setUnidentified(true);
          else setConfirmed(work);
        },
      );
    return () => {
      cancelled = true;
    };
  }, [doc, work]);
  // The paper was stored under another id meanwhile (VaultLibrary.join).
  useEffect(
    () =>
      onLibraryChange((c) => {
        if (c.kind === "joined") setConfirmed((now) => (now?.workId === c.from ? { workId: c.to, fileId: now.fileId } : now));
      }),
    [],
  );
  const annotator = useAnnotator({ doc, work: confirmed, viewer, root, history, path, links, onError });
  const exporter = useExporter({ exporting, doc, work: confirmed, path, source: annotator.exportSource, root, onError });
  const page = view?.page ?? 0;
  const pagesShown = view ? doc : null;
  const find = useFind({ doc: pagesShown, viewer, page });
  const focus = useFocus({
    doc: pagesShown,
    viewer,
    page,
    // (One whose annotations can't be read is known by its path.)
    paper: confirmed?.workId ?? path,
    annotations: annotator.actions,
    settled: annotator.settled,
    preferences: focusPreferences,
    onError,
  });
  const sidebar = useRef({ open: sidebarOpen, set: onSidebarOpen });
  sidebar.current = { open: sidebarOpen, set: onSidebarOpen };

  const place = useRef(onPlace);
  place.current = onPlace;
  const zoomNow = useRef(zoom);
  zoomNow.current = zoom;
  const onViewChange = useCallback((v: ViewState) => {
    applied.current = v.zoom;
    setView(v);
    if (!ready.current) {
      ready.current = true;
      if (pending.current !== null) {
        viewer.current?.goToPage(pending.current);
        pending.current = null;
        return;
      }
    }
    place.current?.({ anchor: v.anchor, zoom: zoomNow.current });
  }, []);

  const goToPage = useCallback((page: number) => {
    if (ready.current && viewer.current) viewer.current.goToPage(page);
    else pending.current = page;
  }, []);
  /** A link to a highlight being followed: it waits for the pages and the annotations. */
  const [goal, setGoal] = useState<Subpath | null>(null);
  const { settled, actions: annotatorActions } = annotator;
  /** There won't be any annotations. */
  const unavailable = unidentified || annotator.failed;
  const shown = view !== null;
  const { goTo: focusOn } = focus.actions;
  /** A link to a page: in focus mode its first step is the current one, or the arrows would go back. */
  const followToPage = useCallback(
    (to: number) => {
      goToPage(to);
      focusOn(to, Infinity);
    },
    [goToPage, focusOn],
  );
  useEffect(() => {
    if (!goal?.highlight || !shown || !(settled || unavailable)) return;
    setGoal(null);
    const target = annotatorActions.show(goal.highlight);
    if (target) {
      const { placement } = target;
      if (!placement || placement.status === "orphan") return;
      // In focus mode, the step there (by the middle of its first line).
      const first = placement.geometry.rects.at(0);
      if (first) focusOn(first[0], (first[2] + first[4]) / 2, first[1]);
      return;
    }
    if (goal.page !== undefined) followToPage(goal.page);
    new Notice(
      settled
        ? `The highlight this link leads to isn't in ${name}; it may have been deleted.`
        : `The highlight this link leads to can't be shown: the annotations of ${name} could not be read.`,
    );
  }, [goal, shown, settled, unavailable, annotatorActions, followToPage, focusOn, name]);

  const handle = useMemo<ReaderHandle>(
    () => ({
      goTo(target: Subpath) {
        if (target.highlight) setGoal(target);
        else {
          setGoal(null);
          if (target.page !== undefined) followToPage(target.page);
        }
      },
      zoomIn: () => setZoom((z) => ({ mode: "custom", zoom: nextZoom(z, 1) })),
      zoomOut: () => setZoom((z) => ({ mode: "custom", zoom: nextZoom(z, -1) })),
      zoomReset: () => setZoom(() => ({ mode: "custom", zoom: 1 })),
      fitWidth: () => setZoom((z) => ({ mode: "fit-width", zoom: z })),
      fitPage: () => setZoom((z) => ({ mode: "fit-page", zoom: z })),
      focus: () => viewer.current?.focus(),
      focusPageInput: () => pageInput.current?.select(),
      toggleSidebar: () => sidebar.current.set?.(!sidebar.current.open),
      annotations: annotator.actions,
      find: find.actions,
      focusMode: focus.actions,
      exports: exporter.actions,
    }),
    [setZoom, followToPage, annotator.actions, find.actions, focus.actions, exporter.actions],
  );
  useImperativeHandle(handleRef, () => handle, [handle]);

  // Keys of the reader (commands.ts), and 1-9 for the categories, while
  // focus is in it and not in a text field. Handled here, before Obsidian
  // (or a note's editor around an embed) sees them.
  /** Runs the reader's command for a key; false if it has none that can run now. */
  const runKey = (e: KeyboardEvent): boolean => {
    const shortcut = eventToShortcut(e);
    if (!shortcut) return false;
    const category = /^[1-9]$/.test(shortcut);
    const command = KEYS[mode].get(shortcut);
    // A held letter or digit acts once (the arrows and undo go on).
    if (e.repeat && shortcut.length === 1 && (category || command)) return true;
    if (category) {
      const key = Number(shortcut);
      if (handle.annotations.category(key)) return true;
      const s = handle.annotations.state();
      const step = s.hasTextSelection || s.annotationSelected ? null : handle.focusMode.markable();
      return !!step && handle.annotations.markStep(step, { key });
    }
    if (!command || (command.when && !command.when(handle))) return false;
    if (command.inDocument && !(e.target as Element).closest(".viewer-scroll")) return false;
    command.run(handle);
    return true;
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    // (The sidebar's list stops the keys it uses itself: arrows, Enter, Space, Ctrl+A.)
    if (e.defaultPrevented || isTextField(e.target as Element, root.current) || !runKey(e.nativeEvent)) return;
    e.preventDefault();
    e.stopPropagation();
  };

  // What has focus over the pages (a popover's button, a bar's) can go with
  // a key pressed there: stepping deselects, Escape closes the focus bar. Focus
  // would fall to the window's body, out of reach of the reader's keys, so
  // the document takes it. (React tells of no blur for what it removes.)
  const focused = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (!focused.current || focused.current.isConnected) return;
    focused.current = null;
    const own = root.current?.ownerDocument;
    if (own && (!own.activeElement || own.activeElement === own.body)) viewer.current?.focus();
  });

  const pages = doc?.numPages ?? 0;

  const { state, actions } = annotator;
  const annotateButtons = (
    <>
      <button
        type="button"
        className="clickable-icon"
        aria-label={`Highlight selection (${keyHint("highlight")})`}
        disabled={!state.hasTextSelection}
        // Keeps the text selection.
        onMouseDown={(e) => e.preventDefault()}
        onClick={actions.highlight}
      >
        <Icon name="highlighter" />
      </button>
      <button
        type="button"
        className={`clickable-icon${state.captureMode ? " is-active" : ""}`}
        aria-label={`Capture area (${keyHint("capture-area")})`}
        aria-pressed={state.captureMode}
        onClick={actions.toggleCapture}
      >
        <Icon name="square-dashed" />
      </button>
    </>
  );

  /** Runs one of the bars' buttons, then gives the document the keys back. */
  const thenRead = (act: () => unknown) => () => {
    act();
    viewer.current?.focus();
  };
  const readingButtons = (
    <>
      <button
        type="button"
        className={`clickable-icon${find.open ? " is-active" : ""}`}
        aria-label={`Find in this PDF (${keyHint("find")})`}
        aria-pressed={find.open}
        disabled={!pagesShown}
        onClick={find.open ? find.actions.close : find.actions.open}
      >
        <Icon name="search" />
      </button>
      <button
        type="button"
        className={`clickable-icon${focus.mode.active ? " is-active" : ""}`}
        aria-label={`Focus mode (${keyHint("focus-mode")})`}
        aria-pressed={focus.mode.active}
        disabled={!pagesShown}
        onClick={thenRead(focus.actions.toggle)}
      >
        <Icon name="focus" />
      </button>
    </>
  );

  return (
    <SourcePathContext.Provider value={path}>
    <TabScopeContext.Provider value={tabScope}>
    <RegistryContext.Provider value={SHORTCUTS}>
    <div ref={root} className={`tourmaline-reader tourmaline-${mode}-reader`} onKeyDown={onKeyDown}>
      {mode === "full" ? (
        <Toolbar
          inputRef={pageInput}
          page={page}
          pages={pages}
          zoom={zoom}
          applied={view?.zoom ?? 1}
          onPage={(p) => {
            viewer.current?.goToPage(p);
            viewer.current?.focus();
          }}
          onZoom={setZoom}
          annotate={annotateButtons}
          reading={readingButtons}
          unexported={exporter.unexported}
          unexportedSummary={exporter.summary}
          onExport={exporter.actions.start}
          sidebarOpen={sidebarOpen}
          onSidebar={() => onSidebarOpen?.(!sidebarOpen)}
        />
      ) : (
        <div className="tourmaline-embed-bar">
          <span className="tourmaline-page-count">{pages ? `${page + 1} / ${pages}` : ""}</span>
          {annotateButtons}
          {onOpen && (
            <button
              type="button"
              className="clickable-icon"
              aria-label="Open in a tab"
              onClick={() => onOpen(page)}
            >
              <Icon name="maximize-2" />
            </button>
          )}
        </div>
      )}
      {error && (
        <p className="viewer-error" role="alert">
          This PDF could not be opened: {error}
        </p>
      )}
      <div className="tourmaline-reader-body">
        <div
          className="tourmaline-document document-area"
          onFocus={(e) => (focused.current = e.target)}
          onBlur={() => (focused.current = null)}
        >
          {find.open && (
            <FindBar
              query={find.search.query}
              onQueryChange={find.search.setQuery}
              count={find.search.matches.length}
              active={find.search.active}
              status={find.search.status}
              onNext={find.actions.next}
              onPrevious={find.actions.previous}
              onClose={find.actions.close}
              onSelect={() => void find.actions.select()}
              focusToken={find.focusToken}
            />
          )}
          {doc && (
            <PdfViewer
              doc={doc}
              name={name}
              zoom={zoom}
              initialAnchor={pending.current !== null ? { page: pending.current, fraction: 0 } : initial?.anchor}
              onViewChange={onViewChange}
              onZoomStep={(d) => setZoom((z) => ({ mode: "custom", zoom: nextZoom(z, d) }))}
              onZoomTo={(z) => setZoom(() => ({ mode: "custom", zoom: z }))}
              handleRef={viewer}
              autoFocus={mode === "full"}
              highlights={find.open ? find.search.highlights : undefined}
              focus={focus.mode.rects}
              onPageClick={focus.actions.click}
              {...annotator.viewerProps}
            />
          )}
          {state.captureMode && (
            <div className="capture-hint" role="status">
              Drag over the page, or use the arrow keys (Shift+arrows to resize) and Enter, to capture an area.{" "}
              {keyHint("cancel")} or {keyHint("capture-area")} to stop.
            </div>
          )}
          {focus.mode.active && (
            <FocusBar
              unit={focus.settings.unit}
              eye={focus.settings.eye}
              detectColumns={focus.detectColumns}
              position={focus.mode.position}
              announcement={focus.mode.announcement}
              onUnit={(unit) => focus.setSettings({ unit })}
              onEye={(eye) => focus.setSettings({ eye })}
              onColumns={(on) => thenRead(() => focus.actions.setColumns(on))()}
              onPrevious={thenRead(() => focus.actions.move(-1))}
              onNext={thenRead(() => focus.actions.move(1))}
              onExit={thenRead(focus.actions.off)}
            />
          )}
        </div>
        {mode === "full" && sidebarOpen && doc && (
          <aside className="sidebar right tourmaline-sidebar" aria-label="Annotations">
            <div className="tourmaline-sidebar-heading">
              <h2 className="sidebar-heading">Annotations</h2>
              <button
                type="button"
                className="clickable-icon"
                aria-label="Edit categories…"
                onClick={actions.editCategories}
              >
                <Icon name="tags" />
              </button>
            </div>
            <AnnotationsPanel {...annotator.panelProps} exportStatus={exporter.status} />
          </aside>
        )}
      </div>
      {annotator.dialogs}
      {exporter.dialogs}
    </div>
    </RegistryContext.Provider>
    </TabScopeContext.Provider>
    </SourcePathContext.Provider>
  );
}

function Toolbar({
  inputRef,
  page,
  pages,
  zoom,
  applied,
  onPage,
  onZoom,
  reading,
  annotate,
  unexported,
  unexportedSummary,
  onExport,
  sidebarOpen,
  onSidebar,
}: {
  inputRef: Ref<HTMLInputElement>;
  page: number;
  pages: number;
  zoom: ZoomSpec;
  applied: number;
  onPage: (page: number) => void;
  onZoom: (next: (applied: number) => ZoomSpec) => void;
  /** Find and focus mode. */
  reading: React.ReactNode;
  annotate: React.ReactNode;
  /** Changes since the last export, and what they are ("2 new, 1 changed"). */
  unexported: number;
  unexportedSummary: string;
  onExport: () => void;
  sidebarOpen: boolean;
  onSidebar: () => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const go = () => {
    const n = Number(typed);
    setTyped(null);
    if (Number.isInteger(n) && n >= 1 && n <= pages) onPage(n - 1);
  };
  const zoomValue = zoom.mode === "custom" ? String(zoom.zoom) : zoom.mode;
  const steps = ZOOM_STEPS.includes(zoom.zoom) || zoom.mode !== "custom" ? ZOOM_STEPS : [...ZOOM_STEPS, zoom.zoom].sort((a, b) => a - b);
  return (
    <div className="tourmaline-toolbar" role="toolbar" aria-label="PDF">
      <input
        ref={inputRef}
        className="tourmaline-page-input"
        type="text"
        inputMode="numeric"
        aria-label="Page"
        value={typed ?? (pages ? String(page + 1) : "")}
        onChange={(e) => setTyped(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") go();
          if (e.key === "Escape") setTyped(null);
        }}
        onBlur={() => setTyped(null)}
      />
      <span className="tourmaline-page-count">/ {pages || "…"}</span>
      <span className="tourmaline-toolbar-gap" />
      {reading}
      <span className="tourmaline-toolbar-separator" />
      {annotate}
      <button
        type="button"
        className="clickable-icon"
        aria-label={`Export annotations (${keyHint("export")})${unexported ? `: ${unexportedSummary} since the last export` : ""}`}
        onClick={onExport}
      >
        <Icon name="file-output" />
        {unexported > 0 && <span className="tourmaline-unexported">{unexported}</span>}
      </button>
      <span className="tourmaline-toolbar-separator" />
      <button
        type="button"
        className="clickable-icon"
        aria-label="Zoom out"
        onClick={() => onZoom((z) => ({ mode: "custom", zoom: nextZoom(z, -1) }))}
      >
        <Icon name="zoom-out" />
      </button>
      <select
        className="dropdown tourmaline-zoom"
        aria-label="Zoom"
        value={zoomValue}
        onChange={(e) => {
          const v = e.target.value;
          onZoom((z) =>
            v === "fit-width" || v === "fit-page" ? { mode: v, zoom: z } : { mode: "custom", zoom: Number(v) },
          );
        }}
      >
        <option value="fit-width">Fit width{zoom.mode === "fit-width" ? ` (${Math.round(applied * 100)}%)` : ""}</option>
        <option value="fit-page">Fit page{zoom.mode === "fit-page" ? ` (${Math.round(applied * 100)}%)` : ""}</option>
        {steps.map((s) => (
          <option key={s} value={String(s)}>
            {Math.round(s * 100)}%
          </option>
        ))}
      </select>
      <button
        type="button"
        className="clickable-icon"
        aria-label="Zoom in"
        onClick={() => onZoom((z) => ({ mode: "custom", zoom: nextZoom(z, 1) }))}
      >
        <Icon name="zoom-in" />
      </button>
      <span className="tourmaline-toolbar-separator" />
      <button
        type="button"
        className={`clickable-icon${sidebarOpen ? " is-active" : ""}`}
        aria-label="Annotations sidebar"
        aria-pressed={sidebarOpen}
        onClick={onSidebar}
      >
        <Icon name="panel-right" />
      </button>
    </div>
  );
}
