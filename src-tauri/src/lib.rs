mod annotations;
mod ask_book;
mod ask_vault;
mod assistant;
mod db;
mod documents;
mod error;
mod launch;
mod library;
mod pdf_annotations;
mod sync;
mod writeback;
mod vault;
mod vault_index;
mod vault_store;

use std::path::{Path, PathBuf};

use tauri::{
    ipc::{Channel, InvokeBody, Request, Response},
    AppHandle, Emitter, Manager, State,
};

use annotations::{
    Annotation, AnnotationEdit, Category, ImportResult, NewAnnotation, NoteRepair, PageHash, PlacementUpdate,
};
use db::Db;
use error::{Error, Result};
use library::{DocumentInfo, FileKey};
use vault::{Bibliography, MathSettings, VaultSettings};

/// The folder holding the library database and its attachments.
struct DataDir(PathBuf);

/// Runs blocking work (database, file system) off both the main thread and the
/// async runtime. Synchronous Tauri commands run on the main thread, so a slow
/// disk or a cloud-synced placeholder file would freeze the window.
async fn blocking<T, F>(app: AppHandle, work: F) -> Result<T>
where
    T: Send + 'static,
    F: FnOnce(&AppHandle, &Db) -> Result<T> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || work(&app, &app.state::<Db>()))
        .await
        .map_err(|e| Error::Message(e.to_string()))?
}

/// Reads a PDF, records it in the library and returns one binary response:
/// the `DocumentInfo` as JSON (length-prefixed) followed by the file bytes.
/// Hashing here, on exactly the bytes returned, keeps the id and the
/// displayed file in step.
#[tauri::command]
async fn open_document(app: AppHandle, path: PathBuf) -> Result<Response> {
    blocking(app, move |_, db| {
        let file = documents::read(&path)?;
        let info = db.record_open(
            &FileKey { sha256: &file.sha256, path: &file.path, name: &file.name, size: file.bytes.len() as u64 },
            db::now_millis(),
        )?;
        let header = serde_json::to_string(&info).map_err(|e| Error::Message(e.to_string()))?;
        Ok(Response::new(documents::pack(&header, &file.bytes)))
    })
    .await
}

/// A PDF's bytes without opening it (nothing is recorded, Recent is
/// unchanged): Export all papers with changes reads page labels and outlines
/// of papers that aren't open. Refused if the file is no longer the version
/// `file_id`, whose annotation placements the export would use.
#[tauri::command]
async fn read_pdf(app: AppHandle, path: PathBuf, file_id: String) -> Result<Response> {
    blocking(app, move |_, _| {
        let file = documents::read(&path)?;
        if file.sha256 != file_id {
            return Err(Error::Message(format!("{} has changed since Tourmaline last opened it", file.name)));
        }
        Ok(Response::new(file.bytes))
    })
    .await
}

/// Records the start of a file's text (see `Db::set_text_sample`).
#[tauri::command]
async fn set_text_sample(app: AppHandle, file_id: String, sample: String) -> Result<()> {
    blocking(app, move |_, db| db.set_text_sample(&file_id, &sample)).await
}

/// Gives a file that replaced another paper's file a work of its own.
#[tauri::command]
async fn detach_file(app: AppHandle, file_id: String, sample: String) -> Result<DocumentInfo> {
    blocking(app, move |_, db| db.detach_file(&file_id, &sample)).await
}

#[tauri::command]
async fn save_position(app: AppHandle, work_id: String, position: String) -> Result<()> {
    blocking(app, move |_, db| db.save_position(&work_id, &position)).await
}

#[tauri::command]
async fn get_state(app: AppHandle, key: String) -> Result<Option<String>> {
    blocking(app, move |_, db| db.get_state(&key)).await
}

#[tauri::command]
async fn set_state(app: AppHandle, key: String, value: String) -> Result<()> {
    // Which file a paper exports to is set only by choose_export_file.
    if key.starts_with(EXPORT_FILE_KEY) {
        return Err(Error::Message(format!("{key} can't be set directly")));
    }
    blocking(app, move |_, db| db.set_state(&key, &value)).await
}

// ---- Export to a file of the user's choice (phase 13) --------------------------
//
// The file a paper exports to is kept here, in app state `export.file:<work
// id>`, set only from a Save dialog the user answered: the page names the
// paper, never a path, so nothing but files the user picked is written.

const EXPORT_FILE_KEY: &str = "export.file:";

fn export_file_of(db: &Db, work_id: &str) -> Result<PathBuf> {
    db.get_state(&format!("{EXPORT_FILE_KEY}{work_id}"))?
        .filter(|p| !p.is_empty())
        .map(PathBuf::from)
        .filter(|p| vault::is_markdown(p))
        .ok_or_else(|| Error::Message("no file was chosen to export this paper to".into()))
}

/// Asks where to export a paper (a Save dialog for a `.md` file, new or
/// existing) and remembers it for that paper. None if the user cancelled.
#[tauri::command]
async fn choose_export_file(app: AppHandle, work_id: String, suggested_name: String, folder: Option<PathBuf>) -> Result<Option<String>> {
    use tauri_plugin_dialog::DialogExt;
    blocking(app, move |app, db| {
        // An existing note keeps everything but Tourmaline's section, whatever Windows' "replace?" says.
        let mut dialog = app
            .dialog()
            .file()
            .set_title("Export annotations to (an existing note keeps all but Tourmaline's section)")
            .add_filter("Markdown", &["md"])
            .set_file_name(&suggested_name);
        // Modal to the window: nothing else can happen in the app meanwhile.
        if let Some(window) = app.get_webview_window("main") {
            dialog = dialog.set_parent(&window);
        }
        // Where this paper's file was, else where the page suggests (the vault).
        let start = export_file_of(db, &work_id).ok().and_then(|p| p.parent().map(PathBuf::from)).or(folder);
        if let Some(dir) = start.filter(|d| d.is_dir()) {
            dialog = dialog.set_directory(dir);
        }
        let Some(chosen) = dialog.blocking_save_file() else { return Ok(None) };
        let mut path = chosen.into_path().map_err(|e| Error::Message(e.to_string()))?;
        if !vault::is_markdown(&path) {
            let mut name = path.file_name().unwrap_or_default().to_os_string();
            name.push(".md");
            path.set_file_name(name);
        }
        let text = path.to_string_lossy().into_owned();
        db.set_state(&format!("{EXPORT_FILE_KEY}{work_id}"), &text)?;
        Ok(Some(text))
    })
    .await
}

/// The paper exports to its literature note again.
#[tauri::command]
async fn forget_export_file(app: AppHandle, work_id: String) -> Result<()> {
    blocking(app, move |_, db| db.set_state(&format!("{EXPORT_FILE_KEY}{work_id}"), "")).await
}

/// Reads the file a paper exports to; None if it doesn't exist yet.
#[tauri::command]
async fn read_export_file(app: AppHandle, work_id: String) -> Result<Option<vault::Note>> {
    blocking(app, move |_, db| {
        let path = export_file_of(db, &work_id)?;
        vault::read_markdown(&path, &path.to_string_lossy())
    })
    .await
}

/// Writes the file a paper exports to, if it hasn't changed since `read_export_file`.
#[tauri::command]
async fn write_export_file(app: AppHandle, work_id: String, text: String, expected: Option<String>) -> Result<()> {
    blocking(app, move |_, db| {
        let path = export_file_of(db, &work_id)?;
        vault::write_markdown(&path, &path.to_string_lossy(), &text, expected.as_deref())
    })
    .await
}

/// Copies an area annotation's image next to the file a paper exports to; returns its file name.
#[tauri::command]
async fn export_image_beside(app: AppHandle, work_id: String, id: String, name: String) -> Result<String> {
    blocking(app, move |app, db| {
        let path = export_file_of(db, &work_id)?;
        let (source, _) = attachment_path(app, &id)?;
        vault::export_image_beside(&path, &name, &std::fs::read(source)?)
    })
    .await
}

/// Checks that a folder the user picked is an Obsidian vault.
#[tauri::command]
async fn check_vault(app: AppHandle, path: PathBuf) -> Result<()> {
    blocking(app, move |_, _| vault::check_vault(&path)).await
}

/// How the vault renders math: MathJax plugin settings and the preamble (read only).
#[tauri::command]
async fn math_settings(app: AppHandle, vault: PathBuf) -> Result<MathSettings> {
    blocking(app, move |_, _| vault::math_settings(&vault)).await
}

/// Where the vault keeps literature notes and the bibliography (read only).
#[tauri::command]
async fn vault_settings(app: AppHandle, vault: PathBuf) -> Result<VaultSettings> {
    blocking(app, move |_, _| vault::vault_settings(&vault)).await
}

/// Whether a note exists at a path relative to the vault.
#[tauri::command]
async fn vault_file_exists(app: AppHandle, vault: PathBuf, path: String) -> Result<bool> {
    blocking(app, move |_, _| vault::vault_file_exists(&vault, &path)).await
}

/// A note in the vault (relative path), or None if there is none.
#[tauri::command]
async fn read_note(app: AppHandle, vault: PathBuf, path: String) -> Result<Option<vault::Note>> {
    blocking(app, move |_, _| vault::read_note(&vault, &path)).await
}

/// Writes go only into the vault the user chose (File › Choose Obsidian vault).
fn ensure_chosen_vault(db: &Db, vault: &std::path::Path) -> Result<()> {
    let chosen = db.get_state("vault")?;
    let same = chosen.is_some_and(|c| {
        let canonical = |p: &std::path::Path| p.canonicalize().ok();
        canonical(std::path::Path::new(&c)).is_some_and(|c| Some(c) == canonical(vault))
    });
    if same {
        Ok(())
    } else {
        Err(Error::Message(format!("{} is not the chosen vault", vault.display())))
    }
}

/// Writes a note in the vault, if it hasn't changed since `read_note`
/// (`expected` = its SHA-256 then, None if it didn't exist).
#[tauri::command]
async fn write_note(app: AppHandle, vault: PathBuf, path: String, text: String, expected: Option<String>) -> Result<()> {
    blocking(app, move |_, db| {
        ensure_chosen_vault(db, &vault)?;
        vault::write_note(&vault, &path, &text, expected.as_deref())
    })
    .await
}

/// Copies an area annotation's image into a vault folder; returns its path in the vault.
#[tauri::command]
async fn export_image(app: AppHandle, vault: PathBuf, id: String, folder: String, name: String) -> Result<String> {
    blocking(app, move |app, db| {
        ensure_chosen_vault(db, &vault)?;
        let (source, _) = attachment_path(app, &id)?;
        vault::export_image(&vault, &folder, &name, &std::fs::read(source)?)
    })
    .await
}

// ---- Annotations shared with the Obsidian plugin (phase 14d) -----------------------
//
// The store (`.tourmaline/` in the chosen vault) and this library's side of
// merging with it; src/store/desktopSync.ts does the merging.

/// The papers in the vault's store, with when each file last changed.
#[tauri::command]
async fn vault_store_works(app: AppHandle, vault: PathBuf) -> Result<Vec<vault_store::WorkFile>> {
    blocking(app, move |_, db| {
        ensure_chosen_vault(db, &vault)?;
        vault_store::list_works(&vault)
    })
    .await
}

#[tauri::command]
async fn vault_store_modified(app: AppHandle, vault: PathBuf, entry: vault_store::Entry) -> Result<Option<i64>> {
    blocking(app, move |_, db| {
        ensure_chosen_vault(db, &vault)?;
        vault_store::modified(&vault, &entry)
    })
    .await
}

#[tauri::command]
async fn vault_store_read(app: AppHandle, vault: PathBuf, entry: vault_store::Entry) -> Result<Option<String>> {
    blocking(app, move |_, db| {
        ensure_chosen_vault(db, &vault)?;
        vault_store::read(&vault, &entry)
    })
    .await
}

#[tauri::command]
async fn vault_store_write(app: AppHandle, vault: PathBuf, entry: vault_store::Entry, text: String) -> Result<()> {
    blocking(app, move |_, db| {
        ensure_chosen_vault(db, &vault)?;
        vault_store::write(&vault, &entry, &text)
    })
    .await
}

/// Keeps a damaged file of the store under another name.
#[tauri::command]
async fn vault_store_set_aside(app: AppHandle, vault: PathBuf, entry: vault_store::Entry, stamp: u64) -> Result<()> {
    blocking(app, move |_, db| {
        ensure_chosen_vault(db, &vault)?;
        vault_store::set_aside(&vault, &entry, stamp)
    })
    .await
}

/// Copies area pictures to whichever of the library and the store lacks them.
#[tauri::command]
async fn vault_store_attachments(app: AppHandle, vault: PathBuf, ids: Vec<String>) -> Result<()> {
    blocking(app, move |app, db| {
        ensure_chosen_vault(db, &vault)?;
        vault_store::exchange_attachments(&vault, &app.state::<DataDir>().0.join("attachments"), &ids)
    })
    .await
}

/// A paper as the store keeps it; None if none of its files is in the vault.
#[tauri::command]
async fn sync_export(app: AppHandle, vault: PathBuf, work_id: String) -> Result<Option<sync::LocalWork>> {
    blocking(app, move |_, db| {
        ensure_chosen_vault(db, &vault)?;
        db.export_work(&vault, &work_id)
    })
    .await
}

/// Writes what the store has newer into a paper (see `Db::apply_work`).
#[tauri::command]
async fn sync_apply(app: AppHandle, vault: PathBuf, work_id: String, patch: sync::WorkPatch) -> Result<sync::Applied> {
    blocking(app, move |_, db| {
        ensure_chosen_vault(db, &vault)?;
        db.apply_work(&vault, &work_id, &patch)
    })
    .await
}

/// Which of these files the library has under another paper.
#[tauri::command]
async fn sync_foreign_files(app: AppHandle, work_id: String, file_ids: Vec<String>) -> Result<Vec<String>> {
    blocking(app, move |_, db| db.foreign_files(&work_id, &file_ids)).await
}

#[tauri::command]
async fn sync_categories(app: AppHandle) -> Result<sync::CategoriesData> {
    blocking(app, move |_, db| db.categories_data()).await
}

#[tauri::command]
async fn sync_apply_categories(app: AppHandle, data: sync::CategoriesData, base: i64) -> Result<bool> {
    blocking(app, move |_, db| db.apply_categories(&data, base)).await
}

/// Notes (other than `except`) linking to any of these blocks.
#[tauri::command]
async fn find_block_links(
    app: AppHandle,
    vault: PathBuf,
    block_ids: Vec<String>,
    except: String,
) -> Result<Vec<vault::BlockLink>> {
    blocking(app, move |_, _| vault::find_block_links(&vault, &block_ids, &except)).await
}

/// The vault's notes, aliases, headings, block IDs and unresolved link names, for `[[` autocomplete.
#[tauri::command]
async fn vault_index(app: AppHandle, vault: PathBuf) -> Result<vault_index::VaultIndex> {
    blocking(app, move |app, _| vault_index::index_vault(&vault, &app.state::<vault_index::IndexCache>())).await
}

/// Reads the JabRef bibliography (never written).
#[tauri::command]
async fn read_bibliography(app: AppHandle, path: PathBuf) -> Result<Bibliography> {
    blocking(app, move |_, _| vault::read_bibliography(&path)).await
}

#[tauri::command]
async fn bibliography_modified(app: AppHandle, path: PathBuf) -> Result<i64> {
    blocking(app, move |_, _| vault::bibliography_modified(&path)).await
}

/// Links a file's paper to a bibliography entry (see `Db::link_citekey`).
#[tauri::command]
async fn link_citekey(app: AppHandle, file_id: String, citekey: String) -> Result<DocumentInfo> {
    blocking(app, move |_, db| db.link_citekey(&file_id, &citekey)).await
}

/// For a tourmaline:// link: the most recently opened file of a paper (named
/// by its id, or by one of its annotations' block ids) that still exists.
#[tauri::command]
async fn locate_work(app: AppHandle, work_id: Option<String>, block_id: Option<String>) -> Result<Option<DocumentInfo>> {
    blocking(app, move |_, db| {
        let by_block = match &block_id {
            Some(block) => db.work_for_block(block)?,
            None => None,
        };
        for work in work_id.iter().chain(by_block.iter()) {
            let file = db.work_files(work)?.into_iter().find(|d| std::path::Path::new(&d.path).exists());
            if file.is_some() {
                return Ok(file);
            }
        }
        Ok(None)
    })
    .await
}

/// Papers with a citekey and annotations to export, each with the most
/// recently opened file that still exists and that its annotations were
/// placed on (a newer version not yet checked or re-anchored would leave
/// them all without a page). Papers without such a file are left out.
#[tauri::command]
async fn annotated_works(app: AppHandle) -> Result<Vec<DocumentInfo>> {
    blocking(app, move |_, db| {
        let mut out = Vec::new();
        for work in db.annotated_works()? {
            let placed = db.placed_files(&work)?;
            if let Some(file) = db
                .work_files(&work)?
                .into_iter()
                .find(|d| placed.contains(&d.file_id) && std::path::Path::new(&d.path).exists())
            {
                out.push(file);
            }
        }
        Ok(out)
    })
    .await
}

/// Recently opened papers whose files still exist.
#[tauri::command]
async fn recent_documents(app: AppHandle, limit: u32) -> Result<Vec<DocumentInfo>> {
    blocking(app, move |_, db| {
        // Ask for extra rows so files that have since been deleted don't shrink the list.
        let docs = db.recent(limit.saturating_mul(2))?;
        Ok(docs
            .into_iter()
            .filter(|d| std::path::Path::new(&d.path).exists())
            .take(limit as usize)
            .collect())
    })
    .await
}

#[tauri::command]
async fn list_annotations(app: AppHandle, work_id: String, file_id: String) -> Result<Vec<Annotation>> {
    blocking(app, move |_, db| db.list_annotations(&work_id, &file_id)).await
}

#[tauri::command]
async fn create_annotation(app: AppHandle, annotation: NewAnnotation) -> Result<Annotation> {
    blocking(app, move |_, db| db.create_annotation(&annotation)).await
}

/// The `/NM` names of the annotations in a PDF, for the version `file_id`
/// (refused if the file on disk has changed since).
#[tauri::command]
async fn pdf_annotation_names(
    app: AppHandle,
    path: PathBuf,
    file_id: String,
) -> Result<Vec<pdf_annotations::AnnotationName>> {
    blocking(app, move |_, _| {
        let file = documents::read(&path)?;
        if file.sha256 != file_id {
            return Err(Error::Message(format!("{} has changed since it was opened", path.display())));
        }
        pdf_annotations::annotation_names(&file.bytes)
    })
    .await
}

/// Writes a paper's annotations into its PDF (File › Save annotations into
/// PDF). The file must still be the version `file_id`. Its bytes are first
/// backed up to `<data>/backups/pdf/<sha256>.pdf` (see `prune_backups`); the changes are appended
/// as an incremental update, written beside the file and moved over it.
/// Returns the new version, which the tab then shows, or None if the file
/// already had everything (then nothing is written or backed up).
#[tauri::command]
async fn save_annotations_to_pdf(
    app: AppHandle,
    path: PathBuf,
    file_id: String,
    work_id: String,
    annotations: Vec<writeback::WriteAnnotation>,
) -> Result<Option<DocumentInfo>> {
    blocking(app, move |app, db| {
        // One save at a time: two would race on the same file.
        static SAVING: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _saving = SAVING.lock().unwrap_or_else(|e| e.into_inner());
        let file = documents::read(&path)?;
        if file.sha256 != file_id {
            return Err(Error::Message(format!(
                "{} has changed since it was opened; reopen it first",
                path.display()
            )));
        }
        let removed = db.writeback_removals(&work_id, &file_id)?;
        let written = writeback::write_annotations(&file.bytes, &annotations, &removed)?;
        if !written.changed {
            return Ok(None);
        }
        // The file as it is now, kept before it changes (see prune_backups).
        let backups = app.state::<DataDir>().0.join("backups").join("pdf");
        let backup = backups.join(format!("{file_id}.pdf"));
        let backed_up = std::fs::read(&backup).is_ok_and(|b| documents::sha256_hex(&b) == file_id);
        if !backed_up {
            documents::write_synced(&backup, &file.bytes)?;
        }
        let max_age = std::time::Duration::from_secs(writeback::BACKUP_DAYS * 86_400);
        if let Err(e) = writeback::prune_backups(&backups, |sha| db.file_origin(sha), max_age) {
            eprintln!("Tourmaline: could not prune PDF backups: {e}");
        }
        documents::write_synced(&path, &written.bytes).map_err(|e| {
            Error::Message(format!(
                "could not save into {} ({e}); if another program has it open, close it and try again",
                path.display()
            ))
        })?;
        let sha = documents::sha256_hex(&written.bytes);
        db.record_writeback(
            &file_id,
            &FileKey { sha256: &sha, path: &file.path, name: &file.name, size: written.bytes.len() as u64 },
            &written.refs,
            &removed,
        )
        .map(Some)
    })
    .await
}

/// Keys of the annotations already imported into a paper (deleted ones too).
#[tauri::command]
async fn imported_keys(app: AppHandle, work_id: String) -> Result<Vec<String>> {
    blocking(app, move |_, db| db.imported_keys(&work_id)).await
}

/// Imports annotations found in a PDF; each only once per paper.
#[tauri::command]
async fn import_annotations(app: AppHandle, annotations: Vec<NewAnnotation>) -> Result<ImportResult> {
    blocking(app, move |_, db| db.import_annotations(&annotations)).await
}

/// Fixes notes of imported annotations the user hasn't changed; returns the ids fixed.
#[tauri::command]
async fn repair_imported_notes(app: AppHandle, repairs: Vec<NoteRepair>) -> Result<Vec<String>> {
    blocking(app, move |_, db| db.repair_imported_notes(&repairs)).await
}

#[tauri::command]
async fn update_annotation(app: AppHandle, id: String, file_id: String, edit: AnnotationEdit) -> Result<Annotation> {
    blocking(app, move |_, db| db.update_annotation(&id, &file_id, &edit)).await
}

#[tauri::command]
async fn delete_annotation(app: AppHandle, id: String) -> Result<()> {
    blocking(app, move |_, db| db.delete_annotation(&id)).await
}

#[tauri::command]
async fn restore_annotation(app: AppHandle, id: String, file_id: String) -> Result<Annotation> {
    blocking(app, move |_, db| db.restore_annotation(&id, &file_id)).await
}

#[tauri::command]
async fn save_placements(
    app: AppHandle,
    file_id: String,
    updates: Vec<PlacementUpdate>,
    page_hashes: Vec<PageHash>,
) -> Result<()> {
    blocking(app, move |_, db| db.save_placements(&file_id, &updates, &page_hashes)).await
}

#[tauri::command]
async fn list_categories(app: AppHandle) -> Result<Vec<Category>> {
    blocking(app, move |_, db| db.list_categories()).await
}

#[tauri::command]
async fn save_categories(app: AppHandle, categories: Vec<Category>) -> Result<Vec<Category>> {
    blocking(app, move |_, db| db.save_categories(&categories)).await
}

/// Only annotation ids (UUIDs) name attachment files, so a request can't
/// reach outside the attachments folder.
fn attachment_path(app: &AppHandle, id: &str) -> Result<(PathBuf, String)> {
    let id = uuid::Uuid::parse_str(id).map_err(|_| Error::Message(format!("invalid annotation id {id:?}")))?;
    let relative = format!("attachments/{}.png", id.hyphenated());
    Ok((app.state::<DataDir>().0.join(&relative), relative))
}

/// Saves the PNG of an area annotation. The body is the raw PNG; the
/// annotation id comes in the `annotation-id` header.
#[tauri::command]
async fn save_attachment(app: AppHandle, request: Request<'_>) -> Result<String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(Error::Message("expected raw PNG bytes".into()));
    };
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err(Error::Message("attachment is not a PNG".into()));
    }
    let bytes = bytes.clone();
    let id = request
        .headers()
        .get("annotation-id")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| Error::Message("missing annotation-id header".into()))?
        .to_owned();
    blocking(app, move |app, db| {
        if !db.annotation_exists(&id)? {
            return Err(Error::Message(format!("no annotation {id}")));
        }
        let (path, relative) = attachment_path(app, &id)?;
        std::fs::create_dir_all(path.parent().expect("attachments folder"))?;
        std::fs::write(&path, &bytes)?;
        db.set_annotation_image(&id, &relative)?;
        Ok(relative)
    })
    .await
}

#[tauri::command]
async fn read_attachment(app: AppHandle, id: String) -> Result<Response> {
    blocking(app, move |app, _| {
        let (path, _) = attachment_path(app, &id)?;
        Ok(Response::new(std::fs::read(path)?))
    })
    .await
}

/// The PDFs the app was started with or handed since, not yet taken (each is given once).
/// Ask (`assistant.rs`): is Claude Code installed and signed in?
#[tauri::command]
async fn assistant_status(app: AppHandle) -> Result<assistant::Status> {
    blocking(app, |_, _| Ok(assistant::status())).await
}

/// Ask's own folder, with the working folders of Claude Code.
fn ask_dir(app: &AppHandle) -> PathBuf {
    app.state::<DataDir>().0.join("ask")
}

/// The folder of a long document's pages, if Claude has them already.
#[tauri::command]
async fn assistant_book(app: AppHandle, name: String) -> Result<Option<PathBuf>> {
    blocking(app, move |app, _| ask_book::find(&ask_dir(app), &name)).await
}

#[tauri::command]
async fn assistant_save_book(app: AppHandle, name: String, pages: Vec<String>) -> Result<PathBuf> {
    blocking(app, move |app, _| ask_book::save(&ask_dir(app), &name, &pages)).await
}

/// The vault the user chose, as Claude may use it. (Never one the page names.)
fn ask_vault(db: &Db) -> Result<Option<ask_vault::VaultAccess>> {
    db.get_state("vault")?.filter(|v| !v.is_empty()).map(|v| ask_vault::VaultAccess::open(Path::new(&v))).transpose()
}

/// The rules the vault has for Claude (its CLAUDE.md), for the instructions; None without a vault.
#[tauri::command]
async fn assistant_vault_rules(app: AppHandle) -> Result<Option<String>> {
    blocking(app, |_, db| Ok(ask_vault(db)?.map(|v| v.rules))).await
}

/// The reader's answer to a change Claude asked for.
#[tauri::command]
async fn assistant_permit(app: AppHandle, chat: String, request: String, allow: bool, before: Option<String>) -> Result<()> {
    blocking(app, move |app, _| app.state::<assistant::Chats>().permit(&chat, &request, allow, before.as_deref())).await
}

#[tauri::command]
async fn assistant_start(app: AppHandle, chat: String, options: assistant::Options, vault: bool, book: Option<String>, events: Channel<assistant::Event>) -> Result<()> {
    blocking(app, move |app, db| {
        let dir = ask_dir(app);
        let folder = match &book {
            Some(name) => ask_book::find(&dir, name)?.ok_or_else(|| Error::Message("the document's pages are gone; ask again".into()))?,
            None => dir.join("empty"),
        };
        let vault = if vault { ask_vault(db)? } else { None };
        app.state::<assistant::Chats>().start(chat, &options, vault, &folder, book.is_some(), move |e| drop(events.send(e)))
    })
    .await
}

#[tauri::command]
async fn assistant_send(app: AppHandle, chat: String, content: Vec<assistant::Content>) -> Result<()> {
    blocking(app, move |app, _| app.state::<assistant::Chats>().send(&chat, &content)).await
}

#[tauri::command]
async fn assistant_interrupt(app: AppHandle, chat: String) -> Result<()> {
    blocking(app, move |app, _| app.state::<assistant::Chats>().interrupt(&chat)).await
}

/// Ends a chat's process, or every chat's.
#[tauri::command]
async fn assistant_close(app: AppHandle, chat: Option<String>) -> Result<()> {
    blocking(app, move |app, _| {
        let chats = app.state::<assistant::Chats>();
        match chat {
            Some(chat) => chats.close(&chat),
            None => chats.close_all(),
        }
        Ok(())
    })
    .await
}

#[tauri::command]
fn take_launch_files(files: State<'_, launch::LaunchFiles>) -> Vec<String> {
    std::mem::take(&mut *files.0.lock().unwrap_or_else(|e| e.into_inner()))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Must be registered first. A second launch focuses the running window
        // instead of starting another process on the same library database.
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
            // "Open with Tourmaline" while it runs: the files wait with the
            // launch files (the window may not be listening yet, e.g. while it
            // restores the session) and the window is told to take them.
            let files = launch::pdf_args(&args, Path::new(&cwd));
            if !files.is_empty() {
                if let Some(queue) = app.try_state::<launch::LaunchFiles>() {
                    queue.0.lock().unwrap_or_else(|e| e.into_inner()).extend(files);
                    let _ = app.emit("open-files", ());
                }
            }
        }))
        // tourmaline:// links from notes. A link clicked while the app runs
        // reaches it through the single-instance plugin above.
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        // Help › Check for updates: signed releases from GitHub (plugins.updater in tauri.conf.json).
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            // Installers register the scheme; a development build registers
            // itself for the current user so links can be tried.
            #[cfg(all(debug_assertions, any(windows, target_os = "linux")))]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                if let Err(e) = app.deep_link().register_all() {
                    eprintln!("Tourmaline: could not register tourmaline:// links: {e}");
                }
            }
            // TOURMALINE_DATA_DIR overrides the data folder. Development runs
            // set it because processes started by a packaged (MSIX) app, such
            // as the Claude desktop app, get AppData writes silently redirected
            // to a private copy, which splits the library in two.
            let dir = match std::env::var_os("TOURMALINE_DATA_DIR") {
                Some(dir) => PathBuf::from(dir),
                None => app.path().app_data_dir()?,
            };
            let path = dir.join("library.sqlite3");
            eprintln!("Tourmaline library database: {}", path.display());
            app.manage(Db::open(&path)?);
            app.manage(DataDir(dir));
            let cwd = std::env::current_dir().unwrap_or_default();
            let files = launch::pdf_args(&std::env::args().collect::<Vec<_>>(), &cwd);
            app.manage(launch::LaunchFiles(std::sync::Mutex::new(files)));
            app.manage(vault_index::IndexCache::default());
            app.manage(assistant::Chats::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            take_launch_files,
            open_document,
            set_text_sample,
            detach_file,
            recent_documents,
            annotated_works,
            read_pdf,
            save_position,
            get_state,
            set_state,
            list_annotations,
            create_annotation,
            import_annotations,
            imported_keys,
            repair_imported_notes,
            save_annotations_to_pdf,
            pdf_annotation_names,
            update_annotation,
            delete_annotation,
            restore_annotation,
            save_placements,
            list_categories,
            save_categories,
            save_attachment,
            read_attachment,
            check_vault,
            math_settings,
            vault_settings,
            vault_file_exists,
            read_note,
            write_note,
            export_image,
            vault_store_works,
            vault_store_modified,
            vault_store_read,
            vault_store_write,
            vault_store_set_aside,
            vault_store_attachments,
            sync_export,
            sync_foreign_files,
            sync_apply,
            sync_categories,
            sync_apply_categories,
            choose_export_file,
            forget_export_file,
            read_export_file,
            write_export_file,
            export_image_beside,
            find_block_links,
            vault_index,
            read_bibliography,
            bibliography_modified,
            link_citekey,
            locate_work,
            assistant_status,
            assistant_start,
            assistant_vault_rules,
            assistant_book,
            assistant_save_book,
            assistant_permit,
            assistant_send,
            assistant_interrupt,
            assistant_close
        ])
        .build(tauri::generate_context!())
        .expect("error while running Tourmaline")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(chats) = app.try_state::<assistant::Chats>() {
                    chats.close_all();
                }
            }
        });
}
