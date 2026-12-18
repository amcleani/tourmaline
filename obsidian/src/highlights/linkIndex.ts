import { highlightRef } from "./ref";
import { parseSubpath } from "../subpath";

// Which notes link to which highlights, from Obsidian's metadata cache: a
// link to or embed of the PDF (`[[x.pdf#hl=hl-k3f9x2]]`) or of the
// highlight's exported block (`[[@Paper#^hl-k3f9x2]]`). Told by the
// highlight's id alone, so a link to another copy of the PDF counts too, and
// a renamed PDF or note changes nothing here. One note is read at a time,
// when Obsidian has read it again. Canvases count as notes; the metadata
// cache has nothing on them, so they are read (canvasLinks.ts).

interface CachedLink {
  link: string;
  position?: { start: { line: number } };
}

/** What is used of Obsidian's CachedMetadata. */
export interface NoteLinks {
  links?: CachedLink[];
  embeds?: CachedLink[];
  frontmatterLinks?: CachedLink[];
}

/** A note that links to a highlight. */
export interface LinkingNote {
  path: string;
  /** The line of its first link, null if that is in the properties (or a canvas). */
  line: number | null;
  count: number;
}

type Refs = Map<string, { line: number | null; count: number }>;

/** The highlight a link leads to, if it does. */
export function linkedHighlight(link: string): string | null {
  const hash = link.indexOf("#");
  if (hash === -1) return null;
  const block = /#\^(hl-[0-9a-z]{6})$/i.exec(link)?.[1];
  if (block) return highlightRef(block);
  return /\.pdf$/i.test(link.slice(0, hash).trim()) ? (parseSubpath(link.slice(hash)).highlight ?? null) : null;
}

function refsIn(note: NoteLinks | null): Refs {
  const refs: Refs = new Map();
  for (const { link, position } of [...(note?.links ?? []), ...(note?.embeds ?? []), ...(note?.frontmatterLinks ?? [])]) {
    const id = linkedHighlight(link);
    if (!id) continue;
    const line = position?.start.line ?? null;
    const known = refs.get(id);
    if (!known) refs.set(id, { line, count: 1 });
    else {
      known.count++;
      if (line !== null && (known.line === null || line < known.line)) known.line = line;
    }
  }
  return refs;
}

/** Whether the same highlights are linked, as often (lines move with every edit above them). */
const sameLinks = (a: Refs, b: Refs) => a.size === b.size && [...a].every(([id, r]) => b.get(id)?.count === r.count);

export class LinkIndex {
  private notes = new Map<string, Refs>();
  /** The notes of each highlight. */
  private of = new Map<string, Set<string>>();

  /** Takes in a note as it is now (null: gone). Whether what the sidebar shows may have changed. */
  set(path: string, note: NoteLinks | null): boolean {
    return this.put(path, refsIn(note));
  }

  private put(path: string, refs: Refs): boolean {
    const before: Refs = this.notes.get(path) ?? new Map();
    for (const id of before.keys()) {
      const notes = this.of.get(id);
      notes?.delete(path);
      if (notes?.size === 0) this.of.delete(id);
    }
    if (refs.size) this.notes.set(path, refs);
    else this.notes.delete(path);
    for (const id of refs.keys()) {
      const notes = this.of.get(id);
      if (notes) notes.add(path);
      else this.of.set(id, new Set([path]));
    }
    return !sameLinks(before, refs);
  }

  rename(from: string, to: string): boolean {
    const refs = this.notes.get(from);
    if (!refs) return false;
    this.put(from, new Map());
    this.put(to, refs);
    return true;
  }

  /** The notes linking to a highlight, by path. */
  linking(a: { id: string; blockId: string }): LinkingNote[] {
    const found = new Map<string, LinkingNote>();
    for (const id of new Set([a.blockId, a.id])) {
      for (const path of this.of.get(id) ?? []) {
        const { line, count } = this.notes.get(path)!.get(id)!;
        const known = found.get(path);
        if (!known) found.set(path, { path, line, count });
        else {
          known.count += count;
          if (line !== null && (known.line === null || line < known.line)) known.line = line;
        }
      }
    }
    return [...found.values()].sort((x, y) => x.path.localeCompare(y.path));
  }
}
