import { createContext, useContext, useSyncExternalStore } from "react";
import { formatShortcut } from "./shortcuts";

/** What says which shortcuts commands have: the app's command registry, or the Obsidian plugin's table. */
export interface ShortcutSource {
  get(id: string): { shortcut?: string } | undefined;
  subscribe(listener: () => void): () => void;
}

/** For components that show a command's shortcut. */
export const RegistryContext = createContext<ShortcutSource | null>(null);

/**
 * A command's shortcut as shown to people ("Ctrl+G"), or null if it has none;
 * follows changes made in Help › Keyboard shortcuts.
 */
export function useShortcut(id: string): string | null {
  const registry = useContext(RegistryContext);
  return useSyncExternalStore(
    (cb) => registry?.subscribe(cb) ?? (() => {}),
    () => {
      const shortcut = registry?.get(id)?.shortcut;
      return shortcut ? formatShortcut(shortcut) : null;
    },
  );
}

/** " (Ctrl+G)" for a tooltip or label, or "" if the command has no shortcut. */
export function useShortcutHint(id: string): string {
  const shortcut = useShortcut(id);
  return shortcut ? ` (${shortcut})` : "";
}
