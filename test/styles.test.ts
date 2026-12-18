import { readFileSync } from "node:fs";

// Layout bugs that only the cascade shows (jsdom computes styles, not layout).
describe("the stylesheet", () => {
  let style: HTMLStyleElement;
  beforeAll(() => {
    style = document.createElement("style");
    style.textContent = readFileSync("src/styles/app.css", "utf8");
    document.head.append(style);
  });
  afterAll(() => style.remove());
  afterEach(() => document.body.replaceChildren());

  it("gives a note field's height to the part that can be clicked into", () => {
    document.body.innerHTML = `<div class="note-editor"><div class="cm-editor"><div class="cm-scroller"><div class="cm-content"></div></div></div></div>`;
    expect(getComputedStyle(document.querySelector(".cm-content")!).minHeight).toBe("5.5em");
  });

  it("places hidden text in the annotations list by the list, not the window", () => {
    document.body.innerHTML = `<ul class="annotation-list"><li><span class="export-badge"><span class="visually-hidden">x</span></span></li></ul>`;
    expect(getComputedStyle(document.querySelector(".visually-hidden")!).position).toBe("absolute");
    expect(getComputedStyle(document.querySelector(".annotation-list")!).position).toBe("relative");
  });

  it("keeps a notice off focus mode's bar, and lets clicks through it", () => {
    document.body.innerHTML = `<div class="app"><div class="notice-region"></div><div class="focus-bar"></div></div>`;
    const bottom = (selector: string) => parseFloat(getComputedStyle(document.querySelector(selector)!).bottom);
    // The bar is up to about 60 px tall when it wraps.
    expect(bottom(".notice-region")).toBeGreaterThanOrEqual(bottom(".focus-bar") + 60);
    expect(getComputedStyle(document.querySelector(".notice-region")!).pointerEvents).toBe("none");
  });

  // (Read from the text: jsdom doesn't know the property.)
  it("keeps the pages' width whether or not they need a scrollbar", () => {
    const rule = /^\.viewer-scroll \{([^}]*)\}/m.exec(style.textContent!)![1];
    expect(rule).toMatch(/scrollbar-gutter: stable/);
  });
});
