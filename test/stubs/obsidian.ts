// Obsidian's API has no code outside Obsidian (its package is types only).
// These classes stand in for it where the plugin's modules under test use
// them (vite.config.ts points the import here for tests).

export class TFile {
  constructor(
    public path = "",
    public stat = { size: 0, mtime: 0, ctime: 0 },
  ) {}
}
export class TextFileView {}
export class FileView {
  setEphemeralState() {}
}
export class Component {
  private undo: (() => void)[] = [];
  register(undo: () => void) {
    this.undo.push(undo);
  }
  registerEvent() {}
  onload() {}
  onunload() {}
  load() {
    this.onload();
  }
  unload() {
    for (const f of this.undo.splice(0)) f();
    this.onunload();
  }
}
export class Scope {}
export class FileSystemAdapter {
  constructor(private base = "C:/vault") {}
  getBasePath() {
    return this.base;
  }
}
/** What was said, for tests to look at. */
export const notices: string[] = [];
export class Notice {
  constructor(message: string) {
    notices.push(message);
  }
}
export class SuggestModal {}
export const setIcon = () => {};
export const prepareFuzzySearch = () => () => null;
