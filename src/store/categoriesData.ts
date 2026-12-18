import type { Category } from "../annotations/types";
import { DEFAULT_CATEGORIES } from "../platform/memoryLibrary";
import { FORMAT, NewerFormatError, type CategoriesData } from "./workData";

// `.tourmaline/categories.json` (see workData.ts): one list for every paper.
// The newer list wins as a whole, its order and its keys included, but a
// category only the older one knows is kept (a deleted category stays in the
// list, marked, so a missing one was never seen, not deleted).

const COLOUR = /^#[0-9a-f]{6}$/i;

/** Parses the categories file; throws if it isn't one (or is from a newer Tourmaline). */
export function parseCategories(text: string): CategoriesData {
  const data = JSON.parse(text) as Partial<CategoriesData> | null;
  if (typeof data !== "object" || data === null) throw new Error("not a Tourmaline categories file");
  if (typeof data.format === "number" && data.format > FORMAT) throw new NewerFormatError();
  const list = data.categories;
  const ok =
    Array.isArray(list) &&
    list.every(
      (c) =>
        typeof c === "object" &&
        c !== null &&
        typeof c.id === "string" &&
        c.id !== "" &&
        typeof c.name === "string" &&
        c.name.trim() !== "" &&
        typeof c.colour === "string" &&
        COLOUR.test(c.colour) &&
        typeof c.callout === "string",
    );
  if (!ok || new Set(list.map((c) => c.id)).size !== list.length) throw new Error("not a Tourmaline categories file");
  return { format: FORMAT, modified: Number.isSafeInteger(data.modified) ? data.modified! : 0, categories: tidy(list) };
}

export const serialiseCategories = (data: CategoriesData) => `${JSON.stringify(data, null, 1)}\n`;

/** The list in its one form: deleted ones last, by id and without a key; a key belongs to the first that has it. */
function tidy(list: readonly Category[]): Category[] {
  const used = new Set<number>();
  const key = (k: unknown): number | null => {
    if (!Number.isInteger(k) || (k as number) < 1 || (k as number) > 9 || used.has(k as number)) return null;
    used.add(k as number);
    return k as number;
  };
  const read = (c: Category) => ({ id: c.id, name: c.name.trim(), colour: c.colour, callout: c.callout });
  return [
    ...list.filter((c) => !c.deleted).map((c) => ({ ...read(c), hotkey: key(c.hotkey), deleted: false })),
    ...list
      .filter((c) => c.deleted)
      .map((c) => ({ ...read(c), hotkey: null, deleted: true }))
      .sort((a, b) => (a.id < b.id ? -1 : 1)),
  ];
}

export function sameCategories(a: readonly Category[], b: readonly Category[]): boolean {
  return JSON.stringify(tidy(a)) === JSON.stringify(tidy(b));
}

export const areDefault = (list: readonly Category[]) => sameCategories(list, DEFAULT_CATEGORIES);

/**
 * Two lists made into one. `modified` 0 means a list changed at an unknown
 * time, if at all (a desktop library from before they were shared): what it
 * has of its own is kept where the other list is still as Tourmaline came.
 */
export function mergeCategories(a: CategoriesData, b: CategoriesData): CategoriesData {
  const key = (d: CategoriesData) => JSON.stringify(tidy(d.categories));
  const aFirst = a.modified !== b.modified ? a.modified > b.modified : key(a) >= key(b);
  const [first, second] = aFirst ? [a, b] : [b, a];
  let list = tidy(first.categories);
  if (second.modified === 0 && first.modified !== 0) {
    const other = new Map(tidy(second.categories).map((c) => [c.id, c]));
    list = list.map((c) => {
      const was = DEFAULT_CATEGORIES.find((d) => d.id === c.id);
      const untouched = was && JSON.stringify(tidy([was])) === JSON.stringify(tidy([c]));
      return untouched ? (other.get(c.id) ?? c) : c;
    });
  }
  const known = new Set(list.map((c) => c.id));
  // `tidy` gives a key to the first that has it, so the ones added never take one.
  const categories = tidy([...list, ...tidy(second.categories).filter((c) => !known.has(c.id))]);
  const changed = JSON.stringify(categories) !== key(first);
  return { format: FORMAT, modified: first.modified + (changed ? 1 : 0), categories };
}
