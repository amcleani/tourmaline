import { act, fireEvent, render, screen } from "@testing-library/react";
import { PaperText } from "../src/ask/answer";
import { Asker } from "../src/ask/asker";
import type { Paper } from "../src/ask/context";
import { DEFAULT_ASK, type AskSettings } from "../src/ask/settings";
import type { AskProcesses, AskProcessEvent, AskStatus } from "../src/platform/ask";
import { AskPanel } from "../src/ui/AskPanel";

class NoObserver {
  observe() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", NoObserver);

const paper: Paper = {
  version: "v",
  title: async () => "T",
  authors: null,
  pageCount: 1,
  pageText: async () => "Some text that is long enough not to be a scan, surely.",
  picture: async () => ({ data: "PNG", jpeg: false }),
  outline: async () => [],
  label: () => null,
};
const READY: AskStatus = { problem: null, version: "2.1.332", plan: "max", method: "claude.ai", detail: null };
const on: AskSettings = { ...DEFAULT_ASK, on: true };

let emit: (e: AskProcessEvent) => void;
let sent: string[];
let permits: string[];
let asker: Asker;
beforeEach(() => {
  sent = [];
  permits = [];
  const processes: AskProcesses = {
    start: async (_c, _o, _v, onEvent) => void (emit = onEvent),
    vaultRules: async () => null,
    book: async () => null,
    saveBook: async () => "",
    permit: async (_c, id, allow) => void permits.push(`${id} ${allow}`),
    send: async (_c, content) => void sent.push(content.map((c) => (c.type === "text" ? c.text : "[picture]")).join(" ")),
    interrupt: async () => {},
    close: async () => {},
    closeAll: async () => {},
  };
  asker = new Asker(processes);
});

const wantsFocus = { current: false };
const onStop = vi.fn(() => asker.stop("a"));
const onLeave = vi.fn();
const onFollow = vi.fn();
const onCopy = vi.fn();
const panel = (props: { status?: AskStatus | null; settings?: AskSettings } = {}) => (
  <>
    <button type="button">Page</button>
    <AskPanel
      asker={asker}
      paper="a"
      settings={props.settings ?? on}
      status={props.status === undefined ? READY : props.status}
      pageLabel={(p) => String(p + 1)}
      draft=""
      onDraft={() => {}}
      wantsFocus={wantsFocus}
      onSettings={() => {}}
      onCheckAgain={() => {}}
      about={null}
      pageCount={9}
      paperText={async () => new PaperText([{ text: "every credence is a bet on the truth ".repeat(20) }, { text: "so it is said" }])}
      onFollow={onFollow}
      onCopy={onCopy}
      isOpen={() => true}
      canSave={() => false}
      onSave={() => {}}
      onForgetAbout={() => {}}
      onReady={() => {}}
      onLeave={onLeave}
      onAsk={(q) => void asker.ask("a", paper, 0, q, on)}
      onStop={onStop}
      onNewChat={() => asker.clear("a")}
    />
  </>
);
const box = () => screen.getByLabelText<HTMLTextAreaElement>("Question about this paper");

describe("the Ask panel", () => {
  it("asks with Enter, shows the answer, and keeps Shift+Enter for new lines", async () => {
    render(panel());
    fireEvent.change(box(), { target: { value: "Why?" } });
    fireEvent.keyDown(box(), { key: "Enter", shiftKey: true });
    fireEvent.keyDown(box(), { key: "Enter", altKey: true });
    expect(asker.chat("a").messages).toHaveLength(0);
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(onLeave).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(box().value).toBe("");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    act(() => emit({ type: "line", line: JSON.stringify({ type: "result", subtype: "success", result: "**Because.**" }) }));
    expect((await screen.findByText("Because.")).tagName).toBe("STRONG");
    expect(screen.getAllByRole("status")[0].textContent).toBe("The answer is ready.");
  });

  it("stops without sending what is typed for the next question", async () => {
    render(panel());
    fireEvent.change(box(), { target: { value: "One?" } });
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    const stop = screen.getByRole("button", { name: "Stop answering" });
    // The second click of a double click on Ask.
    fireEvent.click(stop, { detail: 2 });
    expect(asker.chat("a").busy).not.toBeNull();
    fireEvent.change(box(), { target: { value: "Two?" } });
    fireEvent.click(stop, { detail: 1 });
    await screen.findByText("Stopped.", { selector: "p" });
    expect(screen.getByRole("button", { name: "Ask" })).not.toBe(stop);
    expect(box().value).toBe("Two?");
    expect(asker.chat("a").messages).toHaveLength(1);
  });

  it("takes focus when opened, but not from the page later", () => {
    wantsFocus.current = true;
    const { rerender, unmount } = render(panel({ status: null }));
    expect(document.activeElement?.className).toBe("ask-root");
    rerender(panel());
    expect(document.activeElement).toBe(box());
    unmount();

    wantsFocus.current = true;
    const again = render(panel({ status: null }));
    screen.getByText("Page").focus();
    again.rerender(panel());
    expect(document.activeElement).toBe(screen.getByText("Page"));
  });

  it("links an answer to the paper, and marks a quotation that isn't in it", async () => {
    render(panel());
    fireEvent.change(box(), { target: { value: "Where?" } });
    fireEvent.keyDown(box(), { key: "Enter" });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const text = 'On p. 2 and p. 40. "Credence is a bet on" but "no bet is ever a credence".';
    act(() => emit({ type: "line", line: JSON.stringify({ type: "result", subtype: "success", result: text }) }));
    // (The answer is drawn again once its quotations were looked up.)
    expect((await screen.findByText(/no bet is ever a credence/, { selector: "span" })).className).toBe("ask-not-found");
    fireEvent.click(screen.getByText("p. 2"));
    expect(onFollow).toHaveBeenLastCalledWith(1, null);
    // No such page: no link.
    expect(screen.queryByText("p. 40")).toBeNull();
    fireEvent.click(screen.getByText('"Credence is a bet on"'));
    expect(onFollow).toHaveBeenLastCalledWith(0, expect.objectContaining({ page: 0, start: 6 }));
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(onCopy).toHaveBeenCalledWith(expect.objectContaining({ answer: text }));
  });

  it("shows a change to a note, and makes it only when allowed", async () => {
    render(panel());
    fireEvent.change(box(), { target: { value: "Fix my note" } });
    fireEvent.keyDown(box(), { key: "Enter" });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    act(() => emit({ type: "write", id: "7", tool: "t", path: "Inbox/bets.md", before: "One\nTwo", after: "One\n2" }));
    const card = screen.getByRole("group", { name: "Change to Inbox/bets" });
    expect(card.textContent).toContain("Removed: Two");
    expect(card.textContent).toContain("Added: 2");
    expect(permits).toEqual([]);
    expect(card.textContent).toContain("(1 line added, 1 removed)");
    // The second click of a double click on the card before this one.
    fireEvent.click(screen.getByRole("button", { name: "Allow" }));
    expect(permits).toEqual([]);
    await vi.waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Allow" }).disabled).toBe(false), { timeout: 3000 });
    fireEvent.click(screen.getByRole("button", { name: "Allow" }));
    expect(permits).toEqual(["7 true"]);
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
    expect(screen.getByText(/^Changed/)).toBeTruthy();
  });

  it("says what it sends before it is turned on, and when it isn't a plan that pays", () => {
    const { rerender } = render(panel({ settings: DEFAULT_ASK }));
    expect(screen.getByText(/sent to Anthropic/)).toBeTruthy();
    expect(screen.queryByLabelText("Question about this paper")).toBeNull();
    rerender(panel({ status: { ...READY, method: "api_key" } }));
    expect(screen.getByText(/may be billed/)).toBeTruthy();
  });
});
