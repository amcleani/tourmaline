import type { Annotation } from "../../../src/annotations/types";

// How a link names a highlight: `#hl=hl-k3f9x2`, by its block id. That is
// the id its exported block has in the literature note (`^hl-k3f9x2`) and
// the desktop app's links use (`tourmaline://open?…&hl=hl-k3f9x2`); it never
// changes, both apps share it, and it doesn't depend on the PDF's name,
// version or paper id. The annotation's full id, and a block id without its
// "hl-", are understood too.

const BLOCK_ID = /^hl-[0-9a-z]{6}$/;

/** One spelling for the ways a link may name a highlight. */
export function highlightRef(value: string): string {
  const ref = value.trim().toLowerCase().replace(/^\^/, "");
  return /^[0-9a-z]{6}$/.test(ref) ? `hl-${ref}` : ref;
}

type Named = Pick<Annotation, "id" | "blockId">;

export const isNamedBy = (a: Named, ref: string) => a.blockId === ref || a.id === ref;

/** The subpath of a link to it. (The store comes from outside: an odd block id isn't put in a note.) */
export const highlightSubpath = (a: Named) => `#hl=${BLOCK_ID.test(a.blockId) ? a.blockId : a.id}`;
