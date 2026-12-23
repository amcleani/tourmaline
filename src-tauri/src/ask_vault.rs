//! What Claude Code may do with the vault when it answers questions (Ask,
//! phase 15c): read it, by the vault's own rules, and change notes one at a
//! time with the reader's consent. The rules for a change are checked here,
//! whatever Claude Code itself would let through.

use std::path::{Component, Path, PathBuf};

use serde_json::{json, Value};

use crate::error::{Error, Result};
use crate::vault;

/// The vault's own instructions to Claude are cut at this length (the command line has a limit).
const MAX_RULES: usize = 10_000;
const MAX_DENY: usize = 6_000;

fn message(text: impl Into<String>) -> Error {
    Error::Message(text.into())
}

pub struct VaultAccess {
    root: PathBuf,
    /// Permission rules, as Claude Code reads them: what it must not open.
    deny: Vec<String>,
    /// The vault's CLAUDE.md: how its owner wants Claude to use it.
    pub rules: String,
}

/// A change to a note that Claude asks for.
#[derive(Debug, PartialEq)]
pub struct Change {
    /// Relative to the vault, forward slashes.
    pub path: String,
    /// The note as it is (line ends as \n); None for a new one.
    pub before: Option<String>,
    pub after: String,
}

/// A path as Claude Code's permission rules want it: `//c/Users/...`. (With
/// `//C:/...` a rule is taken and never matches: tried with 2.1.332.)
fn rule_path(path: &Path) -> Result<String> {
    let text = path.to_string_lossy().replace('\\', "/");
    let text = text.strip_prefix("//?/").unwrap_or(&text).trim_end_matches('/').to_string();
    // These mean something in a rule, so one with them might not match.
    if text.contains(['*', '?', '[', ']', '{', '}', '!', '(', ')']) {
        return Err(message(format!("{text} has characters in its name that keep Claude from being kept out of files; Ask can't use this vault")));
    }
    let bytes = text.as_bytes();
    if bytes.len() > 2 && bytes[1] == b':' && bytes[2] == b'/' {
        return Ok(format!("//{}{}", text[..1].to_ascii_lowercase(), &text[2..]));
    }
    if text.starts_with("//") || !text.starts_with('/') {
        return Err(message(format!("Ask can't use a vault at {text}: it isn't on a drive of this computer")));
    }
    Ok(format!("/{text}"))
}

/// A deny rule of the vault's `.claude/settings.json`, whose paths start
/// from the vault, as one that holds wherever Claude Code runs. None for
/// tools it doesn't have here.
fn absolute_rule(rule: &str, root: &str) -> Option<String> {
    let (tool, rest) = rule.split_once('(').unwrap_or((rule, ""));
    if !["Read", "Edit", "Write", "Grep", "Glob"].contains(&tool.trim()) {
        return None;
    }
    let Some(pattern) = rest.strip_suffix(')') else { return Some(rule.to_string()) };
    if pattern.starts_with("//") || pattern.starts_with('~') {
        return Some(rule.to_string());
    }
    let pattern = pattern.strip_prefix("./").or_else(|| pattern.strip_prefix('/')).unwrap_or(pattern);
    // A bare name means that name anywhere, as in .gitignore.
    let anywhere = if pattern.trim_end_matches('/').contains('/') { "" } else { "**/" };
    Some(format!("{}({root}/{anywhere}{pattern})", tool.trim()))
}

impl VaultAccess {
    /// Fails, rather than let Claude read too much, if the vault's rules can't be read.
    pub fn open(root: &Path) -> Result<Self> {
        vault::check_vault(root)?;
        let base = rule_path(root)?;
        // Settings of Obsidian and its plugins, Git's own files...
        let mut deny = vec![format!("Read({base}/**/.*)"), format!("Read({base}/**/.*/**)")];
        for name in ["settings.json", "settings.local.json"] {
            let text = match std::fs::read_to_string(root.join(".claude").join(name)) {
                Ok(text) => text,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(e) => return Err(message(format!("The vault's .claude/{name} can't be read: {e}"))),
            };
            let settings: Value = serde_json::from_str(text.trim_start_matches('\u{feff}'))
                .map_err(|e| message(format!("The vault's .claude/{name}, which says what Claude mustn't open, can't be read: {e}")))?;
            let rules = settings["permissions"]["deny"].as_array().into_iter().flatten().filter_map(Value::as_str);
            deny.extend(rules.filter_map(|r| absolute_rule(r, &base)));
        }
        if deny.iter().map(String::len).sum::<usize>() > MAX_DENY {
            return Err(message("The vault's .claude/settings.json has too many rules for Ask"));
        }
        let mut rules = std::fs::read_to_string(root.join("CLAUDE.md")).unwrap_or_default();
        if rules.len() > MAX_RULES {
            let end = (0..=MAX_RULES).rev().find(|i| rules.is_char_boundary(*i)).unwrap_or(0);
            rules.truncate(end);
            rules.push_str("\n(cut here)");
        }
        Ok(Self { root: root.to_path_buf(), deny, rules })
    }

    /// The part of the command line that gives Claude the vault. Reading needs
    /// no consent; what does is asked for on the output.
    pub fn arguments(&self) -> Vec<String> {
        [
            "--tools",
            "Read,Grep,Glob,Edit,Write",
            "--allowedTools",
            "Read,Grep,Glob",
            "--add-dir",
            &self.root.to_string_lossy(),
            "--permission-prompts",
            "host",
            "--permission-prompt-tool",
            "stdio",
            "--settings",
            &json!({ "permissions": { "deny": self.deny } }).to_string(),
        ]
        .map(String::from)
        .to_vec()
    }

    /// The path of a file in the vault, relative to it.
    fn relative(&self, path: &str) -> Result<String> {
        let outside = || message(format!("{path} is not in the vault"));
        let same = |a: &Component, b: &Component| if cfg!(windows) { a.as_os_str().eq_ignore_ascii_case(b.as_os_str()) } else { a == b };
        let mut rest = Path::new(path).components();
        for part in self.root.components() {
            if !rest.next().is_some_and(|c| same(&c, &part)) {
                return Err(outside());
            }
        }
        let mut names = Vec::new();
        for part in rest {
            let Component::Normal(name) = part else { return Err(outside()) };
            let name = name.to_str().ok_or_else(outside)?;
            // Windows drops these ends, and `:` names a stream of a file: the name checked wouldn't be the file written.
            if name.contains(':') || name.ends_with(['.', ' ']) {
                return Err(message(format!("{path} is not a plain file name")));
            }
            names.push(name);
        }
        Ok(names.join("/"))
    }

    /// What a use of the Write or Edit tool would change, if it may be put to the reader; else why not, for Claude to read.
    pub fn change(&self, tool: &str, input: &Value) -> Result<Change> {
        let field = |name: &str| input[name].as_str().map(|s| s.replace("\r\n", "\n"));
        let path = self.relative(input["file_path"].as_str().unwrap_or_default())?;
        // (Notes only, in no hidden folder, and no link out of the vault.)
        let before = vault::read_note(&self.root, &path)?.map(|n| n.text.replace("\r\n", "\n"));
        let after = match (tool, &before) {
            ("Write", _) => field("content").ok_or_else(|| message("there is no content"))?,
            ("Edit", _) => {
                let (old, new) = (field("old_string").unwrap_or_default(), field("new_string").unwrap_or_default());
                let text = before.as_deref().unwrap_or_default();
                match text.matches(old.as_str()).count() {
                    _ if old.is_empty() && text.is_empty() => new,
                    _ if old.is_empty() => return Err(message("old_string is empty")),
                    0 => return Err(message("old_string isn't in the note as it is now; read it again")),
                    1 => text.replacen(&old, &new, 1),
                    _ if input["replace_all"].as_bool() == Some(true) => text.replace(&old, &new),
                    _ => return Err(message("old_string is in the note more than once; give more of the text around it")),
                }
            }
            _ => return Err(message("only notes in the vault can be changed, with Write or Edit")),
        };
        check_kept(before.as_deref().unwrap_or_default(), &after)?;
        Ok(Change { path, before, after })
    }
}

/// Tourmaline's own sections, markers and all.
fn sections(text: &str) -> Result<Vec<&str>> {
    const BEGIN: &str = "%% tourmaline:begin";
    const END: &str = "%% tourmaline:end %%";
    let mut out = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find(BEGIN) {
        let from = &rest[start..];
        let end = from.find(END).ok_or_else(|| message("a Tourmaline section would have no end"))? + END.len();
        out.push(&from[..end]);
        rest = &from[end..];
    }
    Ok(out)
}

/// The properties of a note, without `AI`, which says that Claude wrote in it.
fn properties(text: &str) -> Vec<&str> {
    let mut lines = text.trim_start_matches('\u{feff}').lines();
    if lines.next().map(str::trim_end) != Some("---") {
        return Vec::new();
    }
    let all: Vec<&str> = lines.collect();
    let Some(end) = all.iter().position(|l| l.trim_end() == "---") else { return Vec::new() };
    all[..end].iter().filter(|l| !l.trim_start().to_ascii_lowercase().starts_with("ai:")).copied().collect()
}

/// Refuses a change to what isn't Claude's to change in a note that exists.
fn check_kept(before: &str, after: &str) -> Result<()> {
    if sections(before).unwrap_or_default() != sections(after)? {
        return Err(message("the section between the %% tourmaline %% markers is Tourmaline's: leave it exactly as it is"));
    }
    if !before.is_empty() && properties(before) != properties(after) {
        return Err(message("the note's properties (frontmatter) must stay as they are, except AI: suggest the change to the reader instead"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vault() -> (tempfile::TempDir, VaultAccess) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let root = PathBuf::from(root.to_string_lossy().trim_start_matches(r"\\?\"));
        std::fs::create_dir_all(root.join(".obsidian")).unwrap();
        std::fs::create_dir_all(root.join(".claude")).unwrap();
        std::fs::write(root.join("CLAUDE.md"), "Skip private notes.").unwrap();
        std::fs::write(root.join(".claude/settings.json"), r#"{"permissions":{"deny":["Read(./Notes/secret answer.md)","Bash(rm *)","Read(keys.md)"]}}"#).unwrap();
        std::fs::write(root.join("a.md"), "---\ntags: x\nAI: false\n---\r\nOne two two.\r\n%% tourmaline:begin %%\nhl\n%% tourmaline:end %%\nEnd").unwrap();
        let access = VaultAccess::open(&root).unwrap();
        (dir, access)
    }

    #[test]
    fn rules_are_in_the_form_claude_code_matches() {
        assert_eq!(rule_path(Path::new(r"C:\Users\me\My vault")).unwrap(), "//c/Users/me/My vault");
        assert_eq!(rule_path(Path::new(r"\\?\C:\v")).unwrap(), "//c/v");
        assert_eq!(rule_path(Path::new("/home/me/v")).unwrap(), "//home/me/v");
        assert!(rule_path(Path::new(r"\\server\share\v")).is_err());
        assert!(rule_path(Path::new(r"C:\a [b]\v")).is_err());

        let rule = |r| absolute_rule(r, "//c/v");
        assert_eq!(rule("Read(./Obsidian/secret answer.md)").unwrap(), "Read(//c/v/Obsidian/secret answer.md)");
        assert_eq!(rule("Read(/a/b.md)").unwrap(), "Read(//c/v/a/b.md)");
        assert_eq!(rule("Read(keys.md)").unwrap(), "Read(//c/v/**/keys.md)");
        assert_eq!(rule("Read(~/x)").unwrap(), "Read(~/x)");
        assert_eq!(rule("Read").unwrap(), "Read");
        assert_eq!(rule("Bash(rm *)"), None);
    }

    #[test]
    fn takes_the_vaults_rules_or_nothing() {
        let (dir, access) = vault();
        assert_eq!(access.rules, "Skip private notes.");
        assert_eq!(access.deny.len(), 4);
        assert!(access.deny[2].ends_with("/Notes/secret answer.md)"));
        std::fs::write(dir.path().join(".claude/settings.json"), "{ not json").unwrap();
        assert!(VaultAccess::open(dir.path()).is_err());
    }

    #[test]
    fn shows_what_a_change_would_do() {
        let (_dir, access) = vault();
        let at = |name: &str| access.root.join(name).to_string_lossy().into_owned();
        let new = access.change("Write", &json!({ "file_path": at("Inbox\\new.md"), "content": "Hi\r\n" }));
        let expected = if cfg!(windows) { "Inbox/new.md" } else { "Inbox\\new.md" };
        assert_eq!(new.unwrap(), Change { path: expected.into(), before: None, after: "Hi\n".into() });

        let edit = |old: &str, new: &str, all: bool| {
            access.change("Edit", &json!({ "file_path": at("a.md"), "old_string": old, "new_string": new, "replace_all": all }))
        };
        assert!(edit("One", "1", false).unwrap().after.contains("1 two two."));
        assert!(edit("two", "2", true).unwrap().after.contains("One 2 2."));
        assert!(edit("two", "2", false).is_err());
        assert!(edit("three", "3", false).is_err());
        assert!(edit("AI: false", "AI: true", false).is_ok());
        assert!(edit("tags: x", "tags: y", false).is_err());
        assert!(edit("hl", "mine", false).is_err());
        assert!(edit("One", "%% tourmaline:begin %%\n%% tourmaline:end %%", false).is_err());
        assert!(access.change("Write", &json!({ "file_path": at("a.md"), "content": "All new" })).is_err());
    }

    #[test]
    fn changes_only_notes_in_the_vault() {
        let (_dir, access) = vault();
        let root = access.root.to_string_lossy().into_owned();
        for path in ["/.obsidian/x.md", "/database.bib", "/../x.md", "/a/../../x.md", "/x.md.", "/x.txt:y.md", "", "x"] {
            let path = format!("{root}{path}");
            assert!(access.change("Write", &json!({ "file_path": path, "content": "x" })).is_err(), "{path}");
        }
        for path in ["x.md", "/x.md", r"C:\x.md", r"\\server\share\x.md"] {
            assert!(access.change("Write", &json!({ "file_path": path, "content": "x" })).is_err(), "{path}");
        }
        assert!(access.change("Bash", &json!({ "file_path": format!("{root}/x.md") })).is_err());
        assert!(access.change("Write", &json!({})).is_err());
    }
}
