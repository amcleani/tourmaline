//! The library's side of sharing annotations with the vault store (phase
//! 14d): a paper as the store keeps it (src/store/workData.ts), and writing
//! what a merge with the store changed. The merge itself is the frontend's
//! (src/store/desktopSync.ts). What comes in was read from the vault, so it
//! is checked here like any other input.

use std::collections::{BTreeMap, HashSet};
use std::path::Path;

use rusqlite::{params, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};

use crate::annotations::{validate_colour, Category};
use crate::db::{now_millis, Db};
use crate::error::{Error, Result};

/// App state key: when the categories were last changed (Unix ms).
const CATEGORIES_MODIFIED: &str = "categories.modified";
/// Text samples are about 3000 characters (src/annotations/version.ts).
const MAX_SAMPLE_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StoredPlacement {
    pub page: u32,
    pub geometry: serde_json::Value,
    pub text_start: Option<i64>,
    pub text_end: Option<i64>,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pdf_ref: Option<String>,
    pub placed_at: i64,
}

/// Everything but placements.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StoredFields {
    pub id: String,
    pub kind: String,
    pub category_id: Option<String>,
    pub colour: Option<String>,
    pub note: String,
    pub quote: Option<String>,
    pub prefix: Option<String>,
    pub suffix: Option<String>,
    pub image_path: Option<String>,
    pub block_id: String,
    pub source: String,
    pub source_nm: Option<String>,
    pub created: i64,
    pub updated: i64,
    pub modified: i64,
    pub deleted: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct StoredAnnotation {
    #[serde(flatten)]
    pub fields: StoredFields,
    pub placements: BTreeMap<String, StoredPlacement>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StoredFile {
    /// Relative to the vault, forward slashes.
    pub paths: Vec<String>,
    pub page_hashes: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text_sample: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LocalWork {
    pub format: u32,
    pub id: String,
    /// The file in the vault opened last.
    pub current: String,
    pub files: BTreeMap<String, StoredFile>,
    pub annotations: Vec<StoredAnnotation>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlacementPatch {
    pub file_id: String,
    pub placement: StoredPlacement,
    /// `placed_at` when it was read; None if there was none.
    pub base: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotationPatch {
    pub annotation: StoredFields,
    /// `modified` when it was read; None if there was none.
    pub base: Option<i64>,
    /// Whether the fields differ, not only placements.
    pub fields: bool,
    pub placements: Vec<PlacementPatch>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct WorkPatch {
    pub files: BTreeMap<String, StoredFile>,
    pub annotations: Vec<AnnotationPatch>,
}

#[derive(Debug, Default, Serialize, PartialEq)]
pub struct Applied {
    pub changed: bool,
    /// Something changed since it was read and was left alone.
    pub stale: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CategoriesData {
    pub format: u32,
    pub modified: i64,
    pub categories: Vec<Category>,
}

/// A PDF's path relative to the vault (`root`, canonical), with forward
/// slashes, if it is there, inside it and not in a hidden folder (.trash).
fn vault_relative(root: &Path, path: &str) -> Option<String> {
    let real = Path::new(path).canonicalize().ok()?;
    let names: Vec<String> = real
        .strip_prefix(root)
        .ok()?
        .components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect();
    (real.is_file() && !names.iter().any(|n| n.starts_with('.'))).then(|| names.join("/"))
}

/// A path from the store made absolute, if it is a plain one to a PDF inside the vault.
fn absolute_pdf(vault: &Path, relative: &str) -> Option<String> {
    use std::path::Component;
    let rel = Path::new(relative);
    // (`:` too: a drive, or a stream of another file.)
    let plain = !relative.contains(':')
        && rel.extension().is_some_and(|e| e.eq_ignore_ascii_case("pdf"))
        && rel
            .components()
            .all(|c| matches!(c, Component::Normal(n) if !n.to_string_lossy().starts_with('.')));
    plain.then(|| rel.components().fold(vault.to_path_buf(), |p, c| p.join(c)).to_string_lossy().into_owned())
}

fn is_sha256(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn is_block_id(s: &str) -> bool {
    s.strip_prefix("hl-")
        .is_some_and(|id| id.len() == 6 && id.bytes().all(|b| b.is_ascii_digit() || b.is_ascii_lowercase()))
}

impl Db {
    /// A paper as the vault store keeps it, deleted annotations too, or None
    /// if none of its files is in the vault. A file not yet confirmed as a
    /// version of the paper (see `PreviousVersion`) is left out.
    pub fn export_work(&self, vault: &Path, work_id: &str) -> Result<Option<LocalWork>> {
        let root = vault.canonicalize()?;
        let conn = self.conn();
        let mut files = BTreeMap::new();
        let mut current = None;
        let versions: Vec<(String, Option<String>)> = conn
            .prepare(
                "SELECT sha256, text_sample FROM files
                 WHERE work_id = ?1 AND NOT (derived_from IS NOT NULL AND text_sample IS NULL)
                 ORDER BY last_opened DESC, sha256",
            )?
            .query_map([work_id], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<std::result::Result<_, _>>()?;
        let mut paths = conn.prepare("SELECT path FROM file_paths WHERE sha256 = ?1 ORDER BY last_seen DESC, path")?;
        let mut pages = conn.prepare("SELECT page, text_hash FROM file_pages WHERE file_sha256 = ?1")?;
        for (sha, text_sample) in versions {
            let seen: Vec<String> = paths.query_map([&sha], |r| r.get(0))?.collect::<std::result::Result<_, _>>()?;
            let mut inside: Vec<String> = Vec::new();
            for p in seen.iter().filter_map(|p| vault_relative(&root, p)) {
                if !inside.contains(&p) {
                    inside.push(p);
                }
            }
            if current.is_none() && !inside.is_empty() {
                current = Some(sha.clone());
            }
            let page_hashes = pages
                .query_map([&sha], |r| Ok((r.get::<_, i64>(0)?.to_string(), r.get(1)?)))?
                .collect::<std::result::Result<_, _>>()?;
            files.insert(sha, StoredFile { paths: inside, page_hashes, text_sample });
        }
        let Some(current) = current else { return Ok(None) };

        let mut placements: BTreeMap<String, BTreeMap<String, StoredPlacement>> = BTreeMap::new();
        let mut stmt = conn.prepare(
            "SELECT p.annotation_id, p.file_sha256, p.page, p.geometry, p.text_start, p.text_end, p.status,
                    p.pdf_obj_ref, p.placed_at
             FROM annotation_placements p JOIN annotations a ON a.id = p.annotation_id WHERE a.work_id = ?1",
        )?;
        let mut rows = stmt.query([work_id])?;
        while let Some(r) = rows.next()? {
            let file: String = r.get(1)?;
            if !files.contains_key(&file) {
                continue;
            }
            let geometry: String = r.get(3)?;
            let placement = StoredPlacement {
                page: r.get(2)?,
                geometry: serde_json::from_str(&geometry).map_err(|e| Error::Message(e.to_string()))?,
                text_start: r.get(4)?,
                text_end: r.get(5)?,
                status: r.get(6)?,
                pdf_ref: r.get(7)?,
                placed_at: r.get(8)?,
            };
            placements.entry(r.get(0)?).or_default().insert(file, placement);
        }
        let mut stmt = conn.prepare(
            "SELECT id, kind, category_id, colour, note_md, quote, prefix, suffix, image_path, block_id, source,
                    source_nm, created, updated, modified, deleted_at IS NOT NULL
             FROM annotations WHERE work_id = ?1 ORDER BY created, id",
        )?;
        let fields = stmt.query_map([work_id], |r| {
            Ok(StoredFields {
                id: r.get(0)?,
                kind: r.get(1)?,
                category_id: r.get(2)?,
                colour: r.get(3)?,
                note: r.get(4)?,
                quote: r.get(5)?,
                prefix: r.get(6)?,
                suffix: r.get(7)?,
                image_path: r.get(8)?,
                block_id: r.get(9)?,
                source: r.get(10)?,
                source_nm: r.get(11)?,
                created: r.get(12)?,
                updated: r.get(13)?,
                modified: r.get(14)?,
                deleted: r.get(15)?,
            })
        })?;
        let mut annotations = Vec::new();
        for f in fields {
            let fields = f?;
            let placements = placements.remove(&fields.id).unwrap_or_default();
            annotations.push(StoredAnnotation { fields, placements });
        }
        Ok(Some(LocalWork { format: 1, id: work_id.to_owned(), current, files, annotations }))
    }

    /// Which of these files the library has under another paper than `work_id`.
    pub fn foreign_files(&self, work_id: &str, file_ids: &[String]) -> Result<Vec<String>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT 1 FROM files WHERE sha256 = ?1 AND work_id != ?2")?;
        let mut out = Vec::new();
        for id in file_ids {
            if stmt.exists(params![id, work_id])? {
                out.push(id.clone());
            }
        }
        Ok(out)
    }

    /// Writes what the vault store has newer into a paper, all or nothing.
    /// An annotation another paper has, or that would take the block id or
    /// imported key of another, is left out.
    pub fn apply_work(&self, vault: &Path, work_id: &str, patch: &WorkPatch) -> Result<Applied> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let exists = tx.query_row("SELECT 1 FROM works WHERE id = ?1", [work_id], |_| Ok(())).optional()?.is_some();
        if !exists {
            return Err(Error::Message(format!("no paper {work_id}")));
        }
        let mut result = Applied::default();
        for (sha, file) in &patch.files {
            result.changed |= add_file(&tx, vault, work_id, sha, file)?;
        }
        let ours: HashSet<String> = tx
            .prepare("SELECT sha256 FROM files WHERE work_id = ?1")?
            .query_map([work_id], |r| r.get(0))?
            .collect::<std::result::Result<_, _>>()?;
        // Those already here first: one may give up an imported key that a new one takes.
        for known in [true, false] {
            for p in patch.annotations.iter().filter(|p| p.base.is_some() == known) {
                apply_annotation(&tx, work_id, &ours, p, &mut result)?;
            }
        }
        tx.commit()?;
        Ok(result)
    }

    /// The categories with the time they were last changed (0: unknown, or never).
    pub fn categories_data(&self) -> Result<CategoriesData> {
        let modified = self.get_state(CATEGORIES_MODIFIED)?.and_then(|s| s.parse().ok()).unwrap_or(0);
        Ok(CategoriesData { format: 1, modified, categories: self.list_categories()? })
    }

    /// Takes over the store's categories, if ours still have the time `base`.
    pub fn apply_categories(&self, data: &CategoriesData, base: i64) -> Result<bool> {
        self.write_categories(&data.categories, |tx| {
            if categories_modified(tx)? != base {
                return Ok(false);
            }
            set_categories_modified(tx, data.modified)?;
            Ok(true)
        })
    }
}

fn categories_modified(tx: &Transaction) -> Result<i64> {
    let text: Option<String> =
        tx.query_row("SELECT value FROM app_state WHERE key = ?1", [CATEGORIES_MODIFIED], |r| r.get(0)).optional()?;
    Ok(text.and_then(|s| s.parse().ok()).unwrap_or(0))
}

fn set_categories_modified(tx: &Transaction, modified: i64) -> Result<()> {
    tx.execute(
        "INSERT INTO app_state (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![CATEGORIES_MODIFIED, modified.to_string()],
    )?;
    Ok(())
}

/// The user changed the categories: newer than any copy of them so far.
pub fn touch_categories(tx: &Transaction) -> Result<()> {
    let modified = now_millis().max(categories_modified(tx)? + 1);
    set_categories_modified(tx, modified)
}

/// Adds a version of the paper's file this library hasn't seen (so that
/// placements on it can be kept, and it is known when opened), and page
/// hashes it lacks. A file of another paper stays as it is.
fn add_file(tx: &Transaction, vault: &Path, work_id: &str, sha: &str, file: &StoredFile) -> Result<bool> {
    if !is_sha256(sha) {
        return Ok(false);
    }
    let owner: Option<String> =
        tx.query_row("SELECT work_id FROM files WHERE sha256 = ?1", [sha], |r| r.get(0)).optional()?;
    let mut changed = false;
    if owner.is_none() {
        let paths: Vec<String> = file.paths.iter().filter_map(|p| absolute_pdf(vault, p)).collect();
        let path = paths.last().cloned().unwrap_or_default();
        let name = Path::new(&path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let sample = file.text_sample.as_ref().filter(|s| s.len() <= MAX_SAMPLE_BYTES);
        // Never opened here: its times are 0, so the files that were come first.
        tx.execute(
            "INSERT INTO files (sha256, work_id, path, name, size, origin, text_sample, first_opened, last_opened)
             VALUES (?1, ?2, ?3, ?4, 0, 'external', ?5, 0, 0)",
            params![sha, work_id, path, name, sample],
        )?;
        for p in &paths {
            tx.execute("INSERT OR IGNORE INTO file_paths (sha256, path, last_seen) VALUES (?1, ?2, 0)", params![sha, p])?;
        }
        changed = true;
    } else if owner.as_deref() != Some(work_id) {
        return Ok(false);
    }
    for (page, hash) in &file.page_hashes {
        if let Ok(page) = page.parse::<u32>() {
            changed |= tx.execute(
                "INSERT OR IGNORE INTO file_pages (file_sha256, page, text_hash) VALUES (?1, ?2, ?3)",
                params![sha, page, hash],
            )? > 0;
        }
    }
    Ok(changed)
}

fn apply_annotation(
    tx: &Transaction,
    work_id: &str,
    files: &HashSet<String>,
    patch: &AnnotationPatch,
    result: &mut Applied,
) -> Result<()> {
    let a = &patch.annotation;
    let current: Option<(String, i64)> = tx
        .query_row("SELECT work_id, modified FROM annotations WHERE id = ?1", [&a.id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    if current.as_ref().is_some_and(|(owner, _)| owner != work_id) {
        return Ok(());
    }
    if current.as_ref().map(|c| c.1) != patch.base {
        result.stale = true;
        return Ok(());
    }
    if patch.fields {
        if !write_fields(tx, work_id, a, current.is_some())? {
            return Ok(());
        }
        result.changed = true;
    }
    for p in patch.placements.iter().filter(|p| files.contains(&p.file_id)) {
        let at: Option<i64> = tx
            .query_row(
                "SELECT placed_at FROM annotation_placements WHERE annotation_id = ?1 AND file_sha256 = ?2",
                params![a.id, p.file_id],
                |r| r.get(0),
            )
            .optional()?;
        if at != p.base {
            result.stale = true;
            continue;
        }
        let q = &p.placement;
        tx.execute(
            "INSERT OR REPLACE INTO annotation_placements
                (annotation_id, file_sha256, page, geometry, text_start, text_end, status, pdf_obj_ref, placed_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                a.id,
                p.file_id,
                q.page,
                q.geometry.to_string(),
                q.text_start,
                q.text_end,
                q.status,
                q.pdf_ref,
                q.placed_at
            ],
        )?;
        result.changed = true;
    }
    Ok(())
}

/// Writes an annotation's fields; false if it can't be kept beside the others.
fn write_fields(tx: &Transaction, work_id: &str, a: &StoredFields, known: bool) -> Result<bool> {
    crate::vault_store::check_id(&a.id)?;
    if !is_block_id(&a.block_id) {
        return Err(Error::Message(format!("invalid block id {:?}", a.block_id)));
    }
    if let Some(c) = &a.colour {
        validate_colour(c)?;
    }
    let taken: bool = tx.query_row(
        "SELECT EXISTS (SELECT 1 FROM annotations
                        WHERE id != ?1 AND (block_id = ?2 OR (work_id = ?3 AND source_nm = ?4)))",
        params![a.id, a.block_id, work_id, a.source_nm],
        |r| r.get(0),
    )?;
    if taken {
        return Ok(false);
    }
    if let Some(category) = &a.category_id {
        // A category not seen yet: kept without a name, so it isn't listed
        // (see list_categories), until the store's categories bring it.
        tx.execute(
            "INSERT OR IGNORE INTO categories (id, name, colour, callout, hotkey, sort_order, deleted_at)
             VALUES (?1, '', '#9e9e9e', 'quote', NULL, 1000000, ?2)",
            params![category, now_millis()],
        )?;
    }
    // Pictures are always at the same place; the store only says whether there is one.
    let image = a.image_path.as_ref().map(|_| format!("attachments/{}.png", a.id));
    let sql = if known {
        "UPDATE annotations SET kind = ?3, category_id = ?4, colour = ?5, note_md = ?6, quote = ?7, prefix = ?8,
                suffix = ?9, image_path = ?10, block_id = ?11, source = ?12, source_nm = ?13, created = ?14,
                updated = ?15, modified = ?16,
                deleted_at = CASE WHEN ?17 THEN COALESCE(deleted_at, ?16) END
         WHERE id = ?1 AND work_id = ?2"
    } else {
        "INSERT INTO annotations (id, work_id, kind, category_id, colour, note_md, quote, prefix, suffix, image_path,
                                  block_id, source, source_nm, created, updated, modified, deleted_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, CASE WHEN ?17 THEN ?16 END)"
    };
    tx.execute(
        sql,
        params![
            a.id,
            work_id,
            a.kind,
            a.category_id,
            a.colour,
            a.note,
            a.quote,
            a.prefix,
            a.suffix,
            image,
            a.block_id,
            a.source,
            a.source_nm,
            a.created,
            a.updated,
            a.modified,
            a.deleted
        ],
    )?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::annotations::tests::highlight;
    use crate::annotations::AnnotationEdit;
    use crate::library::{DocumentInfo, FileKey};
    use std::path::PathBuf;

    const THEIR_ID: &str = "0db206d2-b7c8-4581-8c69-afd66874b05b";

    struct Fixture {
        db: Db,
        vault: tempfile::TempDir,
    }

    fn sha(c: char) -> String {
        std::iter::repeat_n(c, 64).collect()
    }

    impl Fixture {
        fn new() -> Self {
            let vault = tempfile::tempdir().unwrap();
            std::fs::create_dir(vault.path().join("Library")).unwrap();
            Self { db: Db::in_memory().unwrap(), vault }
        }
        fn path(&self) -> &Path {
            self.vault.path()
        }
        /// Opens a file of the vault (created if need be) as one with this hash.
        fn open(&self, sha: &str, relative: &str, t: i64) -> DocumentInfo {
            let path: PathBuf = self.path().join(relative);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, "pdf").unwrap();
            let path = path.to_string_lossy().into_owned();
            self.db.record_open(&FileKey { sha256: sha, path: &path, name: "x.pdf", size: 3 }, t).unwrap()
        }
        fn export(&self, work: &str) -> LocalWork {
            self.db.export_work(self.path(), work).unwrap().unwrap()
        }
        fn apply(&self, work: &str, files: &[(&str, StoredFile)], annotations: Vec<AnnotationPatch>) -> Applied {
            let files = files.iter().map(|(s, f)| (s.to_string(), f.clone())).collect();
            self.db.apply_work(self.path(), work, &WorkPatch { files, annotations }).unwrap()
        }
    }

    fn theirs(file: &str) -> AnnotationPatch {
        let annotation = StoredFields {
            id: THEIR_ID.into(),
            kind: "highlight".into(),
            category_id: Some("default-1".into()),
            colour: None,
            note: "from Obsidian".into(),
            quote: Some("q".into()),
            prefix: None,
            suffix: None,
            image_path: None,
            block_id: "hl-abc123".into(),
            source: "tourmaline".into(),
            source_nm: None,
            created: 5,
            updated: 6,
            modified: 7,
            deleted: false,
        };
        let placement = StoredPlacement {
            page: 1,
            geometry: serde_json::json!({ "rects": [[1, 10.5, 20, 30, 584.0809426229508]] }),
            text_start: Some(1),
            text_end: Some(2),
            status: "exact".into(),
            pdf_ref: None,
            placed_at: 5,
        };
        AnnotationPatch {
            annotation,
            base: None,
            fields: true,
            placements: vec![PlacementPatch { file_id: file.into(), placement, base: None }],
        }
    }

    #[test]
    fn exports_only_papers_in_the_vault_with_everything_the_store_keeps() {
        let f = Fixture::new();
        let a = sha('a');
        let doc = f.open(&a, "Library/a.pdf", 1);
        f.db.set_text_sample(&a, "sample").unwrap();
        let kept = f.db.create_annotation(&highlight(&doc.work_id, &a, 0)).unwrap();
        let gone = f.db.create_annotation(&highlight(&doc.work_id, &a, 1)).unwrap();
        f.db.delete_annotation(&gone.id).unwrap();
        let w = f.export(&doc.work_id);
        assert_eq!(w.current, a);
        assert_eq!(w.files[&a].paths, ["Library/a.pdf"]);
        assert_eq!(w.files[&a].text_sample.as_deref(), Some("sample"));
        assert_eq!(w.files[&a].page_hashes["0"], "hash0");
        let find = |id: &str| w.annotations.iter().find(|x| x.fields.id == id).unwrap();
        assert!(!find(&kept.id).fields.deleted);
        assert!(find(&gone.id).fields.deleted && find(&gone.id).fields.modified > 0);
        assert_eq!(find(&kept.id).placements[&a].page, 0);

        // Outside the vault, in its trash, or no longer there: not shared.
        let outside = tempfile::tempdir().unwrap();
        let path = outside.path().join("b.pdf");
        std::fs::write(&path, "pdf").unwrap();
        let path = path.to_string_lossy().into_owned();
        let b = f.db.record_open(&FileKey { sha256: &sha('b'), path: &path, name: "b.pdf", size: 3 }, 1).unwrap();
        assert_eq!(f.db.export_work(f.path(), &b.work_id).unwrap(), None);
        let trashed = f.open(&sha('c'), ".trash/c.pdf", 1);
        assert_eq!(f.db.export_work(f.path(), &trashed.work_id).unwrap(), None);
        std::fs::remove_file(f.path().join("Library/a.pdf")).unwrap();
        assert_eq!(f.db.export_work(f.path(), &doc.work_id).unwrap(), None);
    }

    #[test]
    fn leaves_out_a_version_not_yet_confirmed() {
        let f = Fixture::new();
        let (a, b) = (sha('a'), sha('b'));
        let doc = f.open(&a, "Library/a.pdf", 1);
        f.db.set_text_sample(&a, "one").unwrap();
        assert_eq!(f.open(&b, "Library/a.pdf", 2).work_id, doc.work_id);
        assert_eq!(f.export(&doc.work_id).files.keys().collect::<Vec<_>>(), [&a]);
        f.db.set_text_sample(&b, "two").unwrap();
        let w = f.export(&doc.work_id);
        assert_eq!(w.files.len(), 2);
        assert_eq!(w.current, b);
    }

    #[test]
    fn takes_in_an_annotation_and_gives_back_exactly_the_same() {
        let f = Fixture::new();
        let a = sha('a');
        let doc = f.open(&a, "Library/a.pdf", 1);
        let p = theirs(&a);
        assert_eq!(f.apply(&doc.work_id, &[], vec![p.clone()]), Applied { changed: true, stale: false });
        let w = f.export(&doc.work_id);
        assert_eq!(w.annotations[0].fields, p.annotation);
        assert_eq!(w.annotations[0].placements[&a], p.placements[0].placement);
        let listed = f.db.list_annotations(&doc.work_id, &a).unwrap();
        assert_eq!(listed[0].note, "from Obsidian");
        assert_eq!(listed[0].updated, 6, "when the user changed it, not when it came");

        // Deleted there, then restored.
        let mut gone = p.clone();
        gone.annotation.deleted = true;
        gone.annotation.modified = 9;
        gone.base = Some(7);
        gone.placements.clear();
        assert!(f.apply(&doc.work_id, &[], vec![gone.clone()]).changed);
        assert!(f.db.list_annotations(&doc.work_id, &a).unwrap().is_empty());
        gone.annotation.deleted = false;
        gone.annotation.modified = 10;
        gone.base = Some(9);
        f.apply(&doc.work_id, &[], vec![gone]);
        assert_eq!(f.db.list_annotations(&doc.work_id, &a).unwrap().len(), 1);
    }

    #[test]
    fn leaves_alone_what_changed_since_it_was_read() {
        let f = Fixture::new();
        let a = sha('a');
        let doc = f.open(&a, "Library/a.pdf", 1);
        f.apply(&doc.work_id, &[], vec![theirs(&a)]);
        let edit = AnnotationEdit { category_id: None, colour: None, note: "mine".into() };
        f.db.update_annotation(THEIR_ID, &a, &edit).unwrap();
        let mut late = theirs(&a);
        late.base = Some(7);
        late.annotation.modified = 8;
        late.annotation.note = "theirs".into();
        assert_eq!(f.apply(&doc.work_id, &[], vec![late]), Applied { changed: false, stale: true });
        assert_eq!(f.db.list_annotations(&doc.work_id, &a).unwrap()[0].note, "mine");
    }

    #[test]
    fn every_change_is_newer_than_the_last_even_by_a_clock_behind() {
        let f = Fixture::new();
        let a = sha('a');
        let doc = f.open(&a, "Library/a.pdf", 1);
        let ahead = now_millis() + 3_600_000;
        let mut p = theirs(&a);
        p.annotation.modified = ahead;
        f.apply(&doc.work_id, &[], vec![p]);
        let modified = || f.export(&doc.work_id).annotations[0].fields.modified;
        let edit = AnnotationEdit { category_id: None, colour: None, note: "mine".into() };
        f.db.update_annotation(THEIR_ID, &a, &edit).unwrap();
        assert_eq!(modified(), ahead + 1);
        f.db.delete_annotation(THEIR_ID).unwrap();
        assert_eq!(modified(), ahead + 2);
        f.db.delete_annotation(THEIR_ID).unwrap();
        assert_eq!(modified(), ahead + 2, "already deleted: no change");
        f.db.restore_annotation(THEIR_ID, &a).unwrap();
        assert_eq!(modified(), ahead + 3);
        f.db.set_annotation_image(THEIR_ID, "attachments/x.png").unwrap();
        assert_eq!(modified(), ahead + 4);
    }

    #[test]
    fn adds_versions_first_seen_in_obsidian() {
        let f = Fixture::new();
        let (a, b) = (sha('a'), sha('b'));
        let doc = f.open(&a, "Library/a.pdf", 1);
        let file = StoredFile {
            paths: vec!["../../evil.pdf".into(), "C:/x.pdf".into(), "Library/notes.md".into(), "Library/a.pdf".into()],
            page_hashes: BTreeMap::from([("1".into(), "h".into()), ("x".into(), "h".into())]),
            text_sample: Some("sample".into()),
        };
        f.apply(&doc.work_id, &[(&b, file.clone()), ("not-a-hash", file)], vec![theirs(&b)]);
        assert_eq!(f.db.count("files").unwrap(), 2);
        assert_eq!(f.db.count("file_paths").unwrap(), 2, "only the path in the vault");
        // Placed on it, so the open version can re-anchor from there.
        let list = f.db.list_annotations(&doc.work_id, &a).unwrap();
        assert_eq!(list[0].fallback.as_ref().unwrap().page_hash.as_deref(), Some("h"));
        // Opening it later: the same paper, without asking.
        let opened = f.open(&b, "Library/a.pdf", 9);
        assert_eq!(opened.work_id, doc.work_id);
        assert_eq!(opened.previous_version, None);
        assert_eq!(opened.size, 3);
    }

    #[test]
    fn keeps_papers_and_their_annotations_apart() {
        let f = Fixture::new();
        let (a, b) = (sha('a'), sha('b'));
        let one = f.open(&a, "Library/a.pdf", 1);
        let two = f.open(&b, "Library/b.pdf", 1);
        f.apply(&two.work_id, &[], vec![theirs(&b)]);
        assert_eq!(f.db.foreign_files(&one.work_id, &[a.clone(), b.clone(), sha('c')]).unwrap(), [b.as_str()]);
        // Another paper's annotation, or one placed on its file, changes nothing.
        assert_eq!(f.apply(&one.work_id, &[], vec![theirs(&a)]), Applied::default());
        assert!(f.db.list_annotations(&one.work_id, &a).unwrap().is_empty());
        // Nor does one that would take another's block id.
        let mut copy = theirs(&a);
        copy.annotation.id = "11111111-1111-4111-8111-111111111111".into();
        assert_eq!(f.apply(&one.work_id, &[], vec![copy]), Applied::default());
    }

    #[test]
    fn an_imported_key_moves_from_one_annotation_to_another() {
        let f = Fixture::new();
        let a = sha('a');
        let doc = f.open(&a, "Library/a.pdf", 1);
        let imported = crate::annotations::NewAnnotation {
            source_nm: Some("nm:okular-1".into()),
            created: Some(42),
            ..highlight(&doc.work_id, &a, 0)
        };
        f.db.import_annotations(&[imported]).unwrap();
        let own = f.export(&doc.work_id).annotations.remove(0).fields;
        let give_up = AnnotationPatch {
            base: Some(own.modified),
            annotation: StoredFields { source_nm: None, deleted: true, modified: own.modified + 1, ..own },
            fields: true,
            placements: vec![],
        };
        let mut take = theirs(&a);
        take.annotation.source = "imported".into();
        take.annotation.source_nm = Some("nm:okular-1".into());
        assert_eq!(f.apply(&doc.work_id, &[], vec![take, give_up]), Applied { changed: true, stale: false });
        let list = f.db.list_annotations(&doc.work_id, &a).unwrap();
        assert_eq!(list.iter().map(|x| x.id.as_str()).collect::<Vec<_>>(), [THEIR_ID]);
    }

    #[test]
    fn a_bad_annotation_leaves_the_library_as_it_was() {
        let f = Fixture::new();
        let a = sha('a');
        let doc = f.open(&a, "Library/a.pdf", 1);
        let with = |change: fn(&mut AnnotationPatch)| {
            let mut p = theirs(&a);
            change(&mut p);
            f.db.apply_work(f.path(), &doc.work_id, &WorkPatch { files: BTreeMap::new(), annotations: vec![p] })
        };
        assert!(with(|p| p.annotation.id = "../x".into()).is_err());
        assert!(with(|p| p.annotation.block_id = "hl-a\n%% x".into()).is_err());
        assert!(with(|p| p.annotation.colour = Some("red".into())).is_err());
        assert!(with(|p| p.annotation.kind = "other".into()).is_err());
        assert!(with(|p| p.placements[0].placement.status = "lost".into()).is_err());
        assert_eq!(f.db.count("annotations").unwrap(), 0);
    }

    #[test]
    fn categories_follow_the_newer_list() {
        let f = Fixture::new();
        let a = sha('a');
        let doc = f.open(&a, "Library/a.pdf", 1);
        let mut data = f.db.categories_data().unwrap();
        assert_eq!(data.modified, 0);
        // An annotation in a category that isn't here yet: not listed until it is.
        let mut p = theirs(&a);
        p.annotation.category_id = Some("mine".into());
        f.apply(&doc.work_id, &[], vec![p]);
        assert_eq!(f.db.list_categories().unwrap().len(), 5);
        assert_eq!(f.export(&doc.work_id).annotations[0].fields.category_id.as_deref(), Some("mine"));

        data.categories.push(Category {
            id: "mine".into(),
            name: "Mine".into(),
            colour: "#123456".into(),
            callout: "quote".into(),
            hotkey: Some(9),
            deleted: false,
        });
        data.modified = now_millis() + 1_000_000;
        assert!(f.db.apply_categories(&data, 0).unwrap());
        assert_eq!(f.db.categories_data().unwrap(), data);
        assert!(!f.db.apply_categories(&data, 0).unwrap(), "changed since");
        // The user's next change is newer still.
        f.db.save_categories(&data.categories).unwrap();
        assert_eq!(f.db.categories_data().unwrap().modified, data.modified + 1);
    }
}
