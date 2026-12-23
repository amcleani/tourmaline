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
const MAX_DENY: usize = 8_000;
/// How cut rules end (asker.ts looks for it, to tell the reader).
const CUT: &str = "\n(cut here)";

fn message(text: impl Into<String>) -> Error {
    Error::Message(text.into())
}

pub struct VaultAccess {
    /// The vault as it was chosen, and where it really is (they differ if there is a link on the way).
    root: PathBuf,
    real: PathBuf,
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
    /// What the tool is given instead of Claude's own input, so that it does
    /// just this. (Claude Code's Edit has rules of its own: deleting text
    /// can take the line end after it along.)
    pub input: Value,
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
        let real = root.canonicalize()?;
        // A rule holds for one spelling of a path only, so each is made for both.
        let mut bases = vec![rule_path(root)?, rule_path(&real)?];
        bases.dedup();
        // Settings of Obsidian and its plugins, Git's own files...
        let mut deny: Vec<String> = bases.iter().flat_map(|b| [format!("Read({b}/**/.*)"), format!("Read({b}/**/.*/**)")]).collect();
        for name in ["settings.json", "settings.local.json"] {
            let text = match std::fs::read_to_string(root.join(".claude").join(name)) {
                Ok(text) => text,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                Err(e) => return Err(message(format!("The vault's .claude/{name} can't be read: {e}"))),
            };
            let settings: Value = serde_json::from_str(text.trim_start_matches('\u{feff}'))
                .map_err(|e| message(format!("The vault's .claude/{name}, which says what Claude mustn't open, can't be read: {e}")))?;
            // Reading that needs a question is closed too, as Ask has no way to
            // put it. (Changes are always asked about.)
            for list in ["deny", "ask"] {
                for rule in settings["permissions"][list].as_array().into_iter().flatten().filter_map(Value::as_str) {
                    if list == "ask" && !["Read", "Grep", "Glob"].iter().any(|t| rule.trim_start().starts_with(t)) {
                        continue;
                    }
                    deny.extend(bases.iter().filter_map(|b| absolute_rule(rule, b)));
                }
            }
        }
        deny.sort();
        deny.dedup();
        if deny.iter().map(String::len).sum::<usize>() > MAX_DENY {
            return Err(message("The vault's .claude/settings.json has too many rules for Ask"));
        }
        let mut rules = match std::fs::read_to_string(root.join("CLAUDE.md")) {
            Ok(text) => text,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
            Err(e) => return Err(message(format!("The vault's CLAUDE.md, its rules for Claude, can't be read: {e}"))),
        };
        if rules.len() > MAX_RULES {
            let end = (0..=MAX_RULES).rev().find(|i| rules.is_char_boundary(*i)).unwrap_or(0);
            rules.truncate(end);
            rules.push_str(CUT);
        }
        Ok(Self { root: root.to_path_buf(), real, deny, rules })
    }

    /// The part of the command line that gives Claude the vault. It reads there
    /// without asking. Everything else it asks for on the output: changes, and
    /// also odd spellings of a path (`SECRET~1.MD`, `x.md::$DATA`), which get
    /// past the deny rules. So the tools must not be allowed beforehand
    /// (`--allowedTools`): that would answer yes for us.
    pub fn arguments(&self) -> Vec<String> {
        [
            "--tools",
            "Read,Grep,Glob,Edit,Write",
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
        let below = |root: &Path| {
            let mut rest = Path::new(path).components();
            root.components().all(|part| rest.next().is_some_and(|c| same(&c, &part))).then_some(rest)
        };
        let real = self.real.to_string_lossy();
        let real = Path::new(real.strip_prefix(r"\\?\").unwrap_or(&real));
        let rest = below(&self.root).or_else(|| below(real)).ok_or_else(outside)?;
        let mut names = Vec::new();
        for part in rest {
            let Component::Normal(name) = part else { return Err(outside()) };
            let name = name.to_str().ok_or_else(outside)?;
            // The name checked must be the file written: Windows drops these
            // ends, `:` names a stream of a file, and `OBSIDI~1` is another
            // name for a folder.
            let short = name.split('~').skip(1).any(|after| after.starts_with(|c: char| c.is_ascii_digit()));
            if name.contains(':') || name.ends_with(['.', ' ']) || short {
                return Err(message(format!("{path} is not a plain file name (no : in it, no ~ before a digit, no . or space at the end)")));
            }
            names.push(name);
        }
        Ok(names.join("/"))
    }

    /// Refuses a path that leads into a hidden folder by way of a link.
    fn check_visible(&self, path: &str) -> Result<()> {
        let full = self.root.join(path);
        let there = full.ancestors().find(|p| p.exists()).unwrap_or(&self.root).canonicalize()?;
        let inside = there.strip_prefix(&self.real).map_err(|_| message(format!("{path} is outside the vault")))?;
        if inside.components().any(|c| c.as_os_str().to_string_lossy().starts_with('.')) {
            return Err(message(format!("{path} is in a hidden folder")));
        }
        Ok(())
    }

    /// What a use of the Write or Edit tool would change, if it may be put to the reader; else why not, for Claude to read.
    pub fn change(&self, tool: &str, input: &Value) -> Result<Change> {
        if !["Write", "Edit"].contains(&tool) {
            return Err(message(
                "this is closed to you here. A file is read by its plain path in the vault; one whose name has a ~ before a digit can't be opened at all (tell the reader if that is why)",
            ));
        }
        let field = |name: &str| input[name].as_str().map(|s| s.replace("\r\n", "\n"));
        let file = input["file_path"].as_str().unwrap_or_default();
        let path = self.relative(file)?;
        // (Notes only, in no hidden folder, and no link out of the vault.)
        let raw = vault::read_note(&self.root, &path)?.map(|n| n.text);
        self.check_visible(&path)?;
        let crlf = raw.as_deref().is_some_and(|t| t.contains("\r\n"));
        if crlf && raw.as_deref().is_some_and(|t| t.replace("\r\n", "").contains('\n')) {
            return Err(message("the note has two kinds of line ends, which changing it could mix up; ask the reader to make the change"));
        }
        let mark = raw.as_deref().is_some_and(|t| t.starts_with('\u{feff}'));
        let before = raw.map(|t| t.trim_start_matches('\u{feff}').replace("\r\n", "\n"));
        let after = if tool == "Write" {
            field("content").ok_or_else(|| message("there is no content"))?
        } else {
            let (old, new) = (field("old_string").unwrap_or_default(), field("new_string").unwrap_or_default());
            let text = before.as_deref().unwrap_or_default();
            match text.matches(old.as_str()).count() {
                _ if old.is_empty() && text.is_empty() => new,
                _ if old.is_empty() => return Err(message("old_string is empty")),
                0 if plain_quotes(text).contains(&plain_quotes(&old)) => {
                    return Err(message("the quotation marks of old_string aren't those of the note (“ ” ‘ ’); copy them exactly"))
                }
                0 => return Err(message("old_string isn't in the note as it is now; read it again")),
                1 => text.replacen(&old, &new, 1),
                _ if input["replace_all"].as_bool() == Some(true) => text.replace(&old, &new),
                _ => return Err(message("old_string is in the note more than once; give more of the text around it")),
            }
        };
        let input = match &before {
            Some(text) if *text == after => return Err(message("this changes nothing in the note")),
            Some(text) if !text.is_empty() => {
                if after.trim().is_empty() {
                    return Err(message("this would leave the note empty; ask the reader to do that"));
                }
                check_kept(text, &after)?;
                if tool == "Edit" {
                    json!({ "file_path": file, "old_string": text, "new_string": after, "replace_all": false })
                } else {
                    // (Write puts the content as it is: with the note's own line ends.)
                    let content = if crlf { after.replace('\n', "\r\n") } else { after.clone() };
                    json!({ "file_path": file, "content": if mark { format!("\u{feff}{content}") } else { content } })
                }
            }
            _ => {
                check_kept("", &after)?;
                match tool {
                    "Edit" => json!({ "file_path": file, "old_string": "", "new_string": after }),
                    _ => json!({ "file_path": file, "content": after }),
                }
            }
        };
        Ok(Change { path, before, after, input })
    }
}

fn plain_quotes(text: &str) -> String {
    text.replace(['“', '”'], "\"").replace(['‘', '’'], "'")
}

/// The lines of a note's properties (frontmatter), and the line its text starts at.
fn frontmatter<'a>(lines: &[&'a str]) -> (Vec<&'a str>, usize) {
    if lines.first().map(|l| l.trim_end()) != Some("---") {
        return (Vec::new(), 0);
    }
    match lines.iter().skip(1).position(|l| ["---", "..."].contains(&l.trim_end())) {
        Some(end) => (lines[1..=end].to_vec(), end + 2),
        None => (Vec::new(), 0),
    }
}

/// Tourmaline's own sections, markers and all, as the export finds them
/// (`proseLines` and `findRegion` in src/vault/export.ts): each marker alone
/// on its line, outside code blocks, plain or with a paper's id.
fn sections(text: &str) -> Result<Vec<String>> {
    let unclear = || message("the %% tourmaline %% markers of this note would be unclear: each section has one begin line, then one end line, outside code blocks");
    let marker = |line: &str, kind: &str| {
        let inner = line.trim().strip_prefix("%% tourmaline:")?.strip_suffix("%%")?.strip_prefix(kind)?.trim().to_string();
        (!inner.contains(char::is_whitespace)).then_some(inner)
    };
    let lines: Vec<&str> = text.lines().collect();
    let mut out = Vec::new();
    let mut open: Option<(String, usize)> = None;
    let mut fence: Option<(char, usize)> = None;
    for (i, line) in lines.iter().enumerate().skip(frontmatter(&lines).1) {
        let start = line.trim_start_matches(' ');
        let kind = start.chars().next().filter(|c| "`~".contains(*c) && line.len() - start.len() <= 3);
        let run = kind.map_or(0, |k| start.chars().take_while(|c| *c == k).count());
        if let Some((k, length)) = fence {
            if run >= length && kind == Some(k) {
                fence = None;
            }
            continue;
        }
        if run >= 3 {
            fence = kind.map(|k| (k, run));
            continue;
        }
        if let Some(id) = marker(line, "begin") {
            if open.replace((id, i)).is_some() {
                return Err(unclear());
            }
        } else if let Some(id) = marker(line, "end") {
            match open.take() {
                Some((begun, from)) if begun == id => out.push(lines[from..=i].join("\n")),
                _ => return Err(unclear()),
            }
        }
    }
    if open.is_some() {
        return Err(unclear());
    }
    Ok(out)
}

/// The properties without a line `AI: true` or `AI: false`, which says whether Claude wrote in the note.
fn properties<'a>(lines: &[&'a str]) -> Vec<&'a str> {
    let (all, _) = frontmatter(lines);
    let is_ai = |l: &str| l.strip_prefix("AI:").is_some_and(|v| ["true", "false"].contains(&v.trim()));
    // (Not one in the middle of another property's list or text, which would then be its own.)
    let alone = |i: usize| !all.get(i + 1).is_some_and(|next| next.starts_with([' ', '\t', '-']));
    all.iter().enumerate().filter(|(i, l)| !(is_ai(l) && alone(*i))).map(|(_, l)| *l).collect()
}

/// Whether a note's `AI` line is the only one, and where it was, or the last of its properties.
fn ai_in_place(before: &str, after: &str) -> bool {
    let places = |t: &str| {
        let lines: Vec<&str> = t.lines().collect();
        let all = frontmatter(&lines).0;
        let at: Vec<usize> = all.iter().enumerate().filter(|(_, l)| l.starts_with("AI:")).map(|(i, _)| i).collect();
        (at, all.len())
    };
    let ((was, _), (is, count)) = (places(before), places(after));
    is == was || (is.len() == 1 && was.len() < 2 && (was == is || is[0] + 1 == count)) || is.is_empty()
}

/// Refuses a change to what isn't Claude's to change in a note.
fn check_kept(before: &str, after: &str) -> Result<()> {
    let markers = |t: &str| t.matches("%% tourmaline:").count();
    if sections(before)? != sections(after)? || markers(before) != markers(after) {
        return Err(message("the section between the %% tourmaline %% markers is Tourmaline's: leave it, and its markers alone on their lines, exactly as they are"));
    }
    // A lone %% or <!-- above a section would hide it.
    let hidden = |t: &str| {
        let above = t.find("%% tourmaline:begin").map_or("", |i| &t[..i]);
        (above.matches("%%").count() % 2, above.matches("<!--").count() > above.matches("-->").count())
    };
    if hidden(before) != hidden(after) {
        return Err(message("this would start a comment (%% or <!--) that takes in Tourmaline's section"));
    }
    let of = |t| properties(&str::lines(t).collect::<Vec<_>>()).join("\n");
    if !before.is_empty() && (of(before) != of(after) || !ai_in_place(before, after)) {
        return Err(message("the note's properties (frontmatter) must stay as they are, except one line AI: true or AI: false, where it was or else the last of them: suggest the change to the reader instead"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOTE: &str = "---\ntags: x\nAI: false\n---\nOne two two. “Hi there”\n%% tourmaline:begin %%\nhl\n%% tourmaline:end %%\nMore\n%% tourmaline:begin 12-ab %%\nhl2\n%% tourmaline:end 12-ab %%\nEnd";

    fn vault() -> (tempfile::TempDir, VaultAccess) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let root = PathBuf::from(root.to_string_lossy().trim_start_matches(r"\\?\"));
        std::fs::create_dir_all(root.join(".obsidian")).unwrap();
        std::fs::create_dir_all(root.join(".claude")).unwrap();
        std::fs::write(root.join("CLAUDE.md"), "Skip private notes.").unwrap();
        std::fs::write(root.join(".claude/settings.json"), r#"{"permissions":{"deny":["Read(./Notes/secret answer.md)","Bash(rm *)","Read(keys.md)"],"ask":["Read(./Drafts/**)","Edit"]}}"#).unwrap();
        std::fs::write(root.join("a.md"), NOTE).unwrap();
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
        assert_eq!(access.deny.len(), 5, "{:?}", access.deny);
        assert!(access.deny.iter().any(|r| r.ends_with("/Notes/secret answer.md)")));
        assert!(access.deny.iter().any(|r| r.ends_with("/Drafts/**)")), "ask is closed too");
        assert!(!access.arguments().contains(&"--allowedTools".to_string()));
        std::fs::write(dir.path().join("CLAUDE.md"), [0xff, 0xfe, 0x00]).unwrap();
        assert!(VaultAccess::open(dir.path()).is_err());
        std::fs::remove_file(dir.path().join("CLAUDE.md")).unwrap();
        assert!(VaultAccess::open(dir.path()).is_ok());
        std::fs::write(dir.path().join(".claude/settings.json"), "{ not json").unwrap();
        assert!(VaultAccess::open(dir.path()).is_err());
    }

    #[test]
    fn shows_what_a_change_would_do() {
        let (_dir, access) = vault();
        let at = |name: &str| access.root.join(name).to_string_lossy().into_owned();
        let new = access.change("Write", &json!({ "file_path": at("Inbox\\new.md"), "content": "Hi\r\n" }));
        let expected = if cfg!(windows) { "Inbox/new.md" } else { "Inbox\\new.md" };
        let new = new.unwrap();
        assert_eq!((new.path.as_str(), new.before, new.after.as_str()), (expected, None, "Hi\n"));

        let edit = |old: &str, new: &str, all: bool| {
            access.change("Edit", &json!({ "file_path": at("a.md"), "old_string": old, "new_string": new, "replace_all": all }))
        };
        assert!(edit("One", "1", false).unwrap().after.contains("1 two two."));
        assert!(edit("two", "2", true).unwrap().after.contains("One 2 2."));
        assert!(edit("two", "2", false).is_err());
        assert!(edit("three", "3", false).is_err());
        assert!(edit("two", "two", true).is_err(), "changes nothing");
        let quotes = edit("\"Hi there\"", "x", false).unwrap_err().to_string();
        assert!(quotes.contains("quotation marks"), "{quotes}");
        assert!(edit("AI: false", "AI: true", false).is_ok());
        assert!(edit("AI: false", "AI: false\nAI: true", false).is_err());
        assert!(edit("tags: x\nAI: false", "AI: true\ntags: x", false).is_err());
        assert!(edit("One two", "%%\nOne two", false).is_err());
        assert!(edit("One two", "<!--\nOne two", false).is_err());
        assert!(edit("One two", "%%a comment%% One two", false).is_ok());
        assert!(edit("AI: false", "AI: [", false).is_err());
        assert!(edit("tags: x\nAI: false", "tags:\nAI: true\n  - x", false).is_err());
        assert!(edit("tags: x", "tags: y", false).is_err());
        assert!(edit("hl2", "mine", false).is_err());
        assert!(edit("More\n%%", "More %%", false).is_err());
        assert!(edit("More", "```\nMore", false).is_err());
        assert!(edit("More", "More, and more", false).is_ok());
        assert!(edit("%% tourmaline:begin 12-ab %%\nhl2\n%% tourmaline:end 12-ab %%\n", "", false).is_err());
        assert!(edit("hl", "mine", false).is_err());
        assert!(edit("One", "%% tourmaline:begin %%\n%% tourmaline:end %%", false).is_err());
        assert!(access.change("Write", &json!({ "file_path": at("a.md"), "content": "All new" })).is_err());
    }

    #[test]
    fn has_the_tool_do_just_what_is_shown() {
        let (_dir, access) = vault();
        let note = access.root.join("b.md");
        let at = note.to_string_lossy().into_owned();
        std::fs::write(&note, "x TODO\r\ny TODO\r\nend").unwrap();
        let edit = json!({ "file_path": at, "old_string": " TODO", "new_string": "", "replace_all": true });
        let change = access.change("Edit", &edit).unwrap();
        assert_eq!(change.after, "x\ny\nend");
        assert_eq!(change.input, json!({ "file_path": at, "old_string": "x TODO\ny TODO\nend", "new_string": "x\ny\nend", "replace_all": false }));
        let write = json!({ "file_path": at, "content": "x\ny" });
        assert_eq!(access.change("Write", &write).unwrap().input["content"], "x\r\ny");
        assert!(access.change("Write", &json!({ "file_path": at, "content": " \n" })).is_err());
        std::fs::write(&note, "x\r\ny\nz").unwrap();
        assert!(access.change("Write", &write).is_err(), "mixed line ends");
    }

    #[test]
    fn changes_only_notes_in_the_vault() {
        let (_dir, access) = vault();
        let root = access.root.to_string_lossy().into_owned();
        for path in ["/.obsidian/x.md", "/database.bib", "/../x.md", "/a/../../x.md", "/x.md.", "/x.txt:y.md", "/OBSIDI~1/x.md", "/a~1.md", "", "x"] {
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
