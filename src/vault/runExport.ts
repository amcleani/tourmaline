// One export of a paper's annotations into its note (Export › Export to
// Obsidian), or of some of them (Export selected: those blocks added or
// replaced, the rest of the section left as it is). Asks before overwriting
// edits made inside Tourmaline's section (decision 5) and shows what will
// change before removing highlights from the note, saying which ones notes
// link to (decision 3); writes nothing if the user says no, and nothing if
// the note would not change.

import { exportImage, exportImageBeside, findBlockLinks, readExportFile, readNote, writeExportFile, writeNote } from "../platform";
import {
  attachmentFolder,
  blockBasis,
  blockIds,
  blockSnippet,
  blockText,
  DEFAULT_PRESET,
  EVERYTHING,
  exportable,
  exportNotePath,
  isChosen,
  settingsFor,
  findRegion,
  groupAnnotations,
  imageFileName,
  linksToBlock,
  mergeBlocks,
  mergeIntoNote,
  normaliseSection,
  NoteFormatError,
  noteSettings,
  paperRegion,
  recordTime,
  renderAnnotation,
  renderSection,
  sameText,
  sectionBlocks,
  sectionOf,
  templatesKey,
  type ExportPlace,
  type ExportPreset,
  type ExportRecord,
  type ExportSettings,
  type SectionInput,
} from "./export";
import { lastExports, rememberExport, sectionHash, shareOwnExport } from "./exportRecords";
import { docIdIn } from "./links";
import type { VaultSettings } from "./notes";
import { renderTemplate } from "./templates";

/** One highlight in the preview: its block id and a line of its text. */
export interface PlanItem {
  blockId: string;
  text: string;
}

/** What an export will change in the section. */
export interface ExportPlan {
  added: PlanItem[];
  updated: PlanItem[];
  /** Highlights that leave the note, with the notes that link to each. */
  removed: (PlanItem & { linkedFrom: string[] })[];
  unchanged: number;
}

export type ExportQuestion =
  /**
   * The section in the note isn't what Tourmaline last wrote there (whole
   * export), or these blocks of it aren't (`blocks`, Export selected).
   */
  | { kind: "edited"; path: string; blocks?: string[] }
  /** What will change, before writing: asked when highlights would leave the note, or when asked for. */
  | { kind: "preview"; path: string; plan: ExportPlan; selected: boolean };

export interface ExportJob {
  /** The chosen vault; null only when exporting to a file outside it. */
  vault: string | null;
  vaultSettings: VaultSettings | null;
  settings: ExportSettings;
  /** Where to; default: the paper's literature note (from the vault settings and the entry). */
  place?: ExportPlace;
  /** A new chosen file starts with "# title". */
  title?: string;
  /** Which annotations, grouped how. */
  preset: ExportPreset;
  /** Export selected: only these annotations (by id), the rest of the section left as it is. */
  only?: ReadonlySet<string>;
  /** Show what will change even if nothing leaves the note. */
  preview?: boolean;
  /** When `input.annotations` were read (what the record says was exported); default: when the export starts. */
  readAt?: number;
  workId: string;
  input: SectionInput;
  /** Resolves to whether to go on. */
  ask: (question: ExportQuestion) => Promise<boolean>;
}

export interface ExportOutcome {
  status: "written" | "unchanged" | "cancelled";
  /** The note, relative to the vault (an absolute path for a file outside it). */
  path: string;
  /** Annotations in the section. */
  count: number;
  /** The paper's annotations that could be exported (before the preset's filter). */
  total: number;
  /** Whether the note was created. */
  created: boolean;
}

/** Reading and writing the note at a place. */
function noteAt(job: ExportJob, place: ExportPlace) {
  const { vault, workId } = job;
  if (place.kind === "file") {
    return {
      read: () => readExportFile(workId),
      write: (text: string, sha: string | null) => writeExportFile(workId, text, sha),
      image: (id: string, name: string) => exportImageBeside(workId, id, name),
      // Outside the vault no other note links to its blocks.
      linksTo: async () => [] as { path: string; blockId: string }[],
    };
  }
  if (!vault) throw new Error("no Obsidian vault is chosen");
  const folder = attachmentFolder(job.vaultSettings?.attachmentFolder ?? null, place.path);
  return {
    read: () => readNote(vault, place.path),
    write: (text: string, sha: string | null) => writeNote(vault, place.path, text, sha),
    image: (id: string, name: string) => exportImage(vault, id, folder, name),
    linksTo: (ids: string[]) => findBlockLinks(vault, ids, place.path),
  };
}

export async function runExport(job: ExportJob): Promise<ExportOutcome> {
  const readAt = job.readAt ?? Date.now();
  const place: ExportPlace = job.place ?? literatureNote(job);
  const settings = settingsFor(job.settings, place);
  const path = place.path;
  const at = noteAt(job, place);
  const note = await at.read();
  // What this app and the other (the desktop app, the Obsidian plugin) last wrote there.
  const exports = await lastExports(job.workId, path);
  const own = new Set([...job.input.annotations.map((a) => a.blockId), ...exports.flatMap((e) => Object.keys(e.record?.blocks ?? {}))]);
  // A chosen file may hold several papers' sections, each marked with its work id.
  const of = sectionOf(note?.text ?? "", place, job.workId, own, exports.length > 0);
  const previous = note === null ? null : (paperRegion(note.text, of)?.body ?? null);
  // The links keep the paper's id they have, whichever app wrote them.
  const input: SectionInput = { ...job.input, linkId: (previous !== null && docIdIn(previous, own)) || undefined };
  const previousHash = previous === null ? null : await sectionHash(previous);
  // The section is Tourmaline's own if either app wrote it as it is now.
  const ours = exports.find((e) => previousHash !== null && e.hash === previousHash);
  const record = (ours ?? exports.find((e) => e.record))?.record ?? null;
  const known = record?.blocks ?? {};
  // Each annotation's text, rendered once for the section and the record.
  const rendered = new Map<string, string>();
  const render = (a: (typeof input.annotations)[number]) => {
    let text = rendered.get(a.id);
    if (text === undefined) rendered.set(a.id, (text = renderAnnotation(settings, input, a)));
    return normaliseSection(text);
  };

  // What goes in: the preset's annotations, or the selected ones.
  const selected = job.only;
  const written = selected
    ? exportable(input.annotations).filter((a) => selected.has(a.id))
    : exportable(input.annotations, job.preset.filter, input.categories);
  const body = selected
    ? mergeBlocks(
        previous,
        written.map((a) => ({ blockId: a.blockId, text: render(a) })),
        // New blocks go where a whole export with the default grouping would put them.
        groupAnnotations(exportable(input.annotations), defaultGrouping(settings), input.categories, input.outline).map((g) =>
          g.annotations.map((a) => a.blockId),
        ),
        known,
      )
    : renderSection(settings, input, job.preset, rendered);
  const count = written.length;
  const newNote =
    note !== null
      ? ""
      : isChosen(place)
        ? job.title
          ? `# ${job.title}`
          : ""
        : settings.destination === "heading" && job.vaultSettings
          ? renderTemplate(noteSettings(job.vaultSettings.citations, settings).noteTemplate, input.entry)
          : "";
  const merge = mergeIntoNote(note?.text ?? null, body, settings, newNote, of);
  // A section that wouldn't read back as written (a marker line or an
  // unclosed code fence from a template or note) would lock the note.
  const readBack = (() => {
    try {
      return findRegion(merge.text, of.id)?.body ?? null;
    } catch {
      return null;
    }
  })();
  if (readBack === null || normaliseSection(readBack) !== normaliseSection(body)) {
    throw new NoteFormatError(
      "the exported section would not read back intact: a template or note contains a Tourmaline marker line or an unclosed code block",
    );
  }
  const outcome = (status: ExportOutcome["status"]): ExportOutcome => ({
    status,
    path,
    count,
    total: exportable(input.annotations).length,
    created: note === null,
  });

  const sectionWasOurs = ours !== undefined || (exports.length === 0 && previous !== null && isAsRendered(previous, settings, input, job.preset));
  const remember = async () => {
    const blocks = Object.fromEntries(written.map((a) => [a.blockId, render(a)]));
    const basis = Object.fromEntries(written.map((a) => [a.blockId, blockBasis(a, input.categories)]));
    const seen = (list: typeof input.annotations) => Object.fromEntries(list.map((a) => [a.blockId, a.updated]));
    const next: ExportRecord = selected
      ? {
          ...record,
          exportedAt: record?.exportedAt ?? 0,
          blocks: { ...known, ...blocks },
          writtenAt: { ...record?.writtenAt, ...Object.fromEntries(written.map((a) => [a.blockId, readAt])) },
          basis: { ...record?.basis, ...basis },
          // (A record from before `seen` was kept goes on by times.)
          ...(!record || record.seen ? { seen: { ...record?.seen, ...seen(written) } } : {}),
        }
      : { exportedAt: readAt, blocks, basis, templates: templatesKey(settings), seen: seen(input.annotations) };
    next.at = Math.max(Date.now(), ...exports.map((e) => (e.record ? recordTime(e.record) + 1 : 0)));
    // After Export selected, the section is still the user's edit if it was one.
    const hash = !selected || previous === null || sectionWasOurs ? await sectionHash(body) : (exports[0]?.hash ?? null);
    await rememberExport(job.workId, path, hash, next, citekeyOf(input));
  };

  const unchanged = previous !== null && normaliseSection(previous) === normaliseSection(body);
  if (previous !== null && !unchanged) {
    if (selected) {
      // Only the blocks being replaced matter: the rest stays as it is. A
      // block Tourmaline has no record of (exported before records were
      // kept) counts as edited unless the whole section is as it wrote it.
      const edited = written
        .map((a) => a.blockId)
        .filter((id) => {
          const now = blockText(previous, id, known);
          if (now === null || now === render(written.find((a) => a.blockId === id)!)) return false;
          return known[id] !== undefined ? now !== known[id] : !sectionWasOurs;
        });
      if (edited.length && !(await job.ask({ kind: "edited", path, blocks: edited }))) return outcome("cancelled");
    } else if (!sectionWasOurs) {
      if (!(await job.ask({ kind: "edited", path }))) return outcome("cancelled");
    }
  }

  if (!unchanged || job.preview) {
    const plan = await planOf(at.linksTo, path, previous, body, merge.text, known);
    if ((plan.removed.length || job.preview) && !(await job.ask({ kind: "preview", path, plan, selected: !!selected }))) {
      return outcome("cancelled");
    }
  }
  if (unchanged) {
    // Remembered even so: the next change then isn't taken for the user's edit.
    await remember();
    return outcome("unchanged");
  }

  for (const a of written) {
    if (a.kind === "area" && a.imagePath) await at.image(a.id, imageFileName(a));
  }
  await at.write(merge.text, note?.sha256 ?? null);
  await remember();
  return outcome("written");
}

/** The paper's literature note (or its note beside it), from the vault settings and its entry. */
function literatureNote(job: ExportJob): ExportPlace {
  if (!job.vaultSettings) throw new Error("no Obsidian vault is chosen");
  return { kind: "vault", path: exportNotePath(job.vaultSettings.citations, job.settings, job.input.entry), chosen: false };
}

/** The entry the paper is exported under, if any. */
const citekeyOf = ({ entry }: SectionInput) => (typeof entry.citekey === "string" && entry.citekey) || null;

/**
 * Whether a section nothing is known about (exported elsewhere, and the
 * vault's records didn't come along) says just what the annotations in it
 * say: then it isn't the user's edit, and replacing it loses nothing.
 */
function isAsRendered(section: string, settings: ExportSettings, input: SectionInput, preset: ExportPreset): boolean {
  const there = blockIds(section);
  const annotations = input.annotations.filter((a) => there.has(a.blockId));
  return [preset.groupBy, "none" as const].some((groupBy) =>
    sameText(section, renderSection(settings, { ...input, annotations }, { filter: EVERYTHING, groupBy })),
  );
}

/**
 * Lets the Obsidian plugin know of an export only this app remembers
 * (exportRecords.ts). `place` is a note in the vault.
 */
export async function shareExport(vault: string, workId: string, place: ExportPlace, entry: Record<string, unknown>, blocks: ReadonlySet<string>): Promise<void> {
  if (place.kind !== "vault") return;
  const note = await readNote(vault, place.path);
  if (!note) return;
  const section = paperRegion(note.text, sectionOf(note.text, place, workId, blocks, true));
  if (section) await shareOwnExport(workId, place.path, section.body, typeof entry.citekey === "string" ? entry.citekey || null : null);
}

/** The default preset's grouping (where Export selected puts new highlights). */
const defaultGrouping = (s: ExportSettings) => (s.presets.find((p) => p.id === s.defaultPreset) ?? s.presets[0] ?? DEFAULT_PRESET).groupBy;

/** What replacing the section `previous` with `body` adds, updates and removes. */
async function planOf(
  linksTo: (blockIds: string[]) => Promise<{ path: string; blockId: string }[]>,
  path: string,
  previous: string | null,
  body: string,
  noteText: string,
  known: Record<string, string>,
): Promise<ExportPlan> {
  const before = previous === null ? new Map() : sectionBlocks(previous.replace(/\r\n/g, "\n"), known);
  const after = sectionBlocks(body, known);
  const textIn = (text: string, span: { start: number; end: number }) => normaliseSection(text.slice(span.start, span.end));
  const old = (previous ?? "").replace(/\r\n/g, "\n");
  const plan: ExportPlan = { added: [], updated: [], removed: [], unchanged: 0 };
  for (const [blockId, span] of after) {
    const now = textIn(body, span);
    const was = before.get(blockId);
    if (!was) plan.added.push({ blockId, text: blockSnippet(now) });
    else if (textIn(old, was) !== now) plan.updated.push({ blockId, text: blockSnippet(now) });
    else plan.unchanged++;
  }
  const gone = [...before.keys()].filter((id) => !after.has(id));
  if (gone.length) {
    const elsewhere = await linksTo(gone);
    for (const blockId of gone) {
      // Links from this note too, inside the section as well (another highlight's note).
      const linkedFrom = [
        ...(linksToBlock(noteText, blockId) ? [path] : []),
        ...elsewhere.filter((l) => l.blockId === blockId).map((l) => l.path),
      ];
      plan.removed.push({ blockId, text: blockSnippet(textIn(old, before.get(blockId)!)), linkedFrom });
    }
  }
  return plan;
}
