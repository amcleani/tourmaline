//! The vault's annotation store, `<vault>/.tourmaline/`, which the Obsidian
//! plugin keeps and this app shares (phase 14d). What its files mean and how
//! copies are merged is the frontend's business (src/store/); here are only
//! the file operations, on fixed names the page can't choose: a work, or what
//! was exported of it, by its id, the categories, the export settings, a
//! picture by its annotation's id. Writes are whole
//! (temp file and rename), and links (symlinks, junctions) are refused, so
//! nothing outside that folder is ever read or written.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::documents::write_synced;
use crate::error::{Error, Result};

const ROOT: &str = ".tourmaline";
const WORKS: &str = "works";
const EXPORTS: &str = "exports";
const ATTACHMENTS: &str = "attachments";
/// Store files bigger than this are refused, read or written.
const MAX_JSON_BYTES: u64 = 64 * 1024 * 1024;
const MAX_IMAGE_BYTES: u64 = 64 * 1024 * 1024;
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";

/// A JSON file of the store.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Entry {
    Work { id: String },
    /// What was last exported of a work.
    Exports { id: String },
    Categories,
    ExportSettings,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WorkFile {
    pub id: String,
    /// Unix milliseconds.
    pub modified: i64,
}

/// Ids name files, so only UUIDs in their usual lower-case form will do.
pub fn check_id(id: &str) -> Result<()> {
    match uuid::Uuid::parse_str(id) {
        Ok(u) if u.hyphenated().to_string() == id => Ok(()),
        _ => Err(Error::Message(format!("invalid id {id:?}"))),
    }
}

/// None if nothing is there; refuses a link, wherever it leads.
fn plain_metadata(path: &Path) -> Result<Option<std::fs::Metadata>> {
    match std::fs::symlink_metadata(path) {
        // (On Windows this includes junctions.)
        Ok(m) if m.file_type().is_symlink() => Err(Error::Message(format!(
            "{} is a link; Tourmaline keeps its annotations only inside the vault",
            path.display()
        ))),
        Ok(m) => Ok(Some(m)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

/// The store's folder, or one in it, as a real folder inside the vault;
/// created if asked to, None if it isn't there.
fn folder(vault: &Path, sub: Option<&str>, create: bool) -> Result<Option<PathBuf>> {
    crate::vault::check_vault(vault)?;
    let mut dir = vault.canonicalize()?;
    for name in std::iter::once(ROOT).chain(sub) {
        dir.push(name);
        match plain_metadata(&dir)? {
            Some(m) if m.is_dir() => {}
            Some(_) => return Err(Error::Message(format!("{} is not a folder", dir.display()))),
            None if create => std::fs::create_dir(&dir).or_else(|e| match e.kind() {
                std::io::ErrorKind::AlreadyExists => Ok(()),
                _ => Err(e),
            })?,
            None => return Ok(None),
        }
    }
    Ok(Some(dir))
}

/// Where an entry is (its folder created if asked to); None if its folder isn't there.
fn entry_path(vault: &Path, entry: &Entry, create: bool) -> Result<Option<PathBuf>> {
    let (sub, name) = match entry {
        Entry::Work { id } | Entry::Exports { id } => {
            check_id(id)?;
            let sub = if matches!(entry, Entry::Work { .. }) { WORKS } else { EXPORTS };
            (Some(sub), format!("{id}.json"))
        }
        Entry::Categories => (None, "categories.json".to_owned()),
        Entry::ExportSettings => (None, "export-settings.json".to_owned()),
    };
    Ok(folder(vault, sub, create)?.map(|d| d.join(name)))
}

fn file_metadata(path: &Path, max: u64) -> Result<Option<std::fs::Metadata>> {
    match plain_metadata(path)? {
        Some(m) if !m.is_file() => Err(Error::Message(format!("{} is not a file", path.display()))),
        Some(m) if m.len() > max => Err(Error::Message(format!("{} is too large", path.display()))),
        other => Ok(other),
    }
}

/// An entry's text; None if it isn't there. Bytes that aren't UTF-8 are
/// replaced, so a damaged file is found damaged rather than failing here.
pub fn read(vault: &Path, entry: &Entry) -> Result<Option<String>> {
    let Some(path) = entry_path(vault, entry, false)? else { return Ok(None) };
    if file_metadata(&path, MAX_JSON_BYTES)?.is_none() {
        return Ok(None);
    }
    match std::fs::read(&path) {
        Ok(bytes) => Ok(Some(String::from_utf8_lossy(&bytes).into_owned())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

/// When an entry last changed (Unix ms); None if it isn't there.
pub fn modified(vault: &Path, entry: &Entry) -> Result<Option<i64>> {
    let Some(path) = entry_path(vault, entry, false)? else { return Ok(None) };
    Ok(file_metadata(&path, u64::MAX)?.map(|m| crate::vault::modified_millis(&m)))
}

/// The works in the store.
pub fn list_works(vault: &Path) -> Result<Vec<WorkFile>> {
    let Some(dir) = folder(vault, Some(WORKS), false)? else { return Ok(vec![]) };
    let mut out = Vec::new();
    for entry in std::fs::read_dir(dir)?.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(id) = name.strip_suffix(".json").filter(|id| check_id(id).is_ok()) else { continue };
        // (The same call as `modified`, so the two agree on when a file changed.)
        let Ok(Some(meta)) = file_metadata(&entry.path(), u64::MAX) else { continue };
        out.push(WorkFile { id: id.to_owned(), modified: crate::vault::modified_millis(&meta) });
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(out)
}

/// Writes an entry whole. It must be what its name says: a JSON object, a
/// work's (or its exports') with the id it is stored under.
pub fn write(vault: &Path, entry: &Entry, text: &str) -> Result<()> {
    if text.len() as u64 > MAX_JSON_BYTES {
        return Err(Error::Message("too much to store in the vault".into()));
    }
    let json: serde_json::Value = serde_json::from_str(text).map_err(|e| Error::Message(format!("not JSON: {e}")))?;
    let fits = match entry {
        Entry::Work { id } => json.get("id").and_then(|v| v.as_str()) == Some(id),
        Entry::Exports { id } => {
            json.get("id").and_then(|v| v.as_str()) == Some(id) && json.get("notes").is_some_and(|n| n.is_object())
        }
        Entry::ExportSettings => json.get("settings").is_some_and(|s| s.is_object()),
        Entry::Categories => json.get("categories").is_some_and(|c| c.is_array()),
    };
    if !fits {
        return Err(Error::Message("not a Tourmaline file".into()));
    }
    let path = entry_path(vault, entry, true)?.expect("created");
    file_metadata(&path, u64::MAX)?;
    write_synced(&path, text.as_bytes())
}

/// Renames a damaged entry to `<name>.damaged-<stamp>`, never over another file.
pub fn set_aside(vault: &Path, entry: &Entry, stamp: u64) -> Result<()> {
    let Some(path) = entry_path(vault, entry, false)? else { return Ok(()) };
    if file_metadata(&path, u64::MAX)?.is_none() {
        return Ok(());
    }
    let mut name = path.file_name().expect("an entry's name").to_os_string();
    name.push(format!(".damaged-{stamp}"));
    let aside = path.with_file_name(name);
    if plain_metadata(&aside)?.is_some() {
        return Err(Error::Message(format!("{} exists already", aside.display())));
    }
    Ok(std::fs::rename(path, aside)?)
}

fn read_png(path: &Path) -> Result<Option<Vec<u8>>> {
    if file_metadata(path, MAX_IMAGE_BYTES)?.is_none() {
        return Ok(None);
    }
    let bytes = std::fs::read(path)?;
    // Half written, or not a picture: as if it weren't there (yet).
    Ok(bytes.starts_with(PNG).then_some(bytes))
}

/// Copies the pictures of these annotations to whichever of the app's
/// attachments folder (`local`) and the store lacks them. One that can't be
/// copied doesn't keep the others from it; the first error is returned.
pub fn exchange_attachments(vault: &Path, local: &Path, ids: &[String]) -> Result<()> {
    let mut failed = None;
    for id in ids {
        if let Err(e) = exchange_attachment(vault, local, id) {
            failed.get_or_insert(e);
        }
    }
    failed.map_or(Ok(()), Err)
}

fn exchange_attachment(vault: &Path, local: &Path, id: &str) -> Result<()> {
    check_id(id)?;
    let name = format!("{id}.png");
    let own = local.join(&name);
    let shared = folder(vault, Some(ATTACHMENTS), false)?.map(|d| d.join(&name));
    let have = own.is_file();
    let stored = match &shared {
        Some(path) => file_metadata(path, MAX_IMAGE_BYTES)?.is_some(),
        None => false,
    };
    if have && !stored {
        if let Some(png) = read_png(&own)? {
            write_synced(&folder(vault, Some(ATTACHMENTS), true)?.expect("created").join(&name), &png)?;
        }
    } else if let (false, Some(path)) = (have, shared) {
        if let Some(png) = read_png(&path)? {
            write_synced(&own, &png)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    const ID: &str = "8df0202d-3be0-1eaf-5987-04cbf370775d";

    fn vault() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join(".obsidian")).unwrap();
        dir
    }
    fn work(id: &str) -> Entry {
        Entry::Work { id: id.into() }
    }
    /// A link to a folder: a junction on Windows (which needs no privilege).
    fn link_folder(link: &Path, target: &Path) {
        #[cfg(windows)]
        {
            // (mklink takes a forward slash for an option.)
            let plain = |p: &Path| p.components().collect::<PathBuf>();
            let made = std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .args([plain(link), plain(target)])
                .output()
                .unwrap();
            assert!(made.status.success());
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, link).unwrap();
    }

    #[test]
    fn writes_reads_lists_and_sets_aside() {
        let dir = vault();
        let v = dir.path();
        assert_eq!(read(v, &work(ID)).unwrap(), None);
        assert_eq!(modified(v, &Entry::Categories).unwrap(), None);
        assert_eq!(list_works(v).unwrap(), vec![]);
        assert!(!v.join(".tourmaline").exists(), "looking creates nothing");

        let text = format!(r#"{{"id":"{ID}"}}"#);
        write(v, &work(ID), &text).unwrap();
        assert_eq!(read(v, &work(ID)).unwrap().as_deref(), Some(text.as_str()));
        write(v, &Entry::Categories, r#"{"categories":[]}"#).unwrap();
        // Conflicting copies, temporary files and the like aren't works.
        fs::write(v.join(".tourmaline/works/x (conflict).json"), "{}").unwrap();
        fs::write(v.join(".tourmaline/works/9DF0202D-3BE0-1EAF-5987-04CBF370775D.json"), "{}").unwrap();
        let listed = list_works(v).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(Some(listed[0].modified), modified(v, &work(ID)).unwrap());

        set_aside(v, &work(ID), 7).unwrap();
        assert_eq!(read(v, &work(ID)).unwrap(), None);
        assert!(v.join(format!(".tourmaline/works/{ID}.json.damaged-7")).exists());
        write(v, &work(ID), &text).unwrap();
        assert!(set_aside(v, &work(ID), 7).is_err(), "never over another");
    }

    #[test]
    fn keeps_what_was_exported_beside_the_works() {
        let dir = vault();
        let v = dir.path();
        let entry: Entry = serde_json::from_value(serde_json::json!({ "kind": "exports", "id": ID })).unwrap();
        let settings: Entry = serde_json::from_value(serde_json::json!({ "kind": "exportSettings" })).unwrap();
        assert_eq!(read(v, &entry).unwrap(), None);
        assert!(write(v, &entry, &format!(r#"{{"id":"{ID}"}}"#)).is_err(), "no notes");
        assert!(write(v, &entry, r#"{"id":"another","notes":{}}"#).is_err());
        assert!(write(v, &Entry::Exports { id: "../works/x".into() }, r#"{"id":"../works/x","notes":{}}"#).is_err());
        assert!(write(v, &settings, r#"{"settings":[]}"#).is_err());
        assert!(!v.join(".tourmaline").exists());

        let text = format!(r#"{{"id":"{ID}","notes":{{}}}}"#);
        write(v, &entry, &text).unwrap();
        write(v, &settings, r#"{"settings":{}}"#).unwrap();
        assert_eq!(fs::read_to_string(v.join(format!(".tourmaline/exports/{ID}.json"))).unwrap(), text);
        assert!(v.join(".tourmaline/export-settings.json").is_file());
        assert_eq!(list_works(v).unwrap(), vec![], "not a work");
        set_aside(v, &entry, 3).unwrap();
        assert_eq!(read(v, &entry).unwrap(), None);
    }

    #[test]
    fn writes_only_its_own_kind_of_file_under_its_own_names() {
        let dir = vault();
        let v = dir.path();
        for id in [
            "../../x",
            "x",
            "",
            "..",
            "8DF0202D-3BE0-1EAF-5987-04CBF370775D",
            "8df0202d3be01eaf598704cbf370775d",
            "{8df0202d-3be0-1eaf-5987-04cbf370775d}",
        ] {
            let text = format!(r#"{{"id":{}}}"#, serde_json::to_string(id).unwrap());
            assert!(write(v, &work(id), &text).is_err(), "{id}");
            assert!(read(v, &work(id)).is_err(), "{id}");
            assert!(set_aside(v, &work(id), 1).is_err(), "{id}");
            assert!(exchange_attachments(v, v, &[id.into()]).is_err(), "{id}");
        }
        assert!(write(v, &work(ID), "not json").is_err());
        assert!(write(v, &work(ID), r#"{"id":"another"}"#).is_err());
        assert!(write(v, &Entry::Categories, "[]").is_err());
        assert!(!v.join(".tourmaline").exists());
        // Not a vault: nothing is made there.
        let other = tempfile::tempdir().unwrap();
        assert!(write(other.path(), &Entry::Categories, r#"{"categories":[]}"#).is_err());
        assert_eq!(fs::read_dir(other.path()).unwrap().count(), 0);
    }

    #[test]
    fn refuses_folders_that_lead_elsewhere() {
        let outside = tempfile::tempdir().unwrap();
        fs::create_dir(outside.path().join("works")).unwrap();
        fs::write(outside.path().join(format!("works/{ID}.json")), "{}").unwrap();
        let text = format!(r#"{{"id":"{ID}"}}"#);

        let dir = vault();
        link_folder(&dir.path().join(".tourmaline"), outside.path());
        assert!(write(dir.path(), &work(ID), &text).is_err());
        assert!(read(dir.path(), &work(ID)).is_err());
        assert!(list_works(dir.path()).is_err());

        // Nor one inside it, even to another folder of the vault.
        let dir = vault();
        fs::create_dir(dir.path().join(".tourmaline")).unwrap();
        link_folder(&dir.path().join(".tourmaline/works"), &dir.path().join(".obsidian"));
        link_folder(&dir.path().join(".tourmaline/attachments"), outside.path());
        assert!(write(dir.path(), &work(ID), &text).is_err());
        let local = tempfile::tempdir().unwrap();
        fs::write(local.path().join(format!("{ID}.png")), PNG).unwrap();
        assert!(exchange_attachments(dir.path(), local.path(), &[ID.into()]).is_err());
        assert_eq!(fs::read_dir(dir.path().join(".obsidian")).unwrap().count(), 0);
        assert_eq!(fs::read_to_string(outside.path().join(format!("works/{ID}.json"))).unwrap(), "{}");
        assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 1);
    }

    #[test]
    fn copies_pictures_to_the_side_that_lacks_them() {
        let dir = vault();
        let local = tempfile::tempdir().unwrap();
        let other = "0db206d2-b7c8-4581-8c69-afd66874b05b";
        let store = dir.path().join(".tourmaline/attachments");
        let png = [PNG, b"mine"].concat();
        fs::write(local.path().join(format!("{ID}.png")), &png).unwrap();
        exchange_attachments(dir.path(), local.path(), &[ID.into(), other.into()]).unwrap();
        assert_eq!(fs::read(store.join(format!("{ID}.png"))).unwrap(), png);

        // Half written so far: not taken for the picture.
        fs::write(store.join(format!("{other}.png")), b"\x89PN").unwrap();
        exchange_attachments(dir.path(), local.path(), &[other.into()]).unwrap();
        assert!(!local.path().join(format!("{other}.png")).exists());
        let theirs = [PNG, b"theirs"].concat();
        fs::write(store.join(format!("{other}.png")), &theirs).unwrap();
        exchange_attachments(dir.path(), local.path(), &[other.into()]).unwrap();
        assert_eq!(fs::read(local.path().join(format!("{other}.png"))).unwrap(), theirs);
    }
}
