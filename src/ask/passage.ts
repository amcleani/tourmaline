import type { PDFDocumentProxy } from "pdfjs-dist";
import { textAnchor, type CapturedSelection, type TextPoint } from "../annotations/selection";
import type { PageRect } from "../annotations/types";
import type { Step } from "../focus/steps";
import { whileOpen } from "../pdf/outline";
import type { PdfRect } from "../pdf/search";
import { getPageText } from "../pdf/textCache";

/** What a question is about: selected text, or a step of focus mode. */
export interface Passage {
  kind: "text" | "figure";
  /** The text ("" for a figure). */
  text: string;
  /** The page it starts on (0-based). */
  page: number;
  /** What stands around the text on that page, to tell it from the same words elsewhere. */
  before: string;
  after: string;
  /** A figure's place on the page. */
  rect?: PdfRect;
  /** The text's place, to highlight it later. */
  place?: { rects: PageRect[]; start: TextPoint; end: TextPoint };
}

const AROUND = 300;
const LONGEST = 20_000;

/** The passage a selection (or a highlight-to-be) covers. */
export async function textPassage(pdf: PDFDocumentProxy, { rects, quote, startPage, start, end }: CapturedSelection): Promise<Passage> {
  const { text } = await whileOpen(pdf, getPageText(pdf, startPage));
  const { textStart, textEnd } = textAnchor(text, start, end);
  return {
    kind: "text",
    text: quote.length > LONGEST ? `${quote.slice(0, LONGEST)}…` : quote,
    page: startPage,
    before: text.text.slice(Math.max(0, textStart - AROUND), textStart),
    after: text.text.slice(textEnd, textEnd + AROUND),
    place: { rects, start, end },
  };
}

export async function stepPassage(pdf: PDFDocumentProxy, step: Step): Promise<Passage | null> {
  const [page, ...rect] = step.rects[0];
  if (step.kind === "figure") return { kind: "figure", text: "", page, before: "", after: "", rect: rect as PdfRect };
  return step.range ? textPassage(pdf, { rects: step.rects, quote: step.text, startPage: page, ...step.range }) : null;
}

/** The passage as a step of focus mode, which can be highlighted; null if its place isn't known. */
export function passageStep(p: Passage): Step | null {
  if (p.kind === "figure") return p.rect ? { kind: "figure", text: "", rects: [[p.page, ...p.rect]] } : null;
  return p.place ? { kind: "text", text: p.text, rects: p.place.rects, range: { start: p.place.start, end: p.place.end } } : null;
}

/** The questions that need no typing. */
export type ReadyQuestion = "explain" | "define" | "summarise";
export function readyQuestion(which: ReadyQuestion, about: Passage | null): string {
  const what = about ? (about.kind === "figure" ? "this figure" : "this passage") : "this page";
  switch (which) {
    case "explain":
      return `Explain ${what}.`;
    case "define":
      return `Define the technical terms in ${what}, as this paper uses them.`;
    case "summarise":
      return "Summarise this page.";
  }
}
