import {
  deleteAnnotation,
  libraryChanged,
  listAnnotations,
  onLibraryChange,
  saveCategories,
  savePlacements,
  setLibrarySync,
  sha256Hex,
  syncOpening,
  unpackDocument,
  updateAnnotation,
  vaultStoreFs,
} from "../src/platform";
import { MemoryLibrary } from "../src/platform/memoryLibrary";

describe("sha256Hex", () => {
  it("produces lowercase hex SHA-256", async () => {
    expect(await sha256Hex(new Uint8Array())).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(await sha256Hex(new TextEncoder().encode("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});

describe("unpackDocument", () => {
  it("splits the JSON header from the file bytes", () => {
    const header = new TextEncoder().encode(JSON.stringify({ fileId: "f", workId: "w", name: "ä.pdf" }));
    const buffer = new ArrayBuffer(4 + header.length + 3);
    new DataView(buffer).setUint32(0, header.length, true);
    new Uint8Array(buffer, 4).set(header);
    new Uint8Array(buffer, 4 + header.length).set([37, 80, 68]);
    const { info, bytes } = unpackDocument(buffer);
    expect(info).toMatchObject({ fileId: "f", workId: "w", name: "ä.pdf" });
    expect([...bytes]).toEqual([37, 80, 68]);
  });
});

describe("memory library", () => {
  it("keeps categories' keys unique and marks removed ones deleted", () => {
    const lib = new MemoryLibrary();
    const [a, b, ...rest] = lib.listCategories();
    expect(() => lib.saveCategories([{ ...a, hotkey: 2 }, b, ...rest])).toThrow(/same key/);
    const saved = lib.saveCategories([a]);
    expect(saved.filter((c) => !c.deleted)).toHaveLength(1);
    expect(saved.find((c) => c.id === b.id)?.deleted).toBe(true);
  });
});

describe("sharing with the vault, in the desktop app", () => {
  const calls: [string, Record<string, unknown>][] = [];
  beforeEach(() => {
    calls.length = 0;
    const answers: Record<string, unknown> = {
      list_annotations: [{ id: "a1", workId: "w1" }],
      update_annotation: { id: "a1", workId: "w1" },
      vault_store_works: [{ id: "x", modified: 5 }],
    };
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        invoke: async (cmd: string, args: Record<string, unknown>) => {
          calls.push([cmd, args]);
          return answers[cmd] ?? null;
        },
      },
    });
  });
  afterEach(() => {
    setLibrarySync(null);
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  });

  it("marks the paper of every change, also when the change names only the annotation", async () => {
    const touched: (string | null)[] = [];
    setLibrarySync({ touched: (w) => void touched.push(w), opening: async () => true, stored: async () => {}, flush: async () => {} });
    expect(await syncOpening("w1")).toBe(true);
    await listAnnotations("w1", "f");
    expect(touched).toEqual([]);
    await updateAnnotation("a1", "f", { categoryId: null, colour: null, note: "" });
    await deleteAnnotation("a1");
    await savePlacements("f", [{ annotationId: "a1", placement: {} as never }, { annotationId: "a1", placement: {} as never }], []);
    await saveCategories([]);
    expect(touched).toEqual(["w1", "w1", "w1", null]);
    setLibrarySync(null);
    expect(await syncOpening("w1")).toBe(false);
  });

  it("tells the views what sharing changed", () => {
    const seen = vi.fn();
    const stop = onLibraryChange(seen);
    libraryChanged({ kind: "categories" });
    stop();
    libraryChanged({ kind: "categories" });
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("names the store's files by kind and id, never by a path", async () => {
    const fs = vaultStoreFs("V");
    expect(await fs.list(".tourmaline/works")).toEqual([{ path: ".tourmaline/works/x.json", mtime: 5 }]);
    await fs.write(".tourmaline/works/ab-1.json", "{}");
    await fs.rename(".tourmaline/categories.json", ".tourmaline/categories.json.damaged-12");
    expect(calls.slice(1)).toEqual([
      ["vault_store_write", { vault: "V", entry: { kind: "work", id: "ab-1" }, text: "{}" }],
      ["vault_store_set_aside", { vault: "V", entry: { kind: "categories" }, stamp: 12 }],
    ]);
    expect(() => fs.write("../x.json", "")).toThrow();
    expect(() => fs.write(".tourmaline/works/../x.json", "")).toThrow();
  });
});
