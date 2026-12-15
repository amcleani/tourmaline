import { act, renderHook, waitFor } from "@testing-library/react";

// The Rust side's app state, and a Save dialog that answers when told.
const state = new Map<string, string>();
let answer: (path: string | null) => void = () => {};
vi.mock("../src/platform", () => ({
  exportFileKey: (workId: string) => `export.file:${workId}`,
  getState: vi.fn(async (key: string) => state.get(key) ?? null),
  chooseExportFile: vi.fn(
    (workId: string) =>
      new Promise<string | null>((resolve) => {
        answer = (path) => {
          if (path) state.set(`export.file:${workId}`, path);
          resolve(path);
        };
      }),
  ),
  forgetExportFile: vi.fn(async (workId: string) => void state.set(`export.file:${workId}`, "")),
}));

import { useExportFile } from "../src/vault/useExportFile";

beforeEach(() => state.clear());

describe("the file the open paper exports to", () => {
  it("is read for each paper, unknown until it is", async () => {
    state.set("export.file:a", "D:/a.md");
    const { result, rerender } = renderHook(({ work }) => useExportFile(work), { initialProps: { work: "a" as string | null } });
    expect(result.current.path).toBeUndefined();
    await waitFor(() => expect(result.current.path).toBe("D:/a.md"));
    rerender({ work: "b" });
    // Never paper a's file for paper b, even for a moment.
    expect(result.current.path).toBeUndefined();
    await waitFor(() => expect(result.current.path).toBeNull());
  });

  it("chosen for the open paper shows at once; forgotten, it is none", async () => {
    const { result } = renderHook(() => useExportFile("a"));
    await waitFor(() => expect(result.current.path).toBeNull());
    let chosen: Promise<string | null>;
    act(() => {
      chosen = result.current.choose("a", "a.md", null);
    });
    await act(async () => {
      answer("D:/a.md");
      await chosen;
    });
    expect(result.current.path).toBe("D:/a.md");
    await act(() => result.current.forget("a"));
    expect(result.current.path).toBeNull();
  });

  it("chosen for a paper no longer open, doesn't become the open one's", async () => {
    const { result, rerender } = renderHook(({ work }) => useExportFile(work), { initialProps: { work: "a" } });
    await waitFor(() => expect(result.current.path).toBeNull());
    let chosen: Promise<string | null>;
    act(() => {
      chosen = result.current.choose("a", "a.md", null);
    });
    // The user switches to paper b while the dialog is open.
    rerender({ work: "b" });
    await waitFor(() => expect(result.current.path).toBeNull());
    await act(async () => {
      answer("D:/a.md");
      await chosen;
    });
    expect(result.current.path).toBeNull();
    // Back on paper a, its file is read again.
    rerender({ work: "a" });
    await waitFor(() => expect(result.current.path).toBe("D:/a.md"));
  });
});
