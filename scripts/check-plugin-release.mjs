// Checks a production build of the Obsidian plugin before it is released:
//   node scripts/check-plugin-release.mjs [version] [folder]
// version defaults to the manifest's own, folder to obsidian/dist.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { releaseProblems } from "../obsidian/release.ts";

const root = join(import.meta.dirname, "..");
const manifest = JSON.parse(readFileSync(join(root, "obsidian", "manifest.json"), "utf8"));
const version = process.argv[2] || manifest.version;
const folder = process.argv[3] ?? join(root, "obsidian", "dist");

const files = Object.fromEntries(readdirSync(folder).map((name) => [name, readFileSync(join(folder, name), "utf8")]));
const problems = releaseProblems(files, version);
if (problems.length) {
  console.error(`Not ready to release as ${version}:\n${problems.map((p) => `- ${p}`).join("\n")}`);
  process.exit(1);
}
for (const [name, text] of Object.entries(files)) console.log(`${name}: ${(Buffer.byteLength(text) / 1024).toFixed(0)} KB`);
console.log(`Ready to release as ${version}.`);
