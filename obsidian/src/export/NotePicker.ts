import { SuggestModal, prepareFuzzySearch, type App } from "obsidian";
import { newNotePath } from "./paths";

interface Choice {
  path: string;
  /** There is no such note yet. */
  create: boolean;
}

const MAX_SHOWN = 50;

/** Obsidian's note suggester, for Export to a file: any note of the vault, or a new one by name. */
class NotePicker extends SuggestModal<Choice> {
  private chosen: string | null = null;

  constructor(
    app: App,
    /** A name for a new note. */
    private suggested: string,
    /** Where a new note named without a folder goes. */
    private folder: string,
    private done: (path: string | null) => void,
  ) {
    super(app);
    this.limit = MAX_SHOWN + 1;
    this.setPlaceholder("Export to which note? Type to find one, or a name for a new one");
  }

  getSuggestions(query: string): Choice[] {
    const files = this.app.vault.getMarkdownFiles();
    const typed = query.trim();
    const search = prepareFuzzySearch(typed);
    const found = typed
      ? files
          .flatMap((f) => {
            const match = search(f.path);
            return match ? [{ path: f.path, score: match.score }] : [];
          })
          .sort((a, b) => b.score - a.score)
      : [...files].sort((a, b) => b.stat.mtime - a.stat.mtime);
    const notes = found.slice(0, MAX_SHOWN).map(({ path }) => ({ path, create: false }));
    const made = newNotePath(typed || this.suggested, this.folder);
    if (!made || files.some((f) => f.path.toLowerCase() === made.toLowerCase())) return notes;
    const create = { path: made, create: true };
    return typed ? [...notes, create] : [create, ...notes];
  }

  renderSuggestion({ path, create }: Choice, el: HTMLElement) {
    el.setText(path);
    if (create) el.createDiv({ cls: "suggestion-note", text: "New note" });
  }

  onChooseSuggestion({ path }: Choice) {
    this.chosen = path;
  }

  onClose() {
    super.onClose();
    // Obsidian closes the window before it says what was chosen.
    window.setTimeout(() => this.done(this.chosen), 0);
  }
}

/** Asks for a note; null if none was chosen. */
export function pickNote(app: App, suggested: string, sourcePath: string): Promise<string | null> {
  const folder = app.fileManager.getNewFileParent(sourcePath).path;
  return new Promise((resolve) => new NotePicker(app, suggested, folder, resolve).open());
}
