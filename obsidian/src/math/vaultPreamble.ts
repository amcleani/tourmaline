import { normalisePath } from "../notes/unresolved";

/** As the desktop app: a larger file isn't a preamble. */
const MAX_PREAMBLE_BYTES = 1024 * 1024;

/**
 * The vault's math preamble, as the desktop app reads it (math_settings in
 * src-tauri/src/vault.rs): latest-mathjax's inline preamble and its
 * preambleFile, then obsidian-latex's preamblePath (preamble.sty unless
 * set), each only while that plugin is enabled. Read only, for `\`
 * autocomplete: the formulas themselves are drawn by Obsidian's MathJax,
 * which those plugins have already given the macros.
 *
 * `read` gives a vault file's text (null if there is none, or it is larger
 * than `maxBytes`); `configDir` is the vault's `.obsidian`. The plugins'
 * settings name the files, so a path that leaves the vault isn't read.
 */
export async function readVaultPreamble(
  read: (path: string, maxBytes?: number) => Promise<string | null>,
  configDir: string,
): Promise<string> {
  const json = async (path: string): Promise<Record<string, unknown> | null> => {
    try {
      const text = await read(path);
      return text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };
  const enabled = await json(`${configDir}/community-plugins.json`);
  const isEnabled = (id: string) => Array.isArray(enabled) && enabled.includes(id);
  const setting = (data: Record<string, unknown> | null, key: string) => {
    const v = data?.[key];
    return typeof v === "string" && v.trim() ? v : null;
  };
  const parts: string[] = [];
  const addFile = async (path: string) => {
    const inVault = /^[a-z]:/i.test(path) ? null : normalisePath(path.replace(/\\/g, "/"));
    if (!inVault) {
      console.warn(`Tourmaline: the math preamble ${path} isn't in the vault, so it wasn't read`);
      return;
    }
    const text = await read(inVault, MAX_PREAMBLE_BYTES).catch(() => null);
    if (text !== null) parts.push(text);
  };
  if (isEnabled("latest-mathjax")) {
    const data = await json(`${configDir}/plugins/latest-mathjax/data.json`);
    const inline = setting(data, "preamble");
    if (inline) parts.push(inline);
    const file = setting(data, "preambleFile");
    if (file) await addFile(file);
  }
  if (isEnabled("obsidian-latex")) {
    const data = await json(`${configDir}/plugins/obsidian-latex/data.json`);
    await addFile(setting(data, "preamblePath") ?? "preamble.sty");
  }
  return parts.map((p) => `${p}\n`).join("");
}
