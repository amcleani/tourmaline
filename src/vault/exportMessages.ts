// What an export is said to have done, in the desktop app's notice and the
// Obsidian plugin's.

import { isChosen, type ExportPlace, type ExportPreset, type ExportStatus } from "./export";
import type { ExportOutcome } from "./runExport";

/** "2 new, 1 changed, 1 deleted". */
export function unexportedSummary(u: ExportStatus): string {
  const of = (status: string) => [...u.byId.values()].filter((v) => v === status).length;
  return [
    [of("new"), "new"],
    [of("changed"), "changed"],
    [u.deleted.length, "deleted"],
  ]
    .filter(([n]) => n)
    .map(([n, what]) => `${n} ${what}`)
    .join(", ");
}

/**
 * `preset`: the one exported with; `named`: it is worth naming (the user
 * has several); `selected`: Export selected; `noOutline`: it should have
 * grouped by section, but the PDF has no outline.
 */
export function exportNotice(
  result: ExportOutcome,
  place: ExportPlace,
  { preset, named, selected, noOutline }: { preset: ExportPreset; named: boolean; selected: boolean; noOutline: boolean },
): string {
  if (result.status === "unchanged") return `${result.path} is up to date`;
  if (result.status === "cancelled") return "Nothing was exported";
  const what = selected
    ? result.count === 1
      ? "1 selected annotation"
      : `${result.count} selected annotations`
    : (result.count === result.total ? "" : `${result.count} of `) +
      (result.total === 1 ? "1 annotation" : `${result.total} annotations`) +
      (named ? ` (${preset.name})` : "") +
      (preset.groupBy === "section" && noOutline ? ", not grouped: the PDF has no outline" : "");
  return `Exported ${what} to ${result.created ? `a new ${isChosen(place) ? "file" : "note"}, ` : ""}${result.path}`;
}
