//! Runs build steps with streamed, line-based output and cancellation that
//! kills the whole process tree (cmake → ninja → gcc).

use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

use serde::Serialize;
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::sync::{Notify, mpsc};

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Step {
    pub title: String,
    pub program: PathBuf,
    pub args: Vec<String>,
    pub cwd: PathBuf,
}

impl Step {
    /// The command line as the user would type it (shown in the build log).
    pub fn display(&self) -> String {
        std::iter::once(self.program.display().to_string())
            .chain(self.args.iter().cloned())
            .map(|a| {
                if a.contains(' ') || a.is_empty() {
                    format!("\"{a}\"")
                } else {
                    a
                }
            })
            .collect::<Vec<_>>()
            .join(" ")
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StepOutcome {
    pub code: Option<i32>,
    pub cancelled: bool,
    pub duration_ms: u64,
    pub spawn_error: Option<String>,
    /// When the process started (for the build-trigger latency budget).
    #[serde(skip)]
    pub spawned_at: Option<Instant>,
}

impl StepOutcome {
    pub fn ok(&self) -> bool {
        self.code == Some(0) && !self.cancelled && self.spawn_error.is_none()
    }
}

#[derive(Clone, Default)]
pub struct CancelToken(Arc<(AtomicBool, Notify)>);

impl CancelToken {
    pub fn cancel(&self) {
        self.0.0.store(true, Ordering::SeqCst);
        self.0.1.notify_waiters();
    }
    pub fn is_cancelled(&self) -> bool {
        self.0.0.load(Ordering::SeqCst)
    }
}

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn kill_tree(pid: u32) {
    let mut kill = std::process::Command::new("taskkill");
    kill.args(["/T", "/F", "/PID", &pid.to_string()])
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        kill.creation_flags(CREATE_NO_WINDOW);
    }
    let _ = kill.status();
}

fn pump<R: AsyncRead + Unpin + Send + 'static>(
    r: R,
    is_err: bool,
    tx: mpsc::UnboundedSender<(bool, String)>,
) {
    tokio::spawn(async move {
        let mut reader = BufReader::new(r);
        let mut buf = Vec::new();
        loop {
            buf.clear();
            match reader.read_until(b'\n', &mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    let line = String::from_utf8_lossy(&buf)
                        .trim_end_matches(['\r', '\n'])
                        .to_string();
                    if tx.send((is_err, line)).is_err() {
                        break;
                    }
                }
            }
        }
    });
}

/// Run one step; `on_line(is_stderr, line)` sees every output line in order
/// of arrival.
pub async fn run_step(
    step: &Step,
    vars: &[(String, Option<String>)],
    cancel: &CancelToken,
    mut on_line: impl FnMut(bool, &str),
) -> StepOutcome {
    let started = Instant::now();
    let outcome = |code, cancelled, spawn_error, spawned_at| StepOutcome {
        code,
        cancelled,
        duration_ms: started.elapsed().as_millis() as u64,
        spawn_error,
        spawned_at,
    };
    if cancel.is_cancelled() {
        return outcome(None, true, None, None);
    }
    let mut cmd = tokio::process::Command::new(&step.program);
    cmd.args(&step.args)
        .current_dir(&step.cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    for (k, v) in vars {
        match v {
            Some(v) => cmd.env(k, v),
            None => cmd.env_remove(k),
        };
    }
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            return outcome(
                None,
                false,
                Some(format!("{}: {e}", step.program.display())),
                None,
            );
        }
    };
    let spawned_at = Some(Instant::now());
    let pid = child.id();
    let (tx, mut rx) = mpsc::unbounded_channel();
    pump(child.stdout.take().expect("piped"), false, tx.clone());
    pump(child.stderr.take().expect("piped"), true, tx);
    let mut cancelled = false;
    loop {
        tokio::select! {
            msg = rx.recv() => match msg {
                Some((is_err, line)) => on_line(is_err, &line),
                None => break,
            },
            _ = cancel.0.1.notified(), if !cancelled => {
                cancelled = true;
                if let Some(pid) = pid {
                    kill_tree(pid);
                }
            }
        }
    }
    let status = child.wait().await.ok();
    let cancelled = cancelled || cancel.is_cancelled();
    outcome(status.and_then(|s| s.code()), cancelled, None, spawned_at)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cmd(args: &[&str]) -> Step {
        Step {
            title: "t".into(),
            program: "cmd.exe".into(),
            args: args.iter().map(|s| s.to_string()).collect(),
            cwd: std::env::temp_dir(),
        }
    }

    #[tokio::test]
    async fn streams_both_streams_and_reports_the_exit_code() {
        let mut lines = Vec::new();
        let o = run_step(
            &cmd(&["/c", "echo out& echo err 1>&2& exit /b 3"]),
            &[],
            &CancelToken::default(),
            |e, l| lines.push((e, l.to_string())),
        )
        .await;
        assert_eq!(o.code, Some(3));
        assert!(lines.contains(&(false, "out".into())), "{lines:?}");
        assert!(
            lines.contains(&(true, "err ".into())) || lines.contains(&(true, "err".into())),
            "{lines:?}"
        );
    }

    #[tokio::test]
    async fn cancel_kills_the_process_tree() {
        let token = CancelToken::default();
        let t2 = token.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            t2.cancel();
        });
        // cmd → ping (a child process) for ~20 s.
        let o = run_step(
            &cmd(&["/c", "ping -n 20 127.0.0.1 >nul"]),
            &[],
            &token,
            |_, _| {},
        )
        .await;
        assert!(o.cancelled);
        assert!(o.duration_ms < 10_000, "{}", o.duration_ms);
    }

    #[tokio::test]
    async fn missing_program_is_a_spawn_error() {
        let mut s = cmd(&[]);
        s.program = "definitely-not-a-program-opcode.exe".into();
        let o = run_step(&s, &[], &CancelToken::default(), |_, _| {}).await;
        assert!(o.spawn_error.is_some());
        assert!(!o.ok());
    }
}
