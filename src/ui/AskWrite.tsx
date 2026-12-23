import { useMemo } from "react";
import type { NoteChange } from "../ask/asker";
import { diffLines, type DiffLine } from "../ask/diff";

const MARK: Record<DiffLine["kind"], string> = { same: " ", add: "+", remove: "−", gap: "" };
const SAID: Record<DiffLine["kind"], string> = { same: "", add: "Added: ", remove: "Removed: ", gap: "" };

/** A change to a note that Claude asks for (or asked for): what it does, and the reader's say. */
export function AskWrite({ change, onPermit }: { change: NoteChange; onPermit: (allow: boolean) => void }) {
  const { path, before, after, state } = change;
  const lines = useMemo(() => diffLines(before, after), [before, after]);
  const name = path.replace(/\.md$/i, "");
  const diff = (
    <div className="ask-diff" tabIndex={0} role="region" aria-label={`What changes in ${name}`}>
      {lines.map((l, i) => (
        <div key={i} className={`ask-diff-line ${l.kind}`}>
          <span aria-hidden="true">{MARK[l.kind]}</span>
          {SAID[l.kind] && <span className="visually-hidden">{SAID[l.kind]}</span>}
          <span>{l.kind === "gap" ? "⋯" : l.text || "\u00a0"}</span>
        </div>
      ))}
    </div>
  );
  if (state === "asked") {
    return (
      <div className="ask-write" role="group" aria-label={`Change to ${name}`}>
        <p>
          Claude wants to {before === null ? "create" : "change"} the note <strong>{name}</strong>:
        </p>
        {diff}
        <div className="ask-write-actions">
          <button type="button" className="button" onClick={() => onPermit(false)}>
            Don’t allow
          </button>
          <button type="button" className="button primary" onClick={() => onPermit(true)}>
            Allow
          </button>
        </div>
      </div>
    );
  }
  const said = {
    allowed: before === null ? "Created" : "Changed",
    refused: "Not allowed: a change to",
    cancelled: "Not made: a change to",
    failed: "Not made: a change to",
  }[state];
  return (
    <details className="ask-write done">
      <summary>
        {said} <strong>{name}</strong>
      </summary>
      {change.error && <p className="small">{change.error}</p>}
      {diff}
    </details>
  );
}
