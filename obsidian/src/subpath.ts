/**
 * What a link or embed's subpath asks for: `#page=3`, `#height=400`, or both
 * (`#page=3&height=400`), as Obsidian's own PDF viewer reads them.
 */
export interface Subpath {
  /** 0-based page. */
  page?: number;
  /** An embed's height in CSS pixels. */
  height?: number;
}

export function parseSubpath(subpath: string | undefined | null): Subpath {
  const out: Subpath = {};
  if (!subpath) return out;
  for (const part of subpath.replace(/^#/, "").split("&")) {
    const [key, value = ""] = part.split("=");
    const n = Number(value.trim());
    if (!Number.isFinite(n) || value.trim() === "") continue;
    if (key.trim() === "page" && n >= 1) out.page = Math.floor(n) - 1;
    if (key.trim() === "height" && n > 0) out.height = n;
  }
  return out;
}
