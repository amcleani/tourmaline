import type { Modifier } from "obsidian";
import { formatShortcut } from "../../src/commands/shortcuts";
import type { ReaderHandle } from "./Reader";

/**
 * The plugin's actions. In Obsidian, the command palette and the user's
 * hotkeys play the part of the desktop app's command registry: each action
 * is an Obsidian command (main.ts) on the active PDF tab, and the toolbar's
 * buttons call the same ReaderHandle methods. Two kinds of default keys:
 * - `scopeKeys` belong to the PDF tab's own Scope and win over Obsidian's
 *   hotkeys (its zoom keys would otherwise zoom the whole interface);
 * - `keys` (the desktop app's notation, "Mod+Z") are handled inside a
 *   reader, a tab or an embed, while focus is in it and not in a text
 *   field, like the desktop app's plain-letter shortcuts.
 */
export interface ReaderCommand {
  id: string;
  name: string;
  run: (reader: ReaderHandle) => void;
  /** Whether it can run now: the palette hides it otherwise, and its keys keep their usual meaning. */
  when?: (reader: ReaderHandle) => boolean;
  scopeKeys?: [Modifier[], string][];
  keys?: string[];
  /** Only in a tab (embeds have no sidebar or page box). */
  tabOnly?: boolean;
  /** Keys only, not in the command palette (Escape). */
  hidden?: boolean;
}

export const READER_COMMANDS: readonly ReaderCommand[] = [
  {
    id: "zoom-in",
    name: "Zoom in",
    run: (r) => r.zoomIn(),
    // "+" without Shift is the numeric keypad's.
    scopeKeys: [[["Mod"], "="], [["Mod", "Shift"], "="], [["Mod", "Shift"], "+"], [["Mod"], "+"]],
    tabOnly: true,
  },
  { id: "zoom-out", name: "Zoom out", run: (r) => r.zoomOut(), scopeKeys: [[["Mod"], "-"]], tabOnly: true },
  { id: "zoom-reset", name: "Actual size", run: (r) => r.zoomReset(), scopeKeys: [[["Mod"], "0"]], tabOnly: true },
  { id: "fit-width", name: "Fit width", run: (r) => r.fitWidth(), tabOnly: true },
  { id: "fit-page", name: "Fit page", run: (r) => r.fitPage(), tabOnly: true },
  { id: "go-to-page", name: "Go to page…", run: (r) => r.focusPageInput(), tabOnly: true },
  {
    id: "highlight",
    name: "Highlight selection",
    run: (r) => r.annotations.highlight(),
    when: (r) => r.annotations.state().hasTextSelection,
    keys: ["H"],
  },
  {
    id: "edit-note",
    name: "Add or edit note",
    run: (r) => r.annotations.editNote(),
    when: (r) => r.annotations.state().hasTextSelection || r.annotations.state().annotationSelected,
    keys: ["N"],
  },
  { id: "capture-area", name: "Capture area", run: (r) => r.annotations.toggleCapture(), keys: ["A"] },
  {
    id: "delete-annotation",
    name: "Delete annotation",
    run: (r) => void r.annotations.deleteSelected(),
    when: (r) => r.annotations.state().annotationSelected,
    keys: ["Delete"],
  },
  {
    id: "undo",
    name: "Undo annotation change",
    run: (r) => void r.annotations.undo(),
    when: (r) => r.annotations.state().canUndo,
    keys: ["Mod+Z"],
  },
  {
    id: "redo",
    name: "Redo annotation change",
    run: (r) => void r.annotations.redo(),
    when: (r) => r.annotations.state().canRedo,
    keys: ["Mod+Y", "Mod+Shift+Z"],
  },
  {
    id: "cancel",
    name: "Stop capturing or deselect",
    run: (r) => r.annotations.cancel(),
    when: (r) => {
      const s = r.annotations.state();
      return s.captureMode || s.annotationSelected || s.hasTextSelection;
    },
    keys: ["Escape"],
    hidden: true,
  },
  {
    id: "copy-highlight-link",
    name: "Copy link to highlight",
    run: (r) => void r.annotations.copyLink(false),
    when: (r) => r.annotations.state().oneSelected,
  },
  {
    id: "copy-highlight-embed",
    name: "Copy embed of highlight",
    run: (r) => void r.annotations.copyLink(true),
    when: (r) => r.annotations.state().oneSelected,
  },
  {
    id: "open-linking-note",
    name: "Open a note linking to this highlight",
    run: (r) => r.annotations.openLinkingNote(),
    when: (r) => r.annotations.isLinked(),
  },
  { id: "toggle-annotations", name: "Show or hide annotations", run: (r) => r.toggleSidebar(), tabOnly: true },
  {
    id: "export",
    name: "Export annotations…",
    run: (r) => r.exports.start(),
    when: (r) => r.exports.state().ready,
    keys: ["Mod+Shift+X"],
    tabOnly: true,
  },
  {
    id: "export-selected",
    name: "Export selected annotations",
    run: (r) => r.exports.selected(),
    when: (r) => r.exports.state().ready && r.exports.state().hasSelection,
    tabOnly: true,
  },
  {
    id: "export-to-file",
    name: "Export to a file…",
    run: (r) => void r.exports.toFile(),
    when: (r) => r.exports.state().ready,
    tabOnly: true,
  },
  {
    id: "forget-export-file",
    name: "Export to the literature note again",
    run: (r) => r.exports.forgetFile(),
    when: (r) => r.exports.state().hasFile,
    tabOnly: true,
  },
  { id: "export-settings", name: "Export settings…", run: (r) => r.exports.settings(), tabOnly: true },
  { id: "edit-categories", name: "Edit categories…", run: (r) => r.annotations.editCategories() },
];

/** A command's first reader key as shown to people ("Ctrl+Z"), for labels and hints; "" if it has none. */
export function keyHint(id: string): string {
  const key = READER_COMMANDS.find((c) => c.id === id)?.keys?.[0];
  return key ? formatShortcut(key) : "";
}
