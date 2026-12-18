import { act, renderHook, waitFor } from "@testing-library/react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { useAnnotator } from "../obsidian/src/useAnnotator";
import { AnnotationHistory } from "../src/annotations/useAnnotations";
import { setLibraryBackend } from "../src/platform";
import { VaultLibrary } from "../src/store/vaultLibrary";
import { MemoryFs } from "./memoryFs";

const FILE = "a".repeat(64);
const CATEGORIES = ".tourmaline/categories.json";

describe("what an export reads from a PDF in Obsidian", () => {
  afterEach(() => setLibraryBackend(null));

  async function open(fs: MemoryFs, getPageLabels: () => Promise<string[] | null>) {
    const library = new VaultLibrary(fs);
    setLibraryBackend(library);
    const work = await library.identify(FILE, "a.pdf");
    const doc = { getPageLabels, numPages: 3 } as unknown as PDFDocumentProxy;
    const onError = vi.fn();
    const props = { doc, work, path: "a.pdf", viewer: { current: null }, root: { current: null }, history: new AnnotationHistory(), onError };
    const { result } = renderHook(() => useAnnotator(props));
    return { result, onError };
  }

  it("isn't ready before the page labels are known", async () => {
    let labels!: (list: string[]) => void;
    const { result } = await open(new MemoryFs(), () => new Promise((resolve) => (labels = resolve)));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(result.current.exportSource).toMatchObject({ ready: false, problem: null });
    await act(async () => labels(["820", "821"]));
    expect(result.current.exportSource.ready).toBe(true);
    expect(result.current.exportSource.pageLabel(1)).toBe("821");
  });

  it("isn't ready without the categories, says so once, and tries again", async () => {
    const fs = new MemoryFs();
    const newer = JSON.stringify({ format: 99, categories: [] });
    fs.external(CATEGORIES, newer);
    const { result, onError } = await open(fs, async () => null);
    await waitFor(() => expect(result.current.exportSource.problem).toMatch(/categories could not be loaded/));
    expect(result.current.exportSource.ready).toBe(false);
    // Nor can they be edited: saving would delete the user's.
    act(() => result.current.actions.editCategories());
    expect(result.current.dialogs).toBeNull();
    for (let i = 0; i < 2; i++) {
      act(() => void window.dispatchEvent(new Event("focus")));
      await act(() => new Promise((r) => setTimeout(r, 20)));
    }
    expect(onError.mock.calls.map(([what]) => what)).toEqual(["Could not load the categories", "The categories can't be edited"]);
    expect(await fs.read(CATEGORIES)).toBe(newer);
    fs.files.delete(CATEGORIES);
    act(() => result.current.exportSource.retry());
    await waitFor(() => expect(result.current.exportSource).toMatchObject({ ready: true, problem: null }));
    expect(result.current.exportSource.categories.length).toBeGreaterThan(0);
  });
});
