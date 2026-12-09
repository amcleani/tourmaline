import type { PDFDocumentProxy } from "pdfjs-dist";

/**
 * The PDF's own title (its document information), when it is a real one:
 * not empty, "Untitled" or the name of the file it was made from.
 */
export async function pdfTitle(pdf: PDFDocumentProxy): Promise<string | null> {
  try {
    const { info } = await pdf.getMetadata();
    const title = (info as { Title?: unknown } | null)?.Title;
    if (typeof title !== "string") return null;
    const t = title.trim();
    return t && !/^untitled\b|^microsoft word\b|\.(docx?|tex|dvi|pdf|indd)$/i.test(t) ? t : null;
  } catch {
    return null;
  }
}
