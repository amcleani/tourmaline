//! Ask (phase 15): runs the user's own Claude Code to answer questions about
//! the open paper. This is the only place that starts it, and it makes the
//! whole command line: the page gives text, a model and an effort from fixed
//! lists. Claude Code signs in by itself; no credentials pass through here.

use std::collections::HashMap;
use std::ffi::OsString;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{mpsc, Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::{Error, Result};

/// The oldest Claude Code this was tried with.
const MIN_VERSION: [u32; 3] = [2, 1, 332];
const MODELS: [&str; 3] = ["opus", "sonnet", "haiku"];
const EFFORTS: [&str; 3] = ["low", "medium", "high"];
/// Processes at once, whatever the page asks for (`LIMIT` in asker.ts).
const MAX_CHATS: usize = 4;

fn message(text: impl Into<String>) -> Error {
    Error::Message(text.into())
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

#[derive(Debug, PartialEq, Eq, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Problem {
    /// Claude Code isn't installed where we look.
    Missing,
    /// Older than `MIN_VERSION`.
    Old,
    SignedOut,
    /// It couldn't be run or its answer couldn't be read; see `detail`.
    Failed,
}

/// Whether Ask can work on this computer.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub problem: Option<Problem>,
    pub version: Option<String>,
    /// The plan it is signed in with ("max"), if any.
    pub plan: Option<String>,
    /// How it is signed in ("claude.ai", an API key...).
    pub method: Option<String>,
    pub detail: Option<String>,
}

/// Where Claude Code may be, best first: its own installer's place, npm's, then
/// the folders on PATH. Not WindowsApps, whose `claude.exe` is the desktop app,
/// and nothing relative, which would depend on the working folder.
fn candidates(home: Option<&Path>, app_data: Option<&Path>, path: Option<&OsString>) -> Vec<PathBuf> {
    let name = if cfg!(windows) { "claude.exe" } else { "claude" };
    let mut out = Vec::new();
    if let Some(home) = home {
        out.push(home.join(".local").join("bin").join(name));
    }
    if let Some(dir) = app_data {
        out.push(dir.join("npm/node_modules/@anthropic-ai/claude-code/bin").join(name));
    }
    if let Some(path) = path {
        out.extend(
            std::env::split_paths(path)
                .filter(|d| d.is_absolute() && !d.components().any(|c| c.as_os_str().eq_ignore_ascii_case("WindowsApps")))
                .map(|d| d.join(name)),
        );
    }
    out
}

fn find_program() -> Option<PathBuf> {
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from);
    let app_data = std::env::var_os("APPDATA").map(PathBuf::from);
    candidates(home.as_deref(), app_data.as_deref(), std::env::var_os("PATH").as_ref()).into_iter().find(|p| p.is_file())
}

/// Variables a Claude Code session gives the programs it starts. Tourmaline
/// started from one (in development) would hand on that session's identity.
fn is_session_variable(name: &str) -> bool {
    let name = name.to_ascii_uppercase();
    name.starts_with("CLAUDE") || name.starts_with("ANTHROPIC")
}

fn command(program: &Path) -> Command {
    let mut c = Command::new(program);
    if std::env::var_os("CLAUDECODE").is_some() {
        for (name, _) in std::env::vars_os() {
            if name.to_str().is_some_and(is_session_variable) {
                c.env_remove(&name);
            }
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        c.creation_flags(CREATE_NO_WINDOW);
    }
    c
}

/// Runs the program to its end and returns what it printed; it is ended if it takes too long.
fn capture(program: &Path, args: &[&str]) -> Result<String> {
    let mut child = command(program).args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?;
    let mut stdout = child.stdout.take().ok_or_else(|| message("no output"))?;
    // Read on the side: a full pipe would keep the program from ending.
    let (done, text) = mpsc::channel();
    std::thread::spawn(move || {
        let mut text = Vec::new();
        let _ = stdout.read_to_end(&mut text);
        let _ = done.send(text);
    });
    let start = Instant::now();
    while child.try_wait()?.is_none() {
        if start.elapsed() > Duration::from_secs(30) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(message("Claude Code didn't answer"));
        }
        std::thread::sleep(Duration::from_millis(30));
    }
    // (Something it started could hold the pipe open after it has ended.)
    let text = text.recv_timeout(Duration::from_secs(5)).map_err(|_| message("Claude Code's answer couldn't be read"))?;
    Ok(String::from_utf8_lossy(&text).into_owned())
}

/// The version in "2.1.332 (Claude Code)".
fn parse_version(text: &str) -> Option<[u32; 3]> {
    let mut parts = text.split_whitespace().next()?.split('.');
    let mut next = || parts.next()?.split('-').next()?.parse().ok();
    Some([next()?, next()?, next()?])
}

/// What `claude auth status` says. The account's address in it is not passed on.
fn parse_auth(text: &str) -> Status {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Auth {
        logged_in: bool,
        auth_method: Option<String>,
        subscription_type: Option<String>,
    }
    match serde_json::from_str::<Auth>(text.trim()) {
        Ok(a) => Status {
            problem: (!a.logged_in).then_some(Problem::SignedOut),
            plan: a.subscription_type,
            method: a.auth_method,
            ..Status::default()
        },
        Err(_) => Status {
            problem: Some(Problem::Failed),
            detail: Some("Claude Code didn't say whether it is signed in".into()),
            ..Status::default()
        },
    }
}

pub fn status() -> Status {
    let Some(program) = find_program() else {
        return Status { problem: Some(Problem::Missing), ..Status::default() };
    };
    let failed = |e: Error| Status { problem: Some(Problem::Failed), detail: Some(e.to_string()), ..Status::default() };
    let version = match capture(&program, &["--version"]) {
        Ok(text) => text,
        Err(e) => return failed(e),
    };
    let Some(number) = parse_version(&version) else {
        return failed(message("Claude Code's version couldn't be read"));
    };
    let shown = Some(number.map(|n| n.to_string()).join("."));
    if number < MIN_VERSION {
        return Status { problem: Some(Problem::Old), version: shown, ..Status::default() };
    }
    match capture(&program, &["auth", "status"]) {
        Ok(text) => Status { version: shown, ..parse_auth(&text) },
        Err(e) => Status { version: shown, ..failed(e) },
    }
}

#[derive(Debug, Deserialize)]
pub struct Options {
    pub model: String,
    pub effort: String,
    /// What Claude is told about its task.
    pub instructions: String,
}

/// The command line: answers as JSON lines, and nothing of the user's own
/// Claude Code setup (settings, CLAUDE.md, plugins, hooks, MCP servers), no
/// tools, and no chat saved by Claude Code.
fn arguments(o: &Options) -> Result<Vec<String>> {
    if !MODELS.contains(&o.model.as_str()) || !EFFORTS.contains(&o.effort.as_str()) {
        return Err(message("unknown model or effort"));
    }
    // (Windows allows about 32,000 characters in all; the paper goes in a message.)
    if o.instructions.len() > 16_000 || o.instructions.contains('\0') {
        return Err(message("the instructions are too long"));
    }
    let args = [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--safe-mode",
        "--restricted",
        "--strict-mcp-config",
        "--disable-slash-commands",
        "--no-session-persistence",
        "--tools",
        "",
        "--model",
        &o.model,
        "--effort",
        &o.effort,
        "--system-prompt",
        &o.instructions,
    ];
    Ok(args.iter().map(|a| a.to_string()).collect())
}

/// What a chat's process sends to the page.
#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Event {
    /// One line of its output (JSON).
    Line { line: String },
    /// It ended; `detail` is the end of what it wrote to its error output.
    Exit { detail: String },
}

/// A part of a message from the reader.
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Content {
    Text { text: String },
    /// A PNG in base64.
    Image { png: String },
}

struct Chat {
    child: Mutex<Child>,
    stdin: Mutex<Option<ChildStdin>>,
}

impl Chat {
    fn write(&self, value: &Value) -> Result<()> {
        let mut stdin = lock(&self.stdin);
        let pipe = stdin.as_mut().ok_or_else(|| message("the chat has ended"))?;
        let mut line = value.to_string();
        line.push('\n');
        pipe.write_all(line.as_bytes())?;
        pipe.flush()?;
        Ok(())
    }

    /// Ends the process. (Not through `stdin`: a write that is stuck holds it.)
    fn end(&self) {
        let _ = lock(&self.child).kill();
    }
}

/// The running chats, by the page's name for them (the paper's work id).
#[derive(Default, Clone)]
pub struct Chats(Arc<Mutex<HashMap<String, Arc<Chat>>>>);

impl Chats {
    fn get(&self, id: &str) -> Result<Arc<Chat>> {
        lock(&self.0).get(id).cloned().ok_or_else(|| message("the chat has ended"))
    }

    /// Starts Claude Code for a chat, in place of the one it had. `folder` is
    /// its working folder: one of ours, with nothing in it.
    pub fn start(&self, id: String, options: &Options, folder: &Path, send: impl Fn(Event) + Send + 'static) -> Result<()> {
        let program = find_program().ok_or_else(|| message("Claude Code isn't installed"))?;
        std::fs::create_dir_all(folder)?;
        let mut c = command(&program);
        c.args(arguments(options)?).current_dir(folder);
        self.run(id, c, send)
    }

    fn run(&self, id: String, mut command: Command, send: impl Fn(Event) + Send + 'static) -> Result<()> {
        self.close(&id);
        let mut chats = lock(&self.0);
        if chats.len() >= MAX_CHATS {
            return Err(message("too many chats are open"));
        }
        let mut child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
        let (stdout, stderr) = (child.stdout.take(), child.stderr.take());
        let chat = Arc::new(Chat { stdin: Mutex::new(child.stdin.take()), child: Mutex::new(child) });
        chats.insert(id.clone(), chat.clone());
        drop(chats);

        let errors = std::thread::spawn(move || {
            let mut text = String::new();
            for line in stderr.into_iter().flat_map(|s| BufReader::new(s).split(b'\n')).map_while(|l| l.ok()) {
                text.push_str(&String::from_utf8_lossy(&line));
                text.push('\n');
                // Only the end is of interest, and it must not grow for ever.
                if text.len() > 8_000 {
                    text = text.chars().skip(text.chars().count() / 2).collect();
                }
            }
            text.trim().to_string()
        });
        let all = self.clone();
        std::thread::spawn(move || {
            for line in stdout.into_iter().flat_map(|s| BufReader::new(s).split(b'\n')).map_while(|l| l.ok()) {
                let line = String::from_utf8_lossy(&line).trim().to_string();
                if !line.is_empty() {
                    send(Event::Line { line });
                }
            }
            // No more output: it has ended, or is of no use any more.
            let start = Instant::now();
            while matches!(lock(&chat.child).try_wait(), Ok(None)) {
                if start.elapsed() > Duration::from_secs(3) {
                    chat.end();
                    let _ = lock(&chat.child).wait();
                    break;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            let mut chats = lock(&all.0);
            if chats.get(&id).is_some_and(|c| Arc::ptr_eq(c, &chat)) {
                chats.remove(&id);
            }
            drop(chats);
            send(Event::Exit { detail: errors.join().unwrap_or_default() });
        });
        Ok(())
    }

    /// Sends the reader's message.
    pub fn send(&self, id: &str, content: &[Content]) -> Result<()> {
        let content: Vec<Value> = content
            .iter()
            .map(|c| match c {
                Content::Text { text } => json!({ "type": "text", "text": text }),
                Content::Image { png } => {
                    json!({ "type": "image", "source": { "type": "base64", "media_type": "image/png", "data": png } })
                }
            })
            .collect();
        self.get(id)?.write(&json!({
            "type": "user",
            "message": { "role": "user", "content": content },
            "parent_tool_use_id": null,
        }))
    }

    /// Asks for the answer being written to stop; the chat goes on.
    pub fn interrupt(&self, id: &str) -> Result<()> {
        self.get(id)?.write(&json!({
            "type": "control_request",
            "request_id": uuid::Uuid::new_v4().to_string(),
            "request": { "subtype": "interrupt" },
        }))
    }

    pub fn close(&self, id: &str) {
        let chat = lock(&self.0).remove(id);
        if let Some(chat) = chat {
            chat.end();
        }
    }

    pub fn close_all(&self) {
        let chats = std::mem::take(&mut *lock(&self.0));
        for chat in chats.into_values() {
            chat.end();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn options(model: &str, effort: &str) -> Options {
        Options { model: model.into(), effort: effort.into(), instructions: "Be brief.".into() }
    }

    fn text(t: &str) -> Content {
        Content::Text { text: t.into() }
    }

    #[test]
    fn looks_in_the_usual_places_but_not_for_the_desktop_app() {
        let (home, bin, apps) = if cfg!(windows) {
            (r"C:\Users\me", r"C:\bin", r"C:\Users\me\AppData\Local\Microsoft\WindowsApps")
        } else {
            ("/home/me", "/bin", "/WindowsApps")
        };
        let path = std::env::join_paths([apps, "relative", bin]).unwrap();
        let name = if cfg!(windows) { "claude.exe" } else { "claude" };
        let found = candidates(Some(Path::new(home)), None, Some(&path));
        assert_eq!(found, vec![Path::new(home).join(".local").join("bin").join(name), Path::new(bin).join(name)]);
    }

    #[test]
    fn reads_versions_and_the_sign_in() {
        assert_eq!(parse_version("2.1.332 (Claude Code)\n"), Some([2, 1, 332]));
        assert_eq!(parse_version("3.0.0-beta.1"), Some([3, 0, 0]));
        assert_eq!(parse_version("nonsense"), None);
        assert!([2, 1, 99] < MIN_VERSION && [2, 2, 0] > MIN_VERSION);

        let s = parse_auth(r#"{"loggedIn":true,"authMethod":"claude.ai","email":"a@b.c","subscriptionType":"max"}"#);
        assert_eq!((s.problem, s.plan.as_deref()), (None, Some("max")));
        assert!(!serde_json::to_string(&s).unwrap().contains("a@b.c"));
        assert_eq!(parse_auth(r#"{"loggedIn":false}"#).problem, Some(Problem::SignedOut));
        assert_eq!(parse_auth("oops").problem, Some(Problem::Failed));
    }

    #[test]
    fn makes_the_command_line_itself() {
        let args = arguments(&options("opus", "high")).unwrap();
        let after = |flag: &str| args[args.iter().position(|a| a == flag).unwrap() + 1].clone();
        assert_eq!(after("--tools"), "");
        assert_eq!((after("--model"), after("--effort")), ("opus".into(), "high".into()));
        for flag in ["--safe-mode", "--restricted", "--strict-mcp-config", "--no-session-persistence"] {
            assert!(args.iter().any(|a| a == flag), "{flag}");
        }
        assert!(arguments(&options("--dangerously-skip-permissions", "high")).is_err());
        assert!(arguments(&options("opus", "max")).is_err());
    }

    #[test]
    fn knows_the_variables_of_a_claude_code_session() {
        assert!(is_session_variable("CLAUDE_CODE_SESSION_ID") && is_session_variable("ANTHROPIC_BASE_URL"));
        assert!(!is_session_variable("PATH"));
    }

    /// A stand-in that repeats its input, line by line, until its input ends.
    #[cfg(windows)]
    fn echo() -> Command {
        let mut c = command(Path::new("findstr"));
        c.arg("^");
        c
    }
    #[cfg(not(windows))]
    fn echo() -> Command {
        command(Path::new("cat"))
    }

    #[test]
    fn passes_lines_both_ways_and_ends() {
        let chats = Chats::default();
        let (tx, rx) = mpsc::channel();
        chats.run("paper".into(), echo(), move |e| drop(tx.send(e))).unwrap();
        chats.send("paper", &[Content::Image { png: "AAAA".into() }, text("Why \"this\"?\nAnd ünïcode")]).unwrap();
        // (findstr may hold its output until its input ends.)
        *lock(&chats.get("paper").unwrap().stdin) = None;
        let Event::Line { line } = rx.recv_timeout(Duration::from_secs(10)).unwrap() else { panic!("ended") };
        let sent: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(sent["message"]["content"][1]["text"], "Why \"this\"?\nAnd ünïcode");
        assert_eq!(sent["message"]["content"][0]["source"]["data"], "AAAA");
        assert!(matches!(rx.recv_timeout(Duration::from_secs(10)).unwrap(), Event::Exit { .. }));
        assert!(chats.send("paper", &[text("gone")]).is_err());
    }

    #[test]
    fn closing_a_chat_ends_its_process() {
        let chats = Chats::default();
        let (tx, rx) = mpsc::channel();
        chats.run("a".into(), echo(), move |e| drop(tx.send(e))).unwrap();
        chats.close_all();
        assert!(matches!(rx.recv_timeout(Duration::from_secs(10)).unwrap(), Event::Exit { .. }));
    }

    /// With the installed Claude Code and the user's plan:
    /// `cargo test real_claude_code -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn real_claude_code() {
        let s = status();
        assert_eq!(s.problem, None, "{s:?}");
        let dir = tempfile::tempdir().unwrap();
        let chats = Chats::default();
        let (tx, rx) = mpsc::channel();
        chats.start("a".into(), &options("haiku", "low"), dir.path(), move |e| drop(tx.send(e))).unwrap();
        chats.send("a", &[text("Say only the word apple.")]).unwrap();
        loop {
            match rx.recv_timeout(Duration::from_secs(60)).unwrap() {
                Event::Exit { detail } => panic!("{detail}"),
                Event::Line { line } => {
                    let m: Value = serde_json::from_str(&line).unwrap();
                    if m["type"] == "system" && m["subtype"] == "init" {
                        assert_eq!(m["tools"], json!([]));
                        assert_eq!(m["mcp_servers"], json!([]));
                    }
                    if m["type"] == "result" {
                        assert!(m["result"].as_str().unwrap().to_lowercase().contains("apple"));
                        break;
                    }
                }
            }
        }
        chats.close_all();
    }
}
