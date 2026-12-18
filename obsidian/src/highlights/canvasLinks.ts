import { parser } from "@lezer/markdown";
import { mathSyntax } from "../../../src/notes/mathSyntax";
import { parseWikilink, wikilinkSyntax } from "../../../src/notes/wikilinks";
import type { NoteLinks } from "./linkIndex";

// The links in a canvas: Obsidian's metadata cache has none, so its JSON is
// read. A card shows a file, with a subpath (`"file": "x.pdf", "subpath":
// "#hl=hl-k3f9x2"`), or holds Markdown. Canvases come from anywhere: what
// isn't as expected is ignored.

const markdown = parser.configure([mathSyntax, wikilinkSyntax]);

const decoded = (url: string) => {
  try {
    return decodeURI(url);
  } catch {
    return url;
  }
};

/** The links and embeds in Markdown, as the metadata cache gives a note's. */
export function markdownLinks(text: string): string[] {
  const links: string[] = [];
  markdown.parse(text).iterate({
    enter: ({ name, from, to }) => {
      if (name === "Wikilink") {
        const { note, subpath } = parseWikilink(text.slice(from, to).replace(/^!?\[\[|\]\]$/g, ""));
        links.push(subpath === null ? note : `${note}#${subpath}`);
      } else if (name === "URL") links.push(decoded(text.slice(from, to).replace(/^<|>$/g, "")));
    },
  });
  return links;
}

/** Null if it names no highlight (most canvases, which then aren't even parsed). */
export function canvasLinks(json: string): NoteLinks | null {
  if (!/hl=|\^hl-/i.test(json)) return null;
  let canvas: unknown;
  try {
    canvas = JSON.parse(json);
  } catch {
    return null;
  }
  const nodes = (canvas as { nodes?: unknown } | null)?.nodes;
  if (!Array.isArray(nodes)) return null;
  const links = (nodes as unknown[]).flatMap((node) => {
    const { type, file, subpath, text } = (node ?? {}) as Record<string, unknown>;
    if (type === "file" && typeof file === "string" && typeof subpath === "string") return [file + subpath];
    return type === "text" && typeof text === "string" ? markdownLinks(text) : [];
  });
  return { links: links.map((link) => ({ link })) };
}
