import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { FileView, Scope, type TFile, type WorkspaceLeaf } from "obsidian";
import { READER_COMMANDS } from "./commands";
import { Reader, type ReaderHandle } from "./Reader";
import { parseSubpath, type Subpath } from "./subpath";
import type { Identity } from "../../src/store/vaultLibrary";
import type TourmalinePlugin from "./main";

export const VIEW_TYPE = "tourmaline-pdf";

/** A PDF in a tab of its own, shown by Tourmaline's viewer. */
export class TourmalineView extends FileView {
  private root: Root | null = null;
  /** The file's bytes, which paper it is, and a key for this load (a rename re-renders without reloading). */
  private shown: { bytes: Uint8Array; work: Identity | null; key: number } | null = null;
  private loads = 0;
  reader: ReaderHandle | null = null;
  /** Where a link led before the reader was there to take it. */
  private pending: Subpath | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private plugin: TourmalinePlugin,
  ) {
    super(leaf);
    this.navigation = true;
  }

  getViewType() {
    return VIEW_TYPE;
  }

  getIcon() {
    return "file-text";
  }

  canAcceptExtension(extension: string) {
    return extension === "pdf";
  }

  onload() {
    super.onload();
    this.contentEl.addClass("tourmaline", "tourmaline-view");
    // The file replaced on disk (a new version, another download): show what is there now.
    this.registerEvent(
      this.app.vault.on("modify", (changed) => {
        if (changed === this.file) void this.onLoadFile(this.file);
      }),
    );
    // Moved to or from a pop-out window: the reader listens to its window and
    // draws its glyphs for that document, so it starts again (at its place).
    this.register(this.contentEl.onWindowMigrated(() => void (this.file && this.onLoadFile(this.file))));
    this.scope = new Scope(this.app.scope);
    for (const command of READER_COMMANDS) {
      for (const [modifiers, key] of command.scopeKeys ?? []) {
        this.scope.register(modifiers, key, () => {
          if (!this.reader) return false;
          // (Left to Obsidian if it can't run now.)
          if (command.when && !command.when(this.reader)) return;
          command.run(this.reader);
          return false;
        });
      }
    }
  }

  async onLoadFile(file: TFile) {
    const bytes = new Uint8Array(await this.plugin.app.vault.readBinary(file));
    // Before pdf.js takes the bytes over.
    const work = await this.plugin.identify(file, bytes);
    if (this.file !== file) return;
    this.shown = { bytes, work, key: ++this.loads };
    this.root?.unmount();
    this.root = createRoot(this.contentEl);
    this.renderReader();
  }

  async onRename(file: TFile) {
    await super.onRename(file);
    this.renderReader();
  }

  /** Draws the reader again with the current name and settings (it keeps its document and place). */
  renderReader() {
    const file = this.file;
    if (!this.root || !this.shown || !file) return;
    this.root.render(
      createElement(Reader, {
        key: this.shown.key,
        bytes: this.shown.bytes,
        name: file.basename,
        path: file.path,
        work: this.shown.work,
        checkText: this.plugin.checkText,
        history: this.plugin.history,
        mode: "full",
        sidebarOpen: this.plugin.settings.sidebarOpen,
        onSidebarOpen: (open: boolean) => void this.plugin.setSidebarOpen(open),
        tabScope: this.scope,
        exporting: this.plugin.exporting,
        focusPreferences: this.plugin.focus,
        links: this.plugin.links,
        onError: this.plugin.reportError,
        initial: this.plugin.places.get(file.path),
        onPlace: (place) => {
          if (this.file) this.plugin.places.set(this.file.path, place);
        },
        handleRef: (handle: ReaderHandle | null) => {
          this.reader = handle;
          if (handle && this.pending) {
            handle.goTo(this.pending);
            this.pending = null;
          }
        },
      }),
    );
  }

  async onUnloadFile() {
    this.reader = null;
    this.pending = null;
    this.shown = null;
    this.root?.unmount();
    this.root = null;
    this.contentEl.empty();
    this.plugin.places.flush();
  }

  async onClose() {
    this.reader = null;
    this.root?.unmount();
    this.root = null;
  }

  /** Following a link `[[x.pdf#page=5]]` or `[[x.pdf#hl=…]]` opens the file, then passes its subpath here. */
  setEphemeralState(state: unknown) {
    super.setEphemeralState(state);
    // Obsidian made this the active tab (Ctrl+Tab, a link followed from another
    // pane): the keys go to the pages, unless something here has them already.
    const { contentEl } = this;
    if ((state as { focus?: unknown } | null)?.focus && !contentEl.contains(contentEl.ownerDocument.activeElement)) this.reader?.focus();
    const subpath = (state as { subpath?: unknown } | null)?.subpath;
    const target = parseSubpath(typeof subpath === "string" ? subpath : null);
    if (target.page === undefined && !target.highlight) return;
    if (this.reader) this.reader.goTo(target);
    else this.pending = target;
  }
}
