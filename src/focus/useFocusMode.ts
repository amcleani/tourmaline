import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { ViewerHandle } from "../pdf/PdfViewer";
import type { PdfRect } from "../pdf/search";
import { focusStart, stepMarkable } from "./marking";
import type { FocusSettings } from "./settings";
import { firstRectOn, hasStepOn, stepAt, stepAtPlace, stepBeyond, stepUnder, type Step, type StepPlace } from "./steps";
import { useFocusSteps } from "./useFocusSteps";

/** A step press this soon after focus mode scrolled (smoothly) doesn't count as the reader having scrolled away. */
const SCROLL_MS = 1000;

interface Options {
  pdf: PDFDocumentProxy | null;
  viewer: RefObject<ViewerHandle | null>;
  /** The page the toolbar shows (0-based), where focus mode starts. */
  page: number;
  settings: FocusSettings;
  detectColumns: boolean;
  /** False: focus mode can't be on now. */
  enabled?: boolean;
  /** Focus mode turns off when this changes (another tab). */
  resetKey?: unknown;
  /** The keys act on the steps from now on, not on an annotation selected before. */
  onStep: () => void;
  onError: (what: string, err: unknown) => void;
}

/**
 * Focus mode of one viewer, in the desktop app and in the Obsidian plugin:
 * whether it is on, the document's steps as they are found, the current one
 * and moving between them, kept at the eye line.
 */
export function useFocusMode({ pdf, viewer, page, settings, detectColumns, enabled = true, resetKey, onStep, onError }: Options) {
  const [on, setOn] = useState(false);
  const active = on && enabled && pdf !== null;
  /**
   * Where to start once steps are there: a point of a page (`x` only if it
   * is known). `stay`: a link led there, so if the page turns out to have no
   * step (a plate, a scanned page) none is made current, rather than one on
   * another page; it is kept here until the reader goes on.
   */
  const start = useRef<{ page: number; y: number; x?: number; stay?: boolean } | null>(null);
  /**
   * Where the current step is shown. The steps are made again as more pages
   * are read (and when their size or the columns change), so it is found
   * again by place, not by number.
   */
  const place = useRef<StepPlace | null>(null);
  /** Goes up to read the pages again from another one. */
  const [restarts, setRestarts] = useState(0);
  const report = useRef(onError);
  report.current = onError;
  const reportError = useMemo(() => (what: string, err: unknown) => report.current(what, err), []);
  const found = useFocusSteps(
    pdf,
    active,
    settings.unit,
    detectColumns,
    start.current?.page ?? place.current?.page ?? page,
    reportError,
    restarts,
  );
  const steps = found?.steps ?? null;
  /**
   * The current step: its number in `list` (in no other list: new steps may
   * come before it), and the rectangle of it that is shown.
   */
  const [chosen, setChosen] = useState<{ list: readonly Step[]; index: number; rect: Step["rects"][number] } | null>(null);
  const current = steps && chosen?.list === steps ? chosen : null;
  const index = current?.index ?? null;
  const step = current ? steps![current.index] : null;

  /**
   * Makes step `i` of `list` the current one, remembering its place at once:
   * more pages' steps may come in before it is shown. `onPage`: the page it
   * was chosen on, to show it by its part there, so that the page stays (a
   * sentence may start on the page before).
   */
  const choose = (list: readonly Step[], i: number, onPage?: number) => {
    const rect = onPage === undefined ? list[i].rects[0] : firstRectOn(list[i], onPage);
    place.current = { page: rect[0], x: rect[1], y: rect[4] };
    start.current = null;
    // (A copy: the same step may have to be scrolled to again.)
    setChosen({ list, index: i, rect: [...rect] });
  };

  const scrolledTo = useRef("");
  const scrolledAt = useRef(0);
  const forget = () => {
    setChosen(null);
    start.current = null;
    place.current = null;
    scrolledTo.current = "";
  };

  useEffect(() => {
    setOn(false);
    forget();
  }, [resetKey]);

  // Before anything is drawn with the new steps: the old step's number means another one now.
  useLayoutEffect(() => {
    // (None yet: the first pages read may have no text.)
    if (!steps?.length) return;
    const from = start.current;
    if (from?.stay && !hasStepOn(steps, from.page)) return;
    const at = from && from.x !== undefined ? { page: from.page, x: from.x, y: from.y } : from ? null : place.current;
    if (at) choose(steps, stepAtPlace(steps, at), at.page);
    else if (from) choose(steps, stepAt(steps, from.page, from.y), from.page);
    else choose(steps, 0);
  }, [steps]);

  // The current step goes to the eye line when it moves (not when more pages come in).
  const rect = current?.rect;
  useEffect(() => {
    if (!rect) return;
    const key = `${rect.join(",")}:${settings.eye}`;
    if (key === scrolledTo.current) return;
    scrolledTo.current = key;
    scrolledAt.current = Date.now();
    const [onPage, ...box] = rect;
    // (It fails only once the PDF is closed.)
    viewer.current?.scrollToEye(onPage, box as PdfRect, settings.eye).catch(() => {});
  }, [rect, settings.eye, viewer]);

  /** What stays lit, by page (the viewer's `focus`); null: the pages aren't dimmed (nor while no step is current). */
  const rects = useMemo(() => {
    if (!active || !step) return null;
    const byPage = new Map<number, PdfRect[]>();
    for (const [p, ...r] of step.rects) byPage.set(p, [...(byPage.get(p) ?? []), r as PdfRect]);
    return byPage;
  }, [active, step]);

  const latest = useRef({ active, enabled, pdf, page, settings, found, current, onStep });
  latest.current = { active, enabled, pdf, page, settings, found, current, onStep };

  const actions = useMemo(() => {
    const off = () => {
      setOn(false);
      forget();
    };
    /** The point at the eye line; null if it can't be told (the PDF was closed meanwhile). */
    const atEye = async () => (await viewer.current?.pointAt(latest.current.settings.eye).catch(() => null)) ?? null;
    /**
     * Makes the step at a point current, reading its page first if it hasn't
     * been. If the page has none, no step is current then (`stay`), or the
     * first after it.
     */
    const find = (onPage: number, y: number, x: number | undefined, stay: boolean) => {
      const { active: isOn, found: f } = latest.current;
      if (!isOn) return;
      if (f && hasStepOn(f.steps, onPage)) {
        choose(f.steps, x === undefined ? stepAt(f.steps, onPage, y) : stepAtPlace(f.steps, { page: onPage, x, y }), onPage);
        return;
      }
      forget();
      start.current = { page: onPage, y, stay, ...(x === undefined ? {} : { x }) };
      if (!f?.has(onPage)) setRestarts((n) => n + 1);
    };
    /** Follows a link to a point of a page: the page stays the one linked to. */
    const goTo = (onPage: number, y: number, x?: number) => find(onPage, y, x, true);
    const move = async (by: 1 | -1): Promise<void> => {
      const { found: f, current: now } = latest.current;
      if (!f?.steps.length) return;
      const list = f.steps;
      // The reader scrolled elsewhere, or no step is current (a link led to
      // a page without any): carry on from what is at the eye line.
      let away = !now;
      if (now && Date.now() - scrolledAt.current > SCROLL_MS) {
        const [onPage, ...box] = now.rect;
        away = !(await viewer.current?.isInView(onPage, box as PdfRect).catch(() => true));
      }
      if (away) {
        const point = await atEye();
        // More steps came in meanwhile: their numbers are others now.
        if (latest.current.found !== f) return move(by);
        if (point && f.has(point.page) && !hasStepOn(list, point.page)) {
          const i = stepBeyond(list, point.page, by);
          if (i === -1) return;
          // The pages between aren't all read yet: the step may not be the nearest.
          for (let p = list[i].rects[0][0]; p !== point.page; p += by === 1 ? -1 : 1) if (!f.has(p)) return;
          latest.current.onStep();
          scrolledTo.current = "";
          return choose(list, i);
        }
        // (The same step: just move on from it.)
        if (point && !(now && f.has(point.page) && stepAt(list, point.page, point.y) === now.index)) {
          latest.current.onStep();
          return find(point.page, point.y, undefined, false);
        }
        if (!now) return;
      }
      latest.current.onStep();
      choose(list, Math.min(Math.max(now!.index + by, 0), list.length - 1));
    };
    return {
      off,
      /** The next step (1) or the one before (-1). */
      move,
      async toggle() {
        const { active: isOn, enabled: can, pdf: doc } = latest.current;
        if (isOn) return off();
        if (!can || !doc) return;
        // Start on the current page (the one the toolbar shows), at the line
        // under the eye line when the eye line is on it: else at its top, or
        // its end when the eye line is already on the next page.
        const point = await atEye();
        if (latest.current.pdf !== doc || latest.current.active) return;
        start.current = focusStart(latest.current.page, point);
        latest.current.onStep();
        setOn(true);
      },
      goTo,
      /** A click on a page: the step under it, if any. */
      click(onPage: number, x: number, y: number) {
        const { active: isOn, found: f } = latest.current;
        if (!isOn || !f) return;
        const i = stepUnder(f.steps, onPage, x, y);
        if (i !== -1) choose(f.steps, i, onPage);
      },
    };
  }, [viewer]);

  const finished = !!found && found.pagesDone === found.pageCount;
  const empty = finished && found.steps.length === 0;
  const position = !found
    ? "Finding the lines…"
    : !finished
      ? `Reading pages: ${found.pagesDone} of ${found.pageCount}`
      : empty
        ? "No text to step through"
        : index === null
          ? "No step on this page"
          : `Step ${index + 1} of ${found.steps.length}`;

  return {
    active,
    /** There is nothing to step through (a scanned paper). */
    empty,
    step,
    /** The current step can be made a highlight (or an area capture). */
    markable: active && stepMarkable(step),
    rects,
    /** "Step 3 of 120", or a message while steps are being found (FocusBar). */
    position,
    /** The current step, for screen readers. */
    announcement: step ? (step.kind === "figure" ? "Figure" : step.text) : finished ? position : "",
    actions,
  };
}
