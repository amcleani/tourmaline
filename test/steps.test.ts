import { detectLines } from "../src/focus/lines";
import { buildSteps, firstRectOn, placeOf, stepAt, stepAtPlace, stepUnder, type FocusPage } from "../src/focus/steps";
import type { TextItemLike } from "../src/pdf/search";

// One item per word, 0.5em per character, as in lines.test.ts.
function words(text: string, x: number, y: number, size = 10): TextItemLike[] {
  const items: TextItemLike[] = [];
  let cursor = x;
  for (const w of text.split(" ")) {
    const width = w.length * 0.5 * size;
    items.push({ str: w, transform: [size, 0, 0, size, cursor, y], width, height: size, hasEOL: false });
    cursor += width + 0.3 * size;
  }
  return items;
}

/** A page from lines of text (and their sizes), top to bottom, 14 pt apart unless given. */
function page(index: number, rows: Array<string | { text: string; y?: number; x?: number; size?: number }>): FocusPage {
  let y = 700;
  const items = rows.flatMap((row) => {
    const r = typeof row === "string" ? { text: row } : row;
    y = r.y ?? y - 14;
    return words(r.text, r.x ?? 72, y, r.size);
  });
  return { page: index, lines: detectLines(items).lines, items, rotation: 0, top: 792 };
}

const texts = (p: FocusPage[], unit: Parameters<typeof buildSteps>[1]) => buildSteps(p, unit).map((s) => s.text);

describe("line steps", () => {
  it("group lines, starting a new step at a heading", () => {
    const p = page(0, [
      { text: "1 Introduction", size: 14 },
      "first line of the text",
      "second line of the text",
      "third line of the text",
    ]);
    expect(texts([p], 2)).toEqual(["1 Introduction", "first line of the text second line of the text", "third line of the text"]);
    expect(texts([p], 1)).toHaveLength(4);
  });

  it("leave out page numbers", () => {
    const p = page(0, ["a long line of body text that runs across the page", "another long line of body text that runs across", { text: "12", y: 40, x: 300 }]);
    expect(texts([p], 1)).toEqual(["a long line of body text that runs across the page", "another long line of body text that runs across"]);
  });
});

describe("sentence steps", () => {
  it("follow sentences across lines and pages, joining hyphenated words", () => {
    const pages = [
      page(0, ["The first sentence ends here. The second one is hy-", "phenated and carries on to"]),
      page(1, ["the next page. A third."]),
    ];
    const steps = buildSteps(pages, "sentence");
    expect(steps.map((s) => s.text)).toEqual([
      "The first sentence ends here.",
      "The second one is hyphenated and carries on to the next page.",
      "A third.",
    ]);
    // The second sentence lights up the end of line 1, all of line 2 and the start of page 2.
    expect(steps[1].rects.map((r) => r[0])).toEqual([0, 0, 1]);
    expect(steps[1].rects[0][1]).toBeGreaterThan(72 + 50);
    expect(steps[1].rects[2][3]).toBeLessThan(72 + 80);
  });

  it("don't end at abbreviations, initials or within numbers", () => {
    const p = page(0, ["As Fig. 2 shows, e.g. in work by A. Bacon et al. (2020), the value is 3.5 here. Next one."]);
    expect(texts([p], "sentence")).toEqual([
      "As Fig. 2 shows, e.g. in work by A. Bacon et al. (2020), the value is 3.5 here.",
      "Next one.",
    ]);
  });

  it("end at a heading without a full stop", () => {
    const p = page(0, [{ text: "2 Related Work", size: 14 }, "Earlier work did this. It also did that."]);
    expect(texts([p], "sentence")).toEqual(["2 Related Work", "Earlier work did this.", "It also did that."]);
  });
});

describe("figures", () => {
  it("are one step: the empty band above their caption", () => {
    const p = page(0, [
      "text above the figure in a long line",
      { text: "Figure 1: What the drawing shows.", y: 500 },
      "text below the figure in a long line",
    ]);
    const steps = buildSteps([p], 1);
    expect(steps.map((s) => s.kind)).toEqual(["text", "figure", "text", "text"]);
    const [, x0, y0, x1, y1] = steps[1].rects[0];
    expect(y0).toBeGreaterThan(500);
    expect(y1).toBeLessThan(686);
    expect(x1 - x0).toBeGreaterThan(100);
  });

  it("and tables: the band below their caption", () => {
    const p = page(0, ["text above the table in a long line", "Table 2: Results.", { text: "text below the table in a long line", y: 450 }]);
    expect(buildSteps([p], 1).map((s) => s.kind)).toEqual(["text", "text", "figure", "text"]);
  });
});

describe("where a step's text is", () => {
  it("lines: from their first text item to the end of their last", () => {
    const p = page(0, ["alpha beta", "gamma delta", "epsilon"]);
    const [two, one] = buildSteps([p], 2);
    // Items are words: 0 alpha, 1 beta, 2 gamma, 3 delta, 4 epsilon.
    expect(two.range).toEqual({ start: { item: 0, char: 0 }, end: { item: 3, char: 5 } });
    expect(one.range).toEqual({ start: { item: 4, char: 0 }, end: { item: 4, char: 7 } });
  });

  it("sentences: within items, and only on their first page", () => {
    const pages = [page(0, ["One here. Two goes", "on and"]), page(1, ["ends. Three."])];
    const [first, second] = buildSteps(pages, "sentence");
    // Items: 0 "One", 1 "here.", 2 "Two", 3 "goes", 4 "on", 5 "and".
    expect(first.range).toEqual({ start: { item: 0, char: 0 }, end: { item: 1, char: 5 } });
    expect(second.range).toEqual({ start: { item: 2, char: 0 }, end: { item: 5, char: 3 } });
  });

  it("figures have none", () => {
    const p = page(0, ["text above the figure in a long line", { text: "Figure 1: What it shows.", y: 500 }]);
    const figure = buildSteps([p], 1)[1];
    expect(figure.kind).toBe("figure");
    expect(figure.range).toBeUndefined();
  });
});

describe("finding a step", () => {
  const pages = [page(0, ["line one of page one", "line two of page one"]), page(1, ["line one of page two"])];
  const steps = buildSteps(pages, 1);

  it("from where the eye is, never leaving its page", () => {
    expect(stepAt(steps, 0, 800)).toBe(0);
    expect(stepAt(steps, 0, 680)).toBe(1);
    // Below the page's last line: its last step, not the next page's first.
    expect(stepAt(steps, 0, 100)).toBe(1);
    expect(stepAt(steps, 0, -Infinity)).toBe(1);
    expect(stepAt(steps, 1, 100)).toBe(2);
    // A page with nothing to read goes on to the next.
    const gap = buildSteps([page(0, ["only line"]), page(1, []), page(2, ["after the gap"])], 1);
    expect(gap[stepAt(gap, 1, 500)].text).toBe("after the gap");
  });

  it("shows a sentence begun on the page before with its part on this page", () => {
    const pages = [page(0, ["Start of a sentence that goes on"]), page(1, ["to the next page. Another."])];
    const sentences = buildSteps(pages, "sentence");
    const i = stepAt(sentences, 1, 800);
    expect(sentences[i].text).toBe("Start of a sentence that goes on to the next page.");
    expect(firstRectOn(sentences[i], 1)[0]).toBe(1);
    expect(firstRectOn(sentences[i], 0)[0]).toBe(0);
  });

  it("again after more pages are read, even the second sentence on a line", () => {
    const one = [page(3, ["First sentence here. Second one on the same line."])];
    const before = buildSteps(one, "sentence");
    const after = buildSteps([page(2, ["An earlier page came in."]), ...one], "sentence");
    expect(after[stepAtPlace(after, placeOf(before[1]))].text).toBe("Second one on the same line.");
  });

  it("in the column it was in, when the steps get another size", () => {
    const two = page(0, []);
    const column = (x: number) => [700, 686, 672, 658].flatMap((y, i) => words(`column ${x} line number ${i}`, x, y));
    const items = [...column(72), ...column(330)];
    const p = { ...two, items, lines: detectLines(items).lines };
    const single = buildSteps([p], 1);
    const triple = buildSteps([p], 3);
    expect(single).toHaveLength(8);
    // The right column's second line: in the step with its first three, not the left column's.
    expect(triple[stepAtPlace(triple, placeOf(single[5]))].text).toMatch(/^column 330 line number 0 column 330/);
    expect(single[stepAtPlace(single, placeOf(triple[2]))].text).toBe("column 330 line number 0");
  });

  it("by its part on a page, once the page before shows where it starts", () => {
    const second = page(1, ["to the next page. Another one."]);
    const [cut] = buildSteps([second], "sentence");
    const whole = buildSteps([page(0, ["Before it. A sentence that goes on"]), second], "sentence");
    expect(whole[stepAtPlace(whole, placeOf(cut))].text).toBe("A sentence that goes on to the next page.");
  });

  it("from a click", () => {
    expect(stepUnder(steps, 0, 80, 673)).toBe(1);
    expect(stepUnder(steps, 0, 80, 300)).toBe(-1);
  });
});
