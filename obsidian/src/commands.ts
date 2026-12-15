import type { Modifier } from "obsidian";
import type { ReaderHandle } from "./Reader";

/**
 * The plugin's actions. In Obsidian, the command palette and the user's
 * hotkeys play the part of the desktop app's command registry: each action
 * is an Obsidian command (main.ts), and the toolbar's buttons call the same
 * ReaderHandle methods. `keys` are the view's own (its Scope, while a PDF tab
 * is active), matching the desktop app's zoom keys, which in Obsidian
 * otherwise zoom the whole interface.
 */
export interface ReaderCommand {
  id: string;
  name: string;
  run: (reader: ReaderHandle) => void;
  keys?: [Modifier[], string][];
}

export const READER_COMMANDS: readonly ReaderCommand[] = [
  {
    id: "zoom-in",
    name: "Zoom in",
    run: (r) => r.zoomIn(),
    // "+" without Shift is the numeric keypad's.
    keys: [[["Mod"], "="], [["Mod", "Shift"], "="], [["Mod", "Shift"], "+"], [["Mod"], "+"]],
  },
  { id: "zoom-out", name: "Zoom out", run: (r) => r.zoomOut(), keys: [[["Mod"], "-"]] },
  { id: "zoom-reset", name: "Actual size", run: (r) => r.zoomReset(), keys: [[["Mod"], "0"]] },
  { id: "fit-width", name: "Fit width", run: (r) => r.fitWidth() },
  { id: "fit-page", name: "Fit page", run: (r) => r.fitPage() },
  { id: "go-to-page", name: "Go to page…", run: (r) => r.focusPageInput() },
];
