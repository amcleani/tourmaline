import { Notice, SuggestModal, type App, type Plugin, type TFile, type WorkspaceLeaf } from "obsidian";
import type { Annotation } from "../../../src/annotations/types";
import { canvasLinks } from "./canvasLinks";
import { LinkIndex, type LinkingNote } from "./linkIndex";
import { highlightLink, linkAlias } from "./linkText";
import { highlightSubpath } from "./ref";

type Named = Pick<Annotation, "id" | "blockId">;

/** A note's name as people know it. */
export const noteName = (path: string) => path.replace(/^.*\//, "").replace(/\.md$/i, "");

const isCanvas = (path: string) => /\.canvas$/i.test(path);

/**
 * Links between notes and highlights: writing them, following them both
 * ways, and knowing which notes link to a highlight. The index is made the
 * first time it is asked for, from what Obsidian already has in memory (the
 * canvases follow, read from the vault), and then takes in one note at a
 * time, as Obsidian reads it again.
 */
export class HighlightLinks {
  private index: LinkIndex | null = null;
  /** The canvases there were when the index was made have been read. */
  private canvases: Promise<void> = Promise.resolve();
  private listeners = new Set<() => void>();
  private changes = 0;

  constructor(
    private app: App,
    private viewType: string,
  ) {}

  /** Follows the vault while the plugin is loaded. */
  watch(plugin: Plugin) {
    const { metadataCache, vault } = this.app;
    plugin.registerEvent(metadataCache.on("changed", (file, _text, cache) => this.changed(this.index?.set(file.path, cache))));
    plugin.registerEvent(metadataCache.on("deleted", (file) => this.changed(this.index?.set(file.path, null))));
    plugin.registerEvent(vault.on("rename", (file, oldPath) => this.changed(this.index?.rename(oldPath, file.path))));
    const read = ({ path }: { path: string }) => void (isCanvas(path) && this.readCanvas(path));
    plugin.registerEvent(vault.on("create", read));
    plugin.registerEvent(vault.on("modify", read));
    plugin.registerEvent(vault.on("delete", ({ path }) => void (isCanvas(path) && this.changed(this.index?.set(path, null)))));
  }

  private async readCanvas(path: string) {
    const { vault } = this.app;
    const file = this.index && vault.getFileByPath(path);
    if (!file) return;
    const { mtime } = file.stat;
    const text = await vault.cachedRead(file).catch(() => null);
    // Moved, deleted or written again meanwhile: that was read on its own, or is gone.
    if (text === null || vault.getFileByPath(file.path) !== file || file.stat.mtime !== mtime) return;
    this.changed(this.index?.set(file.path, canvasLinks(text)));
  }

  private changed(really: boolean | undefined) {
    if (!really) return;
    this.changes++;
    for (const l of this.listeners) l();
  }

  /** For useSyncExternalStore: which notes link to which highlights changed. */
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  version = () => this.changes;

  private made(): LinkIndex {
    if (this.index) return this.index;
    const index = (this.index = new LinkIndex());
    const { vault, metadataCache } = this.app;
    for (const file of vault.getMarkdownFiles()) index.set(file.path, metadataCache.getFileCache(file));
    this.canvases = (async () => {
      for (const { path } of vault.getFiles()) if (isCanvas(path)) await this.readCanvas(path);
    })();
    return index;
  }

  /** The notes and canvases that link to (or embed) a highlight or its exported block, as far as they have been read. */
  linking(a: Named): LinkingNote[] {
    return this.made().linking(a);
  }

  /** The same, once every canvas has been read. */
  async allLinking(a: Named): Promise<LinkingNote[]> {
    this.made();
    await this.canvases;
    return this.linking(a);
  }

  /** The Markdown of a link to a highlight (or an embed of it); null, after a notice, if Obsidian can't link to the file. */
  markdown(path: string, a: Named, pageLabel: string | null, embed: boolean): string | null {
    const file = this.app.vault.getFileByPath(path);
    if (!file) return null;
    const subpath = highlightSubpath(a);
    const alias = linkAlias(pageLabel === null ? file.basename : `${file.basename}, page ${pageLabel}`);
    // Where it will be pasted isn't known: from the vault's root, a link works in every note.
    const { fileManager, metadataCache } = this.app;
    const link = highlightLink({
      generated: fileManager.generateMarkdownLink(file, "", subpath, embed ? undefined : alias),
      path: metadataCache.fileToLinktext(file, ""),
      subpath,
      alias,
      embed,
    });
    if (link === null) new Notice(`Obsidian can't link to a file with # in its path. Rename ${file.path} first.`);
    return link;
  }

  /** Opens a PDF at a subpath: in the tab that has it, else in a new one. */
  async openPdf(file: TFile, subpath: string) {
    await this.show(file, this.viewType, { subpath });
  }

  /** Opens a note at its first link to a highlight. */
  async openNote({ path, line }: LinkingNote) {
    const file = this.app.vault.getFileByPath(path);
    if (file) await this.show(file, isCanvas(path) ? "canvas" : "markdown", line === null ? {} : { line });
  }

  private async show(file: TFile, viewType: string, eState: Record<string, unknown>) {
    const { workspace } = this.app;
    let open: WorkspaceLeaf | null = null;
    // (A tab not shown since Obsidian started has no view yet, only its state.)
    workspace.iterateAllLeaves((leaf) => {
      const { type, state } = leaf.getViewState();
      if (type === viewType && state?.file === file.path) open ??= leaf;
    });
    if (!open) return workspace.getLeaf("tab").openFile(file, { active: true, eState });
    const leaf: WorkspaceLeaf = open;
    await workspace.revealLeaf(leaf);
    workspace.setActiveLeaf(leaf, { focus: true });
    leaf.setEphemeralState({ ...eState, focus: true });
  }

  /** Opens the note linking to a highlight, asking which if there are several. */
  openLinking(a: Named) {
    const notes = this.linking(a);
    if (notes.length === 1) void this.openNote(notes[0]);
    else if (notes.length > 1) new LinkingNotePicker(this.app, notes, (note) => void this.openNote(note)).open();
  }
}

class LinkingNotePicker extends SuggestModal<LinkingNote> {
  constructor(
    app: App,
    private notes: LinkingNote[],
    private choose: (note: LinkingNote) => void,
  ) {
    super(app);
    this.setPlaceholder("Open which note linking to this highlight?");
  }

  getSuggestions(query: string) {
    const typed = query.trim().toLowerCase();
    return this.notes.filter((n) => n.path.toLowerCase().includes(typed));
  }

  renderSuggestion({ path }: LinkingNote, el: HTMLElement) {
    el.setText(path);
  }

  onChooseSuggestion(note: LinkingNote) {
    this.choose(note);
  }
}
