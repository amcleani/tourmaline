/**
 * What a release of the plugin must be: the licence notices main.js carries,
 * and the checks on the built files (scripts/check-plugin-release.mjs).
 */

/** The files Obsidian and BRAT install; they take nothing else from a release. */
export const RELEASE_FILES = ["main.js", "manifest.json", "styles.css"];

/**
 * The bundled packages' licences as one comment for the end of main.js. It
 * has to be in there: minifying drops the packages' own notices, and a file
 * beside main.js would never reach the people who install the plugin.
 */
export function licenseComment(notices: string): string {
  // The notices may contain comments themselves.
  return `\n/*! Licences of the software in this file\n\n${notices.replace(/\*\//g, "* /").trim()}\n*/\n`;
}

/** Notices a release can't go out without (a sample: the largest parts, and the decoders listed by hand). */
const NOTICES = ["react-dom", "pdfjs-dist", "handlebars", "lucide-react", "Apache License", "LICENSE_OPENJPEG", "LICENSE_JBIG2", "LICENSE_QCMS"];

/** Why these built files can't be released as `version`; empty if they can. */
export function releaseProblems(files: Record<string, string>, version: string): string[] {
  const problems: string[] = [];
  for (const name of RELEASE_FILES) if (!files[name]) problems.push(`${name} is missing or empty`);
  for (const name of Object.keys(files)) if (!RELEASE_FILES.includes(name)) problems.push(`${name} doesn't belong in a release`);
  if (problems.length) return problems;

  // Obsidian wants the tag to be the manifest's version exactly, as x.y.z (no "v").
  if (!/^\d+\.\d+\.\d+$/.test(version)) problems.push(`the version must look like 1.2.3, not "${version}"`);
  const manifest = JSON.parse(files["manifest.json"]) as { version?: string; description?: string };
  if (manifest.version !== version) problems.push(`manifest.json has version ${manifest.version}, not ${version}`);
  // The community directory's rule for descriptions.
  const description = manifest.description ?? "";
  if (description.length > 250 || !description.endsWith(".")) problems.push("the description must end with a full stop and have at most 250 characters");

  for (const name of ["main.js", "styles.css"]) {
    const text = files[name];
    if (/sourceMappingURL=/.test(text)) problems.push(`${name} has a source map`);
    // /home/web_user is what Emscripten's decoders call home.
    const path = /\b[a-z]:(?:\\{1,2}|\/)(?:users|a)(?:\\|\/)|\/(?:home|Users)\/(?!web_user\b)\w+\//i.exec(text);
    if (path) problems.push(`${name} names a folder of the computer it was built on: ${text.slice(path.index, path.index + 60)}`);
  }
  if (/Download the React DevTools|react-dom-client\.development/.test(files["main.js"])) problems.push("main.js is a development build");
  const notices = files["main.js"].slice(files["main.js"].lastIndexOf("/*! Licences of the software"));
  for (const name of NOTICES) if (!notices.includes(name)) problems.push(`main.js lacks the licence notice of ${name}`);
  return problems;
}
