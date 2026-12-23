import { memo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Asker, Message } from "../ask/asker";
import type { Passage, ReadyQuestion } from "../ask/passage";
import type { Limit } from "../ask/protocol";
import { EFFORTS, MODELS, type AskEffort, type AskModel, type AskSettings } from "../ask/settings";
import { NoteView } from "../notes/NoteView";
import type { AskStatus } from "../platform/ask";
import { AskWrite } from "./AskWrite";
import { Icon } from "./icons";

interface Props {
  asker: Asker;
  /** The open paper's work id. */
  paper: string;
  settings: AskSettings | null;
  /** Null while it is being found out. */
  status: AskStatus | null;
  pageLabel: (page: number) => string;
  /** What was typed and not sent when the panel was last closed or showed another paper. Read once. */
  draft: string;
  onDraft: (text: string) => void;
  /** Set when the panel should take focus: the question box, once it is there. */
  wantsFocus: React.RefObject<boolean>;
  onSettings: (settings: AskSettings) => void;
  onCheckAgain: () => void;
  /** What the question will be about: a passage chosen with Q. */
  about: Passage | null;
  onForgetAbout: () => void;
  onReady: (question: ReadyQuestion) => void;
  /** Escape: back to the paper. */
  onLeave: () => void;
  onAsk: (question: string) => void;
  onStop: () => void;
  onNewChat: () => void;
}

export function AskPanel(props: Props) {
  const { wantsFocus } = props;
  const root = useRef<HTMLDivElement>(null);
  // Focus waits on the panel itself while there is no box yet (Claude Code is
  // being looked for), and goes on to the box unless the reader has moved it.
  useEffect(() => {
    const box = root.current?.querySelector<HTMLElement>(".ask-question");
    if (wantsFocus.current || (box && document.activeElement === root.current)) (box ?? root.current)?.focus();
    wantsFocus.current = false;
  });
  return (
    <div ref={root} className="ask-root" tabIndex={-1}>
      <Contents {...props} />
    </div>
  );
}

function Contents(props: Props) {
  const { settings, status, onSettings, onCheckAgain, wantsFocus } = props;
  if (!settings) return null;
  if (!settings.on) {
    return (
      <div className="ask-setup">
        <p>Ask questions about the paper you are reading. Claude Code on this computer answers them, with your own account and within its usage limits.</p>
        <p>
          When you ask, the paper’s text, the page you are on and your question are sent to Anthropic. Nothing is sent when you only open or read a
          paper.
        </p>
        <p>Claude can also read the notes in the Obsidian vault you have chosen in Tourmaline. It changes a note only when you ask, and after you allow it.</p>
        <button type="button" className="button primary" onClick={() => {
            // (The button goes away; focus goes on to the question.)
            wantsFocus.current = true;
            onSettings({ ...settings, on: true });
          }}
        >
          Turn on Ask
        </button>
      </div>
    );
  }
  if (!status) return <p className="ask-setup muted" role="status">Looking for Claude Code…</p>;
  if (status.problem) {
    return (
      <div className="ask-setup" role="status">
        <Problem status={status} />
        <button
          type="button"
          className="button"
          onClick={() => {
            wantsFocus.current = true;
            onCheckAgain();
          }}
        >
          Check again
        </button>
      </div>
    );
  }
  return <Conversation {...props} settings={settings} />;
}

function Problem({ status }: { status: AskStatus }) {
  switch (status.problem) {
    case "missing":
      return <p>Claude Code isn’t installed on this computer. Install it from claude.com/claude-code, run it once in a terminal to sign in, then check again.</p>;
    case "old":
      return (
        <p>
          Claude Code {status.version} is too old for Ask. Run <code>claude update</code> in a terminal, then check again.
        </p>
      );
    case "signedOut":
      return (
        <p>
          Claude Code isn’t signed in. Run <code>claude</code> in a terminal and sign in there, then check again.
        </p>
      );
    default:
      return <p>Claude Code couldn’t be started{status.detail ? `: ${status.detail}` : ""}.</p>;
  }
}

const BUSY = { reading: "Reading the paper…", waiting: "Thinking…", searching: "Looking it up…", asking: "Waiting for you to allow a change to a note.", writing: "Answering…", retrying: "Anthropic isn’t answering; trying again…" };

function Conversation({ asker, paper, settings, status, pageLabel, draft: kept, onDraft, about, onForgetAbout, onReady, onLeave, onSettings, onAsk, onStop, onNewChat }: Props & { settings: AskSettings }) {
  useSyncExternalStore(asker.subscribe, asker.getVersion);
  const chat = asker.chat(paper);
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState(kept);
  const write = (text: string) => {
    setDraft(text);
    onDraft(text);
  };

  // Follows the answer as it comes, until the reader scrolls up to read. It
  // goes by the content's height, which formulas change after the answer's
  // text is in.
  const following = useRef(true);
  const lastTop = useRef(0);
  const toEnd = () => {
    if (following.current && list.current) list.current.scrollTop = list.current.scrollHeight;
  };
  const count = chat.messages.length;
  useLayoutEffect(() => {
    following.current = true;
    toEnd();
  }, [count]);
  useEffect(() => {
    if (!content.current) return;
    const observer = new ResizeObserver(toEnd);
    observer.observe(content.current);
    return () => observer.disconnect();
  }, []);

  const [announcement, setAnnouncement] = useState("");
  const last = chat.messages.at(-1);
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !chat.busy && last) {
      setAnnouncement(last.state === "done" ? "The answer is ready." : last.state === "stopped" ? "Stopped." : "The question couldn’t be answered.");
    } else if (chat.busy) setAnnouncement("");
    wasBusy.current = chat.busy !== null;
  }, [chat.busy, last]);

  const permit = useCallback((id: string, allow: boolean) => asker.permit(paper, id, allow), [asker, paper]);
  const send = () => {
    if (chat.busy || !draft.trim()) return;
    onAsk(draft);
    write("");
  };

  return (
    <div className="ask-panel">
      <div
        className="ask-messages"
        ref={list}
        tabIndex={0}
        role="region"
        aria-label="Chat about this paper"
        onScroll={(e) => {
          const el = e.currentTarget;
          const left = el.scrollHeight - el.scrollTop - el.clientHeight;
          if (left <= 2) following.current = true;
          else if (el.scrollTop < lastTop.current) following.current = false;
          lastTop.current = el.scrollTop;
        }}
      >
        <div ref={content}>
        {count === 0 && <p className="muted">Ask anything about this paper. Claude has read it and knows which page you are on.</p>}
        {chat.messages.map((m) => (
          <Exchange key={m.id} message={m} page={pageLabel(m.about?.page ?? m.page)} onPermit={permit} />
        ))}
        {chat.busy && chat.busy !== "writing" && <p className="ask-busy muted">{BUSY[chat.busy]}</p>}
        </div>
      </div>
      <div className="visually-hidden" role="status">
        {chat.busy ? BUSY[chat.busy] : announcement}
      </div>
      {chat.gap && (
        <p className="ask-gap small">
          {chat.gap === "part"
            ? "This document is too long to send whole, and its pages couldn’t be saved for Claude to search: it has only the ones around the page you were on."
            : "This PDF is a scan: Claude sees only the pages around the one you ask about."}
        </p>
      )}
      {chat.noVault && <p className="ask-gap small">Claude can’t use your notes. {chat.noVault}</p>}
      <form
        className="ask-form"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        {about && (
          <div className="ask-about">
            <PassageQuote passage={about} page={pageLabel(about.page)} />
            <button
              type="button"
              className="icon-button"
              onClick={() => {
                onForgetAbout();
                document.getElementById(`${id}-question`)?.focus();
              }}
              title="Don’t ask about this passage"
              aria-label="Don’t ask about this passage"
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        )}
        {!chat.busy && !draft && (
          <div className="ask-ready">
            {(about ? (["explain", "define"] as const) : (["summarise", "define"] as const)).map((which) => (
              <button key={which} type="button" className="chip" onClick={() => onReady(which)}>
                {READY[which]}
              </button>
            ))}
          </div>
        )}
        <label className="visually-hidden" htmlFor={`${id}-question`}>
          Question about this paper
        </label>
        <textarea
          id={`${id}-question`}
          className="text-input ask-question"
          rows={3}
          placeholder={about ? (about.kind === "figure" ? "Ask about this figure" : "Ask about this passage") : "Ask about this paper"}
          value={draft}
          onChange={(e) => write(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              onLeave();
              return;
            }
            // Shift+Enter starts a new line. (Enter that ends composing a character doesn't send.)
            // Alt+Enter is a command's.
            if (e.key !== "Enter" || e.shiftKey || e.altKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            send();
          }}
        />
        <div className="ask-controls">
          <select
            className="select"
            aria-label="Model"
            value={settings.model}
            onChange={(e) => onSettings({ ...settings, model: e.target.value as AskModel })}
          >
            {MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
          <select
            className="select"
            aria-label="Effort"
            value={settings.effort}
            onChange={(e) => onSettings({ ...settings, effort: e.target.value as AskEffort })}
          >
            {EFFORTS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
          <span className="ask-spacer" />
          <button type="button" className="icon-button" onClick={onNewChat} disabled={count === 0} title="New chat" aria-label="New chat">
            <Icon name="add" size={16} />
          </button>
          {chat.busy ? (
            // Keys: as one element, the click that stops would go on to submit
            // the form, and a double click on Ask would stop the answer.
            <button
              key="stop"
              type="button"
              className="icon-button"
              onClick={(e) => e.detail < 2 && onStop()}
              title="Stop answering"
              aria-label="Stop answering"
            >
              <Icon name="stop" size={16} />
            </button>
          ) : (
            <button key="ask" type="submit" className="icon-button" disabled={!draft.trim()} title="Ask (Enter)" aria-label="Ask">
              <Icon name="send" size={16} />
            </button>
          )}
        </div>
        <Usage limits={asker.limits} />
        {status?.method && status.method !== "claude.ai" && (
          <p className="small muted ask-usage">Claude Code isn’t using a Claude plan here (it is signed in with {status.method}), so answers may be billed.</p>
        )}
      </form>
    </div>
  );
}

const READY: Record<ReadyQuestion, string> = { explain: "Explain", define: "Define the terms", summarise: "Summarise this page" };

function PassageQuote({ passage, page }: { passage: Passage; page: string }) {
  return passage.kind === "figure" ? <p className="ask-quote">The figure on page {page}</p> : <blockquote className="ask-quote">{passage.text}</blockquote>;
}

/** (Memo: only the last one changes while an answer comes in.) */
const Exchange = memo(function Exchange({ message, page, onPermit }: { message: Message; page: string; onPermit: (id: string, allow: boolean) => void }) {
  return (
    <article className="ask-exchange" aria-label={`Question on page ${page}`}>
      <div className="ask-asked">
        <span className="small muted">Page {page}</span>
        {message.about && <PassageQuote passage={message.about} page={page} />}
        <p>{message.question}</p>
      </div>
      {message.answer && <NoteView text={message.answer} className="ask-answer" />}
      {message.changes.map((c) => (
        <AskWrite key={c.id} change={c} onPermit={(allow) => onPermit(c.id, allow)} />
      ))}
      {message.opened.length > 0 && message.state !== "answering" && <NoteView text={`Read: ${message.opened.join(", ")}`} className="ask-opened" />}
      {message.state === "stopped" && <p className="small muted">Stopped.</p>}
      {message.state === "failed" && <p className="ask-error">Couldn’t answer: {message.error}</p>}
    </article>
  );
});

/** How much of the plan's limits is used, as Claude Code last said. */
function Usage({ limits }: { limits: Asker["limits"] }) {
  if (!limits) return null;
  const percent = (l: Limit) => `${Math.round(l.used * 100)}%`;
  const parts = [limits.session && `${percent(limits.session)} of the 5-hour limit`, limits.week && `${percent(limits.week)} of the weekly limit`].filter(Boolean);
  const resets = limits.session?.resetsAt;
  return (
    <p
      className="small muted ask-usage"
      title={resets ? `The 5-hour limit starts again at ${new Date(resets * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : undefined}
    >
      Used: {parts.join(", ")}
    </p>
  );
}
