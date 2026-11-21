//! Integrated terminal: ConPTY sessions via portable-pty, streamed to xterm.js.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

use portable_pty::{CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde_json::json;
use tauri::{AppHandle, Emitter, State};

use crate::workspace::Workspace;

pub const EVT_DATA: &str = "terminal://data";
pub const EVT_EXIT: &str = "terminal://exit";

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn portable_pty::ChildKiller + Send + Sync>,
}

#[derive(Default)]
pub struct Terminals {
    sessions: Mutex<HashMap<u64, Session>>,
    next: AtomicU64,
}

impl Terminals {
    pub fn kill_all(&self) {
        for (_, mut s) in self.sessions.lock().unwrap().drain() {
            let _ = s.killer.kill();
        }
    }
}

fn default_shell() -> (String, Vec<String>) {
    // Prefer PowerShell 7, then Windows PowerShell, then cmd.
    for (exe, args) in [
        ("pwsh.exe", vec!["-NoLogo"]),
        ("powershell.exe", vec!["-NoLogo"]),
    ] {
        if opcode_lsp_host::resolve_command(exe, &[]).is_some() {
            return (exe.into(), args.into_iter().map(String::from).collect());
        }
    }
    ("cmd.exe".into(), vec![])
}

/// Split off a trailing incomplete UTF-8 sequence so chunks decode cleanly.
fn utf8_boundary(buf: &[u8]) -> usize {
    let n = buf.len();
    for back in 1..=3.min(n) {
        let b = buf[n - back];
        if b & 0b1100_0000 == 0b1000_0000 {
            continue; // continuation byte
        }
        let need = if b >= 0xF0 {
            4
        } else if b >= 0xE0 {
            3
        } else if b >= 0xC0 {
            2
        } else {
            1
        };
        return if need > back { n - back } else { n };
    }
    n
}

#[derive(serde::Deserialize)]
pub struct SpawnOptions {
    cols: u16,
    rows: u16,
    shell: Option<String>,
    args: Option<Vec<String>>,
    /// A login shell in the validated MSYS2 environment.
    #[serde(default)]
    msys2: bool,
}

#[tauri::command]
pub fn terminal_spawn(
    app: AppHandle,
    terms: State<'_, Terminals>,
    ws: State<'_, Workspace>,
    toolchains: State<'_, crate::toolchains::Toolchains>,
    opts: SpawnOptions,
) -> Result<u64, String> {
    let SpawnOptions {
        cols,
        rows,
        shell,
        args,
        msys2,
    } = opts;
    // "MSYS2 shell": a login bash in the validated environment (spec section 6).
    let msys2_shell = if msys2 {
        let cfg = toolchains
            .config()
            .ok_or("no toolchain is configured; run Toolchain Setup first")?;
        let root = cfg
            .environment
            .msys2_root()
            .ok_or("the configured toolchain is not MSYS2")?
            .to_path_buf();
        let subsystem = cfg
            .environment
            .subsystem()
            .map(|s| s.msystem())
            .unwrap_or("UCRT64");
        Some((root, subsystem))
    } else {
        None
    };
    let pair = native_pty_system()
        .openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())?;
    let mut cmd = if let Some((root, msystem)) = &msys2_shell {
        let mut c = CommandBuilder::new(root.join("usr").join("bin").join("bash.exe"));
        c.args(["--login", "-i"]);
        c.env("MSYSTEM", msystem);
        c.env("CHERE_INVOKING", "1"); // start in the working directory, not $HOME
        c.env("MSYS2_PATH_TYPE", "minimal"); // keep the Windows PATH (other GCCs) out
        for v in opcode_toolchain::env::FOREIGN_VARS {
            c.env_remove(v);
        }
        c
    } else {
        let (exe, default_args) = default_shell();
        let mut c = CommandBuilder::new(shell.clone().unwrap_or(exe));
        c.args(if shell.is_some() {
            args.unwrap_or_default()
        } else {
            default_args
        });
        c
    };
    if let Some(root) = ws.root() {
        cmd.cwd(root);
    }
    cmd.env("TERM_PROGRAM", "Opcode");
    let mut child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    drop(pair.slave);
    let killer = child.clone_killer();
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let id = terms.next.fetch_add(1, Ordering::Relaxed) + 1;

    let data_app = app.clone();
    std::thread::spawn(move || {
        let mut buf = vec![0u8; 16 * 1024];
        let mut carry: Vec<u8> = Vec::new();
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    carry.extend_from_slice(&buf[..n]);
                    let cut = utf8_boundary(&carry);
                    let text = String::from_utf8_lossy(&carry[..cut]).into_owned();
                    carry.drain(..cut);
                    let _ = data_app.emit(EVT_DATA, json!({ "id": id, "data": text }));
                }
            }
        }
    });
    std::thread::spawn(move || {
        let code = child.wait().ok().map(|s| s.exit_code());
        let _ = app.emit(EVT_EXIT, json!({ "id": id, "code": code }));
    });

    terms.sessions.lock().unwrap().insert(
        id,
        Session {
            master: pair.master,
            writer,
            killer,
        },
    );
    Ok(id)
}

#[tauri::command]
pub fn terminal_write(terms: State<'_, Terminals>, id: u64, data: String) -> Result<(), String> {
    let mut all = terms.sessions.lock().unwrap();
    let s = all.get_mut(&id).ok_or("terminal is closed")?;
    s.writer
        .write_all(data.as_bytes())
        .map_err(|e| e.to_string())?;
    s.writer.flush().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn terminal_resize(
    terms: State<'_, Terminals>,
    id: u64,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let all = terms.sessions.lock().unwrap();
    let s = all.get(&id).ok_or("terminal is closed")?;
    s.master
        .resize(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn terminal_kill(terms: State<'_, Terminals>, id: u64) {
    if let Some(mut s) = terms.sessions.lock().unwrap().remove(&id) {
        let _ = s.killer.kill();
    }
}

#[cfg(test)]
mod tests {
    use super::utf8_boundary;

    #[test]
    fn keeps_incomplete_utf8_tail() {
        let euro = "€".as_bytes(); // E2 82 AC
        assert_eq!(utf8_boundary(b"abc"), 3);
        assert_eq!(utf8_boundary(&[b'a', euro[0]]), 1);
        assert_eq!(utf8_boundary(&[b'a', euro[0], euro[1]]), 1);
        assert_eq!(utf8_boundary(&[b'a', euro[0], euro[1], euro[2]]), 4);
    }
}
