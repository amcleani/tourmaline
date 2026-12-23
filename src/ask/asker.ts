import type { AskContent, AskProcessEvent, AskProcesses, Picture } from "../platform/ask";
import { BOOK_BUDGET, bookPages, INSTRUCTIONS, openingText, ownText, PAPER_BUDGET, questionText, readPaper, vaultInstructions, type Extent, type Paper, type PageOfText, type Turn } from "./context";
import { decodeChat, encodeChat } from "./chatStore";
import type { Passage } from "./passage";
import { readLine, type Limit } from "./protocol";
import type { AskSettings } from "./settings";

// The chats, one per paper, and the Claude Code process behind each. The
// chat is kept here; a process is only as good as its next answer. It starts
// with the first question and is ended when idle, when another paper needs
// its place, or when the model changes; the next question then starts one with
// the paper and the chat so far.

/** A change to a note that Claude asked for. */
export interface NoteChange {
  id: string;
  /** The use of the tool that makes it. */
  tool: string;
  /** In the vault. */
  path: string;
  before: string | null;
  after: string;
  state: "asked" | "allowed" | "refused" | "cancelled" | "failed";
  error: string | null;
  /** Its texts were too long to keep with the chat. */
  cut?: boolean;
}

export interface Message {
  id: number;
  question: string;
  about: Passage | null;
  /** The page on screen when it was asked (0-based). */
  page: number;
  /** The version of the paper (Paper.version) it was asked about. */
  version: string;
  answer: string;
  state: "answering" | "done" | "stopped" | "failed";
  changes: readonly NoteChange[];
  /** It looked into the reader's notes for this. */
  notes: boolean;
  /** Files of the vault it read for this, by name. */
  opened: readonly string[];
  /** Why there is no answer, or no more of it. */
  error: string | null;
}

export interface Chat {
  messages: readonly Message[];
  /** What is going on for the last message. */
  busy: "reading" | "waiting" | "searching" | "asking" | "writing" | "retrying" | null;
  /** Something the reader should know about what Claude has of the paper. */
  gap: "part" | "scan" | null;
  /** Something the reader should know about how Claude may use the vault. */
  vaultNote: string | null;
}

export const EMPTY_CHAT: Chat = { messages: [], busy: null, gap: null, vaultNote: null };

/** Claude Code processes kept at once; each takes a few hundred MB. */
const MAX_PROCESSES = 2;
const IDLE_MS = 15 * 60_000;
/** How long a stop may take before the process is ended instead. */
const STOP_MS = 4_000;
/** Redraws while an answer comes in are at least this far apart. */
const DRAW_MS = 80;
/** The most Rust allows (assistant.rs): more than MAX_PROCESSES only while all are answering. */
const LIMIT = 4;
/** Less text than this on a page: a scan's. */
const SCANNED = 40;
/** A scan up to this long is shown to Claude whole; of a longer one, this many pages before and after the one asked about. */
const WHOLE_SCAN = 30;
const AROUND = 2;
/** The most one question's pictures may take (base64). */
const MAX_PICTURES = 16_000_000;

/** Where chats are kept between sessions, by paper. */
export interface ChatKeeper {
  load(paper: string): Promise<string | null>;
  /** "" for none. */
  save(paper: string, chat: string): Promise<void>;
}

interface Process {
  /** The model, the effort and the version of the paper it was started with. */
  settings: string;
  /** The vault it may read. */
  vault: string | null;
  /** Pages whose text, and whose picture, it has been sent. */
  sent: Set<number>;
  pictured: Set<number>;
  extent: Extent;
  /** Files being opened, by the use of the tool. */
  opening: Map<string, string>;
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
    private keeper: ChatKeeper | null = null,
  ) {}

  private opened = new Map<string, Promise<void>>();
  /** Papers whose stored chat couldn't be read. */
  private unread = new Set<string>();
  /** Brings back a paper's chat from an earlier session, once. */
  open(paper: string): Promise<void> {
    if (!this.keeper) return Promise.resolve();
    let opening = this.opened.get(paper);
    if (!opening) {
      opening = this.keeper
        .load(paper)
        .then((json) => {
          const messages = decodeChat(json).map((m) => ({ ...m, id: this.nextId++ }));
          // (A chat that came here in the meantime, with `move`, stays.)
          if (messages.length > 0 && this.chat(paper).messages.length === 0) this.update(paper, { messages });
        })
        .then(() => void this.unread.delete(paper))
        .catch((e) => {
          console.error("Could not load the chat about this paper", e);
          // Tried again next time; until then what is stored isn't written over.
          this.unread.add(paper);
          this.opened.delete(paper);
        });
      this.opened.set(paper, opening);
    }
    return opening;
  }

  private saving: Promise<unknown> = Promise.resolve();
  private keep(paper: string) {
    const { keeper } = this;
    if (!keeper || this.unread.has(paper)) return;
    const chat = encodeChat(this.chat(paper));
    // One after the other, so that the last one stays.
    this.saving = this.saving.then(() => keeper.save(paper, chat)).catch((e) => console.error("Could not save the chat about this paper", e));
  }
  /** Before quitting: what is still being answered is kept as far as it is. */
  async flush(): Promise<void> {
    for (const [paper, chat] of this.chats) if (chat.busy) this.keep(paper);
    await this.saving;
  }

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

  /** `about`: the passage the question is about; `page`: the one on screen. */
  async ask(paper: string, source: Paper, page: number, question: string, settings: AskSettings & { vault?: string | null }, about: Passage | null = null): Promise<void> {
    if (this.keeper) await this.open(paper);
    if (this.chat(paper).busy || !question.trim()) return;
    const earlier: Turn[] = this.chat(paper)
      .messages.filter((m) => m.answer.trim() || m.changes.some((c) => c.state === "allowed"))
      .map((m) => ({ about: m.about, question: m.question, answer: m.answer + m.changes.map((c) => (c.state === "allowed" ? `\n(You ${c.before === null ? "created" : "changed"} the note ${c.path}.)` : "")).join("") }));
    const id = this.nextId++;
    const message: Message = { id, question: question.trim(), about, page, version: source.version, answer: "", changes: [], notes: false, opened: [], state: "answering", error: null };
    const vault = settings.vault ?? null;
    this.update(paper, { messages: [...this.chat(paper).messages, message], busy: "reading" });
    try {
      const wanted = [settings.model, settings.effort, source.version, vault].join(" ");
      let process = this.processes.get(paper);
      if (process && process.settings !== wanted) {
        this.end(paper);
        process = undefined;
      }
      // What the question is about is what Claude must have, wherever the reader is by now.
      const at = about?.page ?? page;
      let title: string | null = null;
      let pages: PageOfText[];
      if (process) {
        clearTimeout(process.idle);
        pages = await this.unsent(process, source, at);
        if (!this.answering(paper, id)) return;
      } else {
        const read = await this.read(source, at, () => this.answering(paper, id));
        title = await source.title();
        if (!read || !this.answering(paper, id)) return;
        const { extent } = read;
        pages = read.pages;
        process = { settings: wanted, vault, sent: new Set(), pictured: new Set(), extent, opening: new Map(), used: 0 };
        // Chats of the page before a reload, which nothing listens to any more.
        await (this.cleared ??= this.platform.closeAll()).catch((e) => {
          this.cleared = null;
          throw e;
        });
        if (!this.answering(paper, id)) return;
        await this.start(paper, process, settings, source.version);
        if (!this.answering(paper, id)) return;
      }
      const pictures = await this.pictures(process, source, at, about, () => this.answering(paper, id));
      if (!this.answering(paper, id)) return;
      let opening = "";
      if (title !== null) {
        // (Not every page of a scan may have been drawn, or had room.)
        if (process.extent.kind === "scan") process.extent = { kind: "scan", all: pictures.pages.length === source.pageCount };
        const { extent } = process;
        this.update(paper, { gap: extent.kind === "part" ? "part" : extent.kind === "scan" && !extent.all ? "scan" : null });
        opening = `${openingText({ ...source, title }, pages, extent, earlier)}\n\n`;
      }
      const asked = { at: page, about, pages: title === null ? pages : [], pictured: pictures.pages };
      const text = opening + questionText(message.question, asked, source.label);
      // It may have ended by itself in the meantime.
      if (this.processes.get(paper) !== process) throw new Error("Claude Code ended unexpectedly");
      process.used = Date.now();
      this.update(paper, { busy: "waiting" });
      await this.platform.send(paper, [...pictures.content, { type: "text", text }]);
      pages.forEach((p) => process.sent.add(p.index));
      pictures.pages.forEach((p) => process.pictured.add(p));
    } catch (e) {
      if (!this.answering(paper, id)) return;
      this.end(paper);
      this.finish(paper, "failed", e instanceof Error ? e.message : String(e));
    }
  }

  /** What a new process is given of the paper; null if no longer wanted. */
  private async read(source: Paper, at: number, wanted: () => boolean): Promise<{ pages: PageOfText[]; extent: Extent } | null> {
    const read = await readPaper(source, at, this.budget, wanted);
    if (!read) return null;
    const empty = ownText(read.pages.map((p) => p.text)).filter((t) => t.trim().length < SCANNED).length;
    if (empty > read.pages.length / 2) return { pages: read.pages, extent: { kind: "scan", all: source.pageCount <= WHOLE_SCAN } };
    if (read.complete) return { pages: read.pages, extent: { kind: "whole" } };
    try {
      let folder = await this.platform.book(source.version);
      if (folder === null) {
        const files = await bookPages(source, wanted);
        if (!files) return null;
        folder = await this.platform.saveBook(source.version, files);
      }
      const near = await readPaper(source, at, Math.min(BOOK_BUDGET, this.budget), wanted);
      const outline = await source.outline().catch(() => []);
      return near && { pages: near.pages, extent: { kind: "book", folder, outline } };
    } catch (e) {
      if (!wanted()) return null;
      console.error("Could not save the document's pages for Claude", e);
      return { pages: read.pages, extent: { kind: "part" } };
    }
  }

  /** The page being read and its neighbours, if this process hasn't had them (a long document). */
  private async unsent(process: Process, source: Paper, page: number): Promise<PageOfText[]> {
    const missing = [page - 1, page, page + 1].filter((i) => i >= 0 && i < source.pageCount && !process.sent.has(i));
    return Promise.all(missing.map(async (index) => ({ index, text: await source.pageText(index) })));
  }

  /**
   * Pictures of the page the question is about (of a scan, of its neighbours
   * or of every page too), unless this process has them, and one of the figure.
   */
  private async pictures(
    process: Process,
    source: Paper,
    page: number,
    about: Passage | null,
    wanted: () => boolean,
  ): Promise<{ pages: number[]; content: AskContent[] }> {
    const { extent } = process;
    const scanned = extent.kind === "scan" || (await source.pageText(page)).trim().length < SCANNED;
    const reach = extent.kind === "scan" && extent.all ? source.pageCount : scanned ? AROUND : 0;
    // The nearest first, in case there is no room for all.
    const pages = Array.from({ length: source.pageCount }, (_, i) => i)
      .filter((i) => Math.abs(i - page) <= reach && !process.pictured.has(i))
      .sort((a, b) => Math.abs(a - page) - Math.abs(b - page));
    const drawn = new Map<number, Picture>();
    let size = 0;
    for (const index of pages) {
      if (!wanted() || size > MAX_PICTURES) break;
      try {
        const picture = await source.picture(index, undefined, pages.length > 5);
        size += picture.data.length;
        drawn.set(index, picture);
      } catch (e) {
        // The text does without them; a figure can't.
        console.error("Could not draw a page for Claude", e);
      }
    }
    const order = [...drawn.keys()].sort((a, b) => a - b);
    const content: AskContent[] = order.map((index) => ({ type: "image", ...drawn.get(index)! }));
    if (about?.kind === "figure" && wanted()) content.push({ type: "image", ...(await source.picture(about.page, about.rect)) });
    return { pages: order, content };
  }

  private async start(paper: string, process: Process, settings: AskSettings, version: string) {
    this.trim(MAX_PROCESSES - 1);
    if (this.processes.size >= LIMIT) throw new Error("Claude is still answering about other papers. Wait for one of them, or stop it, then ask again.");
    this.processes.set(paper, process);
    // A vault whose rules can't be read is left alone; the paper can still be asked about.
    let instructions = INSTRUCTIONS;
    let vaultNote: string | null = null;
    if (process.vault !== null) {
      try {
        const rules = (await this.platform.vaultRules()) ?? "";
        instructions += vaultInstructions(process.vault, rules);
        if (rules.endsWith("(cut here)")) vaultNote = "The vault’s CLAUDE.md is too long to send whole: Claude has only its beginning.";
      } catch (e) {
        vaultNote = `Claude can’t use your notes. ${e instanceof Error ? e.message : String(e)}`;
        process.vault = null;
      }
    }
    if (this.processes.get(paper) !== process) return;
    this.update(paper, { vaultNote });
    const book = process.extent.kind === "book" ? version : null;
    const options = { model: settings.model, effort: settings.effort, instructions };
    await this.inTurn(paper, () =>
      this.platform.start(paper, options, { vault: process.vault !== null, book }, (event) => {
        // (Not from one that has been replaced.)
        if (this.processes.get(paper) === process) this.receive(paper, process, event);
      }),
    );
  }

  /** Ends idle processes, the one used longest ago first, until `keep` are left. */
  private trim(keep: number) {
    const idle = [...this.processes].filter(([key]) => !this.chat(key).busy).sort((a, b) => a[1].used - b[1].used);
    while (this.processes.size > keep && idle.length > 0) this.end(idle.shift()![0]);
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
    if (event.type === "writeCancelled") {
      this.setChange(paper, event.id, { state: "cancelled" });
      return;
    }
    if (event.type === "write") {
      const { id, tool, path, before, after } = event;
      if (!busy || process.stopping) {
        void this.platform.permit(paper, id, false, before).catch(() => {});
        return;
      }
      const change: NoteChange = { id, tool, path, before, after, state: "asked", error: null };
      this.updateLast(paper, { changes: [...(this.last(paper)?.changes ?? []), change] }, { busy: "asking" });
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
    // While a change waits for the reader, Claude can still be writing the next one.
    const now = (busy: Chat["busy"]) => ({ busy: this.asked(paper) ? "asking" : busy }) as const;
    if (e.kind === "text") this.updateLast(paper, { answer: answer + e.text }, now("writing"), true);
    else if (e.kind === "lookup") this.update(paper, now("searching"));
    else if (e.kind === "opening") {
      for (const f of e.files) if (!f.search) process.opening.set(f.tool, noteName(f.path, process.vault));
      if (e.files.some((f) => isInside(f.path, process.vault)) && !this.last(paper)?.notes) this.updateLast(paper, { notes: true }, {}, true);
    }
    else if (e.kind === "results") {
      for (const { tool, error } of e.results) {
        const name = process.opening.get(tool);
        process.opening.delete(tool);
        const opened = this.last(paper)?.opened ?? [];
        if (name && error === null && !opened.includes(name)) this.updateLast(paper, { opened: [...opened, name] }, {}, true);
        const change = this.last(paper)?.changes.find((c) => c.tool === tool && c.state === "allowed");
        if (change && error !== null) this.setChange(paper, change.id, { state: "failed", error });
      }
    } else if (e.kind === "break") {
      if (answer) this.updateLast(paper, { answer: `${answer.trimEnd()}\n\n` }, {}, true);
    } else if (e.kind === "retry") this.update(paper, now("retrying"));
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
    const changes = (this.last(paper)?.changes ?? []).map((c) => (c.state === "asked" ? { ...c, state: "cancelled" as const } : c));
    this.updateLast(paper, { state, error, changes }, { busy: null });
    this.trim(MAX_PROCESSES);
    this.keep(paper);
  }

  private setChange(paper: string, id: string, patch: Partial<NoteChange>) {
    const messages = this.chat(paper).messages.map((m) =>
      m.changes.some((c) => c.id === id) ? { ...m, changes: m.changes.map((c) => (c.id === id ? { ...c, ...patch } : c)) } : m,
    );
    const { busy } = this.chat(paper);
    const waiting = messages.at(-1)?.changes.some((c) => c.state === "asked");
    this.update(paper, { messages, busy: busy === "asking" && !waiting ? "waiting" : busy });
  }

  /** The change waiting for the reader's say, if any (the first). */
  asked(paper: string): NoteChange | null {
    return this.last(paper)?.changes.find((c) => c.state === "asked") ?? null;
  }

  /** The reader allows a change Claude asked for, or doesn't. */
  permit(paper: string, id: string, allow: boolean) {
    const change = this.last(paper)?.changes.find((c) => c.id === id && c.state === "asked");
    if (!change) return;
    this.setChange(paper, id, { state: allow ? "allowed" : "refused" });
    this.platform.permit(paper, id, allow, change.before).catch((e) => {
      this.setChange(paper, id, { state: "failed", error: e instanceof Error ? e.message : String(e) });
      this.keep(paper);
    });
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

  /**
   * The paper is now known by another id (it was linked to an entry that had
   * one): its chat goes along, before the one that id may have.
   */
  move(from: string, to: string) {
    if (from === to) return;
    this.stop(from);
    this.end(from);
    // (A stop that was still waiting for its answer.)
    if (this.chat(from).busy) this.finish(from, "stopped", null);
    // (Either may still have to be read.)
    void Promise.all([this.open(from), this.open(to)]).then(() => {
      const moved = this.chat(from).messages;
      if (moved.length === 0) return;
      this.update(to, { messages: [...moved, ...this.chat(to).messages] });
      this.keep(to);
      this.chats.delete(from);
      this.keep(from);
      this.changed();
    });
  }

  /** Forgets the chat about a paper. */
  clear(paper: string) {
    this.end(paper);
    this.chats.delete(paper);
    this.keep(paper);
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

/** A file as the answer's list names it: a note as a wikilink, a page by its number, anything else by its file name. */
function isInside(path: string, vault: string | null): boolean {
  if (!vault) return false;
  const [file, root] = [path, vault].map((p) => p.replace(/\\/g, "/").replace(/\/$/, "").toLowerCase());
  return file === root || file.startsWith(`${root}/`);
}

function noteName(path: string, vault: string | null): string {
  const plain = path.replace(/\\/g, "/");
  // A long document's page (bookPages).
  const page = /\/ask\/[0-9a-f]{64}-\w+\/page-(\d+)\.txt$/.exec(plain);
  if (page) return `p. ${Number(page[1])}`;
  const inside = isInside(path, vault);
  const name = plain.split("/").pop() ?? plain;
  return inside && /\.md$/i.test(name) ? `[[${name.slice(0, -3)}]]` : name;
}
