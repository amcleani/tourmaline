// What Claude Code prints with `--output-format stream-json`, one JSON object
// a line, turned into the few things Ask needs. Kinds not known here are
// ignored: newer versions add some.

/** How much of a usage limit of the reader's plan is used (0-1), and when it starts again (Unix seconds). */
export interface Limit {
  used: number;
  resetsAt: number | null;
}

export type AnswerEvent =
  /** More of the answer. */
  | { kind: "text"; text: string }
  /** The answer goes on in a new paragraph. */
  | { kind: "break" }
  /** It looks something up in the vault. */
  | { kind: "lookup" }
  /** Files it wants to open, and folders or files it searches (full paths), by the use of the tool. */
  | { kind: "opening"; files: { tool: string; path: string; search: boolean }[] }
  /** How uses of tools ended; `error`: why one did nothing. */
  | { kind: "results"; results: { tool: string; error: string | null }[] }
  | { kind: "limits"; session: Limit | null; week: Limit | null }
  /** Anthropic's servers didn't answer; it tries again by itself. */
  | { kind: "retry" }
  /** The answer is complete, or couldn't be given (`error`). */
  | { kind: "done"; text: string; error: string | null };

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const object = (v: unknown): Json => (isObject(v) ? v : {});
const string = (v: unknown): string => (typeof v === "string" ? v : "");

function limit(v: unknown): Limit | null {
  const o = object(v);
  if (typeof o.utilization !== "number") return null;
  return { used: o.utilization, resetsAt: typeof o.resetsAt === "number" ? o.resetsAt : null };
}

function resultText(content: unknown): string {
  const text = typeof content === "string" ? content : Array.isArray(content) ? content.map((c) => string(object(c).text)).join(" ") : "";
  return text.replace(/<\/?tool_use_error>/g, "").trim() || "it failed";
}

export function readLine(line: string): AnswerEvent | null {
  let m: unknown;
  try {
    m = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isObject(m)) return null;
  switch (m.type) {
    case "stream_event": {
      const event = object(m.event);
      if (event.type === "content_block_delta") {
        const delta = object(event.delta);
        return delta.type === "text_delta" && string(delta.text) ? { kind: "text", text: string(delta.text) } : null;
      }
      if (event.type !== "content_block_start") return null;
      const block = object(event.content_block).type;
      return block === "text" ? { kind: "break" } : block === "tool_use" ? { kind: "lookup" } : null;
    }
    case "assistant": {
      const content = object(m.message).content;
      const files = (Array.isArray(content) ? content : [])
        .map(object)
        .filter((c) => c.type === "tool_use" && (c.name === "Read" || c.name === "Grep"))
        .map((c) => ({ tool: string(c.id), path: string(object(c.input)[c.name === "Read" ? "file_path" : "path"]), search: c.name === "Grep" }))
        .filter((f) => f.path);
      return files.length > 0 ? { kind: "opening", files } : null;
    }
    case "user": {
      const content = object(m.message).content;
      const results = (Array.isArray(content) ? content : [])
        .map(object)
        .filter((c) => c.type === "tool_result")
        .map((c) => ({ tool: string(c.tool_use_id), error: c.is_error === true ? resultText(c.content) : null }));
      return results.length > 0 ? { kind: "results", results } : null;
    }
    case "rate_limit_event": {
      const windows = object(object(m.rate_limit_info).unifiedWindows);
      const session = limit(windows.five_hour);
      const week = limit(windows.seven_day);
      return session || week ? { kind: "limits", session, week } : null;
    }
    case "system":
      return m.subtype === "api_retry" ? { kind: "retry" } : null;
    case "result": {
      const text = string(m.result);
      if (m.is_error !== true && m.subtype === "success") return { kind: "done", text, error: null };
      const errors = Array.isArray(m.errors) ? m.errors.filter((e): e is string => typeof e === "string") : [];
      return { kind: "done", text: "", error: text || errors.join("; ") || "Claude Code stopped before answering" };
    }
    default:
      return null;
  }
}
