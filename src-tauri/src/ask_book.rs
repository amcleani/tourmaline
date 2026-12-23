//! The text of a document too long to send whole (Ask, phase 15d): one file a
//! page in a folder of ours, which Claude Code can search and read.

use std::path::{Path, PathBuf};

use crate::error::{Error, Result};

/// Folders kept; the one used longest ago goes first.
const KEPT: usize = 5;
const MAX_PAGES: usize = 20_000;
const MAX_BYTES: usize = 100 * 1024 * 1024;

/// Whether this is a name we give: the file's SHA-256, and how it was read.
fn is_name(name: &str) -> bool {
    let (hash, how) = name.split_once('-').unwrap_or((name, "x"));
    hash.len() == 64
        && hash.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        && (1..=20).contains(&how.len())
        && how.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

/// The folder of a document's pages, if they were all written.
pub fn find(dir: &Path, name: &str) -> Result<Option<PathBuf>> {
    if !is_name(name) {
        return Err(Error::Message("not a document's name".into()));
    }
    let folder = dir.join(name);
    if !folder.is_dir() {
        return Ok(None);
    }
    // Making a file in it sets the time `prune` goes by.
    let touch = folder.join(format!("used-{}", uuid::Uuid::new_v4()));
    if std::fs::write(&touch, "").is_ok() {
        let _ = std::fs::remove_file(&touch);
    }
    Ok(Some(folder))
}

/// Writes a document's pages, `page-0001.txt` and so on, and returns their folder.
pub fn save(dir: &Path, name: &str, pages: &[String]) -> Result<PathBuf> {
    if let Some(folder) = find(dir, name)? {
        return Ok(folder);
    }
    if pages.len() > MAX_PAGES || pages.iter().map(String::len).sum::<usize>() > MAX_BYTES {
        return Err(Error::Message("the document is too long".into()));
    }
    // Under another name until it is whole.
    std::fs::create_dir_all(dir)?;
    let part = dir.join(format!("part-{}", uuid::Uuid::new_v4()));
    let written = (|| {
        std::fs::create_dir(&part)?;
        for (i, text) in pages.iter().enumerate() {
            std::fs::write(part.join(format!("page-{:04}.txt", i + 1)), text)?;
        }
        std::fs::rename(&part, dir.join(name))
    })();
    if let Err(e) = written {
        let _ = std::fs::remove_dir_all(&part);
        // Another window's or chat's may have got there first.
        return find(dir, name)?.ok_or_else(|| e.into());
    }
    prune(dir, name);
    Ok(dir.join(name))
}

/// Removes the documents' folders used longest ago. Each is renamed first: that
/// fails for one a process works in (on Windows), which then stays whole.
fn prune(dir: &Path, except: &str) {
    // What a crash left half done.
    let old = |e: &std::fs::DirEntry| {
        let time = e.metadata().and_then(|m| m.modified()).ok();
        time.and_then(|t| t.elapsed().ok()).is_some_and(|age| age.as_secs() > 24 * 60 * 60)
    };
    let left = |name: &str| ["part-", "gone-"].iter().any(|p| name.strip_prefix(p).is_some_and(|id| uuid::Uuid::parse_str(id).is_ok()));
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        if e.file_name().to_str().is_some_and(left) && old(&e) {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut folders: Vec<_> = entries
        .flatten()
        .filter(|e| e.file_name().to_str().is_some_and(|n| is_name(n) && n != except))
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
        .collect();
    folders.sort();
    let extra = (folders.len() + 1).saturating_sub(KEPT);
    for (_, path) in folders.into_iter().take(extra) {
        let gone = dir.join(format!("gone-{}", uuid::Uuid::new_v4()));
        if std::fs::rename(&path, &gone).is_ok() {
            let _ = std::fs::remove_dir_all(gone);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn name(c: char) -> String {
        format!("{}-columns", c.to_string().repeat(64))
    }

    #[test]
    fn writes_pages_once_and_keeps_a_few_documents() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(find(dir.path(), &name('a')).unwrap(), None);
        let folder = save(dir.path(), &name('a'), &["One".into(), "Two".into()]).unwrap();
        assert_eq!(std::fs::read_to_string(folder.join("page-0002.txt")).unwrap(), "Two");
        assert_eq!(save(dir.path(), &name('a'), &[]).unwrap(), folder);
        assert!(folder.join("page-0001.txt").exists());

        std::fs::create_dir(dir.path().join("mine")).unwrap();
        for c in ['b', 'c', 'd', 'e', 'f', '0'] {
            save(dir.path(), &name(c), &["x".into()]).unwrap();
        }
        let left = std::fs::read_dir(dir.path()).unwrap().flatten().filter(|e| is_name(e.file_name().to_str().unwrap())).count();
        assert_eq!(left, KEPT);
        assert!(find(dir.path(), &name('0')).unwrap().is_some());
        assert!(dir.path().join("mine").exists());
    }

    #[test]
    fn takes_no_other_names() {
        let dir = tempfile::tempdir().unwrap();
        for bad in ["", "..", "a/b", &"g".repeat(64), &format!("{}-../x", "a".repeat(64)), &format!("{}-", "a".repeat(64))] {
            assert!(save(dir.path(), bad, &[]).is_err(), "{bad}");
        }
    }
}
