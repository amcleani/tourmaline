import { useContext, useEffect, useRef } from "react";
import { Component, Keymap, MarkdownRenderer } from "obsidian";
import { SourcePathContext, hostApp } from "../host";

// The plugin's NoteView (obsidian/vite.config.ts puts it in place of
// src/notes/NoteView.tsx): a note rendered by Obsidian itself, so math, links
// and callouts look as in the user's other notes, with the vault's MathJax
// and preamble. A wikilink opens its note; in a list whose items are chosen
// with the arrow keys (`inList`), links aren't Tab stops.
export function NoteView({ text, className, inList = false }: { text: string; className?: string; inList?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const sourcePath = useContext(SourcePathContext);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const owner = new Component();
    owner.load();
    let cancelled = false;
    el.replaceChildren();
    MarkdownRenderer.render(hostApp(), text, el, sourcePath, owner)
      .then(() => {
        if (cancelled || !inList) return;
        for (const a of el.querySelectorAll("a")) a.setAttribute("tabindex", "-1");
      })
      .catch((err) => console.error("Tourmaline: could not render a note", err));
    return () => {
      cancelled = true;
      owner.unload();
    };
  }, [text, inList, sourcePath]);

  const onClick = (e: React.MouseEvent) => {
    const link = (e.target as HTMLElement).closest<HTMLAnchorElement>("a.internal-link");
    if (!link) return;
    e.preventDefault();
    // Only the link: not also whatever holds the note (an annotation in the list).
    e.stopPropagation();
    const target = link.dataset.href ?? link.getAttribute("href");
    if (target) void hostApp().workspace.openLinkText(target, sourcePath, Keymap.isModEvent(e.nativeEvent));
  };

  return <div ref={ref} className={`note-view markdown-rendered${className ? ` ${className}` : ""}`} onClick={onClick} />;
}
