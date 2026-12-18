import type { PDFDocumentProxy } from "pdfjs-dist";
import type { Annotation } from "../annotations/types";
import type { useAnnotations } from "../annotations/useAnnotations";
import type { PdfRect } from "../pdf/search";
import { getPageText } from "../pdf/textCache";
import { stepAnnotation } from "./marking";
import type { Step } from "./steps";

/** What H, a category key or N asks of a step. */
export interface MarkOptions {
  categoryId: string | null;
  /** A category's own key: a step already marked is given that category. */
  explicitCategory?: boolean;
  /** To write a note on it: being marked already is then as good. */
  withNote?: boolean;
}

/**
 * Marks a focus step: a highlight of its text, an area capture of a figure.
 * A step already marked isn't marked again: it is given the category asked
 * for. `notes` gives the paper's annotations as they are when called (the
 * list may change while the page's text is read; null: the paper was closed).
 * Returns the step's annotation, and whether there was nothing to do.
 */
export async function markStep(
  step: Step,
  pdf: PDFDocumentProxy,
  notes: () => Pick<ReturnType<typeof useAnnotations>, "annotations" | "edit" | "highlight" | "captureArea"> | null,
  { categoryId, explicitCategory = false, withNote = false }: MarkOptions,
): Promise<{ annotation: Annotation | null; already: boolean }> {
  const page = step.rects[0][0];
  const text = step.range ? (await getPageText(pdf, page)).text : null;
  const now = notes();
  if (!now) return { annotation: null, already: false };
  const existing = stepAnnotation(step, now.annotations, text);
  if (existing) {
    const recolour = explicitCategory && existing.categoryId !== categoryId;
    if (recolour) await now.edit(existing, { categoryId });
    return { annotation: existing, already: !recolour && !withNote };
  }
  if (step.kind === "figure") {
    const [, ...rect] = step.rects[0];
    return { annotation: await now.captureArea(page, rect as PdfRect, categoryId), already: false };
  }
  const { start, end } = step.range!;
  return {
    annotation: await now.highlight({ rects: step.rects, quote: step.text, startPage: page, start, end }, categoryId),
    already: false,
  };
}
