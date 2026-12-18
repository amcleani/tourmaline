import { createRef, useEffect } from "react";
import { act, render, waitFor } from "@testing-library/react";
import { Reader, type ReaderHandle } from "../obsidian/src/Reader";
import { AnnotationHistory } from "../src/annotations/useAnnotations";
import { setLibraryBackend } from "../src/platform";
import { VaultLibrary, type Identity } from "../src/store/vaultLibrary";
import { MemoryFs } from "./memoryFs";
import { notices } from "./stubs/obsidian";

const goToPage = vi.hoisted(() => vi.fn());

vi.mock("../src/pdf/loader", () => ({
  loadPdf: async () => ({
    numPages: 20,
    loadingTask: { destroyed: false, destroy: async () => {} },
    getPage: async () => ({ view: [0, 0, 612, 792], rotate: 0, getTextContent: async () => ({ items: [] }) }),
    getPageLabels: async () => null,
  }),
}));
// Its pages are there at once.
vi.mock("../src/pdf/PdfViewer", () => ({
  PdfViewer({ handleRef, onViewChange }: { handleRef: { current: unknown }; onViewChange: (v: unknown) => void }) {
    useEffect(() => {
      handleRef.current = { goToPage, focus: () => {}, revealRect: () => {} };
      onViewChange({ page: 0, zoom: 1, anchor: { page: 0, fraction: 0 } });
    }, [handleRef, onViewChange]);
    return null;
  },
}));

const FILE = "a".repeat(64);

describe("a link to a highlight, followed to its PDF", () => {
  beforeEach(() => {
    goToPage.mockClear();
    notices.length = 0;
  });
  afterEach(() => setLibraryBackend(null));

  async function follow(props: { work: Identity | null; checkText?: () => Promise<Identity> }) {
    const handle = createRef<ReaderHandle>();
    const onError = vi.fn();
    const view = render(
      <Reader bytes={new Uint8Array()} name="Goodman" path="a.pdf" history={new AnnotationHistory()} mode="embed" handleRef={handle} onError={onError} {...props} />,
    );
    act(() => handle.current!.goTo({ page: 11, highlight: "hl-k3f9x2" }));
    await waitFor(() => expect(notices).toHaveLength(1));
    expect(goToPage).toHaveBeenCalledWith(11);
    // Not followed again when something else changes.
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(notices).toHaveLength(1);
    view.unmount();
    return onError;
  }
  const UNREAD = "The highlight this link leads to can't be shown: the annotations of Goodman could not be read.";

  it("goes to the page when the highlight is gone", async () => {
    const library = new VaultLibrary(new MemoryFs());
    setLibraryBackend(library);
    const work = await library.identify(FILE, "a.pdf");
    expect(await follow({ work, checkText: async () => work })).not.toHaveBeenCalled();
    expect(notices[0]).toMatch(/isn't in Goodman; it may have been deleted/);
  });

  it("goes to the page when the paper can't be told", async () => {
    setLibraryBackend(new VaultLibrary(new MemoryFs()));
    await follow({ work: null });
    expect(notices).toEqual([UNREAD]);
    notices.length = 0;
    const work = { workId: "w", fileId: FILE, unconfirmed: true };
    expect(await follow({ work, checkText: () => Promise.reject(new Error("newer format")) })).toHaveBeenCalled();
    expect(notices).toEqual([UNREAD]);
  });

  it("goes to the page when the annotations can't be read", async () => {
    const library = new VaultLibrary(new MemoryFs());
    setLibraryBackend(library);
    const work = await library.identify(FILE, "a.pdf");
    vi.spyOn(library, "list").mockRejectedValue(new Error("locked"));
    expect(await follow({ work })).toHaveBeenCalled();
    expect(notices).toEqual([UNREAD]);
  });
});
