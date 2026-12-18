import { licenseComment, releaseProblems } from "../obsidian/release";

const notices = licenseComment("react-dom pdfjs-dist handlebars lucide-react Apache License LICENSE_OPENJPEG LICENSE_JBIG2 LICENSE_QCMS");
const good = (): Record<string, string> => ({
  "main.js": `"use strict";HOME:"/home/web_user";${notices}`,
  "manifest.json": JSON.stringify({ version: "0.1.0", description: "Read PDFs." }),
  "styles.css": ".tourmaline{}",
});
const withMain = (code: string) => ({ ...good(), "main.js": code + notices });

describe("releaseProblems", () => {
  it("passes a production build whose version is the manifest's", () => {
    expect(releaseProblems(good(), "0.1.0")).toEqual([]);
  });

  it("wants the manifest's version exactly, without a v", () => {
    expect(releaseProblems(good(), "0.1.1")).toEqual(["manifest.json has version 0.1.0, not 0.1.1"]);
    expect(releaseProblems(good(), "v0.1.0")).toHaveLength(2);
  });

  it("wants just the files Obsidian installs", () => {
    const { "styles.css": _, ...rest } = good();
    expect(releaseProblems({ ...rest, "main.js.map": "{}" }, "0.1.0")).toEqual([
      "styles.css is missing or empty",
      "main.js.map doesn't belong in a release",
    ]);
  });

  it("refuses source maps, development builds and the builder's folders", () => {
    expect(releaseProblems(withMain("//# sourceMappingURL=data:x\n"), "0.1.0")).toEqual(["main.js has a source map"]);
    expect(releaseProblems(withMain("Download the React DevTools"), "0.1.0")).toEqual(["main.js is a development build"]);
    for (const path of ["C:\\Users\\someone\\x", "C:\\\\Users\\\\someone", "c:/Users/someone/x", "D:\\a\\tourmaline\\x", "/home/runner/work/x", "/Users/someone/x"]) {
      expect(releaseProblems(withMain(`"${path}"`), "0.1.0")[0]).toMatch("names a folder");
    }
  });

  it("refuses a build without its licence notices", () => {
    expect(releaseProblems({ ...good(), "main.js": "react-dom pdfjs-dist" }, "0.1.0")).toContain("main.js lacks the licence notice of handlebars");
  });
});

it("keeps a licence's own comments from ending the notice", () => {
  expect(licenseComment("/* a */ b").match(/\*\//g)).toHaveLength(1);
});
