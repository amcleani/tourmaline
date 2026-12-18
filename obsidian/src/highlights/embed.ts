import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Component, type TFile } from "obsidian";
import type { EmbedContext } from "../takeover";
import type TourmalinePlugin from "../main";
import { HighlightPassage } from "./passage";
import { PassageView } from "./PassageView";

/**
 * How long an embed may hold up Obsidian's export of the note to PDF, which
 * waits for every embed (all at the same time): a PDF that can't be read is
 * then left out, as the words it has instead.
 */
export const PRINT_WAIT_MS = 30_000;

/** `![[x.pdf#hl=…]]` in a note: that passage only (a whole PDF's embed is TourmalineEmbed). */
export class HighlightEmbed extends Component {
  private root: Root | null = null;
  private box: HTMLElement | null = null;
  private drawings = 0;
  /** While Obsidian waits for it to be drawn, to print it. */
  private printed: (() => void) | null = null;

  constructor(
    private plugin: TourmalinePlugin,
    private context: EmbedContext,
    private file: TFile,
    private subpath: string,
    private ref: string,
  ) {
    super();
  }

  onload() {
    // Another version of the PDF: draw what is there now.
    this.registerEvent(this.plugin.app.vault.on("modify", (changed) => changed === this.file && this.draw()));
  }

  /** Obsidian's Export to PDF prints what is there when this is done, from a window nobody sees. */
  loadFile(): Promise<void> | void {
    if (!this.box) {
      this.box = this.context.containerEl.createDiv({ cls: "tourmaline tourmaline-passage-embed" });
      this.root = createRoot(this.box);
      // Moved to or from a pop-out window, which draws text differently (loadPdf).
      this.register(this.box.onWindowMigrated(() => this.draw()));
    }
    if (!this.context.containerEl.closest(".print")) return this.draw();
    return new Promise<void>((resolve) => {
      const timer = window.setTimeout(() => this.printed?.(), PRINT_WAIT_MS);
      this.printed = () => {
        window.clearTimeout(timer);
        this.printed = null;
        resolve();
      };
      this.draw();
    });
  }

  private draw() {
    const { box, root, plugin, file } = this;
    if (!box || !root) return;
    root.render(
      createElement(PassageView, {
        key: ++this.drawings,
        source: new HighlightPassage(plugin.papers, file, this.ref, () => box.ownerDocument),
        name: file.basename,
        onPrinted: this.printed ? () => this.printed?.() : undefined,
        onOpen: () =>
          plugin.links
            .openPdf(file, this.subpath)
            .catch((err: unknown) => plugin.reportError(`Could not open ${file.path}`, err)),
      }),
    );
  }

  onunload() {
    this.printed?.();
    this.root?.unmount();
    this.root = null;
    this.box?.remove();
    this.box = null;
  }
}
