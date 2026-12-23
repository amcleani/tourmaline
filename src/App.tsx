import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { CommandRegistry, IDLE_CONTEXT, isTypingTarget, type Command, type CommandContext, type ShortcutOverrides } from "./commands/registry";
import { parseOverrides, withoutOverrides } from "./commands/keymap";
import { contextMenuEntries, contextMenuKind, type ContextMenuEntry, type ContextMenuKind } from "./commands/contextMenus";
import { appCommands } from "./commands/appCommands";
import { formatShortcut, isTextEditingShortcut } from "./commands/shortcuts";
import { RegistryContext } from "./commands/useShortcut";
import { isPageZoomKey } from "./platform/pageZoom";
import { colourOf, type Annotation, type Category } from "./annotations/types";
import { useAnnotations } from "./annotations/useAnnotations";
import { usePdfImport } from "./annotations/usePdfImport";
import { annotationsToWrite } from "./annotations/writeback";
import { looksLikeSamePaper, textSample } from "./annotations/version";
import { useUpdates } from "./app/useUpdates";
import { DEFAULT_APPEARANCE, PAGE_COLOURS, THEMES, applyAppearance, cycle, parseAppearance, percent, stepScale, type Appearance } from "./app/appearance";
import { DEFAULT_ZOOM, decodePosition, decodeSession, encodePosition, encodeSession, type RightPanel } from "./app/session";
import { clampZoom, nextZoom, type Anchor } from "./pdf/layout";
import { loadPdf } from "./pdf/loader";
import { loadOutline, outlineForGroups, PdfClosedError, whileOpen, type OutlineNode, type Target } from "./pdf/outline";
import {
  PdfViewer,
  type LinkSpot,
  type Mark,
  type SelectionEnd,
  type ViewState,
  type ViewerHandle,
  type ZoomSpec,
} from "./pdf/PdfViewer";
import type { PdfRect } from "./pdf/search";
import { useDocumentSearch } from "./pdf/useSearch";
import {
  chooseVault,
  copyText,
  detachFile,
  flushLibrarySync,
  getState,
  isTauri,
  linkCitekey,
  listCategories,
  locateWork,
  onLibraryChange,
  onOpenFiles,
  onReaderLinks,
  onWindowClose,
  openExternal,
  openInObsidian,
  openPdfAtPath,
  openPdfFromUrl,
  pickAndOpenPdf,
  quitApp,
  saveAnnotationsToPdf,
  recentDocuments,
  saveCategories,
  savedVault,
  savePosition,
  setState,
  setTextSample,
  setUiScale,
  showInFolder,
  vaultFileExists,
  type DocumentInfo,
  type OpenedDocument,
} from "./platform";
import { useVaultMath } from "./math/useVaultMath";
import { pdfTitle } from "./pdf/title";
import { getPageLines } from "./pdf/pageLines";
import type { PageText } from "./pdf/search";
import { getPageText } from "./pdf/textCache";
import { markStep as markFocusStep, type MarkOptions } from "./focus/markStep";
import { columnsNotice, DEFAULT_FOCUS_SETTINGS, EYE_HEIGHTS, nextChoice, readFocusSettings, STEP_UNITS, type FocusSettings } from "./focus/settings";
import { useFocusMode } from "./focus/useFocusMode";
import { useLinkPreview } from "./nav/useLinkPreview";
import { useReferences, type Spot } from "./nav/useReferences";
import { authorString, citationVariables } from "./vault/bibliography";
import { parseReaderLink, readerLink } from "./vault/links";
import {
  NoteFormatError,
  defaultPreset,
  exportPlace,
  exportTitle,
  highlightTemplateFor,
  isChosen,
  type ExportPreset,
  type SectionInput,
} from "./vault/export";
import { useVaultIndex } from "./vault/useVaultIndex";
import { useExportFile } from "./vault/useExportFile";
import { setWikilinkContext, wikilinkUrl, type Wikilink } from "./notes/wikilinks";
import { noteWikilinks } from "./notes/markdown";
import { literatureNotePath, obsidianUrl, renderHighlight } from "./vault/notes";
import { runExport, shareExport, type ExportQuestion } from "./vault/runExport";
import { exportNotice, unexportedSummary } from "./vault/exportMessages";
import { useExportSettings } from "./vault/useExportSettings";
import { useExportStatus } from "./vault/useExportStatus";
import { ExportQuestionDialog } from "./ui/ExportQuestionDialog";
import { ExportAllDialog } from "./ui/ExportAllDialog";
import { exportPapers, papersToExport, summarise, type PaperToExport } from "./vault/exportAll";
import { useVaultSync } from "./store/useVaultSync";
import { useVault } from "./vault/useVault";
import { installNativeMenu } from "./platform/menu";
import { AnnotationPopover } from "./ui/AnnotationPopover";
import { AppearanceDialog } from "./ui/AppearanceDialog";
import { AboutDialog } from "./ui/AboutDialog";
import { AnnotationsPanel } from "./ui/AnnotationsPanel";
import { AskPanel } from "./ui/AskPanel";
import { PanelResizer } from "./ui/PanelResizer";
import { PanelTabs, RIGHT_PANELS } from "./ui/PanelTabs";
import { usePanelWidths } from "./app/panels";
import { useAsk, useAsker } from "./ask/useAsk";
import type { OutlineEntry, Paper } from "./ask/context";
import { PaperText, withPrintedPages, type QuotePlace } from "./ask/answer";
import type { Message } from "./ask/asker";
import { passageStep, readyQuestion, stepPassage, textPassage, type Passage, type ReadyQuestion } from "./ask/passage";
import { pagePicture } from "./ask/picture";
import { CategoriesDialog } from "./ui/CategoriesDialog";
import { CommandPalette } from "./ui/CommandPalette";
import { ContextMenu } from "./ui/ContextMenu";
import { EntryPicker } from "./ui/EntryPicker";
import { ExportSettingsDialog } from "./ui/ExportSettingsDialog";
import { ExportDialog } from "./ui/ExportDialog";
import { FindBar } from "./ui/FindBar";
import { ReferencePreview } from "./ui/ReferencePreview";
import { FocusBar } from "./ui/FocusBar";
import { GoToPageDialog } from "./ui/GoToPageDialog";
import { OutlinePanel } from "./ui/OutlinePanel";
import { RecentDialog } from "./ui/RecentDialog";
import { SelectionToolbar } from "./ui/SelectionToolbar";
import { ShortcutsDialog } from "./ui/ShortcutsDialog";
import { SplitPane, type SplitTab } from "./ui/SplitPane";
import { TabBar } from "./ui/TabBar";
import { VersionDialog } from "./ui/VersionDialog";
import { WriteBackDialog } from "./ui/WriteBackDialog";
import { Toolbar } from "./ui/Toolbar";
import { Welcome } from "./ui/Welcome";

interface Tab {
  /** Stable React key for the tab; not the document id (that can change if the file changes). */
  key: string;
  path: string | null;
  name: string;
  /** SHA-256 of the loaded file; null until loaded. */
  fileId: string | null;
  /** The paper the file is a version of; owns annotations and the position. */
  workId: string | null;
  pdf: PDFDocumentProxy | null;
  status: "unloaded" | "loading" | "ready" | "error";
  error?: string;
  zoom: ZoomSpec;
  initialAnchor: Anchor | null;
  labels: string[] | null;
  /**
   * Set while asking whether this file, which replaced another at the same
   * path, is the same paper; annotations stay hidden until then.
   */
  pendingVersion?: { sample: string } | null;
  /** The paper's JabRef entry, if linked. */
  citekey: string | null;
  /** An entry this paper must not be matched to again. */
  citekeyDeclined: string | null;
}

type Dialog =
  | "palette"
  | "shortcuts"
  | "appearance"
  | "about"
  | "goto"
  | "recent"
  | "categories"
  | "entry"
  | "writeback"
  | "exportSettings"
  | "export"
  | "exportAll"
  | null;

const SAVE_POSITION_MS = 800;

/** Where a menu opened from the keyboard goes: by the selected text, else the selected highlight, else the top of the document. */
function keyboardMenuPoint(viewer: HTMLElement): { x: number; y: number } {
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed && sel.rangeCount > 0 && viewer.contains(sel.anchorNode)) {
    const rects = [...sel.getRangeAt(0).getClientRects()].filter((r) => r.width > 0);
    const last = rects[rects.length - 1];
    if (last) return { x: last.left, y: last.bottom + 4 };
  }
  const mark = viewer.querySelector(".mark.selected")?.getBoundingClientRect();
  if (mark) return { x: mark.left, y: mark.bottom + 4 };
  const box = viewer.getBoundingClientRect();
  return { x: box.left + 40, y: box.top + 40 };
}
let tabCounter = 0;
const newTabKey = () => `tab${++tabCounter}`;

const CONTEXT_MENU_LABELS: Record<ContextMenuKind, string> = { selection: "Selected text", annotation: "Annotation", page: "Page", tab: "Tab" };

/** An outline as a list, each entry with its depth. */
const flatOutline = (nodes: readonly OutlineNode[], depth = 0): OutlineEntry[] =>
  nodes.flatMap((n) => [{ title: n.title, depth, page: n.target?.page ?? null }, ...flatOutline(n.children, depth + 1)]);

/** The command context's fields about the tab that tab commands act on. */
function tabContext(tabs: readonly Tab[], key: string | null): Pick<CommandContext, "tabsLeft" | "tabsRight" | "tabHasPath"> {
  const i = tabs.findIndex((t) => t.key === key);
  if (i === -1) return { tabsLeft: 0, tabsRight: 0, tabHasPath: false };
  return { tabsLeft: i, tabsRight: tabs.length - 1 - i, tabHasPath: !!tabs[i].path };
}

/** A closed tab Reopen closed tab can bring back: its file and where it was. */
interface ClosedTab {
  path: string;
  name: string;
  index: number;
}

export function App() {
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [rightPanel, setRightPanel] = useState<RightPanel | null>(null);
  const panels = usePanelWidths();
  const [findOpen, setFindOpen] = useState(false);
  const [findFocusToken, setFindFocusToken] = useState(0);
  const [recent, setRecent] = useState<DocumentInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sessionLoaded, setSessionLoaded] = useState(false);
  // What each tab's viewer last reported. Kept in a ref so scrolling doesn't
  // re-render the app; `status` mirrors the active tab's page/zoom for display.
  const views = useRef(new Map<string, ViewState>());
  const [status, setStatus] = useState<{ page: number; zoom: number } | null>(null);
  const viewerRef = useRef<ViewerHandle>(null);

  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const activeTab = tabs.find((t) => t.key === activeKey) ?? null;
  const activePdf = activeTab?.status === "ready" ? activeTab.pdf : null;

  const ctxRef = useRef<CommandContext>(IDLE_CONTEXT);
  /**
   * The tab whose right-click menu is open (while its entries are chosen) or
   * running a command: tab commands act on it, not on the active tab.
   */
  const tabMenuTarget = useRef<string | null>(null);
  const registry = useMemo(
    () =>
      new CommandRegistry(() => {
        const key = tabMenuTarget.current;
        return key === null ? ctxRef.current : { ...ctxRef.current, ...tabContext(tabsRef.current, key) };
      }),
    [],
  );

  const updateTab = useCallback((key: string, patch: Partial<Tab>) => {
    setTabs((prev) => prev.map((t) => (t.key === key ? { ...t, ...patch } : t)));
  }, []);

  const reportError = useCallback((what: string, err: unknown) => {
    console.error(what, err);
    setError(`${what}: ${err instanceof Error ? err.message : String(err)}`);
  }, []);

  // ---- Obsidian vault: math settings for notes ---------------------------------

  const [vault, setVault] = useState<string | null>(null);
  useEffect(() => {
    savedVault()
      .then(setVault)
      .catch((e) => console.error("Could not load the vault setting", e));
  }, []);
  const reportMath = useCallback((message: string) => setError(message), []);
  useVaultMath(vault, reportMath);
  const { settings: vaultSettings, bibliography } = useVault(vault, reportMath);

  /** A short confirmation ("Copied…") shown for a few seconds. */
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  const refreshRecent = useCallback(() => {
    recentDocuments().then(setRecent).catch((e) => console.error("Could not load recent documents", e));
  }, []);
  useEffect(refreshRecent, [refreshRecent]);

  // ---- Opening and loading documents -------------------------------------

  /**
   * Records the start of the file's text; if the file joined a paper as a
   * new version, first checks it's really the same paper. Returns what to
   * ask the user when it doesn't look like it.
   */
  const checkVersion = useCallback(async (pdf: PDFDocumentProxy, info: DocumentInfo) => {
    const sample = await textSample(pdf).catch(() => "");
    const previous = info.previousVersion;
    const differs = !!previous?.textSample && !looksLikeSamePaper(previous.textSample, sample);
    if (!differs) void setTextSample(info.fileId, sample).catch((e) => console.error("Could not save the text sample", e));
    return differs ? { sample } : null;
  }, []);

  /** Turns freshly read bytes into a ready tab state. */
  const prepare = useCallback(async (opened: OpenedDocument) => {
    const pdf = await loadPdf(opened.bytes);
    const labels = await pdf.getPageLabels().catch(() => null);
    const saved = decodePosition(opened.info.lastPosition);
    return {
      pendingVersion: await checkVersion(pdf, opened.info),
      citekey: opened.info.citekey ?? null,
      citekeyDeclined: opened.info.citekeyDeclined ?? null,
      pdf,
      labels,
      fileId: opened.info.fileId,
      workId: opened.info.workId,
      path: opened.info.path,
      name: opened.info.name,
      status: "ready" as const,
      error: undefined,
      zoom: saved?.zoom ?? DEFAULT_ZOOM,
      initialAnchor: saved?.anchor ?? null,
    };
  }, [checkVersion]);

  type Ready = Awaited<ReturnType<typeof prepare>>;

  /**
   * Puts a loaded document into a tab. Loads are asynchronous, so by now the
   * tab may be gone (the document is then freed), or may hold another copy of
   * the document (the one it replaces is freed after React has moved on).
   */
  const installReady = useCallback(
    (key: string, ready: Ready): boolean => {
      const tab = tabsRef.current.find((t) => t.key === key);
      if (!tab) {
        void ready.pdf.loadingTask.destroy();
        return false;
      }
      const replaced = tab.pdf && tab.pdf !== ready.pdf ? tab.pdf : null;
      updateTab(key, ready);
      if (replaced) setTimeout(() => void replaced.loadingTask.destroy(), 0);
      return true;
    },
    [updateTab],
  );

  const showDocument = useCallback(
    /** `at`: where a new tab goes (a reopened tab, back where it was); else last. */
    async (opened: OpenedDocument, at?: number) => {
      const { fileId: id, path } = opened.info;
      const sameContents = tabsRef.current.find((t) => t.fileId === id);
      if (sameContents?.status === "ready") {
        setActiveKey(sameContents.key);
        return;
      }
      // Same file whose contents changed (a new version saved over it), or a
      // restored tab not loaded yet: load into that tab rather than open a second.
      const target = sameContents ?? tabsRef.current.find((t) => t.path && t.path === path);
      const ready = await prepare(opened);
      if (target && installReady(target.key, ready)) {
        setActiveKey(target.key);
      } else {
        // Opened twice in quick succession: keep the first.
        const duplicate = tabsRef.current.find((t) => t.fileId === id && t.status === "ready");
        if (duplicate) {
          void ready.pdf.loadingTask.destroy();
          setActiveKey(duplicate.key);
          return;
        }
        const key = newTabKey();
        const tab: Tab = { key, ...ready };
        const insert = (list: Tab[]) => {
          const i = at === undefined ? list.length : Math.min(at, list.length);
          return [...list.slice(0, i), tab, ...list.slice(i)];
        };
        tabsRef.current = insert(tabsRef.current);
        setTabs(insert);
        setActiveKey(key);
      }
      setError(null);
      refreshRecent();
    },
    [prepare, installReady, refreshRecent],
  );

  const openFile = useCallback(async () => {
    try {
      const opened = await pickAndOpenPdf();
      if (opened) await showDocument(opened);
    } catch (err) {
      reportError("Could not open the PDF", err);
    }
  }, [showDocument, reportError]);

  // Development in a plain browser: ?pdf=<url> opens a PDF from the dev server.
  useEffect(() => {
    if (isTauri()) return;
    const url = new URLSearchParams(window.location.search).get("pdf");
    if (url) openPdfFromUrl(url).then(showDocument, (err) => reportError(`Could not open ${url}`, err));
  }, [showDocument, reportError]);

  const openRecent = useCallback(
    async (doc: DocumentInfo) => {
      if (!doc.path) return;
      try {
        await showDocument(await openPdfAtPath(doc.path));
      } catch (err) {
        reportError(`Could not open ${doc.name}`, err);
      }
    },
    [showDocument, reportError],
  );

  // Tabs restored from the last session load only when first shown.
  useEffect(() => {
    if (!activeTab || activeTab.status !== "unloaded" || !activeTab.path) return;
    const { key, path, name } = activeTab;
    updateTab(key, { status: "loading" });
    openPdfAtPath(path)
      .then(prepare)
      .then((ready) => {
        if (installReady(key, ready)) refreshRecent();
      })
      .catch((err) => updateTab(key, { status: "error", error: `Could not open ${name}: ${err?.message ?? err}` }));
  }, [activeTab, prepare, updateTab, installReady, refreshRecent]);

  // ---- Positions and session ---------------------------------------------

  const saveTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  /** Note drafts in open popovers, saved before the window closes. */
  const draftFlushers = useRef(new Set<() => Promise<void> | void>());
  const registerFlush = useCallback((flush: () => Promise<void> | void) => {
    draftFlushers.current.add(flush);
    return () => void draftFlushers.current.delete(flush);
  }, []);
  const annotationsSettled = useRef<() => Promise<void>>(async () => {});
  const persistPosition = useCallback(async (tab: Tab) => {
    const view = views.current.get(tab.key);
    if (!tab.workId || !view) return;
    await savePosition(tab.workId, encodePosition({ anchor: view.anchor, zoom: tab.zoom })).catch((e) =>
      console.error("Could not save the reading position", e),
    );
  }, []);

  // Saves are delayed while scrolling; write any pending ones before the
  // window closes (Ctrl+Q, File > Quit or the close button) or an update
  // restarts the app.
  const saveEverything = useCallback(async () => {
    // Unsaved note drafts first, then everything queued for the library.
    await Promise.all([...draftFlushers.current].map((flush) => flush()));
    await annotationsSettled.current();
    await asker.flush();
    const pending = [...saveTimers.current.keys()];
    saveTimers.current.forEach((timer) => clearTimeout(timer));
    saveTimers.current.clear();
    await Promise.all(
      pending.map((key) => {
        const tab = tabsRef.current.find((t) => t.key === key);
        return tab ? persistPosition(tab) : undefined;
      }),
    );
    // (A vault that doesn't answer mustn't keep the window open.)
    await Promise.race([flushLibrarySync(), new Promise((resolve) => setTimeout(resolve, 3000))]);
  }, [persistPosition]);
  useEffect(() => {
    let unsubscribe: (() => void) | null = null;
    let disposed = false;
    onWindowClose(saveEverything)
      .then((u) => (disposed ? u() : (unsubscribe = u)))
      .catch((e) => console.error("Could not watch for the window closing", e));
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, [saveEverything]);

  const onViewChange = useCallback(
    (key: string, view: ViewState) => {
      views.current.set(key, view);
      setStatus((prev) => (prev?.page === view.page && prev.zoom === view.zoom ? prev : { page: view.page, zoom: view.zoom }));
      clearTimeout(saveTimers.current.get(key));
      saveTimers.current.set(
        key,
        setTimeout(() => {
          saveTimers.current.delete(key);
          const tab = tabsRef.current.find((t) => t.key === key);
          if (tab) void persistPosition(tab);
        }, SAVE_POSITION_MS),
      );
    },
    [persistPosition],
  );

  useEffect(() => {
    let cancelled = false;
    getState("session")
      .then(async (json) => {
        if (cancelled) return;
        const session = decodeSession(json);
        if (json && !session) {
          // Unreadable (e.g. written by a newer version): keep a copy rather than
          // silently replacing it with an empty session.
          console.warn("Saved session could not be read; keeping a backup", json);
          await setState("session.unreadable", json);
        }
        if (session && session.tabs.length) {
          const restored: Tab[] = session.tabs.map((t) => ({
            key: newTabKey(),
            path: t.path,
            name: t.name,
            fileId: null,
            workId: null,
            pdf: null,
            status: "unloaded",
            zoom: DEFAULT_ZOOM,
            initialAnchor: null,
            labels: null,
            citekey: null,
            citekeyDeclined: null,
          }));
          // Keep anything the user opened while the session was loading.
          const openPaths = new Set(tabsRef.current.map((t) => t.path));
          const added = restored.filter((t) => !openPaths.has(t.path));
          setTabs((prev) => [...added, ...prev]);
          setActiveKey((current) => current ?? restored[session.active]?.key ?? null);
        }
        if (session) {
          setOutlineOpen(session.outlineOpen);
          setRightPanel(session.rightPanel);
        }
      })
      .catch((e) => console.error("Could not restore the session", e))
      .finally(() => {
        if (!cancelled) setSessionLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!sessionLoaded) return;
    // Tabs that failed to open stay in the session: the file may be on a
    // drive or synced folder that is only temporarily unavailable.
    const saved = tabs.filter((t) => t.path);
    const json = encodeSession({
      tabs: saved.map((t) => ({ path: t.path!, name: t.name })),
      active: Math.max(0, saved.findIndex((t) => t.key === activeKey)),
      outlineOpen,
      rightPanel,
    });
    setState("session", json).catch((e) => console.error("Could not save the session", e));
  }, [tabs, activeKey, outlineOpen, rightPanel, sessionLoaded]);

  /** Tabs closed this session, the last closed last (only those with a file on disk). */
  const closedTabs = useRef<ClosedTab[]>([]);
  const [closedTabCount, setClosedTabCount] = useState(0);
  /** The focused tab was closed: focus the selected tab once the tab bar has changed. */
  const refocusTab = useRef(false);
  useEffect(() => {
    if (!refocusTab.current) return;
    refocusTab.current = false;
    document.querySelector<HTMLElement>('.tabbar [role="tab"][aria-selected="true"]')?.focus();
  }, [tabs, activeKey]);

  const closeTabs = useCallback(
    (keys: readonly string[]) => {
      const list = tabsRef.current;
      const closing = new Set(keys);
      const remaining = list.filter((t) => !closing.has(t.key));
      if (remaining.length === list.length) return;
      // Rightmost first, so reopening (last first) brings back the leftmost
      // first and each index is right when its tab comes back.
      const reopenable: ClosedTab[] = [];
      list.forEach((tab, index) => {
        if (!closing.has(tab.key)) return;
        clearTimeout(saveTimers.current.get(tab.key));
        saveTimers.current.delete(tab.key);
        void persistPosition(tab);
        views.current.delete(tab.key);
        void tab.pdf?.loadingTask.destroy();
        if (tab.path) reopenable.unshift({ path: tab.path, name: tab.name, index });
      });
      // A focused tab is going: focus goes to the tab that takes over, not nowhere.
      const focusedKey = (document.activeElement?.closest<HTMLElement>("[data-tab-key]"))?.dataset.tabKey;
      if (focusedKey && closing.has(focusedKey)) refocusTab.current = true;
      closedTabs.current = [...closedTabs.current, ...reopenable].slice(-30);
      setClosedTabCount(closedTabs.current.length);
      // Another close in the same tick must see these gone.
      tabsRef.current = remaining;
      setTabs(remaining);
      // The active tab closed: the first tab left after it, else the last.
      setActiveKey((current) => {
        if (current === null || !closing.has(current)) return current;
        const at = list.findIndex((t) => t.key === current);
        return (list.slice(at).find((t) => !closing.has(t.key)) ?? remaining[remaining.length - 1])?.key ?? null;
      });
    },
    [persistPosition],
  );
  const closeTab = useCallback((key: string) => closeTabs([key]), [closeTabs]);

  const asker = useAsker();
  /** Questions typed and not asked yet, by paper. */
  const askDrafts = useRef(new Map<string, string>());

  // ---- Bibliography entries ------------------------------------------------------

  /** Updates a tab after its file was linked to an entry (and maybe joined another paper). */
  const applyLink = useCallback(
    async (key: string, info: DocumentInfo) => {
      const tab = tabsRef.current.find((t) => t.key === key);
      if (!tab || tab.fileId !== info.fileId) return;
      if (tab.workId && tab.workId !== info.workId) {
        const draft = askDrafts.current.get(tab.workId);
        if (draft) askDrafts.current.set(info.workId, draft);
        askDrafts.current.delete(tab.workId);
        asker.move(tab.workId, info.workId);
        const from = tab.workId;
        setAskAbout((about) => (about?.work === from ? { ...about, work: info.workId } : about));
      }
      // Switch to the paper the file now belongs to at once, so nothing made
      // meanwhile lands on a work it has left.
      updateTab(key, {
        workId: info.workId,
        citekey: info.citekey ?? null,
        citekeyDeclined: info.citekeyDeclined ?? null,
      });
      refreshRecent();
      // Joined another paper's work: check it's the same paper, as for a new version.
      if (info.previousVersion && tab.pdf) {
        const pendingVersion = await checkVersion(tab.pdf, info);
        if (pendingVersion && tabsRef.current.find((t) => t.key === key)?.fileId === info.fileId) updateTab(key, { pendingVersion });
      }
    },
    [checkVersion, updateTab, refreshRecent, asker],
  );

  const linkTab = useCallback(
    (tab: Tab, citekey: string): Promise<void> => {
      if (!tab.fileId || !tab.workId) return Promise.resolve();
      // In a plain browser nothing is stored: just show the entry.
      const linked = isTauri()
        ? linkCitekey(tab.fileId, citekey)
        : Promise.resolve<DocumentInfo>({ fileId: tab.fileId, workId: tab.workId, path: tab.path, name: tab.name, size: 0, lastOpened: 0, citekey });
      return linked.then((info) => applyLink(tab.key, info));
    },
    [applyLink],
  );

  // Papers not yet linked (or linked to an entry since removed) are matched
  // to the bibliography by JabRef's file field, then by file name. Each
  // file/entry pair is tried once per session.
  const linkAttempts = useRef(new Set<string>());
  useEffect(() => {
    if (!bibliography) return;
    for (const tab of tabs) {
      if (tab.status !== "ready" || !tab.fileId || tab.pendingVersion) continue;
      if (tab.citekey && bibliography.get(tab.citekey)) continue;
      const match = bibliography.match(tab.path ?? tab.name);
      if (!match || match.citekey === tab.citekey || match.citekey === tab.citekeyDeclined) continue;
      const attempt = `${tab.fileId}:${match.citekey}`;
      if (linkAttempts.current.has(attempt)) continue;
      linkAttempts.current.add(attempt);
      linkTab(tab, match.citekey).catch((e) => console.warn(`Could not link ${tab.name} to ${match.citekey}`, e));
    }
  }, [tabs, bibliography, linkTab]);

  // ---- Outline, search, status --------------------------------------------

  const [outline, setOutline] = useState<OutlineNode[] | null>(null);
  useEffect(() => {
    setOutline(null);
    if (!activePdf) return;
    let cancelled = false;
    loadOutline(activePdf)
      .then((o) => !cancelled && setOutline(o))
      .catch(() => !cancelled && setOutline([]));
    return () => {
      cancelled = true;
    };
  }, [activePdf]);

  const currentPage = status?.page ?? 0;
  const search = useDocumentSearch(findOpen ? activePdf : null, currentPage);
  const activeMatch = search.activeMatch;
  useEffect(() => {
    if (activeMatch) void viewerRef.current?.revealRect(activeMatch.page, activeMatch.rects[0]);
  }, [activeMatch]);

  useEffect(() => {
    setStatus(activeKey ? (views.current.get(activeKey) ?? null) : null);
  }, [activeKey]);

  // ---- Annotations -------------------------------------------------------------

  const [categories, setCategories] = useState<Category[]>([]);
  const [lastCategory, setLastCategory] = useState<string | null>(null);
  useEffect(() => {
    const load = () =>
      listCategories()
        .then(setCategories)
        .catch((e) => reportError("Could not load the categories", e));
    void load();
    return onLibraryChange((change) => change.kind === "categories" && void load());
  }, [reportError]);
  // The annotations of papers in the vault are shared with the Obsidian plugin.
  const openWorks = useMemo(
    () => [...new Set(tabs.flatMap((t) => (t.status === "ready" && t.workId && !t.pendingVersion ? [t.workId] : [])))],
    [tabs],
  );
  useVaultSync(vault, openWorks, reportMath);
  const liveCategories = useMemo(() => categories.filter((c) => !c.deleted), [categories]);
  const currentCategory =
    liveCategories.find((c) => c.id === lastCategory)?.id ?? liveCategories[0]?.id ?? null;

  const activeWork = activeTab?.workId ?? null;
  const activeFile = activeTab?.fileId ?? null;
  const versionPending = !!activeTab?.pendingVersion;
  const openDoc = useMemo(
    () =>
      activePdf && activeWork && activeFile && !versionPending
        ? { workId: activeWork, fileId: activeFile, pdf: activePdf }
        : null,
    [activePdf, activeWork, activeFile, versionPending],
  );
  const notes = useAnnotations(openDoc, reportError);
  annotationsSettled.current = notes.settled;
  const activePath = activeTab?.path ?? null;
  const importDoc = useMemo(() => (openDoc ? { ...openDoc, path: activePath } : null), [openDoc, activePath]);
  // Annotations other programs saved in the PDF become Tourmaline's.
  const hiddenPdfAnnotations = usePdfImport(importDoc, notes.loaded, liveCategories, notes.importFound, reportError);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [captureMode, setCaptureMode] = useState(false);
  const [selectionEnd, setSelectionEnd] = useState<SelectionEnd | null>(null);
  /** Annotation whose note field should take focus when its popover shows. */
  const [noteFocusFor, setNoteFocusFor] = useState<string | null>(null);
  const clearNoteFocus = useCallback(() => setNoteFocusFor(null), []);
  const selected = notes.annotations.find((a) => a.id === selectedId) ?? null;
  /**
   * Several annotations selected in the sidebar (Ctrl/Shift), kept while the
   * active one is still `active`: selecting any other way selects just one.
   */
  const [chosen, setChosen] = useState<{ ids: ReadonlySet<string>; active: string } | null>(null);
  const selection = useMemo<ReadonlySet<string>>(() => {
    if (chosen && chosen.active === selectedId) {
      const live = new Set(notes.annotations.map((a) => a.id));
      return new Set([...chosen.ids].filter((id) => live.has(id)));
    }
    return new Set(selectedId ? [selectedId] : []);
  }, [chosen, selectedId, notes.annotations]);

  // Nothing carries over between tabs.
  useEffect(() => {
    setSelectedId(null);
    setCaptureMode(false);
    setSelectionEnd(null);
  }, [activeKey]);
  // A deleted (or undone) annotation can't stay selected.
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
  const selectAnnotation = useCallback((a: Annotation | null) => {
    setSelectedId(a?.id ?? null);
    const first = a?.placement?.status !== "orphan" ? a?.placement?.geometry.rects[0] : undefined;
    if (first) {
      const [page, ...rect] = first;
      void viewerRef.current?.revealRect(page, rect as PdfRect);
    }
  }, []);

  const highlightSelection = useCallback(
    async (categoryId: string | null, withNote = false) => {
      const capture = viewerRef.current?.captureSelection();
      if (!capture) return;
      viewerRef.current?.clearSelection();
      setSelectionEnd(null);
      if (categoryId) setLastCategory(categoryId);
      const created = await notes.highlight(capture, categoryId);
      if (created && withNote) {
        setSelectedId(created.id);
        setNoteFocusFor(created.id);
      }
    },
    [notes],
  );

  const onCapture = useCallback(
    async (page: number, rect: PdfRect) => {
      setCaptureMode(false);
      const created = await notes.captureArea(page, rect, currentCategory);
      if (created) setSelectedId(created.id);
    },
    [notes, currentCategory],
  );

  const renderPopover = (a: Annotation, style?: React.CSSProperties) => (
    <AnnotationPopover
      key={a.id}
      annotation={a}
      categories={categories}
      style={style}
      focusNote={noteFocusFor === a.id}
      onNoteFocused={clearNoteFocus}
      onCategory={(categoryId) => {
        setLastCategory(categoryId);
        void notes.edit(a, { categoryId });
      }}
      onNote={(note) => notes.edit(a, { note })}
      registerFlush={registerFlush}
      onDelete={() => registry.execute("annot.delete", "other")}
      onClose={() => {
        setSelectedId(null);
        viewerRef.current?.focus();
      }}
    />
  );

  /** Popovers drawn over a page: the selection toolbar and the selected annotation. */
  const askShortcut = registry.get("ask.ask")?.shortcut;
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
          onAsk={() => registry.execute("ask.ask", "other")}
          askHint={askShortcut && formatShortcut(askShortcut)}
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

  // ---- Links and the vault -------------------------------------------------------

  /** A highlight or page to show once a tourmaline:// link's paper is open. */
  const [pendingReveal, setPendingReveal] = useState<{ workId: string; blockId: string | null; page: number | null } | null>(
    null,
  );

  const openReaderLink = useCallback(
    async (url: string) => {
      try {
        const link = parseReaderLink(url);
        if (!link) throw new Error(`${url} isn't a link Tourmaline understands`);
        const doc = await locateWork(link.workId, link.blockId);
        if (!doc?.path) throw new Error("its paper isn't in the library, or its file has moved");
        await showDocument(await openPdfAtPath(doc.path));
        setPendingReveal({ workId: doc.workId, blockId: link.blockId, page: link.page });
      } catch (e) {
        reportError("Could not open the link", e);
      }
    },
    [showDocument, reportError],
  );

  useEffect(() => {
    let unsubscribe: (() => void) | null = null;
    let disposed = false;
    onReaderLinks((url) => void openReaderLink(url))
      .then((u) => (disposed ? u() : (unsubscribe = u)))
      .catch((e) => console.error("Could not listen for tourmaline:// links", e));
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, [openReaderLink]);

  // PDFs opened from Explorer ("Open with Tourmaline"), once the last
  // session's tabs are back so they don't replace them.
  useEffect(() => {
    if (!sessionLoaded) return;
    let unsubscribe: (() => void) | null = null;
    let disposed = false;
    onOpenFiles((paths) => {
      for (const path of paths) {
        openPdfAtPath(path)
          .then(showDocument)
          .catch((err) => reportError(`Could not open ${path}`, err));
      }
    })
      .then((u) => (disposed ? u() : (unsubscribe = u)))
      .catch((e) => console.error("Could not listen for files to open", e));
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, [sessionLoaded, showDocument, reportError]);

  // Once the linked paper is showing with its annotations, go to the target.
  useEffect(() => {
    const target = pendingReveal;
    if (!target || activeTab?.workId !== target.workId || !activePdf || !notes.loaded) return;
    setPendingReveal(null);
    const a = target.blockId ? notes.annotations.find((x) => x.blockId === target.blockId) : undefined;
    if (a) {
      selectAnnotation(a);
      // Orphans aren't on a page: show them in the sidebar.
      if (!a.placement || a.placement.status === "orphan") setRightPanel("annotations");
    } else if (target.page) {
      viewerRef.current?.goToPage(target.page - 1);
    } else if (target.blockId) {
      setError(`The highlight ${target.blockId} is no longer in ${activeTab.name}; it may have been deleted.`);
    }
  }, [pendingReveal, activeTab, activePdf, notes.loaded, notes.annotations, selectAnnotation]);

  // ---- Ask: questions about the open paper --------------------------------------

  const assistant = useAsk(asker, activeWork, rightPanel === "ask" && !!activePdf);
  const askWantsFocus = useRef(false);
  const [, setAskFocusTick] = useState(0);
  /** The panel, or its question box, takes focus with the next render (which this makes sure of). */
  const focusAsk = useCallback(() => {
    askWantsFocus.current = true;
    setAskFocusTick((n) => n + 1);
  }, []);
  /** What the next question is about, shown over the question box; the paper it is in. */
  const [askAbout, setAskAbout] = useState<{ work: string; passage: Passage } | null>(null);
  const aboutHere = askAbout && askAbout.work === activeWork ? askAbout.passage : null;
  const askQuestion = (question: string, about: Passage | null) => {
    if (!activePdf || !activeTab || !activeWork || !activeFile || !assistant.settings) return;
    const pdf = activePdf;
    const { name, labels, citekey } = activeTab;
    const entry = citekey ? bibliography?.get(citekey) : undefined;
    const paper: Paper = {
      version: `${activeFile}-${detectColumns ? "columns" : "plain"}`,
      title: async () => entry?.fields.title ?? (await whileOpen(pdf, pdfTitle(pdf))) ?? name,
      authors: (entry && authorString(entry)) ?? null,
      pageCount: pdf.numPages,
      pageText: async (page) => (await whileOpen(pdf, getPageLines(pdf, page, detectColumns))).lines.map((l) => l.text).join("\n"),
      picture: (page, rect, small) => pagePicture(pdf, page, rect, small),
      outline: async () => flatOutline(await whileOpen(pdf, loadOutline(pdf))),
      label: (page) => labels?.[page] ?? null,
    };
    setAskAbout(null);
    void asker.ask(activeWork, paper, status?.page ?? 0, question, { ...assistant.settings, vault }, about);
  };
  /** The selected text, else focus mode's step, as something to ask about. */
  const passageNow = async (): Promise<Passage | null> => {
    const pdf = activePdf;
    // (At once: what is selected goes when focus moves.)
    const capture = selectionEnd ? viewerRef.current?.captureSelection() : null;
    if (!pdf) return null;
    if (capture) return textPassage(pdf, capture);
    return focus.active && focus.step ? stepPassage(pdf, focus.step) : null;
  };
  /** The open paper's text, to look quotations up in; read once a document. */
  const paperTexts = useRef(new WeakMap<PDFDocumentProxy, Promise<PaperText>>());
  const paperText = useCallback(async (): Promise<PaperText | null> => {
    if (!activePdf) return null;
    let reading = paperTexts.current.get(activePdf);
    if (!reading) {
      const read = async () => {
        const pages: PageText[] = [];
        for (let i = 0; i < activePdf.numPages; i++) pages.push((await getPageText(activePdf, i)).text);
        return new PaperText(pages);
      };
      reading = whileOpen(activePdf, read());
      reading.catch(() => paperTexts.current.delete(activePdf));
      paperTexts.current.set(activePdf, reading);
    }
    return reading;
  }, [activePdf]);
  /** From a link in an answer to the paper: a page, or a quotation, which is selected there. */
  const followAnswer = useCallback(async (page: number, quote: QuotePlace | null) => {
    latest.current.rememberPlace();
    if (!quote || !(await viewerRef.current?.selectText(quote.page, quote.start, quote.end))) viewerRef.current?.goToPage(page);
    viewerRef.current?.focus();
  }, []);
  /** An answer to be kept elsewhere, with the page numbers a reader would cite. */
  const answerText = (m: Message) =>
    withPrintedPages(m.answer.trim(), activePdf?.numPages ?? 0, (p) => activeTab?.labels?.[p] ?? String(p + 1));
  const copyAnswer = async (m: Message) => {
    try {
      await copyText(answerText(m));
      setNotice("Copied the answer");
    } catch (e) {
      reportError("Could not copy the answer", e);
    }
  };
  /** Whether an answer can go on a highlight: its question was about a passage of the file that is open. */
  const isOpenVersion = (m: Message) => !!activeFile && m.version.startsWith(activeFile);
  const canSaveAnswer = (m: Message) => !!m.answer.trim() && isOpenVersion(m) && !!m.about && !!passageStep(m.about);
  const saveAnswer = async (m: Message) => {
    const step = m.about && passageStep(m.about);
    const pdf = activePdf;
    if (!step || !pdf || !canSaveAnswer(m)) return;
    try {
      const now = () => (latest.current.activeTab?.pdf === pdf ? latest.current.notes : null);
      const { annotation } = await markFocusStep(step, pdf, now, { categoryId: latest.current.currentCategory, withNote: true });
      if (!annotation) return;
      const text = `**Claude:** ${answerText(m)}`;
      const note = annotation.note.trim() ? `${annotation.note.trimEnd()}\n\n${text}` : text;
      await latest.current.notes.edit(annotation, { note });
      setSelectedId(annotation.id);
      setNotice("Saved as a note on the highlight");
    } catch (e) {
      reportError("Could not save the answer", e);
    }
  };
  /**
   * Q, or one of the questions that need no typing (`ready`): about what is
   * selected, focus mode's step or, while it shows in the panel, the passage
   * chosen before. `shown`: from the panel, so about what it shows.
   */
  const askCommand = async (ready: ReadyQuestion | null, shown = false) => {
    const work = activeWork;
    if (!work) return;
    try {
      const about = ready === "summarise" ? null : shown ? aboutHere : ((await passageNow()) ?? (rightPanel === "ask" ? aboutHere : null));
      if (latest.current.activeTab?.workId !== work) return;
      const question = ready && readyQuestion(ready, about);
      focusAsk();
      setRightPanel("ask");
      // Not turned on yet: the question waits in the box.
      if (question && latest.current.assistant.settings?.on) latest.current.askQuestion(question, about);
      else {
        if (question) askDrafts.current.set(work, question);
        setAskAbout(about && { work, passage: about });
      }
    } catch (e) {
      reportError("Could not read the selection", e);
    }
  };

  const pageLabelOf = (tab: Tab | null, a: Annotation) => {
    const page = a.placement && a.placement.status !== "orphan" ? a.placement.page : null;
    return page === null ? "?" : (tab?.labels?.[page] ?? String(page + 1));
  };

  const copyAnnotation = async (as: "markdown" | "link") => {
    const { selected: a, activeTab: tab } = latest.current;
    if (!a) return;
    try {
      if (as === "link") {
        await copyText(readerLink(a.workId, { blockId: a.blockId }));
        setNotice("Copied a link to the annotation");
        return;
      }
      const entry = tab?.citekey ? bibliography?.get(tab.citekey) : undefined;
      const markdown = renderHighlight(highlightTemplateFor(exportSettings, a.categoryId), {
        annotation: a,
        category: categories.find((c) => c.id === a.categoryId),
        pageLabel: pageLabelOf(tab, a),
        entry: entry ? citationVariables(entry) : undefined,
        fileName: tab?.name,
      });
      await copyText(markdown);
      setNotice("Copied as Markdown: paste it into a note");
    } catch (e) {
      reportError("Could not copy the annotation", e);
    }
  };

  const openLiteratureNote = async () => {
    const tab = latest.current.activeTab;
    if (!tab?.citekey || !vaultSettings) return;
    try {
      const entry = bibliography?.get(tab.citekey);
      const path = literatureNotePath(vaultSettings.citations, entry ? citationVariables(entry) : { citekey: tab.citekey });
      if (!vault || !(await vaultFileExists(vault, path))) {
        setNotice(`There is no literature note at ${path} yet.`);
        return;
      }
      await openInObsidian(obsidianUrl(vaultSettings.name, path));
    } catch (e) {
      reportError("Could not open the literature note", e);
    }
  };

  // ---- Saving annotations into the PDF ----------------------------------------

  /** Whether the user said not to ask before writing into PDFs. */
  const [writeBackConfirmed, setWriteBackConfirmed] = useState(false);
  useEffect(() => {
    getState("writeback.confirmed")
      .then((v) => setWriteBackConfirmed(v === "yes"))
      .catch(() => {});
  }, []);

  /** Set while a save runs: a second Ctrl+S waits for nothing and does nothing. */
  const saving = useRef(false);
  const saveIntoPdf = async () => {
    const tab = latest.current.activeTab;
    if (!tab?.path || !tab.fileId || !tab.workId || tab.pendingVersion || saving.current) return;
    saving.current = true;
    try {
      // Notes still being typed, and every queued change, go in too.
      await Promise.all([...draftFlushers.current].map((flush) => flush()));
      await latest.current.notes.settled();
      // The annotations shown are the active tab's: stop if that changed meanwhile.
      const now = latest.current;
      if (now.activeTab?.key !== tab.key || now.activeTab.fileId !== tab.fileId || !now.notes.loaded) {
        setNotice("Nothing was saved: the tab changed. Save again when it has loaded.");
        return;
      }
      const list = annotationsToWrite(
        now.notes.current().filter((a) => a.workId === tab.workId),
        categories,
      );
      const info = await saveAnnotationsToPdf(tab.path, tab.fileId, tab.workId, list);
      if (!info) {
        setNotice(`${tab.name} already has all its annotations.`);
        return;
      }
      // Show the file as it now is (same pages; the annotations are now in it).
      const ready = await prepare(await openPdfAtPath(tab.path));
      installReady(tab.key, ready);
      refreshRecent();
      setNotice(`Saved the annotations into ${tab.name}`);
    } catch (e) {
      reportError("Could not save the annotations into the PDF", e);
    } finally {
      saving.current = false;
    }
  };

  // ---- Exporting to the vault ----------------------------------------------------

  const { settings: exportSettings, problem: exportSettingsProblem, save: saveExportSettings } = useExportSettings(vault, reportMath);

  // Where the open paper exports (phase 13): the file chosen for it
  // (Export › Export to a file…), else its literature note.
  const exportFile = useExportFile(activeWork);
  const exportFilePath = exportFile.path;
  const exportEntry = activeTab?.citekey ? bibliography?.get(activeTab.citekey) : undefined;
  const activeCitekey = activeTab?.citekey ?? null;
  const activePlace = useMemo(() => {
    // Until the chosen file is known, nowhere (not the literature note by mistake).
    if (!activeWork || exportFilePath === undefined) return null;
    // A citekey whose entry isn't (yet) in the bibliography still names its note.
    const entry = exportEntry ? citationVariables(exportEntry) : activeCitekey ? { citekey: activeCitekey } : null;
    return exportPlace(exportFilePath, vault, vaultSettings?.citations ?? null, exportSettings, entry);
  }, [activeWork, exportFilePath, vault, vaultSettings, exportSettings, exportEntry, activeCitekey]);

  // `[[` in notes: the vault's notes, and the note the text will end up in
  // (for relative links), written as the vault's "New link format" asks.
  useVaultIndex(vault);
  const linkFrom = activePlace?.kind === "vault" ? activePlace.path : null;
  useEffect(() => {
    setWikilinkContext({ vaultName: vaultSettings?.name ?? null, format: vaultSettings?.newLinkFormat ?? "shortest", from: linkFrom });
  }, [vaultSettings, linkFrom]);

  /** A question asked during an export, answered through `resolve`. */
  const [question, setQuestion] = useState<{ id: number; q: ExportQuestion; resolve: (yes: boolean) => void } | null>(null);
  const questions = useRef(0);
  const ask = useCallback(
    (q: ExportQuestion) =>
      new Promise<boolean>((resolve) =>
        setQuestion({
          id: ++questions.current,
          q,
          resolve: (yes) => {
            setQuestion(null);
            resolve(yes);
          },
        }),
      ),
    [],
  );

  /** What a paper's section is made of: its annotations, entry, page labels and outline (for grouping by section). */
  const sectionInput = (tab: Tab, annotations: readonly Annotation[], outline: readonly OutlineNode[] | null): SectionInput => {
    const entry = tab.citekey ? bibliography?.get(tab.citekey) : undefined;
    return {
      annotations,
      categories,
      pageLabel: (page) => tab.labels?.[page] ?? String(page + 1),
      entry: entry ? citationVariables(entry) : { citekey: tab.citekey ?? "" },
      fileName: tab.name,
      outline,
    };
  };

  // What was last exported, block by block: new and changed annotations in
  // the sidebar, and the count of changes not exported in the toolbar.
  const exportTarget = useMemo(
    () => (activeWork && activePlace ? { workId: activeWork, path: activePlace.path } : null),
    [activeWork, activePlace],
  );
  const [exportsDone, setExportsDone] = useState(0);
  const statusInput = useMemo(
    () =>
      activeTab && activeTab.workId === activeWork && notes.loaded
        ? { ...sectionInput(activeTab, notes.annotations, null), plainImages: activePlace?.kind === "file" }
        : null,
    // sectionInput reads the tab, categories and bibliography.
    [activeTab, activeWork, notes.loaded, notes.annotations, categories, bibliography, activePlace],
  );
  const unexported = useExportStatus(exportTarget, statusInput, exportSettings, exportsDone);
  // Exports done in Obsidian meanwhile, and ones of this app it doesn't know of yet.
  useEffect(() => {
    const onFocus = () => setExportsDone((n) => n + 1);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);
  useEffect(() => {
    if (!vault || !activeWork || !activePlace || !statusInput) return;
    const blocks = new Set(statusInput.annotations.map((a) => a.blockId));
    shareExport(vault, activeWork, activePlace, statusInput.entry, blocks).catch((e) => console.warn("Could not share what was exported", e));
    // Once per paper and place (its annotations loaded), not at every change of them.
  }, [vault, activeWork, activePlace, statusInput !== null]);

  const exporting = useRef(false);
  /** Whether the export settings have been read; says why not (exporting with, or saving over, others would lose the user's). */
  const exportSettingsKnown = () => {
    if (exportSettingsProblem !== null) setError(exportSettingsProblem);
    return exportSettingsProblem === null;
  };
  /** The preset the export prompt starts from, and whether it previews first (Export › Preview export). */
  const [exportStart, setExportStart] = useState<{ preset: string; preview: boolean } | null>(null);
  /** Export to Obsidian: asks which annotations this time, starting from a preset (the default unless given). */
  const requestExport = (presetId: string = defaultPreset(exportSettings).id, preview = false) => {
    const tab = latest.current.activeTab;
    if (!tab?.workId || tab.pendingVersion || !latest.current.activePlace || exporting.current || !exportSettingsKnown()) return;
    setExportStart({ preset: presetId, preview });
    setDialog("export");
  };
  /**
   * Exports the open paper's annotations with these choices; `named` is the
   * preset they are, if unchanged. `only`: Export selected (those, the rest
   * of the section left as it is); `preview`: show what will change first.
   */
  const exportToVault = async (preset: ExportPreset, named: boolean, opts: { only?: ReadonlySet<string>; preview?: boolean } = {}) => {
    const tab = latest.current.activeTab;
    const place = latest.current.activePlace;
    if (!tab?.workId || tab.pendingVersion || !place || exporting.current) return;
    exporting.current = true;
    try {
      // Notes still being typed, and every queued change, go in too.
      await Promise.all([...draftFlushers.current].map((flush) => flush()));
      await latest.current.notes.settled();
      const now = latest.current;
      if (now.activeTab?.key !== tab.key || now.activeTab.workId !== tab.workId || !now.notes.loaded) {
        setNotice("Nothing was exported: the tab changed. Export again when it has loaded.");
        return;
      }
      const readAt = Date.now();
      const annotations = now.notes.current().filter((a) => a.workId === tab.workId);
      // Grouping by section needs the outline: wait for it if it is still loading, and make sure if there seems to be none.
      let outline = now.outline;
      if (preset.groupBy === "section" && !outline?.length && now.activeTab.pdf) {
        outline = await outlineForGroups(now.activeTab.pdf);
      }
      const input = { ...sectionInput(now.activeTab, annotations, outline), plainImages: place.kind === "file" };
      const result = await runExport({
        vault,
        vaultSettings,
        settings: exportSettings,
        preset,
        place,
        title: exportTitle(input.entry, now.activeTab.pdf ? await whileOpen(now.activeTab.pdf, pdfTitle(now.activeTab.pdf)) : null, now.activeTab.name),
        only: opts.only,
        preview: opts.preview || !!opts.only,
        workId: tab.workId,
        input,
        ask,
        readAt,
      });
      if (result.status !== "cancelled") setExportsDone((n) => n + 1);
      setNotice(
        exportNotice(result, place, {
          preset,
          named: named && exportSettings.presets.length > 1,
          selected: !!opts.only,
          noOutline: !outline?.length,
        }),
      );
    } catch (e) {
      if (e instanceof NoteFormatError) setError(`Could not export to the note: ${e.message}.`);
      else if (e instanceof PdfClosedError) setNotice("Nothing was exported: the PDF was closed.");
      else reportError(place.kind === "file" ? "Could not export to the file" : "Could not export to the vault", e);
    } finally {
      exporting.current = false;
    }
  };

  /** Export all papers with changes: these papers, one after another, with these choices. */
  /** Export all is running: which paper of how many (Export › Stop exporting all papers). */
  const [exportRun, setExportRun] = useState<{ index: number; total: number } | null>(null);
  const stopRun = useRef(false);
  const exportAll = async (papers: PaperToExport[], preset: ExportPreset, named: boolean) => {
    if (exporting.current) {
      setNotice("Nothing was exported: another export is still running.");
      return;
    }
    exporting.current = true;
    stopRun.current = false;
    let done = 0;
    try {
      // Notes still being typed, and every queued change, are saved first: papers are read from the library.
      await Promise.all([...draftFlushers.current].map((flush) => flush()));
      await latest.current.notes.settled();
      const results = await exportPapers(papers, {
        vault,
        vaultSettings,
        settings: exportSettings,
        preset,
        categories,
        ask,
        onPaper: (i, p) => {
          done = i;
          setExportRun({ index: i, total: papers.length });
          setNotice(`Exporting ${i + 1} of ${papers.length}: ${p.label}…`);
        },
        stopped: () => stopRun.current,
      });
      const { notice, failures } = summarise(results, papers.length - results.length);
      setNotice(notice + (named && exportSettings.presets.length > 1 ? ` (${preset.name})` : ""));
      if (failures) setError(failures);
      done = results.length;
    } catch (e) {
      reportError(`Could not export the papers (stopped after ${done})`, e);
    } finally {
      exporting.current = false;
      setExportRun(null);
      setExportsDone((n) => n + 1);
    }
  };

  /** Export selected: the annotations selected in the sidebar (or the selected one), the rest of the section as it is. */
  const exportSelected = () => {
    const tab = latest.current.activeTab;
    const ids = latest.current.selection;
    if (!tab?.workId || tab.pendingVersion || !latest.current.activePlace || exporting.current || ids.size === 0 || !exportSettingsKnown()) return;
    void exportToVault(defaultPreset(exportSettings), false, { only: ids });
  };

  /**
   * Export › Export to a file…: asks where (a Save dialog for a new or
   * existing .md), remembers it for the paper, then exports as usual.
   */
  const exportToFile = async () => {
    const tab = latest.current.activeTab;
    if (!tab?.workId || tab.pendingVersion || exporting.current || !exportSettingsKnown()) return;
    try {
      const entry = sectionInput(tab, [], null).entry;
      const title = exportTitle(entry, tab.pdf ? await pdfTitle(tab.pdf) : null, tab.name);
      const name = `${title.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120) || "Annotations"}.md`;
      const path = await exportFile.choose(tab.workId, name, vault);
      // The prompt only if the paper is still the open one.
      if (path && latest.current.activeTab?.workId === tab.workId) promptWhenPlaced.current = path;
    } catch (e) {
      reportError("Could not choose the file to export to", e);
    }
  };
  /** A file was just chosen: the export prompt opens once the paper's place is that file. */
  const promptWhenPlaced = useRef<string | null>(null);
  useEffect(() => {
    if (!promptWhenPlaced.current || exportFilePath !== promptWhenPlaced.current || !activePlace) return;
    promptWhenPlaced.current = null;
    latest.current.requestExport();
  }, [activePlace, exportFilePath]);

  /** Export › Export to the literature note again: forgets the paper's chosen file. */
  const forgetFile = async () => {
    const work = latest.current.activeTab?.workId;
    if (!work) return;
    try {
      await exportFile.forget(work);
      setNotice(latest.current.activeTab?.citekey ? "This paper exports to its literature note again" : "This paper no longer exports to a file");
    } catch (e) {
      reportError("Could not forget the export file", e);
    }
  };

  const updates = useUpdates(saveEverything);
  const updatesRef = useRef(updates);
  updatesRef.current = updates;

  // ---- Appearance (View › Appearance) ----------------------------------------------

  const [appearance, setAppearance] = useState<Appearance>(DEFAULT_APPEARANCE);
  useEffect(() => {
    getState("appearance")
      .then((json) => setAppearance(parseAppearance(json)))
      .catch((e) => console.error("Could not load the appearance settings", e));
  }, []);
  useEffect(() => {
    applyAppearance(appearance);
    setUiScale(appearance.uiScale).catch((e) => console.error("Could not set the interface size", e));
  }, [appearance]);
  const appearanceRef = useRef(appearance);
  appearanceRef.current = appearance;
  const changeAppearance = useCallback(
    (next: Appearance) => {
      setAppearance(next);
      void setState("appearance", JSON.stringify(next)).catch((e) => reportError("Could not save the appearance settings", e));
    },
    [reportError],
  );
  const changeAppearanceRef = useRef(changeAppearance);
  changeAppearanceRef.current = changeAppearance;

  // ---- Keyboard shortcuts the user chose (Help › Keyboard shortcuts) ---------------

  const [shortcutOverrides, setShortcutOverrides] = useState<ShortcutOverrides>({});
  useEffect(() => {
    getState("shortcuts")
      .then((json) => {
        const saved = parseOverrides(json);
        setShortcutOverrides(saved);
        registry.setOverrides(saved);
      })
      .catch((e) => console.error("Could not load the keyboard shortcuts", e));
  }, [registry]);
  const changeShortcuts = useCallback(
    (next: ShortcutOverrides) => {
      setShortcutOverrides(next);
      registry.setOverrides(next);
      void setState("shortcuts", JSON.stringify(next)).catch((e) => reportError("Could not save the keyboard shortcuts", e));
    },
    [registry, reportError],
  );

  // ---- Focus mode ----------------------------------------------------------------

  const [focusSettings, setFocusSettings] = useState(DEFAULT_FOCUS_SETTINGS);
  useEffect(() => {
    getState("focus.settings")
      .then((json) => setFocusSettings(readFocusSettings(json && JSON.parse(json))))
      .catch((e) => console.error("Could not load the focus settings", e));
  }, []);
  /** Papers whose columns focus mode ignores (an odd layout read wrongly). */
  const [noColumns, setNoColumns] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (!activeWork) return;
    getState(`focus.columns:${activeWork}`)
      .then((v) =>
        setNoColumns((prev) => {
          if (prev.has(activeWork) === (v === "off")) return prev;
          const next = new Set(prev);
          if (v === "off") next.add(activeWork);
          else next.delete(activeWork);
          return next;
        }),
      )
      .catch(() => {});
  }, [activeWork]);
  const detectColumns = !(activeWork && noColumns.has(activeWork));
  const focus = useFocusMode({
    pdf: activePdf,
    viewer: viewerRef,
    page: status?.page ?? 0,
    settings: focusSettings,
    detectColumns,
    enabled: !versionPending,
    resetKey: activeKey,
    onStep: () => setSelectedId(null),
    onError: reportError,
  });

  const saveFocusSettings = (next: FocusSettings) => {
    setFocusSettings(next);
    void setState("focus.settings", JSON.stringify(next)).catch((e) => console.error("Could not save the focus settings", e));
  };

  const setColumnsFor = (on: boolean) => {
    const work = latest.current.activeTab?.workId;
    if (!work) return;
    setNoColumns((prev) => {
      const next = new Set(prev);
      if (on) next.delete(work);
      else next.add(work);
      return next;
    });
    void setState(`focus.columns:${work}`, on ? "on" : "off").catch((e) => console.error("Could not save the column setting", e));
    setNotice(columnsNotice(on));
  };

  /** A step is being marked: a repeat of the key (or a second press) waits for none and does nothing. */
  const marking = useRef(false);

  /**
   * Focus mode, nothing selected: H, a category key or N marks the current
   * step: a highlight of its text (an area capture of a figure). A step
   * already marked is given the category instead (or its note opened).
   */
  const markStep = async (options: MarkOptions) => {
    const { focus: f, activeTab: tab } = latest.current;
    const pdf = tab?.pdf;
    if (!f.markable || !f.step || !pdf || marking.current) return;
    marking.current = true;
    try {
      if (options.categoryId) setLastCategory(options.categoryId);
      const now = () => (latest.current.activeTab?.pdf === pdf ? latest.current.notes : null);
      const { annotation, already } = await markFocusStep(f.step, pdf, now, options);
      if (already) setNotice("This step is already highlighted");
      if (annotation && options.withNote) {
        setSelectedId(annotation.id);
        setNoteFocusFor(annotation.id);
      }
    } finally {
      marking.current = false;
    }
  };

  // ---- Split view ------------------------------------------------------------------

  /** The second pane: its tab (null: whichever is active), zoom, and where it opens. */
  const [split, setSplit] = useState<{ tabKey: string | null; zoom: ZoomSpec; anchor: Anchor | null } | null>(null);
  const splitRef = useRef<ViewerHandle>(null);
  /** Closes the link preview showing in the second pane; null if there is none. */
  const [closeSplitPreview, setCloseSplitPreview] = useState<(() => void) | null>(null);
  const onSplitPreview = useCallback((close: (() => void) | null) => setCloseSplitPreview(() => close), []);
  const splitZoom = useRef(1);
  const readyTabs: SplitTab[] = tabs.flatMap((t) =>
    t.status === "ready" && t.pdf && t.fileId ? [{ key: t.key, name: t.name, pdf: t.pdf, fileId: t.fileId }] : [],
  );
  // (If its tab was closed, the pane shows the active one.)
  const splitTab = split
    ? (readyTabs.find((t) => t.key === (split.tabKey ?? activeKey)) ?? readyTabs.find((t) => t.key === activeKey) ?? null)
    : null;
  const inSplitPane = () => !!(document.activeElement as HTMLElement | null)?.closest?.(".split-pane");

  const toggleSplit = () => {
    if (latest.current.split) {
      setSplit(null);
      viewerRef.current?.focus();
      return;
    }
    const key = latest.current.activeTab?.key;
    setSplit({ tabKey: null, zoom: { mode: "fit-width", zoom: 1 }, anchor: (key && views.current.get(key)?.anchor) || null });
  };

  /** Shows a place of the open paper in the second pane, opening it if need be (Ctrl+click on a link). */
  const showAside = async (page: number, y: number | null) => {
    const { split: current, activeTab: tab } = latest.current;
    if (!tab?.pdf) return;
    const sameTab = current && (current.tabKey ?? tab.key) === tab.key;
    if (sameTab && splitRef.current) return void splitRef.current.goToTarget({ page, y });
    const view = (await tab.pdf.getPage(page + 1)).view;
    const fraction = y === null ? 0 : Math.min(1, Math.max(0, (view[3] - y) / (view[3] - view[1] || 1)));
    setSplit({ tabKey: null, zoom: current?.zoom ?? { mode: "fit-width", zoom: 1 }, anchor: { page, fraction } });
  };

  // ---- Links, references and Back/Forward ----------------------------------------

  /** Places each tab was at before a jump, to go back (and forward) to. */
  const history = useRef(new Map<string, { back: Anchor[]; forward: Anchor[] }>());
  const [historyTick, setHistoryTick] = useState(0);
  const historyOf = (key: string) => {
    let h = history.current.get(key);
    if (!h) history.current.set(key, (h = { back: [], forward: [] }));
    return h;
  };
  /** Records where the reader is, before a jump. */
  const rememberPlace = useCallback(() => {
    const key = tabsRef.current.find((t) => t.key === latest.current.activeTab?.key)?.key;
    const anchor = key ? views.current.get(key)?.anchor : undefined;
    if (!key || !anchor) return;
    const h = historyOf(key);
    h.back.push(anchor);
    if (h.back.length > 100) h.back.shift();
    h.forward = [];
    setHistoryTick((n) => n + 1);
  }, []);
  const travel = (direction: "back" | "forward") => {
    const key = latest.current.activeTab?.key;
    const here = key ? views.current.get(key)?.anchor : undefined;
    if (!key || !here) return;
    const h = historyOf(key);
    const [from, to] = direction === "back" ? [h.back, h.forward] : [h.forward, h.back];
    const anchor = from.pop();
    if (!anchor) return;
    to.push(here);
    setHistoryTick((n) => n + 1);
    viewerRef.current?.goToAnchor(anchor);
  };
  const activeHistory = activeKey ? history.current.get(activeKey) : undefined;
  void historyTick;

  const references = useReferences(activePdf);
  /** The link the pointer or keyboard is on, once its destination is known. */
  const linkPreview = useLinkPreview(references.destinationOf, activeKey);
  const { preview, onSpotHover } = linkPreview;
  const followSpot = useCallback(
    async (page: number, spot: LinkSpot, aside = false) => {
      linkPreview.close();
      try {
        const destination = await references.destinationOf(spot as Spot, page);
        if (!destination) {
          setNotice("Couldn't find where that leads in this document");
          return;
        }
        if (destination.url) return await openExternal(destination.url);
        const y = destination.y === null ? null : destination.y + 12;
        if (aside) return await latest.current.showAside(destination.page, y);
        rememberPlace();
        await viewerRef.current?.goToTarget({ page: destination.page, y: destination.y === null ? null : destination.y + 12 });
      } catch (e) {
        reportError("Could not follow the link", e);
      }
    },
    [references, rememberPlace, reportError, linkPreview],
  );

  // ---- Commands --------------------------------------------------------------

  // Primitives, so the context (and the native menu) updates only when they change.
  const { tabsLeft, tabsRight, tabHasPath } = tabContext(tabs, activeKey);

  useEffect(() => {
    ctxRef.current = {
      hasDocument: activePdf !== null,
      tabCount: tabs.length,
      tabsLeft,
      tabsRight,
      tabHasPath,
      closedTabCount,
      findOpen: findOpen && activePdf !== null,
      previewOpen: preview !== null || closeSplitPreview !== null,
      modalOpen: dialog !== null || versionPending || question !== null,
      hasTextSelection: selectionEnd !== null,
      annotationSelected: selected !== null,
      annotationHasLinks: vaultSettings !== null && !!selected?.note && noteWikilinks(selected.note).some((l) => !!l.note),
      selectionSize: selection.size,
      exportingAll: exportRun !== null,
      captureMode,
      canUndo: notes.canUndo,
      canRedo: notes.canRedo,
      hasBibliography: bibliography !== null,
      hasCitekey: !!activeTab?.citekey,
      hasVault: vault !== null && vaultSettings !== null,
      canExport: !!activePlace,
      hasExportFile: !!activePlace && isChosen(activePlace),
      focusMode: focus.active,
      focusEmpty: focus.active && focus.empty,
      focusStepMarkable: focus.markable,
      canGoBack: !!activeHistory?.back.length,
      canGoForward: !!activeHistory?.forward.length,
      splitOpen: split !== null,
      askBusy: assistant.state === "busy" || assistant.state === "asking",
      askWrite: assistant.state === "asking",
      hasChat: assistant.state !== "none",
      canSaveIntoPdf: isTauri() && !!activeTab?.path && !versionPending,
    };
    registry.notifyContextChanged();
  }, [
    activePdf,
    tabs.length,
    tabsLeft,
    tabsRight,
    tabHasPath,
    closedTabCount,
    findOpen,
    preview,
    closeSplitPreview,
    dialog,
    split,
    historyTick,
    focus.active,
    focus.empty,
    focus.markable,
    question,
    vault,
    vaultSettings,
    versionPending,
    selectionEnd,
    selected,
    selection,
    exportRun,
    captureMode,
    notes.canUndo,
    notes.canRedo,
    bibliography,
    activePlace,
    activeTab?.citekey,
    activeTab?.path,
    assistant.state,
    registry,
  ]);

  // Actions read the latest state through a ref, so commands register once.
  const latest = useRef({
    rememberPlace,
    copyAnswer,
    saveAnswer,
    canSaveAnswer,
    assistant,
    askQuestion,
    askCommand,
    rightPanel,
    activeTab,
    status,
    search,
    notes,
    selected,
    currentCategory,
    highlightSelection,
    copyAnnotation,
    openLiteratureNote,
    saveIntoPdf,
    exportToVault,
    exportToFile,
    forgetFile,
    activePlace,
    requestExport,
    exportSettingsKnown,
    exportSelected,
    selection,
    outline,
    writeBackConfirmed,
    focus,
    focusSettings,
    markStep,
    saveFocusSettings,
    setColumnsFor,
    detectColumns,
    travel,
    preview,
    closeSplitPreview,
    linkPreview,
    split,
    toggleSplit,
    showAside,
    inSplitPane,
    splitZoom,
  });
  latest.current = {
    rememberPlace,
    copyAnswer,
    saveAnswer,
    canSaveAnswer,
    assistant,
    askQuestion,
    askCommand,
    rightPanel,
    activeTab,
    status,
    search,
    notes,
    selected,
    currentCategory,
    highlightSelection,
    copyAnnotation,
    openLiteratureNote,
    saveIntoPdf,
    exportToVault,
    exportToFile,
    forgetFile,
    activePlace,
    requestExport,
    exportSettingsKnown,
    exportSelected,
    selection,
    outline,
    writeBackConfirmed,
    focus,
    focusSettings,
    markStep,
    saveFocusSettings,
    setColumnsFor,
    detectColumns,
    travel,
    preview,
    closeSplitPreview,
    linkPreview,
    split,
    toggleSplit,
    showAside,
    inSplitPane,
    splitZoom,
  };

  useEffect(() => {
    const setZoom = (make: (current: number) => ZoomSpec) => {
      // The zoom keys act on the second pane while it has focus.
      if (latest.current.split && latest.current.inSplitPane()) {
        setSplit((sp) => sp && { ...sp, zoom: make(latest.current.splitZoom.current) });
        return;
      }
      const { activeTab: tab, status: s } = latest.current;
      if (tab) updateTab(tab.key, { zoom: make(s?.zoom ?? tab.zoom.zoom) });
    };
    /** The tab a tab command acts on: the one whose menu it was chosen from, else the active one. */
    const commandTab = () => {
      const key = tabMenuTarget.current ?? latest.current.activeTab?.key;
      return tabsRef.current.find((t) => t.key === key) ?? null;
    };
    /** Closes the tabs other than that one, or those to its left or right. */
    const closeAround = (which: "others" | "left" | "right") => {
      const tab = commandTab();
      if (!tab) return;
      const list = tabsRef.current;
      const i = list.indexOf(tab);
      closeTabs(list.filter((_, j) => (which === "others" ? j !== i : which === "left" ? j < i : j > i)).map((t) => t.key));
    };
    const moveTab = (by: 1 | -1) => {
      const tab = commandTab();
      if (!tab) return;
      const list = [...tabsRef.current];
      const i = list.indexOf(tab);
      const j = i + by;
      if (j < 0 || j >= list.length) return;
      [list[i], list[j]] = [list[j], list[i]];
      tabsRef.current = list;
      setTabs(list);
    };
    /** Shows one of the right-hand panels, or hides it if it is showing. */
    const togglePanel = (panel: RightPanel) => {
      const showing = latest.current.rightPanel === panel;
      // Focus in a panel that closes goes back to the document.
      if (showing && document.activeElement?.closest(".sidebar.right")) viewerRef.current?.focus();
      askWantsFocus.current = !showing && panel === "ask";
      setRightPanel(showing ? null : panel);
    };
    const lastAnswer = () => {
      const work = latest.current.activeTab?.workId;
      return work ? asker.chat(work).messages.findLast((m) => m.answer.trim()) : undefined;
    };
    const answerChange = (allow: boolean) => {
      const work = latest.current.activeTab?.workId;
      const change = work && asker.asked(work);
      if (!work || !change) return;
      // Nothing is allowed unseen.
      if (allow && latest.current.rightPanel !== "ask") {
        setRightPanel("ask");
        setNotice("This is the change Claude asks for: look at it, then allow it");
      } else asker.permit(work, change.id, allow);
    };
    const cycleTab = (direction: 1 | -1) => {
      const list = tabsRef.current;
      setActiveKey((current) => {
        const i = list.findIndex((t) => t.key === current);
        return list[(i + direction + list.length) % list.length]?.key ?? current;
      });
    };
    const openFind = () => {
      setFindOpen(true);
      setFindFocusToken((n) => n + 1);
    };
    const closeFind = () => {
      setFindOpen(false);
      latest.current.search.setQuery("");
      viewerRef.current?.focus();
    };

    const unregister = appCommands({
      openFile,
      chooseVault: async () => {
        try {
          const path = await chooseVault();
          if (path) setVault(path);
        } catch (e) {
          reportError("Could not use that vault", e);
        }
      },
      openRecent: () => {
        refreshRecent();
        setDialog("recent");
      },
      closeTab: () => {
        const tab = commandTab();
        if (tab) closeTab(tab.key);
      },
      closeOtherTabs: () => closeAround("others"),
      closeTabsToLeft: () => closeAround("left"),
      closeTabsToRight: () => closeAround("right"),
      closeAllTabs: () => closeTabs(tabsRef.current.map((t) => t.key)),
      reopenClosedTab: () => {
        // Tabs opened again meanwhile don't count.
        const isOpen = (c: ClosedTab) => tabsRef.current.some((t) => t.path === c.path);
        while (closedTabs.current.length && isOpen(closedTabs.current[closedTabs.current.length - 1])) closedTabs.current.pop();
        const closed = closedTabs.current.pop();
        setClosedTabCount(closedTabs.current.length);
        if (!closed) return;
        openPdfAtPath(closed.path)
          .then((opened) => showDocument(opened, closed.index))
          .catch((e) => reportError(`Could not open ${closed.name}`, e));
      },
      copyTabPath: async () => {
        const path = commandTab()?.path;
        if (!path) return;
        try {
          await copyText(path);
          setNotice("Copied the file path");
        } catch (e) {
          reportError("Could not copy the file path", e);
        }
      },
      showTabInFolder: async () => {
        const path = commandTab()?.path;
        if (!path) return;
        try {
          await showInFolder(path);
        } catch (e) {
          reportError("Could not show the file in its folder", e);
        }
      },
      moveTabLeft: () => moveTab(-1),
      moveTabRight: () => moveTab(1),
      quit: quitApp,
      zoomIn: () => setZoom((z) => ({ mode: "custom", zoom: nextZoom(z, 1) })),
      zoomOut: () => setZoom((z) => ({ mode: "custom", zoom: nextZoom(z, -1) })),
      zoomReset: () => setZoom(() => ({ mode: "custom", zoom: 1 })),
      fitWidth: () => setZoom((z) => ({ mode: "fit-width", zoom: z })),
      fitPage: () => setZoom((z) => ({ mode: "fit-page", zoom: z })),
      toggleOutline: () => setOutlineOpen((open) => !open),
      showPalette: () => setDialog("palette"),
      showShortcuts: () => setDialog("shortcuts"),
      find: openFind,
      findNext: () => (latest.current.search.query ? latest.current.search.next() : openFind()),
      findPrevious: () => (latest.current.search.query ? latest.current.search.previous() : openFind()),
      closeFind,
      goToPage: () => setDialog("goto"),
      firstPage: () => {
        rememberPlace();
        viewerRef.current?.goToPage(0);
      },
      lastPage: () => {
        rememberPlace();
        viewerRef.current?.goToPage(Number.MAX_SAFE_INTEGER);
      },
      nextTab: () => cycleTab(1),
      previousTab: () => cycleTab(-1),
      cancel: () => {
        const ctx = registry.context();
        if (ctx.captureMode) setCaptureMode(false);
        else if (ctx.annotationSelected) setSelectedId(null);
        else if (ctx.hasTextSelection) {
          viewerRef.current?.clearSelection();
          setSelectionEnd(null);
        } else if (ctx.findOpen) closeFind();
        else if (latest.current.preview) latest.current.linkPreview.close();
        else if (latest.current.closeSplitPreview) latest.current.closeSplitPreview();
        else if (ctx.focusMode) latest.current.focus.actions.off();
      },
      undo: async () => {
        const id = await latest.current.notes.undo();
        if (id) setSelectedId(id);
      },
      redo: async () => {
        const id = await latest.current.notes.redo();
        if (id) setSelectedId(id);
      },
      toggleAnnotations: () => togglePanel("annotations"),
      toggleAsk: () => togglePanel("ask"),
      askAbout: () => latest.current.askCommand(null),
      askExplain: () => latest.current.askCommand("explain"),
      askDefine: () => latest.current.askCommand("define"),
      askSummarise: () => latest.current.askCommand("summarise"),
      copyAnswer: async () => {
        const m = lastAnswer();
        if (m) await latest.current.copyAnswer(m);
      },
      saveAnswer: async () => {
        const m = lastAnswer();
        if (m && latest.current.canSaveAnswer(m)) await latest.current.saveAnswer(m);
        else setNotice("Only an answer about a passage of this file can be saved: select the passage and ask about it");
      },
      allowChange: () => answerChange(true),
      refuseChange: () => answerChange(false),
      stopAnswer: () => {
        const work = latest.current.activeTab?.workId;
        if (work) asker.stop(work);
      },
      newChat: () => {
        const work = latest.current.activeTab?.workId;
        if (!work) return;
        asker.clear(work);
        if (latest.current.rightPanel === "ask") focusAsk();
      },
      resetPanels: panels.reset,
      highlight: () => {
        if (registry.context().hasTextSelection) void latest.current.highlightSelection(latest.current.currentCategory);
        else void latest.current.markStep({ categoryId: latest.current.currentCategory });
      },
      editNote: () => {
        if (registry.context().hasTextSelection) {
          void latest.current.highlightSelection(latest.current.currentCategory, true);
        } else if (latest.current.selected) {
          setNoteFocusFor(latest.current.selected.id);
        } else {
          void latest.current.markStep({ categoryId: latest.current.currentCategory, withNote: true });
        }
      },
      // Every selected annotation (several in the sidebar), as one step to undo.
      deleteAnnotation: () => {
        const ids = latest.current.selection;
        if (ids.size) void latest.current.notes.remove([...ids]);
      },
      captureArea: () => {
        viewerRef.current?.clearSelection();
        setSelectionEnd(null);
        setCaptureMode((on) => !on);
        // The arrow keys place the rectangle, so the document needs focus.
        viewerRef.current?.focus();
      },
      editCategories: () => setDialog("categories"),
      linkEntry: () => setDialog("entry"),
      saveIntoPdf: () => {
        if (latest.current.writeBackConfirmed) void latest.current.saveIntoPdf();
        else setDialog("writeback");
      },
      openNote: () => latest.current.openLiteratureNote(),
      exportToVault: () => latest.current.requestExport(),
      exportSelected: () => latest.current.exportSelected(),
      exportToFile: () => void latest.current.exportToFile(),
      forgetExportFile: () => void latest.current.forgetFile(),
      previewExport: () => latest.current.requestExport(undefined, true),
      exportAllChanged: () => latest.current.exportSettingsKnown() && setDialog("exportAll"),
      stopExportAll: () => {
        stopRun.current = true;
        setNotice("Stopping after this paper…");
      },
      exportSettings: () => latest.current.exportSettingsKnown() && setDialog("exportSettings"),
      goBack: () => latest.current.travel("back"),
      toggleSplit: () => latest.current.toggleSplit(),
      switchPane: () => {
        if (latest.current.inSplitPane()) viewerRef.current?.focus();
        else splitRef.current?.focus();
      },
      goForward: () => latest.current.travel("forward"),
      toggleFocus: () => void latest.current.focus.actions.toggle(),
      focusNext: () => void latest.current.focus.actions.move(1),
      focusPrevious: () => void latest.current.focus.actions.move(-1),
      focusStepSize: () => {
        const { focusSettings: f, saveFocusSettings: save } = latest.current;
        const unit = nextChoice(STEP_UNITS, f.unit);
        save({ ...f, unit: unit.value });
        setNotice(`Focus steps: ${unit.label}`);
      },
      focusEyeLine: () => {
        const { focusSettings: f, saveFocusSettings: save } = latest.current;
        const eye = nextChoice(EYE_HEIGHTS, f.eye);
        save({ ...f, eye: eye.value });
        setNotice(`Focus eye line: ${eye.label}`);
      },
      focusColumns: () => latest.current.setColumnsFor(!latest.current.detectColumns),
      copyMarkdown: () => latest.current.copyAnnotation("markdown"),
      copyLink: () => latest.current.copyAnnotation("link"),
      openLinkedNote: () => {
        const note = latest.current.selected?.note;
        if (!note) return;
        const seen = new Set<string>();
        const links = noteWikilinks(note).filter((l) => {
          const key = l.note.toLowerCase();
          if (!key || seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        const open = (link: Wikilink) => {
          const url = wikilinkUrl(link);
          if (url) openInObsidian(url).catch((e) => reportError("Could not open the note in Obsidian", e));
        };
        if (links.length <= 1) {
          if (links[0]) open(links[0]);
          return;
        }
        // Several: a menu of them, by the selected highlight.
        const viewer = document.querySelector<HTMLElement>(".document-area .viewer-scroll");
        setContextMenu({
          at: viewer ? keyboardMenuPoint(viewer) : { x: 80, y: 120 },
          kind: "annotation",
          label: "Linked notes",
          entries: links.map((l, i) => ({ id: `linked-note-${i}`, title: l.alias ? `${l.alias} (${l.note})` : l.note, run: () => open(l) })),
          onRun: (entry) => open(links[Number(entry.id.slice("linked-note-".length))]),
        });
      },
      copyText: async () => {
        const quote = viewerRef.current?.captureSelection()?.quote;
        if (!quote) return;
        try {
          await copyText(quote);
          setNotice("Copied the text");
        } catch (e) {
          reportError("Could not copy the text", e);
        }
      },
      selectMatch: async () => {
        const m = latest.current.search.activeMatch;
        if (!m) {
          setNotice("Nothing found to select");
          return;
        }
        if (!(await viewerRef.current?.selectText(m.page, m.start, m.end))) {
          setNotice("Couldn't select that text");
          return;
        }
        const key = (id: string) => {
          const s = registry.get(id)?.shortcut;
          return s ? formatShortcut(s) : null;
        };
        const highlight = key("annot.highlight");
        setNotice(
          `Selected. ${highlight ? `${highlight} highlights it, ` : ""}Shift+arrows (Ctrl+Shift by word) change where it ends.`,
        );
      },
      showAppearance: () => setDialog("appearance"),
      showAbout: () => setDialog("about"),
      checkForUpdates: () => {
        setDialog("about");
        void updatesRef.current.check(true);
      },
      cycleTheme: () => {
        const a = appearanceRef.current;
        const theme = cycle(THEMES, a.theme);
        changeAppearanceRef.current({ ...a, theme });
        setNotice(`Theme: ${THEMES.find((t) => t.value === theme)?.label}`);
      },
      cyclePageColours: () => {
        const a = appearanceRef.current;
        const pages = cycle(PAGE_COLOURS, a.pages);
        changeAppearanceRef.current({ ...a, pages });
        setNotice(`Page colours: ${PAGE_COLOURS.find((p) => p.value === pages)?.label}`);
      },
      uiLarger: () => {
        const a = appearanceRef.current;
        const uiScale = stepScale(a.uiScale, 1);
        changeAppearanceRef.current({ ...a, uiScale });
        setNotice(`Interface size: ${percent(uiScale)}`);
      },
      uiSmaller: () => {
        const a = appearanceRef.current;
        const uiScale = stepScale(a.uiScale, -1);
        changeAppearanceRef.current({ ...a, uiScale });
        setNotice(`Interface size: ${percent(uiScale)}`);
      },
      uiReset: () => {
        changeAppearanceRef.current({ ...appearanceRef.current, uiScale: 1 });
        setNotice("Interface size: 100%");
      },
    }).map((c) => registry.register(c));

    let uninstallMenu: (() => void) | null = null;
    let disposed = false;
    installNativeMenu(registry)
      .then((u) => (disposed ? u() : (uninstallMenu = u)))
      .catch((e) => console.error("Could not build the menu", e));

    return () => {
      disposed = true;
      uninstallMenu?.();
      unregister.forEach((u) => u());
    };
  }, [registry, openFile, closeTab, closeTabs, showDocument, updateTab, refreshRecent, reportError]);

  // The mouse's back and forward buttons.
  useEffect(() => {
    const onMouseUp = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      registry.execute(e.button === 3 ? "nav.back" : "nav.forward", "other");
    };
    window.addEventListener("mouseup", onMouseUp);
    return () => window.removeEventListener("mouseup", onMouseUp);
  }, [registry]);

  // Right-click menus on the document (also Shift+F10 and the menu key, which
  // fire the same event at the focused element). Elsewhere the webview's own
  // menu (Reload, Save as...) is suppressed, except in text fields and to
  // copy selected text.
  const [contextMenu, setContextMenu] = useState<{
    at: { x: number; y: number };
    kind: ContextMenuKind;
    entries: ContextMenuEntry[];
    /** A menu made for one use (Open linked note): its name and what choosing an entry does. */
    label?: string;
    /** A tab's menu: which tab. */
    tabKey?: string;
    onRun?: (entry: Command) => void;
  } | null>(null);
  const closeContextMenu = useCallback(() => setContextMenu(null), []);
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      if (isTypingTarget(target)) return;
      const fromKeyboard = (e as PointerEvent).pointerType === "" || (e.clientX === 0 && e.clientY === 0);
      const tabElement = target?.closest<HTMLElement>("[data-tab-key]");
      if (tabElement) {
        e.preventDefault();
        const key = tabElement.dataset.tabKey!;
        const box = tabElement.getBoundingClientRect();
        // The menu is about this tab, which needn't be the active one.
        tabMenuTarget.current = key;
        const entries = contextMenuEntries(registry, "tab");
        tabMenuTarget.current = null;
        setContextMenu({
          at: fromKeyboard ? { x: box.left, y: box.bottom + 2 } : { x: e.clientX, y: e.clientY },
          kind: "tab",
          tabKey: key,
          entries,
          onRun: (entry) => {
            tabMenuTarget.current = key;
            try {
              registry.execute(entry.id, "menu");
            } finally {
              tabMenuTarget.current = null;
            }
          },
        });
        return;
      }
      const viewer = target?.closest<HTMLElement>(".viewer-scroll");
      if (!viewer) {
        if (window.getSelection()?.isCollapsed ?? true) e.preventDefault();
        return;
      }
      e.preventDefault();
      // The pane right-clicked gets focus, so commands such as zoom act on it.
      if (!fromKeyboard) viewer.focus({ preventScroll: true });
      const at = fromKeyboard ? keyboardMenuPoint(viewer) : { x: e.clientX, y: e.clientY };
      // After React has applied what the right-click selected (a highlight under it).
      setTimeout(() => {
        const kind = contextMenuKind(registry.context());
        const entries = contextMenuEntries(registry, kind);
        if (entries.length > 0) setContextMenu({ at, kind, entries });
      });
    };
    window.addEventListener("contextmenu", onContextMenu);
    return () => window.removeEventListener("contextmenu", onContextMenu);
  }, [registry]);

  // Global keyboard shortcuts.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // preventPageZoom cancels the webview's own zoom for the zoom keys; the
      // app's zoom commands still take them.
      if (e.defaultPrevented && !isPageZoomKey(e)) return;
      // A modal dialog owns the keyboard; its own handlers deal with keys.
      if (document.querySelector('[aria-modal="true"]')) return;
      // In text fields only shortcuts with Ctrl/Alt/Meta, or function keys,
      // count, and never the keys used for editing and moving the caret.
      if (isTypingTarget(e.target)) {
        const functionKey = /^F\d{1,2}$/.test(e.key);
        const editingKey = /^(Home|End|Arrow\w+|PageUp|PageDown|Backspace|Delete)$/.test(e.key);
        if (editingKey || !(e.ctrlKey || e.altKey || e.metaKey || functionKey)) return;
      }
      const command = registry.commandForEvent(e);
      if (!command) return;
      const plain = !(e.ctrlKey || e.altKey || e.metaKey) && !/^F\d{1,2}$/.test(e.key);
      // A plain key whose command can't run keeps its usual meaning (the
      // arrows scroll unless focus mode is on).
      if (plain && !registry.isEnabled(command.id)) return;
      // Arrows belong to lists, trees and toolbars that have focus; they step
      // only from the document itself.
      if (/^Arrow/.test(e.key) && e.target instanceof HTMLElement && e.target !== document.body && !e.target.closest(".viewer-scroll")) {
        return;
      }
      if (command.shortcut && isTextEditingShortcut(command.shortcut)) {
        if (isTypingTarget(e.target)) return;
        // Ctrl+C, Ctrl+Z... keep their usual meaning when the command can't run
        // (Ctrl+C with text selected in the page copies the text).
        if (!registry.isEnabled(command.id)) return;
        // Text selected anywhere else (a note in the sidebar) is what Ctrl+C copies.
        if (/^[cx]$/i.test(e.key) && !(window.getSelection()?.isCollapsed ?? true)) return;
      }
      e.preventDefault();
      registry.execute(command.id, "keyboard");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [registry]);

  // With several presets, each is a command of its own (Export menu, palette,
  // a shortcut if the user gives it one); Export to Obsidian uses the default.
  useEffect(() => {
    const presets = exportSettings.presets;
    if (presets.length < 2) return;
    const unregister = presets.map((preset, i) =>
      registry.register({
        id: `export.preset.${preset.id}`,
        title: `Export: ${preset.name}…`,
        keywords: ["obsidian", "vault", "preset", "filter", "export"],
        menu: { menu: "Export", group: 1, order: 10 + i },
        when: (ctx) => ctx.hasDocument && ctx.canExport,
        run: () => latest.current.requestExport(preset.id),
      }),
    );
    return () => unregister.forEach((u) => u());
  }, [exportSettings.presets, registry]);

  // One command per category: highlights the selection with it, or moves the
  // selected annotation to it. Keys 1-9 as set in Edit categories.
  useEffect(() => {
    const unregister = liveCategories.map((c, i) =>
      registry.register({
        id: `annot.category.${c.id}`,
        title: `Highlight as ${c.name}`,
        keywords: ["category", "colour", "recolour", c.callout],
        shortcut: c.hotkey ? String(c.hotkey) : undefined,
        menu: { menu: "Annotate", group: 3, order: i },
        when: (ctx) => ctx.hasDocument && (ctx.hasTextSelection || ctx.annotationSelected || ctx.focusStepMarkable),
        run: (ctx) => {
          setLastCategory(c.id);
          const { selected: a, notes: n, highlightSelection: highlight, markStep: mark } = latest.current;
          if (ctx.hasTextSelection) void highlight(c.id);
          else if (a) void n.edit(a, { categoryId: c.id });
          else void mark({ categoryId: c.id, explicitCategory: true });
        },
      }),
    );
    return () => unregister.forEach((u) => u());
  }, [liveCategories, registry]);

  // ---- Rendering ---------------------------------------------------------------

  const navigate = (target: Target) => {
    rememberPlace();
    void viewerRef.current?.goToTarget(target);
  };
  const pageCount = activePdf?.numPages ?? 0;
  const goToPageShortcut = registry.get("nav.goToPage")?.shortcut;
  const goToPageHint = goToPageShortcut ? ` (${formatShortcut(goToPageShortcut)})` : "";
  const exportShortcut = registry.get("export.toVault")?.shortcut;
  const exportHint = exportShortcut ? ` (${formatShortcut(exportShortcut)})` : "";
  const pageLabel = activeTab?.labels?.[currentPage];
  const activeKeyForView = activeTab?.key;
  const closePreview = linkPreview.close;
  const handleViewChange = useCallback(
    (v: ViewState) => {
      // A preview stays by its link: scrolling closes it.
      const before = views.current.get(activeKeyForView ?? "")?.anchor;
      if (before?.page !== v.anchor.page || before.fraction !== v.anchor.fraction) closePreview();
      if (activeKeyForView) onViewChange(activeKeyForView, v);
    },
    [activeKeyForView, onViewChange, closePreview],
  );
  // The wheel and a pinch zoom the pane under the pointer (the zoom keys, the pane with focus).
  const zoomMain = useCallback(
    (make: (current: number) => number) => {
      const { activeTab: tab, status: s } = latest.current;
      if (tab) updateTab(tab.key, { zoom: { mode: "custom", zoom: clampZoom(make(s?.zoom ?? tab.zoom.zoom)) } });
    },
    [updateTab],
  );
  const handleZoomStep = useCallback((d: 1 | -1) => zoomMain((z) => nextZoom(z, d)), [zoomMain]);
  const handleZoomTo = useCallback((zoom: number) => zoomMain(() => zoom), [zoomMain]);

  /** On a question asked during Export all: skip this paper and stop there. */
  const stopButton =
    exportRun && question
      ? {
          label: "Stop exporting",
          onClick: () => {
            stopRun.current = true;
            question.resolve(false);
          },
        }
      : undefined;

  return (
    <RegistryContext.Provider value={registry}>
      <div className="app">
        <header className="app-header">
          <Toolbar registry={registry}>
            {updates.status.kind === "available" && (
              <button type="button" className="toolbar-text-button" onClick={() => registry.execute("help.about", "toolbar")}>
                Update to {updates.status.update.version}
              </button>
            )}
            {activePdf && status && (
              <>
                <button
                  type="button"
                  className="toolbar-text-button"
                  onClick={() => registry.execute("nav.goToPage", "toolbar")}
                  title={`Go to page${goToPageHint}`}
                  aria-label={`Page ${currentPage + 1} of ${pageCount}. Go to page`}
                >
                  {pageLabel && pageLabel !== String(currentPage + 1) ? `${pageLabel} (${currentPage + 1})` : currentPage + 1} /{" "}
                  {pageCount}
                </button>
                <span className="toolbar-status">{Math.round(status.zoom * 100)}%</span>
              </>
            )}
            {activePdf && unexported && unexported.count > 0 && (
              <button
                type="button"
                className="toolbar-text-button unexported"
                onClick={() => registry.execute("export.toVault", "toolbar")}
                title={`${unexportedSummary(unexported)} since the last export. Export${exportHint}`}
              >
                {unexported.count} not exported
              </button>
            )}
            {activePdf && activeTab && bibliography && (
              <button
                type="button"
                className={`toolbar-text-button toolbar-citekey${activeTab.citekey ? "" : " unlinked"}`}
                onClick={() => registry.execute("file.linkEntry", "toolbar")}
                title={
                  activeTab.citekey
                    ? `${bibliography.get(activeTab.citekey)?.fields.title ?? "Not in the bibliography any more"}. Link to another entry…`
                    : "Link to bibliography entry…"
                }
                aria-label={
                  activeTab.citekey
                    ? `Bibliography entry ${activeTab.citekey}. Link to another entry`
                    : "Not linked to a bibliography entry. Link to bibliography entry"
                }
              >
                {activeTab.citekey ? `@${activeTab.citekey}` : "No entry"}
              </button>
            )}
          </Toolbar>
          <TabBar
            tabs={tabs.map((t) => ({ key: t.key, title: t.name, detail: t.path }))}
            activeKey={activeKey}
            onActivate={setActiveKey}
            onClose={closeTab}
            menuOpenFor={contextMenu?.tabKey ?? null}
          />
        </header>
        {error && (
          <div className="error" role="alert">
            {error}
            <button type="button" className="button" onClick={() => setError(null)}>
              Dismiss
            </button>
          </div>
        )}
        <div className="notice-region" role="status" aria-live="polite">
          {notice && <span className="notice">{notice}</span>}
        </div>
        <div className={captureMode ? "workspace capturing" : "workspace"}>
          {activePdf && outlineOpen && (
            <aside className="sidebar" aria-label="Outline" style={{ flexBasis: panels.widths.left }}>
              <PanelResizer side="left" label="Outline" width={panels.widths.left} onWidth={(w, done) => panels.setWidth("left", w, done)} />
              <h2 className="sidebar-heading">Outline</h2>
              <OutlinePanel outline={outline} onNavigate={navigate} />
            </aside>
          )}
          <main className="document-area">
            {activeTab && <h1 className="visually-hidden">{activeTab.name}</h1>}
            {contextMenu && (
              <ContextMenu
                registry={registry}
                entries={contextMenu.entries}
                at={contextMenu.at}
                label={contextMenu.label ?? CONTEXT_MENU_LABELS[contextMenu.kind]}
                onClose={closeContextMenu}
                onRun={contextMenu.onRun}
              />
            )}
            {activePdf && findOpen && (
              <FindBar
                query={search.query}
                onQueryChange={search.setQuery}
                count={search.matches.length}
                active={search.active}
                status={search.status}
                onNext={() => registry.execute("nav.findNext", "other")}
                onPrevious={() => registry.execute("nav.findPrevious", "other")}
                onClose={() => registry.execute("nav.closeFind", "other")}
                onSelect={() => registry.execute("nav.selectMatch", "other")}
                focusToken={findFocusToken}
              />
            )}
            {activeTab && activePdf ? (
              <PdfViewer
                key={`${activeTab.key}:${activeTab.fileId}`}
                doc={activePdf}
                name={activeTab.name}
                zoom={activeTab.zoom}
                initialAnchor={views.current.get(activeTab.key)?.anchor ?? activeTab.initialAnchor}
                highlights={findOpen ? search.highlights : undefined}
                onViewChange={handleViewChange}
                onZoomStep={handleZoomStep}
                onZoomTo={handleZoomTo}
                handleRef={viewerRef}
                marks={marks}
                onMarkClick={(id) => {
                  setSelectedId(id);
                  // Keep keyboard shortcuts (Delete, N, 1-9) working after a click.
                  viewerRef.current?.focus();
                }}
                captureMode={captureMode}
                onCapture={onCapture}
                onSelectionChange={setSelectionEnd}
                overlay={overlay}
                hiddenAnnotations={hiddenPdfAnnotations}
                focus={focus.rects}
                spotsFor={references.spotsFor}
                onSpotHover={onSpotHover}
                onSpotActivate={(page, spot, aside) => void followSpot(page, spot, aside)}
                onPageClick={focus.actions.click}
              />
            ) : activeTab ? (
              <div className="tab-placeholder" role={activeTab.status === "error" ? "alert" : "status"}>
                {activeTab.status === "error" ? activeTab.error : `Opening ${activeTab.name}…`}
              </div>
            ) : (
              <Welcome recent={recent} onOpen={() => registry.execute("file.open", "other")} onOpenRecent={openRecent} />
            )}
            {captureMode && (
              <div className="capture-hint" role="status">
                Drag over the page, or use the arrow keys (Shift+arrows to resize) and Enter, to capture an area. Escape
                or A to stop.
              </div>
            )}
            {preview && activePdf && (
              <ReferencePreview
                key={preview.spot.id}
                pdf={activePdf}
                destination={preview.destination}
                anchor={preview.at}
                zoom={status?.zoom ?? 1}
                onMouseEnter={linkPreview.keep}
                onMouseLeave={() => onSpotHover(preview.page, null)}
              />
            )}
            {focus.active && (
              <FocusBar
                unit={focusSettings.unit}
                eye={focusSettings.eye}
                detectColumns={detectColumns}
                position={focus.position}
                announcement={focus.announcement}
                onUnit={(unit) => saveFocusSettings({ ...focusSettings, unit })}
                onEye={(eye) => saveFocusSettings({ ...focusSettings, eye })}
                onColumns={(on) => {
                  setColumnsFor(on);
                  viewerRef.current?.focus();
                }}
                // Back to the document after a click, so Up and Down step again.
                onPrevious={() => {
                  registry.execute("focus.previous", "other");
                  viewerRef.current?.focus();
                }}
                onNext={() => {
                  registry.execute("focus.next", "other");
                  viewerRef.current?.focus();
                }}
                onExit={() => {
                  registry.execute("view.focusMode", "other");
                  viewerRef.current?.focus();
                }}
              />
            )}
          </main>
          {split && splitTab && (
            <SplitPane
              tabs={readyTabs}
              tab={splitTab}
              onTab={(key) => setSplit((s) => s && { ...s, tabKey: key, anchor: views.current.get(key)?.anchor ?? null })}
              zoom={split.zoom}
              onZoom={(zoom) => setSplit((s) => s && { ...s, zoom })}
              initialAnchor={split.anchor}
              marks={splitTab.key === activeKey ? marks : undefined}
              handleRef={splitRef}
              onViewChange={(v) => (splitZoom.current = v.zoom)}
              onPreview={onSplitPreview}
              onClose={() => registry.execute("view.split", "other")}
              onError={reportError}
            />
          )}
          {activePdf && rightPanel && (
            <aside className="sidebar right" aria-label={RIGHT_PANELS[rightPanel]} style={{ flexBasis: panels.widths.right }}>
              <PanelResizer side="right" label={RIGHT_PANELS[rightPanel]} width={panels.widths.right} onWidth={(w, done) => panels.setWidth("right", w, done)} />
              <PanelTabs panel={rightPanel} onPanel={setRightPanel} />
              {rightPanel === "ask" && activeWork && (
                <div className="sidebar-panel" role="tabpanel" id="panel-ask" aria-labelledby="panel-tab-ask">
                  <AskPanel
                    // A paper's own scroll place, draft and announcements.
                    key={activeWork}
                    asker={asker}
                    paper={activeWork}
                    settings={assistant.settings}
                    status={assistant.status}
                    pageLabel={(p) => activeTab?.labels?.[p] ?? String(p + 1)}
                    draft={askDrafts.current.get(activeWork) ?? ""}
                    onDraft={(text) => askDrafts.current.set(activeWork, text)}
                    wantsFocus={askWantsFocus}
                    onSettings={assistant.change}
                    onCheckAgain={assistant.checkAgain}
                    about={aboutHere}
                    pageCount={pageCount}
                    paperText={paperText}
                    onFollow={followAnswer}
                    onCopy={copyAnswer}
                    isOpen={isOpenVersion}
                    canSave={canSaveAnswer}
                    onSave={saveAnswer}
                    onForgetAbout={() => setAskAbout(null)}
                    onReady={(which) => void askCommand(which, true)}
                    onLeave={() => viewerRef.current?.focus()}
                    onAsk={(question) => askQuestion(question, aboutHere)}
                    onStop={() => registry.execute("ask.stop", "other")}
                    onNewChat={() => registry.execute("ask.newChat", "other")}
                  />
                </div>
              )}
              {rightPanel === "annotations" && (
              <div className="sidebar-panel" role="tabpanel" id="panel-annotations" aria-labelledby="panel-tab-annotations">
              <AnnotationsPanel
                key={activeWork ?? ""}
                annotations={notes.annotations}
                categories={categories}
                selectedId={selectedId}
                selection={selection}
                exportStatus={unexported?.byId}
                reanchoring={notes.reanchoring}
                pageLabel={(p) => activeTab?.labels?.[p] ?? String(p + 1)}
                onSelect={(id) => selectAnnotation(notes.annotations.find((a) => a.id === id) ?? null)}
                onChoose={(ids, active) => {
                  setChosen({ ids: new Set(ids), active });
                  selectAnnotation(notes.annotations.find((a) => a.id === active) ?? null);
                }}
                onEditNote={() => registry.execute("annot.editNote", "other")}
                inlineEditor={
                  selected && (!selected.placement || selected.placement.status === "orphan")
                    ? renderPopover(selected)
                    : undefined
                }
              />
              </div>
              )}
            </aside>
          )}
        </div>
        {dialog === "palette" && <CommandPalette registry={registry} onClose={() => setDialog(null)} />}
        {dialog === "about" && (
          <AboutDialog
            status={updates.status}
            onCheck={() => void updates.check(true)}
            onInstall={() => void updates.install()}
            auto={updates.auto}
            onAutoChange={updates.setAuto}
            onClose={() => setDialog(null)}
          />
        )}
        {dialog === "appearance" && <AppearanceDialog appearance={appearance} onChange={changeAppearance} onClose={() => setDialog(null)} />}
        {dialog === "shortcuts" && (
          <ShortcutsDialog
            registry={registry}
            overrides={shortcutOverrides}
            onChange={changeShortcuts}
            onEditCategories={() => setDialog("categories")}
            onClose={() => setDialog(null)}
          />
        )}
        {dialog === "recent" && <RecentDialog recent={recent} onOpen={openRecent} onClose={() => setDialog(null)} />}
        {activeTab?.pendingVersion && activeTab.fileId && (
          <VersionDialog
            name={activeTab.name}
            onSame={() => {
              const { key, fileId, pendingVersion } = activeTab;
              updateTab(key, { pendingVersion: null });
              void setTextSample(fileId!, pendingVersion!.sample).catch((e) => reportError("Could not save the answer", e));
            }}
            onDifferent={() => {
              const { key, fileId, pendingVersion } = activeTab;
              detachFile(fileId!, pendingVersion!.sample)
                .then((info) => {
                  updateTab(key, {
                    workId: info.workId,
                    citekey: info.citekey ?? null,
                    citekeyDeclined: info.citekeyDeclined ?? null,
                    pendingVersion: null,
                  });
                  refreshRecent();
                })
                .catch((e) => reportError("Could not separate the papers", e));
            }}
          />
        )}
        {dialog === "writeback" && activeTab && (
          <WriteBackDialog
            name={activeTab.name}
            count={annotationsToWrite(notes.annotations, categories).length}
            onSave={(dontAskAgain) => {
              setDialog(null);
              if (dontAskAgain) {
                setWriteBackConfirmed(true);
                void setState("writeback.confirmed", "yes").catch((e) => console.error("Could not save the setting", e));
              }
              void saveIntoPdf();
            }}
            onCancel={() => setDialog(null)}
          />
        )}
        {dialog === "export" && activeTab && exportStart !== null && (
          <ExportDialog
            presets={exportSettings.presets}
            startWith={exportStart.preset}
            preview={exportStart.preview}
            categories={liveCategories}
            annotations={notes.annotations.filter((a) => a.workId === activeTab.workId)}
            notePath={activePlace?.path ?? null}
            toFile={!!activePlace && activePlace.kind === "file"}
            onExport={(choices, preset, preview) => {
              setDialog(null);
              void exportToVault(
                preset ?? { id: "custom", name: "your choice", filter: choices.filter, groupBy: choices.groupBy },
                preset !== null,
                { preview },
              );
            }}
            onCancel={() => setDialog(null)}
          />
        )}
        {dialog === "exportAll" && (
          <ExportAllDialog
            presets={exportSettings.presets}
            startWith={defaultPreset(exportSettings).id}
            categories={liveCategories}
            load={() => papersToExport(vaultSettings?.citations ?? null, exportSettings, categories, bibliography, vault)}
            onExport={(papers, choices, preset) => {
              setDialog(null);
              void exportAll(papers, preset ?? { id: "custom", name: "your choice", filter: choices.filter, groupBy: choices.groupBy }, preset !== null);
            }}
            onCancel={() => setDialog(null)}
          />
        )}
        {dialog === "exportSettings" && (
          <ExportSettingsDialog
            settings={exportSettings}
            preview={activeTab && activeTab.workId === activeWork ? sectionInput(activeTab, notes.annotations, outline) : null}
            citations={vaultSettings?.citations ?? null}
            categories={liveCategories}
            onSave={(next) => {
              setDialog(null);
              saveExportSettings(next).catch((e) => reportError("Could not save the export settings", e));
            }}
            onCancel={() => setDialog(null)}
          />
        )}
        {question && (
          // A key per question: each takes focus anew.
          <ExportQuestionDialog key={question.id} question={question.q} onAnswer={question.resolve} extra={stopButton} />
        )}
        {dialog === "entry" && bibliography && activeTab && (
          <EntryPicker
            bibliography={bibliography}
            current={activeTab.citekey}
            fileName={activeTab.name}
            onPick={(citekey) => {
              linkTab(activeTab, citekey).catch((e) => reportError(`Could not link ${activeTab.name} to ${citekey}`, e));
            }}
            onClose={() => setDialog(null)}
          />
        )}
        {dialog === "categories" && (
          <CategoriesDialog
            categories={categories}
            onSave={async (list) => {
              const saved = await saveCategories(list);
              // A category's key the user gave to another command is free
              // again once the category gets a key of its own.
              const rekeyed = saved
                .filter((c) => categories.find((o) => o.id === c.id)?.hotkey !== c.hotkey)
                .map((c) => `annot.category.${c.id}`);
              const overrides = withoutOverrides(shortcutOverrides, rekeyed);
              if (overrides !== shortcutOverrides) changeShortcuts(overrides);
              setCategories(saved);
            }}
            onClose={() => setDialog(null)}
          />
        )}
        {dialog === "goto" && activePdf && (
          <GoToPageDialog
            pageCount={pageCount}
            current={currentPage}
            labels={activeTab?.labels ?? null}
            onGo={(page) => {
              rememberPlace();
              viewerRef.current?.goToPage(page);
            }}
            onClose={() => setDialog(null)}
          />
        )}
      </div>
    </RegistryContext.Provider>
  );
}
