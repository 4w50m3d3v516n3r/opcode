//! Claude Code sessions (spec section 10, ADR-004): the user's own `claude`
//! CLI in headless streaming mode, supervised here. Opcode never sees or
//! stores credentials; Claude Code signs in by itself. Each session gets an
//! MCP config pointing at `opcode.exe --mcp`, and permission prompts come
//! back through the `approve` tool into the Claude panel.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};

use serde::Deserialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::ChildStdin;

use crate::mcp::Mcp;
use crate::state::AppState;

pub const EVT_EVENT: &str = "claude://event";

/// Flags Opcode relies on (checked against `claude --help`).
pub const REQUIRED_FLAGS: &[&str] = &[
    "--print",
    "--input-format",
    "--output-format",
    "--include-partial-messages",
    "--mcp-config",
    "--strict-mcp-config",
    "--permission-prompt-tool",
    "--append-system-prompt",
    "--permission-mode",
    "--resume",
];

struct Session {
    stdin: Arc<tokio::sync::Mutex<Option<ChildStdin>>>,
    pid: Option<u32>,
}

#[derive(Default)]
pub struct Claude {
    sessions: Mutex<HashMap<String, Session>>,
}

fn setting(state: &AppState, key: &str) -> Option<Value> {
    state.settings.lock().unwrap().get(key)
}

/// The program and leading arguments that start Claude Code:
/// `claude.launcher` (tests), `claude.path`, PATH, then the installer's
/// default location (`%USERPROFILE%\.local\bin`).
pub fn launcher(state: &AppState) -> Option<(PathBuf, Vec<String>)> {
    if let Some(Value::Array(a)) = setting(state, "claude.launcher")
        && let Some(first) = a.first().and_then(|v| v.as_str())
    {
        let rest = a[1..]
            .iter()
            .filter_map(|v| v.as_str().map(str::to_string))
            .collect();
        return Some((PathBuf::from(first), rest));
    }
    if let Some(p) = setting(state, "claude.path").and_then(|v| v.as_str().map(str::to_string))
        && !p.trim().is_empty()
    {
        return Some((PathBuf::from(p), vec![]));
    }
    let on_path = std::env::var_os("PATH").and_then(|path| {
        std::env::split_paths(&path)
            .flat_map(|d| ["claude.exe", "claude.cmd"].map(|n| d.join(n)))
            .find(|p| p.is_file())
    });
    on_path
        .or_else(|| {
            std::env::var_os("USERPROFILE")
                .map(|h| Path::new(&h).join(".local").join("bin").join("claude.exe"))
                .filter(|p| p.is_file())
        })
        .map(|p| (p, vec![]))
}

fn command(program: &Path, pre: &[String]) -> tokio::process::Command {
    let is_cmd = program
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"));
    let mut c = if is_cmd {
        let mut c = tokio::process::Command::new("cmd.exe");
        c.arg("/d").arg("/c").arg(program);
        c
    } else {
        tokio::process::Command::new(program)
    };
    c.args(pre);
    #[cfg(windows)]
    c.creation_flags(0x0800_0000);
    c
}

/// Is Claude Code installed, which version, and does it have the flags we need?
#[tauri::command]
pub async fn claude_status(state: State<'_, AppState>) -> Result<Value, String> {
    let Some((program, pre)) = launcher(&state) else {
        return Ok(json!({ "found": false }));
    };
    let out = command(&program, &pre)
        .arg("--version")
        .stdin(Stdio::null())
        .output()
        .await
        .map_err(|e| format!("{}: {e}", program.display()))?;
    let version = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let help = command(&program, &pre)
        .arg("--help")
        .stdin(Stdio::null())
        .output()
        .await
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default();
    let missing: Vec<&str> = REQUIRED_FLAGS
        .iter()
        .copied()
        .filter(|f| !help.contains(f))
        .collect();
    Ok(json!({ "found": true, "path": program, "version": version, "missingFlags": missing }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartArgs {
    session_id: String,
    cwd: String,
    prompt: String,
    /// `default`, `acceptEdits`, `plan`.
    #[serde(default)]
    permission_mode: Option<String>,
    #[serde(default)]
    system_prompt: Option<String>,
    #[serde(default)]
    resume: Option<String>,
    /// Extra folders Claude may read (`--add-dir`).
    #[serde(default)]
    add_dirs: Vec<String>,
}

fn user_message(text: &str) -> String {
    let mut s = json!({
        "type": "user",
        "message": { "role": "user", "content": [{ "type": "text", "text": text }] },
    })
    .to_string();
    s.push('\n');
    s
}

#[tauri::command]
pub async fn claude_start(
    app: AppHandle,
    state: State<'_, AppState>,
    claude: State<'_, Claude>,
    mcp: State<'_, Mcp>,
    args: StartArgs,
) -> Result<Value, String> {
    let (program, pre) = launcher(&state).ok_or("Claude Code is not installed.")?;
    if claude
        .sessions
        .lock()
        .unwrap()
        .contains_key(&args.session_id)
    {
        return Err("this session is already running".into());
    }
    let pipe = mcp.ensure(&app)?;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let exe = PathBuf::from(exe.display().to_string().trim_start_matches(r"\\?\"));
    let dir = state.paths.home.join("claude");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let config = dir.join(format!("mcp-{}.json", args.session_id));
    let cfg = json!({
        "mcpServers": {
            "opcode": { "type": "stdio", "command": exe, "args": ["--mcp", pipe, args.session_id] }
        }
    });
    std::fs::write(&config, cfg.to_string()).map_err(|e| e.to_string())?;

    let mut cmd = command(&program, &pre);
    cmd.args([
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--strict-mcp-config",
        "--permission-prompt-tool",
        "mcp__opcode__approve",
    ])
    .arg("--mcp-config")
    .arg(&config);
    if let Some(m) = args.permission_mode.as_deref().filter(|m| !m.is_empty()) {
        cmd.args(["--permission-mode", m]);
    }
    if let Some(sp) = args.system_prompt.as_deref().filter(|s| !s.is_empty()) {
        cmd.args(["--append-system-prompt", sp]);
    }
    if let Some(r) = args.resume.as_deref().filter(|s| !s.is_empty()) {
        cmd.args(["--resume", r]);
    }
    if let Some(m) = setting(&state, "claude.model").and_then(|v| v.as_str().map(str::to_string))
        && !m.is_empty()
    {
        cmd.args(["--model", &m]);
    }
    for d in &args.add_dirs {
        cmd.args(["--add-dir", d]);
    }
    cmd.current_dir(&args.cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("{}: {e}", program.display()))?;
    let pid = child.id();
    let mut stdin = child.stdin.take();
    if let Some(s) = stdin.as_mut() {
        s.write_all(user_message(&args.prompt).as_bytes())
            .await
            .map_err(|e| format!("claude stdin: {e}"))?;
        let _ = s.flush().await;
    }
    let stdout = child.stdout.take().expect("piped");
    let stderr = child.stderr.take().expect("piped");
    claude.sessions.lock().unwrap().insert(
        args.session_id.clone(),
        Session {
            stdin: Arc::new(tokio::sync::Mutex::new(stdin)),
            pid,
        },
    );
    let sid = args.session_id.clone();
    let emit = {
        let app = app.clone();
        move |event: Value| {
            let _ = app.emit(EVT_EVENT, json!({ "sessionId": sid, "event": event }));
        }
    };
    let emit_err = emit.clone();
    tauri::async_runtime::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(l)) = lines.next_line().await {
            emit_err(json!({ "type": "opcode_stderr", "text": l }));
        }
    });
    let app2 = app.clone();
    let sid2 = args.session_id.clone();
    let config2 = config.clone();
    tauri::async_runtime::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(l)) = lines.next_line().await {
            match serde_json::from_str::<Value>(&l) {
                Ok(v) => emit(v),
                Err(_) if l.trim().is_empty() => {}
                Err(_) => emit(json!({ "type": "opcode_raw", "text": l })),
            }
        }
        let code = child.wait().await.ok().and_then(|s| s.code());
        emit(json!({ "type": "opcode_exit", "code": code }));
        let _ = std::fs::remove_file(&config2);
        let c = app2.state::<Claude>();
        let empty = {
            let mut s = c.sessions.lock().unwrap();
            s.remove(&sid2);
            s.is_empty()
        };
        if empty {
            app2.state::<Mcp>().stop();
        }
    });
    Ok(json!({ "pid": pid, "mcpConfig": config }))
}

/// A follow-up message in a running session.
#[tauri::command]
pub async fn claude_send(
    claude: State<'_, Claude>,
    session_id: String,
    text: String,
) -> Result<(), String> {
    let stdin = claude
        .sessions
        .lock()
        .unwrap()
        .get(&session_id)
        .map(|s| s.stdin.clone())
        .ok_or("this Claude session has ended")?;
    let mut g = stdin.lock().await;
    let s = g.as_mut().ok_or("this Claude session has ended")?;
    s.write_all(user_message(&text).as_bytes())
        .await
        .map_err(|e| e.to_string())?;
    s.flush().await.map_err(|e| e.to_string())
}

/// Stop a session: close its input, then end its process tree.
#[tauri::command]
pub async fn claude_stop(claude: State<'_, Claude>, session_id: String) -> Result<(), String> {
    let (stdin, pid) = match claude.sessions.lock().unwrap().get(&session_id) {
        Some(s) => (s.stdin.clone(), s.pid),
        None => return Ok(()),
    };
    stdin.lock().await.take();
    if let Some(pid) = pid {
        let mut c = tokio::process::Command::new("taskkill");
        c.args(["/T", "/F", "/PID", &pid.to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(windows)]
        c.creation_flags(0x0800_0000);
        let _ = c.status().await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn user_messages_are_stream_json_lines() {
        let l = user_message("hi \"there\"\nsecond");
        assert!(l.ends_with('\n') && l.matches('\n').count() == 1);
        let v: Value = serde_json::from_str(l.trim()).unwrap();
        assert_eq!(v["type"], "user");
        assert_eq!(v["message"]["content"][0]["text"], "hi \"there\"\nsecond");
    }
}
