import { memo, useCallback, useEffect, useMemo, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Asker, Message } from "../ask/asker";
import { linkToPaper, pagesIn, quotesIn, type PaperText, type QuotePlace, type Quotes } from "../ask/answer";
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
  pageCount: number;
  /** The paper's text, to look quotations up in; null if it is closed. */
  paperText: () => Promise<PaperText | null>;
  /** Goes to a page, or to a quotation on it. */
  onFollow: (page: number, quote: QuotePlace | null) => void;
  onCopy: (message: Message) => void;
  /** Whether a question was asked about the version of the file that is open. */
  isOpen: (message: Message) => boolean;
  /** Whether an answer can be saved as a note on what its question was about. */
  canSave: (message: Message) => boolean;
  onSave: (message: Message) => void;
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

function Conversation({ asker, paper, settings, status, pageLabel, draft: kept, onDraft, about, pageCount, paperText, onFollow, onCopy, isOpen, canSave, onSave, onForgetAbout, onReady, onLeave, onSettings, onAsk, onStop, onNewChat }: Props & { settings: AskSettings }) {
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
          <Exchange key={m.id} message={m} page={pageLabel(m.about?.page ?? m.page)} label={pageLabel} pageCount={pageCount} paperText={isOpen(m) ? paperText : null} onFollow={onFollow} onCopy={onCopy} onSave={canSave(m) ? onSave : null} onPermit={permit} />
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
      {chat.vaultNote && <p className="ask-gap small">{chat.vaultNote}</p>}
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

interface ExchangeProps {
  message: Message;
  /** The page asked about, as it is called. */
  page: string;
  label: (page: number) => string;
  pageCount: number;
  /** Null if another version is open: its text needn't be the same. */
  paperText: Props["paperText"] | null;
  onFollow: Props["onFollow"];
  onCopy: (message: Message) => void;
  onSave: ((message: Message) => void) | null;
  onPermit: (id: string, allow: boolean) => void;
}

function Exchange({ message, page, onCopy, onSave, onPermit, ...links }: ExchangeProps) {
  return (
    <article className="ask-exchange" aria-label={`Question on page ${page}`}>
      <div className="ask-asked">
        <span className="small muted">Page {page}</span>
        {message.about && <PassageQuote passage={message.about} page={page} />}
        <p>{message.question}</p>
      </div>
      {message.answer && <Answer message={message} {...links} />}
      {message.changes.map((c) => (
        <AskWrite key={c.id} change={c} onPermit={(allow) => onPermit(c.id, allow)} />
      ))}
      {message.opened.length > 0 && message.state !== "answering" && <NoteView text={`Read: ${message.opened.join(", ")}`} className="ask-opened" />}
      {message.state === "stopped" && <p className="small muted">Stopped.</p>}
      {message.state === "failed" && <p className="ask-error">Couldn’t answer: {message.error}</p>}
      {message.answer && message.state !== "answering" && (
        <div className="ask-actions">
          <button type="button" className="chip" onClick={() => onCopy(message)}>
            Copy
          </button>
          {onSave && (
            <button type="button" className="chip" onClick={() => onSave(message)} title="Highlights the passage, with this answer as its note">
              Save as note
            </button>
          )}
        </div>
      )}
    </article>
  );
}

const NO_QUOTES: Quotes = new Map();

/** An answer, its page numbers and quotations links to the paper. */
const Answer = memo(function Answer({ message, label, pageCount, paperText, onFollow }: Pick<ExchangeProps, "message" | "label" | "pageCount" | "paperText" | "onFollow">) {
  const { answer, state, question, about, notes } = message;
  const [quotes, setQuotes] = useState(NO_QUOTES);
  useEffect(() => {
    if (state === "answering" || !paperText) return;
    let current = true;
    const wanted = quotesIn(answer);
    if (wanted.length === 0) return;
    paperText()
      .then((text) => {
        if (!current || !text?.readable) return;
        const near = pagesIn(answer);
        const asked = `${question}\n${about?.text ?? ""}`;
        const found = new Map<string, QuotePlace | null>();
        for (const q of wanted) {
          const place = text.find(q, near);
          // (Words that aren't in the paper may be the reader's, or from their notes.)
          if (place || (!notes && !asked.includes(q))) found.set(q, place);
        }
        setQuotes(found);
      })
      .catch((e) => console.error("Could not look up the answer's quotations", e));
    return () => {
      current = false;
    };
  }, [answer, state, question, about, notes, paperText]);
  // (`label` is made anew with every render of the app; what it says changes only with the paper.)
  const labels = useRef(label);
  labels.current = label;
  const decorate = useMemo(() => linkToPaper(pageCount, (p) => labels.current(p), quotes), [pageCount, quotes]);
  return (
    // The links inside are what is clicked (or activated with Enter).
    <div
      onClick={(e) => {
        const link = (e.target as HTMLElement).closest<HTMLElement>("a.ask-link");
        if (!link) return;
        const place = link.dataset.quote === undefined ? null : quotes.get(link.dataset.quote);
        onFollow(place?.page ?? Number(link.dataset.page), place ?? null);
      }}
    >
      <NoteView text={answer} className="ask-answer" decorate={decorate} />
    </div>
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
