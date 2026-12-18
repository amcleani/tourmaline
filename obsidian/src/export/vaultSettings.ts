import type { VaultSettings } from "../../../src/vault/notes";

// The Citations plugin's defaults, as in src-tauri/src/vault.rs.
const DEFAULT_NOTE_TITLE = "@{{citekey}}";
const DEFAULT_NOTE_FOLDER = "Reading notes";
const DEFAULT_NOTE_TEMPLATE =
  "---\ntitle: {{title}}\nauthors: {{authorString}}\n{{#if containerTitle}}publication: {{containerTitle}}\n{{/if}}year: {{year}}\n---\n\n";

/**
 * Where the vault keeps literature notes, the bibliography and attachments,
 * read exactly as the desktop app does (vault_settings in
 * src-tauri/src/vault.rs), or the two would export to different notes. Read
 * only. `citations.bibliography` is the path as the settings have it.
 */
export async function readVaultSettings(
  read: (path: string) => Promise<string | null>,
  configDir: string,
  name: string,
): Promise<VaultSettings> {
  const json = async (path: string): Promise<unknown> => {
    try {
      const text = await read(`${configDir}/${path}`);
      return text ? JSON.parse(text) : null;
    } catch {
      return null;
    }
  };
  const [app, data, enabled] = await Promise.all([
    json("app.json"),
    json("plugins/obsidian-citation-plugin/data.json"),
    json("community-plugins.json"),
  ]);
  const text = (from: unknown, key: string): string | null => {
    const v = from && typeof from === "object" ? (from as Record<string, unknown>)[key] : null;
    return typeof v === "string" ? v : null;
  };
  const trimSlashes = (s: string) => s.replace(/^\/+|\/+$/g, "");
  const format = text(app, "newLinkFormat");
  return {
    name,
    citations: {
      enabled: Array.isArray(enabled) && enabled.includes("obsidian-citation-plugin"),
      format: text(data, "citationExportFormat") ?? "csl-json",
      bibliography: text(data, "citationExportPath")?.trim() || null,
      noteTitleTemplate: text(data, "literatureNoteTitleTemplate") ?? DEFAULT_NOTE_TITLE,
      noteFolder: trimSlashes((text(data, "literatureNoteFolder") ?? DEFAULT_NOTE_FOLDER).replace(/\\/g, "/")),
      noteTemplate: text(data, "literatureNoteContentTemplate") ?? DEFAULT_NOTE_TEMPLATE,
    },
    attachmentFolder: trimSlashes(text(app, "attachmentFolderPath") ?? "") || null,
    strictLineBreaks: !!app && typeof app === "object" && (app as Record<string, unknown>).strictLineBreaks === true,
    newLinkFormat: format === "relative" || format === "absolute" ? format : "shortest",
  };
}
