import type { TFile } from "obsidian";
import { drawRegion } from "../../../src/annotations/capture";
import { colourOf, type Annotation } from "../../../src/annotations/types";
import { placeOnFile } from "../../../src/annotations/useAnnotations";
import { getPageLines } from "../../../src/pdf/pageLines";
import type { PdfRect } from "../../../src/pdf/search";
import { listAnnotations, listCategories, onLibraryChange } from "../../../src/platform";
import type { Identity } from "../../../src/store/vaultLibrary";
import { cropsFor, placeCrop, type Box, type Crop, type CropPage } from "./crop";
import type { Papers } from "./papers";
import { isNamedBy } from "./ref";

/** A part of the passage, as it is drawn. */
export interface PassagePart {
  crop: Crop;
  /** In points, as displayed. */
  width: number;
  height: number;
  /** In percent of it. */
  marks: Box[];
}

/** What an embed of a highlight shows. */
export interface Passage {
  kind: Annotation["kind"];
  quote: string | null;
  colour: string;
  pageLabel: string;
  /** None: it wasn't found in this version of the PDF. */
  parts: PassagePart[];
}

/** Where an embed's passage comes from; a test's own, without Obsidian or pdf.js. */
export interface PassageSource {
  /** Null if there is no such highlight (any more). */
  read(): Promise<Passage | null>;
  draw(crop: Crop, pixelsPerPoint: number): Promise<HTMLCanvasElement>;
  /** Calls back when the highlight may have changed. */
  onChange(listener: () => void): () => void;
}

/** One highlight of a PDF of the vault. */
export class HighlightPassage implements PassageSource {
  /** What was last read, and where the highlight was then: unless it moves, the PDF isn't needed again. */
  private last: { place: string; parts: PassagePart[]; pageLabel: string } | null = null;
  private work: Identity | null = null;

  constructor(
    private papers: Papers,
    private file: TFile,
    private ref: string,
    private ownerDocument: () => Document,
  ) {}

  onChange(listener: () => void) {
    return onLibraryChange((change) => {
      if (change.kind === "joined") {
        if (this.work?.workId !== change.from) return;
        this.work = { workId: change.to, fileId: this.work.fileId };
      } else if (change.kind === "annotations" && change.workId !== this.work?.workId) return;
      listener();
    });
  }

  async read(): Promise<Passage | null> {
    if (!this.work) await this.papers.use(this.file, this.ownerDocument(), async ({ work }) => void (this.work = work));
    const { workId, fileId } = this.work!;
    const [annotations, categories] = await Promise.all([listAnnotations(workId, fileId), listCategories()]);
    const a = annotations.find((x) => isNamedBy(x, this.ref));
    if (!a) return null;
    const { parts, pageLabel } = await this.placed(a, fileId, annotations);
    return { kind: a.kind, quote: a.quote, colour: colourOf(a, categories), parts, pageLabel };
  }

  private async placed(a: Annotation, fileId: string, all: Annotation[]) {
    const placeOf = (p: Annotation["placement"]) => p && JSON.stringify([a.kind, p.status === "orphan", p.geometry.rects]);
    const known = placeOf(a.placement);
    if (known && this.last?.place === known) return this.last;
    return this.papers.use(this.file, this.ownerDocument(), async ({ pdf }) => {
      // Made on another version of the PDF, and not shown on this one yet:
      // all such are placed at once, for every embed of the paper.
      const placement = a.placement ?? (await placeOnFile(pdf, fileId, all.filter((x) => !x.placement))).get(a.id) ?? null;
      const rects = placement && placement.status !== "orphan" ? placement.geometry.rects : [];
      const pages = new Map<number, CropPage & { viewport: ReturnType<Awaited<ReturnType<typeof pdf.getPage>>["getViewport"]> }>();
      for (const index of new Set(rects.map((r) => r[0]))) {
        if (!Number.isInteger(index) || index < 0 || index >= pdf.numPages) continue;
        const page = await pdf.getPage(index + 1);
        const { lines } = await getPageLines(pdf, index).catch(() => ({ lines: [] }));
        pages.set(index, { view: page.view as PdfRect, rotation: page.rotate, lines, viewport: page.getViewport({ scale: 1 }) });
      }
      const crops = cropsFor(a.kind, rects, (p) => pages.get(p));
      const labels = await pdf.getPageLabels().catch(() => null);
      const first = crops[0]?.page ?? 0;
      this.last = {
        place: placeOf(placement) ?? "",
        parts: crops.map((crop) => ({ crop, ...placeCrop(crop, pages.get(crop.page)!.viewport) })),
        pageLabel: labels?.[first] || String(first + 1),
      };
      return this.last;
    });
  }

  draw(crop: Crop, pixelsPerPoint: number): Promise<HTMLCanvasElement> {
    const doc = this.ownerDocument();
    return this.papers.use(this.file, doc, ({ pdf }) => drawRegion(pdf, crop.page, crop.rect, pixelsPerPoint, doc));
  }
}
