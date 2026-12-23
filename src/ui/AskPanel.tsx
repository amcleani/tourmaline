import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { Chat, Message } from "../ask/asker";
import type { Limit } from "../ask/protocol";
import { EFFORTS, MODELS, type AskEffort, type AskModel, type AskSettings } from "../ask/settings";
import { NoteView } from "../notes/NoteView";
import type { AskStatus } from "../platform/ask";
import { Icon } from "./icons";

interface Props {
  chat: Chat;
  settings: AskSettings | null;
  /** Null while it is being found out. */
  status: AskStatus | null;
  limits: { session: Limit | null; week: Limit | null } | null;
  pageLabel: (page: number) => string;
  /** What was typed and not sent, kept while the panel is closed or shows another paper. */
  draft: string;
  onDraft: (text: string) => void;
  /** Set when the question box should take focus as soon as it is there. */
  wantsFocus: React.RefObject<boolean>;
  onSettings: (settings: AskSettings) => void;
  onCheckAgain: () => void;
  onAsk: (question: string) => void;
  onStop: () => void;
  onNewChat: () => void;
}

export function AskPanel(props: Props) {
  const { settings, status, onSettings, onCheckAgain } = props;
  if (!settings) return null;
  if (!settings.on) {
    return (
      <div className="ask-setup">
        <p>Ask questions about the paper you are reading. Claude Code on this computer answers them, with your own account and within its usage limits.</p>
        <p>
          When you ask, the paper’s text, the page you are on and your question are sent to Anthropic. Nothing is sent when you only open or read a
          paper.
        </p>
        <button type="button" className="button primary" onClick={() => onSettings({ ...settings, on: true })}>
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
        <button type="button" className="button" onClick={onCheckAgain}>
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

const BUSY = { reading: "Reading the paper…", waiting: "Thinking…", writing: "Answering…", retrying: "Anthropic isn’t answering; trying again…" };

function Conversation({ chat, settings, limits, pageLabel, draft, onDraft, wantsFocus, onSettings, onAsk, onStop, onNewChat }: Props & { settings: AskSettings }) {
  const id = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!wantsFocus.current) return;
    wantsFocus.current = false;
    box.current?.focus();
  });

  // Follows the answer as it comes, unless the reader scrolled up to read.
  const following = useRef(true);
  const count = chat.messages.length;
  useLayoutEffect(() => {
    following.current = true;
  }, [count]);
  useLayoutEffect(() => {
    if (following.current && list.current) list.current.scrollTop = list.current.scrollHeight;
  });

  const [announcement, setAnnouncement] = useState("");
  const last = chat.messages.at(-1);
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !chat.busy && last) {
      setAnnouncement(last.state === "done" ? "The answer is ready." : last.state === "stopped" ? "Stopped." : "The question couldn’t be answered.");
    } else if (chat.busy) setAnnouncement("");
    wasBusy.current = chat.busy !== null;
  }, [chat.busy, last]);

  const send = () => {
    if (chat.busy || !draft.trim()) return;
    onAsk(draft);
    onDraft("");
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
          following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {count === 0 && <p className="muted">Ask anything about this paper. Claude has read it and knows which page you are on.</p>}
        {chat.messages.map((m) => (
          <Exchange key={m.id} message={m} page={pageLabel(m.page)} />
        ))}
        {chat.busy && chat.busy !== "writing" && <p className="ask-busy muted">{BUSY[chat.busy]}</p>}
      </div>
      <div className="visually-hidden" role="status">
        {chat.busy ? BUSY[chat.busy] : announcement}
      </div>
      {chat.gap && (
        <p className="ask-gap small">
          {chat.gap === "part"
            ? "This document is too long to send whole: Claude has the pages around the one you were on."
            : "This PDF has no text Claude can read; it is probably a scan."}
        </p>
      )}
      <form
        className="ask-form"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <label className="visually-hidden" htmlFor={`${id}-question`}>
          Question about this paper
        </label>
        <textarea
          id={`${id}-question`}
          ref={box}
          className="text-input ask-question"
          rows={3}
          placeholder="Ask about this paper"
          value={draft}
          onChange={(e) => onDraft(e.target.value)}
          onKeyDown={(e) => {
            // Shift+Enter starts a new line. (Enter that ends composing a character doesn't send.)
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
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
            <button type="button" className="icon-button" onClick={onStop} title="Stop answering" aria-label="Stop answering">
              <Icon name="stop" size={16} />
            </button>
          ) : (
            <button type="submit" className="icon-button" disabled={!draft.trim()} title="Ask (Enter)" aria-label="Ask">
              <Icon name="send" size={16} />
            </button>
          )}
        </div>
        <Usage limits={limits} />
      </form>
    </div>
  );
}

function Exchange({ message, page }: { message: Message; page: string }) {
  return (
    <article className="ask-exchange" aria-label={`Question on page ${page}`}>
      <div className="ask-asked">
        <span className="small muted">Page {page}</span>
        <p>{message.question}</p>
      </div>
      {message.answer && <NoteView text={message.answer} className="ask-answer" />}
      {message.state === "stopped" && <p className="small muted">Stopped.</p>}
      {message.state === "failed" && <p className="ask-error">Couldn’t answer: {message.error}</p>}
    </article>
  );
}

/** How much of the plan's limits is used, as Claude Code last said. */
function Usage({ limits }: { limits: Props["limits"] }) {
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
