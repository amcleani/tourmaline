import { renderNote, type Decorate, type TextRun } from "../notes/markdown";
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

// "p. 12", "p. 12–14", "pp. 3, 7 and 9". ("page 12" isn't one: Claude is told to write another work's pages so.)
const PAGES = /\bp\.\s*\d+(?:\s*[–—-]\s*\d+)?(?!\d)|\bpp\.\s*\d+(?:(?:\s*[–—-]\s*|\s*,\s*(?:and\s+)?|\s+(?:and|&)\s+)\d+)*(?!\d)/g;
/** A quotation of fewer words is a name or a turn of phrase. */
const LEAST_WORDS = 4;
/** Stands for what isn't text (a formula, code, a link). */
const OTHER = "\ufffc";

const words = (text: string) => text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The quotations in a paragraph, marks and all: [from, to). Every pair counts, or a short one's closing mark would open the next. */
function quotations(text: string): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < text.length; i++) {
    const opens = text[i] === "“" || (text[i] === '"' && (i === 0 || /[\s([{—–/‘'\ufffc-]/.test(text[i - 1])));
    if (!opens) continue;
    let end = -1;
    for (let j = i + 1; j < text.length; j++) {
      if (text[i] === "“" ? text[j] === "”" : text[j] === '"' && !/[\s([]/.test(text[j - 1])) {
        end = j;
        break;
      }
    }
    if (end === -1) continue;
    out.push([i, end + 1]);
    i = end;
  }
  return out;
}

const worthLookingUp = (quote: string) => quote.length <= 1500 && !quote.includes(OTHER) && words(quote) >= LEAST_WORDS;

/** The runs of a paragraph as one text, and where each starts in it. */
function join(runs: readonly TextRun[]): { text: string; starts: number[] } {
  let text = "";
  const starts = runs.map((r) => {
    if (r.after === "other") text += OTHER;
    else if (r.after === "break") text += " ";
    const start = text.length;
    text += r.text;
    return start;
  });
  return { text, starts };
}

/** The quotations in an answer (Markdown) worth looking up. */
export function quotesIn(answer: string): string[] {
  const found = new Set<string>();
  // (Rendered to look only where text is: not in code, links or formulas.)
  renderNote(answer, (runs) => {
    const { text } = join(runs);
    for (const [from, to] of quotations(text)) {
      const quote = text.slice(from + 1, to - 1);
      if (worthLookingUp(quote)) found.add(quote);
    }
    return runs.map(() => "");
  });
  return [...found];
}

/** The pages an answer names (0-based). */
export function pagesIn(answer: string): Set<number> {
  const pages = new Set<number>();
  for (const m of answer.matchAll(PAGES)) for (const n of m[0].matchAll(/\d+/g)) pages.add(Number(n[0]) - 1);
  return pages;
}

/**
 * An answer with the page numbers printed in the paper, as a reader cites
 * them, for the ones Claude writes: a page's place in the file.
 */
export const withPrintedPages = (answer: string, pageCount: number, label: (page: number) => string): string =>
  answer.replace(PAGES, (pages) =>
    pages.replace(/\d+/g, (n) => (Number(n) >= 1 && Number(n) <= pageCount ? label(Number(n) - 1) : n)),
  );

interface Link {
  from: number;
  to: number;
  open: string;
  close: string;
  /** What is shown instead of the text there. */
  text?: string;
}

/** Puts links to the paper into an answer's text; for NoteView's `decorate`. */
export function linkToPaper(pageCount: number, label: (page: number) => string, quotes: Quotes): Decorate {
  const pageLinks = (text: string): Link[] =>
    [...text.matchAll(PAGES)].flatMap((m) =>
      [...m[0].matchAll(/\d+/g)].flatMap((n, i) => {
        const page = Number(n[0]);
        if (page < 1 || page > pageCount) return [];
        const printed = label(page - 1);
        // The first link has the "p." too.
        const from = i === 0 ? m.index : m.index + n.index;
        const to = m.index + n.index + n[0].length;
        return [
          {
            from,
            to,
            open: `<a href="#" class="ask-link" data-page="${page - 1}" title="${escape(printed === n[0] ? `Go to page ${printed}` : `Go to page ${printed}, the file’s page ${page}`)}">`,
            close: "</a>",
            text: text.slice(from, m.index + n.index) + printed,
          },
        ];
      }),
    );
  const quoteLinks = (text: string): Link[] =>
    quotations(text).flatMap(([from, to]) => {
      const quote = text.slice(from + 1, to - 1);
      const place = quotes.get(quote);
      if (place === undefined) return [];
      return place
        ? [{ from, to, open: `<a href="#" class="ask-link quote" data-quote="${escape(quote)}" title="Show it on page ${escape(label(place.page))}">`, close: "</a>" }]
        : [
            {
              from,
              to,
              open: `<span class="ask-not-found" title="Tourmaline doesn’t find these words in the paper’s text. Check them before you rely on them.">`,
              close: "</span>",
            },
          ];
    });

  return (runs) => {
    const { text, starts } = join(runs);
    const quoted = quoteLinks(text);
    const links = [...quoted, ...pageLinks(text).filter((p) => !quoted.some((q) => p.from < q.to && q.from < p.to))].sort((a, b) => a.from - b.from);
    return runs.map((run, i) => {
      const [start, end] = [starts[i], starts[i] + run.text.length];
      let out = "";
      let at = start;
      for (const l of links) {
        const [from, to] = [Math.max(l.from, start), Math.min(l.to, end)];
        if (from >= to) continue;
        // (One that goes on in the next run, over emphasis, is a link in each.)
        const whole = l.from >= start && l.to <= end;
        out += escape(text.slice(at, from)) + l.open + escape(whole && l.text !== undefined ? l.text : text.slice(from, to)) + l.close;
        at = to;
      }
      return out + escape(text.slice(at, end));
    });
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

/** So many letters are looked for to find where a quotation starts, or goes on after something in between. */
const HOLD = 12;
/** What may stand in the middle of a quoted sentence on the page: a note's number, a page's number and heading. */
const MAX_BETWEEN = 150;
const MAX_GAPS = 3;
/** What an ellipsis leaves out isn't more than a page or so. */
const MAX_LEFT_OUT = 4000;
const MAX_TRIES = 2000;

/** A paper's text to look quotations up in. */
export class PaperText {
  private all = "";
  /** Where each page starts in `all`, and where its letters are in its text. */
  private pages: Array<{ from: number; at: number[] }> = [];
  /**
   * Whether there is text to speak of on the pages. A scan has none, or only
   * a stamp on each: then no quotation can be said to be missing.
   */
  readonly readable: boolean;

  constructor(pages: readonly Pick<PageText, "text">[]) {
    const parts: string[] = [];
    let from = 0;
    let full = 0;
    for (const { text } of pages) {
      const p = letters(text);
      this.pages.push({ from, at: p.at });
      parts.push(p.letters);
      from += p.letters.length;
      if (p.letters.length > 300) full++;
    }
    this.all = parts.join("");
    this.readable = full > 0 && full >= pages.length / 3;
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

  /** Where the first of `hold`'s occurrences from `from` on is, before `limit`. */
  private next(hold: string, from: number, limit: number): number {
    if (limit >= this.all.length) return this.all.indexOf(hold, from);
    const i = this.all.slice(from, limit).indexOf(hold);
    return i === -1 ? -1 : from + i;
  }

  /** Where `part`, which starts at `start`, ends, if it is all there: with little in between at a few places. */
  private endOf(part: string, start: number): number | null {
    let i = 0;
    let at = start;
    for (let gaps = 0; ; gaps++) {
      while (i < part.length && part[i] === this.all[at]) {
        i++;
        at++;
      }
      if (i === part.length) return at;
      if (gaps === MAX_GAPS) return null;
      // The last letters may have matched the start of what is in between.
      let on = -1;
      for (let back = 0; back <= 3 && back <= i && on === -1; back++) {
        const hold = part.slice(i - back, i - back + HOLD);
        // (The very end is too short to tell where it goes on.)
        if (hold.length < 5) continue;
        on = this.next(hold, at - back, at - back + MAX_BETWEEN + hold.length);
        if (on !== -1) i -= back;
      }
      if (on === -1) return null;
      at = on;
    }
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
    const hold = parts[0].slice(0, HOLD);
    let tries = 0;
    for (let start = this.all.indexOf(hold); start !== -1 && tries < MAX_TRIES; start = this.all.indexOf(hold, start + 1), tries++) {
      let end = this.endOf(parts[0], start);
      for (const part of parts.slice(1)) {
        if (end === null) break;
        const from = this.next(part.slice(0, HOLD), end, end + MAX_LEFT_OUT);
        end = from === -1 ? null : this.endOf(part, from);
      }
      if (end === null) continue;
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
