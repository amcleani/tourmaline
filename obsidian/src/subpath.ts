import { highlightRef } from "./highlights/ref";

/**
 * What a link or embed's subpath asks for: `#page=3`, `#height=400`, or both
 * (`#page=3&height=400`), as Obsidian's own PDF viewer reads them, and
 * `#hl=hl-k3f9x2`, a highlight (highlights/ref.ts). Subpaths come from notes:
 * anything else in them is ignored.
 */
export interface Subpath {
  /** 0-based page. */
  page?: number;
  /** An embed's height in CSS pixels. */
  height?: number;
  /** The highlight, as `highlightRef` writes it (it may not exist). */
  highlight?: string;
}

export function parseSubpath(subpath: string | undefined | null): Subpath {
  const out: Subpath = {};
  if (!subpath) return out;
  for (const part of subpath.replace(/^#/, "").split("&")) {
    const [key, value = ""] = part.split("=").map((s) => s.trim());
    if (value === "") continue;
    if (key === "hl") {
      out.highlight = highlightRef(value);
      continue;
    }
    const n = Number(value);
    if (!Number.isFinite(n)) continue;
    if (key === "page" && n >= 1) out.page = Math.floor(n) - 1;
    if (key === "height" && n > 0) out.height = n;
  }
  return out;
}
