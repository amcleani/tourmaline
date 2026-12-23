import { renderNote } from "../notes/markdown";
import type { PageText } from "../pdf/search";

// What an answer points to in the paper: its page references become links,
// and its quotations are looked up in the paper's text, so that one that
// isn't there shows.

export interface QuotePlace {
  /** 0-based. */
  page: number;
  /** In the page's normalised text (buildPageText). */
  start: number;
  end: number;
}
/** Where each quotation stands; null for one that isn't in the text. */
export type Quotes = ReadonlyMap<string, QuotePlace | null>;

const QUOTE = /["“]([^"“”\n]{12,1500})["”]/g;
// "p. 12", "pp. 12–14", "pp. 3, 7 and 9". ("page 12" isn't one: Claude is told to write another work's pages so.)
const PAGES = /\bpp?\.\s*\d+(?:(?:\s*[–—-]\s*|\s*,\s*|\s+and\s+)\d+(?![\d.]))*/g;
/** A quotation of fewer words is a name or a turn of phrase. */
const LEAST_WORDS = 4;

const words = (text: string) => text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The quotations in an answer (Markdown) worth looking up. */
export function quotesIn(answer: string): string[] {
  const found = new Set<string>();
  // (Rendered to look only where text is: not in code, links or formulas.)
  renderNote(answer, (text) => {
    for (const m of text.matchAll(QUOTE)) if (words(m[1]) >= LEAST_WORDS) found.add(m[1]);
    return "";
  });
  return [...found];
}

/** The pages an answer names (0-based). */
export function pagesIn(answer: string): Set<number> {
  const pages = new Set<number>();
  for (const m of answer.matchAll(PAGES)) for (const n of m[0].matchAll(/\d+/g)) pages.add(Number(n[0]) - 1);
  return pages;
}

/** Puts links to the paper into a run of an answer's text; for NoteView's `decorate`. */
export function linkToPaper(pageCount: number, label: (page: number) => string, quotes: Quotes): (text: string) => string {
  const page = (n: number, text: string) => {
    if (n < 1 || n > pageCount) return escape(text);
    const printed = label(n - 1);
    const title = printed === String(n) ? `Go to page ${n}` : `Go to page ${printed} (${n})`;
    return `<a href="#" class="ask-link" data-page="${n - 1}" title="${escape(title)}">${escape(text)}</a>`;
  };
  const pages = (text: string) => {
    let out = "";
    let from = 0;
    for (const m of text.matchAll(PAGES)) {
      out += escape(text.slice(from, m.index));
      from = m.index + m[0].length;
      // The first link has the "p." too.
      out += m[0].replace(/^(pp?\.\s*)?(\d+)|([^\d]+)(\d+)/g, (_, p, first, between, next) =>
        first !== undefined ? page(Number(first), `${p ?? ""}${first}`) : escape(between) + page(Number(next), next),
      );
    }
    return out + escape(text.slice(from));
  };
  return (text) => {
    let out = "";
    let from = 0;
    for (const m of text.matchAll(QUOTE)) {
      const place = quotes.get(m[1]);
      if (place === undefined) continue;
      out += pages(text.slice(from, m.index));
      from = m.index + m[0].length;
      out += place
        ? `<a href="#" class="ask-link quote" data-quote="${escape(m[1])}" title="Show it on page ${escape(label(place.page))}">${escape(m[0])}</a>`
        : `<span class="ask-not-found" title="These words aren’t in the paper’s text as Tourmaline reads it">${escape(m[0])}<span class="visually-hidden"> (not found in the paper)</span></span>`;
    }
    return out + pages(text.slice(from));
  };
}

/** Only letters and digits count: spacing, hyphens, ligatures and quotation marks come out of a PDF in too many ways. */
function letters(text: string): { letters: string; at: number[] } {
  let out = "";
  const at: number[] = [];
  let i = 0;
  for (const c of text) {
    for (const l of c.normalize("NFKD").toLowerCase()) {
      if (/[\p{L}\p{N}]/u.test(l)) {
        out += l;
        for (let k = 0; k < l.length; k++) at.push(i);
      }
    }
    i += c.length;
  }
  return { letters: out, at };
}

/** A paper's text to look quotations up in. */
export class PaperText {
  private all = "";
  /** Where each page starts in `all`, and where its letters are in its text. */
  private pages: Array<{ from: number; at: number[] }> = [];

  constructor(pages: readonly Pick<PageText, "text">[]) {
    const parts: string[] = [];
    let from = 0;
    for (const { text } of pages) {
      const p = letters(text);
      this.pages.push({ from, at: p.at });
      parts.push(p.letters);
      from += p.letters.length;
    }
    this.all = parts.join("");
  }

  /** Whether there is text to speak of (a scan has none). */
  get readable(): boolean {
    return this.all.length > 100 * Math.min(this.pages.length, 5);
  }

  private pageOf(position: number): number {
    let low = 0;
    let high = this.pages.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (this.pages[mid].from <= position) low = mid;
      else high = mid - 1;
    }
    return low;
  }

  /**
   * Where a quotation stands: on one of the pages `near` if it is there, else
   * the first place. Words left out ("…") or put in ("[the]") are allowed for.
   */
  find(quote: string, near: ReadonlySet<number>): QuotePlace | null {
    const parts = quote
      .split(/…|\.{3}|\[[^\]]*\]/)
      .map((p) => letters(p).letters)
      .filter((p) => p.length > 1);
    if (parts.length === 0) return null;
    let found: QuotePlace | null = null;
    for (let start = this.all.indexOf(parts[0]); start !== -1; start = this.all.indexOf(parts[0], start + 1)) {
      let end = start + parts[0].length;
      let whole = true;
      for (const part of parts.slice(1)) {
        const next = this.all.indexOf(part, end);
        // What is left out isn't more than a page or so.
        if (next === -1 || next - end > 4000) {
          whole = false;
          break;
        }
        end = next + part.length;
      }
      if (!whole) continue;
      const page = this.pageOf(start);
      const { from, at } = this.pages[page];
      // One that goes on on the next page is shown as far as this one goes.
      const last = Math.min(end - from, at.length) - 1;
      const place = { page, start: at[start - from], end: at[last] + 1 };
      if (near.has(page)) return place;
      found ??= place;
    }
    return found;
  }
}
