import { eventToShortcut, normaliseShortcut, type ShortcutEvent } from "../../../src/commands/shortcuts";

/**
 * Obsidian's keys that still reach it while a note is written in an embed:
 * the palette, the quick switcher, settings, tabs and the interface's zoom.
 * None of them touches text.
 */
const APP_KEYS = new Set(
  [
    "Mod+P",
    "Mod+O",
    "Mod+,",
    "Mod+N",
    "Mod+T",
    "Mod+W",
    "Mod+Shift+T",
    "Ctrl+Tab",
    "Ctrl+Shift+Tab",
    "Mod+=",
    "Mod++",
    "Mod+-",
    "Mod+0",
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `Mod+${n}`),
  ].map(normaliseShortcut),
);
const SUBMIT = normaliseShortcut("Mod+Enter");

/**
 * What a note editor's key scope does with a key, as Obsidian's Scope
 * handlers answer: false takes it, true leaves it to the page alone (the
 * editor), undefined passes it on to the parent scope.
 *
 * In an embed the note around it is still Obsidian's active editor, whose
 * commands don't look at what has focus: Ctrl+D would delete a line there.
 * So only APP_KEYS are passed on. In a PDF tab there is no such note, and
 * everything goes on to the tab's scope (its zoom keys, then Obsidian).
 */
export function noteKey(e: ShortcutEvent, inEmbed: boolean, submit: () => void): boolean | undefined {
  const shortcut = eventToShortcut(e);
  if (shortcut === SUBMIT) {
    submit();
    return false;
  }
  return inEmbed && !(shortcut && APP_KEYS.has(shortcut)) ? true : undefined;
}
