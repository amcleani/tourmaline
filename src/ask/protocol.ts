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
  /** Files it opened (full paths). */
  | { kind: "opened"; paths: string[] }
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
      const paths = (Array.isArray(content) ? content : [])
        .map(object)
        .filter((c) => c.type === "tool_use" && c.name === "Read")
        .map((c) => string(object(c.input).file_path));
      return paths.some(Boolean) ? { kind: "opened", paths: paths.filter(Boolean) } : null;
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
