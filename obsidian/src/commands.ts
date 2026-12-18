import type { Modifier } from "obsidian";
import { formatShortcut } from "../../src/commands/shortcuts";
import type { ShortcutSource } from "../../src/commands/useShortcut";
import type { ReaderHandle } from "./Reader";

/**
 * The plugin's actions. In Obsidian, the command palette and the user's
 * hotkeys play the part of the desktop app's command registry: each action
 * is an Obsidian command (main.ts) on the active PDF tab, and the toolbar's
 * buttons call the same ReaderHandle methods. Two kinds of default keys:
 * - `scopeKeys` belong to the PDF tab's own Scope and win over Obsidian's
 *   hotkeys (its zoom keys would otherwise zoom the whole interface, and
 *   Ctrl+F open its own find);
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
  /** Its `keys` count only while focus is on the document's pages (the arrows belong to lists and menus elsewhere). */
  inDocument?: boolean;
  /** Only in a tab (embeds have no sidebar or page box, and an embed's note has its own find and arrow keys). */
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
    id: "find",
    name: "Find in this PDF…",
    run: (r) => r.find.open(),
    when: (r) => r.find.ready(),
    scopeKeys: [[["Mod"], "F"]],
    tabOnly: true,
  },
  { id: "find-next", name: "Find next", run: (r) => r.find.next(), when: (r) => r.find.ready(), scopeKeys: [[[], "F3"]], tabOnly: true },
  {
    id: "find-previous",
    name: "Find previous",
    run: (r) => r.find.previous(),
    when: (r) => r.find.ready(),
    scopeKeys: [[["Shift"], "F3"]],
    tabOnly: true,
  },
  {
    id: "select-match",
    name: "Select the found text",
    run: (r) => void r.find.select(),
    when: (r) => r.find.hasMatch(),
    scopeKeys: [[["Alt"], "Enter"]],
    tabOnly: true,
  },
  { id: "focus-mode", name: "Focus mode", run: (r) => void r.focusMode.toggle(), when: (r) => r.focusMode.ready(), keys: ["F"], tabOnly: true },
  {
    id: "focus-next",
    name: "Focus: next step",
    run: (r) => void r.focusMode.move(1),
    when: (r) => r.focusMode.canStep(),
    keys: ["ArrowDown"],
    inDocument: true,
    tabOnly: true,
  },
  {
    id: "focus-previous",
    name: "Focus: previous step",
    run: (r) => void r.focusMode.move(-1),
    when: (r) => r.focusMode.canStep(),
    keys: ["ArrowUp"],
    inDocument: true,
    tabOnly: true,
  },
  {
    id: "focus-step-size",
    name: "Focus: change step size",
    run: (r) => r.focusMode.changeStepSize(),
    when: (r) => r.focusMode.isOn(),
    keys: ["S"],
    tabOnly: true,
  },
  {
    id: "focus-eye-line",
    name: "Focus: change eye line",
    run: (r) => r.focusMode.changeEyeLine(),
    when: (r) => r.focusMode.isOn(),
    tabOnly: true,
  },
  {
    id: "focus-columns",
    name: "Focus: detect columns in this paper (on/off)",
    run: (r) => r.focusMode.switchColumns(),
    when: (r) => r.focusMode.ready(),
    tabOnly: true,
  },
  {
    id: "highlight",
    name: "Highlight selection",
    run: (r) => (r.annotations.state().hasTextSelection ? r.annotations.highlight() : r.focusMode.mark()),
    // In focus mode with nothing selected: the current step.
    when: (r) => r.annotations.state().hasTextSelection || r.focusMode.markable() !== null,
    keys: ["H"],
  },
  {
    id: "edit-note",
    name: "Add or edit note",
    run: (r) => {
      const s = r.annotations.state();
      if (s.hasTextSelection || s.annotationSelected) r.annotations.editNote();
      else r.focusMode.mark(true);
    },
    when: (r) => {
      const s = r.annotations.state();
      return s.hasTextSelection || s.annotationSelected || r.focusMode.markable() !== null;
    },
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
    name: "Stop capturing, deselect, close find or leave focus mode",
    run: (r) => {
      if (r.annotations.cancel()) return;
      if (r.find.isOpen()) r.find.close();
      else r.focusMode.off();
    },
    when: (r) => {
      const s = r.annotations.state();
      return s.captureMode || s.annotationSelected || s.hasTextSelection || r.find.isOpen() || r.focusMode.isOn();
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

/** A command's first default key, in the desktop app's notation. */
function firstKey(id: string): string | undefined {
  const command = READER_COMMANDS.find((c) => c.id === id);
  const [modifiers, key] = command?.scopeKeys?.[0] ?? [];
  return command?.keys?.[0] ?? (modifiers && [...modifiers, key].join("+"));
}

/** A command's first default key as shown to people ("Ctrl+Z"), for labels and hints; "" if it has none. */
export function keyHint(id: string): string {
  const key = firstKey(id);
  return key ? formatShortcut(key) : "";
}

/** The desktop app's ids of the commands whose keys shared components show, as ours. */
const SHARED_IDS: Record<string, string> = {
  "nav.findNext": "find-next",
  "nav.findPrevious": "find-previous",
  "nav.selectMatch": "select-match",
};
/** For the shared components that show a command's key (the find bar). */
export const SHORTCUTS: ShortcutSource = {
  get: (id) => ({ shortcut: SHARED_IDS[id] && firstKey(SHARED_IDS[id]) }),
  subscribe: () => () => {},
};
