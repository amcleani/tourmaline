import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { Scope } from "obsidian";
import { hostApp } from "../host";

interface Props {
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  /** Mod+Enter. */
  onSubmit?: () => void;
  ariaLabel: string;
  placeholder?: string;
}

export interface NoteEditorHandle {
  focus: () => void;
  hasFocus: () => boolean;
}

// The plugin's NoteEditor (obsidian/vite.config.ts puts it in place of
// src/notes/NoteEditor.tsx) until phase 14c brings the CodeMirror editor
// with formulas previewed in place: a plain text field with the same props.
// Obsidian reads hotkeys on the window before the page does (its own
// Ctrl+Enter would win), so while the field has focus a key scope of its
// own takes Mod+Enter.
export const NoteEditor = forwardRef<NoteEditorHandle, Props>(function NoteEditor(
  { value, onChange, onBlur, onSubmit, ariaLabel, placeholder },
  ref,
) {
  const area = useRef<HTMLTextAreaElement>(null);
  const submit = useRef(onSubmit);
  submit.current = onSubmit;
  const scope = useRef<Scope | null>(null);
  useImperativeHandle(
    ref,
    () => ({
      focus: () => area.current?.focus(),
      hasFocus: () => !!area.current && area.current === area.current.ownerDocument.activeElement,
    }),
    [],
  );

  const release = () => {
    if (scope.current) hostApp().keymap.popScope(scope.current);
    scope.current = null;
  };
  useEffect(() => release, []);

  return (
    <textarea
      ref={area}
      className="tourmaline-note-input"
      value={value}
      rows={4}
      aria-label={ariaLabel}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
      onFocus={() => {
        release();
        const app = hostApp();
        const s = new Scope(app.scope);
        s.register(["Mod"], "Enter", () => {
          submit.current?.();
          return false;
        });
        app.keymap.pushScope(s);
        scope.current = s;
      }}
      onBlur={() => {
        release();
        onBlur?.();
      }}
    />
  );
});
