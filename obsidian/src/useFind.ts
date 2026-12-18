import { Notice } from "obsidian";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { ViewerHandle } from "../../src/pdf/PdfViewer";
import { useDocumentSearch } from "../../src/pdf/useSearch";
import { keyHint } from "./commands";

/** Find in a PDF tab, as App does it in the desktop app. (An embed is part of a note: Ctrl+F there searches the note.) */
export function useFind({ doc, viewer, page }: { doc: PDFDocumentProxy | null; viewer: RefObject<ViewerHandle | null>; page: number }) {
  const [open, setOpen] = useState(false);
  /** Goes up to put the cursor in the field (again). */
  const [focusToken, setFocusToken] = useState(0);
  const search = useDocumentSearch(open ? doc : null, page);
  const { activeMatch } = search;
  useEffect(() => {
    // (It fails only once the PDF is closed.)
    if (activeMatch) viewer.current?.revealRect(activeMatch.page, activeMatch.rects[0])?.catch(() => {});
  }, [activeMatch, viewer]);

  const latest = useRef({ open, search, doc });
  latest.current = { open, search, doc };
  const actions = useMemo(() => {
    const show = () => {
      setOpen(true);
      setFocusToken((n) => n + 1);
    };
    return {
      ready: () => latest.current.doc !== null,
      isOpen: () => latest.current.open,
      open: show,
      next: () => (latest.current.open && latest.current.search.query ? latest.current.search.next() : show()),
      previous: () => (latest.current.open && latest.current.search.query ? latest.current.search.previous() : show()),
      close() {
        setOpen(false);
        latest.current.search.setQuery("");
        viewer.current?.focus();
      },
      hasMatch: () => latest.current.open && latest.current.search.activeMatch !== null,
      /** Selects the found text in the page, to highlight it by keyboard. */
      async select() {
        const m = latest.current.search.activeMatch;
        const selected = m && (await viewer.current?.selectText(m.page, m.start, m.end).catch(() => false));
        new Notice(
          selected
            ? `Selected. ${keyHint("highlight")} highlights it, Shift+arrows (Ctrl+Shift by word) change where it ends.`
            : m
              ? "Couldn't select that text"
              : "Nothing found to select",
        );
      },
    };
  }, [viewer]);

  return { open, search, focusToken, actions };
}

export type FindActions = ReturnType<typeof useFind>["actions"];
