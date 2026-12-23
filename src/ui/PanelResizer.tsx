import { useRef } from "react";
import { clampPanel, DEFAULT_WIDTHS, MAX_PANEL, minDocument, MIN_PANEL } from "../app/panels";

interface Props {
  side: "left" | "right";
  /** The panel it resizes ("Outline"). */
  label: string;
  width: number;
  onWidth: (width: number, done: boolean) => void;
}

const STEP = 20;

// The edge between a side panel and the document (an ARIA window splitter):
// drag it, or move it with the arrow keys; a double-click gives the usual width.
export function PanelResizer({ side, label, width, onWidth }: Props) {
  const drag = useRef<{ x: number; width: number; max: number; last: number } | null>(null);

  /** The panel's width on screen, which a small window can make less than `width`, and the most it can have. */
  const measure = (el: HTMLElement) => {
    const shown = el.parentElement?.getBoundingClientRect().width || width;
    const workspace = el.closest(".workspace");
    const panes = [...(workspace?.querySelectorAll(".document-area, .split-pane") ?? [])].map((p) => p.getBoundingClientRect().width);
    const pages = panes.reduce((a, b) => a + b, 0);
    if (!workspace || !pages) return { shown, max: MAX_PANEL };
    const least = minDocument(workspace.getBoundingClientRect().width, panes.length > 1);
    return { shown, max: Math.max(MIN_PANEL, shown + pages - least) };
  };
  const wider = side === "left" ? 1 : -1;

  return (
    <div
      className={`panel-resizer ${side}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={`Width of the ${label} panel`}
      aria-valuenow={width}
      aria-valuemin={MIN_PANEL}
      aria-valuemax={MAX_PANEL}
      tabIndex={0}
      title="Drag to resize; double-click for the usual width"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        // Dragging mustn't select the page's text; the click still gives focus.
        e.preventDefault();
        e.currentTarget.focus();
        const { shown, max } = measure(e.currentTarget);
        drag.current = { x: e.clientX, width: shown, max, last: width };
        e.currentTarget.setPointerCapture?.(e.pointerId);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const next = clampPanel(d.width + (e.clientX - d.x) * wider, d.max);
        if (next === d.last) return;
        d.last = next;
        onWidth(next, false);
      }}
      onLostPointerCapture={() => {
        const d = drag.current;
        drag.current = null;
        if (d) onWidth(d.last, true);
      }}
      onDoubleClick={() => onWidth(DEFAULT_WIDTHS[side], true)}
      onKeyDown={(e) => {
        const { shown, max } = measure(e.currentTarget);
        let next: number;
        if (e.key === "ArrowRight") next = shown + STEP * wider;
        else if (e.key === "ArrowLeft") next = shown - STEP * wider;
        else if (e.key === "Enter") next = DEFAULT_WIDTHS[side];
        else return;
        e.preventDefault();
        onWidth(clampPanel(next, max), true);
      }}
    />
  );
}
