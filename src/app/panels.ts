import { useCallback, useEffect, useState } from "react";
import { getState, setState } from "../platform";

export interface PanelWidths {
  left: number;
  right: number;
}

export const DEFAULT_WIDTHS: PanelWidths = { left: 280, right: 340 };
export const MIN_PANEL = 200;
export const MAX_PANEL = 1200;
/** What the document keeps of a workspace this wide, or the document and the split pane together (the minimums in app.css). */
export const minDocument = (workspace: number, split: boolean) =>
  split ? 2 * Math.min(240, workspace * 0.25) : Math.min(320, workspace * 0.4);

export const clampPanel = (width: number, max = MAX_PANEL) => Math.round(Math.max(MIN_PANEL, Math.min(width, max, MAX_PANEL)));

export function decodeWidths(json: string | null): PanelWidths {
  try {
    const o = JSON.parse(json ?? "null");
    const width = (v: unknown, usual: number) => (typeof v === "number" && Number.isFinite(v) ? clampPanel(v) : usual);
    return { left: width(o?.left, DEFAULT_WIDTHS.left), right: width(o?.right, DEFAULT_WIDTHS.right) };
  } catch {
    return DEFAULT_WIDTHS;
  }
}

/** The side panels' widths, kept across restarts (app state `panels`). */
export function usePanelWidths() {
  const [widths, setWidths] = useState(DEFAULT_WIDTHS);
  useEffect(() => {
    getState("panels")
      .then((json) => json && setWidths(decodeWidths(json)))
      .catch((e) => console.error("Could not load the panels' widths", e));
  }, []);
  /** `done`: the drag has ended, so the width is worth keeping. */
  const setWidth = useCallback((side: keyof PanelWidths, width: number, done: boolean) => {
    setWidths((w) => {
      const next = { ...w, [side]: width };
      if (done) save(next);
      return next;
    });
  }, []);
  const reset = useCallback(() => {
    setWidths(DEFAULT_WIDTHS);
    save(DEFAULT_WIDTHS);
  }, []);
  return { widths, setWidth, reset };
}

function save(widths: PanelWidths) {
  setState("panels", JSON.stringify(widths)).catch((e) => console.error("Could not save the panels' widths", e));
}
