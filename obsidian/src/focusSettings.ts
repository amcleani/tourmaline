import { readFocusSettings, type FocusSettings } from "../../src/focus/settings";

export interface FocusState extends FocusSettings {
  /** Papers (by id) whose columns focus mode ignores: an odd layout read wrongly. */
  noColumns: ReadonlySet<string>;
}

/**
 * Focus mode's settings, kept in the plugin's data as the desktop app keeps
 * them in its own: the step size and eye line are one choice for every PDF,
 * the column switch is each paper's. Every reader follows them.
 */
export class FocusPreferences {
  private now: FocusState;
  private listeners = new Set<() => void>();

  constructor(
    saved: unknown,
    private save: () => void,
  ) {
    const { noColumns } = (saved && typeof saved === "object" ? saved : {}) as { noColumns?: unknown };
    const papers = Array.isArray(noColumns) ? noColumns.filter((id): id is string => typeof id === "string") : [];
    this.now = { ...readFocusSettings(saved), noColumns: new Set(papers) };
  }

  state = (): FocusState => this.now;

  subscribe = (handler: () => void): (() => void) => {
    this.listeners.add(handler);
    return () => void this.listeners.delete(handler);
  };

  set(patch: Partial<FocusState>) {
    this.now = { ...this.now, ...patch };
    for (const l of this.listeners) l();
    this.save();
  }

  setColumns(paper: string, detect: boolean) {
    const noColumns = new Set(this.now.noColumns);
    if (detect) noColumns.delete(paper);
    else noColumns.add(paper);
    this.set({ noColumns });
  }

  /** The paper is stored under another id now (VaultLibrary.join). */
  joined(from: string, to: string) {
    if (!this.now.noColumns.has(from)) return;
    this.set({ noColumns: new Set([...this.now.noColumns].map((id) => (id === from ? to : id))) });
  }

  toJSON() {
    return { unit: this.now.unit, eye: this.now.eye, noColumns: [...this.now.noColumns] };
  }
}
