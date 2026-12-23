import type { PDFDocumentProxy } from "pdfjs-dist";
import { drawRegion } from "../annotations/capture";
import { whileOpen } from "../pdf/outline";
import type { PdfRect } from "../pdf/search";

/** Claude looks at pictures up to about this many pixels a side; more is only shrunk. */
const LONGEST = 1500;
/** Pixels a point: about 110 dpi for a page, more for a small region. */
const PAGE_SCALE = 1.55;
const REGION_SCALE = 3;

/** A page, or a rectangle of it, as a PNG in base64. */
export async function pagePicture(pdf: PDFDocumentProxy, index: number, rect?: PdfRect): Promise<string> {
  const page = await whileOpen(pdf, pdf.getPage(index + 1));
  const [x0, y0, x1, y1] = rect ?? (page.view as PdfRect);
  const longest = Math.max(1, x1 - x0, y1 - y0);
  const scale = Math.min(rect ? REGION_SCALE : PAGE_SCALE, LONGEST / longest);
  const canvas = await whileOpen(pdf, drawRegion(pdf, index, [x0, y0, x1, y1], scale));
  const png = canvas.toDataURL("image/png").split(",")[1];
  // Its memory goes at once, not when the garbage is collected.
  canvas.width = canvas.height = 0;
  if (!png) throw new Error("the page couldn't be drawn");
  return png;
}
