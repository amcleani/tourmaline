import type { TFile } from "obsidian";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { Identity } from "../../../src/store/vaultLibrary";

export interface Paper {
  pdf: PDFDocumentProxy;
  work: Identity;
}

interface Entry {
  paper: Promise<Paper>;
  users: number;
  timer: number;
}

/** How long a PDF stays open after its last use: scrolling a note draws its embeds one after another. */
const LINGER_MS = 20_000;
/** PDFs read and opened at the same time: a note may embed highlights of dozens. */
const AT_ONCE = 3;

/**
 * PDFs opened to draw highlight embeds: every embed of a paper in view uses
 * the same one, and it is closed soon after the last has been drawn (what
 * they show is a picture). A PDF in a pop-out window is another copy, since
 * its fonts are drawn as shapes there (loadPdf).
 */
export class Papers {
  private entries = new Map<string, Entry>();
  private opening = 0;
  private waiting: (() => void)[] = [];
  private cleared = false;

  constructor(
    private open: (file: TFile, ownerDocument: Document) => Promise<Paper>,
    /** The id a paper has now: it may have been stored under another since its PDF was opened (VaultLibrary.join). */
    private currentId: (workId: string) => string = (id) => id,
  ) {}

  /** Opens a PDF when it is its turn. */
  private async inTurn(file: TFile, ownerDocument: Document): Promise<Paper> {
    // (Whoever is done hands its place on, so nobody gets in between.)
    if (this.opening >= AT_ONCE) await new Promise<void>((go) => this.waiting.push(go));
    else this.opening++;
    try {
      if (this.cleared) throw new Error("Tourmaline was turned off");
      return await this.open(file, ownerDocument);
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.opening--;
    }
  }

  async use<T>(file: TFile, ownerDocument: Document, task: (paper: Paper) => Promise<T>): Promise<T> {
    const key = `${file.path}|${file.stat.size}|${file.stat.mtime}|${ownerDocument === document ? "" : "popout"}`;
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { paper: this.inTurn(file, ownerDocument), users: 0, timer: 0 };
      this.entries.set(key, entry);
    }
    const own = entry;
    own.users++;
    window.clearTimeout(own.timer);
    try {
      const { pdf, work } = await own.paper;
      return await task({ pdf, work: { ...work, workId: this.currentId(work.workId) } });
    } catch (err) {
      // One that couldn't be opened is tried again the next time.
      own.paper.catch(() => this.entries.get(key) === own && this.entries.delete(key));
      throw err;
    } finally {
      own.users--;
      if (own.users === 0 && this.entries.get(key) === own) {
        own.timer = window.setTimeout(() => {
          if (this.entries.get(key) === own) this.entries.delete(key);
          close(own);
        }, LINGER_MS);
      }
    }
  }

  /** Closes them all (the plugin is unloaded). */
  clear() {
    this.cleared = true;
    for (const entry of this.entries.values()) {
      window.clearTimeout(entry.timer);
      close(entry);
    }
    this.entries.clear();
  }
}

const close = (entry: Entry) => void entry.paper.then(({ pdf }) => pdf.loadingTask.destroy()).catch(() => undefined);
