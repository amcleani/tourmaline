import type { AskProcessEvent, AskProcesses } from "../platform/ask";
import { INSTRUCTIONS, openingText, PAPER_BUDGET, questionText, readPaper, type Paper, type PageOfText, type Turn } from "./context";
import { readLine, type Limit } from "./protocol";
import type { AskSettings } from "./settings";

// The chats, one per paper, and the Claude Code process behind each. The
// chat is kept here; a process is only as good as its next answer. It starts
// with the first question and is ended when idle, when another paper needs
// its place, or when the model changes; the next question then starts one with
// the paper and the chat so far.

export interface Message {
  id: number;
  question: string;
  /** The page on screen when it was asked (0-based). */
  page: number;
  answer: string;
  state: "answering" | "done" | "stopped" | "failed";
  /** Why there is no answer, or no more of it. */
  error: string | null;
}

export interface Chat {
  messages: readonly Message[];
  /** What is going on for the last message. */
  busy: "reading" | "waiting" | "writing" | "retrying" | null;
  /** Something the reader should know about what Claude has of the paper. */
  gap: "part" | "no-text" | null;
}

export const EMPTY_CHAT: Chat = { messages: [], busy: null, gap: null };

/** Claude Code processes kept at once; each takes a few hundred MB. */
const MAX_PROCESSES = 2;
const IDLE_MS = 15 * 60_000;
/** How long a stop may take before the process is ended instead. */
const STOP_MS = 4_000;
/** Redraws while an answer comes in are at least this far apart. */
const DRAW_MS = 80;
/** Less text than this per page: a scan. */
const SCANNED = 40;

interface Process {
  settings: string;
  sent: Set<number>;
  used: number;
  idle?: ReturnType<typeof setTimeout>;
  stopping?: ReturnType<typeof setTimeout>;
}

export class Asker {
  private chats = new Map<string, Chat>();
  private processes = new Map<string, Process>();
  private listeners = new Set<() => void>();
  private drawing: ReturnType<typeof setTimeout> | undefined;
  private nextId = 1;
  private cleared: Promise<void> | null = null;
  /** Starting and ending a paper's process, one after the other: an end must not overtake the start it is for. */
  private calls = new Map<string, Promise<void>>();
  limits: { session: Limit | null; week: Limit | null } | null = null;

  constructor(
    private platform: AskProcesses,
    private budget = PAPER_BUDGET,
  ) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  /** Changes whenever something shown does. */
  version = 0;
  getVersion = () => this.version;

  private changed(soon = false) {
    if (soon) {
      this.drawing ??= setTimeout(() => this.changed(), DRAW_MS);
      return;
    }
    clearTimeout(this.drawing);
    this.drawing = undefined;
    this.version++;
    this.listeners.forEach((l) => l());
  }

  chat(paper: string): Chat {
    return this.chats.get(paper) ?? EMPTY_CHAT;
  }

  private update(paper: string, patch: Partial<Chat>, soon = false) {
    this.chats.set(paper, { ...this.chat(paper), ...patch });
    this.changed(soon);
  }

  private last(paper: string): Message | undefined {
    return this.chat(paper).messages.at(-1);
  }

  private updateLast(paper: string, patch: Partial<Message>, chat: Partial<Chat> = {}, soon = false) {
    const messages = this.chat(paper).messages;
    const last = messages.at(-1);
    if (last) this.update(paper, { messages: [...messages.slice(0, -1), { ...last, ...patch }], ...chat }, soon);
  }

  /** Whether message `id` is still being answered (not stopped, nor its chat cleared). */
  private answering(paper: string, id: number): boolean {
    const last = this.last(paper);
    return last?.id === id && last.state === "answering";
  }

  async ask(paper: string, source: Paper, page: number, question: string, settings: AskSettings): Promise<void> {
    if (this.chat(paper).busy || !question.trim()) return;
    const earlier: Turn[] = this.chat(paper)
      .messages.filter((m) => m.answer.trim())
      .map((m) => ({ question: m.question, answer: m.answer }));
    const id = this.nextId++;
    const message: Message = { id, question: question.trim(), page, answer: "", state: "answering", error: null };
    this.update(paper, { messages: [...this.chat(paper).messages, message], busy: "reading" });
    try {
      const wanted = `${settings.model} ${settings.effort}`;
      let process = this.processes.get(paper);
      if (process && process.settings !== wanted) {
        this.end(paper);
        process = undefined;
      }
      let text: string;
      if (process) {
        clearTimeout(process.idle);
        text = questionText(message.question, page, await this.unsent(process, source, page), source.label);
        if (!this.answering(paper, id)) return;
      } else {
        const [title, read] = await Promise.all([source.title(), readPaper(source, page, this.budget)]);
        if (!this.answering(paper, id)) return;
        const characters = read.pages.reduce((n, p) => n + p.text.trim().length, 0);
        this.update(paper, { gap: characters < SCANNED * read.pages.length ? "no-text" : read.complete ? null : "part" });
        process = { settings: wanted, sent: new Set(read.pages.map((p) => p.index)), used: 0 };
        text = `${openingText({ ...source, title }, read, earlier)}\n\n${questionText(message.question, page, [], source.label)}`;
        await this.start(paper, process, settings);
        if (!this.answering(paper, id)) return;
      }
      // It may have ended by itself in the meantime.
      if (this.processes.get(paper) !== process) throw new Error("Claude Code ended unexpectedly");
      process.used = Date.now();
      this.update(paper, { busy: "waiting" });
      await this.platform.send(paper, text);
    } catch (e) {
      if (!this.answering(paper, id)) return;
      this.end(paper);
      this.finish(paper, "failed", e instanceof Error ? e.message : String(e));
    }
  }

  /** The page being read and its neighbours, if this process hasn't had them (a long document). */
  private async unsent(process: Process, source: Paper, page: number): Promise<PageOfText[]> {
    const missing = [page - 1, page, page + 1].filter((i) => i >= 0 && i < source.pageCount && !process.sent.has(i));
    const pages = await Promise.all(missing.map(async (index) => ({ index, text: await source.pageText(index) })));
    missing.forEach((i) => process.sent.add(i));
    return pages;
  }

  private async start(paper: string, process: Process, settings: AskSettings) {
    // Chats of the page before a reload, which nothing listens to any more.
    await (this.cleared ??= this.platform.closeAll());
    const others = [...this.processes].filter(([key]) => !this.chat(key).busy).sort((a, b) => a[1].used - b[1].used);
    while (this.processes.size >= MAX_PROCESSES && others.length > 0) this.end(others.shift()![0]);
    this.processes.set(paper, process);
    const options = { model: settings.model, effort: settings.effort, instructions: INSTRUCTIONS };
    await this.inTurn(paper, () =>
      this.platform.start(paper, options, (event) => {
        // (Not from one that has been replaced.)
        if (this.processes.get(paper) === process) this.receive(paper, process, event);
      }),
    );
  }

  private inTurn(paper: string, call: () => Promise<void>): Promise<void> {
    const mine = (this.calls.get(paper) ?? Promise.resolve()).then(call);
    this.calls.set(
      paper,
      mine.catch(() => {}),
    );
    return mine;
  }

  private receive(paper: string, process: Process, event: AskProcessEvent) {
    const busy = this.chat(paper).busy !== null;
    if (event.type === "exit") {
      this.forget(paper);
      if (busy) this.finish(paper, process.stopping ? "stopped" : "failed", process.stopping ? null : event.detail || "Claude Code ended unexpectedly");
      return;
    }
    const e = readLine(event.line);
    if (!e) return;
    if (e.kind === "limits") {
      this.limits = { session: e.session, week: e.week };
      this.changed(true);
      return;
    }
    // After a stop that was given up on, or before the first question.
    if (!busy) return;
    const answer = this.last(paper)?.answer ?? "";
    if (process.stopping && e.kind !== "done") return;
    if (e.kind === "text") this.updateLast(paper, { answer: answer + e.text }, { busy: "writing" }, true);
    else if (e.kind === "break") {
      if (answer) this.updateLast(paper, { answer: `${answer.trimEnd()}\n\n` }, {}, true);
    } else if (e.kind === "retry") this.update(paper, { busy: "retrying" });
    else if (process.stopping) this.finish(paper, "stopped", null);
    else if (e.error) this.finish(paper, "failed", e.error);
    else {
      if (!answer.trim()) this.updateLast(paper, { answer: e.text });
      this.finish(paper, "done", null);
    }
  }

  private finish(paper: string, state: Message["state"], error: string | null) {
    const process = this.processes.get(paper);
    if (process) {
      clearTimeout(process.stopping);
      clearTimeout(process.idle);
      process.stopping = undefined;
      process.used = Date.now();
      process.idle = setTimeout(() => this.end(paper), IDLE_MS);
    }
    this.updateLast(paper, { state, error }, { busy: null });
  }

  /** Stops the answer being written; what there is of it stays. */
  stop(paper: string) {
    const busy = this.chat(paper).busy;
    const process = this.processes.get(paper);
    if (!busy || process?.stopping) return;
    if (!process || busy === "reading") {
      // Nothing has been asked yet. A process just being started has no paper: it is of no use.
      if (process && process.used === 0) this.end(paper);
      this.finish(paper, "stopped", null);
      return;
    }
    const giveUp = () => {
      this.end(paper);
      this.finish(paper, "stopped", null);
    };
    process.stopping = setTimeout(giveUp, STOP_MS);
    this.platform.interrupt(paper).catch(() => {
      if (this.processes.get(paper) === process && process.stopping) giveUp();
    });
  }

  /** Forgets the chat about a paper. */
  clear(paper: string) {
    this.end(paper);
    this.chats.delete(paper);
    this.changed();
  }

  private forget(paper: string) {
    const process = this.processes.get(paper);
    clearTimeout(process?.idle);
    clearTimeout(process?.stopping);
    this.processes.delete(paper);
  }

  private end(paper: string) {
    if (!this.processes.has(paper)) return;
    this.forget(paper);
    this.inTurn(paper, () => this.platform.close(paper)).catch((e) => console.error("Could not end Claude Code", e));
  }
}
