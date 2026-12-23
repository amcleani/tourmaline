// What a change does to a note, line by line, for the reader to judge.

export interface DiffLine {
  /** "gap": lines left out because nothing changes there. */
  kind: "same" | "add" | "remove" | "gap";
  text: string;
}

/** More than this to compare (lines × lines) and the changed part is shown as taken out and put in. */
const MAX_CELLS = 4_000_000;
const CONTEXT = 2;

export function diffLines(before: string | null, after: string): DiffLine[] {
  const a = before === null || before === "" ? [] : before.split("\n");
  // (A new note's last line break is no line of its own.)
  const b = (before === null ? after.replace(/\n$/, "") : after).split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const lines: DiffLine[] = [
    ...a.slice(0, start).map((text) => ({ kind: "same" as const, text })),
    ...middle(a.slice(start, a.length - end), b.slice(start, b.length - end)),
    ...a.slice(a.length - end).map((text) => ({ kind: "same" as const, text })),
  ];
  return before === null ? lines : withoutDistant(lines);
}

/** The longest common subsequence of lines stays; the rest is taken out or put in. */
function middle(a: string[], b: string[]): DiffLine[] {
  const out: DiffLine[] = [];
  const width = b.length + 1;
  if (a.length * b.length > MAX_CELLS) {
    return [...a.map((text) => ({ kind: "remove" as const, text })), ...b.map((text) => ({ kind: "add" as const, text }))];
  }
  const longest = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      longest[i * width + j] =
        a[i] === b[j] ? longest[(i + 1) * width + j + 1] + 1 : Math.max(longest[(i + 1) * width + j], longest[i * width + j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push({ kind: "same", text: a[i] });
      i++;
      j++;
    } else if (i < a.length && (j === b.length || longest[(i + 1) * width + j] >= longest[i * width + j + 1])) {
      out.push({ kind: "remove", text: a[i++] });
    } else out.push({ kind: "add", text: b[j++] });
  }
  return out;
}

function withoutDistant(lines: DiffLine[]): DiffLine[] {
  const near = new Set<number>();
  lines.forEach((l, i) => {
    if (l.kind !== "same") for (let k = i - CONTEXT; k <= i + CONTEXT; k++) near.add(k);
  });
  const out: DiffLine[] = [];
  lines.forEach((l, i) => {
    if (near.has(i)) out.push(l);
    else if (out.at(-1)?.kind !== "gap") out.push({ kind: "gap", text: "" });
  });
  return out;
}

/**
 * A line with what can't be seen in it made visible: characters without a
 * shape of their own or that turn the reading order round, and spaces at its end.
 */
export function visible(text: string): string {
  return text
    .replace(/[\p{Cc}\p{Cf}\u00a0\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\u115f\u1160\u3164\ufe00-\ufe0f]/gu, (c) => (c === "\t" ? c : `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`))
    .replace(/ +$/, (spaces) => "·".repeat(spaces.length));
}
