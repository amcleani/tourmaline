import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { FileView, Scope, type TFile, type WorkspaceLeaf } from "obsidian";
import { READER_COMMANDS } from "./commands";
import { Reader, type ReaderHandle } from "./Reader";
import { parseSubpath } from "./subpath";
import type TourmalinePlugin from "./main";

export const VIEW_TYPE = "tourmaline-pdf";

/** A PDF in a tab of its own, shown by Tourmaline's viewer. */
export class TourmalineView extends FileView {
  private root: Root | null = null;
  /** The file's bytes and a key for this load (a rename re-renders without reloading). */
  private shown: { bytes: Uint8Array; key: number } | null = null;
  private loads = 0;
  reader: ReaderHandle | null = null;
  /** A page asked for (by a link) before the reader was there to take it. */
  private pendingPage: number | null = null;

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
    this.scope = new Scope(this.app.scope);
    for (const command of READER_COMMANDS) {
      for (const [modifiers, key] of command.keys ?? []) {
        this.scope.register(modifiers, key, () => {
          if (this.reader) command.run(this.reader);
          return false;
        });
      }
    }
  }

  async onLoadFile(file: TFile) {
    const bytes = new Uint8Array(await this.plugin.app.vault.readBinary(file));
    if (this.file !== file) return;
    this.shown = { bytes, key: ++this.loads };
    this.root?.unmount();
    this.root = createRoot(this.contentEl);
    this.renderReader();
  }

  async onRename(file: TFile) {
    await super.onRename(file);
    this.renderReader();
  }

  private renderReader() {
    const file = this.file;
    if (!this.root || !this.shown || !file) return;
    this.root.render(
      createElement(Reader, {
        key: this.shown.key,
        bytes: this.shown.bytes,
        name: file.basename,
        mode: "full",
        initial: this.plugin.places.get(file.path),
        onPlace: (place) => {
          if (this.file) this.plugin.places.set(this.file.path, place);
        },
        handleRef: (handle: ReaderHandle | null) => {
          this.reader = handle;
          if (handle && this.pendingPage !== null) {
            handle.goToPage(this.pendingPage);
            this.pendingPage = null;
          }
        },
      }),
    );
  }

  async onUnloadFile() {
    this.reader = null;
    this.pendingPage = null;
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

  /** Following a link `[[x.pdf#page=5]]` opens the file, then passes its subpath here. */
  setEphemeralState(state: unknown) {
    super.setEphemeralState(state);
    const subpath = (state as { subpath?: unknown } | null)?.subpath;
    const { page } = parseSubpath(typeof subpath === "string" ? subpath : null);
    if (page === undefined) return;
    if (this.reader) this.reader.goToPage(page);
    else this.pendingPage = page;
  }
}
