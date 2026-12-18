import { finishRenderMath, loadMathJax, renderMath as obsidianRenderMath } from "obsidian";
// Types only: the desktop engine itself (MathJax 4) must stay out of the bundle.
import type { MathConfig } from "../../../src/math/engine";

export type { MathConfig, MathFont, TexNames } from "../../../src/math/engine";

// The plugin's math engine (obsidian/vite.config.ts puts it in place of
// src/math/engine.ts): formulas are drawn by Obsidian's own MathJax, so they
// look as in the user's notes, with whatever the vault's math plugins
// (obsidian-latex's preamble, latest-mathjax) put there. The preamble text
// is read only for `\` autocomplete (vaultPreamble.ts).

let preamble = "";
let generation = 0;
const listeners = new Set<() => void>();

/** Set by the plugin (at start and when the window regains focus); a change redraws formulas and completions. */
export function setPreamble(text: string) {
  if (text === preamble) return;
  preamble = text;
  generation++;
  for (const l of listeners) l();
}

export function mathGeneration(): number {
  return generation;
}

export function onMathChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Renders TeX to a new element with Obsidian's MathJax (errors drawn in the formula, as Obsidian does). */
export async function renderMath(tex: string, display: boolean): Promise<HTMLElement> {
  await loadMathJax();
  const out = obsidianRenderMath(tex, display);
  await finishRenderMath();
  // The glyphs are CSS; screen readers get the source.
  out.setAttribute("role", "img");
  out.setAttribute("aria-label", tex);
  return out;
}

export async function currentMathConfig(): Promise<MathConfig> {
  // Font and packages are Obsidian's business here; only the preamble is read.
  return { font: "tex", packages: [], preamble };
}

interface Handler {
  _configuration: Iterable<{ item: { map?: Map<string, unknown> } }>;
}

/** Every macro and environment Obsidian's MathJax knows now (the preamble's too), for autocomplete. */
export async function texNames(): Promise<{ macros: string[]; environments: string[] }> {
  await loadMathJax();
  const mathjax = (window as unknown as { MathJax?: { startup?: { document?: { inputJax?: unknown } } } }).MathJax;
  const jax = mathjax?.startup?.document?.inputJax;
  const tex = (Array.isArray(jax) ? jax : Object.values(jax ?? {})).find(
    (j: { name?: string }) => j?.name === "TeX",
  ) as { parseOptions?: { handlers?: Map<string, Handler> } } | undefined;
  const names = (kind: string) => {
    const out = new Set<string>();
    try {
      // SubHandler keeps its maps in a private list; each TokenMap has a `map`.
      const handler = tex?.parseOptions?.handlers?.get(kind);
      for (const { item } of handler?._configuration ?? []) for (const k of item.map?.keys() ?? []) out.add(k);
    } catch (err) {
      console.warn("Tourmaline: could not list TeX names", err);
    }
    return [...out].filter((n) => /^[a-zA-Z]+\*?$/.test(n)).sort();
  };
  return { macros: names("macro"), environments: names("environment") };
}
