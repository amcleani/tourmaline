/**
 * The Markdown of a link to (or embed of) a highlight. `generated` is what
 * Obsidian's generateMarkdownLink made, in the user's link format; `path` is
 * the file as that format names it. Obsidian doesn't escape names that
 * break its links, so those get a Markdown link with the name encoded.
 * Null if Obsidian can't link to the file at all: it takes the first `#` of
 * a link for the start of the subpath, however it is written.
 */
export function highlightLink({
  generated,
  path,
  subpath,
  alias,
  embed,
}: {
  generated: string;
  path: string;
  subpath: string;
  alias: string;
  embed: boolean;
}): string | null {
  if (path.includes("#")) return null;
  // (Some versions of Obsidian make an embed of a link to anything but a note.)
  let link = generated.replace(/^!/, "");
  const wiki = link.startsWith("[[");
  if (wiki ? /[[\]|^]/.test(path) : /[()<>[\]%]/.test(path)) {
    const encoded = encodeURI(path).replace(/\(/g, "%28").replace(/\)/g, "%29");
    link = `[${embed ? "" : alias}](${encoded}${subpath})`;
  }
  return embed ? `!${link}` : link;
}

/** A link's text: what would end it, or break its line, is left out. */
export const linkAlias = (text: string) => text.replace(/[[\]|\s]+/g, " ").trim();
