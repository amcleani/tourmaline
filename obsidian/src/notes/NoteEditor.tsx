import { forwardRef, useContext, useEffect, useRef } from "react";
import { Scope } from "obsidian";
import { NoteEditor as SharedNoteEditor, type NoteEditorHandle } from "../../../src/notes/NoteEditor";
import { setWikilinkContext } from "../../../src/notes/wikilinks";
import { TabScopeContext, hostApp } from "../host";
import { noteKey } from "./noteKeys";
import { buildVaultIndex, linkFormat } from "./vaultIndex";

export type { NoteEditorHandle };

type Props = React.ComponentProps<typeof SharedNoteEditor>;

// The plugin's NoteEditor (obsidian/vite.config.ts puts it in place of
// src/notes/NoteEditor.tsx for the shared components): the desktop app's
// CodeMirror editor, its formulas previewed by Obsidian's MathJax (the
// plugin's math engine), with two things only Obsidian can give it:
// - `[[` suggests the vault's notes from Obsidian's metadata cache, read
//   again each time the editor takes focus;
// - Obsidian reads hotkeys on the window before the page does, so while the
//   editor has focus a key scope of its own decides what each key is for
//   (noteKeys.ts): Mod+Enter finishes the note, and in an embed Obsidian's
//   editing hotkeys don't reach the note around it.
export const NoteEditor = forwardRef<NoteEditorHandle, Props>(function NoteEditor(props, ref) {
  const submit = useRef(props.onSubmit);
  submit.current = props.onSubmit;
  const scope = useRef<Scope | null>(null);
  const tabScope = useContext(TabScopeContext);

  const release = () => {
    if (scope.current) hostApp().keymap.popScope(scope.current);
    scope.current = null;
  };
  useEffect(() => release, []);

  return (
    <div
      className="tourmaline-note-editor"
      onFocus={() => {
        if (scope.current) return;
        const app = hostApp();
        setWikilinkContext({ index: buildVaultIndex(app), vaultName: app.vault.getName(), format: linkFormat(app) });
        const s = new Scope(tabScope ?? app.scope);
        s.register(null, null, (e) => noteKey(e, !tabScope, () => submit.current?.()));
        app.keymap.pushScope(s);
        scope.current = s;
      }}
      onBlur={(e) => {
        // Still inside (the completion list): keep the scope.
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) release();
      }}
    >
      <SharedNoteEditor ref={ref} {...props} />
    </div>
  );
});
