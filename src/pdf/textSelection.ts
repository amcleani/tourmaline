// Dragging a text selection over the blank parts of a page. Text layer spans
// are absolutely positioned, so a browser asked for the text nearest to a
// blank point picks one by DOM order and may select half the page. As in
// pdf.js's TextLayerBuilder, each layer ends with an empty `.endOfContent`
// element that covers the blanks while the mouse is down (`.selecting`) and
// is moved to where the selection should end. Unlike pdf.js's, it goes to
// the end (or start) of the line the pointer is beside, so a quick drag past
// a line's end takes all of it. It holds no text, so a layer's k-th span
// stays its k-th text item.

const LAYER = ".textLayer";
const END = "endOfContent";

export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/**
 * Where a selection dragged to a blank point (x, y) ends: after the text to
 * the left of it on its line, or before the text to the right if there is
 * none to the left, or if the drag started that far right (so leaving the
 * right column by its left edge doesn't jump into the left column). With
 * `startX` null, where one starts: at the nearer of the two. Null when no
 * line is beside the point.
 */
export function endBeside(boxes: readonly Box[], x: number, y: number, startX: number | null): { index: number; side: "before" | "after" } | null {
  let left = -1;
  let right = -1;
  boxes.forEach((b, i) => {
    if (b.right <= b.left || y < b.top || y > b.bottom) return;
    if (b.right <= x && (left === -1 || b.right > boxes[left].right)) left = i;
    if (b.left >= x && (right === -1 || b.left < boxes[right].left)) right = i;
  });
  if (right === -1) return left === -1 ? null : { index: left, side: "after" };
  const toRight =
    left === -1 || (startX === null ? boxes[right].left - x < x - boxes[left].right : startX >= boxes[right].left);
  return toRight ? { index: right, side: "before" } : { index: left, side: "after" };
}

/** Ends a rendered text layer with the element that covers its blanks. */
export function addEndOfContent(layer: HTMLElement): void {
  const end = layer.ownerDocument.createElement("div");
  end.className = END;
  layer.append(end);
}

const endOf = (layer: Element) => layer.querySelector<HTMLElement>(`.${END}`);
const elementOf = (node: Node | null) => (node?.nodeType === 1 ? (node as Element) : (node?.parentElement ?? null));
/** The text layer span a node is in, if any. */
const spanOf = (node: Node | null) => {
  const el = elementOf(node);
  return el && !el.matches(`${LAYER}, .${END}, .markedContent`) && el.closest(LAYER) ? el : null;
};

/** Keeps drags that start in one of `root`'s text layers from selecting the wrong text; returns how to stop. */
export function guardTextSelection(root: HTMLElement): () => void {
  let finish: (() => void) | null = null;
  const onDown = (e: MouseEvent) => {
    finish?.();
    // (On mousedown, not pointerdown: a drag may start in a blank, and the
    // browser has found the text nearest to it by now.)
    if (e.button === 0 && elementOf(e.target as Node)?.closest(LAYER)) finish = track(root, e);
  };
  root.addEventListener("mousedown", onDown);
  return () => {
    root.removeEventListener("mousedown", onDown);
    finish?.();
  };
}

/** The line beside a blank point of a layer: the span there, and which end of it. */
function lineBeside(layer: Element, x: number, y: number, startX: number | null) {
  const spans = [...layer.querySelectorAll("span:not(.markedContent)")];
  const found = endBeside(
    spans.map((s) => s.getBoundingClientRect()),
    x,
    y,
    startX,
  );
  return found && { span: spans[found.index], side: found.side };
}

/** Follows one drag until the button is released. */
function track(root: HTMLElement, start: MouseEvent): () => void {
  // (An Obsidian pop-out window has its own.)
  const doc = root.ownerDocument;
  const win = doc.defaultView ?? window;
  const covered = new Set<Element>();
  const cover = (layer: Element) => {
    layer.classList.add("selecting");
    covered.add(layer);
  };
  const put = (span: Element, side: "before" | "after") => {
    const layer = span.closest(LAYER);
    const end = layer && endOf(layer);
    if (!end) return;
    // (The layer's last line has it there already, but it can't be selected yet.)
    end.style.userSelect = "text";
    if ((side === "after" ? span.nextSibling : span.previousSibling) !== end) span[side](end);
  };

  const onMove = (e: PointerEvent) => {
    const layer = elementOf(e.target as Node)?.closest(LAYER);
    if (!layer || !root.contains(layer)) return;
    cover(layer);
    moved = true;
    if (spanOf(e.target as Node)) return;
    const line = lineBeside(layer, e.clientX, e.clientY, start.clientX);
    if (line) put(line.span, line.side);
  };
  // A drag from a blank (the margin) starts at the line beside it; the
  // browser takes the end of the layer, or loses the start.
  const startLayer = elementOf(start.target as Node)!.closest(LAYER)!;
  const from = spanOf(start.target as Node) ? null : lineBeside(startLayer, start.clientX, start.clientY, null);
  const base = from?.span.firstChild ?? null;
  const baseOffset = from?.side === "after" ? (base?.nodeValue?.length ?? 0) : 0;
  const keepStart = () => {
    const sel = doc.getSelection();
    if (!base || !sel?.focusNode || !root.contains(sel.focusNode)) return;
    if (sel.anchorNode === base && sel.anchorOffset === baseOffset) return;
    // (Nothing selected yet: the browser's own start.)
    if (!moved) return;
    sel.setBaseAndExtent(base, baseOffset, sel.focusNode, sel.focusOffset);
  };
  let moved = false;
  // Elsewhere (between lines), the selection stays where it was: the element
  // is kept beside its moving end.
  const onSelection = () => {
    keepStart();
    const sel = doc.getSelection();
    const span = spanOf(sel?.focusNode ?? null);
    if (!sel || !span || sel.rangeCount === 0 || !root.contains(span)) return;
    const range = sel.getRangeAt(0);
    const backward = !sel.isCollapsed && range.startContainer === sel.focusNode && range.startOffset === sel.focusOffset;
    put(span, backward || (!sel.isCollapsed && sel.focusOffset === 0) ? "before" : "after");
  };
  const done = () => {
    keepStart();
    win.removeEventListener("pointermove", onMove, true);
    win.removeEventListener("pointerup", done, true);
    win.removeEventListener("pointercancel", done, true);
    win.removeEventListener("blur", done);
    doc.removeEventListener("selectionchange", onSelection);
    for (const layer of covered) {
      layer.classList.remove("selecting");
      const end = endOf(layer);
      if (!end) continue;
      end.style.userSelect = "";
      layer.append(end);
    }
  };
  cover(startLayer);
  win.addEventListener("pointermove", onMove, true);
  win.addEventListener("pointerup", done, true);
  win.addEventListener("pointercancel", done, true);
  win.addEventListener("blur", done);
  doc.addEventListener("selectionchange", onSelection);
  return done;
}
