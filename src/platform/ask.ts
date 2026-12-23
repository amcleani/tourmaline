import { invoke, isTauri } from "./index";

// Ask's side of assistant.rs: the Claude Code processes, one per chat. In a
// browser (npm run dev) a stand-in answers, so the panel can be worked on.

export interface AskStatus {
  problem: "missing" | "old" | "signedOut" | "failed" | null;
  version: string | null;
  plan: string | null;
  method: string | null;
  detail: string | null;
}

export type AskProcessEvent =
  | { type: "line"; line: string }
  /** Claude asks to change a note of the vault: answer with `permit`. */
  | { type: "write"; id: string; tool: string; path: string; before: string | null; after: string }
  | { type: "writeCancelled"; id: string }
  | { type: "exit"; detail: string };

export interface AskOptions {
  model: string;
  effort: string;
  instructions: string;
}

/** A picture in base64. */
export interface Picture {
  data: string;
  jpeg: boolean;
}

/** A part of a message. */
export type AskContent = { type: "text"; text: string } | ({ type: "image" } & Picture);

export interface AskProcesses {
  /**
   * `vault`: Claude may read the chosen vault, and ask to change its notes.
   * `book`: the long document whose saved pages it may read.
   */
  start(chat: string, options: AskOptions, may: { vault: boolean; book: string | null }, onEvent: (event: AskProcessEvent) => void): Promise<void>;
  send(chat: string, content: AskContent[]): Promise<void>;
  /** The folder of a long document's pages, if they were saved; `name`: its SHA-256 and how it was read. */
  book(name: string): Promise<string | null>;
  /** Saves them (page 1 first) as page-0001.txt and so on. */
  saveBook(name: string, pages: string[]): Promise<string>;
  /** The vault's own rules for Claude (its CLAUDE.md); null without a vault. */
  vaultRules(): Promise<string | null>;
  /** The reader's answer to a change; `before` is the note they were shown. */
  permit(chat: string, request: string, allow: boolean, before: string | null): Promise<void>;
  interrupt(chat: string): Promise<void>;
  close(chat: string): Promise<void>;
  closeAll(): Promise<void>;
}

export async function askStatus(): Promise<AskStatus> {
  if (isTauri()) return invoke<AskStatus>("assistant_status");
  return { problem: null, version: "stand-in", plan: null, method: "claude.ai", detail: null };
}

const desktop: AskProcesses = {
  async start(chat, options, may, onEvent) {
    const { Channel } = await import("@tauri-apps/api/core");
    const events = new Channel<AskProcessEvent>();
    events.onmessage = onEvent;
    await invoke("assistant_start", { chat, options, ...may, events });
  },
  send: (chat, content) => invoke("assistant_send", { chat, content }),
  book: (name) => invoke("assistant_book", { name }),
  saveBook: (name, pages) => invoke("assistant_save_book", { name, pages }),
  vaultRules: () => invoke("assistant_vault_rules"),
  permit: (chat, request, allow, before) => invoke("assistant_permit", { chat, request, allow, before }),
  interrupt: (chat) => invoke("assistant_interrupt", { chat }),
  close: (chat) => invoke("assistant_close", { chat }),
  closeAll: () => invoke("assistant_close", { chat: null }),
};

/** Answers every question with a few words, a list and formulas, bit by bit; one with "write" in it asks to change a note first. */
function standIn(): AskProcesses {
  const chats = new Map<string, { onEvent: (e: AskProcessEvent) => void; timer?: ReturnType<typeof setInterval>; permitted?: () => void }>();
  const say = (chat: string, message: unknown) => chats.get(chat)?.onEvent({ type: "line", line: JSON.stringify(message) });
  return {
    async start(chat, _options, _may, onEvent) {
      chats.set(chat, { onEvent });
    },
    async send(chat, content) {
      const text = content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
      const pictures = content.filter((c) => c.type === "image").length;
      const page = /Page (\d+) is on/.exec(text)?.[1] ?? "?";
      const answer = `This is a **stand-in** for the browser. You are on p. ${page}, and sent ${text.length} characters and ${pictures} pictures.\n\n- A formula: $\\|x_k\\| \\le \\|A\\|^k \\|x_0\\|$\n- And one of its own:\n\n$$\\int_0^1 x^2\\,dx = \\tfrac13$$\n\nThat is all it can say.`;
      const c = chats.get(chat);
      if (!c) throw new Error("the chat has ended");
      say(chat, { type: "rate_limit_event", rate_limit_info: { unifiedWindows: { five_hour: { utilization: 0.08, resetsAt: Date.now() / 1000 + 7200 } } } });
      if (/write/i.test(text.split("\n\n").at(-1) ?? "")) {
        c.onEvent({ type: "write", id: "w", tool: "w", path: "Inbox/stand-in.md", before: "# Title\n\nOne\nTwo\nThree\nFour\nFive\n", after: "# Title\n\nOne\nTwo\nThree and a half\nFour\nFive\nSix\n" });
        await new Promise<void>((r) => (c.permitted = r));
      }
      let at = 0;
      c.timer = setInterval(() => {
        const delta = answer.slice(at, (at += 6));
        if (delta) say(chat, { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: delta } } });
        else {
          clearInterval(c.timer);
          say(chat, { type: "result", subtype: "success", is_error: false, result: answer });
        }
      }, 40);
    },
    book: async () => null,
    saveBook: async (name) => `stand-in/${name}`,
    vaultRules: async () => null,
    async permit(chat) {
      chats.get(chat)?.permitted?.();
    },
    async interrupt(chat) {
      clearInterval(chats.get(chat)?.timer);
      say(chat, { type: "result", subtype: "error_during_execution", is_error: true });
    },
    async close(chat) {
      clearInterval(chats.get(chat)?.timer);
      chats.delete(chat);
    },
    async closeAll() {
      for (const chat of [...chats.keys()]) await this.close(chat);
    },
  };
}

export const askProcesses = (): AskProcesses => (isTauri() ? desktop : standIn());
