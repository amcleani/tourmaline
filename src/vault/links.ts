// tourmaline:// links, which reopen Tourmaline at a paper, a page or a
// highlight: tourmaline://open?doc=<work id>&hl=<block id>&page=<n>.
// The work id names the paper whatever its file is called; the block id
// (the note's ^hl-… anchor) finds the highlight, and the paper too if the
// work id is unknown.

const WORK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BLOCK_ID = /^hl-[0-9a-z]{6}$/;

export interface ReaderLink {
  workId: string | null;
  blockId: string | null;
  /** 1-based page number. */
  page: number | null;
}

export function readerLink(workId: string, target: { blockId?: string; page?: number } = {}): string {
  const params = new URLSearchParams({ doc: workId });
  if (target.blockId) params.set("hl", target.blockId);
  if (target.page) params.set("page", String(target.page));
  return `tourmaline://open?${params}`;
}

const DOC_ID = /(tourmaline:\/\/open\?doc=)[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?=&)/g;
const OWN_LINK = /tourmaline:\/\/open\?doc=([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})&hl=(hl-[0-9a-z]{6})/g;

/**
 * Text with the paper's id left out of its links. The desktop app and the
 * Obsidian plugin have ids of their own for a paper, and either leads to
 * the highlight (by its block id), so texts that differ only there are the
 * same.
 */
export const withoutDocIds = (text: string) => text.replace(DOC_ID, "$1");

/** The paper's id in a section's links to its own highlights (`blockIds`); null if it has none. */
export function docIdIn(section: string, blockIds: { has(id: string): boolean }): string | null {
  for (const [, doc, block] of section.matchAll(OWN_LINK)) if (blockIds.has(block)) return doc;
  return null;
}

/** Reads a tourmaline:// link; null if it isn't one this version understands. */
export function parseReaderLink(url: string): ReaderLink | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  // Some launchers add a slash: tourmaline://open/?doc=…
  if (parsed.protocol !== "tourmaline:" || parsed.host !== "open" || !/^\/?$/.test(parsed.pathname)) return null;
  const doc = parsed.searchParams.get("doc");
  const hl = parsed.searchParams.get("hl")?.replace(/^\^/, "") ?? null;
  const page = Number(parsed.searchParams.get("page"));
  const link: ReaderLink = {
    workId: doc && WORK_ID.test(doc) ? doc.toLowerCase() : null,
    blockId: hl && BLOCK_ID.test(hl) ? hl : null,
    page: Number.isInteger(page) && page > 0 ? page : null,
  };
  return link.workId || link.blockId ? link : null;
}
