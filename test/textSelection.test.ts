import { captureSelection } from "../src/annotations/selection";
import { addEndOfContent, endBeside, guardTextSelection, type Box } from "../src/pdf/textSelection";

const box = (left: number, top: number, right: number): Box => ({ left, top, right, bottom: top + 10 });

describe("where a drag over a blank ends", () => {
  // Two columns: a full and a short line on the left, two lines on the right.
  const boxes = [box(10, 0, 100), box(10, 20, 40), box(120, 0, 210), box(120, 20, 200)];
  it("takes all of a line dragged past, not the next column", () => {
    expect(endBeside(boxes, 70, 25, 15)).toEqual({ index: 1, side: "after" });
    expect(endBeside(boxes, 230, 25, 130)).toEqual({ index: 3, side: "after" });
  });
  it("stops before a line left by its start", () => {
    expect(endBeside(boxes, 2, 25, 60)).toEqual({ index: 1, side: "before" });
    expect(endBeside(boxes, 115, 25, 180)).toEqual({ index: 3, side: "before" });
  });
  it("starts at the nearer line", () => {
    expect(endBeside(boxes, 117, 5, null)).toEqual({ index: 2, side: "before" });
    expect(endBeside(boxes, 103, 5, null)).toEqual({ index: 0, side: "after" });
  });
  it("has none between lines, or for text without width", () => {
    expect(endBeside(boxes, 70, 15, 15)).toBeNull();
    expect(endBeside([box(10, 0, 10)], 70, 5, 15)).toBeNull();
  });
});

describe("dragging over a page's blanks", () => {
  const texts = ["as follows:", "(3)", "Volume 242"];
  const boxes = [box(10, 0, 60), box(200, 40, 220), box(10, 60, 60)];
  let root: HTMLElement;
  let layer: HTMLElement;
  let spans: HTMLElement[];
  let stop: () => void;
  beforeEach(() => {
    root = document.createElement("div");
    layer = document.createElement("div");
    layer.className = "textLayer";
    spans = texts.map((t, i) => {
      const span = document.createElement("span");
      span.textContent = t;
      span.getBoundingClientRect = () => boxes[i] as DOMRect;
      if (i > 0) layer.append(document.createElement("br"));
      layer.append(span);
      return span;
    });
    addEndOfContent(layer);
    root.append(layer);
    document.body.append(root);
    stop = guardTextSelection(root);
  });
  afterEach(() => {
    stop();
    root.remove();
    delete (Range.prototype as { getClientRects?: unknown }).getClientRects;
  });
  const end = () => layer.querySelector<HTMLElement>(".endOfContent")!;
  const mouse = (type: string, target: Element, x: number, y: number) =>
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y }));

  it("covers the blanks and ends the selection at the line beside the pointer", () => {
    mouse("mousedown", spans[0], 30, 5);
    expect(layer.classList).toContain("selecting");
    mouse("pointermove", end(), 150, 5);
    expect(spans[0].nextSibling).toBe(end());
    expect(end().style.userSelect).toBe("text");
    // The browser ends the selection in it: what is captured is the line.
    const sel = document.getSelection()!;
    sel.setBaseAndExtent(spans[0].firstChild!, 3, end(), 0);
    mouse("pointerup", end(), 150, 5);
    expect(layer.classList).not.toContain("selecting");
    expect(layer.lastChild).toBe(end());
    expect(sel.toString()).toBe("follows:");
    // (jsdom has no layout.)
    Range.prototype.getClientRects = () => [{ left: 1, top: 1, width: 50, height: 10 }] as unknown as DOMRectList;
    const page = {
      index: 0,
      element: root,
      textLayer: layer,
      viewport: { convertToPdfPoint: (x: number, y: number) => [x, -y] } as never,
      itemOf: new Map(spans.map((s, i) => [s as Element, i])),
    };
    expect(captureSelection(sel.getRangeAt(0), [page])).toMatchObject({
      quote: "follows:",
      start: { item: 0, char: 3 },
      end: { item: 0, char: 11 },
    });
  });

  it("lets the last line's end be selected too", () => {
    mouse("mousedown", spans[2], 12, 65);
    mouse("pointermove", end(), 150, 65);
    expect(spans[2].nextSibling).toBe(end());
    expect(end().style.userSelect).toBe("text");
    mouse("pointerup", end(), 150, 65);
    expect(end().style.userSelect).toBe("");
  });

  it("starts a drag from the margin at the line beside it", () => {
    mouse("mousedown", layer, 2, 65);
    const sel = document.getSelection()!;
    // What a browser makes of it: the end of the layer.
    sel.setBaseAndExtent(layer, layer.childNodes.length, layer, layer.childNodes.length);
    mouse("pointermove", spans[2], 40, 65);
    sel.setBaseAndExtent(layer, layer.childNodes.length, spans[2].firstChild!, 6);
    mouse("pointerup", spans[2], 40, 65);
    expect(sel.toString()).toBe("Volume");
    expect(sel.anchorNode).toBe(spans[2].firstChild);
  });

  it("leaves drags elsewhere alone", () => {
    mouse("mousedown", root, 2, 65);
    mouse("pointermove", layer, 150, 5);
    expect(layer.classList).not.toContain("selecting");
    expect(layer.lastChild).toBe(end());
  });
});
