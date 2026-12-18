import { normalisePath } from "../notes/unresolved";

// Paths an export may read or write, as the desktop app's checks
// (src-tauri/src/vault.rs): plain ones inside the vault, out of hidden folders.

/** Whether a vault path is a plain one: no `..`, no drive, nothing hidden (.obsidian, .trash, .tourmaline). */
export const isPlainPath = (path: string): boolean =>
  path !== "" && !/[\\:]/.test(path) && path.split("/").every((part) => part !== "" && !part.startsWith("."));

export const isNotePath = (path: string): boolean => isPlainPath(path) && /\.md$/i.test(path);

/** The names Tourmaline gives area images (imageFileName). */
export const isImageName = (name: string): boolean => /^tourmaline-hl-[0-9a-z]{6}\.png$/.test(name);

/**
 * Where a file named in some settings is in the vault (`base`: the vault's
 * folder on disk, "" if it has none, as on a phone); null if outside it.
 * A relative path is from the vault.
 */
export function pathInVault(path: string, base: string): string | null {
  const plain = path.replace(/\\/g, "/");
  if (!/^([a-z]:)?\//i.test(plain)) return normalisePath(plain) || null;
  // (Windows paths: case doesn't matter.)
  const root = `${base.replace(/\\/g, "/").replace(/\/+$/, "")}/`;
  return base && plain.toLowerCase().startsWith(root.toLowerCase()) ? normalisePath(plain.slice(root.length)) || null : null;
}

/** What can't be in a note's name, for the file system or for links to it. */
const ILLEGAL = /[\\:*?"<>|#^[\]]/;

/** The note a typed name asks for (in `folder` unless it has one), with `.md`; null if it can't be one. */
export function newNotePath(typed: string, folder: string): string | null {
  const name = typed.trim().replace(/\.md$/i, "");
  if (!name || ILLEGAL.test(name) || name.split("/").some((part) => /^\s|[\s.]$/.test(part))) return null;
  const path = name.includes("/") || !folder || folder === "/" ? `${name.replace(/^\/+/, "")}.md` : `${folder}/${name}.md`;
  return isNotePath(path) ? path : null;
}
