/** `a/b/../c` → `a/c`; null if it climbs out of the vault. */
export function normalisePath(path: string): string | null {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part !== "..") out.push(part);
    else if (out.pop() === undefined) return null;
  }
  return out.join("/");
}

/** Whether a link target names a note (no extension, or `.md`) rather than an attachment. */
function namesANote(target: string): boolean {
  const name = target.slice(target.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return true;
  const extension = name.slice(dot + 1);
  // "Dr. Smith" has no extension.
  return extension.toLowerCase() === "md" || /[^a-z0-9]/i.test(extension);
}

/**
 * The note names links use that no note has, most linked first, from
 * Obsidian's `unresolvedLinks` (by linking note, then target). The same rules
 * as the desktop app's index_vault (src-tauri/src/vault_index.rs): no
 * attachments, `./` and `../` from the linking note's folder, names
 * differing only in case counted as one.
 */
export function unresolvedNotes(
  links: Record<string, Record<string, number>>,
  notePaths: readonly string[],
): { name: string; count: number }[] {
  const known = new Set<string>();
  for (const path of notePaths) {
    const stem = path.replace(/\.md$/i, "").toLowerCase();
    known.add(stem);
    known.add(stem.slice(stem.lastIndexOf("/") + 1));
  }
  const counts = new Map<string, { name: string; count: number }>();
  for (const [source, targets] of Object.entries(links)) {
    const folder = source.slice(0, Math.max(source.lastIndexOf("/"), 0));
    for (const [target, n] of Object.entries(targets)) {
      if (!namesANote(target)) continue;
      const stem = target.replace(/\.md$/i, "");
      const name = /^\.\.?\//.test(stem) ? normalisePath(`${folder}/${stem}`) : stem.replace(/^\/+/, "");
      const key = name?.toLowerCase();
      if (!name || !key || known.has(key)) continue;
      const entry = counts.get(key);
      if (entry) entry.count += n;
      else counts.set(key, { name, count: n });
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1));
}
