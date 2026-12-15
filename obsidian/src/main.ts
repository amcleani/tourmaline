import { Notice, Plugin, PluginSettingTab, Setting, type App, type MarkdownView, type TFile, type WorkspaceLeaf } from "obsidian";
import { TourmalineEmbed } from "./embed";
import { Places } from "./places";
import { setUpPdfJs, tearDownPdfJs } from "./pdfjs";
import { READER_COMMANDS } from "./commands";
import type { ReaderPlace } from "./Reader";
import { takeOverPdf, type EmbedCreator } from "./takeover";
import { TourmalineView, VIEW_TYPE } from "./view";
import "../../src/styles/pdfjs-text-layer.css";
import "../../src/styles/app.css";
import "./styles.css";

interface Settings {
  /** Tourmaline's viewer opens PDF files and embeds (else Obsidian's own). */
  replaceViewer: boolean;
}

const DEFAULT_SETTINGS: Settings = { replaceViewer: true };

interface Data {
  settings?: Partial<Settings>;
  places?: Record<string, ReaderPlace>;
}

/** Obsidian's own view type for PDFs. */
const OBSIDIAN_PDF_VIEW = "pdf";

export default class TourmalinePlugin extends Plugin {
  settings: Settings = DEFAULT_SETTINGS;
  places!: Places;
  /** Gives PDFs back to Obsidian's viewer; set while Tourmaline's has them. */
  private release: (() => void) | null = null;

  async onload() {
    const data = ((await this.loadData()) ?? {}) as Data;
    this.settings = { ...DEFAULT_SETTINGS, ...data.settings };
    this.places = new Places(data.places, () => void this.save());
    setUpPdfJs();

    this.registerView(VIEW_TYPE, (leaf) => new TourmalineView(leaf, this));
    this.addSettingTab(new TourmalineSettingTab(this.app, this));
    this.addReaderCommands();
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => this.places.rename(oldPath, file.path)));
    this.registerEvent(this.app.vault.on("delete", (file) => this.places.delete(file.path)));

    // Before the workspace is restored, so embeds in the first notes shown are ours too.
    this.applyViewerSetting(false);
    this.app.workspace.onLayoutReady(() => this.switchOpenPdfs());
  }

  onunload() {
    this.places.flush();
    this.giveBack();
    tearDownPdfJs();
  }

  async save() {
    const data: Data = { settings: this.settings, places: this.places.toJSON() };
    await this.saveData(data);
  }

  async setReplaceViewer(on: boolean) {
    this.settings.replaceViewer = on;
    await this.save();
    this.applyViewerSetting(true);
  }

  private embedCreator: EmbedCreator = (context, file: TFile, subpath) =>
    new TourmalineEmbed(this, context, file, subpath);

  /** Takes PDFs over, or gives them back, as the setting says; `now`: also the open ones. */
  private applyViewerSetting(now: boolean) {
    if (this.settings.replaceViewer && !this.release) {
      this.release = takeOverPdf(this.app, VIEW_TYPE, this.embedCreator);
      if (!this.release) new Notice("Tourmaline couldn't take over PDFs from Obsidian's viewer, which stays in use.");
    } else if (!this.settings.replaceViewer && this.release) {
      this.giveBack();
      return;
    }
    if (now) this.switchOpenPdfs();
  }

  private giveBack() {
    if (!this.release) return;
    this.release();
    this.release = null;
    this.switchOpenPdfs();
  }

  /** Shows the PDFs already open (in tabs and in reading-view embeds) in whichever viewer has them now. */
  private switchOpenPdfs() {
    const [from, to] = this.release ? [OBSIDIAN_PDF_VIEW, VIEW_TYPE] : [VIEW_TYPE, OBSIDIAN_PDF_VIEW];
    for (const leaf of this.app.workspace.getLeavesOfType(from)) void switchLeaf(leaf, to);
    this.app.workspace.iterateAllLeaves((leaf) => {
      const view = leaf.view as Partial<MarkdownView>;
      if (view.getViewType?.() === "markdown" && view.getMode?.() === "preview") view.previewMode?.rerender(true);
    });
  }

  private addReaderCommands() {
    for (const command of READER_COMMANDS) {
      this.addCommand({
        id: command.id,
        name: command.name,
        checkCallback: (checking) => {
          const reader = this.app.workspace.getActiveViewOfType(TourmalineView)?.reader;
          if (!reader) return false;
          if (!checking) command.run(reader);
          return true;
        },
      });
    }
  }
}

async function switchLeaf(leaf: WorkspaceLeaf, type: string) {
  const state = leaf.getViewState();
  if (state.type === type) return;
  await leaf.setViewState({ ...state, type });
}

class TourmalineSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private plugin: TourmalinePlugin,
  ) {
    super(app, plugin);
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();
    new Setting(containerEl)
      .setName("Open PDFs in Tourmaline")
      .setDesc("Tourmaline's viewer shows PDF files and PDF embeds. Off: Obsidian's own PDF viewer shows them.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.replaceViewer).onChange((on) => void this.plugin.setReplaceViewer(on)),
      );
  }
}
