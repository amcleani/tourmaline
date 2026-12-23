# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Tourmaline is a Tauri 2 desktop PDF reader for academic research that exports
annotations to the user's Obsidian vault. [PLAN.md](PLAN.md) is the source of
truth for scope, phases and each phase's "done when" criterion; update it when
a decision changes.

## Commands

Rust is installed via rustup but `~/.cargo/bin` may not be on PATH in the Bash
tool — call `~/.cargo/bin/cargo` directly, or prefix `PATH="$HOME/.cargo/bin:$PATH"`.

```bash
TOURMALINE_DATA_DIR="$PWD/.dev-data" npm run tauri dev   # desktop app with hot reload (needs cargo on PATH)
npm run dev                            # UI only in a browser at :1420 (browser file picker, no library/DB)
npm test                               # all Vitest tests
npx vitest run test/registry.test.ts   # one file;  add  -t "name"  for one test
npm run typecheck
npm run build                          # also required before any cargo command: the crate embeds dist/
npm run build:obsidian                 # the Obsidian plugin, into obsidian/dist/ (see Obsidian plugin below)
npm run check:obsidian                 # is that build fit to release? (version, licences, no source map or local paths)
cd src-tauri && ~/.cargo/bin/cargo test [name]
cd src-tauri && CARGO_TARGET_DIR=target/clippy ~/.cargo/bin/cargo clippy --all-targets -- -D warnings
```

Always set `TOURMALINE_DATA_DIR` when launching the app from Claude Code:
processes started from the Claude desktop app inherit its MSIX package, so
their %APPDATA% writes are redirected to a private copy under
`%LOCALAPPDATA%\Packages\Claude_*\LocalCache`, splitting the library in two
(see the run-tourmaline skill).

Use a separate `CARGO_TARGET_DIR` for clippy/tests while `tauri dev` is running,
or they block on the same build lock. CI (`.github/workflows/ci.yml`, Windows)
runs typecheck, Vitest, build, cargo test and clippy with `-D warnings`.

`predev`/`prebuild` (`scripts/copy-runtime-assets.mjs`) copy pdf.js runtime
data (cmaps, standard fonts, ICC profiles, wasm decoders) into `public/pdfjs/`
and the MathJax fonts into `public/mathjax/` (both gitignored). If PDFs render
with missing glyphs or images, or formulas as boxes, check that this copy ran.
`npm run dev` also takes `?preamble=/test/fixtures/math/preamble.sty` to stand
in for a vault's math preamble. and `?bib=/test/fixtures/vault/database.bib`
for its bibliography.

## Architecture

**Command registry is the only way to add a user-facing action.**
`src/commands/registry.ts` holds `Command`s (id, title, shortcut, menu
placement, toolbar icon, `when(ctx)`, `run`). The native menu bar
(`src/platform/menu.ts`), toolbar, command palette, Help › Keyboard shortcuts
and the global keydown handler in `App.tsx` are all generated from it — never
wire a button or key handler directly. Mouse and keyboard parity is a core
product requirement. New context the `when` conditions need goes in
`CommandContext`; call `registry.notifyContextChanged()` when it changes.

- Shortcuts are written `"Mod+Shift+K"` and normalised in `shortcuts.ts`
  (`Mod` = Ctrl on Windows). Registering a duplicate id or shortcut throws.
- Only Ctrl/Alt/Meta shortcuts are registered as native menu accelerators
  (`src/platform/menu.ts`): a native accelerator takes the key before the page
  sees it, even when disabled, so plain keys (Escape, F3) are handled only by
  the page's keydown handler. Don't put tab-separated shortcut text in menu
  labels - it blanks the window on Windows. For modifier shortcuts both the
  menu and the page can fire; `execute()` drops a repeat of the same command
  from a different source within 150 ms.
- Global shortcuts are ignored while an `aria-modal` dialog is open, and in
  text fields for editing keys (Home/End/arrows...) and text-editing
  shortcuts (`isTextEditingShortcut`: Ctrl+Z/Y/A/C/X/V), which are also never
  native accelerators. So Undo is Ctrl+Z everywhere except inside a note field.
  When such a command can't run, the key keeps its usual meaning: Ctrl+C
  copies the selected annotation as Markdown, else the selected text.
- Plain-letter shortcuts (H, N, A, 1-9, Delete) are fine: they don't fire in
  text fields. Escape is one command (`edit.cancel`) that closes/cancels
  whatever is open; a shortcut can belong to only one command. What it can
  cancel must be in its `when` too (`focusMode`, `previewOpen`...), or the
  key never reaches it (`test/App.escape.test.tsx`).
- The palette hides commands whose `when` is false.
- Exception: controls that act on one specific item (the close button on a
  given tab, an entry in a list) may call a handler directly, provided a
  command offers the same action by keyboard, menu and palette (Close tab,
  Open recent...).

**Frontend ↔ Rust.** `src/platform/` is the only place that calls `invoke`
(`index.ts`; `ask.ts` for Ask); it falls back to web APIs outside Tauri so the UI runs in a browser
and in jsdom tests. Rust commands live in `src-tauri/src/lib.rs`; file I/O and
hashing run in `spawn_blocking`. PDF bytes return as a binary
`tauri::ipc::Response`, not JSON. Rust file commands only accept `.pdf` paths
(and vault notes / export files: `.md`, see Exporting).

**Identity and storage.** A *work* (the paper, UUID) owns annotations and the
reading position; each exact version of its PDF is a *file* keyed by SHA-256,
hashed in Rust from the bytes `open_document` returns (one binary response:
u32 header length, JSON `DocumentInfo`, file bytes; `unpackDocument` in
`platform/index.ts`). Same bytes anywhere → same work (renames/moves); new
bytes at any path a known file was seen at (`file_paths`) → new version of
that work (`library.rs`), unless the start of its text differs from the
file it replaced (`src/annotations/version.ts`), in which case the user is
asked and `detach_file` gives it its own work. Annotations
(`annotations.rs`) have one placement per file; on a new version the frontend
re-anchors them (`src/annotations/anchor.ts`: page text hash → quote +
prefix/suffix → orphan) and saves the placements. Deletes are soft. Area
captures are PNGs in `<data>/attachments/<annotation id>.png`, sent as a raw
IPC body. SQLite lives in the app data dir (`library.sqlite3`), accessed
through `Db` in `db.rs` (queries in `library.rs` / `annotations.rs`).
Schema changes are appended to `MIGRATIONS` (applied by `PRAGMA user_version`);
never edit an existing migration. On startup, before migrating, a daily
snapshot goes to `backups/library-<date>.sqlite3` next to the database (14
kept). The app is single-instance (tauri-plugin-single-instance) so only one
process writes the library; it logs the database path at startup.

**Viewer.** Geometry lives in `src/pdf/layout.ts` (pure, unit-tested):
page tops/sizes, which pages are near the viewport (only those mount), the
current page, fit zoom, and `Anchor` = page + fraction, which keeps the
reader's place across zoom and relayout. `src/pdf/PdfViewer.tsx` renders
canvas + pdf.js text layer per mounted page (CSS px = PDF pt × 96/72 × zoom;
canvas × devicePixelRatio, capped) and exposes a `ViewerHandle` for
navigation. The place is kept across a relayout from the scroll offset read while
rendering, before the commit: shorter content makes the browser clamp it.
`.viewer-scroll` reserves the scrollbar's room (`scrollbar-gutter`), or "Fit
width" and the scrollbar would set each other off for ever. Text content is extracted once per page (`src/pdf/textCache.ts`)
and shared by the text layer and search (`search.ts`, `useSearch.ts`).
Annotations: `useAnnotations` (state, undo/redo per work; every change runs
through one queue so quick changes apply in order) feeds `Mark`s to
the viewer, drawn under the text layer; clicks hit-test marks in PDF space.
Text selections become highlights via `captureSelection` in
`src/annotations/selection.ts` (text layer span k = k-th text item, so DOM
points map exactly to offsets in `buildPageText`'s normalised text).
Drags over a page's blanks go through `src/pdf/textSelection.ts`: each
layer ends with an empty `.endOfContent` element that covers the blanks
while the mouse is down and is moved beside the line the pointer is at (or
the selection's end), so the browser doesn't pick text by DOM order.
Popovers and the selection toolbar render through the viewer's per-page
`overlay`, so they scroll with the page.
pdf.js 6: `render({ canvas, viewport })`, documents are freed with
`pdf.loadingTask.destroy()`.
Zoom by wheel and pinch: a trackpad pinch arrives as Ctrl+wheel with small
deltas (`isPinchWheel`); while it lasts the viewer scales `.viewer-zoom` with
a CSS transform around the pointer, and 150 ms after the last event asks for
the zoom (`onZoomTo`); the relayout keeps the point under the pointer and
drops the transform. A mouse notch zooms one step (`onZoomStep`). The window
has `zoomHotkeysEnabled` on, because wry ties pinches to it and WebView2
otherwise never passes them to the page; `platform/pageZoom.ts` cancels the
webview's own zoom (Ctrl+wheel anywhere, its zoom keys), and `touch-action`
stops a touchscreen pinch zooming the interface.

**Focus mode.** `src/focus/lines.ts` orders a page's lines (columns from the
gutter, full-width elements and side-by-side author blocks in place, stacked
formulas as one line), checked against the fixtures in `test/fixtures/` by
`test/readingOrder.test.ts`. `steps.ts` (pure, `test/steps.test.ts`) turns
them into steps: 1-3 lines within a block (a change of type size or extra
space starts one), or sentences (characters placed within text items, our
own splitter: abbreviations, initials, headings without a full stop);
figures and tables are the empty band beside their caption; lone page
numbers are skipped. `useFocusSteps` reads pages from where the reader is,
then the rest, and the steps grow as they come in (lines cached per page and
column setting); the current step is found again by place (`stepAtPlace`),
not number; a step chosen from the eye line (`stepAt`, which never leaves
the page unless it has no steps) is shown by its part on that page
(`firstRectOn`), and F starts on the toolbar's current page.
`focus/useFocusMode.ts` is all of that for one viewer (on/off, the current
step, moving, scrolling to the eye line), used by App and by the Obsidian
plugin; `test/focusMode.test.ts` runs it with pages arriving late.
A step is made current with its `choose`, which remembers its place at
once: more pages' steps can arrive before it is shown, and must find it
again. The chosen number belongs to one list of steps, never to the next.
A step on a page not read yet (scrolled to, or a link's) is found by
reading again from that page (`goTo`, `useFocusSteps`' `restart`). A link
to a page without steps (a plate, a scanned page) leaves no step current
and the pages undimmed (`start.stay`); the arrows go on from the eye line
to the nearest step that way (`stepBeyond`).
`useFocusSteps` shows only steps from the current run (or a finished one):
turning focus mode off stops a run part-way, and its steps would start
elsewhere. Each text step has a `range` (start/end text item and offset on
its first page), so H/1–9/N with nothing selected turn it into a highlight
(`focus/markStep.ts`, called one at a time so a held key makes one highlight; a
figure step into an area capture). `focus/marking.ts` (pure,
`test/marking.test.ts`) finds the annotation already marking a step and
where F starts (`focusStart`). Keep `steps.ts` linear: a 667-page book builds in about 0.3 s. The viewer dims every page
except the step (`focus` prop, an SVG mask that clicks pass through) and
`scrollToEye` puts it at the eye line. Up/Down step only when the document
has focus; a plain-key shortcut whose command can't run keeps its usual
meaning (so the arrows scroll outside focus mode). Settings (`focus/settings.ts`): app state
`focus.settings`; per-paper column switch `focus.columns:<work id>`.

**Notes and math.** Notes are markdown edited in CodeMirror 6
(`src/notes/NoteEditor.tsx`) with formulas previewed in place
(`mathPreview.ts`, a state field because display math replaces line breaks)
and shown rendered elsewhere by `NoteView` (markdown-it, `notes/markdown.ts`).
Math is a node of each markdown parser (`notes/mathSyntax.ts` for
CodeMirror's, an inline rule in `notes/markdown.ts` for markdown-it), so each
parser decides what is code, a link or a quote; both ask `mathAt` in
`src/math/delimiters.ts` for Obsidian's `$`/`$$` rules, and
`test/notes.test.ts` checks they agree case by case. Never find math with a
separate scan of the raw text. PDF text selections are only those inside a
`.textLayer` (a note editor on a popover is inside the viewer too). MathJax 4 is used directly (`src/math/engine.ts`, lazily
loaded; `@mathjax/src/js/...` imports, CHTML output), set up like the user's
Obsidian (`settings.ts`): the built-in MathJax 3 look (TeX font, its default
and autoloaded packages, never `html`/`require`) unless latest-mathjax is
enabled, plus the preamble. `src-tauri/src/vault.rs` reads those settings
from the vault chosen with File › Choose Obsidian vault (read-only, files
must be inside the vault); `useVaultMath` re-reads them when the window
regains focus. Macros can't be undefined, so a settings change rebuilds the
MathJax document. TeX packages and font ranges are loaded with
`import.meta.glob` from `/node_modules`, which is why MathJax is excluded
from Vite's dependency pre-bundling (a second copy would register the
packages where the TeX input can't see them). `\` autocomplete
(`math/completions.ts`) lists the preamble's macros (`preamble.ts`) with tab
stops, then MathJax's own names.

**Wikilinks in notes.** `[[` in a note suggests the vault's notes
(`src/notes/wikilinks.ts`): `vault_index` (`vault_index.rs`, read only)
lists every `.md` outside hidden folders with its frontmatter aliases,
headings and block IDs, and the link targets no note matches (offered after
the notes as "not created yet"); notes are parsed again only when their
size or mtime changes (`IndexCache`). `useVaultIndex` reads it when the
vault is chosen and on window focus into a module-level context
(`setWikilinkContext`, which App also gives the vault name, Obsidian's
`newLinkFormat` from `app.json`, and the paper's export note as the
`from` of relative links). `[[note#` lists headings, `[[note#^` block IDs;
choosing one writes the link and its `]]`. Wikilinks are a node of both
note parsers (`wikilinkSyntax`, and a markdown-it rule in
`notes/markdown.ts`, checked against each other in `test/wikilinks.test.ts`),
so nothing is suggested inside code or formulas; `NoteView` renders them as
links that open the note in Obsidian (the heading isn't part of the URL).
In the annotations list (`inList`) they lose `href`, so they aren't Tab
stops inside the listbox's options and a click doesn't also select the
item; the keyboard uses Annotate › Open linked note (`noteWikilinks`; a
menu of them when there are several, via `ContextMenu`'s `onRun`).

**Vault and bibliography.** `src/vault/`: `useVault` reads the Citations
plugin settings (`vault_settings` in `vault.rs`) and the JabRef `.bib`
(`read_bibliography`, re-read on focus when its mtime changes). `bibtex.ts`
is our own BibTeX reader (LaTeX → Unicode, names, JabRef's escaped `file`
field); `bibliography.ts` matches a PDF to an entry (file field, then citekey
prefix of the file name) and builds the Citations plugin's template
variables; `test/bibliography.test.ts` checks both against the user's real
bib and notes when the vault exists. A work's citekey is set with
`link_citekey` (`library.rs`), which may move a new, unannotated file into
the work that already has that citekey (then the text check runs, as for a
new version). `templates.ts` interprets Handlebars' parsed AST (no
`Handlebars.compile`: the CSP has no `unsafe-eval`); a multi-line value
written after `> ` gets the prefix on every line. `tourmaline://open?doc=<work
id>&hl=<block id>&page=<n>` links (`links.ts`) arrive through
tauri-plugin-deep-link (forwarded by single-instance when running; a debug
build registers the scheme for the current user at startup) and are resolved
by `locate_work`. The only external URLs the app opens are `obsidian://`
(opener scope in capabilities).

**Annotations in the PDF file.** `src/annotations/importPdf.ts` turns the
PDF's own annotations (pdf.js `getAnnotations`) into Tourmaline annotations;
`/NM` comes from Rust (`pdf_annotations.rs`, lopdf) because pdf.js doesn't
expose it. `usePdfImport` runs it once per file per session after the
annotations load (`import_annotations` skips keys the work already has,
deleted too; `imported_keys` also returns `nm:<id>` for every annotation so
write-back's own output isn't imported back) and returns the pdf.js ids to
hide: `hidePdfAnnotations` sets `noView`/`noPrint` in the document's
annotation storage and pages render with `AnnotationMode.ENABLE_STORAGE`
(captures too). Write-back is `writeback.rs` (lopdf `IncrementalDocument`;
the output must start with the original bytes; a page's `/Annots` is
rewritten inline since pages may share one array; annotations already in
the file as given aren't rewritten, and a save with nothing new writes
nothing; parts on other pages are named `<name>#<page>`) behind
`save_annotations_to_pdf` (one at a time; files written via `write_synced`:
temp file, fsync, rename), which checks the file is still the open version,
backs it up (`prune_backups`: originals kept, backups of `writeback`
versions deleted after 30 days), writes beside it and renames; `record_writeback` adds the new
version with copied placements and their `pdf_obj_ref`. Never test it on
the vault: use copies in `.dev-data/`.

**Exporting to the vault.** `src/vault/export.ts` (pure, tested in
`test/export.test.ts`, including a read-only pass over the user's real
notes) renders the section and merges it into a note's text: replace an
existing `%% tourmaline:begin %%`…`end` section in place, else insert it
directly under the configured heading (outside frontmatter and code
fences), else append heading + section; keeps CRLF. `runExport.ts` does one
export: read the note (`read_note`, returns its SHA-256), ask before
replacing edits inside the section (hash of what was last written, in app
state `export.section:<work id>:<note path>`) or removing blocks any note links to
(`find_block_links`), copy area images (`export_image`), then `write_note`
with the SHA it read (refused if the note changed meanwhile); a section that
wouldn't read back intact is refused before writing. Apart from the
annotation store (Sharing with the plugin, below), the only
vault writes are these commands in `vault.rs` (only into the chosen vault;
outside it, only the export files the user picked, see phase 13 below): `.md` notes and
`tourmaline-hl-xxxxxx.png` images, at plain relative paths that stay inside
the vault and out of hidden folders. Export settings (destination, heading,
templates, note overrides, presets, per-category templates) are app state
`export.settings`. A preset (`ExportPreset`: filter + grouping) decides
which annotations `exportable(…, filter)` lets through and how
`groupAnnotations` groups them (by category id in category order, a
deleted category counting as none (`exportCategory`), or the last outline entry
before each annotation; subheadings one level below the export heading);
`renderSection` without a preset is the ungrouped, unfiltered section as
before. Every export asks first (`ExportDialog`: the filter and grouping
choices only, starting from the default preset, or the one whose
`export.preset.<id>` command was used; changes there are for that export
only). `ExportChoices` is that form, shared with `ExportPresetsEditor` in
the export settings dialog. Each export also saves an `ExportRecord` (app
state `export.blocks:<work id>:<note path>`: each written block's text by
block id, when the paper was last exported whole, and `seen`: the
`updated` of every annotation it had then, left out ones too, because one
made earlier in another program may arrive after the export, so times
alone don't tell what is new; records without it go by times); `useExportStatus`
reads it and compares it (`exportStatus`) with `renderAnnotation` of each
annotation for the sidebar's New/Changed marks and the toolbar's "N not
exported". Delete removes every selected annotation as one undo step. Export selected
(`ExportJob.only`, the sidebar's multi-selection: App's `chosen` holds
while its `active` is still the selected annotation) merges blocks with
`mergeBlocks`, finding them as Obsidian does (`sectionBlocks`: the
paragraph ending in `^id`, or the one above an id on its own line; a new
block goes among its own group's blocks, spaced like them). Before
writing, `runExport` asks `preview` (`ExportPreviewDialog`: added, updated,
removed with the notes linking to them) when blocks would leave the note,
when asked (Export › Preview export), and always for Export selected.
Export › Export all papers with changes (`src/vault/exportAll.ts`):
`annotated_works` lists papers with annotations, linked ones first (each with
the latest existing file their annotations are placed on, never a new
version not yet re-anchored), `changesSince` compares annotation times with
each record (`exportedAt` is when the annotations were read; `writtenAt`
covers blocks Export selected wrote later) and its `basis` (page and
category look per block) and `templates`, and
`exportPapers` runs `runExport` for each with the page labels and outline
from `read_pdf` (bytes only, nothing recorded, refused if the file is no
longer that version), going on past failures.
Export › Export to a file… (phase 13): any paper, linked or not, can export
to a `.md` the user picks in a Save dialog (`choose_export_file`, Rust):
the path is kept in app state `export.file:<work id>`, which only that
command sets (the frontend's `set_state` refuses the key) and which
`read_export_file` / `write_export_file` / `export_image_beside` look up
by work id, so the page never names a path to write. `ExportPlace`
(`export.ts`): `exportPlace` gives the chosen file (`chosenPlace`: a vault
note when inside the chosen vault, else `kind: "file"`) or the literature
note; `runExport` reads and writes through it (`noteAt`). In a chosen file
the section stands alone (`settingsFor`: destination "note"), a new one
starting "# title" (`exportTitle`: entry, else `pdfTitle`, else file
name); outside the vault area images go beside it as `![](name)`
(`SectionInput.plainImages`, which the status must use too) and no vault
is searched for links. Records are keyed by the place's path.
Several papers may share one chosen file: there each paper's markers
carry its work id (`%% tourmaline:begin <work id> %%`, `findRegion(text,
id)`, `paperRegion`/`SectionOf`; a plain section the paper wrote there
before is adopted). A file in a hidden vault folder counts as outside it.
`useExportFile` holds the open paper's chosen file (undefined while read;
a choice for another paper isn't shown on the open one). Export all needs
neither vault nor bibliography; `papersToExport` keeps unlinked papers
with a chosen file, and a citekey without an entry still names its note. `highlightTemplateFor` picks a category's own
template (export and Copy as Markdown). Try it on
`.dev-data/test-vault` (a copy of the vault's settings and notes), never on
the real vault.

**Navigation.** `src/nav/references.ts` (pure, `test/references.test.ts`
against the fixtures' `references`) reads the bibliography (lines after
the last "References"-like heading, split by label, hanging indent or
spacing) and finds citations in a page's text with its capitals restored
(`casedText`), keeping author-year ones only if they match an entry;
`targetIn` finds figure/table captions (with the band of `captionRegion`),
equation numbers (the rightmost "(n)" item of a line), sections and
theorems. `useReferences` turns a page's PDF links and text citations into
`Spot`s (viewer `spotsFor`; the viewer draws them as focusable links) and a
spot into a `Destination` (page, y, region to preview); the bibliography
search covers the last third of the document (≤80 pages) and bare "(n)"
equations only papers ≤150 pages, so books don't stall. `useLinkPreview`
times the hover preview (`ReferencePreview`, drawn with pdf.js into a
canvas, placed in the pane and kept in the window). Back/Forward is a per-tab
stack of `Anchor`s, pushed by `rememberPlace()` before every jump. Split
view (`SplitPane`) is a second `PdfViewer`; zoom commands act on the pane
holding focus.

**Phase 9 pieces.**
- *User shortcuts*: `registry.setOverrides` applies the user's shortcuts
  (app state `shortcuts`, `{id: shortcut | null}`) over the defaults; a
  default another command took is dropped. The rules for what may be
  chosen are `checkShortcut`/`assignShortcut` in `commands/keymap.ts`
  (tested). While the editor records a key, `registry.setRecording(true)`
  rebuilds the native menu without accelerators (Windows gives an
  accelerator's key to the menu, never to the page). Components show a
  command's current shortcut with `useShortcut`/`useShortcutHint`
  (`RegistryContext`), never hard-coded key names.
- *Context menus*: `commands/contextMenus.ts` lists command ids per menu
  (selection, annotation, page, tab); `ContextMenu.tsx` is the ARIA menu. A
  right-click on a page first selects the highlight under it (PageView
  `onContextMenu`). A tab's menu is about that tab, not necessarily the
  active one: App sets `tabMenuTarget` while it lists the entries and while
  a chosen one runs, so the registry's context (`tabsLeft`, `tabsRight`,
  `tabHasPath`) and the tab commands (`commandTab()`) see that tab.
  `closeTabs` closes several at once; closed tabs with a path go on a
  session-only stack for Reopen closed tab, which puts them back where
  they were (`showDocument(opened, at)`). The webview's own menu is suppressed except in text
  fields and over selected text outside the document.
- *Appearance*: `app/appearance.ts` sets `data-theme`/`data-pages` on
  `<html>` (themes are CSS token blocks in `app.css`); the interface size is
  the webview's zoom (`setUiScale`), which changes `devicePixelRatio`, so
  the viewer redraws pages when it changes (`usePixelRatio`).
- *Keyboard selection*: viewer `selectText(page, start, end)` turns offsets
  in a page's normalised text into a DOM selection; the viewer's own
  keydown moves its end with `Selection.modify`.
- *Dialogs*: `ui/focusTrap.ts` keeps Tab inside the topmost
  `aria-modal` dialog for all of them; each dialog closes on Escape from
  anywhere inside it and puts focus back where it was. Dialog headers are
  `div`s (a `header` would be a second banner landmark).
- *Launch and updates*: `launch.rs` takes PDF paths from the command line
  and from a second launch, queued in `LaunchFiles` until the window takes
  them (`take_launch_files`; the `open-files` event says more have come).
  The installer's "Open with" registration is `src-tauri/windows/hooks.nsh`.
  Updates: tauri-plugin-updater (`checkForUpdate` in platform,
  `app/useUpdates.ts`); `saveEverything` runs before installing.
  `npm run tauri build` needs `TAURI_SIGNING_PRIVATE_KEY` (contents of
  `~/.tauri/tourmaline.key`) and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""`
  because `createUpdaterArtifacts` is on.
- An accessibility check: `axe-core` (dev dependency) can be loaded into
  the running UI from `/node_modules/axe-core/axe.min.js` and run with
  `axe.run(document)`.

**Obsidian plugin (phase 14, `obsidian/`).** A second host for the same
frontend code, built by `obsidian/vite.config.ts` (`npm run build:obsidian`;
`TOURMALINE_PLUGIN_DIR=<vault>/.obsidian/plugins/tourmaline` writes it
there, `-- --mode development` unminified with a source map) into one
CommonJS `main.js` with React, pdf.js and pdf.js's worker (a `?raw` string run
from a blob URL, `obsidian/src/pdfjs.ts`), plus `styles.css` and
`manifest.json`. Only what Obsidian provides to plugins is external
(`PROVIDED` in the config: `obsidian`, `electron`, the `@codemirror` and
`@lezer` packages its editor shares); `@codemirror/lang-markdown` and
`@lezer/markdown` are bundled. `swapModules` in the config puts the
plugin's own version of a shared module in its place, by resolved path in
Vite's form (another spelling would make a second copy, with its own
state): `NoteView`, `NoteEditor` and `src/math/engine.ts`. CMaps, standard fonts and ICC profiles are
Obsidian's own (`app://obsidian.md/lib/pdfjs/`); the wasm decoders (JBIG2,
OpenJPEG, qcms) must match the worker, so pdf.js 6's are inlined as data
URLs and served by the loader's `BinaryDataFactory` (`configurePdfJs` in
`src/pdf/loader.ts` with `files`; the desktop app configures its own in
`main.tsx`). CSS: the
desktop stylesheets are imported too, and `obsidian/scopeCss.ts` (a PostCSS
plugin) prefixes every rule from `src/styles/` with `.tourmaline` and drops
`:root`/`html`/`body` rules; `obsidian/src/styles.css` maps Tourmaline's
tokens to Obsidian's theme variables. `takeover.ts` is the only user of
Obsidian's unofficial `viewRegistry`/`embedRegistry`: it gives `.pdf` files
to `TourmalineView` (`view.ts`, a `FileView`) and PDF embeds to
`TourmalineEmbed` (`embed.ts`), and gives them back (setting "Open PDFs in
Tourmaline"; open tabs and reading-view embeds switch at once). Both render
`Reader.tsx` (PdfViewer plus a toolbar in the full view, a page count and
an Open button in an embed; an embed never takes focus, `autoFocus`).
Subpaths `#page=`/`#height=`/`#hl=` (`subpath.ts`) come as the embed's subpath or the
view's ephemeral state. Actions are one table, `commands.ts`: each
becomes an Obsidian command (palette, the user's hotkeys) and the view's
own `Scope` takes their `keys` (Ctrl+=/-/0 zoom the PDF, not Obsidian);
toolbar buttons call the same `ReaderHandle` methods. Two kinds of default
keys: `scopeKeys` go in the PDF tab's Scope (they beat Obsidian's
hotkeys, which it reads on the window in the capture phase), `keys`
(H, N, A, Delete, Mod+Z...) and 1-9 are handled by the reader itself
while focus is in it and not in one of its text fields (an embed sits
inside the note editor's contenteditable, which doesn't count). A text field that needs a key Obsidian has a hotkey for
pushes a Scope while focused (the plugin's `NoteEditor`, Mod+Enter).
Reading places are in the plugin's data (`places.ts`, by path, written
at most every 10 s, when a PDF closes and at once on a rename).
Annotations (14b): `src/store/vaultLibrary.ts` is the platform's library
backend (`setLibraryBackend`; `LibraryBackend` in
`src/platform/memoryLibrary.ts`, which the browser stand-in implements
too), kept in `.tourmaline/` through Obsidian's adapter (`obsidian/src/store/fs.ts`,
which reaches hidden folders): `works/<work id>.json` (format and
merge in `src/store/workData.ts`, pure and tested), `categories.json`,
`attachments/<id>.png`. `identify` (by SHA-256, read before pdf.js takes
the bytes and cached per path, size and mtime in main.ts; else a path a
file of the work had, `unconfirmed` until `checkText` compares the start of
its text with the work's other files, `version.ts`, before the Reader
shows annotations) gives each view its work; a paper not stored yet is looked up again on
focus and before its first annotation (`join`: the desktop may have stored
it under another version's id), and a `joined` change takes its open views
to the stored one; a new work's id is
`workIdFor(SHA-256)` and it gets a file only with its first annotation.
A damaged file is renamed `.damaged-<time>` with a notice; `save` reads
back what it wrote and merges again if another writer came in between. Every change
re-reads the file if its mtime changed, merges (newer `modified` wins,
deletions are tombstones), writes, and tells subscribers
(`onLibraryChange`): every `useAnnotations` of that work reloads, so a
tab and embeds of one paper agree at once, and they share one undo
history (`AnnotationHistory`). `useAnnotator.tsx` is App's annotation
wiring for one reader (marks, selection toolbar, popover, area capture,
categories dialog in a portal); the sidebar (`AnnotationsPanel`) is in
the tab only. Notes (14c): `obsidian/src/notes/NoteView.tsx` renders with
Obsidian's `MarkdownRenderer` (internal links open with `openLinkText`);
`obsidian/src/notes/NoteEditor.tsx` wraps the shared CodeMirror editor,
giving `[[` the vault from Obsidian's metadata cache (`vaultIndex.ts`,
rebuilt on focus; names not created yet by the desktop's rules,
`unresolved.ts`) and pushing a Scope (`noteKeys.ts`) that takes Mod+Enter:
in an embed it passes only app keys on (palette, tabs, zoom), since
Obsidian's editor commands act on the note around it whatever has focus;
in a tab it passes the rest to the tab's Scope (`TabScopeContext`). The
plugin's
`math/engine.ts` draws formulas with Obsidian's `renderMath` (so the
vault's math plugins, e.g. obsidian-latex's preamble, apply) and lists TeX
names from Obsidian's MathJax for `\` completion, with the preamble text
read as the desktop app does (`math/vaultPreamble.ts`, at start and on
window focus). Obsidian's CSS hides completion details (overridden in
`styles.css`), and its panes contain fixed tooltips, so the shared editor
gives CodeMirror the visible box as `tooltipSpace`. PdfViewer does
nothing while it has no size (an inactive tab, or a Live Preview embed,
which Obsidian builds hidden): its viewport keeps the last real size, and
it restores, relayouts and reports only once shown. Pop-out windows: the
viewer uses its element's own window and document (`windowOf`), never the
globals; a PDF drawn in another document gets `disableFontFace` (loadPdf's
`ownerDocument`) and the "print" render intent (no animation frames of a
covered main window); `instanceof Element` fails across windows. A tab
moved to another window loads its file again (`onWindowMigrated`, view.ts).
Highlight links (14f, `obsidian/src/highlights/`): `#hl=` names a
highlight by block id (`ref.ts`; the full id is understood too).
`parseSubpath` reads it, and main.ts's embed creator gives such an embed to
`HighlightEmbed` (not a `Reader`): `passage.ts` reads the annotation and
finds its parts (`crop.ts`, pure: whole lines, one crop per column and
page), opening the PDF only when its place isn't known, through `Papers`
(PDFs shared by all embeds, closed after a while); `PassageView.tsx` draws
them (`drawRegion` in `src/annotations/capture.ts`) with the marks over
them, lazily, and is one `role="link"`. In Obsidian's Export to PDF (the
embed is in a `.print` element) `HighlightEmbed.loadFile` returns a promise,
which Obsidian waits for: drawn at once, at most `PRINT_WAIT_MS`. Highlights
not placed on this version yet are placed by `placeOnFile`
(`useAnnotations.ts`), whose calls for one file take turns and share what
they place: every save makes all views of the paper list again, so never
place and save from a view on its own. `savePlacements` writes nothing that
is already so. Links to a tab go through
`ReaderHandle.goTo`, which waits for the pages and the annotations (or until
it is known that there won't be any).
`HighlightLinks` (`links.ts`) writes links (`linkText.ts` mends what
`generateMarkdownLink` doesn't escape), opens PDFs and notes, and keeps the
`LinkIndex` of which notes link to which highlights (from `metadataCache`,
one note at a time; canvases, which it doesn't have, through
`canvasLinks.ts`, read after the notes: `allLinking` waits for them); the sidebar shows them through `AnnotationsPanel`'s
`itemFooter`, for the mouse only since it is in a listbox option (the
command Open a note linking to this highlight is the keyboard's).
Find and focus mode (14g) are in the tab only, never in an embed (whose
commands are `tabOnly`): the note around it keeps Ctrl+F, F and the
arrows. `useFind.ts` is `useDocumentSearch` with the shared `FindBar`
(Ctrl+F, F3, Shift+F3, Alt+Enter are `scopeKeys`; a scope key whose
command can't run goes on to Obsidian). `useFocus.ts` is `useFocusMode`
with the shared `FocusBar`; its arrows are `inDocument` keys, taken only
while focus is on the pages. Settings: `FocusPreferences`
(`focusSettings.ts`, the plugin's data; the column switch by work id). A
link followed in focus mode makes the step there the current one
(`goTo`). The reader's keys need focus inside it: when the element with
focus over the pages is removed (a popover, the focus bar), `Reader` gives
it to the document. Shared components get their key hints from `SHORTCUTS`
(`commands.ts`) through `RegistryContext`.
Releases (14h): desktop tags `v*` are this repository's only tags and
releases. The plugin's are in `amcleani/tourmaline-obsidian`, because BRAT
takes a repository's highest version whatever it is; never tag or release the
plugin here. To release it: raise `version` in `obsidian/manifest.json`, push
main, then `gh workflow run release.yml -R amcleani/tourmaline-obsidian -f
version=x.y.z` (tag = version, no `v`; `-f ref=` for another commit), and
publish the draft. That workflow's source is `obsidian/release-repo/`: change
it here and copy it there. `obsidian/release.ts` has the checks and the
licence comment a production build ends with.
Test in `.dev-data/test-vault` (opened as its own vault in Obsidian, the
plugin built into its `.obsidian/plugins/tourmaline/`), never in the
Academia vault; Obsidian's DevTools console refuses pasted code, so debug
with temporary output in the plugin itself.

**Sharing with the plugin (phase 14d, `src/store/`).** For papers with a file
in the chosen vault, the desktop library (SQLite) and the plugin's store
(`.tourmaline/`) are kept the same. `DesktopSync` (`desktopSync.ts`) does one
exchange at a time: `sync_export` (`sync.rs`: the paper in the store's shape,
deleted annotations too), merge through the same `VaultLibrary` the plugin
uses (here over Rust commands, `vaultStoreFs`), then `sync_apply` writes only
what the library lacks (`patchFor` in `syncPlan.ts`). Each patch carries the
`modified`/`placedAt` it was read at, and what changed since is left and
tried again. `useVaultSync` runs it for open papers on window focus (again
1.5 s later, as the other app may still be writing) and on blur;
`useAnnotations` awaits `syncOpening` before imports and re-anchoring; every
platform function that changes annotations calls `touched` (a new one must
too), written after 150 ms. Changes coming in reach the views through
`onLibraryChange`, as in the plugin, so undo history stays; an undo step of
an edit holds only the fields it changed, reads the annotation from the
library first, and leaves a field another program changed since.
An area's picture is copied before the file that names it is written; a
picture that can't be copied is reported and doesn't hold up the rest.
Rules to keep: papers match by SHA-256, else same path and similar text
(`VaultLibrary.matching`), never by id (the two apps' work ids differ);
anything that changes an annotation in SQL sets `modified = MAX(now,
modified + 1)`, while `updated` stays "the user edited it"; merges must give
the same result in either order, and compare with `sameWork` (canonical
JSON; serde_json's `float_roundtrip` keeps rectangles exact), or two
programs rewrite each other's file for ever. A placement's `pdfRef` is kept
whichever copy has it, but only between copies with the same `sourceNm`: a
duplicate import loses both, so that saving into the PDF doesn't remove the
kept one's object (`writeback_removals` checks that too). Files only the plugin saw are
`files` rows with origin `external`; a category not known yet is a row with
an empty name, which `list_categories` leaves out. `vault_store.rs` is the
only code touching `.tourmaline/`: files are named by kind and UUID, links
and junctions are refused, and what is read is validated (`parseWork`,
`isUsable`, `sync.rs`). Damaged files are set aside after a second look; ones
from a newer format throw `NewerFormatError` and are never written.
Tests: `test/desktopSync.test.ts` (a desktop and a plugin on one in-memory
vault), `sync.rs`, `vault_store.rs`.

**Exporting from both apps (phase 14e).** `runExport` is the same code in
the plugin; only what is under it differs. Notes: `setNoteBackend`
(platform) gives it `obsidian/src/export/noteBackend.ts`, which follows the
rules of `vault.rs` through Obsidian's API (plain paths, bytes as they are,
`vault.process` writing only over what was read, open editors saved first;
links to blocks from the metadata cache). Records: `src/vault/exportRecords.ts`
keeps the section's hash and `ExportRecord` in app state (desktop only: the
plugin must never use `getState`/`setState`, whose localStorage all vaults
share) and, for vault notes, in `.tourmaline/exports/<work id>.json`
(`setSharedExports`, `ExportStore` in `src/store/exportStore.ts`, formats and
merges in `exportData.ts`). The desktop maps its work id to the store's with
`DesktopSync.storedAs`; never match by id. `lastExports` returns both apps'
records: a section is ours if its hash is in either. Rendered text must come
out the same in both apps: `SectionInput.linkId` keeps the paper id a
section's links already have, and text is compared with `sameText`.
`sectionOf` decides which section of a note is the paper's: one app's
literature note can be the other's chosen file, so a section holding the
paper's highlights keeps its markers, plain or with an id. A new template variable must not
depend on the app. `useExportSettings` (desktop) and `Exporting` (plugin:
settings, Citations settings, `.bib`, chosen notes; one for all tabs) share
the settings; `ownSettings` is null until the user changes them, so defaults
are never shared. The desktop keeps each vault's apart (app state
`export.settings:<vault>`; `export.settings` is the last saved here, which
starts a vault that has none). Settings that couldn't be read are null in
`Exporting` and a `problem` in `useExportSettings`: nothing is exported with,
or saved over them from, the defaults. A record or settings the desktop
can't share is reported, not a failed export. An export reads all it needs
of the PDF first (`whileOpen`, `outlineForGroups` in `src/pdf/outline.ts`:
pdf.js never answers for a closed document), then goes on without the tab;
a question nobody can answer any more is a no. `useExporter.tsx` is App's export wiring for a PDF tab; the
questions are `ui/ExportQuestionDialog.tsx`, the notices
`vault/exportMessages.ts`, for both apps. A dialog in the plugin goes in
`Layer.tsx` (the right window's document, keys kept from Obsidian's hotkeys
and from the reader's own). Export all calls `syncStored` first: a closed
paper may have been annotated in Obsidian. Tests: `test/exportSharing.test.ts`
(both apps on one vault), `exportStore.test.ts`, `obsidianExport.test.tsx`,
`obsidianExporter.test.tsx`, `obsidianAnnotator.test.tsx`; tests get `test/stubs/obsidian.ts` for `obsidian`.

**Ask (phase 15).** Questions about the open paper, answered by the Claude
Code installed and signed in on this computer (desktop app only; off until
turned on). `src-tauri/src/assistant.rs` is the only code that starts it and
makes the whole command line: `claude -p` with JSON lines both ways, none of the
user's own Claude Code setup (`--safe-mode --restricted`), no saved session;
model and effort come from fixed lists. It never touches credentials;
`status()` only asks `claude auth status`. Never widen what it may do from
the page. One process per paper (`Chats`), ended when the app quits.
`src/ask/`: `protocol.ts` reads its lines (unknown kinds are ignored);
`context.ts` is the instructions and what is sent; `passage.ts` what a
question is about (a selection, or focus mode's step); `picture.ts` page
pictures; `answer.ts` page links and quotations (Claude writes a page's place
in the file; the reader is shown, and copies and saves, the printed number); `asker.ts` the chats, by work
id, and the processes: the chat is ours (kept in app state
`ask.chat:<work id>`, `chatStore.ts`), a process is disposable (idle, more than
two, another model, vault or version of the file, a stop that isn't
answered), and the next question starts one with the paper and the chat so
far. Starting and ending one paper's process take turns (`inTurn`). What a
process has been sent (`sent`, `pictured`) is noted only once it was sent.
The app itself re-renders only when a chat's state changes (`useAsk`); the
panel follows the text.
- *How much of the paper* (`Extent`): whole, up to `PAPER_BUDGET`; a longer one
  as page files in `<data>/ask/<sha256>-columns/` (`ask_book.rs`), its working
  folder, with the contents and the pages near the reader in the message; a
  scan as pictures. Each question brings the picture of its page, once.
- *The vault* (`ask_vault.rs`): read without asking, by the vault's CLAUDE.md and
  the deny (and ask) rules of its `.claude/settings.json`; hidden folders are
  closed. Rules must be spelled `//c/Users/...` (`//C:/...` is silently
  ignored) and made for the real path too. Never pass `--allowedTools`: it
  answers yes to odd spellings of a path (`SECRET~1.MD`, `x.md::$DATA`), which
  deny rules don't catch and which otherwise come as requests we refuse. If
  the rules can't be read, there is no vault.
- *Changes to notes* come as `can_use_tool` requests: `change()` checks each
  (notes only, Tourmaline's sections and the properties kept, except `AI:
  true/false`) and shows the reader the result; `permit` gives the tool our
  own input, which can only do what was shown. `sections()` must agree with
  `findRegion` in `src/vault/export.ts`.
- In a browser a stand-in answers (`src/platform/ask.ts`; a question with "write"
  in it asks to change a note). Tests: `test/ask.test.ts`,
  `test/AskPanel.test.tsx`; after an update of Claude Code, and after touching
  the command line, with the real one (uses the plan):
  `cargo test real_claude_code -- --ignored`.
- To try it in the dev app while the installed one is open, give it another
  identifier (`npx tauri dev --config '{"identifier":"com.tourmaline.devtest"}'`),
  or single-instance hands the launch to the installed app.

**Side panels.** The right one has tabs (`RightPanel` in `app/session.ts`,
`PanelTabs`). Widths: `app/panels.ts` (app state `panels`) and `PanelResizer`,
a window splitter for mouse and keys. The CSS for them is under `.workspace >`,
because the plugin uses the same `.sidebar` and `.document-area` classes.

**Security.** CSP is set in `src-tauri/tauri.conf.json` (includes
`'wasm-unsafe-eval'` for pdf.js decoders); window permissions are in
`src-tauri/capabilities/default.json` — add a permission there when using a new
Tauri API from the frontend.

## Rules for the Obsidian integration (phase 4+)

- Only rewrite the managed region between `%% tourmaline:begin %%` and
  `%% tourmaline:end %%` in a note; never rewrite frontmatter of an existing note.
- PDFs are not modified unless the user enables write-back; then append an
  incremental update and back up first.
- Never write the JabRef-managed `database.bib`.
- Templates use Handlebars with the Obsidian Citations plugin's field names.

## The user's vault (for testing against real data)

`C:\Users\amcle\Documents\Academia`: PDFs in `Library/` (named by JabRef
citekey, e.g. `Goodman2023GG - Grounding Generalizations.pdf`; some `.djvu`,
`.epub`, `.pdf.part` junk), literature notes `Obsidian/Library/@{{citekey}}.md`,
bibliography `Library/database.bib`, MathJax macros in `preamble.sty`, plugin
settings under `.obsidian/plugins/` (obsidian-citation-plugin, latest-mathjax,
obsidian-latex-suite). `BaconDorrC.pdf` contains existing Okular highlights.
Treat the vault as read-only unless the user asks otherwise.
