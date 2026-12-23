import type { PDFDocumentProxy } from "pdfjs-dist";
import { drawRegion } from "../annotations/capture";
import { whileOpen } from "../pdf/outline";
import type { PdfRect } from "../pdf/search";
import type { Picture } from "../platform/ask";

/** Claude looks at pictures up to about this many pixels a side; more is only shrunk. */
const LONGEST = 1500;
const SMALL = 1300;
/** Pixels a point: about 110 dpi for a page, more for a small region. */
const PAGE_SCALE = 1.55;
const REGION_SCALE = 3;

/** A PNG longer than this (a scan, a photograph) is sent as a JPEG. */
const MAX_PNG = 900_000;

/** A page, or a rectangle of it, as a picture. */
export async function pagePicture(pdf: PDFDocumentProxy, index: number, rect?: PdfRect, small = false): Promise<Picture> {
  const page = await whileOpen(pdf, pdf.getPage(index + 1));
  const [x0, y0, x1, y1] = rect ?? (page.view as PdfRect);
  const longest = Math.max(1, x1 - x0, y1 - y0);
  const scale = Math.min(rect ? REGION_SCALE : PAGE_SCALE, (small ? SMALL : LONGEST) / longest);
  const canvas = await whileOpen(pdf, drawRegion(pdf, index, [x0, y0, x1, y1], scale));
  const base64 = (url: string) => url.split(",")[1] ?? "";
  let data = small ? "" : base64(canvas.toDataURL("image/png"));
  const jpeg = small || data.length > MAX_PNG;
  if (jpeg) data = base64(canvas.toDataURL("image/jpeg", small ? 0.75 : 0.85));
  // Its memory goes at once, not when the garbage is collected.
  canvas.width = canvas.height = 0;
  if (!data) throw new Error("the page couldn't be drawn");
  return { data, jpeg };
}
