import { FileSystemAdapter, type App } from "obsidian";
import { ExportStore } from "../../../src/store/exportStore";
import type { SharedSettings } from "../../../src/store/exportData";
import { Bibliography } from "../../../src/vault/bibliography";
import { DEFAULT_EXPORT_SETTINGS, type ExportSettings } from "../../../src/vault/export";
import type { VaultSettings } from "../../../src/vault/notes";
import { pathInVault } from "./paths";
import { readVaultSettings } from "./vaultSettings";

/** As the desktop app: a larger file isn't a bibliography. */
const MAX_BIBLIOGRAPHY_BYTES = 64 * 1024 * 1024;

export interface ExportingState {
  /**
   * Shared with the desktop app (`.tourmaline/export-settings.json`). Null
   * until they have been read: the defaults mustn't stand in for the
   * user's, in an export or in the settings dialog.
   */
  settings: ExportSettings | null;
  /** Why `settings` is null. */
  settingsProblem: string;
  /** They were damaged and set aside, so new ones can be saved. */
  settingsLost: boolean;
  /** Null until read. */
  vault: VaultSettings | null;
  bibliography: Bibliography | null;
  /** Why there is no bibliography (or not yet). */
  problem: string | null;
  /** The note each paper exports to, by its id, if the user chose one (Export to a file). */
  files: Readonly<Record<string, string>>;
  /** Goes up when what was exported may have changed. */
  exports: number;
}

/**
 * What exporting needs besides the paper, one for all its readers: the
 * settings, the Citations plugin's, the bibliography (only ever read), the
 * notes chosen. Read when the first PDF tab opens and, if changed, when the
 * window gets focus.
 */
export class Exporting {
  private now: ExportingState;
  private listeners = new Set<() => void>();
  private shared: SharedSettings | null = null;
  private bib: { path: string; mtime: number; value: Bibliography } | null = null;
  private loading: Promise<void> | null = null;
  private started = false;
  /** An export is being made: one at a time. */
  running = false;

  constructor(
    private app: App,
    readonly store: ExportStore,
    files: unknown,
    private saveFiles: () => void,
  ) {
    const saved = files && typeof files === "object" ? Object.entries(files).filter((e): e is [string, string] => typeof e[1] === "string") : [];
    this.now = {
      settings: null,
      settingsProblem: "they are still being read; try again in a moment",
      settingsLost: false,
      vault: null,
      bibliography: null,
      problem: "the bibliography is still being read; try again in a moment",
      files: Object.fromEntries(saved),
      exports: 0,
    };
  }

  state = (): ExportingState => this.now;

  subscribe = (handler: () => void): (() => void) => {
    this.listeners.add(handler);
    return () => void this.listeners.delete(handler);
  };

  private set(patch: Partial<ExportingState>) {
    this.now = { ...this.now, ...patch };
    for (const l of this.listeners) l();
  }

  /** The vault's folder on disk, "" where it has none (mobile). */
  get base(): string {
    const { adapter } = this.app.vault;
    return adapter instanceof FileSystemAdapter ? adapter.getBasePath().replace(/\\/g, "/") : "";
  }

  /** The first PDF tab: reads everything. */
  start() {
    if (this.started) return;
    this.started = true;
    void this.load();
  }

  /** Another program may have changed any of it (window focus). */
  look() {
    if (this.started) void this.load();
  }

  load(): Promise<void> {
    return (this.loading ??= this.read().finally(() => (this.loading = null)));
  }

  private async read() {
    const { vault } = this.app;
    const text = async (path: string) => ((await vault.adapter.exists(path)) ? vault.adapter.read(path) : null);
    const settings = await readVaultSettings(text, vault.configDir, vault.getName());
    // (Before the bibliography, which may be large.)
    this.set({ vault: settings, ...(await this.readSettings()) });
    const bib = await this.readBibliography(settings.citations);
    this.set({ ...bib, exports: this.now.exports + 1 });
  }

  /** The shared settings: the last ones read if they can't be now; the defaults only if there are none. */
  private async readSettings(): Promise<Pick<ExportingState, "settings" | "settingsProblem" | "settingsLost">> {
    const unknown = (settingsProblem: string, settingsLost = false) => ({ settings: null, settingsProblem, settingsLost });
    try {
      // (Null: nothing of this app's own to share.)
      this.shared = (await this.store.exchangeSettings(null)) ?? this.shared;
    } catch (err) {
      console.warn("Tourmaline: could not read the export settings", err);
      if (!this.shared) return unknown(err instanceof Error ? err.message : String(err));
    }
    const aside = this.store.settingsSetAside;
    if (!this.shared && aside) {
      return unknown(`they were damaged and were kept as ${aside}. Look through “Export settings…” and save them, then export`, true);
    }
    return { settings: this.shared?.settings ?? DEFAULT_EXPORT_SETTINGS, settingsProblem: "", settingsLost: false };
  }

  private async readBibliography({ bibliography: path, format }: VaultSettings["citations"]): Promise<Pick<ExportingState, "bibliography" | "problem">> {
    const none = (problem: string) => ({ bibliography: null, problem });
    if (!path) return none("the Citations plugin has no bibliography set");
    if (format !== "biblatex") return none("Tourmaline reads BibLaTeX bibliographies, and the Citations plugin is set to CSL-JSON");
    const inVault = pathInVault(path, this.base);
    if (!inVault) return none(`the bibliography ${path} is outside this vault, where an Obsidian plugin can't read it`);
    if (!/\.bib$/i.test(inVault)) return none(`${path} is not a .bib file`);
    try {
      const { adapter } = this.app.vault;
      const stat = await adapter.stat(inVault);
      if (stat?.type !== "file") return none(`there is no bibliography at ${path}`);
      if (stat.size > MAX_BIBLIOGRAPHY_BYTES) return none(`${path} is too large to be a bibliography`);
      if (this.bib?.path !== inVault || this.bib.mtime !== stat.mtime) {
        const value = new Bibliography(await adapter.read(inVault), `${this.base}/${inVault}`);
        if (value.errors.length) console.warn("Tourmaline: bibliography entries that couldn't be read", value.errors);
        this.bib = { path: inVault, mtime: stat.mtime, value };
      }
      return { bibliography: this.bib.value, problem: null };
    } catch (err) {
      return none(`the bibliography ${path} can't be read (${err instanceof Error ? err.message : String(err)})`);
    }
  }

  async saveSettings(settings: ExportSettings) {
    this.shared = await this.store.saveSettings(settings, this.shared);
    this.set({ settings: this.shared.settings, settingsProblem: "", settingsLost: false });
  }

  /** A paper exports to this note from now on (null: to its literature note). */
  choose(workId: string, note: string | null) {
    const { [workId]: _, ...files } = this.now.files;
    this.set({ files: note === null ? files : { ...files, [workId]: note } });
    this.saveFiles();
  }

  exported() {
    this.set({ exports: this.now.exports + 1 });
  }

  /** A note chosen for a paper was renamed or moved: the paper, and what is known of its section, follow it. */
  async renamed(from: string, to: string) {
    for (const [workId, note] of Object.entries(this.now.files)) {
      if (note !== from) continue;
      this.choose(workId, to);
      await this.store.renamed(workId, from, to);
      this.exported();
    }
  }
}
