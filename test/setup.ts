// jsdom does not implement layout APIs the UI calls. (Skipped in files that
// opt into `// @vitest-environment node`, where there is no DOM.)
if (typeof Element !== "undefined") {
  Element.prototype.scrollIntoView = function () {};
}

// Waits of a test (waitFor, findBy...) give up after this long, not after a
// second: opening the first PDF of a file takes longer on a busy CI machine.
// (A wait that is going to succeed is no slower for it.)
if (typeof document !== "undefined") {
  const { configure } = await import("@testing-library/dom");
  configure({ asyncUtilTimeout: 10_000 });
}

export {};
