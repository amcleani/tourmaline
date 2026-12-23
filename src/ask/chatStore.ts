import type { Chat, Message, NoteChange } from "./asker";
import type { PageRect } from "../annotations/types";
import type { Passage } from "./passage";

// Chats as they are kept (app state `ask.chat:<work id>`). What is read back
// may be from another version of Tourmaline: anything odd is left out.

const KEPT_MESSAGES = 200;
/** A change's texts are kept with it only if they are short. */
const KEPT_CHANGE = 20_000;

export function encodeChat(chat: Chat): string {
  if (chat.messages.length === 0) return "";
  const messages = chat.messages.slice(-KEPT_MESSAGES).map((m) => ({
    ...m,
    // An answer that was still coming when Tourmaline closed.
    state: m.state === "answering" ? "stopped" : m.state,
    changes: m.changes.map((c) => ({
      ...c,
      state: c.state === "asked" ? "cancelled" : c.state,
      ...((c.before?.length ?? 0) + c.after.length > KEPT_CHANGE ? { before: c.before === null ? null : "", after: "", cut: true } : {}),
    })),
  }));
  return JSON.stringify({ v: 1, messages });
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === "string" ? v : "");
const textOrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);
const count = (v: unknown): number => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : 0);
const numbers = (v: unknown, length: number): v is number[] => Array.isArray(v) && v.length === length && v.every((n) => Number.isFinite(n));

function readPassage(v: unknown): Passage | null {
  if (!isObject(v) || (v.kind !== "text" && v.kind !== "figure")) return null;
  const out: Passage = { kind: v.kind, text: text(v.text), page: count(v.page), before: text(v.before), after: text(v.after) };
  if (numbers(v.rect, 4)) out.rect = v.rect as unknown as Passage["rect"];
  const { place } = v;
  if (isObject(place) && isObject(place.start) && isObject(place.end) && Array.isArray(place.rects) && place.rects.every((r) => numbers(r, 5))) {
    const point = (p: Json) => ({ item: count(p.item), char: count(p.char) });
    out.place = { rects: place.rects as unknown as PageRect[], start: point(place.start), end: point(place.end) };
  }
  return out;
}

const CHANGE_STATES = ["allowed", "refused", "cancelled", "failed"] as const;
function readChange(v: unknown): NoteChange[] {
  if (!isObject(v) || !text(v.path)) return [];
  const state = CHANGE_STATES.find((s) => s === v.state) ?? "cancelled";
  return [{ id: text(v.id), tool: "", path: text(v.path), before: textOrNull(v.before), after: text(v.after), state, error: textOrNull(v.error), cut: v.cut === true }];
}

export function decodeChat(json: string | null): Omit<Message, "id">[] {
  if (!json) return [];
  try {
    const o: unknown = JSON.parse(json);
    if (!isObject(o) || o.v !== 1 || !Array.isArray(o.messages)) return [];
    return o.messages.filter(isObject).flatMap((m) => {
      if (!text(m.question)) return [];
      const state = m.state === "done" || m.state === "failed" ? m.state : "stopped";
      return [
        {
          question: text(m.question),
          about: readPassage(m.about),
          page: count(m.page),
          version: text(m.version),
          answer: text(m.answer),
          changes: Array.isArray(m.changes) ? m.changes.flatMap(readChange) : [],
          notes: m.notes === true,
          opened: Array.isArray(m.opened) ? m.opened.filter((x): x is string => typeof x === "string") : [],
          state,
          error: textOrNull(m.error),
        },
      ];
    });
  } catch {
    return [];
  }
}
