import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { Notice } from "obsidian";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { Annotation, Category } from "../../src/annotations/types";
import { outlineForGroups, PdfClosedError, whileOpen, type OutlineNode } from "../../src/pdf/outline";
import { pdfTitle } from "../../src/pdf/title";
import { listAnnotations } from "../../src/platform";
import type { Identity } from "../../src/store/vaultLibrary";
import { ExportDialog } from "../../src/ui/ExportDialog";
import { ExportQuestionDialog } from "../../src/ui/ExportQuestionDialog";
import { ExportSettingsDialog } from "../../src/ui/ExportSettingsDialog";
import { citationVariables } from "../../src/vault/bibliography";
import { DEFAULT_EXPORT_SETTINGS, NoteFormatError, defaultPreset, exportPlace, exportTitle, type ExportPlace, type ExportPreset, type SectionInput } from "../../src/vault/export";
import { exportNotice, unexportedSummary } from "../../src/vault/exportMessages";
import { runExport, type ExportQuestion } from "../../src/vault/runExport";
import { useExportStatus } from "../../src/vault/useExportStatus";
import type { Exporting, ExportingState } from "./export/exporting";
import { pickNote } from "./export/NotePicker";
import { hostApp } from "./host";
import { Layer } from "./Layer";

/** What the exporter needs of the annotations (useAnnotator). */
export interface ExportSource {
  annotations: readonly Annotation[];
  /** They are loaded and placed on this version of the PDF, and the categories and page labels are known. */
  ready: boolean;
  /** What keeps them from being ready, if something went wrong. */
  problem: string | null;
  /** Tries again after a problem. */
  retry: () => void;
  /** Saves notes still being typed, and waits for every change. */
  flush: () => Promise<void>;
  categories: readonly Category[];
  pageLabel: (page: number) => string;
  selection: ReadonlySet<string>;
}

export interface ExporterState {
  /** The paper is known and its annotations loaded (or can't be: the commands say why). */
  ready: boolean;
  hasSelection: boolean;
  /** A note was chosen for the paper (Export to a file). */
  hasFile: boolean;
}

interface Question {
  id: number;
  q: ExportQuestion;
  resolve: (yes: boolean) => void;
}

const idle: ExportingState | null = null;
const noStore = { subscribe: () => () => {}, state: () => idle };

/**
 * Exporting a paper's annotations to its note, as App does it in the
 * desktop app: the same dialogs, sections and records (runExport), through
 * Obsidian's vault (noteBackend.ts). `exporting` is null in an embed.
 */
export function useExporter({
  exporting,
  doc,
  work,
  path,
  source,
  root,
  onError,
}: {
  exporting: Exporting | null;
  doc: PDFDocumentProxy | null;
  work: Identity | null;
  /** The PDF's vault path. */
  path: string;
  source: ExportSource;
  root: RefObject<HTMLElement | null>;
  onError: (what: string, err: unknown) => void;
}) {
  useEffect(() => exporting?.start(), [exporting]);
  const shared = useSyncExternalStore((exporting ?? noStore).subscribe, (exporting ?? noStore).state);
  const workId = work?.workId ?? null;

  // The entry the desktop app exports the paper under, if it did: the user may have chosen it there.
  const [linked, setLinked] = useState<{ workId: string; citekey: string | null } | null>(null);
  useEffect(() => {
    if (!exporting || !workId) return;
    let stale = false;
    exporting.store.exports(workId).then(
      (e) => !stale && setLinked({ workId, citekey: e.citekey?.key ?? null }),
      (err) => {
        if (stale) return;
        setLinked({ workId, citekey: null });
        console.warn("Tourmaline: could not read what was exported", err);
      },
    );
    return () => {
      stale = true;
    };
  }, [exporting, workId, shared?.exports]);

  const fileName = path.slice(path.lastIndexOf("/") + 1);
  const citekey = linked && linked.workId === workId ? linked.citekey : undefined;
  const entry = useMemo((): Record<string, unknown> | null => {
    const bib = shared?.bibliography;
    if (!bib || !exporting || citekey === undefined) return null;
    const key = citekey ?? bib.match(`${exporting.base}/${path}`)?.citekey ?? null;
    if (key === null) return null;
    const found = bib.get(key);
    // (One not in the bibliography any more still names its note.)
    return found ? citationVariables(found) : { citekey: key };
  }, [shared?.bibliography, exporting, path, citekey]);

  const file = workId ? (shared?.files[workId] ?? null) : null;
  const place = useMemo((): ExportPlace | null => {
    if (!workId || !shared?.vault || !shared.settings) return null;
    if (file) return { kind: "vault", path: file, chosen: true };
    return exportPlace(null, null, shared.vault.citations, shared.settings, entry);
  }, [workId, file, entry, shared?.vault, shared?.settings]);

  /** What the section is made of, as the desktop app makes it: the same text from both. */
  const inputOf = (annotations: readonly Annotation[], outline: readonly OutlineNode[] | null): SectionInput => ({
    annotations,
    categories: source.categories,
    pageLabel: source.pageLabel,
    entry: entry ?? { citekey: "" },
    fileName,
    outline,
  });
  const target = useMemo(() => (workId && place ? { workId, path: place.path } : null), [workId, place]);
  const statusInput = useMemo(
    () => (exporting && source.ready && shared?.settings ? inputOf(source.annotations, null) : null),
    // (inputOf reads these.)
    [exporting, source.ready, shared?.settings, source.annotations, source.categories, source.pageLabel, entry, fileName],
  );
  const status = useExportStatus(target, statusInput, shared?.settings ?? DEFAULT_EXPORT_SETTINGS, shared?.exports ?? 0);

  const [dialog, setDialog] = useState<"export" | "settings" | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);
  const asked = useRef<Question | null>(null);
  const questions = useRef(0);
  /** The PDF this tab shows; null once it is closed (or moved to another window, which makes a new reader). */
  const showing = useRef<PDFDocumentProxy | null>(null);
  useEffect(() => {
    showing.current = doc;
    return () => {
      showing.current = null;
      // Closed with a question open: the answer is no.
      asked.current?.resolve(false);
    };
  }, [doc]);
  const ask = useCallback(
    (about: PDFDocumentProxy, q: ExportQuestion) =>
      new Promise<boolean>((resolve) => {
        // Closed before it could be asked: no, too. (Nobody would answer, and no tab could export again.)
        if (showing.current !== about) return resolve(false);
        const next: Question = {
          id: ++questions.current,
          q,
          resolve: (yes) => {
            asked.current = null;
            setQuestion(null);
            resolve(yes);
          },
        };
        asked.current = next;
        setQuestion(next);
      }),
    [],
  );
  const run = async (preset: ExportPreset, named: boolean, opts: { only?: ReadonlySet<string>; preview?: boolean } = {}) => {
    if (explainBusy() || !exporting || !work || !place || !doc || !shared?.vault || !shared.settings) return;
    const { settings } = shared;
    const stillOpen = () => {
      if (showing.current !== doc) throw new PdfClosedError();
    };
    exporting.running = true;
    try {
      // All that is needed of the tab first: once it is read, the export goes on without it.
      await source.flush();
      stillOpen();
      const readAt = Date.now();
      // As the store has them now: the desktop app may have changed some since this view last looked.
      const annotations = await listAnnotations(work.workId, work.fileId);
      const outline = preset.groupBy === "section" ? await outlineForGroups(doc) : null;
      const ownTitle = await whileOpen(doc, pdfTitle(doc));
      stillOpen();
      const input = inputOf(annotations, outline);
      const result = await runExport({
        vault: shared.vault.name,
        vaultSettings: shared.vault,
        settings,
        preset,
        place,
        title: exportTitle(input.entry, ownTitle, fileName),
        only: opts.only,
        preview: opts.preview || !!opts.only,
        workId: work.workId,
        input,
        ask: (q) => ask(doc, q),
        readAt,
      });
      new Notice(
        exportNotice(result, place, { preset, named: named && settings.presets.length > 1, selected: !!opts.only, noOutline: !outline?.length }),
      );
    } catch (err) {
      if (err instanceof PdfClosedError) new Notice(`Nothing was exported: ${fileName} was closed. Open it and export again.`);
      else if (err instanceof NoteFormatError) new Notice(`Could not export to ${place.path}: ${err.message}.`, 0);
      else onError(`Could not export to ${place.path}`, err);
    } finally {
      exporting.running = false;
      exporting.exported();
    }
  };

  /** Says what nothing can be exported without, or before; false if nothing is missing. */
  const explainBusy = (): boolean => {
    const why: string | null = exporting?.running
      ? "Another export is being made. Answer its question, or wait until it is done."
      : !source.ready
        ? source.problem
          ? `Nothing can be exported yet: ${source.problem}. Try again in a moment.`
          : "The annotations are still being read; try again in a moment."
        : explainSettings();
    if (!why) return false;
    new Notice(why, 10_000);
    if (source.problem) source.retry();
    return true;
  };
  /** The same for the export settings. */
  const explainSettings = (): string | null => {
    if (!exporting || !shared || shared.settings) return null;
    void exporting.load();
    return `Tourmaline's export settings can't be used: ${shared.settingsProblem}.`;
  };

  /** Why there's nowhere to export to. */
  const explain = () => {
    const why = !shared?.vault
      ? "The vault's settings are still being read; try again in a moment."
      : shared.problem
        ? `This paper can't be matched to its literature note: ${shared.problem}.`
        : `No entry in the bibliography is for ${fileName}, so it has no literature note.`;
    new Notice(`${why} “Export to a file” writes its annotations to any note.`, 10_000);
  };

  const now = { source, shared, place, entry, file, run, explain, explainBusy, explainSettings, workId, doc, path, fileName };
  const latest = useRef(now);
  latest.current = now;
  const actions = useMemo(
    () => ({
      state: (): ExporterState => {
        const l = latest.current;
        // (With a problem the commands say what it is.)
        return { ready: !!exporting && !!l.workId && (l.source.ready || l.source.problem !== null), hasSelection: l.source.selection.size > 0, hasFile: l.file !== null };
      },
      /** Asks which annotations and how grouped, then exports. */
      start: () => {
        const l = latest.current;
        if (l.explainBusy()) return;
        if (l.place) setDialog("export");
        else l.explain();
      },
      selected: () => {
        const l = latest.current;
        if (l.explainBusy()) return;
        if (!l.place) l.explain();
        else if (l.shared?.settings && l.source.selection.size) void l.run(defaultPreset(l.shared.settings), false, { only: l.source.selection });
      },
      /** Asks for a note, remembers it for the paper, and goes on as `start`. */
      toFile: async () => {
        const l = latest.current;
        if (l.explainBusy() || !exporting || !l.workId || !l.doc || !l.shared?.vault || !l.shared.settings) return;
        const { doc: pdf } = l;
        const own = await whileOpen(pdf, pdfTitle(pdf)).catch(() => null);
        if (showing.current !== pdf) return;
        const title = exportTitle(l.entry ?? {}, own, l.fileName);
        const name = title.replace(/[\\/:*?"<>|#^[\]]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120).trim();
        const note = await pickNote(hostApp(), name || "Annotations", l.path);
        if (note === null) return;
        // The literature note itself: the paper exports there as usual, under its heading.
        const usual = exportPlace(null, null, l.shared.vault.citations, l.shared.settings, l.entry);
        exporting.choose(l.workId, usual?.path.toLowerCase() === note.toLowerCase() ? null : note);
        setDialog("export");
      },
      forgetFile: () => {
        const l = latest.current;
        if (!exporting || !l.workId) return;
        exporting.choose(l.workId, null);
        new Notice(l.entry ? "This paper exports to its literature note again" : "This paper no longer exports to a file");
      },
      settings: () => {
        const why = latest.current.explainSettings();
        // (Damaged ones were set aside: new ones start from the defaults.)
        if (why === null || latest.current.shared?.settingsLost) setDialog("settings");
        else new Notice(why, 10_000);
      },
    }),
    [exporting],
  );

  const live = useMemo(() => source.categories.filter((c) => !c.deleted), [source.categories]);
  const layer = root.current?.ownerDocument ?? document;
  const dialogs = (
    <>
      {dialog === "export" && shared?.settings && place && (
        <Layer doc={layer}>
          <ExportDialog
            presets={shared.settings.presets}
            startWith={defaultPreset(shared.settings).id}
            categories={live}
            annotations={source.annotations}
            notePath={place.path}
            onExport={(choices, preset, preview) => {
              setDialog(null);
              void run(preset ?? { id: "custom", name: "your choice", ...choices }, preset !== null, { preview });
            }}
            onCancel={() => setDialog(null)}
          />
        </Layer>
      )}
      {dialog === "settings" && shared && (
        <Layer doc={layer}>
          <ExportSettingsDialog
            settings={shared.settings ?? DEFAULT_EXPORT_SETTINGS}
            preview={source.ready && entry ? inputOf(source.annotations, null) : null}
            citations={shared.vault?.citations ?? null}
            categories={live}
            onSave={(next) => {
              setDialog(null);
              exporting?.saveSettings(next).catch((err) => onError("Could not save the export settings", err));
            }}
            onCancel={() => setDialog(null)}
          />
        </Layer>
      )}
      {question && (
        <Layer key={question.id} doc={layer}>
          <ExportQuestionDialog question={question.q} onAnswer={question.resolve} />
        </Layer>
      )}
    </>
  );

  return { actions, status: status?.byId, unexported: status?.count ?? 0, summary: status ? unexportedSummary(status) : "", dialogs };
}

export type ExporterActions = ReturnType<typeof useExporter>["actions"];
