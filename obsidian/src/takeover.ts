import type { App, Component, TFile } from "obsidian";

/**
 * Taking over `.pdf` files and `![[x.pdf]]` embeds from Obsidian's own
 * viewer. Both registries are unofficial Obsidian internals, so they are
 * used only here, and anything they don't offer as expected leaves Obsidian's
 * viewer in place.
 */

export interface EmbedContext {
  app: App;
  containerEl: HTMLElement;
  sourcePath?: string;
  linktext?: string;
  displayMode?: boolean;
  showInline?: boolean;
  state?: unknown;
}

export type EmbedComponent = Component & { loadFile(): unknown };
export type EmbedCreator = (context: EmbedContext, file: TFile, subpath?: string) => EmbedComponent;

interface ViewRegistry {
  getTypeByExtension(extension: string): string | undefined;
  registerExtensions(extensions: string[], viewType: string): void;
  unregisterExtensions(extensions: string[]): void;
}

interface EmbedRegistry {
  embedByExtension: Record<string, EmbedCreator | undefined>;
  registerExtension(extension: string, creator: EmbedCreator): void;
  unregisterExtension(extension: string): void;
}

function registries(app: App): { views: ViewRegistry; embeds: EmbedRegistry } | null {
  const { viewRegistry: views, embedRegistry: embeds } = app as unknown as {
    viewRegistry?: Partial<ViewRegistry>;
    embedRegistry?: Partial<EmbedRegistry>;
  };
  const ok =
    typeof views?.getTypeByExtension === "function" &&
    typeof views.registerExtensions === "function" &&
    typeof views.unregisterExtensions === "function" &&
    typeof embeds?.registerExtension === "function" &&
    typeof embeds.unregisterExtension === "function" &&
    typeof embeds.embedByExtension === "object" &&
    embeds.embedByExtension !== null;
  return ok ? { views: views as ViewRegistry, embeds: embeds as EmbedRegistry } : null;
}

/**
 * Makes `viewType` open `.pdf` files and `creator` render PDF embeds. Returns
 * a function that gives both back to what had them before, or null (with
 * nothing changed) if the registries aren't there or refuse.
 */
export function takeOverPdf(app: App, viewType: string, creator: EmbedCreator): (() => void) | null {
  const r = registries(app);
  if (!r) return null;
  const { views, embeds } = r;
  const previousView = views.getTypeByExtension("pdf");
  const previousEmbed = embeds.embedByExtension.pdf;

  const restoreView = () => {
    if (views.getTypeByExtension("pdf") === viewType) views.unregisterExtensions(["pdf"]);
    if (previousView && !views.getTypeByExtension("pdf")) views.registerExtensions(["pdf"], previousView);
  };
  const restoreEmbed = () => {
    if (embeds.embedByExtension.pdf === creator) embeds.unregisterExtension("pdf");
    if (previousEmbed && !embeds.embedByExtension.pdf) embeds.registerExtension("pdf", previousEmbed);
  };

  try {
    if (previousView) views.unregisterExtensions(["pdf"]);
    views.registerExtensions(["pdf"], viewType);
  } catch {
    attempt(restoreView);
    return null;
  }
  try {
    if (previousEmbed) embeds.unregisterExtension("pdf");
    embeds.registerExtension("pdf", creator);
  } catch {
    attempt(restoreEmbed);
    attempt(restoreView);
    return null;
  }
  return () => {
    attempt(restoreEmbed);
    attempt(restoreView);
  };
}

/** Runs one step of giving PDFs back; a failing step doesn't stop the next. */
function attempt(step: () => void) {
  try {
    step();
  } catch {
    // The registry is in a state we don't know; nothing more to do.
  }
}
