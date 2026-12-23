import { useEffect, useMemo, useState } from "react";
import type { NoteChange } from "../ask/asker";
import { diffLines, visible, type DiffLine } from "../ask/diff";

const MARK: Record<DiffLine["kind"], string> = { same: " ", add: "+", remove: "−", gap: "" };
const SAID: Record<DiffLine["kind"], string> = { same: "", add: "Added: ", remove: "Removed: ", gap: "" };

/** A new card's Allow takes no click this soon: it may be the second click on the one before. */
const SETTLE_MS = 500;

/** A change to a note that Claude asks for (or asked for): what it does, and the reader's say. */
export function AskWrite({ change, onPermit }: { change: NoteChange; onPermit: (allow: boolean) => void }) {
  const { path, before, after, state, cut } = change;
  const lines = useMemo(() => diffLines(before, after), [before, after]);
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), SETTLE_MS);
    return () => clearTimeout(timer);
  }, []);
  const count = (kind: DiffLine["kind"]) => lines.filter((l) => l.kind === kind).length;
  const [added, removed] = [count("add"), count("remove")];
  const name = visible(path).replace(/\.md$/i, "");
  const diff = (
    <div className="ask-diff" tabIndex={0} role="region" aria-label={`What changes in ${name}`}>
      {lines.map((l, i) => (
        <div key={i} className={`ask-diff-line ${l.kind}`}>
          <span aria-hidden="true">{MARK[l.kind]}</span>
          {SAID[l.kind] && <span className="visually-hidden">{SAID[l.kind]}</span>}
          <bdi>{l.kind === "gap" ? "⋯" : visible(l.text) || "\u00a0"}</bdi>
        </div>
      ))}
    </div>
  );
  if (state === "asked") {
    return (
      <div className="ask-write" role="group" aria-label={`Change to ${name}`}>
        <p>
          Claude wants to {before === null ? "create" : "change"} the note <strong>{name}</strong> (
          {[added && `${added} ${added === 1 ? "line" : "lines"} added`, removed && `${removed} removed`].filter(Boolean).join(", ")}):
        </p>
        {diff}
        <div className="ask-write-actions">
          <button type="button" className="button" onClick={() => onPermit(false)}>
            Don’t allow
          </button>
          <button type="button" className="button primary" disabled={!settled} onClick={() => onPermit(true)}>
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
      {cut ? <p className="small muted">The change was too long to keep here.</p> : diff}
    </details>
  );
}
