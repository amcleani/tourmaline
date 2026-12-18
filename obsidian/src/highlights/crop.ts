import type { PageRect } from "../../../src/annotations/types";
import type { PdfRect } from "../../../src/pdf/search";

// The parts of pages an embedded highlight shows: one per run of lines, so
// a highlight that goes on in the next column or page gives two, one above
// the other, and not all that lies between. Pure; the highlight's rectangles
// come from the vault, so they are kept within the page.

export interface CropPage {
  /** The page's box in PDF space. */
  view: PdfRect;
  /** Its /Rotate. */
  rotation: number;
  /** Its lines of text (focus/lines.ts), in PDF space. */
  lines: readonly { bbox: PdfRect }[];
}

export interface Crop {
  /** 0-based. */
  page: number;
  rect: PdfRect;
  /** The highlight's rectangles in it. */
  marks: PdfRect[];
}

/** Around the passage, in points; above and below, only up to the next line (`room`). */
const MARGIN = { x: 8, y: 6 };
const AREA_MARGIN = { x: 6, y: 6 };
/** More than any real highlight has. */
const MAX_CROPS = 12;

const union = (a: PdfRect, b: PdfRect): PdfRect => [
  Math.min(a[0], b[0]),
  Math.min(a[1], b[1]),
  Math.max(a[2], b[2]),
  Math.max(a[3], b[3]),
];
/** The part of a rectangle inside another; null if there is none. */
function within(r: PdfRect, box: PdfRect): PdfRect | null {
  const x: PdfRect = [Math.max(r[0], box[0]), Math.max(r[1], box[1]), Math.min(r[2], box[2]), Math.min(r[3], box[3])];
  return x[2] > x[0] && x[3] > x[1] ? x : null;
}
const height = (r: PdfRect) => r[3] - r[1];
const middle = (r: PdfRect) => (r[1] + r[3]) / 2;

/** Whether `next` is further up the page than the line before: another column. */
const goesUp = (prev: PdfRect, next: PdfRect) => middle(next) - middle(prev) > Math.max(height(prev), height(next));

/** The whole lines a rectangle is on, so a few words show in their line. */
function withLines(rect: PdfRect, lines: CropPage["lines"]): PdfRect {
  let out = rect;
  for (const { bbox } of lines) {
    const shared = Math.min(rect[3], bbox[3]) - Math.max(rect[1], bbox[1]);
    if (shared > 0.5 * Math.min(height(rect), height(bbox)) && bbox[0] < rect[2] && bbox[2] > rect[0]) {
      // Sideways only: a line with a tall formula would show its neighbours.
      out = [Math.min(out[0], bbox[0]), out[1], Math.max(out[2], bbox[2]), out[3]];
    }
  }
  return out;
}

/** How far a crop may go down and up without showing part of another line. */
function room([x0, y0, x1, y1]: PdfRect, lines: CropPage["lines"]): [number, number] {
  let [bottom, top] = [-Infinity, Infinity];
  for (const { bbox } of lines) {
    if (bbox[0] >= x1 || bbox[2] <= x0) continue;
    if (middle(bbox) < y0) bottom = Math.max(bottom, Math.min(bbox[3], y0));
    if (middle(bbox) > y1) top = Math.min(top, Math.max(bbox[1], y1));
  }
  return [bottom, top];
}

export function cropsFor(kind: string, rects: readonly PageRect[], pageOf: (page: number) => CropPage | undefined): Crop[] {
  const crops: Crop[] = [];
  let last: PdfRect | null = null;
  for (const [page, ...r] of rects) {
    const info = pageOf(page);
    const mark = info && within(r as PdfRect, info.view);
    if (!mark) continue;
    // (On a turned page, lines don't go across and down in PDF space: it gets one crop.)
    const upright = info.rotation === 0;
    const rect = kind === "highlight" && upright ? withLines(mark, info.lines) : mark;
    const crop = crops[crops.length - 1];
    if (crop && last && crop.page === page && !(upright && goesUp(last, mark))) {
      crop.rect = union(crop.rect, rect);
      crop.marks.push(mark);
    } else {
      if (crops.length === MAX_CROPS) break;
      crops.push({ page, rect, marks: [mark] });
    }
    last = mark;
  }
  const margin = kind === "highlight" ? MARGIN : AREA_MARGIN;
  return crops.map((c) => {
    const [x0, y0, x1, y1] = c.rect;
    const info = pageOf(c.page)!;
    const [bottom, top] = kind === "highlight" && info.rotation === 0 ? room(c.rect, info.lines) : [-Infinity, Infinity];
    const rect: PdfRect = [x0 - margin.x, Math.max(y0 - margin.y, bottom), x1 + margin.x, Math.min(y1 + margin.y, top)];
    return { ...c, rect: within(rect, info.view)! };
  });
}

/** Both of a pdf.js viewport that placing needs. */
export interface Converter {
  convertToViewportPoint(x: number, y: number): number[];
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** A crop as displayed (the page's rotation applied): its size in points, and the marks in percent of it. */
export function placeCrop(crop: Crop, viewport: Converter): { width: number; height: number; marks: Box[] } {
  const box = ([x0, y0, x1, y1]: PdfRect): Box => {
    const [ax, ay] = viewport.convertToViewportPoint(x0, y0);
    const [bx, by] = viewport.convertToViewportPoint(x1, y1);
    return { left: Math.min(ax, bx), top: Math.min(ay, by), width: Math.abs(bx - ax), height: Math.abs(by - ay) };
  };
  const all = box(crop.rect);
  return {
    width: all.width,
    height: all.height,
    marks: crop.marks.map(box).map((m) => ({
      left: (100 * (m.left - all.left)) / all.width,
      top: (100 * (m.top - all.top)) / all.height,
      width: (100 * m.width) / all.width,
      height: (100 * m.height) / all.height,
    })),
  };
}

/** How large an embed draws its crops (1 = PDF points × 96/72), at most. */
const MAX_ZOOM = 2;

const MAX_SCALE = (MAX_ZOOM * 96) / 72;

const widestOf = (crops: readonly { width: number }[]) => Math.max(...crops.map((c) => c.width), 1);

/** CSS pixels per point: one for all crops, the widest filling the width there is, up to a limit. */
export const cropScale = (crops: readonly { width: number }[], available: number): number =>
  Math.min(available / widestOf(crops), MAX_SCALE);

/** The same in CSS, so that a crop follows the width of the note (or paper) it is in by itself. */
export const cropWidth = (crop: { width: number }, crops: readonly { width: number }[]) => ({
  width: `${(100 * crop.width) / widestOf(crops)}%`,
  maxWidth: crop.width * MAX_SCALE,
});
