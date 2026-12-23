# Tourmaline — plan

A desktop PDF reader for academic research, built around an Obsidian vault.
Sioyek-level reading power with a UI where every feature is reachable both by
mouse (menus, toolbar, right-click) and by keyboard (shortcuts, command palette).

## Stack

| Layer | Choice |
|---|---|
| Shell | Tauri 2 (Rust): file access, SQLite, `tourmaline://` deep links |
| UI | React + TypeScript + Vite |
| PDF reading | `pdfjs-dist` (pages, text layer, links, outline) |
| PDF writing | `pdf-lib` (standard annotations, appended to the end of the file) |
| Notes editor | CodeMirror 6 with live MathJax 3 preview |
| Templates | Handlebars (same syntax as the Obsidian Citations plugin) |
| Storage | SQLite (`rusqlite`); works (papers) with one file row per SHA-256 version |

## Principles

- **One command list.** Every action is a `Command` (id, title, shortcut, menu
  placement, `when` condition). The native menu bar, toolbar, command palette
  (Ctrl+K), context menus, shortcut editor and Help › Keyboard shortcuts are all
  generated from it.
- **Never overwrite the user's writing.** Tourmaline only rewrites the section of
  a note between `%% tourmaline:begin %%` and `%% tourmaline:end %%`, and never
  rewrites frontmatter of an existing note.
- **PDFs are untouched by default.** Writing annotations into PDFs is an opt-in
  setting (appended to the end of the file, backup first).

## The user's setup (Academia vault)

- Vault: `C:\Users\amcle\Documents\Academia`. PDFs in `Library/`.
- Literature notes: `Obsidian/Library/@{{citekey}}.md` (Citations plugin
  settings; template has `Title`, `Author: "[[{{authorString}}]]"`, `Year`, `Tags`).
- Bibliography: `Library/database.bib`, managed by JabRef. Citekeys like
  `Goodman2023GG`; the PDF is recorded in each entry's `file` field.
- Math: `preamble.sty` at the vault root defines custom macros (loaded by the
  obsidian-latex plugin); latest-mathjax plugin with the `newcm` font; LaTeX
  Suite snippets.
- PDF++ is being retired — no compatibility needed. (Its links name Okular
  annotations by /NM, which Tourmaline keeps when importing.) Existing
  `[[x.pdf#page=N&annotation=ID]]` links work in Obsidian's core viewer.

## Obsidian integration

- **Note title and folder** default to the Citations plugin settings (read from
  the vault), with a switch to override.
- **Three editable Handlebars templates**: new note (defaults to the Citations
  template), one highlight, and the highlights section. Fields match the
  Citations plugin (`{{citekey}}`, `{{title}}`, `{{authorString}}`, `{{year}}`,
  `{{DOI}}`, …) plus Tourmaline's (`{{quote}}`, `{{note}}`, `{{page}}`,
  `{{category.callout}}`, `{{blockId}}`, `{{readerLink}}`, `{{pdfLink}}`, `{{image}}`).
- **Where highlights go** (choice): under a heading in the literature note, in a
  separate `@{{citekey}} highlights` note, or copy one at a time. **Default
  (decided before 4c): under a `# Annotations` heading in the literature note**;
  the managed `%% tourmaline:begin %%`…`%% tourmaline:end %%` region sits
  under that heading.
- **Links**: `{{readerLink}}` (`tourmaline://open?doc=…&hl=…`, default) reopens
  Tourmaline at the highlight. `{{pdfLink}}` (`[[x.pdf#page=5&annotation=412R]]`)
  opens Obsidian's own viewer; needs PDF write-back turned on.
- **Block IDs** per highlight (`^hl-k3x9q2`) that never change.
- Templates are parsed by Handlebars and run by Tourmaline's own interpreter
  (the app's CSP forbids the `new Function` Handlebars' compiler uses):
  everything the Citations plugin's templates use works; partials don't.
- Notes follow the vault's "Strict line breaks" setting.
- Phase 4a ships the highlight template and **Copy as Markdown** / **Copy link
  to annotation**; the template editor and writing notes are 4c.
- Multi-line notes and `$$` blocks in callouts get a `>` on every line.
- Optional CSS snippet in `.obsidian/snippets/` to colour category callouts (off by default).

## Citekeys (JabRef)

Match PDF → entry by the `.bib` `file` field, then by filename prefix, then a
searchable picker (remembered; File › Link to bibliography entry, or the
citekey button in the toolbar). A new file matched to an entry another paper
already has joins that paper as a new version (decision 1) if it has no
annotations of its own; if the user then says it's a different paper, it is
not matched to that entry again. Works with their own annotations are never
merged. Never write `database.bib` directly; for new
papers, fetch metadata from DOI/arXiv and send to JabRef (`--importToOpen`) or
copy BibTeX. Watch the `.bib` for changes.

## Features

**Reading**: tabs (a right-click menu: close, close others / to the left /
to the right / all, reopen closed tab, move, copy path, show in folder),
reading-position memory, split view, outline sidebar (from
the PDF or inferred from headings), citation popups and figure/equation previews
(PDF links first, text-pattern fallback), back/forward.

**Smart navigation (6)**: links in the PDF are clickable (web and mail
links open in the browser). Hovering or focusing (Tab) a link or citation
shows where it leads, drawn from the page: the bibliography entry, the
figure with its caption, the equation, theorem or section. Without links,
citations are found in the text: numeric ([12], [2, 5–7], [BD24]),
author-year matched against the bibliography read after its heading
(Lewis (1986), Bacon and Dorr 2024, Bacon 2018a, p. 3; 2018b; "—" for the
same authors), Figure/Table/Eq./Section/Theorem/Lemma… N, and a bare (2)
when the paper numbers such an equation. Back/Forward (Alt+Left/Right,
toolbar, mouse buttons) after any jump. Split view (Ctrl+Shift+S): a second
pane on the same paper or another tab; Ctrl+click opens a link there; F6
switches panes.

**Focus mode** (View › Focus mode, F; toolbar): 1–3 lines or one sentence
(S changes it); lines grouped from pdf.js text items; two-column ordering
from the gap between columns, with full-width elements and side-by-side
author blocks in place; per-paper switch to disable column detection;
everything but the step dimmed, the step kept at a fixed eye line (near the
top, upper third or middle); formulas and figures (the band beside a
caption) count as one step; page numbers skipped. Up/Down step, a click
picks a step, scrolling away and pressing Down carries on from the eye line;
a floating bar has every control; the step is read out to screen readers.
F always starts on the current page (the one the toolbar shows): at the
line under the eye line when that is on the page, else its top (or its
last step when the eye line is already past it).

**Highlighting in focus mode (12)**, decided 2026-10-20: with nothing
selected, H highlights the current step (its lines or sentence), a category
key (1–9) highlights it in that category, and N highlights it and opens its
note; a figure step becomes an area capture. Selected text, then a selected
annotation, come first, as everywhere; moving the step (or entering focus
mode) drops the annotation selection so the keys act on the step. A step
already highlighted isn't highlighted twice: a category key recolours it, N
opens its note. A sentence across two pages is one highlight on both.

**Export to a file of your choice (13)**, decided 2026-12-09: Export › Export
to a file… opens a Save dialog (any folder, a new or existing `.md`) for the
open paper, linked to a bibliography entry or not, and exports there. The
file is remembered for that paper: from then on every export of it (Export,
Export selected, Preview, the sidebar's New/Changed marks, Export all papers
with changes) goes there instead of its literature note, until Export ›
Export to the literature note again forgets it. Only files picked in that
dialog are written (the path is kept by the Rust side, never taken from the
page). Inside the vault the file is a vault note as any other (Obsidian
image embeds, the attachment folder, links to its blocks checked); outside
it, area images go next to the file as plain Markdown image links and no
other notes are searched for links. The same managed section as in a
literature note: a new file starts with "# <title>" (the entry's title, else
the PDF's own title, else its file name), then the section; in an existing
file the section is replaced in place, or added at the end. Several papers
may share one file: each has its own section there, marked with its id.

**Importing (4b)**: annotations other programs saved in a PDF become
Tourmaline's on first open: text markup → highlights with their quote,
sticky notes/free text → notes, squares/circles → areas; replies join their
parent's note; colour → the category nearest in hue. Once per paper, keyed
by /NM (else position); deleting one keeps it deleted. pdf.js stops drawing
the originals. Ink isn't imported: pdf.js keeps drawing it.

**Write-back (4b)**: File › Save annotations into PDF (Ctrl+S), asked before
the first use, never automatic. Original bytes backed up to
`<data>/backups/pdf/<sha256>.pdf` (originals kept for good; backups of
versions Tourmaline wrote, i.e. earlier saves, deleted after 30 days); changes appended as an incremental update
(lopdf) and moved over the file. Imported annotations update their own
object; Tourmaline's are named by their id; deleted ones leave the page. The
result is a `writeback` version of the work with placements copied, each
remembering its object (`{{pdfLink}}` = `[[x.pdf#page=N&annotation=412R]]`).

**Export (4c)**: Export › Export annotations to Obsidian (Ctrl+Shift+X,
toolbar), never automatic. Renders every highlight, area and note of the
paper (reading order, orphans last) with the highlight template, joins them
with the section template, and puts the result between the markers: an
existing section is replaced in place; otherwise it goes directly under
`# Annotations` (added at the end of the note if missing). A missing
literature note is created from the Citations plugin's template. Asks before
replacing edits made inside the section (compared with what Tourmaline last
wrote there) and before removing highlights that any note links to
(`#^hl-…`); refuses a note changed meanwhile or with muddled markers. Area
images are copied to Obsidian's attachment folder as
`tourmaline-hl-xxxxxx.png` and embedded with `{{image}}`. Export › Export
settings edits where highlights go (heading, or a separate note), the
literature note overrides and both templates, with a live preview on the
open paper; Copy as Markdown uses the same highlight template.

**Annotations**: user-defined colour categories (name, colour, key 1–9, callout
type); area capture to PNG in the vault's attachment folder (`Obsidian/Attatchments`);
pen with pressure and eraser; filterable annotation sidebar; import existing PDF
annotations (e.g. Okular); optional write-back via pdf-lib.

**Notes editor**: CodeMirror + live MathJax preview using the vault's
`preamble.sty`; `\` command autocomplete. No LaTeX Suite snippets (the
user doesn't want them).

**Export improvements (11)**, decided 2026-10-07:
- *Filters*: by category (including "no category"), only annotations with a
  note, by kind (highlights, areas, notes), with or without those not found
  again in a new version of the PDF. The section is still replaced whole, so
  highlights a filter leaves out leave the note (asking first if any note
  links to them).
- *Asked every time* (decided 2026-10-09): Export (Ctrl+Shift+X) opens a
  small prompt with just the filter and grouping choices, starting from the
  default preset (Enter exports them as they are); changes there apply to
  that export only.
- *Presets*: named filters + grouping (templates stay shared), edited in
  Export settings; the prompt can start from any of them, and each has a
  command (Export › Export to Obsidian: <name>…) that opens the prompt
  starting from it.
- *Grouping*: none, by category (in category order), or by section of the
  paper (the last outline entry before each annotation; a paper without an
  outline isn't grouped). Groups get a subheading one level below the
  export heading.
- *A template per category*, used instead of the highlight template for
  that category's annotations (export and Copy as Markdown).
- *Status (11b)*: what each annotation looked like when last exported (per
  block), so the sidebar marks new and changed ones and the toolbar counts
  changes not yet exported (new, changed, deleted; a click exports).
  "New" means made since the paper was last exported whole and not in the
  note: annotations a filter left out then aren't marked. Papers exported
  before 11b show nothing until their next export.
- *Preview (11b)*: shown before writing only when highlights would leave the
  note (it replaces the old question about linked highlights, naming the
  notes that link to each); Export › Preview export (and the prompt's
  Preview button) shows it on demand.
- *Export selected (11b)*: multi-selection in the sidebar (Shift/Ctrl+click;
  Shift+arrows, Ctrl+arrows and Space, Ctrl+A); exporting it adds or
  updates only those in the section and leaves everything else there as it
  is. Its prompt is the preview. New blocks go next to their neighbours in
  the order of a whole export with the default preset's grouping (without a
  subheading if their group isn't in the note yet). A block is what
  Obsidian gives its `^id` to; edits to other blocks never ask, edits to a
  selected one do.
- *Export all (11c)*: every paper whose annotations changed since its last
  export, one after another, with the same questions as a single export.
  Export › Export all papers with changes… lists them (ticked, with what
  changed), and those exported before 11b kept records (unticked: changes
  unknown); the prompt's choices apply to all. "Changed" comes from the
  annotations' own times against the record, plus each block's page and
  category and the templates the record kept, so no PDF is read to find
  them; Export › Stop exporting all papers (or Stop exporting on any
  question it asks) ends the run after the current paper; exporting reads each PDF only for page labels and, when grouping
  by section, its outline (without recording it as opened). Papers never
  exported, or not in the bibliography, aren't listed.

**Wikilink autocomplete (10)**: typing `[[` in a note suggests the vault's
notes (fuzzy match on names and frontmatter `aliases`, the folder shown for
names used twice); choosing one inserts the link as the vault's "new link
format" setting (`.obsidian/app.json`: shortest path, relative or absolute)
would write it, with the closing `]]`. Read-only: a Rust command lists the
vault's `.md` files (skipping `.obsidian` and hidden folders) with their
aliases and headings, cached and re-read when the window regains focus.
Wikilinks are a syntax node of both note parsers (like math), so nothing is
suggested inside code or formulas; rendered notes show them as links that
open the note in Obsidian. Also suggested: names other notes link to that
don't exist yet (after the existing notes, marked as not created yet), and
after `[[note#` that note's headings, after `[[note#^` its block IDs.

Math matches the vault's Obsidian: its built-in MathJax 3 unless the
latest-mathjax plugin is enabled (then its font and packages), plus the
obsidian-latex preamble. Tourmaline uses MathJax 4 either way, with the
classic TeX font standing in for MathJax 3's; `\href` and `\require` are
left out.

## Data model

A **work** is a paper; a **file** is one exact version of it (SHA-256 of its
bytes). Annotations, the reading position and (later) the citekey belong to the
work, so they survive renames, moves and new versions of the PDF.

```
works        (id uuid, title, citekey, last_position, created)
files        (sha256, work_id, path, name, size, origin: opened|writeback|external,
              derived_from, first_opened, last_opened)
file_pages   (file_sha256, page, text_hash)          -- to tell whether a page changed
categories   (id, name, colour, callout, hotkey 1-9, sort_order, deleted_at)
annotations  (id uuidv7 = /NM on write-back, work_id, kind: highlight|area|note|ink,
              category_id, colour, note_md, quote, prefix, suffix, image_path,
              block_id UNIQUE, source: tourmaline|imported, source_nm,
              created, updated, deleted_at)
annotation_placements (annotation_id, file_sha256, page, geometry JSON in PDF
              user space, text_start, text_end, status: exact|moved|fuzzy|orphan,
              pdf_obj_ref)
```

No ON DELETE CASCADE anywhere; deletes are soft (`deleted_at`) so export can
remove the matching block from the note and undo can bring it back. The file
hash is computed in Rust from the bytes it hands to the viewer.

**Re-anchoring** when a new version is opened: page text hash unchanged → same
geometry (exact); otherwise find quote + prefix/suffix in the new text, nearest
the old page first (moved/fuzzy); otherwise orphan (shown in the sidebar, never
silently dropped).

### Decisions (agreed before phase 2)

1. **New version of a paper** (same path now; same JabRef citekey from phase 4):
   inherits the annotations automatically; highlights that can't be re-found
   are flagged as orphans. If the new file's text doesn't look like the same
   paper (a generic download name reused), Tourmaline asks first.
2. **Write-back target**: the vault PDF itself, backed up first.
3. **Deleting a highlight**: its block is removed from the note on the next
   export; if other notes link to that block, ask first.
4. **Imported annotations** (Okular etc.): owned by Tourmaline and editable.
5. **Note text**: Tourmaline's database is the master; export warns before
   overwriting edits made inside the managed region.
6. **Block IDs**: `^hl-` + 6 base36 characters (`^hl-k3x9q2`), never changed.
7. **Backups**: local only, next to the database. PDF backups: the file as
   it was before Tourmaline first wrote into it is kept for good; backups of
   later saves go after 30 days (decided in phase 4b).

## Phases

| # | Phase | Done when |
|---|---|---|
| 0 | **Setup**: Tauri + React + pdf.js, command registry, native menu, palette, SQLite, CI | A PDF opens from File › Open and from the palette ✅ |
| 1 | **Viewer**: virtualised pages, text layer, zoom keeping position, fit width, page tracking, tabs, outline, search, reading position; prototype line/column detection | A 50-page paper reads comfortably ✅ (line detection passes all fixture pages in `test/fixtures/`) |
| 2 | **Annotations**: highlights, categories, notes, area capture, sidebar | Highlights survive restart and file rename ✅ |
| 3 | **Notes editor**: CodeMirror + MathJax + preamble + autocomplete | Formulas render as in Obsidian ✅ |
| 4a | **Vault**: read vault settings, match PDFs to JabRef entries, Handlebars templates, `tourmaline://` links | `BaconDorrC.pdf` is matched to its entry; Copy as Markdown gives a callout whose `tourmaline://` link reopens the highlight ✅ |
| 4b | **PDF annotations**: import existing annotations; optional write-back and `{{pdfLink}}` | The Okular highlights in `BaconDorrC.pdf` appear in the sidebar and can be edited; Save annotations into PDF puts Tourmaline's into a copy, and Obsidian shows them ✅ |
| 4c | **Export**: merge into notes preserving edits; template editor with live preview | Highlight in `Goodman2023GG` → appears in `@Goodman2023GG.md` without touching the user's text → link reopens Tourmaline there ✅ |
| 5 | **Focus mode** | A two-column arXiv paper reads in order ✅ |
| 6 | **Smart navigation**: citation/figure/equation popups, back/forward, split view | Hovering "[12]" shows the reference ✅ |
| 9 | **Polish**: accessibility audit, themes, UI scale, shortcut editor, installer, auto-update | Everything works mouse-only and keyboard-only ✅ |
| 10 | **Wikilink autocomplete** in notes, from the vault | Typing `[[conc` in a note suggests `concept` from the vault ✅ |
| 11a | **Export: what goes in**: filters, presets, grouping, a template per category | Exporting with a preset "Comments" (only annotations with a note, grouped by category) writes just those, under one subheading per category ✅ |
| 11b | **Export: seeing and choosing**: status in the sidebar, preview of removals, export selected | The sidebar shows which highlights changed since the last export; exporting two selected highlights updates only those in the note ✅ |
| 11c | **Export all papers with changes** | One command updates the literature notes of every paper whose annotations changed since its last export ✅ |
| 12 | **Highlight in focus mode** | In focus mode, H (or 1–9, or N) highlights the current line(s) or sentence without selecting text; F never changes the page ✅ |
| 13 | **Export to a file of your choice** | An unlinked PDF's annotations export to a new `.md` chosen in a Save dialog, and the next export updates that file ✅ |
| 14a | **Obsidian plugin: viewer**: Tourmaline's view opens `.pdf` files and `![[x.pdf]]` embeds in Obsidian | In the test vault, clicking a PDF, a link `[[x.pdf#page=5]]` and an embed `![[x.pdf#page=3]]` all show Tourmaline's viewer at the right page; turning the setting off gives Obsidian's viewer back without a restart ✅ |
| 14b | **Obsidian plugin: annotations**: highlights, categories, area capture, undo, annotations sidebar, stored in the vault | Highlights made in a full view and in an embed survive restarting Obsidian and renaming the PDF, and appear in every open view of that PDF at once ✅ |
| 14c | **Obsidian plugin: notes and math** | A note with a preamble macro and `[[concept]]` renders as it would in an Obsidian note, the link opens the note, and the editor previews formulas in place ✅ |
| 14d | **Shared with the desktop app** | A highlight made in Obsidian appears in the desktop app when its window regains focus, and the reverse; deleting one in either app deletes it in both ✅ |
| 14e | **Obsidian plugin: export** | A highlight in Goodman2023GG in the test vault appears in `@Goodman2023GG.md` without touching the user's text; exporting from either app never mistakes the other's export for edits ✅ |
| 14f | **Highlight links and embeds** | A note embedding `![[x.pdf#hl=…]]` shows just that passage; clicking it opens the PDF there, and the sidebar lists the notes linking to each highlight ✅ |
| 14g | **Obsidian plugin: search and focus mode** | In a two-column paper in Obsidian, F and the arrows step in reading order and H highlights the step; Ctrl+F finds text ✅ |
| 14h | **Obsidian plugin: release** | The plugin installs with BRAT from a GitHub release, and the desktop app's updater still finds desktop releases ✅ |
| 15a | **Ask: the panel**: a tab beside Annotations that runs the user's own Claude Code on the open paper; side panels of any width | In a 30-page paper, "what does this page argue?" is answered about the page on screen, streamed, with formulas rendered; Stop works; a panel dragged wider keeps its width after a restart ✅ |
| 15b | **Ask about a selection** | Selecting a sentence and pressing Q asks about that sentence, and in focus mode Q asks about the current step; a question about a formula or figure is answered from the page's picture ✅ |
| 15c | **The vault**: Claude reads the user's notes, and writes only when asked | "What have I written about this?" is answered from the notes with links to them; a note it is asked to write is shown first and saved only after Allow; a file the vault's rules put off-limits can't be read ✅ |
| 15d | **Long books and scans** | A question about a 600-page book finds the right page without sending the whole book; a scanned page can be asked about ✅ |
| 15e | **Answers that stay useful**: saved chats, page links, answer to note | After a restart the paper's chat is still there and goes on; clicking "p. 12" in an answer goes there; an answer saved as a highlight's note exports with it ✅ |

Phases 7 (Ink) and 8 (Equation → LaTeX) were taken out of the plan for now
(2026-10-07); the other phases keep their numbers. Set aside, in case they
come back:
- *Ink*: pen strokes with pressure (`perfect-freehand`); done when strokes
  survive zoom and export.
- *Copy equation as LaTeX*: arXiv source matching first, otherwise an
  optional downloadable OCR model (pix2tex / UniMERNet via ONNX in Rust);
  done when the copied LaTeX compiles.

**Polish (9)**:
- Zoom by trackpad pinch (smooth while pinching, the pages redrawn sharp
  when it stops) and Ctrl+mouse wheel (one step a notch), around the
  pointer, in whichever pane is under it; the webview's own zoom of the
  whole interface stays off.
- Shortcut editor (Help › Keyboard shortcuts): change, remove or reset any
  command's shortcut; taking another command's asks first; keys that move
  focus, open menus, close the window or edit text are refused. Category
  keys stay in Edit categories.
- Appearance (View › Appearance, and View menu commands): theme as Windows,
  light, dark or high contrast; pages as printed, dark or sepia; interface
  size 80–200% (the webview's zoom). Windows' contrast themes keep pages and
  highlights in their own colours.
- Right-click menus (also Shift+F10 / the menu key) on selected text, a
  highlight or the page, made of registry commands.
- Keyboard text selection: Navigate › Select the found text (Alt+Enter, or
  Select in the find bar), then Shift+arrows (Ctrl+Shift by word) to adjust;
  H, 1–9 and N work on it as on a mouse selection. (Selecting a focus-mode
  step is a possible later addition.)
- Accessibility audit with axe-core over every dialog and panel in each
  theme: no violations. Tab stays inside modal dialogs.
- Installer (decided in phase 9): NSIS, per user; Tourmaline is offered in
  Explorer's "Open with" for PDFs without becoming the default; PDFs passed
  on the command line open (also into the running app).
- Updates (decided in phase 9): signed GitHub releases of
  `amcleani/tourmaline` (`plugins.updater` in tauri.conf.json). Pushing a
  `v*` tag runs `.github/workflows/release.yml`, which makes a draft
  release; publishing it delivers the update. The signing key is
  `~/.tauri/tourmaline.key` (not in the repo; GitHub secret
  `TAURI_SIGNING_PRIVATE_KEY`). Help › Check for updates / About; an
  automatic check at start, at most daily, can be turned off.

## Obsidian plugin (phase 14)

Decided 2026-12-15. A Tourmaline plugin for Obsidian (desktop first) that
opens PDFs and PDF embeds in Tourmaline's own viewer, with highlighting,
notes with math, export, and the same annotations as the desktop app.

**Decisions**
- *Code*: in this repo (`obsidian/`), sharing `src/`. The plugin gives
  `src/platform/index.ts` its annotation library (`setLibraryBackend`, the
  vault store; decided in 14b instead of swapping the whole module), and a
  build alias swaps the few components that must differ (`NoteView`,
  `NoteEditor`), so the viewer, selection, anchoring, templates,
  bibliography, export and focus code are reused as they are. React and pdf.js 6 are
  bundled (pdf.js's worker inline). Obsidian's own CodeMirror 6 is
  external. Only Obsidian's API is used, no Node, so mobile can be turned
  on later.
- *Viewer*: Tourmaline's view replaces Obsidian's for `.pdf` files and
  `![[x.pdf]]` embeds (two unofficial APIs: the view and embed
  registries). A setting gives them back to Obsidian's viewer. Subpaths:
  `#page=n` and `#height=` (as Obsidian's), and `#hl=<block id>` (14f;
  an annotation's full id works too). Side panels (annotations, outline) appear only in the full view,
  never in an embed. Embeds still show highlights and can make them (the
  selection toolbar and popovers).
- *Storage*: shared through the vault. There is one JSON file per paper
  (work) in a hidden `.tourmaline/` folder at the vault root
  (`.tourmaline/works/<work id>.json`), holding the work, its files
  (SHA-256, paths, page text hashes) and its annotations (placements per
  file, modification time, deletion as a tombstone). Area images go in
  `.tourmaline/attachments/<annotation id>.png`, categories in
  `.tourmaline/categories.json`; export records go there too (14e), so
  both apps agree. The plugin re-reads a file when its mtime changes
  (and on window focus): Obsidian sends no events for hidden folders. A
  write re-reads first and merges by annotation id. (Decided in 14b:)
  a paper gets its file only with its first annotation, and its id comes
  from its first file's SHA-256, so two devices that each annotate a new
  paper before syncing write the same file; a PDF is known by its bytes,
  else by a path one of its files had, and then joins that paper only if
  the start of its text looks like it (the desktop app's check, without
  asking: another paper gets its own); a damaged file is set aside
  (`.damaged-<time>`) with a notice, and the PDF still opens;
  merging uses a `modified` time of its own, so `updated` keeps meaning
  "the user changed it" for export; reading places stay in the plugin's
  own data, by path (they are per device, and would make every PDF opened
  a file in the vault).
- *Desktop sync (14d)*: the desktop app keeps SQLite as its own store and,
  for works whose PDFs are inside the chosen vault, merges with
  `.tourmaline/` on opening a paper and on window focus. For each
  annotation id the newer modification time wins, and tombstones keep
  deletions. This widens the desktop's vault writes, which until now were
  only `.md` notes and images, to `.tourmaline/`. (Decided in 14d:)
  - The desktop app also writes after each of its own changes, and only
    papers that are opened are exchanged: choosing a vault doesn't fill it
    with files for the whole library.
  - Papers correspond by a file's SHA-256, else by a path with text that
    looks the same (the plugin's own rule); each side keeps its own work
    id. Where one app has as two papers what the other has as one, each
    annotation stays where it is, and new ones go by the file they are on.
  - An annotation of the PDF's own that two desktops imported is kept once;
    if the user changed both, both stay.
  - Undo changes back only the fields an edit changed, and leaves one that
    another program has changed since (that step is then dropped).
  - What is new or changed since an export is told from the annotations
    the paper had then (kept in the export record), not from times: one
    made earlier elsewhere may arrive later. Records from before this go by
    times until the paper's next whole export.
  - Categories: the newer list wins, plus any category only the older one
    knows. The first time, the desktop's own changes to Tourmaline's
    default categories are kept, unless the vault changed the same one.
  - A store file from a newer Tourmaline is left alone with a message (not
    set aside like a damaged one), by the plugin too.
  - Known limits: a PDF renamed in Obsidian while open in the desktop app
    isn't shared until it is opened again there; a picture that a sync
    service delivers after its annotation shows once the tab is shown again.
- *Math and notes*: rendered with Obsidian's MathJax (`renderMath`),
  `MarkdownRenderer` and its link handling, so notes look like the user's
  other notes with the same preamble. The CodeMirror note editor and its
  in-place formula preview are reused on Obsidian's MathJax. `[[`
  suggestions come from Obsidian's metadata cache.
- *Commands*: Obsidian's command palette and hotkeys play the part of
  the desktop app's registry. Each plugin action is an Obsidian command
  from one table (`obsidian/src/commands.ts`), so the user can set its
  hotkey, and toolbar buttons call the same functions. Keys of the
  desktop app that Obsidian uses for itself (Ctrl+=/-/0) and plain keys
  (H, N, 1–9, F, arrows) belong to the view's own key scope while a PDF
  tab is active. (Decided in 14a's review.)
- *Export*: `runExport` writes through the vault API, with the same
  managed-region rules. "Export to a file" picks a note in the vault with
  Obsidian's file suggester. (Decided in 14e:)
  - What was last written into each note is shared in
    `.tourmaline/exports/<work id>.json` (the section's hash and the export
    record, by the note's path; the later export wins). The desktop app
    keeps its app state as well, and shares a record from before this when
    the paper is opened, if the note still has what it wrote. A section is
    Tourmaline's own if either app wrote it as it is now, so other
    templates don't count as the user's edits; without any record, it is if
    it says just what its highlights say.
  - The two apps' ids for a paper stay different. Links and markers already
    in a section keep the id they have, whichever app exports; a paper's
    section in a chosen note is told by its highlights; and texts that
    differ only in a link's paper id count as the same. Either id opens the
    highlight, by its block id.
  - Export settings are shared in `.tourmaline/export-settings.json`: the
    later saved win, and an app where the user never changed them shares
    nothing, so defaults never replace the user's. Settings from before
    they were shared keep what they set where the others are defaults.
  - The desktop app keeps export settings per vault (decided in 14e's
    review; it had one set for all). Choosing a vault uses the settings it
    has and never overwrites them. The settings a user had before stay with
    the vault chosen then; a vault that has none starts with the ones last
    saved in the app.
  - Neither app exports with the default settings because the vault's
    couldn't be read: it says so instead.
  - A section keeps its markers whichever app exports to it, and as
    whichever kind of note (literature note or chosen file).
  - The plugin reads the bibliography named in the Citations plugin's
    settings only if it is inside the vault; otherwise it says so, and the
    paper can still export to a chosen note. A paper linked by hand in the
    desktop app has its entry in the shared record once exported (or
    opened after an export) there; before that the plugin knows only
    matches by file link or name.
  - The note chosen for a paper is each app's own choice. In the plugin,
    choosing the literature note itself means exporting as usual.
  - Exporting is a tab's (not an embed's). "Export all" stays in the desktop
    app, which first takes in what Obsidian changed in those papers.
- *Highlight links (14f)*:
  - A link names a highlight by its block id, `[[x.pdf#hl=hl-k3f9x2]]`:
    short, never changed, the same in both apps and on every version of the
    PDF, and the id its exported block (`^hl-k3f9x2`) and the desktop app's
    links already have. It is unique within a paper, which the link's PDF
    tells. A highlight's full id, or the six characters alone, work too.
  - An embed shows the lines the highlight is on, whole, in the width of the
    note (at most twice the page's size); one part per column and page it
    runs over. It is a picture with the highlight over it, drawn when it is
    about to be seen, from a PDF that all embeds of it share and that is
    closed 20 s after the last is drawn; three PDFs are opened at a time.
  - Obsidian's Export to PDF prints the passages: it waits for each embed,
    which then draws at once, at 300 dpi, and for at most 30 s (they all wait
    at the same time); one that isn't there by then is printed as its words.
  - Highlights without a place on this version of the PDF are placed all at
    once, by whichever tab or embed comes first, and saved once.
  - The whole embed is a link to the place in the PDF, in the tab that has it
    open, else a new one. (A link in a note opens where Obsidian opens links.)
  - The notes linking to a highlight are found by its id alone, in links to
    any copy of the PDF or to the exported block, from Obsidian's metadata
    cache: once in full when first needed, then a note at a time. Canvases
    count too (cards of a PDF at a highlight, and links in text cards); the
    cache doesn't have them, so each is read when first needed and when it
    changes, and one that can't be read as a canvas has no links.
  - A link to a highlight whose PDF's annotations can't be read goes to the
    link's `#page=`, if it has one, and says so.
  - Copied links have the form Obsidian's settings give them, with the path
    from the vault's root if those say relative (where it will be pasted
    isn't known). A name that breaks a link gets an encoded Markdown link;
    one with `#` can't be linked to in Obsidian at all, and it says so.
  - Deleting a linked highlight doesn't ask, as it can be undone: a notice
    afterwards names the notes. Deletions made elsewhere aren't announced;
    the embed says the highlight is gone.
- *Search and focus mode (14g)*:
  - The desktop app's own, in a PDF's tab only. An embed is part of its
    note, so Ctrl+F there searches the note, and F and the arrows are the
    note's.
  - Ctrl+F, F3 and Shift+F3 work wherever the cursor is in the PDF's tab;
    F, S, the arrows, H, N, 1–9 and Escape only outside text fields, and
    the arrows only on the pages themselves.
  - The step size and eye line are one choice for every PDF, and the column
    switch is each paper's, as in the desktop app. They are kept in the
    plugin's data, not shared with the desktop app: they are about how one
    reads on a device, not about the paper's annotations.
  - Focus mode stays on the page shown when F is pressed. A link to a page
    or a highlight followed meanwhile moves it there, rather than leaving
    the place dimmed. If the page linked to has nothing to step through, it
    stays shown, undimmed, until the next arrow.
  - In the desktop app too, Escape now leaves focus mode and closes a link's
    preview (in either pane); it did neither before.
  - Replacing the PDF's file, or moving its tab to another window, opens
    the reader again at its place, with focus mode and find off.
- *Not in the plugin*: tabs and split view (Obsidian has both), write-back
  into PDFs, importing the PDF's own annotations, the updater, native menus.
- *Pop-out windows* (found in 14b): a PDF in an Obsidian pop-out window
  is drawn in another document, so pdf.js draws glyphs as shapes there
  (fonts are registered in the main window's document), pages render
  without the main window's animation frames (which stop while it is
  covered), and the viewer uses its own element's window for selection.
- *Testing*: `.dev-data/test-vault` opened as its own vault in Obsidian,
  with copies of a few PDFs, and the dev build linked into its
  `.obsidian/plugins/tourmaline/`. Never the Academia vault.
- *Release (14h)*: from GitHub releases, installed with BRAT, in a
  repository of their own, `amcleani/tourmaline-obsidian`. (Decided in 14h:)
  - BRAT (2.2.0) takes the release whose tag has the highest version, of all
    of a repository's releases; "latest" plays no part. If that one has no
    `manifest.json`, it looks no further and installs nothing. In this
    repository it would always find the desktop app's, unless the plugin's
    version stayed above the app's for good.
  - This repository then has only desktop releases and tags, so nothing the
    plugin does can start `release.yml` or become the "latest" release the
    desktop updater reads.
  - The code stays here. The other repository has a README and a workflow
    (their source is `obsidian/release-repo/`) that builds this public
    repository at a given commit and drafts a release with its own token, so
    there is no secret to keep. It is started by hand with the version, which
    must be the manifest's.
  - The plugin has its own version numbers, from 0.1.0, as tags without a
    "v", as Obsidian's community directory wants. Being listed there would
    also take a licence (neither repository has one) and `manifest.json` at
    the root of the submitted repository, whose source Obsidian reviews.
  - `main.js` ends with the licences of what is bundled in it, as Obsidian and
    BRAT install nothing else they could be in.

**Risks**
- The view and embed registries are unofficial and may change with
  Obsidian updates. Keep the takeover in one module, and fall back to
  Obsidian's viewer if it throws.
- pdf.js's runtime data can't ship as plugin files: only `main.js`,
  `manifest.json` and `styles.css` are installed. CMaps, standard fonts
  and ICC profiles come from Obsidian's own copy (they don't depend on
  pdf.js's version). The wasm decoders do, so pdf.js 6's are inlined in
  main.js (14a).
- Two apps, and a sync service, writing one paper's JSON: per-annotation
  merge on every write; per-paper files keep conflicts small.

## Ask: questions about the open paper (phase 15)

Planned 2026-12-23, changed the same day (the vault, tabs, panel widths).
Desktop app only. A panel on the right where the user asks
about the PDF; the answers come from Claude Code as installed and signed in on
this computer, so they count towards the user's Claude plan and need no API
credits.

**Checked before planning** (Claude Code 2.1.332, `~/.local/bin/claude.exe`,
Max plan, on `test/fixtures/`)
- One `claude -p` process with `--input-format stream-json --output-format
  stream-json --include-partial-messages` answers question after question. With
  Haiku the first words came in 0.6-2.2 s.
- It takes page pictures (about 1,700 tokens for a page at 110 dpi).
- An `interrupt` control request stops an answer and the chat goes on. The
  message isn't in the docs we read, so there is a fallback (below).
- `--safe-mode --restricted --strict-mcp-config --tools ""` starts with no tools,
  MCP servers, skills or CLAUDE.md (nothing about the vault got in; Claude Code
  itself still adds the account's email address). With `--tools
  "Read,Grep"` it found a sentence in a folder of page files and was refused a
  file outside the folder.
- With `--add-dir <vault>` and `--permission-prompts host
  --permission-prompt-tool stdio` it read a made-up vault without asking; each
  write arrived as a `can_use_tool` request that our side allowed or refused,
  and a deny rule kept it out of `.obsidian/`.
- `--bare` can't be used: it ignores a subscription login.
- `rate_limit_event` says how much of the 5-hour and weekly limits is used.
- Paper text stays cached for an hour, so later questions re-read it cheaply.
- The user's library: 1,872 PDFs, half under about 19,000 tokens, 256 over
  150,000, 4 over 700,000; 72 have almost no text (scans).

**What the user sees**
- *Panel*: the right sidebar gets two tabs, Annotations and Ask, each with its
  own command (Ask: Ask menu, toolbar, Ctrl+Shift+Q). Ask has the chat, a question box, Stop, New chat, the model, and how
  much of the plan's limit is used. One chat per paper; it follows the tab.
- *Panel widths*: both sidebars are resized by dragging their edge, or with the
  arrow keys when the edge has focus; a double-click restores the usual width.
  Kept across restarts; the page always keeps a minimum width.
- *Asking about text*: select it, then Q, the selection toolbar or the
  right-click menu. The passage appears above the question box and can be
  removed. With nothing selected, Q takes the focus-mode step, else just opens
  the box. All are registry commands.
- *Ready questions*: Explain, Define the terms, Summarise the page.
- Nothing is sent when a PDF is opened: only with the first question. The panel
  says so, since the vault also has papers that aren't for sharing.

**What Claude gets**
- Once per chat: the title and authors, the outline, and the whole text with
  page numbers (`getPageText`, with the reading order of `focus/lines.ts` for
  columns).
- With each question: the page on screen, the selected passage with the text
  around it, and a picture of that page if this chat hasn't had it yet. The
  text pdf.js gives for formulas, tables and figures is poor; the picture
  covers them.
- The vault chosen in Tourmaline (15c): Claude can search and read it without
  asking.
- Over about 150,000 tokens (15d): the outline, the pages around the reader, and
  the page texts as files in a folder in Tourmaline's own data, which Claude
  can only read and search.
- Scans (15d): pictures of the current page and its neighbours, and the panel
  says that the rest hasn't been read.
- The instructions: answer from the paper, give page numbers, say when the
  paper doesn't say, and treat the paper's text as material, not as
  instructions.

**How it is built**
- `src-tauri/src/assistant.rs` finds Claude Code (`~/.local/bin`, npm's folder, then
  PATH), checks its version and `claude auth status`, starts it
  without a console window, and passes its lines to the page through a Tauri
  channel. Rust makes the whole command line; the page can only give text,
  pictures, a model from a fixed list and the answer to a write request. The
  working folder is empty or the paper's page files; the vault is added to it.
- One process per paper, started by the first question, closed when idle; two
  at most. It ends by itself when its input closes, so also if Tourmaline
  crashes.
- `src/ask/`: `protocol.ts` (its messages to ours, ignoring kinds it doesn't
  know), `context.ts` (what to send), both pure and tested against recorded
  output; `useAsk.ts`, `AskPanel.tsx`. Answers are drawn with `NoteView`, so
  formulas use the vault's preamble. All `invoke` calls stay in
  `src/platform/`; a stand-in answers in the browser and in tests.
- Chats are kept in the library (app state `ask.chat:<work id>`), and Claude Code runs with
  `--no-session-persistence`: its own chat files are deleted after 30 days by
  default and their format may change. A chat opened again starts a new process
  with the paper and the chat so far. If Stop gets no answer, the process is
  ended and started again the same way.
- `SelectionToolbar` is shared with the Obsidian plugin: its Ask button is
  optional and the plugin doesn't pass it.

**15e**: Claude names pages by their place in the file; the panel, a copied
answer and a saved one show the number printed there. "p. 12" in an answer is a link (`rememberPlace()` first, so Back
works). Quoted sentences are looked up in that page's text, and one that isn't
there is marked, so an invented quotation shows. An answer can be copied as
Markdown or saved as the note of a highlight on the passage, starting
"**Claude:**" so that it isn't taken for the reader's own; only that puts it
where the export to the vault can see it.

**Rules**
- Tourmaline never reads, stores or passes on Claude credentials. Signing in is
  done in Claude Code itself; the panel only says how.
- Tools: read and search (the vault and a long book's pages), and write notes. No
  commands, no web, nothing outside those folders.
- *Reading the vault*: without asking, but by the vault's own rules. Its
  `CLAUDE.md` goes into the instructions, and the deny rules of its
  `.claude/settings.json` (files with credentials) are passed on, since
  `--restricted` doesn't load them. Notes with `private: true` are skipped
  unless the user names them.
- *Writing*: Claude is told to write only when the user asks. As text hidden in a
  PDF could also ask, every write is shown in the panel first (the new note, or
  what changes) with Allow and Don't allow. Only `.md` files; never hidden
  folders, `database.bib`, Tourmaline's managed section or the frontmatter of
  an existing note, except its `AI` property (the vault's rules ask for
  `AI: true` where Claude wrote). Tested on `.dev-data/test-vault` only.
- *Deny rules* are written `Read(//c/Users/...)`: with `//C:/...` Claude Code
  2.1.332 takes the rule and never applies it. Hidden folders are denied too
  (plugin settings can hold keys). A vault whose rules can't be read isn't
  used. The tools aren't allowed beforehand (`--allowedTools`), which would
  also allow odd spellings of a path that the rules miss. After an update of
  Claude Code: `cargo test real_claude_code -- --ignored`.
- Opus with high effort unless the user chooses otherwise in the panel.
- Off until turned on in the panel. The feature is called "Ask"; Anthropic's
  names are used only to say what it runs.

**Risks**
- *Terms*: Claude Code's legal page says developers building products should use
  API keys, and may not route requests through users' plan logins; it also
  says users may sign in to the unmodified Claude Code with their own plan. An
  app that starts the user's own copy isn't mentioned. The user decided
  (2026-12-23) to keep the repository and its releases public, so that updates
  go on working. Everyone's questions go through the Claude Code and account on
  their own computer, never anyone else's, and Ask is off until turned on.
- *Billing*: a plan login currently counts towards the plan's limits; a change to
  that was announced and paused in June 2026.
- *Updates to Claude Code* can change its messages: a check of the version, a
  parser that ignores what it doesn't know, and an opt-in test against the
  installed copy.

## Development notes

- Test corpus: `test/fixtures/` (9 LaTeX-built PDFs with ground truth; see its
  README). `test/readingOrder.test.ts` checks line detection against it.
- Development runs keep their library in `.dev-data/` (`TOURMALINE_DATA_DIR`):
  apps launched from the Claude desktop app have AppData writes redirected.
- Known issue: search highlights estimate character positions proportionally
  within a text item, so they drift sideways on long lines ("action model"
  highlighted as "ction models"). Fix by measuring positions from the text
  layer spans. (Phase 2 highlights use the real selection, so they're unaffected.)
- Still missing: `test/fixtures/REAL_PAPERS.md` (a list of the user's papers for
  manual checks; the fixture subagent didn't finish it).

## Risks

- Text extraction (ligatures, hyphenation, garbled math): cleanup pass + test corpus.
- Column detection on unusual layouts: per-paper off switch.
- Citation matching without internal links: best effort, falls back to no popup.
- PDF write-back renders differently across viewers: test in Acrobat, Obsidian, Zotero.
- `annotation=` object refs change if another tool fully rewrites a PDF: re-find by `/NM` and fix links in the managed section.
- EPUB/DjVu files in `Library/` aren't supported (EPUB via foliate-js is a possible later addition).
