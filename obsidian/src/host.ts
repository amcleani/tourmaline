import { createContext } from "react";
import type { App, Scope } from "obsidian";

// What shared components need from Obsidian (the plugin's NoteView and
// NoteEditor, which stand in for the desktop app's).

let app: App | null = null;

/** Set by the plugin while it is loaded. */
export function setHostApp(value: App | null) {
  app = value;
}

export function hostApp(): App {
  if (!app) throw new Error("Tourmaline's plugin isn't loaded");
  return app;
}

/** The vault path of the PDF a view shows: links in its notes resolve from there. */
export const SourcePathContext = createContext("");

/** The PDF tab's key scope (its zoom keys); null in an embed, which is part of a note. */
export const TabScopeContext = createContext<Scope | null>(null);
