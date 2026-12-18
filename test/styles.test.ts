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
});
