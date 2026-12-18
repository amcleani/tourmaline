import { Notice, Plugin, PluginSettingTab, Setting, TFile, type App, type MarkdownView, type WorkspaceLeaf } from "obsidian";
import { AnnotationHistory } from "../../src/annotations/useAnnotations";
import { onLibraryChange, setLibraryBackend, setNoteBackend } from "../../src/platform";
import { ExportStore } from "../../src/store/exportStore";
import { textSample } from "../../src/annotations/version";
import { loadPdf } from "../../src/pdf/loader";
import { sha256Hex } from "../../src/util/hash";
import { pluginExports, setSharedExports } from "../../src/vault/exportRecords";
import { TourmalineEmbed } from "./embed";
import { Exporting } from "./export/exporting";
import { noteBackend } from "./export/noteBackend";
import { FocusPreferences } from "./focusSettings";
import { HighlightEmbed } from "./highlights/embed";
import { HighlightLinks } from "./highlights/links";
import { Papers } from "./highlights/papers";
import { setHostApp } from "./host";
import { setPreamble } from "./math/engine";
import { readVaultPreamble } from "./math/vaultPreamble";
import { adapterFs } from "./store/fs";
import { VaultLibrary, type Identity } from "../../src/store/vaultLibrary";
import { Places } from "./places";
import { setUpPdfJs, tearDownPdfJs } from "./pdfjs";
import { READER_COMMANDS } from "./commands";
import type { ReaderPlace } from "./Reader";
import { parseSubpath } from "./subpath";
import { takeOverPdf, type EmbedCreator } from "./takeover";
import { TourmalineView, VIEW_TYPE } from "./view";
import "../../src/styles/pdfjs-text-layer.css";
import "../../src/styles/app.css";
import "./styles.css";

interface Settings {
  /** Tourmaline's viewer opens PDF files and embeds (else Obsidian's own). */
  replaceViewer: boolean;
  /** PDF tabs show the annotations sidebar. */
  sidebarOpen: boolean;
}

const DEFAULT_SETTINGS: Settings = { replaceViewer: true, sidebarOpen: true };

interface Data {
  settings?: Partial<Settings>;
  places?: Record<string, ReaderPlace>;
  /** The notes chosen to export papers to, by work id. */
  exportFiles?: Record<string, string>;
  /** Focus mode's settings (FocusPreferences). */
  focus?: unknown;
}

/** Obsidian's own view type for PDFs. */
const OBSIDIAN_PDF_VIEW = "pdf";

export default class TourmalinePlugin extends Plugin {
  settings: Settings = DEFAULT_SETTINGS;
  places!: Places;
  focus!: FocusPreferences;
  /** Annotations and categories, kept in the vault's `.tourmaline/` folder. */
  library!: VaultLibrary;
  /** Exporting annotations into the vault's notes. */
  exporting!: Exporting;
  /** Links between notes and highlights. */
  links!: HighlightLinks;
  /** PDFs opened for embeds of their highlights. */
  readonly papers = new Papers(async (file, ownerDocument) => {
    const bytes = new Uint8Array(await this.app.vault.readBinary(file));
    // Before pdf.js takes the bytes over.
    const work = await this.identify(file, bytes);
    if (!work) throw new Error("its annotations could not be read");
    const pdf = await loadPdf(bytes, ownerDocument);
    try {
      return { pdf, work: await this.checkText(work, file.path, await textSample(pdf).catch(() => "")) };
    } catch (err) {
      void pdf.loadingTask.destroy();
      throw err;
    }
  }, (id) => this.library.currentId(id));
  /** Undo history shared by every view of a paper (its tab and its embeds). */
  readonly history = new AnnotationHistory();
  /** Each PDF's SHA-256 by path, with the size and time it was read at: notes re-render embeds often. */
  private hashes = new Map<string, { size: number; mtime: number; hash: string }>();
  /** Gives PDFs back to Obsidian's viewer; set while Tourmaline's has them. */
  private release: (() => void) | null = null;

  async onload() {
    const data = ((await this.loadData()) ?? {}) as Data;
    this.settings = { ...DEFAULT_SETTINGS, ...data.settings };
    this.places = new Places(data.places, () => void this.save());
    this.focus = new FocusPreferences(data.focus, () => void this.save());
    setUpPdfJs();
    setHostApp(this.app);
    const fs = adapterFs(this.app.vault.adapter);
    const warn = (message: string) => {
      console.warn(`Tourmaline: ${message}`);
      new Notice(`Tourmaline: ${message}`, 0);
    };
    this.library = new VaultLibrary(fs, Date.now, warn);
    setLibraryBackend(this.library);
    this.register(onLibraryChange((c) => c.kind === "joined" && this.focus.joined(c.from, c.to)));
    const exports = new ExportStore(fs, Date.now, warn);
    this.exporting = new Exporting(this.app, exports, data.exportFiles, () => void this.save());
    setSharedExports(pluginExports(exports));
    setNoteBackend(noteBackend(this.app));

    this.links = new HighlightLinks(this.app, VIEW_TYPE);
    this.links.watch(this);

    this.registerView(VIEW_TYPE, (leaf) => new TourmalineView(leaf, this));
    this.addSettingTab(new TourmalineSettingTab(this.app, this));
    this.addReaderCommands();
    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        this.places.rename(oldPath, file.path);
        const hash = this.hashes.get(oldPath);
        this.hashes.delete(oldPath);
        if (hash) this.hashes.set(file.path, hash);
        this.exporting.renamed(oldPath, file.path).catch((err) => this.reportError(`Could not record that ${oldPath} moved`, err));
        if (file instanceof TFile && file.extension === "pdf") {
          this.library.rename(oldPath, file.path).catch((err) => this.reportError(`Could not record that ${oldPath} moved`, err));
        }
      }),
    );
    this.registerEvent(
      this.app.vault.on("delete", (file) => {
        this.places.delete(file.path);
        this.hashes.delete(file.path);
      }),
    );
    // Another program or device may have changed the store, or the preamble, meanwhile.
    this.registerDomEvent(window, "focus", () => {
      this.refreshLibrary();
      this.exporting.look();
      void this.readPreamble();
    });
    this.registerEvent(
      this.app.workspace.on("window-open", (_win, popout) =>
        this.registerDomEvent(popout, "focus", () => {
          this.refreshLibrary();
          this.exporting.look();
        }),
      ),
    );
    this.register(() => window.clearTimeout(this.secondLook));
    void this.readPreamble();

    // Before the workspace is restored, so embeds in the first notes shown are ours too.
    this.applyViewerSetting(false);
    this.app.workspace.onLayoutReady(() => this.switchOpenPdfs());
  }

  onunload() {
    this.places.flush();
    this.giveBack();
    this.papers.clear();
    tearDownPdfJs();
    setLibraryBackend(null);
    setNoteBackend(null);
    setSharedExports(null);
    setHostApp(null);
  }

  private secondLook = 0;
  /** Takes in what changed in the store, and looks again shortly: the app just left may still be writing. */
  private refreshLibrary() {
    void this.library.refresh();
    window.clearTimeout(this.secondLook);
    this.secondLook = window.setTimeout(() => void this.library.refresh(), 1500);
  }

  /** The vault's math preamble, for `\` autocomplete in notes (read only). */
  private async readPreamble() {
    const adapter = this.app.vault.adapter;
    const read = async (path: string, maxBytes = Infinity) => {
      const stat = await adapter.stat(path);
      return stat?.type === "file" && stat.size <= maxBytes ? adapter.read(path) : null;
    };
    try {
      setPreamble(await readVaultPreamble(read, this.app.vault.configDir));
    } catch (err) {
      console.warn("Tourmaline: could not read the math preamble", err);
    }
  }

  /** Shows a failure as a notice (and in the console). */
  reportError = (what: string, err: unknown) => {
    console.error(`Tourmaline: ${what}`, err);
    new Notice(`${what}: ${err instanceof Error ? err.message : String(err)}`);
  };

  /**
   * Which paper a PDF is, from its bytes (read before pdf.js takes them
   * over); null, after a notice, if the store can't be read (the PDF is then
   * shown without annotations).
   */
  async identify(file: TFile, bytes: Uint8Array): Promise<Identity | null> {
    try {
      const { size, mtime } = file.stat;
      const known = this.hashes.get(file.path);
      const hash = known && known.size === size && known.mtime === mtime ? known.hash : await sha256Hex(bytes);
      this.hashes.set(file.path, { size, mtime, hash });
      return await this.library.identify(hash, file.path);
    } catch (err) {
      this.reportError(`Could not read Tourmaline's annotations for ${file.path}`, err);
      return null;
    }
  }

  /** Once the PDF's text is there: whether a file that joined a paper by its path is that paper (VaultLibrary.checkText). */
  checkText = (identity: Identity, path: string, sample: string): Promise<Identity> =>
    this.library.checkText(identity, path, sample);

  async setSidebarOpen(open: boolean) {
    this.settings.sidebarOpen = open;
    await this.save();
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
      if (leaf.view instanceof TourmalineView) leaf.view.renderReader();
    }
  }

  async save() {
    const data: Data = {
      settings: this.settings,
      places: this.places.toJSON(),
      exportFiles: { ...this.exporting.state().files },
      focus: this.focus.toJSON(),
    };
    await this.saveData(data);
  }

  async setReplaceViewer(on: boolean) {
    this.settings.replaceViewer = on;
    await this.save();
    this.applyViewerSetting(true);
  }

  private embedCreator: EmbedCreator = (context, file: TFile, subpath) => {
    const { highlight } = parseSubpath(subpath);
    return highlight
      ? new HighlightEmbed(this, context, file, subpath!, highlight)
      : new TourmalineEmbed(this, context, file, subpath);
  };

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
      if (command.hidden) continue;
      this.addCommand({
        id: command.id,
        name: command.name,
        checkCallback: (checking) => {
          const reader = this.app.workspace.getActiveViewOfType(TourmalineView)?.reader;
          if (!reader || (command.when && !command.when(reader))) return false;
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
