import { useEffect } from "react";
import { createPortal } from "react-dom";
import { Scope } from "obsidian";
import { trapModalFocus } from "../../src/ui/focusTrap";
import { hostApp } from "./host";

/**
 * A dialog over the whole window (`doc`: a pop-out window has its own),
 * styled as Tourmaline's, outside the view, whose box would clip it. While
 * it is open keys are its own, as with Obsidian's dialogs: Obsidian's
 * hotkeys don't run (an empty key scope), and the reader doesn't take what
 * is typed in it for its own keys (React passes events on to the reader,
 * which the dialog is part of).
 */
export function Layer({ doc, children }: { doc: Document; children: React.ReactNode }) {
  useEffect(() => trapModalFocus(doc), [doc]);
  useEffect(() => {
    const { keymap } = hostApp();
    const scope = new Scope();
    keymap.pushScope(scope);
    return () => keymap.popScope(scope);
  }, []);
  return createPortal(
    <div className="tourmaline tourmaline-layer" onKeyDown={(e) => e.stopPropagation()}>
      {children}
    </div>,
    doc.body,
  );
}
