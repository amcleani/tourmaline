import { TourmalineView } from "../obsidian/src/view";

// The PDF tab's view, as far as Obsidian's side of it can be stood in for.
describe("the PDF tab", () => {
  const given = (contentEl: HTMLElement) => {
    const reader = { focus: vi.fn(), goTo: vi.fn() };
    const view = Object.assign(Object.create(TourmalineView.prototype) as TourmalineView, { contentEl, reader });
    return { view, reader };
  };
  afterEach(() => document.body.replaceChildren());

  it("gives the pages the keys when Obsidian makes it the active tab", () => {
    document.body.innerHTML = `<input id="note"><div id="tab"></div>`;
    document.getElementById("note")!.focus();
    const { view, reader } = given(document.getElementById("tab")!);
    view.setEphemeralState({ subpath: "#hl=hl-k3f9x2", focus: true });
    expect(reader.focus).toHaveBeenCalled();
    expect(reader.goTo).toHaveBeenCalledWith(expect.objectContaining({ highlight: "hl-k3f9x2" }));
  });

  it("leaves the keys where they are in the tab, or when they weren't asked for", () => {
    document.body.innerHTML = `<div id="tab"><input id="field"></div>`;
    const { view, reader } = given(document.getElementById("tab")!);
    view.setEphemeralState({ subpath: "#page=3" });
    document.getElementById("field")!.focus();
    view.setEphemeralState({ focus: true });
    expect(reader.focus).not.toHaveBeenCalled();
  });
});
