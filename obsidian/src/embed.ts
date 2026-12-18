import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Component, type TFile } from "obsidian";
import { Reader } from "./Reader";
import { parseSubpath } from "./subpath";
import type { EmbedContext } from "./takeover";
import type TourmalinePlugin from "./main";

/** Obsidian's own PDF embeds are this tall unless `#height=` says otherwise. */
const DEFAULT_HEIGHT = 600;

/** `![[x.pdf]]` in a note: the pages only, without toolbar or side panels. */
export class TourmalineEmbed extends Component {
  private root: Root | null = null;
  private box: HTMLElement | null = null;
  private unloaded = false;

  constructor(
    private plugin: TourmalinePlugin,
    private context: EmbedContext,
    private file: TFile,
    private subpath: string | undefined,
  ) {
    super();
  }

  async loadFile() {
    const { page, height } = parseSubpath(this.subpath);
    const box = (this.box ??= this.context.containerEl.createDiv({ cls: "tourmaline tourmaline-embed" }));
    box.style.height = `${height ?? DEFAULT_HEIGHT}px`;
    const bytes = new Uint8Array(await this.plugin.app.vault.readBinary(this.file));
    // Before pdf.js takes the bytes over.
    const work = await this.plugin.identify(this.file, bytes);
    if (this.unloaded) return;
    this.root?.unmount();
    this.root = createRoot(box);
    const file = this.file;
    this.root.render(
      createElement(Reader, {
        bytes,
        name: file.basename,
        path: file.path,
        work,
        checkText: this.plugin.checkText,
        history: this.plugin.history,
        links: this.plugin.links,
        onError: this.plugin.reportError,
        mode: "embed",
        initial: { anchor: page !== undefined ? { page, fraction: 0 } : null },
        onOpen: (at: number) =>
          void this.plugin.app.workspace.openLinkText(`${file.path}#page=${at + 1}`, this.context.sourcePath ?? "", "tab"),
      }),
    );
  }

  onunload() {
    this.unloaded = true;
    this.root?.unmount();
    this.root = null;
    this.box?.remove();
    this.box = null;
  }
}
