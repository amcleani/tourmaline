import { parseFrontMatterAliases, type App } from "obsidian";
import type { LinkFormat, VaultIndex } from "../../../src/notes/wikilinks";
import { unresolvedNotes } from "./unresolved";

/**
 * The vault's notes for `[[` autocomplete, as the desktop app's vault_index
 * (src-tauri/src/vault_index.rs) gives them, from Obsidian's metadata cache:
 * every note outside hidden folders with its aliases, headings and block
 * IDs, and the link targets no note matches, most linked first.
 */
export function buildVaultIndex(app: App): VaultIndex {
  const notes = app.vault
    .getMarkdownFiles()
    .filter((f) => !f.path.split("/").some((part) => part.startsWith(".")))
    .map((f) => {
      const cache = app.metadataCache.getFileCache(f);
      return {
        path: f.path,
        aliases: parseFrontMatterAliases(cache?.frontmatter ?? null) ?? [],
        headings: (cache?.headings ?? []).map((h) => ({ level: h.level, text: h.heading })),
        blocks: Object.keys(cache?.blocks ?? {}),
      };
    });
  return { notes, unresolved: unresolvedNotes(app.metadataCache.unresolvedLinks, notes.map((n) => n.path)) };
}

/** Obsidian's "New link format" (Files and links). */
export function linkFormat(app: App): LinkFormat {
  const value = (app.vault as unknown as { getConfig?: (key: string) => unknown }).getConfig?.("newLinkFormat");
  return value === "relative" || value === "absolute" ? value : "shortest";
}
