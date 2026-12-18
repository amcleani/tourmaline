import { Notice } from "obsidian";
import { useMemo, useRef, useSyncExternalStore, type RefObject } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { columnsNotice, EYE_HEIGHTS, nextChoice, STEP_UNITS } from "../../src/focus/settings";
import { useFocusMode } from "../../src/focus/useFocusMode";
import type { ViewerHandle } from "../../src/pdf/PdfViewer";
import { FocusPreferences } from "./focusSettings";
import type { AnnotatorActions } from "./useAnnotator";

/**
 * Focus mode in a PDF tab: the desktop app's (useFocusMode), with the
 * plugin's settings and what its keys and commands do. An embed has none:
 * `preferences` is null, and nothing turns it on.
 */
export function useFocus({
  doc,
  viewer,
  page,
  paper,
  annotations,
  settled,
  preferences,
  onError,
}: {
  /** Null until its pages are shown. */
  doc: PDFDocumentProxy | null;
  viewer: RefObject<ViewerHandle | null>;
  page: number;
  /** The paper's id, for its column switch. */
  paper: string;
  annotations: AnnotatorActions;
  /** The paper's annotations are known, so a step can be marked (and one already marked is told). */
  settled: boolean;
  preferences: FocusPreferences | null;
  onError: (what: string, err: unknown) => void;
}) {
  const fallback = useRef<FocusPreferences | null>(null);
  const prefs = preferences ?? (fallback.current ??= new FocusPreferences(null, () => {}));
  const settings = useSyncExternalStore(prefs.subscribe, prefs.state);
  const detectColumns = !settings.noColumns.has(paper);
  const mode = useFocusMode({ pdf: doc, viewer, page, settings, detectColumns, onStep: annotations.deselect, onError });

  const latest = useRef({ mode, settled, detectColumns, paper, doc });
  latest.current = { mode, settled, detectColumns, paper, doc };
  const actions = useMemo(() => {
    /** The current step, if H, N and 1-9 can mark it. */
    const markable = () => {
      const { mode: m, settled: known } = latest.current;
      return m.markable && known ? m.step : null;
    };
    return {
      ...latest.current.mode.actions,
      isOn: () => latest.current.mode.active,
      /** The arrows are for the steps (in a scanned paper, which has none, they scroll as usual). */
      canStep: () => latest.current.mode.active && !latest.current.mode.empty,
      ready: () => latest.current.doc !== null,
      markable,
      mark(withNote = false) {
        const step = markable();
        if (step) void annotations.markStep(step, { withNote });
      },
      changeStepSize() {
        const unit = nextChoice(STEP_UNITS, prefs.state().unit);
        prefs.set({ unit: unit.value });
        new Notice(`Focus steps: ${unit.label}`);
      },
      changeEyeLine() {
        const eye = nextChoice(EYE_HEIGHTS, prefs.state().eye);
        prefs.set({ eye: eye.value });
        new Notice(`Focus eye line: ${eye.label}`);
      },
      setColumns(detect: boolean) {
        prefs.setColumns(latest.current.paper, detect);
        new Notice(columnsNotice(detect));
      },
      switchColumns() {
        this.setColumns(!latest.current.detectColumns);
      },
    };
  }, [annotations, prefs]);

  return { mode, settings, detectColumns, setSettings: (patch: Parameters<FocusPreferences["set"]>[0]) => prefs.set(patch), actions };
}

export type FocusActions = ReturnType<typeof useFocus>["actions"];
