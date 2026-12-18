import { useSyncExternalStore } from "react";
import type { Annotation } from "../../../src/annotations/types";
import { noteName, type HighlightLinks } from "./links";

/**
 * Under an annotation in the sidebar: the notes that link to it. They are
 * part of a listbox option, so they are for the mouse only; the keyboard
 * uses the command "Open a note linking to this highlight".
 */
export function LinkedNotes({ links, annotation }: { links: HighlightLinks; annotation: Annotation }) {
  useSyncExternalStore(links.subscribe, links.version);
  const notes = links.linking(annotation);
  if (notes.length === 0) return null;
  return (
    <p className="tourmaline-linked-notes">
      Linked in{" "}
      {notes.map((note, i) => (
        <span key={note.path}>
          {i > 0 && ", "}
          <a
            className="internal-link"
            title={note.path}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              void links.openNote(note);
            }}
          >
            {noteName(note.path)}
          </a>
          {note.count > 1 && ` (${note.count} links)`}
        </span>
      ))}
    </p>
  );
}
