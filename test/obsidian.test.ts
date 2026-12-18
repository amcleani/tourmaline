import postcss from "postcss";
import type { App } from "obsidian";
import { parseSubpath } from "../obsidian/src/subpath";
import { takeOverPdf, type EmbedCreator } from "../obsidian/src/takeover";
import { scopeCss } from "../obsidian/scopeCss";
import { Places } from "../obsidian/src/places";
import { dataUrlBytes } from "../obsidian/src/dataUrl";
import { READER_COMMANDS } from "../obsidian/src/commands";
import { normaliseShortcut } from "../src/commands/shortcuts";
import { readVaultPreamble } from "../obsidian/src/math/vaultPreamble";
import { noteKey } from "../obsidian/src/notes/noteKeys";
import { unresolvedNotes } from "../obsidian/src/notes/unresolved";

describe("parseSubpath", () => {
  it("reads Obsidian's page and height", () => {
    expect(parseSubpath("#page=3")).toEqual({ page: 2 });
    expect(parseSubpath("#height=400")).toEqual({ height: 400 });
    expect(parseSubpath("#page=12&height=250")).toEqual({ page: 11, height: 250 });
    expect(parseSubpath("page=2")).toEqual({ page: 1 });
  });

  it("ignores what it doesn't understand", () => {
    expect(parseSubpath(undefined)).toEqual({});
    expect(parseSubpath("")).toEqual({});
    expect(parseSubpath("#page=0")).toEqual({});
    expect(parseSubpath("#page=abc&height=")).toEqual({});
    expect(parseSubpath("#Heading")).toEqual({});
    expect(parseSubpath("#page=2&selection=1,2,3")).toEqual({ page: 1 });
  });
});

function fakeApp(withRegistries = true) {
  const byExtension = new Map<string, string>([["pdf", "pdf"], ["md", "markdown"]]);
  const viewRegistry = {
    getTypeByExtension: (ext: string) => byExtension.get(ext),
    registerExtensions(exts: string[], type: string) {
      for (const e of exts) {
        if (byExtension.has(e)) throw new Error(`Attempting to register an existing file extension "${e}"`);
        byExtension.set(e, type);
      }
    },
    unregisterExtensions(exts: string[]) {
      for (const e of exts) byExtension.delete(e);
    },
  };
  const obsidianEmbed = (() => ({})) as unknown as EmbedCreator;
  const embedRegistry = {
    embedByExtension: { pdf: obsidianEmbed } as Record<string, EmbedCreator | undefined>,
    registerExtension(ext: string, creator: EmbedCreator) {
      if (this.embedByExtension[ext]) throw new Error("exists");
      this.embedByExtension[ext] = creator;
    },
    unregisterExtension(ext: string) {
      delete this.embedByExtension[ext];
    },
  };
  const app = (withRegistries ? { viewRegistry, embedRegistry } : {}) as unknown as App;
  return { app, byExtension, embedRegistry, obsidianEmbed };
}

describe("takeOverPdf", () => {
  const ours = (() => ({})) as unknown as EmbedCreator;

  it("takes PDF files and embeds, and gives them back", () => {
    const { app, byExtension, embedRegistry, obsidianEmbed } = fakeApp();
    const release = takeOverPdf(app, "tourmaline-pdf", ours);
    expect(release).not.toBeNull();
    expect(byExtension.get("pdf")).toBe("tourmaline-pdf");
    expect(embedRegistry.embedByExtension.pdf).toBe(ours);
    expect(byExtension.get("md")).toBe("markdown");
    release!();
    expect(byExtension.get("pdf")).toBe("pdf");
    expect(embedRegistry.embedByExtension.pdf).toBe(obsidianEmbed);
  });

  it("changes nothing without the registries", () => {
    expect(takeOverPdf(fakeApp(false).app, "tourmaline-pdf", ours)).toBeNull();
  });

  it("puts the view back if the embed registry refuses", () => {
    const { app, byExtension, embedRegistry, obsidianEmbed } = fakeApp();
    const register = embedRegistry.registerExtension.bind(embedRegistry);
    embedRegistry.registerExtension = (ext, creator) => {
      if (creator === ours) throw new Error("no");
      register(ext, creator);
    };
    expect(takeOverPdf(app, "tourmaline-pdf", ours)).toBeNull();
    expect(byExtension.get("pdf")).toBe("pdf");
    expect(embedRegistry.embedByExtension.pdf).toBe(obsidianEmbed);
  });

  it("doesn't undo what another plugin registered since", () => {
    const { app, byExtension } = fakeApp();
    const release = takeOverPdf(app, "tourmaline-pdf", ours)!;
    byExtension.set("pdf", "someone-else");
    release();
    expect(byExtension.get("pdf")).toBe("someone-else");
  });
});

describe("scopeCss", () => {
  const run = async (css: string, file = "/repo/src/styles/app.css") =>
    (await postcss([scopeCss(".tourmaline", (f) => f.includes("/src/styles/"))]).process(css, { from: file })).css;

  it("scopes every top-level rule and drops the document's own", async () => {
    const out = await run(
      ":root { --bg: white; } html, body { margin: 0; } .page, .mark { color: red; } " +
        "@media (prefers-color-scheme: dark) { :root:not([data-theme]) { --bg: black; } } " +
        "@media (forced-colors: active) { .swatch { forced-color-adjust: none; } } " +
        ".textLayer { opacity: 1; & .highlight { color: blue; } } :focus-visible { outline: 0; }",
    );
    expect(out).not.toMatch(/:root|html|body|prefers-color-scheme/);
    expect(out).toContain(".tourmaline .page, .tourmaline .mark");
    expect(out).toContain(".tourmaline .swatch");
    expect(out).toContain(".tourmaline .textLayer");
    expect(out).toContain("& .highlight");
    expect(out).toContain(".tourmaline :focus-visible");
  });

  it("leaves other files alone", async () => {
    expect(await run(".tourmaline-reader { display: flex; }", "/repo/obsidian/src/styles.css")).toBe(
      ".tourmaline-reader { display: flex; }",
    );
  });

  it("keeps keyframes as they are", async () => {
    const out = await run("@keyframes spin { from { opacity: 0; } to { opacity: 1; } }");
    expect(out).toContain("from { opacity: 0; }");
  });
});

describe("Places", () => {
  it("remembers, follows renames and forgets deleted files", () => {
    vi.useFakeTimers();
    const save = vi.fn();
    const places = new Places({ "a.pdf": { anchor: { page: 1, fraction: 0 }, zoom: { mode: "fit-width", zoom: 1 } } }, save);
    places.set("b.pdf", { anchor: { page: 4, fraction: 0.5 }, zoom: { mode: "custom", zoom: 1.5 } });
    expect(save).not.toHaveBeenCalled();
    // A rename is written at once: after a restart the file is only found by its new path.
    places.rename("a.pdf", "papers/a.pdf");
    expect(save).toHaveBeenCalledTimes(1);
    places.delete("b.pdf");
    expect(places.toJSON()).toEqual({ "papers/a.pdf": { anchor: { page: 1, fraction: 0 }, zoom: { mode: "fit-width", zoom: 1 } } });
    vi.advanceTimersByTime(9_000);
    places.set("c.pdf", { anchor: { page: 0, fraction: 0 }, zoom: { mode: "fit-page", zoom: 1 } });
    expect(save).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    expect(save).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it("writes what's waiting when flushed, and nothing when nothing is", () => {
    vi.useFakeTimers();
    const save = vi.fn();
    const places = new Places(undefined, save);
    places.flush();
    expect(save).not.toHaveBeenCalled();
    places.set("a.pdf", { anchor: { page: 2, fraction: 0 }, zoom: { mode: "fit-width", zoom: 1 } });
    places.flush();
    expect(save).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(20_000);
    expect(save).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});

describe("dataUrlBytes", () => {
  it("decodes a base64 data URL", () => {
    expect([...dataUrlBytes("data:application/wasm;base64,AGFzbQ==")]).toEqual([0, 0x61, 0x73, 0x6d]);
  });

  it("refuses anything else", () => {
    expect(() => dataUrlBytes("app://obsidian.md/lib/pdfjs/wasm/jbig2.wasm")).toThrow();
    expect(() => dataUrlBytes("data:text/plain,hello")).toThrow();
  });
});

describe("READER_COMMANDS", () => {
  it("has unique ids and keys", () => {
    const ids = READER_COMMANDS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    const scopeKeys = READER_COMMANDS.flatMap((c) =>
      (c.scopeKeys ?? []).map(([mods, key]) => `${[...mods].sort().join("+")}+${key}`),
    );
    expect(new Set(scopeKeys).size).toBe(scopeKeys.length);
    const keys = READER_COMMANDS.flatMap((c) => (c.keys ?? []).map(normaliseShortcut));
    expect(new Set(keys).size).toBe(keys.length);
    // 1-9 belong to the categories.
    expect(keys.filter((k) => /^[1-9]$/.test(k))).toEqual([]);
  });
});

describe("readVaultPreamble", () => {
  const vault = (files: Record<string, string>) => async (path: string) => files[path] ?? null;

  it("reads what the enabled math plugins load, as the desktop app does", async () => {
    const read = vault({
      ".obsidian/community-plugins.json": JSON.stringify(["latest-mathjax", "obsidian-latex"]),
      ".obsidian/plugins/latest-mathjax/data.json": JSON.stringify({ preamble: "\\newcommand{\\a}{A}", preambleFile: "tex/more.sty" }),
      ".obsidian/plugins/obsidian-latex/data.json": JSON.stringify({ preamblePath: "" }),
      "tex/more.sty": "\\newcommand{\\b}{B}",
      "preamble.sty": "\\newcommand{\\c}{C}",
    });
    expect(await readVaultPreamble(read, ".obsidian")).toBe("\\newcommand{\\a}{A}\n\\newcommand{\\b}{B}\n\\newcommand{\\c}{C}\n");
  });

  it("ignores plugins that are off, and missing files", async () => {
    const read = vault({
      ".obsidian/community-plugins.json": JSON.stringify(["obsidian-latex"]),
      ".obsidian/plugins/latest-mathjax/data.json": JSON.stringify({ preamble: "\\x" }),
    });
    expect(await readVaultPreamble(read, ".obsidian")).toBe("");
  });

  it("reads nothing outside the vault, and asks for no oversized file", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const asked: [string, number | undefined][] = [];
    const settings = (file: string): Record<string, string> => ({
      ".obsidian/community-plugins.json": JSON.stringify(["latest-mathjax"]),
      ".obsidian/plugins/latest-mathjax/data.json": JSON.stringify({ preambleFile: file }),
    });
    const readWith = (file: string) =>
      readVaultPreamble(async (path, maxBytes) => {
        if (!path.startsWith(".obsidian/")) asked.push([path, maxBytes]);
        return settings(file)[path] ?? "\\x";
      }, ".obsidian");
    for (const outside of ["../private.sty", "tex/../../private.sty", "..\\private.sty", "C:\\private.sty"]) {
      expect(await readWith(outside)).toBe("");
    }
    expect(asked).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(4);
    expect(await readWith("tex/../my.sty")).toBe("\\x\n");
    expect(asked).toEqual([["my.sty", 1024 * 1024]]);
    warn.mockRestore();
  });
});

describe("noteKey", () => {
  const key = (k: string, mods: Partial<Record<"ctrlKey" | "shiftKey" | "altKey" | "metaKey", boolean>> = {}) => ({
    key: k,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    ...mods,
  });
  const ctrl = { ctrlKey: true };

  it("finishes the note on Ctrl+Enter, in a tab and in an embed", () => {
    for (const inEmbed of [true, false]) {
      const submit = vi.fn();
      expect(noteKey(key("Enter", ctrl), inEmbed, submit)).toBe(false);
      expect(submit).toHaveBeenCalledTimes(1);
    }
  });

  it("keeps Obsidian's editing hotkeys from the note around an embed", () => {
    for (const k of ["d", "b", "i", "k", "e", "z"]) expect(noteKey(key(k, ctrl), true, vi.fn())).toBe(true);
    expect(noteKey(key("a"), true, vi.fn())).toBe(true);
    expect(noteKey(key("Enter", { altKey: true }), true, vi.fn())).toBe(true);
  });

  it("still lets the palette, tabs and zoom through", () => {
    for (const k of ["p", "o", "w", "-", "=", "3", "Tab"]) expect(noteKey(key(k, ctrl), true, vi.fn())).toBeUndefined();
    // A PDF tab's own scope gets everything else.
    expect(noteKey(key("d", ctrl), false, vi.fn())).toBeUndefined();
  });
});

describe("unresolvedNotes", () => {
  it("leaves out attachments and counts a name once, as the desktop app does", () => {
    const links = {
      "a.md": { Concept: 2, "figure1.png": 9, "Dr. Smith": 1, "paper.pdf": 1 },
      "notes/b.md": { concept: 1, "../Other": 1, "./Near.md": 1, "../../out": 5, Known: 3 },
    };
    expect(unresolvedNotes(links, ["sub/Known.md"])).toEqual([
      { name: "Concept", count: 3 },
      { name: "Dr. Smith", count: 1 },
      { name: "Other", count: 1 },
      { name: "notes/Near", count: 1 },
    ]);
  });
});
