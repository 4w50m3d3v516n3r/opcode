//! Language-server process host: spawn, frame JSON-RPC (`Content-Length`)
//! over stdio, forward messages, report exit. Protocol semantics (initialize,
//! capabilities, requests) live in the UI's LSP client, so any plugin can
//! contribute a server without core changes.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;

use serde_json::Value;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::Mutex;

#[derive(Debug, Clone)]
pub struct ServerSpec {
    pub command: PathBuf,
    pub args: Vec<String>,
    pub cwd: Option<PathBuf>,
    pub env: Vec<(String, String)>,
}

#[derive(Debug)]
pub enum Event {
    Message(Value),
    Stderr(String),
    Exited(Option<i32>),
}

pub struct LspProcess {
    stdin: Mutex<ChildStdin>,
    child: Mutex<Child>,
}

/// Maximum accepted message size; protects against a misbehaving server.
const MAX_MESSAGE: usize = 256 * 1024 * 1024;

impl LspProcess {
    pub fn spawn(
        spec: &ServerSpec,
        on_event: impl Fn(Event) + Send + Sync + 'static,
    ) -> std::io::Result<Arc<Self>> {
        let mut cmd = Command::new(&spec.command);
        cmd.args(&spec.args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        if let Some(cwd) = &spec.cwd {
            cmd.current_dir(cwd);
        }
        // Compiler include variables from other toolchains (e.g. a scoop GCC)
        // would leak foreign headers into clangd's view; the toolchain
        // environment, not the user's shell, decides include paths.
        for k in [
            "CPATH",
            "C_INCLUDE_PATH",
            "CPLUS_INCLUDE_PATH",
            "OBJC_INCLUDE_PATH",
        ] {
            cmd.env_remove(k);
        }
        for (k, v) in &spec.env {
            cmd.env(k, v);
        }
        #[cfg(windows)]
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        let mut child = cmd.spawn()?;
        let stdin = child.stdin.take().expect("piped");
        let stdout = child.stdout.take().expect("piped");
        let stderr = child.stderr.take().expect("piped");
        let proc = Arc::new(Self {
            stdin: Mutex::new(stdin),
            child: Mutex::new(child),
        });

        let on_event = Arc::new(on_event);
        let ev = on_event.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                ev(Event::Stderr(line));
            }
        });
        let weak = Arc::downgrade(&proc);
        tokio::spawn(async move {
            let mut reader = BufReader::new(stdout);
            let mut broken = false;
            loop {
                match read_message(&mut reader).await {
                    Ok(Some(msg)) => on_event(Event::Message(msg)),
                    Ok(None) => break,
                    Err(e) => {
                        on_event(Event::Stderr(format!("[opcode] protocol error: {e}")));
                        broken = true;
                        break;
                    }
                }
            }
            let code = match weak.upgrade() {
                Some(p) => {
                    let mut child = p.child.lock().await;
                    // Nothing more can be read from a server that broke the
                    // framing: stop it, or its requests would wait forever.
                    if broken {
                        let _ = child.start_kill();
                    }
                    child.wait().await.ok().and_then(|s| s.code())
                }
                None => None,
            };
            on_event(Event::Exited(code));
        });
        Ok(proc)
    }

    pub async fn send(&self, msg: &Value) -> std::io::Result<()> {
        let mut stdin = self.stdin.lock().await;
        stdin.write_all(&frame(msg)).await?;
        stdin.flush().await
    }

    pub async fn kill(&self) {
        let _ = self.child.lock().await.start_kill();
    }
}

pub fn frame(msg: &Value) -> Vec<u8> {
    let body = serde_json::to_vec(msg).expect("Value serializes");
    let mut out = format!("Content-Length: {}\r\n\r\n", body.len()).into_bytes();
    out.extend(body);
    out
}

/// Read one framed message. `Ok(None)` on clean EOF.
pub async fn read_message<R: AsyncBufRead + Unpin>(r: &mut R) -> std::io::Result<Option<Value>> {
    let mut len: Option<usize> = None;
    let mut line = String::new();
    loop {
        line.clear();
        if r.read_line(&mut line).await? == 0 {
            return Ok(None);
        }
        let l = line.trim_end();
        if l.is_empty() {
            if len.is_some() {
                break;
            }
            continue; // tolerate stray blank lines between messages
        }
        if let Some((k, v)) = l.split_once(':')
            && k.eq_ignore_ascii_case("content-length")
        {
            len = v.trim().parse().ok();
        }
    }
    let len = len.unwrap();
    if len > MAX_MESSAGE {
        return Err(std::io::Error::other(format!(
            "message too large ({len} bytes)"
        )));
    }
    let mut body = vec![0; len];
    r.read_exact(&mut body).await?;
    serde_json::from_slice(&body)
        .map(Some)
        .map_err(std::io::Error::other)
}

/// Resolve a server command: absolute path, then each search directory,
/// then PATH. Adds `.exe` on Windows when missing.
pub fn resolve_command(command: &str, search_dirs: &[PathBuf]) -> Option<PathBuf> {
    let with_ext = |p: PathBuf| -> Option<PathBuf> {
        if p.is_file() {
            return Some(p);
        }
        let exe = p.with_extension("exe");
        exe.is_file().then_some(exe)
    };
    let p = Path::new(command);
    if p.is_absolute() {
        return with_ext(p.to_path_buf());
    }
    let path_dirs = std::env::var_os("PATH")
        .map(|v| std::env::split_paths(&v).collect::<Vec<_>>())
        .unwrap_or_default();
    search_dirs
        .iter()
        .chain(path_dirs.iter())
        .find_map(|d| with_ext(d.join(command)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn frames_roundtrip_including_split_headers() {
        let a = json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"x": "ä"}});
        let b = json!({"jsonrpc": "2.0", "method": "exit"});
        let mut bytes = frame(&a);
        bytes.extend(b"\r\n"); // stray blank line
        bytes.extend(b"Content-Type: application/vscode-jsonrpc; charset=utf-8\r\n");
        bytes.extend(frame(&b));
        let mut r = BufReader::new(&bytes[..]);
        assert_eq!(read_message(&mut r).await.unwrap(), Some(a));
        assert_eq!(read_message(&mut r).await.unwrap(), Some(b));
        assert_eq!(read_message(&mut r).await.unwrap(), None);
    }

    #[tokio::test]
    async fn rejects_garbage_body() {
        let mut r = BufReader::new(&b"Content-Length: 3\r\n\r\n{x}"[..]);
        assert!(read_message(&mut r).await.is_err());
    }

    #[tokio::test]
    async fn spawns_a_process_and_reports_exit() {
        // `cmd /c` echoes a framed message and exits; proves the full pipe.
        let body = r#"{"jsonrpc":"2.0","method":"hi"}"#;
        let script = format!(
            "<nul set /p=Content-Length: {}& echo.& echo.& <nul set /p={}",
            body.len(),
            body
        );
        let spec = ServerSpec {
            command: "cmd".into(),
            args: vec!["/c".into(), script],
            cwd: None,
            env: vec![],
        };
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let _p = LspProcess::spawn(&spec, move |e| {
            let _ = tx.send(e);
        })
        .unwrap();
        let mut got_exit = false;
        while let Some(e) = tokio::time::timeout(std::time::Duration::from_secs(10), rx.recv())
            .await
            .unwrap()
        {
            if let Event::Exited(_) = e {
                got_exit = true;
                break;
            }
        }
        assert!(got_exit);
    }

    #[test]
    fn resolves_from_search_dirs() {
        let dir = std::env::temp_dir().join(format!("opcode-resolve-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("fake-ls.exe"), "").unwrap();
        assert_eq!(
            resolve_command("fake-ls", std::slice::from_ref(&dir)),
            Some(dir.join("fake-ls.exe"))
        );
        assert_eq!(
            resolve_command("definitely-not-a-real-server-xyz", &[]),
            None
        );
    }
}
